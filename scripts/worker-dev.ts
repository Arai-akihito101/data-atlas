import { localDelivery, deliveryRoot } from "../packages/delivery/local.ts";
import { LocalStore } from "../packages/storage/local.ts";
import { Miniflare } from "miniflare";
import runtime from "../apps/api/cloudflare-runtime.json" with { type: "json" };

export function localWorker(options: { host?: string; port?: number; local?: boolean; deliveryDir?: string; onDeliveryRead?: (path: string) => void } = {}) {
  const local = localDelivery(new LocalStore(options.deliveryDir ?? deliveryRoot()));
  return new Miniflare({
    host: options.host ?? "127.0.0.1",
    port: options.port ?? 0,
    name: runtime.name, modules: true, scriptPath: "dist/worker.js", compatibilityDate: runtime.compatibility_date,
    bindings: options.local === false ? {} : { ATLAS_LOCAL: "1" },
    serviceBindings: { DELIVERY: async (request: Request) => {
      const path = new URL(request.url).pathname.slice(1);
      options.onDeliveryRead?.(path);
      const body = await local.read(path);
      return new Response(body, { status: body ? 200 : 404 });
    } },
    assets: { directory: "dist/web", binding: runtime.assets_binding, routerConfig: { static_routing: { user_worker: runtime.run_worker_first }, has_user_worker: true } }
  });
}

if (import.meta.main) {
  const worker = localWorker({ port: Number(process.env.PORT ?? 3000), host: process.env.ATLAS_HOST ?? "127.0.0.1" });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void worker.dispose());
  console.log(`DATA ATLAS local Worker: ${await worker.ready}`);
}
