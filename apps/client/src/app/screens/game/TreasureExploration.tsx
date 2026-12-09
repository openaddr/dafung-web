import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import type { TreasureExplorationEvent } from "@app/fx/presentation";
import { SIGN_FACES } from "@dafung/core/engine/constants";
import { pindianValue } from "@dafung/core/engine/pindian";
import type { BroadcastLineSummary } from "./BroadcastLine";
import { TESTIDS } from "./testids";
import "./treasure-exploration.css";

export function pindianPoints(die: number, bonus?: number): string {
  return bonus === undefined ? `${die} 点` : `${die} + ${bonus} = ${pindianValue(die, bonus)} 点`;
}

export function explorationSummary(event: TreasureExplorationEvent): BroadcastLineSummary {
  const { cityName, outcome } = event;
  if (outcome.kind === "empty")
    return { seat: event, title: "探宝 · 已无珍宝", secondary: cityName };
  return {
    seat: event,
    title: outcome.kind === "gained" ? "探宝得宝" : "探宝未得宝",
    secondary: `${cityName} · ${outcome.treasure.name}`,
    figure: `${pindianValue(outcome.die, outcome.bonus)} 点`,
  };
}

export function TreasureExploration({ event }: { event: TreasureExplorationEvent }) {
  const { cityName, outcome } = event;
  return (
    <div className="treasure-exploration" data-testid={TESTIDS.treasureExploration}>
      {outcome.kind === "empty" ? (
        <p>{cityName} · 珍宝已被搜刮一空</p>
      ) : (
        <>
          <TreasureCardFace treasure={outcome.treasure} />
          <div className="treasure-exploration-reading">
            <span className="treasure-exploration-sign" aria-hidden="true">
              {SIGN_FACES[outcome.die - 1]}
            </span>
            <p>
              {cityName} · 拼点 {pindianPoints(outcome.die, outcome.bonus)}
            </p>
            <p>{outcome.kind === "gained" ? "获得珍宝" : "未得珍宝 · 放回牌堆底"}</p>
          </div>
        </>
      )}
    </div>
  );
}
