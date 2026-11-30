import { mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { AtlasError, readBounded } from "../core/errors.ts";
import { LocalStore } from "./local.ts";

export const metrics = ["bytes", "requests", "transfer_bytes", "compute_ms", "quota_units"] as const;
export type Usage = Record<typeof metrics[number], number>;
export interface Evidence {
  provider: string;
  period: string;
  checkedAt: number;
  expiresAt: number;
  periodEndsAt: number;
  automaticChargesPrevented: boolean;
  free: Usage;
  used: Usage;
  forecastOther: Usage;
}
const rejected = () => new AtlasError("BUDGET_EXHAUSTED", "Cloud budget is unknown, disabled, or exhausted");
const amount = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** Must reserve the maximum operation cost before a cloud request. Reservations are conservative. */
export async function reserveCloud(root: string, evidence: Evidence | undefined, cost: Usage, now = Date.now()) {
  if (!evidence || evidence.automaticChargesPrevented !== true || !/^[a-z0-9-]{1,50}$/.test(evidence.provider) ||
      !/^[a-z0-9-]{1,50}$/.test(evidence.period) || !amount(now) || !amount(evidence.checkedAt) ||
      !amount(evidence.expiresAt) || !amount(evidence.periodEndsAt) || evidence.checkedAt > now ||
      evidence.expiresAt <= now || evidence.periodEndsAt <= now || evidence.expiresAt > evidence.periodEndsAt ||
      evidence.expiresAt - evidence.checkedAt > 86400000) throw rejected();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const key = `${evidence.provider}-${evidence.period}`;
  const lock = join(root, key + ".lock");
  const handle = await open(lock, "wx", 0o600).catch(() => { throw rejected(); });
  try {
    const store = new LocalStore(root);
    const body = await store.read(key + ".json");
    const used = body ? JSON.parse(await readBounded(body, 8192)) as Usage : null;
    const booked = {} as Usage;
    for (const metric of metrics) {
      const previous = used === null ? 0 : used[metric];
      const free = evidence.free?.[metric];
      const other = evidence.forecastOther?.[metric];
      const current = evidence.used?.[metric];
      const request = cost?.[metric];
      if (![previous, free, other, current, request].every(amount)) throw rejected();
      const limit = Math.floor(Math.max(0, free - current - other) / 5);
      if (previous + request > limit) throw rejected();
      booked[metric] = previous + request;
    }
    await store.write(key + ".json", new TextEncoder().encode(JSON.stringify(booked)));
  } finally {
    await handle.close();
    await unlink(lock);
  }
}
