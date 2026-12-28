import type { EventBatchMsg, ServerMsg, SubmissionResultMsg } from "@dafung/core/protocol/wire";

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
