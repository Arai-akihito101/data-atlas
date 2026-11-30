export const datasetId = "^(?:[a-z][a-z0-9-]{1,79}|ds_[a-z0-9]{8,64})$";
export const cursorPattern = "^[A-Za-z0-9_-]{1,256}$";
export const searchProperties = {
  q: { type: "string", maxLength: 120 },
  intent: { enum: ["population", "economy", "labor", "land", "energy", "connectivity"] },
  min_level: { type: "integer", minimum: 0, maximum: 5 },
  license: { enum: ["any", "commercial_redistributable"] },
  limit: { type: "integer", minimum: 1, maximum: 100 },
  cursor: { type: "string", pattern: cursorPattern }
} as const;
export const queryProperties = {
  dataset_id: { type: "string", pattern: datasetId },
  entities: { type: "array", minItems: 1, maxItems: 30, uniqueItems: true, items: { type: "string", pattern: "^[A-Z]{3}$" } },
  start_year: { type: "integer", minimum: 1900, maximum: 2100 },
  end_year: { type: "integer", minimum: 1900, maximum: 2100 },
  limit: { type: "integer", minimum: 1, maximum: 1000 },
  cursor: { type: "string", pattern: cursorPattern }
} as const;
export const queryRequired = ["dataset_id", "entities", "start_year", "end_year"];

export const multiQueryProperties = {
  dataset_ids: { type: "array", minItems: 2, maxItems: 5, uniqueItems: true, items: { type: "string", pattern: datasetId } },
  entities: queryProperties.entities,
  start_year: queryProperties.start_year,
  end_year: queryProperties.end_year,
  limit: queryProperties.limit,
  cursor: queryProperties.cursor
} as const;
export const multiQueryRequired = ["dataset_ids", "entities", "start_year", "end_year"];
export const isMultiQuery = (input: unknown) => !!input && typeof input === "object" && Object.hasOwn(input, "dataset_ids");
