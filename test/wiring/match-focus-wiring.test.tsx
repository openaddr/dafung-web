import { afterAll, afterEach, aroundEach, beforeAll, beforeEach, expect, it } from "bun:test";
import { act } from "react";
import { CITY_STRIKE, FX } from "@app/fx/timings";
import { TESTIDS } from "@app/screens/game/testids";
import type { GameCommand } from "@dafung/core/engine/authority";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setBot,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import type { PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { unownedRoute } from "../city-route";
import { withIndexedDb } from "../infra/indexed-db";
import { installControlledClock } from "./controlled-clock";
import { ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { click, matchScreenHost, q, seedPlayingEngine } from "./match-screen";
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
  clock.restore();
});
afterAll(async () => {
  await Bun.sleep(0);
  await releaseHappyDom();
});

async function mount(actor: 0 | 2) {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const { GameController } = await import("@app/controllers/controller");
  const game = seedPlayingEngine();
  const [start, city] = unownedRoute(game, 2);
  armPhase(game, { activeIndex: actor, turnPhase: "AwaitingJinnang" });
  placePlayer(game, actor, start.index);
  grantProperty(game, 1, city.propertyId, 1);
  for (const seat of game.players.keys()) setCash(game, seat, seat === actor ? 980 : 1000);
  giveJinnang(game, 1, []);
  giveJinnang(game, actor, ["投石", "投石", "横征暴敛"]);
  if (actor === 0) setDefense(game, 1, city.propertyId, 2);
  else {
    setBot(game, 3, false);
    giveJinnang(game, 0, ["识破诡计"]);
    giveJinnang(game, 3, ["识破诡计"]);
  }

  class Controller extends GameController {
    protected readonly mySeat = 0;
    private seq = 0;
    private decision(): SeatDecision {
      if (game.turnPhase === "AwaitingJinnang" && game.decisionOwner === 0)
        return { decisionPoint: String(++this.seq), decisionOptions: { kind: "playJinnang" } };
      return reactionFrame(game, 0);
    }
    resync() {
      this.acceptSeatSummary(seatSummary(game, 0, this.decision()), performance.now());
      this.sync();
    }
    protected submitCommand(command: PlayerCommand) {
      if (command.type !== "respondReaction") throw new Error(`应答收到 ${command.type}`);
      this.play(command);
    }
    play(...commands: GameCommand[]) {
      const events = commands.flatMap((command) => {
        expect(game.submitCommand(command)).toBeUndefined();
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
  const control = (id: string) => q(el, id)!;
  const seat = (index: number) => control(index === 0 ? TESTIDS.seatSelf : TESTIDS.seat(index));
  async function attack() {
    const play = { type: "useJinnang", cardId: "投石", handIndex: 0 } as const;
    await act(async () => controller.play(play, { ...play, targets: [city.index] }));
    for (const ms of [
      CITY_STRIKE.source(true, "投石"),
      CITY_STRIKE.card(true, "投石"),
      CITY_STRIKE.line(true, "投石"),
    ])
      await clock.advance(ms);
  }
  async function collect() {
    await clock.advance(FX.cashFlyMs);
    await act(async () =>
      q(document, TESTIDS.cashFly(actor))!.dispatchEvent(
        new Event("animationend", { bubbles: true }),
      ),
    );
  }
  const cityStatus = () =>
    el.querySelector(TESTIDS.city(city.index))!.getAttribute("aria-description")!;
  return { control, seat, attack, collect, cityStatus, controller, snap };
}

it("两次投石到账改变领跑，本席应答即时接手，暂收与答复后不重播进账", async () => {
  const { control, seat, attack, collect, controller, snap } = await mount(2);
  await attack();
  await collect();
  expect(seat(2).getAttribute("data-emphasis")).toBe("payment");
  const rail = control(TESTIDS.seatRail);
  act(() => rail.dispatchEvent(new Event("touchmove", { bubbles: true })));
  expect(control(TESTIDS.seatCash(2)).textContent).toBe("995");
  act(() => rail.dispatchEvent(new Event("touchcancel", { bubbles: true })));
  expect(seat(2).hasAttribute("data-emphasis")).toBe(false);
  await attack();
  await collect();
  expect(seat(2).getAttribute("data-cash-shift")).toBe("lead");
  expect(seat(2).getAttribute("data-emphasis")).toBe("lead");
  await act(async () => controller.play({ type: "useJinnang", cardId: "横征暴敛" }));
  const seq = snap().pendingReaction!.seq;
  expect(seat(0).getAttribute("data-emphasis")).toBe("reaction");
  expect(seat(2).hasAttribute("data-emphasis")).toBe(false);
  expect(control(TESTIDS.seatCash(2)).textContent).toBe("1010");
  const seconds = Number(control(TESTIDS.reactionTimer).textContent);
  click(control(TESTIDS.reactionMinimize));
  await clock.advance(1000);
  click(control(TESTIDS.reactionEntry));
  expect(Number(control(TESTIDS.reactionTimer).textContent)).toBe(seconds - 1);
  await act(async () => click(control(TESTIDS.reactionConfirm)));
  expect(snap().pendingReaction).toMatchObject({ seq, answers: [{ seat: 0, use: true }] });
  // 另一席仍可抢答。本席能主动核对私选，实时区只报告本席已答。
  expect(control(TESTIDS.decisionProgress).textContent).toContain("识破诡计");
  const waiting = [...document.querySelectorAll('#board-wrap [aria-live="polite"]')].find((node) =>
    node.textContent.includes("本席已答"),
  );
  expect(waiting).toBeDefined();
  expect(waiting!.textContent).not.toContain("识破诡计");
  expect(seat(2).hasAttribute("data-emphasis")).toBe(false);
  expect(control(TESTIDS.seatCash(2)).textContent).toBe("1010");
});

it("先交城后付款，接选下一张牌并取消时只保留已揭晓的归属与实收", async () => {
  const { control, seat, attack, collect, cityStatus, controller, snap } = await mount(0);
  await attack();
  await clock.advance(CITY_STRIKE.breachMs);
  expect(cityStatus()).toContain(`${snap().players[1].guohao}持有`);
  expect(seat(1).getAttribute("data-emphasis")).toBe("takeover");
  expect(seat(0).hasAttribute("data-emphasis")).toBe(false);
  await clock.advance(CITY_STRIKE.vacateMs);
  expect(cityStatus()).toContain("魏持有");
  expect(seat(0).getAttribute("data-emphasis")).toBe("takeover");
  await clock.advance(CITY_STRIKE.takeoverMs);
  expect(control(TESTIDS.seatCash(0)).textContent).toBe("980");
  await collect();
  expect(seat(0).getAttribute("data-emphasis")).toBe("lead");
  const cash = String(snap().players[0].cash);
  await act(async () => click(control(TESTIDS.jinnangCard("投石"))));
  expect(controller.seatView.jinnang!.selectedHandIndex).toBe(0);
  expect(seat(0).getAttribute("data-emphasis")).toBe("draft");
  expect(control(TESTIDS.seatCash(0)).textContent).toBe(cash);
  click(control(TESTIDS.actionbarCancel));
  expect(controller.seatView.jinnang!.selectedHandIndex).toBeNull();
  expect(seat(0).hasAttribute("data-emphasis")).toBe(false);
  expect(control(TESTIDS.seatCash(0)).textContent).toBe(cash);
  expect(cityStatus()).toContain("魏持有");
});
