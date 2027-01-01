// 帧诊(帧率诊断,ADR-0047):切入对局即采的极轻性能采样器——真机取证通道,
// 桌面探针(4x CPU 节流)测不到真机体感,本件把「哪类演出卡、卡在哪一层」随诊断包带出来。
// 采样三路:
//   ① rAF 帧距——主线程产帧节奏;合成器/栅格欠债时 Blink 背压会让帧距整体右移
//      (第三波实测:主线程全闲而帧距掉),故帧距分布是「体感流畅度」的一级证据;
//   ② longtask + LoAF(long-animation-frame,Chromium 123+):每个 ≥50ms 慢帧自带
//      script 与 style/layout 耗时拆分——LoAF 有数据即可归因主线程侧(script=演出/
//      React,style/layout=回流);WebView 太老不支持时 capability 如实记 false,
//      「无 LoAF 数据」≠「无卡顿」;
//   ③ 演出上下文——每窗快照 fxStore 计数(行军会话/铜钱雨/印章/铜钱飞行/指示线/金圈),
//      卡顿事件与窗口按上下文聚簇,直接回答「卡的是哪种演出」。
// 纪律(防「为测卡顿引入卡顿」):每帧记一次帧距并更新最大值;LoAF/longtask 只对慢帧
// 回调(天然稀疏);每个前台窗口和卡顿快照读 store(零 DOM 查询);缓冲全有界。
// 时间戳与客户端事件共用 performance.now 相对值，导出附 performance.timeOrigin。
// 对局诊断持有同一局的采样句柄。lastDump 供开发探针读取最近停采会话。
import type { DecisionOptions } from "@dafung/core/protocol/wire";
import type { NetConnection } from "./store/netStore";
import type {
  GameDiagnosticTimelineEvent,
  GameDiagnosticTimelineState,
} from "./game-diagnostic-timeline";
import { readMotion, type MotionReading } from "./hooks/use-media-query";
import type { PressTrace } from "./hooks/use-long-press";

type FrameWork =
  | "localCommand"
  | "snapshotCopy"
  | "botDecision"
  | "gameCommitWait"
  | "fold"
  | "stage"
  | "publish"
  | "archive"
  | "mapLayout"
  | "boardMeasure"
  | "boardOccupancy"
  | "boardPrepare"
  | "terrainWait"
  | "fontWait"
  | "atlasWait"
  | "buildingDecodeWait"
  | "groundDecodeWait"
  | "cityEncodeWait"
  | "cityDecodeWait"
  | "cityPaint"
  | "boardCommitWait"
  | "cardDecodeWait"
  | "cardPaint"
  | "detailCommitWait"
  | "reportCommitWait";
interface WorkTiming {
  startTime: number;
  duration: number;
}
type WorkCount = { count: number; totalMs: number };
type SampledWork = Partial<Record<FrameWork, WorkTiming & WorkCount>>;

/** 同一 WebView 文档内按局区分首局、再开局和原局重进。首次证据不随滚动时间线淘汰。 */
interface OpeningTrace {
  entry: "first" | "again" | "resume";
  enteredAt: number;
  mountedAt?: number;
  boardReadyAt?: number;
  failedAt?: number;
  revealedAt?: number;
  frameAt?: number;
  candidatesAt?: number;
  decision?: { kind: DecisionOptions["kind"]; at: number };
  selectedAt?: number;
  longestTask?: WorkTiming;
  work: SampledWork;
}

interface FrameWindow {
  /** 单位为 performance.now 相对毫秒。新版记录实际起止，历史归档只有估算起点。 */
  t0: number;
  t1?: number;
  visibility?: "visible";
  /** 用于计算分位数的完整帧距样本数。 */
  frames: number;
  /** 超出容量而未参与分位计算的帧距数。 */
  omittedFrames?: number;
  /** 帧距分位与最大值(ms)，无样本时缺失。 */
  p50: number | null;
  p95: number | null;
  max: number | null;
  /** 包括本窗已淘汰样本的超阈次数与完整帧距总和，无样本记 null。 */
  jankCount?: number | null;
  jankMs?: number | null;
  over300Count?: number | null;
  /** longtask 次数与总耗时(ms)。 */
  longTasks: number;
  longTaskMs: number;
  /** LoAF 慢帧数与耗时拆分(ms,累计;loafSupported=false 时恒 0)。 */
  loafCount: number;
  loafScriptMs: number | null;
  loafStyleLayoutMs: number;
  /** 各环节本窗最长耗时、次数和累计耗时。旧档没有次数和累计值。 */
  longestWork?: Partial<Record<FrameWork, WorkTiming & Partial<WorkCount>>>;
  /** 演出上下文快照(fxStore 计数)。 */
  ctx: PerfCtx;
  /** 有卡顿的窗口另存现场，不依赖近期时间线与演出列表的留存范围。 */
  scene?: FrameScene;
}

interface PerfCtx {
  marching: number;
  coinRains: number;
  seals: number;
  cashFlies: number;
  jinnangLines: number;
  pulses: number;
}

/** 卡顿事件:帧距超阈的一帧,现场快照当场冻结。 */
interface JankEvent {
  t: number;
  deltaMs: number;
  ctx: PerfCtx;
}

/** 仅保留耗时最长的脚本入口。原生条目还包含窗口、源地址等，不直接归档。 */
interface ScriptTiming {
  startTime: number;
  duration: number;
  invokerType?: string;
  sourceFunctionName?: string;
  sourceCharPosition?: number;
  forcedStyleAndLayoutDuration?: number;
  pauseDuration?: number;
}

/** LoAF 慢帧个体(最差 50 条,导出后逐帧看拆分)。 */
interface SlowFrame {
  t: number;
  durMs: number;
  scriptMs: number | null;
  styleLayoutMs: number;
  longestScript?: ScriptTiming;
}

type FrameVisibilityEvent =
  | { type: DocumentVisibilityState; t: number }
  | { type: "first-frame"; t: number; waitMs: number };

export type MarchReset = "reset" | "stalled" | "reconnect" | "victory" | "aborted" | "snap";
export type MarchEnd = MarchReset | "complete" | "aligned" | "reduced" | "replaced" | "detached";

/** 只在行军交接和首次采样时记录。时间与卡顿事件共用单调毫秒。 */
export interface MarchTrace {
  turn?: number;
  from: number;
  to: number;
  receivedAt: number;
  playback?: { readyAt: number; startTime: number; scale: number; stops: readonly number[] };
  firstPosition?: { at: number; from: number; to: number; fraction: number };
  end?: { at: number; reason: MarchEnd };
}

interface FrameDiagOmissions {
  windows: number;
  jank: number;
  slowFrames: number;
  visibility: number;
  marches?: number;
}

interface AttackTrace {
  at: number;
  card: string;
  reason:
    | "命中"
    | "接续操作"
    | "减动"
    | "追帧吸附"
    | "查阅或应答"
    | "重新同步"
    | "识破作废"
    | "跨回合选牌";
  motion: MotionReading;
}

type FrameTurn = GameDiagnosticTimelineState["turn"];
type Command = Extract<GameDiagnosticTimelineEvent, { kind: "command" }>;

type TimelineScene = Pick<GameDiagnosticTimelineState, "turn" | "decision" | "connection">;

interface FrameStart {
  turn?: FrameTurn;
  pending?: string[];
  connection?: NetConnection | null;
}

/** 每种操作只留类别或数量。不保留牌名、候选项、目标、房间号或错误正文。 */
function updateStart(current: FrameStart, { turn, decision, connection }: Partial<TimelineScene>) {
  if (turn) current.turn = turn;
  if (connection !== undefined) current.connection = connection === null ? null : connection.status;
  if (!decision) return;
  const pending = [];
  if (decision.pendingLand !== null) pending.push("落格");
  if (decision.capitalChoices !== null) pending.push("选择都城");
  if (decision.choices.length) pending.push(`${decision.choices.length}项选择`);
  if (decision.pendingDebt !== null) pending.push("清偿");
  if (decision.treasureVisitor !== null) pending.push("珍宝交涉");
  if (decision.pendingJinnang !== null) pending.push("锦囊");
  if (decision.pendingSkill !== null) pending.push("发动技能");
  const { reaction } = decision;
  if (reaction !== null)
    pending.push(!reaction.asked ? "旁观应答" : reaction.answered ? "已应答" : "待应答");
  else if (decision.reactionSeq !== null) pending.push("响应窗");
  current.pending = pending;
}

interface FrameScene extends FrameStart {
  turns: (FrameTurn & { at: number })[];
  commands: (Pick<Command, "at" | "id" | "command" | "stage"> & {
    outcome?: "accepted" | "rejected";
    logOffset?: number;
  })[];
  attacks: AttackTrace[];
  burning: { at: number; tileIndex: number }[];
  settlements: { at: number; source: "守城" | "城伤" | "横征"; seats: number }[];
  peak?: JankEvent;
  omitted: number;
}

function newScene(current: FrameStart): FrameScene {
  return {
    ...current,
    turns: [],
    commands: [],
    attacks: [],
    burning: [],
    settlements: [],
    omitted: 0,
  };
}

export interface FrameDiagDump {
  startedAt: number;
  stoppedAt: number | null;
  /** LoAF 能力位(WebView 版本画像;false 时 loaf* 字段恒 0,判读别误读成「无慢帧」)。 */
  loafSupported: boolean;
  windows: FrameWindow[];
  jank: JankEvent[];
  slowFrames: SlowFrame[];
  /** 下列字段仅新版采集提供。历史归档缺失表示未记录。 */
  timeOrigin?: number;
  opening?: OpeningTrace;
  longTaskSupported?: boolean;
  initialVisibility?: DocumentVisibilityState;
  visibility?: FrameVisibilityEvent[];
  marches?: MarchTrace[];
  /** 最近的珍宝比价触点。原生时间戳和定时器回调与卡顿事件共用单调时基。 */
  tradePresses?: PressTrace[];
  motion?: MotionReading;
  attacks?: AttackTrace[];
  worstJank?: JankEvent | null;
  /** 首个有效前台窗、最长帧距所在窗，均含尚未封窗的样本。 */
  firstWindow?: FrameWindow | null;
  worstWindow?: FrameWindow | null;
  /** 首窗、最慢窗以外，超过 50 ms 的原始帧距总时长最大的几个前台窗。 */
  heavyWindows?: FrameWindow[];
  /** 整个前台采集段，含已淘汰的帧距和帧窗。 */
  totals?: { frames: number; jankCount: number; over300Count: number };
  /** 各明细数组未留存的条数，包含另存的帧窗和卡顿。 */
  omitted?: FrameDiagOmissions;
}

/** 帧距直方窗摘要(纯函数,单测锚点):分位 = 升序截取。 */
export function summarizeDeltas(
  deltas: number[],
): Pick<FrameWindow, "frames" | "p50" | "p95" | "max"> {
  if (deltas.length === 0) return { frames: 0, p50: null, p95: null, max: null };
  const sorted = [...deltas].sort((a, b) => a - b);
  const pick = (q: number): number => sorted[Math.floor(sorted.length * q)];
  return {
    frames: sorted.length,
    p50: +pick(0.5).toFixed(1),
    p95: +pick(0.95).toFixed(1),
    max: +sorted[sorted.length - 1].toFixed(1),
  };
}

/** LoAF 的样式布局从 styleAndLayoutStart 算到帧末。脚本内强制布局已计入脚本。 */
export function splitLoaf(entry: {
  startTime: number;
  duration: number;
  styleAndLayoutStart?: number;
  scripts?: readonly ScriptTiming[];
}): Omit<SlowFrame, "t"> {
  let scriptMs = 0;
  let longest: ScriptTiming | undefined;
  const { scripts } = entry;
  if (scripts) {
    for (const script of scripts) {
      scriptMs += script.duration;
      if (!longest || script.duration > longest.duration) longest = script;
    }
  }
  const styleLayoutMs = entry.styleAndLayoutStart
    ? Math.max(0, entry.startTime + entry.duration - entry.styleAndLayoutStart)
    : 0;
  return {
    durMs: entry.duration,
    scriptMs: scripts === undefined ? null : +scriptMs.toFixed(1),
    styleLayoutMs: +styleLayoutMs.toFixed(1),
    ...(longest && {
      longestScript: {
        startTime: longest.startTime,
        duration: longest.duration,
        invokerType: longest.invokerType,
        sourceFunctionName: longest.sourceFunctionName?.slice(0, 100),
        sourceCharPosition: longest.sourceCharPosition,
        forcedStyleAndLayoutDuration: longest.forcedStyleAndLayoutDuration,
        pauseDuration: longest.pauseDuration,
      },
    }),
  };
}

const WINDOW_MS = 5000;
const RAW_CAP = 2000;
const WINDOWS_CAP = 60;
const HEAVY_CAP = 3;
/** 每类事件独立保留，密集连击不能挤掉命令与相位。 */
const SCENE_CAP = 12;
const JANK_CAP = 500;
const SLOW_CAP = 50;
const VISIBILITY_CAP = 120;
const MARCH_CAP = 120;
/** 卡顿判定阈:帧距 >50ms(60fps 一帧 16.7ms,3 倍即体感一顿)。 */
const JANK_MS = 50;

interface WindowHighlights {
  firstWindow: FrameWindow | null;
  worstWindow: FrameWindow | null;
  worstDelta: number;
  ranked: { window: FrameWindow; jankMs: number }[];
  totals: NonNullable<FrameDiagDump["totals"]>;
}

interface DiagSession {
  readContext: () => PerfCtx;
  current: FrameStart;
  scene: FrameScene;
  gameId?: string;
  opening?: OpeningTrace;
  longestWork: SampledWork;
  startedAt: number;
  timeOrigin: number;
  foregroundSince: number | null;
  initialVisibility: DocumentVisibilityState;
  visibility: FrameVisibilityEvent[];
  marches: MarchTrace[];
  tradePresses: PressTrace[];
  attacks: AttackTrace[];
  windowStart: number;
  rafId: number | null;
  timer: ReturnType<typeof setInterval> | null;
  deltas: number[];
  omittedFrames: number;
  windowMax: number;
  jankCount: number;
  jankMs: number;
  over300Count: number;
  highlights: WindowHighlights;
  windows: FrameWindow[];
  jank: JankEvent[];
  worstJank: JankEvent | null;
  slowFrames: SlowFrame[];
  omitted: Required<FrameDiagOmissions>;
  loafSupported: boolean;
  longTaskSupported: boolean;
  obs: { observer: PerformanceObserver; record(entries: PerformanceEntryList): void }[];
  curLoaf: { count: number; scriptMs: number | null; styleLayoutMs: number };
  curLongTasks: { n: number; ms: number };
}

let session: DiagSession | null = null;
let lastDump: FrameDiagDump | null = null;
const previousMatch = new WeakMap<Document, string>();

export function recordOpeningStage(
  gameId: string,
  stage: "mountedAt" | "boardReadyAt" | "failedAt",
) {
  if (session?.gameId === gameId && session.opening) session.opening[stage] ??= performance.now();
}

/** 在布局提交中读取实际开放的入口。候选可供旁观席查看，不等于本席可以选都。 */
export function recordOpeningControls(
  gameId: string,
  candidates: boolean,
  decision: DecisionOptions["kind"] | undefined,
  selected: boolean,
): void {
  if (session?.gameId !== gameId || !session.opening || session.foregroundSince === null) return;
  const trace = session.opening;
  const at = performance.now();
  trace.revealedAt ??= at;
  if (candidates) trace.candidatesAt ??= at;
  if (decision !== undefined) trace.decision ??= { kind: decision, at };
  if (selected) trace.selectedAt ??= at;
}

function summarizeWindow(s: DiagSession, t1: number, highlights: WindowHighlights): FrameWindow {
  const stats = summarizeDeltas(s.deltas);
  const window: FrameWindow = {
    t0: s.windowStart,
    t1,
    visibility: "visible",
    ...stats,
    omittedFrames: s.omittedFrames,
    max: stats.frames === 0 ? null : +s.windowMax.toFixed(1),
    jankCount: stats.frames === 0 ? null : s.jankCount,
    jankMs: stats.frames === 0 ? null : +s.jankMs.toFixed(1),
    over300Count: stats.frames === 0 ? null : s.over300Count,
    longTasks: s.curLongTasks.n,
    longTaskMs: +s.curLongTasks.ms.toFixed(1),
    loafCount: s.curLoaf.count,
    loafScriptMs: s.curLoaf.scriptMs === null ? null : +s.curLoaf.scriptMs.toFixed(1),
    loafStyleLayoutMs: +s.curLoaf.styleLayoutMs.toFixed(1),
    longestWork: { ...s.longestWork },
    ctx: s.readContext(),
  };
  if (s.scene.peak) {
    // 封窗后直接交还旧数组。临时取用只复制当前窗有界的几组公开字段。
    const scene = s.scene;
    window.scene =
      highlights === s.highlights
        ? scene
        : {
            ...scene,
            turns: [...scene.turns],
            commands: [...scene.commands],
            attacks: [...scene.attacks],
            burning: [...scene.burning],
            settlements: [...scene.settlements],
          };
  }
  if (stats.frames > 0) {
    highlights.totals.frames += stats.frames + s.omittedFrames;
    highlights.totals.jankCount += s.jankCount;
    highlights.totals.over300Count += s.over300Count;
    if (highlights.firstWindow === null) highlights.firstWindow = window;
    // 按原始帧距比较，避免四舍五入后并列的窗口和 worstJank 指向不同时间。
    if (highlights.worstWindow === null || s.windowMax > highlights.worstDelta) {
      highlights.worstWindow = window;
      highlights.worstDelta = s.windowMax;
    }
    // 最慢窗随时可能易位。多保留一个候选，取用时再排除当时的最慢窗。
    if (s.jankCount > 0 && highlights.firstWindow !== window) {
      highlights.ranked = [...highlights.ranked, { window, jankMs: s.jankMs }]
        .sort((a, b) => b.jankMs - a.jankMs)
        .slice(0, HEAVY_CAP + 1);
    }
  }
  return window;
}

function appendRecent<T>(entries: T[], entry: T, cap: number): number {
  entries.push(entry);
  if (entries.length <= cap) return 0;
  entries.shift();
  return 1;
}

function sealWindow(s: DiagSession, t1: number): void {
  flushObservers(s);
  s.omitted.windows += appendRecent(s.windows, summarizeWindow(s, t1, s.highlights), WINDOWS_CAP);
  s.windowStart = t1;
  s.scene = newScene(s.current);
  s.deltas.length = 0;
  s.omittedFrames = 0;
  s.windowMax = 0;
  s.jankCount = 0;
  s.jankMs = 0;
  s.over300Count = 0;
  s.curLoaf = { count: 0, scriptMs: 0, styleLayoutMs: 0 };
  s.curLongTasks = { n: 0, ms: 0 };
  s.longestWork = {};
}

function addWork(work: SampledWork, key: FrameWork, startTime: number, duration: number) {
  const previous = work[key];
  const keep = previous && previous.duration >= duration;
  // 整项替换，不能改变采集中已取用的那次记录。
  work[key] = {
    startTime: keep ? previous.startTime : startTime,
    duration: keep ? previous.duration : duration,
    count: previous ? previous.count + 1 : 1,
    totalMs: previous ? previous.totalMs + duration : duration,
  };
}

/** 同局、同一前台段内计时。解码就绪与视图提交的等待单列，不计为脚本执行。 */
export function recordFrameWork(
  gameId: string | undefined,
  work: FrameWork,
  startTime: number,
): void {
  const s = session;
  if (gameId === undefined || s === null || s.gameId !== gameId) return;
  if (s.foregroundSince === null || startTime < s.foregroundSince) return;
  const duration = performance.now() - startTime;
  addWork(s.longestWork, work, startTime, duration);
  // 首画可能晚于首个有效窗。两者均到齐后，只更新正常帧窗。
  if (s.opening && (s.highlights.firstWindow === null || s.opening.frameAt === undefined)) {
    addWork(s.opening.work, work, startTime, duration);
  }
}

/** 异步资源已开始获取。就绪或失败时记录剩余的实际等待，不计为绘制。 */
export function timeFrameWait<T>(
  gameId: string | undefined,
  work: Extract<FrameWork, `${string}Wait`>,
  pending: Promise<T>,
): Promise<T> {
  if (gameId === undefined) return pending;
  const start = performance.now();
  return pending.finally(() => recordFrameWork(gameId, work, start));
}

function observeForeground(
  s: DiagSession,
  type: string,
  recordEntry: (entry: PerformanceEntry) => void,
): void {
  const record = (entries: PerformanceEntryList): void => {
    const { foregroundSince, windowStart } = s;
    if (foregroundSince === null) return;
    for (const entry of entries) {
      // WebView 可以在恢复以后才送达后台观测。按记录的实际时间判断前台归属。
      if (entry.startTime >= foregroundSince && entry.startTime + entry.duration >= windowStart) {
        recordEntry(entry);
      }
    }
  };
  const observer = new PerformanceObserver((list) => record(list.getEntries()));
  observer.observe({ type, buffered: false });
  s.obs.push({ observer, record });
}

function flushObservers(s: DiagSession): void {
  for (const { observer, record } of s.obs) record(observer.takeRecords());
}

function recordVisibility(s: DiagSession, event: FrameVisibilityEvent): void {
  s.omitted.visibility += appendRecent(s.visibility, event, VISIBILITY_CAP);
}

export function recordMarch(
  turn: number | undefined,
  from: number,
  to: number,
): MarchTrace | undefined {
  if (!session) return;
  const trace = { turn, from, to, receivedAt: performance.now() };
  session.omitted.marches += appendRecent(session.marches, trace, MARCH_CAP);
  return trace;
}

export function recordTradePress(trace: PressTrace): void {
  if (session) appendRecent(session.tradePresses, trace, 32);
}

/** 只记已公开的攻击牌，不记录草选、私有手牌或未揭晓的结果。 */
export function recordAttack(card: string, reason: AttackTrace["reason"]) {
  if (!session || session.foregroundSince === null) return;
  const event = { at: performance.now(), card, reason, motion: readMotion() };
  appendRecent(session.attacks, event, 32);
  const { scene } = session;
  scene.omitted += appendRecent(scene.attacks, event, SCENE_CAP);
}

export function recordBurning(tileIndex: number) {
  if (!session || session.foregroundSince === null) return;
  const { scene } = session;
  scene.omitted += appendRecent(scene.burning, { at: performance.now(), tileIndex }, SCENE_CAP);
}

export function recordSettlement(
  source: FrameScene["settlements"][number]["source"],
  seats: number,
) {
  if (!session || session.foregroundSince === null || !seats) return;
  const { scene } = session;
  scene.omitted += appendRecent(
    scene.settlements,
    { at: performance.now(), source, seats },
    SCENE_CAP,
  );
}

function observeScene(s: DiagSession, event: GameDiagnosticTimelineEvent) {
  const { scene, foregroundSince, windowStart } = s;
  const { at } = event;
  if (event.kind === "state") {
    // 后台的状态只作为下一段前台的起点，绝不带入后台事件。
    updateStart(s.current, event.changes);
    if (event.changes.turn && foregroundSince !== null && at >= windowStart)
      scene.omitted += appendRecent(scene.turns, { at, ...event.changes.turn }, SCENE_CAP);
  }
  if (event.kind !== "command" || foregroundSince === null || at < windowStart) return;
  const { id, command, stage } = event;
  scene.omitted += appendRecent(
    scene.commands,
    {
      at,
      id,
      command,
      stage,
      ...(stage === "result" && { outcome: event.outcome }),
      ...("logOffset" in event && { logOffset: event.logOffset }),
    },
    SCENE_CAP,
  );
}

/** 切入对局时开启会话，采集和停采均归本次句柄。 */
export function startFrameDiag(
  readContext: () => PerfCtx,
  gameId?: string,
  initial?: TimelineScene,
): {
  observe(event: GameDiagnosticTimelineEvent): void;
  collect(): FrameDiagDump;
  stop(): FrameDiagDump;
} {
  if (session != null) throw new Error("frameDiag:重复开采(挂载接线 bug)");
  const startedAt = performance.now();
  const entryTypes = globalThis.PerformanceObserver?.supportedEntryTypes;
  const current: FrameStart = {};
  if (initial) updateStart(current, initial);
  const s: DiagSession = {
    readContext,
    current,
    scene: newScene(current),
    gameId,
    longestWork: {},
    startedAt,
    timeOrigin: performance.timeOrigin,
    foregroundSince: null,
    initialVisibility: document.visibilityState,
    visibility: [],
    marches: [],
    tradePresses: [],
    attacks: [],
    windowStart: startedAt,
    rafId: null,
    timer: null,
    deltas: [],
    omittedFrames: 0,
    windowMax: 0,
    jankCount: 0,
    jankMs: 0,
    over300Count: 0,
    highlights: {
      firstWindow: null,
      worstWindow: null,
      worstDelta: 0,
      ranked: [],
      totals: { frames: 0, jankCount: 0, over300Count: 0 },
    },
    windows: [],
    jank: [],
    worstJank: null,
    slowFrames: [],
    omitted: { windows: 0, jank: 0, slowFrames: 0, visibility: 0, marches: 0 },
    loafSupported: entryTypes?.includes("long-animation-frame") === true,
    longTaskSupported: entryTypes?.includes("longtask") === true,
    obs: [],
    curLoaf: { count: 0, scriptMs: 0, styleLayoutMs: 0 },
    curLongTasks: { n: 0, ms: 0 },
  };
  if (gameId !== undefined) {
    const last = previousMatch.get(document);
    s.opening = {
      entry: last === undefined ? "first" : last === gameId ? "resume" : "again",
      enteredAt: startedAt,
      work: {},
    };
    previousMatch.set(document, gameId);
  }
  session = s;

  let last: number | null = null;
  let resumedAt: number | null = null;
  let worstDelta = JANK_MS;
  const loop = () => {
    const now = performance.now();
    if (s.opening?.revealedAt !== undefined) s.opening.frameAt ??= now;
    if (last !== null) {
      const delta = now - last;
      if (s.deltas.length < RAW_CAP) {
        s.deltas.push(delta);
      } else {
        const index = s.omittedFrames % RAW_CAP;
        s.deltas[index] = delta;
        s.omittedFrames++;
      }
      if (delta > JANK_MS) {
        s.jankCount++;
        s.jankMs += delta;
        if (delta > 300) s.over300Count++;
        const event = { t: now, deltaMs: +delta.toFixed(1), ctx: s.readContext() };
        if (delta > s.windowMax) s.scene.peak = event;
        s.omitted.jank += appendRecent(s.jank, event, JANK_CAP);
        if (delta > worstDelta) {
          worstDelta = delta;
          s.worstJank = event;
        }
      }
      s.windowMax = Math.max(s.windowMax, delta);
    } else if (resumedAt !== null) {
      recordVisibility(s, { type: "first-frame", t: now, waitMs: now - resumedAt });
      resumedAt = null;
    }
    last = now;
    s.rafId = requestAnimationFrame(loop);
  };
  const beginForeground = (now: number) => {
    s.foregroundSince = now;
    s.windowStart = now;
    Object.assign(s.scene, s.current);
    s.rafId = requestAnimationFrame(loop);
    s.timer = setInterval(() => sealWindow(s, performance.now()), WINDOW_MS);
  };
  const pauseSampling = () => {
    if (s.rafId !== null) cancelAnimationFrame(s.rafId);
    if (s.timer !== null) clearInterval(s.timer);
    s.rafId = null;
    s.timer = null;
  };
  const onVisibility = () => {
    const state = document.visibilityState;
    const visible = state === "visible";
    if (visible === (s.foregroundSince !== null)) return;
    const now = performance.now();
    recordVisibility(s, { type: state, t: now });
    if (visible) {
      resumedAt = now;
      beginForeground(now);
    } else {
      sealWindow(s, now);
      pauseSampling();
      s.foregroundSince = null;
      last = null;
      resumedAt = null;
    }
  };

  if (s.loafSupported) {
    observeForeground(s, "long-animation-frame", (entry) => {
      const split = splitLoaf(entry);
      s.curLoaf.count++;
      if (split.scriptMs === null) s.curLoaf.scriptMs = null;
      else if (s.curLoaf.scriptMs !== null) s.curLoaf.scriptMs += split.scriptMs;
      s.curLoaf.styleLayoutMs += split.styleLayoutMs;
      s.slowFrames.push({ t: entry.startTime, ...split });
      if (s.slowFrames.length > SLOW_CAP) {
        // 淘汰最短的一条，保留最慢的 50 条。
        let minI = 0;
        for (let i = 1; i < s.slowFrames.length; i++)
          if (s.slowFrames[i].durMs < s.slowFrames[minI].durMs) minI = i;
        s.slowFrames.splice(minI, 1);
        s.omitted.slowFrames++;
      }
    });
  }
  if (s.longTaskSupported) {
    observeForeground(s, "longtask", (entry) => {
      s.curLongTasks.n++;
      s.curLongTasks.ms += entry.duration;
      const opening = s.opening;
      if (opening && (s.highlights.firstWindow === null || opening.frameAt === undefined)) {
        const { startTime, duration } = entry;
        if (!opening.longestTask || duration > opening.longestTask.duration)
          opening.longestTask = { startTime, duration };
      }
    });
  }

  if (s.initialVisibility === "visible") beginForeground(startedAt);
  document.addEventListener("visibilitychange", onVisibility);

  let stopped: FrameDiagDump | null = null;
  return {
    observe: (event) => {
      if (session === s) observeScene(s, event);
    },
    collect: () => stopped ?? dumpSession(s, performance.now(), null),
    stop: () => {
      if (stopped !== null) return stopped;
      const now = performance.now();
      document.removeEventListener("visibilitychange", onVisibility);
      pauseSampling();
      stopped = dumpSession(s, now, now);
      for (const { observer } of s.obs) observer.disconnect();
      session = null;
      lastDump = stopped;
      return stopped;
    },
  };
}

function dumpSession(s: DiagSession, now: number, stoppedAt: number | null): FrameDiagDump {
  flushObservers(s);
  const windows = [...s.windows];
  const omitted = { ...s.omitted };
  const highlights = { ...s.highlights, totals: { ...s.highlights.totals } };
  if (
    s.deltas.length > 0 ||
    s.curLoaf.count > 0 ||
    s.curLongTasks.n > 0 ||
    Object.keys(s.longestWork).length > 0
  ) {
    omitted.windows += appendRecent(windows, summarizeWindow(s, now, highlights), WINDOWS_CAP);
  }
  return {
    startedAt: s.startedAt,
    opening: s.opening && { ...s.opening, work: { ...s.opening.work } },
    stoppedAt,
    loafSupported: s.loafSupported,
    longTaskSupported: s.longTaskSupported,
    timeOrigin: s.timeOrigin,
    initialVisibility: s.initialVisibility,
    visibility: [...s.visibility],
    marches: s.marches.map((trace) => ({ ...trace })),
    tradePresses: s.tradePresses.map((trace) => ({ ...trace })),
    motion: readMotion(),
    attacks: [...s.attacks],
    omitted,
    windows,
    firstWindow: highlights.firstWindow,
    worstWindow: highlights.worstWindow,
    heavyWindows: highlights.ranked
      .filter(({ window }) => window !== highlights.worstWindow)
      .slice(0, HEAVY_CAP)
      .map(({ window }) => window),
    totals: highlights.totals,
    jank: [...s.jank],
    worstJank: s.worstJank,
    slowFrames: [...s.slowFrames],
  };
}

/** 开发探针读取活动缓冲或最近停采会话。 */
export function collectFrameDiag(): FrameDiagDump | null {
  return session === null ? lastDump : dumpSession(session, performance.now(), null);
}
