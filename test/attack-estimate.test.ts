import { expect, it } from "bun:test";
import { estimateAttack } from "@dafung/core/engine/attack-estimate";
import { botAct } from "@dafung/core/engine/bot";
import { applyCityDamage } from "@dafung/core/engine/defense";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setBot,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import { finishSetupWithoutJinnang, makeFactionGame } from "./guanzhong-opening";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

function siege(cardId: string) {
  const { effect } = jinnangCardOf(cardId);
  if (effect.kind !== "cityDamage" && effect.kind !== "fireWall")
    throw new Error(`${cardId} 不能攻城`);
  return effect;
}

/** 关中四人局第 102 回合。冲车射程内仅有蜀都，吴累计 118 点，魏累计 2 点。 */
function capitalAtRisk() {
  const e = makeFactionGame(["魏", "蜀", "吴", "汉"], { targetNetWorth: 15000 });
  finishSetupWithoutJinnang(e);
  const owner = e.players[1];
  const { propertyId, index } = e.board.at(owner.capitalIndex);
  for (const damage of [39, 39, 39, 1]) {
    setDefense(e, 1, propertyId, 40);
    applyCityDamage(e, owner, propertyId, damage, e.players[2]);
  }
  setDefense(e, 1, propertyId, 3);
  applyCityDamage(e, owner, propertyId, 2, e.players[0]);
  setCash(e, 0, 13414);
  setCash(e, 1, 9907);
  setCash(e, 2, 11609);
  placePlayer(e, 0, e.board.at(index + 3).index);
  giveJinnang(e, 0, ["冲车"]);
  armPhase(e, { activeIndex: 0, turnNumber: 102, turnPhase: "AwaitingJinnang" });
  return e;
}

it.each([13414, 16311])("本席有 %i 两，冲车只会让另一席达标且反超或追平，托管保留冲车", (cash) => {
  const e = capitalAtRisk();
  setCash(e, 0, cash);
  botAct(e);
  expect(e.activePlayer.jinnangHand).toEqual(["冲车"]);
  expect(e.turnPhase).toBe("Roll");
});

it.each([true, false])(
  "电脑和托管共用出牌决策（isBot=%s），能直接达标则先冲车并留下投石",
  (bot) => {
    const e = makeFactionGame(["魏", "蜀"], { targetNetWorth: 15000 });
    setBot(e, 0, bot);
    armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    const { propertyId } = e.board.at(1);
    grantProperty(e, 1, propertyId, 1);
    setDefense(e, 1, propertyId, 9);
    setCash(e, 0, 14900);
    giveJinnang(e, 0, ["投石", "冲车"]);
    botAct(e);
    expect(e.activePlayer.jinnangHand).toEqual(["投石"]);
    expect(e.findOwner(propertyId)).toBe(e.activePlayer);
  },
);

it("火攻在同等收益下先攻领跑者的城，火烧连营避开会让己城失守的火源", () => {
  const e = makeFactionGame(["魏", "蜀", "吴"]);
  armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(e, 0, 2);
  setCash(e, 2, 14000);
  grantProperty(e, 1, e.board.at(2).propertyId, 2);
  grantProperty(e, 0, e.board.at(3).propertyId, 1);
  setDefense(e, 0, e.board.at(3).propertyId, 1);
  grantProperty(e, 2, e.board.at(4).propertyId, 2);
  e.gainSkill(0, "huogong");
  giveJinnang(e, 0, ["火烧连营"]);
  botAct(e);
  expect(e.players[0].properties).toMatchObject([{ defense: 1 }]);
  expect(e.players[1].properties).toMatchObject([{ defense: 30 }]);
  expect(e.players[2].properties).toMatchObject([{ defense: 17 }]);
});

it("会稽最后一击累计 15 点，18 点的接城者领开疆拓土达标，电脑不投石", () => {
  const e = makeFactionGame(["魏", "蜀", "吴"], { targetNetWorth: 15000 });
  const { propertyId, index } = e.board.at(16);
  grantProperty(e, 2, propertyId, 1);
  applyCityDamage(e, e.players[2], propertyId, 18, e.players[1]);
  applyCityDamage(e, e.players[2], propertyId, 12, e.players[0]);
  setDefense(e, 2, propertyId, 3);
  setCash(e, 1, 14400);
  armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang", round: 8 });
  armFirstTrend(e, "开疆拓土");
  giveJinnang(e, 0, ["投石"]);
  const estimate = estimateAttack(e, siege("投石"), index);
  expect(estimate.cities[0].outcome).toMatchObject({ kind: "lost", toSeat: 1 });
  expect(estimate.cashAfter[1]).toBe(15025);
  botAct(e);
  expect(e.activePlayer.jinnangHand).toEqual(["投石"]);
});

it("关中都城末击按 118 与 3 分池，公开座位预估与逐席实收相同", () => {
  const e = capitalAtRisk();
  const tileIndex = e.players[1].capitalIndex;
  const before = e.snapshot();
  const { snapshot } = seatReplicaForTest(e, 0);
  const estimate = estimateAttack(
    { ...snapshot, board: e.board, catalog: e.catalog },
    siege("冲车"),
    tileIndex,
  );
  expect(estimateAttack(e, siege("冲车"), tileIndex)).toEqual(estimate);
  expect(e.snapshot()).toEqual(before);
  expect(estimate.cities).toMatchObject([
    {
      impact: "capitalBreached",
      defenseLoss: 1,
      capitalCashLoss: { amount: 4953 },
      damageRanking: [
        { seat: 2, damage: 118 },
        { seat: 0, damage: 3 },
      ],
      rewards: [
        { seat: 0, reason: "city-damage", amount: 5 },
        { seat: 0, reason: "city-conquest-pool", amount: 123 },
        { seat: 2, reason: "city-conquest-pool", amount: 4830 },
      ],
    },
  ]);
  expect(estimate.reached).toEqual([2]);
  expect(e.submitCommand({ type: "useJinnang", cardId: "冲车" })).toBeUndefined();
  expect(
    e.submitCommand({ type: "useJinnang", cardId: "冲车", targets: [tileIndex] }),
  ).toBeUndefined();
  expect(e.players.map((p) => p.cash)).toEqual(estimate.cashAfter);
  expect(e.winner).toBeNull();
});

it("连营攻破两座都城，渔翁得利预估按各持有人已领过的对手扣除，归座后仍与实收一致", () => {
  const game = capitalAtRisk();
  const source = game.players[3].capitalIndex;
  setDefense(game, 3, game.board.at(source).propertyId, 1);
  placePlayer(game, 0, source);
  giveJinnang(game, 0, ["火烧连营"]);
  armPhase(game, { activeIndex: 1 });
  giveJinnang(game, 1, ["横征暴敛"]);
  game.gainSkill(0, "yuli");
  const viewer = seatReplicaForTest(game, 2);
  expect(game.submitCommand({ type: "useJinnang", cardId: "横征暴敛" })).toBeUndefined();
  applySeatEventsForTest(viewer, game, 2);
  // 魏已领过汉的渔翁得利，吴此时才学会。本击魏应领一笔、吴两笔。
  game.gainSkill(2, "yuli");
  armPhase(game, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const before = game.snapshot();
  const estimate = estimateAttack(game, siege("火烧连营"), source);
  const rejoined = seatReplicaForTest(game, 2);
  expect(rejoined.snapshot.players[0]).toEqual(viewer.snapshot.players[0]);
  expect(
    estimateAttack(
      { ...rejoined.snapshot, board: game.board, catalog: game.catalog },
      siege("火烧连营"),
      source,
    ),
  ).toEqual(estimate);
  expect(game.snapshot()).toEqual(before);
  const card = { type: "useJinnang", cardId: "火烧连营" } as const;
  expect(game.submitCommand(card)).toBeUndefined();
  expect(game.submitCommand({ ...card, targets: [source] })).toBeUndefined();
  const paid = game.gameEvents.flatMap((event) =>
    event.kind === "cashChanged" && event.reason === "skill" ? [[event.seat, event.delta]] : [],
  );
  expect(paid).toEqual([
    [2, 15],
    [0, 15],
    [2, 15],
  ]);
  expect(estimate.cashAfter).toEqual(game.players.map((p) => p.cash));
});

it("连营依次扣盾、空城计保首城、次城由他席接手，所得计入末城都城的分池", () => {
  const e = capitalAtRisk();
  const source = e.players[3].capitalIndex;
  const first = e.board.at(source).propertyId;
  const second = e.board.at(source + 1).propertyId;
  armPhase(e, { activeIndex: 3, round: 8 });
  armFirstTrend(e, "东风已至");
  giveJinnang(e, 3, ["布防"]);
  e.resolveJinnang("布防");
  e.resolveJinnang("布防", [source]);
  applyCityDamage(e, e.players[3], first, 5, e.players[2]);
  setDefense(e, 3, first, 3);
  grantProperty(e, 3, second, 1);
  applyCityDamage(e, e.players[3], second, 5, e.players[1]);
  setDefense(e, 3, second, 1);
  e.gainSkill(3, "kongchengji");
  e.gainSkill(3, "yuli");
  e.gainSkill(1, "chubianbujing");
  armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  placePlayer(e, 0, source);
  giveJinnang(e, 0, ["火烧连营"]);
  const before = e.snapshot();
  const estimate = estimateAttack(e, siege("火烧连营"), source);
  expect(e.snapshot()).toEqual(before);
  expect(estimate.cities).toMatchObject([
    {
      shieldLoss: 1,
      defenseLoss: 2,
      protected: true,
      damageRanking: [
        { seat: 2, damage: 5 },
        { seat: 0, damage: 3 },
      ],
    },
    {
      protected: false,
      outcome: { kind: "lost", toSeat: 1 },
      rewards: [
        { amount: 5 },
        { seat: 0, amount: 115 },
        { seat: 0, amount: 38 },
        { seat: 1, amount: 192 },
      ],
    },
    // 蜀先得处变不惊的 15 两和接城分池的 192 两，失守时扣 5057 两。
    { capitalCashLoss: { amount: 5057 } },
  ]);
  e.resolveJinnang("火烧连营");
  e.resolveJinnang("火烧连营", [source]);
  expect(e.findOwner(second)).toBe(e.players[1]);
  expect(e.players.map((p) => p.cash)).toEqual(estimate.cashAfter);
});

it.each([
  { rival: 9900, expected: [15028, 4954, 14730] },
  { rival: 10180, expected: [15028, 4954, 15010] },
  { rival: 11609, expected: [14945, 9907, 11609] },
])(
  "吴有 $rival 两，电脑只在末击后魏有望夺魁时打都城，否则改打能降级的城",
  ({ rival, expected }) => {
    const e = capitalAtRisk();
    setBot(e, 0, true);
    setCash(e, 0, 14900);
    setCash(e, 2, rival);
    const other = e.board.at(e.activePlayer.position).propertyId;
    grantProperty(e, 1, other, 2);
    setDefense(e, 1, other, 1);
    botAct(e);
    expect(e.players.slice(0, 3).map((p) => p.cash)).toEqual([...expected]);
    expect(e.winner).toBeNull();
  },
);
