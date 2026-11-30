export const codes = {
  INVALID_PARAMETER: 400, UNSUPPORTED_OPERATION: 422, INCOMPATIBLE_DATASETS: 422, DATASET_NOT_FOUND: 404, NO_DATA: 404,
  LICENSE_RESTRICTED: 403, UPSTREAM_RATE_LIMITED: 429,
  UPSTREAM_UNAVAILABLE: 502, UPSTREAM_SCHEMA_CHANGED: 502,
  RESPONSE_TOO_LARGE: 413, BUDGET_EXHAUSTED: 429, INTERNAL_ERROR: 500
} as const;

export class AtlasError extends Error {
  readonly code: keyof typeof codes;
  constructor(code: keyof typeof codes, message: string) {
    super(message);
    this.code = code;
  }
}

export function failure(error: unknown) {
  const known = error instanceof AtlasError ? error : new AtlasError("INTERNAL_ERROR", "Unexpected server error");
  return { status: codes[known.code], body: { status: "error", complete: false, error: { code: known.code, message: known.message } } };
}

export async function readBounded(body: ReadableStream<Uint8Array> | null, max: number) {
  if (!body) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      bytes += chunk.value.byteLength;
      if (bytes > max) {
        await reader.cancel();
        throw new AtlasError("RESPONSE_TOO_LARGE", "Body exceeds byte limit");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}
