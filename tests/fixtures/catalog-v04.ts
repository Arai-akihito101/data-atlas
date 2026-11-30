import type { Asset, MetadataRecord } from "../../packages/catalog/model.ts";

export const fixtureAsset: Asset = {
  id: "as_fixture01", version: "v1", kind: "file", format_id: "fictional-wire-format", rights: "allowed",
  sha256: "0".repeat(64), locations: [{
    id: "loc_fixture01", role: "origin", status: "active", storage_id: "upstream", object: "hidden-object-path",
    priority: 1, credential_ref: "hidden-credential-reference",
    access: { protocol: "https", operation: "external_reference", url: "https://www.earthdata.nasa.gov/data", rights: "allowed" }
  }]
};
export const fixtureRecord: MetadataRecord = {
  schema_version: 1, id: "ds_fixture01", source_id: "fictional-source", source_identifier: "example-collection",
  source_url: "https://www.earthdata.nasa.gov/", rights_url: "https://www.earthdata.nasa.gov/about",
  data_model: "future-opaque-model", status: "active", metadata_rights: "allowed",
  titles: { en: "Example reference", ja: "参照サンプル" }, descriptions: { en: "Synthetic catalogue fixture" },
  assets: [fixtureAsset], domain_metadata: { "geo:annotation": { nested: { private_note: "hidden-nested-secret" } } }
};
