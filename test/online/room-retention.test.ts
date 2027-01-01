import { it, expect } from "bun:test";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { readServerConfig } from "../../apps/server/src/server-config";
import { ManualRoomClock } from "../infra/manual-room-clock";
import { submitCapitalForSetup } from "./room-capitals";
import { MAP } from "../../scripts/engine-helpers";

it.each(["在线长考", "断线再归座"])("%s后仍由本人选都，座位不被托管", async (mode) => {
  const clock = new ManualRoomClock();
  const { ROOM_OPTIONS } = readServerConfig({}, import.meta.dir);
  const reg = new RoomRegistry(new MemoryRoomPersistence(), undefined, undefined, {
    ...ROOM_OPTIONS,
    clock,
  });
  const { room, token } = reg.createRoom({
    seatCount: 2,
    botIdx: new Set(),
    hostConfig: { seed: 42 },
  });
  const { roomId } = room;
  const tokens = [token, reg.joinSeat(roomId).token];
  reg.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
  await reg.startGame(roomId, token, undefined, () => MAP);
  const engine = room.engine!;
  const seat = engine.currentSetupPlayerIndex;
  const index = engine.currentDraftIndex;
  if (mode === "断线再归座") await reg.markSeatOffline(roomId, seat, new Set([1 - seat]));
  expect(clock.size).toBe(0);
  expect(room.autoPilot.size).toBe(0);
  expect(reg.validateSeat(roomId, seat, tokens[seat])).toBe(true);
  if (mode === "断线再归座") reg.attachSeat(roomId, seat, crypto.randomUUID());
  expect(engine.currentDraftIndex).toBe(index);
  expect(engine.currentSetupPlayerIndex).toBe(seat);
  const chosen = engine.offeredCapitals[0];
  await submitCapitalForSetup(reg, roomId, seat, chosen);
  expect(engine.players[seat].capitalIndex).toBe(chosen);
});
