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

const PAWN_COLUMNS = 4;
const PAWN_PITCH = 74;

export function pawnOffset(player: SlotPlayer, group: readonly string[] | undefined): BoardPos {
  if (player.isBankrupt) return TOKEN_SLOT_OFFSETS[0];
  if (group === undefined) throw new Error(`棋子 ${player.id} 缺少落格分组`);
  const index = group.indexOf(player.id);
  if (index < 0) throw new Error(`棋子 ${player.id} 缺少落格槽位`);
  if (group.length <= TOKEN_SLOT_OFFSETS.length) return TOKEN_SLOT_OFFSETS[index];
  const rowStart = index - (index % PAWN_COLUMNS);
  const columns = Math.min(PAWN_COLUMNS, group.length - rowStart);
  const firstRowLift = group.length > PAWN_COLUMNS && rowStart === 0 ? PAWN_PITCH : 0;
  return {
    x: (index - rowStart - (columns - 1) / 2) * PAWN_PITCH,
    y: TOKEN_SLOT_OFFSETS[0].y - firstRowLift,
  };
}

export function pawnDiameter(crowded: boolean): number {
  return crowded ? 64 : 134;
}
