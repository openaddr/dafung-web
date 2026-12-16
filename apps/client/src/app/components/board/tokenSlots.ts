import { marchPos, marchStartTile } from "@app/fx/useMarch";
import type { BoardPlayer } from "./BoardView";
import { anchorPosition, pawnPosition, type CityCenters } from "./board-viewport";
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
  /** 同城在场人数，决定圆棋、光环和选人入口。 */
  groupSize: number;
}

/** 槽位推导单源(ADR-0039 抽取):本层声明式定位与氛围层装饰落点共用的同一公式体
 *  ——分组/偏移走 tokenSlots 单源,行军接管读 marchPos 当前段坐标。 */
export function computeTokenSlots(
  centers: CityCenters,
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
        groupSize: 1,
      });
      continue;
    }
    if (o.skipTokenIds?.has(p.id)) {
      // 接管集只在预锚后发布。在途位移由同一棋子承接，重渲时不读取副本终点。
      const mp = marchPos.get(p.id);
      if (!mp) throw new Error(`行军棋子 ${p.id} 缺少已确认的位置`);
      const startTile = marchStartTile(p.id);
      slots.push({
        player: p,
        ...anchorPosition(centers, mp),
        opacity: 1,
        marching: true,
        mine,
        active,
        groupSize: startTile === undefined ? 1 : bySlot.get(startTile)!.length,
      });
      continue;
    }
    const mates = bySlot.get(p.position)!;
    slots.push({
      player: p,
      ...pawnPosition(centers, p.position, pawnOffset(p, mates)),
      opacity: 1,
      marching: false,
      mine,
      active,
      groupSize: mates.length,
    });
  }
  return slots;
}
