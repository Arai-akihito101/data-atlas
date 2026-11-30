import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { localDelivery } from "../../packages/delivery/local.ts";
import { releasedService } from "../../packages/delivery/service.ts";
import { AtlasError, failure } from "../../packages/core/errors.ts";
import { datasetId, queryProperties, queryRequired, searchProperties, multiQueryProperties, multiQueryRequired, isMultiQuery } from "../../packages/core/inputs.ts";

const { delivery } = localDelivery();
const server = new Server({ name: "data-atlas", version: "0.4.0" }, { capabilities: { tools: {} } });
const tools = [
  {
    name: "search_datasets",
    description: "Find datasets before choosing an ID. No required arguments. Returns a ranked, paginated catalog with integration level and capabilities. Supports Japanese and English keywords, intent, level and license filters, maximum 100 entries per page. Does not return observations or use external search. For INVALID_PARAMETER, correct filters or clear the cursor.",
    inputSchema: { type: "object" as const, additionalProperties: false, properties: searchProperties }
  },
  {
    name: "describe_dataset",
    description: "Check definition, unit, regions, coverage and license before fetching. Requires dataset_id from search. Returns source metadata, last successful retrieval and available operations. Does not fetch observations or resolve join keys. For DATASET_NOT_FOUND, search for the stable dataset ID.",
    inputSchema: { type: "object" as const, additionalProperties: false, properties: { dataset_id: { type: "string", pattern: datasetId } }, required: ["dataset_id"] }
  },
  {
    name: "fetch_data",
    description: "Read an approved stored time series after describing it. Requires dataset_id or 2–5 compatible dataset_ids, entities (unique uppercase ISO3 IDs), start_year and end_year. Returns sorted rows, explicit nulls, unit, provenance, license, warnings and next_cursor. Maximum 30 regions, 100 years and 1000 rows per page. Multi-series requests join existing keys and retain separate units. No live API calls or imputation. Use the same filters with next_cursor. For NO_DATA adjust the selection; for LICENSE_RESTRICTED choose another dataset; for INVALID_PARAMETER correct input.",
    inputSchema: { type: "object" as const, additionalProperties: false, properties: { ...queryProperties, ...multiQueryProperties }, oneOf: [{ required: queryRequired, not: { required: ["dataset_ids"] } }, { required: multiQueryRequired, not: { required: ["dataset_id"] } }] }
  }
];
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  const args = request.params.arguments ?? {};
  const name = request.params.name;
  try {
    const service = await releasedService(delivery);
    let result: Record<string, unknown>;
    switch (name) {
      case "search_datasets": result = await service.search(args); break;
      case "describe_dataset": result = service.describe(args); break;
      case "fetch_data": result = await (isMultiQuery(args) ? service.queryMany(args) : service.query(args)); break;
      default: throw new AtlasError("INVALID_PARAMETER", "Unknown MCP tool");
    }
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  } catch (error) {
    const result = failure(error).body;
    return { isError: true, content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  }
});
await server.connect(new StdioServerTransport());
