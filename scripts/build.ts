import { bootstrap } from "./release.ts";
import { withCollectionLock } from "./live-lock.ts";
import { build } from "esbuild";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { openapi } from "./openapi.ts";

await withCollectionLock(bootstrap);
await mkdir("dist/web", { recursive: true });
await Promise.all([
  build({ entryPoints: ["apps/api/worker.ts"], outfile: "dist/worker.js", bundle: true, platform: "browser", format: "esm", target: "es2024" }),
  build({ entryPoints: ["apps/web/app.ts"], outfile: "dist/web/app.js", bundle: true, platform: "browser", format: "esm", target: "es2022" }),
  ...["index.html", "style.css", "_headers"].map(name => copyFile(`apps/web/${name}`, `dist/web/${name}`)),
  writeFile("dist/web/openapi.json", JSON.stringify(openapi, null, 2) + "\n")
]);
