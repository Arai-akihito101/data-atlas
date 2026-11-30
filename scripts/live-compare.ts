import { compareScopes } from "./compare-scopes.ts";
import type { Scope } from "./compare-scopes.ts";
import { readFile } from "node:fs/promises";
import { configuredTransport } from "../packages/connector-runtime/transport.ts";
import { validateRegistry } from "./validate.ts";
import { withCollectionLock } from "./live-lock.ts";
import { localDelivery } from "../packages/delivery/local.ts";
import { validatePlan } from "./collection-plan.ts";
import type { Observation } from "../packages/core/types.ts";

await withCollectionLock(async () => {
  const { datasets, snapshots, connector } = validateRegistry();
  const planPath = process.env.ATLAS_COLLECTION_PLAN;
  const scopes: Scope[] = [];
  const { delivery } = localDelivery();
  if (planPath) {
    const { release, revoked } = await delivery.current();
    const plan = validatePlan(JSON.parse(await readFile(planPath, "utf8")), id => !revoked.includes(id) &&
      Object.hasOwn(release.series, id) && datasets.some(item => item.id === id && item.capabilities.licensed));
    for (const unit of plan) {
      const entry = release.series[unit.dataset];
      const rows: Observation[] = [];
      for (const chunk of await delivery.chunks!(entry)) if (unit.region.some(region => region >= chunk.entity && region <= (chunk.last_entity ?? chunk.entity)) && chunk.start <= unit.end && chunk.end >= unit.start) {
        rows.push(...(await delivery.read(chunk)).filter(row => unit.region.includes(row[0]) && row[1] >= unit.start && row[1] <= unit.end));
      }
      scopes.push({ id: unit.id, code: datasets.find(item => item.id === unit.dataset)!.code, entities: unit.region,
        start: unit.start, end: unit.end, revision: entry.provenance.source_updated_at, rows });
    }
  } else {
    for (const [id, snapshot] of Object.entries(snapshots)) {
      const years = snapshot.rows.map(row => row[1]);
      scopes.push({ id, code: datasets.find(item => item.id === id)!.code, entities: Object.keys(snapshot.entities),
        start: Math.min(...years), end: Math.max(...years), revision: snapshot.provenance.source_updated_at, rows: snapshot.rows });
    }
  }
  const report = await compareScopes(scopes, connector, configuredTransport());
  console.log(JSON.stringify(report, null, 2));
});
