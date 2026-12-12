import type { RoomRegistry, RoomSession } from "@dafung/core/room/room";
import { autopilotDecisionOf } from "@dafung/core/room/seat-projection";

/** 每次切换都读取本席最新的托管授权，其他席行动时也可提交。 */
export async function submitAutopilot(
  registry: RoomRegistry,
  roomId: string,
  seat: number,
  on: boolean,
  onUpdate?: (room: RoomSession) => void,
): Promise<void> {
  const decision = autopilotDecisionOf(registry.get(roomId)!, seat);
  if (decision === undefined) throw new Error(`座位 ${seat} 当前没有托管权限`);
  const result = await registry.submitFromSeat(
    roomId,
    seat,
    {
      roomId,
      seat,
      decisionPoint: decision.decisionPoint,
      submissionId: crypto.randomUUID(),
      cmd: { type: "setAutoPilot", on },
    },
    onUpdate,
  );
  if (result.outcome === "rejected") throw new Error(result.reason);
}
