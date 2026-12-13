// 令牌行军播放(哑渲染,ADR-0029 不变量①「提取即定格」/#608):keyframes 已在提取
// 拍烤死整条行走序列(起点中心→终点含落格槽位偏移+驿道流光折线,驿道恒直线
// #928/ADR-0044),本模块
// 只做逐帧消费——按 timings.MARCH 现算段时长(匀速 ∝ 距离,保 scStage 缩放)写
// transform,连棋盘对象都不摸(FxSink 签名已编译期禁引擎)。
// 单写者(ADR-0029 不变量②/#609):每枚棋子的视觉位置同一时刻只有一个写入者,归属
// 单位 = per-id 行军会话(sessions:棋子 id → 会话)。会话持令牌与待播段队列:
//   - 同批多段和同一回合的跨批拦检续行都追加进同一会话。
//   - 跨批新行军 = 顶替:撤销旧会话及其等待，新会话直切到自己的出发槽位(禁 glide);
//   - 边界(abandonMarch/abandonAllMarches/resetFx)按 id 作废会话。
// 介质与接管机制(与旧版一致):React 版棋子由 TokenLayer 声明式渲染(ADR-0042 起
// 为 HTML 包装 div,mini-svg 旗面/环原绘),行军期间通过两条机制"接管":
//   ① fxStore.marching(id) → GameScreen 传 BoardView.skipTokenIds → TokenLayer 不再
//      对该棋子做声明式定位(等价旧 updateTokens(engine, skipPlayerId));
//   ② marchPos 模块 Map(棋子 id → 当前帧坐标):TokenLayer 对"被接管但仍有坐标"的
//      棋子照常渲染(transform 取 marchPos)——行军中任何 store 同步触发的重渲都会
//      把 transform 设为「当前帧目标」,与命令式写入值一致,棋子不会被拽回起点/终点。
// 动画本体命令式:直接改 data-token-player 包装节点的 style.transform +
// transitionDuration(CSS transition 见 board.css .bv-token);HTML transform 过渡由
// 合成器插值,主线程只在段边界参与(ADR-0042 迁层动机)。
import type { Board } from "@dafung/core/engine/board";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { useGameStore } from "@app/store/gameStore";
import { prefersReducedMotion } from "@app/hooks/use-media-query";
import { useFxStore } from "./fxStore";
import { FX, holdReadout, MARCH, nextFrame } from "./timings";
import type { MarchCues, MarchReadout, MarchSegmentFrames, MarchStart } from "./presentation";
import { lastMarchRoad, marchInspectionOf, sameMarchArrival } from "./presentation";
import { marchRoad } from "./effect-viewport";

/** 行军接管中的棋子当前坐标(逻辑系)。只在 beginMarch/帧推进时写入,被 TokenLayer 读取。 */
export const marchPos = new Map<string, { x: number; y: number }>();

/** 摘要只还原仍有效的暂驻或已走末段。没有行军会话，也不派发落地效果。 */
export function restoreMarch(
  snapshot: SeatSnapshot,
  board: Board,
  known: MarchReadout | null = null,
): void {
  const path = snapshot.lastMove;
  if (snapshot.phase !== "Playing" || path === null) return;
  const origin = board.positionOf(path.from);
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
      lastRoad: lastMarchRoad(board, path),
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
  roads: SVGSVGElement[];
}
const sessions = new Map<string, MarchSession>();
let marchBatch = 0;

function clearRoads(session: MarchSession): void {
  for (const road of session.roads) road.remove();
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
      if (!marching.has(id)) clearMarch(id);
    }
  },
);

/** 帧时长:匀速(时长 ∝ 距离),夹在 [minSegMs, maxSegMs](旧 animate.ts 的口径)。 */
function segDuration(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  return Math.min(MARCH.maxSegMs, Math.max(MARCH.minSegMs, (dist / MARCH.speed) * 1000));
}

/** 切换点直切(#598 Q2,禁 glide):新会话锚定拍把棋子节点 transition:none 直写新
 *  首帧——.bv-token 的 CSS 过渡与动画内联时长是「乱跳」观感的物理通道,顶替/锚定
 *  切换点焊死;豁免一帧后由回调交还(animateMove 的逐帧写入随后接管)。节点未挂载
 *  (锚定先于 React 渲染接管态)= 无可直写,首渲自会按 marchPos 落位,无过渡可言。 */
function cutTokenTo(moverId: string, start: { x: number; y: number }): void {
  if (typeof document === "undefined") return; // 无 DOM 运行时(bun 单测)无渲染面,同 timings 的环境判定口径
  const token = document.querySelector<HTMLElement>(`#bv-tokens [data-token-player="${moverId}"]`);
  if (token == null) return;
  token.style.transition = "none";
  token.style.transform = `translate(${start.x}px, ${start.y}px)`;
  const owner = sessions.get(moverId);
  void nextFrame().then(() => {
    if (token.isConnected && sessions.get(moverId) === owner) token.style.transition = "";
  });
}

/** 取消路径的落位直切(#609 复审 F6,与 cutTokenTo 同一「豁免-交还」舞步、方向相反):
 *  接管期间 animateMove 逐帧写内联 transitionDuration,段中途被作废时残留值不清,
 *  随后的声明式落位会踩着残留时长滑行——吸附/顶替/边界作废的落位必须真直切
 *  (ADR-0029 §2 禁 glide 的取消侧半边)。先清内联时长再 transition:none 一帧:
 *  React 写入引擎终态 transform 落在无过渡窗内,两拍 rAF 后交还 .bv-token 类默认
 *  过渡。无 DOM 运行时(bun 单测)无渲染面,同本文件既有 typeof document 判定口径。 */
function releaseTokenCut(moverId: string): void {
  if (typeof document === "undefined") return;
  const token = document.querySelector<HTMLElement>(`#bv-tokens [data-token-player="${moverId}"]`);
  if (token == null) return;
  token.style.transitionDuration = "";
  token.style.transition = "none";
  const owner = sessions.get(moverId);
  void nextFrame().then(() => {
    if (token.isConnected && sessions.get(moverId) === owner) token.style.transition = "";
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
  marchPos.set(moverId, { ...start.position });
  cutTokenTo(moverId, start.position);
  useFxStore.getState().addMarching(moverId);
}

/** 只在本格真正起步时开笔。裁切和棋子共用段时长与缓动，不逐帧测量或写坐标。 */
function highlightSegment(
  session: MarchSession,
  { flow, marchOrder }: MarchSegmentFrames,
  duration: number,
): void {
  const host = document.getElementById("bv-flow");
  if (!host) return;
  const { d, style } = marchRoad(flow);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "bv-fx-svg bv-march-road");
  for (const [name, value] of Object.entries(style)) svg.style.setProperty(name, value);
  svg.style.animationDuration = `${duration}ms`;
  svg.style.transitionDuration = `${FX.roadFlowMs}ms`;
  const strokes = ["road-flow-halo", "road-flow"];
  if (marchOrder) strokes.push("road-flow-order");
  for (const name of strokes) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", name);
    path.setAttribute("d", d);
    if (name === "road-flow-order") path.setAttribute("pathLength", "1");
    svg.appendChild(path);
  }
  host.appendChild(svg);
  session.roads.push(svg);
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
    if (!sessions.has(moverId)) releaseTokenCut(moverId);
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
    const { x, y } = segment.points[1];
    const from = marchPos.get(moverId)!; // 会话在册 ⇒ marchPos 在册(收尾路径同拍双删)
    const dur = segDuration(from, { x, y });
    highlightSegment(session, segment, dur);
    token.style.transitionDuration = `${dur / 1000}s`;
    token.style.transform = `translate(${x}px, ${y}px)`;
    marchPos.set(moverId, { x, y });
    await holdReadout(dur + MARCH.segSlackMs, session.playback.signal);
    return alive() && token.isConnected;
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
 *  作废的脏退场走 abandonMarch 的 releaseTokenCut(F6)——会话已被删时本函数按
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
 *  id 恰有在途动画时,令牌即删,在途循环下个段边界自终止。落位直切:releaseTokenCut
 *  清内联过渡残留,棋子直切引擎终态(F6,「吸附落位真直切」的取消侧)。 */
export function abandonMarch(moverId: string): void {
  clearMarch(moverId);
  releaseTokenCut(moverId);
  useFxStore.getState().removeMarching(moverId);
}

/** 作废全部在途会话(断线重连边界:SnapshotEffects.resetEventFace/dropStalledBatch)
 *  ——「旧演出无因果意义」(ADR-0029 §2/③同族语义);与 #610 的清待播队列共用动作,
 *  本票只清会话,不动队列。 */
export function abandonAllMarches(): void {
  // 迭代中只删当前 key(Map 语义安全),无需快照数组
  for (const id of sessions.keys()) abandonMarch(id);
}
