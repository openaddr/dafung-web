import { expect, it } from "bun:test";
import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { findHolding } from "@dafung/core/engine/player";
import { WarReportReader } from "@dafung/core/protocol/seat-queries";
import zhongyuan from "../packages/core/maps/zhongyuan.json";
import { autoSetup, createEngine } from "../scripts/engine-helpers";
import { makeThreeSeatGame } from "./guanzhong-opening";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";
import { finishRound, finishTurn, finishTurnAndDraft } from "./turn-end";

function openZhongyuan(count: 6 | 8) {
  const game = createEngine(
    {
      seats: [..."魏蜀吴汉晋楚燕齐"]
        .slice(0, count)
        .map((guohao) => ({ name: guohao, guohao, isBot: false })),
      seed: 7,
      targetNetWorth: 30_000,
      startingCash: 10_000,
      startingTreasures: 0,
    },
    true,
    loadMap(zhongyuan),
  );
  autoSetup(game);
  game.players.forEach((_, seat) => {
    giveJinnang(game, seat, []);
    setCash(game, seat, 10_000);
  });
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  return game;
}

function connectSeats(game: GameEngine) {
  const replicas = game.players.map((_, seat) => seatReplicaForTest(game, seat));
  const applyBatch = () =>
    replicas.forEach((replica, seat) => applySeatEventsForTest(replica, game, seat));
  function submit(command: GameCommand) {
    expect(game.submitCommand(JSON.parse(JSON.stringify(command)))).toBeUndefined();
    applyBatch();
  }
  function playAt(cardId: string, tile: number) {
    submit({ type: "useJinnang", cardId });
    submit({ type: "useJinnang", cardId, targets: [tile] });
  }
  function checkReconnect() {
    replicas.forEach(({ snapshot }, seat) => {
      const rejoined = seatReplicaForTest(game, seat).snapshot;
      expect(snapshot.players).toEqual(rejoined.players);
      expect(snapshot.jinnangDiscard).toEqual(rejoined.jinnangDiscard);
      expect(snapshot.trendContest).toEqual(rejoined.trendContest);
      expect(snapshot.turnPhase).toBe(rejoined.turnPhase);
    });
  }
  return { submit, applyBatch, playAt, checkReconnect };
}

function reportedSkills(game: GameEngine) {
  return seatReplicaForTest(game, 2).snapshot.log.flatMap(({ broadcast }) =>
    broadcast === undefined ? [] : broadcast.filter(({ kind }) => kind === "skillFired"),
  );
}

function threeCities() {
  const game = makeThreeSeatGame();
  armPhase(game, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const last = game.board.at(game.board.count - 1);
  const [first, second] = game.board.tiles;
  grantProperty(game, 1, last.propertyId, 1);
  grantProperty(game, 1, first.propertyId, 2);
  grantProperty(game, 2, second.propertyId, 4);
  game.gainSkill(1, "kongchengji");
  game.gainSkill(2, "kongchengji");
  giveJinnang(game, 0, ["火烧连营"]);
  return { game, last, first, second };
}

it("反识破恢复火烧连营，按指定城跨起点逐城受击，每人只保第一城并照常点燃", () => {
  const { game, last, first, second } = threeCities();
  setDefense(game, 1, last.propertyId, 3);
  setDefense(game, 1, first.propertyId, 3);
  setDefense(game, 2, second.propertyId, 1);
  giveJinnang(game, 0, ["火烧连营", "识破诡计"]);
  giveJinnang(game, 1, ["识破诡计"]);
  const { playAt, submit, checkReconnect } = connectSeats(game);
  playAt("火烧连营", last.index);
  const counter = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;
  submit({ ...counter, seat: 1 });
  submit({ ...counter, seat: 0 });
  expect(game.gameEvents.filter(({ kind }) => kind === "propertyDamaged")).toMatchObject([
    { propertyId: last.propertyId, defenseLoss: 2, defense: 1, burning: { marks: 3 } },
    { propertyId: first.propertyId, defenseLoss: 3, level: 1, impact: "demolished" },
    { propertyId: second.propertyId, defenseLoss: 0, level: 4, defense: 1, burning: { marks: 3 } },
  ]);
  checkReconnect();
  const { log } = seatReplicaForTest(game, 2).snapshot;
  const trigger = log.findIndex((row) =>
    row.broadcast?.some((fact) => fact.kind === "skillFired" && fact.skillId === "kongchengji"),
  );
  // 尾段恰好在发动和扣防之间切开，续读时沿用已经列出的条目。
  const report = new WarReportReader();
  const previous = report.read(log.slice(0, trigger + 1)).at(-1)!;
  const history = report.read(log);
  expect(history.find((row) => row.offset === previous.offset)).toBe(previous);
  expect(history.filter((row) => row.protection !== undefined)).toMatchObject([
    { player: game.players[1].guohao, protection: { readyRound: 4, burning: { marks: 3 } } },
    { player: game.players[2].guohao, protection: { readyRound: 4, burning: { marks: 3 } } },
  ]);
});

it.each([
  { round: 7, fired: null, ownLoss: 3 },
  { round: 8, fired: 8, ownLoss: 4 },
])("第 $round 轮火烧连营命中 4 防城，只有起风后的敌城消耗空城计", ({ round, fired, ownLoss }) => {
  const game = makeThreeSeatGame();
  armPhase(game, { phase: "Playing", round, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  armFirstTrend(game, "东风已至");
  const [target, own] = game.board.tiles;
  for (const [seat, tile] of [own, target].entries()) {
    grantProperty(game, seat, tile.propertyId, 2);
    setDefense(game, seat, tile.propertyId, 4);
    game.gainSkill(seat, "kongchengji");
  }
  giveJinnang(game, 0, ["火烧连营"]);
  const { playAt, checkReconnect } = connectSeats(game);
  playAt("火烧连营", target.index);
  expect(game.gameEvents.filter((e) => e.kind === "propertyDamaged")).toMatchObject([
    {
      propertyId: target.propertyId,
      defenseLoss: 3,
      defense: 1,
      level: 2,
      burning: { marks: 3, sourceSeat: 0, progress: 0 },
      damageRanking: [{ seat: 0, damage: 3 }],
    },
    { propertyId: own.propertyId, defenseLoss: ownLoss, damageRanking: [] },
  ]);
  expect(game.players[1].heldSkills).toEqual([{ skillId: "kongchengji", lastFiredRound: fired }]);
  expect(game.players[0].heldSkills).toEqual([{ skillId: "kongchengji", lastFiredRound: null }]);
  expect(reportedSkills(game)).toMatchObject(
    fired === null ? [] : [{ seat: 1, skillId: "kongchengji", propertyId: target.propertyId }],
  );
  checkReconnect();
});

it("同时到期的燃烧按地图格保城，续火改为城主自己施放后不再保护", () => {
  const { game, last, first, second } = threeCities();
  connectSeats(game).playAt("火烧连营", last.index);
  finishTurnAndDraft(game);
  finishTurnAndDraft(game);
  // 第二座城的城主在本周期已过一格时续火。
  armPhase(game, { activeIndex: 2, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, 2, ["火烧连营"]);
  connectSeats(game).playAt("火烧连营", second.index);
  expect(findHolding(game.players[2], second.propertyId)?.burning).toMatchObject({
    sourceSeat: 2,
    marks: 6,
    progress: 1,
  });
  setDefense(game, 1, last.propertyId, 1);
  setDefense(game, 1, first.propertyId, 1);
  setDefense(game, 2, second.propertyId, 1);
  finishTurnAndDraft(game);
  finishTurnAndDraft(game);
  expect(findHolding(game.players[1], first.propertyId)).toMatchObject({ level: 2, defense: 1 });
  expect(game.findOwner(last.propertyId)).toBe(game.players[0]);
  expect(findHolding(game.players[2], second.propertyId)).toMatchObject({ level: 3, defense: 20 });
  expect(game.players[2].heldSkills).toContainEqual({
    skillId: "kongchengji",
    lastFiredRound: null,
  });
});

it.each([2, 1])("八人中原：都城仅剩 1 防，敌方燃烧到期消耗现有 %i 枚中的一枚", (marks) => {
  const game = openZhongyuan(8);
  const owner = game.roundAnchor;
  const attacker = (owner + 7) % 8;
  const capital = game.board.at(game.players[owner].capitalIndex);
  game.gainSkill(owner, "kongchengji");
  game.gainSkill(attacker, "huogong");
  finishRound(game);
  finishRound(game);
  // 第 3 轮最后一席施火，第 4 轮首席结束才开始计时。
  armPhase(game, { activeIndex: attacker, turnPhase: "AwaitingJinnang" });
  placePlayer(game, attacker, capital.index);
  const fire = { type: "useSkill", skillId: "huogong" } as const;
  expect(game.submitCommand(fire)).toBeUndefined();
  expect(game.submitCommand({ ...fire, targets: [capital.index] })).toBeUndefined();
  finishTurnAndDraft(game);
  for (let i = 0; i < (marks === 2 ? 5 : 8); i++) finishTurnAndDraft(game);
  const city = () => findHolding(game.players[owner], capital.propertyId);
  expect(city()?.burning).toMatchObject({ marks, sourceSeat: attacker, progress: 2 });
  setDefense(game, owner, capital.propertyId, 1);
  const { applyBatch, checkReconnect } = connectSeats(game);
  const round = game.round;
  finishTurn(game);
  applyBatch();
  expect(city()).toMatchObject({
    defense: 1,
    burning: marks === 2 ? { marks: 1, progress: 0, sourceSeat: attacker } : null,
  });
  expect(game.players[owner].heldSkills).toContainEqual({
    skillId: "kongchengji",
    lastFiredRound: round,
  });
  expect(
    game.gameEvents.filter((e) => e.kind === "cashChanged" && e.reason === "capital-conquest-loss"),
  ).toBeEmpty();
  checkReconnect();
  if (marks === 1) return;

  expect(round).toBe(4);
  game.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
  finishTurnAndDraft(game);
  finishTurnAndDraft(game);
  expect(city()?.defense).toBe(1);
  finishTurnAndDraft(game);
  expect(city()).toMatchObject({ defense: 0, burning: null });
  expect(
    game.gameEvents.filter((e) => e.kind === "cashChanged" && e.reason === "capital-conquest-loss"),
  ).toHaveLength(1);
});

function announceOnslaught(game: GameEngine) {
  armPhase(game, { round: 7 });
  armFirstTrend(game, "猛攻时刻");
  setJinnangPiles(game, ["投石", "投石"], []);
}

it("先学草船借箭，空城计令投石实扣为零时不记榜、不发银、猛攻不得分，下一击仍可借箭", () => {
  const game = openZhongyuan(6);
  announceOnslaught(game);
  finishRound(game);
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const [attacker, owner] = game.players;
  const capital = game.board.at(owner.capitalIndex);
  setDefense(game, 1, capital.propertyId, 1);
  game.gainSkill(1, "caochuanjiejian");
  game.gainSkill(1, "kongchengji");
  giveJinnang(game, 0, ["投石", "投石"]);
  const { playAt, checkReconnect } = connectSeats(game);
  playAt("投石", capital.index);
  expect(findHolding(owner, capital.propertyId)).toMatchObject({ defense: 1, damageRanking: [] });
  expect(game.trendContest?.scores).toEqual([0, 0, 0, 0, 0, 0]);
  expect(attacker.cash).toBe(10_000);
  expect(owner.jinnangHand).toBeEmpty();
  expect(game.jinnangDiscard).toEqual(["投石"]);
  expect(reportedSkills(game)).toMatchObject([
    { seat: 1, skillId: "kongchengji", propertyId: capital.propertyId },
  ]);
  checkReconnect();
  playAt("投石", capital.index);
  expect(findHolding(owner, capital.propertyId)?.defense).toBe(0);
  expect(game.trendContest?.scores).toEqual([1, 0, 0, 0, 0, 0]);
  expect(attacker.cash).toBe(15_005);
  expect(owner.jinnangHand).toEqual(["投石"]);
  expect(game.jinnangDiscard).toEqual(["投石"]);
  checkReconnect();
});

function twoCities() {
  const game = openZhongyuan(6);
  const [attacker, owner] = game.players;
  const capital = game.board.at(owner.capitalIndex);
  const city = game.board.tiles.find(({ propertyId }) => game.findOwner(propertyId) === null)!;
  grantProperty(game, 1, city.propertyId, 1);
  setDefense(game, 1, city.propertyId, 3);
  setDefense(game, 1, capital.propertyId, 9);
  game.gainSkill(1, "kongchengji");
  placePlayer(game, 0, capital.index);
  giveJinnang(game, 0, ["投石", "冲车"]);
  return { game, capital, city, attacker, owner };
}

it("轮末投石全由盾承受只借箭，开赛后仅剩 1 盾时保城并借箭，猛攻只计 1 分且不发银", () => {
  const game = openZhongyuan(6);
  announceOnslaught(game);
  const owner = game.players[1];
  const capital = game.board.at(owner.capitalIndex);
  setDefense(game, 1, capital.propertyId, 1);
  game.gainSkill(1, "kongchengji");
  game.gainSkill(1, "caochuanjiejian");
  armPhase(game, { activeIndex: 1 });
  giveJinnang(game, 1, ["布防"]);
  connectSeats(game).playAt("布防", capital.index);
  const last = (game.roundAnchor + game.players.length - 1) % game.players.length;
  armPhase(game, { activeIndex: last, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, last, ["临阵磨枪", "临阵磨枪", "投石"]);
  const first = connectSeats(game);
  first.submit({ type: "useJinnang", cardId: "临阵磨枪" });
  first.submit({ type: "useJinnang", cardId: "临阵磨枪" });
  first.playAt("投石", capital.index);
  expect(findHolding(owner, capital.propertyId)?.shield?.[0].points).toBe(1);
  expect(owner.heldSkills[0].lastFiredRound).toBeNull();
  expect(owner.jinnangHand).toEqual(["投石"]);
  first.checkReconnect();

  // 换轮后借箭已恢复，城主尚未行动，上一轮的盾还在。
  finishTurnAndDraft(game);
  const attacker = game.activeIndex;
  const before = game.players[attacker].cash;
  giveJinnang(game, attacker, ["投石"]);
  armPhase(game, { turnPhase: "AwaitingJinnang" });
  const { playAt, checkReconnect } = connectSeats(game);
  playAt("投石", capital.index);
  expect(game.gameEvents.filter(({ kind }) => kind === "propertyDamaged")).toMatchObject([
    {
      shieldLoss: 1,
      defenseLoss: 0,
      shield: null,
      defense: 1,
      damageRanking: [
        { seat: last, damage: 5 },
        { seat: attacker, damage: 1 },
      ],
    },
  ]);
  expect(owner.heldSkills[0].lastFiredRound).toBe(8);
  expect(game.trendContest?.scores).toEqual(
    game.players.map((_, seat) => (seat === attacker ? 1 : 0)),
  );
  expect(owner.jinnangHand).toEqual(["投石", "投石"]);
  expect(game.jinnangDiscard).toEqual(["布防", "临阵磨枪", "临阵磨枪"]);
  expect(game.players[attacker].cash).toBe(before);
  checkReconnect();
});

it("八人中原多席攻城，额外回合不刷新，第 5 轮恢复借箭，第 7 轮才再次保城", () => {
  const game = openZhongyuan(8);
  const owner = game.players[1];
  const capital = game.board.at(owner.capitalIndex);
  game.gainSkill(1, "kongchengji");
  game.gainSkill(1, "caochuanjiejian");
  for (let i = 0; i < 3; i++) finishRound(game);
  function hit() {
    grantProperty(game, 1, capital.propertyId, 3);
    setDefense(game, 1, capital.propertyId, 3);
    armPhase(game, { turnPhase: "AwaitingJinnang" });
    giveJinnang(game, game.activeIndex, ["投石", "挟天子以令诸侯"]);
    connectSeats(game).playAt("投石", capital.index);
    return findHolding(owner, capital.propertyId);
  }
  const first = game.activeIndex;
  expect(hit()).toMatchObject({ level: 3, defense: 1 });
  expect(owner.jinnangHand).toEqual(["投石"]);
  finishTurnAndDraft(game);
  const next = game.activeIndex;
  expect(next).not.toBe(first);
  expect(hit()?.level).toBe(2);
  expect(owner.jinnangHand).toEqual(["投石"]);
  expect(game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯" })).toBeUndefined();
  finishTurnAndDraft(game);
  expect(game.activeIndex).toBe(next);
  for (const [round, cards] of [
    [4, 1],
    [5, 2],
    [6, 3],
  ]) {
    expect(game.round).toBe(round);
    expect(hit()?.level).toBe(2);
    expect(owner.jinnangHand).toHaveLength(cards);
    finishRound(game);
  }
  expect(hit()).toMatchObject({ level: 3, defense: 1 });
  expect(owner.jinnangHand).toEqual(["投石", "投石", "投石", "投石"]);
  expect(owner.heldSkills[0].lastFiredRound).toBe(7);
});

it("六人中原：识破冲车保留两项机会，反识破恢复第二张后只按实扣 2 防结算一次", () => {
  const game = openZhongyuan(6);
  const [attacker, owner] = game.players;
  const capital = game.board.at(owner.capitalIndex);
  placePlayer(game, 0, capital.index);
  setDefense(game, 1, capital.propertyId, 3);
  game.gainSkill(1, "caochuanjiejian");
  game.gainSkill(1, "kongchengji");
  giveJinnang(game, 0, ["冲车", "冲车", "识破诡计", "急行令"]);
  giveJinnang(game, 1, ["识破诡计", "识破诡计"]);
  const { playAt, submit, checkReconnect } = connectSeats(game);
  const counter = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;
  playAt("冲车", capital.index);
  submit({ ...counter, seat: 1 });
  submit({ type: "respondReaction", seat: 0, use: false });
  expect(findHolding(owner, capital.propertyId)).toMatchObject({ defense: 3, damageRanking: [] });
  expect(owner.heldSkills).toMatchObject([{ lastFiredRound: null }, { lastFiredRound: null }]);
  expect(owner.jinnangHand).toEqual(["识破诡计"]);
  checkReconnect();

  playAt("冲车", capital.index);
  submit({ ...counter, seat: 1 });
  submit({ ...counter, seat: 0 });
  expect(game.turnPhase).toBe("AwaitingJinnang");
  expect(findHolding(owner, capital.propertyId)).toMatchObject({
    defense: 1,
    damageRanking: [{ seat: 0, damage: 2 }],
  });
  expect(attacker.cash).toBe(10_010);
  expect(owner.jinnangHand).toEqual(["冲车"]);
  expect(game.jinnangDiscard).toEqual(["冲车", "识破诡计", "识破诡计", "识破诡计"]);
  expect(reportedSkills(game)).toMatchObject([
    { seat: 1, skillId: "kongchengji", propertyId: capital.propertyId },
    { seat: 1, skillId: "caochuanjiejian", borrowed: { cardId: "冲车", attackCardId: "冲车" } },
  ]);
  checkReconnect();
});

it("六人中原：投石保住非都城并借箭，随后冲车攻陷同一城主的都城且不再借箭", () => {
  const { game, capital, city, attacker, owner } = twoCities();
  game.gainSkill(1, "caochuanjiejian");
  const { playAt, checkReconnect } = connectSeats(game);

  playAt("投石", city.index);
  expect(findHolding(owner, city.propertyId)).toMatchObject({
    level: 1,
    defense: 1,
    damageRanking: [{ seat: 0, damage: 2 }],
  });
  expect(attacker.cash).toBe(10_010);
  expect(owner.heldSkills).toEqual([
    { skillId: "kongchengji", lastFiredRound: 1 },
    { skillId: "caochuanjiejian", lastFiredRound: 1 },
  ]);
  expect(owner.jinnangHand).toEqual(["投石"]);
  checkReconnect();

  playAt("冲车", capital.index);
  expect(findHolding(owner, capital.propertyId)?.defense).toBe(0);
  expect(owner.cash).toBe(5_000);
  expect(attacker.cash).toBe(15_055);
  expect(owner.jinnangHand).toEqual(["投石"]);
  expect(game.jinnangDiscard).toEqual(["冲车"]);
  checkReconnect();
});

it.each(["先冲车", "识破投石"])("六人中原：%s 时空城计保住都城，公开回执只报这一城", (order) => {
  const { game, capital, city, owner, attacker } = twoCities();
  if (order === "识破投石") giveJinnang(game, 1, ["识破诡计"]);
  const { playAt, submit, checkReconnect } = connectSeats(game);
  if (order === "识破投石") {
    playAt("投石", city.index);
    submit({ type: "respondReaction", seat: 1, use: true, cardId: "识破诡计" });
    expect(findHolding(owner, city.propertyId)?.defense).toBe(3);
  }
  playAt("冲车", capital.index);
  expect(findHolding(owner, capital.propertyId)).toMatchObject({
    defense: 1,
    damageRanking: [{ seat: 0, damage: 8 }],
  });
  expect(owner.cash).toBe(10_000);
  expect(attacker.cash).toBe(10_040);
  if (order === "先冲车") {
    playAt("投石", city.index);
    expect(game.findOwner(city.propertyId)).toBe(attacker);
  }
  expect(reportedSkills(game)).toMatchObject([
    { seat: 1, skillId: "kongchengji", propertyId: capital.propertyId },
  ]);
  checkReconnect();
});
