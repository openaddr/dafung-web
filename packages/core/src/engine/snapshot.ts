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
import {
  copyTreasureVisit,
  isTreasureSaleMode,
  requireTreasureVisit,
  tradeCityOf,
  type TreasureSaleMode,
  type TreasureVisit,
} from "./treasure-trade";
import type { GameEvent } from "./game-events";
import type { PendingSkillSwap } from "./skill-swap";
import { validateTrendSnapshot } from "./world-trend";
import { availableStratagem } from "./trend-stratagem";
import { validateContestSnapshot } from "./trend-contest";
import { validateContestPrizeSnapshot } from "./contest-prize";
import type { MatchStatisticsState } from "./match-statistics";
import { skillById } from "./skills";
import { JINNANG_ATTACK_LIMIT_PER_TURN } from "./jinnang";
import type { PendingReaction } from "./reaction-window";
import {
  publicPlayerRecordOf,
  holdingRecordOf,
  treasureRecordOf,
  type PublicPlayerRecord,
  type TreasureRecord,
} from "./player-record";

/** 存档保留每席的完整锦囊手牌和从牌列读取的公开张数。 */
export interface SnapshotPlayer extends PublicPlayerRecord {
  learnedSkillIds: string[];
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
  trend: GameEngine["trend"];
  trendContest: GameEngine["trendContest"];
  contestPrizes: GameEngine["contestPrizes"];
  contestPrize: GameEngine["contestPrize"];
  /** 当前活跃玩家待接续的额外回合，仅在权威快照中保存。 */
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
  // 剩余珍宝牌堆(联机端需复现同一抽牌序列;抽牌结果由 server nextFloat 决定,牌堆内容对齐是必要的)
  treasureDeck: TreasureRecord[];
  treasureVisitor: TreasureVisit | null;
  pendingDebt: { amount: number; creditor: string | null } | null;
  // 珍宝交涉交割托管(买家付清价款前珍宝暂存;恢复后可继续清算/交割)
  escrowTreasure: {
    treasure: TreasureRecord;
    mode: TreasureSaleMode;
    buyerIdx: number;
    sellerIdx: number;
    price: number;
  } | null;
  // 决策相位选项集(ADR-0013):纯派生数据(choices.ts 注册表),UI/调试可见;
  // 联机零负担——无需序列化恢复,重 hydrate 后重算即得。
  choices: ChoiceOption[];
  // 由 engine.decisionOwner 派生，珍宝交涉和竞赛领奖可能不归当前行动席。
  // 等待文案/视角归属直接消费快照,各端不再手抄「ownerIdx ?? activeIndex」推导(spec #107 C1)。
  decisionOwner: number;
  // PRNG 状态:CLI/联机跨进程续掷(不丢 rng 连续性)
  rngState: number;
  skillPoolIds: string[];
  players: SnapshotPlayer[];
  // 行军骰点和路线经 presentation 视图读取。
  lastRoll: DiceRoll | null;
  // lastMove 全量坐标(waypoints)随快照序列化:它是行军事件的产出
  // 契约输入(requireMovePath 恢复回灌后读它把路径随事件带出,#385 路径随事件走);
  // 动效取径已改事件自带,快照里的 lastMove 不再是行军动画的取径来源。
  lastMove: MovePath | null;
  lastExploration: GameEngine["lastExploration"];
  // 最近一次落格结果，城池以 propertyId 记录。购地和城防升级由 pendingLand 驱动。
  lastLandOutcome: LandOutcomeSnapshot | null;
  // 待决策落格(决策上下文单点,spec #107 C2):决策命令消费与恢复重建的唯一出处;
  // 只存 kind + propertyId 句柄,定义由 catalog 现查。
  pendingLand: PendingLand | null;
  // 纯派生(log 长度)
  logCount: number;
  // 锦囊牌库/弃牌堆(#122):god-view 含牌序,联机投影只给数量(牌序决定未来抽牌,
  // 不可泄——ADR-0016 count-only 档);弃牌堆内容公开(打出的牌本就明置)。
  jinnangDeck: string[];
  attackJinnangPlayed: number;
  peekBonusDrawn: boolean;
  /** 选目标时保留的实际牌位。 */
  pendingJinnang: import("./jinnang-execution").PendingJinnang | null;
  pendingSkillSwap: PendingSkillSwap | null;
  /** 技能目标段载荷(#188 档 3):出牌阶段选技后的选人子状态;null=无。 */
  pendingSkill: import("./jinnang-execution").PendingActiveSkill | null;
  /** 本回合待消费的行军步数，含从出牌阶段带入的加成。 */
  marchBonus: number;
  cityDamageBonus: number;
  /** 最近分配的反应窗编号，闭窗后也随快照保留。 */
  jinnangSeq: number;
  /** 权威端最近分配的火烧连营编号。 */
  fireWallSeq?: number;
  /** 反应窗的公告、应答和续结算载荷。逐席可见性由座位投影决定。 */
  pendingReaction: PendingReaction | null;
  pendingRoundSkillDraft: import("./round-skill-draft").PendingRoundSkillDraft | null;
  /** 由完整牌库派生，恢复时与牌序长度核对。 */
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
function clonePendingReaction(pr: PendingReaction | null): PendingReaction | null {
  return pr === null ? null : structuredClone(pr);
}

/** 逐字段登记读写。恢复引擎只接受完整权威快照，座位摘要由 SeatReplica 独立水合。 */
interface SnapshotField<K extends keyof GameSnapshot> {
  key: K;
  read: (e: GameEngine) => GameSnapshot[K];
  write: (e: GameEngine, s: GameSnapshot) => void;
}

/** 全部条目的联合(键类型恰好覆盖 GameSnapshot 的键,多键/错键在编译期炸出)。
 *  -? 剥掉映射继承的可选性:可选键(如 pendingExtraTurn)的条目本身不可缺席,
 *  只是 read 可返回 undefined(空态不产键)。 */
type SnapshotFieldEntry = { [K in keyof GameSnapshot]-?: SnapshotField<K> }[keyof GameSnapshot];

type DirectFields = Pick<
  GameSnapshot,
  | "gameId"
  | "phase"
  | "setupPhase"
  | "turnPhase"
  | "turnNumber"
  | "round"
  | "roundAnchor"
  | "pendingExtraTurn"
  | "activeIndex"
  | "isOver"
  | "winReason"
  | "currentDraftIndex"
  | "attackJinnangPlayed"
  | "peekBonusDrawn"
  | "marchBonus"
  | "cityDamageBonus"
  | "jinnangSeq"
  | "fireWallSeq"
>;
function scalar<K extends keyof DirectFields>(key: K) {
  return {
    key,
    read: (e: DirectFields) => e[key],
    write: (e: DirectFields, s: DirectFields) => {
      e[key] = s[key];
    },
  };
}

/** 开局时确定的只读参数。快照记录原值，恢复前核对，不回写引擎。 */
const OPENING_CONFIG_FIELDS = ["targetNetWorth", "startingCash"] as const;

/** 序列化单点清单(唯一):条目序 = 快照键序(serialize 产出序)。各条目 write 相互独立、
 *  均不读骰不互读,restore 按序循环应用即正确(无跨键次序依赖)。 */
export const SNAPSHOT_FIELDS: readonly SnapshotFieldEntry[] = [
  {
    key: "pendingSkillSwap",
    read: (e) =>
      e.pendingSkillSwap === null ? null : { candidates: [...e.pendingSkillSwap.candidates] },
    write: (e, s) => {
      e.pendingSkillSwap =
        s.pendingSkillSwap === null ? null : { candidates: [...s.pendingSkillSwap.candidates] };
    },
  },
  // 对局 id(ADR-0014):联机各端与恢复进程保持同一 id,对局日志落盘/导出据此命名
  scalar("gameId"),
  scalar("phase"),
  scalar("setupPhase"),
  scalar("turnPhase"),
  scalar("turnNumber"),
  scalar("round"),
  // 轮次锚点需跨进程恢复,否则恢复后 round 计数会漂移
  scalar("roundAnchor"),
  {
    key: "trend",
    read: (e) => structuredClone(e.trend),
    write: (e, s) => {
      e.trend = structuredClone(s.trend);
    },
  },
  {
    key: "trendContest",
    read: (e) => structuredClone(e.trendContest),
    write: (e, s) => {
      e.trendContest = structuredClone(s.trendContest);
    },
  },
  {
    key: "contestPrizes",
    read: (e) => structuredClone(e.contestPrizes),
    write: (e, s) => {
      e.contestPrizes = structuredClone(s.contestPrizes);
    },
  },
  {
    key: "contestPrize",
    read: (e) => structuredClone(e.contestPrize),
    write: (e, s) => {
      e.contestPrize = structuredClone(s.contestPrize);
    },
  },
  scalar("pendingExtraTurn"),
  scalar("activeIndex"),
  ...OPENING_CONFIG_FIELDS.map((key) => ({
    key,
    read: (e: GameEngine) => e[key],
    write: () => {},
  })),
  scalar("isOver"),
  {
    // winner:快照存 id,恢复时从座位表反查玩家
    key: "winner",
    read: (e) => (e.winner ? e.winner.id : null),
    write: (e, s) => {
      const wid = s.winner;
      e.winner = wid ? (e.players.find((p) => p.id === wid) ?? null) : null;
    },
  },
  scalar("winReason"),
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
  scalar("currentDraftIndex"),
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
    // 锦囊牌库(#122):牌序随快照走(恢复后抽牌可续)
    key: "jinnangDeck",
    read: (e) => [...e.jinnangDeck],
    write: (e, s) => {
      e.jinnangDeck = [...s.jinnangDeck];
    },
  },
  scalar("attackJinnangPlayed"),
  scalar("peekBonusDrawn"),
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
      if (pending.asCardId !== undefined) {
        const available = availableStratagem(s.trend, s.activeIndex);
        if (available === null || pending.asCardId !== available)
          throw new Error("恢复锦囊目标段时本席没有对应的妙计机会");
      }
      e.pendingJinnang = { ...pending };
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
  scalar("marchBonus"),
  scalar("cityDamageBonus"),
  scalar("jinnangSeq"),
  scalar("fireWallSeq"),
  {
    key: "pendingRoundSkillDraft",
    read: (e) => structuredClone(e.pendingRoundSkillDraft),
    write: (e, s) => {
      e.pendingRoundSkillDraft = structuredClone(s.pendingRoundSkillDraft);
    },
  },
  {
    // 响应窗的公告、应答与续结算载荷一并入档，恢复后继续原窗口。
    key: "pendingReaction",
    read: (e) => clonePendingReaction(e.pendingReaction),
    write: (e, s) => {
      e.pendingReaction = clonePendingReaction(s.pendingReaction);
    },
  },
  {
    key: "jinnangDeckCount",
    read: (e) => e.jinnangDeckCount,
    write: () => {},
  },
  {
    key: "jinnangDiscard",
    read: (e) => [...e.jinnangDiscard],
    write: (e, s) => {
      e.jinnangDiscard = [...s.jinnangDiscard];
    },
  },
  {
    // 权威恢复保留牌堆顺序及每件珍宝的实例编号。
    key: "treasureDeck",
    read: (e) => e.treasureDeck.map(treasureRecordOf),
    write: (e, s) => {
      e.treasureDeck = s.treasureDeck.map(treasureRecordOf);
    },
  },
  {
    key: "treasureVisitor",
    read: (e) => copyTreasureVisit(e.treasureVisitor),
    write: (e, s) => {
      e.treasureVisitor = copyTreasureVisit(s.treasureVisitor);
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
            treasure: treasureRecordOf(e.escrowTreasure.treasure),
            mode: e.escrowTreasure.mode,
            buyerIdx: e.escrowTreasure.buyerIdx,
            sellerIdx: e.escrowTreasure.sellerIdx,
            price: e.escrowTreasure.price,
          }
        : null,
    write: (e, s) => {
      const esc = s.escrowTreasure;
      e.escrowTreasure = esc
        ? {
            treasure: treasureRecordOf(esc.treasure),
            mode: esc.mode,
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
    key: "skillPoolIds",
    read: (e) => [...e.skillPoolIds],
    write: (e, s) => {
      e.skillPoolIds = s.skillPoolIds.map((id) => skillById(id).id);
    },
  },
  {
    key: "players",
    read: (e) =>
      e.players.map((p) => ({
        ...publicPlayerRecordOf(p),
        learnedSkillIds: [...p.learnedSkillIds],
        jinnangHand: [...p.jinnangHand],
        jinnangHandCount: p.jinnangHandCount,
      })),
    write: (e, s) => {
      // 玩家状态(覆盖构造时设的初值)
      s.players.forEach((ps, i) => {
        const p = e.players[i];
        p.guohao = ps.guohao;
        p.isBot = ps.isBot;
        p.cash = ps.cash;
        p.isBankrupt = ps.isBankrupt;
        p.position = ps.position;
        p.capitalIndex = ps.capitalIndex;
        if (typeof ps.skipNextDraw !== "boolean")
          throw new Error(`快照座位 ${i} 的 skipNextDraw 缺失或无效`);
        p.skipNextDraw = ps.skipNextDraw;
        p.heldSkills = ps.heldSkills.map((skill) => ({ ...skill }));
        p.learnedSkillIds = [...ps.learnedSkillIds];
        p.jinnangHand = [...ps.jinnangHand];
        p.treasures = ps.treasures.map(treasureRecordOf);
        // 持有上限从对应城池定义读取。
        p.properties = ps.properties.map((h) => {
          const def = e.catalog.get(h.propertyId);
          if (def === null) throw new Error(`恢复快照:未知城池 ${h.propertyId}`);
          return { ...holdingRecordOf(h), group: def.group, maxLevel: def.maxLevel };
        });
      });
    },
  },
  {
    key: "lastExploration",
    read: (e) => structuredClone(e.lastExploration),
    write: (e, s) => {
      e.lastExploration = structuredClone(s.lastExploration);
    },
  },
  {
    key: "lastRoll",
    read: (e) => e.presentation.lastRoll,
    write: (e, s) => {
      e.applyPresentationRoll(s.lastRoll);
    },
  },
  {
    // lastMove 全量坐标:恢复回灌(它是行军事件产出契约的输入,见接口处注)。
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

/** 开局配置可能随地图更新。原存档仍能在匹配的配置下恢复。 */
export class SnapshotConfigMismatch extends Error {}

/** 按快照字段清单恢复引擎，各字段独立写入。 */
export function restoreGameSnapshot(e: GameEngine, s: GameSnapshot): void {
  for (const field of OPENING_CONFIG_FIELDS) {
    if (s[field] !== e[field])
      throw new SnapshotConfigMismatch(
        `快照 ${field} 与开局配置不符（存档 ${s[field]}，当前 ${e[field]}）`,
      );
  }
  if (s.jinnangDeckCount !== s.jinnangDeck.length) throw new Error("快照锦囊牌库张数与牌列不符");
  s.players.forEach(({ jinnangHand, jinnangHandCount }, seat) => {
    if (jinnangHandCount !== jinnangHand.length)
      throw new Error(`快照座位 ${seat} 的锦囊手牌张数与牌列不符`);
  });
  validateTrendSnapshot(s, e.catalog);
  validateContestSnapshot(s);
  validateContestPrizeSnapshot(s);
  if (s.turnPhase === "AwaitingTreasureOwner" || s.treasureVisitor !== null) {
    const { propertyId } = requireTreasureVisit(s.treasureVisitor, s.players.length);
    tradeCityOf(e, propertyId);
  }
  const escrow = s.escrowTreasure;
  if (escrow !== null && !isTreasureSaleMode(escrow.mode))
    throw new Error("快照托管珍宝的交易方式缺失或无效");
  if (!Number.isFinite(s.marchBonus)) throw new Error("快照 marchBonus 缺失或无效");
  if (typeof s.peekBonusDrawn !== "boolean") throw new Error("快照 peekBonusDrawn 缺失或无效");
  if (!Number.isSafeInteger(s.cityDamageBonus) || s.cityDamageBonus < 0)
    throw new Error("快照 cityDamageBonus 缺失或无效");
  if (
    !Number.isSafeInteger(s.attackJinnangPlayed) ||
    s.attackJinnangPlayed < 0 ||
    s.attackJinnangPlayed > JINNANG_ATTACK_LIMIT_PER_TURN
  )
    throw new Error("快照 attackJinnangPlayed 缺失或无效");
  if (s.matchStatistics === undefined || s.matchStatistics.seats.length !== s.players.length)
    throw new Error("快照缺少逐席对局统计");
  for (const f of SNAPSHOT_FIELDS) f.write(e, s);
}
