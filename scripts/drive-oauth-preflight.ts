export async function connectDrive() {
  const scope = "https://www.googleapis.com/auth/drive.file";
  const folderId = process.env.ATLAS_DRIVE_FOLDER_ID;
  const clientId = process.env.ATLAS_DRIVE_CLIENT_ID;
  const secret = process.env.ATLAS_DRIVE_CLIENT_SECRET;
  const refresh = process.env.ATLAS_DRIVE_REFRESH_TOKEN;
  if (!folderId || !/^[A-Za-z0-9_-]{10,128}$/.test(folderId) || !clientId || !secret || !refresh) {
    throw new Error("Configure the protected DATA ATLAS Drive OAuth environment");
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("TLS verification is required");
  const reply = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, refresh_token: refresh,
      grant_type: "refresh_token", scope })
  });
  if (!reply.ok) throw new Error("Drive OAuth refresh rejected");
  const token = await reply.json() as { access_token?: string; scope?: string };
  if (!token.access_token || token.scope !== scope) throw new Error("Drive OAuth must grant only drive.file");
  const headers = { authorization: "Bearer " + token.access_token };
  async function drive(path: string, fields: string) {
    const url = new URL("https://www.googleapis.com/drive/v3/" + path);
    url.searchParams.set("fields", fields);
    const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Drive read-only preflight rejected with status " + response.status);
    return response.json();
  }
  const folder = await drive("files/" + folderId, "mimeType,trashed,shared,ownedByMe,capabilities(canListChildren,canAddChildren)");
  if (folder.mimeType !== "application/vnd.google-apps.folder" || folder.trashed || folder.shared ||
      !folder.ownedByMe || !folder.capabilities?.canListChildren || !folder.capabilities?.canAddChildren) {
    throw new Error("Drive app must have access to an owner-only writable folder");
  }
  const quota = (await drive("about", "storageQuota(limit,usage)")).storageQuota;
  const limit = Number(quota?.limit), used = Number(quota?.usage);
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(used) || used < 0 || limit <= used ||
      Math.floor((limit - used) * 0.8) < 100_000_000_000) {
    throw new Error("Confirmed Drive quota cannot support the 100 GB budget with 20% headroom");
  }
  return { headers, folderId };
}

if (import.meta.main) {
  await connectDrive();
  console.log("Drive drive.file scope, private folder access, and account headroom verified");
}
