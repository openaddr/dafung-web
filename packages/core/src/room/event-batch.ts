// 每个房间实例一条事件通道。同一转移的重复通知复用 gameEvents 数组，
// 新引用按发生顺序拼接。同一拍内的在线座位变化与转移共用一个定时器。
import type { GameEvent } from "../engine/game-events";

export class EventBatchChannel {
  private seen: GameEvent[] | undefined;
  private pending: GameEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** 恢复或首连摘要已经包含当前批，不在下一次通知时补发。 */
  seedSeen(batch: GameEvent[] | undefined): void {
    this.seen = batch;
  }

  accumulate(batch: GameEvent[] | undefined): void {
    if (batch === undefined || this.seen === batch) return;
    this.seen = batch;
    this.pending.push(...batch);
  }

  drain(): GameEvent[] {
    const events = this.pending;
    this.pending = [];
    return events;
  }

  schedule(flush: () => void): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      flush();
    }, 0);
  }

  cancelScheduled(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
