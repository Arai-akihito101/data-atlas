import { resolve } from "node:path";
import { LocalStore } from "../storage/local.ts";
import { chunkKey, logicalId } from "./model.ts";
import { deliveryReader } from "./read.ts";

export const deliveryRoot = () => resolve(process.env.ATLAS_DELIVERY_DIR ?? ".atlas-delivery");
export function localDelivery(store = new LocalStore(deliveryRoot())) {
  const read = (path: string) => {
    if (path === "current") return store.read("current.json");
    const [route, id, extra] = path.split("/");
    return route === "chunk" && logicalId.test(id ?? "") && extra === undefined ? store.read(chunkKey(id)) : Promise.resolve(null);
  };
  return { read, delivery: deliveryReader(read) };
}
