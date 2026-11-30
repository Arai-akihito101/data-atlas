import { AtlasError, readBounded } from "../core/errors.ts";
import { decodeCompact } from "./codec.ts";
import type { Observation } from "../core/types.ts";
import { catalogueBytes, chunkBytes, logicalId, sha256 } from "./model.ts";
import type { Chunk, Delivery, Release, Inventory } from "./model.ts";

export function deliveryReader(read: (path: string) => Promise<ReadableStream<Uint8Array> | null>): Delivery {
  const unavailable = () => new AtlasError("INTERNAL_ERROR", "Verified delivery is unavailable");
  async function verified(path: string, digest: string, limit: number, expected?: number) {
    if (!logicalId.test(digest)) throw unavailable();
    const body = await read(path + "/" + digest);
    if (!body) throw unavailable();
    const text = await readBounded(body, limit);
    const bytes = new TextEncoder().encode(text);
    if ((expected !== undefined && bytes.length !== expected) || await sha256(bytes) !== digest) throw unavailable();
    return JSON.parse(text);
  }
  return {
    async current() {
      const body = await read("current");
      if (!body) throw unavailable();
      const current = JSON.parse(await readBounded(body, catalogueBytes)) as { release: Release; revoked: string[]; inventory?: Inventory };
      const { release, revoked } = current;
      if ((release?.version !== 1 && release?.version !== 2) || !logicalId.test(release.id) || !release.series ||
          !Array.isArray(revoked) || revoked.some(id => typeof id !== "string")) throw unavailable();
      if (release.version === 2 && Object.values(release.series).some(entry =>
        !entry || !logicalId.test(entry.manifest ?? "") || entry.chunks?.length !== 0)) throw unavailable();
      return current;
    },
    async chunks(entry) {
      if (!entry.manifest) return entry.chunks;
      const manifest = await verified("manifest", entry.manifest, catalogueBytes);
      if (manifest?.version !== 1 || !Array.isArray(manifest.chunks)) throw unavailable();
      return manifest.chunks;
    },
    async read(chunk: Chunk) {
      if (chunk.id !== chunk.sha256 || !Number.isSafeInteger(chunk.bytes) || chunk.bytes < 1 || chunk.bytes > chunkBytes ||
          !["json", "compact-json"].includes(chunk.format) || chunk.version !== 1) throw unavailable();
      const decoded = await verified("chunk", chunk.id, chunkBytes, chunk.bytes);
      if (decoded?.dataset_id !== chunk.dataset_id) throw unavailable();
      const rows: Observation[] = chunk.format === "compact-json" ? decodeCompact(decoded.blocks) : decoded.rows;
      if (!Array.isArray(rows) || rows.length !== chunk.rows) throw unavailable();
      let previous = "";
      for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 3 || typeof row[0] !== "string" || !/^[A-Z]{3}$/.test(row[0]) ||
            row[0] < chunk.entity || row[0] > (chunk.last_entity ?? chunk.entity) || !Number.isInteger(row[1]) ||
            row[1] < chunk.start || row[1] > chunk.end || (row[2] !== null && !Number.isFinite(row[2])) ||
            row[0] + row[1] <= previous) throw unavailable();
        previous = row[0] + row[1];
      }
      return rows;
    }
  };
}
