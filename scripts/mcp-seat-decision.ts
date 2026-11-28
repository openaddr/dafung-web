import { isSkillOption, type ChoiceOption } from "@dafung/core/engine/choices";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { skillById } from "@dafung/core/engine/skills";
import type { JinnangInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { TargetSelection, TargetStep } from "@dafung/core/protocol/target-selection";
import type { McpTestRoom } from "./mcp-test-room";

type Observation = ReturnType<McpTestRoom["observe"]>;
type SeatView = NonNullable<Observation["view"]>;
type Snapshot = SeatView["snapshot"];

type Progress = Pick<Snapshot, "turnPhase" | "turnNumber" | "activeIndex"> & { seat: number };
type Ongoing = Progress &
  ({ phase: "Setup"; setupPhase: Snapshot["setupPhase"] } | { phase: "Playing" }) & {
    autopilot?: SeatView["autopilot"];
  };

export type McpSeatDecision =
  | { status: "waiting"; phase: "Lobby"; decisionPoint: null }
  | (Ongoing & { status: "waiting"; decisionPoint: null })
  | (Ongoing & {
      status: "decision";
      decisionPoint: string;
      own: ReturnType<typeof ownStatus>;
      decision: ReturnType<typeof currentDecision>;
      heroDismissal?: NonNullable<SeatView["heroDismissal"]>;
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
  stamina,
  position,
  capitalIndex,
}: Snapshot["players"][number]) {
  return { guohao, cash, netWorth, stamina, position, capitalIndex };
}

function targetNumbers({ cash, stamina, position, jinnangHandCount }: Snapshot["players"][number]) {
  return { cash, stamina, position, jinnangHandCount };
}

function currentTargets(
  {
    domain,
    min,
    max,
    candidates,
    selected,
    firstSeat,
    unavailableReason,
  }: TargetStep & TargetSelection,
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
    firstSeat,
    unavailableReason,
  };
}

function handSelection(option: ChoiceOption) {
  if (isSkillOption(option)) {
    const { id: optionId, skillId, skillHeroId: heroId } = option;
    return { kind: "skill" as const, optionId, skillId, heroId };
  }
  const { id: cardId, handIndex } = option;
  if (handIndex === undefined) throw new Error(`锦囊 ${cardId} 缺少手牌位置`);
  return { kind: "card" as const, cardId, handIndex };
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
  const { skillBookStudy: study } = view;
  const { stage, pendingJinnang, pendingSkill, options, skillBooks, selectedOption, targets } =
    jinnang;
  const base = {
    kind: "playJinnang" as const,
    confirmAction: study === null ? jinnang.confirmAction : ("learnSkill" as const),
    canConfirm: study === null ? jinnang.canConfirm : study.canConfirm,
    canBack: jinnang.canBack,
    canCancel: study !== null || jinnang.canCancel,
    canPass: jinnang.canPass,
  };
  if (stage === "hand") {
    return {
      ...base,
      stage,
      options: options.map(handOption),
      selected: selectedOption === null ? null : handSelection(selectedOption),
      ...(skillBooks.length > 0 ? { skillBooks } : {}),
      ...(study === null
        ? {}
        : { study: { treasureId: study.book.treasureId, learnerHeroId: study.learnerHeroId } }),
    };
  }
  if (targets === null) throw new Error("出牌目标步骤缺少候选");
  const step = { ...base, stage, targets: currentTargets(targets, view) };
  if (pendingJinnang !== null) {
    const { cardId, handIndex } = pendingJinnang;
    return {
      ...step,
      selected: { kind: "card" as const, cardId, handIndex, cardText: jinnangCardOf(cardId).text },
    };
  }
  if (pendingSkill === null) throw new Error("出牌目标步骤缺少已选锦囊或技能");
  const { heroId, skillId } = pendingSkill;
  return {
    ...step,
    selected: { kind: "skill" as const, heroId, skillId, skillText: skillById(skillId).desc },
  };
}

function reactionWindow(window: NonNullable<Snapshot["reaction"]>) {
  const { kind, userSeat } = window;
  if (kind === "march") return { kind, userSeat, tileIndex: window.tileIndex };
  const { cardId, targets, counter } = window;
  return { kind, userSeat, cardId, targets, counter };
}

function currentDecision(view: SeatView) {
  const {
    capital,
    recruitment,
    jinnang,
    reaction,
    decisionOptions,
    skillChoice,
    treasure,
    bankruptcy,
    heroDismissal,
  } = view;
  if (reaction !== null) {
    const { deadlineAt, playable, selectedCard, canConfirm } = reaction;
    const window = view.snapshot.reaction;
    if (deadlineAt === null || window === null) throw new Error("反应操作权缺少反应窗或截止时刻");
    return {
      kind: "respondReaction" as const,
      window: reactionWindow(window),
      deadlineAt,
      playable,
      selectedHandIndex: selectedCard === null ? null : selectedCard.handIndex,
      canConfirm,
      canCancel: canConfirm,
    };
  }
  if (capital !== null)
    return {
      kind: "pickCapital" as const,
      options: capital.options,
      selectedTileIndex: capital.selectedOption === null ? null : capital.selectedOption.tileIndex,
      canConfirm: capital.canConfirm,
    };
  if (jinnang !== null) return jinnangDecision(jinnang, view);
  if (decisionOptions?.kind === "landDecision") {
    const { kind, landing, options } = decisionOptions;
    return { kind, landing, options };
  }
  if (recruitment !== null) {
    return {
      kind: "recruitment" as const,
      options: recruitment.options,
      selectedOptionId: recruitment.selectedCandidate?.id ?? null,
      canConfirm: recruitment.canConfirm,
    };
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
  if (skillChoice !== null) {
    const { decision, targets, canConfirm, canPass } = skillChoice;
    const { kind, heroId, skillId, fixedTargetSeat } = decision;
    return {
      kind,
      heroId,
      skillId,
      skillText: skillById(skillId).desc,
      ...(targets === null ? { fixedTargetSeat } : { targets: currentTargets(targets, view) }),
      canConfirm,
      canPass,
    };
  }
  if (heroDismissal !== null) return { kind: "heroDismissal" as const, ...heroDismissal };
  throw new Error("本席有操作权但缺少抉择");
}

/** 只从本席已认证的投影提取当前抉择，房间与事件游标由调用方处理。 */
export function projectMcpSeatDecision({ view }: Observation): McpSeatDecision {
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
  )
    return { ...ongoing, status: "waiting", decisionPoint: null };

  const decision = currentDecision(view);
  const { heroDismissal } = view;
  return {
    ...ongoing,
    status: "decision",
    decisionPoint,
    own: ownStatus(snapshot.players[seat]),
    decision,
    ...(decision.kind !== "heroDismissal" &&
    heroDismissal?.options.some(({ available }) => available)
      ? { heroDismissal }
      : {}),
  };
}
