import type { SoundEvent } from "./fx/audio";
import { DiagnosticIncidents, type DiagnosticHistory } from "./game-diagnostic-history";
import { gameArchiveFailureText, type ArchivedGame } from "./game-diagnostic-record";
import { heaviestDiagnosticJank, roundDiagnosticMs } from "./game-diagnostic-summary-frames";
import { AUDIO_END, formatEvent } from "./game-diagnostic-summary-timeline";
import { audioFailureText } from "./game-diagnostic-timeline";
import { soundLabel } from "./screens/sound/sound-catalog";

export function soundOverview(history: DiagnosticHistory) {
  let started = 0;
  let failed = 0;
  for (const stats of Object.values(history.sounds)) {
    started += stats.started;
    failed += stats.ends.failed ?? 0;
  }
  return `本次采集确认音效开播 ${started} 次，失败 ${failed} 次，最多同时播放 ${history.peak} 声。`;
}

function soundRows(history: DiagnosticHistory) {
  const rows = [soundOverview(history)];
  for (const sound of Object.keys(history.sounds) as SoundEvent[]) {
    const { instances, started, ends, shortestGapMs, clips, repeated } = history.sounds[sound]!;
    const parts = [
      `${soundLabel(sound)}（${sound}）记录 ${instances} 个实例`,
      `开播 ${started} 次`,
    ];
    for (const reason of Object.keys(ends) as (keyof typeof ends)[]) {
      parts.push(`${AUDIO_END[reason]} ${ends[reason]} 次`);
    }
    if (shortestGapMs !== null) parts.push(`最短开播间隔 ${roundDiagnosticMs(shortestGapMs)} 毫秒`);
    const recordings = Object.keys(clips).length;
    if (recordings > 0) parts.push(`用过 ${recordings} 条录音，连续同录音 ${repeated} 次`);
    rows.push(parts.join("，") + "。");
  }
  return rows;
}

export function incidentText(
  { event, count, round, turn, last }: DiagnosticHistory["earlier"][number],
  zero: number,
) {
  const first = `第${round}轮第${turn}回合，${roundDiagnosticMs(event.at - zero)} 毫秒，${formatEvent(event)}`;
  if (last === undefined) return first;
  const id = last.id === undefined ? "" : ` #${last.id}`;
  return `${first}。共 ${count} 次，末次在第${last.round}轮第${last.turn}回合，${roundDiagnosticMs(last.at - zero)} 毫秒${id}。`;
}

/** 只在同一故障的首末实例之间按原因去重，最近错误里的原始编号和时间保留在采集明细。 */
export function additionalErrors(capture: ArchivedGame["capture"]) {
  if (capture === null) return [];
  const { timeline, errors } = capture;
  if (timeline === undefined) return [...errors];
  const messages = new Set<string>();
  const earlier = timeline.history?.earlier ?? [];
  for (const event of [...earlier.map((group) => group.event), ...timeline.events]) {
    if (event.kind === "error") messages.add(event.message);
    if (event.kind === "audio" && event.stage === "end" && event.failure !== undefined) {
      messages.add(audioFailureText(event, event.failure));
    }
  }
  return errors.filter(({ message }) => {
    if (messages.has(message)) return false;
    const audio = /^音效 #(\d+) /u.exec(message);
    if (audio === null) return true;
    const instanceId = Number(audio[1]);
    return !earlier.some(
      ({ event, last }) =>
        event.kind === "audio" &&
        event.stage === "end" &&
        event.failure !== undefined &&
        last?.id !== undefined &&
        instanceId >= Math.min(event.instanceId, last.id) &&
        instanceId <= Math.max(event.instanceId, last.id) &&
        audioFailureText({ instanceId, sound: event.sound }, event.failure) === message,
    );
  });
}

export function diagnosticOverview({ capture, archiveFailures }: ArchivedGame): string[] {
  const lines = archiveFailures.map(gameArchiveFailureText);
  if (capture === null) return lines;
  const { client, device, perf, timeline } = capture;
  lines.push(
    `本机座位 ${client.seat}，采集时在第${client.round}轮第${client.turnNumber}回合，${client.interactive ? "可以操作" : "不可操作"}，${client.autopilotOn ? "已托管" : "未托管"}。屏幕 ${device.viewport.w}×${device.viewport.h}。`,
  );
  if (perf !== null) {
    const worst = heaviestDiagnosticJank(perf);
    if (worst !== null)
      lines.push(
        `${perf.worstJank === undefined ? "留存的" : "本次采集"}最大卡顿为 ${roundDiagnosticMs(worst.deltaMs)} 毫秒，位于帧诊时刻 ${roundDiagnosticMs(worst.t)} 毫秒。`,
      );
  }
  if (timeline !== undefined) {
    const { history, events, baseline, omitted } = timeline;
    lines.push(
      `客户端时间线保留最近 ${events.length} 条，省略 ${omitted} 条。下列时刻与时间线 at 一致，单位为毫秒。`,
    );
    if (history === undefined) lines.push("此归档没有整段统计，只能核对留存事件。");
    else if (history.omitted > 0)
      lines.push(`早期异常分组已满，另有 ${history.omitted} 次异常未留明细。`);
    const incidents = new DiagnosticIncidents(Infinity, history?.earlier);
    let turn = baseline.state.turn;
    for (const event of events) {
      if (event.kind === "state" && event.changes.turn !== undefined) turn = event.changes.turn;
      incidents.add(event, turn);
    }
    for (const group of incidents.list()) lines.push(incidentText(group, 0));
  }
  for (const { at, message } of additionalErrors(capture)) {
    lines.push(`近期错误 ${new Date(at).toISOString()} ${message}`);
  }
  if (timeline?.history !== undefined) lines.push(...soundRows(timeline.history));
  return lines;
}
