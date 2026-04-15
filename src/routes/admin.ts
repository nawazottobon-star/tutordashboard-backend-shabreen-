import express from "express";
import { asyncHandler } from "../shared/utils/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireAdmin } from "../middleware/requireRole.js";
import { prisma } from "../services/prisma.js";
import { 
  getTutorApplications, 
  approveTutorApplication, 
  rejectTutorApplication,
  getCourseSubmissions,
  getCourseSubmissionById
} from "../services/adminService.js";

const adminRouter = express.Router();

const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const slugify = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .trim() || "course";

const ensureUniqueSlug = async (baseSlug: string) => {
  let slug = baseSlug;
  let counter = 2;
  while (true) {
    const existing = await prisma.course.findUnique({ where: { slug } });
    if (!existing) return slug;
    slug = `${baseSlug}-${counter}`;
    counter += 1;
  }
};

adminRouter.get(
  "/course-submissions",
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const submissions = await getCourseSubmissions();
    res.status(200).json({ submissions });
  }),
);

adminRouter.get(
  "/course-submissions/:submissionId",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }
    res.status(200).json({ submission });
  }),
);

adminRouter.get(
  "/course-submissions/:submissionId/draft-topics",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }

    try {
      const topics = await prisma.draftTopics.findMany({
        where: { courseId: submissionId },
        orderBy: [{ moduleNo: "asc" }, { topicNumber: "asc" }],
      });

      const assets = await prisma.draftTopicContentAsset.findMany({
        where: { courseId: submissionId },
        select: {
          topicId: true,
          contentKey: true,
          contentType: true,
          personaKey: true,
          payload: true,
          topic: {
            select: {
              moduleNo: true,
              topicNumber: true,
            },
          },
        },
      });

      res.status(200).json({
        topics,
        assets: assets.map((asset) => ({
          topicId: asset.topicId,
          moduleNo: asset.topic.moduleNo,
          topicNumber: asset.topic.topicNumber,
          contentKey: asset.contentKey,
          contentType: asset.contentType,
          personaKey: asset.personaKey,
          payload: asset.payload,
        })),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error";
      res.status(500).json({ message: "Draft topics query failed", detail });
    }
  }),
);

adminRouter.put(
  "/course-submissions/:submissionId/draft-topics",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }

    const topics = Array.isArray(req.body?.topics) ? req.body.topics : null;
    if (!topics) {
      res.status(400).json({ message: "topics array is required" });
      return;
    }
    const assets = Array.isArray(req.body?.assets) ? req.body.assets : [];

    try {
      const baseSlug = slugify(submission.courseName ?? "");
      const slug = await ensureUniqueSlug(baseSlug);

      await prisma.$transaction(async (tx) => {
        const existingCourse = await tx.course.findUnique({ where: { courseId: submissionId } });
        if (!existingCourse) {
          console.log(`[TRACE] Course creation (DRAFT) triggered via admin route for: ${submissionId}`);
          console.trace("[TRACE-STACK] Admin Draft Creation Origin");
          await tx.course.create({
            data: {
              courseId: submissionId,
              courseName: submission.courseName ?? "Untitled Course",
              description: submission.description ?? "",
              slug,
            },
          });
        }

        const topicIdByKey = new Map<string, string>();
        const incomingKeys = new Set<string>();

        for (const topic of topics) {
          const moduleNo = Number(topic.moduleNo ?? 0);
          const topicNumber = Number(topic.topicNumber ?? 0);
          const key = `${moduleNo}:${topicNumber}`;
          incomingKeys.add(key);
          const saved = await tx.draftTopics.upsert({
            where: {
              courseId_moduleNo_topicNumber: {
                courseId: submissionId,
                moduleNo,
                topicNumber,
              },
            },
            update: {
              moduleName: String(topic.moduleName ?? ""),
              topicName: String(topic.topicName ?? ""),
              contentType: String(topic.contentType ?? "reading"),
              videoUrl: topic.videoUrl ?? null,
              pptUrl: topic.pptUrl ?? null,
              textContent: topic.textContent ?? null,
              textContentSports: topic.textContentSports ?? null,
              textContentCooking: topic.textContentCooking ?? null,
              textContentAdventure: topic.textContentAdventure ?? null,
              isPreview: Boolean(topic.isPreview ?? false),
            },
            create: {
              courseId: submissionId,
              moduleNo,
              moduleName: String(topic.moduleName ?? ""),
              topicNumber,
              topicName: String(topic.topicName ?? ""),
              contentType: String(topic.contentType ?? "reading"),
              videoUrl: topic.videoUrl ?? null,
              pptUrl: topic.pptUrl ?? null,
              textContent: topic.textContent ?? null,
              textContentSports: topic.textContentSports ?? null,
              textContentCooking: topic.textContentCooking ?? null,
              textContentAdventure: topic.textContentAdventure ?? null,
              isPreview: Boolean(topic.isPreview ?? false),
            },
            select: { topicId: true },
          });
          topicIdByKey.set(key, saved.topicId);
        }

        if (topics.length === 0) {
          await tx.draftTopics.deleteMany({ where: { courseId: submissionId } });
        } else {
          await tx.draftTopics.deleteMany({
            where: {
              courseId: submissionId,
              NOT: {
                OR: topics.map((topic: any) => ({
                  moduleNo: Number(topic.moduleNo ?? 0),
                  topicNumber: Number(topic.topicNumber ?? 0),
                })),
              },
            },
          });
        }

        await tx.draftTopicContentAsset.deleteMany({ where: { courseId: submissionId } });
        const assetRows = assets
          .map((asset: any) => {
            const moduleNo = Number(asset.moduleNo ?? 0);
            const topicNumber = Number(asset.topicNumber ?? 0);
            const topicId = topicIdByKey.get(`${moduleNo}:${topicNumber}`);
            if (!topicId) return null;
            return {
              courseId: submissionId,
              topicId,
              contentKey: String(asset.contentKey ?? ""),
              contentType: String(asset.contentType ?? "text"),
              personaKey: asset.personaKey ?? null,
              payload: asset.payload ?? {},
            };
          })
          .filter((row: any) => row && row.contentKey);

        if (assetRows.length > 0) {
          await tx.draftTopicContentAsset.createMany({ data: assetRows });
        }
      });

      res.status(200).json({ message: "Draft topics saved" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error";
      res.status(500).json({ message: "Draft topics save failed", detail });
    }
  }),
);

adminRouter.post(
  "/course-submissions/:submissionId/publish-topics",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { submissionId } = req.params;
    if (!isUuid(submissionId)) {
      res.status(400).json({ message: "Invalid submissionId" });
      return;
    }
    const submission = await getCourseSubmissionById(submissionId);
    if (!submission) {
      res.status(404).json({ message: "Submission not found" });
      return;
    }

    try {
      const draftTopics = await prisma.draftTopics.findMany({
        where: { courseId: submissionId },
        orderBy: [{ moduleNo: "asc" }, { topicNumber: "asc" }],
      });

      if (draftTopics.length === 0) {
        res.status(400).json({ message: "No draft topics to publish" });
        return;
      }

      // --- AUDIT SENTINEL: HARD LOCK ---
      // Check for any unresolved tasks in the Audit Log before allowing publication
      const auditHistory = await prisma.courseAuditMessage.findMany({
        where: { submissionId }
      });

      const pendingTasks: string[] = [];
      auditHistory.forEach(msg => {
        if (msg.type === "request_edit" && Array.isArray(msg.tasks)) {
          const tasks = msg.tasks as any[];
          tasks.forEach(t => {
            // Ignore tasks that have been soft-deleted
            if (!t.deleted && (!t.completed || !t.verified)) {
              pendingTasks.push(t.text);
            }
          });
        }
      });

      if (pendingTasks.length > 0) {
        res.status(400).json({ 
          message: `Cannot publish: There are ${pendingTasks.length} unresolved tasks in the Audit Log that must be completed and verified first.`,
          pendingTasks: pendingTasks.slice(0, 5) // Show a few examples
        });
        return;
      }
      // ---------------------------------

      await prisma.$transaction(async (tx) => {
        const existingCourse = await tx.course.findUnique({ where: { courseId: submissionId } });
        if (!existingCourse) {
          console.log(`[TRACE] Course creation (PUBLISH) triggered via admin route for: ${submissionId}`);
          console.trace("[TRACE-STACK] Admin Publish Creation Origin");
          const baseSlug = slugify(submission.courseName ?? "");
          const slug = await ensureUniqueSlug(baseSlug);
          await tx.course.create({
            data: {
              courseId: submissionId,
              courseName: submission.courseName ?? "Untitled Course",
              description: submission.description ?? "",
              slug,
            },
          });
        }

        // 1. Surgical Topic Cleanup: Remove live topics that are NOT in the incoming draft
        await tx.topic.deleteMany({
          where: {
            courseId: submissionId,
            NOT: {
              OR: draftTopics.map((draft: any) => ({
                moduleNo: draft.moduleNo,
                topicNumber: draft.topicNumber,
              })),
            },
          },
        });

        for (const draft of draftTopics) {
          await tx.topic.upsert({
            where: {
              courseId_moduleNo_topicNumber: {
                courseId: submissionId,
                moduleNo: draft.moduleNo,
                topicNumber: draft.topicNumber,
              },
            },
            update: {
              moduleName: draft.moduleName,
              topicName: draft.topicName,
              contentType: draft.contentType,
              videoUrl: draft.videoUrl,
              pptUrl: draft.pptUrl,
              textContent: draft.textContent,
              textContentSports: draft.textContentSports,
              textContentCooking: draft.textContentCooking,
              textContentAdventure: draft.textContentAdventure,
              isPreview: draft.isPreview,
            },
            create: {
              courseId: submissionId,
              moduleNo: draft.moduleNo,
              moduleName: draft.moduleName,
              topicNumber: draft.topicNumber,
              topicName: draft.topicName,
              contentType: draft.contentType,
              videoUrl: draft.videoUrl,
              pptUrl: draft.pptUrl,
              textContent: draft.textContent,
              textContentSports: draft.textContentSports,
              textContentCooking: draft.textContentCooking,
              textContentAdventure: draft.textContentAdventure,
              isPreview: draft.isPreview,
          },
        });
      }

      const publishedTopics = await tx.topic.findMany({
        where: { courseId: submissionId },
        select: { topicId: true, moduleNo: true, topicNumber: true },
      });
      const publishedTopicIdByKey = new Map(
        publishedTopics.map((topic) => [`${topic.moduleNo}:${topic.topicNumber}`, topic.topicId]),
      );

      await tx.topicContentAsset.deleteMany({ where: { courseId: submissionId } });
      const draftAssets = await tx.draftTopicContentAsset.findMany({
        where: { courseId: submissionId },
        select: {
          contentKey: true,
          contentType: true,
          personaKey: true,
          payload: true,
          topic: { select: { moduleNo: true, topicNumber: true } },
        },
      });
      const publishAssetRows = draftAssets
        .map((asset) => {
          const topicId = publishedTopicIdByKey.get(`${asset.topic.moduleNo}:${asset.topic.topicNumber}`);
          if (!topicId) return null;
          return {
            courseId: submissionId,
            topicId,
            contentKey: asset.contentKey,
            contentType: asset.contentType,
            personaKey: asset.personaKey ?? null,
            payload: asset.payload,
          };
        })
        .filter(Boolean);

      if (publishAssetRows.length > 0) {
        await tx.topicContentAsset.createMany({ data: publishAssetRows as any[] });
      }

      // Auto-create/update the live CourseOffering based on the intention from the Tutor
      const submissionProgramType = (submission as any).programType || "ondemand";
      await tx.courseOffering.upsert({
        where: {
          courseId_programType_title: {
            courseId: submissionId,
            programType: submissionProgramType,
            title: submission.courseName || "Untitled Course",
          }
        },
        update: {
          isActive: true,
          description: submission.description ?? null,
          priceCents: Math.round(Number(submission.priceLow ?? 0) * 100),
        },
        create: {
          courseId: submissionId,
          programType: submissionProgramType,
          title: submission.courseName || "Untitled Course",
          description: submission.description ?? null,
          isActive: true,
          priceCents: Math.round(Number(submission.priceLow ?? 0) * 100),
          applicationRequired: submissionProgramType === "cohort",
          assessmentRequired: false,
        }
      });

      // Assign the submitting tutor as the owner of the live course so it appears in Command Center
      if (submission.tutorId) {
        const existingAssignment = await tx.courseTutor.findFirst({
          where: { courseId: submissionId, tutorId: submission.tutorId }
        });
        
        if (!existingAssignment) {
          await tx.courseTutor.create({
            data: {
              courseId: submissionId,
              tutorId: submission.tutorId,
              role: "owner",
              isActive: true,
            }
          });
        } else if (!existingAssignment.isActive) {
          await tx.courseTutor.update({
            where: { courseTutorId: existingAssignment.courseTutorId },
            data: { isActive: true }
          });
        }
      }

      await tx.courseSubmission.update({
        where: { submissionId },
        data: { status: "approved" },
      });
    });

      res.status(200).json({ message: "Topics published" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error";
      res.status(500).json({ message: "Publish topics failed", detail });
    }
  }),
);

adminRouter.get(
  "/tutor-applications",
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const applications = await getTutorApplications();
    res.status(200).json({ applications });
  }),
);

adminRouter.post(
  "/tutor-applications/:applicationId/approve",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { applicationId } = req.params;
    const result = await approveTutorApplication(applicationId);

    if (result.status === 200 && result.data) {
      res.status(200).json(result.data);
    } else {
      res.status(result.status).json({ message: result.message });
    }
  }),
);

adminRouter.post(
  "/tutor-applications/:applicationId/reject",
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { applicationId } = req.params;
    const result = await rejectTutorApplication(applicationId);
    res.status(result.status).json({ message: result.message });
  }),
);

export { adminRouter };
