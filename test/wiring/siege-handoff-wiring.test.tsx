import { afterAll, afterEach, aroundEach, beforeAll, beforeEach, expect, it } from "bun:test";
import { act } from "react";
import { setAudio } from "@app/fx/audio";
import { CASH_FEEDBACK_MS } from "@app/fx/cash-lead";
import { setSnapPin } from "@app/fx/catchup";
import { CITY_STRIKE, LAG, setCatchupScale } from "@app/fx/timings";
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
import { changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { click, matchScreenHost, q, seedPlayingEngine } from "./match-screen";
import { recordAudio } from "./record-audio";
import { compactStrike, measureStrikeBoard } from "./city-plaque";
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
  setCatchupScale(1);
  setSnapPin(false);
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
  const { el, controller, snap, writeEngine } = screen.mountPlaying(
    game,
    new Controller(game),
    <GameScreen />,
  );
  const sounds = recordAudio();
  const control = (id: string) => q(el, id)!;
  const read = () => el.querySelector(TESTIDS.city(city.index))!.getAttribute("aria-description")!;
  const attack = (cardId: string, handIndex = 0) => {
    const play = { type: "useJinnang", cardId, handIndex } as const;
    return act(async () => controller.play(play, { ...play, targets: [city.index] }));
  };
  return { read, control, attack, sounds, snap, controller, el, city, writeEngine };
}

it("减动下同城冲车被空城计挡住，投石接城，前击和末击按各自原截止退场", async () => {
  using _size = measureStrikeBoard();
  changeMotion("reduce");
  const { read, attack, snap, city, writeEngine, el } = await siege();
  const plaque = () => compactStrike(el, city.index);
  const mark = () => el.querySelector(`[data-strike-tile="${city.index}"]`)!.textContent;
  writeEngine((game) => {
    setDefense(game, 1, city.propertyId, 1);
    game.gainSkill(1, "kongchengji");
  });
  const before = snap().players[0].cash;
  await attack("冲车");
  expect(read()).toContain("扣防 0 点");
  expect(read()).toContain("空城计");
  expect(snap().players[0].cash).toBe(before);
  const apart = CITY_STRIKE.barMs;
  await clock.advance(apart);
  await attack("投石", 1);
  expect(read()).toMatch(/前一击.*冲车.*扣防 0 点.*空城计.*扣防 1 点.*转交魏/);
  expect(plaque()).toMatch(/0→−1.*魏/);
  expect(mark()).toContain("0→−1");
  const paid = snap().players[0].cash;
  expect(paid).toBeGreaterThan(before);
  await clock.advance(CITY_STRIKE.readoutMs - apart);
  expect(read()).not.toContain("前一击");
  expect(plaque()).not.toContain("0→−1");
  expect(mark()).not.toContain("0→−1");
  expect(plaque()).toContain("魏");
  expect(read()).toContain("扣防 1 点");
  await clock.advance(apart);
  expect(read()).not.toContain("扣防");
  expect(snap().players[0].cash).toBe(paid);
});

it("投石归账后拖动，静留的实收仍在原截止撤下", async () => {
  const { attack, control } = await siege(2);
  const cell = control(TESTIDS.seat(2));
  const receipt = () => cell.querySelector(".game-cash-float");
  await attack("投石");
  await clock.advance(CITY_STRIKE.source(true, "投石"));
  await clock.advance(CITY_STRIKE.card(true, "投石"));
  await clock.advance(CITY_STRIKE.line(true, "投石"));
  await act(async () =>
    q(document, TESTIDS.cashFly(2))!.dispatchEvent(new Event("animationend", { bubbles: true })),
  );
  expect(receipt()!.textContent).toContain("+15 两");
  await clock.advance(CITY_STRIKE.barMs);
  act(() => {
    cell.dispatchEvent(new Event("touchmove", { bubbles: true }));
  });
  expect(receipt()!.hasAttribute("data-still")).toBe(true);
  await clock.advance(CASH_FEEDBACK_MS - CITY_STRIKE.barMs - 1);
  expect(receipt()!.textContent).toContain("+15 两");
  await clock.advance(1);
  expect(receipt()).toBeNull();
});

it.each([1, LAG.scaleMax])(
  "%s 倍速下冲车落线前接选急行令，原城短留实扣，草选与实收一次生效",
  async (speed) => {
    using _size = measureStrikeBoard();
    const { read, control, attack, sounds, snap, el, city } = await siege();
    const reading = CITY_STRIKE.readoutMs;
    click(control(TESTIDS.jinnangToggle));
    const before = snap().players[0].cash;
    await attack("冲车");
    await clock.advance(CITY_STRIKE.source(true, "冲车"));
    setCatchupScale(speed);
    expect(read()).not.toContain("扣防");
    const next = () => control(TESTIDS.jinnangCard("急行令"));
    await act(async () => click(next()));
    expect(next().getAttribute("aria-pressed")).toBe("true");
    expect(snap().players[0].jinnangHand).toEqual(["急行令", "投石"]);
    expect(control(TESTIDS.seatCash(0)).textContent).toBe(String(before + 45));
    expect(read()).toContain("扣防 9 点");
    expect(el.querySelector(`[data-siege-result="${city.index}"]`)!.textContent).toMatch(
      /−9.*魏\+45/,
    );
    expect(el.querySelectorAll("[data-fx-jinnang-line], [data-siege-target]")).toHaveLength(0);
    await clock.advance(reading - 1);
    expect(read()).toContain("扣防 9 点");
    await clock.advance(1);
    expect(read()).not.toContain("扣防");
    expect(sounds.filter((s) => s === "ramRoll" || s === "ramHit")).toEqual(["ramRoll", "ramHit"]);
  },
);

it.each(["减动", "吸附"])(
  "%s下冲车实收反超，投石实收达标，两笔按揭晓次序分别到期",
  async (mode) => {
    using _size = measureStrikeBoard();
    if (mode === "减动") changeMotion("reduce");
    else setSnapPin(true);
    const { attack, writeEngine, control, snap, sounds, read, el, city } = await siege();
    writeEngine((game) => {
      setCash(game, 0, game.targetNetWorth - 60);
      setCash(game, 1, game.targetNetWorth - 25);
    });
    const changes = () => control(TESTIDS.seatLocate(0)).getAttribute("aria-description");
    await attack("冲车");
    expect(changes()).toContain("即时奖励 +45 两，魏领跑");
    expect(changes()).not.toContain("达标");
    const apart = CITY_STRIKE.barMs;
    await clock.advance(apart);
    await attack("投石", 1);
    expect(changes()).toMatch(/\+45 两，魏领跑.*\+15 两，达标待结算/);
    expect(read()).toMatch(/前一击.*冲车.*扣防 9 点.*扣防 3 点/);
    expect(compactStrike(el, city.index)).toContain("−9→−3");
    expect(control(TESTIDS.seatCash(0)).textContent).toBe(String(snap().targetNetWorth));
    await clock.advance(CASH_FEEDBACK_MS - apart);
    expect(changes()).not.toContain("+45 两");
    expect(changes()).toContain("+15 两");
    await clock.advance(apart);
    expect(changes()).not.toContain("+15 两");
    expect(sounds.filter((sound) => sound === "coin")).toHaveLength(mode === "减动" ? 2 : 0);
  },
);

it("吸附拆桥紧接横征时，弃牌已揭晓，仍能立即应答，归座不补播", async () => {
  setSnapPin(true);
  const { writeEngine, controller, control, snap } = await siege(2);
  writeEngine((game) => {
    giveJinnang(game, 1, ["冲车"]);
    giveJinnang(game, 2, ["过河拆桥", "横征暴敛", "急行令"]);
  });
  const play = { type: "useJinnang", cardId: "过河拆桥" } as const;
  const target = () => control(TESTIDS.seatLocate(1)).getAttribute("aria-description");
  await act(async () =>
    controller.play(play, { ...play, targets: [1] }, { type: "useJinnang", cardId: "横征暴敛" }),
  );
  expect(target()).toContain("弃置冲车");
  expect(snap().jinnangDiscard).toEqual(["过河拆桥", "冲车", "横征暴敛"]);
  await act(async () => click(control(TESTIDS.reactionDecline)));
  expect(snap().pendingReaction!.answers).toEqual([{ seat: 0, use: false }]);
  expect(target()).toContain("弃置冲车");
  await act(async () => controller.resync(undefined, true));
  expect(target()).not.toContain("弃置冲车");
});

it("投石被识破，下一张横征可立即应答，原城短留免损且不报实扣或奖励", async () => {
  changeMotion("reduce");
  using _size = measureStrikeBoard();
  const { read, attack, writeEngine, controller, control, snap, sounds, city, el } = await siege(2);
  writeEngine((game) => {
    setBot(game, 1, false);
    giveJinnang(game, 1, ["识破诡计"]);
  });
  const before = snap().players[2].cash;
  await attack("投石");
  expect(read()).not.toContain("免损");
  await act(async () =>
    controller.play(
      { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计", handIndex: 0 },
      { type: "useJinnang", cardId: "横征暴敛" },
    ),
  );
  expect(read()).toMatch(/投石.*识破.*免损/);
  expect(el.querySelector(`[data-siege-result="${city.index}"]`)!.textContent).toBe("免损40");
  expect(read()).not.toContain("扣防");
  await act(async () => click(control(TESTIDS.reactionDecline)));
  expect(snap().pendingReaction!.answers).toEqual([{ seat: 0, use: false }]);
  expect(read()).toContain("免损");
  await clock.advance(CITY_STRIKE.readoutMs);
  expect(read()).not.toContain("免损");
  expect(snap().players[2].cash).toBe(before);
  expect(sounds).not.toContain("cityHit");
  expect(sounds).not.toContain("stoneFlight");
});

it.each([1, LAG.scaleMax])(
  "%s 倍速投石先命中再归账，立刻应答横征，归座保留已答而不补播",
  async (speed) => {
    using _size = measureStrikeBoard();
    const { read, control, attack, sounds, snap, controller, el, city } = await siege(2);
    const actor = snap().players[2].guohao;
    const payment = `${actor}+15`;
    // 常速余额仍在滚数时，席位可读现金已经与归账拍同步。
    const cash = () => control(TESTIDS.seatLocate(2)).getAttribute("aria-label");
    const before = snap().players[2].cash;
    await attack("投石");
    const source = CITY_STRIKE.source(true, "投石");
    setCatchupScale(speed);
    await clock.advance(source);
    await clock.advance(CITY_STRIKE.card(true, "投石"));
    await clock.advance(CITY_STRIKE.line(true, "投石") - 1);
    expect(sounds).toEqual(["stoneFlight"]);
    expect(read()).not.toContain("扣防");
    expect(cash()).toContain(`现金 ${before} 两`);
    await clock.advance(1);
    expect(read()).toContain("扣防 3 点");
    expect(compactStrike(el, city.index)).not.toContain(payment);
    expect(cash()).toContain(`现金 ${before} 两`);
    await act(async () =>
      q(document, TESTIDS.cashFly(2))!.dispatchEvent(new Event("animationend", { bubbles: true })),
    );
    expect(cash()).toContain(`现金 ${before + 15} 两`);
    expect(compactStrike(el, city.index)).toContain(payment);
    expect(read()).toContain("扣防 3 点");
    await act(async () => controller.play({ type: "useJinnang", cardId: "横征暴敛" }));
    const seq = snap().pendingReaction!.seq;
    expect(control(TESTIDS.reactionTimer)).not.toBeNull();
    expect(el.querySelector(`[data-siege-result="${city.index}"]`)!.textContent).toContain(payment);
    expect(read()).toContain("扣防 3 点");
    await act(async () => click(control(TESTIDS.reactionDecline)));
    expect(snap().pendingReaction).toMatchObject({ seq, answers: [{ seat: 0, use: false }] });
    expect(read()).toContain("扣防 3 点");
    await act(async () => controller.resync(undefined, true));
    expect(control(TESTIDS.seatLocate(0)).getAttribute("aria-label")).toContain("已答");
    expect(read()).not.toContain("扣防");
    await clock.advance(CITY_STRIKE.readoutMs);
    expect(sounds.filter((s) => s === "stoneFlight" || s === "cityHit" || s === "coin")).toEqual([
      "stoneFlight",
      "cityHit",
      "coin",
    ]);
  },
);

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
