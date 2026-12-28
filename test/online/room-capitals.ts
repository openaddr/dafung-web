import { seatDecisionPointOf } from "@dafung/core/room/player-submissions";
import { MAP } from "../../scripts/engine-helpers";
import type { RoomRegistry, RoomSession } from "@dafung/core/room/room";
import type { HostConfig } from "@dafung/core/room/room-record";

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

/** 真人逐席提交首个候选，电脑席由房间自动推进。每席只选一次。 */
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
  if (engine.phase !== "Playing") throw new Error(`选都后未进入对局，当前阶段 ${engine.phase}`);
  return engine;
}

/** 全真人房停在首次选都，按座位下标保留令牌，供连接测试逐席提交。 */
export async function startHumanRoomAtCapitals(
  registry: RoomRegistry,
  seatCount: number,
  hostConfig: HostConfig,
) {
  const { room, token } = registry.createRoom({
    seatCount,
    botIdx: new Set(),
    hostConfig,
  });
  const { roomId } = room;
  const tokens = [token];
  for (let seat = 1; seat < seatCount; seat++) tokens.push(registry.joinSeat(roomId).token);
  registry.setMap(roomId, "guanzhong", token, new Set(["guanzhong"]));
  await registry.startGame(roomId, token, undefined, () => MAP);
  return { room, roomId, tokens };
}

/** 完成全真人房的选都，保留各席令牌供恢复测试重新入座。 */
export async function startHumanRoom(
  registry: RoomRegistry,
  seatCount: number,
  hostConfig: HostConfig,
) {
  const started = await startHumanRoomAtCapitals(registry, seatCount, hostConfig);
  const engine = await finishRoomCapitals(registry, started.roomId);
  return { ...started, engine };
}

/** 双真人房供托管和恢复测试跑到终局，默认压低达标线以缩短整局耗时。 */
export function startTwoSeatRoom(
  registry: RoomRegistry,
  hostConfig: HostConfig = { seed: 42, target: 16000 },
) {
  return startHumanRoom(registry, 2, hostConfig);
}

export function startThreeSeatRoom(registry: RoomRegistry) {
  return startHumanRoom(registry, 3, { seed: 1 });
}
