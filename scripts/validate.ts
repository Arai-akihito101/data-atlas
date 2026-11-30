import { registerMetadata } from "../packages/catalog/model.ts";
import { Ajv } from "ajv";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { deepEqual, ok } from "node:assert/strict";
import { assertTarget } from "../packages/connector-runtime/transport.ts";
import { canDistribute } from "../packages/license-engine/index.ts";
import type { Catalog } from "../packages/core/types.ts";

const root = new URL("../", import.meta.url);
function read(path: string) {
  return JSON.parse(readFileSync(new URL(path, root), "utf8"));
}
const ajv = new Ajv({ strict: true, strictTuples: true, allErrors: true });
function validate(name: string, value: unknown) {
  const schema = ajv.compile(read(`schemas/${name}.schema.json`));
  if (!schema(value)) throw new Error(`${name}: ${ajv.errorsText(schema.errors)}`);
}
export function validateRegistry() {
  registerMetadata(read("registry/catalog-v04.json"));
  const eurostatSource = read("registry/sources/eurostat.json");
  const eurostatDatasets: Catalog["datasets"] = read("registry/datasets/eurostat.json");
  const eurostatLicenses: Catalog["baseLicense"][] = read("registry/licenses/eurostat.json");
  validate("source", eurostatSource);
  validate("dataset", eurostatDatasets);
  validate("license", eurostatLicenses);
  for (const dataset of eurostatDatasets) {
    ok(dataset.source_id === eurostatSource.id && dataset.connector_id === "eurostat-statistics" &&
      dataset.capabilities.licensed === (canDistribute(eurostatLicenses.find(license => license.id === eurostatSource.license_id)) &&
        canDistribute(eurostatLicenses.find(license => license.id === dataset.license_id))));
  }
  const source = read("registry/sources/world-bank.json");
  const connector = read("registry/connectors/world-bank-wdi.json");
  const datasets: Catalog["datasets"] = read("registry/datasets/world-bank.json");
  const licenses: Catalog["baseLicense"][] = read("registry/licenses/world-bank.json");
  const mappings: { dataset_id: string }[] = read("registry/mappings/world-bank.json");
  const snapshots: Catalog["snapshots"] = read("data/snapshots.json");
  for (const [name, value] of Object.entries({ source, connector, dataset: datasets, license: licenses, mapping: mappings })) validate(name, value);
  ok(connector.source_id === source.id && connector.license_id === source.license_id);
  for (const fixture of connector.fixtures as string[]) ok(existsSync(new URL(fixture, root)));
  const datasetMap = new Map(datasets.map(dataset => [dataset.id, dataset]));
  const licenseMap = new Map(licenses.map(license => [license.id, license]));
  ok(datasetMap.size === datasets.length && licenseMap.size === licenses.length);
  const base = licenseMap.get(source.license_id);
  ok(base);
  deepEqual(mappings.map(m => m.dataset_id).sort(), [...datasetMap.keys()].sort());
  for (const dataset of datasets) {
    ok(dataset.source_id === source.id && dataset.connector_id === connector.id && licenseMap.has(dataset.license_id));
    ok(dataset.level <= 2 && !dataset.capabilities.normalized);
    ok(dataset.capabilities.licensed === (canDistribute(base) && canDistribute(licenseMap.get(dataset.license_id)!)));
  }
  for (const [id, snapshot] of Object.entries(snapshots)) {
    validate("snapshot", snapshot);
    const dataset = datasetMap.get(id);
    ok(dataset && snapshot.dataset_id === id && dataset.kind === snapshot.kind && dataset.capabilities.licensed);
    const expected = createHash("sha256").update(JSON.stringify(snapshot.provenance.pages.map(page => page.sha256))).digest("hex");
    ok(expected === snapshot.provenance.sha256);
    for (const url of [snapshot.provenance.source_url, ...snapshot.provenance.pages.map(page => page.url)]) assertTarget(new URL(url));
    ok(snapshot.rows.some(row => row[2] !== null));
    let previous = "";
    for (const [entity, year] of snapshot.rows) {
      const key = entity + year;
      ok(key > previous && Object.hasOwn(snapshot.entities, entity));
      previous = key;
    }
  }
  return { connector, datasets, licenseMap, base, snapshots };
}
if (import.meta.main) {
  validateRegistry();
  console.log("Registry schemas, references and snapshot invariants valid");
}
