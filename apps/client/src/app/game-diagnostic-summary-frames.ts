import type { FrameDiagDump } from "./frameDiag";
import { COMMAND, CONNECTION, seat } from "./game-diagnostic-summary-timeline";
import { describeMotion } from "./hooks/use-media-query";

type Time = (at: number) => number;
type Jank = FrameDiagDump["jank"][number];
type PerfCtx = Jank["ctx"];
type FrameWindow = FrameDiagDump["windows"][number];
type FrameScene = NonNullable<FrameWindow["scene"]>;

export interface FrameRow {
  at: number;
  end?: number;
  line: string;
}

export function roundDiagnosticMs(value: number): number {
  return +value.toFixed(1);
}

export function heaviestDiagnosticJank(perf: FrameDiagDump): Jank | null {
  if (perf.worstJank !== undefined) return perf.worstJank;
  // 旧归档只保留卡顿明细，没有全局最大值。
  return perf.jank.reduce<Jank | null>(
    (worst, event) => (worst === null || event.deltaMs > worst.deltaMs ? event : worst),
    null,
  );
}

function context({ marching, coinRains, seals, cashFlies, jinnangLines, pulses }: PerfCtx): string {
  const values = [marching, coinRains, seals, cashFlies, jinnangLines, pulses];
  return values.every((value) => value === 0) ? "0" : values.join("/");
}

function capability(supported: boolean | undefined): string {
  if (supported === undefined) return "能力未记录";
  return supported ? "支持" : "未支持";
}

function scriptDuration(value: number | null): string {
  return value === null ? "?" : String(roundDiagnosticMs(value));
}

function describeOpening({ opening }: FrameDiagDump, time: Time): string[] {
  if (!opening) return [];
  const entry = { first: "首局", again: "再开局", resume: "重进原局" }[opening.entry];
  const at = (value?: number) => (value === undefined ? "?" : time(value));
  const { decision, longestTask } = opening;
  const stages = [
    entry,
    `进入 ${time(opening.enteredAt)}`,
    `挂载 ${at(opening.mountedAt)}`,
    `底板 ${at(opening.boardReadyAt)}`,
    `揭开 ${at(opening.revealedAt)}`,
    `帧回调 ${at(opening.frameAt)}`,
    `候选 ${at(opening.candidatesAt)}`,
    decision ? `可操作 ${time(decision.at)} ${decision.kind}` : "可操作 ?",
    `草选 ${at(opening.selectedAt)}`,
  ];
  if (opening.failedAt !== undefined) stages.push(`失败 ${time(opening.failedAt)}`);
  if (longestTask)
    stages.push(
      `最长任务 ${time(longestTask.startTime)}+${roundDiagnosticMs(longestTask.duration)}`,
    );
  const spans = Object.entries(opening.work).map(
    ([name, { startTime, duration, count }]) =>
      `${name} ${time(startTime)}+${roundDiagnosticMs(duration)}（${count}次）`,
  );
  return [
    "首屏 · " + stages.join(" · "),
    ...(spans.length ? ["首屏各项最长起点+耗时（总次数） · " + spans.join(" · ")] : []),
  ];
}

function renderWindow(window: FrameWindow, time: Time, perf: FrameDiagDump): FrameRow {
  const { t0, t1, frames, omittedFrames, p50, p95, max, longTasks, longTaskMs } = window;
  const long =
    perf.longTaskSupported === false
      ? "-"
      : perf.longTaskSupported === undefined && longTasks === 0
        ? "?"
        : `${longTasks}/${roundDiagnosticMs(longTaskMs)}`;
  const loaf = perf.loafSupported
    ? `${window.loafCount}/${scriptDuration(window.loafScriptMs)}/${roundDiagnosticMs(window.loafStyleLayoutMs)}`
    : "-";
  const start = `${t1 === undefined ? "~" : ""}${time(t0)}`;
  const end = t1 === undefined ? "?" : time(t1);
  const samples = `${frames}/${omittedFrames === undefined ? "?" : omittedFrames}`;
  const distribution = frames === 0 ? "? ? ?" : `${p50} ${p95} ${max}`;
  const jank =
    perf.firstWindow === undefined
      ? ""
      : window.jankCount == null || window.jankMs == null
        ? " ?/?"
        : ` ${window.jankCount}/${window.jankMs}`;
  const over300 = perf.totals === undefined ? "" : `/${window.over300Count ?? "?"}`;
  return {
    at: t0,
    end: t1,
    line: `${start} ${end} ${samples} ${distribution} ${long} ${loaf} ${context(window.ctx)}${jank}${over300}`,
  };
}

function turnText(turn: NonNullable<FrameScene["turn"]>) {
  const phase = turn.phase === "Setup" ? turn.setupPhase : turn.turnPhase;
  return `${turn.round}/${turn.turnNumber} ${turn.phase}/${phase} 行动座${seat(turn.activeIndex)} 决策座${seat(turn.decisionOwner)}`;
}

/** 每类就近选一笔，命令发送和回执按请求号一起取。按时刻重排，保留省略量。 */
function describeScene(scene: FrameScene, peak: Jank, time: Time): string {
  const { pending, connection } = scene;
  const parts = [
    scene.turn ? `起始 ${turnText(scene.turn)}` : "起始回合未记录",
    `待操作 ${pending === undefined ? "未记录" : pending.length ? pending.join("、") : "无挂起选项"}`,
    `连接 ${connection === undefined ? "未记录" : connection === null ? "单机" : CONNECTION[connection]}`,
    `峰值 ${time(peak.t)}`,
  ];
  const selected: { at: number; text: string }[] = [];
  let omitted = scene.omitted;
  function closest<T extends { at: number }>(entries: T[]) {
    return [...entries].sort((a, b) => Math.abs(a.at - peak.t) - Math.abs(b.at - peak.t))[0];
  }
  function take<T extends { at: number }>(entries: T[], label: (entry: T) => string) {
    if (!entries.length) return;
    const entry = closest(entries);
    selected.push({ at: entry.at, text: label(entry) });
    omitted += entries.length - 1;
  }
  const command = closest(scene.commands);
  for (const event of scene.commands) {
    if (event.id !== command.id) {
      omitted++;
      continue;
    }
    const stage =
      event.stage === "sent"
        ? "发送"
        : event.stage === "blocked"
          ? "拦截"
          : event.outcome === "accepted"
            ? "已受理"
            : "被拒绝";
    const log = event.logOffset === undefined ? "" : ` 日志 #${event.logOffset}`;
    selected.push({
      at: event.at,
      text: `命令 #${event.id} ${COMMAND[event.command]} ${stage}${log}`,
    });
  }
  take(scene.turns, turnText);
  take(scene.attacks, ({ card, reason }) => `${card}·${reason}`);
  take(scene.burning, ({ tileIndex }) => `燃烧 格${tileIndex}`);
  take(scene.settlements, ({ source, seats }) => `${source}归账 ${seats}席`);
  for (const { at, text } of selected.sort((a, b) => a.at - b.at))
    parts.push(`${time(at)} ${text}`);
  if (omitted) parts.push(`省略${omitted}条`);
  return parts.join(" · ");
}

function describeDetails({ t0, t1, scene, longestWork }: FrameWindow, time: Time): FrameRow[] {
  const rows: FrameRow[] = [];
  const add = (text: string) => rows.push({ at: t0, end: t1, line: `窗 ${time(t0)} · ${text}` });
  if (scene?.peak) add(describeScene(scene, scene.peak, time));
  if (!longestWork) return rows;
  const work = Object.entries(longestWork).sort((a, b) => b[1].duration - a[1].duration);
  const parts: string[] = [];
  // 等待可能横跨多个窗口，单独取最长的两项，给同步工作留出位置。
  for (const wait of [false, true]) {
    const group = work.filter(([key]) => key.endsWith("Wait") === wait).slice(0, wait ? 2 : 3);
    for (const [key, { startTime, duration, count, totalMs }] of group) {
      const total =
        count === undefined || totalMs === undefined
          ? ""
          : `（${count}次共${roundDiagnosticMs(totalMs)}）`;
      parts.push(
        `${wait ? "等待" : "同步"} ${key} ${time(startTime)}+${roundDiagnosticMs(duration)}${total}`,
      );
    }
  }
  if (work.length > parts.length) parts.push(`省略${work.length - parts.length}项`);
  if (parts.length) add(parts.join(" · "));
  return rows;
}

interface FrameTable {
  name: string;
  columns: string;
  rows: FrameRow[];
  empty: string;
  omitted: number | undefined;
}

function renderTable(table: FrameTable, selected: Set<FrameRow>): string[] {
  const shown = table.rows.filter((row) => selected.has(row)).sort((a, b) => a.at - b.at);
  const omitted = table.omitted === undefined ? "归档省略数未记录" : `归档省略 ${table.omitted}`;
  const selection =
    table.rows.length > 0
      ? `节选 ${shown.length}，省略 ${table.rows.length - shown.length}`
      : table.empty;
  return [
    `${table.name} · ${selection} · ${omitted}`,
    ...(shown.length === 0 ? [] : [table.columns, ...shown.map(({ line }) => line)]),
  ];
}

function distance(row: FrameRow, at: number): number {
  return Math.max(row.at - at, at - (row.end === undefined ? row.at : row.end), 0);
}

export function prepareDiagnosticFrames(
  perf: FrameDiagDump,
  time: Time,
  heaviest: Jank | null,
  hasTimeline: boolean,
) {
  const {
    startedAt,
    stoppedAt,
    loafSupported,
    longTaskSupported,
    initialVisibility,
    visibility,
    omitted,
  } = perf;
  const windows = perf.windows.map((window) => renderWindow(window, time, perf));
  const opening = describeOpening(perf, time);
  const highlights = new Set<FrameRow>();
  const details: FrameRow[] = [];
  const heavy = perf.heavyWindows;
  for (const [window, label] of [
    [perf.worstWindow, "最慢窗"],
    ...(heavy === undefined ? [] : heavy.map((window, i) => [window, `重窗${i + 1}`] as const)),
    [perf.firstWindow, "首窗"],
  ] as const) {
    if (window == null) continue;
    let row = windows.find(({ at, end }) => at === window.t0 && end === window.t1);
    if (row === undefined) {
      row = renderWindow(window, time, perf);
      windows.unshift(row);
    }
    row.line += ` ${label}`;
    if (!highlights.has(row)) details.push(...describeDetails(window, time));
    highlights.add(row);
  }
  const legacyWindows =
    perf.windows.some(({ t1 }) => t1 === undefined) ||
    (perf.windows.length === 0 && perf.timeOrigin === undefined);
  const jankEvents = [...perf.jank];
  let heaviestIndex = -1;
  if (heaviest !== null) {
    heaviestIndex = jankEvents.findIndex(
      ({ t, deltaMs }) => t === heaviest.t && deltaMs === heaviest.deltaMs,
    );
    if (heaviestIndex < 0) {
      heaviestIndex = jankEvents.length;
      jankEvents.push(heaviest);
    }
  }
  const jank = jankEvents.map((event, index) => ({
    at: event.t,
    line: `${time(event.t)} ${roundDiagnosticMs(event.deltaMs)} ${context(event.ctx)} ${index === heaviestIndex ? (perf.worstJank === undefined ? "留存最重" : "本局最重") : "·"}`,
  }));
  const slow = perf.slowFrames.map((entry) => ({
    at: entry.t,
    end: entry.t + entry.durMs,
    line: `${time(entry.t)} ${roundDiagnosticMs(entry.durMs)} ${scriptDuration(entry.scriptMs)} ${roundDiagnosticMs(entry.styleLayoutMs)}`,
  }));
  const visibilityRows =
    visibility === undefined
      ? []
      : visibility.map((entry) => ({
          at: entry.t,
          line:
            entry.type === "first-frame"
              ? `${time(entry.t)} 首帧 ${roundDiagnosticMs(entry.waitMs)}`
              : `${time(entry.t)} ${entry.type === "visible" ? "回前台" : "转后台"} ·`,
        }));
  const frameIntervals =
    highlights.size > 0 || perf.windows.some((window) => window.frames > 0) || jank.length > 0;
  const tables: FrameTable[] = [
    {
      name: "前台帧窗",
      columns:
        "起 止 帧距数/淘汰 p50 p95 最大 长任务数/耗时 LoAF数/脚本/样式布局 演出" +
        (perf.firstWindow === undefined
          ? ""
          : perf.totals === undefined
            ? " 超50ms次数/总时长 标记"
            : " 超50ms次数/总时长/超300ms次数 标记"),
      rows: windows,
      empty: "未采样到窗口",
      omitted: omitted?.windows,
    },
    {
      name: "卡顿（原始帧距>50 ms）",
      columns: "时刻 帧距 演出 标记",
      rows: jank,
      empty: frameIntervals ? "观测 0 条" : "未采样到帧距",
      omitted: omitted?.jank,
    },
    {
      name: "LoAF 慢帧",
      columns: "时刻 耗时 脚本 样式布局",
      rows: slow,
      empty: !loafSupported ? "未支持" : windows.length === 0 ? "未采样到窗口" : "观测 0 条",
      omitted: omitted?.slowFrames,
    },
    {
      name: "前后台",
      columns: "时刻 切换/首帧 首帧等待",
      rows: visibilityRows,
      empty: visibility === undefined ? "未采样" : "观测 0 条",
      omitted: omitted?.visibility,
    },
  ];
  const rows = [...tables.flatMap((table) => table.rows), ...details];
  const worst = heaviestIndex < 0 ? null : jank[heaviestIndex];
  const nearJank =
    heaviest === null
      ? []
      : tables.flatMap(({ rows }) =>
          rows
            .filter((row) => row !== worst && distance(row, heaviest.t) <= 1500)
            .sort((a, b) => distance(a, heaviest.t) - distance(b, heaviest.t))
            .slice(0, 3),
        );
  const recent = [
    ...visibilityRows.slice(hasTimeline ? -6 : -10).reverse(),
    ...windows.slice(hasTimeline ? -14 : -27).reverse(),
    ...jank.slice(hasTimeline ? -10 : -30).reverse(),
    ...slow.slice(hasTimeline ? -6 : -8).reverse(),
  ];

  function render(selected: Set<FrameRow>) {
    const until = stoppedAt === null ? "未停采" : `止于 ${time(stoppedAt)}`;
    let selection = "节选 0 行";
    if (selected.size > 0) {
      const shown = [...selected];
      const from = Math.min(...shown.map(({ at }) => at));
      const to = Math.max(...shown.map(({ at, end }) => (end === undefined ? at : end)));
      selection = `节选 ${time(from)}–${time(to)}，${selected.size} 行`;
    }
    const coverage = `帧诊 ${time(startedAt)} 起，${until} · ${selection}，省略 ${rows.length - selected.size}`;
    const windowBasis = legacyWindows
      ? "帧窗口径 历史滚动（~为估算起点，最近最多 2000 帧距，止点未记，可能重叠）"
      : "帧窗口径 前台非重叠窗（实际起止，帧距按结束时刻入窗）";
    const visibilityStart =
      initialVisibility === undefined
        ? "未记录"
        : initialVisibility === "visible"
          ? "前台"
          : "后台";
    const recovered = heaviestIndex === perf.jank.length ? " · 最重卡顿另有留存" : "";
    const { totals } = perf;
    const shown = details.filter((row) => selected.has(row));
    return {
      coverage,
      lines: [
        ...(perf.motion ? [`动效 · ${describeMotion(perf.motion)}`] : []),
        ...(perf.attacks && perf.attacks.length > 0
          ? [
              "最近攻击 " +
                perf.attacks
                  .slice(-4)
                  .map(({ at, card, reason }) => `${time(at)} ${card}·${reason}`)
                  .join("，"),
            ]
          : []),
        windowBasis + (perf.firstWindow === undefined ? " · 首窗、最慢窗未验" : ""),
        `帧诊单位 ms · 长任务 ${capability(longTaskSupported)} · LoAF ${capability(loafSupported)} · 初始${visibilityStart}${recovered}`,
        [
          heavy === undefined ? "重窗未记录" : `重窗 ${heavy.length} 个`,
          totals === undefined
            ? "前台帧距合计未记录"
            : totals.frames === 0
              ? "未采样到前台帧距"
              : `前台帧距 ${totals.frames} 个 · 超50ms ${totals.jankCount} 次 · 超300ms ${totals.over300Count} 次`,
        ].join(" · "),
        ...opening,
        "演出 行军/铜钱雨/印章/飞钱/锦囊线/光圈，0=全零 · -=不支持 · ?=无样本或未记录",
        ...tables.flatMap((table) => renderTable(table, selected)),
        ...(shown.length
          ? [
              `同窗现场与最长工作 · 窗起点、事件时刻、工作起点+耗时（次数与累计） · 省略 ${details.length - shown.length} 行`,
              ...shown.map(({ line }) => line),
            ]
          : []),
      ],
    };
  }

  return { render, worst, highlights, details, nearJank, recent };
}
