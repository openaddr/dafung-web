import { seatDecisionPointOf } from "@dafung/core/room/player-submissions";
import { MAP } from "../../scripts/engine-helpers";
import type { RoomRegistry, RoomSession } from "@dafung/core/room/room";

/** 仅给其他领域的房间测试准备开局前态，选都行为由认证连接验收。 */
export async function submitCapitalForSetup(
  registry: RoomRegistry,
  roomId: string,
  seat: number,
  tileIndex: number,
  onUpdate?: (room: RoomSession) => void,
): Promise<void> {
  const decisionPoint = seatDecisionPointOf(registry.get(roomId)!, seat);
  if (decisionPoint === null) throw new Error(`座位 ${seat} 当前无法选都`);
  const result = await registry.submitFromSeat(
    roomId,
    seat,
    {
      roomId,
      seat,
      decisionPoint,
      submissionId: `setup-${seat}`,
      cmd: { type: "pickCapital", tileIndex },
    },
    onUpdate,
  );
  if (result.outcome === "rejected") throw new Error(result.reason);
}

/** 全真人房逐席提交首个候选。每席只选一次，全部选完应已进入对局。 */
export async function finishRoomCapitals(registry: RoomRegistry, roomId: string) {
  const engine = registry.get(roomId)!.engine!;
  for (let picks = 0; picks < engine.players.length && engine.phase === "Setup"; picks++) {
    await submitCapitalForSetup(
      registry,
      roomId,
      engine.currentSetupPlayerIndex,
      engine.offeredCapitals[0],
    );
  }
  if (engine.phase !== "Playing")
    throw new Error(`全真人房选都后未进入对局，当前阶段 ${engine.phase}`);
  return engine;
}

/** 三个真人座位完成选都，保留各席令牌供恢复测试重新入座。 */
export async function startThreeSeatRoom(registry: RoomRegistry) {
  const { room, token } = registry.createRoom({
    seatCount: 3,
    botIdx: new Set(),
    hostConfig: { seed: 1 },
  });
  const { roomId } = room;
  const tokens = [token, registry.joinSeat(roomId).token, registry.joinSeat(roomId).token];
  registry.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
  await registry.startGame(roomId, token, undefined, () => MAP);
  const engine = await finishRoomCapitals(registry, roomId);
  return { room, engine, roomId, tokens };
}
