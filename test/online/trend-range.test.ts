import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
} from "@dafung/core/engine/planter";
import type { SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { createMemorySocketPair } from "@dafung/core/room/memory-transport";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatConnections, type SeatEndpoint } from "@dafung/core/room/seat-connections";
import { loadBuiltinMapById } from "../../scripts/engine-helpers";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { projectMcpSeatDecision, projectMcpSeatView } from "../../scripts/mcp/seat-decision";
import { OnlineClient } from "../../scripts/online-client";
import {
  eventFrame,
  isReceipt,
  openHeadlessTestRoom,
  selectCardForCity,
} from "./headless-player-room";
import { finishRoomCapitals } from "./room-capitals";

const hand = ["冲车", "急行令", "冲车"];

function prepareRam(g: GameEngine, origin: number, target: number) {
  armPhase(g, { activeIndex: 0, turnPhase: "AwaitingJinnang", round: 9 });
  armFirstTrend(g, "兵荒马乱");
  placePlayer(g, 0, origin);
  giveJinnang(g, 0, hand);
  giveJinnang(g, 1, ["识破诡计"]);
  const city = g.board.at(target);
  grantProperty(g, 1, city.propertyId, 1);
  return city;
}

async function openZhongyuanRoom() {
  const registry = new RoomRegistry(new MemoryRoomPersistence());
  const { room, token } = registry.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 1 },
  });
  const { roomId: id } = room;
  const tokens = [token, registry.joinSeat(id).token];
  registry.setMap(id, "zhongyuan", token, new Set(["zhongyuan"]));
  await registry.startGame(id, token, undefined, loadBuiltinMapById);
  const g = await finishRoomCapitals(registry, id);
  const scenario = prepareRam(g, 0, 4); // 洛阳与宛城隔环相对。
  expect(g.board.distance(0, 4)).toBe(4);
  const connections = new SeatConnections(registry);
  let drop: ((receipt: SubmissionResultMsg) => void) | null = null;
  return {
    id,
    scenario,
    async connect(player: HeadlessPlayer) {
      const { seat } = player;
      const { host, client } = createMemorySocketPair(seat);
      const wire = OnlineClient.attach(`ws://localhost/?room=${id}&seat=${seat}`, client);
      const endpoint: SeatEndpoint = host;
      const { send } = endpoint;
      endpoint.send = (frame, kind, accepted) => {
        if (kind !== "submissionResult" || drop === null) return send(frame, kind, accepted);
        connections.shutdown(room);
        drop(JSON.parse(frame));
        drop = null;
      };
      connections.connect(id, seat, tokens[seat], endpoint);
      await player.connect(wire);
      return wire;
    },
    dropNextReceipt: () =>
      new Promise<SubmissionResultMsg>((resolve) => {
        drop = resolve;
      }),
    close: () => connections.dismissRoom(id, tokens[room.hostSeat]),
  };
}

it.each(["单机中原", "联机关中"])(
  "%s兵荒马乱选四格敌城后归座，丢回执重发再被识破只耗一张冲车和一次攻",
  async (mode) => {
    const room =
      mode === "单机中原"
        ? await openZhongyuanRoom()
        : await openHeadlessTestRoom([], (g) => {
            const city = prepareRam(g, 4, 8); // 临淄到洛阳
            grantProperty(g, 1, g.board.at(9).propertyId, 1); // 函谷关
            setDefense(g, 2, g.board.at(g.players[2].capitalIndex).propertyId, 0);
            return city;
          });
    const actor = new HeadlessPlayer(room.id, 0);
    const defender = new HeadlessPlayer(room.id, 1);
    try {
      const { index, propertyId } = room.scenario!;
      await room.connect(actor);
      const peer = await room.connect(defender);
      expect(actor.view.jinnang!.options[2].cardText).toContain("4 格");
      await selectCardForCity(actor, 2);
      expect(actor.act({ type: "toggleTarget", id: index }).status).toBe("draft");
      actor.close();
      const wire = await room.connect(actor);
      expect(projectMcpSeatDecision({ view: projectMcpSeatView(actor.view) })).toMatchObject({
        decision: {
          selected: { cardId: "冲车", handIndex: 2, cardText: expect.stringContaining("4 格") },
          targets: { selected: [index] },
        },
      });
      if (mode === "联机关中") {
        wire.sendSubmission({
          roomId: room.id,
          seat: 0,
          decisionPoint: actor.view.decisionPoint!,
          submissionId: "越界攻函谷关",
          cmd: { type: "useJinnang", cardId: "冲车", handIndex: 2, targets: [9] },
        });
        expect(await actor.readUntil(isReceipt, "拒绝五格目标")).toMatchObject({
          outcome: "rejected",
          reasonCode: "invalidCandidate",
        });
        expect(actor.view.snapshot.players[0].jinnangHand).toEqual(hand);
        expect(actor.view.snapshot.attackJinnangPlayed).toBe(0);
      }
      const lost = room.dropNextReceipt();
      expect(actor.act({ type: "confirm" }).status).toBe("submitted");
      const accepted = await lost;
      expect(accepted.outcome).toBe("accepted");
      await Promise.all([wire, peer].map((socket) => socket.waitClosed(2000)));
      if ("restart" in room) room.restart();
      await room.connect(defender);
      await room.connect(actor);
      expect(await actor.readUntil(isReceipt, "重发冲车")).toEqual(accepted);
      expect(defender.view.snapshot.pendingReaction!.view).toMatchObject({
        cardId: "冲车",
        targets: { kind: "city", ids: [index] },
      });
      expect(defender.act({ type: "confirm" }).status).toBe("submitted");
      for (const player of [actor, defender]) {
        await player.readUntil(eventFrame("jinnangVoided"), "识破冲车");
        const { players, attackJinnangPlayed, jinnangDiscard } = player.view.snapshot;
        expect(attackJinnangPlayed).toBe(1);
        expect(jinnangDiscard).toEqual(["冲车", "识破诡计"]);
        expect(players[0].jinnangHandCount).toBe(2);
        expect(players[0].jinnangHand).toEqual(player === actor ? ["冲车", "急行令"] : []);
        expect(players[1].properties).toContainEqual(
          expect.objectContaining({ propertyId, defense: 40 }),
        );
      }
    } finally {
      await room.close();
    }
  },
);
