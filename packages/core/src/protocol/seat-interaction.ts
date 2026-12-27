import type { RoundSkillDecision } from "../room/round-skill-decisions";
import type { SkillHandCard } from "../engine/active-skill-command";
import { sameBankruptcyAsset, type BankruptcyAsset } from "../engine/bankruptcy";
import { isSkillOption, type ChoiceOption } from "../engine/choices";
import { contestPrizeUnavailableReason, type ContestPrizes } from "../engine/contest-prize";
import {
  JINNANG_TARGET_SELECTIONS,
  jinnangCardOf,
  playedCardId,
  SINGLE_TARGET,
} from "../engine/jinnang";
import type { PendingActiveSkill, PendingJinnang } from "../engine/jinnang-execution";
import { isActiveSkill, skillById } from "../engine/skills";
import { treasureCatalogEntryOf } from "../engine/treasures";
import type { SeatSnapshot } from "./seat-record";
import type { BankruptcyDecision } from "../room/bankruptcy-decisions";
import type { SkillSwapDecision } from "../room/skill-swap-decisions";
import type {
  TreasureDecision,
  TreasureTradeCandidate,
  TreasureTradeIntent,
  TreasureTradeMode,
} from "../room/treasure-decisions";
import {
  reactionStatusForSeat,
  type ReactionCardOption,
  type ReactionSeatSnapshot,
} from "./reaction-choices";
import {
  targetCandidates,
  targetSelection,
  toggleTarget,
  type TargetDraft,
  type TargetStep,
} from "./target-selection";
import type {
  AutopilotCommand,
  CapitalOption,
  JinnangDecisionOptions,
  LandDecisionCommand,
  PlayerCommand,
  SeatDecision,
} from "./wire";

/** 交互只消费已经投给本座的局面。调用方可以保留其余公开字段供查询。 */
type PlayerSeatSnapshot = ReactionSeatSnapshot &
  Pick<
    SeatSnapshot,
    "gameId" | "players" | "activeIndex" | "turnNumber" | "roundSkillDraft" | "choices"
  >;

export interface SeatInteractionState<S extends PlayerSeatSnapshot> extends SeatDecision {
  readonly snapshot: S;
  readonly seat: number;
  readonly interactive: boolean;
  readonly autopilotOn: boolean;
  readonly autopilotInteractive?: boolean;
  /** 下行时限换算到本席单调时钟的截止时刻。 */
  readonly reactionDeadlineAt?: number | null;
}

export type SeatIntent =
  | { type: "selectCapital"; tileIndex: number }
  | AutopilotCommand
  | { type: "chooseLand"; command: LandDecisionCommand["type"] }
  | { type: "selectSkillSwapCandidate" | "selectSkillToReplace"; skillId: string }
  | { type: "keepSkills" }
  | TreasureTradeIntent
  | { type: "addBankruptcyAsset" | "removeBankruptcyAsset"; asset: BankruptcyAsset }
  | { type: "declareBankruptcy" }
  | { type: "selectRoundSkill"; skillId: string }
  | { type: "selectContestPrize"; index: number }
  | { type: "selectCard"; handIndex: number }
  | { type: "selectStratagem"; handIndex: number }
  | { type: "selectSkill"; optionId: string }
  | { type: "toggleTarget"; id: number }
  | { type: "muteReactions" }
  | { type: "confirm" | "back" | "cancel" | "pass" };

export type SeatIntentResult =
  | { status: "draft" | "submitted" }
  | { status: "unavailable"; reason: string };

export interface JinnangInteractionView {
  readonly stage: "hand" | "target" | "exchange";
  readonly pendingJinnang: PendingJinnang | null;
  readonly pendingSkill: PendingActiveSkill | null;
  readonly options: readonly ChoiceOption[];
  readonly stratagem: (ChoiceOption & { asCardId: string }) | null;
  readonly selectedOption: ChoiceOption | null;
  /** 草选或房间保留的实牌位置。 */
  readonly selectedHandIndex: number | null;
  readonly exchangeCards: readonly SkillHandCard[];
  readonly targets: (TargetStep & ReturnType<typeof targetSelection>) | null;
  readonly confirmAction:
    | "selectTargets"
    | "selectCards"
    | "confirmTarget"
    | "playCard"
    | "useSkill";
  readonly canConfirm: boolean;
  readonly confirmUnavailableReason: string | null;
  readonly canCancel: boolean;
  readonly canPass: boolean;
}

export interface CapitalInteractionView {
  readonly options: readonly CapitalOption[];
  readonly selectedOption: CapitalOption | null;
  readonly canConfirm: boolean;
}

export interface SkillSwapInteractionView extends SkillSwapDecision {
  readonly newSkillId: string | null;
  readonly oldSkillId: string | null;
  readonly canConfirm: boolean;
}

interface TreasureInteractionView {
  readonly decision: TreasureDecision;
  readonly mode: Exclude<TreasureTradeMode, "skip"> | null;
  readonly selectedTreasure: TreasureTradeCandidate | null;
  readonly canCancel: boolean;
  readonly canConfirm: boolean;
}

export interface BankruptcyInteractionView {
  readonly decision: BankruptcyDecision;
  readonly selected: readonly BankruptcyAsset[];
  readonly selectedValue: number;
  readonly canConfirm: boolean;
}

export interface RoundSkillDraftInteractionView extends RoundSkillDecision {
  selectedSkillId: string | null;
}

export interface ContestPrizeInteractionView {
  readonly candidates: ContestPrizes;
  readonly selectedIndex: number | null;
  readonly canConfirm: boolean;
}

type ReactionInteractionView = NonNullable<ReturnType<typeof reactionStatusForSeat>> & {
  readonly playable: readonly ReactionCardOption[];
  readonly selectedCard: ReactionCardOption | null;
  readonly marchTargets: readonly number[];
  readonly selectedMarchTarget: number | null;
  readonly canClearMarchTarget: boolean;
  readonly canConfirm: boolean;
  readonly muted: boolean;
  readonly deadlineAt: number | null;
};

export interface SeatInteractionView<S extends PlayerSeatSnapshot> extends SeatInteractionState<S> {
  readonly capital: CapitalInteractionView | null;
  readonly treasure: TreasureInteractionView | null;
  readonly roundSkillDraft: RoundSkillDraftInteractionView | null;
  readonly contestPrize: ContestPrizeInteractionView | null;
  readonly skillSwap: SkillSwapInteractionView | null;
  readonly bankruptcy: BankruptcyInteractionView | null;
  readonly jinnang: JinnangInteractionView | null;
  readonly reaction: ReactionInteractionView | null;
}

function currentTargets(
  { pendingJinnang: card, pendingSkill }: JinnangDecisionOptions,
  choices: readonly ChoiceOption[],
): TargetStep | "exchange" | null {
  if (card !== null) {
    const cardId = playedCardId(card);
    const selection = JINNANG_TARGET_SELECTIONS[jinnangCardOf(cardId).targetDomain];
    if (selection === null) throw new Error(`锦囊【${cardId}】没有目标段`);
    return {
      ...selection,
      candidates: targetCandidates(choices, selection.domain),
    };
  }
  if (pendingSkill === null) return null;
  const skill = skillById(pendingSkill.skillId);
  if (!isActiveSkill(skill)) throw new Error(`技能【${skill.name}】没有目标段`);
  if (skill.target === "hand") return "exchange";
  return {
    domain: skill.target,
    ...SINGLE_TARGET,
    candidates: targetCandidates(choices, skill.target),
  };
}

function optionCommand(option: ChoiceOption) {
  if (isSkillOption(option)) {
    return { type: "useSkill" as const, skillId: option.skillId };
  }
  if (option.handIndex === undefined) throw new Error(`锦囊选项 ${option.id} 缺少手牌位置`);
  return {
    type: "useJinnang" as const,
    cardId: option.id,
    handIndex: option.handIndex,
    ...(option.asCardId === undefined ? {} : { asCardId: option.asCardId }),
  };
}

function confirmAction(
  { pendingJinnang, pendingSkill }: JinnangDecisionOptions,
  selected: ChoiceOption | null,
): JinnangInteractionView["confirmAction"] {
  if (pendingJinnang !== null) return "confirmTarget";
  if (pendingSkill !== null) return "useSkill";
  if (selected === null) return "selectTargets";
  if (isSkillOption(selected)) {
    const skill = skillById(selected.skillId);
    if (!isActiveSkill(skill)) throw new Error(`出牌选项【${skill.name}】不是主动技`);
    return skill.target === "hand" ? "selectCards" : "selectTargets";
  }
  return jinnangCardAction(playedCardId(selected));
}

/** 指下预览和松手后的草选使用同一张牌的目标规则。 */
export function jinnangCardAction(cardId: string) {
  return JINNANG_TARGET_SELECTIONS[jinnangCardOf(cardId).targetDomain] === null
    ? "playCard"
    : "selectTargets";
}

function pendingCommand({ pendingJinnang: card, pendingSkill }: JinnangInteractionView) {
  if (card !== null) return { type: "useJinnang" as const, ...card };
  const { skillId } = pendingSkill!;
  return { type: "useSkill" as const, skillId };
}

function reactionTurnOf({ snapshot, seat }: SeatInteractionState<PlayerSeatSnapshot>): string {
  return JSON.stringify([snapshot.gameId, snapshot.turnNumber, snapshot.activeIndex, seat]);
}

function declineReaction(seat: number): PlayerCommand {
  return { type: "respondReaction", seat, use: false };
}

/** 每个座位独持一份草选，确认后的操作经当前决策点提交。 */
export class SeatInteraction<S extends PlayerSeatSnapshot = PlayerSeatSnapshot> {
  private published: SeatInteractionView<S> | null = null;
  private selectedRoundSkillId: string | null = null;
  private selectedPrizeIndex: number | null = null;
  private selectedCapital: number | null = null;
  private newSwapSkill: string | null = null;
  private oldSwapSkill: string | null = null;
  private treasureDraft: {
    mode: TreasureInteractionView["mode"];
    treasureId: string | null;
    manual: boolean;
  } | null = null;
  private selected: ChoiceOption | null = null;
  private exchangeCards: SkillHandCard[] = [];
  private selectedBankruptcyAssets: BankruptcyAsset[] = [];
  private targetDraft: TargetDraft | null = null;
  private reactionCard: ReactionCardOption | null = null;
  private manualMarchTarget: number | null = null;
  private mutedReactionTurn: string | null = null;
  private autoPassedPoint: string | null = null;

  constructor(private readonly submit: (command: PlayerCommand, decisionPoint: string) => void) {}

  get view(): SeatInteractionView<S> {
    if (this.published === null) throw new Error("尚未收到座位局面");
    return this.published;
  }

  publish(
    state: SeatInteractionState<S>,
    {
      reconnect = false,
      acceptedSaleMode = null,
    }: { reconnect?: boolean; acceptedSaleMode?: TreasureInteractionView["mode"] } = {},
  ): SeatInteractionView<S> {
    const { seat, snapshot, decisionPoint, decisionOptions, interactive, autopilotOn } = state;
    const previous = this.published;
    const ownsJinnangPhase = decisionOptions?.kind === "playJinnang" && decisionPoint !== null;
    const open = ownsJinnangPhase && !autopilotOn;
    // 重连用权威选项校验草稿，只有原决策点结束或换局换座才整份重置。
    const newDecision =
      previous === null ||
      previous.decisionPoint !== decisionPoint ||
      previous.seat !== seat ||
      previous.snapshot.gameId !== snapshot.gameId;
    const draft = snapshot.roundSkillDraft;
    if (newDecision) this.selectedRoundSkillId = null;
    const roundSkillDraft =
      draft === null ? null : { ...draft, selectedSkillId: this.selectedRoundSkillId };
    const prizeOptions =
      decisionPoint !== null && !autopilotOn && decisionOptions?.kind === "contestPrize"
        ? decisionOptions.candidates
        : null;
    if (newDecision || prizeOptions === null) this.selectedPrizeIndex = null;
    const contestPrize =
      prizeOptions === null
        ? null
        : {
            candidates: prizeOptions,
            selectedIndex: this.selectedPrizeIndex,
            canConfirm: interactive && this.selectedPrizeIndex !== null,
          };
    const reactionDecision =
      decisionPoint !== null && decisionOptions?.kind === "respondReaction" && !autopilotOn
        ? decisionOptions
        : null;
    const reactionStatus = reactionStatusForSeat(
      snapshot,
      seat,
      reactionDecision !== null && interactive,
    );
    if (this.mutedReactionTurn !== reactionTurnOf(state)) this.mutedReactionTurn = null;
    const muted = this.mutedReactionTurn !== null;
    if (newDecision || !open) {
      this.selected = null;
      this.exchangeCards = [];
    }
    if (reactionDecision === null || muted) this.reactionCard = null;
    else if (newDecision) {
      // 只在新询问开始时草选。同窗再发布时，空选可能是玩家主动撤销的结果。
      const { playable } = reactionDecision;
      const first = playable[0];
      this.reactionCard =
        first !== undefined && playable.every(({ cardId }) => cardId === first.cardId)
          ? first
          : null;
    }
    if (newDecision || !open) this.targetDraft = null;
    else if (reconnect && this.targetDraft !== null) this.targetDraft = { id: this.targetDraft.id };
    const capitalOptions =
      decisionPoint !== null && decisionOptions?.kind === "pickCapital" && !autopilotOn
        ? decisionOptions.options
        : null;
    if (newDecision || capitalOptions === null) this.selectedCapital = null;
    let capital: CapitalInteractionView | null = null;
    if (capitalOptions !== null) {
      const selectedOption =
        capitalOptions.find(
          ({ tileIndex, available }) =>
            tileIndex === this.selectedCapital && (!reconnect || available),
        ) ?? null;
      this.selectedCapital = selectedOption === null ? null : selectedOption.tileIndex;
      capital = {
        options: capitalOptions,
        selectedOption,
        canConfirm: interactive && selectedOption?.available === true,
      };
    }
    const swap =
      decisionPoint !== null && !autopilotOn && decisionOptions?.kind === "skillSwap"
        ? decisionOptions
        : null;
    if (newDecision || swap === null) {
      this.newSwapSkill = null;
      this.oldSwapSkill = null;
    }
    const skillSwap =
      swap === null
        ? null
        : {
            ...swap,
            newSkillId: this.newSwapSkill,
            oldSkillId: this.oldSwapSkill,
            canConfirm: interactive && this.newSwapSkill !== null && this.oldSwapSkill !== null,
          };
    const treasureDecision =
      decisionPoint !== null && decisionOptions?.kind === "treasureOwner" && !autopilotOn
        ? decisionOptions
        : null;
    let treasure: TreasureInteractionView | null = null;
    if (treasureDecision === null) this.treasureDraft = null;
    else {
      // 同一步重连只校验已有选择。空选也可能是换宝或主动撤销的结果。
      if (newDecision) {
        const { candidates } = treasureDecision;
        const kinds = new Set(candidates.map(({ id }) => treasureCatalogEntryOf(id).id));
        this.treasureDraft = {
          mode: acceptedSaleMode,
          treasureId: kinds.size === 1 ? candidates[0].id : null,
          manual: false,
        };
      }
      const draft = this.treasureDraft;
      const mode =
        draft?.mode != null && treasureDecision.modes.includes(draft.mode) ? draft.mode : null;
      const selectedTreasure =
        treasureDecision.candidates.find(({ id }) => id === draft?.treasureId) ?? null;
      this.treasureDraft =
        draft === null || (mode === null && selectedTreasure === null)
          ? null
          : { mode, treasureId: selectedTreasure?.id ?? null, manual: draft.manual };
      treasure = {
        decision: treasureDecision,
        mode,
        selectedTreasure,
        canCancel: interactive && this.treasureDraft?.manual === true,
        canConfirm: interactive && mode !== null && selectedTreasure !== null,
      };
    }
    const bankruptcyDecision =
      decisionPoint !== null && decisionOptions?.kind === "bankruptcy" && !autopilotOn
        ? decisionOptions
        : null;
    if (newDecision || bankruptcyDecision === null) this.selectedBankruptcyAssets = [];
    let bankruptcy: BankruptcyInteractionView | null = null;
    if (bankruptcyDecision !== null) {
      const { assets, cash, debt } = bankruptcyDecision;
      let selectedValue = 0;
      this.selectedBankruptcyAssets = this.selectedBankruptcyAssets.filter((asset) => {
        if (cash + selectedValue >= debt.amount) return false;
        const option = assets.find((candidate) => sameBankruptcyAsset(candidate, asset));
        if (option === undefined) return false;
        selectedValue += option.price;
        return true;
      });
      bankruptcy = {
        decision: bankruptcyDecision,
        selected: this.selectedBankruptcyAssets,
        selectedValue,
        canConfirm: interactive && cash + selectedValue >= debt.amount,
      };
    }
    let jinnang: JinnangInteractionView | null = null;
    if (open) {
      const { pendingJinnang, pendingSkill } = decisionOptions;
      const { choices } = snapshot;
      const step = currentTargets(decisionOptions, choices);
      const exchanging = step === "exchange";
      const targets = this.applyTargetDraft(exchanging ? null : step);
      const options =
        targets === null
          ? choices.filter(
              (option) =>
                option.id !== "pass" && option.id !== "cancel" && option.asCardId === undefined,
            )
          : [];
      const stratagem =
        choices.find(
          (option): option is ChoiceOption & { asCardId: string } => option.asCardId !== undefined,
        ) ?? null;
      if (exchanging && reconnect)
        this.exchangeCards = this.exchangeCards.filter(({ cardId, handIndex }) =>
          options.some((o) => o.available && o.id === cardId && o.handIndex === handIndex),
        );
      const selection = this.selected;
      let selectedOption: ChoiceOption | null = null;
      if (selection !== null) {
        const card = options.find(
          (option) => option.id === selection.id && option.handIndex === selection.handIndex,
        );
        if (card !== undefined) {
          if (selection.asCardId === undefined) selectedOption = card.available ? card : null;
          else if (stratagem?.available && stratagem.asCardId === selection.asCardId)
            selectedOption = { ...stratagem, id: card.id, handIndex: card.handIndex };
        }
      }
      this.selected = selectedOption;
      const enabled = interactive && decisionPoint !== null;
      let confirmUnavailableReason: string | null = null;
      if (!enabled) confirmUnavailableReason = "本座此刻不能操作";
      else if (targets !== null && !targets.canConfirm) confirmUnavailableReason = "请先选择目标";
      else if (exchanging && this.exchangeCards.length === 0)
        confirmUnavailableReason = "请至少选择一张锦囊";
      else if (step === null && selectedOption === null) confirmUnavailableReason = "请先选牌";
      jinnang = {
        stage: exchanging ? "exchange" : targets === null ? "hand" : "target",
        pendingJinnang,
        pendingSkill,
        options,
        stratagem,
        selectedOption,
        selectedHandIndex: pendingJinnang?.handIndex ?? selectedOption?.handIndex ?? null,
        exchangeCards: this.exchangeCards,
        targets,
        confirmAction: confirmAction(decisionOptions, selectedOption),
        canConfirm: confirmUnavailableReason === null,
        confirmUnavailableReason,
        canCancel: enabled && (step !== null || selectedOption !== null),
        canPass: enabled && choices.some((option) => option.id === "pass" && option.available),
      };
    }
    let reaction: ReactionInteractionView | null = null;
    if (reactionStatus !== null) {
      const playable = reactionDecision?.playable ?? [];
      const chosen = this.reactionCard;
      const selectedCard =
        chosen === null
          ? null
          : (playable.find(
              ({ handIndex, cardId }) => handIndex === chosen.handIndex && cardId === chosen.cardId,
            ) ?? null);
      this.reactionCard = selectedCard;
      const marchTargets = reactionDecision === null ? [] : reactionDecision.marchTargets;
      if (
        newDecision ||
        selectedCard === null ||
        marchTargets.length < 2 ||
        (this.manualMarchTarget !== null && !marchTargets.includes(this.manualMarchTarget))
      )
        this.manualMarchTarget = null;
      const selectedMarchTarget =
        selectedCard !== null && marchTargets.length === 1
          ? marchTargets[0]
          : this.manualMarchTarget;
      const { canRespond } = reactionStatus;
      reaction = {
        ...reactionStatus,
        playable,
        selectedCard,
        marchTargets,
        selectedMarchTarget,
        canClearMarchTarget: canRespond && this.manualMarchTarget !== null,
        canConfirm:
          canRespond &&
          !muted &&
          selectedCard !== null &&
          (reactionStatus.kind !== "march" || selectedMarchTarget !== null),
        muted: reactionStatus.asked && muted,
        deadlineAt: state.reactionDeadlineAt ?? null,
      };
    }
    this.published = {
      snapshot,
      seat,
      decisionPoint,
      decisionOptions,
      interactive,
      autopilotOn,
      autopilot: state.autopilot,
      autopilotInteractive: state.autopilotInteractive,
      reactionDeadlineAt: state.reactionDeadlineAt,
      capital,
      treasure,
      bankruptcy,
      skillSwap,
      roundSkillDraft,
      contestPrize,
      jinnang,
      reaction,
    };
    if (reaction?.muted && reaction.canRespond && decisionPoint !== null)
      this.passMutedReaction(decisionPoint);
    return this.published;
  }

  private applyTargetDraft(step: TargetStep | null): JinnangInteractionView["targets"] {
    if (step === null) {
      this.targetDraft = null;
      return null;
    }
    const selection = targetSelection(step, this.targetDraft);
    if (this.targetDraft !== null)
      this.targetDraft = { ...this.targetDraft, id: selection.selected[0] };
    return { ...step, ...selection };
  }

  private passMutedReaction(point: string): void {
    if (this.autoPassedPoint === point) return;
    // 内存通路发送时可同步发布新视图，先让本次发布及命令在途锁完整落位。
    queueMicrotask(() => {
      const { decisionPoint, reaction, seat } = this.view;
      if (
        decisionPoint !== point ||
        !reaction?.muted ||
        !reaction.canRespond ||
        this.autoPassedPoint === point
      )
        return;
      this.autoPassedPoint = point;
      this.submit(declineReaction(seat), point);
    });
  }

  act(intent: SeatIntent, observedPoint?: string | null): SeatIntentResult {
    const state = this.view;
    const { capital, treasure, bankruptcy, jinnang, reaction, decisionPoint } = state;
    const unavailable = (reason: string): SeatIntentResult => ({ status: "unavailable", reason });
    if (intent.type === "setAutoPilot") {
      const { autopilot } = state;
      if (autopilot === undefined || !state.autopilotInteractive)
        return unavailable("本席当前不能切换托管");
      if (observedPoint !== undefined && observedPoint !== autopilot.decisionPoint)
        return unavailable("原托管授权已失效");
      if (intent.on === autopilot.on)
        return unavailable(intent.on ? "本席已托管" : "本席已由本人控制");
      this.submit(intent, autopilot.decisionPoint);
      return { status: "submitted" };
    }
    if (observedPoint !== undefined && observedPoint !== decisionPoint)
      return unavailable("决策点已失效");
    if (capital !== null && intent.type === "cancel") {
      if (capital.selectedOption === null) return unavailable("请先选择都城");
      this.selectedCapital = null;
      this.publish(state);
      return { status: "draft" };
    }
    if (treasure?.canCancel && (intent.type === "cancel" || intent.type === "back")) {
      this.treasureDraft = null;
      this.publish(state);
      return { status: "draft" };
    }
    if (!state.interactive || decisionPoint === null) return unavailable("本座此刻不能操作");
    const send = (command: PlayerCommand): SeatIntentResult => {
      this.submit(command, decisionPoint);
      return { status: "submitted" };
    };
    const { contestPrize } = state;
    if (intent.type === "selectContestPrize") {
      const { index } = intent;
      const reason = contestPrizeUnavailableReason(contestPrize && contestPrize.candidates, index);
      if (reason !== null) return unavailable(reason);
      this.selectedPrizeIndex = this.selectedPrizeIndex === index ? null : index;
      this.publish(state);
      return { status: "draft" };
    }
    if (contestPrize !== null) {
      const { selectedIndex } = contestPrize;
      if (selectedIndex === null) return unavailable("请先选择竞赛奖励");
      if (intent.type === "confirm")
        return send({ type: "chooseContestPrize", index: selectedIndex });
      if (intent.type !== "cancel" && intent.type !== "back")
        return unavailable("当前需要确认竞赛奖励");
      this.selectedPrizeIndex = null;
      this.publish(state);
      return { status: "draft" };
    }
    const roundDraft =
      state.decisionOptions?.kind === "roundSkillDraft" ? state.roundSkillDraft : null;
    if (intent.type === "selectRoundSkill") {
      if (roundDraft === null) return unavailable("本席当前没有待选技能");
      if (!roundDraft.candidates.some((candidate) => candidate.id === intent.skillId))
        return unavailable("本轮本席没有此候选技能");
      this.selectedRoundSkillId =
        roundDraft.selectedSkillId === intent.skillId ? null : intent.skillId;
      this.publish(state);
      return { status: "draft" };
    }
    if (roundDraft !== null) {
      if (intent.type === "confirm" && roundDraft.selectedSkillId !== null)
        return send({
          type: "chooseRoundSkill",
          seat: state.seat,
          skillId: roundDraft.selectedSkillId,
        });
      return unavailable("请先选择本轮要习得的技能");
    }
    if (intent.type === "chooseLand") {
      const decision = state.decisionOptions;
      if (decision?.kind !== "landDecision") return unavailable("本席当前没有城池抉择");
      const option = decision.options.find(({ command }) => command === intent.command);
      if (option === undefined) return unavailable("本次落格没有此城池选项");
      return option.available ? send({ type: option.command }) : unavailable(option.reason);
    }
    const { skillSwap } = state;
    if (skillSwap !== null && skillSwap.newSkillId !== null && intent.type === "back") {
      this.newSwapSkill = null;
      this.oldSwapSkill = null;
      this.publish(state);
      return { status: "draft" };
    }
    if (intent.type === "selectSkillSwapCandidate") {
      if (!skillSwap?.candidates.some(({ id }) => id === intent.skillId))
        return unavailable("请选择本次候选的新技能");
      this.newSwapSkill = intent.skillId;
      this.publish(state);
      return { status: "draft" };
    }
    if (intent.type === "selectSkillToReplace") {
      if (skillSwap === null || skillSwap.newSkillId === null) return unavailable("请先选择新技能");
      if (!skillSwap.held.some(({ id }) => id === intent.skillId))
        return unavailable("请选择自己当前持有的技能");
      this.oldSwapSkill = skillSwap.oldSkillId === intent.skillId ? null : intent.skillId;
      this.publish(state);
      return { status: "draft" };
    }
    if (intent.type === "keepSkills")
      return skillSwap === null
        ? unavailable("本席没有待决的随机应变")
        : send({ type: "resolveSkillSwap", action: "keep" });
    if (skillSwap !== null && intent.type === "confirm") {
      const { newSkillId, oldSkillId } = skillSwap;
      if (newSkillId === null || oldSkillId === null)
        return unavailable("请先选定新技能和要换下的技能");
      return send({ type: "resolveSkillSwap", action: "replace", newSkillId, oldSkillId });
    }
    if (intent.type === "chooseTreasureMode") {
      if (treasure === null || !treasure.decision.modes.includes(intent.mode))
        return unavailable("本次交易没有此选项");
      if (intent.mode === "skip")
        return send({ type: "resolveTreasureOwner", action: { type: "skip" } });
      this.treasureDraft = {
        mode: intent.mode,
        treasureId: treasure.selectedTreasure?.id ?? null,
        manual: true,
      };
      this.publish(state);
      return { status: "draft" };
    }
    if (intent.type === "selectTreasure") {
      if (
        treasure === null ||
        !treasure.decision.candidates.some(({ id }) => id === intent.treasureId)
      )
        return unavailable("本次交易没有这件珍宝");
      const previous = treasure.selectedTreasure;
      this.treasureDraft = {
        mode:
          previous === null ||
          treasureCatalogEntryOf(previous.id).id === treasureCatalogEntryOf(intent.treasureId).id
            ? treasure.mode
            : null,
        treasureId: intent.treasureId,
        manual: true,
      };
      this.publish(state);
      return { status: "draft" };
    }
    if (treasure !== null && intent.type === "confirm") {
      const { mode, selectedTreasure } = treasure;
      if (mode === null || selectedTreasure === null) return unavailable("请先选定交易方式与珍宝");
      return send({
        type: "resolveTreasureOwner",
        action: { type: mode, treasureId: selectedTreasure.id },
      });
    }
    if (intent.type === "muteReactions") {
      if (!reaction?.canRespond || reaction.muted) return unavailable("本席当前不能应答此响应窗");
      this.mutedReactionTurn = reactionTurnOf(state);
      this.autoPassedPoint = decisionPoint;
      this.publish(state);
      return send(declineReaction(state.seat));
    }
    if (reaction !== null) {
      if (!reaction.canRespond || reaction.muted) return unavailable("本席当前不能应答此响应窗");
      const { selectedCard, selectedMarchTarget } = reaction;
      switch (intent.type) {
        case "selectCard": {
          const choice = reaction.playable.find(({ handIndex }) => handIndex === intent.handIndex);
          if (choice === undefined) return unavailable("本席没有此反应锦囊选项");
          this.reactionCard = selectedCard?.handIndex === choice.handIndex ? null : choice;
          this.publish(state);
          return { status: "draft" };
        }
        case "toggleTarget":
          if (selectedCard === null) return unavailable("请先选择反应锦囊");
          if (reaction.marchTargets.length < 2 || !reaction.marchTargets.includes(intent.id))
            return unavailable("本次无法选择该城拦检");
          this.manualMarchTarget = selectedMarchTarget === intent.id ? null : intent.id;
          this.publish(state);
          return { status: "draft" };
        case "back":
          if (!reaction.canClearMarchTarget) return unavailable("尚未手选拦检城");
          this.manualMarchTarget = null;
          this.publish(state);
          return { status: "draft" };
        case "cancel":
          if (selectedCard === null) return unavailable("尚未选择反应锦囊");
          this.reactionCard = null;
          this.publish(state);
          return { status: "draft" };
        case "pass":
          return send(declineReaction(state.seat));
        case "confirm":
          if (selectedCard === null) return unavailable("请先选择反应锦囊");
          if (reaction.kind === "march" && selectedMarchTarget === null)
            return unavailable("请先选择拦检城");
          return send({
            type: "respondReaction",
            seat: state.seat,
            use: true,
            ...selectedCard,
            ...(selectedMarchTarget === null ? {} : { targetTileIndex: selectedMarchTarget }),
          });
        default:
          return unavailable("现在需要应答");
      }
    }
    if (intent.type === "selectCapital") {
      if (!capital?.options.some(({ tileIndex }) => tileIndex === intent.tileIndex))
        return unavailable("本席没有此候选城");
      this.selectedCapital = intent.tileIndex;
      this.publish(state);
      return { status: "draft" };
    }
    if (capital !== null) {
      if (intent.type !== "confirm") return unavailable("现在需要选择都城");
      const option = capital.selectedOption;
      if (option === null) return unavailable("请先选择都城");
      if (!option.available) return unavailable(option.reason);
      this.selectedCapital = null;
      this.publish(state);
      return send({ type: "pickCapital", tileIndex: option.tileIndex });
    }
    if (intent.type === "addBankruptcyAsset" || intent.type === "removeBankruptcyAsset") {
      if (bankruptcy === null) return unavailable("本席当前没有清算抉择");
      const { kind, id } = intent.asset;
      const matches = (asset: BankruptcyAsset) => sameBankruptcyAsset(asset, intent.asset);
      if (intent.type === "removeBankruptcyAsset") {
        const index = this.selectedBankruptcyAssets.map(matches).lastIndexOf(true);
        if (index === -1) return unavailable("尚未草选该资产");
        this.selectedBankruptcyAssets = this.selectedBankruptcyAssets.filter(
          (_, position) => position !== index,
        );
      } else {
        if (bankruptcy.canConfirm) return unavailable("已凑足债务，不可再卖");
        const option = bankruptcy.decision.assets.find(matches);
        if (option === undefined) return unavailable("本次清算没有这项资产");
        if (this.selectedBankruptcyAssets.some(matches)) return unavailable("这项资产已经选中");
        this.selectedBankruptcyAssets = [...this.selectedBankruptcyAssets, { kind, id }];
      }
      this.publish(state);
      return { status: "draft" };
    }
    if (intent.type === "declareBankruptcy")
      return bankruptcy === null
        ? unavailable("本席当前没有清算抉择")
        : send({ type: "declareBankruptcy" });
    if (bankruptcy !== null) {
      if (intent.type !== "confirm") return unavailable("当前处于清算步骤");
      if (!bankruptcy.canConfirm) return unavailable("所选资产不足以清偿债务");
      return send({ type: "confirmBankruptcySettle", assets: [...this.selectedBankruptcyAssets] });
    }
    if (jinnang === null) return unavailable("当前没有出牌步骤");
    const { selectedOption, targets } = jinnang;
    switch (intent.type) {
      case "selectCard":
      case "selectStratagem":
      case "selectSkill": {
        if (targets !== null) return unavailable("请先结束当前目标步骤");
        const option = jinnang.options.find((choice) =>
          intent.type !== "selectSkill"
            ? choice.handIndex !== undefined && choice.handIndex === intent.handIndex
            : isSkillOption(choice) && choice.id === intent.optionId,
        );
        if (option === undefined) return unavailable("本席没有此选项");
        const play = intent.type === "selectStratagem" ? jinnang.stratagem : option;
        if (play === null) return unavailable("本轮没有可用的妙计机会");
        if (!play.available) {
          if (play.reason === undefined) throw new Error(`选项 ${play.id} 缺少不可用原因`);
          return unavailable(play.reason);
        }
        if (jinnang.stage === "exchange" && intent.type === "selectCard") {
          const { handIndex } = intent;
          const remaining = this.exchangeCards.filter((card) => card.handIndex !== handIndex);
          this.exchangeCards =
            remaining.length === this.exchangeCards.length
              ? [...remaining, { handIndex, cardId: option.id }]
              : remaining;
        } else {
          this.selected =
            play === option ? option : { ...play, id: option.id, handIndex: option.handIndex };
        }
        this.publish(state);
        return { status: "draft" };
      }
      case "toggleTarget": {
        if (targets === null) return unavailable("当前没有目标步骤");
        this.targetDraft = toggleTarget(targets, targets.selected[0], intent.id);
        this.publish(state);
        return this.targetDraft.unavailableReason === undefined
          ? { status: "draft" }
          : unavailable(this.targetDraft.unavailableReason);
      }
      case "pass":
        if (!jinnang.canPass) return unavailable("当前目标步骤不能跳过出牌阶段");
        return send({ type: "useJinnang", cardId: null });
      case "cancel":
        if (!jinnang.canCancel) return unavailable("尚未选牌");
        if (jinnang.stage !== "hand") return send({ ...pendingCommand(jinnang), cancel: true });
        this.selected = null;
        this.publish(state);
        return { status: "draft" };
      case "back":
        return unavailable("当前步骤不能返回上一步");
      case "confirm":
        if (jinnang.confirmUnavailableReason !== null)
          return unavailable(jinnang.confirmUnavailableReason);
        if (jinnang.stage === "exchange")
          return send({
            type: "useSkill",
            skillId: jinnang.pendingSkill!.skillId,
            cards: this.exchangeCards,
          });
        if (targets === null) return send(optionCommand(selectedOption!));
        return send({ ...pendingCommand(jinnang), targets: [...targets.selected] });
    }
  }
}
