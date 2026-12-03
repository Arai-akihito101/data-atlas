import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { parseArgs } from "node:util";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { spawnSync, spawn } from "node:child_process";

const scope = "https://www.googleapis.com/auth/drive.file";
const existingFolder = "1ULW3Mu5PB3Fv3Td7K79Y5pzMBtXvkwKW";
const repo = "Arai-akihito101/data-atlas";
const environment = "data-atlas-drive";
const fallbackName = "DATA ATLAS App Backups";
const folderFields = "id,mimeType,trashed,shared,ownedByMe,capabilities(canListChildren,canAddChildren)";

function gh(args, input) {
  // Credentials travel only through stdin. Never echo GitHub diagnostics or arguments.
  const result = spawnSync("gh", args, { input, encoding: "utf8", windowsHide: true, timeout: 30000,
    stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, GH_DEBUG: "", GH_PROMPT_DISABLED: "1" } });
  return result.status === 0 ? result.stdout : null;
}

function protectedEnvironment() {
  const path = "repos/" + repo + "/environments/" + environment;
  const settings = gh(["api", "--hostname", "github.com", path]);
  const policies = gh(["api", "--hostname", "github.com", "--paginate", "--slurp", path + "/deployment-branch-policies"]);
  if (!settings || !policies) throw new Error("Authenticate GitHub CLI and verify access to the protected environment.");
  const rules = JSON.parse(policies).flatMap(page => page.branch_policies);
  if (!JSON.parse(settings).deployment_branch_policy?.custom_branch_policies ||
      rules.length !== 1 || rules[0].name !== "main" || rules[0].type !== "branch") {
    throw new Error("The data-atlas-drive environment must allow only the main branch.");
  }
}

async function browserCode(clientId, verifier) {
  const state = randomBytes(32).toString("base64url");
  let finish, fail;
  const session = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  const server = createServer((req, res) => {
    let url;
    try { url = new URL(req.url ?? "/", "http://127.0.0.1"); }
    catch { res.writeHead(400).end("Invalid callback"); return; }
    const received = Buffer.from(url.searchParams.get("state") ?? "");
    const expected = Buffer.from(state);
    if (req.method !== "GET" || req.headers.host !== new URL(redirect).host || url.pathname !== "/oauth2callback" ||
      received.length !== expected.length || !timingSafeEqual(received, expected)) {
      res.writeHead(400, { "Cache-Control": "no-store" }).end("Invalid callback");
      return;
    }
    const code = url.searchParams.get("code");
    const ok = !url.searchParams.has("error") && !!code;
    res.writeHead(ok ? 200 : 400, { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" })
      .end(ok ? "Google authorization received. You can close this tab." : "Authorization was cancelled.", () => {
        if (ok) finish(code);
        else fail(new Error("Google authorization was cancelled."));
      });
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  let redirect;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  redirect = "http://127.0.0.1:" + server.address().port + "/oauth2callback";
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", scope,
    state, code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    access_type: "offline", prompt: "consent", include_granted_scopes: "false" }).toString();
  const timer = setTimeout(() => fail(new Error("Google authorization timed out.")), 300000);
  try {
    const browser = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Start-Process $env:ATLAS_GOOGLE_AUTH_URL"], {
      env: { ...process.env, ATLAS_GOOGLE_AUTH_URL: auth.href }, stdio: "ignore", windowsHide: true
    });
    browser.once("error", () => fail(new Error("Could not open the default browser.")));
    browser.once("exit", code => { if (code !== 0) fail(new Error("Could not open the default browser.")); });
    return { code: await session, redirect };
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
  }
}

async function googleToken(fields) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000), body: new URLSearchParams(fields)
  });
  if (!response.ok) throw new Error("Google rejected token exchange. Verify the desktop OAuth client and consent settings.");
  return response.json();
}

function privateFolder(item) {
  return item.mimeType === "application/vnd.google-apps.folder" && item.ownedByMe === true &&
    item.shared === false && item.trashed === false && item.capabilities?.canAddChildren === true &&
    item.capabilities?.canListChildren === true;
}

async function verifyFolder(token, preferred) {
  async function call(path, query, metadata) {
    const url = new URL("https://www.googleapis.com/drive/v3/" + path);
    url.search = new URLSearchParams(query).toString();
    return fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000), method: metadata ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, ...(metadata ? { "Content-Type": "application/json" } : {}) },
      body: metadata && JSON.stringify(metadata) });
  }
  const existing = await call("files/" + preferred, { fields: folderFields });
  if (existing.ok) {
    const folder = await existing.json();
    if (!privateFolder(folder)) throw new Error("The selected Drive folder is not an owner-only writable folder.");
    return { id: preferred, created: false, fallback: preferred !== existingFolder };
  }
  if (existing.status !== 404) throw new Error("Drive folder access check failed. Verify the signed-in account and API permissions.");
  const list = await call("files", {
    q: "trashed = false and 'root' in parents and appProperties has { key='data_atlas_backup' and value='1' }",
    fields: "nextPageToken,files(" + folderFields + ")", pageSize: "100"
  });
  if (!list.ok) throw new Error("Could not check for an existing app backup folder.");
  const matches = await list.json();
  if (matches.nextPageToken || matches.files?.length > 1) throw new Error("Multiple app backup folders require manual review.");
  if (matches.files?.length === 1) {
    const [folder] = matches.files;
    if (!privateFolder(folder)) throw new Error("The existing app backup folder is not private and writable.");
    return { id: folder.id, created: false, fallback: true };
  }
  const created = await call("files", { fields: "id" }, {
    name: fallbackName, mimeType: "application/vnd.google-apps.folder", parents: ["root"],
    appProperties: { data_atlas_backup: "1" }
  });
  if (!created.ok) throw new Error("Could not create the private app backup folder.");
  const { id } = await created.json();
  if (!/^[A-Za-z0-9_-]{10,128}$/.test(id ?? "")) throw new Error("Drive did not return a valid folder ID.");
  const readback = await call("files/" + id, { fields: folderFields });
  if (!readback.ok || !privateFolder(await readback.json())) throw new Error("App folder privacy or write access could not be confirmed.");
  return { id, created: true, fallback: true };
}

try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { "folder-id": { type: "string" } } });
  const preferred = values["folder-id"] ?? existingFolder;
  if (process.platform !== "win32" || positionals.length !== 1 || !/^[A-Za-z0-9_-]{10,128}$/.test(preferred)) {
    throw new Error("Run Connect-AtlasDrive.ps1 on Windows.");
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("TLS verification is required.");
  protectedEnvironment();
  const [path] = positionals;
  const info = await stat(path);
  if (!info.isFile() || info.size > 64 * 1024) throw new Error("Select a valid Google Desktop client JSON.");
  let client;
  try { client = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, "")).installed; } catch {}
  if (!client || !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(client.client_id ?? "") ||
      typeof client.client_secret !== "string" || !client.client_secret) {
    throw new Error("Select a valid Google Desktop client JSON.");
  }
  const verifier = randomBytes(48).toString("base64url");
  const { code, redirect } = await browserCode(client.client_id, verifier);
  const identity = { client_id: client.client_id, client_secret: client.client_secret };
  const granted = await googleToken({ ...identity, code, redirect_uri: redirect, code_verifier: verifier, grant_type: "authorization_code" });
  if (granted.scope !== scope || !granted.refresh_token) throw new Error("Google did not grant an offline drive.file-only token.");
  const renewed = await googleToken({ ...identity, refresh_token: granted.refresh_token, scope, grant_type: "refresh_token" });
  if (renewed.scope !== scope || !renewed.access_token) throw new Error("The offline token could not be verified as drive.file-only.");
  const folder = await verifyFolder(renewed.access_token, preferred);
  for (const [key, value] of Object.entries({
    ATLAS_DRIVE_CLIENT_ID: client.client_id, ATLAS_DRIVE_CLIENT_SECRET: client.client_secret,
    ATLAS_DRIVE_REFRESH_TOKEN: granted.refresh_token, ATLAS_DRIVE_FOLDER_ID: folder.id
  })) {
    if (gh(["secret", "set", key, "--repo", "github.com/" + repo, "--env", environment], value) === null) {
      throw new Error("GitHub rejected a secret update. Review environment access, then rerun before dispatching any jobs.");
    }
  }
  console.log(folder.fallback ? (folder.created ? "Private app backup folder created." : "Using the existing private app backup folder.") :
    "Existing DATA ATLAS folder access verified.");
  console.log("Drive credentials registered in GitHub environment data-atlas-drive.");
  if (gh(["workflow", "run", "drive-oauth-smoke.yml", "--repo", "github.com/" + repo, "--ref", "main"]) === null) {
    console.log("Run the DATA ATLAS Drive round trip workflow on main once it is available.");
  } else {
    console.log("GitHub Actions Drive round-trip trial requested.");
  }
} catch (error) {
  // Fixed messages only. Avoid printing errors from parsers, fetch or subprocesses.
  const known = error instanceof Error && /^(?:Authenticate GitHub CLI|The data-atlas-drive|Google authorization|Could not open the default|Google rejected token|The selected Drive|Drive folder access|Could not check for an existing|Multiple app backup|The existing app backup|Could not create the private|Drive did not return|App folder privacy|Run Connect-AtlasDrive|TLS verification|Select a valid Google Desktop|Google did not grant|The offline token|GitHub rejected a secret)/.test(error.message);
  console.error(known ? error.message : "DATA ATLAS Drive setup failed. Check local prerequisites and network access.");
  process.exitCode = 1;
}
