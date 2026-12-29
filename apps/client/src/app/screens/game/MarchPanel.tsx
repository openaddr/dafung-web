import type { Board } from "@dafung/core/engine/board";
import { skillById } from "@dafung/core/engine/skills";
import { trendMarchBonus } from "@dafung/core/engine/trend-march";
import { addMarchOrder, addMarchSkill, type MarchBonus } from "@app/fx/march-bonuses";
import { useFxStore } from "@app/fx/fxStore";
import { useMotionBeat } from "@app/fx/use-motion-beat";
import { useMarchSteps } from "@app/fx/useMarch";
import { type BroadcastGroup, type BroadcastMarch } from "@app/fx/recent-broadcast";
import {
  marchInspectionOf,
  sameMarchArrival,
  type ArrivalContext,
  type MarchArrival,
  type MarchReadout,
  type MarchTrail,
} from "@app/fx/presentation";
import type { GameSnapshot } from "@app/store/gameStore";
import { BroadcastStatus } from "./BroadcastLine";

type MarchEnding = Pick<MarchArrival, "interceptedBy" | "capitalHalt">;
type MarchReceipt = MarchEnding &
  Pick<MarchArrival, "walked"> & {
    totalSteps: number | null;
  };

/** 双箭只计已亮出的急行令。出令或大势生效时，播报一并列出行动席的疾行。 */
export function pendingMarchOrder(
  turn: BroadcastGroup | undefined,
  { turnPhase, turnNumber, activeIndex, players, trend }: GameSnapshot,
) {
  if (turnPhase !== "AwaitingJinnang" && turnPhase !== "Roll") return null;
  if (!turn || turn.turn !== turnNumber) return null;
  const bonuses: MarchBonus[] = [];
  for (const { source } of turn.actions) {
    if (source.kind !== "jinnang" || source.seat !== activeIndex) continue;
    addMarchOrder(bonuses, source.cardId);
  }
  const orderSteps = bonuses.reduce((sum, bonus) => sum + bonus.steps, 0);
  const trendSteps = trendMarchBonus(trend);
  if (orderSteps === 0 && trendSteps === 0) return null;
  for (const { skillId } of players[activeIndex].heldSkills)
    addMarchSkill(bonuses, activeIndex, skillId);
  if (trendSteps > 0) bonuses.push({ kind: "trend", steps: trendSteps });
  return { text: marchBonusText(bonuses), orderSteps };
}

export function marchArrivalVerb({ interceptedBy, capitalHalt }: MarchEnding): string {
  return interceptedBy !== undefined ? "止步" : capitalHalt ? "驻跸" : "到达";
}

export function marchInterceptionText({
  interceptedBy,
}: Pick<MarchEnding, "interceptedBy">): string | null {
  if (interceptedBy === undefined) return null;
  return `${interceptedBy.guohao} 打出「${interceptedBy.cardId}」`;
}

export function marchBonusText(bonuses: readonly MarchBonus[]): string {
  return bonuses
    .map((bonus) => {
      const name =
        bonus.kind === "trend"
          ? "急行千里"
          : bonus.kind === "jinnang"
            ? bonus.cardId
            : skillById(bonus.skillId).name;
      return `${name}+${bonus.steps}`;
    })
    .join(" ");
}

/** 行军状态和历史摘要共用落点、拦停和实际补给。 */
export function marchReceiptText(
  arrival: MarchReceipt,
  supply?: string,
  receipt?: BroadcastMarch | null,
): string | null {
  const gains: string[] = [];
  const intercepted = marchInterceptionText(arrival);
  if (intercepted) gains.push(intercepted);
  const { totalSteps, walked } = arrival;
  if (totalSteps !== null && totalSteps > walked) gains.push(`余 ${totalSteps - walked} 步作废`);
  if (receipt?.capitalRecovery !== undefined)
    gains.push(`防御 +${receipt.capitalRecovery} · 伤害榜已清空`);
  if (receipt?.maxed) gains.push("己方城池已满级");
  if (supply !== undefined) gains.push(supply);
  if (receipt?.rollIncome) gains.push(receipt.rollIncome);
  return gains.length === 0 ? null : gains.join(" · ");
}

export function MarchProgress({
  readout,
  compact = false,
  stopStyle,
}: {
  stopStyle?: React.CSSProperties;
  compact?: boolean;
  readout: MarchReadout | NonNullable<MarchTrail["progress"]>;
}) {
  const { die, walked, totalSteps, bonuses } = readout;
  const timeline = readout.stage === "moving" ? readout.timeline : undefined;
  const counter = useMarchSteps(timeline);
  return (
    <span className="march-progress">
      <span className="march-numbers">
        <span role="img" aria-label={`掷骰 ${die} 点`}>
          骰 {die}
        </span>
        {totalSteps > die && <span className="text-gold-bright">+{totalSteps - die}</span>}
        <span
          className={stopStyle && "march-intercept"}
          style={stopStyle}
          role="img"
          aria-label={`已走 ${walked} 格，计划 ${totalSteps} 格`}
        >
          {readout.stage === "moving" && timeline ? (
            <>
              <span className="sr-only">
                {walked}/{totalSteps}
              </span>
              <span
                aria-hidden="true"
                className="march-step-strip"
                ref={counter}
                data-steps={timeline.stops
                  .map((_, i) => `${readout.approach.length + i}/${totalSteps}`)
                  .join("\n")}
              />
            </>
          ) : (
            `${walked}/${totalSteps}`
          )}
        </span>
      </span>
      {!compact && bonuses && (
        <span className="march-bonuses max-w-[8em] whitespace-normal break-keep text-right">
          {marchBonusText(bonuses)}
        </span>
      )}
    </span>
  );
}

function MarchStatus({
  readout,
  snapshot,
  receipt,
  refusedBy,
}: {
  readout: MarchReadout;
  snapshot: GameSnapshot;
  receipt?: BroadcastMarch | null;
  refusedBy?: string;
}) {
  const { stage } = readout;
  const beat = useMotionBeat(
    stage === "arrived" && !readout.aligned ? readout.stopBeat : undefined,
  );
  const stopStyle = beat && {
    animationDelay: `${beat.delay}ms`,
    animationDuration: `${beat.duration}ms`,
  };
  const supply = useFxStore(({ pendingSupplies }) => {
    if (stage !== "arrived" || !readout.supply) return undefined;
    const { cashBefore, amount } = readout.supply;
    const after = cashBefore + amount;
    const reached = cashBefore < snapshot.targetNetWorth && after >= snapshot.targetNetWorth;
    const label = pendingSupplies.includes(readout.supply) ? "补给在途" : "补给";
    return `${label} +${amount} · ${cashBefore}→${after} 两${reached ? " · 达标" : ""}`;
  });
  // 棋子仍在走前段时，城主可能已经放行。等候只认这次行军当前公开的拦检窗。
  const view = snapshot.pendingReaction?.view;
  const waiting =
    view?.kind === "march" &&
    view.userSeat === readout.seat &&
    snapshot.turnNumber === readout.turn &&
    (stage === "moving" || (stage === "inspection" && view.tileIndex === readout.tileIndex))
      ? `等待「${snapshot.players[view.ownerSeat].guohao}」决定是否拦停`
      : null;
  const detail =
    stage === "arrived"
      ? marchReceiptText(readout, supply, receipt)
      : [waiting, receipt?.rollIncome].filter(Boolean).join(" · ") || null;
  const refusal = stage === "arrived" && refusedBy ? `城主${refusedBy}不交易` : null;
  const secondary = [refusal, detail].filter(Boolean).join(" · ") || null;
  return (
    <BroadcastStatus
      seat={readout}
      title={
        stage === "arrived"
          ? `${marchArrivalVerb(readout)}${readout.cityName}`
          : stage === "inspection"
            ? `暂停于${readout.cityName}`
            : readout.approach.length > 0
              ? "放行后继续行军"
              : "正在行军"
      }
      secondary={
        stopStyle ? (
          <span className="march-intercept" style={stopStyle}>
            {secondary}
          </span>
        ) : (
          secondary
        )
      }
      figure={<MarchProgress readout={readout} stopStyle={stopStyle} />}
    />
  );
}

/** 购地、升级只借题头显示本次骰点和步数，不从播报取上一笔回执。 */
export function LandingProgress({ landing }: { landing: ArrivalContext }) {
  const readout = useFxStore(({ marchReadout, marchArrival }) => {
    if (
      marchReadout?.stage === "moving" &&
      marchReadout.seat === landing.seat &&
      marchReadout.turn === landing.turn
    )
      return marchReadout;
    return marchArrival?.stage === "arrived" && sameMarchArrival(marchArrival, landing)
      ? marchArrival
      : null;
  });
  return readout && <MarchProgress readout={readout} compact />;
}

interface MarchPanelProps {
  snapshot: GameSnapshot;
  board: Board;
  receipt?: BroadcastMarch | null;
  refusedBy?: string;
}

/** 播报页沿行军演出更新，拦检也可由当前摘要恢复。 */
export function MarchPanel({ snapshot, board, receipt, refusedBy }: MarchPanelProps) {
  const readout = useFxStore((s) =>
    refusedBy !== undefined && s.marchReadout === null ? s.marchArrival : s.marchReadout,
  );
  const inspection = marchInspectionOf(snapshot);
  const atInspection = inspection === null ? null : snapshot.players[inspection.seat];
  const approaching = useFxStore((s) => atInspection !== null && s.marching.has(atInspection.id));
  if (
    readout !== null &&
    readout.stage !== "restored" &&
    (readout.stage !== "arrived" || inspection === null) &&
    (inspection === null || readout.turn === inspection.turn || approaching)
  )
    return (
      <MarchStatus readout={readout} snapshot={snapshot} receipt={receipt} refusedBy={refusedBy} />
    );
  if (inspection !== null && atInspection !== null && !approaching) {
    return (
      <MarchStatus
        snapshot={snapshot}
        readout={{
          ...inspection,
          origin: atInspection.position,
          guohao: atInspection.guohao,
          colorIndex: atInspection.colorIndex,
          stage: "inspection",
          cityName: board.at(inspection.tileIndex).name,
        }}
      />
    );
  }
  return null;
}
