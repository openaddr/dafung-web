import { afterAll, afterEach, beforeAll, expect, it, spyOn } from "bun:test";
import { computeBoardLayout, type CityCenters } from "@app/components/board/board-viewport";
import { TokenLayer } from "@app/components/board/TokenLayer";
import { getAudio, MediaAudioPlayer, setAudio, type SoundEvent } from "@app/fx/audio";
import { setSnapPin } from "@app/fx/catchup";
import { readCashVisibility } from "@app/fx/cash-visibility";
import { seatCashEntries } from "@app/fx/seat-cash-history";
import { readSeatBoard } from "@dafung/core/protocol/seat-queries";
import { useFxStore } from "@app/fx/fxStore";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { marchInspectionOf } from "@app/fx/presentation";
import { readPublicActions } from "@app/fx/public-actions";
import { cardLevy } from "@app/fx/public-cards";
import {
  cardImpactMs,
  CITY_STRIKE,
  fireTravelMs,
  FX,
  holdReadout,
  LAG,
  MARCH,
  nextFrame,
  PUBLIC_CARDS,
  setCatchupScale,
} from "@app/fx/timings";
import {
  installMotionPreference,
  prefersReducedMotion,
  readMotion,
} from "@app/hooks/use-media-query";
import { SeatReplica } from "@dafung/core/protocol/seat-replica";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { TESTIDS } from "@app/screens/game/testids";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { GameEngine } from "@dafung/core/engine/authority";
import type { SeatSummary } from "@dafung/core/protocol/seat-record";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { beginGameEventBatch, type GameEvent } from "@dafung/core/engine/game-events";
import {
  armPhase,
  armVisitor,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import { skillById } from "@dafung/core/engine/skills";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import mapData from "../../packages/core/maps/guanzhong.json";
import { grantIncomeCity, unownedRoute } from "../city-route";
import { finishTurnAndDraft } from "../turn-end";
import { soundEventOf } from "./record-audio";
import { seatEventBatch, seatSummary } from "./seat-summary";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

let FxLayer: typeof import("@app/fx/FxLayer").FxLayer;
beforeAll(async () => {
  ensureHappyDom();
  useFxStore.getState().resetFx(); // 安装受控时钟前收回其他测试留下的原生计时器。
  ({ FxLayer } = await import("@app/fx/FxLayer"));
});
afterAll(releaseHappyDom);
const device = () => (window as unknown as HappyDomWindow).happyDOM.settings.device;
afterEach(() => {
  device().prefersReducedMotion = "no-preference";
  setCatchupScale(1);
});

function makeEngine(kingdoms = ["魏", "蜀", "吴"]): GameEngine {
  const { board, catalog } = loadMap(mapData);
  return new GameEngine(board, catalog, createDice(7), {
    seats: kingdoms.map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
}

function startPlaying() {
  const engine = makeEngine();
  engine.beginCapitalSelection();
  while (engine.phase === "Setup") {
    const outcome = engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]);
    if (!outcome.ok) throw new Error(`选都失败 ${outcome.reason}`);
  }
  return engine;
}

function mountPresentation(
  source: { board: GameEngine["board"]; read: () => SeatSummary; march?: true },
  selfSeat: number | null = null,
) {
  const clock = installControlledClock({ monotonic: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const effects = new SnapshotEffects(
    () => {
      const { gameId, players } = source.read();
      return { board: source.board, gameId, players };
    },
    () => selfSeat,
  );
  const sources: Array<string | null> = [];
  const active = new Set<HTMLMediaElement>();
  const play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    sources.push(this.getAttribute("src"));
    active.add(this);
    return Promise.resolve();
  });
  const pause = spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    active.delete(this);
  });
  setAudio(new MediaAudioPlayer());
  function render(centers: CityCenters) {
    root.render(
      <>
        <svg id="board" />
        {source.march && (
          <TokenLayer
            centers={centers}
            players={source.read().players}
            cities={[]}
            setupUnselected={false}
          />
        )}
        <div data-testid={TESTIDS.seatRail}>
          {source.read().players.map((player, seat) => (
            <span key={player.id} data-testid={TESTIDS.seatCash(seat)} />
          ))}
        </div>
        <FxLayer centers={centers} />
      </>,
    );
  }
  act(() => {
    useGameStore.setState({ snapshot: { ...source.read(), events: [] } });
    render(computeBoardLayout(source.board).centers);
  });
  // happy-dom 不做棋盘排版，铜钱只需有可供换算的屏幕矩阵。
  const screen = new DOMMatrix();
  Object.defineProperty(document.getElementById("board"), "getScreenCTM", {
    configurable: true,
    value: () => screen,
  });
  return {
    screen,
    levy() {
      const { publicCards, strike, progress } = useFxStore.getState();
      return cardLevy(effects.publicActions.store.getState(), publicCards, strike, progress?.seq);
    },
    cash(seat: number) {
      const { strike, progress, pendingSeatChanges, pendingSupplies } = useFxStore.getState();
      const { players } = source.read();
      const cash = readCashVisibility(effects.publicActions.store.getState(), players, {
        playback: strike,
        progress,
        changes: pendingSeatChanges,
        supplies: pendingSupplies,
      });
      const held = cash.heldBalances.get(seat);
      return { balance: held === undefined ? players[seat].cash : held, groups: cash.groups };
    },
    moveCity(tileIndex: number) {
      const centers = [...computeBoardLayout(source.board).centers];
      centers[tileIndex] = { x: 120, y: 310 };
      act(() => render(centers));
    },
    get played() {
      return sources.map(soundEventOf);
    },
    recordings(event: SoundEvent) {
      return sources.filter((src) => soundEventOf(src) === event);
    },
    active,
    advance: clock.advance,
    frames: clock.frames,
    async present(events: GameEvent[], previousReaction: SeatSummary["pendingReaction"] = null) {
      await act(async () => {
        useNetStore.getState().pushEventBatch(events);
        const before = useGameStore.getState().snapshot!;
        effects.play(
          before.players.map((player) => player.position),
          marchInspectionOf(before),
          previousReaction,
        );
        useGameStore.setState({ snapshot: { ...source.read(), events: [] } });
      });
    },
    disconnect() {
      act(() => effects.dropStalledBatch());
    },
    alignSupplies() {
      act(() => effects.alignSupplies());
    },
    selectNextCard() {
      act(() => effects.alignStrikes("input"));
    },
    reduceMotion() {
      act(() => {
        changeMotion("reduce");
        effects.alignStrikes("reduce");
      });
    },
    swapBoard() {
      act(() => effects.voidQueuedForBoardSwap());
    },
    [Symbol.dispose]() {
      act(() => effects.dropStalledBatch());
      act(() => root.unmount());
      resetFxOrchestration();
      useGameStore.getState().reset();
      useNetStore.getState().reset();
      setAudio(null);
      play.mockRestore();
      pause.mockRestore();
      host.remove();
      clock.restore();
    },
  };
}

function cashFly(seat: number): Element {
  const coin = document.querySelector(`[data-testid="${TESTIDS.cashFly(seat)}"]`);
  if (coin == null) throw new Error("归账铜钱尚未起飞");
  return coin;
}

function finishCashFly(coin: Element): void {
  act(() => {
    coin.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
}

function closeRound(engine: GameEngine) {
  const count = engine.players.length;
  const lastSeat = (engine.roundAnchor + count - 1) % count;
  armPhase(engine, { activeIndex: lastSeat, phase: "Playing", turnPhase: "EndTurn" });
  beginGameEventBatch(engine);
  engine.endTurn();
  return engine
    .snapshot()
    .events.filter(
      (event): event is Extract<GameEvent, { kind: "cashChanged" }> =>
        event.kind === "cashChanged" && event.reason === "city-income",
    );
}

const modes = ["no-preference", "reduce"];
it.each(modes)(
  "六六大顺和车水马龙同拨归账，各席依次显示自身技名，三席八笔只响一声（%s）",
  async (motion) => {
    device().prefersReducedMotion = motion;
    const engine = makeEngine();
    armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "Roll" });
    for (const seat of [0, 1, 2]) engine.gainSkill(seat, "zhijin");
    for (const seat of [1, 2]) engine.gainSkill(seat, "shengougolei");
    for (const [offset, owner] of [1, 1, 1, 2, 2].entries()) {
      grantProperty(engine, owner, engine.board.at(offset + 1).propertyId, 1);
    }
    pinDice(engine, "march", [6]);
    using view = mountPresentation({
      march: true,
      board: engine.board,
      read: () => projectSeatSummary(engine, 0),
    });

    engine.submitCommand({ type: "rollAndMove" });
    await view.present(engine.snapshot().events);
    const coins = () => view.recordings("coin");
    await view.advance(0);
    expect(coins()).toHaveLength(1);
    const receipt = (seat: number) => useFxStore.getState().seatSkills.get(seat);
    for (const seat of [0, 1, 2])
      expect(receipt(seat)).toMatchObject({
        skillId: "zhijin",
        cash: 50,
        source: { kind: "die", die: 6, guohao: "魏" },
      });
    if (motion === "no-preference") {
      expect(receipt(1)?.pending).toEqual([]);
      await act(nextFrame);
      await view.frames(6 * MARCH.maxSegMs);
      expect(useFxStore.getState().marchArrival).toMatchObject({ walked: 6 });
    } else {
      expect(receipt(1)?.pending).toMatchObject(
        [1, 2, 3].map((tileIndex) => ({ source: { tileIndex } })),
      );
      expect(receipt(2)?.pending).toMatchObject(
        [4, 5].map((tileIndex) => ({ source: { tileIndex } })),
      );
      await view.advance(CITY_STRIKE.feedbackMs);
    }
    expect(receipt(0)).toBeUndefined();
    for (const seat of [1, 2])
      expect(receipt(seat)).toMatchObject({ skillId: "shengougolei", cash: 30 });
    expect(coins()).toHaveLength(1);
    view.disconnect();
    await view.advance(CITY_STRIKE.feedbackMs);
    expect(receipt(1)).toBeUndefined();
  },
);

it.each([false, true])("车水马龙逐城入账，每次行军每位城主只响一次，首批追平 %s", async (snap) => {
  device().prefersReducedMotion = "reduce";
  const engine = makeEngine(["魏", "蜀", "吴", "晋"]);
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "Roll" });
  engine.gainSkill(0, "yingzi");
  for (const owner of [1, 2]) engine.gainSkill(owner, "shengougolei");
  for (const owner of [1, 2, 3]) giveJinnang(engine, owner, ["半路杀出"]);
  // 蜀先连放三城，吴、晋放行后再遇蜀。晋没有车水马龙。
  const owners = [1, 1, 1, 2, 3, 1];
  for (const [index, owner] of owners.entries()) {
    grantProperty(engine, owner, engine.board.at(index + 1).propertyId, 1);
  }
  pinDice(engine, "march", [7, 5]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  const step = async (command: Parameters<GameEngine["submitCommand"]>[0]) => {
    expect(engine.submitCommand(command)).toBeUndefined();
    const { events } = seatEventBatch(engine, 0);
    await view.present(events);
    await view.advance(0);
    return events;
  };
  const cues: number[] = [];
  const pass = async (seat: number, income: number) => {
    expect(engine.pendingReaction?.view).toMatchObject({ kind: "march", ownerSeat: seat });
    const before = engine.players[seat].cash;
    const events = await step({ type: "respondReaction", seat, use: false });
    expect(events.filter((event) => event.kind === "cashChanged")).toMatchObject(
      income === 0 ? [] : [{ seat, reason: "skill", delta: income }],
    );
    expect(engine.players[seat].cash - before).toBe(income);
    cues.push(view.recordings("coin").length);
  };
  const expectReceipt = (seat: number) =>
    expect(useFxStore.getState().seatSkills.get(seat)).toMatchObject({
      skillId: "shengougolei",
      cash: 30,
    });
  await step({ type: "rollAndMove" });
  // 追平时首城照常入账，但不占用蜀本次行军的首声。
  setSnapPin(snap);
  try {
    await pass(1, 30);
    if (!snap) expectReceipt(1);
  } finally {
    setSnapPin(false);
  }
  await pass(1, 30);
  await pass(1, 30);
  await pass(2, 30);
  expectReceipt(2);
  await view.advance(CITY_STRIKE.feedbackMs * 3);
  await pass(3, 0);
  await pass(1, 30);
  expectReceipt(1);
  expect(engine.pendingReaction).toBeNull();
  await step({ type: "endDecision" });
  await step({ type: "rollAndMove" });
  await pass(2, 30);
  expectReceipt(2);
  expect(cues).toEqual([snap ? 0 : 1, 1, 1, 2, 2, 2, 3]);
});

it.each(modes)("细水长流连续到账，读屏报合计，收支分回合（%s）", async (motion) => {
  device().prefersReducedMotion = motion;
  const engine = makeEngine();
  const holders = motion === "reduce" ? [1] : [0, 2];
  for (const seat of holders) engine.gainSkill(seat, "suifeng");
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });

  for (const activeIndex of [0, 1]) {
    armPhase(engine, { activeIndex, phase: "Playing", turnPhase: "EndTurn" });
    beginGameEventBatch(engine);
    engine.endTurn();
    await view.present(seatEventBatch(engine, 0).events);
  }
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
  const { players, log } = projectSeatSummary(engine, 0);
  const board = readSeatBoard(players, engine);
  for (const seat of holders) {
    const { balance, groups } = view.cash(seat);
    expect(balance).toBe(10016);
    const entries = groups.flatMap((group) =>
      group.actions.flatMap((action) => seatCashEntries(seat, board, group, action, log)),
    );
    expect(entries).toMatchObject([
      { turn: 2, reason: "细水长流", amount: 8 },
      { turn: 1, reason: "细水长流", amount: 8 },
    ]);
    expect(useFxStore.getState().seatSkills.get(seat)).toMatchObject({
      skillId: "suifeng",
      cash: 16,
      pending: [],
    });
  }
  expect(view.played).not.toContain("coin");
});

it("两次细水长流之间触发六六大顺，原骰与实收立即可见，后续细水长流不排队补演", async () => {
  device().prefersReducedMotion = "reduce";
  const engine = makeEngine();
  engine.gainSkill(0, "suifeng");
  engine.gainSkill(0, "zhijin");
  pinDice(engine, "march", [6]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  const advanceTurn = async () => {
    armPhase(engine, { phase: "Playing", turnPhase: "EndTurn" });
    beginGameEventBatch(engine);
    engine.endTurn();
    await view.present(seatEventBatch(engine, 0).events);
  };
  await advanceTurn();
  armPhase(engine, { turnPhase: "Roll" });
  engine.submitCommand({ type: "rollAndMove" });
  await view.present(seatEventBatch(engine, 0).events);
  expect(useFxStore.getState().seatSkills.get(0)).toMatchObject({
    skillId: "zhijin",
    cash: 50,
    source: { kind: "die", die: 6 },
  });
  await advanceTurn();
  expect(view.cash(0).balance).toBe(10066);
  await view.advance(CITY_STRIKE.feedbackMs);
  expect(useFxStore.getState().seatSkills.get(0)).toBeUndefined();
});

it.each(["在途", "撤回"])("回都补给与下席细水长流同拨，补给%s时按剩余收入归账", async (mode) => {
  const engine = startPlaying();
  const seat = engine.roundAnchor;
  const next = (seat + 1) % engine.players.length;
  engine.gainSkill(next, "suifeng");
  const { capitalIndex } = engine.players[seat];
  placePlayer(engine, seat, (capitalIndex + engine.board.count - 1) % engine.board.count);
  armPhase(engine, { turnPhase: "Roll" });
  pinDice(engine, "march", [1]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, seat),
  });
  engine.submitCommand({ type: "rollAndMove" });
  const { events } = seatEventBatch(engine, seat);
  // 只交付回都后的收支，省去前段行军。
  await view.present(events.slice(events.findIndex((e) => e.kind === "cashChanged")));
  const supply = cashFly(seat);
  if (mode === "撤回") view.alignSupplies();
  expect(supply.isConnected).toBe(mode === "在途");
  expect(useFxStore.getState().seatSkills.get(next)).toMatchObject({ skillId: "suifeng" });
  expect(view.played).toEqual([]);
  finishCashFly(supply);
  expect(view.played).toEqual(mode === "在途" ? ["coin"] : []);
});

it("跨回合的攻陷分银和细水长流各 8 两，细水长流原位更新，分银抵达时才响", async () => {
  const engine = makeEngine();
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  const salary = { seat: 1, round: 1, turn: 2 };
  await view.present([
    {
      kind: "cashChanged",
      seat: 0,
      round: 1,
      turn: 1,
      delta: 8,
      reason: "city-conquest-pool",
      cityReward: { propertyId: "prop-jieting", cashAfter: 10008 },
    },
    { kind: "cashChanged", ...salary, delta: 8, reason: "skill" },
    { kind: "skillFired", ...salary, skillId: "suifeng", moment: "TurnStart" },
  ]);
  expect(useFxStore.getState().seatSkills.get(1)).toMatchObject({ skillId: "suifeng", cash: 8 });
  expect(view.played).toEqual([]);
  finishCashFly(cashFly(0));
  expect(view.played).toEqual(["coin"]);
});

it("连续横征首笔只让实付席随汇总款收线，下一笔收齐零款才静显零实收", async () => {
  const engine = makeEngine();
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "AwaitingJinnang" });
  setCash(engine, 1, 0);
  setCash(engine, 2, 7);
  giveJinnang(engine, 0, ["横征暴敛", "横征暴敛"]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  const levy = { type: "useJinnang", cardId: "横征暴敛" } as const;
  expect(engine.submitCommand(levy)).toBeUndefined();
  await view.present(engine.snapshot().events);
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
  await view.advance(cardImpactMs(true));
  const { publicCards, cashFlies } = useFxStore.getState();
  expect(publicCards?.table).toMatchObject({ targets: { ids: [1, 2] } });
  expect(cashFlies).toHaveLength(1);
  const [receipt] = cashFlies;
  expect(receipt.amount).toBe(7);
  expect(receipt.levy?.aim).toBe(publicCards?.aim);
  expect(receipt.levy?.payers).toEqual(new Set([2]));
  expect(view.levy()).toBeUndefined();
  finishCashFly(cashFly(0));
  expect(view.levy()).toBe(7);
  expect(useFxStore.getState().levyReceipts.get(1)?.delta).toBe(0);
  expect(useFxStore.getState().cashFlies).toHaveLength(0);

  expect(engine.submitCommand(levy)).toBeUndefined();
  const { events } = seatEventBatch(engine, 0);
  const split = events.findIndex((row) => row.kind === "cashChanged" && row.seat === 2);
  expect(split).toBeGreaterThan(0);
  await view.present(events.slice(0, split));
  await view.advance(cardImpactMs(true));
  expect(view.levy()).toBeUndefined();
  await view.present(events.slice(split));
  expect(view.levy()).toBe(0);
  expect(view.played).toEqual(["cashTransfer"]);
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
});

it("连续横征遇途中静音，恢复后只响新交接且换一条录音", async () => {
  const engine = makeEngine();
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "AwaitingJinnang" });
  giveJinnang(engine, 0, ["横征暴敛", "横征暴敛", "横征暴敛"]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  for (const mute of [false, true, false]) {
    engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
    await view.present(seatEventBatch(engine, 0).events);
    await view.advance(cardImpactMs(true));
    const payment = cashFly(0);
    if (mute) {
      getAudio().setMuted(true);
      getAudio().setMuted(false);
    }
    finishCashFly(payment);
    if (mute) expect(view.played).toEqual(["cashTransfer"]);
  }
  expect(view.played).toEqual(["cashTransfer", "cashTransfer"]);
  const [first, last] = view.recordings("cashTransfer");
  expect(last).not.toBe(first);
});

it("同一席因都城实扣触发渔翁得利，再收即时奖励和分池，减动与归座逐笔顺序相同", async () => {
  device().prefersReducedMotion = "reduce";
  const engine = startPlaying();
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  engine.gainSkill(0, "yuli");
  const city = engine.board.at(engine.players[1].capitalIndex);
  setDefense(engine, 1, city.propertyId, 1);
  setCash(engine, 1, 101);
  giveJinnang(engine, 0, ["投石"]);
  giveJinnang(engine, 1, []);
  const read = () => projectSeatSummary(engine, 2);
  using view = mountPresentation({ board: engine.board, read });
  const stone = { type: "useJinnang", cardId: "投石" } as const;
  expect(engine.submitCommand(stone)).toBeUndefined();
  expect(engine.submitCommand({ ...stone, targets: [city.index] })).toBeUndefined();
  await view.present(seatEventBatch(engine, 2).events);
  const snapshot = { ...read(), events: [] };
  const board = readSeatBoard(snapshot.players, engine);
  for (const groups of [view.cash(0).groups, readPublicActions(snapshot, engine.board, 1)]) {
    const rows = groups
      .filter(({ kind }) => kind === "turn")
      .flatMap((group) =>
        group.actions.flatMap((action) => seatCashEntries(0, board, group, action, snapshot.log)),
      );
    expect(rows.map(({ reason, amount }) => [reason, amount])).toEqual([
      ["渔翁得利", 15],
      ["即时奖励", 5],
      ["结算分池", 50],
    ]);
  }
});

it.each(modes)("横征只响交接，三席渔翁得利按首次失去银子的对手分列（%s）", async (motion) => {
  device().prefersReducedMotion = motion;
  const engine = makeEngine();
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "AwaitingJinnang" });
  for (const seat of [0, 1, 2]) engine.gainSkill(seat, "yuli");
  giveJinnang(engine, 0, ["横征暴敛"]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });

  engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  await view.present(engine.snapshot().events);
  if (motion === "no-preference") {
    await view.advance(cardImpactMs(true));
    const collector = engine.players[0].id;
    expect(
      useFxStore.getState().cashFlies.filter(({ playerId }) => playerId === collector),
    ).toMatchObject([{ amount: 40, levy: { payers: new Set([1, 2]) } }]);
    finishCashFly(cashFly(1));
    expect(useFxStore.getState().seatSkills.get(0)).toBeUndefined();
    expect(view.played).toEqual([]);
    finishCashFly(cashFly(0));
    finishCashFly(cashFly(2));
  }
  for (const [seat, guohao] of ["蜀", "吴", "蜀"].entries()) {
    expect(useFxStore.getState().seatSkills.get(seat)).toMatchObject({
      skillId: "yuli",
      source: { kind: "loss", guohao, amount: 20 },
      cash: 15,
    });
  }
  expect(useFxStore.getState().seatSkills.get(0)!.pending).toMatchObject([
    { skillId: "yuli", source: { kind: "loss", guohao: "吴", amount: 20 }, cash: 15 },
  ]);
  expect(view.played).toEqual(["cashTransfer"]);
});

it("三席铜钱共用沙盘和席位条测量，分笔抵达不重测，收齐后停止监听", () => {
  const engine = startPlaying();
  using _view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  const svg = document.querySelector<SVGSVGElement>("#board")!;
  const rail = document.querySelector(`[data-testid="${TESTIDS.seatRail}"]`)!;
  Object.defineProperties(rail, { clientHeight: { value: 80 }, scrollHeight: { value: 120 } });
  using board = spyOn(svg, "getBoundingClientRect");
  using strip = spyOn(rail, "getBoundingClientRect");
  using matrix = spyOn(svg, "getScreenCTM");
  using resize = spyOn(ResizeObserver.prototype, "observe");
  using projection = spyOn(MutationObserver.prototype, "observe");
  const arrived: number[] = [];
  act(() => {
    engine.players.forEach(({ id, position }, seat) =>
      useFxStore.getState().spawnCashFly(id, 10, { tileIndex: position }, () => arrived.push(seat)),
    );
  });
  const coins = [0, 1, 2].map(cashFly);
  const reads = () =>
    [board, strip, matrix, resize, projection].map((spy) => spy.mock.calls.length);
  // 视口监听与起飞各读一次沙盘，之后滚动只读一次。
  expect(reads()).toEqual([2, 1, 1, 1, 1]);
  finishCashFly(coins[1]);
  expect(arrived).toEqual([1]);
  expect(reads()).toEqual([2, 1, 1, 1, 1]);
  act(() => {
    rail.dispatchEvent(new Event("scroll"));
  });
  expect(reads()).toEqual([3, 2, 2, 1, 1]);
  finishCashFly(coins[2]);
  finishCashFly(coins[0]);
  expect(arrived).toEqual([1, 2, 0]);
  rail.dispatchEvent(new Event("scroll"));
  expect(reads()).toEqual([3, 2, 2, 1, 1]);
});

it("安卓冷启减动，WebView 媒体查询滞留时仍能恢复飞钱、途中停下并只交割一次", async () => {
  device().prefersReducedMotion = "reduce";
  let reduced = true;
  using _preference = {
    [Symbol.dispose]: installMotionPreference({ current: () => (reduced ? "0" : "unset") }),
  };
  expect(readMotion()).toEqual({ host: "android", animator: 0, media: true, reduced: true });
  expect(holdReadout(100)).toBeUndefined();
  reduced = false;
  window.dispatchEvent(new Event("dafung-motion"));
  expect(readMotion()).toEqual({ host: "android", animator: null, media: true, reduced: false });
  expect(prefersReducedMotion()).toBe(false);
  expect(document.documentElement.hasAttribute("data-reduced-motion")).toBe(false);
  const engine = makeEngine();
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "AwaitingJinnang" });
  engine.gainSkill(1, "yuli");
  giveJinnang(engine, 0, ["横征暴敛"]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  engine.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });
  await view.present(engine.snapshot().events);
  await view.advance(cardImpactMs(true));
  const transfer = cashFly(0);
  const skill = cashFly(1);
  // WebView 迟到的上一次变更不能影响已起飞的铜钱。
  changeMotion("no-preference");
  let waiting = true;
  void holdReadout(500)!.then(() => (waiting = false));
  reduced = true;
  act(() => window.dispatchEvent(new Event("dafung-motion")));
  await Promise.resolve();
  expect(waiting).toBe(false);
  expect(document.documentElement.hasAttribute("data-reduced-motion")).toBe(true);
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
  expect(useFxStore.getState().seatSkills.get(1)).toMatchObject({ skillId: "yuli", cash: 15 });
  expect(view.played).toEqual(["cashTransfer"]);
  // 后台期间漏过系统通知。页面恢复时先重读，再交还下一次动作。
  reduced = false;
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(prefersReducedMotion()).toBe(false);
  finishCashFly(transfer);
  finishCashFly(skill);
  expect(view.played).toHaveLength(1);
});

it.each(["断线", "吸附", "换图"] as const)(
  "%s收回已起飞的归账，迟到的抵达保持静默",
  async (boundary) => {
    const engine = makeEngine();
    grantProperty(engine, 0, "prop-youzhou", 1);
    using view = mountPresentation({
      board: engine.board,
      read: () => projectSeatSummary(engine, 0),
    });

    await view.present([
      { kind: "cashChanged", seat: 0, round: 1, turn: 1, delta: 10, reason: "skill" },
    ]);
    const coin = cashFly(0);
    if (boundary === "吸附") {
      setSnapPin(true);
      try {
        await view.present(closeRound(engine));
      } finally {
        setSnapPin(false);
      }
    } else if (boundary === "换图") {
      view.swapBoard();
    } else {
      view.disconnect();
    }
    expect(coin.isConnected).toBe(false);
    finishCashFly(coin);
    expect(view.played).toEqual([]);
  },
);

it("归账后本席摸牌，回都达标进入终局前序时撤下纸声，补给仍随抵达响起", async () => {
  const engine = startPlaying();
  const seat = engine.roundAnchor;
  const last = (seat + engine.players.length - 1) % engine.players.length;
  grantIncomeCity(engine, last, "县");
  armPhase(engine, { activeIndex: last, turnPhase: "EndTurn" });
  placePlayer(engine, seat, engine.board.at(engine.players[seat].capitalIndex - 1).index);
  setCash(engine, seat, 29_000);
  pinDice(engine, "march", [1]);
  using view = mountPresentation(
    { board: engine.board, read: () => projectSeatSummary(engine, seat) },
    seat,
  );
  const events: GameEvent[] = [];
  finishTurnAndDraft(engine, () => events.push(...seatEventBatch(engine, seat).events));
  expect(events.some(({ kind }) => kind === "jinnangDrawn")).toBe(true);
  await view.present(events);
  await view.advance(50);
  expect(view.played).toEqual(["coin"]);

  expect(engine.submitCommand({ type: "useJinnang", cardId: null })).toBeUndefined();
  await view.present(seatEventBatch(engine, seat).events);
  expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  await view.present(seatEventBatch(engine, seat).events);
  await act(() => nextFrame());
  await view.advance(FX.drawAfterCoinMs);
  expect(useFxStore.getState().victoryPresentation?.phase).toBe("prelude");
  expect(view.played).toEqual(["coin", "diceLand"]);
  finishCashFly(cashFly(seat));
  expect(view.played).toEqual(["coin", "diceLand", "coin"]);
});

it("连发投石和冲车后立即接选，途中静音再打开不补播排队的推进声", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const city = grantIncomeCity(engine, 1, "郡");
  giveJinnang(engine, 0, ["投石", "冲车"]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  const events = ["投石", "冲车"].flatMap((cardId) => {
    const card = { type: "useJinnang", cardId } as const;
    expect(engine.submitCommand(card)).toBeUndefined();
    expect(engine.submitCommand({ ...card, targets: [city.index] })).toBeUndefined();
    return engine.gameEvents;
  });
  await view.present(seatEventBatch(engine, 0, events).events);
  view.selectNextCard();
  expect(view.played).toEqual(["stoneFlight"]);
  getAudio().setMuted(true);
  getAudio().setMuted(false);
  await view.advance(CITY_STRIKE.readoutMs);
  expect(view.played).toEqual(["stoneFlight"]);
});

it("攻陷还在播放时回都判胜，排在城损后的草船借箭不再登记纸声", async () => {
  const engine = startPlaying();
  const seat = engine.activeIndex;
  const owner = (seat + 1) % engine.players.length;
  const city = grantIncomeCity(engine, owner, "县");
  setDefense(engine, owner, city.propertyId, 1);
  engine.gainSkill(owner, "caochuanjiejian");
  armPhase(engine, { turnPhase: "AwaitingJinnang" });
  for (const player of engine.players.keys())
    giveJinnang(engine, player, player === seat ? ["投石"] : []);
  const from = engine.board.at(engine.players[seat].capitalIndex - 1).index;
  placePlayer(engine, seat, from);
  setCash(engine, seat, 29_000);
  pinDice(engine, "march", [1]);
  using view = mountPresentation(
    { board: engine.board, read: () => projectSeatSummary(engine, owner) },
    owner,
  );
  const card = { type: "useJinnang", cardId: "投石" } as const;
  expect(engine.submitCommand(card)).toBeUndefined();
  expect(engine.submitCommand({ ...card, targets: [city.index] })).toBeUndefined();
  expect(engine.players[owner].jinnangHand).toEqual(["投石"]);
  await view.present(seatEventBatch(engine, owner).events);
  const near = engine.board.distance(from, city.index) <= 1;
  for (const ms of [
    CITY_STRIKE.source(near, "投石"),
    CITY_STRIKE.card(near, "投石"),
    CITY_STRIKE.line(near, "投石"),
  ])
    await view.advance(ms);
  expect(engine.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  await view.present(seatEventBatch(engine, owner).events);
  expect(useFxStore.getState().victoryPresentation?.phase).toBe("prelude");
  for (const ms of [CITY_STRIKE.breachMs, CITY_STRIKE.vacateMs, CITY_STRIKE.takeoverMs])
    await view.advance(ms);
  finishCashFly(cashFly(seat));
  await view.advance(0);
  await view.advance(FX.drawAfterCoinMs);
  expect(view.played).toContain("cityConquest");
  expect(view.played).not.toContain("jinnangDraw");
});

it("吸附让已响的归账短声渐出，同时丢掉过时的归账", async () => {
  const engine = makeEngine();
  grantProperty(engine, 0, "prop-youzhou", 1);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });
  await view.present(closeRound(engine));
  const [coin] = view.active;
  const startVolume = coin.volume;

  setSnapPin(true);
  try {
    await view.present(closeRound(engine));
  } finally {
    setSnapPin(false);
  }
  expect(view.active.has(coin)).toBe(true);
  await view.advance(48);
  expect(coin.volume).toBeGreaterThan(0);
  expect(coin.volume).toBeLessThan(startVolume);
  await view.advance(150);
  expect(view.active.has(coin)).toBe(false);
  expect(view.played).toEqual(["coin"]);
});

function castFireWall(engine: GameEngine, tileIndex: number): void {
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [tileIndex] });
}

it("净化立即补摸，续选时先响水声，再响一次入手纸声", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const [city] = unownedRoute(engine, 1);
  placePlayer(engine, 0, city.index);
  grantProperty(engine, 1, city.propertyId, 3);
  giveJinnang(engine, 0, ["火烧连营", "净化"]);
  castFireWall(engine, city.index);
  using view = mountPresentation(
    { board: engine.board, read: () => projectSeatSummary(engine, 0) },
    0,
  );
  const card = { type: "useJinnang", cardId: "净化" } as const;
  expect(engine.submitCommand(card)).toBeUndefined();
  expect(engine.submitCommand({ ...card, targets: [city.index] })).toBeUndefined();
  await view.present(seatEventBatch(engine, 0).events);
  expect(engine.players[0].jinnangHand).toHaveLength(1);
  view.selectNextCard();
  await view.advance(FX.drawAfterCoinMs - 1);
  expect(view.played).toEqual(["purify"]);
  await view.advance(1);
  expect(view.played).toEqual(["purify", "jinnangDraw"]);
});

it.each([
  ["亮牌", false],
  ["亮牌", true],
  ["空城", false],
  ["易主", false],
  ["易主", true],
] as const)(
  "连营两城在%s时续选，实收立即交还，合响一次分银（切减动 %s）",
  async (stage, reduce) => {
    const engine = makeEngine();
    armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const [first, second] = unownedRoute(engine, 2);
    placePlayer(engine, 0, first.index);
    for (const city of [first, second]) grantProperty(engine, 1, city.propertyId, 1);
    setDefense(engine, 1, second.propertyId, 1);
    giveJinnang(engine, 0, ["火烧连营", "急行令"]);
    using view = mountPresentation(
      { board: engine.board, read: () => projectSeatSummary(engine, 0) },
      0,
    );
    const before = engine.players[0].cash;
    castFireWall(engine, first.index);
    await view.present(seatEventBatch(engine, 0).events);
    await view.advance(CITY_STRIKE.source(true));
    if (stage !== "亮牌") {
      for (const ms of [
        CITY_STRIKE.card(true),
        CITY_STRIKE.line(true),
        CITY_STRIKE.breachMs / 2,
        CITY_STRIKE.breachMs / 2,
      ])
        await view.advance(ms);
      if (stage === "易主") await view.advance(CITY_STRIKE.vacateMs);
    }
    expect(engine.players[0].cash).toBeGreaterThan(before);
    expect(view.cash(0).balance).toBe(before);
    view.selectNextCard();
    expect(view.cash(0).balance).toBe(engine.players[0].cash);
    expect(view.played).not.toContain("coin");
    const early = stage === "亮牌" && reduce;
    if (early) {
      await view.advance(50);
      expect(view.played).toEqual(["fireSweep"]);
    }
    if (reduce) view.reduceMotion();
    const expected: SoundEvent[] = early
      ? ["fireSweep", "coin"]
      : ["fireSweep", "cityConquest", "coin"];
    if (early) expect(view.played).toEqual(expected);
    await view.advance(CITY_STRIKE.readoutMs);
    expect(view.played).toEqual(expected);
  },
);

it.each<[string, SoundEvent[], SoundEvent[]]>([
  ["合批", ["coin"], ["coin", "cityBreach"]],
  ["分批", ["coin"], ["coin", "cityBreach"]],
  ["撤回", ["cityBreach"], ["cityBreach"]],
  ["在途关再开", ["cityBreach"], ["cityBreach"]],
  ["静音抵达", [], []],
  ["补给响后关再开", ["coin"], ["coin"]],
])(
  "回都补给与燃烧破防相接，碎石只在补给响过时让出扣防拍（%s）",
  async (delivery, atDefense, atLowered) => {
    const engine = startPlaying();
    const seat = engine.activeIndex;
    const owner = (seat + 1) % engine.players.length;
    // 两侧无主，只有这一城在第三个后续回合的回都补给后烧至降级。
    const [, city] = unownedRoute(engine, 3);
    grantProperty(engine, owner, city.propertyId, 2);
    setDefense(engine, owner, city.propertyId, 4);
    placePlayer(engine, seat, city.index);
    giveJinnang(engine, seat, ["火烧连营"]);
    // 从第 2 轮开始，避免跨轮选技学会空城计而改变燃烧结果。
    armPhase(engine, { round: 2, turnPhase: "AwaitingJinnang" });
    castFireWall(engine, city.index);
    for (let i = 0; i < 3; i++) finishTurnAndDraft(engine);
    const { capitalIndex } = engine.players[seat];
    placePlayer(engine, seat, (capitalIndex + engine.board.count - 1) % engine.board.count);
    armPhase(engine, { turnPhase: "Roll" });
    pinDice(engine, "march", [1]);
    using view = mountPresentation({
      board: engine.board,
      read: () => projectSeatSummary(engine, seat),
    });
    engine.submitCommand({ type: "rollAndMove" });
    const { events } = seatEventBatch(engine, seat);
    const supply = events.findIndex((e) => e.kind === "cashChanged" && e.reason === "supply");
    if (delivery === "分批") {
      await view.present(events.slice(supply, supply + 1));
      await view.present(events.slice(supply + 1));
    } else await view.present(events.slice(supply));
    const coin = cashFly(seat);
    const audio = getAudio();
    if (delivery === "在途关再开" || delivery === "静音抵达") audio.setMuted(true);
    if (delivery === "在途关再开") audio.setMuted(false);
    await act(async () => {
      if (delivery === "撤回") view.alignSupplies();
      finishCashFly(coin);
    });
    expect(useFxStore.getState().strike.frame?.stage).toBe("defense");
    expect(view.played).toEqual(atDefense);
    if (delivery === "补给响后关再开") audio.setMuted(true);
    if (delivery === "静音抵达" || delivery === "补给响后关再开") audio.setMuted(false);
    await view.advance(CITY_STRIKE.breachMs);
    expect(useFxStore.getState().strike.frame?.stage).toBe("lowered");
    expect(view.played).toEqual(atLowered);
  },
);

it.each(["合批", "分批"])(
  "县城燃烧攻陷后同席还领守城收益，%s两次增量不互相覆盖",
  async (delivery) => {
    const engine = makeEngine(["魏", "蜀", "吴", "汉"]);
    armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const [city] = unownedRoute(
      engine,
      1,
      ([target]) => engine.catalog.get(target.propertyId)!.tier === "县",
    );
    grantProperty(engine, 1, city.propertyId, 1);
    setDefense(engine, 1, city.propertyId, 4);
    placePlayer(engine, 0, city.index);
    giveJinnang(engine, 0, ["火烧连营"]);
    castFireWall(engine, city.index);
    const endTurn = () => {
      armPhase(engine, { turnPhase: "AwaitingDecision" });
      engine.submitCommand({ type: "endDecision" });
    };
    for (let i = 0; i < 3; i++) endTurn();
    setCash(engine, 0, 3500);
    using view = mountPresentation({
      board: engine.board,
      read: () => projectSeatSummary(engine, 0),
    });
    endTurn();
    const { events } = seatEventBatch(engine, 0);
    if (delivery === "分批") {
      const split = events.findIndex(({ kind }) => kind === "roundEnded");
      await view.present(events.slice(0, split));
      await view.present(events.slice(split));
    } else await view.present(events);
    const coins = () => view.recordings("coin");
    for (const ms of [CITY_STRIKE.breachMs, CITY_STRIKE.vacateMs, CITY_STRIKE.takeoverMs])
      await view.advance(ms);
    expect(view.cash(0).balance).toBe(3500);
    finishCashFly(cashFly(0));
    await view.advance(0);
    expect(view.cash(0).balance).toBe(3730);
    expect(coins()).toHaveLength(1);
    await view.advance(FX.cashGlowMs);
    expect(view.cash(0).balance).toBe(3805);
    expect(coins()).toHaveLength(2);
    expect(coins()[1]).not.toBe(coins()[0]);
  },
);

async function reachFireWallHit(view: ReturnType<typeof mountPresentation>, speed = 1) {
  const source = CITY_STRIKE.source(false);
  setCatchupScale(speed);
  await view.advance(source);
  await view.advance(CITY_STRIKE.card(false));
  expect(view.played).toEqual([]);
  await view.advance(CITY_STRIKE.line(false));
  expect(view.played).toEqual(["fireSweep"]);
  // 两城平分扣防时间，先让首城在命中声前交还，余下时间计入次城。
  const first = Math.round(CITY_STRIKE.breachMs / 2);
  await view.advance(first);
  await view.advance(fireTravelMs(CITY_STRIKE.fireSweepMs) / 2 - first);
  expect(view.played).toEqual(["fireSweep", "cityHit"]);
}

it("同一拍的处变不惊和攻城奖励被城损演出隔开，仍只响一次普通归账", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  engine.gainSkill(1, "chubianbujing");
  giveJinnang(engine, 0, ["火烧连营"]);
  const [source] = unownedRoute(engine, 1);
  grantProperty(engine, 1, source.propertyId, 1);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });

  castFireWall(engine, source.index);
  await view.present(engine.snapshot().events);
  await reachFireWallHit(view);
  finishCashFly(cashFly(1));
  finishCashFly(cashFly(0));
  await view.advance(0);
  expect(view.recordings("coin")).toHaveLength(1);
});

it.each([1, LAG.scaleMax])(
  "%s 倍速连营两城合计前收住火声，稍后抵达的处变不惊只亮技名和实收",
  async (speed) => {
    const engine = makeEngine();
    armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    engine.gainSkill(1, "chubianbujing");
    giveJinnang(engine, 0, ["火烧连营"]);
    const [source, next] = unownedRoute(engine, 2);
    for (const city of [source, next]) grantProperty(engine, 1, city.propertyId, 1);
    using view = mountPresentation({
      board: engine.board,
      read: () => projectSeatSummary(engine, 0),
    });

    castFireWall(engine, source.index);
    await view.present(seatEventBatch(engine, 0).events);
    await reachFireWallHit(view, speed);
    const [sweep] = view.active;
    expect(soundEventOf(sweep.getAttribute("src"))).toBe("fireSweep");
    await view.advance(CITY_STRIKE.breachMs - fireTravelMs(CITY_STRIKE.fireSweepMs) / 2);
    expect(view.active.has(sweep)).toBe(false);
    const expected: SoundEvent[] = ["fireSweep", "cityHit", "coin"];
    expect(view.played).toEqual(expected);
    await view.advance(FX.cashFlyMs - CITY_STRIKE.breachMs);
    finishCashFly(cashFly(1));
    expect(useFxStore.getState().seatSkills.get(1)).toMatchObject({
      skillId: "chubianbujing",
      cash: 15,
    });
    expect(view.played).toEqual(expected);
  },
);

it("处变不惊在等答时独立发声，连续两批识破的收益让出恢复回音", async () => {
  const engine = makeEngine();
  armPhase(engine, {
    phase: "Playing",
    activeIndex: 0,
    turnPhase: "AwaitingJinnang",
    turnNumber: 1,
  });
  for (const seat of [0, 1]) engine.gainSkill(seat, "chubianbujing");
  giveJinnang(engine, 0, ["兵粮寸断", "识破诡计"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  const read = () => projectSeatSummary(engine, 2);
  using view = mountPresentation({ board: engine.board, read });
  engine.submitCommand({ type: "useJinnang", cardId: "兵粮寸断" });
  engine.submitCommand({ type: "useJinnang", cardId: "兵粮寸断", targets: [1] });
  await view.present(seatEventBatch(engine, 2).events);
  await view.advance(FX.cashFlyMs);
  finishCashFly(cashFly(1));
  expect(view.played).toEqual(["coin"]);
  expect(useFxStore.getState().seatSkills.get(1)).toMatchObject({
    source: { kind: "card", guohao: "魏", cardId: "兵粮寸断" },
  });

  for (const seat of [1, 0]) {
    const { pendingReaction } = read();
    engine.submitCommand({ type: "respondReaction", seat, use: true, cardId: "识破诡计" });
    await view.present(seatEventBatch(engine, 2).events, pendingReaction);
  }
  await view.advance(PUBLIC_CARDS.enterMs);
  await view.advance(FX.cashFlyMs - PUBLIC_CARDS.enterMs);
  finishCashFly(cashFly(0));
  await view.advance(PUBLIC_CARDS.enterMs);
  finishCashFly(cashFly(1));
  expect(view.played).toEqual(["coin", "jinnangRestored"]);
  // 同一原计下，蜀因原计和反识破各得一次，魏只因蜀实际打出的识破得一次。
  const snapshot = { ...read(), events: [] };
  const board = readSeatBoard(snapshot.players, engine);
  for (const groups of [view.cash(1).groups, readPublicActions(snapshot, engine.board, 1)]) {
    const income = (seat: number) =>
      groups.flatMap((group) =>
        group.actions.flatMap((action) =>
          seatCashEntries(seat, board, group, action, snapshot.log),
        ),
      );
    expect(income(1)).toMatchObject([
      { detail: "魏 · 兵粮寸断", amount: 15 },
      { detail: "魏 · 识破诡计", amount: 15 },
    ]);
    expect(income(0)).toMatchObject([{ detail: "蜀 · 识破诡计", amount: 15 }]);
  }
});

it("放行另批到达，处变不惊正赶上同一座城破防时留白", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  engine.gainSkill(1, "chubianbujing");
  giveJinnang(engine, 0, ["火烧连营"]);
  giveJinnang(engine, 1, ["识破诡计"]);
  const [source] = unownedRoute(engine, 1);
  grantProperty(engine, 1, source.propertyId, 2);
  setDefense(engine, 1, source.propertyId, 1);
  const read = () => projectSeatSummary(engine, 2);
  using view = mountPresentation({ board: engine.board, read });
  castFireWall(engine, source.index);
  await view.present(seatEventBatch(engine, 2).events);
  await view.advance(CITY_STRIKE.source(false));
  await view.advance(CITY_STRIKE.card(false));
  await view.advance(CITY_STRIKE.line(false));
  await view.advance(FX.cashFlyMs - 100);
  const { pendingReaction } = read();
  engine.submitCommand({ type: "respondReaction", seat: 1, use: false });
  await view.present(seatEventBatch(engine, 2).events, pendingReaction);
  await view.advance(100);
  finishCashFly(cashFly(1));
  expect(view.played).toEqual(["fireSweep"]);
  await view.advance(CITY_STRIKE.breachMs - 100);
  expect(view.played).toEqual(["fireSweep", "cityBreach"]);
});

it("第二张火烧连营的识破窗重连后放行，旁观席只听一次新归账声", async () => {
  let authority = makeEngine();
  const observer = 2;
  armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(authority, 0, ["火烧连营", "火烧连营"]);
  // 首张只命中一城，隔开两格，第二张才会同时命中三城。
  const [first, , , second, neighbor, last] = unownedRoute(authority, 6);
  placePlayer(authority, 0, second.index);
  grantProperty(authority, 1, first.propertyId, 1);
  for (const city of [second, neighbor]) {
    grantProperty(authority, 1, city.propertyId, 1);
    setDefense(authority, 1, city.propertyId, 3);
  }
  grantProperty(authority, 1, last.propertyId, 1);

  const rehydrate = () =>
    new SeatReplica(JSON.parse(JSON.stringify(seatSummary(authority, observer))));
  let replica = rehydrate();
  using view = mountPresentation({ board: authority.board, read: () => replica.snapshot });
  const restartAuthority = () => {
    const saved = JSON.parse(JSON.stringify(authority.snapshot()));
    authority = makeEngine();
    authority.restoreFromSnapshot(saved);
  };
  const deliver = async () => {
    const frame = seatEventBatch(authority, observer);
    const { pendingReaction } = replica.snapshot;
    replica.apply(frame);
    await view.present(frame.events, pendingReaction);
  };
  const sounds = () => view.recordings("coin");

  castFireWall(authority, first.index);
  await deliver();
  await reachFireWallHit(view);
  finishCashFly(cashFly(0));
  await view.advance(0);
  expect(sounds()).toHaveLength(1);
  const turn = authority.turnNumber;
  view.disconnect();
  restartAuthority();

  giveJinnang(authority, 1, ["识破诡计"]);
  castFireWall(authority, second.index);
  expect(authority.turnPhase).toBe("AwaitingReaction");
  replica = rehydrate();
  restartAuthority();

  authority.submitCommand({ type: "respondReaction", seat: 1, use: false });
  expect(authority.turnNumber).toBe(turn);
  expect(authority.turnPhase).toBe("Roll");
  await deliver();
  // 两城先完成易主，第三城只扣防。推进到下一次归账，不触发铜钱抵达。
  for (let elapsed = 0; elapsed < 5000 && sounds().length < 2; elapsed += 200)
    await view.advance(200);
  expect(useFxStore.getState().cashFlies).toEqual([]);
  expect(sounds()).toHaveLength(2);
});

it.each(["起飞前", "飞行中"])("成交卖家%s滚出左翼，立即交接一次且不抢滚动", async (stage) => {
  const engine = startPlaying();
  const buyer = engine.roundAnchor;
  const seller = (buyer + 1) % engine.players.length;
  const city = engine.board.at(engine.players[seller].capitalIndex);
  engine.gainSkill(buyer, "delongwangshu");
  const buyerBefore = engine.players[buyer].cash;
  giveTreasure(engine, seller, [{ id: "hat", name: "草帽", level: 1 }]);
  placePlayer(engine, buyer, city.index);
  armVisitor(engine, city.propertyId!, seller);
  armPhase(engine, { activeIndex: buyer, turnPhase: "AwaitingTreasureOwner" });
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, buyer),
  });
  const rail = document.querySelector(`[data-testid="${TESTIDS.seatRail}"]`)!;
  const cash = rail.querySelector(`[data-testid="${TESTIDS.seatCash(seller)}"]`)!;
  Object.defineProperties(rail, {
    clientHeight: { value: 80 },
    scrollHeight: { value: 120 },
  });
  rail.getBoundingClientRect = () => new DOMRect(0, 0, 80, 80);
  cash.getBoundingClientRect = () => new DOMRect(0, 16 - rail.scrollTop, 32, 12);
  if (stage === "起飞前") rail.scrollTop = 40;
  const before = engine.players[seller].cash;
  expect(
    engine.submitCommand({
      type: "resolveTreasureOwner",
      action: { type: "premium", treasureId: "hat" },
    }),
  ).toBeUndefined();
  // 此批从交割开始，没有前序造访。得宝技能仍须能回查它对应的那笔货款。
  await view.present(engine.snapshot().events);
  const { players, log } = projectSeatSummary(engine, buyer);
  const board = readSeatBoard(players, engine);
  const entries = () =>
    view
      .cash(buyer)
      .groups.flatMap((group) =>
        group.actions.flatMap((action) => seatCashEntries(buyer, board, group, action, log)),
      );
  if (stage === "飞行中") {
    expect(entries()).toEqual([]);
    expect(view.cash(seller).balance).toBe(before);
    expect(view.cash(buyer).balance).toBe(buyerBefore);
    expect(useFxStore.getState().seatSkills.get(buyer)).toBeUndefined();
    const coin = cashFly(seller);
    await act(async () => {
      rail.scrollTop = 40;
      rail.dispatchEvent(new Event("scroll"));
    });
    expect(coin.isConnected).toBe(false);
    finishCashFly(coin);
  }
  expect(view.cash(seller).balance).toBe(engine.players[seller].cash);
  expect(view.cash(buyer).balance).toBe(engine.players[buyer].cash);
  expect(entries().find(({ reason }) => reason === skillById("delongwangshu").name)).toMatchObject({
    amount: 75,
    receipts: [{ kind: "trade", buyerSeat: buyer, sellerSeat: seller }],
  });
  expect(useFxStore.getState().seatSkills.get(buyer)).toMatchObject({
    skillId: "delongwangshu",
    cash: 75,
    source: { kind: "treasure", treasure: { id: "hat" } },
  });
  expect(rail.scrollTop).toBe(40);
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
  expect(view.played).toEqual(["cashTransfer"]);
});

it.each(modes)("珍宝托管先升级，清偿后卖家响一次交接（%s）", async (motion) => {
  device().prefersReducedMotion = motion;
  const engine = startPlaying();
  const buyer = engine.roundAnchor;
  const seller = (buyer + 1) % engine.players.length;
  const city = engine.board.tiles.find(
    (tile) => tile.propertyId != null && engine.findOwner(tile.propertyId) == null,
  );
  if (city?.propertyId == null) throw new Error("种植场景没有可授予的无主城");
  const treasure = { id: "hat", name: "草帽", level: 1 };
  const asset = { id: "hu", name: "小斛", level: 3 };
  const sellerCash = engine.players[seller].cash;
  giveTreasure(engine, seller, [treasure]);
  giveTreasure(engine, buyer, [asset]);
  grantProperty(engine, seller, city.propertyId, 1);
  placePlayer(engine, buyer, city.index);
  armVisitor(engine, city.propertyId, seller);
  armPhase(engine, { activeIndex: buyer, turnPhase: "AwaitingTreasureOwner" });
  setCash(engine, buyer, 0);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });

  engine.submitCommand({
    type: "resolveTreasureOwner",
    action: { type: "fair", treasureId: treasure.id },
  });
  await view.present(engine.snapshot().events);
  expect(engine.turnPhase).toBe("AwaitingBankruptcySettle");
  expect(view.played).toEqual(["upgrade"]);

  engine.submitCommand({
    type: "confirmBankruptcySettle",
    assets: [{ kind: "treasure", id: asset.id }],
  });
  await view.present(engine.snapshot().events);
  expect(engine.players[buyer].treasures.map((held) => held.id)).toEqual([treasure.id]);
  expect(engine.players[seller].cash).toBe(sellerCash + 100);
  if (motion === "no-preference") {
    expect(view.played).toEqual(["upgrade"]);
    finishCashFly(cashFly(buyer));
    expect(view.played).toEqual(["upgrade"]);
    expect(useFxStore.getState().cashFlies).toMatchObject([
      { playerId: engine.players[seller].id, amount: 100, from: { tileIndex: city.index } },
    ]);
    const payment = cashFly(seller);
    const svg = document.getElementById("board")!;
    const rail = document.querySelector(`[data-testid="${TESTIDS.seatRail}"]`)!;
    const cash = rail.querySelector(`[data-testid="${TESTIDS.seatCash(seller)}"]`)!;
    using measure = spyOn(svg, "getBoundingClientRect").mockReturnValue(
      new DOMRect(82, 32, 300, 298),
    );
    const reprojected = () => {
      expect(measure).toHaveBeenCalled();
      measure.mockClear();
      expect(cashFly(seller)).toBe(payment);
    };
    rail.getBoundingClientRect = () => new DOMRect(0, 32, 82, 298);
    cash.getBoundingClientRect = () => new DOMRect(47, 84, 32, 12);
    view.moveCity(city.index);
    reprojected();
    // 系统栏换边，首席与发生城同时贴近安全区上沿。
    view.screen.e = 238;
    view.screen.f = -260;
    cash.getBoundingClientRect = () => new DOMRect(47, 38, 32, 12);
    act(() => {
      window.dispatchEvent(new Event("dafung-safe-area"));
    });
    reprojected();
    cash.getBoundingClientRect = () => new DOMRect(47, 90, 32, 12);
    act(() => {
      rail.dispatchEvent(new Event("scroll"));
    });
    reprojected();
    finishCashFly(payment);
  }
  expect(useFxStore.getState().cashFlies).toEqual([]);
  expect(view.played).toEqual(["upgrade", "cashTransfer"]);
});
