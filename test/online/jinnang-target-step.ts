import { expect } from "bun:test";
import type { HeadlessPlayer } from "../../scripts/headless-player";
import { eventFrame, isReceipt } from "./seat-frames";

const targetStepChanged = eventFrame("jinnangTargetStepChanged");

/** 出牌窗内确认选牌或取消目标，两种顺序都要收齐提交回执与本席的目标步骤事件。 */
export async function submitTargetStep(
  player: HeadlessPlayer,
  action: "confirm" | "cancel",
  timeoutMs?: number,
) {
  const point = player.view.decisionPoint;
  expect(player.act({ type: action })).toEqual({ status: "submitted" });
  let accepted = false;
  let changed = false;
  await player.readUntil(
    (frame) => {
      if (isReceipt(frame)) {
        expect(frame.outcome).toBe("accepted");
        accepted = true;
      }
      if (targetStepChanged(frame)) {
        expect(frame.decisionPoint).not.toBe(point);
        expect(frame.decisionOptions?.kind).toBe("playJinnang");
        changed = true;
      }
      return accepted && changed;
    },
    "锦囊回执和目标步骤",
    timeoutMs,
  );
  expect(player.view.jinnang?.stage).toBe(action === "confirm" ? "target" : "hand");
  expect(player.view.snapshot.pendingJinnang !== null).toBe(action === "confirm");
}

export async function selectCardForTarget(
  player: HeadlessPlayer,
  handIndex: number,
  timeoutMs?: number,
) {
  expect(player.act({ type: "selectCard", handIndex })).toEqual({ status: "draft" });
  await submitTargetStep(player, "confirm", timeoutMs);
}
