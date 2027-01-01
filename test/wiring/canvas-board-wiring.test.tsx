// 使用真实棋盘接线，控制解码完成的先后次序。平台替身只控制解码与合成，直接核对可见的城池和驿道。
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { createDice } from "@dafung/core/engine/dice";
import {
  armDebt,
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setDefense,
} from "@dafung/core/engine/planter";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import { SeatInteraction } from "@dafung/core/protocol/seat-interaction";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { useMatchSeats } from "@app/screens/game/match-seats";
import { seatReplicaForTest } from "../online/seat-replica-fixture";
import { finishSetup, makeEngine } from "../guanzhong-opening";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import {
  computeBoardLayout,
  projectBoard,
  type BoardLayout,
} from "@app/components/board/board-viewport";
import { CITY_ART_CELL, CITY_ART_URLS } from "@app/components/board/city-art";
import { prepareBoardArt } from "@app/components/board/board-raster";
import { startFrameDiag } from "@app/frameDiag";
import { readEffectCounts } from "@app/fx/fxStore";
import {
  CITY_ART_BOX,
  TILE_SCALE,
  citySceneOf,
  cityTransform,
} from "@app/components/board/city-scene";
import { TileThumb } from "@app/screens/game/TileThumb";
import { TESTIDS } from "@app/screens/game/testids";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { publicCardsForSnapshot } from "@app/fx/public-cards";
import mapData from "../../packages/core/maps/zhongyuan.json";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

beforeEach(ensureHappyDom);
afterEach(releaseHappyDom);

it("重复校准复用沙盘和座位，城防变化只更新城主", async () => {
  const { createRoot } = await import("react-dom/client");
  const game = finishSetup(makeEngine(42));
  const map = loadMap(guanzhong);
  const root = createRoot(document.createElement("div"));
  const seat = new SeatInteraction<SeatSnapshot>(() => {
    throw new Error("只读校准不能提交命令");
  });
  let current: ReturnType<typeof useMatchSeats>;
  function Seats() {
    current = useMatchSeats(seat.view, map, []);
    return null;
  }
  function calibrate() {
    const { snapshot } = seatReplicaForTest(game, 0);
    seat.publish({
      snapshot,
      seat: 0,
      decisionPoint: null,
      interactive: false,
      autopilotOn: false,
    });
    act(() => root.render(<Seats />));
    return current;
  }
  try {
    const first = calibrate();
    expect(Object.is(calibrate().seatBoard, first.seatBoard)).toBe(true);
    const city = game.players[0].properties[0];
    const defense = city.defense - 1;
    setDefense(game, 0, city.propertyId, defense);
    const update = calibrate();
    expect(update.players[1]).toBe(first.players[1]);
    expect(update.seatBoard.cities[game.players[0].capitalIndex].owner?.defense).toBe(defense);
  } finally {
    act(() => root.unmount());
  }
});

/** 只给沙盘测量入口设尺寸，圆棋折角、落点环等局部 SVG 不能占满整盘。 */
function measureBoard(size: () => DOMRect) {
  const rect = SVGSVGElement.prototype.getBoundingClientRect;
  return spyOn(SVGSVGElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: SVGSVGElement,
  ) {
    return this.id === "board" ? size() : rect.call(this);
  });
}

it("公开范围显示火烧连营实际受击城与拦检暂驻城，收窗后撤下", async () => {
  resetFxOrchestration();
  const { BoardView } = await import("@app/components/board/BoardView");
  using _board = measureBoard(() => new DOMRect(0, 0, 844, 390));
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const game = new GameEngine(board, catalog, createDice(7), {
    seats: [
      { name: "魏", guohao: "魏", isBot: false },
      { name: "燕", guohao: "燕", isBot: false },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  // 无主的洛阳作火源，前方虎牢关、开封有主。
  grantProperty(game, 1, "prop-hulaoguan", 1);
  grantProperty(game, 0, "prop-kaifeng", 1);
  giveJinnang(game, 0, ["火烧连营", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计"]);
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const seatBoard = readSeatBoard(projectSeatSummary(game, 0).players, map);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const play = { type: "useJinnang", cardId: "火烧连营", handIndex: 0 } as const;

  function expectMarkedCities(seat: number, description: string, expected: string[]) {
    const table = publicCardsForSnapshot(projectSeatSummary(game, seat));
    act(() =>
      root.render(
        <BoardView
          mapId="zhongyuan"
          board={board}
          seatBoard={seatBoard}
          announcedCities={
            table?.kind === "jinnang" && table.targets.kind === "city" ? table.targets : undefined
          }
          inspectionTile={table?.kind === "inspection" ? table.tileIndex : undefined}
        />,
      ),
    );
    const marked = [...container.querySelectorAll(`[aria-description*="${description}"]`)];
    expect(marked.map((city) => city.getAttribute("aria-label"))).toEqual(expected);
    expect(container.querySelector(TESTIDS.cityTargetAny)).toBeNull();
    expect(marked.some((city) => city.matches('[role="button"], [tabindex], [aria-pressed]'))).toBe(
      false,
    );
  }

  try {
    const pendingFire = "火烧连营待结算";
    expect(game.submitCommand(play)).toBeUndefined();
    expect(game.submitCommand({ ...play, targets: [0] })).toBeUndefined();
    expectMarkedCities(0, "火烧连营目标", ["洛阳"]);
    expectMarkedCities(0, pendingFire, ["虎牢关", "开封"]);
    expectMarkedCities(1, pendingFire, ["虎牢关", "开封"]);
    expect(game.respondReaction(1, true, "识破诡计", 0)).toBeUndefined();
    expectMarkedCities(0, "火烧连营目标", ["洛阳"]);
    expectMarkedCities(0, pendingFire, ["虎牢关", "开封"]);
    expect(game.respondReaction(0, true, "识破诡计", 0)).toBeUndefined();
    expectMarkedCities(0, "火烧连营目标", []);
    expectMarkedCities(0, pendingFire, []);

    const pendingInspection = "暂停行军，等待城主决定是否拦停";
    giveJinnang(game, 1, ["半路杀出"]);
    placePlayer(game, 0, 0);
    pinDice(game, "march", [2]);
    expect(game.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    expectMarkedCities(0, pendingInspection, ["虎牢关"]);
    expect(game.respondReaction(1, false)).toBeUndefined();
    expectMarkedCities(0, pendingInspection, []);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

function observeResize(selector: string) {
  const NativeObserver = globalThis.ResizeObserver;
  const callbacks = new Map<ResizeObserver, ResizeObserverCallback>();
  globalThis.ResizeObserver = class extends NativeObserver {
    constructor(private readonly resized: ResizeObserverCallback) {
      super(resized);
    }
    override observe(target: Element) {
      if (target.matches(selector)) callbacks.set(this, this.resized);
    }
    override disconnect() {
      callbacks.delete(this);
    }
  };
  return {
    notify: () =>
      act(() => {
        for (const [observer, callback] of callbacks) callback([], observer);
      }),
    [Symbol.dispose]() {
      globalThis.ResizeObserver = NativeObserver;
    },
  };
}

it("保持亮牌并切换定位，整叠避开变宽的国号回执和新定位的城格", async () => {
  resetFxOrchestration();
  const { BoardView } = await import("@app/components/board/BoardView");
  const { NoticeBanner } = await import("@app/screens/game/NoticeBanner");
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(guanzhong);
  const game = new GameEngine(map.board, map.catalog, createDice(7), {
    seats: ["魏", "东吴", "蜀"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: map.targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: 0,
  });
  const ram = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
  placePlayer(game, 2, 19);
  grantProperty(game, 1, map.board.at(1).propertyId, 1);
  // 预留一张未打出的识破维持活窗，旁观席只看见原牌和五张实扣。
  const counters = ["识破诡计", "识破诡计", "识破诡计"];
  giveJinnang(game, 0, ["冲车", ...counters]);
  giveJinnang(game, 1, counters);
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  expect(game.submitCommand(ram)).toBeUndefined();
  expect(game.submitCommand({ ...ram, targets: [1] })).toBeUndefined();
  for (const seat of [1, 0, 1, 0, 1])
    expect(game.respondReaction(seat, true, "识破诡计", 0)).toBeUndefined();
  const snapshot = { ...projectSeatSummary(game, 2), events: [] };
  const table = publicCardsForSnapshot(snapshot);
  expect(table).not.toBeNull();
  const seatBoard = readSeatBoard(snapshot.players, map);
  const layout = document.body.appendChild(document.createElement("div"));
  layout.className = "game-layout";
  const host = layout.appendChild(document.createElement("div"));
  host.className = "board-area";
  const root = createRoot(host);
  const locate = (locatedSeat: number) =>
    act(() =>
      root.render(
        <>
          <BoardView
            board={map.board}
            mapId="guanzhong"
            seatBoard={seatBoard}
            locatedSeat={locatedSeat}
          />
          <NoticeBanner
            groups={[]}
            snapshot={snapshot}
            table={table}
            frame={null}
            board={map.board}
          />
        </>,
      ),
    );
  try {
    using resize = observeResize(".bv-seat-location");
    const getRect = HTMLElement.prototype.getBoundingClientRect;
    using _measure = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this === host) return new DOMRect(0, 0, 421, 323);
        if (this.matches(".bv-pawn")) {
          const seat = this.closest(".bv-token")!.getAttribute("data-token-player");
          return seat === seatBoard.seats[0].id
            ? new DOMRect(340, 44, 40, 40)
            : new DOMRect(207, 203, 40, 40);
        }
        if (this.matches(".bv-seat-location"))
          return new DOMRect(8, 6, this.textContent.startsWith("魏") ? 74 : 88, 24);
        if (this.matches(".public-card-slot"))
          return new DOMRect(parseFloat(this.style.left), parseFloat(this.style.top), 240, 72);
        return getRect.call(this);
      },
    );
    locate(0);
    const slot = host.querySelector(".public-card-slot")!;
    expect(slot.getAttribute("data-edge")).toBe("top");
    const location = host.querySelector(".bv-seat-location")!;
    expect(slot.getBoundingClientRect().left).toBeGreaterThan(
      location.getBoundingClientRect().right,
    );
    locate(1);
    resize.notify();
    expect(host.querySelector(".public-card-slot")).toBe(slot);
    const card = slot.getBoundingClientRect();
    const label = location.getBoundingClientRect();
    expect(card.left >= label.right || card.top >= label.bottom).toBe(true);

    // 蜀棋在牌带之外，定位城的城匾却伸入下沿。回执等宽时也要整叠让位。
    const city = new DOMRect(192, 216, 60, 68);
    Object.defineProperty(host.querySelector('[data-tile="19"]')!, "getBoundingClientRect", {
      value: () => city,
    });
    locate(2);
    resize.notify();
    expect(host.contains(slot)).toBe(true);
    const waitingStack = slot.querySelector('[role="img"][aria-description="等待响应"]');
    expect(waitingStack?.getAttribute("aria-label")).toBe(
      "魏打出冲车，东吴用识破诡计应对魏的冲车，魏用识破诡计应对第1张识破（东吴），东吴用识破诡计应对第2张识破（魏），魏用识破诡计应对第3张识破（东吴），东吴用识破诡计应对第4张识破（魏）",
    );
  } finally {
    act(() => root.unmount());
    layout.remove();
  }
});

it("寻宝拼点在窄沙盘内避开探宝城和棋子，换向沿用原牌面", async () => {
  resetFxOrchestration();
  const { BoardView } = await import("@app/components/board/BoardView");
  const { NoticeBanner } = await import("@app/screens/game/NoticeBanner");
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(guanzhong);
  const game = new GameEngine(map.board, map.catalog, createDice(7), {
    seats: ["魏", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: map.targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: 0,
    seed: 7,
  });
  game.beginCapitalSelection();
  while (game.phase === "Setup")
    expect(game.pickCapital(game.currentSetupPlayerIndex, game.offeredCapitals[0]).ok).toBe(true);
  placePlayer(game, 0, 3);
  placePlayer(game, 1, 18);
  giveJinnang(game, 0, ["寻宝", "略胜一筹"]);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  expect(game.submitCommand({ type: "useJinnang", cardId: "寻宝", handIndex: 0 })).toBeUndefined();
  const snapshot = { ...projectSeatSummary(game, 0), events: [] };
  expect(snapshot.pendingReaction?.view.kind).toBe("pindian");
  const seatBoard = readSeatBoard(snapshot.players, map);
  const layout = document.body.appendChild(document.createElement("div"));
  layout.className = "game-layout";
  const host = layout.appendChild(document.createElement("div"));
  host.className = "board-area";
  const root = createRoot(host);
  const notice = `[data-testid="${TESTIDS.treasureExploration}"]`;
  try {
    let width = 330;
    using _board = measureBoard(() => new DOMRect(0, 0, width, 320));
    using resize = observeResize("#board");
    const getRect = HTMLElement.prototype.getBoundingClientRect;
    using _measure = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this === host) return new DOMRect(0, 0, width, 320);
        if (this.matches(".bv-pawn")) return new DOMRect(180, 257, 40, 40);
        if (this.matches(".public-card-slot")) return new DOMRect(0, 0, 208, 90);
        return getRect.call(this);
      },
    );
    const board = <BoardView board={map.board} mapId="guanzhong" seatBoard={seatBoard} />;
    act(() => root.render(<>{board}</>));
    Object.defineProperty(host.querySelector('[data-tile="3"]')!, "getBoundingClientRect", {
      value: () => new DOMRect(180, 8, 50, 66),
    });
    act(() =>
      root.render(
        <>
          {board}
          <NoticeBanner
            groups={[]}
            snapshot={snapshot}
            table={null}
            frame={null}
            board={map.board}
          />
        </>,
      ),
    );
    const shown = host.querySelector(notice);
    expect(shown).not.toBeNull();
    expect(shown!.closest(".public-card-slot")!.getAttribute("data-edge")).toBe("inside");
    width = 340;
    resize.notify();
    expect(host.querySelector(notice)).toBe(shown);
    width = 495;
    resize.notify();
    expect(host.querySelector(notice)).toBe(shown);
  } finally {
    act(() => root.unmount());
    layout.remove();
  }
});

it("关中图可用宽高变化后，城格触区、同城选人入口和草选棋子跟随都城旗", async () => {
  resetFxOrchestration();
  const { BoardView } = await import("@app/components/board/BoardView");
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(guanzhong);
  const { board, catalog } = map;
  const seed = 142_878;
  const game = new GameEngine(board, catalog, createDice(seed), {
    seats: ["魏", "蜀", "吴", "燕", "陇", "晋", "汉", "秦"].map((guohao) => ({
      name: guohao,
      guohao,
      isBot: false,
    })),
    targetNetWorth: map.targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: map.startingTreasures,
    seed,
  });
  game.beginCapitalSelection();
  while (game.phase === "Setup") {
    expect(game.pickCapital(game.currentSetupPlayerIndex, game.offeredCapitals[0]).ok).toBe(true);
  }
  const capital = game.players[0].capitalIndex;
  for (const seat of [0, 1, 2]) placePlayer(game, seat, capital);
  const seatBoard = readSeatBoard(projectSeatSummary(game, 0).players, map);
  const { seats } = seatBoard;
  const targets = {
    scope: "test",
    available: new Set(seats.map((p) => p.id)),
    selected: new Set([seats[1].id]),
    locked: false,
    onPick() {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    using resize = observeResize("#board");
    act(() =>
      root.render(
        <BoardView mapId="guanzhong" board={board} seatBoard={seatBoard} pawnTargets={targets} />,
      ),
    );
    const svg = host.querySelector("#board")!;
    for (const [width, height] of [
      [289.5, 288],
      [340, 320],
      [495.375, 390],
      [546, 320],
    ]) {
      Object.defineProperties(svg, {
        clientWidth: { value: width, configurable: true },
        clientHeight: { value: height, configurable: true },
        getBoundingClientRect: {
          value: () => new DOMRect(0, 0, width, height),
          configurable: true,
        },
      });
      resize.notify();
      const { centers, projection } = computeBoardLayout(board, {
        mapId: "guanzhong",
        width,
        height,
      });
      const center = centers[capital];
      expect(svg.querySelector(TESTIDS.city(capital))!.getAttribute("transform")).toBe(
        cityTransform(center),
      );
      const target = svg.querySelector(TESTIDS.city(capital))!.querySelector("rect")!;
      expect(
        Number(target.getAttribute("width")) * TILE_SCALE * projection!.viewport.scale,
      ).toBeGreaterThanOrEqual(40);
      const adjacent = Math.min(
        ...centers
          .filter((other) => other.x === center.x && other.y !== center.y)
          .map((other) => Math.abs(other.y - center.y)),
      );
      expect(Number(target.getAttribute("height")) * TILE_SCALE).toBeLessThan(adjacent);
      const group = host.querySelector<HTMLElement>(".bv-pawn-group-trigger")!;
      const picked = host.querySelector<HTMLElement>("[data-pawn-picked]")!;
      expect(parseFloat(group.style.left)).toBeCloseTo(center.x);
      // 热区在本城内向下避让上一排，仍覆盖这一排的全部棋心。
      const top = (parseFloat(group.style.top) - center.y) * projection!.viewport.scale - 20;
      const pawnY = TOKEN_SLOT_OFFSETS[0].y * projection!.viewport.scale;
      expect(top).toBeGreaterThanOrEqual((-adjacent * projection!.viewport.scale) / 2);
      expect(top).toBeLessThan(pawnY);
      expect(top + 40).toBeGreaterThan(pawnY);
      expect(picked.style.transform).toBe(
        `translate(${center.x}px, ${center.y + TOKEN_SLOT_OFFSETS[0].y}px)`,
      );
      const flags = host.querySelectorAll("#bv-tokens > svg > g");
      expect([...flags].map((flag) => flag.getAttribute("transform"))).toContain(
        cityTransform(center),
      );
    }

    // 两枚相邻的圆棋在小屏上也放不下两指，不能由覆盖在上方的按钮代选。
    placePlayer(game, 2, game.players[2].capitalIndex);
    const pair = readSeatBoard(projectSeatSummary(game, 0).players, map);
    const chosen: string[] = [];
    act(() =>
      root.render(
        <BoardView
          mapId="guanzhong"
          board={board}
          seatBoard={pair}
          pawnTargets={{ ...targets, onPick: (id) => chosen.push(id) }}
        />,
      ),
    );
    const pairPicker = host.querySelector<HTMLButtonElement>(
      'button[aria-label="选择同城的 2 位玩家"]',
    );
    expect(pairPicker !== null).toBe(true);
    await act(async () => pairPicker!.click());
    const second = document.querySelector<HTMLButtonElement>(
      `[data-testid="${TESTIDS.pawnTarget(seats[1].id)}"]`,
    )!;
    expect(second.getAttribute("aria-pressed")).toBe("true");
    act(() => second.click());
    expect(chosen).toEqual([seats[1].id]);

    // 非选人时点棋子群定位，再点同席查人。离城后剩余七席仍按原座次操作。
    for (let seat = 2; seat < seats.length; seat++) placePlayer(game, seat, capital);
    const located: number[] = [];
    const inspected: number[] = [];
    const browse = (locatedSeat?: number) =>
      act(() =>
        root.render(
          <BoardView
            mapId="guanzhong"
            board={board}
            seatBoard={readSeatBoard(projectSeatSummary(game, 0).players, map)}
            locatedSeat={locatedSeat}
            onLocateSeat={(seat) => located.push(seat)}
            onInspectSeat={(seat) => inspected.push(seat)}
          />,
        ),
      );
    const lastSeat = async (count: number) => {
      const trigger = host.querySelector<HTMLButtonElement>(
        `button[aria-label="查看同城的 ${count} 位玩家"]`,
      );
      expect(trigger !== null).toBe(true);
      await act(async () => trigger!.click());
      const options = document.querySelectorAll<HTMLButtonElement>(
        '[aria-label="同城玩家"] button',
      );
      expect(options).toHaveLength(count);
      act(() => options[count - 1].click());
    };
    browse(0);
    const location = host.querySelector('[role="status"]')!;
    const capitalTarget = svg.querySelector(TESTIDS.city(capital))!;
    expect(capitalTarget.getAttribute("aria-description")).toContain(
      "同城魏、蜀、吴、燕、陇、晋、汉、秦",
    );
    await lastSeat(8);
    expect(located).toEqual([7]);
    browse(located[0]);
    expect(location.textContent).toBe(`秦在${board.at(capital).name} · 城主为魏`);
    expect(capitalTarget.getAttribute("aria-description")).toContain("当前所选棋子所在城");
    expect(capitalTarget.getAttribute("aria-description")).not.toContain("当前所选席位名下城池");
    expect(
      svg.querySelector(TESTIDS.city(seats[7].capitalIndex))!.getAttribute("aria-description"),
    ).toContain("当前所选席位名下城池");
    placePlayer(game, 2, game.players[2].capitalIndex);
    browse(7);
    expect(capitalTarget.getAttribute("aria-description")).toContain(
      "同城魏、蜀、燕、陇、晋、汉、秦",
    );
    await lastSeat(7);
    expect(inspected).toEqual([7]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("棋盘只提交最新城池贴图，复用地形与城楼，并与城池卡显示同一城况", async () => {
  const { CanvasBoard } = await import("@app/components/board/CanvasBoard");
  const { createRoot } = await import("react-dom/client");
  const map = loadMap(mapData);
  const { board, catalog } = map;
  const tile = board.at(0);
  const game = new GameEngine(board, catalog, createDice(7), {
    seats: [
      { name: "魏", guohao: "魏", isBot: false },
      { name: "燕", guohao: "燕", isBot: false },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  const readCity = () => readSeatBoard(projectSeatSummary(game, 0).players, map).cities[tile.index];
  const initial = citySceneOf(readCity());
  grantProperty(game, 1, tile.propertyId, 1);
  placePlayer(game, 0, tile.index);
  game.gainSkill(0, "huogong");
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  game.submitCommand({ type: "useSkill", skillId: "huogong" });
  game.submitCommand({
    type: "useSkill",
    skillId: "huogong",
    targets: [tile.index],
  });
  for (let ended = 0; ended < 2; ended++) {
    armPhase(game, { turnPhase: "AwaitingDecision" });
    game.submitCommand({ type: "endDecision" });
  }
  const beforeFortify = readCity();
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 1, ["布防"]);
  const fortify = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
  expect(game.submitCommand(fortify)).toBeUndefined();
  expect(game.submitCommand({ ...fortify, targets: [tile.index] })).toBeUndefined();
  const city = readCity();
  const shielded = citySceneOf(city);
  const fit = { x: -800, y: -750, w: 1600, h: 1550 };
  // 让洛阳的显示城心偏离地图坐标，才能发现绕过显示位置的绘制和触区。
  const center = { x: 40, y: -400 };
  const centers = [...computeBoardLayout(board).centers];
  centers[tile.index] = center;
  const measure = (width: number, region = fit, points = centers): BoardLayout => ({
    fit: region,
    centers: points,
    projection: projectBoard(region, points, { width, height: 400 }),
  });
  const layout = measure(400);

  const container = document.createElement("div");
  document.body.append(container);
  for (const font of ["--font-deco", "--font-wenkai", "--font-brush", "--font-title"]) {
    document.documentElement.style.setProperty(font, "serif");
  }
  const root = createRoot(container);
  const svgRef = { current: null as SVGSVGElement | null };
  const oldFetch = globalThis.fetch;
  const oldDecode = Image.prototype.decode;
  const oldContext = HTMLCanvasElement.prototype.getContext;
  const facades = new Map<HTMLCanvasElement, string>();
  using _stamp = spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    const stamp = `data:image/png;base64,${btoa(String(facades.size))}`;
    facades.set(this, stamp);
    return stamp;
  });
  let boardStamp: HTMLCanvasElement | undefined;
  const oldRequestFrame = window.requestAnimationFrame;
  const oldCancelFrame = window.cancelAnimationFrame;
  const oldCreateURL = URL.createObjectURL;
  const oldRevokeURL = URL.revokeObjectURL;

  let frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  let nextURL = 0;
  let terrainDecodes = 0;
  let buildingDecodes = 0;
  const rasters = new Map<string, HTMLCanvasElement>();
  const decoded = new Set<string>();
  const firstImage = Promise.withResolvers<void>();
  const releaseFirstImage = Promise.withResolvers<void>();
  using _encode = spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
    type,
  ) {
    const id = String(rasters.size);
    rasters.set(`data:${type};base64,${btoa(id)}`, this);
    callback(new Blob([id], { type }));
  });
  let onDecode: () => void;
  function decodingImages(count = 1) {
    return new Promise<void>((resolve) => {
      onDecode = () => {
        if (--count === 0) resolve();
      };
    });
  }
  const firstPaintReports: (string | undefined)[] = [];
  const reportFirstPaint = (error?: string) => firstPaintReports.push(error);
  const blobs = new Map<string, Blob>();
  const cityDecodes: ((error?: Error) => void)[] = [];
  const queuedCities = Promise.withResolvers<void>();
  let nextCityDecode: ((index: number) => void) | undefined;

  window.requestAnimationFrame = (callback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  globalThis.fetch = Object.assign(
    async () => new Response("山水", { headers: { "Content-Type": "image/webp" } }),
    oldFetch,
  );
  URL.createObjectURL = (blob) => {
    if (!(blob instanceof Blob)) throw new Error("预期 SVG Blob");
    const url = "blob:board-test/" + ++nextURL;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(url);
  };

  Image.prototype.decode = async function () {
    if (this.src.endsWith(CITY_ART_URLS.terrain)) {
      terrainDecodes++;
      return;
    }
    if (rasters.has(this.src)) {
      if (decoded.size === 0) {
        firstImage.resolve();
        await releaseFirstImage.promise;
      }
      decoded.add(this.src);
      onDecode();
      return;
    }
    const markup = await blobs.get(this.src)!.text();
    if (markup.includes("data-city-building")) {
      buildingDecodes++;
      if (markup.includes(CITY_ART_URLS.buildings) || markup.includes(CITY_ART_URLS.roof))
        throw new Error("城楼贴图需要内嵌素材");
      return;
    }
    const decoding = Promise.withResolvers<void>();
    cityDecodes.push((error) => (error ? decoding.reject(error) : decoding.resolve()));
    if (cityDecodes.length === 2) queuedCities.resolve();
    nextCityDecode?.(cityDecodes.length - 1);
    await decoding.promise;
  };

  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    value(this: HTMLCanvasElement) {
      return {
        setTransform() {},
        drawImage(source: CanvasImageSource) {
          if (
            source instanceof HTMLCanvasElement &&
            source.width === CITY_ART_CELL.width &&
            source.height === CITY_ART_CELL.height
          )
            boardStamp = source;
        },
      };
    },
  });

  function runFrames() {
    const queued = frames;
    frames = new Map();
    for (const callback of queued.values()) callback(0);
  }

  const diag = startFrameDiag(readEffectCounts, game.gameId);
  try {
    using thumbs = observeResize(".city-ledger-thumb");
    // 准备页先解码底图，起兵时直接用这一张。
    await prepareBoardArt(map.tiles);
    act(() =>
      root.render(
        <>
          <TileThumb city={city} />
          <CanvasBoard
            gameId={game.gameId}
            svgRef={svgRef}
            pixelRatio={1}
            layout={layout}
            // 先亮起无主城，保留后续清偿时首次绘制普通无主贴图的场景。
            cities={[{ ...initial, state: { ...initial.state, isActive: true } }]}
            onFirstPaint={reportFirstPaint}
          />
        </>,
      ),
    );
    const deck = container.querySelector(".bv-deck")!;
    const svg = svgRef.current!;
    const staticBoard = () => deck.querySelector(".bv-city-backdrop");
    const roof = () => staticBoard()!.querySelector("image")?.getAttribute("href");
    function expectAligned(points: typeof centers) {
      const board = staticBoard()!;
      expect(board.getAttribute("viewBox")).toBe(svg.getAttribute("viewBox"));
      expect(board.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet");
      expect(board.querySelector("use")!.getAttribute("transform")).toBe(
        cityTransform(points[tile.index]),
      );
      expect(board.querySelector("polygon")!.getAttribute("points")).toBe(
        points.map(({ x, y }) => `${x},${y}`).join(" "),
      );
    }
    act(runFrames);
    act(() =>
      root.render(
        <>
          <TileThumb city={city} />
          <CanvasBoard
            gameId={game.gameId}
            svgRef={svgRef}
            pixelRatio={1}
            layout={layout}
            cities={[shielded]}
            onFirstPaint={reportFirstPaint}
          />
        </>,
      ),
    );
    await act(async () => {
      runFrames();
      await queuedCities.promise;
    });

    expect(firstPaintReports).toStrictEqual([]);
    expect(staticBoard()).toBeNull();

    await act(async () => {
      cityDecodes[1]();
      await firstImage.promise;
    });
    // 城楼、落影已经合成，成片还未解码，此时仍不应揭开首画。
    expect(firstPaintReports).toStrictEqual([]);
    expect(staticBoard()).toBeNull();
    await act(async () => {
      const paint = decodingImages();
      releaseFirstImage.resolve();
      await paint;
    });
    async function expectSharedRoof() {
      await act(async () => {
        thumbs.notify();
        await Bun.sleep(0);
      });
      const thumb = container.querySelector(
        '[data-testid="' + TESTIDS.cityLedgerThumb(city.property.id) + '"]',
      )!;
      expect(facades.has(boardStamp!)).toBe(true);
      expect(thumb.querySelector("image[data-building-image]")?.getAttribute("href")).toBe(
        facades.get(boardStamp!),
      );
    }
    await expectSharedRoof();
    const firstRoof = roof()!;
    expect(decoded.has(firstRoof)).toBe(true);
    expect(diag.collect().opening?.work).toMatchObject({
      terrainWait: { count: 1 },
      buildingDecodeWait: { count: 2 },
      cityDecodeWait: { count: 1 },
      cityPaint: { duration: expect.any(Number) },
      boardCommitWait: { count: 1 },
    });
    expect(svg.getAttribute("viewBox")).toBe("-800 -750 1600 1550");
    expect(svg.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet");
    expect(deck.getAttribute("aria-busy")).toBe("false");
    const cityTarget = deck.querySelector(TESTIDS.city(tile.index))!;
    expectAligned(centers);
    expect(cityTarget.getAttribute("transform")).toBe(cityTransform(center));
    expect(cityTarget.getAttribute("aria-description")).toContain("防御 30／40，护盾 6");
    const description = cityTarget.getAttribute("aria-description");
    expect(description).toContain(`第 ${city.owner!.shield![0].expiresRound} 轮轮到燕时到期`);
    // 三枚火焰标记尚存，已过一个实际回合。读屏须分清余量与下次结算。
    expect(description).toContain("燃烧剩余 3 次");
    expect(description).toContain("距下次燃烧结算 2 个实际回合");

    await act(async () => {
      const stale = decodingImages();
      cityDecodes[0]();
      await stale;
    });
    expect(roof()).toBe(firstRoof);
    expect(terrainDecodes).toBe(1);
    expect(buildingDecodes).toBe(2);
    expect(firstPaintReports).toStrictEqual([undefined]);
    const highlighted = {
      ...shielded,
      state: {
        ...shielded.state,
        isSeatLocation: true,
        isSeatHolding: true,
        defenseReadout: "preview" as const,
        firePreview: "affected" as const,
        reactionTarget: "fire" as const,
      },
    };
    const renderBoard = (
      scene: typeof initial,
      thumbCity = city,
      projection = layout,
      gameId = game.gameId,
    ) =>
      root.render(
        <>
          <TileThumb city={thumbCity} />
          <CanvasBoard
            gameId={gameId}
            svgRef={svgRef}
            pixelRatio={1}
            layout={projection}
            cities={[scene]}
            onFirstPaint={reportFirstPaint}
          />
        </>,
      );
    async function commitCity(scene: typeof initial, thumbCity = city) {
      const decoding = Promise.withResolvers<number>();
      const paint = decodingImages();
      nextCityDecode = decoding.resolve;
      act(() => renderBoard(scene, thumbCity));
      await act(async () => {
        runFrames();
        cityDecodes[await decoding.promise]();
        await paint;
      });
    }
    // 攻城比较随本席草选立即出现和撤下，底板与触区保持原位。
    const exact = { ...shielded, state: { ...shielded.state, defenseReadout: "preview" as const } };
    const touchBounds = () => {
      const target = cityTarget.querySelector("rect")!;
      return ["x", "y", "width", "height"].map((key) => target.getAttribute(key));
    };
    const hit = touchBounds();
    expect(cityTarget.textContent).not.toContain("30");
    act(() => renderBoard(exact));
    expect(cityTarget.textContent).toContain("30＋6");
    expect(touchBounds()).toEqual(hit);
    act(() => renderBoard(shielded));
    expect(cityTarget.textContent).not.toContain("30");
    expect(roof()).toBe(firstRoof);
    // 行动席切换后，下一张城楼贴图还未就绪也要立刻跟随本席的布防草选。
    act(() =>
      renderBoard({
        ...shielded,
        state: {
          ...shielded.state,
          isActive: !shielded.state.isActive,
          isCityTarget: true,
          isCityPicked: true,
          cityChangePreview: "6→12",
        },
      }),
    );
    expect(cityTarget.textContent).toContain("6→12");
    act(() => renderBoard(shielded));
    expect(cityTarget.textContent).not.toContain("6→12");
    // 撤销目标时旧火烧框不能留在底图，连同防盾读数一起撤下，期间无需解码新贴图。
    const beforeDraft = cityDecodes.length;
    act(() =>
      renderBoard({
        ...exact,
        state: { ...exact.state, isCityTarget: true, isCityPicked: true, firePreview: "own" },
      }),
    );
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expect(cityTarget.textContent).toContain("30＋6");
    act(() => renderBoard(shielded));
    expect(cityTarget.hasAttribute("data-city-fire")).toBe(false);
    expect(cityTarget.textContent).not.toContain("30");
    expect(cityDecodes).toHaveLength(beforeDraft);
    // 切到城主的定位时，归属描边不能拖住同拍的护盾读数。
    const held = citySceneOf(beforeFortify);
    act(() =>
      renderBoard({ ...held, state: { ...held.state, isSeatHolding: true } }, beforeFortify),
    );
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expect(cityTarget.getAttribute("aria-description")).toContain("防御 30／40，护盾 0");
    expect(cityTarget.getAttribute("aria-description")).not.toContain("到期");
    expect(roof()).toBe(firstRoof);
    // 火路贴图尚未提交，城匾与读屏先跟随已经揭晓的护盾，原城楼与触区保持稳定。
    act(() => renderBoard(highlighted));
    expect(cityTarget.getAttribute("aria-description")).toContain("防御 30／40，护盾 6");
    expect(cityTarget.textContent).toContain("30＋6");
    expect(roof()).toBe(firstRoof);
    expect(touchBounds()).toEqual(hit);
    await commitCity(highlighted);
    expect(cityTarget.textContent).toContain("30＋6");
    expect(cityTarget.hasAttribute("data-city-seat-location")).toBe(true);
    expect(cityTarget.hasAttribute("data-city-seat-holding")).toBe(true);
    expect(cityTarget.getAttribute("aria-description")).toContain("火烧连营待结算");
    const fireRoof = roof();
    expect(fireRoof).not.toBe(firstRoof);

    // 火烧连营从公告切到实扣，同一片火烧高亮只改城匾和读屏。
    const announcedDecodes = cityDecodes.length;
    const rasterWork = () => [cityDecodes.length, rasters.size, decoded.size];
    const duringFire = rasterWork();
    const struck = { ...highlighted, state: { ...highlighted.state, reactionTarget: null } };
    act(() => renderBoard(struck));
    await act(async () => runFrames());
    expect(cityTarget.getAttribute("aria-description")).not.toContain("火烧连营待结算");
    expect(cityDecodes).toHaveLength(announcedDecodes);
    expect(roof()).toBe(fireRoof);

    // 火路撤下复用原城楼，特效已揭晓的余防不能回跳。
    setDefense(game, 1, tile.propertyId, 27);
    const struckCity = citySceneOf(readCity());
    act(() =>
      renderBoard({
        ...struckCity,
        state: { ...struckCity.state, defenseReadout: "result", defenseLoss: 3 },
      }),
    );
    expect(cityTarget.textContent).toContain("27");
    expect(cityTarget.getAttribute("aria-description")).toContain("防御 27／40");
    setDefense(game, 1, tile.propertyId, 30);

    const focused = { ...struck, state: { ...struck.state, firePreview: null } };
    act(() => renderBoard(focused));
    await act(async () => runFrames());
    expect(cityTarget.getAttribute("aria-description")).not.toContain("火烧连营待结算");
    const focusedRoof = roof();
    expect(rasterWork()).toEqual(duringFire);
    expect(focusedRoof).toBe(firstRoof);

    act(() => renderBoard({ ...focused, state: { ...focused.state, isTaken: true } }));
    await act(async () => {
      runFrames();
    });
    expect(roof()).toBe(focusedRoof);
    expect(staticBoard()!.querySelector("use")!.getAttribute("opacity")).toBe("0.72");
    expect(cityDecodes).toHaveLength(announcedDecodes);
    expect(terrainDecodes).toBe(1);
    expect(buildingDecodes).toBe(2);

    setDefense(game, 1, tile.propertyId, 1);
    armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, 0, ["冲车"]);
    const ram = { type: "useJinnang", cardId: "冲车", handIndex: 0 } as const;
    expect(game.submitCommand(ram)).toBeUndefined();
    expect(game.submitCommand({ ...ram, targets: [tile.index] })).toBeUndefined();
    const conquered = readCity();
    // 新贴图尚未解码，接城首帧就要撤下燕的屋面，与读屏一起显示魏的满防。
    const formerRoof = roof();
    act(() => renderBoard(citySceneOf(conquered), conquered));
    expect(cityTarget.getAttribute("aria-description")).toContain("魏持有，1 级，防御 40／40");
    expect(roof()).not.toBe(formerRoof);
    await commitCity(citySceneOf(conquered), conquered);
    await expectSharedRoof();
    expect(cityTarget.getAttribute("aria-description")).toContain("魏持有，1 级");
    expect(buildingDecodes).toBe(3);

    grantProperty(game, 0, tile.propertyId, 2);
    const upgraded = readCity();
    // 升级只更新城匾和读屏，沿用刚刚解码的城楼与落影。
    const ownedSprite = roof();
    act(() => renderBoard(citySceneOf(upgraded), upgraded));
    expect(roof()).toBe(ownedSprite);
    expect(cityTarget.getAttribute("aria-description")).toContain("魏持有，2 级");
    expect(buildingDecodes).toBe(3);

    // 视口 resize 早于沙盘尺寸通知，不能先按旧城心多画一遍。
    const beforeResize = rasters.size;
    const decodes = cityDecodes.length;
    for (const width of [360, 320]) {
      act(() => {
        window.dispatchEvent(new Event("resize"));
        runFrames();
      });
      const shifted = [...centers];
      shifted[tile.index] = { x: width - 400, y: center.y };
      act(() => renderBoard(citySceneOf(upgraded), upgraded, measure(width, fit, shifted)));
      expect(staticBoard()).not.toBeNull();
      expect(deck.getAttribute("aria-busy")).toBe("false");
      expectAligned(shifted);
      expect(cityTarget.getAttribute("transform")).toBe(cityTransform(shifted[tile.index]));
    }
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expect(rasters.size).toBe(beforeResize);
    expect(cityDecodes).toHaveLength(decodes);
    expect(terrainDecodes).toBe(1);
    expect(staticBoard()!.getAttribute("viewBox")).toBe("-800 -750 1600 1550");

    // 放大后等高清贴图时仍可点城。解码期间再次收窄，不能用放大时的投影盖掉触区。
    const enlarging = Promise.withResolvers<number>();
    nextCityDecode = enlarging.resolve;
    const zoom = { x: -400, y: -500, w: 800, h: 800 };
    const enlarged = measure(400, zoom);
    act(() => renderBoard(citySceneOf(upgraded), upgraded, enlarged));
    expect(deck.getAttribute("aria-busy")).toBe("false");
    expect(staticBoard()!.getAttribute("viewBox")).toBe("-400 -500 800 800");
    const beforeDecode = roof();
    const index = await enlarging.promise;
    // 高清贴图还在解码时点亮、撤下火路。原请求只做一次，已撤下的火路失败不影响当前画面。
    const lit = citySceneOf(upgraded);
    lit.state.firePreview = "affected";
    const lighting = Promise.withResolvers<number>();
    nextCityDecode = lighting.resolve;
    act(() => renderBoard(lit, upgraded, enlarged));
    const interrupted = await lighting.promise;
    act(() => renderBoard(citySceneOf(upgraded), upgraded, enlarged));
    await act(async () => cityDecodes[interrupted](new Error("火路解码中断")));
    expect(cityDecodes).toHaveLength(decodes + 2);
    expect(roof()).toBe(beforeDecode);
    act(() => renderBoard(citySceneOf(upgraded), upgraded, measure(280, zoom)));
    await act(async () => {
      const stale = decodingImages();
      cityDecodes[index]();
      await stale;
    });
    expect(roof()).toBe(beforeDecode);
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expectAligned(centers);
    expect(roof()).toBe(beforeDecode);
    // 过期请求的失败不能留在缓存里，重新点亮时可再次解码。
    await commitCity(lit, upgraded);
    expect(roof()).not.toBe(beforeDecode);
    // 清偿回执和左翼减城同拍，不等下一帧或下一次贴图解码。
    const ownedRoof = roof();
    armDebt(game, game.activePlayer.cash + 1, null);
    game.submitCommand({
      type: "confirmBankruptcySettle",
      assets: [{ kind: "property", id: tile.propertyId }],
    });
    const sold = readCity();
    expect(sold.owner).toBeNull();
    const vacantDecode = Promise.withResolvers<number>();
    const vacantPaint = decodingImages();
    nextCityDecode = vacantDecode.resolve;
    act(() => renderBoard(citySceneOf(sold), sold));
    expect(cityTarget.getAttribute("aria-description")).toContain("无主");
    expect(cityTarget.querySelector("[data-level]") === null).toBe(true);
    expect(roof()).not.toBe(ownedRoof);
    expect(
      [...deck.querySelectorAll("[data-city-building]")].some(
        (el) => !el.closest('[display="none"]'),
      ),
    ).toBe(true);
    await act(async () => {
      cityDecodes[await vacantDecode.promise]();
      await vacantPaint;
    });
    const vacantRoof = roof();
    expect(vacantRoof).toBeDefined();
    // 同一候选城只变顺序和草选，读屏与选中环都不应等待新一轮贴图解码。
    const candidate = {
      ...initial,
      state: { ...initial.state, capitalCandidateOrder: 1, isCityTarget: true },
    };
    act(() => renderBoard(candidate));
    const readyDecodes = cityDecodes.length;
    act(() =>
      renderBoard({
        ...candidate,
        state: { ...candidate.state, capitalCandidateOrder: 2, isCityPicked: true },
      }),
    );
    expect(cityTarget.getAttribute("aria-description")).toContain("第2座候选城");
    expect(cityTarget.hasAttribute("data-city-target-selected")).toBe(true);
    await act(async () => {
      runFrames();
      await Bun.sleep(0);
    });
    expect(cityDecodes).toHaveLength(readyDecodes);
    // 再次读到同档城回无主，已有无主图稿可立刻贴回。
    act(() => renderBoard(citySceneOf(upgraded), upgraded));
    expect(rasters.get(roof()!)).toMatchObject({ width: CITY_ART_BOX.w * 2 });
    act(() => renderBoard(citySceneOf(sold), sold));
    expect(roof()).toBe(vacantRoof);
    expect(cityDecodes).toHaveLength(readyDecodes);
    // 更换地图时不能把同序号的旧城贴到新地图。
    const nextMap = loadMap(guanzhong);
    const nextCities = nextMap.board.tiles.map((tile) =>
      citySceneOf({
        tile,
        property: nextMap.catalog.get(tile.propertyId)!,
        owner: null,
        capital: null,
      }),
    );
    const nextLayout = computeBoardLayout(nextMap.board, {
      mapId: "guanzhong",
      width: 495,
      height: 390,
    });
    act(() => renderBoard(nextCities[0], upgraded, nextLayout));
    expect(staticBoard()).toBeNull();
    expect(deck.getAttribute("aria-busy")).toBe("true");

    // 凉州和咸阳共用无主郡城贴图，晋阳另用县城。城名、读屏与点按仍各自独立。
    nextCities[1].state.isCityTarget = true;
    const openings: number[] = [];
    const distinctTiers = new Set(nextCities.map((city) => city.tier)).size;
    const nextBoard = decodingImages(distinctTiers);
    nextCityDecode = (index) => cityDecodes[index]();
    const renderNext = (selections: number[], pixelRatio: number) =>
      act(() =>
        root.render(
          <>
            <TileThumb city={upgraded} />
            <CanvasBoard
              gameId={game.gameId}
              svgRef={svgRef}
              pixelRatio={pixelRatio}
              layout={nextLayout}
              cities={nextCities}
              onFirstPaint={reportFirstPaint}
              onTileClick={(index) => selections.push(index)}
            />
          </>,
        ),
      );
    renderNext(openings, 2);
    await act(async () => {
      runFrames();
      await nextBoard;
    });
    // #2093 WebView 软件快照漏掉独立合成的画布。切换密度时，驿道与每座城的完整贴图
    // 都必须能从同一幅静态图层取得。实际像素另由 APK 缩屏原片验证。
    const backdrop = deck.querySelector(".bv-city-backdrop")!;
    expect(backdrop?.getAttribute("viewBox")).toBe(svg.getAttribute("viewBox"));
    expect(backdrop.querySelector("polygon")?.getAttribute("points")).toBe(
      nextLayout.centers.map(({ x, y }) => `${x},${y}`).join(" "),
    );
    expect(backdrop.querySelectorAll("image[href]")).toHaveLength(distinctTiers);
    // 320 dpi 测得的 495×390 中栏。即使窗口又换了密度，本次绘制仍须沿用测量时的比值。
    const paintedTiles = Array.from(backdrop.querySelectorAll("use"), (tile) =>
      backdrop.querySelector(tile.getAttribute("href")!)!.getAttribute("href")!,
    );
    for (const src of new Set(paintedTiles)) {
      expect(decoded.has(src)).toBe(true);
      const tile = rasters.get(src)!;
      expect([tile.width, tile.height]).toEqual([CITY_ART_BOX.w * 2, CITY_ART_BOX.h * 2]);
    }
    expect(paintedTiles).toHaveLength(nextCities.length);
    expect(paintedTiles[0] === paintedTiles[1]).toBe(true);
    expect(paintedTiles[0] === paintedTiles[2]).toBe(false);
    for (const index of [1, 0]) {
      const target = deck.querySelector(TESTIDS.city(index))!;
      expect(target.getAttribute("aria-label")).toBe(nextCities[index].tile.name);
      target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
    expect(openings).toEqual([1, 0]);
    // 三键横屏实录的城格边界。即使 WebView 把空隙按下后的 click 派给邻城，也不能开快查。
    function down(index: number, bounds: DOMRect, x: number, y: number, pointerId: number) {
      const hit = deck.querySelector(TESTIDS.city(index))!.querySelector("rect")!;
      using _bounds = spyOn(hit, "getBoundingClientRect").mockReturnValue(bounds);
      const touch = { bubbles: true, pointerId, isPrimary: true, clientX: x, clientY: y };
      hit.dispatchEvent(new PointerEvent("pointerdown", touch));
      return { hit, touch };
    }
    const tap = (index: number, bounds: DOMRect, clientX: number, clientY: number) => {
      const { hit, touch } = down(index, bounds, clientX, clientY, 1);
      hit.dispatchEvent(new PointerEvent("pointerup", touch));
      hit.dispatchEvent(new MouseEvent("click", { ...touch, detail: 1 }));
    };
    const liangzhou = new DOMRect(111.15, 43.1, 65.73, 79.93);
    const xianyang = new DOMRect(185.05, 43.1, 65.73, 79.93);
    const wide = new DOMRect(187.32, 40.99, 66.58, 80.96);
    tap(0, liangzhou, 180, 82);
    tap(1, xianyang, 181, 82);
    tap(1, wide, 183, 80);
    tap(1, wide, 183, 118);
    expect(openings).toEqual([1, 0]);
    // 选城时主指滑进城间空隙，隐式捕获仍把事件派给原城。即使只滑出两像素也应取消。
    for (const back of [false, true]) {
      const { hit, touch } = down(0, liangzhou, 176, 82, 1);
      const outside = { ...touch, clientX: 178 };
      if (back) hit.dispatchEvent(new PointerEvent("pointermove", outside));
      hit.dispatchEvent(new PointerEvent("pointerup", back ? touch : outside));
      hit.dispatchEvent(new MouseEvent("click", { ...touch, detail: 1 }));
      expect(openings).toEqual([1, 0]);
    }
    tap(0, liangzhou, 176, 82);
    tap(1, xianyang, 186, 82);
    expect(openings).toEqual([1, 0, 0, 1]);
    // 失焦后的兼容点击迟至下一次按下才送达，同城和换城都只激活新触点。
    for (const [index, bounds] of [liangzhou, xianyang].entries()) {
      openings.length = 0;
      const old = down(0, liangzhou, 176, 82, 2);
      window.dispatchEvent(new Event("blur"));
      old.hit.dispatchEvent(new PointerEvent("pointerup", old.touch));
      const next = down(index, bounds, bounds.left + 1, 82, 3);
      old.hit.dispatchEvent(new MouseEvent("click", { ...old.touch, detail: 1 }));
      expect(openings).toEqual([]);
      next.hit.dispatchEvent(new PointerEvent("pointerup", next.touch));
      next.hit.dispatchEvent(new PointerEvent("click", { ...next.touch, detail: 1 }));
      expect(openings).toEqual([index]);
    }
    expect(firstPaintReports).toStrictEqual([undefined]);
    // 同一组件换图后再回来，只有不带局内状态的普通无主贴图可以跨图保留。
    const beforeMapReturn = cityDecodes.length;
    const returned = decodingImages();
    const owned = citySceneOf(upgraded);
    act(() => renderBoard(owned, upgraded));
    await act(async () => {
      runFrames();
      await returned;
    });
    expect(cityDecodes).toHaveLength(beforeMapReturn + 1);
    // 同一 WebView 再战时无主城不重复编解码，交互用新一局的候选和回调。
    const beforeRematch = rasters.size;
    const readyForRematch = cityDecodes.length;
    const rematchOpens: number[] = [];
    act(() => root.render(null));
    renderNext(rematchOpens, 2);
    await act(async () => runFrames());
    expect(cityDecodes).toHaveLength(readyForRematch);
    expect(rasters.size).toBe(beforeRematch);
    expect(firstPaintReports).toStrictEqual([undefined, undefined]);
    svgRef
      .current!.querySelector(TESTIDS.city(1))!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(rematchOpens).toEqual([1]);

    // 同一张图、同一席色，换局仍须重新准备本局的成片和首画回执。
    await commitCity(owned, upgraded);
    const beforeSwitch = cityDecodes.length;
    const fresh = decodingImages();
    nextCityDecode = (index) => cityDecodes[index]();
    act(() => renderBoard(owned, upgraded, layout, "再战"));
    expect(container.querySelector(".bv-city-backdrop")).toBeNull();
    await act(async () => {
      runFrames();
      await fresh;
    });
    expect(cityDecodes).toHaveLength(beforeSwitch + 1);
    expect(firstPaintReports).toStrictEqual([undefined, undefined, undefined]);

    // 放大失败要报错。随后易主仍可重试，不能解引用已失效的缓存。
    const decode = Image.prototype.decode;
    const failDecode = async () => {
      throw new Error("贴图解码中断");
    };
    Image.prototype.decode = failDecode;
    act(() => renderBoard(owned, upgraded, enlarged, "再战"));
    await act(async () => runFrames());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("贴图解码中断");
    Image.prototype.decode = decode;
    act(() => renderBoard(citySceneOf(sold), sold, layout, "再战"));
    await act(async () => runFrames());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(
      container.querySelector(TESTIDS.city(tile.index))!.getAttribute("aria-description"),
    ).toContain("无主");

    // 新密度需要重绘。失败时不能拿先前的图揭开对局。
    act(() => root.render(null));
    Image.prototype.decode = failDecode;
    renderNext(rematchOpens, 4);
    await act(async () => runFrames());
    expect(firstPaintReports.at(-1)).toBe("贴图解码中断");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("贴图解码中断");
    expect(container.querySelector(".bv-city-backdrop") === null).toBe(true);
  } finally {
    diag.stop();
    act(() => root.unmount());
    window.requestAnimationFrame = oldRequestFrame;
    window.cancelAnimationFrame = oldCancelFrame;
    globalThis.fetch = oldFetch;
    Image.prototype.decode = oldDecode;
    HTMLCanvasElement.prototype.getContext = oldContext;
    URL.createObjectURL = oldCreateURL;
    URL.revokeObjectURL = oldRevokeURL;
    container.remove();
  }
});
