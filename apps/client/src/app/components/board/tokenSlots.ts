import type { Board } from "@dafung/core/engine/board";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { marchPos, marchStartTile } from "@app/fx/useMarch";
import type { BoardPlayer } from "./BoardView";
import { tokenSlotGroups, pawnOffset } from "./pawn-geometry";

export { pawnDiameter } from "./pawn-geometry";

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
          startTile !== undefined && bySlot.get(startTile)!.length > TOKEN_SLOT_OFFSETS.length,
      });
      continue;
    }
    const pos = board.positionOf(p.position);
    const mates = bySlot.get(p.position);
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
