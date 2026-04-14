import path from "path";

const GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";
const TOKEN_URL = "https://login.microsoftonline.com";

const TENANT_ID = process.env.TENANT_ID ?? process.env.ONEDRIVE_TENANT_ID ?? "";
const CLIENT_ID = process.env.CLIENT_ID ?? process.env.ONEDRIVE_CLIENT_ID ?? "";
const CLIENT_SECRET = process.env.CLIENT_SECRET ?? process.env.ONEDRIVE_CLIENT_SECRET ?? "";
const USER_ID = process.env.USER_ID ?? process.env.ONEDRIVE_USER_ID ?? "";
const ROOT_FOLDER = (process.env.ONEDRIVE_FOLDER ?? "messaging").replace(/^\/+|\/+$/g, "");

type TokenCache = {
  accessToken: string;
  expiresAt: number;
};

let tokenCache: TokenCache | null = null;

function getTokenUrl() {
  if (!TENANT_ID) {
    throw new Error("TENANT_ID is missing");
  }
  return `${TOKEN_URL}/${TENANT_ID}/oauth2/v2.0/token`;
}

function sanitizeFileName(name: string) {
  const base = path.basename(name).trim();
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, "_");
  return cleaned.length > 0 ? cleaned : "file";
}

async function requestAccessToken() {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    throw new Error("CLIENT_ID or CLIENT_SECRET is missing");
  }

  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials",
  });

  const response = await fetch(getTokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`OneDrive token request failed: ${response.status} ${text}`);
  }

  const payload = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!payload.access_token || !payload.expires_in) {
    throw new Error("OneDrive token response missing access_token");
  }

  tokenCache = {
    accessToken: payload.access_token,
    expiresAt: Date.now() + payload.expires_in * 1000,
  };

  return tokenCache.accessToken;
}

export async function getAccessToken() {
  if (tokenCache && Date.now() < tokenCache.expiresAt - 60_000) {
    return tokenCache.accessToken;
  }
  return requestAccessToken();
}

export type OneDriveUploadResult = {
  url: string;
  web_url: string;
  file_name: string;
  mime_type: string;
  size: number;
  drive_item_id: string;
  drive_path: string;
};

async function createAnonymousShareLink(itemId: string) {
  const token = await getAccessToken();
  const url = `${GRAPH_BASE_URL}/users/${encodeURIComponent(USER_ID)}/drive/items/${encodeURIComponent(itemId)}/createLink`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "view",
      scope: "anonymous",
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`OneDrive share link failed: ${response.status} ${text}`);
  }

  const payload = (await response.json()) as { link?: { webUrl?: string } };
  return payload.link?.webUrl ?? null;
}

export async function getDownloadUrl(itemId: string): Promise<{ downloadUrl: string, name: string }> {
  if (!USER_ID) {
    throw new Error("USER_ID is missing");
  }

  const token = await getAccessToken();
  const url = `${GRAPH_BASE_URL}/users/${encodeURIComponent(USER_ID)}/drive/items/${encodeURIComponent(itemId)}`;

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`OneDrive get item failed: ${response.status} ${text}`);
  }

  const item = (await response.json()) as { 
    "@microsoft.graph.downloadUrl"?: string;
    name?: string;
  };
  const downloadUrl = item["@microsoft.graph.downloadUrl"];

  if (!downloadUrl) {
    throw new Error("No download URL returned by OneDrive for this item.");
  }

  return { 
    downloadUrl, 
    name: item.name || "attachment" 
  };
}

export async function uploadFileToOneDrive(
  buffer: Buffer,
  fileName: string,
  mimeType: string,
  conversationId: string,
): Promise<OneDriveUploadResult> {
  if (!USER_ID) {
    throw new Error("USER_ID is missing");
  }

  const timestamp = Date.now();
  const safeName = sanitizeFileName(fileName);
  const finalName = `${timestamp}_${safeName}`;
  const drivePath = `/${ROOT_FOLDER}/${conversationId}/${finalName}`;
  const encodedPath = drivePath.split("/").map(encodeURIComponent).join("/");

  const token = await getAccessToken();

  // 1. Create Upload Session (Works for any size, replaces simple PUT)
  const sessionUrl = `${GRAPH_BASE_URL}/users/${encodeURIComponent(USER_ID)}/drive/root:${encodedPath}:/createUploadSession`;
  const sessionResponse = await fetch(sessionUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      item: {
        "@microsoft.graph.conflictBehavior": "rename",
        name: finalName,
      },
    }),
  });

  if (!sessionResponse.ok) {
    const text = await sessionResponse.text().catch(() => "");
    throw new Error(`OneDrive session creation failed: ${sessionResponse.status} ${text}`);
  }

  const { uploadUrl } = (await sessionResponse.json()) as { uploadUrl: string };

  // 2. Upload file content (Single chunk for now as we have the full buffer in memory)
  const uploadResponse = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Length": buffer.length.toString(),
      "Content-Range": `bytes 0-${buffer.length - 1}/${buffer.length}`,
    },
    body: buffer,
  });

  if (!uploadResponse.ok) {
    const text = await uploadResponse.text().catch(() => "");
    throw new Error(`OneDrive chunk upload failed: ${uploadResponse.status} ${text}`);
  }

  const item = (await uploadResponse.json()) as {
    id?: string;
    name?: string;
    size?: number;
    webUrl?: string;
  };

  const itemId = item.id ?? "";
  const webUrl = item.webUrl ?? "";
  let shareUrl = webUrl;

  // 3. Create Share Link (Handle potential tenant policy failures gracefully)
  if (itemId) {
    try {
      const shared = await createAnonymousShareLink(itemId);
      if (shared) {
        shareUrl = shared;
      }
    } catch (shareErr: any) {
      console.warn("[OneDrive] Anonymous sharing link failed (likely blocked by tenant policy). Falling back to webUrl.", shareErr.message);
      // We don't throw here so the upload still counts as successful
    }
  }

  return {
    url: shareUrl,
    web_url: webUrl,
    file_name: item.name ?? finalName,
    mime_type: mimeType,
    size: item.size ?? buffer.length,
    drive_item_id: itemId,
    drive_path: drivePath,
  };
}
