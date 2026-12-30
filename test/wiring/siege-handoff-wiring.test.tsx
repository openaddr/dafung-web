import { afterAll, afterEach, aroundEach, beforeAll, beforeEach, expect, it } from "bun:test";
import { act } from "react";
import { setAudio } from "@app/fx/audio";
import { CITY_STRIKE } from "@app/fx/timings";
import { TESTIDS } from "@app/screens/game/testids";
import type { GameCommand } from "@dafung/core/engine/authority";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setBot,
} from "@dafung/core/engine/planter";
import type { PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { unownedRoute } from "../city-route";
import { withIndexedDb } from "../infra/indexed-db";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { click, matchScreenHost, q, seedPlayingEngine } from "./match-screen";
import { recordAudio } from "./record-audio";
import { measureStrikeBoard } from "./city-plaque";
import { reactionFrame, seatEventBatch, seatSummary } from "./seat-summary";

const screen = matchScreenHost();
let clock: ReturnType<typeof installControlledClock>;
aroundEach(withIndexedDb);
beforeAll(ensureGameDom);
beforeEach(() => {
  screen.resetStores();
  clock = installControlledClock({ monotonic: true });
});
afterEach(async () => {
  await clock.settle();
  screen.cleanup();
  changeMotion("no-preference");
  setAudio(null);
  clock.restore();
});
afterAll(async () => {
  await Bun.sleep(0);
  await releaseHappyDom();
});

async function siege(actor = 0) {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const { GameController } = await import("@app/controllers/controller");
  const game = seedPlayingEngine();
  const [start, city] = unownedRoute(game, 2);
  armPhase(game, { activeIndex: actor, turnPhase: "AwaitingJinnang" });
  placePlayer(game, actor, start.index);
  grantProperty(game, 1, city.propertyId, 1);
  giveJinnang(game, 1, []);
  giveJinnang(game, actor, actor === 0 ? ["冲车", "急行令", "投石"] : ["投石", "横征暴敛"]);
  if (actor !== 0) {
    setBot(game, 3, false);
    giveJinnang(game, 0, ["识破诡计"]);
    giveJinnang(game, 3, ["识破诡计"]);
  }
  class Controller extends GameController {
    protected readonly mySeat = 0;
    private seq = 0;
    private decision(): SeatDecision {
      return game.turnPhase === "AwaitingJinnang" && game.decisionOwner === 0
        ? { decisionPoint: String(++this.seq), decisionOptions: { kind: "playJinnang" } }
        : reactionFrame(game, 0);
    }
    resync(_remainingMs?: number, reconnect = false) {
      if (reconnect) this.fx.resetEventFace("reconnect");
      this.acceptSeatSummary(seatSummary(game, 0, this.decision()), performance.now(), reconnect);
      this.sync({ reconnect });
    }
    protected submitCommand(cmd: PlayerCommand) {
      if (cmd.type !== "respondReaction") throw new Error(`应答收到 ${cmd.type}`);
      this.play(cmd);
    }
    play(...commands: GameCommand[]) {
      const events = commands.flatMap((cmd) => {
        expect(game.submitCommand(cmd)).toBeUndefined();
        return game.gameEvents;
      });
      this.acceptSeatEvents(
        { ...seatEventBatch(game, 0, events), ...this.decision() },
        performance.now(),
      );
      this.sync();
    }
  }
  const { el, controller, snap } = screen.mountPlaying(game, new Controller(game), <GameScreen />);
  const sounds = recordAudio();
  const control = (id: string) => q(el, id)!;
  const read = () => el.querySelector(TESTIDS.city(city.index))!.getAttribute("aria-description")!;
  const attack = (cardId: string, handIndex = 0) => {
    const play = { type: "useJinnang", cardId, handIndex } as const;
    return act(async () => controller.play(play, { ...play, targets: [city.index] }));
  };
  return { read, control, attack, sounds, snap, controller, el, city };
}

it("冲车落线前接选急行令，原城短留已确认的实扣，草选与实收一次生效", async () => {
  using _size = measureStrikeBoard();
  const { read, control, attack, sounds, snap, el, city } = await siege();
  click(control(TESTIDS.jinnangToggle));
  const before = snap().players[0].cash;
  await attack("冲车");
  await clock.advance(CITY_STRIKE.source(true, "冲车"));
  expect(read()).not.toContain("扣防");
  const next = () => control(TESTIDS.jinnangCard("急行令"));
  await act(async () => click(next()));
  expect(next().getAttribute("aria-pressed")).toBe("true");
  expect(snap().players[0].jinnangHand).toEqual(["急行令", "投石"]);
  expect(control(TESTIDS.seatCash(0)).textContent).toBe(String(before + 45));
  expect(read()).toContain("扣防 9 点");
  expect(el.querySelector(`[data-siege-result="${city.index}"]`)!.textContent).toContain("−9");
  expect(el.querySelectorAll("[data-fx-jinnang-line], [data-siege-target]")).toHaveLength(0);
  await clock.advance(CITY_STRIKE.readoutMs);
  expect(read()).not.toContain("扣防");
  expect(sounds.filter((s) => s === "ramHit")).toHaveLength(1);
});

it("投石归账后立刻应答横征，保留原城实扣，归座保留已答而不补播", async () => {
  const { read, control, attack, sounds, snap, controller } = await siege(2);
  await attack("投石");
  for (const ms of [
    CITY_STRIKE.source(true, "投石"),
    CITY_STRIKE.card(true, "投石"),
    CITY_STRIKE.line(true, "投石"),
  ])
    await clock.advance(ms);
  await act(async () =>
    q(document, TESTIDS.cashFly(2))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(read()).toContain("扣防 3 点");
  await act(async () => controller.play({ type: "useJinnang", cardId: "横征暴敛" }));
  const seq = snap().pendingReaction!.seq;
  expect(control(TESTIDS.reactionTimer)).not.toBeNull();
  expect(read()).toContain("扣防 3 点");
  await act(async () => click(control(TESTIDS.reactionDecline)));
  expect(snap().pendingReaction).toMatchObject({ seq, answers: [{ seat: 0, use: false }] });
  expect(read()).toContain("扣防 3 点");
  await act(async () => controller.resync(undefined, true));
  expect(control(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain("已答");
  expect(read()).not.toContain("扣防");
  await clock.advance(CITY_STRIKE.readoutMs);
  expect(sounds.filter((s) => s === "cityHit" || s === "coin")).toEqual(["cityHit", "coin"]);
});

it("减动下同城再选投石，前击让位不复现，旧截止不能撤下新实扣", async () => {
  changeMotion("reduce");
  const { read, control, attack } = await siege();
  click(control(TESTIDS.jinnangToggle));
  await attack("冲车");
  const choose = (card: string) => act(async () => click(control(TESTIDS.jinnangCard(card))));
  await choose("急行令");
  expect(read()).toContain("扣防 9 点");
  await choose("投石");
  expect(read()).toContain("攻城预览");
  expect(read()).not.toContain("扣防");
  await choose("急行令");
  expect(read()).not.toContain("扣防");
  await clock.advance(CITY_STRIKE.barMs);
  await attack("投石", 1);
  await choose("急行令");
  expect(read()).toContain("防御 28／40");
  await clock.advance(CITY_STRIKE.readoutMs - CITY_STRIKE.barMs);
  expect(read()).toContain("扣防 3 点");
  await clock.advance(CITY_STRIKE.barMs);
  expect(read()).not.toContain("扣防");
});
