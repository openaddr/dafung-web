import { expect, it } from "bun:test";
import { giveJinnang, grantProperty, placePlayer, setDefense } from "@dafung/core/engine/planter";
import type { EventBatchMsg, ServerMsg } from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRoute } from "../city-route";
import { openHeadlessTestRoom } from "./headless-player-room";

function eventFrame(kind: EventBatchMsg["events"][number]["kind"]) {
  return (message: ServerMsg): message is EventBatchMsg =>
    message.type === "events" && message.events.some((event) => event.kind === kind);
}

function playFirstCard(player: HeadlessPlayer): void {
  expect(player.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
  expect(player.act({ type: "confirm" })).toEqual({ status: "submitted" });
}

it("修缮按双向两格选受损城，识破取消恢复，反识破后对侧只收到实补的 1 点", async () => {
  const room = await openHeadlessTestRoom(["识破诡计", "识破诡计"], (engine) => {
    giveJinnang(engine, 0, ["修缮", "修缮", "识破诡计"]);
    const [far, target, full, origin] = unownedRoute(engine, 4);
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
    await actor.connect(await room.socket(0));
    await peer.connect(await room.socket(1));

    for (const restore of [false, true]) {
      playFirstCard(actor);
      await actor.readUntil(eventFrame("jinnangTargetStepChanged"), "修缮目标段");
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
      playFirstCard(peer);
      await actor.readUntil(eventFrame("reactionOpened"), "修缮反识破窗");
      if (restore) playFirstCard(actor);
      else expect(actor.act({ type: "pass" })).toEqual({ status: "submitted" });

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
