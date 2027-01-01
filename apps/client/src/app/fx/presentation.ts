// 单机和联机共用 event-extract.ts，从座位事件批提取表现事件。
// present() 按顺序播放，测试可用 createMemorySink() 记录 FxSink 调用。
// 以城格和定格槽位描述每个端点。城距改变时只在显示层重投影，不重新提取事件。
import type { BoardPos, MovePath } from "@dafung/core/engine/board";
import type { BoardAnchor } from "@app/components/board/board-viewport";
import type { PropertyChangeTrace } from "@dafung/core/engine/authority";
import { eventSeatPlayer } from "@dafung/core/engine/event-tiers";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import type { PindianRoll } from "@dafung/core/engine/pindian";
import type { TreasureRecord } from "@dafung/core/engine/player-record";
import type { SeatPlayer, SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { SoundEvent } from "./audio";
import type { CashLoss } from "./skill-income";
import type {
  DuelResolvedBody,
  GameEvent,
  PlayerBankruptBody,
  TreasureExploredBody,
} from "@dafung/core/engine/game-events";
import type { PawnSound, PublicCardsCue } from "./public-cards";
import { currentMarchBonuses, marchPlan, type MarchBonus } from "./march-bonuses";
import type {
  CardAim,
  CardLine,
  CityIncome,
  CityStrike,
  StrikeFrame,
  StrikeGroup,
  StrikeLoss,
  StrikeResult,
} from "./city-strike";
import { DUEL, type PlaybackSignal } from "./timings";

/** 一格一段。提取时定格实际经过的城与末格槽位，播放时只按显示城心投影。
 *  路迹始终连两座城的城心，棋子从上一落点（首段用出发槽）走到本段终点。 */
export interface MarchSegmentFrames {
  from: number;
  to: BoardAnchor;
  /** 固定地图上的步长（含起止槽位），屏幕重排不改变行军节奏。 */
  distance: number;
  /** 已打出急行令，只有当次行军真正起步的第一格带流光。 */
  marchOrder?: true;
}

export interface MarchRoll {
  seat: number;
  turn: number;
  die: number;
  totalSteps: number;
  /** 此次掷骰的公开加成来源。 */
  bonuses?: readonly MarchBonus[];
}

export interface MarchInspection extends MarchRoll {
  walked: number;
  tileIndex: number;
  /** 从原起点到本次拦检城实际走过的城格，不含起点。 */
  approach: readonly number[];
}

/** 摘要可恢复仍在等答的拦检。权威位置字段在行军结束时才结算。 */
export function marchInspectionOf(snapshot: Readonly<SeatSnapshot> | null): MarchInspection | null {
  const reaction = snapshot?.pendingReaction?.view;
  if (snapshot?.turnPhase !== "AwaitingReaction" || reaction?.kind !== "march") return null;
  const bonuses = currentMarchBonuses(snapshot);
  return {
    seat: reaction.userSeat,
    turn: snapshot.turnNumber,
    ...marchPlan(reaction, bonuses),
    walked: reaction.path.traversed.length,
    tileIndex: reaction.tileIndex,
    approach: reaction.path.traversed.slice(),
  };
}

type MarchActor = MarchRoll & {
  origin: number;
  guohao: string;
  colorIndex: number;
  walked: number;
};

export type MarchMoving = MarchActor & {
  stage: "moving";
  /** 续行保留上一次拦检之前的路迹，当前段仍由行军会话逐格揭开。 */
  approach: readonly number[];
  /** 只有在途读数跟随棋子的本次播放。暂停、静态对齐和恢复均不沿用。 */
  timeline?: MarchTimeline;
};

/** 实际落点与此前已离开的城格。公开回执不含手牌位置。 */
export interface MarchLanding {
  tileIndex: number;
  cityName: string;
  walked: number;
  passed: readonly number[];
  capitalHalt: boolean;
  interceptedBy?: { seat: number; guohao: string; cardId: string };
}

export type MarchArrival = MarchActor &
  MarchLanding & {
    stage: "arrived";
    lastRoad: [number, number];
    /** 拦停交枪或提前回都动旗时定下划销余步的起点，切页不重演。 */
    stopBeat?: { at: number; duration: number };
    /** 经过拦检后续走至此，保留落点直到下一次行军接手。 */
    resumed?: true;
    ownCapital: boolean;
    supply?: CapitalSupply;
    /** 已追平或主动查阅，保留轮廓，不再起旗。 */
    aligned?: boolean;
  };

/** 行军已结束且没有相关落地抉择时，读档只恢复棋盘留印。 */
export type MarchTrail = Pick<MarchArrival, "seat" | "origin" | "tileIndex" | "lastRoad"> & {
  stage: "restored";
};

export function lastMarchRoad(path: MovePath): [number, number] {
  const { traversed, from, landIndex } = path;
  const before = traversed.length === 1 ? from : traversed[traversed.length - 2];
  return [before, landIndex];
}

export type ArrivalContext = Pick<MarchArrival, "seat" | "turn" | "tileIndex">;

export function sameMarchArrival(a: ArrivalContext, b: ArrivalContext): boolean {
  return a.seat === b.seat && a.turn === b.turn && a.tileIndex === b.tileIndex;
}

export type MarchReadout =
  | MarchMoving
  | (MarchActor & MarchInspection & { stage: "inspection"; cityName: string })
  | MarchArrival;

export interface MarchTimeline {
  /** 只含本段已确认的城格、相对行军首帧的到格时间。续行从拦检城开始。 */
  stops: readonly { at: number; tileIndex: number }[];
}

export interface MarchCues {
  start(timeline: MarchTimeline): void;
  /** 合成时钟走过本段起点，暂驻城已实际离开。 */
  leave?(segmentIndex: number): void;
  arrive(segmentIndex: number): void;
}

/** 行军播出前棋子停留的格与槽位坐标。 */
export interface MarchStart {
  tileIndex: number;
  offset: BoardPos;
  /** 拦检余段与启程段沿用同一实际回合的行军读数。 */
  turn?: number;
}

/** 行军、席位栏和归账声音引用同一笔实收。 */
export interface CapitalSupply {
  seat: number;
  turn: number;
  amount: number;
  cashBefore: number;
}

/** 技名随来源席短留，只标出本技能的实收或增步。 */
export interface PassiveSkillCue {
  kind: "passiveSkill";
  seat: number;
  skillId: string;
  cash?: number;
  /** 独立技能款的公开行号，避免把同席别笔收入从格内实收里扣掉。 */
  cashSeq?: number;
  steps?: number;
  source?: SkillIncomeSource;
}

/** 席位短留和读屏使用触发当时的公开事实，后续移动或换牌不改写。 */
export type SkillIncomeSource =
  | { kind: "city"; tileIndex: number; name: string; march: MarchRoll }
  | { kind: "die"; die: number; guohao: string }
  | { kind: "card"; cardId: string; guohao: string }
  | CashLoss
  | { kind: "treasure"; treasure: TreasureRecord };

/** 换技与触发共用席位读数，换入本身没有实收或增步。 */
export type SeatSkillCue =
  | PassiveSkillCue
  | {
      kind: "skillReplaced";
      seat: number;
      skillId: string;
      replacedSkillId: string;
      cash?: never;
      steps?: never;
    };

/** 付清后才有交割回执，铜钱、席位条和播报共用其身份。 */
export type TreasureDelivery = Extract<GameEvent, { kind: "treasureTraded" }>;
/** 横征逐席实扣以首笔回执为同组标识，收款席汇总铜钱抵达时一起揭晓。 */
export interface LevyPayment {
  kind: "levy";
  turn: number;
  first: GameEvent;
  /** 同一次横征的亮牌、落线、卖家余额变化和汇总款共同交接。 */
  aim?: CardAim;
  /** 实扣名单独立于同期技能引起的净额变化。 */
  payers: ReadonlySet<number>;
  /** 同一拍按席显示原计实扣、未付与合计实收。技能只影响余额。 */
  receipts: ReadonlyMap<number, { delta: number }>;
  bonuses: { skill: PassiveSkillCue; playerId: string; from: BoardAnchor }[];
  sellerChanges: readonly SellerCash[];
}

export type SellerCash =
  | (TreasureDelivery & {
      /** 公开行动和交割演出以原回执认领同一笔成交。 */
      payment: TreasureDelivery;
      treasure: TreasureRecord;
      tradeSkill?: PassiveSkillCue;
    })
  | {
      kind: "sellerChange";
      turn: number;
      /** 卖家后续收支，或因本次交易触发「渔翁得利」的其他席位。 */
      seat: number;
      /** 技能实收沿用触发它的原付款回执。 */
      payment?: CashLoss["payment"];
      tradeSkill?: PassiveSkillCue;
    };

/** 处变不惊在宣布时已进账，原锦囊的实际城损可能随收窗另批到达。 */
export interface JinnangSettlement {
  readonly gameId: string;
  readonly rootSeq: number | null;
  city?: StrikeResult & { loss: StrikeLoss };
}

/** 同一结算的铜钱共用一个 cue 对象，先抵达者认领声音。 */
export interface CashArrivalCue {
  readonly event: "coin" | "cashTransfer";
  readonly supply?: CapitalSupply;
  /** 交割和后续收支分拍揭晓。一次横征可以扣到多位刚成交的卖家。 */
  readonly sellerCash?: readonly SellerCash[];
  /** 交易的得印与交接声由同一笔到账认领。 */
  readonly gainSeal?: Omit<SealEvent, "kind" | "sound">;
  readonly levy?: LevyPayment;
  readonly skill?: PassiveSkillCue;
  readonly jinnang?: JinnangSettlement;
  /** 同批「六六大顺」和离城收入共用一次归账声，拦检续段另算一拨。 */
  readonly marchWave?: object;
}

export type CityDamageSound =
  | "cityHit"
  | "ramHit"
  | "fireBlast"
  | "shieldHit"
  | "cityBreach"
  | "cityConquest";

export interface CashPresentationEvent {
  kind: "cashDelta" | "supplyRain";
  playerId: string;
  amount: number;
  from: BoardAnchor;
  /** 失银随结算发声，进账随铜钱抵达。 */
  sound?: "pay" | CashArrivalCue;
}

/** 显式指定钤定拍的音效，null 表示只呈现印章。 */
export type SealSound = "stamp" | "buy" | null;

/** 购价和购前余额由同一次进驻确定，后续的守城收益另行揭晓。 */
export interface CityPurchase {
  turn: number;
  propertyId: string;
  cashBefore: number;
  price: number;
}

/** 印面和城格一起交给宿主，建都旗与筑印共享同一次播放和清理。 */
export interface SealEvent {
  kind: "sealStamped";
  tileIndex: number;
  char: "签" | "筑" | "据" | "驻" | "得";
  /** 缺省朱砂深底，探宝「得」用漆金。 */
  tone?: "gold";
  sound?: SealSound;
  purchase?: CityPurchase;
}

/** 确认出局前一刻的棋子和都城。只有先前已见过都城才有旧旗可倒。 */
export interface BankruptcyExitEvent {
  kind: "bankruptCeremony";
  playerId: string;
  guohao: string;
  colorIndex: number;
  pawn: BoardAnchor;
  capitalIndex: number | null;
  /** 除倒旗的都城之外，同席在这次破产中交回无主的城格。 */
  releasedCities?: readonly number[];
  /** 无债主时，余银归银行，持有珍宝销毁。 */
  bank?: Pick<PlayerBankruptBody, "sweptCash" | "treasureCount">;
}

export interface TreasureExplorationEvent {
  kind: "treasureExploration";
  gameId: string;
  turn: number;
  seat: number;
  tileIndex: number;
  guohao: string;
  colorIndex: number;
  cityName: string;
  outcome: TreasureExploredBody["outcome"];
  /** 本次判词落定时已持有的珍宝，后续得宝或转手不改写这笔读数。 */
  treasureCount: number;
  /** 与本次探宝一同收束的得印。交易和窃取的得印独立。 */
  gainSeal?: SealEvent;
}

/** 本次实际行动的公开进度。序号与公开日志一致，不含私有事件和未采用的应答。 */
export interface ActionProgress {
  readonly round: number;
  readonly turn: number;
  readonly seat: number | null;
  readonly actionId: number;
  readonly seq: number;
  readonly marching: boolean;
}

/** 只为本席提取。交棒可先于上一手行军结束，不推进该段行军的公开进度。 */
export interface TurnOpeningEvent {
  readonly kind: "turnOpening";
  readonly gameId: string;
  readonly seat: number;
  readonly round: number;
  readonly turn: number;
}

/** 本席按实扣牌位跟踪新牌，旁观席只接收实际张数。 */
export interface HandDrawEvent {
  readonly kind: "handDraw";
  readonly seat: number;
  readonly count: number;
  readonly self: boolean;
}

/** 席位资产按公开行动进度揭晓。 */
export interface SeatChange {
  readonly seq: number;
  readonly seat: number;
  readonly cash: number;
  /** 与清空锦囊同一拍退出。在此之前保留扫账前的公开持有，不带手牌与变卖预选。 */
  readonly departure?: Pick<
    SeatPlayer,
    "capitalIndex" | "properties" | "heldSkills" | "treasures"
  > & {
    turn: number;
    creditorSeat: number | null;
  };
  /** 一次竞赛领奖的多件珍宝共用首件的得印。 */
  readonly prize?: { turn: number; treasures: readonly TreasureRecord[] };
  /** 途经收入独立于亮牌进度，等棋子真正离开才归账。 */
  readonly passed?: PassiveSkillCue;
  /** 拦停亮牌前保留暂驻城与扣牌前的手牌、牌堆。 */
  readonly interception?: {
    mover: number;
    turn: number;
    inspectionTile: number;
    hand: readonly string[];
    jinnangDeckCount: number;
    jinnangDiscard: readonly string[];
  };
  readonly hand?: {
    count: number;
    skipNextDraw: boolean;
    /** 仅本席补牌前的牌列。随入手揭晓撤下，不写入公开行动。 */
    beforeBonus?: readonly string[];
    change:
      | HandDrawEvent
      | { kind: "spend"; handIndex?: number }
      | { kind: "clear" | "drawStatus" };
  };
  readonly purchase?: CityPurchase;
}

/** 选都顺序与实扣定格在同一笔公开建都上，棋子、城契和旗随筑印一起交接。 */
export interface CapitalFounding {
  kind: "capitalFounded";
  seat: number;
  candidates: readonly number[];
  cost: number;
  balance: number;
  seal: SealEvent;
  city: PropertyChangedEvent;
}

/** 军情密探按席交付（ADR-0016）。仅窥方打开牌列，关闭即清。 */
export interface PeekRevealed {
  readonly kind: "peekRevealed";
  readonly viewerSeat: number;
  readonly cardId: string;
  readonly guohao: string;
  readonly colorIndex: number;
  readonly hand: readonly string[];
}

/** 表现事件:数组顺序 = 播放顺序(present 串行 await)。宁可少而精,按两侧现有
 *  调用收口;新增表现 = 加判别分支,而不是在控制器里另起内联链。 */
export type PresentationEvent = PresentationCue & {
  strike?: CityStrike;
  progress?: ActionProgress;
};
type PresentationCue =
  | { kind: "roundOpened" }
  | TurnOpeningEvent
  | HandDrawEvent
  | { kind: "drawStatus"; seat: number; skipNextDraw: boolean }
  | CapitalFounding
  | CityIncome
  | StrikeResult
  | {
      kind: "diceRolled";
      die: number;
      march?: MarchMoving;
    }
  | {
      kind: "tokenMoved";
      playerId: string;
      start: MarchStart;
      /** 整条行走序列(提取拍烤死,ADR-0029 不变量①):每段起点中心→终点(驿道恒直线
       *  #928/ADR-0044,无途经点;末段含落格槽位偏移)。播放器纯哑渲染,连棋盘对象都不摸。 */
      keyframes: MarchSegmentFrames[];
      march?: MarchMoving;
    }
  | { kind: "marchReadout"; readout: MarchReadout }
  | PublicCardsCue
  | SeatSkillCue
  | CashPresentationEvent
  | TreasureExplorationEvent
  | SealEvent
  /** 技能施展的金圈，以 skillActivated 的施法者位置为锚点。 */
  | { kind: "landPulse"; at: BoardAnchor }
  | DuelSignsEvent
  | BankruptcyExitEvent
  /** 出牌指示线(#281 P2-E,ADR-0010 表现事件流的 UI 侧新事件类型):锦囊/反应锦囊
   *  生效点由事件批直译(#385 event-extract:jinnangAnnounced/jinnangVoided/
   *  reactionAnswered → 本事件),按「使用者 → 各目标」展开为若干段墨线端点
   *  (城格与槽位偏移,提取期按当时牌局状态解析)。播放为同步下发、
   *  CSS 三段(生长 200ms→停 200ms→淡出 300ms)自走,不占编排时长。 */
  | {
      kind: "jinnangPlayed";
      /** 本环实际拆牌指向被拆者，在原计盖印收线前展示。 */
      counter?: true;
      /** 使用者玩家 id(事件语义信息;线段端点已解析,渲染不再回查)。 */
      playerId: string;
      cardId: string;
      lines: CardLine[];
    }
  /** 公开指示线的错位依据。本座提醒随可应答窗口发声。 */
  | { kind: "reactionOpened"; seq: number }
  | PeekRevealed
  /** 棋边音效按动作对拍，复用石印时不影响其他落印。 */
  | { kind: "sound"; event: SoundEvent; pawn?: PawnSound }
  | { kind: "cityBurned"; tileIndex: number; actualDamage: number }
  /** 根据城池结算事件与座位视图提取等级和归属变化，驱动沙盘城池演出。 */
  | ({ kind: "propertyChanged"; sound?: "upgrade" | CityDamageSound | null } & PropertyChangeTrace);

/** propertyChanged 事件的独立类型(FxSink.announceTileChange 的窄签名用)。 */
export type PropertyChangedEvent = Extract<PresentationEvent, { kind: "propertyChanged" }>;

/** 金钱飞行归账事件(#764)的独立类型(FxSink.cashFly 的窄签名用):cashDelta/
 *  supplyRain 进账的直译载荷,present 侧已按「同席位同帧合并总差额」收敛——
 *  sink 只收合并后的单枚(锚点随事件定格,不变量①同族)。 */
export interface CashFlyEvent {
  playerId: string;
  /** 归账总额(恒 >0:出账方向不飞,#764 出账反向后置)。 */
  amount: number;
  /** 普通城损在撞击同拍发奖，起飞时给城门留出空间。 */
  from: BoardAnchor & { afterHit?: true; nearSeat?: true };
  arrivalCues?: readonly CashArrivalCue[];
}

/** 拼点签面（ADR-0030）。座位升序决定签位和同轮错拍落定顺序。 */
export interface DuelSignsEvent {
  kind: "duelSigns";
  contest: DuelResolvedBody["contest"];
  turn: number;
  sides: DuelSide[];
  winnerSeat: number | null;
  /** 与播报共享当轮公开掷点的对象身份。即使两轮点数完全相同也分别揭晓。 */
  rolls: readonly PindianRoll[];
  selfSeat: number | null;
  /** 当前窗已经向玩家展示原骰，收窗只接加点和判词。 */
  shown: readonly DuelSide[] | null;
}

export function duelTitle(contest: DuelResolvedBody["contest"]): string {
  return contest === null ? "决胜拼点" : `${contest} · 竞赛拼点`;
}

type DuelSeat = Pick<SeatSnapshot["players"][number], "colorIndex" | "guohao">;

/** 签面在提取时定格该席的国号、席色与本次拼点掷点。 */
export type DuelSide = PindianRoll & DuelSeat;

export function duelSide(roll: PindianRoll, seats: readonly DuelSeat[]): DuelSide {
  const { colorIndex, guohao } = eventSeatPlayer(seats, roll.seat, "duelResolved.sides.seat");
  return { ...roll, colorIndex, guohao };
}

/** 重掷沿用此前退出拼点的签面。活窗和收窗都只保留每席最后一次公开的点数。 */
export function settledDuelSides(
  rolls: readonly PindianRoll[],
  ties: MatchStatistics["duels"],
  seats: readonly DuelSeat[],
) {
  const previous = new Map<number, PindianRoll>();
  for (const { sides } of ties) for (const side of sides) previous.set(side.seat, side);
  for (const { seat } of rolls) previous.delete(seat);
  return Array.from(previous.values(), (roll) => duelSide(roll, seats));
}

/** 签面大胜只看前两名的实际拼点值之差。 */
export function isBlowout(aRoll: number, bRoll: number): boolean {
  return Math.abs(aRoll - bRoll) >= DUEL.blowoutMargin;
}

/**
 * 表现能力收口(真 seam):present() 通过本接口驱动一切外设。四个能力对应
 * 旧 orchestrator 直接 import 的四组单例——audio / dice / fxStore / march。
 * 生产实现见 sinks.ts createEngineSink;测试实现见 createMemorySink。
 */
export interface FxSink {
  /** 播放独立音效。带声音的演出由各自的播放方法发声。 */
  playSound(event: SoundEvent, pawn?: PawnSound): void;
  /** 火头已展开，普通命中随火路落下，接续操作不必等待。 */
  playFireHit(play: () => void, shield: boolean): void;
  /** 实扣、易主和接选共用同一次命中。静音或切后台后失效。 */
  deferHit(loss: StrikeLoss): (() => void) | undefined;
  showTurnOpening(event: TurnOpeningEvent): void;
  showHandDraw(event: HandDrawEvent): void;
  /** 轮末收益与立即对齐的攻城奖励在席位归账。 */
  playCoin(payment: CityIncome | StrikeGroup | StrikeLoss): void;
  /** 发奖时预备一声，所有收款席同时揭晓时调用。静音或切后台后失效。 */
  deferStrikeCoin(payment: CityIncome | StrikeLoss | StrikeGroup): () => void;
  /** 同步把棋子锚在烤好的出发槽位，必须先于 React 渲染终态。 */
  marchBegin(playerId: string, keyframes: readonly MarchSegmentFrames[], start: MarchStart): void;
  /** 行军动画(异步):逐帧消费烤好的 keyframes 写 transform(哑渲染,零引擎读取)。 */
  marchToken(
    playerId: string,
    keyframes: readonly MarchSegmentFrames[],
    cues: MarchCues,
  ): Promise<void>;
  setMarchReadout(readout: MarchReadout): void;
  /** 沙盘显示补给铜钱，金额在右栏读出。 */
  spawnCoinRain(at: BoardAnchor): void;
  /** 朱砂印章(默认立即播放印声);城格在提取时定格（起签在到达同步点定格）。
   *  tone="gold"=漆金印(S7 探宝「得」印)。 */
  stampSeal(event: SealEvent): void;
  /** 落格金圈一拍(#850 技能施展定音):同步下发 CSS 自走（锚点随事件定格）。 */
  landPulse(at: BoardAnchor): void;
  /** 在沙盘播放拼点，等本轮签面收场后再推进后续演出。 */
  showDuelSigns(ev: DuelSignsEvent): Promise<void>;
  showTreasureExploration(ev: TreasureExplorationEvent): void;
  /** 破产仪式(S7):三拍串行编排(倒旗→墨渍→撒币),await 到仪式收口。 */
  bankruptCeremony(ev: BankruptcyExitEvent): Promise<void>;
  /** 下发使用者和目标的城格与槽位偏移，在沙盘上绘制出牌指示线。 */
  spawnJinnangLine(line: CardLine): void;
  /** 窥探弹层同步打开，不占演出时长。 */
  revealPeek(ev: PeekRevealed): void;
  /** 城防升级或易主时通知沙盘播放本次城池变化。 */
  announceTileChange(ev: PropertyChangedEvent): void;
  showBurningPulse(tileIndex: number, actualDamage: number): void;
  /** 从实际来源飞到收款席。传入 signal 时等本枚抵达或撤回。
   *  攻城发奖的声音由 deferStrikeCoin 统一交接，每枚自身不带声音。 */
  cashFly(ev: CashFlyEvent, signal?: PlaybackSignal): void | Promise<void>;
  /** 轮末另批到达时，只交接本回合仍在途的补给。 */
  waitForSupply(turn: number, signal: PlaybackSignal): Promise<void> | undefined;
  /** 本回合的补给是否已在当前拍响过归账声。 */
  supplyPlayedThisBeat(turn: number): boolean;
  /** 单拍城况同步交接，避免把同拍归账误拆成两次。 */
  settleIncome(income: CityIncome): void;
  showStrike(frame: StrikeFrame, holdMs: number, signal: PlaybackSignal): void | Promise<void>;
}
