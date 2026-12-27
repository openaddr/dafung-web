// 开局批早于首份座位摘要时，局面仍未发布。首份摘要到达后，事件批才推进座位副本。
import { afterEach, aroundEach, beforeEach, describe, it, expect } from "bun:test";
import { withIndexedDb } from "../infra/indexed-db";
import { GameEngine } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { loadMap, type LoadedMap, type MapData } from "@dafung/core/engine/board-loader";
import type { OnlineController } from "@app/controllers/online";
import { loadArchivedGame } from "@app/gameLogArchive";
import { useGameStore } from "@app/store/gameStore";
import { seatEventBatch } from "../wiring/seat-summary";
import {
  openFirstSeat,
  openingLobby,
  openingSnapshot,
  type FakeSocket,
} from "./online-seat-socket";
import { useNetStore } from "@app/store/netStore";
import guanzhongData from "../../packages/core/maps/guanzhong.json" with { type: "json" };

const GUANZHONG: { map: LoadedMap; data: MapData } = {
  map: loadMap(guanzhongData),
  data: guanzhongData as unknown as MapData,
};

/** 由引擎执行首席电脑代选，保留真实选都事件及其校准摘要。 */
function startAuthority(): GameEngine {
  const engine = new GameEngine(GUANZHONG.map.board, GUANZHONG.map.catalog, createDice(8), {
    seats: [
      { name: "座 1", isBot: false },
      { name: "座 2", isBot: false },
      { name: "座 3", isBot: true },
    ],
    seed: 8,
    mapId: "guanzhong",
    targetNetWorth: GUANZHONG.map.targetNetWorth,
    startingCash: GUANZHONG.map.startingCash,
    startingTreasures: 0,
  });
  engine.beginCapitalSelection();
  expect(engine.currentSetupPlayerIndex).toBe(2);
  expect(engine.aiSetupStepFor(2)).toBe(true);
  expect(engine.gameEvents).toMatchObject([{ kind: "capitalSelected", seat: 2 }]);
  return engine;
}

describe("OnlineController 首帧事件批时序门(#423 项2)", () => {
  aroundEach(withIndexedDb);

  let controller: OnlineController;

  let socket: FakeSocket;
  beforeEach(async () => {
    ({ controller, socket } = await openFirstSeat(GUANZHONG.map));
  });

  afterEach(() => {
    controller.destroy();
    useGameStore.getState().reset();
    useNetStore.getState().reset();
  });

  it("开局批先到时保持大厅空态，首份摘要发布实际三席并归档本席日志", async () => {
    expect(controller.seatSnapshot).toBeNull();

    const authority = startAuthority();
    socket.receive(openingLobby("guanzhong"));
    expect(() => socket.receive(seatEventBatch(authority, 0))).not.toThrow();
    expect(controller.seatSnapshot).toBeNull();
    expect(useGameStore.getState().seatView).toBeNull();
    expect(useNetStore.getState().lastEvents).toEqual(authority.gameEvents);

    // 同 flush 的校准快照紧随:水合即状态(3 座 + bot 已定都)
    socket.receive(openingSnapshot(authority));
    expect(controller.seatSnapshot?.players).toHaveLength(3);
    expect(controller.seatSnapshot?.players[2].capitalIndex).toBe(
      authority.players[2].capitalIndex,
    );
    expect(await loadArchivedGame(authority.gameId)).toMatchObject({
      log: { lines: controller.seatSnapshot!.log },
    });
  });

  it("水合后的 events 批照常折叠(门只开在水合前)", () => {
    const authority = startAuthority();
    socket.receive(openingSnapshot(authority));
    const seat = authority.currentSetupPlayerIndex;
    const tileIndex = authority.offeredCapitals.find((index) => index !== 0)!;
    const { propertyId } = authority.board.at(tileIndex);
    const cash = authority.players[seat].cash;
    expect(authority.pickCapital(seat, tileIndex).ok).toBe(true);
    expect(() => socket.receive(seatEventBatch(authority, 0))).not.toThrow();
    expect(controller.seatSnapshot?.players[seat]).toMatchObject({
      capitalIndex: tileIndex,
      position: tileIndex,
      cash: cash - authority.catalog.get(propertyId)!.purchasePrice,
      properties: [{ propertyId, level: 1, defense: 40 }],
    });
  });
});
