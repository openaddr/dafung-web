// 行军播放（ADR-0029）：提取时定格每段城格和偏移。播放只读显示城心，按
// timings.MARCH 以段长定时。城距改变只重投影端点，不改在途会话与当前段时钟。
// 单写者(ADR-0029 不变量②/#609):每枚棋子的视觉位置同一时刻只有一个写入者,归属
// 单位 = per-id 行军会话(sessions:棋子 id → 会话)。会话持令牌与待播段队列:
//   - 同批多段和同一回合的跨批拦检续行都追加进同一会话。
//   - 跨批新行军 = 顶替:撤销旧会话及其等待，新会话直切到自己的出发槽位(禁 glide);
//   - 边界(abandonMarch/abandonAllMarches/resetFx)按 id 作废会话。
// 介质与接管机制(与旧版一致):React 版棋子由 TokenLayer 声明式渲染(ADR-0042 起
// 为 HTML 包装 div,mini-svg 旗面/环原绘),行军期间通过两条机制"接管":
//   ① fxStore.marching(id) → GameScreen 传 BoardView.skipTokenIds → TokenLayer 不再
//      对该棋子做声明式定位(等价旧 updateTokens(engine, skipPlayerId));
//   ② marchPos 模块 Map(棋子 id → 当前段终点锚点):TokenLayer 对"被接管但仍有坐标"的
//      棋子照常渲染(transform 取 marchPos)——行军中任何 store 同步触发的重渲都会
//      把 transform 设为「当前帧目标」,与命令式写入值一致,棋子不会被拽回起点/终点。
// 动画本体命令式:直接改 data-token-player 包装节点的 style.transform +
// transitionDuration(CSS transition 见 board.css .bv-token);HTML transform 过渡由
// 合成器插值,主线程只在段边界参与(ADR-0042 迁层动机)。
import type { Board, BoardPos } from "@dafung/core/engine/board";
import {
  anchorPosition,
  type BoardAnchor,
  type CityCenters,
} from "@app/components/board/board-viewport";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { useGameStore } from "@app/store/gameStore";
import { prefersReducedMotion } from "@app/hooks/use-media-query";
import { useFxStore } from "./fxStore";
import { FX, holdReadout, MARCH, nextFrame } from "./timings";
import type { MarchCues, MarchReadout, MarchSegmentFrames, MarchStart } from "./presentation";
import { lastMarchRoad, marchInspectionOf, sameMarchArrival } from "./presentation";
import { marchRoad } from "./effect-viewport";

/** 当前段的目标锚点，声明式重渲与行军会话共用。 */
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
  useFxStore.setState({
    marchArrival: {
      stage: "restored",
      seat,
      origin,
      tileIndex: path.landIndex,
      lastRoad: lastMarchRoad(path),
    },
  });
}

// ── per-id 行军会话(单写者归属单位,#609)──
/** 会话令牌为对象身份。batch 记录最近追加的锚定批，turn 标识实际行军回合。 */
interface MarchSession {
  playback: AbortController;
  batch: number;
  pendingDraws: number;
  turn: number | undefined;
  segments: Array<readonly MarchSegmentFrames[]>;
  startTile: number | undefined;
  roads: { svg: SVGSVGElement; segment: MarchSegmentFrames }[];
  step?: { from: BoardAnchor; started: number; duration: number };
}
const sessions = new Map<string, MarchSession>();
let marchBatch = 0;

function clearRoads(session: MarchSession): void {
  for (const { svg } of session.roads) svg.remove();
  session.roads.length = 0;
}

/** 行军交还、对齐或被顶替时，旧会话的在途笔画跟棋子同拍撤下。 */
function clearMarch(moverId: string): void {
  const session = sessions.get(moverId);
  if (!session) return;
  session.playback.abort();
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

/** 同席连续行动时，新回合已可出牌，沿途所得也须按真实牌位立即开放。 */
export function usePendingMarchDraws(playerId: string): number {
  const playingCards = useGameStore(
    ({ seatView }) =>
      seatView !== null &&
      seatView.jinnang !== null &&
      seatView.snapshot.players[seatView.seat].id === playerId,
  );
  return useFxStore(({ marching }) => {
    if (playingCards || !marching.has(playerId)) return 0;
    return sessions.get(playerId)!.pendingDraws;
  });
}

/** 同席可能有多个历史回合，只有已接管且尚未落定的这一回合要暂藏落点。 */
export function marchTurn(playerId: string): number | undefined {
  return sessions.get(playerId)?.turn;
}

/** 棋子启程前仍占出发格的槽位。 */
export function marchStartTile(playerId: string): number | undefined {
  return sessions.get(playerId)?.startTile;
}

/** 每轮 anchorMarches 开新批。跨批只有同一行军的续段可以追加。 */
export function openMarchBatch(): void {
  marchBatch++;
}

// C5 取消通道:fxStore.marching 是行军接管的对外投影,投影收缩(resetFx 清场 /
// removeMarching)时按被移除的 id 派发取消——会话作废 + marchPos 清除,在途循环在
// 下个段边界因身份比对失败自终止。selector 订阅:marching 集按身份变更才触发,
// 不随浮字/印章等每次 set 空转。endMarch/顶替/abandon 已先行删除会话,此处对已删
// id 的派发为幂等空转(marching 集是投影,簿记跟随投影对齐,非容错)。
useFxStore.subscribe(
  (s) => s.marching,
  (marching, prev) => {
    for (const id of prev) {
      if (!marching.has(id) && sessions.has(id)) {
        clearMarch(id);
        cutToken(id);
      }
    }
  },
);

/** 帧时长:匀速(时长 ∝ 距离),夹在 [minSegMs, maxSegMs](旧 animate.ts 的口径)。 */
function segDuration(dist: number): number {
  return Math.min(MARCH.maxSegMs, Math.max(MARCH.minSegMs, (dist / MARCH.speed) * 1000));
}

/** 预锚、顶替、取消和重排都需直切。清掉上一步的时长与负延迟，
 *  待声明式定位提交后再交还默认过渡。已开始下一步的棋子由当前段接管。 */
function cutToken(moverId: string, start?: BoardAnchor): void {
  if (typeof document === "undefined") return;
  const token = document.querySelector<HTMLElement>(`#bv-tokens [data-token-player="${moverId}"]`);
  if (token == null) return;
  token.style.transitionDuration = "";
  token.style.transitionDelay = "";
  token.style.transition = "none";
  if (start) translate(token, anchorPosition(tokenCenters.get(token)!, start));
  const owner = sessions.get(moverId);
  void nextFrame().then(() => {
    if (token.isConnected && sessions.get(moverId) === owner && !owner?.step)
      token.style.transition = "";
  });
}

/** 命令提交后、sync 渲染前调用(生产入口 = anchorMarches 经 sink.marchBegin):把
 *  mover 放进接管集并锚在提取时烤好的出发槽位。
 *  同一回合的拦检续行跨批追加，保留在途的位置和未揭晓的摸牌。
 *  已到暂驻城或已为操作落位时，会话已交还，余段从该城另起。 */
export function beginMarch(
  moverId: string,
  keyframes: readonly MarchSegmentFrames[],
  start: MarchStart,
): void {
  const existing = sessions.get(moverId);
  const { pendingDraws = 0 } = start;
  if (
    existing &&
    (existing.batch === marchBatch || (start.turn !== undefined && start.turn === existing.turn))
  ) {
    existing.batch = marchBatch;
    existing.turn = start.turn;
    existing.segments.push(keyframes);
    existing.pendingDraws += pendingDraws;
    return;
  }
  if (existing) clearMarch(moverId);
  sessions.set(moverId, {
    playback: new AbortController(),
    batch: marchBatch,
    turn: start.turn,
    segments: [keyframes],
    pendingDraws,
    startTile: start.tileIndex,
    roads: [],
  });
  const anchor = { tileIndex: start.tileIndex, offset: start.offset };
  marchPos.set(moverId, anchor);
  cutToken(moverId, anchor);
  useFxStore.getState().addMarching(moverId);
}

function translate(token: HTMLElement, { x, y }: BoardPos): void {
  token.style.transform = `translate(${x}px, ${y}px)`;
}

function positionRoad(
  svg: SVGSVGElement,
  { from, to }: MarchSegmentFrames,
  centers: CityCenters,
): void {
  const { d, style } = marchRoad([centers[from], centers[to.tileIndex]]);
  for (const [name, value] of Object.entries(style)) svg.style.setProperty(name, value);
  for (const path of svg.querySelectorAll("path")) path.setAttribute("d", d);
}

/** 只在本格真正起步时开笔。裁切和棋子共用段时长与缓动，不逐帧测量或写坐标。 */
function highlightSegment(
  session: MarchSession,
  segment: MarchSegmentFrames,
  centers: CityCenters,
  duration: number,
): void {
  const host = document.getElementById("bv-flow");
  if (!host) return;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "bv-fx-svg bv-march-road");
  svg.style.animationDuration = `${duration}ms`;
  svg.style.transitionDuration = `${FX.roadFlowMs}ms`;
  const strokes = ["road-flow-halo", "road-flow"];
  if (segment.marchOrder) strokes.push("road-flow-order");
  for (const name of strokes) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", name);
    if (name === "road-flow-order") path.setAttribute("pathLength", "1");
    svg.appendChild(path);
  }
  positionRoad(svg, segment, centers);
  host.appendChild(svg);
  session.roads.push({ svg, segment });
}

/** 宿主重排时原位更新笔画，CSS 裁切继续走。棋子从新起点沿同一缓动接上已走时间。
 *  仅城距改变时提交起点样式，正常播放仍只在段边界写入。 */
export function alignMarchLayout(id: string, token: HTMLElement, centers: CityCenters): void {
  const previous = tokenCenters.get(token);
  tokenCenters.set(token, centers);
  if (!previous || previous === centers) return;
  const session = sessions.get(id);
  if (session) {
    for (const { svg, segment } of session.roads) positionRoad(svg, segment, centers);
  }
  if (!session?.step) {
    cutToken(id);
    return;
  }
  const { from, started, duration } = session.step;
  const elapsed = performance.now() - started;
  token.style.transitionDelay = "";
  token.style.transition = "none";
  translate(token, anchorPosition(centers, from));
  // 提交无过渡的起点后才写终点，避免浏览器从旧城距下的中间位置再插值。
  void token.offsetWidth;
  token.style.transition = "";
  token.style.transitionDuration = `${duration}ms`;
  token.style.transitionDelay = `-${elapsed}ms`;
  translate(token, anchorPosition(centers, marchPos.get(id)!));
}

/**
 * 行军播放:逐帧消费烤好的 keyframes(不变量①),每帧写 transform;
 * - 段时长 ∝ 帧间距(匀速节奏),常量在 timings.MARCH,现算不烤(保 scStage 缩放);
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
  if (session == null || !session.segments.includes(keyframes)) return;
  // 快答时同一会话直接续行。前段已由本次读数留在棋盘，撤下重复的动态笔画。
  clearRoads(session);
  const alive = (): boolean => sessions.get(moverId) === session;
  const leaveCity = (segment: MarchSegmentFrames) => {
    if (segment.cityDraw !== undefined) session.pendingDraws -= segment.cityDraw.count;
    cues?.depart(segment);
  };
  /** 会话收尾判据:本段 = 段队列末段才收会话;非末段保持接管,衔接同会话下一段。 */
  const endIfLast = (): void => {
    if (session.segments[session.segments.length - 1] !== keyframes) return;
    endMarch(moverId, session);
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
    endIfLast();
    if (!sessions.has(moverId)) cutToken(moverId);
    return;
  }
  // 等 React 把「跳过声明式定位 + marchPos 起点」渲染出来,再拿节点开始动画。
  await nextFrame(session.playback.signal);
  const token = document.querySelector<HTMLElement>(`#bv-tokens [data-token-player="${moverId}"]`);
  if (!token || !token.isConnected || !alive()) {
    endMarch(moverId, session); // 节点失联=无接管可交接,收会话;会话已死则幂等空转
    return;
  }
  token.style.transition = ""; // 锚定直切的内联豁免到此为止,逐帧过渡交还动画
  /** 单帧推进:设置 transitionDuration → 写 transform(命令式)→ 同步 marchPos(供重渲对齐)。
   *  返回本帧结束后动画是否仍存活(会话身份比对:C5 取消/顶替即止)。 */
  const step = async (segment: MarchSegmentFrames): Promise<boolean> => {
    const centers = tokenCenters.get(token)!;
    const from = marchPos.get(moverId)!;
    const to = anchorPosition(centers, segment.to);
    const duration = segDuration(segment.distance);
    session.step = { from, duration, started: performance.now() };
    highlightSegment(session, segment, centers, duration);
    token.style.transitionDuration = `${duration}ms`;
    translate(token, to);
    marchPos.set(moverId, segment.to);
    await holdReadout(duration + MARCH.segSlackMs, session.playback.signal);
    if (!alive() || !token.isConnected) return false;
    session.step = undefined;
    token.style.transitionDelay = "";
    return true;
  };

  for (const [index, seg] of keyframes.entries()) {
    leaveCity(seg);
    // 驿道恒为直线。一格一段，棋子终点含落格槽位，路迹仍连城心。
    if (!(await step(seg))) {
      endMarch(moverId, session);
      return;
    }
    if (index === 0) depart();
    cues?.arrive(index);
  }

  token.style.transitionDuration = "";
  endIfLast();
}

/** 结束接管:仅会话主人可收尾(顶替/作废后旧循环不得动新主的 marchPos/marching)。
 *  正常收尾(末段)/取消(C5)/边界作废统一走此——先注销会话再 removeMarching,
 *  订阅器对已删会话的派发为幂等空转。内联 transitionDuration 无需在此清理:末段
 *  正常收尾已在循环尾清空(animateMove 尾),节点失联路径无可清之面,段中途被外部
 *  作废的脏退场走 abandonMarch 的 cutToken(F6)——会话已被删时本函数按
 *  身份比对空转,不与新主/清理舞步抢写。 */
function endMarch(moverId: string, session: MarchSession): void {
  if (sessions.get(moverId) !== session) return;
  clearMarch(moverId);
  useFxStore.getState().removeMarching(moverId);
}

/** 作废单个行军会话(终局封场收队专用,orchestrator.present 收队路径调用):
 *  anchorMarches 在 play() 拍就把批内全部 tokenMoved 预塞接管,截断后不再播的行军
 *  若不收回,棋子会被 TokenLayer 冻结在起点挂行军金边直到整页 reload。per-id 操作
 *  (#609 会话化前是全局代际一退全退):只作废目标 id,他 id 在途会话不殃及;目标
 *  id 恰有在途动画时,令牌即删,在途循环下个段边界自终止。落位直切:cutToken
 *  清内联过渡残留,棋子直切引擎终态(F6,「吸附落位真直切」的取消侧)。 */
export function abandonMarch(moverId: string): void {
  clearMarch(moverId);
  cutToken(moverId);
  useFxStore.getState().removeMarching(moverId);
}

/** 作废全部在途会话(断线重连边界:SnapshotEffects.resetEventFace/dropStalledBatch)
 *  ——「旧演出无因果意义」(ADR-0029 §2/③同族语义);与 #610 的清待播队列共用动作,
 *  本票只清会话,不动队列。 */
export function abandonAllMarches(): void {
  // 迭代中只删当前 key(Map 语义安全),无需快照数组
  for (const id of sessions.keys()) abandonMarch(id);
}
