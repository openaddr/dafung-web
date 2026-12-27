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
    title: step !== "result" ? "探宝" : outcome.kind === "gained" ? "探宝成功" : "探宝未中",
    secondary: `${cityName} · ${outcome.treasure.name}`,
    figure:
      step === "die"
        ? `原骰 ${outcome.die} 点`
        : step === "points"
          ? `拼点值 ${pindianPoints(outcome.die, outcome.bonus)}`
          : `${pindianValue(outcome.die, outcome.bonus)} 点`,
  };
}

/** 七级珍宝最多七眼。只有实际补上的那一眼变为青玉，原骰已经足够时不再添格。 */
function TreasureGauge({ level, die, points }: { level: number; die: number; points: number }) {
  return (
    <div className="treasure-gauge" aria-hidden>
      {Array.from({ length: level }, (_, i) => (
        <i key={i} data-fill={i < die ? "die" : i < points ? "bonus" : undefined} />
      ))}
    </div>
  );
}

function EmptyCasket() {
  return (
    <svg className="treasure-casket" viewBox="0 0 64 68" aria-hidden>
      <g fill="var(--color-bg-deep)" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.5">
        <path d="M12 28 8 13 16 6H48L56 13 52 28Z" />
        <path d="M15 25 12 14 18 10H46L52 14 49 25Z" strokeOpacity=".55" />
        <path d="M12 28H52L61 41 58 58H6L3 41Z" />
        <path d="M7 41 14 32H50L57 41ZM3 41H61M6 46H58M12 42 14 58M52 42 50 58" />
        <path d="M27 42H37V50L32 54 27 50Z" fill="var(--color-gold-wash)" />
        <path d="M32 44V49M28 18 32 14 36 18 32 22Z" />
      </g>
    </svg>
  );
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
  const resolved = outcome.kind === "gained" || outcome.kind === "missed";
  const stage = outcome.kind === "waiting" ? "waiting" : step;
  return (
    <div
      className="treasure-exploration"
      role={banner ? "status" : undefined}
      data-outcome={outcome.kind}
      data-stage={banner ? stage : undefined}
      data-breakthrough={
        (banner &&
          stage === "result" &&
          outcome.kind === "gained" &&
          outcome.die < outcome.treasure.level) ||
        undefined
      }
      data-testid={banner ? TESTIDS.treasureExploration : undefined}
    >
      {banner && outcome.kind === "empty" && <EmptyCasket />}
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
              寻宝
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
              原骰 <span className="treasure-die">{outcome.die}</span> 点
              {outcome.kind === "waiting" && (
                <span>{explorationGap(outcome.treasure.level, outcome.die)}</span>
              )}
            </p>
          )}
        </div>
        {banner && outcome.kind !== "empty" && (
          <TreasureGauge
            level={outcome.treasure.level}
            die={outcome.die}
            points={
              resolved && step !== "die" ? pindianValue(outcome.die, outcome.bonus) : outcome.die
            }
          />
        )}
        {outcome.kind === "empty" && <p>珍宝牌堆已空</p>}
        {resolved && (
          <>
            {outcome.bonus !== undefined && (
              <p aria-hidden={step === "die"}>
                {PINDIAN_BONUS_CARD} <span className="treasure-bonus">+{outcome.bonus}</span> →{" "}
                {pindianValue(outcome.die, outcome.bonus)} 点
              </p>
            )}
            <div className="treasure-exploration-verdict">
              <p className="text-paper-dim" aria-hidden={step !== "points"}>
                {explorationGap(outcome.treasure.level, pindianValue(outcome.die, outcome.bonus))}
              </p>
              <p
                aria-hidden={step !== "result"}
                className={outcome.kind === "gained" ? "text-gold-bright" : "text-paper-dim"}
              >
                {outcome.kind === "gained" ? "获得珍宝" : "未得 · 放回牌堆底"}
                {banner && outcome.kind === "gained" && step === "result" && (
                  <svg viewBox="0 0 48 16" className="treasure-knot" aria-hidden>
                    <path
                      d="M1 8H11L17 2 23 8 17 14 11 8 17 5 31 11 37 8 31 2 25 8 31 14 37 8H47"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      pathLength="1"
                    />
                    <path d="M20 8 24 3 28 8 24 13Z" fill="currentColor" />
                  </svg>
                )}
              </p>
            </div>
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
