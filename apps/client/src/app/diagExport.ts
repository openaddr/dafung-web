import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import { invoke } from "@tauri-apps/api/core";
import { tauriHost } from "./tauri-host";
import { loadArchivedGame } from "./gameLogArchive";
import type { ArchivedGame } from "./game-diagnostic-record";
import { diagnosticResult, diagnosticLogSections, diagnosticField } from "./game-diagnostic-log";
import { diagnosticFocus } from "./game-diagnostic-focus";
import { diagnosticIncidents, diagnosticOverview } from "./game-diagnostic-overview";
import { formatGameDiagnosticSummary } from "./game-diagnostic-summary";
import { checkpointGameDiagnostics } from "./game-diagnostics";
import type {
  GameDiagnosticTimelineDump,
  GameDiagnosticTimelineState,
} from "./game-diagnostic-timeline";
import type { FrameDiagDump } from "./frameDiag";

/** 基线之后只保留组内有变化的字段。连接可从对象变为 null，整组替换。 */
function timelineDetails(timeline: GameDiagnosticTimelineDump) {
  let state = timeline.baseline.state;
  const events = timeline.events.map((event) => {
    if (event.kind !== "state") return event;
    const changes: Record<string, unknown> = {};
    for (const key of Object.keys(event.changes) as (keyof GameDiagnosticTimelineState)[]) {
      if (key === "connection") {
        changes.connection = event.changes.connection;
        continue;
      }
      const before = state[key];
      const next = event.changes[key]!;
      changes[key] = Object.fromEntries(
        Object.entries(next).filter(
          ([name, value]) => JSON.stringify(Reflect.get(before, name)) !== JSON.stringify(value),
        ),
      );
    }
    state = { ...state, ...event.changes };
    return { ...event, changes };
  });
  return { ...timeline, events };
}

function frameDetails(perf: FrameDiagDump) {
  const effects = [
    "marching",
    "coinRains",
    "seals",
    "cashFlies",
    "jinnangLines",
    "pulses",
  ] as const;
  return {
    ...perf,
    jankColumns: ["t", "deltaMs", ...effects],
    jank: perf.jank.map(({ t, deltaMs, ctx }) => [t, deltaMs, ...effects.map((key) => ctx[key])]),
  };
}

/** 大数组一行一条，整段仍可直接交给 JSON 解析器。 */
function jsonSection(data: object): string {
  const fields = Object.entries(data)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => {
      const field = Array.isArray(value)
        ? "[" + value.map((row) => JSON.stringify(row)).join(",\n") + "]"
        : (key === "perf" || key === "timeline") && value !== null
          ? jsonSection(value)
          : JSON.stringify(value);
      return JSON.stringify(key) + ":" + field;
    });
  return "{" + fields.join(",\n") + "}";
}

function diagnosticMetadata(
  { gameId, mode, mapId, appVersion, log, capture, archiveFailures }: ArchivedGame,
  statistics: MatchStatistics | null,
  captureRefreshFailure: string | undefined,
) {
  const timeline = capture?.timeline ?? null;
  const missing: Partial<
    Record<
      | "mapId"
      | "appVersion"
      | "capture"
      | "log"
      | "perf"
      | "frameWindows"
      | "timeline"
      | "statistics",
      string
    >
  > = {};
  if (mapId === null) missing.mapId = "该局未记录地图。";
  if (appVersion === null) missing.appVersion = "该局未记录版本。";
  if (capture === null) missing.capture = "该局未采集客户端现场与运行环境。";
  if (log === null) missing.log = "本机未保存该局的对局日志。";
  if (capture?.perf == null) missing.perf = "本机未保存该局的帧诊。";
  else if (capture.perf.firstWindow === undefined || capture.perf.worstWindow === undefined)
    missing.frameWindows = "旧归档未单存帧窗，首窗、最慢窗未验。";
  if (timeline === null) missing.timeline = "该局未采集客户端时间线。";
  if (statistics === null) missing.statistics = "该局未归档对局统计。";
  return {
    kind: "dafung-diag",
    schemaVersion: 4,
    gameId,
    mode,
    mapId,
    appVersion,
    capturedAt: capture?.capturedAt ?? null,
    exportedAt: Date.now(),
    logSource: log === null ? null : mode === "solo" ? "local-authority" : "room-authority",
    logCapturedAt: log?.capturedAt ?? null,
    device: capture?.device ?? null,
    client: capture?.client ?? null,
    connection: capture?.connection ?? null,
    errors: capture?.errors ?? null,
    archiveFailures,
    captureRefreshFailure,
    missing,
    logCount: log === null ? null : log.lines.length,
    logStartAt: log?.lines[0]?.ts ?? null,
    statistics,
  };
}

export type DiagnosticFileKind = "full" | "focus";

export function formatGameDiagnosticFile(
  game: ArchivedGame,
  refreshFailure?: string,
  kind: DiagnosticFileKind = "full",
): string {
  const { log, capture } = game;
  const report =
    log === null ? { statistics: null, overview: [], audit: null } : diagnosticResult(log.lines);
  const data = diagnosticMetadata(game, report.statistics, refreshFailure);
  const incidents = diagnosticIncidents(game.capture?.timeline);
  const heading = [
    `对局诊断 · ${game.mode === "solo" ? "单机" : "联机"} · 局 ID ${diagnosticField(game.gameId)} · 地图 ${game.mapId === null ? "未知" : diagnosticField(game.mapId)} · 版本 ${game.appVersion === null ? "未知" : diagnosticField(game.appVersion)}`,
    ...Object.values(data.missing),
    ...(refreshFailure === undefined ? [] : [diagnosticField(refreshFailure)]),
    ...report.overview.map(diagnosticField),
    ...diagnosticOverview(game, incidents, kind === "focus").map(diagnosticField),
  ];
  if (kind === "focus")
    return [
      "精简日志 · 仅节选排查所需现场，逐笔核对请用同局「保存完整」。",
      ...heading,
      [
        "时间戳(ms)",
        ...(data.logCapturedAt === null ? [] : [`日志 ${data.logCapturedAt}`]),
        ...(data.capturedAt === null ? [] : [`现场 ${data.capturedAt}`]),
        `导出 ${data.exportedAt}`,
      ].join(" "),
      ...diagnosticFocus(game, incidents),
    ].join("\n");
  return [
    ...heading,
    ...(log === null || !log.lines.length
      ? []
      : [
          `本局保留 ${log.lines.length} 条公开日志。每回合从标出的行号开始，经过与对账逐行对应，从 #0 起。明细按制表符分列，简报和明细内的特殊字符按 JSON 字符串转义。`,
          "对账开头的 @行声明列号、分类、事件名和键名。引用列号的明细按空格分值，依序对应各键。播报表头的点表示嵌套，按 seq 还原顺序。现金只累计附加字段 amount。终局统计见采集明细 statistics。",
          ...diagnosticLogSections(log.lines, report.audit),
        ]),
    "【采集明细】",
    jsonSection({
      ...data,
      perf: capture?.perf == null ? null : frameDetails(capture.perf),
      timeline: capture?.timeline === undefined ? null : timelineDetails(capture.timeline),
    }),
  ].join("\n");
}

async function requireArchivedGame(gameId: string, captureWarning?: string): Promise<ArchivedGame> {
  const record = await loadArchivedGame(gameId);
  if (record === null) {
    const reason = "所选对局的诊断记录已失效。";
    throw new Error(captureWarning === undefined ? reason : `${captureWarning}。${reason}`);
  }
  return record;
}

function captureRefreshFailure(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `当前局现场刷新失败：${detail}`;
}

export async function copyDiagnosticSummary(gameId: string): Promise<void> {
  try {
    await checkpointGameDiagnostics(gameId);
  } catch (error: unknown) {
    throw new Error(captureRefreshFailure(error), { cause: error });
  }
  const text = formatGameDiagnosticSummary(await requireArchivedGame(gameId));
  if (tauriHost() === "android") {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
    return;
  }
  if (typeof navigator.clipboard?.writeText !== "function") {
    throw new Error("当前网页环境无法写入剪贴板。");
  }
  await navigator.clipboard.writeText(text);
}

/** 仅系统选择器取消返回 null。原生端关闭输出流并校验文件后才回传位置和字节数。 */
export async function exportDiagnostics(gameId: string, kind: DiagnosticFileKind = "full") {
  let captureWarning: string | undefined;
  try {
    await checkpointGameDiagnostics(gameId);
  } catch (error: unknown) {
    captureWarning = captureRefreshFailure(error);
  }
  const record = await requireArchivedGame(gameId, captureWarning);
  const version = record.appVersion === null ? "" : `-v${record.appVersion}`;
  const fileName = `dafung-${kind === "focus" ? "focus" : "diag"}-${gameId}${version}.txt`;
  const content = formatGameDiagnosticFile(record, captureWarning, kind);
  const saved = await invoke<{ path: string; bytes: number } | null>(
    "plugin:diagnostic-save|save",
    {
      fileName,
      content,
    },
  );
  return { saved, captureWarning };
}
