import { submissionMsg, type PlayerCommand, type SubmissionResultMsg } from "./wire";
import type { TreasureSaleMode } from "../engine/treasure-trade";

type SubmissionScope = "decision" | "autopilot";
type Sale = { order: number; mode: TreasureSaleMode };
type PendingSubmission = {
  id: string;
  frame: string;
  point: string;
  command: PlayerCommand["type"];
  sale: Sale | null;
  scope: SubmissionScope;
  requestId?: number;
};

/** 原座重连时重发首次编码的指令。另一笔回执不能解锁当前提交。 */
export class PlayerCommandOutbox {
  private readonly pending = new Map<string, PendingSubmission>();
  private readonly latest = new Map<SubmissionScope, PendingSubmission>();
  private saleOrder = 0;
  private acceptedSale: Sale | null = null;

  /** 发件箱只属于本局本席。只记本人确认且房间已受理的方式，与后来能否收款无关。 */
  get acceptedSaleMode() {
    return this.acceptedSale === null ? null : this.acceptedSale.mode;
  }

  get unacknowledged(): string[] {
    return [...this.pending.values()].map(({ frame }) => frame);
  }

  /** 新决策点不等旧回执。托管仍按独立授权串行切换。 */
  waitingFor(point: string | null, scope: SubmissionScope = "decision"): boolean {
    if (scope === "decision") return point !== null && this.decisionReceiptAt(point) !== null;
    const last = this.latest.get(scope);
    return last !== undefined && (this.pending.has(last.id) || last.point === point);
  }

  /** 只查询这一步的提交和受理回执，局面可以已经推进到下一步。 */
  decisionReceiptAt(point: string): "pending" | "accepted" | null {
    for (const entry of this.pending.values())
      if (entry.scope === "decision" && entry.point === point) return "pending";
    return this.latest.get("decision")?.point === point ? "accepted" : null;
  }

  encode(
    cmd: PlayerCommand,
    roomId: string,
    seat: number,
    decisionPoint: string | null,
    requestId?: number,
  ): string {
    const scope = cmd.type === "setAutoPilot" ? "autopilot" : "decision";
    if (this.waitingFor(decisionPoint, scope)) throw new Error("已有玩家提交等待回执或局面更新");
    if (decisionPoint === null) throw new Error("当前座位没有可提交的决策点");
    const submissionId = crypto.randomUUID();
    const frame = submissionMsg({ cmd, roomId, seat, decisionPoint, submissionId }, requestId);
    const entry = {
      id: submissionId,
      frame,
      point: decisionPoint,
      command: cmd.type,
      sale:
        cmd.type === "resolveTreasureOwner" && cmd.action.type !== "skip"
          ? { order: ++this.saleOrder, mode: cmd.action.type }
          : null,
      requestId,
      scope,
    } satisfies PendingSubmission;
    this.pending.set(submissionId, entry);
    this.latest.set(scope, entry);
    return frame;
  }

  private pendingRequest(requestId: number | undefined) {
    if (requestId !== undefined) {
      for (const entry of this.pending.values()) {
        if (entry.requestId === requestId) return entry;
      }
    }
    return null;
  }

  matchesRequest(requestId: number | undefined): boolean {
    return this.pendingRequest(requestId) !== null;
  }

  /** 内存通路明确失败时解除提交锁，返回这笔请求供诊断。 */
  discardFailed(requestId: number | undefined) {
    const entry = this.pendingRequest(requestId);
    return entry === null ? null : this.finish(entry, false);
  }

  /** 按提交编号消费一次。重复或已离局的回执不匹配。 */
  acknowledge(result: SubmissionResultMsg) {
    const entry = this.pending.get(result.submissionId);
    return entry === undefined ? null : this.finish(entry, result.outcome === "accepted");
  }

  private finish(entry: PendingSubmission, accepted: boolean) {
    this.pending.delete(entry.id);
    // 原座重发可能比下一笔更晚拿到回执，按提交顺序记住最近获受理的一笔。
    if (
      accepted &&
      entry.sale !== null &&
      (this.acceptedSale === null || entry.sale.order > this.acceptedSale.order)
    )
      this.acceptedSale = entry.sale;
    // 回执先到时保留原步的锁。迟到的回执只结束自己的重发，不能改写后一步。
    if (!accepted && this.latest.get(entry.scope) === entry) this.latest.delete(entry.scope);
    const { command, point, requestId } = entry;
    return { command, point, requestId };
  }
}
