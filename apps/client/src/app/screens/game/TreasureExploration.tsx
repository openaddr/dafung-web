import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import type { TreasureExplorationEvent } from "@app/fx/presentation";
import type { PublicExploration } from "@app/fx/public-cards";
import { SIGN_FACES } from "@dafung/core/engine/constants";
import { PINDIAN_BONUS_CARD } from "@dafung/core/engine/jinnang";
import { pindianValue } from "@dafung/core/engine/pindian";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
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

export function TreasureExploration({
  event,
}: {
  event: TreasureExplorationEvent | PublicExploration;
}) {
  const { outcome } = event;
  const banner = event.kind === "treasure";
  const seal = playerSealPaint(event.colorIndex);
  return (
    <div
      className="treasure-exploration"
      role={banner ? "status" : undefined}
      data-testid={banner ? TESTIDS.treasureExploration : undefined}
    >
      {outcome.kind !== "empty" && <TreasureCardFace treasure={outcome.treasure} />}
      <div className="treasure-exploration-reading tabular-nums">
        {banner ? (
          <p>
            <span
              className="explorer-seal"
              style={{ backgroundColor: rgba(seal.fill), color: rgba(seal.ink) }}
            >
              {event.guohao}
            </span>{" "}
            寻宝
          </p>
        ) : (
          <p>{event.cityName}</p>
        )}
        {outcome.kind === "empty" ? (
          <p>珍宝牌堆已空</p>
        ) : (
          <>
            <p>
              {!banner && (
                <span className="treasure-exploration-sign" aria-hidden="true">
                  {SIGN_FACES[outcome.die - 1]}
                </span>
              )}
              原骰{" "}
              {pindianPoints(outcome.die, outcome.kind === "waiting" ? undefined : outcome.bonus)}
            </p>
            {outcome.kind !== "waiting" && (
              <>
                {outcome.bonus !== undefined && (
                  <p>
                    {PINDIAN_BONUS_CARD} +{outcome.bonus}
                  </p>
                )}
                <p className={outcome.kind === "gained" ? "text-gold-bright" : "text-paper-dim"}>
                  {outcome.kind === "gained" ? "获得珍宝" : "未得 · 放回牌堆底"}
                </p>
              </>
            )}
          </>
        )}
        {outcome.kind !== "waiting" && (
          <p className="text-paper-dim">持有珍宝共 {event.treasureCount} 件</p>
        )}
      </div>
    </div>
  );
}
