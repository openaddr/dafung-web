// 权威引擎壳保留状态、命令路由、快照和战报。各机制的结算由对应领域模块处理（ADR-0019）。
import type { ChooseRoundSkill, PendingRoundSkillDraft } from "./round-skill-draft";
import type { WorldTrend } from "./world-trend";
import type { TrendContest } from "./trend-contest";
import {
  contestWinner,
  type ChooseContestPrize,
  type ContestPrizes,
  type ContestPrizeReceipt,
} from "./contest-prize";
import type { ActiveSkillCommand } from "./active-skill-command";
import { tileIndexOfProperty, type Board, type MovePath } from "./board";
import type { Dice, DiceRoll } from "./dice";
import {
  LOG_WARNING_PREFIX,
  publicWarningReason,
  type CommandWarningCode,
  type Player,
  type LogEvent,
} from "./model";
import type { PropertyDef } from "./economy";
import type { TreasureDef } from "./treasures";
import {
  requireTreasureVisit,
  type TreasureVisit,
  type TreasureOwnerAction,
  type TreasureOwnerCommand,
  type TreasureSaleMode,
} from "./treasure-trade";
import type { LandOutcome, PendingLand } from "./movement-flow";
import type { GameMoment, MomentCtx } from "./timing";
import { dispatchMoment } from "./moment-stages";
import { grantSkillCash, type EffectCtx } from "./effects";
import { collectSiegeCard, type OriginalJinnang } from "./borrow-arrows";
import { computeChoices, type ChoiceOption } from "./choices";
import { chooseContestPrize, chooseRoundSkill, endTurn } from "./turn-end";
import { abortGame } from "./match-result";
import { appendLogLine } from "./broadcast-record";
import { createMatchStatistics, type MatchStatisticsState } from "./match-statistics";
import { createPlayer, findHolding } from "./player";
import { acquireSkill, drawSkillCandidates } from "./held-skills";
import { SKILLS } from "./skills";
import { serializeGame, restoreGameSnapshot, type GameSnapshot } from "./snapshot";
import type { MapCatalog } from "./board-loader";

import type { Pindian } from "./pindian";
import { settlePindian } from "./pindian-settlement";
import {
  respondReaction,
  type JinnangPlay,
  type MarchReactionView,
  type PendingReaction,
  type ReactionAnswer,
  type ReactionCardSpend,
} from "./reaction-window";
// 锦囊+主动技+效果执行域(#319,ADR-0019):出牌阶段决策/出牌/效果结算在 jinnang-execution.ts,
// 壳内同名公共方法薄委托转发;reaction-window 续结算经壳上 executeJinnang/settleJinnangExit 回调;
// 载荷类型(PendingJinnang/PendingActiveSkill)随域走(#326,ADR-0019)。
import { drawJinnang } from "./jinnang-draw";
import {
  executeJinnang,
  resolveSkill,
  resolveJinnang,
  settleJinnangExit,
  type PendingJinnang,
  type UseJinnangCommand,
  type PendingActiveSkill,
} from "./jinnang-execution";
// 付款、清算和交割托管在 bankruptcy.ts，破产时的资产处置复用 economy.ts。
import {
  declareBankruptcy,
  confirmBankruptcySettle,
  type BankruptcyAsset,
  deliverEscrow,
  payOrLiquidate,
} from "./bankruptcy";
import { drawTreasureAt, resolveTreasureOwner } from "./treasure-flow";
import { settleMarketSwing } from "./market-flow";
// 移动结算域(#323,ADR-0019):行军三件/地产决策/落格结算/都城补给在
// movement-flow.ts,壳内同名公共方法薄委托转发;reaction-window 续走经壳上
// resumeMarch 回调,开拦检窗由域模块直调 openReactionWindow。
import {
  buyProperty,
  capitalSupplyOf,
  endDecision,
  resumeMarch,
  pendingLandDef,
  resolveLanding,
  rollAndMove,
  upgradeProperty,
} from "./movement-flow";
// 开局流程由 setup-flow.ts 按同一骰流补齐国号、抽签和生成候选。
import {
  aiSetupStep,
  aiSetupStepFor,
  beginCapitalSelection,
  firstAvailableCapitalIndex,
  pickCapital,
} from "./setup-flow";
import {
  beginGameEventBatch,
  CMD_BRIEF,
  type GameEvent,
  type LastExploration,
} from "./game-events";
import { resolveSkillSwap, type PendingSkillSwap, type SkillSwapAnswer } from "./skill-swap";
import { formatMoney } from "./money";
import { MAX_SEAT_COUNT, MIN_SEAT_COUNT } from "./constants";

type Catalog = MapCatalog;

export interface SeatConfig {
  name: string;
  isBot: boolean;
  guohao?: string; // 人类可预设;留空则在 Guohao 阶段填
}

export interface EngineConfig {
  seats: SeatConfig[];
  /** 胜利线(纯现金口径,netWorth):地图顶层必配(loadMap 校验),装配层旗标可显式覆盖 */
  targetNetWorth: number;
  /** 起手现金:地图顶层必配(loadMap 校验),装配层旗标可显式覆盖(ADR-0041 删引擎缺省) */
  startingCash: number;
  /** 起手珍宝(件/人):地图顶层必配(loadMap 校验),装配层恒随地图无旋钮;0=不发(#1100) */
  startingTreasures: number;
  seed?: number; // 注入骰子种子,便于确定性测试(?seed= URL 参数)
  /** 写入对局日志局头的地图 ID。 */
  mapId?: string;
  /** 反应窗时长覆盖(#284):联机权威侧 env E2E_REACTION_MS 经 registry 传入;缺省=查
   *  REACTION_WINDOW_MS 常量表。开窗时写入 view.windowMs 随快照下发,客户端横幅投影与
   *  权威侧定时器同读一份(两端同长自动成立)。 */
  reactionWindowMs?: number;
}

export const ENGINE_PHASES = ["Setup", "Playing", "GameOver"] as const;
export type EnginePhase = (typeof ENGINE_PHASES)[number];
export type SetupPhase = "Guohao" | "PickCapital" | "Done";

// 回合阶段与对局命令
/** 回合阶段。AwaitingReaction(#281,ADR-0017)= 反应窗:结算中段停相位(先例 AwaitingTreasureOwner),等被询问座位的 respondReaction 应答;全部应答后引擎续结算。 */
export const TURN_PHASES = [
  "Roll",
  "AwaitingDecision",
  "AwaitingJinnang",
  "AwaitingSkillSwap",
  "AwaitingTreasureOwner",
  "AwaitingBankruptcySettle",
  "AwaitingReaction",
  "AwaitingRoundSkillDraft",
  "AwaitingContestPrize",
  "Land",
  "EndTurn",
  "GameOver",
] as const;
export type TurnPhase = (typeof TURN_PHASES)[number];

/** "aborted" = 异常终局(#642 响亮终局):对局因驱动链死亡作废,winner 恒 null;
 *  终局行/gameOver 事件以本值判别(域本体见 match-result.abortGame)。 */
export type VictoryReason = "None" | "TargetNetWorth" | "LastStanding" | "aborted";

/** 权威引擎执行的命令。 */
export type GameCommand =
  | ChooseContestPrize
  | ({ type: "resolveSkillSwap" } & SkillSwapAnswer)
  | { type: "rollAndMove" }
  | { type: "buyProperty" }
  | { type: "upgradeProperty" }
  | { type: "endDecision" }
  | TreasureOwnerCommand
  | { type: "declareBankruptcy" }
  | { type: "confirmBankruptcySettle"; assets: BankruptcyAsset[] }
  | UseJinnangCommand
  | ActiveSkillCommand
  // 轮首选技和响应窗都可由多席分别提交，须显式携带座位。
  | ChooseRoundSkill
  | ({ type: "respondReaction" } & ReactionAnswer);

/** 客户端从对局事件提取的城池变更，标明变更后的等级、归属及变化的维度。 */
export interface PropertyChangeTrace {
  tileIndex: number;
  /** 变更后持有等级，回无主为 null。 */
  level: number | null;
  /** 变更后归属座位色(null=回无主)。 */
  ownerColorIndex: number | null;
  levelChanged: boolean;
  ownerChanged: boolean;
}

export class GameEngine {
  readonly board: Board;
  readonly catalog: Catalog;
  readonly dice: Dice;
  readonly players: Player[];
  /** 开局时启用的技能目录，随本局存档恢复。 */
  skillPoolIds: readonly string[] = SKILLS.map(({ id }) => id);
  readonly targetNetWorth: number;
  readonly startingCash: number;
  /** 起手珍宝(件/人,#1100):finishSetup 从统一珍宝牌堆抽 1 级实例发放;0=不发。 */
  readonly startingTreasures: number;
  /** 来自 EngineConfig 的地图 ID，未指定时为空串。 */
  readonly mapId: string;
  /** 构造时的骰流初始状态，随开局配置记入局头。 */
  readonly seed: number;
  /** 对局 id(ADR-0014):构造时生成,随快照序列化/恢复(联机各端一致);
   *  data/logs/<gameId>.jsonl 文件名与 IndexedDB key。非 readonly 仅为 restoreFromSnapshot 可写。 */
  gameId: string;

  phase: EnginePhase = "Setup";
  setupPhase: SetupPhase = "Guohao";
  turnPhase: TurnPhase = "Roll";
  turnNumber = 0; // 开始实际回合时，全桌回合编号加 1。
  matchStatistics: MatchStatisticsState;
  round = 1; // 全桌按固定座次走一圈才进入下一轮。技能冷却以轮计。
  // public:供 snapshot/联机序列化(轮次锚点需跨进程恢复,否则恢复后 round 计数会漂移)。
  roundAnchor = 0; // 固定的轮次锚点(draftOrder[0]),不随破产漂移
  trend: WorldTrend | null = null;
  trendContest: TrendContest | null = null;
  contestPrizes: ContestPrizes | null = null;
  contestPrize: ContestPrizeReceipt | null = null;
  // 当前活跃玩家的额外回合，等待本回合收尾，仅随权威快照保存。
  pendingExtraTurn?: true;
  treasureDeck: TreasureDef[] = []; // 珍宝牌堆(剩余可抽)
  /** 锦囊牌库/弃牌堆(#122):开局 finishSetup 洗序;抽牌从堆顶(pop)出。
   *  权威快照保留牌序，座位投影按可见性裁剪（ADR-0016）。 */
  jinnangDeck: string[] = [];
  jinnangDiscard: string[] = [];
  /** 当前实际回合已打出的「攻」锦囊张数。 */
  attackJinnangPlayed = 0;
  /** 本实际回合已因军情密探补牌，仅随权威快照保存。 */
  peekBonusDrawn = false;
  /** 锦囊目标段载荷(#122/T3):选牌后进入选人子状态;null=卡牌段。随快照走。 */
  pendingJinnang: PendingJinnang | null = null;
  pendingSkillSwap: PendingSkillSwap | null = null;
  /** 技能目标段载荷(#188 档 3):出牌阶段内选技后的选人子状态;null=无。与 pendingJinnang
   *  互斥(同一时刻至多一个子状态)。随快照走(目标段中途断线可恢复)。 */
  pendingSkill: PendingActiveSkill | null = null;
  /** 限制同一调用栈内的时机派发深度。 */
  momentDispatchDepth = 0;
  /** 本回合由锦囊或 BeforeMarch 时机累加的行军步数，随快照保存。 */
  marchBonus = 0;
  /** 当前行动者本实际回合待用的城池伤害加成。 */
  cityDamageBonus = 0;
  /** 反应窗挂起态(#281,ADR-0017):null=无窗。挂起点存公告/应答/续结算载荷 →
   *  AwaitingReaction 相位 → 应答齐(或 bot 即席代答齐)→ 续结算。全部随快照走
   *  (SNAPSHOT_FIELDS 单点清单);人类被询问时窗跨命令存续,bot 全被询问时在开窗
   *  同一调用内即席应答并续结算(ADR-0017「bot 持牌即时代答不等满」),相位不外显。 */
  pendingReaction: PendingReaction | null = null;
  pendingRoundSkillDraft: PendingRoundSkillDraft | null = null;
  /** 窗实例单调流水号(#284):开反应窗写 PendingReaction.seq(取 nextJinnangSeq)。
   *  由命令流派生，随 SNAPSHOT_FIELDS 序列化。 */
  jinnangSeq = 0;
  /** 最近一次实际执行的火烧连营编号，首次执行前为空。 */
  fireWallSeq: number | undefined;
  /** 反应窗时长覆盖(#284):EngineConfig.reactionWindowMs(联机权威侧 env 注入);
   *  0 = 无覆盖,开窗时按窗种类查 REACTION_WINDOW_MS 常量表。 */
  readonly reactionWindowMsOverride: number;
  treasureVisitor: TreasureVisit | null = null;
  pendingDebt: { amount: number; creditor: Player | null } | null = null; // 破产清算:待清偿债务(凑够自救,凑不够破产)
  // 珍宝交涉获受理后保留当笔交易方式与珍宝，待买家付清才交割。
  escrowTreasure: {
    treasure: TreasureDef;
    mode: TreasureSaleMode;
    buyerIdx: number;
    sellerIdx: number;
    price: number;
  } | null = null;

  activeIndex = 0; // public:供 snapshot/联机序列化(由开局和回合推进维护,外部只读)
  draftOrder: number[] = []; // public:同上
  // public:供 snapshot/联机序列化(选都进度需跨进程恢复,否则恢复后无法继续选都)。
  currentDraftIndex = 0;
  takenCapitalIndices = new Set<number>(); // public:同上
  // 选都(public:供 snapshot/联机序列化):当前选都者的候选城(轮到时生成、选定/轮空后滚换);
  // offeredCapitalHistory = 曾进过任何候选集的城(尽量不复用,保证跨玩家候选不重复;剩余不足时退化放行)。
  offeredCapitals: number[] = [];
  offeredCapitalHistory = new Set<number>();
  // public:供 snapshot/联机序列化(已选国号集合,联机重建 Setup 用)。
  usedGuohao = new Set<string>();

  isOver = false;
  winner: Player | null = null;
  winReason: VictoryReason = "None";

  // 最近一次行军的骰点和路线供快照、座位摘要及行军事件使用。
  lastRoll: DiceRoll | null = null;
  lastMove: MovePath | null = null;
  lastExploration: LastExploration = null;
  // 最近一次落格的公开结果，随快照和座位摘要交付。
  lastLandOutcome: LandOutcome | null = null;

  /** 购地与城防升级的抉择上下文，随快照恢复，回合结束时清除。 */
  pendingLand: PendingLand | null = null;

  log: LogEvent[] = [];
  gameEvents: GameEvent[] = []; // 事件流当前批(#375,ADR-0020):批界=编排入口开批,词汇表见 game-events.ts

  /** 快照和座位摘要共用的行军读数。 */
  get presentation(): {
    readonly lastRoll: DiceRoll | null;
    readonly lastMove: MovePath | null;
  } {
    return {
      lastRoll: this.lastRoll,
      lastMove: this.lastMove,
    };
  }

  constructor(board: Board, cat: Catalog, dice: Dice, config: EngineConfig) {
    this.board = board;
    this.catalog = cat;
    this.dice = dice;
    this.targetNetWorth = config.targetNetWorth;
    this.startingCash = config.startingCash;
    this.startingTreasures = config.startingTreasures;
    this.mapId = config.mapId ?? "";
    this.reactionWindowMsOverride = config.reactionWindowMs ?? 0;
    this.seed = this.dice.getRngState(); // mulberry32 未滚前 getState = 种子本身
    // 对局 id(ADR-0014):毫秒时间戳 + 随机后缀的简版 uuid,作 data/logs/<gameId>.jsonl 文件名
    // 与 IndexedDB key;不走引擎 rng(不影响确定性,不随快照漂移)。内联于构造器
    // (#325 壳纪律:自由函数定义只许来自 import,壳内不落地函数声明)。
    this.gameId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (config.seats.length < MIN_SEAT_COUNT || config.seats.length > MAX_SEAT_COUNT)
      throw new Error(`支持 ${MIN_SEAT_COUNT}–${MAX_SEAT_COUNT} 个座位。`);
    this.players = config.seats.map((s, i) =>
      createPlayer({
        id: `p${i}`,
        name: s.name,
        guohao: s.guohao ?? "",
        colorIndex: i,
        isBot: s.isBot,
        startingCash: this.startingCash,
      }),
    );
    this.matchStatistics = createMatchStatistics(this.players.length);
    // 人类已填的国号加入 usedGuohao,防止 bot 分配时抽到重复国号(两个魏国 bug)
    for (const p of this.players) {
      if (p.guohao) this.usedGuohao.add(p.guohao);
    }
    // 局头保留构造时的座位配置。补齐后的国号见「选都顺序」。
    this.logEvent(
      "header",
      null,
      `对局开启:${this.players.length} 座,起手 ${formatMoney(this.startingCash)},珍宝 ${this.startingTreasures} 件/人,目标身价 ${formatMoney(this.targetNetWorth)}`,
      JSON.stringify({
        type: "header",
        gameId: this.gameId,
        mapId: this.mapId,
        seed: this.seed,
        targetNetWorth: this.targetNetWorth,
        startingCash: this.startingCash,
        startingTreasures: this.startingTreasures,
        startedAt: Date.now(),
        seats: config.seats.map((s, i) => ({
          seat: i,
          guohao: s.guohao ?? "",
          isBot: s.isBot,
          colorIndex: i,
        })),
      }),
    );
    this.logEvent(
      "system",
      null,
      "开局:群雄逐鹿",
      `目标身价 ${formatMoney(this.targetNetWorth)} 起手 ${formatMoney(this.startingCash)}`,
    );
  }

  // ──────────────────────────── 基础查询 ────────────────────────────
  get activePlayer(): Player {
    return this.players[this.activeIndex];
  }
  get jinnangDeckCount(): number {
    return this.jinnangDeck.length;
  }
  /** 珍宝交涉由城主决定，竞赛领奖由获奖者决定，不改变当前回合的行动席。 */
  get decisionOwner(): number {
    if (this.turnPhase === "AwaitingContestPrize") return contestWinner(this);
    return this.turnPhase === "AwaitingTreasureOwner"
      ? requireTreasureVisit(this.treasureVisitor, this.players.length).ownerIdx
      : this.activeIndex;
  }
  /** 按当前相位计算选项集，未在 PHASE_CHOICES 登记的相位返回空数组。 */
  choicesFor(): ChoiceOption[] {
    return computeChoices(this, this.turnPhase);
  }
  findOwner(propertyId: string): Player | null {
    return this.players.find((p) => findHolding(p, propertyId) != null) ?? null;
  }
  /** 选 tileIndex 为都城的玩家(无则 null)。供 UI 查询都城归属,集中一处防漂移。 */
  capitalOwnerOf(tileIndex: number): Player | null {
    return this.players.find((p) => p.capitalIndex === tileIndex) ?? null;
  }
  alivePlayers(): Player[] {
    return this.players.filter((p) => !p.isBankrupt);
  }

  // ──────────────────────────── 开局:Setup ────────────────────────────

  get currentSetupPlayerIndex(): number {
    return this.draftOrder[this.currentDraftIndex] ?? -1;
  }

  /** 补齐空国号，抽签排定选都顺序并开始选都。
   *  薄委托 → setup-flow.beginCapitalSelection。 */
  beginCapitalSelection(): void {
    beginCapitalSelection(this);
  }

  /** 尝试推进当前电脑座位的一次选都，返回是否已处理该席。 */
  aiSetupStep(): boolean {
    return aiSetupStep(this);
  }

  /** 按电脑策略代选，驱动资格由房间判定。 */
  aiSetupStepFor(idx: number): boolean {
    return aiSetupStepFor(this, idx);
  }

  /** 当前候选首城的格号，无候选时返回 -1。 */
  firstAvailableCapitalIndex(): number {
    return firstAvailableCapitalIndex(this);
  }

  /** 玩家提交选都时记录命令，电脑与托管代选走 aiSetupStepFor。 */
  pickCapital(playerIndex: number, tileIndex: number): { ok: boolean; reason?: string } {
    return pickCapital(this, playerIndex, tileIndex);
  }

  // ──────────────────────────── 回合状态机 ────────────────────────────
  // 行军、落格和都城补给由 movement-flow.ts 结算。响应窗关闭后可从暂驻城续走。

  /** 抽签 → 移动 → 落格结算:薄委托 → movement-flow.rollAndMove。 */
  rollAndMove(): string | void {
    return rollAndMove(this);
  }

  /** 拦检应答后从本次行军已走到的城池继续结算。 */
  resumeMarch(inspection: MarchReactionView, stop?: ReactionCardSpend): void {
    resumeMarch(this, inspection, stop);
  }

  /** 反应窗应答(#281 公共入口,UI/bot 驱动器/联机/超时代发同走):薄委托。 */
  respondReaction(
    seat: number,
    use: boolean,
    cardId?: string,
    handIndex?: number,
    targetTileIndex?: number,
  ): string | void {
    return respondReaction(this, seat, use, cardId, handIndex, targetTileIndex);
  }

  /** 响应牌扣除后回到探宝或胜负拼点，平局可再次开窗。 */
  settlePindian(pindian: Pindian, spentCards: ReactionCardSpend[]): void {
    settlePindian(this, pindian, spentCards);
  }

  /** 待决策落格的地产定义(价格/等级口径单一出处):薄委托 → movement-flow.pendingLandDef
   *  (choices.ts/bot 经壳消费)。 */
  pendingLandDef(): PropertyDef {
    return pendingLandDef(this);
  }

  /** 购地(决策命令):薄委托 → movement-flow.buyProperty。 */
  buyProperty(): string | void {
    return buyProperty(this);
  }

  /** 到达己城后选择城防升级。 */
  upgradeProperty(): string | void {
    return upgradeProperty(this);
  }

  /** 放弃购地或城防升级，结束回合。 */
  endDecision(): string | void {
    return endDecision(this);
  }

  tileName(def: PropertyDef): string {
    return this.board.at(tileIndexOfProperty(this.board, def.id)).name;
  }

  // ──────────────────────────── 落格处理 ────────────────────────────

  /** 落格结算(己都城补给、城池交易)。 */
  resolveLanding(): void {
    resolveLanding(this);
  }

  /** 都城补给量查询(tile→def 查找链,测试断言消费):
   *  薄委托 → movement-flow.capitalSupplyOf。 */
  capitalSupplyOf(player: Player): { supply: number; level: number } {
    return capitalSupplyOf(this, player);
  }

  // ──────────────────────────── 回合结束 / 胜负 ────────────────────────────
  endTurn(): void {
    endTurn(this);
  }

  // ──────────────────────────── 异常终局(#642 响亮终局)────────────────────────────
  /** 驱动链死亡出口的唯一引擎语义(链内抛异常/驱动链停摆/时钟挂死三出口共用):
   *  对局作废、无胜者,终局行与 gameOver 事件(reason="aborted")照常产出,幂等。
   *  薄委托 → match-result.abortGame(壳行数锁,域本体与语义详注在该处)。 */
  abortGame(reason: string): void {
    abortGame(this, reason);
  }

  // ──────────────────────────── 探宝与珍宝交涉 ────────────────────────────

  /** 在指定来源结算一次探宝。 */
  drawTreasureAt(mover: Player, sourceName: string, resumeJinnang = false): void {
    drawTreasureAt(this, mover, sourceName, resumeJinnang);
  }

  /** 城主抉择:公道买卖/坐地起价/跳过(escrow 托管语义见 treasure-flow.resolveTreasureOwner)。薄委托。 */
  resolveTreasureOwner(action: TreasureOwnerAction): string | void {
    return resolveTreasureOwner(this, action);
  }

  /** 为当前诸侯结算商市行情。 */
  settleMarketSwing(): "settled" | "liquidating" {
    return settleMarketSwing(this);
  }

  // ──────────────── 破产清算(变卖资产自救)+ 交割托管(#321,ADR-0019)────────────────
  // 域逻辑在 bankruptcy.ts(#321):托管交割及归回牌堆、
  // 付款或清算(payOrLiquidate)、破产资产处置及事件发布(seizeBankruptAssetsTraced)、
  // 破产善后(finalizeBankruptcy)、整批出售并清偿(confirmBankruptcySettle)与认破产
  // (declareBankruptcy)均为自由函数,首参接引擎实例;与 economy.ts 分层(清算
  // 流程≠经济交易原语)。壳内仅留同名方法薄委托。

  /** 交割托管:买家付清价款 → 珍宝交货给买家。薄委托 → bankruptcy.deliverEscrow
   *  (#321 去私有化 ADR-0019 条款 3:escrow 挂起后的交割/退还两步,壳与域双向消费)。 */
  deliverEscrow(): void {
    deliverEscrow(this, false);
  }

  /** 付款或触发清算:现金够即扣款("ok"),不足统一进入 AwaitingBankruptcySettle("liquidating")。
   *  薄委托 → bankruptcy.payOrLiquidate。 */
  payOrLiquidate(mover: Player, creditor: Player | null, amount: number): "ok" | "liquidating" {
    return payOrLiquidate(this, mover, creditor, amount);
  }

  /** 根据城池编号查找棋盘格，地图缺少该城时抛错。 */
  tileIndexOfProperty(propertyId: string): number {
    return tileIndexOfProperty(this.board, propertyId);
  }

  resolveSkillSwap(answer: SkillSwapAnswer): string | void {
    return resolveSkillSwap(this, answer);
  }

  /** 明确认破产(命令):薄委托 → bankruptcy.declareBankruptcy。 */
  declareBankruptcy(): string | void {
    return declareBankruptcy(this);
  }

  /** 整批变卖并清偿(命令):完整校验后执行,薄委托 → bankruptcy.confirmBankruptcySettle。 */
  confirmBankruptcySettle(assets: BankruptcyAsset[]): string | void {
    return confirmBankruptcySettle(this, assets);
  }

  // 房间校验玩家提交的座位和决策点，再将对局命令交给引擎裁决。
  /** 受理时无返回值，拒绝时直接返回可交付给本席的理由。审计原文只写入权威日志。 */
  submitCommand(cmd: GameCommand): string | void {
    if (!Object.hasOwn(CMD_BRIEF, cmd.type)) throw new Error(`未知对局命令：${cmd.type}`);
    beginGameEventBatch(this); // 事件流(#375):命令=一次转移,入口开新批(弃上一命令的批)
    // 日志保留完整命令。响应窗和轮首选技按提交席记账，其他命令归当前决策者。
    const issuer =
      this.players[
        cmd.type === "respondReaction" || cmd.type === "chooseRoundSkill"
          ? cmd.seat
          : this.decisionOwner
      ];
    this.logEvent(
      "cmd",
      issuer.guohao,
      `${issuer.guohao} 提交命令:${CMD_BRIEF[cmd.type]}`,
      JSON.stringify(cmd),
    );
    switch (cmd.type) {
      case "chooseContestPrize":
        return chooseContestPrize(this, cmd.index);
      case "chooseRoundSkill":
        return this.chooseRoundSkill(cmd.seat, cmd.skillId);
      case "respondReaction":
        return this.respondReaction(
          cmd.seat,
          cmd.use,
          cmd.cardId,
          cmd.handIndex,
          cmd.targetTileIndex,
        );
      case "resolveSkillSwap":
        return this.resolveSkillSwap(cmd);
      case "rollAndMove":
        return this.rollAndMove();
      case "buyProperty":
        return this.buyProperty();
      case "upgradeProperty":
        return this.upgradeProperty();
      case "endDecision":
        return this.endDecision();
      case "resolveTreasureOwner":
        return this.resolveTreasureOwner(cmd.action);
      case "declareBankruptcy":
        return this.declareBankruptcy();
      case "confirmBankruptcySettle":
        return this.confirmBankruptcySettle(cmd.assets);
      case "useJinnang":
        return this.resolveJinnang(cmd);
      case "useSkill":
        return this.resolveSkill(cmd);
    }
  }

  // ──────────────────────────── 时机框架(时机总线) ────────────────────────────
  /** 锦囊与时机效果通过此入口累计行军加成。 */
  addMarchBonus(steps: number): void {
    this.marchBonus += steps;
  }

  /** 取走本回合的全部行军加成。行军消费，回合收尾清除残余。 */
  takeMarchBonus(): number {
    const bonus = this.marchBonus;
    this.marchBonus = 0;
    return bonus;
  }

  gainSkill(seat: number, skillId: string): void {
    acquireSkill(this, seat, skillId, null);
  }

  chooseRoundSkill(seat: number, skillId: string): string | void {
    return chooseRoundSkill(this, seat, skillId);
  }

  drawSkillCandidates(seat: number): string[] {
    return drawSkillCandidates(this, seat);
  }

  replaceSkill(seat: number, oldSkillId: string, newSkillId: string): void {
    acquireSkill(this, seat, newSkillId, oldSkillId);
  }

  /** 效果注册表专用通道，技能银两变动不派发得银、失银时机。 */
  grantSkillCash(seat: number, amount: number, ctx: EffectCtx, counterpartSeat?: number): void {
    grantSkillCash(this, seat, amount, ctx, counterpartSeat);
  }

  /** 在所在规则节点同步派发前、时、后三阶段。 */
  dispatchMoment(moment: GameMoment, ctx: MomentCtx): void {
    dispatchMoment(this, moment, ctx);
  }

  // ──────────────────────────── 战报 / 浮动反馈 ────────────────────────────
  /** 记录开局、托管、离线和解散等房间事件。detail 为机读 JSON。 */
  logRoomEvent(brief: string, detail: string, loggedAt?: number): void {
    this.logEvent("room", null, brief, detail, undefined, { loggedAt });
  }

  /** 私有操作只进权威日志，也不承载全桌播报。 */
  logPrivate(player: string, brief: string, detail: string): void {
    this.logEvent("system", player, brief, detail, undefined, { visibility: "private" });
  }

  logEvent(
    category: LogEvent["category"],
    player: string | null,
    brief: string,
    detail: string,
    amount?: number,
    options: Pick<LogEvent, "visibility" | "warning"> & { loggedAt?: number } = {},
  ): void {
    const { loggedAt = Date.now(), visibility = "public", warning } = options;
    appendLogLine(this, {
      ts: loggedAt,
      round: this.round,
      turn: this.turnNumber,
      player,
      brief,
      detail,
      category,
      amount,
      ...(category === "system" ? { visibility } : {}),
      ...(warning === undefined ? {} : { warning }),
    });
  }
  phaseRejection(expected: TurnPhase, label: string): string | undefined {
    if (this.turnPhase === expected) return undefined;
    const warning = { kind: "phaseMismatch", expected, actual: this.turnPhase } as const;
    this.warn(`${label} 在非 ${expected} 阶段(${this.turnPhase})被调用`, warning);
    return publicWarningReason(warning);
  }
  /** 命令守卫选用固定的公开理由，并保留权威日志的原文。 */
  rejectCommand(code: CommandWarningCode, detail: string): string {
    const warning = { kind: "commandGuard", code } as const;
    this.warn(detail, warning);
    return publicWarningReason(warning);
  }
  warn(msg: string, warning?: LogEvent["warning"]): void {
    this.logEvent("system", null, `[警告] ${msg}`, `${LOG_WARNING_PREFIX}${msg}`, undefined, {
      visibility: "warning",
      warning,
    });
  }

  // ──────────────── 锦囊+主动技+效果执行(#122/#188 档 3,ADR-0019)────────────────
  // 摸牌和弃牌洗回由 jinnang-draw.ts 处理。响应窗通过 executeJinnang 和 settleJinnangExit 续接出牌。

  /** 抽锦囊，返回实际入手张数。 */
  drawJinnang(seat: number, count = 1): number {
    return drawJinnang(this, seat, count);
  }

  /** 从弃牌堆收下攻城原牌，返回本席入手牌位。 */
  collectSiegeCard(seat: number, original: OriginalJinnang): number {
    const owner = this.players[seat];
    const index = owner.jinnangHand.length;
    collectSiegeCard(this.jinnangDiscard, owner, original, index);
    return index;
  }

  /** 普通锦囊可按牌名操作，指定手牌位置和妙计时传完整命令。 */
  resolveJinnang(command: UseJinnangCommand): string | void;
  resolveJinnang(cardId: string | null, targets?: number[], cancel?: boolean): string | void;
  resolveJinnang(
    card: UseJinnangCommand | string | null,
    targets?: number[],
    cancel?: boolean,
  ): string | void {
    if (typeof card === "object" && card !== null) return resolveJinnang(this, card);
    return resolveJinnang(this, { type: "useJinnang", cardId: card, targets, cancel });
  }

  /** 按技能 ID 选技和选城，指定手牌位置时传完整命令。 */
  resolveSkill(command: ActiveSkillCommand): string | void;
  resolveSkill(skillId: string, targets?: number[], cancel?: boolean): string | void;
  resolveSkill(
    skillId: ActiveSkillCommand | string,
    targets?: number[],
    cancel?: boolean,
  ): string | void {
    if (typeof skillId === "object") return resolveSkill(this, skillId);
    return resolveSkill(this, { skillId, targets, cancel });
  }

  /** 用牌收尾(#122/T3):薄委托 → jinnang-execution.settleJinnangExit(反应窗续结算亦经此)。 */
  settleJinnangExit(): void {
    settleJinnangExit(this);
  }

  /** 锦囊效果执行(#122):薄委托 → jinnang-execution.executeJinnang(反应窗识破续结算亦经此)。 */
  executeJinnang(play: JinnangPlay): void {
    executeJinnang(this, play);
  }

  /** 恢复快照中的行军路线，供后续行军事件使用。 */
  applyPresentationMove(path: MovePath | null): void {
    this.lastMove = path;
  }

  /** 恢复快照中的行军骰点。 */
  applyPresentationRoll(roll: DiceRoll | null): void {
    this.lastRoll = roll;
  }

  // ──────────────────────────── 调试快照(供 window.__dafung / 测试) ────────────────────────────
  snapshot() {
    return serializeGame(this);
  }

  // ──────────────────────────── 跨进程重建(CLI 持久化 / 联机快照恢复) ────────────────────────────
  // 以相同座位配置重建。先核对目标身价与起手现金，再按 SNAPSHOT_FIELDS 恢复可变状态。
  restoreFromSnapshot(s: GameSnapshot): void {
    restoreGameSnapshot(this, s);
  }
}
