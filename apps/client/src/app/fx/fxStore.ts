// 瞬时表现的事件队列(zustand):浮动金额 / 驻跸知会 / 朱砂印章 / 行军接管集。
// 设计:与 gameStore 分开——gameStore 是引擎快照真源,本 store 只装"一次性、
// 自动过期"的表现事件(带自增 id + 超时自清),FxLayer 订阅渲染。
// 坐标统一存「棋盘逻辑坐标」(SVG viewBox 系),由 FxLayer 在渲染时换算成
// 容器像素(对照旧 svgCoordHelpers.getScreenCTM 方案)——pan/zoom 后下一次
// 重渲还能自动对位,编排侧(控制器/行军)无需关心屏幕坐标。
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { prefersReducedMotion } from "@app/hooks/use-media-query";
import { cardImpactMs, CITY_STRIKE, FX, MARCH, PUBLIC_CARDS } from "./timings";
import type { CitySettlementReadout } from "./city-settlement";
import type {
  BankruptcyExitEvent,
  CapitalSupply,
  DuelSignsEvent,
  MarchArrival,
  MarchReadout,
  MarchTrail,
  PassiveSkillCue,
  SealEvent,
  TreasureExplorationEvent,
} from "./presentation";
import {
  finalStrikeFrame,
  type CityIncome,
  type StrikeGroup,
  type StrikeLoss,
  type StrikePlayback,
  type StrikeFrame,
} from "./city-strike";
import { confirmedFireWall, directLevy, type PublicCardsCue } from "./public-cards";

/** 补给铜钱雨定数枚数(曾驻 FxLayer,#1140 散布烤产线后随迁——数量与散布同源)。 */
const SUPPLY_COINS = 6;

/** 补给雨散布:横向 ±30 逻辑像素、纵向 90~120 落差(原 FxLayer 渲染期随机式原样迁移)。 */
function supplyCoinScatter(): Array<{ dx: number; dy: number }> {
  return Array.from({ length: SUPPLY_COINS }, () => ({
    dx: Math.round((Math.random() - 0.5) * 60),
    dy: 90 + Math.round(Math.random() * 30),
  }));
}

/** 撒币散布:径向抛散 ±75 / 上抛 -20~110(原 FxLayer 渲染期随机式原样迁移)。 */
function burstCoinScatter(count: number): Array<{ dx: number; dy: number }> {
  return Array.from({ length: count }, () => ({
    dx: Math.round((Math.random() - 0.5) * 150),
    dy: Math.round(Math.random() * 130) - 20,
  }));
}

interface CoinRainFx {
  id: number;
  x: number;
  y: number;
  coinScatter: ReadonlyArray<{ dx: number; dy: number }>;
}

export interface SealFx extends Omit<SealEvent, "kind" | "sound"> {
  id: number;
  aligned: boolean;
  lingerMs: number;
  onLanding?: () => void;
}

interface TreasureExplorationFx extends TreasureExplorationEvent {
  id: number;
  aligned: boolean;
  sealId: number | undefined;
}

function withoutExplorationSeal({ treasureExploration, seals }: FxState) {
  const id = treasureExploration?.sealId;
  return id === undefined ? seals : seals.filter((seal) => seal.id !== id);
}

export interface PublicCardsFx extends Omit<PublicCardsCue, "kind" | "retire"> {
  id: number;
  aligned: boolean;
  enterMs: number;
  leaving: boolean;
  exitMs: number;
}

/** 金圈一拍(#850 技能施展定音;S7 落格定音原产者已随 #826 退役,通道转正给施法):一拍即散。 */
export interface PulseFx {
  id: number;
  x: number;
  y: number;
}

/** 铭牌墨渍(S7 破产仪式第二拍):径向晕开即散。 */
export interface InkBlotFx {
  id: number;
  x: number;
  y: number;
}

/** 铜钱撒落(S7 破产仪式第三拍):count 枚一次性径向抛撒(≠补给铜钱雨的定数 6)。
 *  scatter = 每枚落点(spawn 拍烤死,归产线固定，避免重绘抽新落点)。 */
export interface CoinBurstFx {
  id: number;
  x: number;
  y: number;
  count: number;
  scatter: ReadonlyArray<{ dx: number; dy: number }>;
}

/** 金钱飞行归账(#764):进账从来源棋子格飞一枚铜钱至收账者席位格。一条记录 =
 *  一枚在途铜钱(present 侧已按「同席位同帧合并总差额」收敛,sink 只收合并后的)。
 *  存活期 = CSS 飞行全程,animationend 即移除(抵达拍自摘,无第二套超时清理)。 */
export interface CashFlyFx {
  id: number;
  /** 收账玩家 id(座位号渲染期经快照解析;快照缺人 = 接线 bug,炸出不兜底)。 */
  playerId: string;
  /** 归账总额(恒 >0:出账方向不飞,#764 出账反向后置)。 */
  amount: number;
  /** 来源锚点(棋盘逻辑坐标,cashDelta/supplyRain 事件自带,提取拍烤定)。 */
  x: number;
  y: number;
  /** 音效随铜钱存活，动画抵达后才执行。 */
  onArrival?: () => void;
}

type VictoryPresentation =
  | { phase: "prelude"; gameId: string; hasDuel: boolean }
  | { phase: "scroll"; gameId: string; playDrum: () => void; playTheme: () => void }
  | { phase: "celebrating"; gameId: string; playTheme: (() => void) | null };

/** 出牌指示线(#281 P2-E):「使用者 token → 目标 token」水墨墨线的两个端点
 *  (棋盘逻辑坐标,提取期已按当时牌局状态解析)。 */
export interface JinnangLineFx {
  id: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 窥探弹层(#575,军情密探即时窥探):viewer-only 一次性演出的开关态——被窥者
 *  锦囊手牌陈列,关闭即清(无持续窗口、无自动过期:关闭动作归玩家);viewerSeat
 *  供弹层组件按本座自门(仅 viewer=本座渲染,他座客户端持有记录但零渲染)。 */
export interface PeekFx {
  id: number;
  viewerSeat: number;
  targetSeat: number;
  /** 所因锦囊 id(弹层题名按锦囊目录回查——UI 不硬编码牌名,#1067)。 */
  cardId: string;
  /** 被窥者国号(弹层副题「窥 {国号} 营锦囊」)。 */
  guohao: string;
  /** 被窥者锦囊手牌内容(viewer 之外恒空——redactEvents 逐座位裁,ADR-0016)。 */
  hand: string[];
}

/** 城池宣告记录（ADR-0015）。按城格独立累计等级和归属变化，0 表示从未宣告。 */
export interface TileAnnounce {
  /** BoardCityTargets 用此计数作为等级闪的 React key。 */
  level: number;
  /** 易主宣告 nonce:易主流光以其为 key。 */
  owner: number;
  /** 最近一次易主的新归属座位色(null=回无主,流光转金色)。 */
  ownerColorIndex: number | null;
}

/** 易主流光件(架构体检 B 批出底板):铭牌顶缘横穿流光,世界坐标在 FxLayer 按
 *  board.tiles 查表落位(tileIndex 单源,流光几何走 fx.css 类,stroke 色随件内联)。 */
export interface OwnFlashFx {
  id: number;
  tileIndex: number;
  /** 新归属座位色(null=回无主,流光转金色)。 */
  colorIndex: number | null;
}

// 仅负责自清的过期任务。城池结算另有提前结束的通路。
const expiryTimers = new Set<ReturnType<typeof setTimeout>>();

function expireAfter(clear: () => void, ms: number) {
  const timer = setTimeout(() => {
    expiryTimers.delete(timer);
    clear();
  }, ms);
  expiryTimers.add(timer);
}

let nextId = 1;
let citySettlementTimer: ReturnType<typeof setTimeout> | undefined;
let handDrawGeneration = 0;
type AlignedPayment = CityIncome | StrikeGroup | StrikeLoss | "cashTransfer";

interface FxState {
  /** 只在追平或恢复时切换。数字补间和增减浮标共用同一笔校准后的起算余额。 */
  cashBaselineId: number;
  resetCashBaseline(): void;
  handDraw: { id: number; durationMs: number } | null;
  cueHandDraw(play: () => void, coinPlayed: () => boolean): void;
  cancelHandDraw(): void;
  strike: StrikePlayback;
  strikeAbort: AbortController;
  showStrike(frame: StrikeFrame): void;
  alignStrikes(
    mode?: "clear" | "align" | "reduce" | "roundSkillDraft" | { keepStrike: boolean },
  ): AlignedPayment[];
  coinRains: CoinRainFx[];
  seals: SealFx[];
  publicCards: PublicCardsFx | null;
  /** 等待出场的亮牌。按事件身份登记，播放或作废时退账。 */
  pendingPublicCards: readonly PublicCardsCue[];
  queuePublicCards(cues: readonly PublicCardsCue[]): void;
  settlePublicCards(cues: readonly PublicCardsCue[]): void;
  showPublicCards(cue: PublicCardsCue): void;
  freezeBoardMotion(): void;
  dismissPublicCards(): void;
  treasureExploration: TreasureExplorationFx | null;
  /** 出牌指示线(#281 P2-E)。 */
  jinnangLines: JinnangLineFx[];
  /** 窥探弹层(#575):null=关闭(关闭即清,无任何残留)。 */
  peek: PeekFx | null;
  /** 行军动画接管中的玩家 id(→ BoardView.skipTokenIds):React 声明式定位让位;
   *  外部移出某 id = 在途行军的取消令牌(selector 订阅在 useMarch,按 id 派发:
   *  会话作废 + 清 marchPos,#609 per-id 行军会话)——终局封场的接管收回
   *  (orchestrator→abandonMarch)与重连边界(abandonAllMarches)即走此通道。 */
  marching: ReadonlySet<string>;
  /** 右栏按播放中的实际行军段更新，落点短暂停留。 */
  marchReadout: MarchReadout | null;
  /** 落地抉择可读取本次到达，即使正文演出已经退场。 */
  marchArrival: MarchArrival | MarchTrail | null;
  pendingSupplies: readonly CapitalSupply[];
  citySettlement: CitySettlementReadout | null;
  /** 城池宣告记录(ADR-0015),key = tileIndex。 */
  announces: ReadonlyMap<number, TileAnnounce>;
  /** 到期拍短暂显示实际扣防，按城池格记录。 */
  burningPulses: ReadonlyMap<number, { id: number; actualDamage: number }>;
  /** 易主流光(架构体检 B 批出底板):铭牌顶缘一次性流光,mini-svg 世界坐标挂在
   *  fx 宿主(SVG 动画出 #board——底板内逐帧重绘随迁层拔除,ADR-0045 同法)。 */
  ownFlashes: OwnFlashFx[];
  /** 金圈一拍(技能施展定音,#850)。 */
  pulses: PulseFx[];
  passiveSkills: ReadonlyMap<number, PassiveSkillCue>;
  showPassiveSkill(cue: PassiveSkillCue): void;
  bankruptcyExit: {
    event: BankruptcyExitEvent;
    fallMs: number;
    settleMs: number;
    finish(): void;
  } | null;
  /** 破产仪式墨渍(S7)。 */
  inkBlots: InkBlotFx[];
  /** 破产仪式撒币(S7)。 */
  coinBursts: CoinBurstFx[];
  /** 金钱飞行归账(#764):在途铜钱集(进账方向,present 合帧后单枚下发)。 */
  cashFlies: CashFlyFx[];
  /** 出牌窗聚光(#764):窗态选中牌放大 1.6× 时的全屏 radial 压暗层开关——
   *  HandRack 卡牌段选中/取消即挂摘,FxLayer 经 body portal 渲染(opacity 过渡
   *  走 --dur-med;开关是本机窗态,非表现事件,不进 present 管线)。 */
  spotlight: boolean;
  /** 拼点签面在场。编排器在关幕后补发遮挡期间的同步演出。 */
  overlayActive: boolean;
  /** 实时胜局的归账、拼点和卷轴交棒。 */
  victoryPresentation: VictoryPresentation | null;
  /** 实时终局尚未宣判的各轮签面，签面、顶栏和播报共用。 */
  pendingDuels: readonly DuelSignsEvent[];

  spawnCoinRain(x: number, y: number): void;
  stampSeal(seal: Omit<SealFx, "id" | "lingerMs" | "aligned">): void;
  spawnJinnangLine(x1: number, y1: number, x2: number, y2: number): void;
  /** 窥探弹层(#575):置开关态(同拍再窥=替换,id 单调供弹层重挂重播入场)。
   *  入参=表现事件减 id(整件透传,含 cardId 题名锚,#1067)。 */
  revealPeek(ev: Omit<PeekFx, "id">): void;
  /** 关闭窥探弹层(#575):关闭即清,无任何残留。 */
  closePeek(): void;
  showTreasureExploration(event: TreasureExplorationEvent, aligned?: boolean): void;
  alignTreasureExploration(source: "event" | "snapshot"): void;
  dismissTreasureExploration(): void;
  /** 金圈一拍(技能施展定音,#850)。 */
  spawnPulse(x: number, y: number): void;
  /** 破产仪式墨渍晕开(S7)。 */
  spawnInkBlot(x: number, y: number): void;
  /** 破产仪式铜钱撒落(S7)。 */
  spawnCoinBurst(x: number, y: number, count: number): void;
  /** 金钱飞行归账(#764):下发一枚在途铜钱(进账;合并已在 present 侧完成)。 */
  spawnCashFly(
    playerId: string,
    amount: number,
    x: number,
    y: number,
    onArrival?: () => void,
  ): void;
  /** 认领并摘除抵达的铜钱，旧回调无法再次触发数字回弹和音效。 */
  removeCashFly(id: number): CashFlyFx | undefined;
  /** 出牌窗聚光(#764):开关态(HandRack 窗态选中挂摘;unmount 兜摘由调用方负责)。 */
  setSpotlight(on: boolean): void;
  /** 全屏签面 overlay 活动标志(#849 棒2):present 在两张签面 overlay 的挂→摘区间
   *  调用(挂 true / 摘 false),resetFx 一并复位。 */
  setOverlayActive(on: boolean): void;
  setVictoryPresentation(presentation: VictoryPresentation | null): void;
  addMarching(id: string): void;
  removeMarching(id: string): void;
  setMarchReadout(readout: MarchReadout | null): void;
  setCitySettlement(readout: CitySettlementReadout | null): void;
  /** 城池宣告(ADR-0015):由 FxSink.announceTileChange 调用(触发源是播放器/sink,
   *  不是 Tile 自身 diff)。levelChanged/ownerChanged 各自推进对应维度的 nonce。 */
  announceTileChange(
    tileIndex: number,
    levelChanged: boolean,
    ownerChanged: boolean,
    ownerColorIndex: number | null,
  ): void;
  showBurningPulse(tileIndex: number, actualDamage: number): void;
  /** 易主流光(架构体检 B 批出底板):ownerChanged 时由 FxSink.announceTileChange
   *  一并下发,FxLayer 在 fx 宿主渲染 mini-svg 流光,TTL=FX.ownFlashMs 自清。 */
  pushOwnFlash(tileIndex: number, colorIndex: number | null): void;
  /** 清空全部(重开局/切屏时防陈旧特效滞留)。 */
  resetFx(): void;
}

/** 国号与棋子只在同一次公开出手时抬亮。城池牌和主动技共用来源拍与亮牌拍。 */
export function cardSourceSeat({ strike: { frame }, publicCards }: FxState): number | null {
  if (frame !== null)
    return frame.stage === "source" || frame.stage === "card" ? frame.strike.seat : null;
  if (publicCards?.enter === "root" && publicCards.aim && publicCards.table.kind === "jinnang")
    return publicCards.table.root.seat;
  return null;
}

export const useFxStore = create<FxState>()(
  subscribeWithSelector((set, get) => ({
    cashBaselineId: 0,
    resetCashBaseline() {
      set({ cashBaselineId: nextId++ });
    },
    coinRains: [],
    seals: [],
    strike: { pending: [], frame: null },
    strikeAbort: new AbortController(),
    publicCards: null,
    pendingPublicCards: [],
    treasureExploration: null,
    jinnangLines: [],
    peek: null,
    marching: new Set<string>(),
    marchReadout: null,
    marchArrival: null,
    pendingSupplies: [],
    handDraw: null,
    citySettlement: null,
    announces: new Map<number, TileAnnounce>(),
    burningPulses: new Map(),
    ownFlashes: [],
    pulses: [],
    passiveSkills: new Map(),
    bankruptcyExit: null,
    inkBlots: [],
    coinBursts: [],
    cashFlies: [],
    spotlight: false,
    overlayActive: false,
    victoryPresentation: null,
    pendingDuels: [],

    cueHandDraw(play, coinPlayed) {
      const generation = handDrawGeneration;
      const reveal = () => {
        if (generation !== handDrawGeneration) return;
        if (!coinPlayed()) return play();
        const draw = { id: nextId++, durationMs: MARCH.drawMs };
        set({ handDraw: draw });
        // 牌数亮到最强时响纸声，控制器和手牌触区不等待。
        expireAfter(() => {
          if (generation === handDrawGeneration) play();
        }, draw.durationMs / 2);
        expireAfter(() => {
          if (get().handDraw === draw) set({ handDraw: null });
        }, draw.durationMs);
      };
      // 末笔守城收入已入队时，在本拍末核对铜钱声。回都补给仍待飞抵时，守城归账还在下一拍。
      const { strike, pendingSupplies } = get();
      if (
        !coinPlayed() &&
        strike.pending.some(
          (row) =>
            row.kind === "cityIncome" &&
            row.complete &&
            !pendingSupplies.some((supply) => supply.turn === row.turn),
        )
      )
        expireAfter(reveal, 0);
      else reveal();
    },

    cancelHandDraw() {
      handDrawGeneration++;
      if (get().handDraw !== null) set({ handDraw: null });
    },

    showStrike(frame) {
      set(({ strike }) => {
        const complete = frame.stage === finalStrikeFrame(frame).stage;
        const pending = complete
          ? strike.pending.filter(
              (r) =>
                r.kind !== "strikeResult" ||
                (frame.group ? r.group !== frame.group : r.strike !== frame.strike),
            )
          : strike.pending;
        return { strike: { frame, pending } };
      });
    },

    alignStrikes(mode = "align") {
      const { strike, strikeAbort, pendingPublicCards, publicCards } = get();
      const clear = mode === "clear";
      const snap = typeof mode === "object";
      if (clear || snap || mode === "reduce") get().cancelHandDraw();
      // 下一席出牌或选技不打断上席仍在行军的补给。主动查阅会先对齐行军。
      const latest = strike.pending.filter((row) => row.kind === "strikeResult").at(-1);
      const trading = strike.pending.some(
        (row) =>
          row.kind === "treasureTraded" || row.kind === "sellerChange" || row.kind === "levy",
      );
      const incomes = strike.pending.filter((row) => row.kind === "cityIncome");
      const last = incomes.at(-1);
      // 轮首候选不依赖余额。其他席确认选技时，交易和紧接的轮末归账仍可按次序播完。
      if (mode === "roundSkillDraft" && (trading || last?.complete)) return [];
      const cue = pendingPublicCards
        .filter((card) => card.strike !== undefined || directLevy(card.table))
        .at(-1);
      if (!clear && last && !latest && !trading && !cue && get().pendingSupplies.length > 0)
        return [];
      // 减动和吸附只跳过演出，尚未到齐的守城收益仍等末笔。
      const waiting = (mode === "reduce" || snap) && last && !last.complete ? last : null;
      const income = waiting ? incomes.filter((row) => row.complete).at(-1) : last;
      const stale =
        strike.frame !== null &&
        !strike.frame.aligned &&
        (strike.frame.loss !== null || mode === "reduce");
      if (!clear && !snap && !latest && !income && !trading && !cue && !stale) return [];
      strikeAbort.abort();
      // 守城收益与攻城终判各自留存，掷骰后跟着归账也不能复现前一张作废牌。
      const frame: StrikeFrame | null =
        clear || (snap && !mode.keepStrike) || (cue && directLevy(cue.table))
          ? null
          : cue?.strike &&
              (cue.table.stage === "waiting" || confirmedFireWall(cue.table)?.ids.length === 0)
            ? { strike: cue.strike, stage: "target", loss: null, aligned: true }
            : latest
              ? { ...finalStrikeFrame(latest), aligned: true }
              : strike.frame === null
                ? null
                : { ...strike.frame, aligned: true };
      set({
        strikeAbort: new AbortController(),
        strike: {
          pending: waiting ? [waiting] : [],
          frame,
          income: clear
            ? undefined
            : waiting && strike.income?.round === waiting.round
              ? strike.income
              : income,
        },
        pendingPublicCards: pendingPublicCards.filter(
          (card) => !card.strike && !directLevy(card.table),
        ),
      });
      if (!clear && cue) get().showPublicCards({ ...cue, enter: null });
      else if (publicCards?.strike && clear) get().dismissPublicCards();
      if (clear || snap) return [];
      const payments: AlignedPayment[] = [];
      if (
        mode === "reduce" &&
        strike.pending.some((item) => item.kind === "treasureTraded" || item.kind === "levy")
      )
        payments.push("cashTransfer");
      // 飞行中切换减动也由原结算认领，不按铜钱或收款席另发一声。
      const reward = latest?.group ?? (mode === "reduce" ? latest?.loss : null);
      if (reward && reward.rewards.length > 0) payments.push(reward);
      if (income?.complete) payments.push(income);
      return payments;
    },

    queuePublicCards(cues) {
      if (cues.length === 0) return;
      set((s) => ({ pendingPublicCards: [...s.pendingPublicCards, ...cues] }));
    },

    settlePublicCards(cues) {
      if (cues.length === 0) return;
      set((s) => {
        const remaining = s.pendingPublicCards.filter((cue) => !cues.includes(cue));
        return remaining.length === s.pendingPublicCards.length
          ? s
          : { pendingPublicCards: remaining };
      });
    },

    // 已经静读的牌叠、末段和落点继续留在原位。关掉减动后只允许新事件起动。
    freezeBoardMotion() {
      const { publicCards, marchArrival, marchReadout, seals } = get();
      set({
        publicCards: publicCards && { ...publicCards, enter: null, aligned: true },
        seals: seals.map((seal) => ({ ...seal, aligned: true })),
        coinRains: [],
        pulses: [],
        ownFlashes: [],
        jinnangLines: [],
      });
      if (marchArrival?.stage === "arrived" && !marchArrival.aligned) {
        const aligned = { ...marchArrival, aligned: true };
        if (marchReadout === marchArrival) get().setMarchReadout(aligned);
        else set({ marchArrival: aligned });
      }
    },

    showPublicCards(cue) {
      const { gameId, table, enter, retire } = cue;
      const aligned = prefersReducedMotion();
      const enterMs =
        cue.aim && enter === "root"
          ? CITY_STRIKE.card(cue.aim.nearby)
          : cue.strike && enter === "response"
            ? CITY_STRIKE.responseMs
            : PUBLIC_CARDS.enterMs;
      const exitMs = PUBLIC_CARDS.exitMs;
      const shown = {
        id: nextId++,
        gameId,
        table,
        enter: aligned ? null : enter,
        aligned,
        enterMs,
        leaving: false,
        exitMs,
        aim: cue.aim,
        strike: cue.strike,
      };
      set((s) => ({
        publicCards: shown,
        seals: withoutExplorationSeal(s),
        treasureExploration: null,
        jinnangLines: [],
        ...(enter === "root" && { marchArrival: null, marchReadout: null }),
        pendingPublicCards: s.pendingPublicCards.filter((pending) => pending !== cue),
      }));
      // 城旁实扣接替无应答的攻城牌。没有受击城时保留原牌与火源，直至下一次主行动。
      if (!retire || confirmedFireWall(table)?.ids.length === 0) return;
      if (cue.aim && !cue.strike && enter === "root") {
        if (aligned) return;
        // 座位或自用牌没有城况接棒。落线后转为静留，撤掉国号和待结算提示。
        const { nearby } = cue.aim;
        expireAfter(() => {
          if (get().publicCards === shown) set({ publicCards: { ...shown, enter: null } });
        }, cardImpactMs(nearby));
      } else if (
        !cue.aim ||
        table.kind !== "jinnang" ||
        (cue.strike && table.responses.length === 0)
      ) {
        expireAfter(() => {
          const current = get().publicCards;
          if (current?.id !== shown.id) return;
          if (current.aligned) {
            set({ publicCards: null });
            return;
          }
          set({ publicCards: { ...shown, leaving: true } });
          expireAfter(() => {
            if (get().publicCards?.id === shown.id) set({ publicCards: null });
          }, exitMs);
        }, PUBLIC_CARDS.holdMs);
      }
    },

    dismissPublicCards() {
      if (get().publicCards !== null || get().jinnangLines.length > 0)
        set({ publicCards: null, jinnangLines: [] });
    },

    spawnCoinRain(x, y) {
      const id = nextId++;
      const coinScatter = supplyCoinScatter();
      set((s) => ({ coinRains: [...s.coinRains, { id, x, y, coinScatter }] }));
      expireAfter(() => {
        set((s) => ({ coinRains: s.coinRains.filter((rain) => rain.id !== id) }));
      }, FX.coinRainMs);
    },

    stampSeal(seal) {
      const id = nextId++;
      const lingerMs = seal.char === "筑" ? FX.capitalRaiseMs : FX.sealLingerMs;
      const aligned = prefersReducedMotion();
      set((s) => ({ seals: [...s.seals, { id, lingerMs, aligned, ...seal }] }));
      expireAfter(
        () => set((s) => ({ seals: s.seals.filter((f) => f.id !== id) })),
        seal.char === "筑" ? lingerMs : FX.sealMs,
      );
    },

    showTreasureExploration(event, aligned = false) {
      // 得宝先落账后发探宝判词。只撤本次探宝的得印，保留同城后续的钤印。
      const seals = withoutExplorationSeal(get());
      const seal = seals.at(-1);
      const sealId =
        !aligned &&
        event.outcome.kind === "gained" &&
        seal?.char === "得" &&
        seal.tileIndex === event.tileIndex
          ? seal.id
          : undefined;
      set({
        treasureExploration: { ...event, id: nextId++, sealId, aligned },
        seals,
        publicCards: null,
        jinnangLines: [],
      });
      expireAfter(() => {
        if (get().treasureExploration?.outcome === event.outcome)
          get().dismissTreasureExploration();
      }, FX.treasureExplorationMs);
    },

    // 保留原回执的阅读时间，收束飞牌，未落下的得印不再补响。
    alignTreasureExploration(source) {
      const { treasureExploration } = get();
      if (treasureExploration === null || (treasureExploration.aligned && source === "event"))
        return;
      set({
        treasureExploration:
          source === "snapshot" ? null : { ...treasureExploration, aligned: true },
        seals: withoutExplorationSeal(get()),
      });
    },

    dismissTreasureExploration() {
      if (get().treasureExploration !== null) set({ treasureExploration: null });
    },

    showPassiveSkill(cue) {
      set((s) => ({ passiveSkills: new Map(s.passiveSkills).set(cue.seat, cue) }));
      expireAfter(() => {
        set((s) => {
          if (s.passiveSkills.get(cue.seat) !== cue) return s;
          const passiveSkills = new Map(s.passiveSkills);
          passiveSkills.delete(cue.seat);
          return { passiveSkills };
        });
      }, CITY_STRIKE.feedbackMs);
    },

    spawnPulse(x, y) {
      const id = nextId++;
      set((s) => ({ pulses: [...s.pulses, { id, x, y }] }));
      expireAfter(
        () => set((s) => ({ pulses: s.pulses.filter((p) => p.id !== id) })),
        FX.landPulseMs,
      );
    },

    spawnInkBlot(x, y) {
      const id = nextId++;
      set((s) => ({ inkBlots: [...s.inkBlots, { id, x, y }] }));
      expireAfter(
        () => set((s) => ({ inkBlots: s.inkBlots.filter((b) => b.id !== id) })),
        FX.inkBlotMs,
      );
    },

    spawnCoinBurst(x, y, count) {
      const id = nextId++;
      set((s) => ({
        coinBursts: [...s.coinBursts, { id, x, y, count, scatter: burstCoinScatter(count) }],
      }));
      expireAfter(
        () => set((s) => ({ coinBursts: s.coinBursts.filter((b) => b.id !== id) })),
        FX.coinBurstMs,
      );
    },

    spawnCashFly(playerId, amount, x, y, onArrival) {
      const id = nextId++;
      set((s) => ({ cashFlies: [...s.cashFlies, { id, playerId, amount, x, y, onArrival }] }));
      // 无超时自清:存活期 = CSS 飞行全程,animationend 拍走 removeCashFly
      //(时长单源 FX.cashFlyMs,内联注入动画——超时账本是第二事实源,不设)。
    },

    removeCashFly(id) {
      const fly = get().cashFlies.find((cashFly) => cashFly.id === id);
      if (fly == null) return undefined;
      set((s) => ({ cashFlies: s.cashFlies.filter((f) => f.id !== id) }));
      return fly;
    },

    setSpotlight(on) {
      set({ spotlight: on });
    },

    setOverlayActive(on) {
      set({ overlayActive: on });
    },

    setVictoryPresentation(presentation) {
      set({ victoryPresentation: presentation, pendingDuels: [] });
    },

    spawnJinnangLine(x1, y1, x2, y2) {
      const id = nextId++;
      set((s) => ({ jinnangLines: [...s.jinnangLines, { id, x1, y1, x2, y2 }] }));
      // 超时自清:与 fx.css 的三段 keyframe 全长(FX.jinnangLineMs=700ms)硬同步
      expireAfter(
        () => set((s) => ({ jinnangLines: s.jinnangLines.filter((l) => l.id !== id) })),
        FX.jinnangLineMs,
      );
    },

    revealPeek(ev) {
      set({ peek: { id: nextId++, ...ev, hand: [...ev.hand] } });
    },

    closePeek() {
      set({ peek: null });
    },

    addMarching(id) {
      set((s) => {
        if (s.marching.has(id)) return {};
        const next = new Set(s.marching);
        next.add(id);
        return { marching: next };
      });
    },

    removeMarching(id) {
      set((s) => {
        if (!s.marching.has(id)) return {};
        const next = new Set(s.marching);
        next.delete(id);
        return { marching: next };
      });
    },

    setMarchReadout(readout) {
      if (readout?.stage !== "arrived") {
        set({ marchReadout: readout, ...(readout !== null && { marchArrival: null }) });
        return;
      }
      const arrival =
        !readout.aligned && prefersReducedMotion() ? { ...readout, aligned: true } : readout;
      set({ marchReadout: arrival, marchArrival: arrival });
      expireAfter(() => {
        if (get().marchReadout === arrival) set({ marchReadout: null });
      }, FX.marchArrivalMs);
    },

    setCitySettlement(readout) {
      clearTimeout(citySettlementTimer);
      citySettlementTimer =
        readout === null
          ? undefined
          : setTimeout(() => {
              citySettlementTimer = undefined;
              set({ citySettlement: null });
            }, FX.citySettlementMs);
      set({ citySettlement: readout });
    },

    announceTileChange(tileIndex, levelChanged, ownerChanged, ownerColorIndex) {
      set((s) => {
        const prev = s.announces.get(tileIndex) ?? { level: 0, owner: 0, ownerColorIndex: null };
        const next: TileAnnounce = {
          level: levelChanged ? prev.level + 1 : prev.level,
          owner: ownerChanged ? prev.owner + 1 : prev.owner,
          ownerColorIndex: ownerChanged ? ownerColorIndex : prev.ownerColorIndex,
        };
        const announces = new Map(s.announces);
        announces.set(tileIndex, next);
        return { announces };
      });
    },

    pushOwnFlash(tileIndex, colorIndex) {
      const id = nextId++;
      set((s) => ({ ownFlashes: [...s.ownFlashes, { id, tileIndex, colorIndex }] }));
      expireAfter(() => {
        set((s) => ({ ownFlashes: s.ownFlashes.filter((f) => f.id !== id) }));
      }, FX.ownFlashMs);
    },

    showBurningPulse(tileIndex, actualDamage) {
      const id = nextId++;
      set((s) => ({
        burningPulses: new Map(s.burningPulses).set(tileIndex, { id, actualDamage }),
      }));
      expireAfter(() => {
        set((s) => {
          if (s.burningPulses.get(tileIndex)?.id !== id) return s;
          const burningPulses = new Map(s.burningPulses);
          burningPulses.delete(tileIndex);
          return { burningPulses };
        });
      }, FX.burningPulseMs);
    },

    resetFx() {
      for (const timer of expiryTimers) clearTimeout(timer);
      expiryTimers.clear();
      get().bankruptcyExit?.finish();
      get().strikeAbort.abort();
      clearTimeout(citySettlementTimer);
      citySettlementTimer = undefined;
      set({
        cashBaselineId: 0,
        coinRains: [],
        seals: [],
        strike: { pending: [], frame: null },
        strikeAbort: new AbortController(),
        publicCards: null,
        pendingPublicCards: [],
        treasureExploration: null,
        jinnangLines: [],
        peek: null,
        marching: new Set<string>(),
        marchReadout: null,
        marchArrival: null,
        pendingSupplies: [],
        handDraw: null,
        citySettlement: null,
        announces: new Map(),
        burningPulses: new Map(),
        ownFlashes: [],
        pulses: [],
        passiveSkills: new Map(),
        inkBlots: [],
        coinBursts: [],
        cashFlies: [],
        spotlight: false,
        overlayActive: false,
        victoryPresentation: null,
        pendingDuels: [],
      });
    },
  })),
);
