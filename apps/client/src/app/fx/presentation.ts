// 表现事件(Wave1 统一表现事件流):把「一次引擎推进 / 一次快照 diff」翻译成
// 与介质无关的判别联合。为什么要有这一层:此前单机(orchestrator.playStepEffects)
// 与联机(online.playSnapshotEffects)各自拼装"骰子→行军→浮字→横幅"链,形状完全
// 不同且已发生漂移(联机缺破产表现)。统一成事件数组后:
//   - 提取器(local/online 两个 adapter)只负责"发生了什么"(纯数据);
//   - 播放器 present() 只负责"按什么顺序怎么播"(消费 FxSink);
//   - FxSink 收窄 audio/dice/fxStore/march 四个能力,生产 adapter 组装单例,
//     测试用 createMemorySink() 录制调用断言顺序与内容(ADR-0006 预留位)。
// 设计取舍:坐标(x/y,棋盘逻辑系)在提取期解析进事件——浮字锚定依赖提取时刻的
// 玩家状态,事后无法从 atTile 单独还原,故事件自带坐标,
// atTile 仅保留语义信息供测试断言。
import type { BoardPos } from "@dafung/core/engine/board";
import type { PropertyChangeTrace } from "@dafung/core/engine/authority";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { SoundEvent } from "./audio";
import type { TreasureExploredBody } from "@dafung/core/engine/game-events";
import type { CitySettlementReadout } from "./city-settlement";
import type { PublicCardsCue } from "./public-cards";
import { DUEL } from "./timings";

/** 行军逐帧段(不变量①提取即定格,ADR-0029/#608):一段行走 = 「起点中心 → 终点」
 *  的坐标数组(驿道恒直线 #928/ADR-0044,无途经点),提取拍算死、播放期零读引擎。只烤
 *  几何不烤时长——段时长由 useMarch 按 timings.MARCH 现算(保 scStage 缩放:e2e 键×追帧除法)。 */
export interface MarchSegmentFrames {
  /** 逐帧行走点:首点=本段起点(上一段终点),播放器从下标 1 起逐帧写 transform;
   *  末段末点含落格槽位偏移(按批终占用算,与 TokenLayer 声明式分组同源 tokenSlots)。 */
  points: BoardPos[];
  /** 驿道流光折线(格中心系,与 points 同途经、终点不含槽位偏移),逐段一次性
   *  下发 CSS 自走(#bv-flow 层,M 首 L 余)。 */
  flow: BoardPos[];
  /** 本段从己城继续前进时，该城实际摸到的牌。 */
  cityDraw?: MarchCityDraw;
}

export interface MarchCityDraw extends BoardPos {
  tileIndex: number;
  count: number;
  audible: boolean;
}

export interface MarchRoll {
  seat: number;
  turn: number;
  die: number;
}

export interface MarchInspection extends MarchRoll {
  tileIndex: number;
}

/** 摘要可恢复仍在等答的拦检。权威位置字段在行军结束时才结算。 */
export function marchInspectionOf(snapshot: Readonly<SeatSnapshot> | null): MarchInspection | null {
  if (snapshot?.turnPhase !== "AwaitingReaction" || snapshot.reaction?.kind !== "march")
    return null;
  if (snapshot.lastRoll === null) throw new Error("拦检摘要缺少本次行军骰点");
  return {
    seat: snapshot.reaction.userSeat,
    turn: snapshot.turnNumber,
    die: snapshot.lastRoll.die,
    tileIndex: snapshot.reaction.tileIndex,
  };
}

export type MarchDuelResult = "stopped" | "tie" | "escaped";

export function marchDuelResultOf(
  inspectionSeat: number,
  winnerSeat: number | null,
): MarchDuelResult {
  return winnerSeat === inspectionSeat ? "stopped" : winnerSeat === null ? "tie" : "escaped";
}

type MarchActor = MarchRoll & { guohao: string; colorIndex: number };

export type MarchMoving = MarchActor & {
  stage: "moving";
  walked: number;
  duel: "tie" | "escaped" | null;
};

export type MarchReadout =
  | MarchMoving
  | (MarchActor & { stage: "inspection"; cityName: string })
  | (MarchActor & {
      stage: "arrived";
      cityName: string;
      duel: MarchDuelResult | null;
      capitalHalt: boolean;
      supply: number;
      cards: number;
    });

export interface MarchCues {
  depart(segment: MarchSegmentFrames): void;
  arrive(segmentIndex: number): void;
}

/** 行军播出前棋子停留的格与槽位坐标。 */
export interface MarchStart {
  tileIndex: number;
  position: BoardPos;
  /** 拦检放行可以分批到达，同一回合的行军继续沿原会话播放。 */
  turn?: number;
}

/** 技能浮字档(#850 技能演出补课):cast=主动技施展(浮字升档,玩家色随件烤定);
 *  tag=被动技名小签。嵌套联合让「cast 缺色」在类型层面不可表达(零兜底:
 *  描边色缺失是提取侧 bug,不该靠渲染侧回退)。 */
export type SkillFloatTone = { kind: "cast"; colorIndex: number } | { kind: "tag" };

/** 同一结算的铜钱共用一个 cue 对象，先抵达者认领声音。 */
export interface CashArrivalCue {
  readonly event: "coin" | "cashTransfer";
}

export type CityDamageSound = "cityHit" | "cityBreach" | "cityConquest";

export interface CashPresentationEvent {
  kind: "cashDelta" | "supplyRain";
  playerId: string;
  amount: number;
  /** 棋盘逻辑坐标，提取拍定格。 */
  x: number;
  y: number;
  atTile: number | null;
  /** 失银随浮字发声，进账随铜钱抵达。 */
  sound?: "pay" | CashArrivalCue;
  /** 火烧连营落定前先呈现到账金额，铜钱等代表城损起飞。 */
  beforeFireWallImpact?: CashArrivalCue;
}

/** 显式指定钤定拍的音效，null 表示只呈现印章。 */
export type SealSound = "stamp" | "buy" | "treasure" | "treasureStolen" | "bookSetDown" | null;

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
}

/** 表现事件:数组顺序 = 播放顺序(present 串行 await)。宁可少而精,按两侧现有
 *  调用收口;新增表现 = 加判别分支,而不是在控制器里另起内联链。 */
export type PresentationEvent =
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
  | { kind: "citySettlement"; readout: CitySettlementReadout | null }
  | PublicCardsCue
  | CashPresentationEvent
  | TreasureExplorationEvent
  | {
      kind: "textFloat";
      playerId: string;
      /** 棋盘文案，如「城池已满级」。 */
      text: string;
      sound?: SoundEvent;
      x: number;
      y: number;
      atTile: number | null;
      /** 技能演出档(#850,sealStamped.tone 同款判别联合——缺省档是正经档位,非兜底):
       *  cast=主动技施展浮字升档(1.0× brush 字+玩家色细描边,colorIndex 提取拍烤定);
       *  tag=被动技名小签(短签浮现)。缺省=普通文案浮字(0.8× ink-dim)。 */
      skill?: SkillFloatTone;
    }
  /** 外敌乘虚只响最重城损，随后休整宣告随闷鼓出现。 */
  | {
      kind: "staminaExhausted";
      x: number;
      y: number;
      text: string;
      citySound: CityDamageSound | null;
    }
  | {
      kind: "sealStamped";
      tileIndex: number;
      /** 印章锚点(棋盘逻辑坐标,提取期按 tileIndex 换算;印章落点=格中心,视觉
       *  上抬由 sink 的静态偏移承担)。 */
      x: number;
      y: number;
      char: string;
      /** 印色档(S7 #513):缺省=朱砂深底(据/筑/驻);gold=漆金印(探宝拼点「得」),
       *  漆金化口径(#492:金印留给得/平语义,朱砂保留给危险/破产)。 */
      tone?: "gold";
      sound?: SealSound;
    }
  /** 回合宣告(#762 元数据随事件烤定,ADR-0029 不变量①同族:guohao/色/轮次提取拍
   *  从引擎读定,播放期与槽泵合并判别零读引擎)。 */
  | { kind: "turnBanner"; guohao: string; colorIndex: number; round: number }
  /** 技能施展的金圈，以 heroSkillActivated 的施法者位置为锚点。 */
  | { kind: "landPulse"; tileIndex: number; x: number; y: number }
  | DuelSignsEvent
  /** 都城路过必停的知会条带，初次出现时响短门闩。 */
  | {
      kind: "haltBanner";
      playerId: string;
      guohao: string;
      colorIndex: number;
      /** 都城名(提取期按 tileIndex 查盘)。 */
      cityName: string;
    }
  /** 破产仪式(S7 #513):playerBankrupt 的三拍全屏演出——旌旗缓倒(倒旗)→
   *  铭牌墨渍晕开 → 铜钱撒落;bankrupt 长锣/rain 雨床/coinsBox 入匣三音由 sink
   *  按拍发起(x/y=破产者落点,提取期解析,锚墨渍与撒币现场)。 */
  | { kind: "bankruptCeremony"; playerId: string; x: number; y: number }
  /** 出牌指示线(#281 P2-E,ADR-0010 表现事件流的 UI 侧新事件类型):锦囊/反应锦囊
   *  生效点由事件批直译(#385 event-extract:jinnangAnnounced/jinnangVoided/
   *  reactionAnswered → 本事件),按「使用者 → 各目标」展开为若干段墨线端点
   *  (棋盘逻辑坐标,提取期按当时牌局状态解析)。播放为同步下发、
   *  CSS 三段(生长 200ms→停 200ms→淡出 300ms)自走,不占编排时长。 */
  | {
      kind: "jinnangPlayed";
      /** 使用者玩家 id(事件语义信息;线段端点已解析,渲染不再回查)。 */
      playerId: string;
      cardId: string;
      lines: { x1: number; y1: number; x2: number; y2: number }[];
      sound?: SoundEvent;
    }
  /** 公开指示线的错位依据。本座提醒随可应答窗口发声。 */
  | { kind: "reactionOpened" }
  /** 出技指示线(#1388 T2):城目标域主动技(fireBlast)的「施术者 → 目标城格」指向线
   *  ——出牌墨线同语系(heroSkillActivated 事件直译,event-extract 生产;渲染复用
   *  同一 sink 线件,生长→停持→淡出同节拍)。席位域技(relief/warDrum)无指向不出线,
   *  本事件不产。 */
  | {
      kind: "skillPointed";
      /** 施术者玩家 id(事件语义信息;线段端点已解析,渲染不再回查)。 */
      playerId: string;
      lines: { x1: number; y1: number; x2: number; y2: number }[];
    }
  /** 窥探弹层(#575,军情密探即时窥探):viewer-only 一次性演出——peekApplied 事件
   *  直译,弹层陈列被窥者锦囊手牌(hand 随事件走,redactEvents 逐座位裁、非 viewer
   *  恒空,ADR-0016),牌背→翻面 stagger 入场,点击任意处/X 关闭,关闭即逝、无持续
   *  窗口。同步下发(无编排时长,不占演出锁);弹层组件按 viewerSeat===本座自门。 */
  | {
      kind: "peekRevealed";
      /** 窥方座位(仅此座位的客户端渲染弹层)。 */
      viewerSeat: number;
      /** 被窥者座位。 */
      targetSeat: number;
      /** 所因锦囊 id(提取期透传,弹层题名按目录回查——UI 不硬编码牌名,#1067)。 */
      cardId: string;
      /** 被窥者国号(提取期解析,弹层副题「窥 {国号} 营锦囊」)。 */
      guohao: string;
      /** 被窥者锦囊手牌内容(非 viewer 座位恒空——redactEvents 逐座位裁,ADR-0016)。 */
      hand: string[];
    }
  /** 语义音效(得宝/破产/扩军/买入等):不绑定视觉的纯声音事件。 */
  | { kind: "sound"; event: SoundEvent }
  | { kind: "cityDamageSound"; event: CityDamageSound; fireWallCue?: CashArrivalCue }
  | { kind: "cityBurned"; tileIndex: number; marks: number }
  /** 城池宣告(ADR-0015):扩军/易主的可播放信号,字段 = 引擎结算留痕
   *  (PropertyChangeTrace)原样透传。消费端双路:sink.announceTileChange 经 fxStore
   *  下发 nonce 驱动 Tile 重播宣告动画;与 sealStamped 等"浮层印"不同,宣告动效
   *  (印重钤/楼生长/易主流光)锚在 Tile 本体,须由 Tile 订阅重播而非 FxLayer 叠加。 */
  | ({ kind: "propertyChanged"; sound?: "upgrade" | CityDamageSound | null } & PropertyChangeTrace);

/** propertyChanged 事件的独立类型(FxSink.announceTileChange 的窄签名用)。 */
export type PropertyChangedEvent = Extract<PresentationEvent, { kind: "propertyChanged" }>;

/** 金钱飞行归账事件(#764)的独立类型(FxSink.cashFly 的窄签名用):cashDelta/
 *  supplyRain 进账的直译载荷,present 侧已按「同席位同帧合并总差额」收敛——
 *  sink 只收合并后的单枚(坐标随事件烤定,不变量①同族)。 */
export interface CashFlyEvent {
  playerId: string;
  /** 归账总额(恒 >0:出账方向不飞,#764 出账反向后置)。 */
  amount: number;
  /** 来源锚点(棋盘逻辑坐标,提取拍烤定)。 */
  x: number;
  y: number;
  arrivalCues?: readonly CashArrivalCue[];
}

/** 拼点签面（ADR-0030）。座位升序决定签位和同轮错拍落定顺序。 */
export interface DuelSignsEvent {
  kind: "duelSigns";
  sides: DuelSide[];
  winnerSeat: number | null;
  /** 终局拼点的每轮签面都在胜利页前展示。 */
  forVictory?: true;
}

/** 单枚签面(拼点一方):座位身份元数据 + 掷点,提取期按引擎态解析齐。 */
export interface DuelSide {
  /** 绝对座位号(testid/判词定位)。 */
  seat: number;
  /** 玩家 id(语义信息,演出不消费)。 */
  playerId: string;
  /** 国号(签头文字)。 */
  guohao: string;
  /** 玩家色下标(签头色底,组件经 core/theme 换算)。 */
  colorIndex: number;
  /** 拼点掷点（签身骨牌大字一至七）。 */
  roll: number;
}

/** 拼点大胜负判定(S7 #492/DESIGN §6,#637 签面判词拍同源消费):点差
 *  |a−b| ≥ DUEL.blowoutMargin 判震屏。纯函数单测缝,边界行为由单测钉死
 * (#639 评审必修:行为断言取代时长表里的近恒真档位断言)。 */
export function isBlowout(aRoll: number, bRoll: number): boolean {
  return Math.abs(aRoll - bRoll) >= DUEL.blowoutMargin;
}

/**
 * 表现能力收口(真 seam):present() 通过本接口驱动一切外设。四个能力对应
 * 旧 orchestrator 直接 import 的四组单例——audio / dice / fxStore / march。
 * 生产实现见 sinks.ts createEngineSink;测试实现见 createMemorySink。
 */
export interface FxSink {
  /** 播一条语义音效(带声音的事件本身如骰子/印章/横幅由对应方法内发声)。 */
  playSound(event: SoundEvent): void;
  /** 掷骰签演出(现身→停留→渐隐;骰落声在签内现身拍同拍,#927),await 到收场。 */
  rollDice(die: number): Promise<void>;
  /** 同步把棋子锚在烤好的出发槽位，必须先于 React 渲染终态。 */
  marchBegin(playerId: string, keyframes: readonly MarchSegmentFrames[], start: MarchStart): void;
  /** 行军动画(异步):逐帧消费烤好的 keyframes 写 transform(哑渲染,零引擎读取)。 */
  marchToken(
    playerId: string,
    keyframes: readonly MarchSegmentFrames[],
    cues: MarchCues,
  ): Promise<void>;
  setMarchReadout(readout: MarchReadout): void;
  setCitySettlement(readout: CitySettlementReadout | null): void;
  /** 浮动金额(coins=true 时附带补给铜钱雨)。 */
  spawnFloater(x: number, y: number, amount: number, coins: boolean): void;
  /** 文案浮字(无金额的小字提示,风格对齐浮动金额);skill=#850 技能演出档
   *  (cast=施展升档/tag=被动小签,缺省=普通文案)。 */
  spawnTextFloater(x: number, y: number, text: string, skill?: SkillFloatTone): void;
  /** 回合宣告:刷新常驻回合胶囊(重挂重播入场过渡)。全幅横幅已退役(#958),
   *  无停留窗、无音效——回合切换信号=胶囊重挂+席位金圈。 */
  announceTurn(guohao: string, colorIndex: number, round: number): void;
  /** 朱砂印章(默认立即播放印声);坐标提取拍已烤进事件(qiqian 在到达同步点换算)。
   *  tone="gold"=漆金印(S7 探宝「得」印)。 */
  stampSeal(x: number, y: number, char: string, tone?: "gold", sound?: SealSound): void;
  /** 落格金圈一拍(#850 技能施展定音):同步下发 CSS 自走(坐标提取烤好)。 */
  landPulse(x: number, y: number): void;
  /** 拼点签面(#637,ADR-0030):全屏多签演出整场(幕启→摇→落→判词→渐出),
   *  await 到整幕收口——串行编排保证签面收场后棋盘后效才登场。 */
  showDuelSigns(ev: DuelSignsEvent): Promise<void>;
  /** 都城必停的条带经 fxStore 下发。 */
  showHaltBanner(ev: Extract<PresentationEvent, { kind: "haltBanner" }>): void;
  showTreasureExploration(ev: TreasureExplorationEvent): Promise<void>;
  /** 破产仪式(S7):三拍串行编排(倒旗→墨渍→撒币),await 到仪式收口。 */
  bankruptCeremony(ev: Extract<PresentationEvent, { kind: "bankruptCeremony" }>): Promise<void>;
  /** 出牌指示线(#281 P2-E):一段「使用者→目标」墨线端点(棋盘逻辑坐标),
   *  同步下发、CSS 三段自走(生产实现经 fxStore,渲染归 BoardFxLayer 的 #bv-fx 层)。 */
  spawnJinnangLine(x1: number, y1: number, x2: number, y2: number): void;
  /** 窥探弹层(#575):viewer-only 一次性演出开关态下发(fxStore.peek,关闭即清);
   *  同步、无编排时长,非 viewer 座位由弹层组件自门。 */
  revealPeek(ev: Extract<PresentationEvent, { kind: "peekRevealed" }>): void;
  /** 城池宣告(ADR-0015):扩军/易主时驱动 Tile 重播宣告动画。生产实现经 fxStore
   *  下发 nonce(Tile 订阅,nonce 变化即重挂重播);测试实现录制供断言序列。 */
  announceTileChange(ev: PropertyChangedEvent): void;
  showBurningPulse(tileIndex: number, marks: number): void;
  /** 金钱飞行归账(#764):进账从来源棋子格飞一枚铜钱至收账者席位格,抵达拍席位
   *  现金数字 bump。同步下发(无编排时长,飞行动画 CSS 自走、内联注入时长);
   *  同批同席位合并在 present 侧完成,sink 只收合并后的单枚。 */
  cashFly(ev: CashFlyEvent): void;
}
