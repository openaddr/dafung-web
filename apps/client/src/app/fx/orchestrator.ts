// 动画/音效编排器(ADR-0006 预留的"共享动画编排器",Wave1 改造为事件驱动):
//   提取器(event-extract.ts,#385 起事件批直译)→ PresentationEvent[] → present()(how to play)→ FxSink。
// 时序对照旧 src/render/state.ts 的 doRoll/afterLand/onTurnAdvanced 链:
//   rollAndMove:  diceRolled → tokenMoved → 浮字
//   buy(成功):   sealStamped("据") → 城池宣告(ADR-0015)→ 浮字，声音随章钤定
//   upgrade(成功):城池等级宣告(ADR-0015)同拍发声
//   选路/招贤/交涉/清算:语义音效(treasure/bankrupt) → 浮字
//   回合推进:    turnBanner(下家国号)
// 事件数组顺序即播放顺序,present 串行 await。
// 本文件自 #385 起只保留「播放器 + 骰子动画 + 行军余段截短 + 重置」。旧单机提取器
// (extractStepEvents——曾读 lastRoll/lastMove/引擎浮字队列 drainFloaters/
// drainPropertyChanges/drainJinnangPlays)与联机横幅游标(turnBannerEvent/
// maybeShowTurnBanner)均已被 event-extract.ts 的事件批直译取代——演出因果单源 =
// 引擎事件批(ADR-0020)。引擎浮字通道(drainFloaters/pushFloater 族)#588 清点定谳:
// 产线零消费,浮字宣告一律走事件 presented 档 + event-extract 派生。
import type { MovePath } from "@dafung/core/engine/board";
import { formatMoney } from "@dafung/core/engine/money";
import { diceApi, finishDiceOverlay } from "./DiceOverlay";
import { finishDuelSigns } from "./DuelSignsOverlay";
import { useFxStore } from "./fxStore";
import { abandonMarch, animateMove, beginMarch } from "./useMarch";
import { delay, FX, PUBLIC_CARDS, scStage } from "./timings";
import type { CashArrivalCue, FxSink, PresentationEvent } from "./presentation";

// ─────────────────────── 终局封场(D2 全层化)───────────────────────
// D2 的生命周期规则(对局结束 = 表现层使命终结)从骰子 overlay 升格到整个表现层:
// 胜利屏挂载即 finishPresentation(),present 在事件边界发现已封场即收队,剩余表现
// 事件整体不播(在途的那个事件自然播完,不产生半截特效状态)。背景 bug:玩家出局后
// 剩余整局被房间编排 0ms 同步跑完、事件批经合并拍毫秒级下行,客户端实速串行的演出
// 队列积压数分钟,骰子(z-45)一张接一张压在胜利屏(z-40)上摇到排空——D2 原先只
// 清在场一张,管不住队里后续的。收队时把批内未开播 tokenMoved 的行军接管一并收回
// (abandonMarch):anchorMarches 在 play() 拍就已预塞 marching,不收回则棋子被
// TokenLayer 冻结在起点挂行军金边直到整页 reload;同 id 恰有在途动画时,会话令牌
// 即删(#609 per-id 会话),在途循环下个段边界自终止。
// 收队 return 而非 throw:SnapshotEffects 的 catch 是给真异常留的,封场收队是生命
// 周期规则,响 error 日志反而掩真错。
let sealed = false;

// ② 出牌线横幅错位(#849 棒2)的在途定时器账本:setTimeout 句柄只用于换局清场
// (resetFxOrchestration 统一 clearTimeout);fire 拍 sealed 守卫 = D2 生命周期规则
// (错位窗内胜利屏挂载封场,线随表现层收队不补发),非兜底。
const delayedLineTimers = new Set<ReturnType<typeof setTimeout>>();

/** 终局封场:胜利屏挂载时调用(VictoryScreen);封场后一切 present 立即收队。 */
export function finishPresentation(): void {
  sealed = true;
  dismissInFlightPresentation();
}

/** 收回仍在场的签面、探宝及等待错位的指示线。 */
export function dismissInFlightPresentation(): void {
  useFxStore.getState().setMarchReadout(null);
  useFxStore.getState().setCitySettlement(null);
  useFxStore.getState().dismissPublicCards();
  finishDiceOverlay();
  finishDuelSigns();
  useFxStore.getState().dismissTreasureExploration();
  for (const timer of delayedLineTimers) clearTimeout(timer);
  delayedLineTimers.clear();
}

// ─────────────────────── 播放器 ───────────────────────
type CashFlights = Map<string, { amount: number; x: number; y: number; cues: Set<CashArrivalCue> }>;

/** 同一张火烧连营可以跨抉择续接，只有已播放的批可留下待飞归账。 */
export type PendingFireWallRewards = WeakMap<CashArrivalCue, CashFlights>;

/** 播放一组表现事件:串行 await,顺序 = 数组顺序。所有外设经 FxSink 驱动
 *  (生产 = createEngineSink 单例组装;测试 = createMemorySink 录制)。
 *  金钱飞行归账(#764)在此合帧:进账(cashDelta/supplyRain 且 amount>0)先记入
 *  待飞账本,紧邻的连续进账并一枚,遇第一个非进账事件(同步印章也算)或批尾才
 *  cashFly 冲账——同席位合并成「一枚总差额」防粒子雨,来源锚点取最后一笔现场;
 *  被任何演出隔开(骰子/行军/签面等占时长的,或印章等同步件)即分帧各飞。出账
 *  (amount<0)不飞(反向可后置,#764 票面只硬性要求进账方向)。 */
export async function present(
  events: PresentationEvent[],
  sink: FxSink,
  {
    isCurrent = () => true,
    publicCardsTiming = { readUntil: 0 },
    forVictory = false,
    pendingFireWallRewards = new WeakMap(),
  }: {
    isCurrent?: () => boolean;
    /** 同一队列跨批留出上一张牌的落定时间。 */
    publicCardsTiming?: { readUntil: number };
    forVictory?: boolean;
    pendingFireWallRewards?: PendingFireWallRewards;
  } = {},
): Promise<void> {
  const canPlay = () => isCurrent() && (forVictory || !sealed);
  const flyPend: CashFlights = new Map();
  const waitForCardBeat = (): Promise<void> | undefined => {
    const remaining = publicCardsTiming.readUntil - performance.now();
    return remaining > 0 ? delay(remaining) : undefined;
  };
  // ③ overlay 互斥补发账本(#849 棒2):同步件(jline/cashFly/floater)是即发即忘的
  // 短命演出,同批内随后开场全屏签面 overlay(掷骰/拼点)时,其残余寿命整个画在
  // z-45 幕下不可见——暂存于此,overlay 收场按入队序补发。批内仍将开场 overlay 时
  // (overlayAheadFrom)才入账,补发拍 = 最后一场 overlay 收场(中途场不冲账,防
  // 补发件落进下一场的幕下);批尾账本恒空:入账前提是批内确有 overlay 事件,而
  // overlay case 收场即冲账——封场(sealed)提前收队时账本随队一并弃,同 flyPend。
  const deferred: (() => void | Promise<void>)[] = [];
  const flushDeferred = async () => {
    for (const fn of deferred) {
      if (!canPlay()) break;
      const playback = fn();
      if (playback !== undefined) await playback;
    }
    deferred.length = 0;
  };
  /** 批内位次 i 之后是否还有全屏 overlay 事件(同步件延后判据;播放期零引擎读取,
   *  前视的是已提取的表现事件数组,ADR-0029 不变量①同域)。 */
  const overlayAheadFrom = (i: number) =>
    events.slice(i + 1).some((e) => e.kind === "diceRolled" || e.kind === "duelSigns");
  const flushFlies = (defer: boolean) => {
    if (flyPend.size === 0) return;
    for (const [playerId, { cues, ...geometry }] of flyPend) {
      const fly = () =>
        sink.cashFly({
          playerId,
          ...geometry,
          ...(cues.size > 0 ? { arrivalCues: [...cues] } : {}),
        });
      if (defer) deferred.push(fly);
      else fly();
    }
    flyPend.clear();
  };
  for (const [i, ev] of events.entries()) {
    if (!isCurrent()) return; // 作废边界已收回旧会话。
    if (sealed && !forVictory) {
      for (const rest of events.slice(i)) {
        if (rest.kind === "tokenMoved") abandonMarch(rest.playerId);
      }
      return; // 终局封场收队:待飞账本/补发账本一并弃(对局已结束,无演出可言)
    }
    // ③ 本事件的同步件是否延后:overlay 事件本身也按真计——紧随其开幕的冲账飞行
    // 会整段画在幕下,一并延后到收场。
    const deferSync = ev.kind === "diceRolled" || ev.kind === "duelSigns" || overlayAheadFrom(i);
    if (ev.kind !== "cashDelta" && ev.kind !== "supplyRain" && ev.kind !== "citySettlement") {
      flushFlies(deferSync);
    }
    switch (ev.kind) {
      case "diceRolled": {
        const cardBeat = waitForCardBeat();
        if (cardBeat !== undefined) await cardBeat;
        if (!canPlay()) break;
        // ③ overlay 挂摘置位:roll() 的 Promise 在 overlay 移除后才 resolve,
        // 置位窗恰 = 掷骰签在场的挂→摘全程(fxStore.overlayActive)。
        useFxStore.getState().setOverlayActive(true);
        try {
          if (ev.march !== undefined) sink.setMarchReadout(ev.march);
          await sink.rollDice(ev.die);
        } finally {
          useFxStore.getState().setOverlayActive(false);
        }
        if (canPlay() && !overlayAheadFrom(i)) await flushDeferred();
        break;
      }
      case "tokenMoved":
        // 不变量①哑渲染:逐帧坐标提取拍已烤进事件,present 只透传(零引擎读取)。
        if (ev.march !== undefined) sink.setMarchReadout(ev.march);
        await sink.marchToken(ev.playerId, ev.keyframes, {
          depart({ cityDraw }) {
            if (cityDraw === undefined || !canPlay()) return;
            const { x, y, count, audible } = cityDraw;
            if (audible) sink.playSound("jinnangDraw");
            sink.spawnTextFloater(x, y, `锦囊 +${count}`);
          },
          arrive(index) {
            if (ev.march !== undefined && canPlay()) {
              sink.setMarchReadout({ ...ev.march, walked: ev.march.walked + index + 1 });
            }
          },
        });
        break;
      case "citySettlement": {
        const show = () => sink.setCitySettlement(ev.readout);
        if (deferSync) deferred.push(show);
        else show();
        break;
      }
      case "marchReadout":
        sink.setMarchReadout(ev.readout);
        break;
      case "publicCards": {
        if (forVictory) break;
        const cardBeat = waitForCardBeat();
        if (cardBeat !== undefined) await cardBeat;
        if (!canPlay()) break;
        useFxStore.getState().showPublicCards(ev);
        publicCardsTiming.readUntil = performance.now();
        if (ev.enter !== null) publicCardsTiming.readUntil += PUBLIC_CARDS.enterMs;
        if (ev.retire) publicCardsTiming.readUntil += PUBLIC_CARDS.readMs;
        break;
      }
      case "cashDelta":
      case "supplyRain": {
        const { playerId, x, y, amount, sound, beforeFireWallImpact } = ev;
        const spawn = () => {
          sink.spawnFloater(x, y, amount, ev.kind === "supplyRain");
          if (sound === "pay") sink.playSound(sound);
        };
        if (deferSync) deferred.push(spawn);
        else spawn();
        if (amount > 0) {
          let flights = flyPend;
          if (beforeFireWallImpact !== undefined) {
            flights = pendingFireWallRewards.get(beforeFireWallImpact) ?? new Map();
            pendingFireWallRewards.set(beforeFireWallImpact, flights);
          }
          const pend = flights.get(playerId);
          const cues = pend?.cues ?? new Set<CashArrivalCue>();
          if (sound !== undefined && sound !== "pay") cues.add(sound);
          if (beforeFireWallImpact !== undefined) cues.add(beforeFireWallImpact);
          // 合并枚沿用最后一笔进账的来源坐标，各结算仍各自占一个声音落点。
          flights.set(playerId, { x, y, amount: (pend?.amount ?? 0) + amount, cues });
        }
        break;
      }
      case "textFloat": {
        // skill=#850 技能演出档(cast=施展升档/tag=被动小签),与普通文案浮字同通路
        // 同步件(deferSync 判据共享:overlay 在场/将开场时一并延后补发)。
        const spawn = () => {
          if (ev.sound !== undefined) sink.playSound(ev.sound);
          sink.spawnTextFloater(ev.x, ev.y, ev.text, ev.skill);
        };
        if (deferSync) deferred.push(spawn);
        else spawn();
        break;
      }
      case "staminaExhausted": {
        const play = async () => {
          if (ev.citySound !== null) {
            sink.playSound(ev.citySound);
            await delay(FX.exhaustionLeadMs);
          }
          if (!canPlay()) return;
          sink.playSound("exhaustionDrum");
          sink.spawnTextFloater(ev.x, ev.y, ev.text);
        };
        if (deferSync) deferred.push(play);
        else await play();
        break;
      }
      case "sealStamped": {
        const stamp = () => sink.stampSeal(ev.x, ev.y, ev.char, ev.tone, ev.sound);
        if (ev.sound != null && deferSync) deferred.push(stamp);
        else stamp();
        break;
      }
      case "landPulse":
        // 落格定音(S7):金圈一拍,同步下发 CSS 自走(坐标提取烤好)。
        sink.landPulse(ev.x, ev.y);
        break;
      case "duelSigns": {
        // 拼点签面(#637,ADR-0030):全屏多签演出整场,await 到收口——串行编排
        // 保证签面收场后棋盘后效(止步/续走/银两浮字)才登场。
        // ③ 挂摘置位同 diceRolled(play() 在 overlay 移除后才 resolve)+ 收场补发。
        const cardBeat = waitForCardBeat();
        if (cardBeat !== undefined) await cardBeat;
        if (!canPlay()) break;
        useFxStore.getState().setOverlayActive(true);
        try {
          await sink.showDuelSigns(ev);
        } finally {
          useFxStore.getState().setOverlayActive(false);
        }
        if (canPlay() && !overlayAheadFrom(i)) await flushDeferred();
        break;
      }
      case "haltBanner":
        // 知会槽播短门闩，条带的编排窗之后续接补给。
        sink.showHaltBanner(ev);
        await delay(FX.haltHoldMs);
        break;
      case "treasureExploration":
        await sink.showTreasureExploration(ev);
        break;
      case "bankruptCeremony":
        // 破产仪式(S7):三拍串行编排(倒旗→墨渍→撒币,三音随拍),await 到收口。
        await sink.bankruptCeremony(ev);
        break;
      case "turnBanner":
        // 回合宣告=只刷新常驻胶囊(#958 全幅横幅退役):无停留窗、无音效,即发即忘,
        // 下一演出(骰子)直落——掷骰签摇签起手自带开场拍,回合节奏不拖账。
        sink.announceTurn(ev.guohao, ev.colorIndex, ev.round);
        break;
      case "sound":
        sink.playSound(ev.event);
        break;
      case "cityDamageSound": {
        const play = () => sink.playSound(ev.event);
        if (deferSync) deferred.push(play);
        else play();
        if (ev.fireWallCue !== undefined) {
          const held = pendingFireWallRewards.get(ev.fireWallCue);
          if (held !== undefined) {
            pendingFireWallRewards.delete(ev.fireWallCue);
            for (const [playerId, flight] of held) flyPend.set(playerId, flight);
          }
        }
        break;
      }
      case "reactionOpened":
        break; // 错开公开指示线的时序标记。
      case "jinnangPlayed": {
        // 出牌指示线(#281 P2-E):每目标一段,数量恒小(锦囊目标域至多全体)。
        // 下发时序两判据(#849 棒2,互斥按优先级):
        //   ③ 批内仍将开场全屏 overlay → 收场补发(deferred 账本,拦检线先例:
        //      reactionAnswered 线与 duelResolved 同批,现画在签面幕下不可见);
        //   ② 同批随后开反应窗(reactionOpened)→ 错位到反应横幅
        //      亮相后 ~250ms 再落线——横幅入场即横向铺开吞线,亮相落定后再落线,
        //      线在横幅外露段+锚点才读得出「谁打了谁」;浮字照常。
        //   两判据皆否 → 即发即忘(原制)。
        const dispatchLines = () => {
          if (ev.sound !== undefined) sink.playSound(ev.sound);
          for (const l of ev.lines) sink.spawnJinnangLine(l.x1, l.y1, l.x2, l.y2);
        };
        if (deferSync) {
          deferred.push(dispatchLines);
        } else if (events.slice(i + 1).some((e) => e.kind === "reactionOpened")) {
          const t = setTimeout(() => {
            delayedLineTimers.delete(t);
            if (!canPlay()) return;
            dispatchLines();
          }, scStage(250));
          delayedLineTimers.add(t);
        } else {
          dispatchLines();
        }
        break;
      }
      case "skillPointed":
        // 出技指示线(#1388 T2):城目标域主动技的「施术者→目标城格」线,渲染件与
        // 出牌墨线同一 sink 通道。技路不叠线不再错位判据(技批无反应窗/无出牌线),
        // deferSync 照应即可发即忘。
        for (const l of ev.lines) sink.spawnJinnangLine(l.x1, l.y1, l.x2, l.y2);
        break;
      case "peekRevealed":
        // 窥探弹层(#575):viewer-only 演出同步下发(fxStore 开关态,关闭即清),
        // 不占编排时长——游戏在弹层后照常推进;非 viewer 座位由弹层组件按
        // viewerSeat===本座自门(零渲染)。
        sink.revealPeek(ev);
        break;
      case "propertyChanged": {
        // 城池宣告(ADR-0015):经 sink 下发 nonce 驱动 Tile 重播宣告动画。
        // 同步下发(无编排时长)——与相邻事件的相对序由 store 写入序保证。
        const announce = () => {
          sink.announceTileChange(ev);
          if (ev.sound != null) sink.playSound(ev.sound);
        };
        if (ev.sound !== undefined && deferSync) deferred.push(announce);
        else announce();
        break;
      }
      case "cityBurned": {
        const showFlame = () => sink.showBurningPulse(ev.tileIndex, ev.marks);
        if (deferSync) deferred.push(showFlame);
        else showFlame();
        break;
      }
    }
  }
  if (canPlay()) flushFlies(false); // 批尾冲账:纯进账批的合并枚在此起飞
}

// ─────────────────────── 掷骰签 ───────────────────────
/** 掷骰表现:顶中回合胶囊侧旁的一次性小签卡(diceApi → DiceOverlay:现身→
 *  停留→渐隐),单机/联机共用。起手沙锤已随摇签段退役(#927,ADR-0043),骰落声
 *  在签内现身拍音画同拍(DiceOverlay)。生产 sink 的 rollDice 落点(sinks.ts)。 */
export async function animateDice(die: number): Promise<void> {
  await diceApi.roll(die);
}

/** 反应窗续结算的余段行军路径(#281 拦停/续走):拦检窗挂起时视觉棋子停在
 *  拦检城格,续结算(拦停/放行)后事件内路径自原起点重算——直接
 *  播会把棋子拽回起点重走全程。本函数把事件路径截短为「挂起点 → 落点」余段,
 *  event-extract.marchEvent 据此产出余段 tokenMoved(路径随表现事件直传 sink,
 *  #385 起不再注入引擎 lastMove),复用既有 beginMarch/animateMove 通道平滑补走。
 *  fromPos 不在路径上且非起点 = 状态 bug,抛错;无余段(挂起点即落点)返回 null。 */
export function remainingMarchPath(
  path: MovePath,
  fromPos: number,
  landIndex: number,
): MovePath | null {
  const i = fromPos === path.from ? -1 : path.traversed.indexOf(fromPos);
  if (i < 0 && path.from !== fromPos)
    throw new Error(`remainingMarchPath:挂起点 #${fromPos} 不在重算路径上(状态机 bug)`);
  if (i >= 0 && fromPos === landIndex) return null; // 拦检止步后已经站在落点
  const rest = path.traversed.slice(i + 1);
  const stop = rest.indexOf(landIndex); // 链式窗(下一城再挂起)时截到本次落点为止
  const traversed = stop >= 0 ? rest.slice(0, stop + 1) : rest;
  if (traversed.length === 0) return null;
  return {
    from: fromPos,
    traversed,
    landIndex,
    passedCapital: false,
    capitalIndex: -1,
    waypoints: [],
  };
}

/** 重置编排态(重开局时调用):表现 store 一并清,终局封场一并解封(生产 = 整页
 *  reload 天然新态;单测 beforeEach 靠此隔离,防封场态跨文件泄漏——bun test 单进程
 *  顺序跑,模块态跨文件存活,而 local-room.test.ts 无 beforeEach reset)。 */
export function resetFxOrchestration(): void {
  sealed = false;
  dismissInFlightPresentation();
  useFxStore.getState().resetFx();
}

export { beginMarch, animateMove };

/** 金额格式化(FxLayer 共用口径:+/− 前缀)。 */
export function formatFloater(amount: number): string {
  return `${amount >= 0 ? "+" : "−"}${formatMoney(Math.abs(amount))}`;
}
