// 房间持久化适配器(ADR-0007):把 Room 的落盘做成可注入接口,
// 让 Room 模块本身零 fs 依赖。默认实现 FileRoomPersistence 落 data/rooms/*.json,
// 与原 server.ts 行为逐字节一致(同一目录、同一文件名、同一 JSON 形状)。
// 测试可注入 InMemory 实现。记录形状(RoomRecord 及子形状)与水合纯逻辑单源在
// room-record.ts(#427);本模块只管介质(fs 落盘/读档),形状消费方直引 room-record.ts。
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
  renameSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { RoomPersistence } from "@dafung/core/room/room-persistence";
import type { RoomRecord } from "@dafung/core/room/room-record";

export class FileRoomPersistence implements RoomPersistence {
  private readonly dir: string;

  constructor(dirOrPath?: string) {
    this.dir = resolve(dirOrPath ?? process.env.ROOMS_DIR ?? "./data/rooms");
    mkdirSync(this.dir, { recursive: true });
  }

  private path(roomId: string): string {
    return join(this.dir, `${roomId}.json`);
  }

  save(rec: RoomRecord): void {
    const destination = this.path(rec.roomId);
    const pending = `${destination}.pending`;
    writeFileSync(pending, JSON.stringify(rec, null, 2), { encoding: "utf8", flush: true });
    renameSync(pending, destination);
  }

  load(roomId: string): RoomRecord | null {
    const p = this.path(roomId);
    if (!existsSync(p)) return null;
    try {
      const record = JSON.parse(readFileSync(p, "utf-8")) as RoomRecord;
      if (record.roomId !== roomId) throw new Error("存档房间码与文件名不符");
      return record;
    } catch (e) {
      console.warn(
        `[room-persistence] 跳过损坏的房间文件 ${roomId}.json:${e instanceof Error ? e.message : e}`,
      );
      return null;
    }
  }

  remove(roomId: string): void {
    const destination = this.path(roomId);
    rmSync(`${destination}.pending`, { force: true });
    rmSync(destination, { force: true });
  }

  exists(roomId: string): boolean {
    return existsSync(this.path(roomId));
  }

  listIds(): string[] {
    // 只枚举文件名，恢复时由 load 读取并校验一次。未提交的 .json.pending 不在其内。
    return readdirSync(this.dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length));
  }
}
