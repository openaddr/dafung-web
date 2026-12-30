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
const strikeMarks = ".fx-city-delta, .fx-city-compact, .strike-receipt";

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

/** 上下沿独立排序。决策签、转折款、直接相关席的收付、其余收付、领跑提示。同档大额在前。 */
function priority(note: HTMLElement) {
  if (note.hasAttribute("data-decision")) return 4;
  if (note.hasAttribute("data-cash-shift")) return 3;
  if (note.hasAttribute("data-related")) return 2;
  if (note.hasAttribute("data-cash-lead")) return 0;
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
  plain?: boolean;
  signal?: string;
}

/** 未采用的明细仍可独立测量。先收奖印，再整笔让位给国号与方向，不拆金额。 */
function readings(note: HTMLElement): Reading[] {
  if (!note.hasAttribute("data-amount")) return [{ width: note.getBoundingClientRect().width }];
  const name = note.firstElementChild!.getBoundingClientRect().width;
  const amount = name + note.querySelector(".seat-edge-amount")!.getBoundingClientRect().width;
  const marks = note.querySelector(".city-reward-marks");
  const direction = note.querySelector<HTMLElement>("[data-direction]")!;
  const choices: Reading[] = [];
  if (marks) choices.push({ width: amount + marks.getBoundingClientRect().width });
  choices.push(
    { width: amount, plain: true },
    {
      width: name + direction.getBoundingClientRect().width,
      plain: true,
      signal: direction.dataset.direction,
    },
  );
  return choices;
}

function fitReceipt(
  readings: Reading[],
  lines: number[],
  cursor: number,
  height: number,
  bounds: BoardRect,
  obstacles: BoardRect[],
) {
  if (height > bounds.height) return null;
  for (const reading of readings) {
    for (const top of lines) {
      let left = cursor;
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

function place(board: Element, rows: HTMLElement[][]) {
  const notes = rows.flat();
  const geometry = readBoardOccupancy(board, notes[0]);
  const { bounds } = geometry;
  const { height } = notes[0].getBoundingClientRect();
  const plaques = boardReadouts(geometry);
  const obstacles = [...geometry.occupied, ...plaques];
  const bottom = bounds.top + bounds.height - height;
  const lines = [[bounds.top], [bottom]];
  // 关中图的末排城匾常横贯下沿。只在同侧、贴着这一排城匾上方再试一次。
  const abovePlaques = Math.min(
    ...plaques
      .filter((box) => box.top + box.height + GAP > bottom)
      .map((box) => box.top - GAP - height),
  );
  if (abovePlaques < bottom && abovePlaques >= bounds.top + bounds.height / 2)
    lines[1].push(abovePlaques);
  reserveMarch(board, lines.flat(), height, obstacles);
  for (const mark of board.querySelectorAll(strikeMarks)) {
    if (getComputedStyle(mark).visibility === "visible")
      obstacles.push(mark.getBoundingClientRect());
  }
  obstacles.sort((a, b) => a.left - b.left);
  const positions = new Map<HTMLElement, Reading & { left: number; top: number }>();
  for (const [side, row] of rows.entries()) {
    let choices = lines[side];
    let cursor = bounds.left;
    for (const note of row) {
      const position = fitReceipt(readings(note), choices, cursor, height, bounds, obstacles);
      if (!position) break;
      positions.set(note, position);
      cursor = position.left + position.width + GAP;
      choices = [position.top];
    }
  }
  for (const note of notes) {
    const position = positions.get(note);
    note.style.visibility = position === undefined ? "hidden" : "visible";
    if (!position) continue;
    note.style.left = `${position.left - bounds.left}px`;
    note.style.top = `${position.top - bounds.top}px`;
    note.toggleAttribute("data-plain", position.plain === true);
    if (position.signal === undefined) delete note.dataset.signal;
    else note.dataset.signal = position.signal;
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
    const rows = [above, below].map(orderedNotes);
    stop = rows.some((row) => row.length > 0) ? watchBoard(board, rows) : undefined;
  };
  const receipts = new MutationObserver(refresh);
  for (const edge of [above, below])
    receipts.observe(edge, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-decision", "data-cash-shift", "data-related", "data-amount"],
    });
  refresh();
  return () => {
    receipts.disconnect();
    if (stop) stop();
  };
}
