import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { startHumanRoom } from "./room-capitals";

/** 房主多摸两张，投影和下行装配用同一手牌差异核对暗牌内容与公开张数。 */
export async function startProjectionRoom(seatCount = 2) {
  const reg = new RoomRegistry(new MemoryRoomPersistence());
  const { room, roomId, tokens, engine } = await startHumanRoom(reg, seatCount, { seed: 42 });
  engine.drawJinnang(0, 2);
  return { reg, room, roomId, engine, token: tokens[0] };
}
