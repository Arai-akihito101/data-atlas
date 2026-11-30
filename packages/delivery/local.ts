import { resolve } from "node:path";
import { LocalStore } from "../storage/local.ts";
import { chunkKey, logicalId, manifestKey } from "./model.ts";
import { deliveryReader } from "./read.ts";

export const deliveryRoot = () => resolve(process.env.ATLAS_DELIVERY_DIR ?? ".atlas-delivery");
export function localDelivery(store: Pick<LocalStore, "read"> = new LocalStore(deliveryRoot())) {
  const read = (path: string) => {
    if (path === "current") return store.read("current.json");
    const [route, id, extra] = path.split("/");
    if (!logicalId.test(id ?? "") || extra !== undefined) return Promise.resolve(null);
    if (route === "chunk") return store.read(chunkKey(id));
    if (route === "manifest") return store.read(manifestKey(id));
    return Promise.resolve(null);
  };
  return { read, delivery: deliveryReader(read) };
}
