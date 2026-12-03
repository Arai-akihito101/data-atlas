import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connectDrive } from "./drive-oauth-preflight.ts";

const { headers, folderId } = await connectDrive();
const origin = "https://www.googleapis.com";
const content = Buffer.from("DATA ATLAS OAuth round-trip test\n" + randomBytes(24).toString("hex") + "\n");
const boundary = "atlas_" + randomBytes(16).toString("hex");
const metadata = { name: "data-atlas-oauth-check-" + new Date().toISOString().slice(0, 10) + ".txt",
  parents: [folderId], appProperties: { data_atlas_oauth_probe: "1" } };
const body = Buffer.concat([
  Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: text/plain\r\n\r\n`),
  content, Buffer.from(`\r\n--${boundary}--\r\n`)
]);
const upload = await fetch(origin + "/upload/drive/v3/files?uploadType=multipart&fields=id", {
  method: "POST", headers: { ...headers, "content-type": "multipart/related; boundary=" + boundary },
  body, redirect: "error", signal: AbortSignal.timeout(20000)
});
if (!upload.ok) throw new Error("Drive write trial rejected with HTTP " + upload.status);
const { id } = await upload.json();
if (typeof id !== "string" || !/^[A-Za-z0-9_-]{10,128}$/.test(id)) throw new Error("Invalid Drive write receipt");
const file = origin + "/drive/v3/files/" + id;
const get = (query: string) => fetch(file + query, { headers, redirect: "error", signal: AbortSignal.timeout(20000) });
const status = await get("?fields=parents,shared,ownedByMe,trashed,size");
if (!status.ok) throw new Error("Drive metadata readback failed");
const item = await status.json();
if (item.ownedByMe !== true || item.shared !== false || item.trashed !== false ||
    !Array.isArray(item.parents) || !item.parents.includes(folderId) || Number(item.size) !== content.length) {
  throw new Error("Drive readback did not confirm the private probe");
}
const data = await get("?alt=media");
if (!data.ok || !data.body) throw new Error("Drive content readback failed");
const chunks: Uint8Array[] = [];
let bytes = 0;
for await (const chunk of data.body) {
  bytes += chunk.byteLength;
  if (bytes > content.length) throw new Error("Drive probe readback exceeds expected size");
  chunks.push(chunk);
}
assert.ok(Buffer.concat(chunks).equals(content), "Drive probe readback differs");
console.log("drive.file connection, private write and exact readback verified");
