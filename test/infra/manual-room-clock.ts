import type { RoomClock } from "@dafung/core/room/room";

/** 手动推进房间节拍，每次 fireAll 按注册顺序执行本拍已有的回调。 */
export class ManualRoomClock implements RoomClock {
  private readonly pending = new Map<unknown, () => void>();

  setTimeout(callback: () => void, _ms: number): unknown {
    const handle = {};
    this.pending.set(handle, callback);
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.pending.delete(handle);
  }

  fireAll(): void {
    const callbacks = [...this.pending.values()];
    this.pending.clear();
    for (const callback of callbacks) callback();
  }

  get size(): number {
    return this.pending.size;
  }
}
