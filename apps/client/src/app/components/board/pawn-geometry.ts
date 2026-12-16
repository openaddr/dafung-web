// 沙盘、行军落点和出牌指向线共用同格棋子的锚点。组内依座次排列。
import type { BoardPos } from "@dafung/core/engine/board";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";

/** 槽位分组的玩家结构面(core Player 与 BoardView BoardPlayer 的公共子集)。 */
interface SlotPlayer {
  id: string;
  position: number;
  isBankrupt: boolean;
}

/** 同格分组:键=槽位键,组内序=传入数组序;破产者不入组(不占槽)。 */
export function tokenSlotGroups(players: readonly SlotPlayer[]): Map<number, string[]> {
  const byTile = new Map<number, string[]>();
  for (const p of players) {
    if (p.isBankrupt) continue;
    const key = p.position;
    const arr = byTile.get(key);
    if (arr) arr.push(p.id);
    else byTile.set(key, [p.id]);
  }
  return byTile;
}

export function tokenSlotOffset(players: readonly SlotPlayer[], self: SlotPlayer): BoardPos {
  return pawnOffset(self, tokenSlotGroups(players).get(self.position));
}

/** 一、二席沿用行军和指向线的双槽。三席一排，四席起按座次分两排。 */
export function pawnDiameter(count: number): number {
  if (count === 1) return 134;
  if (count === 2) return 104;
  return count <= 6 ? 78 : 68;
}

export function pawnOffset(player: SlotPlayer, group: readonly string[] | undefined): BoardPos {
  if (player.isBankrupt) return TOKEN_SLOT_OFFSETS[0];
  if (group === undefined) throw new Error(`棋子 ${player.id} 缺少落格分组`);
  const index = group.indexOf(player.id);
  if (index < 0) throw new Error(`棋子 ${player.id} 缺少落格槽位`);
  if (group.length <= TOKEN_SLOT_OFFSETS.length) return TOKEN_SLOT_OFFSETS[index];
  const rows = group.length <= 3 ? 1 : 2;
  const columns = Math.ceil(group.length / rows);
  const pitch = pawnDiameter(group.length) + 8;
  const row = Math.floor(index / columns);
  const inRow = Math.min(columns, group.length - row * columns);
  return {
    // 四列向左收，给都城旗留出右沿。两排上缘固定，避开上排城匾与本城等级。
    x: ((index % columns) - (inRow - 1) / 2) * pitch - (columns === 4 ? 28 : 0),
    y: rows === 1 ? TOKEN_SLOT_OFFSETS[0].y : -184 + (row + 0.5) * pitch,
  };
}
