import { expect, it } from "bun:test";
import { botAct } from "@dafung/core/engine/bot";
import {
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setCash,
  setDefense,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { makeBotGame } from "./guanzhong-opening";
import { seatEventBatch } from "./wiring/seat-summary";

function attackOpportunity(seat: number) {
  const game = makeBotGame();
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: seat });
  game.gainSkill(seat, "zhiheng");
  placePlayer(game, seat, 1);
  const city = game.board.at(13).propertyId;
  grantProperty(game, 1 - seat, city, 1);
  setDefense(game, 1 - seat, city, 4);
  return { game, city };
}

it("投石单打无法追平，配磨枪就能反超，电脑保留制衡和反应锦囊", () => {
  const { game } = attackOpportunity(1);
  setCash(game, 0, 30000);
  setCash(game, 1, 29984);
  giveJinnang(game, 1, ["投石", "临阵磨枪", "识破诡计"]);
  setJinnangPiles(game, ["急行令"], []);

  botAct(game);

  expect(game.activePlayer.heldSkills[0].lastFiredRound).toBeNull();
  expect(game.activePlayer.cash).toBeGreaterThan(game.players[0].cash);
  expect(game.activePlayer.jinnangHand).toEqual(["识破诡计"]);
});

it("单张磨枪仍会让对手领先，制衡保留投石，连用两张磨枪后攻陷反超", () => {
  const { game, city } = attackOpportunity(1);
  game.gainSkill(0, "chubianbujing");
  setDefense(game, 0, city, 5);
  setCash(game, 0, 29991);
  setCash(game, 1, 29979);
  giveJinnang(game, 1, ["投石", "临阵磨枪", "临阵磨枪"]);
  setJinnangPiles(game, ["急行令"], []);

  botAct(game);

  expect(game.jinnangDiscard).toEqual(["临阵磨枪", "临阵磨枪", "投石"]);
  expect(game.players.map(({ cash }) => cash)).toEqual([30001, 30229]);
  expect(game.activePlayer.heldSkills[0].lastFiredRound).toBeNull();
});

it("托管作罢单打投石后，制衡换牌会重算先前放弃的这张牌", () => {
  const { game, city } = attackOpportunity(0);
  setCash(game, 1, 30000);
  setCash(game, 0, 29984);
  giveJinnang(game, 0, ["投石", "临阵磨枪", "冲车"]);
  setJinnangPiles(game, ["急行令"], []);
  game.submitCommand({ type: "useJinnang", cardId: "投石", handIndex: 0 });

  botAct(game);

  expect(game.findOwner(city)).toBe(game.activePlayer);
  expect(game.marchBonus).toBe(1);
  expect(game.turnPhase).toBe("Roll");
});

it("托管从制衡选牌接手，换走只能援敌的增援，留住磨枪与投石的攻陷机会", () => {
  const { game, city } = attackOpportunity(0);
  giveJinnang(game, 0, ["投石", "增援", "临阵磨枪", "半路杀出"]);
  setJinnangPiles(game, ["急行令"], []);
  game.submitCommand({ type: "useSkill", skillId: "zhiheng" });

  botAct(game);

  expect(game.pendingSkill).toBeNull();
  expect(game.findOwner(city)).toBe(game.activePlayer);
  expect(game.activePlayer.jinnangHand).toEqual(["半路杀出"]);
  expect(game.marchBonus).toBe(1);
  expect(game.turnPhase).toBe("Roll");
});

it("电脑制衡换走两张射程外的冲车，保留识破和投石，用新摸的磨枪攻陷敌城", () => {
  const { game, city } = attackOpportunity(1);
  giveJinnang(game, 1, ["冲车", "识破诡计", "投石", "冲车"]);
  setJinnangPiles(game, ["略胜一筹", "临阵磨枪"], []);

  botAct(game);

  expect(game.findOwner(city)).toBe(game.activePlayer);
  expect(game.activePlayer.jinnangHand).toEqual(["识破诡计", "略胜一筹"]);
  expect(game.turnPhase).toBe("Roll");
  const peer = seatEventBatch(game, 0).events;
  expect(peer.find((e) => e.kind === "skillActivated")).toMatchObject({
    discardedCardIds: ["冲车", "冲车"],
  });
  expect(peer.find((e) => e.kind === "jinnangDrawn")).toMatchObject({ count: 2 });
  expect(JSON.stringify(peer)).not.toMatch(/handIndices|识破诡计|略胜一筹/);
});
