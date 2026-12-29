import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import type { Window as HappyDomWindow } from "happy-dom";
import { getAudio, MediaAudioPlayer, setAudio, type SoundEvent } from "@app/fx/audio";
import { extractBatchEvents } from "@app/fx/event-extract";
import { useFxStore } from "@app/fx/fxStore";
import { dismissInFlightPresentation, present, resetFxOrchestration } from "@app/fx/orchestrator";
import { createEngineSink, createMemorySink } from "@app/fx/sinks";
import { CEREMONY, setCatchupScale } from "@app/fx/timings";
import { SeatReplica } from "@dafung/core/protocol/seat-replica";
import type { GameCommand } from "@dafung/core/engine/authority";
import { armDebt, giveTreasure, grantProperty, setCash } from "@dafung/core/engine/planter";
import { finishSetup, makeFactionGame } from "../guanzhong-opening";
import { soundEventOf } from "../wiring/record-audio";
import { seatEventBatch, seatSummary } from "../wiring/seat-summary";
import { installControlledClock } from "../wiring/controlled-clock";
import { ensureHappyDom, releaseHappyDom } from "../wiring/happy-dom-register";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

it("真实下行只在批量出售并清偿后响一声账册合拢", async () => {
  resetFxOrchestration();
  const engine = makeFactionGame(["魏", "蜀"]);
  finishSetup(engine);
  const seat = engine.activeIndex;
  const city = "prop-youzhou";
  const treasure = { id: "hat", name: "草帽", level: 1 };
  expect(engine.findOwner(city)).toBeNull();
  grantProperty(engine, seat, city, 1);
  giveTreasure(engine, seat, [treasure]);
  setCash(engine, seat, 0);
  armDebt(engine, 850, null);

  const replica = new SeatReplica(seatSummary(engine, 1 - seat));
  const playCommand = async (command: GameCommand) => {
    const positions = replica.snapshot.players.map((player) => player.position);
    engine.submitCommand(command);
    const batch = seatEventBatch(engine, 1 - seat);
    replica.apply(batch);
    const sink = createMemorySink();
    await present(
      extractBatchEvents({ board: engine.board, ...replica.snapshot }, batch.events, positions),
      sink,
    );
    return sink.calls;
  };

  const asset = { kind: "treasure", id: treasure.id } as const;
  expect(await playCommand({ type: "confirmBankruptcySettle", assets: [asset] })).toEqual([]);
  expect(replica.snapshot.pendingDebt?.amount).toBe(850);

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
  const engine = makeFactionGame(["魏", "蜀", "吴"]);
  finishSetup(engine);
  const seat = engine.activeIndex;
  const observer = (seat + 1) % engine.players.length;
  setCash(engine, seat, 0);
  armDebt(engine, 1000, null);
  const replica = new SeatReplica(seatSummary(engine, observer));
  const positions = replica.snapshot.players.map((player) => player.position);
  engine.submitCommand({ type: "declareBankruptcy" });
  const batch = seatEventBatch(engine, observer);
  replica.apply(batch);
  expect(replica.snapshot.phase).toBe("Playing");
  expect(replica.snapshot.players[seat].isBankrupt).toBe(true);
  return extractBatchEvents({ board: engine.board, ...replica.snapshot }, batch.events, positions);
}

function observeMedia() {
  const clock = installControlledClock({ monotonic: true });
  const active = new Map<HTMLMediaElement, SoundEvent>();
  const played: { sound: SoundEvent; alreadyPlaying: SoundEvent[] }[] = [];
  const play = spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    const sound = soundEventOf(this.getAttribute("src"));
    played.push({ sound, alreadyPlaying: [...active.values()] });
    active.set(this, sound);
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
    volumes: () => new Map([...active].map(([element, sound]) => [sound, element.volume])),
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

  const playing = present([...events, { kind: "sound", event: "coin" }], createEngineSink());
  expect(media.played.map((play) => play.sound)).toEqual(["bankrupt"]);
  expect(useFxStore.getState().coinBursts).toEqual([]);
  await media.advance(CEREMONY.blotAtMs);
  expect(useFxStore.getState().inkBlots).toHaveLength(1);
  await media.advance(CEREMONY.coinsAtMs - CEREMONY.blotAtMs);
  expect(useFxStore.getState().coinBursts).toHaveLength(1);
  expect(media.played.map((play) => play.sound)).toEqual(["bankrupt", "coinsBox"]);

  getAudio().play("reactionTick");
  const untilSettle = CEREMONY.settleMs - CEREMONY.coinsAtMs;
  await media.advance(untilSettle - 125);
  const beforeFade = media.volumes();
  await media.advance(100);
  const fading = media.volumes();
  expect(fading.get("bankrupt")).toBeGreaterThan(0);
  expect(fading.get("bankrupt")).toBeLessThan(beforeFade.get("bankrupt")!);
  await media.advance(25);
  await playing;
  expect(media.played[3]).toEqual({
    sound: "coin",
    alreadyPlaying: ["reactionTick"],
  });
});

it("清退在途演出立即交还队列，恢复后不补旧破产的晕墨和撒币", async () => {
  const events = declareExit();
  using media = observeMedia();
  let released = false;
  const playing = present(events, createEngineSink()).then(() => {
    released = true;
  });
  expect(media.played.map((play) => play.sound)).toEqual(["bankrupt"]);
  dismissInFlightPresentation();
  await media.advance(0);
  expect(released).toBe(true);
  await media.advance(CEREMONY.blotAtMs);
  expect(useFxStore.getState().inkBlots).toEqual([]);
  await media.advance(CEREMONY.coinsAtMs - CEREMONY.blotAtMs);
  expect(useFxStore.getState().coinBursts).toEqual([]);
  expect(media.played.map((play) => play.sound)).toEqual(["bankrupt"]);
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
    expect(media.played.map((play) => play.sound)).toEqual(["coin"]);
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

  expect(media.played.map((play) => play.sound)).toEqual(["bankrupt", "coin"]);
});

it("主线程卡过仪式截止拍时，锣声仍渐出，后续结算按原节拍接棒", async () => {
  const events = declareExit();
  using media = observeMedia();
  const playing = present([...events, { kind: "sound", event: "coin" }], createEngineSink());
  await media.advance(CEREMONY.blotAtMs);
  await media.advance(CEREMONY.coinsAtMs - CEREMONY.blotAtMs);
  await media.advance(CEREMONY.settleMs - CEREMONY.coinsAtMs - 132);
  const originalGain = media.volumes().get("bankrupt")!;

  await media.advance(235, { stalled: true });
  await playing;
  expect(media.played.at(-1)?.sound).toBe("coin");
  expect(media.volumes().has("bankrupt")).toBe(true);
  await media.advance(48);
  expect(media.volumes().get("bankrupt")).toBeGreaterThan(0);
  expect(media.volumes().get("bankrupt")).toBeLessThan(originalGain);
  await media.advance(112);
  expect(media.volumes().has("bankrupt")).toBe(false);
});
