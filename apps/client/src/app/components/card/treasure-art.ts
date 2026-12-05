import { TREASURES, type TreasureDef } from "@dafung/core/engine/treasures";

export const TREASURE_ART_URLS = TREASURES.map((treasure) => treasure.image);

/** 同款珍宝实例只在末尾带流水号，图册按目录编号索引。 */
export function treasureArtId(id: string): string {
  return id.replace(/-\d+$/u, "");
}

export function treasureArtOf({ id }: Pick<TreasureDef, "id">) {
  const catalogId = treasureArtId(id);
  const treasure = TREASURES.find((entry) => entry.id === catalogId);
  if (treasure === undefined) throw new Error(`珍宝实例 ${id} 不在 TREASURES 目录`);
  return treasure;
}
