import { deliveryReader } from "../../packages/delivery/read.ts";
import { releasedCatalog } from "../../packages/delivery/service.ts";
import { createHttp } from "./http.ts";
import type { Budget } from "./http.ts";

interface WorkerEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  ATLAS_LOCAL?: string;
  DELIVERY?: { fetch(request: Request): Promise<Response> };
  BUDGET?: { fetch(request: Request): Promise<Response> };
}
import { catalog } from "../../packages/core/catalog.ts";
const withoutDelivery = createHttp(catalog);
export default {
  async fetch(request: Request, env: WorkerEnv) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/v1/")) {
      return ["/", "/index.html", "/app.js", "/style.css", "/openapi.json"].includes(path)
        ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
    }
    const binding = env.BUDGET;
    const budget: Budget | undefined = binding ? {
      async consume() {
        try {
          const reply = await binding.fetch(new Request("https://budget.internal/consume", { method: "POST" }));
          return reply.status === 204;
        } catch {
          return false;
        }
      }
    } : env.ATLAS_LOCAL === "1" ? { consume: async () => true } : undefined;
    if (!budget || !(await budget.consume())) return withoutDelivery(request);
    try {
      if (!env.DELIVERY) throw new Error("Missing delivery");
      const binding = env.DELIVERY;
      const delivery = deliveryReader(async path => {
        const reply = await binding.fetch(new Request(`https://delivery.internal/${path}`));
        return reply.ok ? reply.body : null;
      });
      const current = await releasedCatalog(delivery);
      return createHttp(current.catalog, current.context)(request, { consume: async () => true });
    } catch {
      return new Response(JSON.stringify({ status: "error", complete: false, error: { code: "INTERNAL_ERROR", message: "Verified delivery unavailable" } }),
        { status: 503, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }
  }
};
