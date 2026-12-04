// 权威引擎存档与恢复，由调试、房间持久化和 CLI 使用。
// 序列化单点清单(spec #107 C2):「引擎哪些状态参与序列化」由 GameSnapshot(显式协议)
// + SNAPSHOT_FIELDS(成对读写表)唯一声明——serialize 与 restore 共享同一张表,
// 加一个引擎字段只在表里加一条(read/write 同点),不再横跨两个镜像函数五处文件。
// 契约测试(snapshot-contract.test.ts)断言「serializeGame 产出的键集 = 清单键集」双向一致,
// 杜绝「序列化了没恢复 / 清单记了没产出」的双向漂移。
import type { GameEngine, EnginePhase, SetupPhase, TurnPhase, VictoryReason } from "./authority";
import type { ChoiceOption } from "./choices";
import type { DiceRoll } from "./dice";
import type { LogEvent } from "./model";
import type { MovePath } from "./board";
import { publicLandOutcomeOf, type LandOutcomeSnapshot, type PendingLand } from "./movement-flow";
import type { GameEvent } from "./game-events";
import type { MatchStatisticsState } from "./match-statistics";
import { HEROES } from "./heroes";
import { copyJinnangCounterView } from "./reaction-window";
import {
  publicPlayerRecordOf,
  seatHoldingOf,
  seatTreasureOf,
  type PublicPlayerRecord,
  type SeatTreasure,
} from "../protocol/seat-record";

/** 珍宝存档保留展示字段与技能书实例标识。 */
export type TreasureRow = SeatTreasure;

/** 快照招贤候选行(展示字段 + 预掷授技,#787:候选生成时掷定、卡面亮结果再选将,
 *  随决策窗校准快照下行;落定沿用,客户端不重掷)。 */
export interface HeroRow {
  id: string;
  name: string;
  image: string;
  /** 预掷授技(按池声明序的子集,≥1)。 */
  skillIds: string[];
}

/** 存档记录每个座位的完整手牌。 */
export interface SnapshotPlayer extends PublicPlayerRecord {
  jinnangHand: string[];
  jinnangHandCount: number;
}

/** 权威快照由 serializeGame 产出、GameEngine.restoreFromSnapshot 恢复。
 *  单机和联机的玩家局面由座位摘要投影。引擎存档字段在此处与 SNAPSHOT_FIELDS 成对登记。 */
export interface GameSnapshot {
  // 对局 id(ADR-0014):联机各端与恢复进程保持同一 id,对局日志落盘/导出据此命名
  gameId: string;
  phase: EnginePhase;
  setupPhase: SetupPhase;
  turnPhase: TurnPhase;
  turnNumber: number;
  round: number;
  roundAnchor: number;
  /** 当前活跃诸侯待接续的额外回合，仅在权威快照中保存。 */
  pendingExtraTurn?: true;
  activeIndex: number;
  targetNetWorth: number;
  startingCash: number;
  isOver: boolean;
  winner: string | null;
  winReason: VictoryReason;
  matchStatistics: MatchStatisticsState;
  /** 抽签排定的选都座位顺序。 */
  draftOrder: number[];
  currentDraftIndex: number;
  /** 纯派生:draftOrder[currentDraftIndex]。 */
  currentSetupPlayerIndex: number;
  takenCapitalIndices: number[];
  // 当前选都者的候选城及历史候选集(恢复/联机各端保持候选一致)
  offeredCapitals: number[];
  offeredCapitalHistory: number[];
  // 已选国号(联机 Setup 阶段同步,防止重复国号)
  usedGuohao: string[];
  // 已招名将 id(联机端据此排除已招候选,保持招贤池一致)
  recruitedHeroIds: string[];
  // 剩余珍宝牌堆(联机端需复现同一抽牌序列;抽牌结果由 server nextFloat 决定,牌堆内容对齐是必要的)
  treasureDeck: TreasureRow[];
  treasureVisitor: { propertyId: string; ownerIdx: number } | null;
  pendingDebt: { amount: number; creditor: string | null } | null;
  // 珍宝交涉交割托管(买家付清价款前珍宝暂存;恢复后可继续清算/交割)
  escrowTreasure: {
    treasure: TreasureRow;
    buyerIdx: number;
    sellerIdx: number;
    price: number;
  } | null;
  // 决策相位选项集(ADR-0013):纯派生数据(choices.ts 注册表),UI/调试可见;
  // 联机零负担——无需序列化恢复,重 hydrate 后重算即得。
  choices: ChoiceOption[];
  // 决策归属座位(engine.decisionOwner 透出,纯派生):珍宝交涉=城主,其余=activeIndex。
  // 等待文案/视角归属直接消费快照,各端不再手抄「ownerIdx ?? activeIndex」推导(spec #107 C1)。
  decisionOwner: number;
  // PRNG 状态:CLI/联机跨进程续掷(不丢 rng 连续性)
  rngState: number;
  players: SnapshotPlayer[];
  offeredHeroes: HeroRow[];
  recruitmentCardId: string | null;
  // 表现态字段经 presentation 视图读(Wave3 候选4:字段已私有,序列化格式不变)
  lastRoll: DiceRoll | null;
  // lastMove 全量坐标(waypoints)随快照序列化:它是行军事件的产出
  // 契约输入(requireMovePath 恢复回灌后读它把路径随事件带出,#385 路径随事件走);
  // 动效取径已改事件自带,快照里的 lastMove 不再是行军动画的取径来源。
  lastMove: MovePath | null;
  // 最近一次落格结果，城池以 propertyId 记录。购地和扩军抉择由 pendingLand 驱动。
  lastLandOutcome: LandOutcomeSnapshot | null;
  // 待决策落格(决策上下文单点,spec #107 C2):决策命令消费与恢复重建的唯一出处;
  // 只存 kind + propertyId 句柄,定义由 catalog 现查。
  pendingLand: PendingLand | null;
  // 特殊城池固定事件待续跑(#824,ADR-0037):固定事件统一置位,招贤跨命令持有。
  pendingCityEvent: boolean;
  // 纯派生(log 长度)
  logCount: number;
  // 锦囊牌库/弃牌堆(#122):god-view 含牌序,联机投影只给数量(牌序决定未来抽牌,
  // 不可泄——ADR-0016 count-only 档);弃牌堆内容公开(打出的牌本就明置)。
  jinnangDeck: string[];
  /** 选目标时保留的实际牌位。 */
  pendingJinnang: import("./jinnang-execution").PendingJinnang | null;
  /** 技能目标段载荷(#188 档 3):出牌阶段选技后的选人子状态;null=无。 */
  pendingSkill: import("./jinnang-execution").PendingHeroSkill | null;
  /** 当前时机打开的「你可」选择，至多一条。没有选择时省略。 */
  pendingSkillChoices?: import("./choices").PendingSkillChoice[];
  /** 时机内选择暂停期间保存的权威续接数据。 */
  pendingMoment?: import("./moment-stages").PendingMoment;
  /** 本回合待消费的行军步数，含从出牌阶段带入的加成。 */
  marchBonus: number;
  /** 本回合待消费的擂鼓步数。 */
  heroDiceBonus: number;
  cityDamageBonus: number;
  /** 最近分配的反应窗编号，闭窗后也随快照保留。 */
  jinnangSeq: number;
  /** 权威端最近分配的火烧连营编号。 */
  fireWallSeq?: number;
  /** 反应窗的公告、应答和续结算载荷。逐席可见性由座位投影决定。 */
  pendingReaction: import("./reaction-window").PendingReaction | null;
  /** 锦囊牌库剩余数(公开信息,引擎态):牌序被投影裁掉后,数量经本字段照传。 */
  jinnangDeckCount: number;
  jinnangDiscard: string[];
  // 完整战报(CLI 跨进程持久化 / 联机端断线重连看历史)。God view 包含 log,各端可截短。
  log: LogEvent[];
  // 事件流(#375,ADR-0020):当前转移批的类型化事件(批界=编排入口开批,见
  // game-events.ts beginGameEventBatch)。快照非破坏性透出当前批(同一转移的多次
  // 快照幂等),随状态恢复回灌。下行与事件批共用逐座位裁剪。
  events: GameEvent[];
}

/** 反应窗挂起态深拷贝(序列化/恢复共用;纯数据,无引用共享)。 */
function clonePendingReaction(
  pr: import("./reaction-window").PendingReaction | null,
): import("./reaction-window").PendingReaction | null {
  if (!pr) return null;
  const view: import("./reaction-window").ReactionView =
    pr.view.kind === "jinnang"
      ? {
          kind: "jinnang",
          cardId: pr.view.cardId,
          userSeat: pr.view.userSeat,
          targets: { ...pr.view.targets, ids: [...pr.view.targets.ids] },
          queriedBySeat: [...pr.view.queriedBySeat],
          ...(pr.view.counter === undefined
            ? {}
            : { counter: copyJinnangCounterView(pr.view.counter) }),
          windowMs: pr.view.windowMs,
        }
      : {
          kind: "march",
          cardId: pr.view.cardId,
          userSeat: pr.view.userSeat,
          ownerSeat: pr.view.ownerSeat,
          tileIndex: pr.view.tileIndex,
          windowMs: pr.view.windowMs,
        };
  const answers = pr.answers.map((answer) => ({ ...answer }));
  const payload: import("./reaction-window").ReactionPayload =
    pr.payload.kind === "jinnang"
      ? {
          kind: "jinnang",
          userSeat: pr.payload.userSeat,
          cardId: pr.payload.cardId,
          targets: [...pr.payload.targets],
        }
      : pr.payload.kind === "counter"
        ? {
            kind: "counter",
            userSeat: pr.payload.userSeat,
            cardId: pr.payload.cardId,
            root: { ...pr.payload.root, targets: [...pr.payload.root.targets] },
            negatesRoot: pr.payload.negatesRoot,
          }
        : {
            kind: "march",
            moverSeat: pr.payload.moverSeat,
            tileIndex: pr.payload.tileIndex,
            stepsToTile: pr.payload.stepsToTile,
            totalTiles: pr.payload.totalTiles,
            resumeTiles: [...pr.payload.resumeTiles],
            landIndex: pr.payload.landIndex,
            fromPos: pr.payload.fromPos,
            steps: pr.payload.steps,
          };
  return { seq: pr.seq, view, answers, payload };
}

/** 单点清单条目:read(引擎 → 快照值)与 write(快照 → 引擎)成对同置。
 *  write 面向整份快照取参(而非单值),换取消单循环内完全的类型安全(无 any、无跨字段 cast);
 *  仅权威字段的写口可读取骰流和反应续结算，普通字段的写口同供座位水合使用。 */
interface SnapshotField<K extends keyof GameSnapshot> {
  key: K;
  read: (e: GameEngine) => GameSnapshot[K];
  write: (
    e: GameEngine,
    s: K extends "rngState" | "pendingReaction"
      ? GameSnapshot
      : Omit<GameSnapshot, "rngState" | "pendingReaction">,
  ) => void;
}

/** 全部条目的联合(键类型恰好覆盖 GameSnapshot 的键,多键/错键在编译期炸出)。
 *  -? 剥掉映射继承的可选性:可选键(如 #1377 pendingSkillChoices)的条目本身不可缺席,
 *  只是 read 可返回 undefined(空态不产键)。 */
type SnapshotFieldEntry = { [K in keyof GameSnapshot]-?: SnapshotField<K> }[keyof GameSnapshot];

/** 序列化单点清单(唯一):条目序 = 快照键序(serialize 产出序)。各条目 write 相互独立、
 *  均不读骰不互读,restore 按序循环应用即正确(无跨键次序依赖)。 */
export const SNAPSHOT_FIELDS: readonly SnapshotFieldEntry[] = [
  {
    // 对局 id(ADR-0014):联机各端与恢复进程保持同一 id,对局日志落盘/导出据此命名
    key: "gameId",
    read: (e) => e.gameId,
    write: (e, s) => {
      e.gameId = s.gameId;
    },
  },
  {
    key: "phase",
    read: (e) => e.phase,
    write: (e, s) => {
      e.phase = s.phase;
    },
  },
  {
    key: "setupPhase",
    read: (e) => e.setupPhase,
    write: (e, s) => {
      e.setupPhase = s.setupPhase;
    },
  },
  {
    key: "turnPhase",
    read: (e) => e.turnPhase,
    write: (e, s) => {
      e.turnPhase = s.turnPhase;
    },
  },
  {
    key: "turnNumber",
    read: (e) => e.turnNumber,
    write: (e, s) => {
      e.turnNumber = s.turnNumber;
    },
  },
  {
    key: "round",
    read: (e) => e.round,
    write: (e, s) => {
      e.round = s.round;
    },
  },
  {
    // 轮次锚点需跨进程恢复,否则恢复后 round 计数会漂移
    key: "roundAnchor",
    read: (e) => e.roundAnchor,
    write: (e, s) => {
      e.roundAnchor = s.roundAnchor;
    },
  },
  {
    key: "pendingExtraTurn",
    read: (e) => e.pendingExtraTurn,
    write: (e, s) => {
      e.pendingExtraTurn = s.pendingExtraTurn;
    },
  },
  // public:供 snapshot/联机序列化(内部由 advanceToNextActive 维护)
  {
    key: "activeIndex",
    read: (e) => e.activeIndex,
    write: (e, s) => {
      e.activeIndex = s.activeIndex;
    },
  },
  {
    // readonly:构造时定(前置:恢复引擎的 config 与快照匹配),不随快照覆盖
    key: "targetNetWorth",
    read: (e) => e.targetNetWorth,
    write: () => {},
  },
  {
    // readonly:同 targetNetWorth
    key: "startingCash",
    read: (e) => e.startingCash,
    write: () => {},
  },
  {
    key: "isOver",
    read: (e) => e.isOver,
    write: (e, s) => {
      e.isOver = s.isOver;
    },
  },
  {
    // winner:快照存 id,恢复时从座位表反查玩家
    key: "winner",
    read: (e) => (e.winner ? e.winner.id : null),
    write: (e, s) => {
      const wid = s.winner;
      e.winner = wid ? (e.players.find((p) => p.id === wid) ?? null) : null;
    },
  },
  {
    key: "winReason",
    read: (e) => e.winReason,
    write: (e, s) => {
      e.winReason = s.winReason;
    },
  },
  {
    key: "matchStatistics",
    read: (e) => structuredClone(e.matchStatistics),
    write: (e, s) => {
      e.matchStatistics = structuredClone(s.matchStatistics);
    },
  },
  {
    key: "draftOrder",
    read: (e) => [...e.draftOrder],
    write: (e, s) => {
      e.draftOrder = [...s.draftOrder];
    },
  },
  {
    key: "currentDraftIndex",
    read: (e) => e.currentDraftIndex,
    write: (e, s) => {
      e.currentDraftIndex = s.currentDraftIndex;
    },
  },
  {
    // 纯派生(getter):draftOrder + currentDraftIndex 恢复后自动就位
    key: "currentSetupPlayerIndex",
    read: (e) => e.currentSetupPlayerIndex,
    write: () => {},
  },
  {
    key: "takenCapitalIndices",
    read: (e) => [...e.takenCapitalIndices],
    write: (e, s) => {
      e.takenCapitalIndices = new Set(s.takenCapitalIndices);
    },
  },
  {
    // 三选一选都候选集(轮到时生成、选定/轮空后滚换)
    key: "offeredCapitals",
    read: (e) => [...e.offeredCapitals],
    write: (e, s) => {
      e.offeredCapitals = [...s.offeredCapitals];
    },
  },
  {
    // 曾进过任何候选集的城(尽量不复用,保证跨玩家候选不重复)
    key: "offeredCapitalHistory",
    read: (e) => [...e.offeredCapitalHistory],
    write: (e, s) => {
      e.offeredCapitalHistory = new Set(s.offeredCapitalHistory);
    },
  },
  {
    // 已选国号(联机 Setup 阶段同步,防止重复国号)
    key: "usedGuohao",
    read: (e) => [...e.usedGuohao],
    write: (e, s) => {
      e.usedGuohao = new Set(s.usedGuohao);
    },
  },
  {
    // 已招名将 id(联机端据此排除已招候选,保持招贤池一致)
    key: "recruitedHeroIds",
    read: (e) => [...e.recruitedHeroIds],
    write: (e, s) => {
      e.recruitedHeroIds = new Set(s.recruitedHeroIds);
    },
  },
  {
    // 锦囊牌库(#122):牌序随快照走(恢复后抽牌可续)
    key: "jinnangDeck",
    read: (e) => [...e.jinnangDeck],
    write: (e, s) => {
      e.jinnangDeck = [...s.jinnangDeck];
    },
  },
  {
    // 目标段中途从快照恢复所选牌位。
    key: "pendingJinnang",
    read: (e) => (e.pendingJinnang === null ? null : { ...e.pendingJinnang }),
    write: (e, s) => {
      const pending = s.pendingJinnang;
      if (pending == null) {
        e.pendingJinnang = null;
        return;
      }
      const { cardId, handIndex } = pending;
      if (
        !Number.isInteger(handIndex) ||
        handIndex < 0 ||
        s.players[s.activeIndex]?.jinnangHand[handIndex] !== cardId
      )
        throw new Error(`恢复锦囊目标段缺有效牌位：${cardId} @ ${handIndex}`);
      e.pendingJinnang = { cardId, handIndex };
    },
  },
  {
    // 技能目标段(#188 档 3):同 pendingJinnang 口径,中途恢复不丢
    key: "pendingSkill",
    read: (e) => (e.pendingSkill ? { ...e.pendingSkill } : null),
    write: (e, s) => {
      e.pendingSkill = s.pendingSkill ? { ...s.pendingSkill } : null;
    },
  },
  {
    // 当前「你可」选择打开时写入，恢复时克隆。
    key: "pendingSkillChoices",
    read: (e) =>
      e.pendingSkillChoices.length > 0 ? e.pendingSkillChoices.map((c) => ({ ...c })) : undefined,
    write: (e, s) => {
      e.pendingSkillChoices = (s.pendingSkillChoices ?? []).map((c) => ({ ...c }));
    },
  },
  {
    key: "pendingMoment",
    read: (e) => (e.pendingMoment == null ? undefined : structuredClone(e.pendingMoment)),
    write: (e, s) => {
      e.pendingMoment = s.pendingMoment == null ? null : structuredClone(s.pendingMoment);
    },
  },
  {
    key: "marchBonus",
    read: (e) => e.marchBonus,
    write: (e, s) => {
      e.marchBonus = s.marchBonus;
    },
  },
  {
    key: "heroDiceBonus",
    read: (e) => e.heroDiceBonus,
    write: (e, s) => {
      e.heroDiceBonus = s.heroDiceBonus;
    },
  },
  {
    key: "cityDamageBonus",
    read: (e) => e.cityDamageBonus,
    write: (e, s) => {
      e.cityDamageBonus = s.cityDamageBonus;
    },
  },
  {
    key: "jinnangSeq",
    read: (e) => e.jinnangSeq,
    write: (e, s) => {
      e.jinnangSeq = s.jinnangSeq;
    },
  },
  {
    key: "fireWallSeq",
    read: (e) => e.fireWallSeq,
    write: (e, s) => {
      e.fireWallSeq = s.fireWallSeq;
    },
  },
  {
    // 反应窗挂起态(#281):公告/应答/续结算载荷全量随快照走(ADR-0017 重放=普通命令流)
    key: "pendingReaction",
    read: (e) => clonePendingReaction(e.pendingReaction),
    write: (e, s) => {
      e.pendingReaction = clonePendingReaction(s.pendingReaction);
    },
  },
  {
    // 牌库剩余数(公开信息,引擎态):投影裁牌序后照传
    key: "jinnangDeckCount",
    read: (e) => e.jinnangDeckCount,
    write: (e, s) => {
      e.jinnangDeckCount = s.jinnangDeckCount;
    },
  },
  {
    key: "jinnangDiscard",
    read: (e) => [...e.jinnangDiscard],
    write: (e, s) => {
      e.jinnangDiscard = [...s.jinnangDiscard];
    },
  },
  {
    // 权威恢复要保留牌堆顺序，以及回堆技能书承载的技能。
    key: "treasureDeck",
    read: (e) => e.treasureDeck.map(seatTreasureOf),
    write: (e, s) => {
      e.treasureDeck = s.treasureDeck.map(seatTreasureOf);
    },
  },
  {
    key: "treasureVisitor",
    read: (e) =>
      e.treasureVisitor
        ? { propertyId: e.treasureVisitor.def.id, ownerIdx: e.treasureVisitor.ownerIdx }
        : null,
    write: (e, s) => {
      const tv = s.treasureVisitor;
      if (tv == null) {
        e.treasureVisitor = null;
        return;
      }
      // 定义按 id 从 catalog 现查;查无 = 快照与地图不符,显式抛错(零兜底,不静默丢交涉上下文)
      const def = e.catalog.get(tv.propertyId);
      if (def == null)
        throw new Error(
          `快照 treasureVisitor.propertyId=${tv.propertyId} 不在 catalog,交涉上下文无法重建`,
        );
      e.treasureVisitor = { def, ownerIdx: tv.ownerIdx };
    },
  },
  {
    key: "pendingDebt",
    read: (e) =>
      e.pendingDebt
        ? { amount: e.pendingDebt.amount, creditor: e.pendingDebt.creditor?.id ?? null }
        : null,
    write: (e, s) => {
      const debt = s.pendingDebt;
      e.pendingDebt = debt
        ? { amount: debt.amount, creditor: e.players.find((p) => p.id === debt.creditor) ?? null }
        : null;
    },
  },
  {
    // 珍宝交涉交割托管:恢复后可继续清算/交割
    key: "escrowTreasure",
    read: (e) =>
      e.escrowTreasure
        ? {
            treasure: seatTreasureOf(e.escrowTreasure.treasure),
            buyerIdx: e.escrowTreasure.buyerIdx,
            sellerIdx: e.escrowTreasure.sellerIdx,
            price: e.escrowTreasure.price,
          }
        : null,
    write: (e, s) => {
      const esc = s.escrowTreasure;
      e.escrowTreasure = esc
        ? {
            treasure: seatTreasureOf(esc.treasure),
            buyerIdx: esc.buyerIdx,
            sellerIdx: esc.sellerIdx,
            price: esc.price,
          }
        : null;
    },
  },
  {
    // 决策相位选项集(ADR-0013):纯派生,重 hydrate 后重算即得
    key: "choices",
    read: (e) => e.choicesFor(),
    write: () => {},
  },
  {
    // 决策归属座位(纯派生,同 choices:重 hydrate 后重算即得)
    key: "decisionOwner",
    read: (e) => e.decisionOwner,
    write: () => {},
  },
  {
    // PRNG 状态:CLI/联机跨进程续掷。write 只写 rng 不读骰,清单序下无「必须最后设」约束
    // (成对表各 write 相互独立,不存在穿插消费 rng 的路径)
    key: "rngState",
    read: (e) => e.dice.getRngState(),
    write: (e, s) => {
      e.dice.setRngState(s.rngState);
    },
  },
  {
    key: "players",
    read: (e) =>
      e.players.map((p) => ({
        ...publicPlayerRecordOf(p),
        jinnangHand: [...p.jinnangHand],
        jinnangHandCount: p.jinnangHandCount,
      })),
    write: (e, s) => {
      // 玩家状态(覆盖构造时设的初值)
      s.players.forEach((ps, i) => {
        const p = e.players[i];
        p.guohao = ps.guohao;
        p.isBot = ps.isBot; // 恢复 isBot(联机客户端的占位引擎可能与服务器不一致)
        p.cash = ps.cash;
        p.isBankrupt = ps.isBankrupt;
        p.position = ps.position;
        p.capitalIndex = ps.capitalIndex;
        p.skipTurns = ps.skipTurns;
        if (typeof ps.skipNextDraw !== "boolean")
          throw new Error(`快照座位 ${i} 的 skipNextDraw 缺失或无效`);
        p.skipNextDraw = ps.skipNextDraw;
        p.resting = ps.resting;
        // heroes:槽位全量回灌(#785,直拷不回查——heroId 查无目录属数据 bug,派发时
        //        经 heroById 当场炸出,不在此静默滤除);技能标记(#1377)恢复恒置空表
        //        (roster 头注「三路标记感知构造」的第三路:写侧空容器不产键=序列化空态
        //        规范,读侧必须重建容器——否则空标记槽往返后 addSkillMarks 在合法通路
        //        当场炸,#1377 评审修复)
        p.heroes = ps.heroes.map((row) => ({
          heroId: row.heroId,
          skillIds: [...row.skillIds],
          lastFired: { ...row.lastFired },
          marks: { ...row.marks },
        }));
        p.stamina = ps.stamina;
        p.jinnangHand = [...ps.jinnangHand];
        p.jinnangHandCount = ps.jinnangHandCount;
        p.treasures = ps.treasures.map(seatTreasureOf);
        // 持有上限从对应城池定义读取。
        p.properties = ps.properties.map((h) => {
          const def = e.catalog.get(h.propertyId);
          if (def === null) throw new Error(`恢复快照:未知城池 ${h.propertyId}`);
          return { ...seatHoldingOf(h), group: def.group, maxLevel: def.maxLevel };
        });
      });
    },
  },
  {
    // offeredHeroes:展示字段 + 预掷授技(#787 随校准快照下行);将定义回查 HEROES 表
    // (技效描述不落快照——客户端按 id 回查技表单源 skills.ts,#604)
    key: "offeredHeroes",
    read: (e) =>
      e.offeredHeroes.map((h) => ({
        id: h.def.id,
        name: h.def.name,
        image: h.def.image,
        skillIds: [...h.skillIds],
      })),
    write: (e, s) => {
      e.offeredHeroes = s.offeredHeroes.map((h) => {
        const def = HEROES.find((H) => H.id === h.id);
        if (def == null)
          throw new Error(`快照招贤候选:${h.id} 不在名将目录(HEROES 无此 id,数据 bug)`);
        return { def, skillIds: [...h.skillIds] };
      });
    },
  },
  {
    key: "recruitmentCardId",
    read: (e) => e.recruitmentCardId,
    write: (e, s) => {
      if (s.recruitmentCardId !== null && typeof s.recruitmentCardId !== "string")
        throw new Error("快照 recruitmentCardId 缺失或无效");
      e.recruitmentCardId = s.recruitmentCardId;
    },
  },
  {
    // 表现态字段经 presentation 视图读;回写走 applyPresentationRoll(私有表现字段的恢复写口)
    key: "lastRoll",
    read: (e) => e.presentation.lastRoll,
    write: (e, s) => {
      e.applyPresentationRoll(s.lastRoll);
    },
  },
  {
    // lastMove 全量坐标:恢复回灌(它是行军事件产出契约的输入,见接口处注)。
    // 回写走 applyPresentationMove(表现侧写 lastMove 的合法入口)。
    key: "lastMove",
    read: (e) => e.presentation.lastMove,
    write: (e, s) => {
      const m = s.lastMove;
      e.applyPresentationMove(
        m
          ? {
              from: m.from,
              traversed: [...m.traversed],
              landIndex: m.landIndex,
              passedCapital: m.passedCapital,
              capitalIndex: m.capitalIndex,
              waypoints: [...m.waypoints],
            }
          : null,
      );
    },
  },
  {
    // 恢复时按 propertyId 从 catalog 重构城池引用。都城补给可以只记录金额。
    key: "lastLandOutcome",
    read: ({ lastLandOutcome }) =>
      lastLandOutcome === null ? null : publicLandOutcomeOf(lastLandOutcome),
    write: (e, s) => {
      const lo = s.lastLandOutcome;
      if (lo === null) {
        e.lastLandOutcome = null;
        return;
      }
      const property = lo.propertyId === null ? undefined : e.catalog.get(lo.propertyId);
      if (property === null) {
        throw new Error(
          `快照 lastLandOutcome.propertyId=${lo.propertyId} 不在 catalog,落格结果无法重建`,
        );
      }
      e.lastLandOutcome = {
        kind: lo.kind,
        property,
        amount: lo.amount ?? undefined,
        resupply: lo.resupply ?? undefined,
        causedBankruptcy: lo.causedBankruptcy ?? undefined,
      };
    },
  },
  {
    // 待决策落格(决策上下文单点,spec #107 C2):决策命令消费与恢复重建的唯一出处;
    // lastLandOutcome 不再兼职决策载荷。快照声称有待决策落格但目录查无定义 → 显式抛错
    //(序列化缺口教训:静默丢引用 = 恢复后决策悄悄失效)。
    key: "pendingLand",
    read: (e) =>
      e.pendingLand ? { kind: e.pendingLand.kind, propertyId: e.pendingLand.propertyId } : null,
    write: (e, s) => {
      const pl = s.pendingLand;
      if (pl != null && e.catalog.get(pl.propertyId) == null)
        throw new Error(
          `快照 pendingLand.propertyId=${pl.propertyId} 不在 catalog,决策上下文无法重建`,
        );
      e.pendingLand = pl ? { kind: pl.kind, propertyId: pl.propertyId } : null;
    },
  },
  {
    // 特殊城池固定事件待续跑(#824,ADR-0037):固定事件统一置位(招贤跨命令持有),
    // 恢复后据此续跑 resolveLanding(直入交易链、不再触发固定事件)。
    key: "pendingCityEvent",
    read: (e) => e.pendingCityEvent,
    write: (e, s) => {
      e.pendingCityEvent = s.pendingCityEvent;
    },
  },
  {
    // 纯派生(log 长度,供各端截短战报判断)
    key: "logCount",
    read: (e) => e.log.length,
    write: () => {},
  },
  {
    // 完整战报(CLI 跨进程持久化 / 联机端断线重连看历史)。God view 包含 log,各端可截短。
    key: "log",
    read: (e) => e.log,
    write: (e, s) => {
      e.log = [...s.log];
    },
  },
  {
    // 事件流(#375,ADR-0020):当前转移批随状态走——read 非破坏性透出当前批
    // (数组浅拷贝,事件记录本身不可变),write 回灌(同一转移的多次快照/恢复端
    // 看到同一批;旧批由下一转移的编排入口开批弃掉)。词汇表/产出两口见 game-events.ts。
    key: "events",
    read: (e) => [...e.gameEvents],
    write: (e, s) => {
      e.gameEvents = [...s.events];
    },
  },
];

/** 序列化:按单点清单逐键产出快照(键序 = 清单条目序)。
 *  聚合处的 Record 中转仅为让「联合键逐键赋值」过类型检查(清单条目本身已逐键类型约束),
 *  表内 read 的返回类型与 GameSnapshot 键类型一一对应,错配在条目声明处编译期炸出。 */
export function serializeGame(e: GameEngine): GameSnapshot {
  const out = {} as Record<keyof GameSnapshot, unknown>;
  for (const f of SNAPSHOT_FIELDS) out[f.key] = f.read(e);
  return out as GameSnapshot;
}

/** 快照 → 引擎:按单点清单循环应用(各 write 独立,无跨键次序依赖)。
 *  瞬态字段(floaters/lastTransaction)不参与清单,由 GameEngine.restoreFromSnapshot 清空。 */
export function restoreGameSnapshot(e: GameEngine, s: GameSnapshot): void {
  if (!Number.isFinite(s.marchBonus)) throw new Error("快照 marchBonus 缺失或无效");
  if (!Number.isSafeInteger(s.cityDamageBonus) || s.cityDamageBonus < 0)
    throw new Error("快照 cityDamageBonus 缺失或无效");
  if (s.matchStatistics === undefined || s.matchStatistics.seats.length !== s.players.length)
    throw new Error("快照缺少逐席对局统计");
  for (const f of SNAPSHOT_FIELDS) f.write(e, s);
}
