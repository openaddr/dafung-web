import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Board } from "@dafung/core/engine/board";
import { jinnangCityRange } from "@dafung/core/engine/choices";
import { jinnangCardOf, playedCardId } from "@dafung/core/engine/jinnang";
import { activeSkillById } from "@dafung/core/engine/skills";
import { Motion } from "@dafung/core/engine/theme";
import type { SeatIntentResult } from "@dafung/core/protocol/seat-interaction";
import { onPressInterrupted } from "@app/hooks/use-long-press";
import type { SeatView } from "@app/store/gameStore";

function cityAction(
  { pendingJinnang, pendingSkill }: NonNullable<SeatView["jinnang"]>,
  trend: SeatView["snapshot"]["trend"],
) {
  if (pendingJinnang !== null) {
    const { effect } = jinnangCardOf(playedCardId(pendingJinnang));
    return {
      range: jinnangCityRange(effect, trend),
      verb: effect.kind === "cityDamage" ? "攻" : "选",
      role: effect.kind === "fireWall" ? "为火源" : "",
    };
  }
  const skill = activeSkillById(pendingSkill!.skillId);
  if (skill.target !== "city") throw new Error(`主动技 ${skill.id} 无法选城`);
  return { range: skill.params.range, verb: "攻", role: "" };
}

function explainRange(
  board: Board,
  { jinnang, snapshot, seat }: SeatView,
  tile: number,
  id: number,
) {
  if (jinnang?.targets?.domain !== "city") return;
  const { targets } = jinnang;
  if (
    targets.candidates.some((candidate) => candidate.id === tile) ||
    targets.available.length === 0
  )
    return;
  const { range, verb, role } = cityAction(jinnang, snapshot.trend);
  const from = snapshot.players[seat].position;
  const distance = board.distance(from, tile);
  if (range === null || distance <= range) return;
  // 最短路等长时取行军方向。推荐城按点按处就近选，限本席的实际候选。
  const direction = board.forwardDistance(from, tile) === distance ? 1 : -1;
  const tiles = Array.from(
    { length: distance + 1 },
    (_, step) => board.at(from + direction * step).index,
  );
  const [next] = targets.available
    .filter((candidate) => candidate.id !== targets.selected[0])
    .sort((a, b) => board.distance(a.id, tile) - board.distance(b.id, tile));
  const advice =
    next !== undefined
      ? `可改${verb}${board.at(next.id).name}${role}。`
      : `仍可${verb}${board.at(targets.selected[0]).name}。`;
  return {
    hint: { id, city: board.at(tile).name, distance, excess: distance - range, advice },
    rejection: { id, tiles, range },
  };
}

export type CityRangeHint = NonNullable<ReturnType<typeof explainRange>>["hint"];

/** 只解释本席被拒的选城意图，草选和确认权仍由座位选项集决定。 */
export function useCityRange(
  board: Board,
  view: SeatView,
  enabled: boolean,
  pickTarget: (id: number) => SeatIntentResult,
) {
  const serial = useRef(0);
  const [feedback, setFeedback] = useState<{
    decisionPoint: string;
    outside: ReturnType<typeof explainRange>;
  }>();
  const [expired, setExpired] = useState(0);
  const reason = view.jinnang?.targets?.unavailableReason;
  if (
    feedback &&
    (!enabled || feedback.decisionPoint !== view.decisionPoint || reason === undefined)
  )
    setFeedback(undefined);
  useLayoutEffect(() => {
    if (!feedback) return;
    const detach = onPressInterrupted(() => setFeedback(undefined));
    if (!feedback.outside) return detach;
    // 只撤下本次沙盘反馈。右栏保留到下一次点按，切后台或失焦不补显。
    const { id } = feedback.outside.rejection;
    const timer = window.setTimeout(() => setExpired(id), Motion.dur.reveal);
    return () => {
      window.clearTimeout(timer);
      detach();
    };
  }, [feedback]);
  const pickCity = useCallback(
    (tile: number) => {
      const result = pickTarget(tile);
      if (enabled && result.status === "unavailable" && view.decisionPoint !== null) {
        setFeedback({
          decisionPoint: view.decisionPoint,
          outside: explainRange(board, view, tile, ++serial.current),
        });
      } else setFeedback(undefined);
    },
    [enabled, board, view, pickTarget],
  );
  const rejection = feedback?.outside?.rejection;
  return {
    pickCity,
    cityIssue: feedback && (feedback.outside ? feedback.outside.hint : reason),
    rangeRejection: expired === rejection?.id ? undefined : rejection,
  };
}
