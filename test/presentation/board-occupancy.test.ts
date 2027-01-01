import { afterAll, beforeAll, expect, it } from "bun:test";
import {
  bindBoardGame,
  commitBoardOccupancy,
  observeBoardOccupancy,
  readBoardOccupancy,
  type BoardOccupancy,
} from "@app/components/board/board-occupancy";
import { startFrameDiag } from "@app/frameDiag";
import { readEffectCounts } from "@app/fx/fxStore";
import { observeSeatEdgeReceipts } from "@app/screens/game/seat-edge-receipts";
import { ensureHappyDom, releaseHappyDom } from "../wiring/happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

function changeLayout(board: Element, change: () => void) {
  return new Promise<void>((resolve) => {
    const changed = new MutationObserver(() => {
      changed.disconnect();
      resolve();
    });
    changed.observe(board, { attributes: true, childList: true, subtree: true });
    change();
  });
}

it("亮牌和受击共用当拍城格，按压与行军后立即避让新位置", async () => {
  const board = document.createElement("section");
  board.innerHTML = `
    <svg id="board"><g id="bv-tiles"><g data-tile="3"></g></g></svg>
    <p id="bv-seat-location"></p>
    <span class="bv-march-road" data-march-pending></span>
    <div class="public-card-slot"></div>`;
  const city = board.querySelector("[data-tile]")!;
  const road = board.querySelector(".bv-march-road")!;
  const slot = board.querySelector(".public-card-slot")!;
  let left = 70;
  city.getBoundingClientRect = () => new DOMRect(left, 40, 60, 68);
  road.getBoundingClientRect = () => new DOMRect(80, 70, 50, 5);
  slot.getBoundingClientRect = () => new DOMRect(120, 0, 100, 32);
  let card!: BoardOccupancy;
  let hit!: BoardOccupancy;
  const stopCard = observeBoardOccupancy(board, "card", (read) => {
    card = read(slot);
  });
  const stopHit = observeBoardOccupancy(board, "strike", (read) => {
    hit = read();
  });
  const diag = startFrameDiag(readEffectCounts, "match");
  const unbind = bindBoardGame(board, "match");
  try {
    expect(card.cities.get(3)!.left).toBe(70);
    expect(card.occupied).toHaveLength(0);
    expect(hit.occupied.map((box) => box.left)).toEqual([120]);
    await changeLayout(board, () => {
      left = 12;
      city.setAttribute("data-pressing", "");
      road.removeAttribute("data-march-pending");
    });
    expect(card.cities).toBe(hit.cities);
    expect(card.occupied.map((box) => box.left)).toEqual([12, 80]);
    expect(hit.occupied.map((box) => box.left)).toEqual([12, 80, 120]);
    expect(diag.collect().opening!.work.boardOccupancy?.count).toBe(1);
    unbind();
    readBoardOccupancy(board);
    expect(diag.collect().opening!.work.boardOccupancy?.count).toBe(1);
  } finally {
    stopCard();
    stopHit();
    diag.stop();
  }
});

it("换窗、选城和新棋子触区都让屏外收支重排，临时光效不改变占位", async () => {
  const board = document.createElement("section");
  board.innerHTML = `
    <svg id="board"><g id="bv-tiles"><g data-tile="2"></g></g></svg>
    <p id="bv-seat-location"></p>
    <div id="bv-fx"></div>`;
  const map = board.querySelector("#board")!;
  let width = 360;
  board.getBoundingClientRect = () => new DOMRect(0, 0, width, 300);
  let current!: BoardOccupancy;
  const stop = observeBoardOccupancy(board, "receipt", (read) => {
    current = read();
  });
  try {
    const original = current;
    await changeLayout(board, () =>
      board.querySelector("#bv-fx")!.append(document.createElement("i")),
    );
    expect(current).toBe(original);
    await changeLayout(board, () => {
      width = 490;
      map.setAttribute("viewBox", "0 0 490 300");
    });
    expect(current.bounds.width).toBe(490);
    board.querySelector("[data-tile]")!.setAttribute("data-city-target", "");
    commitBoardOccupancy(board);
    expect(current.occupied).toHaveLength(1);
    const target = document.createElement("button");
    target.className = "bv-token-target";
    await changeLayout(board, () => board.append(target));
    expect(current.occupied).toHaveLength(2);
    await changeLayout(board, () => target.remove());
    expect(current.occupied).toHaveLength(1);
  } finally {
    stop();
  }
});

it("屏外收支与城格同次改变只测一次沙盘，增删后仍即时就位", async () => {
  const layout = document.createElement("div");
  layout.className = "game-layout";
  layout.innerHTML = `
    <section id="board-wrap">
      <svg id="board"><g id="bv-tiles"><g data-tile="3"></g></g></svg>
      <p id="bv-seat-location"></p>
    </section>
    <aside><span data-seat="1"></span></aside><aside></aside>`;
  const board = layout.querySelector("section")!;
  const [above, below] = layout.querySelectorAll("aside");
  const note = above.querySelector("span")!;
  const city = board.querySelector("[data-tile]")!;
  let reads = 0;
  board.getBoundingClientRect = () => new DOMRect(0, 0, 360, 180);
  note.getBoundingClientRect = () => new DOMRect(0, 0, 64, 16);
  city.getBoundingClientRect = () => {
    reads++;
    return new DOMRect(0, 0, 90, 70);
  };
  const stopStrike = observeBoardOccupancy(board, "strike", (read) => {
    read();
  });
  const stopReceipts = observeSeatEdgeReceipts(above, below);
  try {
    expect(note.style.left).toBe("0px");
    reads = 0;
    await changeLayout(layout, () => {
      city.setAttribute("data-city-target", "");
      note.dataset.amount = "700";
    });
    expect(note.style.left).toBe("92px");
    expect(reads).toBe(1);
    const next = document.createElement("span");
    next.dataset.seat = "2";
    next.getBoundingClientRect = note.getBoundingClientRect;
    await changeLayout(layout, () => below.append(next));
    expect(next.style.top).toBe("164px");
    await changeLayout(layout, () => next.remove());
    expect(note.style.visibility).toBe("visible");
    await changeLayout(layout, () => note.remove());
    reads = 0;
    await changeLayout(layout, () => {
      city.removeAttribute("data-city-target");
      above.append(note);
    });
    expect(note.style.left).toBe("0px");
    expect(reads).toBe(1);
  } finally {
    stopReceipts();
    stopStrike();
  }
});

it("攻城回执换拍时同步交给屏外收支，撤下后停止接收", () => {
  const board = document.createElement("section");
  board.innerHTML = '<svg id="board"></svg><p id="bv-seat-location"></p>';
  let current!: BoardOccupancy;
  const stop = observeBoardOccupancy(board, "receipt", (read) => {
    current = read();
  });
  const before = current;
  let strike!: BoardOccupancy;
  const startStrike = () =>
    observeBoardOccupancy(board, "strike", (read) => {
      strike = read();
    });
  const first = startStrike();
  first();
  stop();
  expect(current).not.toBe(before);
  expect(current.cities).toBe(strike.cities);
  const second = startStrike();
  second();
  expect(current.cities).not.toBe(strike.cities);
});
