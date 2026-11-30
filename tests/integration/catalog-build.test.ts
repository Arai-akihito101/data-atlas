import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { catalog } from "../../packages/core/catalog.ts";
import { fixtureRecord } from "../fixtures/catalog-v04.ts";

test("synthetic catalogue and secret test labels are excluded from Worker and Web bundles", () => {
  expect(catalog.metadata?.has(fixtureRecord.id)).toBe(false);
  for (const file of ["dist/worker.js", "dist/web/app.js"]) {
    expect(readFileSync(file, "utf8")).not.toMatch(/ds_fixture01|hidden-nested-secret|bench-v04-/);
  }
});
