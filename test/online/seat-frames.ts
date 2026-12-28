import type { EventBatchMsg, ServerMsg, SubmissionResultMsg } from "@dafung/core/protocol/wire";
import type { OnlineClient } from "../../scripts/online-client";

/** 原座重连必须用首帧校准。等到后续摘要会漏掉错误补发的旧帧。 */
export async function readReconnectSnapshot(client: OnlineClient, timeoutMs: number) {
  const first = await client.next(timeoutMs, "重连整房摘要");
  if (first.type !== "snapshot") throw new Error(`重连首帧应为摘要，收到 ${first.type}`);
  return first;
}

export function isReceipt(message: ServerMsg): message is SubmissionResultMsg {
  return message.type === "submissionResult";
}

export function receiptFor(submissionId: string) {
  return (message: ServerMsg): message is SubmissionResultMsg =>
    isReceipt(message) && message.submissionId === submissionId;
}

export function eventFrame(kind: EventBatchMsg["events"][number]["kind"]) {
  return (message: ServerMsg): message is EventBatchMsg =>
    message.type === "events" && message.events.some((event) => event.kind === kind);
}
