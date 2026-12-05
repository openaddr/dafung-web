import { describe, expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { botAct } from "@dafung/core/engine/bot";
import { createDice } from "@dafung/core/engine/dice";
import {
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setStamina,
} from "@dafung/core/engine/planter";
import { TREASURES } from "@dafung/core/engine/treasures";
import guanzhongData from "../packages/core/maps/guanzhong.json";

const map = loadMap(guanzhongData);
const wolong = map.board.tiles.find((tile) => tile.propertyId === "prop-wolong")!;

function startGame(seed = 1): GameEngine {
  const e = new GameEngine(map.board, map.catalog, createDice(seed), {
    seats: [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  });
  e.beginCapitalSelection();
  while (e.phase === "Setup") e.pickCapital(e.currentSetupPlayerIndex, e.offeredCapitals[0]);
  if (e.turnPhase === "AwaitingJinnang") e.submitCommand({ type: "useJinnang", cardId: null });
  return e;
}

function march(e: GameEngine, from: number, steps: number): void {
  placePlayer(e, e.activeIndex, from);
  pinDice(e, "march", [steps]);
  e.submitCommand({ type: "rollAndMove" });
}

describe("关中图城池落格", () => {
  it("托管诸侯到达自己的卧龙岗时摸牌并免费升级", () => {
    const e = startGame();
    const mover = e.activePlayer;
    const { cash, jinnangHandCount } = mover;
    grantProperty(e, e.activeIndex, wolong.propertyId, 1);

    march(e, wolong.index - 1, 1);
    expect(e.pendingLand).toEqual({ kind: "OwnProperty", propertyId: wolong.propertyId });
    botAct(e);

    expect(mover).toMatchObject({ cash, jinnangHandCount: jinnangHandCount + 1 });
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

  it.each([1, 2])("卧龙岗为自己都城，距一格掷 %i 步均在该城补给一次并换席", (steps) => {
    const e = startGame(2); // 首位选都候选的首项为卧龙岗。
    const mover = e.activePlayer;
    expect(mover.capitalIndex).toBe(wolong.index);
    const { cash, jinnangHandCount } = mover;
    setStamina(e, e.activeIndex, 40);

    march(e, wolong.index - 1, steps);

    expect(mover).toMatchObject({
      position: wolong.index,
      cash: cash + 1000,
      stamina: 70,
      jinnangHandCount: jinnangHandCount + 1,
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
    e.submitCommand({ type: "respondReaction", seat: ownerSeat, use: true, cardId: "半路杀出" });
    expect(mover.position).toBe(wolong.index);
    expect(e.activeIndex).toBe(ownerSeat);
  });

  it("珍宝城先拼点探宝，随后开放购城", () => {
    const e = startGame();
    march(e, 2, 1); // 辽东
    const settlements = e.gameEvents
      .map(({ kind }) => kind)
      .filter((kind) => kind === "treasureExplored" || kind === "landingResolved");
    expect(settlements).toEqual(["treasureExplored", "landingResolved"]);
    expect(e.pendingLand).toEqual({ kind: "PropertyAvailable", propertyId: "prop-liaodong" });
  });

  it("商市城先按行情收支，随后开放购城", () => {
    const e = startGame();
    const { cash } = e.activePlayer;
    march(e, 3, 1); // 襄平
    const swing = Math.abs(e.activePlayer.cash - cash);
    expect(swing).toBeGreaterThanOrEqual(100);
    expect(swing).toBeLessThanOrEqual(200);
    expect(e.pendingLand).toEqual({ kind: "PropertyAvailable", propertyId: "prop-shangshi" });
  });
});

describe("地图的固定事件", () => {
  it("关中受禅台按普通城装载", () => {
    const tile = map.tiles.find(({ name }) => name === "受禅台");
    expect(tile).toBeDefined();
    expect(tile!.event).toBeUndefined();
  });

  it.each(["blessing", "jinnang", "fate", "hero"])("拒绝非法 event %s", (event) => {
    const tiles = [{ ...guanzhongData.tiles[0], event }];
    expect(() => loadMap({ ...guanzhongData, tiles })).toThrow(/event/);
  });

  it("拒绝城池以外的格型", () => {
    const tiles = [{ ...guanzhongData.tiles[0], type: "Nonexistent" }];
    expect(() => loadMap({ ...guanzhongData, tiles })).toThrow(/type/);
  });
});
