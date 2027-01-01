import { afterAll, afterEach, aroundEach, beforeAll, beforeEach, expect, it } from "bun:test";
import { act } from "react";
import { CITY_STRIKE, FX, LAG, setCatchupScale } from "@app/fx/timings";
import { actionsInTurn } from "@app/fx/public-actions";
import { TESTIDS } from "@app/screens/game/testids";
import type { GameCommand } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  pinDice,
  placePlayer,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import type { PlayerCommand, SeatDecision } from "@dafung/core/protocol/wire";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { landDecisionOf } from "@dafung/core/room/land-decisions";
import { withIndexedDb } from "../infra/indexed-db";
import { measureStrikeBoard } from "./city-plaque";
import { installControlledClock } from "./controlled-clock";
import { changeMotion, ensureGameDom, releaseHappyDom } from "./happy-dom-register";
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
  changeMotion("no-preference");
  setCatchupScale(1);
  clock.restore();
});
afterAll(async () => {
  await Bun.sleep(0);
  await releaseHappyDom();
});

const [song, shu, you, qin, wei, wu] = [0, 1, 2, 3, 4, 5];

function targetCard(cardId: string, tileOrSeat: number): GameCommand[] {
  const card = { type: "useJinnang", cardId, handIndex: 0 } as const;
  return [card, { ...card, targets: [tileOrSeat] }];
}

async function denseTurn(viewer: number, counter = false) {
  const { GameScreen } = await import("@app/screens/game/GameScreen");
  const { GameController } = await import("@app/controllers/controller");
  const game = seedPlayingEngine(
    ["宋", "蜀", "幽", "秦", "魏", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  const youzhou = game.tileIndexOfProperty("prop-youzhou");
  const wujun = game.tileIndexOfProperty("prop-wujun");
  const tiles = {
    youzhou,
    wujun,
    kuiji: game.tileIndexOfProperty("prop-kuiji"),
    chaisang: game.tileIndexOfProperty("prop-chaisang"),
  };
  armPhase(game, { round: 8, turnNumber: 44, activeIndex: song, turnPhase: "AwaitingJinnang" });
  for (const seat of game.players.keys()) giveJinnang(game, seat, []);
  giveJinnang(game, song, ["火烧连营", "火烧连营"]);
  giveJinnang(game, qin, counter ? ["火烧连营", "投石", "增援"] : ["火烧连营", "投石"]);
  if (counter) {
    armFirstTrend(game, "坚壁清野");
    game.gainSkill(you, "chubianbujing");
    game.gainSkill(wu, "shengougolei");
    giveJinnang(game, wu, ["半路杀出"]);
  }
  // 蜀只摸即时牌，幽摸兵粮寸断，秦跳摸后下一对牌留给魏。
  setJinnangPiles(
    game,
    ["急行令", "投石", counter ? "识破诡计" : "略胜一筹", "兵粮寸断", "略胜一筹", "略胜一筹"],
    [],
  );
  grantProperty(game, wu, "prop-wujun", 2);
  grantProperty(game, shu, "prop-kuiji", 1);
  setDefense(game, wu, "prop-wujun", 2);
  setDefense(game, you, "prop-youzhou", 24);
  placePlayer(game, song, youzhou - 1);
  for (const seat of [shu, you]) placePlayer(game, seat, game.tileIndexOfProperty("prop-luoyang"));
  placePlayer(game, qin, wujun - 1);
  pinDice(game, "march", [2, 1, 1, 3]);
  const send = (cmd: GameCommand) => expect(game.submitCommand(cmd)).toBeUndefined();
  // 宋先后两次施火，经过蜀、幽两个实际回合，六枚标记在秦购地后到期一次。
  targetCard("火烧连营", youzhou - 1).forEach(send);
  targetCard("火烧连营", youzhou - 1).forEach(send);
  for (const mover of [song, shu]) {
    expect(game.activeIndex).toBe(mover);
    send({ type: "rollAndMove" });
    send({ type: "endDecision" });
  }
  targetCard("兵粮寸断", qin).forEach(send);
  send({ type: "rollAndMove" });

  class Controller extends GameController {
    protected readonly mySeat = viewer;
    private seq = 0;
    private decision(): SeatDecision {
      if (game.decisionOwner === this.mySeat) {
        const decisionPoint = String(++this.seq);
        if (game.turnPhase === "AwaitingJinnang")
          return { decisionPoint, decisionOptions: { kind: "playJinnang" } };
        if (game.turnPhase === "AwaitingDecision")
          return { decisionPoint, decisionOptions: landDecisionOf(game) };
      }
      return reactionFrame(game, this.mySeat);
    }
    resync() {
      this.acceptSeatSummary(seatSummary(game, this.mySeat, this.decision()), performance.now());
      this.sync();
    }
    protected submitCommand(cmd: PlayerCommand, point: string) {
      expect(this.seatView.decisionPoint).toBe(point);
      if (cmd.type === "pickCapital" || cmd.type === "setAutoPilot") throw new Error(cmd.type);
      this.play(cmd);
    }
    play(cmd: GameCommand) {
      send(cmd);
      this.acceptSeatEvents(
        { ...seatEventBatch(game, this.mySeat), ...this.decision() },
        performance.now(),
      );
      this.sync();
    }
  }
  const { el, controller, snap } = screen.mountPlaying(game, new Controller(game), <GameScreen />);
  const control = (id: string) => q(el, id)!;
  const tap = (id: string) => act(async () => click(control(id)));
  const seat = (index: number) => control(TESTIDS.seatLocate(index)).getAttribute("aria-label")!;
  const city = (tile: number) =>
    el.querySelector(TESTIDS.city(tile))!.getAttribute("aria-description")!;
  const play = (cmd: GameCommand) => act(async () => controller.play(cmd));
  async function aim(tile: number) {
    await tap(TESTIDS.actionbarPlay);
    click(el.querySelector(TESTIDS.cityTarget(tile))!);
    await tap(TESTIDS.actionbarTarget);
  }
  const initial = snap().players.map((p) => p.cash);
  const expectCash = (index: number, delta: number) =>
    expect(seat(index)).toContain(`现金 ${initial[index] + delta} 两`);
  return { controller, snap, control, tap, play, aim, seat, city, tiles, initial, expectCash };
}

async function approach(speed: number, nearby: boolean, weapon?: string) {
  // 批次已起手，飞牌和落线改用本档追帧速度。
  const source = CITY_STRIKE.source(nearby, weapon);
  setCatchupScale(speed);
  await clock.advance(source);
  await clock.advance(CITY_STRIKE.card(nearby, weapon));
  await clock.advance(CITY_STRIKE.line(nearby, weapon) - 1);
}

async function arrive(seat: number) {
  await act(async () => {
    q(document, TESTIDS.cashFly(seat))!.dispatchEvent(new Event("animationend", { bubbles: true }));
  });
}

it.each([
  { speed: 1, next: "归账后接选" },
  { speed: LAG.scaleMax, next: "归账后接选" },
  { speed: LAG.scaleMax, next: "中途接选" },
])(
  "六席跳摸后连营、投石、购地，宋的旧火结清后秦看到魏接手（$speed 倍，$next）",
  async ({ speed, next }) => {
    using _size = measureStrikeBoard();
    const view = await denseTurn(qin);
    const { snap, control, play, controller, seat, city, tap, aim, expectCash } = view;
    const { wujun, kuiji, youzhou, chaisang } = view.tiles;
    expect(seat(qin)).toContain("幽施计，跳过下次摸牌");
    await play({ type: "endDecision" });
    const turn = snap().turnNumber;
    expect(seat(qin)).toContain("幽施计，已跳过摸牌");
    expect(snap().players[qin].jinnangHand).toEqual(["火烧连营", "投石"]);
    expect(city(youzhou)).toMatch(/幽都城.*防御 18.*燃烧剩余 6 次.*结算 1 个实际回合/);
    await tap(TESTIDS.jinnangCard("火烧连营"));
    await aim(wujun);
    await approach(speed, true);
    expect(city(wujun)).toContain("吴持有，2 级，防御 2／30");
    expect(city(wujun)).not.toMatch(/扣防|获得/);
    await clock.advance(1);
    expect(city(wujun)).toMatch(/秦火烧连营.*扣防 3 点.*防御 0／30/);
    expect(city(kuiji)).toContain("蜀持有，1 级，防御 40／40");
    expect(city(kuiji)).not.toMatch(/扣防|获得|燃烧剩余/);
    expectCash(qin, 0);
    if (next === "归账后接选") {
      // 吴郡先降级再扣余量，会稽中火时才交出吴郡的奖励。
      const first = Math.round(CITY_STRIKE.breachMs / 2);
      await clock.advance(first);
      await clock.advance(CITY_STRIKE.levelMs);
      expect(city(wujun)).toMatch(/防御 39／40.*击穿降级/);
      expect(city(wujun)).not.toContain("获得");
      await clock.advance(CITY_STRIKE.levelMs);
      expect(city(wujun)).toContain("秦获得即时奖励 15 两");
      expect(city(kuiji)).toMatch(/秦火烧连营.*扣防 3 点/);
      expect(city(kuiji)).not.toContain("获得");
      expectCash(qin, 0);
      await clock.advance(CITY_STRIKE.breachMs - first);
      expect(city(kuiji)).toContain("秦获得即时奖励 15 两");
      expectCash(qin, 30);
    }
    await tap(TESTIDS.jinnangCard("投石"));
    expect(control(TESTIDS.jinnangCard("投石")).getAttribute("aria-pressed")).toBe("true");
    expect(city(wujun)).toContain("吴持有，1 级，防御 39／40");
    expect(city(wujun)).not.toContain("燃烧剩余");
    expect(city(kuiji)).toMatch(/蜀持有.*防御 37／40.*秦施加燃烧.*燃烧剩余 3 次/);
    expectCash(qin, 30);

    const rollAt = performance.now() + AUTO_ROLL_DELAY_MS;
    await aim(youzhou);
    await tap(TESTIDS.pileSkills);
    if (next === "中途接选") await clock.advance(CITY_STRIKE.fireSweepMs);
    await approach(speed, false, "投石");
    expect(city(youzhou)).toContain("防御 18／40");
    await clock.advance(1);
    expect(city(youzhou)).toMatch(/秦投石.*扣防 3 点.*防御 15／40.*宋施加燃烧.*燃烧剩余 6 次/);
    expect(city(youzhou)).not.toContain("获得");
    expectCash(qin, 30);
    // 房间自动掷骰不随追帧加速。常速下购地抉择先到，三倍速下铜钱先到。
    const coinAt = performance.now() + FX.cashFlyMs;
    async function roll() {
      await clock.advance(rollAt - performance.now());
      await play({ type: "rollAndMove" });
      expect(control(TESTIDS.landDecision).textContent).toContain(
        `购后余银${view.initial[qin] + 45 - 1500} 两`,
      );
    }
    if (rollAt < coinAt) {
      await roll();
      expectCash(qin, 30);
    }
    await clock.advance(coinAt - performance.now());
    await arrive(qin);
    expectCash(qin, 45);
    expect(city(youzhou)).toContain("秦获得即时奖励 15 两");
    if (rollAt >= coinAt) await roll();
    expect(city(chaisang)).toContain("无主");
    const actions = () => actionsInTurn(controller.publicActions.getState(), turn);
    expect(actions().find((a) => a.march)?.march).toMatchObject({
      seat: qin,
      die: 3,
      arrival: { tileIndex: chaisang, passed: [wujun, kuiji] },
    });
    await tap(TESTIDS.actionButton("buy"));
    expect(city(chaisang)).toContain("秦持有");
    expectCash(qin, 45 - 1500);
    // 已收到魏的回合，但旁观席须先看到旧火实收，不能提前亮出新行动。
    expect(snap().activeIndex).toBe(wei);
    expect(controller.seatView.decisionPoint).toBeNull();
    expect(city(youzhou)).toMatch(
      /前一击秦投石.*扣防 3 点.*宋施加的燃烧到期.*扣防 1 点.*幽都城.*防御 14／40.*燃烧剩余 5 次/,
    );
    expect(city(youzhou)).not.toContain("宋获得");
    expectCash(song, 0);
    expect(seat(wei)).not.toMatch(/当前行动|摸牌 2 张/);
    expect(seat(wei)).toContain("锦囊 0 张");
    await clock.advance(FX.cashFlyMs);
    await arrive(song);
    expect(city(youzhou)).toContain("宋获得即时奖励 5 两");
    expectCash(song, 5);
    expect(seat(wei)).toMatch(/当前行动.*摸牌 2 张/);
    expect(control(TESTIDS.pileSkills).getAttribute("aria-selected")).toBe("true");
    const cities = actions().flatMap((a) => a.receipts.filter((r) => r.kind === "city"));
    expect(cities.map((r) => [r.tileIndex, r.cash])).toEqual([
      [wujun, [{ seat: qin, kind: "damage", amount: 15 }]],
      [kuiji, [{ seat: qin, kind: "damage", amount: 15 }]],
      [youzhou, [{ seat: qin, kind: "damage", amount: 15 }]],
      [chaisang, [{ seat: qin, kind: "purchase", amount: -1500 }]],
      [youzhou, [{ seat: song, kind: "damage", amount: 5 }]],
    ]);
  },
);

it("魏在珍宝页旁观，识破解围、坚壁补防与拦检放行后接手出牌（减动）", async () => {
  using _size = measureStrikeBoard();
  changeMotion("reduce");
  const { snap, control, play, seat, city, tap, aim, tiles, expectCash } = await denseTurn(
    wei,
    true,
  );
  const { wujun, youzhou, chaisang } = tiles;
  const skill = (index: number) =>
    control(TESTIDS.seat(index)).querySelector(".seat-skill")!.textContent;
  const cast = async (cardId: string, target: number) => {
    for (const command of targetCard(cardId, target)) await play(command);
  };
  await tap(TESTIDS.pileTreasures);
  await play({ type: "endDecision" });
  await cast("火烧连营", wujun);
  await cast("投石", youzhou);
  // 指向幽州已触发处变不惊，尚未公开任何应答人和判词。
  expect(snap().pendingReaction).toMatchObject({
    view: { cardId: "投石", queriedBySeat: [] },
    answers: [],
  });
  expect(city(youzhou)).toMatch(/待结算.*防御 18／40/);
  expect(city(youzhou)).not.toMatch(/被识破|扣防 3 点/);
  expect(skill(you)).toMatch(/秦投石.*处变不惊.*\+15/);
  expectCash(you, 15);
  await play({ type: "respondReaction", seat: you, use: true, cardId: "识破诡计", handIndex: 0 });
  expect(city(youzhou)).toMatch(/秦的投石被识破.*免损.*防御 18／40.*宋施加燃烧.*燃烧剩余 6 次/);
  expectCash(qin, 30);
  expectCash(you, 15);
  await clock.advance(CITY_STRIKE.feedbackMs);
  await cast("增援", youzhou);
  expect(city(youzhou)).toMatch(/常规恢复 3 点.*坚壁清野额外恢复 3 点.*防御 24／40/);
  expect(skill(you)).toMatch(/秦增援.*处变不惊.*\+15/);
  expectCash(you, 30);

  await clock.advance(AUTO_ROLL_DELAY_MS);
  await play({ type: "rollAndMove" });
  expect(seat(wu)).toContain("拦检待答");
  expect(city(wujun)).toContain("暂停行军");
  expect(seat(qin)).not.toContain("当前行动");
  expect(snap().pendingReaction!.view).toMatchObject({
    kind: "march",
    tileIndex: wujun,
    ownerSeat: wu,
  });
  expectCash(wu, 0);
  await play({ type: "respondReaction", seat: wu, use: false });
  expect(skill(wu)).toMatch(/吴郡.*车水马龙.*\+30/);
  expectCash(wu, 30);
  expect(seat(qin)).toContain("当前行动");
  expect(snap().players[qin].position).toBe(chaisang);
  await play({ type: "buyProperty" });
  expectCash(qin, 30 - 1500);
  expectCash(song, 5);
  expect(city(youzhou)).toMatch(/宋施加的燃烧到期.*扣防 1 点.*幽都城.*防御 23／40.*燃烧剩余 5 次/);
  expect(control(TESTIDS.pileTreasures).getAttribute("aria-selected")).toBe("true");
  expect(seat(wei)).toContain("当前行动");
  expect(snap().players[wei].jinnangHand).toEqual(["投石", "急行令"]);
  await tap(TESTIDS.jinnangToggle);
  await tap(TESTIDS.jinnangCard("投石"));
  await aim(chaisang);
  expect(city(chaisang)).toMatch(/魏投石.*魏获得即时奖励 15 两.*秦持有.*防御 37／40/);
  expectCash(wei, 15);
  expectCash(song, 5);
});
