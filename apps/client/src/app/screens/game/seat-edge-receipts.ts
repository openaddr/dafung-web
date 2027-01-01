import { useCallback, useSyncExternalStore } from "react";
import {
  boardReadouts,
  commitBoardOccupancy,
  observeBoardOccupancy,
  type BoardOccupancy,
  type BoardRect,
} from "@app/components/board/board-occupancy";
import { marchStepEnd } from "@app/fx/useMarch";
import type { StrikeCashReceipt } from "@app/fx/city-strike";
import type { SeatCashReceipt } from "@app/fx/cash-lead";
import { CASH_COUNT_LARGE_AT } from "@app/fx/seat-cash";

type CapitalLoss = NonNullable<StrikeCashReceipt["capitalLoss"]>;
// 扣银浮字可以比城上读数留得更久。保留原回执的显示记录，随最后一处引用一起释放。
const shown = new WeakSet<CapitalLoss>();
const listeners = new WeakMap<CapitalLoss, Set<() => void>>();

export function markCapitalLossShown(debit: CapitalLoss) {
  if (shown.has(debit)) return;
  shown.add(debit);
  const affected = listeners.get(debit);
  if (affected) for (const notify of affected) notify();
  listeners.delete(debit);
}

export function seatEdgeDelta(receipt: StrikeCashReceipt | null | undefined) {
  if (!receipt || (receipt.capitalLoss && shown.has(receipt.capitalLoss))) return undefined;
  return receipt.delta;
}

export function useSeatEdgeDelta(receipt: StrikeCashReceipt | null | undefined) {
  const debit = receipt?.capitalLoss;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!debit || shown.has(debit)) return () => undefined;
      let affected = listeners.get(debit);
      if (!affected) {
        affected = new Set();
        listeners.set(debit, affected);
      }
      affected.add(notify);
      return () => affected.delete(notify);
    },
    [debit],
  );
  return useSyncExternalStore(subscribe, () => seatEdgeDelta(receipt));
}

/** 同端只够一笔时保住最后一次转折，其次是都城实扣，再取大额。 */
export function edgePayment(rows: SeatCashReceipt[]) {
  const parts = rows.flatMap((row) => row.parts);
  const shift = parts.filter((part) => part.signal).at(-1);
  const debit = parts.find((part) => part.city === "capitalLoss");
  const largest = rows.reduce((a, b) => (Math.abs(a.amount) >= Math.abs(b.amount) ? a : b));
  return {
    amount: shift ? shift.amount : debit ? debit.amount : largest.amount,
    signal: shift?.signal,
    major:
      debit !== undefined ||
      rows.some((row) => row.kind === "trade" || row.kind === "bankruptcy") ||
      Math.abs(largest.amount) >= CASH_COUNT_LARGE_AT,
  };
}

const GAP = 2;
const strikeMarks = ".fx-city-delta, .fx-city-compact";

/** 已画出的路迹由沙盘占位记录。另给棋子到本格落位前经过上下沿的那一截留位。 */
function reserveMarch(board: Element, lines: number[], height: number, obstacles: BoardRect[]) {
  for (const token of board.querySelectorAll<HTMLElement>(".bv-token-marching")) {
    const end = marchStepEnd(token);
    if (!end) continue;
    const matrix = board.querySelector<SVGSVGElement>("#board")!.getScreenCTM();
    if (!matrix) throw new Error("屏外收支缺少沙盘投影");
    const to = new DOMPoint(end.x, end.y).matrixTransform(matrix);
    const from = token.getBoundingClientRect();
    const dx = to.x - from.left;
    const dy = to.y - from.top;
    const pawn = token.querySelector(".bv-pawn")!.getBoundingClientRect();
    for (const top of lines) {
      // 斜向行军只占与这行相交的水平区间，不能把两端之间的整块矩形挡住。
      const low = top - GAP - pawn.bottom;
      const high = top + height + GAP - pawn.top;
      if (Math.max(0, dy) <= low || Math.min(0, dy) >= high) continue;
      const enter = dy === 0 ? 0 : Math.max(0, (dy > 0 ? low : high) / dy);
      const exit = dy === 0 ? 1 : Math.min(1, (dy > 0 ? high : low) / dy);
      obstacles.push({
        top,
        height,
        left: pawn.left + dx * (dx > 0 ? enter : exit),
        width: pawn.width + Math.abs(dx) * (exit - enter),
      });
    }
  }
}

/** 决策签独占左翼。各端先放决策席、转折款、都城实扣与交割，再放相关席、普通款和领跑提示。 */
function priority(note: HTMLElement) {
  if (note.hasAttribute("data-decision")) return 5;
  if (note.hasAttribute("data-cash-shift")) return 4;
  if (note.hasAttribute("data-major")) return 3;
  if (note.hasAttribute("data-related")) return 2;
  if (note.hasAttribute("data-cash-lead")) return note.hasAttribute("data-chasing") ? -1 : 0;
  return 1;
}

function orderedNotes(edge: HTMLElement) {
  return Array.from(edge.querySelectorAll<HTMLElement>("[data-seat]"), (note) => ({
    note,
    rank: priority(note),
    amount: note.dataset.amount === undefined ? 0 : Math.abs(Number(note.dataset.amount)),
    seat: Number(note.dataset.seat),
  }))
    .sort((a, b) => b.rank - a.rank || b.amount - a.amount || a.seat - b.seat)
    .map(({ note }) => note);
}

interface Reading {
  width: number;
  compact?: boolean;
}

/** 未采用的明细仍可独立测量。拥挤时收起次要明细，国号、方向、金额始终一起显示。 */
function readings(note: HTMLElement): Reading[] {
  const full = note.querySelector(".seat-edge-amount");
  if (!full) return [{ width: note.getBoundingClientRect().width }];
  const name = note.firstElementChild!.getBoundingClientRect().width;
  const amount = name + full.getBoundingClientRect().width;
  const principal = note.querySelector("[data-principal]");
  const choices: Reading[] = [{ width: amount }];
  if (principal)
    choices.push({ width: name + principal.getBoundingClientRect().width, compact: true });
  return choices;
}

function fitReceipt(
  readings: Reading[],
  lines: number[],
  height: number,
  bounds: BoardRect,
  obstacles: BoardRect[],
) {
  if (height > bounds.height) return null;
  for (const reading of readings) {
    for (const top of lines) {
      let left = bounds.left;
      for (const box of obstacles) {
        if (left + reading.width + GAP <= box.left) break;
        if (top + height + GAP <= box.top || top >= box.top + box.height + GAP) continue;
        left = Math.max(left, box.left + box.width + GAP);
      }
      if (left + reading.width <= bounds.left + bounds.width) return { ...reading, left, top };
    }
  }
  return null;
}

function place(board: Element, rows: HTMLElement[][], geometry: BoardOccupancy) {
  const notes = rows.flat();
  const { bounds } = geometry;
  const { height } = notes[0].getBoundingClientRect();
  const plaques = boardReadouts(geometry);
  const obstacles = [...geometry.occupied, ...plaques];
  const bottom = bounds.top + bounds.height - height;
  // 每端向内借一行，避开末排城匾。两端的收付不越过中线。
  const step = height + GAP;
  const middle = bounds.top + bounds.height / 2;
  const lines = [[bounds.top], [bottom]];
  if (bounds.top + step + height <= middle) lines[0].push(bounds.top + step);
  if (bottom - step >= middle) lines[1].push(bottom - step);
  const abovePlaques = Math.min(
    ...plaques
      .filter((box) => box.top + box.height + GAP > bottom)
      .map((box) => box.top - GAP - height),
  );
  if (abovePlaques < bottom && abovePlaques >= middle) {
    lines[1].push(abovePlaques);
    if (abovePlaques - step >= middle) lines[1].push(abovePlaques - step);
  }
  reserveMarch(board, lines.flat(), height, obstacles);
  for (const mark of board.querySelectorAll(strikeMarks)) {
    if (getComputedStyle(mark).visibility === "visible")
      obstacles.push(mark.getBoundingClientRect());
  }
  obstacles.sort((a, b) => a.left - b.left);
  const positions = new Map<HTMLElement, Reading & { left: number; top: number }>();
  for (const [side, row] of rows.entries()) {
    for (const note of row) {
      const position = fitReceipt(readings(note), lines[side], height, bounds, obstacles);
      if (!position) continue;
      positions.set(note, position);
      const index = obstacles.findIndex((box) => box.left > position.left);
      obstacles.splice(index < 0 ? obstacles.length : index, 0, { ...position, height });
    }
  }
  for (const note of notes) {
    const position = positions.get(note);
    note.style.visibility = position === undefined ? "hidden" : "visible";
    if (!position) continue;
    note.style.left = `${position.left - bounds.left}px`;
    note.style.top = `${position.top - bounds.top}px`;
    note.toggleAttribute("data-compact", position.compact === true);
  }
}

/** 席位格各自通过 Portal 挂载和撤销增量。只有屏外收支存在时才跟踪沙盘。 */
export function observeSeatEdgeReceipts(above: HTMLElement, below: HTMLElement) {
  const board = above.closest(".game-layout")?.querySelector("#board-wrap");
  if (!board) throw new Error("屏外收支缺少沙盘");
  let rows: HTMLElement[][] = [];
  let resize: ResizeObserver;
  let dirty = true;
  const hasNotes = () => above.childElementCount > 0 || below.childElementCount > 0;
  const receipts = new MutationObserver(() => {
    dirty = true;
    if (!hasNotes()) {
      for (const note of rows.flat()) resize.unobserve(note);
      rows = [];
    }
    commitBoardOccupancy(board, "receipt");
  });
  for (const edge of [above, below])
    receipts.observe(edge, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-decision",
        "data-cash-shift",
        "data-chasing",
        "data-major",
        "data-related",
        "data-amount",
      ],
    });
  const stop = observeBoardOccupancy(
    board,
    "receipt",
    (read, _viewport, observer) => {
      // 两边的变更可能同次提交。先收到沙盘通知时，一并接走 Portal 的增删与优先级变化。
      if (receipts.takeRecords().length || dirty) {
        dirty = false;
        resize = observer;
        const old = rows.flat();
        rows = [above, below].map(orderedNotes);
        const notes = rows.flat();
        for (const note of old) if (!notes.includes(note)) resize.unobserve(note);
        for (const note of notes) if (!old.includes(note)) resize.observe(note);
      }
      if (hasNotes()) place(board, rows, read());
    },
    hasNotes,
  );
  return () => {
    receipts.disconnect();
    for (const note of rows.flat()) resize.unobserve(note);
    stop();
  };
}
