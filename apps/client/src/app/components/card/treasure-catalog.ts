import { TREASURES, treasureCatalogEntryOf, type TreasureDef } from "@dafung/core/engine/treasures";

export { treasureCatalogEntryOf };

/** 品级升序，稳定排序保留同品级的目录次序。 */
export const TREASURE_CATALOG: readonly TreasureDef[] = [...TREASURES].sort(
  (a, b) => a.level - b.level,
);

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
