import { TREASURES, type TreasureDef } from "@dafung/core/engine/treasures";

/** 品级升序，稳定排序保留同品级的目录次序。 */
export const TREASURE_CATALOG: readonly TreasureDef[] = [...TREASURES].sort(
  (a, b) => a.level - b.level,
);

/** 展开的珍宝实例在目录编号末尾带流水号。 */
export function treasureCatalogEntryOf(id: string) {
  const catalogId = id.replace(/-\d+$/u, "");
  const entry = TREASURES.find((treasure) => treasure.id === catalogId);
  if (entry === undefined) throw new Error(`珍宝实例 ${id} 不在 TREASURES 目录`);
  return entry;
}

export interface HeldTreasureGroup {
  id: string;
  treasure: TreasureDef;
  quantity: number;
}

export function groupHeldTreasures(treasures: readonly TreasureDef[]): HeldTreasureGroup[] {
  const groups = new Map<string, HeldTreasureGroup>();
  for (const treasure of treasures) {
    const { id } = treasureCatalogEntryOf(treasure.id);
    const group = groups.get(id);
    if (group === undefined) groups.set(id, { id, treasure, quantity: 1 });
    else group.quantity++;
  }
  return TREASURE_CATALOG.flatMap(({ id }) => {
    const group = groups.get(id);
    return group === undefined ? [] : [group];
  });
}
