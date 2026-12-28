import { expect, it } from "bun:test";
import { readBroadcastHistory } from "@app/fx/recent-broadcast";
import type { GameEngine } from "@dafung/core/engine/authority";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  setCash,
  setDefense,
} from "@dafung/core/engine/planter";
import { createMemorySocketPair } from "@dafung/core/room/memory-transport";
import type { SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import { MAP } from "../../scripts/engine-helpers";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { OnlineClient } from "../../scripts/online-client";
import { broadcastReceipts } from "../broadcast-receipts";
import {
  eventFrame,
  isReceipt,
  openHeadlessTestRoom,
  selectCardForCity,
} from "./headless-player-room";
import { startThreeSeatRoom } from "./room-capitals";

const hanzhong = tileIndexOfProperty(MAP.board, "prop-hanzhong");
const wujun = tileIndexOfProperty(MAP.board, "prop-wujun");

function prepare(g: GameEngine) {
  armPhase(g, { round: 8, turnNumber: 24, activeIndex: 0, turnPhase: "AwaitingJinnang" });
  for (const seat of g.players.keys()) {
    setCash(g, seat, 3000);
    giveJinnang(g, seat, seat === 0 ? ["投石", "投石", "布防"] : []);
  }
  for (const propertyId of ["prop-hanzhong", "prop-wujun"]) {
    grantProperty(g, 1, propertyId, 1);
    setDefense(g, 1, propertyId, 1);
  }
  armFirstTrend(g, "开疆拓土");
}

async function openMemoryRoom() {
  const persistence = new MemoryRoomPersistence();
  let registry = new RoomRegistry(persistence);
  const { engine, roomId: id, tokens } = await startThreeSeatRoom(registry);
  prepare(engine);
  let connections = new SeatConnections(registry);
  return {
    id,
    async connect(player: HeadlessPlayer) {
      const { seat } = player;
      const { host, client } = createMemorySocketPair(seat);
      const wire = OnlineClient.attach(`ws://localhost/?room=${id}&seat=${seat}`, client);
      connections.connect(id, seat, tokens[seat], host);
      await player.connect(wire);
      return wire;
    },
    restart() {
      connections.shutdown(registry.get(id)!);
      registry = new RoomRegistry(persistence);
      connections = new SeatConnections(registry);
      expect(registry.restoreAll(() => MAP, connections.restore, connections.broadcast)).toBe(1);
    },
    close: () => connections.dismissRoom(id, tokens[registry.get(id)!.hostSeat]),
  };
}

it.each(["单机", "联机"])(
  "%s开疆拓土选城后和失城后重建，原指令重发和再取新城都不重领",
  async (mode) => {
    const room = mode === "单机" ? await openMemoryRoom() : await openHeadlessTestRoom([], prepare);
    const players = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
    const [actor] = players;
    try {
      await Promise.all(players.map(room.connect));
      await selectCardForCity(actor, 0);
      room.restart();
      const [wire] = await Promise.all(players.map(room.connect));
      for (const player of players) {
        const { trend } = player.view.snapshot;
        expect(trend).not.toHaveProperty("remaining");
        expect(trend!.expansion![0].rewardedCity).toBeNull();
        expect(trend!.expansion![1].openingCities).toContain("prop-hanzhong");
      }
      expect(actor.act({ type: "toggleTarget", id: hanzhong }).status).toBe("draft");
      expect(actor.act({ type: "confirm" }).status).toBe("submitted");
      // 只在传输层取证。攻城席尚未消费回执就断开，归座后由待发箱重发原指令。
      const saved = await wire.waitFor<SubmissionResultMsg>(isReceipt, "攻陷回执", 2000);
      expect(saved.outcome).toBe("accepted");
      for (const p of players.slice(1)) {
        const frame = await p.readUntil(eventFrame("assetTransferred"), "汉中易主");
        expect(frame.events).toContainEqual(
          expect.objectContaining({
            kind: "cashChanged",
            reason: "trend-expansion",
            seat: 0,
            delta: 500,
          }),
        );
        expect(p.board.cities[hanzhong].owner!.seat).toBe(0);
        expect(p.view.snapshot.trend!.expansion![0].rewardedCity).toBe("prop-hanzhong");
      }
      room.restart();
      await Promise.all(players.map(room.connect));
      expect(await actor.readUntil(isReceipt, "重发攻陷")).toEqual(saved);
      for (const p of players) {
        const { snapshot } = p.view;
        expect(snapshot.players.map(({ cash }) => cash)).toEqual([3850, 3000, 3000]);
        expect(snapshot.trend!.expansion![1].openingCities).toContain("prop-hanzhong");
        expect(p.board.cities[hanzhong].owner!.seat).toBe(0);
        const { groups } = readBroadcastHistory(snapshot, MAP.board);
        const receipt = broadcastReceipts(groups).find(
          (r) => r.kind === "city" && r.tileIndex === hanzhong,
        );
        expect(receipt).toMatchObject({
          cash: [
            { kind: "damage", amount: 5 },
            { kind: "conquest", amount: 115 },
            { kind: "pool", amount: 230 },
            { kind: "expansion", amount: 500, seat: 0 },
          ],
        });
      }
      await selectCardForCity(actor, 0);
      actor.act({ type: "toggleTarget", id: wujun });
      expect(actor.act({ type: "confirm" }).status).toBe("submitted");
      for (const p of players) {
        await p.readUntil(eventFrame("assetTransferred"), "再取吴郡");
        expect(p.board.cities[wujun].owner!.seat).toBe(0);
        expect(p.view.snapshot.players[0].cash).toBe(4200);
        expect(p.view.snapshot.trend!.expansion![0].rewardedCity).toBe("prop-hanzhong");
      }
    } finally {
      await room.close();
    }
  },
);
