// 沙盘、行军落点和出牌指向线共用同格棋子的锚点。组内依座次排列。
import type { Board, BoardPos } from "@dafung/core/engine/board";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { marchPos, marchStartTile } from "@app/fx/useMarch";
import type { BoardPlayer } from "./BoardView";

/** 槽位分组的玩家结构面(core Player 与 BoardView BoardPlayer 的公共子集)。 */
interface SlotPlayer {
  id: string;
  position: number;
  isBankrupt: boolean;
}

/** 槽位键:按所在格分组(原 TokenLayer.playerSlotKey,随单源化迁入本文件)。 */
function playerSlotKey(p: Pick<SlotPlayer, "position">): string {
  return String(p.position);
}

/** 同格分组:键=槽位键,组内序=传入数组序;破产者不入组(不占槽)。 */
function tokenSlotGroups(players: readonly SlotPlayer[]): Map<string, string[]> {
  const byTile = new Map<string, string[]>();
  for (const p of players) {
    if (p.isBankrupt) continue;
    const key = playerSlotKey(p);
    const arr = byTile.get(key);
    if (arr) arr.push(p.id);
    else byTile.set(key, [p.id]);
  }
  return byTile;
}

export function tokenSlotOffset(players: readonly SlotPlayer[], self: SlotPlayer): BoardPos {
  return pawnOffset(self, tokenSlotGroups(players).get(playerSlotKey(self)));
}

const PAWN_COLUMNS = 4;
const PAWN_PITCH = 74;

function pawnOffset(player: SlotPlayer, group: readonly string[] | undefined): BoardPos {
  if (player.isBankrupt) return TOKEN_SLOT_OFFSETS[0];
  const index = group?.indexOf(player.id) ?? -1;
  if (group === undefined || index < 0) throw new Error(`棋子 ${player.id} 缺少落格槽位`);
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

export interface TokenSlot {
  player: BoardPlayer;
  x: number;
  y: number;
  /** 1=正常，0=未选都。破产者由独立的倒旗演出送别。 */
  opacity: number;
  /** #30 行军接管中(强调态:金边拖影 + 落脚指示环)。 */
  marching: boolean;
  /** L47:本地视角自己的棋子(玩家色微光圈,氛围层渲染)。 */
  mine: boolean;
  /** #762 当前回合方棋子(金呼吸环,氛围层渲染;同时至多一枚有环)。 */
  active: boolean;
  /** 超过两席时用紧凑行列，点同格棋子群打开大触区。 */
  crowded: boolean;
}

/** 槽位推导单源(ADR-0039 抽取):本层声明式定位与氛围层装饰落点共用的同一公式体
 *  ——分组/偏移走 tokenSlots 单源,行军接管读 marchPos 当前段坐标。 */
export function computeTokenSlots(
  board: Board,
  players: BoardPlayer[],
  o: {
    setupUnselected: boolean;
    skipTokenIds?: ReadonlySet<string>;
    mineId?: string;
    activeId?: string;
  },
): TokenSlot[] {
  const slotPlayers = players
    .filter((p) => !o.setupUnselected || p.capitalIndex >= 0)
    .flatMap((p) => {
      if (!o.skipTokenIds?.has(p.id)) return [p];
      // 起步拍保留原槽。一旦离开，不提前挤动尚未走到的城池里的棋子。
      const startTile = marchStartTile(p.id);
      return startTile === undefined ? [] : [{ ...p, position: startTile }];
    });
  const bySlot = tokenSlotGroups(slotPlayers);

  const slots: TokenSlot[] = [];
  for (const p of players) {
    if (p.isBankrupt) continue;
    const mine = p.id === o.mineId;
    const active = p.id === o.activeId;
    if (o.setupUnselected && p.capitalIndex < 0) {
      slots.push({
        player: p,
        x: 0,
        y: 0,
        opacity: 0,
        marching: false,
        mine,
        active,
        crowded: false,
      });
      continue;
    }
    if (o.skipTokenIds?.has(p.id)) {
      // 行军接管中:不按声明式(引擎终态)定位,改用 useMarch 维护的「当前段坐标」——
      // 保证行军中任何重渲(如 bot 步进 sync)把 transform 写成当前段目标而非终点,
      // 命令式逐段动画不被 React 拽回。接管刚建立(尚无坐标)则暂不渲染(等一帧起点锚定)。
      // #30:接管中即标 marching → 金边拖影 + 落脚指示环(强调效果挂在动画路径上,
      // 动画结束 removeMarching 后 React 终态接管,强调态随之自然消退)。
      const mp = marchPos.get(p.id);
      if (!mp) continue;
      const startTile = marchStartTile(p.id);
      slots.push({
        player: p,
        x: mp.x,
        y: mp.y,
        opacity: 1,
        marching: true,
        mine,
        active,
        crowded:
          startTile !== undefined &&
          bySlot.get(String(startTile))!.length > TOKEN_SLOT_OFFSETS.length,
      });
      continue;
    }
    const pos = board.positionOf(p.position);
    const mates = bySlot.get(playerSlotKey(p));
    const off = pawnOffset(p, mates);
    slots.push({
      player: p,
      x: pos.x + off.x,
      y: pos.y + off.y,
      opacity: 1,
      marching: false,
      mine,
      active,
      crowded: mates !== undefined && mates.length > TOKEN_SLOT_OFFSETS.length,
    });
  }
  return slots;
}
