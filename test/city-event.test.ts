import { describe, expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { botAct } from "@dafung/core/engine/bot";
import { CITY_TIERS } from "@dafung/core/engine/economy";
import { createDice } from "@dafung/core/engine/dice";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
} from "@dafung/core/engine/planter";
import { TREASURES } from "@dafung/core/engine/treasures";
import guanzhongData from "../packages/core/maps/guanzhong.json";

import { unownedRoute } from "./city-route";

const map = loadMap(guanzhongData);
const wolong = map.board.tiles.find((tile) => tile.propertyId === "prop-wolong")!;

function startGame(): GameEngine {
  const e = new GameEngine(map.board, map.catalog, createDice(1), {
    seats: [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  e.beginCapitalSelection();
  while (e.phase === "Setup") {
    const choice = e.offeredCapitals.find((index) => index !== wolong.index)!;
    expect(e.pickCapital(e.currentSetupPlayerIndex, choice).ok).toBe(true);
  }
  if (e.turnPhase === "AwaitingJinnang") e.submitCommand({ type: "useJinnang", cardId: null });
  return e;
}

function march(e: GameEngine, from: number, steps: number): void {
  placePlayer(e, e.activeIndex, e.board.at(from).index);
  pinDice(e, "march", [steps]);
  e.submitCommand({ type: "rollAndMove" });
}

describe("关中图城池落格", () => {
  it("托管玩家到达自己的卧龙岗时不摸牌，仍可免费升级", () => {
    const e = startGame();
    const mover = e.activePlayer;
    const { cash, jinnangHandCount } = mover;
    grantProperty(e, e.activeIndex, wolong.propertyId, 1);

    march(e, wolong.index - 1, 1);
    expect(e.pendingLand).toEqual({ kind: "OwnProperty", propertyId: wolong.propertyId });
    botAct(e);

    expect(mover).toMatchObject({ cash, jinnangHandCount });
    expect(mover.properties).toContainEqual(
      expect.objectContaining({ propertyId: wolong.propertyId, level: 2, defense: 30 }),
    );
    expect(e.activePlayer).not.toBe(mover);
  });

  it("他人到达卧龙岗时，城主可公道买卖，原城升级并交割银两和珍宝", () => {
    const e = startGame();
    const mover = e.activePlayer;
    const ownerSeat = 1 - e.activeIndex;
    const owner = e.players[ownerSeat];
    const visitorCash = mover.cash;
    const ownerCash = owner.cash;
    const hat = TREASURES.find(({ id }) => id === "hat")!;
    grantProperty(e, ownerSeat, wolong.propertyId, 1);
    giveTreasure(e, ownerSeat, [hat]);

    march(e, wolong.index - 1, 1);
    expect(e.turnPhase).toBe("AwaitingTreasureOwner");
    expect(e.decisionOwner).toBe(ownerSeat);
    e.submitCommand({ type: "resolveTreasureOwner", action: { type: "fair", treasureId: hat.id } });

    expect(mover).toMatchObject({ cash: visitorCash - 100, treasures: [hat] });
    expect(owner).toMatchObject({ cash: ownerCash + 100, treasures: [] });
    expect(owner.properties).toContainEqual(
      expect.objectContaining({ propertyId: wolong.propertyId, level: 2 }),
    );
    expect(e.activePlayer).toBe(owner);
  });

  it.each([
    { situation: "开局", city: "卧龙岗", level: 2, treasure: "hat", price: 100 },
    { situation: "访客即将达标", city: "卧龙岗", level: 3, treasure: "hat", price: 300 },
    { situation: "访客即将达标", city: "卧龙岗", level: 2, treasure: "edict", price: 950 },
    { situation: "百业兴旺", city: "都城", level: 3, treasure: "hat", price: 100 },
  ])(
    "$situation，电脑城主在 $level 级 $city 出售 $treasure 收 $price 两",
    ({ situation, city, level, treasure, price }) => {
      const e = startGame();
      const ownerSeat = 1 - e.activeIndex;
      const tile = city === "都城" ? e.board.at(e.players[ownerSeat].capitalIndex) : wolong;
      grantProperty(e, ownerSeat, tile.propertyId, level);
      giveTreasure(e, ownerSeat, [TREASURES.find(({ id }) => id === treasure)!]);
      if (situation === "访客即将达标") setCash(e, e.activeIndex, e.targetNetWorth - 100);
      if (situation === "百业兴旺") {
        armPhase(e, { round: 8 });
        armFirstTrend(e, "百业兴旺");
      }

      const sellerCash = e.players[ownerSeat].cash;
      march(e, tile.index - 1, 1);
      botAct(e);

      expect(e.gameEvents.find((event) => event.kind === "treasureTraded")).toMatchObject({
        sellerSeat: ownerSeat,
        treasureId: treasure,
        price,
      });
      expect(e.players[ownerSeat].cash).toBe(sellerCash + price);
    },
  );

  it.each([1, 2])("距己都一格掷 %i 步均在该城补给一次并换席", (steps) => {
    const e = startGame();
    const mover = e.activePlayer;
    const capital = mover.capitalIndex;
    const { cash, jinnangHandCount } = mover;

    march(e, capital - 1, steps);

    expect(mover).toMatchObject({
      position: capital,
      cash: cash + 1000,
      jinnangHandCount,
    });
    expect(e.activePlayer).not.toBe(mover);
  });

  it("拦停止步后在实际落点结算，城主无珍宝时结束回合", () => {
    const e = startGame();
    const mover = e.activePlayer;
    const ownerSeat = 1 - e.activeIndex;
    grantProperty(e, ownerSeat, wolong.propertyId, 1);
    giveJinnang(e, ownerSeat, ["半路杀出"]);
    march(e, wolong.index - 1, 2);
    expect(e.turnPhase).toBe("AwaitingReaction");

    pinDice(e, "duel", [6, 1]);
    e.submitCommand({
      type: "respondReaction",
      seat: ownerSeat,
      use: true,
      cardId: "半路杀出",
      handIndex: 0,
      targetTileIndex: wolong.index,
    });
    expect(mover.position).toBe(wolong.index);
    expect(e.activeIndex).toBe(ownerSeat);
  });

  it.each([...CITY_TIERS])("到达无主%s城可购地，不触发探宝", (tier) => {
    const e = startGame();
    const [city] = unownedRoute(e, 1, ([tile]) => e.catalog.get(tile.propertyId)!.tier === tier);
    const propertyId = city.propertyId;
    const { cash } = e.activePlayer;

    march(e, city.index - 1, 1);

    expect(e.pendingLand).toEqual({ kind: "PropertyAvailable", propertyId });
    expect(e.activePlayer.cash).toBe(cash);
    expect(e.gameEvents.some(({ kind }) => kind === "treasureExplored")).toBe(false);
  });
});

describe("地图格型", () => {
  it.each(["treasure", "market"])("拒绝城池配置 event %s", (event) => {
    const tiles = [{ ...guanzhongData.tiles[0], event }];
    expect(() => loadMap({ ...guanzhongData, tiles })).toThrow(/event/);
  });

  it("拒绝城池以外的格型", () => {
    const tiles = [{ ...guanzhongData.tiles[0], type: "Nonexistent" }];
    expect(() => loadMap({ ...guanzhongData, tiles })).toThrow(/type/);
  });
});
