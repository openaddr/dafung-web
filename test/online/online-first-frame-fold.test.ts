// 开局批早于首份座位摘要时，局面仍未发布。首份摘要到达后，事件批才推进座位副本。
import { afterEach, beforeEach, describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { loadMap, type LoadedMap, type MapData } from "@dafung/core/engine/board-loader";
import type { GameEvent } from "@dafung/core/engine/game-events";
import type { OnlineController } from "@app/controllers/online";
import { useGameStore } from "@app/store/gameStore";
import { seatProgressOf } from "@dafung/core/room/seat-projection";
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

/** 三座房开局期事件批:bot(座位 2)先行代选都城长安——开局 flush 首个 events 消息
 *  的形状(服务器 beginCapitalSelection 后 driveBots 立即代选,capitalSelected 是开局首事件)。 */
function firstBatchCapitalSelected(): GameEvent[] {
  return [
    {
      kind: "capitalSelected",
      seat: 2,
      round: 0,
      turn: 0,
      tileIndex: 0,
      propertyId: "prop-changan",
      cost: 2000,
      holding: {
        propertyId: "prop-changan",
        group: "a",
        level: 1,
        defense: 40,
        burning: null,
        damageRanking: [],
      },
    },
  ];
}

/** 三座房校准快照(复刻 startGame+driveBots:座位 2 自动 bot 先选,与服务器同构)。
 *  返回消息与 bot 定都格——落格随种子走,期望值从引擎快照派生,不硬编码地图知识。 */
function startAuthority(): GameEngine {
  const engine = new GameEngine(GUANZHONG.map.board, GUANZHONG.map.catalog, createDice(430), {
    seats: [
      { name: "座 1", isBot: false },
      { name: "座 2", isBot: false },
      { name: "座 3", isBot: true },
    ],
    seed: 430,
    mapId: "guanzhong",
    targetNetWorth: GUANZHONG.map.targetNetWorth,
    startingCash: GUANZHONG.map.startingCash,
    startingTreasures: 0,
  });
  engine.beginCapitalSelection();
  for (let i = 0; i < 3 && engine.currentSetupPlayerIndex === 2; i++) {
    engine.aiSetupStepFor(2); // 服务器代选:只驱动 bot 座位,轮到真人即停(与 driveBots 同口径)
  }
  return engine;
}

describe("OnlineController 首帧事件批时序门(#423 项2)", () => {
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

  it("开局批先到时保持大厅空态，首份摘要发布实际三席", () => {
    expect(controller.seatSnapshot).toBeNull();

    const authority = startAuthority();
    socket.receive(openingLobby("guanzhong"));
    expect(() =>
      socket.receive({
        type: "events",
        decisionPoint: null,
        progress: seatProgressOf(authority),
        events: firstBatchCapitalSelected(),
      }),
    ).not.toThrow();
    expect(controller.seatSnapshot).toBeNull();
    expect(useGameStore.getState().seatView).toBeNull();
    expect(useNetStore.getState().lastEvents).toEqual(firstBatchCapitalSelected());

    // 同 flush 的校准快照紧随:水合即状态(3 座 + bot 已定都)
    socket.receive(openingSnapshot(authority));
    expect(controller.seatSnapshot?.players).toHaveLength(3);
    expect(controller.seatSnapshot?.players[2].capitalIndex).toBe(
      authority.players[2].capitalIndex,
    );
  });

  it("水合后的 events 批照常折叠(门只开在水合前)", () => {
    const authority = startAuthority();
    socket.receive(openingSnapshot(authority));
    // 第二位真人落子，事件批直接折扣款与入册。
    expect(() =>
      socket.receive({
        type: "events",
        decisionPoint: null,
        progress: seatProgressOf(authority),
        events: [
          {
            kind: "capitalSelected",
            seat: 0,
            round: 0,
            turn: 0,
            tileIndex: 3,
            propertyId: "prop-luoyang",
            cost: 2000,
            holding: {
              propertyId: "prop-luoyang",
              group: "a",
              level: 1,
              defense: 40,
              burning: null,
              damageRanking: [],
            },
          },
        ],
      }),
    ).not.toThrow();
    expect(controller.seatSnapshot?.players[0].capitalIndex).toBe(3);
  });
});
