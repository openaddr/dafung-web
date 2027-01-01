import type { WarReportEntry, WarReportReader } from "@dafung/core/protocol/seat-queries";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { pendingWarReportEntry, visibleWarReport } from "./action-visibility";
import type { StrikePlayback } from "./city-strike";
import type { ActionProgress, SeatChange } from "./presentation";
import type { PublicActionGroup } from "./public-actions";

/** 已读行号之间仍未揭晓的条目只会出现在演出尾段。 */
export interface WarReportRead {
  readonly offset: number;
  readonly hidden: readonly number[];
}

function firstIndex(
  rows: readonly WarReportEntry[],
  end: number,
  match: (row: WarReportEntry) => boolean,
) {
  let index = 0;
  while (index < end) {
    const mid = Math.floor((index + end) / 2);
    if (match(rows[mid])) end = mid;
    else index = mid + 1;
  }
  return index;
}

/** 已揭晓的前缀固定上界，只有仍在演出的尾段需要逐笔核对。 */
export function warReportView(
  reader: WarReportReader,
  log: SeatSnapshot["log"],
  groups: readonly PublicActionGroup[],
  playback: StrikePlayback,
  progress: ActionProgress | null,
  changes: readonly SeatChange[],
  winnerPending: boolean,
) {
  const rows = reader.read(log);
  const { broadcastOffsets, victoryOffset } = reader;
  const end = progress
    ? firstIndex(rows, rows.length, pendingWarReportEntry(log, groups, progress, broadcastOffsets))
    : rows.length;
  // 同回合的交易可能有无序号的金额行，待付时从整个实际回合开始核账。
  let firstOffset = winnerPending && victoryOffset !== null ? victoryOffset : log.length;
  let firstTurn = Infinity;
  for (const item of playback.pending) firstTurn = Math.min(firstTurn, item.turn);
  for (const change of changes) {
    if (!change.passed) continue;
    const offset = broadcastOffsets[change.seq + 1];
    if (offset !== undefined) firstOffset = Math.min(firstOffset, offset);
  }
  const prefix =
    firstOffset === log.length && firstTurn === Infinity
      ? end
      : firstIndex(
          rows,
          end,
          ({ offset }) => offset >= firstOffset || log[offset].turn >= firstTurn,
        );
  let tail = rows.slice(prefix, end);
  if (winnerPending && victoryOffset !== null)
    tail = tail.filter(({ offset }) => offset !== victoryOffset);
  if (tail.length) tail = visibleWarReport(tail, log, groups, playback, changes);
  const length = prefix + tail.length;
  const hidden = new Set<number>();
  if (length !== end) {
    let visible = 0;
    for (let i = prefix; visible < tail.length; i++) {
      if (rows[i] === tail[visible]) visible++;
      else hidden.add(rows[i].offset);
    }
  }
  const through = tail.length
    ? tail[tail.length - 1].offset
    : prefix
      ? rows[prefix - 1].offset
      : -1;
  const revealed = (offset: number) => offset <= through && !hidden.has(offset);
  return {
    length,
    lastSeq: broadcastOffsets.length - 1,
    read(previous: WarReportRead | null): WarReportRead {
      if (previous === null) return { offset: through, hidden: [...hidden] };
      // 进度回退不能把读过的行变回未读，也不能覆盖暂时退到队列后方的未读行。
      const missing = previous.hidden.filter((offset) => !revealed(offset));
      for (const offset of hidden) if (offset > previous.offset) missing.push(offset);
      return { offset: Math.max(previous.offset, through), hidden: missing };
    },
    unread(read: WarReportRead | null) {
      if (read === null) return length;
      const past = (row: WarReportEntry) => row.offset > read.offset;
      let count = length - firstIndex(rows, prefix, past) - firstIndex(tail, tail.length, past);
      for (const offset of read.hidden) if (revealed(offset)) count++;
      return count;
    },
    slice(start: number) {
      return start < prefix ? rows.slice(start, prefix).concat(tail) : tail.slice(start - prefix);
    },
  };
}
