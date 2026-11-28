import type { EnginePhase, SetupPhase, TurnPhase, VictoryReason } from "../engine/authority";
import type { Board, MovePath } from "../engine/board";
import type { ChoiceOption, PendingSkillChoice } from "../engine/choices";
import type { CityDamageEntry } from "../engine/city-damage";
import type { DiceRoll } from "../engine/dice";
import type { GameEvent } from "../engine/game-events";
import type { PendingHeroSkill, PendingJinnang } from "../engine/jinnang-execution";
import type { CityBurning, LogEvent } from "../engine/model";
import type { LandOutcomeKind, PendingLand } from "../engine/movement-flow";
import type { ReactionTarget, ReactionView } from "../engine/reaction-window";

export interface SeatHolding {
  propertyId: string;
  level: number;
  group: string;
  defense: number;
  burning: CityBurning | null;
  damageRanking: readonly CityDamageEntry[];
}

export interface SeatHero {
  heroId: string;
  skillIds: string[];
  lastFired: Record<string, number>;
  marks?: Record<string, number>;
}

export interface SeatRecruit {
  id: string;
  name: string;
  image: string;
  skillIds: string[];
}

export interface SeatTreasure {
  id: string;
  name: string;
  level: number;
  desc?: string;
  kind?: "normal" | "book";
  skillId?: string;
}

export function seatHoldingOf({
  propertyId,
  level,
  group,
  defense,
  burning,
  damageRanking,
}: SeatHolding): SeatHolding {
  return {
    propertyId,
    level,
    group,
    defense,
    burning: burning === null ? null : { ...burning },
    damageRanking: damageRanking.map((entry) => ({ ...entry })),
  };
}

export function seatTreasureOf({
  id,
  name,
  level,
  desc,
  kind,
  skillId,
}: SeatTreasure): SeatTreasure {
  return {
    id,
    name,
    level,
    ...(desc === undefined ? {} : { desc }),
    ...(kind === undefined ? {} : { kind }),
    ...(skillId === undefined ? {} : { skillId }),
  };
}

/** 诸侯的公开资料。本席另收自己的锦囊手牌，其他座位的手牌只有张数。 */
export interface SeatPlayer {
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
  skipTurns: number;
  resting: boolean;
  properties: SeatHolding[];
  heroes: SeatHero[];
  treasures: SeatTreasure[];
  stamina: number;
  jinnangHand: string[];
  jinnangHandCount: number;
}

export interface SeatReactionAnswer {
  seat: number;
  use: boolean;
  cardId?: string;
  /** 用牌位置和选份只回给应答席。 */
  handIndex?: number;
  target?: ReactionTarget;
}

export interface SeatReaction {
  seq: number;
  view: ReactionView;
  answers: SeatReactionAnswer[];
}

/** 权威投影提供的招贤候选及诊断所用的原始选项行。 */
export interface SeatDecisionDetails {
  offeredHeroes: SeatRecruit[];
  choices: ChoiceOption[];
}

export interface SeatLandOutcome {
  kind: LandOutcomeKind;
  propertyId: string | null;
  amount: number | null;
  resupply: number | null;
  causedBankruptcy: boolean | null;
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
  pendingDebt: { amount: number; creditor: string | null } | null;
  treasureVisitor: { propertyId: string; ownerIdx: number } | null;
  lastLandOutcome: SeatLandOutcome | null;
}

/** 可交给一席的对局摘要。按此表取值，权威存档的新字段不会自动下行。 */
export interface SeatSummary extends SeatProgress, SeatDecisionDetails {
  gameId: string;
  turnNumber: number;
  round: number;
  roundAnchor: number;
  activeIndex: number;
  targetNetWorth: number;
  startingCash: number;
  isOver: boolean;
  winner: string | null;
  winReason: VictoryReason;
  draftOrder: number[];
  takenCapitalIndices: number[];
  players: SeatPlayer[];
  lastRoll: DiceRoll | null;
  lastMove: MovePath | null;
  lastLandOutcomeKind: LandOutcomeKind | null;
  lastLandOutcomeProperty: string | null;
  pendingJinnang: PendingJinnang | null;
  pendingSkill: PendingHeroSkill | null;
  pendingSkillChoices?: PendingSkillChoice[];
  pendingReaction: SeatReaction | null;
  reaction: ReactionView | null;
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
    "id" | "position" | "guohao" | "colorIndex" | "capitalIndex" | "isBankrupt" | "properties"
  >
>;

/** 演出提取用的公开座位资料与本局地图。 */
export interface SeatPresentationState {
  readonly gameId: string;
  readonly round: number;
  readonly board: Board;
  readonly players: readonly SeatPresentationPlayer[];
}
