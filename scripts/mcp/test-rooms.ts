import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { entryFromFile, type MapEntry } from "@dafung/core/engine/map-source";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import { RoomError, type CreateRoomConfig } from "@dafung/core/room/room";
import { createBuiltinMapLoader, readMapCatalog } from "../../apps/server/src/map-files";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { McpTestRoom } from "./test-room";

/** 一份宿主持有多间测试房，供各 MCP 会话共用。 */
export class McpTestRooms {
  readonly maps: readonly MapEntry[];
  private readonly mapIds: Set<string>;
  private readonly loadMap: ReturnType<typeof createBuiltinMapLoader>;
  private readonly directory: string;
  private readonly persistence: FileRoomPersistence;
  private readonly rooms = new Map<string, McpTestRoom>();
  private pending = Promise.resolve();
  private closing: Promise<void> | undefined;

  constructor() {
    const mapsDir = resolve(
      process.env.MAPS_DIR ??
        dirname(fileURLToPath(import.meta.resolve("@dafung/core/maps/index.json"))),
    );
    this.maps = readMapCatalog(mapsDir).map(entryFromFile);
    this.mapIds = new Set(this.maps.map(({ id }) => id));
    this.loadMap = createBuiltinMapLoader(mapsDir);
    this.directory = mkdtempSync(join(tmpdir(), "dafung-mcp-"));
    this.persistence = new FileRoomPersistence(this.directory);
  }

  create(config: CreateRoomConfig) {
    const room = new McpTestRoom(this.persistence, config);
    this.rooms.set(room.host.roomId, room);
    return { credentials: room.host, clockToken: room.clockToken };
  }

  get(roomId: string): McpTestRoom {
    const room = this.rooms.get(roomId);
    if (room === undefined) throw new RoomError(404, "房间不存在");
    return room;
  }

  pickMap(credentials: RoomSeatCredentials, mapId: string): void {
    this.get(credentials.roomId).pickMap(credentials, mapId, this.mapIds);
  }

  start(credentials: RoomSeatCredentials): Promise<void> {
    return this.get(credentials.roomId).start(credentials, this.loadMap);
  }

  dismiss(credentials: RoomSeatCredentials): void {
    this.get(credentials.roomId).dismiss(credentials);
    this.rooms.delete(credentials.roomId);
  }

  /** 草选、回执、断线和测试时钟在各会话间共用同一调用顺序。 */
  run<T>(action: () => T | Promise<T>): Promise<T> {
    if (this.closing !== undefined)
      return Promise.reject(new RoomError(503, "MCP 测试房宿主已停止接收工具调用"));
    const result = this.pending.then(action);
    // 调用方仍取得原结果或错误，后续工具可继续执行。
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  close(): Promise<void> {
    this.closing ??= this.pending.then(() => {
      for (const room of this.rooms.values()) room.close();
      this.rooms.clear();
      rmSync(this.directory, { recursive: true, force: true });
    });
    return this.closing;
  }
}
