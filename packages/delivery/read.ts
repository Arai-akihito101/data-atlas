import { AtlasError, readBounded } from "../core/errors.ts";
import type { Observation } from "../core/types.ts";
import { catalogueBytes, chunkBytes, logicalId, sha256 } from "./model.ts";
import type { Chunk, Delivery, Release, Inventory } from "./model.ts";

export function deliveryReader(read: (path: string) => Promise<ReadableStream<Uint8Array> | null>): Delivery {
  const unavailable = () => new AtlasError("INTERNAL_ERROR", "Verified delivery is unavailable");
  return {
    async current() {
      const body = await read("current");
      if (!body) throw unavailable();
      const current = JSON.parse(await readBounded(body, catalogueBytes)) as { release: Release; revoked: string[]; inventory?: Inventory };
      const { release, revoked } = current;
      if (release?.version !== 1 || !logicalId.test(release.id) || !release.series ||
          !Array.isArray(revoked) || revoked.some(id => typeof id !== "string")) throw unavailable();
      return current;
    },
    async read(chunk: Chunk) {
      if (!logicalId.test(chunk.id) || chunk.id !== chunk.sha256 || chunk.bytes > chunkBytes || chunk.format !== "json" || chunk.version !== 1) throw unavailable();
      const body = await read("chunk/" + chunk.id);
      if (!body) throw unavailable();
      const text = await readBounded(body, chunkBytes);
      const bytes = new TextEncoder().encode(text);
      if (bytes.length !== chunk.bytes || await sha256(bytes) !== chunk.sha256) throw unavailable();
      const decoded = JSON.parse(text) as { dataset_id: string; rows: Observation[] };
      if (decoded.dataset_id !== chunk.dataset_id || !Array.isArray(decoded.rows) || decoded.rows.length !== chunk.rows) throw unavailable();
      let previous = chunk.start - 1;
      for (const row of decoded.rows) {
        if (!Array.isArray(row) || row.length !== 3 || row[0] !== chunk.entity || !Number.isInteger(row[1]) ||
            row[1] <= previous || row[1] > chunk.end || (row[2] !== null && !Number.isFinite(row[2]))) throw unavailable();
        previous = row[1];
      }
      return decoded.rows;
    }
  };
}
