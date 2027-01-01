import type { Board } from "@dafung/core/engine/board";
import { DEFAULT_DIE_FACES } from "@dafung/core/engine/dice";
import { formatMoney } from "@dafung/core/engine/money";
import { skillById, skillDieFaces, YINGZI_SKILL_ID } from "@dafung/core/engine/skills";
import { trendMarchBonus } from "@dafung/core/engine/trend-march";
import { CanceledStep, MarchMark, MarchSupplyMark } from "@app/components/board/MarchSteps";
import { Spear } from "@app/fx/JinnangArt";
import {
  addMarchOrder,
  addMarchSkill,
  marchStepSources,
  type MarchBonus,
} from "@app/fx/march-bonuses";
import { useFxStore } from "@app/fx/fxStore";
import { useMotionBeat } from "@app/fx/use-motion-beat";
import { useMarchSteps } from "@app/fx/useMarch";
import type { PublicActionGroup, PublicMarch } from "@app/fx/public-actions";
import {
  marchInspectionOf,
  sameMarchArrival,
  type ArrivalContext,
  type MarchArrival,
  type MarchReadout,
  type MarchTrail,
} from "@app/fx/presentation";
import type { GameSnapshot } from "@app/store/gameStore";
import { Sym } from "../shared/Sym";
import { BroadcastStatus } from "./BroadcastLine";
import { MatchSeal } from "./MatchHeading";

type MarchEnding = Pick<MarchArrival, "interceptedBy" | "capitalHalt">;
type MarchReceipt = MarchEnding &
  Pick<MarchArrival, "walked"> & {
    totalSteps: number | null;
  };

/** 双箭只计已亮出的急行令。待掷的骰面和行军时的增步分列，不预判落点。 */
export function pendingMarchOrder(turn: PublicActionGroup | undefined, snapshot: GameSnapshot) {
  const { turnPhase, turnNumber, activeIndex, players, trend } = snapshot;
  if (turnPhase !== "AwaitingJinnang" && turnPhase !== "Roll") return null;
  if (!turn || turn.turn !== turnNumber) return null;
  const orders: MarchBonus[] = [];
  for (const { source } of turn.actions) {
    if (source.kind !== "jinnang" || source.seat !== activeIndex) continue;
    addMarchOrder(orders, source.cardId);
  }
  const orderSteps = orders.reduce((sum, bonus) => sum + bonus.steps, 0);
  const bonuses: MarchBonus[] = [];
  const trendSteps = trendMarchBonus(trend);
  for (const { skillId } of players[activeIndex].heldSkills)
    addMarchSkill(bonuses, activeIndex, skillId);
  if (trendSteps > 0) bonuses.push({ kind: "trend", steps: trendSteps });
  const faces = skillDieFaces(snapshot, activeIndex);
  const dieRange =
    faces === DEFAULT_DIE_FACES ? "" : `${skillById(YINGZI_SKILL_ID).name} 1–${faces} 点`;
  const applied = marchBonusText(orders);
  const automatic = bonuses.length ? `行军时 ${marchBonusText(bonuses)}` : "";
  const text = [dieRange, applied, automatic].filter(Boolean).join(" · ");
  return text
    ? {
        text,
        orderSteps,
        dieRange,
        orders,
        bonuses,
        broadcast: orderSteps > 0 || trendSteps > 0,
      }
    : null;
}

function arrivalAt(arrival: MarchArrival | MarchTrail | null, landing: ArrivalContext) {
  return arrival?.stage === "arrived" && sameMarchArrival(arrival, landing) ? arrival : null;
}

// 早到的应答可能已换窗或收窗。只从当前公开的拦检窗读待答席。
function waitingMarchOwner(snapshot: GameSnapshot, readout: MarchReadout) {
  const view = snapshot.pendingReaction?.view;
  return view?.kind === "march" &&
    view.userSeat === readout.seat &&
    snapshot.turnNumber === readout.turn &&
    (readout.stage === "moving" ||
      (readout.stage === "inspection" && view.tileIndex === readout.tileIndex))
    ? snapshot.players[view.ownerSeat]
    : null;
}

/** 交易和购地、升级只读本次实际回合的行军。 */
export function useMarchProgress(landing: ArrivalContext) {
  return useFxStore(({ marchReadout, marchArrival }) => {
    if (
      marchReadout?.stage === "moving" &&
      marchReadout.seat === landing.seat &&
      marchReadout.turn === landing.turn
    )
      return marchReadout;
    return arrivalAt(marchArrival, landing);
  });
}

export function ResourceMarch({
  snapshot,
  order,
}: {
  snapshot: GameSnapshot;
  board: Board;
  order: ReturnType<typeof pendingMarchOrder>;
}) {
  const { pendingLand, treasureVisitor, lastMove, activeIndex, turnNumber } = snapshot;
  const readout = useFxStore(({ marchReadout, marchArrival, pendingSupplies }) => {
    // 旁观席收到下一次落地时，上一席仍可能在走。先跟棋子，到达后再留读数。
    if (marchReadout) return marchReadout;
    if (
      marchArrival?.stage === "arrived" &&
      marchArrival.supply &&
      pendingSupplies.includes(marchArrival.supply)
    )
      return marchArrival;
    if ((!pendingLand && !treasureVisitor) || !lastMove) return null;
    return arrivalAt(marchArrival, {
      seat: activeIndex,
      turn: turnNumber,
      tileIndex: lastMove.landIndex,
    });
  });
  const supply = readout?.stage === "arrived" ? readout.supply : undefined;
  const flying = useFxStore((s) => supply !== undefined && s.pendingSupplies.includes(supply));
  if (readout !== null) {
    const { stage, walked, totalSteps, bonuses } = readout;
    const ended = stage === "arrived";
    const owner = waitingMarchOwner(snapshot, readout);
    return (
      <div className="resource-march" role="group" aria-label="行军进度">
        <MatchSeal player={readout} />
        <div>
          <div className="march-course">
            <MarchProgress readout={readout} compact />
            <span className="march-marks" aria-hidden>
              {marchStepSources(readout).map((source, step) => (
                <i
                  key={step}
                  data-source={source}
                  data-walked={step < walked || undefined}
                  data-void={(ended && step >= walked) || undefined}
                >
                  {ended && step >= walked && <CanceledStep arrival={readout} step={step} />}
                </i>
              ))}
            </span>
            {stage === "moving" && readout.approach.length > 0 && (
              <>
                <Sym name="play" className="text-gold-bright" size={12} />
                <span className="sr-only">继续行军</span>
              </>
            )}
            {stage !== "moving" && (
              <span className="march-stop" data-paused={stage === "inspection" || undefined}>
                {ended && readout.ownCapital && <MarchSupplyMark supply={supply} />}
                {ended && readout.interceptedBy && (
                  <svg aria-hidden="true" className="march-block" viewBox="-100 -105 200 192">
                    {[-1, 1].map((side) => (
                      <g key={side} transform={`scale(${side} 1) rotate(43)`}>
                        <Spear />
                      </g>
                    ))}
                  </svg>
                )}
                <span className="sr-only">
                  {stage === "inspection" ? "暂驻" : marchArrivalVerb(readout)}
                </span>
                {readout.cityName}
                {stage === "arrived" && readout.interceptedBy && (
                  <>
                    <MatchSeal player={snapshot.players[readout.interceptedBy.seat]} />
                    <span className="sr-only">打出「{readout.interceptedBy.cardId}」</span>
                  </>
                )}
              </span>
            )}
            {owner && (
              <span className="march-waiting">
                <span className="sr-only">等待</span>
                <MatchSeal player={owner} />
              </span>
            )}
            {ended && walked < totalSteps && (
              <span className="sr-only">余 {totalSteps - walked} 步作废</span>
            )}
            {supply && (
              <span className="sr-only">
                {flying ? "补给在途" : "补给到账"} {formatMoney(supply.amount)}
              </span>
            )}
          </div>
          {bonuses && <MarchSources bonuses={bonuses} />}
        </div>
      </div>
    );
  }
  if (order === null) return null;
  return (
    <div className="resource-march" role="group" aria-label="行军准备">
      <MatchSeal player={snapshot.players[snapshot.activeIndex]} />
      <div className="march-plan">
        {order.dieRange && <span>{order.dieRange}</span>}
        {order.orders.length > 0 && (
          <span className="march-applied">
            <span className="sr-only">已生效</span>
            <MarchSources bonuses={order.orders} />
          </span>
        )}
        {order.bonuses.length > 0 && (
          <span className="march-automatic">
            <span className="sr-only">行军时</span>
            <MarchSources bonuses={order.bonuses} />
          </span>
        )}
      </div>
    </div>
  );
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

function marchBonusName(bonus: MarchBonus): string {
  if (bonus.kind === "trend") return "急行千里";
  if (bonus.kind === "jinnang") return bonus.cardId;
  return skillById(bonus.skillId).name;
}

export function marchBonusText(bonuses: readonly MarchBonus[]): string {
  return bonuses.map((bonus) => `${marchBonusName(bonus)}+${bonus.steps}`).join(" ");
}

function MarchSources({ bonuses }: { bonuses: readonly MarchBonus[] }) {
  return (
    <span className="march-bonuses march-sources">
      {bonuses.map((bonus) => (
        <span key={marchBonusName(bonus)}>
          <MarchMark source={bonus.kind} origin />
          {marchBonusName(bonus)}+{bonus.steps}
        </span>
      ))}
    </span>
  );
}

/** 行军状态和历史摘要共用落点、拦停和实际补给。 */
export function marchReceiptText(
  arrival: MarchReceipt,
  supply?: string,
  receipt?: PublicMarch | null,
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
  readout: MarchReadout;
}) {
  const { die, walked, totalSteps, bonuses } = readout;
  const timeline = readout.stage === "moving" ? readout.timeline : undefined;
  const counter = useMarchSteps(timeline);
  return (
    <span className="march-progress">
      <span className="march-numbers">
        <span
          className="march-face"
          role="img"
          aria-label={`掷骰 ${die} 点`}
          data-march-origin="die"
        >
          <span className="sr-only">骰 </span>
          {die}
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
      {!compact && bonuses && <MarchSources bonuses={bonuses} />}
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
  receipt?: PublicMarch | null;
  refusedBy?: string;
}) {
  const { stage } = readout;
  const beat = useMotionBeat(
    stage === "arrived" && readout.interceptedBy && !readout.aligned ? readout.stopBeat : undefined,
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
  const owner = waitingMarchOwner(snapshot, readout);
  const waiting = owner && `等待「${owner.guohao}」决定是否拦停`;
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

/** 购地、升级把原骰与步数留在题头，来源用下方通栏，避免挤掉暂收钮。 */
export function LandingProgress({
  landing,
  breakdown,
}: {
  landing: ArrivalContext;
  breakdown?: boolean;
}) {
  const readout = useMarchProgress(landing);
  if (!readout) return null;
  if (breakdown) return readout.bonuses && <MarchSources bonuses={readout.bonuses} />;
  return <MarchProgress readout={readout} compact />;
}

interface MarchPanelProps {
  snapshot: GameSnapshot;
  board: Board;
  receipt?: PublicMarch | null;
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
