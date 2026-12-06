import { answerRoundSkillDraft } from "./round-skill-answers";
import { seatEventBatch, seatSummary } from "./wiring/seat-summary";
import { afterEach, beforeEach, expect, it } from "bun:test";
import { createExtractCursors, extractBatchEvents } from "@app/fx/event-extract";
import { present, resetFxOrchestration, type PendingFireWallRewards } from "@app/fx/orchestrator";
import { createMemorySink } from "@app/fx/sinks";
import {
  applySeatEventBatch,
  hydrateSeatReplica,
  type SeatReplica,
} from "@dafung/core/protocol/seat-replica";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { defineChoiceEffect, EFFECTS, type EffectCtx } from "@dafung/core/engine/effects";
import { beginGameEventBatch, type GameEvent } from "@dafung/core/engine/game-events";
import { findHolding } from "@dafung/core/engine/player";
import {
  armDebt,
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
import guanzhong from "../packages/core/maps/guanzhong.json";

const { board, catalog } = loadMap(guanzhong);
const CITY = "prop-jinyang";
const TILE = 1;
const LATER_CITY = "prop-youzhou";

const temporarySkills: TriggerSkill[] = [];

beforeEach(resetFxOrchestration);

afterEach(() => {
  for (const skill of temporarySkills) {
    SKILLS.splice(SKILLS.indexOf(skill), 1);
    delete EFFECTS[skill.effect];
  }
  temporarySkills.length = 0;
});

const offerChoice = (_engine: GameEngine, ctx: EffectCtx) => ({
  skillId: ctx.skillId,
  ownerSeat: ctx.owner,
  subjectSeat: ctx.subject,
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
  return hydrateSeatReplica(json(seatSummary(g, seat)));
}

function receive(g: GameEngine, replica: SeatReplica, seat: number): GameEvent[] {
  const frame = seatEventBatch(g, seat);
  applySeatEventBatch(replica, frame);
  return frame.events;
}

function burnPayments(events: GameEvent[]) {
  const reasons = ["city-damage", "city-conquest", "city-conquest-pool"];
  return events.filter((event) => event.kind === "cashChanged" && reasons.includes(event.reason));
}

function makeEngine(): GameEngine {
  return new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴", "汉"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
}

function submit(g: GameEngine, command: GameCommand): void {
  g.submitCommand(command);
}

function finishTurn(g: GameEngine, observe?: () => void): GameEvent[] {
  armPhase(g, { turnPhase: "AwaitingDecision" });
  submit(g, { type: "endDecision" });
  const turnEnd = g.gameEvents;
  observe?.();
  if (g.turnPhase === "AwaitingRoundSkillDraft") {
    answerRoundSkillDraft(g, (choice) => {
      submit(g, choice);
      observe?.();
    });
  }
  return turnEnd;
}

function playJinnang(g: GameEngine, cardId: string, target: number): void {
  giveJinnang(g, g.activeIndex, [cardId]);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  submit(g, { type: "useJinnang", cardId });
  submit(g, { type: "useJinnang", cardId, targets: [target] });
}

it("火烧连营断在城损抉择时，恢复后只奏一处实际攻陷，随后归账", async () => {
  const choice = registerTestSkill(
    "test-fire-wall-city-choice",
    "PropertyDemolished",
    "during",
    defineChoiceEffect("PropertyDemolished", offerChoice),
  );
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 2);
  setDefense(g, 1, CITY, 1);
  grantProperty(g, 1, LATER_CITY, 1);
  setDefense(g, 1, LATER_CITY, 3);
  grantProperty(g, 2, "prop-liaodong", 1);
  g.gainSkill(1, choice);
  giveJinnang(g, 0, ["火烧连营"]);
  const replica = replicaOf(g, 1);
  const sink = createMemorySink();
  const pendingFireWallRewards: PendingFireWallRewards = new WeakMap();
  const cursors = createExtractCursors();
  const play = async (events: GameEvent[]) => {
    const presentation = extractBatchEvents(
      { board, ...replica.snapshot },
      events,
      undefined,
      null,
      cursors,
    );
    await present(presentation, sink, { pendingFireWallRewards });
    return presentation.filter((event) => event.kind === "citySettlement").at(-1)?.readout;
  };
  const downlink = (engine: GameEngine) => receive(engine, replica, 1);

  submit(g, { type: "useJinnang", cardId: "火烧连营" });
  downlink(g);
  submit(g, { type: "useJinnang", cardId: "火烧连营", targets: [TILE] });
  const beforeChoice = downlink(g);
  expect(replica.snapshot.turnPhase).toBe("AwaitingSkillChoice");
  expect(replica.snapshot.decisionOwner).toBe(1);
  expect(replica.snapshot.players[0].cash).toBe(10005);
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === CITY),
  ).toMatchObject({ level: 1, defense: 40 });
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === LATER_CITY),
  ).toMatchObject({ defense: 3 });
  expect((await play(beforeChoice))?.filter((entry) => entry.kind === "city")).toMatchObject([
    {
      tileIndex: TILE,
      change: "2 → 1 级 · 扣防 1 点",
      holding: { seat: 1, level: 1, defense: 40 },
      cash: [{ seat: 0, amount: 5, kind: "damage" }],
    },
  ]);

  const restored = makeEngine();
  restored.restoreFromSnapshot(json(g.snapshot()));
  submit(restored, { type: "respondSkillChoice", seat: 1, use: false });
  const afterChoice = downlink(restored);
  expect(replica.snapshot.turnPhase).toBe(restored.turnPhase);
  expect(
    replica.snapshot.players.find(({ properties }) =>
      properties.some(({ propertyId }) => propertyId === LATER_CITY),
    ),
  ).toBe(replica.snapshot.players[0]);
  expect(replica.snapshot.players[0].cash).toBe(restored.players[0].cash);
  const damage = beforeChoice
    .concat(afterChoice)
    .filter((event) => event.kind === "propertyDamaged");
  expect(damage).toMatchObject([
    { propertyId: CITY, impact: "demolished" },
    { propertyId: LATER_CITY, impact: "conquest" },
    { propertyId: "prop-liaodong", impact: "hit" },
  ]);
  expect(beforeChoice.filter((event) => event.kind === "fireWallImpact")).toEqual([]);
  expect(afterChoice.filter((event) => event.kind === "fireWallImpact")).toMatchObject([
    { propertyId: LATER_CITY, impact: "conquest" },
  ]);
  expect(sink.calls.filter(({ op }) => op === "sound" || op === "cashFly")).toEqual([]);

  expect((await play(afterChoice))?.filter((entry) => entry.kind === "city")).toMatchObject([
    { tileIndex: TILE, change: "2 → 1 级 · 扣防 1 点", holding: { seat: 1, defense: 40 } },
    {
      tileIndex: 2,
      change: "被攻陷，魏成为新城主 · 扣防 3 点",
      holding: { seat: 0, level: 1, defense: 40 },
      cash: [
        { seat: 0, amount: 15, kind: "damage" },
        { seat: 0, amount: 90, kind: "conquest" },
        { seat: 0, amount: 180, kind: "pool" },
      ],
    },
    {
      tileIndex: 3,
      change: "防御 40 → 37 · 扣防 3 点",
      holding: { seat: 2, defense: 37, burning: { marks: 3 } },
      cash: [{ seat: 0, amount: 15, kind: "damage" }],
    },
  ]);
  expect(
    sink.calls.filter(
      (call) =>
        call.op === "cashFly" ||
        call.op === "sound" ||
        (call.op === "announceTile" && call.ownerChanged),
    ),
  ).toMatchObject([
    { op: "announceTile", tileIndex: 2, ownerColorIndex: 0, ownerChanged: true },
    { op: "sound", event: "cityConquest" },
    { op: "cashFly", amount: restored.players[0].cash - 10000, arrivalCues: [{ event: "coin" }] },
  ]);
});

it("城损时机先移走后一座城时，火烧连营保留先前的实际破防", async () => {
  const choice = registerTestSkill(
    "test-fire-wall-no-longer-owned-choice",
    "PropertyDemolished",
    "during",
    defineChoiceEffect("PropertyDemolished", offerChoice),
  );
  const exhaust = registerTestSkill(
    "test-fire-wall-no-longer-owned-exhaust",
    "PropertyDemolished",
    "after",
    (engine) => {
      engine.damageStamina(2, 100, null);
      return true;
    },
  );
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 2);
  setDefense(g, 1, CITY, 1);
  grantProperty(g, 2, LATER_CITY, 1);
  setDefense(g, 2, LATER_CITY, 1);
  g.gainSkill(1, choice);
  g.gainSkill(1, exhaust);

  playJinnang(g, "火烧连营", TILE);
  const sink = createMemorySink();
  const pendingFireWallRewards: PendingFireWallRewards = new WeakMap();
  const cursors = createExtractCursors();
  const play = () =>
    present(extractBatchEvents(g, g.gameEvents, undefined, null, cursors), sink, {
      pendingFireWallRewards,
    });
  await play();
  expect(g.decisionOwner).toBe(1);
  expect(g.findOwner(LATER_CITY)).toBe(g.players[2]);

  submit(g, { type: "respondSkillChoice", seat: 1, use: false });
  expect(g.findOwner(LATER_CITY)).toBeNull();
  const impact = g.gameEvents.filter((event) => event.kind === "fireWallImpact");
  expect(impact).toMatchObject([{ propertyId: CITY, impact: "demolished" }]);

  await play();
  expect(
    sink.calls.filter(
      (call) => call.op === "cashFly" || (call.op === "sound" && call.event === "cityBreach"),
    ),
  ).toMatchObject([
    { op: "sound", event: "cityBreach" },
    { op: "cashFly", amount: 5, arrivalCues: [{ event: "coin" }] },
  ]);
});

it("从点火后的下一实际回合计时，跳过的座位不计，续火仍在原定回合扣防", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 1);
  g.gainSkill(0, "huogong");
  placePlayer(g, 0, TILE);
  submit(g, { type: "useSkill", skillId: "huogong" });
  submit(g, { type: "useSkill", skillId: "huogong", targets: [TILE] });
  g.damageStamina(2, 100, null);
  const holding = () => findHolding(g.players[1], CITY);
  giveJinnang(g, 3, ["火烧连营"]);
  const replica = replicaOf(g, 1);
  const fold = () => {
    receive(g, replica, 1);
    expect(replica.snapshot.players[1].properties).toEqual(
      projectSeatSummary(g, 1).players[1].properties,
    );
  };

  finishTurn(g, fold);
  expect(holding()).toMatchObject({ defense: 30, burning: { progress: 0 } });
  finishTurn(g, fold);
  expect(g.activeIndex).toBe(3);
  expect(holding()).toMatchObject({ defense: 30, burning: { progress: 1 } });

  playJinnang(g, "火烧连营", TILE);
  fold();
  finishTurn(g, fold);
  expect(holding()).toMatchObject({ defense: 27, burning: { sourceSeat: 3, progress: 2 } });
  const sourceCash = g.players[3].cash;
  finishTurn(g, fold);

  expect(holding()).toMatchObject({
    defense: 26,
    burning: { sourceSeat: 3, marks: 2, progress: 0 },
    damageRanking: [
      { seat: 0, damage: 10 },
      { seat: 3, damage: 4 },
    ],
  });
  expect(g.players[3].cash).toBe(sourceCash + 5);

  for (let i = 0; i < 5; i++) finishTurn(g);
  const lastTurn = finishTurn(g);
  expect(holding()).toMatchObject({ defense: 24, burning: null });
  const lastBurn = extractBatchEvents(g, lastTurn)
    .filter((event) => event.kind === "citySettlement")
    .at(-1)?.readout;
  expect(lastBurn?.filter((entry) => entry.kind === "city")).toMatchObject([
    {
      tileIndex: TILE,
      change: "燃烧结束，防御 25 → 24 · 扣防 1 点",
      holding: { seat: 1, defense: 24, burning: null },
      cash: [{ seat: 3, amount: 5, kind: "damage" }],
    },
  ]);
});

it("多城到期等回合结束选择、逐城发银和失城选择，重连后按新城主发轮末收入并判胜", () => {
  const turnBefore = registerTestSkill(
    "test-burn-turn-before",
    "TurnEnd",
    "before",
    (engine, ctx) => {
      engine.grantSkillCash(ctx.owner, 1, ctx);
      return true;
    },
  );
  const turnChoice = registerTestSkill(
    "test-burn-turn-choice",
    "TurnEnd",
    "during",
    defineChoiceEffect("TurnEnd", offerChoice),
  );
  const turnAfter = registerTestSkill("test-burn-turn-after", "TurnEnd", "after", (engine, ctx) => {
    engine.grantSkillCash(ctx.owner, 1, ctx);
    return true;
  });
  const gainChoice = registerTestSkill(
    "test-burn-cash-choice",
    "CashGained",
    "during",
    defineChoiceEffect("CashGained", (engine, ctx) =>
      ctx.amount === 90 ? offerChoice(engine, ctx) : false,
    ),
  );
  const lostChoice = registerTestSkill(
    "test-burn-lost-choice",
    "PropertyLost",
    "during",
    defineChoiceEffect("PropertyLost", offerChoice),
  );
  let g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, LATER_CITY, 2);
  grantProperty(g, 1, CITY, 1);
  grantProperty(g, 3, "prop-wujun", 1);
  setDefense(g, 1, CITY, 4);
  setDefense(g, 1, LATER_CITY, 4);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurn(g);
  expect(g.activeIndex).toBe(3);

  g.gainSkill(0, gainChoice);
  g.gainSkill(1, lostChoice);
  g.gainSkill(3, turnBefore);
  g.gainSkill(3, turnChoice);
  g.gainSkill(3, turnAfter);
  setCash(g, 0, 29730);
  setCash(g, 3, 29975);
  const events: GameEvent[] = [];
  const viewSeat = 1;
  let replica = replicaOf(g, viewSeat);
  const collect = () => {
    receive(g, replica, viewSeat);
    events.push(...g.gameEvents);
  };

  finishTurn(g);
  collect();
  expect(replica.snapshot.turnPhase).toBe("AwaitingSkillChoice");
  expect(g.decisionOwner).toBe(3);
  expect(g.players[3].cash).toBe(29976);
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === CITY),
  ).toMatchObject({
    defense: 1,
    burning: { progress: 2 },
  });

  submit(g, { type: "respondSkillChoice", seat: 3, use: false });
  collect();
  expect(replica.snapshot.decisionOwner).toBe(0);
  expect(replica.snapshot.players[3].cash).toBe(29977);
  expect(
    replica.snapshot.players.find(({ properties }) =>
      properties.some(({ propertyId }) => propertyId === CITY),
    ),
  ).toBe(replica.snapshot.players[0]);
  expect(replica.snapshot.players[0].cash).toBe(29825);
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === LATER_CITY),
  ).toMatchObject({ level: 2, defense: 1 });
  expect(burnPayments(events)).toMatchObject([{ delta: 5 }, { delta: 90 }]);

  const restored = makeEngine();
  restored.restoreFromSnapshot(json(g.snapshot()));
  g = restored;
  replica = replicaOf(g, viewSeat);
  expect(g.decisionOwner).toBe(0);
  expect(replica.snapshot.players[0].cash).toBe(29825);

  submit(g, { type: "respondSkillChoice", seat: 0, use: false });
  collect();
  expect(replica.snapshot.decisionOwner).toBe(1);
  expect(replica.snapshot.players[0].cash).toBe(30005);
  expect(g.winner).toBeNull();
  expect(
    replica.snapshot.players[1].properties.find(({ propertyId }) => propertyId === LATER_CITY),
  ).toMatchObject({ level: 2, defense: 1 });
  expect(events.filter(({ kind }) => kind === "roundEnded")).toHaveLength(0);

  const reconnectDuringCityLoss = makeEngine();
  reconnectDuringCityLoss.restoreFromSnapshot(json(g.snapshot()));
  g = reconnectDuringCityLoss;
  replica = replicaOf(g, viewSeat);

  submit(g, { type: "respondSkillChoice", seat: 1, use: false });
  collect();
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
    expect(state.players[0].cash).toBe(30064);
    expect(state.players[3].cash).toBe(30067);
    expect(state.winner).toBe(state.players[3].id);
  }
  expect(burnPayments(events)).toMatchObject([
    { seat: 0, delta: 5, reason: "city-damage" },
    { seat: 0, delta: 90, reason: "city-conquest" },
    { seat: 0, delta: 180, reason: "city-conquest-pool" },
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
  const receipt = extractBatchEvents({ board, ...replica.snapshot }, redactEvents(events, viewSeat))
    .filter((event) => event.kind === "citySettlement")
    .at(-1)
    ?.readout?.filter((entry) => entry.kind !== "notice");
  expect(receipt).toMatchObject([
    {
      kind: "city",
      tileIndex: TILE,
      holding: { seat: 0, level: 1, defense: 40 },
      cash: [
        { seat: 0, amount: 5, kind: "damage" },
        { seat: 0, amount: 90, kind: "conquest" },
        { seat: 0, amount: 180, kind: "pool" },
      ],
    },
    {
      kind: "city",
      tileIndex: 2,
      holding: { seat: 1, level: 1, defense: 40 },
      cash: [{ seat: 0, amount: 5, kind: "damage" }],
    },
    { kind: "round", complete: true },
  ]);
});

it("先结算的失城效果清除后一城的旧燃烧，已到期的标记不再扣防", () => {
  const exhaustAfterLoss = registerTestSkill(
    "test-burn-stale-city",
    "PropertyLost",
    "after",
    (engine) => {
      engine.damageStamina(2, 100, null);
      return true;
    },
  );
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 1);
  grantProperty(g, 2, LATER_CITY, 2);
  setDefense(g, 1, CITY, 4);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurn(g);
  g.gainSkill(1, exhaustAfterLoss);

  const turnEnd = finishTurn(g);

  expect(findHolding(g.players[2], LATER_CITY)).toMatchObject({
    level: 1,
    defense: 40,
    burning: null,
    damageRanking: [{ seat: 0, damage: 3 }],
  });
  expect(turnEnd.filter(({ kind }) => kind === "propertyBurningTicked")).toMatchObject([
    { propertyId: CITY },
  ]);
});

it("主动破产也完成实际回合并取消额外回合，由存活的旧伤来源接城", () => {
  const g = makeEngine();

  armPhase(g, { phase: "Playing", activeIndex: 1, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 2, CITY, 1);
  setDefense(g, 2, CITY, 7);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurn(g);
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
    { seat: 1, delta: 180, reason: "city-conquest-pool" },
  ]);
});

it("燃烧攻陷都城后，失去银子及得银的待决应答从下一笔续发", () => {
  const lossChoice = registerTestSkill(
    "test-capital-cash-loss-choice",
    "CashLost",
    "during",
    defineChoiceEffect("CashLost", offerChoice),
  );
  const gainChoice = registerTestSkill(
    "test-capital-reward-choice",
    "CashGained",
    "during",
    defineChoiceEffect("CashGained", (engine, ctx) =>
      ctx.amount === 5 ? offerChoice(engine, ctx) : false,
    ),
  );
  let g = makeEngine();
  g.beginCapitalSelection();
  while (g.phase === "Setup")
    g.pickCapital(g.currentSetupPlayerIndex, g.firstAvailableCapitalIndex());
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
  for (let i = 0; i < 3; i++) finishTurn(g);

  setCash(g, owner, 101);
  g.gainSkill(owner, lossChoice);
  g.gainSkill(attacker, gainChoice);
  const initialCash = g.players[attacker].cash;
  const replica = replicaOf(g, owner);
  const expectCash = (attackerCash: number) => {
    for (const { players } of [g, replica.snapshot]) {
      expect(players[owner].cash).toBe(51);
      expect(players[attacker].cash).toBe(attackerCash);
    }
  };
  function restoreAndAnswer(seat: number) {
    const restored = makeEngine();
    restored.restoreFromSnapshot(json(g.snapshot()));
    g = restored;
    submit(g, { type: "respondSkillChoice", seat, use: false });
    return receive(g, replica, owner);
  }

  finishTurn(g);
  const events = receive(g, replica, owner);
  expect(replica.snapshot).toMatchObject({
    turnPhase: "AwaitingSkillChoice",
    decisionOwner: owner,
  });
  expectCash(initialCash);
  expect(events.filter((event) => event.kind === "cashChanged")).toMatchObject([
    { seat: owner, delta: -50, cityCashLoss: { propertyId, toTreasury: false } },
  ]);

  expect(restoreAndAnswer(owner).filter((event) => event.kind === "cashChanged")).toMatchObject([
    { seat: attacker, delta: 5, reason: "city-damage" },
  ]);
  expect(replica.snapshot).toMatchObject({
    turnPhase: "AwaitingSkillChoice",
    decisionOwner: attacker,
  });
  expectCash(initialCash + 5);

  expect(restoreAndAnswer(attacker).filter((event) => event.kind === "cashChanged")).toMatchObject([
    { seat: attacker, delta: 50, reason: "city-conquest-pool" },
  ]);
  expectCash(initialCash + 55);
  expect(replica.snapshot.turnPhase).toBe("AwaitingRoundSkillDraft");
});

it("待接续的额外回合消耗休整的一个跳过，不摸牌", () => {
  const g = makeEngine();
  g.beginCapitalSelection();
  while (g.phase === "Setup")
    g.pickCapital(g.currentSetupPlayerIndex, g.firstAvailableCapitalIndex());
  const active = g.activeIndex;
  const next = (active + 1) % g.players.length;
  const cardId = "挟天子以令诸侯";
  for (const seat of g.players.keys()) giveJinnang(g, seat, []);
  giveJinnang(g, active, [cardId]);
  giveJinnang(g, next, ["识破诡计"]);
  setJinnangPiles(g, ["半路杀出"], []);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  const replica = replicaOf(g, active);

  submit(g, { type: "useJinnang", cardId });
  receive(g, replica, active);
  expect(replica.snapshot.turnPhase).toBe("Roll");

  beginGameEventBatch(g);
  g.damageStamina(active, 100, null);
  receive(g, replica, active);
  expect(
    g.gameEvents.filter((event) => event.kind === "turnSkipped" || event.kind === "turnStarted"),
  ).toMatchObject([
    { kind: "turnSkipped", seat: active, round: 1, turn: 2 },
    { kind: "turnStarted", seat: next, round: 1, turn: 3 },
  ]);
  for (const state of [projectSeatSummary(g, 0), replica.snapshot]) {
    expect(state).toMatchObject({ activeIndex: next, round: 1, turnNumber: 3, turnPhase: "Roll" });
    expect(state.players[active]).toMatchObject({
      resting: true,
      skipTurns: 1,
      jinnangHandCount: 0,
    });
    expect(state.players[next].jinnangHandCount).toBe(2);
  }
});

it("待接续的额外回合等收尾选择与燃烧，燃烧满足胜利后立即终局", () => {
  const choice = registerTestSkill(
    "test-extra-turn-end-choice",
    "TurnEnd",
    "during",
    defineChoiceEffect("TurnEnd", offerChoice),
  );
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  grantProperty(g, 1, CITY, 1);
  grantProperty(g, 3, "prop-wujun", 1);
  setDefense(g, 1, CITY, 4);
  playJinnang(g, "火烧连营", TILE);
  for (let i = 0; i < 3; i++) finishTurn(g);
  expect(g.activeIndex).toBe(3);
  g.gainSkill(3, choice);
  setCash(g, 0, 29996);
  setCash(g, 3, 29999);
  giveJinnang(g, 3, ["挟天子以令诸侯"]);
  armPhase(g, { turnPhase: "AwaitingJinnang" });
  submit(g, { type: "useJinnang", cardId: "挟天子以令诸侯" });

  finishTurn(g);
  expect(g.turnPhase).toBe("AwaitingSkillChoice");
  expect(findHolding(g.players[1], CITY)).toMatchObject({ defense: 1, burning: { progress: 2 } });
  const replica = replicaOf(g, 3);
  submit(g, { type: "respondSkillChoice", seat: 3, use: false });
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

it("没有实际回合的整轮不推进燃烧", () => {
  const g = makeEngine();
  armPhase(g, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  for (const seat of [1, 2, 3]) g.damageStamina(seat, 100, null);
  grantProperty(g, 1, CITY, 1);
  playJinnang(g, "火烧连营", TILE);
  g.damageStamina(0, 100, null);
  const boundaries = [...g.gameEvents];
  while (g.turnPhase === "AwaitingRoundSkillDraft") boundaries.push(...answerRoundSkillDraft(g));

  expect(g.round).toBe(3);
  expect(g.activeIndex).toBe(1);
  expect(boundaries.filter(({ kind }) => kind === "roundEnded")).toHaveLength(2);
  expect(findHolding(g.players[1], CITY)).toMatchObject({
    defense: 37,
    burning: { marks: 3, progress: 0 },
  });
  for (let i = 0; i < 3; i++) finishTurn(g);
  expect(findHolding(g.players[1], CITY)).toMatchObject({
    defense: 36,
    burning: { marks: 2, progress: 0 },
  });
});
