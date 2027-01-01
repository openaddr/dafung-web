import { MAP } from "../scripts/engine-helpers";
import { finishSetup, makeFactionGame } from "./guanzhong-opening";
import { finishTurn, finishTurnAndDraft } from "./turn-end";
import { broadcastReceipts } from "./broadcast-receipts";
import { seatEventBatch, seatSummary } from "./wiring/seat-summary";
import { afterEach, beforeEach, expect, it } from "bun:test";
import { createExtractCursors, extractBatchEvents } from "@app/fx/event-extract";
import { present, resetFxOrchestration } from "@app/fx/orchestrator";
import { PublicActions } from "@app/fx/public-actions";
import { createMemorySink } from "@app/fx/sinks";
import { SeatReplica } from "@dafung/core/protocol/seat-replica";
import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { applyCityDamage } from "@dafung/core/engine/defense";
import { EFFECTS } from "@dafung/core/engine/effects";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { findHolding } from "@dafung/core/engine/player";
import {
  armBankrupt,
  armDebt,
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { SKILLS, type TriggerSkill } from "@dafung/core/engine/skills";
import { projectSeatSummary, redactEvents } from "@dafung/core/room/seat-projection";

const { board } = MAP;
const CITY = "prop-jinyang";
const TILE = tileIndexOfProperty(board, CITY);
const later = board.at(TILE + 1);
const LATER_CITY = later.propertyId;
const last = board.at(TILE + 2);

function makeEngine() {
  const game = makeFactionGame(["魏", "蜀", "吴", "汉"]);
  for (const seat of game.players.keys()) placePlayer(game, seat, TILE);
  return game;
}

const temporarySkills: TriggerSkill[] = [];

beforeEach(resetFxOrchestration);

afterEach(() => {
  for (const skill of temporarySkills) {
    SKILLS.splice(SKILLS.indexOf(skill), 1);
    delete EFFECTS[skill.effect];
  }
  temporarySkills.length = 0;
});

function registerTestSkill(
  id: string,
  when: TriggerSkill["when"],
  stage: TriggerSkill["stage"],
  effect: (typeof EFFECTS)[string],
): string {
  const skill: TriggerSkill = { id, name: id, desc: id, when, stage, effect: id };
  SKILLS.push(skill);
  temporarySkills.push(skill);
  EFFECTS[id] = effect;
  return id;
}

function json<T>(data: T): T {
  return JSON.parse(JSON.stringify(data)) as T;
}

function replicaOf(g: GameEngine, seat: number): SeatReplica {
  return new SeatReplica(json(seatSummary(g, seat)));
}

function receive(g: GameEngine, replica: SeatReplica, seat: number): GameEvent[] {
  const frame = seatEventBatch(g, seat);
  replica.apply(frame);
  return frame.events;
}

function burnPayments(events: GameEvent[]) {
  const reasons = ["city-damage", "city-conquest", "city-conquest-pool"];
  return events.filter((event) => event.kind === "cashChanged" && reasons.includes(event.reason));
}

function submit(g: GameEngine, command: GameCommand): void {
  expect(g.submitCommand(command)).toBeUndefined();
}

function playJinnang(g: GameEngine, cardId: string, target?: number): void {
  giveJinnang(g, g.activeIndex, [cardId]);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  submit(g, { type: "useJinnang", cardId });
  if (target !== undefined) submit(g, { type: "useJinnang", cardId, targets: [target] });
}

function cityReceipts(publicActions: PublicActions) {
  return broadcastReceipts(publicActions.store.getState()).filter((entry) => entry.kind === "city");
}

it("三城燃烧先播火焰，合组战果跟随首座己城扣防的播报进度", async () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0 });
  grantProperty(g, 0, CITY, 1);
  grantProperty(g, 1, LATER_CITY, 1);
  grantProperty(g, 2, last.propertyId, 1);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);
  finishTurn(g);

  const { events } = seatEventBatch(g, 1);
  const cursors = createExtractCursors();
  const cues = extractBatchEvents(g, events, undefined, 1, cursors);
  const results = cues.filter((cue) => cue.kind === "strikeResult");
  const { cueStarts: starts, trades, skillIncomes } = cursors;
  const publicActions = new PublicActions();
  publicActions.accept(g, events, results, { cues, starts, trades, skillIncomes, changes: [] });
  const sink = createMemorySink();
  await present(cues, sink);
  expect(
    sink.calls.filter(
      (call) =>
        call.op === "burningPulse" || (call.op === "siege" && call.frame.stage === "defense"),
    ),
  ).toMatchObject([
    { op: "burningPulse", tileIndex: TILE },
    { op: "burningPulse", tileIndex: later.index },
    { op: "burningPulse", tileIndex: last.index },
    { op: "siege", frame: { stage: "defense" } },
  ]);
  expect(cityReceipts(publicActions).map(({ tileIndex }) => tileIndex)).toEqual([
    TILE,
    later.index,
    last.index,
  ]);
  // 三城旧火都由魏施加。收尾自动结算，施火者不接手行动。
  const cities = results[0].group!.cities;
  expect(cities).toHaveLength(3);
  for (const { strike, loss } of cities) {
    expect(strike.seat).toBe(0);
    expect(loss).toMatchObject({ origin: "burning", sourceSeat: 0 });
  }
  // 公开序号 0 是回合结束，1 是晋阳扣防。
  expect(results[0].progress).toMatchObject({ seq: 1, seat: null });
});

it("火烧连营逐城揭晓实扣与奖励，首城降级、次城交接、末城扣防后按席归账一次", async () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 2);
  setDefense(g, 1, CITY, 1);
  grantProperty(g, 1, LATER_CITY, 1);
  setDefense(g, 1, LATER_CITY, 3);
  grantProperty(g, 2, last.propertyId, 1);
  giveJinnang(g, 0, ["火烧连营"]);
  const replica = replicaOf(g, 1);
  const sink = createMemorySink();
  const downlink = (engine: GameEngine) => receive(engine, replica, 1);

  submit(g, { type: "useJinnang", cardId: "火烧连营" });
  downlink(g);
  submit(g, { type: "useJinnang", cardId: "火烧连营", targets: [TILE] });
  const events = downlink(g);
  expect(replica.snapshot.turnPhase).toBe("Roll");
  expect(replica.snapshot.players[0].cash).toBe(10270);
  expect(replica.snapshot.players[0].properties).toContainEqual(
    expect.objectContaining({ propertyId: LATER_CITY, level: 1, defense: 40 }),
  );
  const damage = events.filter((event) => event.kind === "propertyDamaged");
  expect(damage).toMatchObject([
    { propertyId: CITY, impact: "demolished" },
    { propertyId: LATER_CITY, impact: "conquest" },
    { propertyId: last.propertyId, impact: "hit" },
  ]);
  expect(events.filter((event) => event.kind === "fireWallImpact")).toMatchObject([
    { propertyId: LATER_CITY, impact: "conquest" },
  ]);
  expect(sink.calls.filter(({ op }) => op === "sound" || op === "cashFly")).toEqual([]);

  const state = { board, ...replica.snapshot };
  const publicActions = new PublicActions();
  publicActions.accept(state, events);
  await present(extractBatchEvents(state, events), sink);
  expect(cityReceipts(publicActions)).toMatchObject([
    {
      tileIndex: TILE,
      change: "2 → 1 级 · 扣防 3 点",
      holding: { seat: 1, defense: 38 },
      cash: [{ seat: 0, amount: 15, kind: "damage" }],
    },
    {
      tileIndex: later.index,
      change: "被攻陷，魏成为新城主 · 扣防 3 点",
      holding: { seat: 0, level: 1, defense: 40 },
      cash: [
        { seat: 0, amount: 15, kind: "damage" },
        { seat: 0, amount: 75, kind: "conquest" },
        { seat: 0, amount: 150, kind: "pool" },
      ],
    },
    {
      tileIndex: last.index,
      change: "防御 40 → 37 · 扣防 3 点",
      holding: { seat: 2, defense: 37, burning: { marks: 3 } },
      cash: [{ seat: 0, amount: 15, kind: "damage" }],
    },
  ]);
  expect(
    sink.calls.filter(
      (call) =>
        call.op === "cashFly" ||
        call.op === "siege" ||
        call.op === "sound" ||
        (call.op === "announceTile" && call.ownerChanged),
    ),
  ).toMatchObject([
    { op: "siege", frame: { stage: "source", strike: { seat: 0 }, loss: null } },
    { op: "siege", frame: { stage: "card", strike: { cardId: "火烧连营" }, loss: null } },
    { op: "siege", frame: { stage: "target", strike: { tileIndex: TILE }, loss: null } },
    { op: "sound", event: "fireSweep" },
    {
      op: "siege",
      frame: {
        stage: "defense",
        strike: { tileIndex: TILE },
        loss: { defenseLoss: 3, burning: null, rewards: [{ seat: 0, amount: 15 }] },
      },
    },
    { op: "siege", frame: { stage: "lowered", strike: { tileIndex: TILE } } },
    { op: "siege", frame: { stage: "rebuilt", strike: { tileIndex: TILE } } },
    {
      op: "siege",
      frame: {
        stage: "defense",
        strike: { tileIndex: later.index },
        loss: { defenseLoss: 3, burning: null, rewards: [{ seat: 0, amount: 240 }] },
      },
    },
    { op: "siege", frame: { stage: "vacated", strike: { tileIndex: later.index } } },
    { op: "sound", event: "cityConquest" },
    { op: "announceTile", tileIndex: later.index, ownerColorIndex: 0, ownerChanged: true },
    { op: "siege", frame: { stage: "taken", strike: { tileIndex: later.index } } },
    {
      op: "siege",
      frame: {
        stage: "defense",
        strike: { tileIndex: last.index },
        loss: { defenseLoss: 3, burning: { marks: 3 }, rewards: [{ seat: 0, amount: 15 }] },
      },
    },
    {
      op: "siege",
      frame: { stage: "paid", group: { rewards: [{ seat: 0, amount: 270, cashAfter: 10270 }] } },
    },
    { op: "sound", event: "coin" },
  ]);
});

it("城损时机先移走后一座城时，火烧连营保留先前的实际破防", async () => {
  const removeCity = registerTestSkill(
    "test-fire-wall-remove-city",
    "PropertyDemolished",
    "after",
    (engine) => {
      applyCityDamage(engine, engine.players[2], LATER_CITY, 1, null);
      return true;
    },
  );
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 2);
  setDefense(g, 1, CITY, 1);
  grantProperty(g, 2, LATER_CITY, 1);
  setDefense(g, 2, LATER_CITY, 1);
  g.gainSkill(1, removeCity);

  playJinnang(g, "火烧连营", TILE);
  const sink = createMemorySink();
  const cursors = createExtractCursors();
  const play = () => present(extractBatchEvents(g, g.gameEvents, undefined, null, cursors), sink);
  expect(g.findOwner(LATER_CITY)).toBeNull();
  const impact = g.gameEvents.filter((event) => event.kind === "fireWallImpact");
  expect(impact).toMatchObject([{ propertyId: CITY, impact: "demolished" }]);

  await play();
  expect(
    sink.calls.filter(
      (call) =>
        call.op === "cashFly" ||
        (call.op === "sound" && (call.event === "cityBreach" || call.event === "coin")),
    ),
  ).toMatchObject([
    { op: "sound", event: "cityBreach" },
    { op: "cashFly", amount: 15 },
    { op: "sound", event: "coin" },
  ]);
});

it("从点火后的下一实际回合计时，离场席位不计，续火仍在原定回合扣防", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 1);
  g.gainSkill(0, "huogong");
  submit(g, { type: "useSkill", skillId: "huogong" });
  submit(g, { type: "useSkill", skillId: "huogong", targets: [TILE] });
  armBankrupt(g, 2);
  const holding = () => findHolding(g.players[1], CITY);
  giveJinnang(g, 3, ["火烧连营"]);
  const replica = replicaOf(g, 1);
  const fold = () => {
    receive(g, replica, 1);
    expect(replica.snapshot.players[1].properties).toEqual(
      projectSeatSummary(g, 1).players[1].properties,
    );
  };

  finishTurnAndDraft(g, fold);
  expect(holding()).toMatchObject({ defense: 30, burning: { progress: 0 } });
  finishTurnAndDraft(g, fold);
  expect(g.activeIndex).toBe(3);
  expect(holding()).toMatchObject({ defense: 30, burning: { progress: 1 } });

  playJinnang(g, "火烧连营", TILE);
  fold();
  finishTurnAndDraft(g, fold);
  expect(holding()).toMatchObject({ defense: 27, burning: { sourceSeat: 3, progress: 2 } });
  const sourceCash = g.players[3].cash;
  finishTurnAndDraft(g, fold);

  expect(holding()).toMatchObject({
    defense: 26,
    burning: { sourceSeat: 3, marks: 5, progress: 0 },
    damageRanking: [
      { seat: 0, damage: 10 },
      { seat: 3, damage: 4 },
    ],
  });
  expect(g.players[3].cash).toBe(sourceCash + 5);

  // 余下 5 枚各走 3 个实际回合，续火不增加单次伤害。
  for (let i = 0; i < 14; i++) finishTurnAndDraft(g);
  const lastTurn = finishTurnAndDraft(g);
  expect(holding()).toMatchObject({ defense: 21, burning: null });
  const publicActions = new PublicActions();
  publicActions.accept(g, lastTurn);
  expect(cityReceipts(publicActions)).toMatchObject([
    {
      tileIndex: TILE,
      change: "燃烧结束，防御 22 → 21 · 扣防 1 点",
      holding: { seat: 1, defense: 21, burning: null },
      cash: [{ seat: 3, amount: 5, kind: "damage" }],
    },
  ]);
});

it("预告时点燃，起风后逐次增伤，末席额外回合结清才停风，之后的燃烧恢复原伤害", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 3, round: 6 });
  armFirstTrend(g, "东风已至");
  setJinnangPiles(g, Array(32).fill("投石"), []);
  grantProperty(g, 1, CITY, 1);
  const other = board.at(TILE + 4);
  grantProperty(g, 1, other.propertyId, 1);
  finishTurnAndDraft(g);
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);
  expect(g.round).toBe(7);
  playJinnang(g, "火烧连营", TILE);
  expect(findHolding(g.players[1], CITY)?.defense).toBe(37);

  // 第 8 轮第三席的临阵磨枪不加成末席的燃烧。
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);
  playJinnang(g, "临阵磨枪");
  expect(finishTurnAndDraft(g).filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    { round: 8, origin: "burning", defenseLoss: 2 },
  ]);
  finishTurnAndDraft(g);
  finishTurnAndDraft(g);
  expect(finishTurnAndDraft(g).filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    { round: 9, origin: "burning", defenseLoss: 2 },
  ]);

  // 新火在第 10 轮到期，旧火的最后一枚标记恰逢第 9 轮额外回合收尾。
  placePlayer(g, g.activeIndex, other.index);
  playJinnang(g, "火烧连营", other.index);
  finishTurnAndDraft(g);
  playJinnang(g, "挟天子以令诸侯");
  finishTurnAndDraft(g);
  expect(g).toMatchObject({ round: 9, activeIndex: 3, trend: { phase: "active" } });
  playJinnang(g, "临阵磨枪");
  const replica = replicaOf(g, 2);
  const events = finishTurnAndDraft(g, () => receive(g, replica, 2));
  expect(
    events.filter((e) => e.kind === "propertyDamaged" || e.kind === "trendChanged"),
  ).toMatchObject([
    { round: 9, origin: "burning", propertyId: CITY, defenseLoss: 3 },
    { round: 9, kind: "trendChanged", trend: null },
  ]);
  expect(replica.snapshot).toMatchObject({ round: 10, trend: null });
  expect(finishTurnAndDraft(g).filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    { round: 10, origin: "burning", propertyId: other.propertyId, defenseLoss: 1 },
  ]);
});

it("风前点燃两城，风中火攻续火和原火到期各保一城，下一笔燃烧照常降级", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 3, round: 7 });
  armFirstTrend(g, "东风已至");
  setJinnangPiles(g, Array(20).fill("投石"), []);
  grantProperty(g, 0, CITY, 2);
  setDefense(g, 0, CITY, 9);
  grantProperty(g, 2, LATER_CITY, 2);
  setDefense(g, 2, LATER_CITY, 5);
  g.gainSkill(0, "kongchengji");
  g.gainSkill(2, "kongchengji");
  g.gainSkill(1, "huogong");
  playJinnang(g, "火烧连营", TILE);
  finishTurnAndDraft(g);
  playJinnang(g, "布防", TILE);
  finishTurnAndDraft(g);

  // 第一城剩 6 盾 6 防。东风和临阵磨枪各加 1 点才足以触发保护。
  playJinnang(g, "临阵磨枪");
  submit(g, { type: "useSkill", skillId: "huogong" });
  submit(g, { type: "useSkill", skillId: "huogong", targets: [TILE] });
  expect(g.gameEvents.filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    {
      propertyId: CITY,
      shieldLoss: 6,
      defenseLoss: 5,
      defense: 1,
      burning: { sourceSeat: 1, progress: 1, marks: 6 },
      damageRanking: [
        { seat: 1, damage: 11 },
        { seat: 3, damage: 3 },
      ],
    },
  ]);
  expect(g.players[0].heldSkills).toEqual([{ skillId: "kongchengji", lastFiredRound: 8 }]);
  finishTurnAndDraft(g);
  const tick = finishTurnAndDraft(g);
  expect(tick.filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    {
      propertyId: CITY,
      sourceSeat: 1,
      impact: "demolished",
      defenseLoss: 2,
      defense: 39,
      trendBonus: 1,
      burning: null,
    },
    {
      propertyId: LATER_CITY,
      sourceSeat: 3,
      previousDefense: 2,
      defenseLoss: 1,
      defense: 1,
      burning: { sourceSeat: 3, progress: 0, marks: 2 },
    },
  ]);
  expect(g.players[2].heldSkills).toEqual([{ skillId: "kongchengji", lastFiredRound: 8 }]);
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);
  expect(findHolding(g.players[2], LATER_CITY)).toMatchObject({
    level: 1,
    defense: 39,
    burning: null,
  });
});

it("多城到期在回合结束技能之后结算，轮末收入按新城主发放并参与判胜", () => {
  const turnBefore = registerTestSkill(
    "test-burn-turn-before",
    "TurnEnd",
    "before",
    (engine, ctx) => {
      engine.grantSkillCash(ctx.owner, 1, ctx);
      return true;
    },
  );
  const turnAfter = registerTestSkill("test-burn-turn-after", "TurnEnd", "after", (engine, ctx) => {
    engine.grantSkillCash(ctx.owner, 1, ctx);
    return true;
  });
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, LATER_CITY, 2);
  grantProperty(g, 1, CITY, 1);
  grantProperty(g, 3, "prop-wujun", 1);
  setDefense(g, 1, CITY, 4);
  setDefense(g, 1, LATER_CITY, 4);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);
  expect(g.activeIndex).toBe(3);

  g.gainSkill(3, turnBefore);
  g.gainSkill(3, turnAfter);
  setCash(g, 0, 29710);
  setCash(g, 3, 29975);
  const viewSeat = 1;
  const replica = replicaOf(g, viewSeat);
  finishTurnAndDraft(g);
  const events = receive(g, replica, viewSeat);
  expect(
    events.filter(({ kind }) => kind === "skillFired" || kind === "propertyBurningTicked"),
  ).toMatchObject([
    { kind: "skillFired", skillId: turnBefore },
    { kind: "skillFired", skillId: turnAfter },
    { kind: "propertyBurningTicked", propertyId: CITY },
    { kind: "propertyBurningTicked", propertyId: LATER_CITY },
  ]);
  for (const state of [projectSeatSummary(g, 0), replica.snapshot]) {
    expect(state.players[0].properties.find(({ propertyId }) => propertyId === CITY)).toMatchObject(
      {
        level: 1,
        defense: 40,
        damageRanking: [],
        burning: null,
      },
    );
    expect(
      state.players[1].properties.find(({ propertyId }) => propertyId === LATER_CITY),
    ).toMatchObject({
      level: 1,
      defense: 40,
      damageRanking: [{ seat: 0, damage: 4 }],
      burning: null,
    });
    expect(state.players[0].cash).toBe(30020);
    expect(state.players[3].cash).toBe(30092);
    expect(state.winner).toBe(state.players[3].id);
  }
  expect(burnPayments(events)).toMatchObject([
    { seat: 0, delta: 5, reason: "city-damage" },
    { seat: 0, delta: 75, reason: "city-conquest" },
    { seat: 0, delta: 150, reason: "city-conquest-pool" },
    { seat: 0, delta: 5, reason: "city-damage" },
  ]);
  expect(
    events.filter(
      ({ kind }) =>
        kind === "propertyBurningTicked" || kind === "roundEnded" || kind === "gameOver",
    ),
  ).toMatchObject([
    { kind: "propertyBurningTicked", propertyId: CITY, marks: 3 },
    { kind: "propertyBurningTicked", propertyId: LATER_CITY, marks: 3 },
    { kind: "roundEnded" },
    { kind: "gameOver", seat: 3 },
  ]);
  const publicActions = new PublicActions();
  publicActions.accept({ board, ...replica.snapshot }, redactEvents(events, viewSeat));
  const [roundEnd, turn] = publicActions.store.getState();
  expect(roundEnd.kind).toBe("roundEnd");
  expect(roundEnd.actions[0].receipts).toMatchObject([{ kind: "round", complete: true }]);
  const receipt = turn.actions[0].receipts.filter((entry) => entry.kind === "city");
  expect(receipt).toMatchObject([
    {
      kind: "city",
      tileIndex: TILE,
      holding: { seat: 0, level: 1, defense: 40 },
      cash: [
        { seat: 0, amount: 5, kind: "damage" },
        { seat: 0, amount: 75, kind: "conquest" },
        { seat: 0, amount: 150, kind: "pool" },
      ],
    },
    {
      kind: "city",
      tileIndex: later.index,
      holding: { seat: 1, level: 1, defense: 40 },
      cash: [{ seat: 0, amount: 5, kind: "damage" }],
    },
  ]);
});

it("先结算的失城效果清除后一城的旧燃烧，已到期的标记不再扣防", () => {
  const downgradeAfterLoss = registerTestSkill(
    "test-burn-stale-city",
    "PropertyLost",
    "after",
    (engine) => {
      applyCityDamage(engine, engine.players[2], LATER_CITY, 30, null);
      return true;
    },
  );
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 1);
  grantProperty(g, 2, LATER_CITY, 2);
  setDefense(g, 1, CITY, 4);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);
  g.gainSkill(1, downgradeAfterLoss);

  const turnEnd = finishTurnAndDraft(g);

  expect(findHolding(g.players[2], LATER_CITY)).toMatchObject({
    level: 1,
    defense: 37,
    burning: null,
    damageRanking: [{ seat: 0, damage: 3 }],
  });
  expect(turnEnd.filter(({ kind }) => kind === "propertyBurningTicked")).toMatchObject([
    { propertyId: CITY },
  ]);
});

it("主动破产也完成实际回合并取消额外回合，由存活的旧伤来源接城", () => {
  const g = makeEngine();

  // 从第 2 轮跨到第 3 轮，期间没有轮首选技改变城主的保城机会。
  armPhase(g, { phase: "Playing", round: 2, activeIndex: 1, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 2, CITY, 1);
  setDefense(g, 2, CITY, 7);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);
  expect(g.activeIndex).toBe(0);
  playJinnang(g, "火烧连营", TILE);
  expect(findHolding(g.players[2], CITY)).toMatchObject({
    defense: 1,
    burning: { sourceSeat: 0, progress: 2 },
  });

  giveJinnang(g, 0, ["挟天子以令诸侯"]);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  submit(g, { type: "useJinnang", cardId: "挟天子以令诸侯" });
  armDebt(g, 20000, null);
  submit(g, { type: "declareBankruptcy" });

  expect(g.players[0].isBankrupt).toBe(true);
  expect(g.activeIndex).toBe(1);
  expect(g.findOwner(CITY)).toBe(g.players[1]);
  expect(findHolding(g.players[1], CITY)).toMatchObject({ defense: 40, burning: null });
  expect(burnPayments(g.gameEvents)).toMatchObject([
    { seat: 1, delta: 150, reason: "city-conquest-pool" },
  ]);
});

it("燃烧攻陷都城的扣款和奖励分别派发时机，之后才进入轮首选技", () => {
  const lossSkill = registerTestSkill(
    "test-capital-cash-loss",
    "CashLost",
    "during",
    (engine, ctx) => {
      engine.grantSkillCash(ctx.owner, 2, ctx);
      return true;
    },
  );
  const gainSkill = registerTestSkill(
    "test-capital-reward",
    "CashGained",
    "during",
    (engine, ctx) => {
      if (ctx.amount !== 5) return false;
      engine.grantSkillCash(ctx.owner, 7, ctx);
      return true;
    },
  );
  const g = makeEngine();
  finishSetup(g);
  const attacker = g.activeIndex;
  const owner = (attacker + 1) % g.players.length;
  const { capitalIndex } = g.players[owner];
  const { propertyId } = g.board.at(capitalIndex);
  setDefense(g, owner, propertyId, 11);
  placePlayer(g, attacker, capitalIndex);
  g.gainSkill(attacker, "huogong");
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  submit(g, { type: "useSkill", skillId: "huogong" });
  submit(g, { type: "useSkill", skillId: "huogong", targets: [capitalIndex] });
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);

  setCash(g, owner, 101);
  g.gainSkill(owner, lossSkill);
  g.gainSkill(attacker, gainSkill);
  const initialCash = g.players[attacker].cash;
  const replica = replicaOf(g, owner);
  finishTurn(g);
  const events = receive(g, replica, owner);
  expect(
    events.filter(({ kind }) => kind === "cashChanged" || kind === "skillFired"),
  ).toMatchObject([
    {
      kind: "cashChanged",
      seat: owner,
      delta: -50,
      cityCashLoss: { propertyId, toTreasury: false },
    },
    { kind: "cashChanged", seat: owner, delta: 2, reason: "skill" },
    { kind: "skillFired", skillId: lossSkill, moment: "CashLost" },
    { kind: "cashChanged", seat: attacker, delta: 5, reason: "city-damage" },
    { kind: "cashChanged", seat: attacker, delta: 7, reason: "skill" },
    { kind: "skillFired", skillId: gainSkill, moment: "CashGained" },
    { kind: "cashChanged", seat: attacker, delta: 50, reason: "city-conquest-pool" },
  ]);
  for (const { players } of [g, replica.snapshot]) {
    expect(players[owner].cash).toBe(53);
    expect(players[attacker].cash).toBe(initialCash + 62);
  }
  expect(replica.snapshot.turnPhase).toBe("AwaitingRoundSkillDraft");
});

it("中兵粮寸断后保留锦囊并照常出牌，同轮额外回合再摸两张并重置「攻」次数", () => {
  const g = makeEngine();
  finishSetup(g);
  const active = g.activeIndex;
  const next = (active + 1) % g.players.length;
  const extraTurnCard = "挟天子以令诸侯";
  for (const seat of g.players.keys()) giveJinnang(g, seat, []);
  giveJinnang(g, active, ["兵粮寸断"]);
  const hand = ["投石", "投石", "投石", "火烧连营", extraTurnCard];
  giveJinnang(g, next, hand);
  setJinnangPiles(g, ["半路杀出", "略胜一筹"], []);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  const replica = replicaOf(g, next);
  const fold = () => receive(g, replica, next);
  const play = (cardId: string, targets?: number[]) => {
    submit(g, { type: "useJinnang", cardId, targets });
    fold();
  };

  play("兵粮寸断");
  play("兵粮寸断", [next]);
  expect(replica.snapshot.players[next].skipNextDraw).toBe(true);

  const scheduledTurn = finishTurnAndDraft(g, fold);
  expect(
    scheduledTurn.filter(({ kind }) =>
      ["turnStarted", "turnDrawSkipped", "jinnangDrawn"].includes(kind),
    ),
  ).toMatchObject([
    { kind: "turnStarted", seat: next, round: 1, turn: 2 },
    { kind: "turnDrawSkipped", seat: next, round: 1, turn: 2 },
  ]);
  expect(replica.snapshot).toMatchObject({
    activeIndex: next,
    round: 1,
    turnNumber: 2,
    turnPhase: "AwaitingJinnang",
  });
  expect(replica.snapshot.players[next]).toMatchObject({ skipNextDraw: false, jinnangHand: hand });

  for (let i = 0; i < 3; i++) {
    play("投石");
    play("投石", [g.players[active].capitalIndex]);
  }
  const canAttack = () => g.choicesFor().find(({ id }) => id === "火烧连营")?.available;
  expect(canAttack()).toBe(false);
  play(extraTurnCard);
  expect(replica.snapshot.turnPhase).toBe("Roll");
  const extraTurn = finishTurnAndDraft(g, fold);
  expect(
    extraTurn.filter(({ kind }) =>
      ["turnStarted", "turnDrawSkipped", "jinnangDrawn"].includes(kind),
    ),
  ).toMatchObject([
    { kind: "turnStarted", seat: next, round: 1, turn: 3 },
    { kind: "jinnangDrawn", seat: next, count: 2 },
  ]);
  expect(replica.snapshot).toMatchObject({ activeIndex: next, round: 1, turnNumber: 3 });
  expect(replica.snapshot.players[next].jinnangHand).toEqual(["火烧连营", "略胜一筹", "半路杀出"]);
  expect(canAttack()).toBe(true);
});

it("待接续的额外回合先结算燃烧，若随即满足胜利条件则直接终局", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 1);
  grantProperty(g, 3, "prop-wujun", 1);
  setDefense(g, 1, CITY, 4);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurnAndDraft(g);
  expect(g.activeIndex).toBe(3);
  setCash(g, 0, 29996);
  setCash(g, 3, 29999);
  giveJinnang(g, 3, ["挟天子以令诸侯"]);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  submit(g, { type: "useJinnang", cardId: "挟天子以令诸侯" });

  const replica = replicaOf(g, 3);
  finishTurnAndDraft(g);
  receive(g, replica, 3);

  expect(
    g.gameEvents.filter(
      ({ kind }) =>
        kind === "propertyBurningTicked" ||
        kind === "roundEnded" ||
        kind === "turnStarted" ||
        kind === "gameOver",
    ),
  ).toMatchObject([
    { kind: "propertyBurningTicked", propertyId: CITY },
    { kind: "gameOver", seat: 0 },
  ]);
  for (const state of [projectSeatSummary(g, 0), replica.snapshot]) {
    expect(state).toMatchObject({ round: 1, turnPhase: "GameOver", winReason: "TargetNetWorth" });
    expect(state.winner).toBe(state.players[0].id);
    expect(state.players[3].cash).toBe(29999);
  }
});
