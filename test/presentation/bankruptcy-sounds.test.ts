import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import type { Window as HappyDomWindow } from "happy-dom";
import { getAudio, MediaAudioPlayer, setAudio } from "@app/fx/audio";
import { extractBatchEvents } from "@app/fx/event-extract";
import { useFxStore } from "@app/fx/fxStore";
import { dismissInFlightPresentation, present, resetFxOrchestration } from "@app/fx/orchestrator";
import { createEngineSink, createMemorySink } from "@app/fx/sinks";
import { SOUND_CLIPS, soundClipUrl } from "@app/fx/sound-clips";
import { CEREMONY, setCatchupScale } from "@app/fx/timings";
import { applySeatEventBatch, hydrateSeatReplica } from "@dafung/core/protocol/seat-replica";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armDebt, giveTreasure, grantProperty, setCash } from "@dafung/core/engine/planter";
import { seatEventBatch, seatSummary } from "../wiring/seat-summary";
import mapData from "../../packages/core/maps/guanzhong.json";
import { installControlledClock } from "../wiring/controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "../wiring/happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

const map = loadMap(mapData);

function makeEngine(names = ["魏", "蜀"]) {
  return new GameEngine(map.board, map.catalog, createDice(7), {
    seats: names.map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
}

function finishSetup(engine: GameEngine) {
  engine.beginCapitalSelection();
  while (engine.phase === "Setup") {
    const outcome = engine.pickCapital(engine.currentSetupPlayerIndex, engine.offeredCapitals[0]);
    if (!outcome.ok) throw new Error(`选都失败 ${outcome.reason}`);
  }
}

it("真实下行只在批量出售并清偿后响一声账册合拢", async () => {
  resetFxOrchestration();
  const engine = makeEngine();
  finishSetup(engine);
  const seat = engine.activeIndex;
  const city = "prop-youzhou";
  const treasure = { id: "hat", name: "草帽", level: 1 };
  expect(engine.findOwner(city)).toBeNull();
  grantProperty(engine, seat, city, 1);
  giveTreasure(engine, seat, [treasure]);
  setCash(engine, seat, 0);
  armDebt(engine, 1000, null);

  const replica = hydrateSeatReplica(seatSummary(engine, 1 - seat));
  const playCommand = async (command: GameCommand) => {
    const positions = replica.snapshot.players.map((player) => player.position);
    engine.submitCommand(command);
    const batch = seatEventBatch(engine, 1 - seat);
    applySeatEventBatch(replica, batch);
    const sink = createMemorySink();
    await present(
      extractBatchEvents({ board: map.board, ...replica.snapshot }, batch.events, positions),
      sink,
    );
    return sink.calls;
  };

  const asset = { kind: "treasure", id: treasure.id } as const;
  expect(await playCommand({ type: "confirmBankruptcySettle", assets: [asset] })).toEqual([]);
  expect(replica.snapshot.pendingDebt?.amount).toBe(1000);

  const calls = await playCommand({
    type: "confirmBankruptcySettle",
    assets: [asset, { kind: "property", id: city }],
  });
  expect(replica.snapshot.pendingDebt).toBeNull();
  expect(
    replica.snapshot.players.flatMap(({ properties }) =>
      properties.map(({ propertyId }) => propertyId),
    ),
  ).not.toContain(city);
  expect(calls.filter((call) => call.op === "announceTile")).toHaveLength(1);
  expect(calls.filter((call) => call.op === "bankruptCeremony")).toEqual([]);
  expect(
    calls.flatMap<string>((call) => {
      if (call.op === "sound") return [call.event];
      if (call.op === "cashFly") return call.arrivalCues?.map((cue) => cue.event) ?? [];
      return [];
    }),
  ).toEqual(["ledgerClose"]);
});

function declareExit() {
  const engine = makeEngine(["魏", "蜀", "吴"]);
  finishSetup(engine);
  const seat = engine.activeIndex;
  const observer = (seat + 1) % engine.players.length;
  setCash(engine, seat, 0);
  armDebt(engine, 1000, null);
  const replica = hydrateSeatReplica(seatSummary(engine, observer));
  const positions = replica.snapshot.players.map((player) => player.position);
  engine.submitCommand({ type: "declareBankruptcy" });
  const batch = seatEventBatch(engine, observer);
  applySeatEventBatch(replica, batch);
  expect(replica.snapshot.phase).toBe("Playing");
  expect(replica.snapshot.players[seat].isBankrupt).toBe(true);
  return extractBatchEvents({ board: map.board, ...replica.snapshot }, batch.events, positions);
}

function observeMedia() {
  const clock = installControlledClock({ monotonic: true });
  const active = new Map<HTMLMediaElement, string | null>();
  const played: { src: string | null; alreadyPlaying: (string | null)[] }[] = [];
  const play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    const src = this.getAttribute("src");
    played.push({ src, alreadyPlaying: [...active.values()] });
    active.set(this, src);
    return Promise.resolve();
  });
  const pause = spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    active.delete(this);
  });

  resetFxOrchestration();
  setCatchupScale(3);
  setAudio(new MediaAudioPlayer());
  return {
    advance: clock.advance,
    played,
    volumes: () => new Map([...active].map(([element, src]) => [src, element.volume])),
    [Symbol.dispose]() {
      setAudio(null);
      setCatchupScale(1);
      resetFxOrchestration();
      play.mockRestore();
      pause.mockRestore();
      clock.restore();
    },
  };
}

it("追帧中的出局锣声在起拍、铜钱在撒落拍，仪式交棒前停声", async () => {
  const events = declareExit();
  using media = observeMedia();
  const gong = soundClipUrl(SOUND_CLIPS.bankrupt);
  const coins = soundClipUrl(SOUND_CLIPS.coinsBox);

  const playing = present([...events, { kind: "sound", event: "coin" }], createEngineSink());
  expect(media.played.map((play) => play.src)).toEqual([gong]);
  expect(useFxStore.getState().coinBursts).toEqual([]);
  await media.advance(CEREMONY.blotAtMs);
  expect(useFxStore.getState().inkBlots).toHaveLength(1);
  await media.advance(CEREMONY.coinsAtMs - CEREMONY.blotAtMs);
  expect(useFxStore.getState().coinBursts).toHaveLength(1);
  expect(media.played.map((play) => play.src)).toEqual([gong, coins]);

  getAudio().play("reactionTick");
  const untilSettle = CEREMONY.settleMs - CEREMONY.coinsAtMs;
  await media.advance(untilSettle - 125);
  const beforeFade = media.volumes();
  await media.advance(100);
  const fading = media.volumes();
  expect(fading.get(gong)).toBeGreaterThan(0);
  expect(fading.get(gong)).toBeLessThan(beforeFade.get(gong)!);
  await media.advance(25);
  await playing;
  expect(media.played[3]).toEqual({
    src: soundClipUrl(SOUND_CLIPS.coin),
    alreadyPlaying: [soundClipUrl(SOUND_CLIPS.reactionTick)],
  });
});

it("清退在途演出立即交还队列，恢复后不补旧破产的晕墨和撒币", async () => {
  const events = declareExit();
  using media = observeMedia();
  let released = false;
  const playing = present(events, createEngineSink()).then(() => {
    released = true;
  });
  expect(media.played.map((play) => play.src)).toEqual([soundClipUrl(SOUND_CLIPS.bankrupt)]);
  dismissInFlightPresentation();
  await media.advance(0);
  expect(released).toBe(true);
  await media.advance(CEREMONY.blotAtMs);
  expect(useFxStore.getState().inkBlots).toEqual([]);
  await media.advance(CEREMONY.coinsAtMs - CEREMONY.blotAtMs);
  expect(useFxStore.getState().coinBursts).toEqual([]);
  expect(media.played.map((play) => play.src)).toEqual([soundClipUrl(SOUND_CLIPS.bankrupt)]);
  await playing;
});

it("减少动态效果时按静态出局结果立即交棒，省去倒旗与撒币的声音", async () => {
  using media = observeMedia();
  const device = (window as unknown as HappyDomWindow).happyDOM.settings.device;
  const motion = device.prefersReducedMotion;
  device.prefersReducedMotion = "reduce";
  try {
    const events = declareExit();
    const playing = present([...events, { kind: "sound", event: "coin" }], createEngineSink());
    await media.advance(0);
    expect(media.played.map((play) => play.src)).toEqual([soundClipUrl(SOUND_CLIPS.coin)]);
    await playing;
  } finally {
    device.prefersReducedMotion = motion;
  }
});

it("仪式进行时重新开声，旧撒币拍保持静默", async () => {
  const events = declareExit();
  using media = observeMedia();

  const playing = present([...events, { kind: "sound", event: "coin" }], createEngineSink());
  await media.advance(CEREMONY.blotAtMs);
  getAudio().setMuted(true);
  getAudio().setMuted(false);
  await media.advance(CEREMONY.coinsAtMs - CEREMONY.blotAtMs);
  await media.advance(CEREMONY.settleMs - CEREMONY.coinsAtMs);
  await playing;

  expect(media.played.map((play) => play.src)).toEqual([
    soundClipUrl(SOUND_CLIPS.bankrupt),
    soundClipUrl(SOUND_CLIPS.coin),
  ]);
});

it("主线程卡过仪式截止拍时，锣声仍渐出，后续结算按原节拍接棒", async () => {
  const events = declareExit();
  using media = observeMedia();
  const gong = soundClipUrl(SOUND_CLIPS.bankrupt);
  const coin = soundClipUrl(SOUND_CLIPS.coin);
  const playing = present([...events, { kind: "sound", event: "coin" }], createEngineSink());
  await media.advance(CEREMONY.blotAtMs);
  await media.advance(CEREMONY.coinsAtMs - CEREMONY.blotAtMs);
  await media.advance(CEREMONY.settleMs - CEREMONY.coinsAtMs - 132);
  const originalGain = media.volumes().get(gong)!;

  await media.advance(235, { stalled: true });
  await playing;
  expect(media.played.at(-1)?.src).toBe(coin);
  expect(media.volumes().has(gong)).toBe(true);
  await media.advance(48);
  expect(media.volumes().get(gong)).toBeGreaterThan(0);
  expect(media.volumes().get(gong)).toBeLessThan(originalGain);
  await media.advance(112);
  expect(media.volumes().has(gong)).toBe(false);
});
