import { open, unlink } from "node:fs/promises";
import { AtlasError } from "../packages/core/errors.ts";

const lock = new URL("../.atlas-collection.lock", import.meta.url);

export async function withCollectionLock<T>(run: () => Promise<T>): Promise<T> {
  const handle = await open(lock, "wx").catch(error => {
    if (error.code === "EEXIST") throw new AtlasError("BUDGET_EXHAUSTED", "Collection lock is held");
    throw error;
  });
  try {
    return await run();
  } finally {
    await handle.close();
    await unlink(lock);
  }
}
