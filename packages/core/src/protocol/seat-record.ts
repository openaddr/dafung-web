import type { EnginePhase, SetupPhase, TurnPhase, VictoryReason } from "../engine/authority";
import type { Board, MovePath } from "../engine/board";
import type { ChoiceOption, PendingSkillChoice } from "../engine/choices";
import type { CityDamageEntry } from "../engine/city-damage";
import type { DiceRoll } from "../engine/dice";
import type { GameEvent } from "../engine/game-events";
import type { MatchStatistics } from "../engine/match-statistics";
import type { PendingHeroSkill, PendingJinnang } from "../engine/jinnang-execution";
import type { CityBurning, LogEvent, Player } from "../engine/model";
import type { LandOutcomeSnapshot, PendingLand } from "../engine/movement-flow";
import { netWorth } from "../engine/networth";
import type { ReactionView } from "../engine/reaction-window";

export interface SeatHolding {
  propertyId: string;
  level: number;
  group: string;
  defense: number;
  burning: CityBurning | null;
  fortification?: number;
  damageRanking: readonly CityDamageEntry[];
}

/** 麾下槽位保存已授技能和冷却账，展示信息按 heroId 回查。 */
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
  fortification,
  damageRanking,
}: SeatHolding): SeatHolding {
  if (fortification !== undefined && (!Number.isSafeInteger(fortification) || fortification <= 0))
    throw new Error(`城池 ${propertyId} 的布防减免须为正整数（${fortification}）`);
  return {
    propertyId,
    level,
    group,
    defense,
    burning: burning === null ? null : { ...burning },
    ...(fortification === undefined ? {} : { fortification }),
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

/** 权威存档和座位摘要共用的诸侯资料。 */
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
  skipTurns: number;
  skipNextDraw: boolean;
  resting: boolean;
  properties: SeatHolding[];
  heroes: SeatHero[];
  treasures: SeatTreasure[];
  stamina: number;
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
    skipTurns: player.skipTurns,
    skipNextDraw: player.skipNextDraw,
    resting: player.resting,
    properties: player.properties.map(seatHoldingOf),
    heroes: player.heroes.map(({ heroId, skillIds, lastFired, marks }) => {
      // 技能标记全零与未启技的空容器使用同一序列化形状。
      const nonzero =
        marks === undefined ? [] : Object.entries(marks).filter(([, value]) => value !== 0);
      return {
        heroId,
        skillIds: [...skillIds],
        lastFired: { ...lastFired },
        ...(nonzero.length === 0 ? {} : { marks: Object.fromEntries(nonzero) }),
      };
    }),
    treasures: player.treasures.map(seatTreasureOf),
    stamina: player.stamina,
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

/** 权威投影提供的招贤候选及诊断所用的原始选项行。 */
export interface SeatDecisionDetails {
  offeredHeroes: SeatRecruit[];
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
  pendingDebt: { amount: number; creditor: string | null } | null;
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
  pendingJinnang: PendingJinnang | null;
  pendingSkill: PendingHeroSkill | null;
  pendingSkillChoices?: PendingSkillChoice[];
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
    | "properties"
    | "stamina"
  >
>;

/** 演出提取用的公开座位资料与本局地图。 */
export interface SeatPresentationState {
  readonly gameId: string;
  readonly board: Board;
  readonly players: readonly SeatPresentationPlayer[];
}
