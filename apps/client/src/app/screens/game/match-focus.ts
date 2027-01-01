import { useLayoutEffect, useRef, useState } from "react";
import { isSalaryIncome, useFxStore, type PublicCardsFx } from "@app/fx/fxStore";
import { onPressInterrupted } from "@app/hooks/use-long-press";
import type { useMatchSeats } from "./match-seats";
import type { SeatRoles, useSeatDecisions } from "./seat-roles";

// 强调只附着在已公开、仍在展示的对象上。它不播放事件，也不持有倒计时或操作权。
const priority = {
  takeover: 1,
  capital: 1,
  bankruptcy: 1,
  lead: 1,
  strike: 2,
  card: 2,
  trade: 2,
  skill: 2,
  march: 2,
  payment: 3,
};
type CueKind = keyof typeof priority;
type Input = "reaction" | "decision" | "draft" | "reading" | "window";

export interface MatchFocus {
  kind: Input | CueKind;
  seats: readonly number[];
}

interface Cue extends MatchFocus {
  kind: CueKind;
  key: object | number | string;
  order?: number;
}

// 只观察手势，不截获触点。原生上下滚动接管后，touchend 仍会在同一触点上到达。
export function useMatchDrag() {
  const [dragging, setDragging] = useState(false);
  const finish = () => setDragging(false);
  useLayoutEffect(() => {
    return dragging ? onPressInterrupted(() => setDragging(false)) : undefined;
  }, [dragging]);
  return {
    dragging,
    touch: {
      onTouchMoveCapture: () => setDragging(true),
      onTouchEndCapture: finish,
      onTouchCancelCapture: finish,
    },
  };
}

type MatchSeats = ReturnType<typeof useMatchSeats>;

function useVisibleCues(
  { playback: { frame }, tokenBoard, progress, cashGroups }: MatchSeats,
  { rows, visibleTurn }: SeatRoles,
  card: PublicCardsFx | null,
  trade: ReturnType<typeof useSeatDecisions>["trade"],
) {
  const receipts = useFxStore((s) => s.cashReceipts);
  const retained = useFxStore((s) =>
    s.siegeResults.some(({ strike, yielded }) => !yielded && strike === frame?.strike),
  );
  const exit = useFxStore((s) => s.bankruptcyExit);
  const skills = useFxStore((s) => s.seatSkills);
  const mover = rows.findIndex(({ moving }) => moving);
  const cues: Cue[] = [];
  if (exit !== null) {
    const seat = tokenBoard.seats.findIndex((p) => p.id === exit.event.playerId);
    if (seat === -1) throw new Error("破产退场缺少公开席位");
    // 只让本次清算已公开的实收席随退场一起归账。无余银或归银行时只标出局席。
    const seats = [seat];
    for (const { actions } of cashGroups) {
      for (const { bankruptcy } of actions) {
        if (!bankruptcy || bankruptcy.seat !== seat) continue;
        const { creditorSeat, sweptCash } = bankruptcy;
        if (creditorSeat !== null && sweptCash > 0) seats.push(creditorSeat);
      }
    }
    cues.push({ key: exit.event, kind: "bankruptcy", seats, order: progress?.actionId });
  }
  if (frame && !frame.aligned) {
    const { strike, stage, loss } = frame;
    // 交接只标当前城匾上的城主。旧主退印时不会借用批末已确定的新主。
    const owner = tokenBoard.cities[strike.tileIndex].owner;
    const seats = owner === null ? [] : [owner.seat];
    const current =
      progress &&
      (progress.strike === strike ||
        frame.group?.cities.some((city) => city.strike === progress.strike));
    if (current && (stage === "vacated" || stage === "taken")) {
      cues.push({ key: loss!, kind: "takeover", seats, order: progress.actionId });
    } else if (current && (stage === "capitalBreach" || stage === "retained")) {
      cues.push({ key: loss!, kind: "capital", seats, order: progress.actionId });
    } else if (stage === "paid" && retained && loss) {
      const rewards = frame.group ? frame.group.rewards : loss.rewards;
      cues.push({ key: strike, kind: "payment", seats: rewards.map(({ seat }) => seat) });
    } else if (current && stage !== "paid" && stage !== "voided") {
      cues.push({
        key: strike,
        kind: "strike",
        order: progress.actionId,
        seats: rows.flatMap(({ source }, seat) => (source === undefined ? [] : [seat])),
      });
    }
  }
  // 同一笔导致数席名次变化时一起指引；席位顺序不代表进账顺序。
  for (const [seat, rows] of receipts) {
    for (const row of rows)
      if (row.parts.some(({ signal }) => signal))
        cues.push({ key: row, kind: "lead", seats: [seat], order: row.actionId });
  }
  if (
    card &&
    !card.aligned &&
    !card.leaving &&
    !card.strike &&
    card.enter !== null &&
    card.table.kind !== "inspection"
  ) {
    cues.push({
      key: card.id,
      kind: "card",
      seats: [card.table.root.seat],
      order: progress?.actionId,
    });
  }
  if (trade) {
    const { landing } = trade;
    const city = tokenBoard.cities[landing.tileIndex];
    cues.push({
      key: `trade-${landing.turn}`,
      kind: "trade",
      seats: city.owner === null ? [landing.seat] : [landing.seat, city.owner.seat],
      order: progress?.actionId,
    });
  }
  for (const skill of skills.values()) {
    cues.push({
      key: skill.id,
      kind: isSalaryIncome(skill) ? "payment" : "skill",
      seats: [skill.seat],
    });
  }
  if (mover !== -1)
    cues.push({
      key: `march-${visibleTurn}`,
      kind: "march",
      seats: [mover],
      order: progress?.actionId,
    });
  return cues;
}

interface Interaction {
  selfSeat: number;
  responding: boolean;
  window: boolean;
  deciding: boolean;
  reading: boolean;
  drafting: boolean;
}

function foreground(action: Interaction, actor: number | null): MatchFocus | null {
  const seats = [action.selfSeat];
  if (action.responding) return { kind: "reaction", seats };
  if (action.deciding) return { kind: "decision", seats };
  if (action.window) return { kind: "window", seats: actor === null ? [] : [actor] };
  if (action.reading) return { kind: "reading", seats: [] };
  if (action.drafting) return { kind: "draft", seats };
  return null;
}

/** 同档先看已公开的，首帧同现再按行动序和播放器编号。只记本帧仍有效的对象。
 * 操作期间让位的回执保留静态结果，松手和撤选不再唤醒它。 */
export function useMatchFocus(
  seats: MatchSeats,
  roles: SeatRoles,
  card: PublicCardsFx | null,
  trade: ReturnType<typeof useSeatDecisions>["trade"],
  action: Interaction,
) {
  const input = foreground(action, roles.actingSeat);
  const cues = useVisibleCues(seats, roles, card, trade);
  const prior = useRef(new Map<Cue["key"], number>());
  const order = prior.current;
  cues.sort((a, b) => {
    if (priority[a.kind] !== priority[b.kind]) return priority[a.kind] - priority[b.kind];
    const left = order.get(a.key),
      right = order.get(b.key);
    if (left !== undefined) return right !== undefined ? left - right : -1;
    if (right !== undefined) return 1;
    if (a.order !== undefined && b.order !== undefined) return a.order - b.order;
    return typeof a.key === "number" && typeof b.key === "number" ? a.key - b.key : 0;
  });
  const retired = -1;
  const live = cues.filter(({ key }) => order.get(key) !== retired);
  const [first] = live;
  useLayoutEffect(() => {
    const next = new Map<Cue["key"], number>();
    let position = 0;
    for (const { key } of cues) {
      const old = order.get(key);
      // 曾领衔的旧提示被更重要的转折打断，也不在转折结束后回放。
      const interrupted = old === 0 && key !== first?.key;
      next.set(key, input || old === retired || interrupted ? retired : position++);
    }
    prior.current = next;
  });
  let emphasis: MatchFocus | null = input;
  if (!input && first)
    emphasis =
      first.kind === "lead"
        ? {
            kind: "lead",
            seats: live.flatMap((cue) =>
              cue.kind === "lead" && cue.order === first.order ? cue.seats : [],
            ),
          }
        : first;
  // 新应答的公开范围始终在场。静摆牌沿用原公告，撤选不恢复被打断的旧线。
  const guiding =
    action.window ||
    emphasis?.kind === "card" ||
    emphasis?.kind === "strike" ||
    (emphasis === null && !cues.some(({ kind }) => kind === "strike" || kind === "card"));
  return { emphasis, guiding };
}
