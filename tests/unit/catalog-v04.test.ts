import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { fixtureRecord, fixtureAsset } from "../fixtures/catalog-v04.ts";
import { registerMetadata, publicHttps, publicMetadata, verifiedReplica } from "../../packages/catalog/model.ts";
import { catalog } from "../../packages/core/catalog.ts";
import { createService } from "../../packages/core/service.ts";
import { annualCoverage, annualScope } from "../../packages/core/annual.ts";

test.each(["file", "bundle", "virtual_store", "hierarchy", "partitions"] as const)("catalogues and describes a %s asset without an annual handler", async kind => {
  const asset = { ...fixtureAsset, kind };
  const metadata = registerMetadata([{ ...fixtureRecord, assets: [asset], item_index: { asset_id: asset.id } }]);
  const service = createService({ ...catalog, metadata });
  expect((await service.search({ q: "future-opaque-model" })).results[0].id).toBe(fixtureRecord.id);
  const output = service.describe({ dataset_id: fixtureRecord.id });
  expect(output.operations).toContain("external_reference");
  expect(output).toMatchObject({ metadata: { item_index: { asset_id: asset.id }, assets: [{ kind }] } });
  expect(JSON.stringify(output)).not.toMatch(/hidden-|storage_id|credential_ref/);
  await expect(service.query({ dataset_id: fixtureRecord.id, entities: ["JPN"], start_year: 2000, end_year: 2000 }))
    .rejects.toMatchObject({ code: "UNSUPPORTED_OPERATION" });
});
test("supports multiple locations and stable IDs when storage changes; blocks reuse and source conflation", () => {
  const other = { ...fixtureAsset, id: "as_fixture02", locations: [{ ...fixtureAsset.locations[0], id: "loc_fixture02", storage_id: "another-store" }] };
  const original = { ...fixtureRecord, assets: [fixtureAsset, other] };
  const moved = { ...original, assets: [{ ...fixtureAsset, locations: [{ ...fixtureAsset.locations[0], storage_id: "backup" }] }, other] };
  expect(publicMetadata(registerMetadata([original, moved]).get(original.id)!).assets.map(asset => asset.id)).toEqual([fixtureAsset.id, other.id]);
  expect(() => registerMetadata([original, { ...original, source_id: "another-source" }])).toThrow();
  expect(() => registerMetadata([{ ...original, status: "withdrawn" }, original])).toThrow();
});
test("checks cryptographic replicas and reevaluates operation rights", async () => {
  const bytes = new TextEncoder().encode("verified artifact");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const replica = { ...fixtureAsset.locations[0], role: "replica" as const, sha256: digest };
  const asset = { ...fixtureAsset, sha256: digest, locations: [
    replica, { ...replica, id: "loc_fixture02", priority: 2 }
  ] };
  registerMetadata([{ ...fixtureRecord, assets: [asset] }]);
  expect(await verifiedReplica(asset, async location => location.id === replica.id ? new TextEncoder().encode("corrupt") : bytes, () => true)).toEqual(bytes);
  await expect(verifiedReplica(asset, async () => bytes, () => false)).rejects.toMatchObject({ code: "LICENSE_RESTRICTED" });
  await expect(verifiedReplica(asset, async () => null, () => true)).rejects.toMatchObject({ code: "NO_DATA" });
  expect(() => registerMetadata([{ ...fixtureRecord, assets: [{ ...asset, locations: [{ ...replica, sha256: "f".repeat(64) }] }] }])).toThrow();
});
test("fails closed for unsupported schema, unknown rights, withdrawn origin and unsafe URL", async () => {
  expect(() => registerMetadata([{ ...fixtureRecord, schema_version: 2 } as never])).toThrow();
  const metadata = registerMetadata([{ ...fixtureRecord, metadata_rights: "unknown" }]);
  const service = createService({ ...catalog, metadata });
  expect((await service.search({ q: "future-opaque-model" })).total).toBe(0);
  expect(() => service.describe({ dataset_id: fixtureRecord.id })).toThrow();
  const disabled = { ...fixtureAsset, locations: [{ ...fixtureAsset.locations[0], status: "revoked" as const }] };
  expect(publicMetadata({ ...fixtureRecord, assets: [disabled] }).effective_capabilities.external_reference).toBe(false);
  for (const link of ["http://data.org", "https://user:secret@data.org", "https://10.1.1.1", "https://[::1]", "https://a.local", "https://data.org/?token=x"]) {
    expect(publicHttps(link)).toBe(false);
  }
});
test("distinguishes zero, explicit null, absent key in collected scope, and uncollected key", () => {
  expect(annualCoverage([["JPN", 2000, 0], ["JPN", 2001, null]], annualScope({ entities: ["JPN"], start_year: 2000, end_year: 2003 }),
    [{ entities: ["JPN"], start: 2000, end: 2002 }])).toEqual({ numeric: 1, explicit_null: 1, absent_at_source: 1, uncollected: 1 });
});
