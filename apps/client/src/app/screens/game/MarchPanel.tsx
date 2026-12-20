import type { Board } from "@dafung/core/engine/board";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { skillById } from "@dafung/core/engine/skills";
import { useFxStore } from "@app/fx/fxStore";
import { useMarchSteps } from "@app/fx/useMarch";
import {
  visibleBroadcast,
  type BroadcastGroup,
  type BroadcastMarch,
} from "@app/fx/recent-broadcast";
import {
  marchInspectionOf,
  sameMarchArrival,
  type ActionProgress,
  type ArrivalContext,
  type MarchArrival,
  type MarchBonus,
  type MarchCityDraw,
  type MarchReadout,
  type MarchTrail,
} from "@app/fx/presentation";
import type { GameSnapshot } from "@app/store/gameStore";
import { BroadcastStatus } from "./BroadcastLine";
import { MatchEventLine } from "./MatchPanel";
import "./march-progress.css";

type MarchEnding = Pick<MarchArrival, "interceptedBy" | "capitalHalt">;
type MarchReceipt = MarchEnding &
  Pick<MarchArrival, "walked"> & {
    totalSteps: number | null;
  };

/** 出牌到掷骰之间只计本回合已经亮过的增步牌。技能到行军前实际触发时才列出。 */
export function pendingMarchOrder(
  groups: readonly BroadcastGroup[],
  progress: ActionProgress | null,
  { turnPhase, turnNumber, activeIndex }: GameSnapshot,
): string | null {
  if (turnPhase !== "AwaitingJinnang" && turnPhase !== "Roll") return null;
  const turn = visibleBroadcast(groups, progress).find(
    (group) => group.kind === "turn" && group.turn === turnNumber,
  );
  if (!turn) return null;
  const steps = new Map<string, number>();
  for (const { source } of turn.actions) {
    if (source.kind !== "jinnang" || source.seat !== activeIndex) continue;
    const { effect } = jinnangCardOf(source.cardId);
    if (effect.kind === "marchBonus")
      steps.set(source.cardId, (steps.get(source.cardId) ?? 0) + effect.steps);
  }
  return steps.size === 0 ? null : Array.from(steps, ([id, count]) => `${id}+${count}`).join(" ");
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
      const name = bonus.kind === "jinnang" ? bonus.cardId : skillById(bonus.skillId).name;
      return `${name}+${bonus.steps}`;
    })
    .join(" ");
}

function passedDrawText(draws: readonly MarchCityDraw[]): string | null {
  if (draws.length === 0) return null;
  if (draws.length === 1) return `${draws[0].cityName} · 锦囊 +${draws[0].count}`;
  return `锦囊 ${draws.map(({ cityName, count }) => `${cityName}+${count}`).join(" · ")}`;
}

/** 行军状态、落地抉择和历史摘要共用逐城记录，落地摸牌或补给不覆盖路上的来源。 */
export function marchReceiptText(
  arrival: MarchReceipt,
  draws: readonly MarchCityDraw[],
  cards: number,
  supply?: string,
  receipt?: BroadcastMarch | null,
): string | null {
  const gains: string[] = [];
  const intercepted = marchInterceptionText(arrival);
  if (intercepted) gains.push(intercepted);
  const { totalSteps, walked } = arrival;
  if (totalSteps !== null && totalSteps > walked) gains.push(`余 ${totalSteps - walked} 步作废`);
  if (receipt?.capitalRecovery !== undefined)
    gains.push(`防御 +${receipt.capitalRecovery} · 伤害榜已清`);
  const passed = passedDrawText(draws);
  if (passed) gains.push(passed);
  if (cards > 0) gains.push(`摸 ${cards} 张锦囊`);
  if (receipt?.maxed) gains.push("满级己城，无须升级");
  if (supply !== undefined) gains.push(supply);
  if (receipt?.rollIncome) gains.push(receipt.rollIncome);
  return gains.length === 0 ? null : gains.join(" · ");
}

export function MarchProgress({
  readout,
}: {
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
        <span role="img" aria-label={`已走 ${walked} 格，计划 ${totalSteps} 格`}>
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
      {bonuses && <span className="march-bonuses">{marchBonusText(bonuses)}</span>}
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
      ? `拦检待「${snapshot.players[view.ownerSeat].guohao}」答复`
      : null;
  const detail =
    stage === "arrived"
      ? marchReceiptText(readout, readout.passedDraws, readout.cards, supply, receipt)
      : [waiting, passedDrawText(readout.passedDraws), receipt?.rollIncome]
          .filter(Boolean)
          .join(" · ") || null;
  const refusal = stage === "arrived" && refusedBy ? `城主${refusedBy}不交易 · 无收付` : null;
  return (
    <BroadcastStatus
      seat={readout}
      title={
        stage === "arrived"
          ? `${marchArrivalVerb(readout)}${readout.cityName}`
          : stage === "inspection"
            ? `暂停于${readout.cityName}`
            : readout.approach.length > 0
              ? "放行续走"
              : "正在行军"
      }
      secondary={[refusal, detail].filter(Boolean).join(" · ") || null}
      figure={<MarchProgress readout={readout} />}
    />
  );
}

interface MarchPanelProps {
  snapshot: GameSnapshot;
  board: Board;
  receipt?: BroadcastMarch | null;
  refusedBy?: string;
  /** 同一行军的落地抉择保留一行上下文。 */
  arrival?: ArrivalContext;
}

/** 顶部状态沿行军演出更新，拦检也可由当前摘要恢复。 */
export function MarchPanel({ snapshot, board, arrival, receipt, refusedBy }: MarchPanelProps) {
  const readout = useFxStore((s) =>
    arrival !== undefined || (refusedBy !== undefined && s.marchReadout === null)
      ? s.marchArrival
      : s.marchReadout,
  );
  const inspection = arrival === undefined ? marchInspectionOf(snapshot) : null;
  const atInspection = inspection === null ? null : snapshot.players[inspection.seat];
  const approaching = useFxStore((s) => atInspection !== null && s.marching.has(atInspection.id));
  if (arrival !== undefined) {
    if (readout?.stage !== "arrived" || !sameMarchArrival(readout, arrival)) return null;
    const detail = marchReceiptText(readout, readout.passedDraws, readout.cards);
    return (
      <MatchEventLine
        colorIndex={readout.colorIndex}
        title={`${readout.guohao} ${marchArrivalVerb(readout)}${readout.cityName}`}
        detail={
          <>
            <MarchProgress readout={readout} />
            {detail !== null && <span className="march-receipt">{detail}</span>}
          </>
        }
      />
    );
  }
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
          passedDraws: [],
          stage: "inspection",
          cityName: board.at(inspection.tileIndex).name,
        }}
      />
    );
  }
  return null;
}
