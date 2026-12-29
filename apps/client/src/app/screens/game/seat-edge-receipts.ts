import { useSyncExternalStore } from "react";
import {
  boardReadouts,
  readBoardOccupancy,
  type BoardRect,
} from "@app/components/board/board-occupancy";
import { marchStepEnd } from "@app/fx/useMarch";
import type { StrikeCashReceipt } from "@app/fx/city-strike";

type CapitalLoss = NonNullable<StrikeCashReceipt["capitalLoss"]>;
// 扣银浮字可以比城上读数留得更久。保留原回执的显示记录，随最后一处引用一起释放。
const shown = new WeakSet<CapitalLoss>();
const listeners = new Set<() => void>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function markCapitalLossShown(debit: CapitalLoss) {
  if (shown.has(debit)) return;
  shown.add(debit);
  for (const notify of listeners) notify();
}

export function seatEdgeDelta(receipt: StrikeCashReceipt | null | undefined) {
  if (!receipt || (receipt.capitalLoss && shown.has(receipt.capitalLoss))) return undefined;
  return receipt.delta;
}

export function useSeatEdgeDelta(receipt: StrikeCashReceipt | null | undefined) {
  return useSyncExternalStore(subscribe, () => seatEdgeDelta(receipt));
}

const GAP = 2;
const strikeMarks = ".fx-city-delta, .strike-receipt";

/** 已画出的路迹由沙盘占位记录。另给棋子到本格落位前经过上下沿的那一截留位。 */
function reserveMarch(board: Element, rows: HTMLElement[][], obstacles: BoardRect[]) {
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
    for (const row of rows) {
      if (!row.length) continue;
      const { top, bottom, height } = row[0].getBoundingClientRect();
      // 斜向行军只占与这行相交的水平区间，不能把两端之间的整块矩形挡住。
      const low = top - GAP - pawn.bottom;
      const high = bottom + GAP - pawn.top;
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

/** 上下沿各排一行，按座次从左往右试放。放不下的整笔跳过，给后面的短金额留机会。 */
function place(board: Element, rows: HTMLElement[][]) {
  const notes = rows.flat();
  const geometry = readBoardOccupancy(board, notes[0]);
  const { bounds } = geometry;
  const obstacles = [...geometry.occupied, ...boardReadouts(geometry)];
  reserveMarch(board, rows, obstacles);
  for (const mark of board.querySelectorAll(strikeMarks)) {
    if (getComputedStyle(mark).visibility === "visible")
      obstacles.push(mark.getBoundingClientRect());
  }
  obstacles.sort((a, b) => a.left - b.left);
  const positions = new Map<HTMLElement, number>();
  for (const row of rows) {
    let cursor = bounds.left;
    for (const note of row) {
      const { top, width, height } = note.getBoundingClientRect();
      let left = cursor;
      for (const box of obstacles) {
        if (left + width + GAP <= box.left) break;
        if (top + height + GAP <= box.top || top >= box.top + box.height + GAP) continue;
        left = Math.max(left, box.left + box.width + GAP);
      }
      if (
        left + width > bounds.left + bounds.width ||
        top < bounds.top ||
        top + height > bounds.top + bounds.height
      )
        continue;
      positions.set(note, left - bounds.left);
      cursor = left + width + GAP;
    }
  }
  for (const note of notes) {
    const left = positions.get(note);
    note.style.visibility = left === undefined ? "hidden" : "visible";
    if (left !== undefined) note.style.left = `${left}px`;
  }
}

/** 收支在左翼挂载，只读沙盘已有的占位，避免收支和亮牌互相挤动。 */
function watchBoard(board: Element, rows: HTMLElement[][]) {
  const location = board.querySelector("#bv-seat-location");
  if (!location) throw new Error("屏外收支缺少席位定位回执");
  const update = () => place(board, rows);
  const resize = new ResizeObserver(update);
  resize.observe(board);
  resize.observe(location);
  for (const note of rows.flat()) resize.observe(note);
  const changes = new MutationObserver((records) => {
    if (
      records.some(
        ({ attributeName, target }) =>
          attributeName !== "style" ||
          (target as Element).matches(`${strikeMarks}, .public-card-slot, .bv-token`),
      )
    )
      update();
  });
  changes.observe(board, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "class",
      "style",
      "viewBox",
      "data-city-seat-location",
      "data-city-target",
      "data-city-readout",
      "data-city-fire",
      "data-city-reaction-target",
      "data-pressing",
      "data-march-pending",
      "data-traversed",
      "data-march-lifted",
    ],
  });
  update();
  return () => {
    changes.disconnect();
    resize.disconnect();
  };
}

/** 席位格各自通过 Portal 挂载和撤销增量。只有屏外收支存在时才跟踪沙盘。 */
export function observeSeatEdgeReceipts(above: HTMLElement, below: HTMLElement) {
  const board = above.closest(".game-layout")?.querySelector("#board-wrap");
  if (!board) throw new Error("屏外收支缺少沙盘");
  let stop: (() => void) | undefined;
  const refresh = () => {
    if (stop) stop();
    // 先给实际收支留位，剩余空间再显示屏外领跑席的差额。
    const rows = [above, below].map((edge) => [
      ...Array.from(edge.querySelectorAll<HTMLElement>("[data-seat]")).sort(
        (a, b) => Number(a.dataset.seat) - Number(b.dataset.seat),
      ),
      ...edge.querySelectorAll<HTMLElement>("[data-cash-lead]"),
    ]);
    stop = rows.some((row) => row.length > 0) ? watchBoard(board, rows) : undefined;
  };
  const receipts = new MutationObserver(refresh);
  for (const edge of [above, below]) receipts.observe(edge, { childList: true });
  refresh();
  return () => {
    receipts.disconnect();
    if (stop) stop();
  };
}
