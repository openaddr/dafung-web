import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { useFxStore, type ExplorationStep } from "@app/fx/fxStore";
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

export function explorationGap(level: number, points: number) {
  return points < level ? `还差 ${level - points} 点` : "已达标";
}

export function explorationSummary(
  event: TreasureExplorationEvent,
  step: ExplorationStep,
): BroadcastLineSummary {
  const { cityName, outcome } = event;
  if (outcome.kind === "empty")
    return { seat: event, title: "探宝 · 已无珍宝", secondary: cityName };
  return {
    seat: event,
    title: step !== "result" ? "探宝" : outcome.kind === "gained" ? "探宝得宝" : "探宝未得宝",
    secondary: `${cityName} · ${outcome.treasure.name}`,
    figure:
      step === "die"
        ? `原骰 ${outcome.die} 点`
        : step === "points"
          ? `拼点值 ${pindianPoints(outcome.die, outcome.bonus)}`
          : `${pindianValue(outcome.die, outcome.bonus)} 点`,
  };
}

export function TreasureExploration({
  event,
}: {
  event: TreasureExplorationEvent | PublicExploration;
}) {
  const { outcome } = event;
  const step = useFxStore((s) =>
    s.treasureExploration?.outcome === outcome ? s.explorationStep : "result",
  );
  const banner = event.kind === "treasure";
  const seal = playerSealPaint(event.colorIndex);
  return (
    <div
      className="treasure-exploration"
      role={banner ? "status" : undefined}
      data-outcome={outcome.kind}
      data-testid={banner ? TESTIDS.treasureExploration : undefined}
    >
      {outcome.kind !== "empty" && <TreasureCardFace treasure={outcome.treasure} />}
      <div className="treasure-exploration-reading tabular-nums">
        <div className="treasure-exploration-heading">
          {banner ? (
            <p>
              <span
                className="explorer-seal"
                style={{ backgroundColor: rgba(seal.fill), color: rgba(seal.ink) }}
              >
                {event.guohao}
              </span>{" "}
              {outcome.kind === "waiting" ? outcome.treasure.name : "寻宝"}
            </p>
          ) : (
            <p>{event.cityName}</p>
          )}
          {outcome.kind !== "empty" && (
            <p className="treasure-exploration-roll">
              {(!banner || outcome.kind === "waiting") && (
                <span className="treasure-exploration-sign" aria-hidden="true">
                  {SIGN_FACES[outcome.die - 1]}
                </span>
              )}
              原骰 {outcome.die} 点
              {outcome.kind === "waiting" && (
                <span>{explorationGap(outcome.treasure.level, outcome.die)}</span>
              )}
            </p>
          )}
        </div>
        {outcome.kind === "empty" && <p>珍宝牌堆已空</p>}
        {(outcome.kind === "gained" || outcome.kind === "missed") && (
          <>
            <p className="text-paper-dim" aria-hidden={step === "die"}>
              {outcome.bonus === undefined ? "无加点" : `${PINDIAN_BONUS_CARD} +${outcome.bonus}`}
              {" · "}
              <span className="whitespace-nowrap">
                {explorationGap(outcome.treasure.level, pindianValue(outcome.die, outcome.bonus))}
              </span>
            </p>
            <p aria-hidden={step === "die"}>拼点值 {pindianPoints(outcome.die, outcome.bonus)}</p>
            <p
              aria-hidden={step !== "result"}
              className={outcome.kind === "gained" ? "text-gold-bright" : "text-paper-dim"}
            >
              {outcome.kind === "gained" ? "获得珍宝" : "未得 · 放回牌堆底"}
            </p>
          </>
        )}
        {outcome.kind !== "waiting" && (
          <p aria-hidden={step !== "result"} className="text-paper-dim">
            持有珍宝共 {event.treasureCount} 件
          </p>
        )}
      </div>
    </div>
  );
}
