import type { RoomRecord } from "./room-record";

/** 房间记录存取契约，由宿主注入实现。 */
export interface RoomPersistence {
  save(rec: RoomRecord): void;
  load(roomId: string): RoomRecord | null;
  remove(roomId: string): void;
  /** 仅检测存在(不做解析,供 newRoomId 冲突检测)。 */
  exists(roomId: string): boolean;
  listIds(): string[];
}

/** 进程内的房间持久化，按引用保存注册表交付的记录。 */
export class MemoryRoomPersistence implements RoomPersistence {
  private readonly records = new Map<string, RoomRecord>();

  save(rec: RoomRecord): void {
    this.records.set(rec.roomId, rec);
  }

  load(roomId: string): RoomRecord | null {
    return this.records.get(roomId) ?? null;
  }

  remove(roomId: string): void {
    this.records.delete(roomId);
  }

  exists(roomId: string): boolean {
    return this.records.has(roomId);
  }

  listIds(): string[] {
    return [...this.records.keys()];
  }
}
