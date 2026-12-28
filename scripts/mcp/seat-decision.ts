import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import { jinnangCardOf, playedCardId } from "@dafung/core/engine/jinnang";
import { skillById } from "@dafung/core/engine/skills";
import { jinnangText } from "@dafung/core/engine/trend-range";
import type { JinnangInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { TargetSelection, TargetStep } from "@dafung/core/protocol/target-selection";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { HeadlessPlayer } from "../headless-player";

export type McpSeatNotice = Extract<
  GameEvent,
  { kind: "peekApplied" | "treasureTraded" | "bankruptcySettled" | "bankruptcySwept" }
>;

export function seatNotices(events: readonly GameEvent[], seat: number): McpSeatNotice[] {
  return events.filter((event): event is McpSeatNotice => {
    switch (event.kind) {
      case "peekApplied":
        return event.viewerSeat === seat;
      case "treasureTraded":
        return event.buyerSeat === seat || event.sellerSeat === seat;
      case "bankruptcySettled":
      case "bankruptcySwept":
        return event.seat === seat || event.creditor?.seat === seat;
      default:
        return false;
    }
  });
}

/** 决策、回合与公开余额供每次观察读取。较大的沙盘、资产与对局日志各有查询入口。 */
export function projectMcpSeatView({
  snapshot,
  decisionOptions,
  ...interaction
}: HeadlessPlayer["view"]) {
  return {
    ...interaction,
    // 其余候选由对应的交互视图交付。
    decisionOptions: decisionOptions?.kind === "landDecision" ? decisionOptions : undefined,
    snapshot: {
      gameId: snapshot.gameId,
      phase: snapshot.phase,
      setupPhase: snapshot.setupPhase,
      turnPhase: snapshot.turnPhase,
      turnNumber: snapshot.turnNumber,
      round: snapshot.round,
      trend: snapshot.trend,
      activeIndex: snapshot.activeIndex,
      decisionOwner: snapshot.decisionOwner,
      currentSetupPlayerIndex: snapshot.currentSetupPlayerIndex,
      offeredCapitals: snapshot.offeredCapitals,
      pendingLand: snapshot.pendingLand,
      pendingDebt: snapshot.pendingDebt,
      lastLandOutcome: snapshot.lastLandOutcome,
      reaction: snapshot.pendingReaction === null ? null : snapshot.pendingReaction.view,
      marchTargetTileIndex: snapshot.marchTargetTileIndex,
      targetNetWorth: snapshot.targetNetWorth,
      isOver: snapshot.isOver,
      winner: snapshot.winner,
      winReason: snapshot.winReason,
      logCount: snapshot.logCount,
      players: snapshot.players.map((player) => ({
        id: player.id,
        guohao: player.guohao,
        position: player.position,
        capitalIndex: player.capitalIndex,
        cash: player.cash,
        netWorth: player.netWorth,
        isBankrupt: player.isBankrupt,
        jinnangHandCount: player.jinnangHandCount,
      })),
    },
  };
}

type SeatView = ReturnType<typeof projectMcpSeatView>;
type Snapshot = SeatView["snapshot"];

type Progress = Pick<Snapshot, "turnPhase" | "turnNumber" | "activeIndex"> & { seat: number };
type Ongoing = Progress &
  ({ phase: "Setup"; setupPhase: Snapshot["setupPhase"] } | { phase: "Playing" }) & {
    autopilot?: SeatView["autopilot"];
  };

export type McpSeatDecision =
  | { status: "waiting"; phase: "Lobby"; decisionPoint: null }
  | (Ongoing & { status: "waiting"; decisionPoint: null; confirmedRoundSkillId?: string })
  | (Ongoing & {
      status: "decision";
      decisionPoint: string;
      own: ReturnType<typeof ownStatus>;
      decision: ReturnType<typeof currentDecision>;
    })
  | (Progress & {
      status: "gameOver";
      phase: "GameOver";
      decisionPoint: null;
      winner: Snapshot["winner"];
      winReason: Snapshot["winReason"];
      logCount: number;
    });

function ownStatus({
  guohao,
  cash,
  netWorth,
  position,
  capitalIndex,
}: Snapshot["players"][number]) {
  return { guohao, cash, netWorth, position, capitalIndex };
}

function targetNumbers({ cash, position, jinnangHandCount }: Snapshot["players"][number]) {
  return { cash, position, jinnangHandCount };
}

function currentTargets(
  { domain, min, max, candidates, selected, unavailableReason }: TargetStep & TargetSelection,
  { snapshot, seat }: SeatView,
) {
  const visibleCandidates: readonly (TargetStep["candidates"][number] &
    Partial<ReturnType<typeof targetNumbers>>)[] =
    domain === "city"
      ? candidates
      : candidates.map((candidate) => {
          if (!candidate.available || candidate.id === seat) return candidate;
          return { ...candidate, ...targetNumbers(snapshot.players[candidate.id]) };
        });
  return {
    domain,
    min,
    max,
    candidates: visibleCandidates,
    selected,
    unavailableReason,
  };
}

function handSelection(option: ChoiceOption) {
  if (isSkillOption(option)) {
    const { id: optionId, skillId } = option;
    return { kind: "skill" as const, optionId, skillId };
  }
  const { id: cardId, handIndex } = option;
  if (handIndex === undefined) throw new Error(`锦囊 ${cardId} 缺少手牌位置`);
  return {
    kind: "card" as const,
    cardId,
    handIndex,
    ...(option.asCardId === undefined ? {} : { asCardId: option.asCardId }),
  };
}

function handOption(option: ChoiceOption) {
  const selection = handSelection(option);
  const { available, reason } = option;
  if (selection.kind === "card") {
    const { cardText, cardTags, levy } = option;
    return { ...selection, available, reason, cardText, cardTags, levy };
  }
  const { label, skillText, skillCooldownLeft } = option;
  return { ...selection, label, available, reason, skillText, skillCooldownLeft };
}

function jinnangDecision(jinnang: JinnangInteractionView, view: SeatView) {
  const { stage, pendingJinnang, pendingSkill, options, selectedOption, targets } = jinnang;
  const base = {
    kind: "playJinnang" as const,
    confirmAction: jinnang.confirmAction,
    canConfirm: jinnang.canConfirm,
    canCancel: jinnang.canCancel,
    canPass: jinnang.canPass,
  };
  if (stage === "hand") {
    return {
      ...base,
      stage,
      options: options.map(handOption),
      ...(jinnang.stratagem === null ? {} : { stratagem: jinnang.stratagem }),
      selected: selectedOption === null ? null : handSelection(selectedOption),
    };
  }
  if (stage === "exchange") {
    if (pendingSkill === null) throw new Error("选牌步骤缺少已选技能");
    return {
      ...base,
      stage,
      skillId: pendingSkill.skillId,
      options: options.map(handOption),
      selected: jinnang.exchangeCards,
    };
  }
  if (targets === null) throw new Error("出牌目标步骤缺少候选");
  const step = { ...base, stage, targets: currentTargets(targets, view) };
  if (pendingJinnang !== null) {
    return {
      ...step,
      selected: {
        kind: "card" as const,
        ...pendingJinnang,
        cardText: jinnangText(jinnangCardOf(playedCardId(pendingJinnang)), view.snapshot.trend),
      },
    };
  }
  if (pendingSkill === null) throw new Error("出牌目标步骤缺少已选锦囊或技能");
  const { skillId } = pendingSkill;
  return {
    ...step,
    selected: { kind: "skill" as const, skillId, skillText: skillById(skillId).desc },
  };
}

function reactionWindow(window: NonNullable<Snapshot["reaction"]>) {
  const { kind, userSeat } = window;
  if (kind === "march") return { kind, userSeat, tileIndex: window.tileIndex };
  if (kind === "pindian") return { kind, userSeat, preview: window.preview };
  const { cardId, targets, counter } = window;
  return { kind, userSeat, cardId, targets, counter };
}

function currentDecision(view: SeatView) {
  const { capital, jinnang, reaction, decisionOptions, treasure, bankruptcy } = view;
  if (view.roundSkillDraft !== null) {
    const draft = view.roundSkillDraft;
    return {
      ...draft,
      canConfirm: draft.selectedSkillId !== null && draft.confirmedSkillId === null,
    };
  }
  if (reaction !== null) {
    const { deadlineAt, playable, selectedCard, canConfirm } = reaction;
    const window = view.snapshot.reaction;
    if (deadlineAt === null || window === null) throw new Error("响应窗操作权缺少公告或截止时刻");
    return {
      kind: "respondReaction" as const,
      window: reactionWindow(window),
      deadlineAt,
      playable,
      selectedHandIndex: selectedCard === null ? null : selectedCard.handIndex,
      marchTargets: reaction.marchTargets,
      selectedMarchTarget: reaction.selectedMarchTarget,
      canClearMarchTarget: reaction.canClearMarchTarget,
      canConfirm,
      canCancel: selectedCard !== null,
    };
  }
  if (capital !== null)
    return {
      kind: "pickCapital" as const,
      options: capital.options,
      selectedTileIndex: capital.selectedOption === null ? null : capital.selectedOption.tileIndex,
      canConfirm: capital.canConfirm,
    };
  if (view.skillSwap !== null) return view.skillSwap;
  if (view.contestPrize !== null) return { kind: "contestPrize" as const, ...view.contestPrize };
  if (jinnang !== null) return jinnangDecision(jinnang, view);
  if (decisionOptions?.kind === "landDecision") {
    const { kind, landing, options } = decisionOptions;
    return { kind, landing, options };
  }
  if (treasure !== null) {
    const { decision, mode, selectedTreasure, canConfirm } = treasure;
    return {
      ...decision,
      visitorCash: view.snapshot.players[decision.visitorSeat].cash,
      mode,
      selectedTreasureId: selectedTreasure === null ? null : selectedTreasure.id,
      canConfirm,
    };
  }
  if (bankruptcy !== null) {
    const {
      decision: { kind, debt, assets },
      selected,
      selectedValue,
      canConfirm,
    } = bankruptcy;
    return { kind, debt, assets, selected, selectedValue, canConfirm };
  }
  throw new Error("本席有操作权但缺少抉择");
}

/** 只从本席已认证的投影提取当前抉择，房间与事件游标由调用方处理。 */
export function projectMcpSeatDecision({ view }: { view: SeatView | null }): McpSeatDecision {
  if (view === null) return { status: "waiting", phase: "Lobby", decisionPoint: null };
  const { snapshot, seat, decisionPoint, interactive, reaction, autopilot, autopilotInteractive } =
    view;
  const { phase, setupPhase, turnPhase, turnNumber, activeIndex } = snapshot;
  const progress = { turnPhase, turnNumber, activeIndex, seat };
  if (phase === "GameOver") {
    const { winner, winReason, logCount } = snapshot;
    return {
      ...progress,
      status: "gameOver",
      phase,
      decisionPoint: null,
      winner,
      winReason,
      logCount,
    };
  }
  const ongoing: Ongoing = {
    ...progress,
    ...(phase === "Setup" ? { phase, setupPhase } : { phase }),
    ...(autopilotInteractive && autopilot !== undefined ? { autopilot } : {}),
  };
  if (
    !interactive ||
    decisionPoint === null ||
    (reaction !== null && (!reaction.canRespond || reaction.muted))
  ) {
    const confirmed = view.roundSkillDraft?.confirmedSkillId;
    return {
      ...ongoing,
      status: "waiting",
      decisionPoint: null,
      ...(confirmed == null ? {} : { confirmedRoundSkillId: confirmed }),
    };
  }

  const decision = currentDecision(view);
  return {
    ...ongoing,
    status: "decision",
    decisionPoint,
    own: ownStatus(snapshot.players[seat]),
    decision,
  };
}
