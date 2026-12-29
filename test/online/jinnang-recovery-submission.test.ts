import { expect, it } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { applyCityDamage } from "@dafung/core/engine/defense";
import {
  armFirstTrend,
  armPhase,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
} from "@dafung/core/engine/planter";
import type { EventBatchMsg, ServerMsg } from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom, openMemoryTestRoom } from "./headless-player-room";
import { selectCardForTarget } from "./jinnang-target-step";
import { loseAcceptedReceipt } from "./receipt-loss";
import { eventFrame, isReceipt } from "./seat-frames";

function prepareRecovery(g: GameEngine, round: number) {
  armPhase(g, { activeIndex: 2, turnPhase: "AwaitingJinnang", round });
  armFirstTrend(g, "坚壁清野");
  const [own, , origin, , rival] = unownedRoute(g, 5);
  placePlayer(g, 2, origin.index);
  grantProperty(g, 2, own.propertyId, 1);
  setDefense(g, 2, own.propertyId, 10);
  grantProperty(g, 0, rival.propertyId, 1);
  applyCityDamage(g, g.players[0], rival.propertyId, 22, g.players[1]);
  applyCityDamage(g, g.players[0], rival.propertyId, 16, g.players[2]);
  giveJinnang(g, 0, ["识破诡计"]);
  giveJinnang(g, 1, []);
  giveJinnang(g, 2, ["修缮", "增援", "识破诡计", "冲车", "急行令"]);
  return { own, rival };
}

it.each([
  ["单机", 8],
  ["联机", 8],
  ["联机", 7],
] as const)(
  "%s坚壁清野第 %i 轮，增援等待识破时归座，反识破丢回执重发后按实际伤害接城",
  async (mode, round) => {
    const prepare = (g: GameEngine) => prepareRecovery(g, round);
    const room =
      mode === "单机" ? await openMemoryTestRoom(prepare) : await openHeadlessTestRoom([], prepare);
    const disconnect = "restart" in room ? room.restart : room.disconnect;
    const active = round === 8;
    const { own, rival } = room.scenario!;
    const actor = new HeadlessPlayer(room.id, 2);
    const owner = new HeadlessPlayer(room.id, 0);
    const players = [actor, owner];
    const play = async (id: number) => {
      await selectCardForTarget(actor, 0);
      expect(actor.act({ type: "toggleTarget", id }).status).toBe("draft");
      expect(actor.act({ type: "confirm" }).status).toBe("submitted");
    };
    try {
      await Promise.all(players.map(room.connect));
      await play(own.index);
      for (const player of players) {
        await player.readUntil(eventFrame("propertyDefenseRestored"), "修缮己城");
        expect(player.board.cities[own.index].owner).toMatchObject({ defense: active ? 28 : 19 });
      }
      expect(actor.view.jinnang!.options[0].cardText).toContain(active ? "6 点" : "3 点");
      await play(rival.index);
      await owner.readUntil(eventFrame("reactionOpened"), "增援识破窗");
      disconnect();
      const wires = await Promise.all(players.map(room.connect));
      expect(owner.view.snapshot.pendingReaction!.view).toMatchObject({
        cardId: "增援",
        targets: { kind: "city", ids: [rival.index] },
      });
      expect(owner.board.cities[rival.index].owner!.defense).toBe(2);
      expect(owner.act({ type: "confirm" }).status).toBe("submitted");
      await owner.readUntil(isReceipt, "识破增援");
      await actor.readUntil(eventFrame("reactionOpened"), "反识破窗");
      const saved = await loseAcceptedReceipt(room, wires, () => actor.act({ type: "confirm" }));
      disconnect();
      await Promise.all(players.map(room.connect));
      expect(await actor.readUntil(isReceipt, "重发反识破")).toEqual(saved);
      for (const player of players) {
        const { snapshot } = player.view;
        expect(snapshot.trend).toMatchObject({
          name: "坚壁清野",
          phase: active ? "active" : "announced",
        });
        expect(snapshot.turnPhase).toBe("AwaitingJinnang");
        expect(snapshot.jinnangDiscard).toEqual(["修缮", "增援", "识破诡计", "识破诡计"]);
        expect(snapshot.players[2].jinnangHand).toEqual(player === actor ? ["冲车", "急行令"] : []);
        expect(player.board.cities[rival.index].owner).toMatchObject({
          seat: 0,
          defense: active ? 8 : 5,
          damageRanking: [
            { seat: 1, damage: 22 },
            { seat: 2, damage: 16 },
          ],
        });
      }
      await play(rival.index);
      for (const player of players) {
        const { events } = await player.readUntil(eventFrame("assetTransferred"), "冲车攻陷");
        expect(events.find(({ kind }) => kind === "propertyDamaged")).toMatchObject({
          damageRanking: expect.arrayContaining([{ seat: 2, damage: active ? 24 : 21 }]),
        });
        expect(player.board.cities[rival.index].owner).toMatchObject({
          seat: active ? 2 : 1,
          defense: 40,
          damageRanking: [],
        });
      }
    } finally {
      await room.close();
    }
  },
);

it("修缮可选身后第三格的受损城，识破取消恢复，反识破后对侧只收到实补的 1 点", async () => {
  const room = await openHeadlessTestRoom(["识破诡计", "识破诡计"], (engine) => {
    armPhase(engine, { round: 9 });
    armFirstTrend(engine, "坚壁清野");
    giveJinnang(engine, 0, ["修缮", "修缮", "识破诡计"]);
    const [far, target, full, , origin] = unownedRoute(engine, 5);
    const { propertyId } = target;
    placePlayer(engine, 0, origin.index);
    placePlayer(engine, 1, far.index);
    grantProperty(engine, 1, propertyId, 2);
    setDefense(engine, 1, propertyId, 29);
    grantProperty(engine, 1, far.propertyId, 1);
    setDefense(engine, 1, far.propertyId, 39);
    grantProperty(engine, 0, full.propertyId, 1);
    engine.gainSkill(1, "chubianbujing");
    return target;
  });
  const { index, name, propertyId } = room.scenario!;
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    await room.connect(actor);
    await room.connect(peer);

    for (const restore of [false, true]) {
      await selectCardForTarget(actor, 0);
      expect(actor.view.jinnang?.targets).toMatchObject({
        domain: "city",
        available: [expect.objectContaining({ id: index, label: name })],
      });
      expect(actor.act({ type: "toggleTarget", id: index })).toEqual({ status: "draft" });
      expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });

      const [, announcement] = await Promise.all(
        [actor, peer].map((player) => player.readUntil(eventFrame("reactionOpened"), "修缮开窗")),
      );
      expect(announcement.events).toContainEqual(
        expect.objectContaining({ kind: "skillFired", seat: 1, skillId: "chubianbujing" }),
      );
      expect(peer.view.reaction?.selectedCard).toEqual({ cardId: "识破诡计", handIndex: 0 });
      expect(peer.act({ type: "confirm" })).toEqual({ status: "submitted" });
      await actor.readUntil(eventFrame("reactionOpened"), "修缮反识破窗");
      expect(actor.view.reaction?.selectedCard).toEqual({
        cardId: "识破诡计",
        handIndex: restore ? 0 : 1,
      });
      expect(actor.act({ type: restore ? "confirm" : "pass" })).toEqual({ status: "submitted" });

      const kind = restore ? "jinnangRestored" : "jinnangVoided";
      const result = (message: ServerMsg): message is EventBatchMsg =>
        message.type === "events" &&
        message.events.some((event) => event.kind === kind && event.cardId === "修缮");
      const [, settled] = await Promise.all(
        [actor, peer].map((player) => player.readUntil(result, "修缮结算")),
      );
      expect(
        settled.events.filter((event) => event.kind === "propertyDefenseRestored"),
      ).toMatchObject(restore ? [{ seat: 1, propertyId, defense: 30, delta: 1 }] : []);
      expect(peer.view.snapshot.players[1].properties).toContainEqual(
        expect.objectContaining({ propertyId, defense: restore ? 30 : 29 }),
      );
    }
    await peer.readUntil(
      (message) =>
        message.type === "gameLog" &&
        message.lines.some(({ brief }) => brief.includes(`「${name}」恢复 1 点防御值`)),
      "修缮实补点数战报",
    );
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});
