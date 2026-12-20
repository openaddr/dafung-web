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
  if (count === 3) return 84;
  return count <= 6 ? 80 : 72;
}

export function pawnColumns(count: number): number {
  return count <= 3 ? count : Math.ceil(count / 2);
}

/** 两排绕单排中心展开。四列再向左让出旗杆，棋面不越过窄城格的边缘。 */
export function pawnSlot(index: number, count: number): BoardPos {
  if (count <= TOKEN_SLOT_OFFSETS.length) return TOKEN_SLOT_OFFSETS[index];
  const columns = pawnColumns(count);
  const pitch = pawnDiameter(count) + (columns === 4 ? 6 : 8);
  const row = Math.floor(index / columns);
  const inRow = Math.min(columns, count - row * columns);
  return {
    x: ((index % columns) - (inRow - 1) / 2) * pitch - (columns === 4 ? 8 : 0),
    y: TOKEN_SLOT_OFFSETS[0].y + (count <= 3 ? 0 : (row - 0.5) * pitch),
  };
}

export function pawnOffset(player: SlotPlayer, group: readonly string[] | undefined): BoardPos {
  if (player.isBankrupt) return TOKEN_SLOT_OFFSETS[0];
  if (group === undefined) throw new Error(`棋子 ${player.id} 缺少落格分组`);
  const index = group.indexOf(player.id);
  if (index < 0) throw new Error(`棋子 ${player.id} 缺少落格槽位`);
  return pawnSlot(index, group.length);
}
