import type { RoundSkillDecision } from "../room/round-skill-decisions";
import type { EnginePhase, SetupPhase, TurnPhase, VictoryReason } from "../engine/authority";
import type { Board, MovePath } from "../engine/board";
import type { ChoiceOption } from "../engine/choices";
import type { CityDamageEntry } from "../engine/city-damage";
import type { DiceRoll } from "../engine/dice";
import type { GameEvent } from "../engine/game-events";
import type { HeldSkill } from "../engine/held-skills";
import type { MatchStatistics } from "../engine/match-statistics";
import type { PendingActiveSkill, PendingJinnang } from "../engine/jinnang-execution";
import type { CityBurning, CityShield, LogEvent, Player } from "../engine/model";
import type { LandOutcomeSnapshot, PendingLand } from "../engine/movement-flow";
import { netWorth } from "../engine/networth";
import type { ReactionView } from "../engine/reaction-window";

export interface SeatHolding {
  propertyId: string;
  level: number;
  group: string;
  defense: number;
  burning: CityBurning | null;
  shield?: CityShield;
  damageRanking: readonly CityDamageEntry[];
}

export interface SeatTreasure {
  id: string;
  name: string;
  level: number;
  desc?: string;
}

export function seatHoldingOf({
  propertyId,
  level,
  group,
  defense,
  burning,
  shield,
  damageRanking,
}: SeatHolding): SeatHolding {
  if (
    shield !== undefined &&
    (defense <= 0 ||
      !Number.isSafeInteger(shield.points) ||
      shield.points <= 0 ||
      !Number.isSafeInteger(shield.expiresRound) ||
      shield.expiresRound <= 0)
  )
    throw new Error(`城池 ${propertyId} 的护盾点数或到期轮次无效`);
  return {
    propertyId,
    level,
    group,
    defense,
    burning: burning === null ? null : { ...burning },
    ...(shield === undefined ? {} : { shield: { ...shield } }),
    damageRanking: damageRanking.map((entry) => ({ ...entry })),
  };
}

export function seatTreasureOf({ id, name, level, desc }: SeatTreasure): SeatTreasure {
  return {
    id,
    name,
    level,
    ...(desc === undefined ? {} : { desc }),
  };
}

/** 权威存档和座位摘要共用的玩家资料。 */
export interface PublicPlayerRecord {
  id: string;
  name: string;
  guohao: string;
  colorIndex: number;
  isBot: boolean;
  cash: number;
  netWorth: number;
  isBankrupt: boolean;
  position: number;
  capitalIndex: number;
  skipNextDraw: boolean;
  properties: SeatHolding[];
  heldSkills: HeldSkill[];
  treasures: SeatTreasure[];
}

/** 本席另收自己的锦囊手牌，其他座位的手牌只有张数。 */
export interface SeatPlayer extends PublicPlayerRecord {
  jinnangHand: string[];
  jinnangHandCount: number;
}

export function publicPlayerRecordOf(player: Player): PublicPlayerRecord {
  return {
    id: player.id,
    name: player.guohao || player.name,
    guohao: player.guohao,
    colorIndex: player.colorIndex,
    isBot: player.isBot,
    cash: player.cash,
    netWorth: netWorth(player),
    isBankrupt: player.isBankrupt,
    position: player.position,
    capitalIndex: player.capitalIndex,
    skipNextDraw: player.skipNextDraw,
    properties: player.properties.map(seatHoldingOf),
    heldSkills: player.heldSkills.map((skill) => ({ ...skill })),
    treasures: player.treasures.map(seatTreasureOf),
  };
}

export interface SeatReactionAnswer {
  seat: number;
  use: boolean;
  cardId?: string;
  /** 用牌位置只回给应答席。 */
  handIndex?: number;
}

/** 本席可见的反应窗公告与应答进度。 */
export interface SeatReaction {
  seq: number;
  view: ReactionView;
  answers: SeatReactionAnswer[];
}

/** 权威与各席只在下一次公开行动时收起探宝回执。私有选牌和批次切换均不影响。 */
export function nextExploration(previous: SeatSummary["lastExploration"], event: GameEvent) {
  switch (event.kind) {
    case "treasureExplored":
      return event;
    case "jinnangAnnounced":
    case "skillActivated":
    case "skillFired":
    case "diceRolled":
    case "turnEnded":
    case "gameOver":
      return null;
    default:
      return previous;
  }
}

/** 权威提供的逐席决策与诊断选项。 */
export interface SeatDecisionDetails {
  roundSkillDraft: RoundSkillDecision | null;
  /** 本席持有随机应变且缺少旧技或新候选时，离开出牌阶段后仍可查原因。 */
  skillSwapUnavailable?: string;
  choices: ChoiceOption[];
}

/** 权威拍终点的相位、归属和公开抉择上下文，随摘要和事件批推进。 */
export interface SeatProgress {
  phase: EnginePhase;
  setupPhase: SetupPhase;
  turnPhase: TurnPhase;
  decisionOwner: number;
  currentSetupPlayerIndex: number;
  currentDraftIndex: number;
  offeredCapitals: number[];
  pendingLand: PendingLand | null;
  pendingDebt: {
    amount: number;
    creditor: string | null;
    /** 已公开离开卖家的托管物。普通欠款没有交易标的。 */
    reservedTreasureId: string | null;
  } | null;
  treasureVisitor: { propertyId: string; ownerIdx: number } | null;
  lastLandOutcome: LandOutcomeSnapshot | null;
}

/** 可交给一席的对局摘要。按此表取值，权威存档的新字段不会自动下行。 */
export interface SeatSummary extends SeatProgress, SeatDecisionDetails {
  gameId: string;
  turnNumber: number;
  round: number;
  roundAnchor: number;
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
  lastExploration: Extract<GameEvent, { kind: "treasureExplored" }> | null;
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
