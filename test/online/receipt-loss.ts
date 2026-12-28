import { expect } from "bun:test";
import type { SeatIntentResult } from "@dafung/core/protocol/seat-interaction";
import type { SubmissionResultMsg } from "@dafung/core/protocol/wire";
import type { SeatEndpoint } from "@dafung/core/room/seat-connections";
import type { OnlineClient } from "../../scripts/online-client";

/** 只截下已接入端点中的下一条提交回执。是否同时断线由场景决定。 */
export function createReceiptLoss(onDrop?: () => void) {
  let pending: ((receipt: SubmissionResultMsg) => void) | null = null;
  return {
    intercept(endpoint: SeatEndpoint) {
      const { send } = endpoint;
      endpoint.send = (frame, kind, accepted) => {
        if (kind !== "submissionResult" || pending === null) return send(frame, kind, accepted);
        const resolve = pending;
        pending = null;
        onDrop?.();
        resolve(JSON.parse(frame));
      };
    },
    dropNextReceipt() {
      if (pending !== null) throw new Error("已有待拦截的提交回执");
      return new Promise<SubmissionResultMsg>((resolve) => {
        pending = resolve;
      });
    },
  };
}

/** 在提交前拦截回执，等原连接全部关闭再由场景决定是否重启、如何归座。 */
export async function loseAcceptedReceipt(
  room: Pick<ReturnType<typeof createReceiptLoss>, "dropNextReceipt">,
  wires: readonly OnlineClient[],
  submit: () => SeatIntentResult,
  timeoutMs = 2000,
) {
  const lost = room.dropNextReceipt();
  expect(submit()).toEqual({ status: "submitted" });
  const saved = await lost;
  expect(saved.outcome).toBe("accepted");
  await Promise.all(wires.map((wire) => wire.waitClosed(timeoutMs)));
  return saved;
}
