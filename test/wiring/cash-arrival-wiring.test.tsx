import { afterAll, afterEach, beforeAll, expect, it, spyOn } from "bun:test";
import { MediaAudioPlayer, setAudio } from "@app/fx/audio";
import { setSnapPin } from "@app/fx/catchup";
import { useFxStore } from "@app/fx/fxStore";
import { pendingStrikeCash } from "@app/fx/city-strike";
import { resetFxOrchestration } from "@app/fx/orchestrator";
import { SOUND_CLIPS, soundClipUrl } from "@app/fx/sound-clips";
import { applySeatEventBatch, hydrateSeatReplica } from "@dafung/core/protocol/seat-replica";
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
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import { projectSeatSummary } from "@dafung/core/room/seat-projection";
import type { Window as HappyDomWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import mapData from "../../packages/core/maps/guanzhong.json";
import { seatEventBatch, seatSummary } from "./seat-summary";
import { installControlledClock } from "./controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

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
});

function makeEngine(): GameEngine {
  const { board, catalog } = loadMap(mapData);
  return new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
}

function mountPresentation(source: { board: GameEngine["board"]; read: () => SeatSummary }) {
  const clock = installControlledClock({ monotonic: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const effects = new SnapshotEffects(
    () => {
      const { gameId, players } = source.read();
      return { board: source.board, gameId, players };
    },
    () => null,
  );
  const played: Array<string | null> = [];
  const active = new Set<HTMLMediaElement>();
  const play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(this.getAttribute("src"));
    active.add(this);
    return Promise.resolve();
  });
  const pause = spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    active.delete(this);
  });
  setAudio(new MediaAudioPlayer());
  act(() => {
    useGameStore.setState({ snapshot: { ...source.read(), events: [] } });
    root.render(
      <>
        <svg id="board" />
        {source.read().players.map((player, seat) => (
          <span key={player.id} data-testid={TESTIDS.seatCash(seat)} />
        ))}
        <FxLayer />
      </>,
    );
  });
  // happy-dom 不做棋盘排版，铜钱只需有可供换算的屏幕矩阵。
  Object.defineProperty(document.getElementById("board"), "getScreenCTM", {
    value: () => new DOMMatrix(),
  });
  return {
    played,
    active,
    advance: clock.advance,
    async present(events: GameEvent[]) {
      await act(async () => {
        useNetStore.getState().pushEventBatch(events);
        effects.play(source.read().players.map((player) => player.position));
        useGameStore.setState({ snapshot: { ...source.read(), events: [] } });
      });
    },
    disconnect() {
      act(() => effects.dropStalledBatch());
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

it("掷金和深沟高垒同拨归账，三席八笔只在首枚铜钱抵达时响一声", async () => {
  const engine = makeEngine();
  armPhase(engine, { activeIndex: 0, phase: "Playing", turnPhase: "Roll" });
  for (const seat of [0, 1, 2]) engine.gainSkill(seat, "zhijin");
  for (const seat of [1, 2]) engine.gainSkill(seat, "shengougolei");
  for (const city of ["prop-jinyang", "prop-youzhou", "prop-liaodong"]) {
    grantProperty(engine, 1, city, 1);
  }
  for (const city of ["prop-shangshi", "prop-linzi"]) grantProperty(engine, 2, city, 1);
  pinDice(engine, "march", [6]);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });

  engine.submitCommand({ type: "rollAndMove" });
  await view.present(engine.snapshot().events);
  const coins = () => view.played.filter((sound) => sound === soundClipUrl(SOUND_CLIPS.coin));
  expect(coins()).toHaveLength(0);
  finishCashFly(cashFly(1));
  expect(coins()).toHaveLength(1);
  finishCashFly(cashFly(2));
  finishCashFly(cashFly(0));
  expect(coins()).toHaveLength(1);
});

it("横征暴敛和渔利同枚到账只响交接，其他席位的渔利共响一次归账", async () => {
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
  const collector = engine.players[0].id;
  expect(
    useFxStore.getState().cashFlies.filter(({ playerId }) => playerId === collector),
  ).toMatchObject([{ amount: 60 }]);
  expect(useFxStore.getState().passiveSkills.get(0)).toBeUndefined();
  expect(view.played).toEqual([]);
  finishCashFly(cashFly(0));
  expect(useFxStore.getState().passiveSkills.get(0)).toMatchObject({ skillId: "yuli", cash: 20 });
  expect(view.played).toEqual([soundClipUrl(SOUND_CLIPS.cashTransfer)]);
  finishCashFly(cashFly(1));
  finishCashFly(cashFly(2));
  expect(view.played).toEqual([
    soundClipUrl(SOUND_CLIPS.cashTransfer),
    soundClipUrl(SOUND_CLIPS.coin),
  ]);
});

it("守城收益跨批按席合计，末笔到达才同拍归账一次", async () => {
  const engine = makeEngine();
  grantProperty(engine, 0, "prop-youzhou", 1);
  grantProperty(engine, 0, "prop-jinyang", 1);
  grantProperty(engine, 1, "prop-xiapi", 1);
  const replica = hydrateSeatReplica(JSON.parse(JSON.stringify(seatSummary(engine, 0))));
  using view = mountPresentation({ board: engine.board, read: () => replica.snapshot });
  const balances = () =>
    replica.snapshot.players.map(
      ({ cash }, seat) => pendingStrikeCash(useFxStore.getState().strike, seat) ?? cash,
    );
  const incomes = closeRound(engine);
  const deliver = async (events: GameEvent[]) => {
    const batch = seatEventBatch(engine, 0);
    batch.events = JSON.parse(JSON.stringify(events));
    applySeatEventBatch(replica, batch);
    await view.present(batch.events);
  };
  await deliver(incomes.slice(0, 2));
  expect(replica.snapshot.players[0].cash).toBe(10108);
  expect(balances()).toEqual([10000, 10000, 10000]);
  expect(view.played).toEqual([]);
  await deliver(incomes.slice(2));
  expect(balances()).toEqual([10108, 10090, 10000]);
  expect(useFxStore.getState().cashFlies).toEqual([]);
  expect(view.played).toEqual([soundClipUrl(SOUND_CLIPS.coin)]);
  await deliver(closeRound(engine));
  expect(balances()).toEqual([10216, 10180, 10000]);
  expect(view.played).toEqual([soundClipUrl(SOUND_CLIPS.coin), soundClipUrl(SOUND_CLIPS.coin)]);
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
  expect(view.played).toEqual([soundClipUrl(SOUND_CLIPS.coin)]);
});

function castFireWall(engine: GameEngine, tileIndex: number): void {
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营" });
  engine.submitCommand({ type: "useJinnang", cardId: "火烧连营", targets: [tileIndex] });
}

it("同一拍的处变不惊和攻城奖励被城损演出隔开，仍只响一次普通归账", async () => {
  const engine = makeEngine();
  armPhase(engine, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  engine.gainSkill(1, "chubianbujing");
  giveJinnang(engine, 0, ["火烧连营"]);
  grantProperty(engine, 1, "prop-jieting", 1);
  using view = mountPresentation({
    board: engine.board,
    read: () => projectSeatSummary(engine, 0),
  });

  castFireWall(engine, 14);
  await view.present(engine.snapshot().events);
  finishCashFly(cashFly(1));
  finishCashFly(cashFly(0));
  expect(view.played.filter((sound) => sound === soundClipUrl(SOUND_CLIPS.coin))).toHaveLength(1);
});

it("第二张火烧连营的识破窗重连后放行，旁观席只听一次新归账声", async () => {
  let authority = makeEngine();
  const observer = 2;
  armPhase(authority, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  giveJinnang(authority, 0, ["火烧连营", "火烧连营"]);
  grantProperty(authority, 1, "prop-jieting", 1);
  for (const city of ["prop-jinyang", "prop-youzhou"]) {
    grantProperty(authority, 1, city, 1);
    setDefense(authority, 1, city, 3);
  }
  grantProperty(authority, 1, "prop-liaodong", 1);

  const rehydrate = () =>
    hydrateSeatReplica(JSON.parse(JSON.stringify(seatSummary(authority, observer))));
  let replica = rehydrate();
  using view = mountPresentation({ board: authority.board, read: () => replica.snapshot });
  const restartAuthority = () => {
    const saved = JSON.parse(JSON.stringify(authority.snapshot()));
    authority = makeEngine();
    authority.restoreFromSnapshot(saved);
  };
  const deliver = async () => {
    const frame = seatEventBatch(authority, observer);
    applySeatEventBatch(replica, frame);
    await view.present(frame.events);
  };
  const coinSound = soundClipUrl(SOUND_CLIPS.coin);
  const sounds = () => view.played.filter((sound) => sound === coinSound);

  castFireWall(authority, 14);
  await deliver();
  finishCashFly(cashFly(0));
  expect(sounds()).toHaveLength(1);
  const turn = authority.turnNumber;
  view.disconnect();
  restartAuthority();

  giveJinnang(authority, 1, ["识破诡计"]);
  castFireWall(authority, 1);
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

const modes = ["no-preference", "reduce"];
it.each(modes)("珍宝托管先升级，清偿后卖家响一次交接（%s）", async (motion) => {
  device().prefersReducedMotion = motion;
  const engine = makeEngine();
  engine.beginCapitalSelection();
  while (engine.phase === "Setup") {
    const outcome = engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]);
    if (!outcome.ok) throw new Error(`选都失败 ${outcome.reason}`);
  }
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
  expect(view.played).toEqual([soundClipUrl(SOUND_CLIPS.upgrade)]);

  engine.submitCommand({
    type: "confirmBankruptcySettle",
    assets: [{ kind: "treasure", id: asset.id }],
  });
  await view.present(engine.snapshot().events);
  expect(engine.players[buyer].treasures.map((held) => held.id)).toEqual([treasure.id]);
  expect(engine.players[seller].cash).toBe(sellerCash + 100);
  if (motion === "no-preference") {
    expect(view.played).toEqual([soundClipUrl(SOUND_CLIPS.upgrade)]);
    finishCashFly(cashFly(buyer));
    expect(view.played).toEqual([soundClipUrl(SOUND_CLIPS.upgrade)]);
    finishCashFly(cashFly(seller));
  }
  expect(useFxStore.getState().cashFlies).toEqual([]);
  expect(view.played).toEqual([
    soundClipUrl(SOUND_CLIPS.upgrade),
    soundClipUrl(SOUND_CLIPS.cashTransfer),
  ]);
});
