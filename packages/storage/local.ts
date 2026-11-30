import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { constants } from "node:fs";
import type { ObjectInfo, ObjectStore } from "./index.ts";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export class LocalStore implements ObjectStore {
  readonly root: string;
  constructor(root: string) { this.root = resolve(root); }
  async path(key: string) {
    if (!/^[a-z0-9][a-z0-9._/-]{0,479}$/.test(key) || key.split("/").some(part => !/^[a-z0-9][a-z0-9._-]*$/.test(part))) throw new Error("Invalid object key");
    let path = this.root;
    for (const part of ["", ...key.split("/")]) {
      path = join(path, part);
      const info = await lstat(path).catch(error => { if (!missing(error)) throw error; return null; });
      if (info?.isSymbolicLink()) throw new Error("Symbolic links are forbidden in an object store");
    }
    return path;
  }
  async stat(key: string) {
    try {
      const info = await lstat(await this.path(key));
      return info.isFile() ? { key, bytes: info.size } : null;
    } catch (error) { if (missing(error)) return null; throw error; }
  }
  async read(key: string) {
    try {
      const file = await open(await this.path(key), constants.O_RDONLY | constants.O_NOFOLLOW);
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = new Uint8Array(64 * 1024);
            const { bytesRead } = await file.read(chunk);
            if (bytesRead) controller.enqueue(chunk.subarray(0, bytesRead));
            else { await file.close(); controller.close(); }
          } catch (error) { await file.close(); controller.error(error); }
        },
        cancel: () => file.close()
      });
    } catch (error) { if (missing(error)) return null; throw error; }
  }
  async write(key: string, body: Uint8Array | ReadableStream<Uint8Array>) {
    const path = await this.path(key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = join(dirname(path), `.write-${randomUUID()}`);
    const hash = createHash("sha256");
    let bytes = 0;
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        const source = body instanceof Uint8Array ? [body] : body;
        for await (const chunk of source) {
          hash.update(chunk);
          bytes += chunk.length;
          let offset = 0;
          while (offset < chunk.length) offset += (await file.write(chunk, offset)).bytesWritten;
        }
        await file.sync();
      } finally { await file.close(); }
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
    return { bytes, sha256: hash.digest("hex") };
  }
  async list(prefix: string, { after = "", limit = 100 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("Invalid page size");
    const start = prefix.replace(/\/$/, "");
    const root = start ? await this.path(start) : this.root;
    const items: ObjectInfo[] = [];
    const walk = async (directory: string, key: string) => {
      const entries = await readdir(directory, { withFileTypes: true }).catch(error => { if (!missing(error)) throw error; return []; });
      entries.sort((a, b) => {
        const x = a.name + (a.isDirectory() ? "/" : "");
        const y = b.name + (b.isDirectory() ? "/" : "");
        return x < y ? -1 : x > y ? 1 : 0;
      });
      for (const entry of entries) {
        if (items.length > limit) return;
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const child = key ? key + "/" + entry.name : entry.name;
        if (entry.isDirectory()) {
          if (!after || child + "/" > after || after.startsWith(child + "/")) await walk(join(directory, entry.name), child);
        } else if (entry.isFile() && child > after) {
          const item = await this.stat(child);
          if (item) items.push(item);
        }
      }
    };
    await walk(root, start);
    const more = items.length > limit;
    if (more) items.pop();
    return { items, next: more ? items.at(-1)!.key : null };
  }
  async remove(key: string) { await rm(await this.path(key), { force: true }); }
  async verify(key: string, sha256: string) {
    const body = await this.read(key);
    if (!body) return false;
    const hash = createHash("sha256");
    for await (const chunk of body) hash.update(chunk);
    return hash.digest("hex") === sha256;
  }
}
