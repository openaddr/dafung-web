// 行军播放（ADR-0029）：提取时定格每段城格和偏移。播放只读显示城心，按
// timings.MARCH 以段长定时。城距改变只重投影端点，不改在途会话与当前段时钟。
// 单写者(ADR-0029 不变量②/#609):每枚棋子的视觉位置同一时刻只有一个写入者,归属
// 单位 = per-id 行军会话(sessions:棋子 id → 会话)。会话持令牌与待播段队列:
//   - 同批多段、跨批拦检续行和首尾相接的下一次行军都按序追加。
//   - 跨批位置已不相接时，直切到新会话的出发槽位。
//   - 边界(abandonMarch/abandonAllMarches/resetFx)按 id 作废会话。
// React 只接管驻留棋子。起步至最后一格，由 HTML 宿主上的同一条位移动画连续
// 插值，读数与摸牌在过格时更新。翻向只换坐标，沿用动画的时间轴（ADR-0045）。
import { useLayoutEffect, useRef } from "react";
import type { Board, BoardPos } from "@dafung/core/engine/board";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { eventSeat } from "@dafung/core/engine/event-tiers";
import { reactionQueriedOf } from "@dafung/core/engine/reaction-window";
import { Motion } from "@dafung/core/engine/theme";
import {
  anchorPosition,
  type BoardAnchor,
  type CityCenters,
} from "@app/components/board/board-viewport";
import type { SeatPresentationState, SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { recordMarch, type MarchEnd, type MarchReset, type MarchTrace } from "@app/frameDiag";
import { motionPreference, prefersReducedMotion } from "@app/hooks/use-media-query";
import { useFxStore } from "./fxStore";
import { FX, getCatchupScale, MARCH, nextFrame, scStage, waitForPlayback } from "./timings";
import type {
  MarchCues,
  MarchReadout,
  MarchSegmentFrames,
  MarchStart,
  MarchTimeline,
} from "./presentation";
import { lastMarchRoad, marchInspectionOf, sameMarchArrival } from "./presentation";
import { marchRoad } from "./effect-viewport";

/** 最近走到的城格，起步前为出发槽位。 */
export const marchPos = new Map<string, BoardAnchor>();
const tokenCenters = new WeakMap<HTMLElement, CityCenters>();

/** 摘要只还原仍有效的暂驻或已走末段。没有行军会话，也不派发落地效果。 */
export function restoreMarch(
  snapshot: SeatSnapshot,
  board: Board,
  known: MarchReadout | null = null,
): void {
  const path = snapshot.lastMove;
  if (snapshot.phase !== "Playing" || path === null) return;
  const origin = path.from;
  const inspection = marchInspectionOf(snapshot);
  if (inspection !== null) {
    if (known?.stage === "inspection" && sameMarchArrival(known, inspection)) {
      useFxStore.getState().setMarchReadout(known);
      return;
    }
    const { guohao, colorIndex } = snapshot.players[inspection.seat];
    useFxStore.getState().setMarchReadout({
      ...inspection,
      stage: "inspection",
      guohao,
      colorIndex,
      cityName: board.at(inspection.tileIndex).name,
      origin,
      passedDraws: [],
    });
    return;
  }
  if (snapshot.pendingReaction !== null) return;
  // 各席都城互异。破产离场后不再为该棋留印。
  const seat = snapshot.players.findIndex((p) => p.capitalIndex === path.capitalIndex);
  if (seat < 0 || snapshot.players[seat].isBankrupt) return;
  // 交易和清算可长于落地提示，沿用同一实际回合已收到的读数，不重放摸牌或合环。
  if (
    known?.stage === "arrived" &&
    sameMarchArrival(known, { seat, turn: snapshot.turnNumber, tileIndex: path.landIndex })
  ) {
    useFxStore.setState({ marchArrival: { ...known, aligned: true } });
    return;
  }
  const roll = snapshot.treasureVisitor === null ? null : visitorRoll(snapshot, seat);
  useFxStore.setState({
    marchArrival: {
      stage: "restored",
      seat,
      origin,
      tileIndex: path.landIndex,
      lastRoad: lastMarchRoad(path),
      ...(roll && {
        progress: {
          stage: "restored",
          seat,
          turn: snapshot.turnNumber,
          tileIndex: path.landIndex,
          die: roll.die,
          totalSteps: roll.totalSteps,
          walked: path.traversed.length,
        },
      }),
    },
  });
}

// 访客掷骰后才归座时，原骰和计划来自同一实际回合的公开掷骰。
// 拦检可能提前止步，实际步数只取落位路径。
function visitorRoll(snapshot: SeatSnapshot, seat: number) {
  for (let index = snapshot.log.length - 1; index >= 0; index--) {
    const row = snapshot.log[index];
    if (row.turn !== snapshot.turnNumber) break;
    if (!row.broadcast) continue;
    for (const fact of row.broadcast)
      if (fact.kind === "diceRolled" && fact.seat === seat) return fact;
  }
  throw new Error("珍宝交易缺少来访席本回合的掷骰");
}

// ── per-id 行军会话(单写者归属单位,#609)──
interface MarchLeg {
  start: MarchStart;
  keyframes: readonly MarchSegmentFrames[];
  trace?: MarchTrace;
  pendingDraws: number;
  /** 其中来自当前牌库的张数上限。洗回时，旧牌库已经耗尽。 */
  currentDeck: number;
}

/** 会话令牌为对象身份。batch 记录最近追加的锚定批，各段持有自己的回合与摸牌。 */
interface MarchSession {
  playback: AbortController;
  batch: number;
  legs: MarchLeg[];
  startTile: number | undefined;
  roads: {
    svg: SVGSVGElement;
    segment: MarchSegmentFrames;
    animation: Animation;
    order?: Animation;
    arrival: number;
  }[];
  travel?: { animation: Animation; points: MarchPoint[]; sync?: () => void };
}
const sessions = new Map<string, MarchSession>();
/** 持牌与牌库已揭晓的路段。终局重排仍使用原事件，沿途回执继续随棋子过格。 */
const revealedDraws = new WeakSet<MarchStart>();
let marchBatch = 0;

function clearRoads(session: MarchSession): void {
  for (const { svg, animation, order } of session.roads) {
    animation.finish();
    animation.cancel();
    if (order) {
      order.finish();
      order.cancel();
    }
    svg.remove();
  }
  session.roads.length = 0;
}

function releaseTravel(session: MarchSession): void {
  if (!session.travel) return;
  const { animation } = session.travel;
  // 同拍交还包装层的 transform。结束并移除填充，避免异步取消再改写落位。
  animation.finish();
  animation.cancel();
  session.travel = undefined;
}

/** 首触和重连都能收回尚未就绪的动画，不能让后续演出等旧棋子的首帧。 */
async function waitForTravel(animation: Animation, signal: AbortSignal): Promise<void> {
  let cancel!: () => void;
  const stopped = new Promise<void>((resolve) => {
    cancel = resolve;
  });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await Promise.race([animation.ready, stopped]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/** 行军交还、对齐或被顶替时，旧会话的在途笔画跟棋子同拍撤下。 */
function clearMarch(moverId: string, reason: MarchEnd, throughTurn?: number): void {
  const session = sessions.get(moverId);
  if (!session) return;
  for (const { trace, start } of session.legs) {
    if (throughTurn !== undefined && start.turn !== undefined && start.turn > throughTurn) continue;
    if (trace) trace.end = { at: performance.now(), reason };
  }
  session.playback.abort();
  releaseTravel(session);
  clearRoads(session);
  sessions.delete(moverId);
  marchPos.delete(moverId);
}

/** 会话表只读查询口(#611 交互锁解绑,ADR-0029 §4):该棋子的行军会话是否仍在途
 *  (未落定)。canAct 的本座位演出锁消费此口——语义化查询,不翻 sessions 内部结构;
 *  落定 = 播完/追帧放完/吸附或边界作废任一路径删会话后,即查即否。 */
export function isMarching(playerId: string): boolean {
  return sessions.has(playerId);
}

/** 点在途国号和点左席共用同一过格入口。只推进到当前合成帧，不对齐终点。 */
export function syncMarchPosition(playerId: string): void {
  const travel = sessions.get(playerId)?.travel;
  if (travel?.sync) travel.sync();
}

/** 查席位时只扣尚未揭晓的手牌，查牌库时合计各席。 */
export function usePendingMarchDraws(playerId?: string): number {
  return useFxStore(({ marching }) => {
    let count = 0;
    for (const id of marching) {
      if (playerId !== undefined && id !== playerId) continue;
      for (const leg of sessions.get(id)!.legs) {
        if (revealedDraws.has(leg.start)) continue;
        count +=
          playerId === undefined ? Math.min(leg.pendingDraws, leg.currentDeck) : leg.pendingDraws;
      }
    }
    return count;
  });
}

/** 同席新回合或应答已能使用旧摸牌，不能再把它当作手牌末尾的一张隐藏。
 *  同一批还可能有之后的行军，按实际回合只交还此前的摸牌。 */
export function reconcileMarchDraws(
  events: readonly GameEvent[],
  players: SeatPresentationState["players"],
): void {
  if (sessions.size === 0) return;
  let changed = false;
  const reveal = (seat: number, throughTurn: number) => {
    const session = sessions.get(players[seat].id);
    if (!session) return;
    for (const { start, pendingDraws } of session.legs) {
      if (start.turn === undefined || start.turn > throughTurn) continue;
      if (pendingDraws === 0 || revealedDraws.has(start)) continue;
      revealedDraws.add(start);
      changed = true;
    }
  };
  // 每个实际回合只有一席行军。反识破可能先于本次行军，决胜拼点则可能在回都之后。
  let nextDrawTurn: number | undefined;
  let lastReshuffle = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    const through = event.turn === nextDrawTurn ? event.turn - 1 : event.turn;
    switch (event.kind) {
      case "jinnangReshuffled":
        if (lastReshuffle < 0) lastReshuffle = i;
        break;
      case "jinnangDrawn":
        if (event.reason !== "turnStart") nextDrawTurn = event.turn;
        break;
      case "turnStarted":
      case "playerBankrupt":
        reveal(eventSeat(players, event), through);
        break;
      case "reactionOpened":
        for (const seat of reactionQueriedOf(event.view)) reveal(seat, through);
        break;
      case "reactionAnswered":
        // 旁观席看不到询问名单，收窗后只按实际打出的牌交还。
        if (event.spentCards) for (const card of event.spentCards) reveal(card.seat, through);
        break;
    }
  }
  if (lastReshuffle >= 0) reshuffleMarchDeck(events.slice(lastReshuffle + 1));
  if (changed || lastReshuffle >= 0)
    useFxStore.setState(({ marching }) => ({ marching: new Set(marching) }));
}

/** 只把最后一次洗回之后实发的己城摸牌计入当前牌库，同一回合跨批拦检时先分给后段。 */
function reshuffleMarchDeck(events: readonly GameEvent[]): void {
  const drawn = new Map<number, number>();
  for (const event of events) {
    if (event.kind === "jinnangDrawn" && event.reason !== "turnStart")
      drawn.set(event.turn, (drawn.get(event.turn) ?? 0) + event.count);
  }
  for (const { legs } of sessions.values()) {
    for (let i = legs.length - 1; i >= 0; i--) {
      const leg = legs[i];
      const { turn } = leg.start;
      const count = turn === undefined ? 0 : (drawn.get(turn) ?? 0);
      leg.currentDeck = Math.min(leg.pendingDraws, count);
      if (turn !== undefined) drawn.set(turn, count - leg.currentDeck);
    }
  }
}

/** 仍在排队的额外回合也要暂藏落点。 */
export function hasMarchTurn(playerId: string, turn: number): boolean {
  return sessions.get(playerId)?.legs.some(({ start }) => start.turn === turn) === true;
}

/** 仅在本次行军仍在途时读取。跨窗的已走路段和同席的额外回合都不计入。 */
export function pendingMarchDraws(playerId: string, turn: number): number {
  return sessions
    .get(playerId)!
    .legs.reduce((count, leg) => count + (leg.start.turn === turn ? leg.pendingDraws : 0), 0);
}

/** 棋子启程前仍占出发格的槽位。 */
export function marchStartTile(playerId: string): number | undefined {
  return sessions.get(playerId)?.startTile;
}

/** 每轮 anchorMarches 开新批。 */
export function openMarchBatch(): void {
  marchBatch++;
}

// C5 取消通道:fxStore.marching 是行军接管的对外投影,投影收缩(resetFx 清场 /
// removeMarching)时按被移除的 id 派发取消——会话作废 + marchPos 清除,在途循环在
// 下个段边界因身份比对失败自终止。selector 订阅:marching 集按身份变更才触发,
// 不随铜钱雨/印章等每次 set 空转。endMarch/顶替/abandon 已先行删除会话,此处对已删
// id 的派发为幂等空转(marching 集是投影,簿记跟随投影对齐,非容错)。
useFxStore.subscribe(
  (s) => s.marching,
  (marching, prev) => {
    for (const id of prev) {
      if (!marching.has(id)) clearMarch(id, "reset");
    }
  },
);

interface MarchPoint {
  anchor: BoardAnchor;
  at: number;
}

function pathFrames(points: MarchPoint[], centers: CityCenters): Keyframe[] {
  const duration = points.at(-1)!.at;
  return points.map(({ anchor, at }) => ({
    transform: translation(anchorPosition(centers, anchor)),
    offset: at / duration,
  }));
}

// 每条已确认的路段共用一个时钟。只有棋子、路迹和当前挂载的读数参与，地图不逐帧重绘。
interface MarchClock {
  elapsed: number;
  effects: Set<(at: number, previous: number) => void>;
}
const clocks = new WeakMap<MarchTimeline, MarchClock>();

/** 动画只插值，不按文档时间自主跑完。中途定位或切页时直接接上已画出的那一帧。 */
export function bindMarchAnimation(timeline: MarchTimeline, animation: Animation) {
  const clock = clocks.get(timeline)!;
  const effect = animation.effect as KeyframeEffect;
  const { delay, duration } = effect.getTiming();
  const start = Number(delay);
  const end = start + Number(duration);
  animation.pause();
  animation.currentTime = clock.elapsed;
  effect.target!.toggleAttribute("data-march-pending", start > clock.elapsed);
  const seek = (at: number, previous: number) => {
    if (at < start || previous >= end) return;
    if (previous < start) effect.target!.removeAttribute("data-march-pending");
    animation.currentTime = at;
  };
  clock.effects.add(seek);
  return () => clock.effects.delete(seek);
}

/** 只采一次已提交给棋子的实际时间，不读布局。 */
function sampleFirstPosition(trace: MarchTrace, animation: Animation, points: MarchPoint[]): void {
  const at = Math.min(Number(animation.currentTime), points.at(-1)!.at);
  const next = points.findIndex((point, index) => index > 0 && point.at >= at);
  const from = points[next - 1];
  const to = points[next];
  trace.firstPosition = {
    at: performance.now(),
    from: from.anchor.tileIndex,
    to: to.anchor.tileIndex,
    fraction: (at - from.at) / (to.at - from.at),
  };
}

/** 命令提交后、sync 渲染前调用(生产入口 = anchorMarches 经 sink.marchBegin):把
 *  mover 放进接管集并锚在提取时烤好的出发槽位。
 *  拦检续行和首尾相接的下一次行军跨批追加，保留在途的位置和未揭晓的摸牌。
 *  已到暂驻城或已为操作落位时，会话已交还，余段从该城另起。 */
export function beginMarch(
  moverId: string,
  keyframes: readonly MarchSegmentFrames[],
  start: MarchStart,
): void {
  const existing = sessions.get(moverId);
  const { pendingDraws = 0 } = start;
  const trace =
    keyframes.length > 0
      ? recordMarch(start.turn, start.tileIndex, keyframes.at(-1)!.to.tileIndex)
      : undefined;
  const leg = { start, keyframes, pendingDraws, currentDeck: pendingDraws, trace };
  if (
    existing &&
    (existing.batch === marchBatch ||
      existing.legs.at(-1)!.keyframes.at(-1)?.to.tileIndex === start.tileIndex)
  ) {
    existing.batch = marchBatch;
    existing.legs.push(leg);
    useFxStore.setState(({ marching }) => ({ marching: new Set(marching) }));
    return;
  }
  if (existing) clearMarch(moverId, "replaced");
  anchorSession(moverId, [leg]);
}

function anchorSession(moverId: string, legs: MarchLeg[]): void {
  const { start } = legs[0];
  sessions.set(moverId, {
    playback: new AbortController(),
    batch: marchBatch,
    legs,
    startTile: start.tileIndex,
    roads: [],
  });
  const anchor = { tileIndex: start.tileIndex, offset: start.offset };
  marchPos.set(moverId, anchor);
  if (typeof document !== "undefined") {
    const token = document.querySelector<HTMLElement>(
      `#bv-tokens [data-token-player="${moverId}"]`,
    );
    if (token)
      token.style.transform = translation(anchorPosition(tokenCenters.get(token)!, anchor));
  }
  useFxStore.setState(({ marching }) => ({ marching: new Set(marching).add(moverId) }));
}

function translation({ x, y }: BoardPos): string {
  return `translate(${x}px, ${y}px)`;
}

/** 城名和步数逐行切换，定位框逐城切换。中途定位、切页或重排都沿用棋子的起步时刻。 */
export function useMarchSteps(timeline: MarchTimeline | undefined, centers?: CityCenters) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!timeline) return;
    const { stops } = timeline;
    const duration = stops.at(-1)!.at;
    const animation = ref.current!.animate(
      stops.map(({ at, tileIndex }, index) => ({
        transform: centers ? translation(centers[tileIndex]) : `translateY(${-100 * index}%)`,
        offset: at / duration,
        easing: "step-end",
      })),
      { duration, fill: "both" },
    );
    const detach = bindMarchAnimation(timeline, animation);
    return () => {
      detach();
      animation.finish();
      animation.cancel();
    };
  }, [timeline, centers]);
  return ref;
}

function positionRoad(
  svg: SVGSVGElement,
  { from, to }: MarchSegmentFrames,
  centers: CityCenters,
  arrival: number,
): Keyframe[] {
  const { d, style, revealFrom, revealTo } = marchRoad([centers[from], centers[to.tileIndex]]);
  for (const [name, value] of Object.entries(style)) svg.style.setProperty(name, value);
  for (const path of svg.querySelectorAll("path")) path.setAttribute("d", d);
  // 纵向经过城匾时仍按城心间的全程计时。只拉伸长轴，保留墨底金芯的笔宽。
  const frames: Keyframe[] = [{ offset: 0, transform: "scaleX(0)", opacity: 1 }];
  if (revealFrom > 0) frames.push({ offset: revealFrom * arrival, transform: "scaleX(0)" });
  if (revealTo < 1) frames.push({ offset: revealTo * arrival, transform: "scaleX(1)" });
  frames.push(
    { offset: arrival, transform: "scaleX(1)", opacity: 1, easing: Motion.ease.out },
    { offset: 1, transform: "scaleX(1)", opacity: 0.42 },
  );
  return frames;
}

/** 只编排本次确认的路段。尚未起步的笔画长为零，过城后自动转淡。 */
function highlightSegment(
  host: HTMLElement,
  session: MarchSession,
  segment: MarchSegmentFrames,
  centers: CityCenters,
  timeline: MarchTimeline,
  delay: number,
  span: number,
): void {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "bv-fx-svg bv-march-road");
  const strokes = ["road-flow-halo", "road-flow"];
  if (segment.marchOrder) strokes.push("road-flow-order");
  let order: Animation | undefined;
  for (const name of strokes) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", name);
    svg.appendChild(path);
    if (name === "road-flow-order") {
      path.setAttribute("pathLength", "1");
      order = path.animate(
        [{ strokeDashoffset: "0.32" }, { strokeDashoffset: "-0.68", opacity: 0 }],
        { delay, duration: span, easing: Motion.ease.sine, fill: "both" },
      );
      bindMarchAnimation(timeline, order);
    }
  }
  const duration = span + FX.roadFlowMs;
  const arrival = span / duration;
  const frames = positionRoad(svg, segment, centers, arrival);
  host.appendChild(svg);
  const animation = svg.animate(frames, { delay, duration, fill: "both" });
  bindMarchAnimation(timeline, animation);
  session.roads.push({ svg, segment, animation, arrival, order });
}

/** 宿主重排时原位更新笔画和关键帧。保留已走时间，不强制读布局。 */
export function alignMarchLayout(
  id: string,
  token: HTMLElement,
  centers: CityCenters,
  slot: BoardPos,
): void {
  const previous = tokenCenters.get(token);
  tokenCenters.set(token, centers);
  const session = sessions.get(id);
  // 只有在途合成动画独占位移。驻留、预锚和立即落位均在绘制前直接写入对应槽位。
  if (!session?.travel) token.style.transform = translation(slot);
  if (!session || previous === centers) return;
  for (const { svg, segment, animation, arrival } of session.roads)
    (animation.effect as KeyframeEffect).setKeyframes(positionRoad(svg, segment, centers, arrival));
  if (!session.travel) return;
  const { animation, points } = session.travel;
  (animation.effect as KeyframeEffect).setKeyframes(pathFrames(points, centers));
}

/**
 * 行军播放：以确认的每段距离累计抵达时间，路上连续插值，过格才推进读数。
 * - 单写者门(#609):本段 keyframes 必须是现主会话段队列的成员——旧批演出(已被
 *   顶替)或无会话(已被边界作废)在此自终止,不触 DOM、不作收尾(接管归属新主)。
 *   自愈式现场补锚随会话化退役:生产锚定恒先于播放(anchorMarches),无主 = 演出
 *   已作废;同批多段在末段收会话,非末段保持接管衔接下段。
 */
export async function animateMove(
  moverId: string,
  keyframes: readonly MarchSegmentFrames[],
  cues?: MarchCues,
): Promise<void> {
  const session = sessions.get(moverId);
  if (session == null || session.legs[0].keyframes !== keyframes) return;
  const leg = session.legs[0];
  const alive = (): boolean => sessions.get(moverId) === session;
  const leaveCity = (segment: MarchSegmentFrames) => {
    if (segment.cityDraw !== undefined) leg.pendingDraws -= segment.cityDraw.count;
    cues?.depart(segment);
  };
  /** 同席再走时，仍占本次落点。等下一次起步后再释放该格。 */
  const finishLeg = (reason: "complete" | "reduced"): void => {
    if (session.legs.length === 1) return endMarch(moverId, session, reason);
    if (leg.trace) leg.trace.end = { at: performance.now(), reason };
    session.legs.shift();
    clearRoads(session);
    const { start } = session.legs[0];
    if (start.turn !== leg.start.turn) session.startTile = start.tileIndex;
    marchPos.set(moverId, { tileIndex: start.tileIndex, offset: start.offset });
    useFxStore.setState(({ marching }) => ({ marching: new Set(marching) }));
  };
  const depart = (): void => {
    if (session.startTile === undefined) return;
    session.startTile = undefined;
    // 离开第一段后才让同城棋子重新排槽，略收时留在原位。
    useFxStore.setState(({ marching }) => ({ marching: new Set(marching) }));
  };
  // 减少动态效果保留读数与落位，不等渲染帧，也不启动逐格过渡。
  if (typeof document === "undefined" || prefersReducedMotion()) {
    depart();
    for (const [index, segment] of keyframes.entries()) {
      leaveCity(segment);
      cues?.arrive(index);
    }
    finishLeg("reduced");
    return;
  }
  // 等 React 按 marchPos 完成起点定位，再拿节点开始动画。
  await nextFrame(session.playback.signal);
  const token = document.querySelector<HTMLElement>(`#bv-tokens [data-token-player="${moverId}"]`);
  if (!token || !token.isConnected || !alive()) {
    endMarch(moverId, session, "detached");
    return;
  }
  const points: MarchPoint[] = [{ anchor: marchPos.get(moverId)!, at: 0 }];
  const scale = getCatchupScale();
  let duration = 0;
  let maxFrameMs = MARCH.maxFrameMs;
  for (const { distance, to } of keyframes) {
    const ms = scStage((distance / MARCH.speed) * 1000);
    const span = Math.min(MARCH.maxSegMs, Math.max(MARCH.minSegMs, ms));
    duration += span;
    maxFrameMs = Math.min(maxFrameMs, span / 2);
    points.push({ anchor: to, at: duration });
  }
  // 一个已确认路段只有一次起落，过城和转弯都不重启缓动。
  const animation = token.animate(pathFrames(points, tokenCenters.get(token)!), {
    duration,
    fill: "both",
    easing: "linear",
  });
  // WebView 可能在主线程收到 ready 前已合成多格。先让棋子在出发槽位等待读数。
  animation.pause();
  session.travel = { animation, points };
  await waitForTravel(animation, session.playback.signal);
  if (!alive() || !token.isConnected) {
    endMarch(moverId, session, "detached");
    return;
  }
  const readyAt = performance.now();
  const timeline = {
    stops: points.map(({ at, anchor }, index) => ({
      at,
      tileIndex: anchor.tileIndex,
      draw: index < keyframes.length ? keyframes[index].cityDraw?.count : undefined,
    })),
  };
  const clock: MarchClock = { elapsed: 0, effects: new Set() };
  clocks.set(timeline, clock);
  bindMarchAnimation(timeline, animation);
  const centers = tokenCenters.get(token)!;
  const flow = document.getElementById("bv-flow");
  if (flow) {
    for (const [index, segment] of keyframes.entries()) {
      const delay = points[index].at;
      highlightSegment(
        flow,
        session,
        segment,
        centers,
        timeline,
        delay,
        points[index + 1].at - delay,
      );
    }
  }
  cues?.start(timeline);

  // 定位只能读取已经交付给棋子的那一帧。追帧时一次仍可交付多格，绝不重复离城。
  let walked = 0;
  const advance = (at: number) => {
    while (alive() && walked < keyframes.length && points[walked + 1].at <= at) {
      const index = walked++;
      marchPos.set(moverId, keyframes[index].to);
      if (flow) session.roads[index].svg.dataset.traversed = "";
      if (index === 0) depart();
      cues?.arrive(index);
      if (walked < keyframes.length) leaveCity(keyframes[walked]);
    }
  };
  session.travel.sync = () => advance(clock.elapsed);
  const motion = motionPreference();
  let previous: number | undefined;
  if (!motion?.matches) {
    await waitForPlayback(
      (finish) => {
        const paint = () => {
          if (!alive() || !token.isConnected) return finish();
          // ready 可能早于首个可绘制帧几秒。常速从首帧原位开始，之后仅累计可见帧之间的
          // 时间，长停多出的时间不追补。已有积压的追帧仍按整段实际用时交付。
          const now = Math.max(readyAt, Number(document.timeline.currentTime));
          const first = previous === undefined;
          const elapsed =
            scale > 1
              ? now - readyAt
              : clock.elapsed + (previous === undefined ? 0 : Math.min(maxFrameMs, now - previous));
          previous = now;
          const before = clock.elapsed;
          clock.elapsed = Math.min(duration, elapsed);
          for (const seek of clock.effects) seek(clock.elapsed, before);
          if (first) {
            if (leg.trace) {
              leg.trace.playback = {
                readyAt,
                startTime: scale > 1 ? readyAt : now,
                scale,
                stops: points.map(({ at }) => at),
              };
              sampleFirstPosition(leg.trace, animation, points);
            }
            leaveCity(keyframes[0]);
          }
          advance(clock.elapsed);
          if (walked === keyframes.length || !alive()) return finish();
          frame = requestAnimationFrame(paint);
        };
        let frame = requestAnimationFrame(paint);
        return () => cancelAnimationFrame(frame);
      },
      session.playback.signal,
      motion,
    );
  }
  if (alive() && motion?.matches) {
    if (previous === undefined) leaveCity(keyframes[0]);
    advance(duration);
  }

  if (!alive() || !token.isConnected) {
    endMarch(moverId, session, "detached");
    return;
  }
  token.style.transform = translation(
    anchorPosition(tokenCenters.get(token)!, marchPos.get(moverId)!),
  );
  releaseTravel(session);
  finishLeg(prefersReducedMotion() ? "reduced" : "complete");
}

/** 结束接管:仅会话主人可收尾(顶替/作废后旧循环不得动新主的 marchPos/marching)。
 *  正常收尾(末段)/取消(C5)/边界作废统一走此——先注销会话再 removeMarching,
 *  订阅器对已删会话的派发为幂等空转。 */
function endMarch(moverId: string, session: MarchSession, reason: MarchEnd): void {
  if (sessions.get(moverId) !== session) return;
  clearMarch(moverId, reason);
  useFxStore.getState().removeMarching(moverId);
}

/** 查某一回合时只交还到该次落点，保留已排队的后续行军。整席对齐则直接交还。 */
export function abandonMarch(moverId: string, throughTurn?: number): void {
  const session = sessions.get(moverId);
  clearMarch(moverId, prefersReducedMotion() ? "reduced" : "aligned", throughTurn);
  if (session && throughTurn !== undefined) {
    const later = session.legs.filter(
      ({ start }) => start.turn !== undefined && start.turn > throughTurn,
    );
    if (later.length > 0) return anchorSession(moverId, later);
  }
  useFxStore.getState().removeMarching(moverId);
}

/** 作废全部在途会话(断线重连边界:SnapshotEffects.resetEventFace/dropStalledBatch)
 *  ——「旧演出无因果意义」(ADR-0029 §2/③同族语义);与 #610 的清待播队列共用动作,
 *  本票只清会话,不动队列。 */
export function abandonAllMarches(reason: MarchReset = "reset"): void {
  // 迭代中只删当前 key(Map 语义安全),无需快照数组
  for (const [id, session] of sessions) endMarch(id, session, reason);
}
