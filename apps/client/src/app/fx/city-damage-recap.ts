import { createContext, useMemo, useReducer } from "react";
import type { Board } from "@dafung/core/engine/board";
import type { SeatView } from "@app/store/gameStore";
import { readCityDamage, type CityHit } from "./city-damage-history";
import type { StrikePlayback } from "./city-strike";
import type { ActionProgress } from "./presentation";
import { readBroadcastHistory, type BroadcastGroup } from "./recent-broadcast";

export interface CityRecap {
  lost: boolean;
  turns: { turn: number; hits: CityHit[] }[];
}

const emptyRecap = { turn: 0, cities: new Map<number, CityRecap>(), waiting: false, failure: null };
export const CityDamageRecap = createContext<{
  turn: number;
  cities: ReadonlyMap<number, CityRecap>;
  waiting: boolean;
  failure: { message: string; retry: () => void } | null;
}>(emptyRecap);

const settled: StrikePlayback = { pending: [], frame: null };

/** turnEnded 后还会结算旧火。按实际回合整组排除上次行动，轮首选技不算新行动。 */
function previousTurns(
  { snapshot, seat }: SeatView,
  board: Board,
  live: readonly BroadcastGroup[],
  retry: () => void,
) {
  let page = live;
  const turns: BroadcastGroup[][] = [];
  for (let turn = snapshot.turnNumber - 1; turn > 0; turn--) {
    const matches = (group: BroadcastGroup) => group.turn === turn;
    let groups = page.filter(matches);
    if (!groups.some((group) => group.kind === "turn")) {
      // 事件可早于日志。看到下一回合的公开行后，才能确定所查回合的收尾已齐。
      const last = snapshot.log.at(-1);
      if (!last || last.turn <= turn) return { turns, waiting: true, failure: null };
      try {
        page = readBroadcastHistory(snapshot, board, turn).groups;
        groups = page.filter(matches);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { turns, waiting: false, failure: { message, retry } };
      }
    }
    if (groups.some((group) => group.kind === "turn" && group.seat === seat)) break;
    turns.unshift(groups);
  }
  return { turns, waiting: false, failure: null };
}

export function useCityDamageRecap(
  view: SeatView,
  board: Board,
  groups: readonly BroadcastGroup[],
  visibleTurn: number | null,
  playback: StrikePlayback,
  progress: ActionProgress | null,
) {
  const { snapshot, seat } = view;
  const current = snapshot.turnNumber;
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  const previous = useMemo(
    () =>
      snapshot.phase === "Playing" &&
      snapshot.activeIndex === seat &&
      snapshot.turnPhase !== "AwaitingRoundSkillDraft" &&
      visibleTurn === snapshot.turnNumber
        ? previousTurns(view, board, groups, retry)
        : { turns: [], waiting: false, failure: null },
    [snapshot, seat, board, groups, visibleTurn, attempt],
  );
  // 新回合的演出不改动旧账，只有上回合还在途的命中和进账才需重新揭晓。
  const pending = playback.pending.some((p) => p.kind === "strikeResult" && p.turn < current)
    ? playback
    : settled;
  const revealing = progress && progress.turn < current ? progress : null;
  return useMemo(() => {
    if (!previous.turns.length && !previous.waiting && !previous.failure) return emptyRecap;
    const cities = new Map<number, CityRecap>();
    // 上次行动后的回合已经逐页补齐，补上当前回合，供攻陷榜核对破产时点。
    const history = [...previous.turns.flat(), ...groups.filter(({ turn }) => turn === current)];
    for (const turnGroups of previous.turns) {
      const tiles = new Set<number>();
      for (const action of turnGroups.flatMap((group) => group.actions))
        for (const row of action.receipts)
          if (row.kind === "city" && row.damage?.seat === seat) tiles.add(row.tileIndex);
      for (const tile of tiles) {
        const { turn } = turnGroups[0];
        const hits = readCityDamage(history, turn, tile, pending, revealing).hits.filter(
          ({ damage }) => damage.seat === seat && (damage.shieldLoss > 0 || damage.defenseLoss > 0),
        );
        if (!hits.length) continue;
        const city: CityRecap = cities.get(tile) ?? { lost: false, turns: [] };
        city.lost ||= hits.some(({ damage }) => damage.impact === "conquest");
        city.turns.push({ turn, hits });
        cities.set(tile, city);
      }
    }
    return { turn: current, cities, waiting: previous.waiting, failure: previous.failure };
  }, [current, previous, seat, pending, revealing, groups]);
}
