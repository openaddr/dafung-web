// 引擎各机制共用的领域模型（ADR-0019）。
// 判定标准:谁拥有概念,类型住谁的文件;唯有多域共用、不属于任何单一机制域的
// 基础记录(Player/PropertyHolding/LogEvent)集中于此。纯数据,无 DOM 依赖。
import type { TurnPhase } from "./authority";
import type { BroadcastRecord } from "./broadcast-record";
import type { CityDamageEntry } from "./city-damage";
import type { HeldSkill } from "./held-skills";
import type { TreasureDef } from "./treasures";

/** 一组火焰标记共用最近的施火者与当前周期的进度。 */
export interface CityBurning {
  readonly sourceSeat: number;
  readonly marks: number;
  readonly progress: number;
  readonly ignitedTurn: number;
}

/** 固定到下一轮城主常规席位，受击时消耗点数。 */
export interface CityShield {
  readonly points: number;
  readonly expiresRound: number;
}

/** 玩家持有的地产。等级 1..maxLevel(购入、建都从 1 级起);升级免费(到达触发)。
 *  身价只计现金，变卖按目录城价折半，持有记录无需保存价格。 */
export interface PropertyHolding {
  propertyId: string;
  group: string;
  level: number;
  maxLevel: number;
  /** 当前防御值。升级时保留至新上限，降级或易主时回满。 */
  defense: number;
  burning: CityBurning | null;
  /** 当前持有期的布防护盾。 */
  shield?: CityShield;
  /** 当前持有期的伤害排行榜，累计伤害降序，同分按到达顺序。 */
  damageRanking: readonly CityDamageEntry[];
}

/** 玩家。capitalIndex 为 -1 时没有都城。 */
export interface Player {
  id: string;
  name: string;
  guohao: string; // 国号，开局重名时可带方位前缀
  colorIndex: number;
  isBot: boolean;
  cash: number;
  isBankrupt: boolean;
  position: number;
  capitalIndex: number;
  skipNextDraw: boolean;
  properties: PropertyHolding[];
  heldSkills: HeldSkill[];
  learnedSkillIds: string[];
  treasures: TreasureDef[]; // 持有的珍宝
  jinnangHand: string[]; // 锦囊手牌(#122):暗置牌 id,内容仅本人可见(联机经投影,ADR-0016)
  /** 权威按完整锦囊手牌读取张数。座位副本独立记录公开张数（ADR-0016）。 */
  readonly jinnangHandCount: number;
}

/** 命令守卫允许进回执和座位日志的固定理由。 */
export const COMMAND_WARNING_REASONS = {
  targetStepMismatch: "命令与当前操作步骤不符",
  targetUnavailable: "所选目标不可用",
  cancelUnavailable: "当前操作无法取消",
  jinnangUnavailable: "所提交的锦囊当前不可用",
  activeSkillUnavailable: "所提交的主动技当前不可用",
  tradeTreasureUnavailable: "所选珍宝不可用于交易",
  propertyInsufficientFunds: "银两不足",
  propertyNotOwned: "未持有该城",
  propertyMaxLevel: "已满级",
  settlementAlreadyCovered: "已凑足债务，不可再卖",
  settlementTreasureUnavailable: "所选珍宝不可用于清偿",
  capitalSaleForbidden: "都城不可变卖",
  settlementCityUnavailable: "城池未持有或重复选择",
  settlementInvalidAsset: "清偿仅可变卖珍宝与非都城城池",
  settlementInsufficient: "所选资产不足以清偿债务",
} as const;

export type CommandWarningCode = keyof typeof COMMAND_WARNING_REASONS;

/** 战报只收录玩法事件，保留其在完整对局日志中的行号。 */
export const GAMEPLAY_LOG_CATEGORIES = [
  "roll",
  "buy",
  "upgrade",
  "trade",
  "supply",
  "halt",
  "setup",
  "skill",
  "system",
  "victory",
] as const;

export const LOG_CATEGORIES = [
  "header",
  ...GAMEPLAY_LOG_CATEGORIES,
  "final",
  "cmd",
  "room",
  "broadcast",
] as const;

/** 对局日志条目。字段格式、写入点和用途见 docs/reference/对局日志.md。 */
export interface LogEvent {
  ts: number; // 时间(epoch ms,引擎侧 Date.now())
  round: number; // 全桌轮次（engine.round）
  turn: number; // 全桌回合编号（engine.turnNumber）
  player: string | null; // 玩家国号(无主行为为 null)
  brief: string; // 人类可读简报(中文)
  detail: string; // 机读审计行(英文键值;cmd/room/header/final 为 JSON)
  category: (typeof LOG_CATEGORIES)[number];
  amount?: number; // 仅现金收付(+收入 / -支出);非现金资产估价走 detail value=(#617)
  /** 整桌共同可见的行动事实，不重复登记现金。 */
  broadcast?: BroadcastRecord[];
  /** 权威日志的结构化告警，座位投影只交付公开说明。 */
  warning?:
    | { kind: "phaseMismatch"; expected: TurnPhase; actual: TurnPhase }
    | { kind: "commandGuard"; code: CommandWarningCode };
}

export const LOG_WARNING_PREFIX = "warn: ";

export function isLogWarning(line: LogEvent): boolean {
  return line.category === "system" && line.detail.startsWith(LOG_WARNING_PREFIX);
}

/** 私有操作日志既不承载公开播报，也不进入座位投影。 */
export function isPrivateLogLine(line: LogEvent) {
  return (
    line.category === "system" &&
    (line.detail.startsWith("jinnangCancel ") ||
      line.detail.startsWith("skillCancel ") ||
      line.detail.startsWith("reactionRespond ") ||
      line.detail.startsWith("reactionCounterReturn "))
  );
}

/** 回执和座位日志只取显式公开的告警分类。 */
export function publicLogWarningReason({ warning }: LogEvent): string {
  if (warning?.kind === "phaseMismatch") {
    return `阶段不符（需要 ${warning.expected}，当前 ${warning.actual}）`;
  }
  if (warning?.kind === "commandGuard") return COMMAND_WARNING_REASONS[warning.code];
  return "对局产生警告";
}
