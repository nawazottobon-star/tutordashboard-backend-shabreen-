import { prisma } from "./prisma.js";

const LEGACY_COURSE_SLUGS: Record<string, string> = {
    "ai-in-web-development": "f26180b2-5dda-495a-a014-ae02e63f172f",
};

type TopicWithContent = {
    videoUrl: string | null | undefined;
    textContent?: string | null;
};

type ContentLayoutBlock = {
    id?: string;
    type?: string;
    contentKey?: string;
    data?: unknown;
    tutorPersona?: string;
};

type ContentLayoutPayload = {
    version?: string;
    blocks: ContentLayoutBlock[];
};

const SUPPORTED_BLOCK_TYPES = new Set(["text", "image", "video", "ppt"]);

type ContentAssetRecord = {
    topicId: string;
    contentKey: string;
    contentType: string;
    personaKey: string | null;
    payload: unknown;
};

export function normalizeVideoUrl(url: string | null | undefined): string | null {
    if (!url) {
        return null;
    }
    const trimmed = url.trim();
    if (!trimmed) {
        return null;
    }

    try {
        const parsed = new URL(trimmed);
        const host = parsed.hostname.toLowerCase();

        const toEmbed = (id: string | null) => (id ? `https://www.youtube.com/embed/${id}` : trimmed);

        if (host.includes("youtube.com")) {
            if (parsed.pathname.startsWith("/embed/")) {
                return `https://www.youtube.com${parsed.pathname}`;
            }
            if (parsed.pathname === "/watch") {
                return toEmbed(parsed.searchParams.get("v"));
            }
            if (parsed.pathname.startsWith("/shorts/")) {
                return toEmbed(parsed.pathname.split("/").pop() ?? null);
            }
        }
        if (host === "youtu.be") {
            const id = parsed.pathname.replace(/^\/+/, "");
            return toEmbed(id || null);
        }

        return trimmed;
    } catch {
        return trimmed;
    }
}

function parseContentLayout(rawTextContent: string | null | undefined): ContentLayoutPayload | null {
    if (!rawTextContent) {
        return null;
    }
    try {
        const parsed = JSON.parse(rawTextContent) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object") {
            return null;
        }
        const blocksRaw = parsed.blocks;
        if (!Array.isArray(blocksRaw)) {
            return null;
        }
        const blocks = blocksRaw
            .map((entry) => {
                if (!entry || typeof entry !== "object") {
                    return null;
                }
                const node = entry as Record<string, unknown>;
                const type = typeof node.type === "string" ? node.type : undefined;
                const contentKey = typeof node.contentKey === "string" ? node.contentKey : undefined;
                const tutorPersona = typeof node.tutorPersona === "string" ? node.tutorPersona : undefined;
                const data = typeof node.data === "object" && node.data ? node.data : undefined;
                return {
                    id: typeof node.id === "string" ? node.id : undefined,
                    type,
                    contentKey,
                    data,
                    tutorPersona,
                } as ContentLayoutBlock;
            })
            .filter((block): block is ContentLayoutBlock => Boolean(block));
        if (blocks.length === 0) {
            return null;
        }
        const version = typeof parsed.version === "string" ? parsed.version : undefined;
        return { version, blocks };
    } catch {
        return null;
    }
}

function buildAssetIndex(assets: ContentAssetRecord[]): Map<string, ContentAssetRecord> {
    const index = new Map<string, ContentAssetRecord>();
    for (const asset of assets) {
        const personaPart = asset.personaKey ?? "default";
        const key = `${asset.topicId}:${asset.contentKey}:${personaPart}`;
        index.set(key, asset);
    }
    return index;
}

function resolveContentLayout(
    rawTextContent: string | null | undefined,
    topicId: string,
    personaKey: string | null,
    assetIndex: Map<string, ContentAssetRecord>,
): string | null {
    if (!rawTextContent) {
        return rawTextContent ?? null;
    }
    const layout = parseContentLayout(rawTextContent);
    if (!layout) {
        return rawTextContent;
    }

    const hasContentKeys = layout.blocks.some(
        (block) => typeof block.contentKey === "string" && block.contentKey.trim().length > 0,
    );

    if (hasContentKeys) {
        const resolvedBlocks = layout.blocks
            .map((block) => {
                const type = block.type;
                if (!type || !SUPPORTED_BLOCK_TYPES.has(type)) {
                    return null;
                }
                const contentKey = block.contentKey?.trim();
                if (!contentKey) {
                    const data = block.data && typeof block.data === "object" ? (block.data as Record<string, unknown>) : undefined;
                    return { id: block.id, type, data };
                }
                const personaPart = personaKey ?? "default";
                const exact = assetIndex.get(`${topicId}:${contentKey}:${personaPart}`);
                const fallback = assetIndex.get(`${topicId}:${contentKey}:default`);
                const asset = exact ?? fallback;
                if (!asset || asset.contentType !== type) {
                    const data = block.data && typeof block.data === "object" ? (block.data as Record<string, unknown>) : undefined;
                    return data ? { id: block.id, type, data } : null;
                }
                const payload =
                    asset.payload && typeof asset.payload === "object"
                        ? (asset.payload as Record<string, unknown>)
                        : null;
                if (!payload) {
                    return null;
                }
                return { id: block.id, type, data: payload };
            })
            .filter((block): block is { id: string | undefined; type: string; data: Record<string, unknown> | undefined } => Boolean(block));

        return JSON.stringify({ version: layout.version, blocks: resolvedBlocks });
    }

    const filteredBlocks = layout.blocks
        .filter((block) => {
            const type = block.type;
            if (!type || !SUPPORTED_BLOCK_TYPES.has(type)) {
                return false;
            }
            const tutorPersona = block.tutorPersona?.trim() ?? "";
            if (!tutorPersona) {
                return true;
            }
            if (!personaKey) {
                return false;
            }
            return tutorPersona === personaKey;
        })
        .map((block) => ({
            id: block.id,
            type: block.type,
            data: block.data && typeof block.data === "object" ? (block.data as Record<string, unknown>) : undefined,
        }));

    return JSON.stringify({ version: layout.version, blocks: filteredBlocks });
}

const mapTopicForResponse = <T extends TopicWithContent>(
    topic: T,
    resolvedTextContent?: string | null,
) => ({
    ...topic,
    videoUrl: normalizeVideoUrl(topic.videoUrl),
    textContent: resolvedTextContent ?? (topic.textContent ?? null),
});

async function loadContentAssets(topics: Array<{ topicId: string; textContent?: string | null }>) {
    const contentKeyByTopic = new Map<string, Set<string>>();
    const allContentKeys = new Set<string>();

    topics.forEach((topic) => {
        const layout = parseContentLayout(topic.textContent ?? null);
        if (!layout) {
            return;
        }
        const keys = layout.blocks
            .map((block) => (typeof block.contentKey === "string" ? block.contentKey.trim() : ""))
            .filter((key) => key.length > 0);
        if (keys.length === 0) {
            return;
        }
        const keySet = new Set(keys);
        contentKeyByTopic.set(topic.topicId, keySet);
        keys.forEach((key) => allContentKeys.add(key));
    });

    const assets =
        contentKeyByTopic.size > 0
            ? await prisma.topicContentAsset.findMany({
                where: {
                    topicId: { in: Array.from(contentKeyByTopic.keys()) },
                    contentKey: { in: Array.from(allContentKeys) },
                    personaKey: null,
                },
                select: {
                    topicId: true,
                    contentKey: true,
                    contentType: true,
                    personaKey: true,
                    payload: true,
                },
            })
            : [];

    return buildAssetIndex(assets);
}

export async function resolveCourseId(courseKey: string): Promise<string | null> {
    const trimmedKey = courseKey?.trim();
    if (!trimmedKey) {
        return null;
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (uuidRegex.test(trimmedKey)) {
        return trimmedKey;
    }

    let decodedKey: string;
    try {
        decodedKey = decodeURIComponent(trimmedKey).trim();
    } catch {
        decodedKey = trimmedKey;
    }

    const normalizedSlug = decodedKey.toLowerCase();
    const aliasMatch = LEGACY_COURSE_SLUGS[normalizedSlug];
    if (aliasMatch) {
        return aliasMatch;
    }

    const normalizedName = decodedKey.replace(/[-_]/g, " ").replace(/\s+/g, " ").trim();
    const searchNames = Array.from(
        new Set(
            [decodedKey, normalizedName]
                .map((value) => value.trim())
                .filter((value) => value.length > 0),
        ),
    );

    if (searchNames.length === 0) {
        return null;
    }

    const course = await prisma.course.findFirst({
        where: {
            OR: searchNames.map((name) => ({
                courseName: {
                    equals: name,
                    mode: "insensitive",
                },
            })),
        },
        select: { courseId: true },
    });

    return course?.courseId ?? null;
}

export async function getTopicsByModuleNo(moduleNo: number) {
    const topics = await prisma.topic.findMany({
        where: { moduleNo },
        orderBy: { topicNumber: "asc" },
        select: {
            topicId: true,
            courseId: true,
            moduleNo: true,
            moduleName: true,
            topicNumber: true,
            topicName: true,
            pptUrl: true,
            videoUrl: true,
            textContent: true,
            textContentSports: true,
            textContentCooking: true,
            textContentAdventure: true,
            isPreview: true,
            contentType: true,
            simulation: { select: { title: true, body: true } },
        },
    });

    const assetIndex = await loadContentAssets(
        topics.map((topic) => ({ topicId: topic.topicId, textContent: topic.textContent })),
    );

    return topics.map((topic) => {
        const resolved = resolveContentLayout(topic.textContent ?? null, topic.topicId, null, assetIndex);
        return mapTopicForResponse(topic, resolved);
    });
}

export async function getTopicsByCourseId(courseId: string) {
    const topics = await prisma.topic.findMany({
        where: { courseId },
        orderBy: [{ moduleNo: "asc" }, { topicNumber: "asc" }],
        select: {
            topicId: true,
            courseId: true,
            moduleNo: true,
            moduleName: true,
            topicNumber: true,
            topicName: true,
            pptUrl: true,
            videoUrl: true,
            textContent: true,
            textContentSports: true,
            textContentCooking: true,
            textContentAdventure: true,
            isPreview: true,
            contentType: true,
            simulation: { select: { title: true, body: true } },
        },
    });

    const assetIndex = await loadContentAssets(
        topics.map((topic) => ({ topicId: topic.topicId, textContent: topic.textContent })),
    );

    return topics.map((topic) => {
        const resolved = resolveContentLayout(topic.textContent ?? null, topic.topicId, null, assetIndex);
        return mapTopicForResponse(topic, resolved);
    });
}
