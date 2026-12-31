import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { loadArchivedGame } from "./gameLogArchive";
import type { ArchivedGame } from "./game-diagnostic-record";
import { diagnosticLog, diagnosticField } from "./game-diagnostic-log";
import { diagnosticOverview } from "./game-diagnostic-overview";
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

function buildDiagBundle(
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
    schemaVersion: 3,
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
    perf: capture?.perf == null ? null : frameDetails(capture.perf),
    timeline: timeline === null ? null : timelineDetails(timeline),
  };
}

export function formatGameDiagnosticFile(game: ArchivedGame, refreshFailure?: string): string {
  const { log } = game;
  const report =
    log === null ? { statistics: null, overview: [], sections: [] } : diagnosticLog(log.lines);
  const data = buildDiagBundle(game, report.statistics, refreshFailure);
  return [
    `对局诊断 · ${game.mode === "solo" ? "单机" : "联机"} · 局 ID ${diagnosticField(game.gameId)} · 地图 ${game.mapId === null ? "未知" : diagnosticField(game.mapId)} · 版本 ${game.appVersion === null ? "未知" : diagnosticField(game.appVersion)}`,
    ...Object.values(data.missing),
    ...(refreshFailure === undefined ? [] : [diagnosticField(refreshFailure)]),
    ...report.overview.map(diagnosticField),
    ...diagnosticOverview(game).map(diagnosticField),
    ...(log === null || !log.lines.length
      ? []
      : [
          `本局保留 ${log.lines.length} 条公开日志。每回合从标出的行号开始，经过与对账逐行对应，从 #0 起。明细按制表符分列，简报和明细内的特殊字符按 JSON 字符串转义。`,
          "现金只累计附加字段 amount。播报按表头读，按 seq 还原顺序，不能重复入账。终局统计只存于采集明细 statistics。",
          ...report.sections,
        ]),
    "【采集明细】",
    jsonSection(data),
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
  if (isTauri()) {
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
export async function exportDiagnostics(gameId: string) {
  let captureWarning: string | undefined;
  try {
    await checkpointGameDiagnostics(gameId);
  } catch (error: unknown) {
    captureWarning = captureRefreshFailure(error);
  }
  const record = await requireArchivedGame(gameId, captureWarning);
  const version = record.appVersion === null ? "" : `-v${record.appVersion}`;
  const fileName = `dafung-diag-${gameId}${version}.txt`;
  const content = formatGameDiagnosticFile(record, captureWarning);
  const saved = await invoke<{ path: string; bytes: number } | null>(
    "plugin:diagnostic-save|save",
    {
      fileName,
      content,
    },
  );
  return { saved, captureWarning };
}
