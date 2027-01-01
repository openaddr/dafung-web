// 事件流词汇表与产出通道(#375,ADR-0020):引擎每次状态转移产出类型化 GameEvent
// (行动者座位 / 对象 / 原因),随快照 `events` 字段输出。**批语义**:批界 = 编排入口
// (submitCommand / botAct / 开局驱动,经 beginGameEventBatch 开批)——引擎缓冲持当前
// 批,快照非破坏性透出(同一转移的多次快照看到同一批,批语义幂等),新转移开批即弃
// 旧批:数组按转移产出,非全史。恢复随批走(写入侧回灌)。
// 本模块只管「词汇 + 产出」:折叠/动效等消费归后续工单。纯数据、序列化友好
// (架构红线 1/5):事件无函数、无循环引用、无 DOM 引用；联机按 ADR-0016 投影询问身份等私有载荷。
//
// 产出两口:
//  1. 时机映射(MOMENT_EVENT_FACTORIES):时机总线 dispatchMoment 是引擎的「转移宣告
//     总线」——回合相位/掷骰/驻跸/购地/升级/得宝/售宝/破产/出牌宣布在派发点同步
//     产出事件。词汇表未登记的时机(BeforeMarch/PassedPlayer 等前置钩子与高频途经点)
//     不产出;新增事件种类优先在此表加一行(加时机三步的最后一步顺带落地)。
//  2. 显式产出(emitGameEvent):行军落格、响应窗开合、玩家技能、抽锦囊、
//     清算交割等由各领域在结算点直接产出事件。reason 记录对应的结算来源。
import type { GameEngine, GameCommand, VictoryReason } from "./authority";
import type { BankruptcyAsset } from "./bankruptcy";
import type { ContestPrizeReceipt } from "./contest-prize";
import type { PublicTrend, TrendName } from "./world-trend";
import { trendMarchBonus } from "./trend-march";
import type { TrendContest } from "./trend-contest";
import { nextTrendContest } from "./contest-scoring";
import { recordBroadcast } from "./broadcast-record";
import type { JinnangTargetChange } from "./jinnang-execution";
import type { ExchangeDiscard } from "./jinnang-exchange";
import type { SiegeJinnang } from "./borrow-arrows";
import type { LandOutcomeSnapshot, PendingLand } from "./movement-flow";
import type { TreasureSaleMode, TreasureVisit } from "./treasure-trade";
import type { GameMoment, MomentCtx } from "./timing";
import type { FireWallRange, ReactionCardSpend, ReactionView } from "./reaction-window";
import type { PindianRoll } from "./pindian";
import type { MovePath } from "./board";
import type { CitySuccession } from "./city-conquest";
import type {
  CityDamageEntry,
  CityDamageImpact,
  CityDamageOrigin,
  CityRewardReceipt,
} from "./city-damage";
import type { CityBurning, CityShield } from "./model";
import { findHolding } from "./player";
import { recordMatchEvent, type MatchStatistics } from "./match-statistics";
import {
  holdingRecordOf,
  treasureRecordOf,
  type HoldingRecord,
  type TreasureRecord,
} from "./player-record";

/** 命令 → 中文动词(cmd 行战报 brief 用;机读 detail 为完整命令 JSON)。原属引擎壳,
 *  #1377 随壳行数锁(#325 只减不增)迁入战报词汇域;消费=authority.submitCommand
 *  命令行落账,权威单点不变。 */
export const CMD_BRIEF: Record<GameCommand["type"], string> = {
  resolveSkillSwap: "随机应变",
  rollAndMove: "行军",
  buyProperty: "购地",
  upgradeProperty: "城防升级",
  endDecision: "放弃",
  resolveTreasureOwner: "珍宝交易",
  declareBankruptcy: "认破产",
  confirmBankruptcySettle: "出售并清偿",
  useJinnang: "用锦囊",
  useSkill: "出技",
  chooseRoundSkill: "确认轮首技能",
  chooseContestPrize: "确认竞赛奖励",
  respondReaction: "响应窗应答",
};

// ── 事件公共首部 ──
/** 每条事件都携带:行动者座位(谁做的;null=系统/国库等无主行为)+ 发生时刻
 *  (轮/回,engine.round / engine.turnNumber 摸照,供折叠器锚定时序)。 */
export interface GameEventBase {
  /** 行动者座位。 */
  seat: number | null;
  /** 事件发生时的轮次。 */
  round: number;
  /** 事件发生时的回次。 */
  turn: number;
}

// ── 事件体(kind 判别 + 领域字段;不含首部,盖章时统一补)──
/** 对局开始(finishSetup 进入 Playing,subject=首动者)。 */
export interface GameStartedBody {
  kind: "gameStarted";
  jinnangDeckCount: number;
  openingAssets: {
    jinnangHandCount: number;
    jinnangHand?: string[];
    treasures: TreasureRecord[];
  }[];
}
/** 开局收尾(最后一位选都落子、finishSetup 前,subject=最后落子者)。 */
export interface SetupCompletedBody {
  kind: "setupCompleted";
}
/** 回合结束(endTurn 入口,subject=将收尾者)。 */
export interface TurnEndedBody {
  kind: "turnEnded";
}
/** 回合开始(新 activeIndex 确定后,subject=新活跃玩家)。 */
export interface TurnStartedBody {
  kind: "turnStarted";
}
/** 一轮结束(回到轮次锚点,subject=锚点座位)。 */
export interface RoundEndedBody {
  kind: "roundEnded";
}
/** 一轮开始(round +1 后,subject=锚点座位)。 */
export interface RoundStartedBody {
  kind: "roundStarted";
  activeIndex: number;
}
/** 终局(胜负判定确定;subject=胜者,reason=判定依据)。异常终局(#642,winReason=
 *  "aborted")同 kind 走本词汇:无胜者(winner=null),subject=派发主体(activeIndex)
 *  而非胜者,消费方以 reason="aborted" 判别(见 event-fold / fx 提取器的显式分支)。 */
export interface GameOverBody {
  kind: "gameOver";
  reason: VictoryReason;
  statistics: MatchStatistics | null;
}
/** 原骰与含锦囊、技能、大势加成的计划总步数。提前止步不改计划。 */
export interface DiceRolledBody {
  kind: "diceRolled";
  die: number;
  totalSteps: number;
  /** 掷骰当时生效的行军大势。回都后同批可能已经换轮。 */
  trendBonus?: number;
}
/** 行军落格(落位/拦停止步;驻跸走 capitalHalt)。path=本次行军的
 *  MovePath 摘要(#385:纯数据序列化友好,随事件走——fx 按事件内路径播动画,合并
 *  批多段行军各播各段,不再依赖引擎 lastMove 单槽)。 */
export interface MarchArrivedBody {
  kind: "marchArrived";
  tileIndex: number;
  path: MovePath;
  /** 在暂驻城拦停时亮牌、扣牌，手牌位置仅交付出牌席。 */
  interceptedBy?: ReactionCardSpend;
}
/** 权威在城池落格结算后宣告相位及决策载荷。 */
export interface LandingResolvedBody {
  kind: "landingResolved";
  turnPhase: "AwaitingDecision" | "AwaitingTreasureOwner";
  pendingLand: PendingLand | null;
  treasureVisitor: TreasureVisit | null;
  outcome: LandOutcomeSnapshot & { ownerSeat: number | null };
}
/** 都城驻跸(经过己都城必停;补给金额随后以 cashChanged reason="supply" 跟进)。
 *  path=截断到都城的行军路径(#385 同 marchArrived 口径)。 */
export interface CapitalHaltBody {
  kind: "capitalHalt";
  tileIndex: number;
  path: MovePath;
}
/** 选都建城(开局三段式落子:建都即获城 Lv.1,扣城价)。 */
export interface CapitalSelectedBody {
  kind: "capitalSelected";
  /** 本席已公开的候选顺序。合批时拍尾的候选可能已经属于另一席。 */
  offeredCapitals: number[];
  tileIndex: number;
  propertyId: string;
  cost: number;
  holding: HoldingRecord;
}
/** 购地(决策命令成交;price=购入价)。 */
export interface PropertyBoughtBody {
  kind: "propertyBought";
  propertyId: string;
  price: number;
  holding: HoldingRecord;
}
/** 城池升级(城防升级/公道买卖成交两路;newLevel=变更后等级)。 */
export interface PropertyUpgradedBody {
  kind: "propertyUpgraded";
  previous: import("./economy").BeforeUpgrade;
  propertyId: string;
  newLevel: number;
  holding: HoldingRecord;
}
/** 实扣护盾与防御值和结算后的持有状态。seat 为受击城主。 */
export interface PropertyDamagedBody {
  kind: "propertyDamaged";
  /** 实际来源，包括己城误伤和已出局的施火者。无来源的伤害为 null。 */
  sourceSeat: number | null;
  previousBurning: CityBurning | null;
  propertyId: string;
  previousLevel: number;
  previousDefense: number;
  level: number;
  defense: number;
  shield: CityShield | null;
  shieldLoss: number;
  /** 本击各级实扣的合计，击穿时可大于 previousDefense。余防直接读 defense。 */
  defenseLoss: number;
  /** 东风已至实际增加的伤害，已计入本笔盾防实扣。没有多扣时不发布。 */
  trendBonus?: number;
  /** 护盾吸收全部伤害或火攻命中零防都城时为 null，后者扣盾与扣防均为 0。 */
  impact: CityDamageImpact | null;
  origin: CityDamageOrigin;
  /** 同一张火烧连营的所有命中共用施放编号，包括只扣盾的城。 */
  fireWallSeq?: number;
  burning: CityBurning | null;
  damageRanking: readonly CityDamageEntry[];
}
/** seat 为当前城主，defense 为结算后的防御值，delta 为实际恢复量。 */
export interface PropertyDefenseRestoredBody {
  kind: "propertyDefenseRestored";
  level: number;
  shieldPoints: number;
  burning: CityBurning | null;
  propertyId: string;
  defense: number;
  delta: number;
  /** 城主回到零防都城时同步清空伤害榜。 */
  damageRanking?: readonly CityDamageEntry[];
}
/** 一张火烧连营实际造成的最重城损。首处攻陷发生时即落定，其他结果等余城结清。 */
export interface FireWallImpactBody {
  kind: "fireWallImpact";
  castSeq: number;
  propertyId: string;
  impact: CityDamageImpact;
}
/** 燃烧计时独立变化，seat 为当前城主。净化时保留实际清除的燃烧记录。 */
export type PropertyBurningChangedBody = {
  kind: "propertyBurningChanged";
  propertyId: string;
} & ({ burning: CityBurning } | { burning: null; cleared: CityBurning });
/** seat 为城主，amount 是本次增减的点数，shield 列出变更后的各批余盾。承伤随城损事件。 */
export type PropertyShieldChangedBody = {
  kind: "propertyShieldChanged";
  propertyId: string;
  amount: number;
} & (
  | { reason: "granted"; shield: CityShield }
  | { reason: "expired"; shield: CityShield | null }
  | { reason: "ownershipChanged"; shield: null }
);
/** 临阵磨枪的回合加成，seat 为当前行动者。 */
export interface CityDamageBonusChangedBody {
  kind: "cityDamageBonusChanged";
  bonus: number;
}
/** 燃烧到期的实际扣防与扣盾。marks 为本次消耗前的火焰标记数。 */
export interface PropertyBurningTickedBody {
  kind: "propertyBurningTicked";
  propertyId: string;
  marks: number;
  actualDamage: number;
  shieldLoss: number;
}
/** ADR-0013 自动执行默认行为的事件，原因是银两不足或城已满级。 */
export interface PropertyRejectedBody {
  kind: "propertyRejected";
  propertyId: string;
  reason: "insufficient-cash" | "maxed";
}
/** 金钱变更(被动经济结算点;delta 带符号,reason=领域词 slug,counterpartSeat=
 *  玩家间转移的对手座)。主动支出(购地/交涉付款)不产本事件——金额已在
 *  propertyBought/treasureTraded 等领域事件内。 */
export interface CashChangedBody {
  kind: "cashChanged";
  delta: number;
  reason: string;
  /** 都城补给与逐城守城收益各笔入账后、派发得银时机前的余额。 */
  cashAfter?: number;
  counterpartSeat?: number;
  cityReward?: CityRewardReceipt;
  /** 都城攻陷实扣的城池、去向与派发失银时机前的余额。 */
  cityCashLoss?: { propertyId: string; toTreasury: boolean; cashAfter: number };
  /** 轮末守城收益所属的城池，接收者随 seat。 */
  cityIncomePropertyId?: string;
  /** 编定这笔收益时的等级，历史明细不能取后来升降级后的城况。 */
  cityIncomeLevel?: number;
  /** 本轮最后一笔非零守城收益，跨批时也能确定归账拍。 */
  lastCityIncome?: boolean;
}
/** 公开探宝结算。获得珍宝仍由 treasureGained 落账。 */
export interface TreasureExploredBody {
  kind: "treasureExplored";
  tileIndex: number;
  /** 探宝者在本次结算后的持有件数，含本次获得的珍宝。 */
  treasureCount: number;
  outcome:
    | { kind: "empty" }
    | { kind: "gained" | "missed"; treasure: TreasureRecord; die: number; bonus?: number };
}
/** 得宝。竞赛奖励与其他获得方式均为每件一条。 */
export interface TreasureGainedBody {
  kind: "treasureGained";
  treasureId: string;
  treasure: TreasureRecord;
}
/** 售宝(交涉成交卖家视角/破产变卖;amount=售价)。 */
export interface TreasureSoldBody {
  kind: "treasureSold";
  treasureId: string;
  amount: number;
}
/** 城主确认不交易。没有选宝或报价信息。 */
export interface TreasureTradeSkippedBody {
  kind: "treasureTradeSkipped";
  propertyId: string;
}
/** 挂债后卖家的一件公开持有珍宝已离手。 */
export interface TreasureReservedBody {
  kind: "treasureReserved";
  treasureId: string;
}
/** 买家认破产后，原托管珍宝归入牌堆。 */
export interface TreasureReturnedToDeckBody {
  kind: "treasureReturnedToDeck";
  mode: TreasureSaleMode;
  treasure: TreasureRecord;
}
/** 珍宝交割(escrow 托管完成:买家付清、珍宝交货——交易的最终事实)。 */
export interface TreasureTradedBody {
  kind: "treasureTraded";
  /** 城主获受理的报价方式。满级公道买卖没有升级回执。 */
  mode: TreasureSaleMode;
  buyerSeat: number;
  sellerSeat: number;
  treasureId: string;
  price: number;
  /** 交割时卖家已入账的余额，后续同批收支另计。 */
  sellerCashAfter: number;
  /** 延后交割时，珍宝已随挂债一拍从卖家名下移出。 */
  fromReserve: boolean;
}
/** 窃宝(#385 缺口 5,窃玉偷香):seat=窃方,victimSeat=失主;treasureName 随事件走
 *  (牌堆实例 id 带流水号后缀,名字不属可查表静态目录——成品字段比字符串手术干净)。 */
export interface TreasureStolenBody {
  kind: "treasureStolen";
  victimSeat: number;
  treasureId: string;
  treasureName: string;
}
/** 破产批量自救(每件资产成交尾;asset=变卖物,amount=所得)。 */
export interface AssetLiquidatedBody {
  kind: "assetLiquidated";
  asset: BankruptcyAsset;
  amount: number;
}
/** 批量清偿完成：实际清偿额与交割、现金技能结算后的余额。seat 为债务人，银行债的 creditor 为 null。 */
export interface BankruptcySettledBody {
  kind: "bankruptcySettled";
  amountPaid: number;
  cashAfter: number;
  creditor: { seat: number; cashAfter: number } | null;
}
/** 破产扫账后债务人的现金和珍宝清空。债主收到实际余额与转入的珍宝清单。 */
export interface BankruptcySweptBody {
  kind: "bankruptcySwept";
  creditor: { seat: number; cashAfter: number; treasures: TreasureRecord[] } | null;
}
/** 城池易主，seat 为原城主；toSeat 为接手者，null 表示回无主。 */
export type AssetTransferredBody = {
  kind: "assetTransferred";
  propertyId: string;
  toSeat: number | null;
  holding: HoldingRecord | null;
} & ({ conquest?: never } | { conquest: CityDamageOrigin; succession: CitySuccession });
/** 玩家习得一项技能，可在同次结算中换下一项旧技。 */
export interface SkillGainedBody {
  kind: "skillGained";
  skillId: string;
  replacedSkillId: string | null;
}
/** 玩家破产出局(善后完成:持技已清空、资产已转债主;creditorSeat=债主座位,
 *  null=无债主归银行/销毁——#384 随派发点 finalizeBankruptcy 传参接线)。 */
export interface PlayerBankruptBody {
  kind: "playerBankrupt";
  creditorSeat: number | null;
  /** 破产前实际扫走的余银，含零。仅作退场回执，余额已由 bankruptcySwept 交接。 */
  sweptCash: number;
  /** 实际移交或销毁的持有珍宝件数。未成交的托管珍宝单独退堆。 */
  treasureCount: number;
  discardedCardIds: string[];
}
/** 被动技击发(#384):时机技能经 scope/冷却/条件过滤后效果落账成功的瞬间;
 *  seat=技属主,技参数(步数/金额等)由技表 skills.ts 按 skillId 现查,不入事件。 */
export interface SkillFiredBody {
  kind: "skillFired";
  skillId: string;
  moment: GameMoment;
  /** 渔翁得利按此付款席分别计次。 */
  payerSeat?: number;
  propertyId?: string;
  /** 草船借箭公开攻城方式、原牌和弃牌位置，只有收牌席得到入手位置。 */
  borrowed?: SiegeJinnang;
  handIndex?: number;
}

export type SkillActivatedBody = {
  kind: "skillActivated";
  skillId: string;
} & (
  | { skillKind: "fireBlast"; targetPropertyId: string; targetTileIndex: number }
  | ({ skillKind: "exchange" } & ExchangeDiscard)
);
export const BONUS_DRAW_NAME = {
  "trend-rest": "休养生息",
  "trend-trade": "百业兴旺",
  "trend-pursuit": "文和乱武",
  purify: "净化",
  peek: "军情密探",
} as const satisfies Record<string, TrendName | "净化" | "军情密探">;

/** 摸牌、领奖、补牌或制衡时实际入手的锦囊。座位、来源和张数公开，牌面只交给该座位。起手另随开局交付。 */
export interface JinnangDrawnBody {
  kind: "jinnangDrawn";
  origin: "turn" | "exchange" | "contest-prize" | keyof typeof BONUS_DRAW_NAME;
  count: number;
  cardIds?: string[];
}
/** 弃牌堆洗回牌库:抽牌遇牌库空且弃牌非空,弃牌堆骰序洗成新牌库(正式机制,非防御
 *  逻辑)。count=洗回张数(=洗回前弃堆全量);洗后牌序是暗信息,严禁携带牌 id
 *  (ADR-0016)。牌库与弃堆双空不产本事件。 */
export interface JinnangReshuffledBody {
  kind: "jinnangReshuffled";
  count: number;
}
/** 牌库与弃牌堆都空，本次未摸到任何锦囊。摸到部分时只交付实得张数。 */
export interface JinnangExhaustedBody {
  kind: "jinnangExhausted";
}
/** 实际回合开始时消费兵粮寸断，seat 为跳过摸牌者。 */
export interface TurnDrawSkippedBody {
  kind: "turnDrawSkipped";
}
/** 选择或作罢锦囊、主动技的目标段只交付给出牌席。 */
export type JinnangTargetStepChangedBody = JinnangTargetChange & {
  kind: "jinnangTargetStepChanged";
};
/** 出牌扣账后、识破窗打开前宣布受影响的座位，座位去重。 */
export interface JinnangAnnouncedBody {
  kind: "jinnangAnnounced";
  cardId: string;
  /** 使用锦囊妙计时弃入牌堆的原牌，普通出牌省略。 */
  originalCardId?: string;
  /** 仅出牌席收到其离手前的手牌位置。反应牌随应答扣账。 */
  handIndex?: number;
  /** 反应牌的实际消耗已随收窗应答交付。 */
  reaction?: true;
  targetSeats: number[];
  /** 城目标锦囊公布目标城格，空数组表示本次没有受影响的城格。 */
  targetTiles?: number[];
  /** 火源独立于受击清单，火源无主或全免伤时仍有值。 */
  fireWall?: FireWallRange;
}
/** 回合开始或出牌结算完成后的权威相位。 */
export interface JinnangPhaseResumedBody {
  kind: "jinnangPhaseResumed";
  turnPhase: "AwaitingJinnang" | "Roll";
}
/** 权威窗号、时长和影响范围随开窗公告一起下行；询问身份按席位投影。 */
export interface ReactionOpenedBody {
  kind: "reactionOpened";
  seq: number;
  view: ReactionView;
}
/** 权威与应答席记录实际提交。其他席只收匿名收窗事件，空清单表示无人出牌。 */
export type ReactionAnsweredBody =
  | {
      kind: "reactionAnswered";
      use: boolean;
      cardId?: string;
      handIndex?: number;
      /** 仅交付应答席。拦检收窗不扣牌，实际出牌见 marchArrived。 */
      targetTileIndex?: number;
      spentCards?: ReactionCardSpend[];
    }
  | { kind: "reactionAnswered"; spentCards: ReactionCardSpend[] };
/** 公开各席点数，平局 winnerSeat=null。竞赛拼点标明活动，整局决胜时 contest=null。 */
export interface DuelResolvedBody {
  kind: "duelResolved";
  contest: TrendContest["name"] | null;
  sides: PindianRoll[];
  winnerSeat: number | null;
}
/** 识破生效后宣布被拆的锦囊、判词及指示线目标。seat 是生效识破者。 */
export interface JinnangVoidedBody {
  kind: "jinnangVoided";
  cardId: string;
  result:
    | { kind: "whole"; userSeat: number; verdict: "voided" | "failed" }
    | { kind: "counter"; userSeat: number };
}
/** 反识破使根锦囊恢复，随实际执行发出。seat=原锦囊使用者。 */
export interface JinnangRestoredBody {
  kind: "jinnangRestored";
  cardId: string;
}
/** 兵粮寸断生效，seat 为出牌者，targetSeat 为下次实际回合跳过摸牌者。 */
export interface JinnangInflictedBody {
  kind: "jinnangInflicted";
  cardId: string;
  targetSeat: number;
}
/** 过河拆桥生效。弃牌公开，原牌位只交付目标本人。反识破后目标空手时无牌可弃。 */
export interface DismantleResolvedBody {
  kind: "dismantleResolved";
  targetSeat: number;
  discardedCardId: string | null;
  handIndex?: number;
}
/** 窥探生效(#575,军情密探即时窥探):引擎真生效时点(executeJinnang peek 分支)
 *  产出,被识破不产出(窥探从未发生)。seat=窥方(viewer),targetSeat=被窥者;
 *  cardId=被窥所因的锦囊 id(#1067:UI 题名按目录回查,不硬编码牌名;redact 透传);
 *  hand=被窥者锦囊手牌快照——阅览权随事件走:viewer 凭本事件看一次(redactEvents
 *  逐座位裁 hand,非 viewer 恒空,ADR-0016),窥探零客户端状态、关闭即逝。 */
export interface PeekAppliedBody {
  kind: "peekApplied";
  viewerSeat: number;
  targetSeat: number;
  cardId: string;
  hand: string[];
}

/** 事件体联合(产出 API 的入参形状)。 */
export type GameEventBody =
  | GameStartedBody
  | SetupCompletedBody
  | TurnEndedBody
  | TurnStartedBody
  | RoundEndedBody
  /** 休养生息均分不足一张。只有可领席，没有入手或弃牌。 */
  | { kind: "trendRestUnpaid"; seats: readonly number[] }
  /** 仅文和乱武实际交接时带出手前的追击目标。null 表示首攻。 */
  | { kind: "trendChanged"; trend: PublicTrend | null; pursuitFrom?: number | null }
  | { kind: "trendContestChanged"; contest: TrendContest | null }
  | { kind: "contestPrizeGranted"; prize: ContestPrizeReceipt }
  | { kind: "roundSkillDraftOpened" }
  | RoundStartedBody
  | GameOverBody
  | DiceRolledBody
  | MarchArrivedBody
  | LandingResolvedBody
  | CapitalHaltBody
  | CapitalSelectedBody
  | PropertyBoughtBody
  | PropertyUpgradedBody
  | PropertyDamagedBody
  | PropertyDefenseRestoredBody
  | FireWallImpactBody
  | PropertyBurningChangedBody
  | PropertyShieldChangedBody
  | CityDamageBonusChangedBody
  | PropertyBurningTickedBody
  | PropertyRejectedBody
  | CashChangedBody
  | TreasureExploredBody
  | TreasureGainedBody
  | TreasureSoldBody
  | TreasureTradeSkippedBody
  | TreasureReservedBody
  | TreasureReturnedToDeckBody
  | TreasureTradedBody
  | TreasureStolenBody
  | AssetLiquidatedBody
  | BankruptcySettledBody
  | BankruptcySweptBody
  | AssetTransferredBody
  | SkillGainedBody
  | PlayerBankruptBody
  | SkillFiredBody
  | SkillActivatedBody
  | JinnangDrawnBody
  | JinnangReshuffledBody
  | JinnangExhaustedBody
  | TurnDrawSkippedBody
  | JinnangTargetStepChangedBody
  | JinnangAnnouncedBody
  | { kind: "skillSwapOpened" }
  | JinnangPhaseResumedBody
  | ReactionOpenedBody
  | ReactionAnsweredBody
  | DuelResolvedBody
  | JinnangVoidedBody
  | JinnangRestoredBody
  | JinnangInflictedBody
  | DismantleResolvedBody
  | PeekAppliedBody;

/** 事件 = 事件体 + 公共首部(快照 `events` 字段与将来联机流式下发的线上形状)。 */
export type GameEvent = GameEventBody & GameEventBase;

export type LastExploration = Extract<GameEvent, { kind: "treasureExplored" }> | null;

/** 公开到账回执与本场榜单同时保留，下一场揭晓时随榜单清除。 */
export function nextContestPrize(
  previous: ContestPrizeReceipt | null,
  event: GameEvent,
): ContestPrizeReceipt | null {
  if (event.kind === "trendContestChanged") return null;
  return event.kind === "contestPrizeGranted" ? event.prize : previous;
}

/** 权威与各席只在下一次公开行动时收起探宝回执。私有选牌和批次切换均不影响。 */
export function nextExploration(previous: LastExploration, event: GameEvent): LastExploration {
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

/** 显式产出(#375 口 2):域模块结算点直呼;seat=行动者(事件语义上的主行动者,
 *  双向事件的对手座走专属字段)。时刻戳在此统一盖章。 */
export function emitGameEvent(g: GameEngine, seat: number | null, body: GameEventBody): void {
  const event: GameEvent = { ...body, seat, round: g.round, turn: g.turnNumber };
  g.lastExploration = nextExploration(g.lastExploration, event);
  g.contestPrize = nextContestPrize(g.contestPrize, event);
  recordMatchEvent(g, event);
  recordBroadcast(g, event);
  g.gameEvents.push(event);
  publishContest(g, nextTrendContest(g, event));
}

/** 记分、锁榜和结清共用同一处发布，只向座位交付公开榜单。 */
export function publishContest(g: GameEngine, contest: TrendContest | null): void {
  if (contest === g.trendContest) return;
  g.trendContest = contest;
  // 实际出牌已随宣布、收窗或拦停交付，公布成绩时不重发名录。
  const standings = contest?.name === "奇谋百出" ? { ...contest, scoredCards: [] } : contest;
  emitGameEvent(g, null, { kind: "trendContestChanged", contest: standings });
}

/** 开新批(编排入口调用:submitCommand / botAct / 开局驱动):弃当前批,从此刻起
 *  收集下一次转移的事件——「本批 = 本次编排转移的产出」,非全史的批界所在。
 *  快照只读透出当前批(非破坏性),恢复随批回灌(SNAPSHOT_FIELDS.events)。 */
export function beginGameEventBatch(g: GameEngine): void {
  g.gameEvents = [];
}

/** 时机字段必存校验:映射表条目声明的字段在派发点缺失 = 派发契约违反(数据 bug),
 *  当场炸出(零兜底:不产 undefined 字段的哑事件)。 */
function requireMomentField<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`事件产出:${label} 缺失(时机派发契约违反,数据 bug)`);
  return value;
}

/** 行军路径必存校验(#385):marchArrived/capitalHalt 的路径随事件走,产出点引擎
 *  lastMove 为空 = 状态机 bug,当场炸出(显式 emit 点与时机映射表共用)。 */
export function requireMovePath(g: GameEngine, label: string): MovePath {
  const path = g.lastMove;
  if (path == null) throw new Error(`事件产出:${label} 无行军路径(状态机 bug)`);
  return path;
}

/** 时机 → 事件体映射表:登记进词汇表的时机在派发点同步产出事件;引擎侧富化
 *  (查 catalog/持有)在此做。未登记时机(BeforeMarch/BeforeRoll/AfterMarch/
 *  PassedPlayer/MarchPassedCity/LandedOnProperty 等
 *  前置钩子与途经点)不产出事件。 */
type MomentEventFactory = (g: GameEngine, ctx: MomentCtx) => GameEventBody;

const MOMENT_EVENT_FACTORIES: Partial<Record<GameMoment, MomentEventFactory>> = {
  GameStart: (g) => ({
    kind: "gameStarted",
    jinnangDeckCount: g.jinnangDeckCount,
    openingAssets: g.players.map(({ jinnangHandCount, jinnangHand, treasures }) => ({
      jinnangHandCount,
      jinnangHand: [...jinnangHand],
      treasures: treasures.map(treasureRecordOf),
    })),
  }),
  SetupComplete: () => ({ kind: "setupCompleted" }),
  TurnEnd: () => ({ kind: "turnEnded" }),
  TurnStart: () => ({ kind: "turnStarted" }),
  RoundEnd: () => ({ kind: "roundEnded" }),
  RoundStart: (g) => ({ kind: "roundStarted", activeIndex: g.activeIndex }),
  GameOver: (g) => ({
    kind: "gameOver",
    reason: g.winReason,
    statistics: g.matchStatistics.finished,
  }),
  DieRolled: (g, ctx) => {
    const trendBonus = trendMarchBonus(g.trend);
    return {
      kind: "diceRolled",
      die: requireMomentField(ctx.die, "DieRolled.die"),
      totalSteps: requireMomentField(ctx.totalSteps, "DieRolled.totalSteps"),
      ...(trendBonus > 0 && { trendBonus }),
    };
  },
  CapitalHalt: (g, ctx) => ({
    kind: "capitalHalt",
    tileIndex: requireMomentField(ctx.tileIndex, "CapitalHalt.tileIndex"),
    path: requireMovePath(g, "CapitalHalt"), // #385:截断到都城的路径随事件走
  }),
  PropertyBought: (g, ctx) => {
    const propertyId = requireMomentField(ctx.propertyId, "PropertyBought.propertyId");
    const def = g.catalog.get(propertyId);
    if (def == null) throw new Error(`事件产出:城 ${propertyId} 不在 catalog(数据 bug)`);
    const holding = findHolding(g.players[ctx.subject], propertyId);
    if (holding === null) throw new Error(`事件产出:新购城池 ${propertyId} 无持有记录`);
    return {
      kind: "propertyBought",
      propertyId,
      price: def.purchasePrice,
      holding: holdingRecordOf(holding),
    };
  },
  PropertyUpgraded: (g, ctx) => {
    const propertyId = requireMomentField(ctx.propertyId, "PropertyUpgraded.propertyId");
    const holding = findHolding(g.players[ctx.subject], propertyId);
    if (holding == null) throw new Error(`事件产出:城 ${propertyId} 无归属持有(数据 bug)`);
    return {
      kind: "propertyUpgraded",
      previous: requireMomentField(ctx.beforeUpgrade, "PropertyUpgraded.beforeUpgrade"),
      propertyId,
      newLevel: holding.level,
      holding: holdingRecordOf(holding),
    };
  },
  TreasureGained: (g, ctx) => {
    const treasureId = requireMomentField(ctx.treasureId, "TreasureGained.treasureId");
    const treasure = g.players[ctx.subject].treasures.find(({ id }) => id === treasureId);
    if (treasure === undefined) throw new Error(`事件产出:新得珍宝 ${treasureId} 不在名下`);
    return { kind: "treasureGained", treasureId, treasure: treasureRecordOf(treasure) };
  },
  TreasureSold: (_g, ctx) => ({
    kind: "treasureSold",
    treasureId: requireMomentField(ctx.treasureId, "TreasureSold.treasureId"),
    amount: requireMomentField(ctx.amount, "TreasureSold.amount"),
  }),
  PlayerBankrupt: (_g, ctx) => ({
    kind: "playerBankrupt",
    creditorSeat: requireMomentField(ctx.creditorSeat, "PlayerBankrupt.creditorSeat"),
    sweptCash: requireMomentField(ctx.amount, "PlayerBankrupt.amount"),
    treasureCount: requireMomentField(ctx.treasureCount, "PlayerBankrupt.treasureCount"),
    discardedCardIds: requireMomentField(ctx.discardedCardIds, "PlayerBankrupt.discardedCardIds"),
  }),
  JinnangAnnounced: (_g, ctx) => ({
    kind: "jinnangAnnounced",
    cardId: requireMomentField(ctx.cardId, "JinnangAnnounced.cardId"),
    ...(ctx.originalCardId === undefined ? {} : { originalCardId: ctx.originalCardId }),
    ...(ctx.handIndex !== undefined ? { handIndex: ctx.handIndex } : {}),
    ...(ctx.reaction === true ? { reaction: true } : {}),
    targetSeats: [...requireMomentField(ctx.targetSeats, "JinnangAnnounced.targetSeats")],
    ...(ctx.targetTiles === undefined ? {} : { targetTiles: [...ctx.targetTiles] }),
    ...(ctx.fireWall === undefined ? {} : { fireWall: structuredClone(ctx.fireWall) }),
  }),
};

/** 时机派发同步产出(#375 口 1,authority.dispatchMoment 入口调用):命中映射表即
 *  以 ctx.subject 为行动者产出事件;未登记时机零产出(查表 miss 是设计内路径)。 */
export function noteMomentEvent(g: GameEngine, moment: GameMoment, ctx: MomentCtx): void {
  const factory = MOMENT_EVENT_FACTORIES[moment];
  if (factory) emitGameEvent(g, ctx.subject, factory(g, ctx));
}
