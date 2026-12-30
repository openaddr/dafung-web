import { expect, it } from "bun:test";
import type { GameCommand, GameEngine } from "@dafung/core/engine/authority";
import { JINNANG_DECK_LIST } from "@dafung/core/engine/jinnang";
import {
  armPhase,
  armStratagem,
  giveJinnang,
  placePlayer,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { findHolding } from "@dafung/core/engine/player";
import { autoSetup, createEngine, loadBuiltinMapById } from "../scripts/engine-helpers";
import { grantIncomeCity } from "./city-route";
import { remainingJinnang } from "./jinnang-hand";
import { finishRound, finishTurnAndDraft } from "./turn-end";

const skillId = "caochuanjiejian";

function openGame(count: 6 | 8 = 6) {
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
    loadBuiltinMapById(count === 6 ? "guanzhong" : "zhongyuan"),
  );
  autoSetup(game);
  game.players.forEach((_, seat) => giveJinnang(game, seat, []));
  game.gainSkill(1, skillId);
  const owner = game.players[1];
  const capital = game.board.at(owner.capitalIndex);
  placePlayer(game, 0, capital.index);
  return { game, owner, capital };
}

function submit(game: GameEngine, command: GameCommand) {
  expect(game.submitCommand(command)).toBeUndefined();
}

function play(game: GameEngine, cardId: string, target: number, asCardId?: string) {
  const handIndex = game.activePlayer.jinnangHand.indexOf(cardId);
  const card = { type: "useJinnang", cardId, handIndex, asCardId } as const;
  submit(game, card);
  submit(game, { ...card, targets: [target] });
}

function deal(game: GameEngine, activeIndex: number, cards: string[]) {
  armPhase(game, { activeIndex, turnPhase: "AwaitingJinnang" });
  giveJinnang(game, activeIndex, cards);
}

const counter = { type: "respondReaction", use: true, cardId: "识破诡计" } as const;

it("净化当冲车不补牌，识破首张后借来第二张，城主用它灭火并洗回弃牌摸一张", () => {
  const { game, owner, capital } = openGame();
  const city = findHolding(owner, capital.propertyId)!;
  armPhase(game, { round: 13 });
  armStratagem(game, "冲车");
  placePlayer(game, 5, capital.index);
  deal(game, 5, ["净化"]);
  giveJinnang(game, 0, ["净化", "冲车", "火烧连营"]);
  giveJinnang(game, 1, ["识破诡计"]);
  setJinnangPiles(game, ["急行令", "布防", "增援", "修缮"], []);

  play(game, "净化", capital.index, "冲车");
  submit(game, { ...counter, seat: 1 });
  expect(city.defense).toBe(40);
  expect(owner.heldSkills[0].lastFiredRound).toBeNull();
  expect(owner.jinnangHand).toBeEmpty();
  expect(game.players[5].jinnangHand).toBeEmpty();
  expect(game.jinnangDiscard).toEqual(["净化", "识破诡计"]);
  expect(game.trend?.stratagem?.usedSeats).toEqual([5]);
  expect(game.attackJinnangPlayed).toBe(1);

  finishTurnAndDraft(game);
  play(game, "净化", capital.index, "冲车");
  expect(city.defense).toBe(31);
  expect(game.gameEvents.some(({ kind }) => kind === "jinnangDrawn")).toBe(false);
  expect(owner.jinnangHand).toEqual(["净化"]);
  expect(game.trend?.stratagem?.usedSeats).toEqual([5, 0]);
  play(game, "冲车", capital.index);
  expect(city.defense).toBe(22);
  expect(owner.jinnangHand).toEqual(["净化"]);
  play(game, "火烧连营", capital.index);
  expect(city.burning).not.toBeNull();

  finishTurnAndDraft(game);
  play(game, "净化", capital.index);
  expect(city.burning).toBeNull();
  expect(game.attackJinnangPlayed).toBe(0);
  expect(game.jinnangDiscard).toBeEmpty();
  expect(owner.jinnangHand).toHaveLength(3);
  // 借来原牌和净化补牌各算一次，起手和换入分列。
  expect(game.matchStatistics.seats[1].cards).toMatchObject({
    starting: 2,
    drawn: 2,
    bonus: 2,
    exchanged: 0,
    played: 2,
  });
  expect([...game.jinnangDeck, owner.jinnangHand.at(-1)].sort()).toEqual(
    ["净化", "识破诡计", "冲车", "火烧连营", "净化"].sort(),
  );
});

it.each([
  ["投石", ["冲车"], ["布防"], 13],
  ["火烧连营", [], ["布防", "冲车"], null],
] as const)("冲车当%s只扣护盾，按实际攻法判定借箭", (attack, hand, discard, lastFiredRound) => {
  const { game, owner, capital } = openGame();
  armPhase(game, { round: 13 });
  armStratagem(game, attack);
  deal(game, 1, ["布防"]);
  play(game, "布防", capital.index);
  deal(game, 0, ["冲车"]);
  play(game, "冲车", capital.index, attack);
  expect(findHolding(owner, capital.propertyId)).toMatchObject({
    defense: 40,
    shield: [{ points: 3 }],
  });
  expect(owner.jinnangHand).toEqual([...hand]);
  expect(owner.heldSkills[0].lastFiredRound).toBe(lastFiredRound);
  expect(game.jinnangDiscard).toEqual([...discard]);
});

it("识破链中途恢复，反识破使投石生效，只移走本次原牌，保留早先同名牌和后来两张识破", () => {
  const { game, capital } = openGame();
  deal(game, 0, ["投石", "识破诡计", "冲车"]);
  giveJinnang(game, 1, ["识破诡计"]);
  const discard = ["投石", "急行令"];
  setJinnangPiles(game, remainingJinnang(game, discard), discard);
  play(game, "投石", capital.index);
  submit(game, { ...counter, seat: 1 });
  game.restoreFromSnapshot(JSON.parse(JSON.stringify(game.snapshot())));
  submit(game, { ...counter, seat: 0 });
  const owner = game.players[1];
  expect(owner.jinnangHand).toEqual(["投石"]);
  expect(game.jinnangDiscard).toEqual(["投石", "急行令", "识破诡计", "识破诡计"]);
  play(game, "冲车", capital.index);
  expect(findHolding(owner, capital.propertyId)?.defense).toBe(28);
  expect(owner.jinnangHand).toEqual(["投石"]);
  armPhase(game, { activeIndex: 1, turnPhase: "AwaitingJinnang" });
  play(game, "投石", game.players[0].capitalIndex);
  expect(owner.jinnangHand).toBeEmpty();
  const hands = game.players.flatMap((p) => p.jinnangHand);
  expect([...game.jinnangDeck, ...game.jinnangDiscard, ...hands].sort()).toEqual(
    [...JINNANG_DECK_LIST].sort(),
  );
});

it("六人关中，投石仅扣 3 盾也借箭，随后冲车扣完 3 盾再扣 6 防不再收牌", () => {
  const { game, owner, capital } = openGame();
  deal(game, 1, ["布防"]);
  play(game, "布防", capital.index);
  const city = findHolding(owner, capital.propertyId)!;
  expect(city.shield?.[0].points).toBe(6);
  deal(game, 0, ["投石", "冲车"]);
  play(game, "投石", capital.index);
  expect(city).toMatchObject({ defense: 40, shield: [{ points: 3 }] });
  expect(owner.jinnangHand).toEqual(["投石"]);
  expect(game.jinnangDiscard).toEqual(["布防"]);
  play(game, "冲车", capital.index);
  expect(city.shield).toBeUndefined();
  expect(city.defense).toBe(34);
  expect(owner.jinnangHand).toEqual(["投石"]);
  expect(game.jinnangDiscard).toEqual(["布防", "冲车"]);
});

it("识破首张投石，把机会留给同时扣盾和扣防的冲车，另一座己城受击不再借箭", () => {
  const { game, owner, capital } = openGame();
  const city = grantIncomeCity(game, 1, "县");
  deal(game, 1, ["布防", "识破诡计"]);
  play(game, "布防", capital.index);
  deal(game, 0, ["投石", "冲车", "投石"]);
  play(game, "投石", capital.index);
  submit(game, { ...counter, seat: 1 });
  expect(owner.heldSkills[0].lastFiredRound).toBeNull();
  play(game, "冲车", capital.index);
  expect(findHolding(owner, capital.propertyId)?.defense).toBe(37);
  play(game, "投石", city.index);
  expect(owner.jinnangHand).toEqual(["冲车"]);
  expect(game.jinnangDiscard).toEqual(["布防", "投石", "识破诡计", "投石"]);
});

it("火攻者凭累计伤害接城，冲车打出最后一击，原城主收牌，接管者仍可借箭", () => {
  const { game, owner } = openGame();
  const [last, , successor] = game.players;
  const city = grantIncomeCity(game, 1, "县");
  setDefense(game, 1, city.propertyId, 16);
  game.gainSkill(2, skillId);
  game.gainSkill(2, "huogong");
  placePlayer(game, 2, city.index);
  armPhase(game, { activeIndex: 2, turnPhase: "AwaitingJinnang" });
  const fire = { type: "useSkill", skillId: "huogong" } as const;
  submit(game, fire);
  submit(game, { ...fire, targets: [city.index] });
  expect(findHolding(owner, city.propertyId)?.defense).toBe(6);
  const before = [last.cash, successor.cash];
  deal(game, 0, ["冲车", "投石"]);
  placePlayer(game, 0, city.index);
  play(game, "冲车", city.index);
  expect(game.findOwner(city.propertyId)).toBe(successor);
  expect(game.gameEvents.find((event) => event.kind === "propertyDamaged")).toMatchObject({
    damageRanking: [
      { seat: 2, damage: 10 },
      { seat: 0, damage: 6 },
    ],
  });
  // 县城攻陷奖励 75，150 两奖池按 6:10 分为 56、94，最后一击另得 30。
  expect([last.cash - before[0], successor.cash - before[1]]).toEqual([161, 94]);
  expect(owner.jinnangHand).toEqual(["冲车"]);
  expect(successor.heldSkills[0].lastFiredRound).toBeNull();
  play(game, "投石", city.index);
  expect(successor.jinnangHand).toEqual(["投石"]);
});

it("八人中原，多席攻打同一都城，额外回合也不能再借，换轮恢复", () => {
  const { game, owner, capital } = openGame(8);
  const first = game.roundAnchor;
  deal(game, first, ["投石"]);
  play(game, "投石", capital.index);
  expect(owner.jinnangHand).toEqual(["投石"]);
  finishTurnAndDraft(game);
  const next = game.activeIndex;
  placePlayer(game, next, capital.index);
  deal(game, next, ["冲车", "挟天子以令诸侯"]);
  play(game, "冲车", capital.index);
  submit(game, { type: "useJinnang", cardId: "挟天子以令诸侯" });
  finishTurnAndDraft(game);
  expect(game.activeIndex).toBe(next);
  deal(game, next, ["投石"]);
  play(game, "投石", capital.index);
  expect(findHolding(owner, capital.propertyId)?.defense).toBe(25);
  expect(owner.jinnangHand).toEqual(["投石"]);
  finishRound(game);
  expect(game.round).toBe(2);
  deal(game, next, ["冲车"]);
  play(game, "冲车", capital.index);
  expect(owner.jinnangHand).toEqual(["投石", "冲车"]);
});
