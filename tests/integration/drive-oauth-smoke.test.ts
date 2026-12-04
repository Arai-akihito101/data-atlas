import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const folderId = "fixture_folder_001";
const fileId = "fixture_probe_001";
const driveScope = "https://www.googleapis.com/auth/drive.file";
const folderPath = "/drive/v3/files/" + folderId;
const probePath = "/drive/v3/files/" + fileId;
const uploadPath = "/upload/drive/v3/files";

type Scenario = "valid" | "broadScope" | "sharedFolder" | "lowQuota" | "sharedProbe" | "badReadback";

function mockGoogle(scenario: Scenario) {
  const calls: string[] = [];
  let probe: Buffer;
  const mockedFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input.toString());
    calls.push(url.pathname + (url.searchParams.has("alt") ? "?alt=media" : ""));
    expect(init?.redirect).toBe("error");

    if (url.href === "https://oauth2.googleapis.com/token") {
      expect(init?.method).toBe("POST");
      expect((init?.body as URLSearchParams).get("scope")).toBe(driveScope);
      return Response.json({ access_token: "fixture-access", scope: scenario === "broadScope" ? driveScope + " https://www.googleapis.com/auth/drive" : driveScope });
    }

    expect(url.origin).toBe("https://www.googleapis.com");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-access");
    if (url.pathname === folderPath) {
      return Response.json({ mimeType: "application/vnd.google-apps.folder", ownedByMe: true,
        shared: scenario === "sharedFolder", trashed: false, capabilities: { canListChildren: true, canAddChildren: true } });
    }
    if (url.pathname === "/drive/v3/about") {
      return Response.json({ storageQuota: { limit: "200000000000", usage: scenario === "lowQuota" ? "100000000000" : "10000" } });
    }
    if (url.pathname === uploadPath) {
      expect(init?.method).toBe("POST");
      expect(url.searchParams.get("uploadType")).toBe("multipart");
      const boundary = new Headers(init?.headers).get("content-type")?.split("boundary=")[1];
      expect(boundary).toBeTruthy();
      const [, meta, media] = Buffer.from(init?.body as Uint8Array).toString("utf8").split("--" + boundary);
      const info = JSON.parse(meta.trim().split("\r\n\r\n")[1]);
      expect(info).toMatchObject({ parents: [folderId], appProperties: { data_atlas_oauth_probe: "1" } });
      probe = Buffer.from(media.split("\r\n\r\n")[1].slice(0, -2));
      return Response.json({ id: fileId });
    }
    if (url.pathname === probePath && !url.searchParams.has("alt")) {
      return Response.json({ ownedByMe: true, shared: scenario === "sharedProbe", trashed: false,
        parents: [folderId], size: String(probe.length) });
    }
    if (url.pathname === probePath && url.searchParams.get("alt") === "media") {
      const body = Buffer.from(probe);
      if (scenario === "badReadback") body[0] ^= 1;
      return new Response(new Uint8Array(body));
    }
    throw new Error("Unexpected mock request " + url.pathname);
  });
  vi.stubGlobal("fetch", mockedFetch);
  return calls;
}

describe("Drive OAuth round trip with no network or secrets", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("ATLAS_DRIVE_FOLDER_ID", folderId);
    vi.stubEnv("ATLAS_DRIVE_CLIENT_ID", "fixture-client");
    vi.stubEnv("ATLAS_DRIVE_CLIENT_SECRET", "fixture-secret");
    vi.stubEnv("ATLAS_DRIVE_REFRESH_TOKEN", "fixture-refresh");
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", undefined);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("checks private folder, uploads the fixture and verifies exact bytes", async () => {
    const calls = mockGoogle("valid");
    await import("../../scripts/drive-oauth-smoke.ts");
    expect(calls).toEqual(["/token", folderPath, "/drive/v3/about", uploadPath, probePath, probePath + "?alt=media"]);
  });

  it.each([
    ["broadScope", "Drive OAuth must grant only drive.file", 1],
    ["sharedFolder", "Drive app must have access to an owner-only writable folder", 2],
    ["lowQuota", "Confirmed Drive quota cannot support the 100 GB budget with 20% headroom", 3],
  ] as const)("stops before writing for %s", async (scenario, message, numberOfCalls) => {
    const calls = mockGoogle(scenario);
    await expect(import("../../scripts/drive-oauth-smoke.ts")).rejects.toThrow(message);
    expect(calls).toHaveLength(numberOfCalls);
    expect(calls).not.toContain(uploadPath);
  });

  it("does not read the content of a shared probe", async () => {
    const calls = mockGoogle("sharedProbe");
    await expect(import("../../scripts/drive-oauth-smoke.ts")).rejects.toThrow("Drive readback did not confirm the private probe");
    expect(calls.at(-1)).toBe(probePath);
    expect(calls).not.toContain(probePath + "?alt=media");
  });

  it("rejects changed contents even when the byte length is unchanged", async () => {
    const calls = mockGoogle("badReadback");
    await expect(import("../../scripts/drive-oauth-smoke.ts")).rejects.toThrow("Drive probe readback differs");
    expect(calls.at(-1)).toBe(probePath + "?alt=media");
  });
});
