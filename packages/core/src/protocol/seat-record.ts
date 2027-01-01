import type { RoundSkillDecision } from "../room/round-skill-decisions";
import type { EnginePhase, SetupPhase, TurnPhase, VictoryReason } from "../engine/authority";
import type { Board, MovePath } from "../engine/board";
import type { ChoiceOption } from "../engine/choices";
import type { DiceRoll } from "../engine/dice";
import type { GameEvent, LastExploration } from "../engine/game-events";
import type { MatchStatistics } from "../engine/match-statistics";
import type { PendingActiveSkill, PendingJinnang } from "../engine/jinnang-execution";
import type { LogEvent } from "../engine/model";
import type { LandOutcomeSnapshot, PendingLand } from "../engine/movement-flow";
import type { TreasureSaleMode, TreasureVisit } from "../engine/treasure-trade";
import type { PublicPlayerRecord } from "../engine/player-record";
import type { ReactionAnswer, ReactionView } from "../engine/reaction-window";
import type { PublicTrend } from "../engine/world-trend";
import type { TrendContest } from "../engine/trend-contest";
import type { ContestPrizeReceipt } from "../engine/contest-prize";

/** 本席另收自己的锦囊手牌，其他座位的手牌只有张数。 */
export interface SeatPlayer extends PublicPlayerRecord {
  jinnangHand: string[];
  jinnangHandCount: number;
}

/** 用牌位置只回给应答席。 */
export type SeatReactionAnswer = ReactionAnswer;

/** 本席可见的反应窗公告与应答进度。 */
export interface SeatReaction {
  seq: number;
  view: ReactionView;
  answers: SeatReactionAnswer[];
}

/** 权威提供的逐席决策信息。 */
export interface SeatDecisionDetails {
  roundSkillDraft: RoundSkillDecision | null;
  /** 本席下次需要自己选择技能的轮次。 */
  nextSkillDraftRound: number | null;
  /** 本席持有随机应变且缺少旧技或新候选时，离开出牌阶段后仍可查原因。 */
  skillSwapUnavailable?: string;
  /** 本席可见的选项集。托管时仍可查阅，操作权由决策点和授权决定。 */
  choices: ChoiceOption[];
}

/** 仅在报价受理、珍宝离开卖家后公开。普通欠款没有交易标的和报价方式。 */
type ReservedTreasure =
  | { reservedTreasureId: string; mode: TreasureSaleMode }
  | { reservedTreasureId: null; mode: null };

/** 权威拍终点的相位、归属和公开抉择上下文，随摘要和事件批推进。 */
export interface SeatProgress {
  phase: EnginePhase;
  setupPhase: SetupPhase;
  turnPhase: TurnPhase;
  /** 当前实际回合已经打出的「攻」锦囊张数。 */
  attackJinnangPlayed: number;
  decisionOwner: number;
  currentSetupPlayerIndex: number;
  currentDraftIndex: number;
  offeredCapitals: number[];
  pendingLand: PendingLand | null;
  pendingDebt:
    | (ReservedTreasure & {
        amount: number;
        creditor: string | null;
      })
    | null;
  treasureVisitor: TreasureVisit | null;
  lastLandOutcome: LandOutcomeSnapshot | null;
}

/** 可交给一席的对局摘要。按此表取值，权威存档的新字段不会自动下行。 */
export interface SeatSummary extends SeatProgress, SeatDecisionDetails {
  gameId: string;
  turnNumber: number;
  round: number;
  roundAnchor: number;
  trend: PublicTrend | null;
  trendContest: TrendContest | null;
  contestPrize: ContestPrizeReceipt | null;
  activeIndex: number;
  cityDamageBonus: number;
  targetNetWorth: number;
  startingCash: number;
  isOver: boolean;
  winner: string | null;
  winReason: VictoryReason;
  statistics: MatchStatistics | null;
  draftOrder: number[];
  takenCapitalIndices: number[];
  players: SeatPlayer[];
  lastRoll: DiceRoll | null;
  lastMove: MovePath | null;
  lastExploration: LastExploration;
  pendingJinnang: PendingJinnang | null;
  pendingSkill: PendingActiveSkill | null;
  pendingReaction: SeatReaction | null;
  jinnangDeckCount: number;
  jinnangDiscard: string[];
  log: LogEvent[];
  logCount: number;
}

/** 可见局面和本席最近一批获准交付的事件。当次窥探牌面只在原事件帧里交付。 */
export interface SeatSnapshot extends SeatSummary {
  events: GameEvent[];
}

export type SeatPresentationPlayer = Readonly<
  Pick<
    SeatPlayer,
    | "id"
    | "position"
    | "guohao"
    | "colorIndex"
    | "capitalIndex"
    | "isBankrupt"
    | "cash"
    | "properties"
    | "treasures"
  >
>;

/** 演出提取用的公开座位资料与本局地图。 */
export interface SeatPresentationState {
  readonly gameId: string;
  readonly board: Board;
  readonly players: readonly SeatPresentationPlayer[];
}
