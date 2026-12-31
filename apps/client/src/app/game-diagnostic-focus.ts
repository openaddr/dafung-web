import type { LogEvent } from "@dafung/core/engine/model";
import { isDiagnosticIncident, type DiagnosticHistory } from "./game-diagnostic-history";
import { diagnosticField } from "./game-diagnostic-log";
import type { ArchivedGame } from "./game-diagnostic-record";
import {
  heaviestDiagnosticJank,
  prepareDiagnosticFrames,
  roundDiagnosticMs,
} from "./game-diagnostic-summary-frames";
import { formatCapturedScene, prepareDiagnosticTimeline } from "./game-diagnostic-summary-timeline";

const MAX_BRIEFS = 64;
const turnKey = (round: number, turn: number) => `${round}/${turn}`;

const signed = (amount: number) => `${amount >= 0 ? "+" : ""}${amount}两`;

type Occurrences = Map<string, { first: number; last: number; count: number }>;

function record(group: Occurrences, key: string, index: number) {
  const entry = group.get(key);
  if (entry === undefined) group.set(key, { first: index, last: index, count: 1 });
  else {
    entry.last = index;
    entry.count++;
  }
}

/** 每类播报给一个能查原文的行号。一次多城命中有多条播报，不能当作多次出牌、播放或收付。 */
function broadcastIndex(log: LogEvent[]) {
  const common: Occurrences = new Map();
  const cards: Occurrences = new Map();
  const damage: Occurrences = new Map();
  for (const [index, row] of log.entries()) {
    if (row.broadcast === undefined) continue;
    for (const event of row.broadcast) {
      if (event.kind === "jinnangAnnounced") record(cards, event.cardId, index);
      else if (event.kind === "propertyDamaged") {
        const effect =
          event.impact === null ? (event.shieldLoss > 0 ? "仅扣盾" : "无损") : event.impact;
        record(damage, event.origin + "/" + effect, index);
      } else record(common, event.kind, index);
    }
  }
  const lines: string[] = [];
  function list(label: string, group: Occurrences) {
    if (group.size)
      lines.push(
        label +
          " " +
          [...group]
            .map(([key, { count, last }]) => `${diagnosticField(key)}×${count}#${last}`)
            .join(" "),
      );
  }
  list("亮牌", cards);
  list("城伤（来源/结果）", damage);
  list("其余", common);
  if (lines.length) lines.unshift("公开播报×条数#末行（多城分计，非播放次数）");
  return lines;
}

/** 按公开行计频。同一动作可能既有触发又有入账，只有 amount 是实际收付。 */
function frequentBriefs(log: LogEvent[]) {
  const counts: Occurrences = new Map();
  for (const [i, { brief, category, player, amount }] of log.entries()) {
    record(counts, JSON.stringify([brief, category, player, amount]), i);
  }
  const rows = [...counts.values()]
    .filter((row) => row.count >= 3)
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
  if (rows.length === 0) return [];
  return [
    "高频同文简报（最多十项，按行计次，勿与结算重复累计）",
    ...rows.map(({ first, last, count }) => {
      const { brief, amount } = log[first];
      const cash = amount === undefined ? "" : ` 合计${signed(amount * count)}`;
      return `${diagnosticField(brief)} ×${count}${cash}，首#${first} 末#${last}`;
    }),
  ];
}

/** 命令回执按精确行号定位。客户端异常只有观测到的轮、回合，不按服务器时间猜对应动作。 */
function focusLog(log: LogEvent[], turns: Set<string>, offset: number | null) {
  const selected = new Set<number>();
  const spans: string[] = [];
  const add = (i: number) => {
    if (i >= 0 && i < log.length && selected.size < MAX_BRIEFS && log[i].category !== "final")
      selected.add(i);
  };
  if (offset !== null) {
    add(offset);
    add(offset - 1);
    add(offset + 1);
  }
  for (let i = log.length - 1; i >= Math.max(0, log.length - 16); i--) add(i);
  const relevant: number[] = [];
  let start = 0;
  for (let i = 0; i < log.length; i++) {
    const { round, turn, category } = log[i];
    if (category === "header" || category === "victory") add(i);
    if (i === 0 || log[i - 1].round !== round || log[i - 1].turn !== turn) start = i;
    const key = turnKey(round, turn);
    if (!turns.has(key)) continue;
    relevant.push(i);
    if (i === log.length - 1 || log[i + 1].round !== round || log[i + 1].turn !== turn) {
      spans.push(`${key} #${start}–${i}`);
      add(start);
      add(i);
    }
  }
  for (const i of relevant) add(i);
  const lines = [
    ...broadcastIndex(log),
    ...frequentBriefs(log),
    `公开日志 ${log.length} 条，节选 ${selected.size} 条，省略 ${log.length - selected.size} 条。按 #行号 查同局完整日志。轮/回合相同仅表示同期。`,
  ];
  if (offset !== null && offset >= log.length)
    lines.push(`回执所指的 #${offset} 超出本机日志范围。`);
  if (spans.length) lines.push("相关回合 " + spans.join("，"));
  const indices = [...selected].sort((a, b) => a - b);
  let previous = "";
  for (let i = 0; i < indices.length;) {
    const first = indices[i];
    const { round, turn, brief, player, amount } = log[first];
    const key = turnKey(round, turn);
    if (key !== previous) lines.push(key);
    previous = key;
    let next = i + 1;
    while (next < indices.length && indices[next] === indices[next - 1] + 1) {
      const row = log[indices[next]];
      if (
        row.turn !== turn ||
        row.round !== round ||
        row.brief !== brief ||
        row.player !== player ||
        row.amount !== amount ||
        row.category !== log[first].category
      )
        break;
      next++;
    }
    const repeat = next === i + 1 ? "" : `–${indices[next - 1]} ×${next - i}`;
    const cash =
      amount === undefined || next === i + 1 ? "" : `（合计${signed(amount * (next - i))}）`;
    lines.push(`#${first}${repeat} ${diagnosticField(brief)}${cash}`);
    i = next;
  }
  return lines;
}

export function diagnosticFocus(
  { capture, log }: ArchivedGame,
  incidents: DiagnosticHistory["earlier"],
) {
  const lines: string[] = [];
  const turns = new Set<string>();
  for (const { round, turn, last } of incidents) {
    turns.add(turnKey(round, turn));
    if (last !== undefined) turns.add(turnKey(last.round, last.turn));
  }
  const dump = capture?.timeline;
  const perf = capture?.perf;
  const worst = perf == null ? null : heaviestDiagnosticJank(perf);
  let offset: number | null = null;
  if (capture !== null) {
    lines.push("设备 " + diagnosticField(capture.device.ua) + ` · DPR ${capture.device.dpr}`);
    if (dump === undefined) lines.push(diagnosticField(formatCapturedScene(capture)));
  }
  if (dump !== undefined) {
    const shared = perf?.timeOrigin === dump.timeOrigin;
    const at =
      shared && worst !== null && worst.t >= dump.baseline.at && worst.t <= dump.capturedAt
        ? worst.t
        : null;
    if (perf != null && !shared) lines.push("时基不一致或缺失，卡顿无法对齐客户端事件。");
    else if (worst !== null && at === null) lines.push("最重卡顿在可重建的时间线外。");
    if (at !== null) {
      let turn = dump.baseline.state.turn;
      for (const event of dump.events) {
        if (event.at > at) break;
        if (event.kind === "state" && event.changes.turn !== undefined) turn = event.changes.turn;
      }
      turns.add(turnKey(turn.round, turn.turnNumber));
      lines.push(`最重卡顿时在第${turn.round}轮第${turn.turnNumber}回合。`);
    }
    const timeline = prepareDiagnosticTimeline(dump, roundDiagnosticMs, at);
    const indices = new Set<number>();
    if (timeline.operation !== null) {
      for (const i of timeline.operation.anchors) {
        const event = dump.events[i];
        if (event.kind === "command" && "logOffset" in event) offset = event.logOffset;
        indices.add(i);
      }
      for (const i of timeline.operation.steps.slice(0, 4)) indices.add(i);
    }
    for (const i of [...timeline.nearJank, ...timeline.recent.slice(0, 5)]) indices.add(i);
    // 最近一次故障即使已不在末尾，也留前后现场。故障本身已按原因汇总。
    const fault = timeline.errors[0];
    if (fault !== undefined) {
      if (fault > 0) indices.add(fault - 1);
      if (fault + 1 < dump.events.length) indices.add(fault + 1);
    }
    for (const i of indices) if (isDiagnosticIncident(dump.events[i])) indices.delete(i);
    const selected = timeline.render(indices, "delta");
    lines.push(selected.coverage, ...selected.lines.map(diagnosticField));
  }
  if (perf != null) {
    const frames = prepareDiagnosticFrames(perf, roundDiagnosticMs, worst, dump !== undefined);
    const selected = new Set([
      ...frames.highlights,
      ...frames.nearJank,
      ...frames.recent.slice(0, 3),
    ]);
    if (frames.worst !== null) selected.add(frames.worst);
    const excerpt = frames.render(selected);
    lines.push(excerpt.coverage, ...excerpt.lines.map(diagnosticField));
  }
  if (log !== null && log.lines.length > 0) lines.push(...focusLog(log.lines, turns, offset));
  return lines;
}
