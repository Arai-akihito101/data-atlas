export interface ObjectInfo { key: string; bytes: number }
export interface ObjectStore {
  stat(key: string): Promise<ObjectInfo | null>;
  read(key: string): Promise<ReadableStream<Uint8Array> | null>;
  write(key: string, body: Uint8Array | ReadableStream<Uint8Array>): Promise<{ bytes: number; sha256: string }>;
  list(prefix: string, options?: { after?: string; limit?: number }): Promise<{ items: ObjectInfo[]; next: string | null }>;
  remove(key: string): Promise<void>;
  verify(key: string, sha256: string): Promise<boolean>;
}
