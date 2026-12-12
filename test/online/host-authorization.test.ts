import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOBBY_VERSION_HEADER, LobbyApi } from "@dafung/core/protocol/lobby-api";
import { SEAT_REPLACED } from "@dafung/core/protocol/wire";
import { version } from "../../package.json";
import { HeadlessLobby } from "../../scripts/headless-lobby";
import { startProductionRoomServer } from "./headless-player-room";

test("同席归座后，旧房主端的在途请求和座位令牌不能借当前连接管理房间", async () => {
  const server = await startProductionRoomServer();
  const api = new LobbyApi(() => server.base, fetch, version);
  let original: HeadlessLobby | undefined;
  let current: HeadlessLobby | undefined;
  let guest: HeadlessLobby | undefined;
  try {
    original = await HeadlessLobby.createRoom(server.base, { seats: 3, seed: 4 });
    const { roomId, seatToken } = original.room;
    guest = await HeadlessLobby.joinRoom(server.base, roomId);
    await original.pickMap("guanzhong");
    const stale = { roomId, seatToken, connectionToken: original.connection.connectionToken };
    const pending = new Request(server.base + "/room/map", {
      method: "POST",
      headers: { "content-type": "application/json", [LOBBY_VERSION_HEADER]: version },
      body: JSON.stringify({ ...stale, mapId: "zhongyuan" }),
    });

    current = await HeadlessLobby.reconnect(server.base, original.room);
    await current.waitForLobby((room) => room.host === 0 && room.seats[0].online);
    await original.connection.waitClosed(2000);
    await expect(original.dismissRoom()).rejects.toThrow(SEAT_REPLACED);
    const archive = () => readFileSync(join(server.roomsDir, `${roomId}.json`), "utf8");
    const saved = archive();
    const rejected = await fetch(pending);
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("连接授权"),
    });
    await expect(api.setBotSeat(stale, 2, true)).rejects.toMatchObject({ status: 401 });
    await expect(api.startGame(stale)).rejects.toMatchObject({ status: 401 });
    await expect(api.dismissRoom(stale)).rejects.toMatchObject({ status: 401 });
    await expect(
      api.dismissRoom({ roomId, seatToken, connectionToken: guest.connection.connectionToken }),
    ).rejects.toMatchObject({ status: 401 });
    const legacy = await fetch(server.base + "/room/dismiss", {
      method: "POST",
      headers: pending.headers,
      body: JSON.stringify({ roomId, seatToken }),
    });
    expect(legacy.status).toBe(401);
    expect(archive()).toBe(saved);
    const debug = await (await fetch(server.base + "/room/debug?room=" + roomId)).json();
    expect(debug).toMatchObject({ room: { mapId: "guanzhong", phase: "Lobby" } });
    await current.setBotSeat(2, true);
    await guest.waitForLobby((room) => room.seats[2].kind === "bot");
    await current.startGame();
    await guest.connection.waitSnapshot(null, "房主开局", 2000);
    const records = JSON.stringify([
      debug,
      saved,
      archive(),
      current.connection.frames,
      guest.connection.frames,
      readFileSync(join(server.roomsDir, `${roomId}.events.jsonl`), "utf8"),
    ]);
    for (const token of [
      stale.connectionToken,
      current.connection.connectionToken,
      guest.connection.connectionToken,
    ])
      expect(records).not.toContain(token);
    expect(guest.connection.frames.some((frame) => frame.type === "dismissed")).toBe(false);
    await current.dismissRoom();
    expect(await guest.waitForDismissal()).toEqual({ type: "dismissed", roomId });
  } finally {
    original?.close();
    current?.close();
    guest?.close();
    await server.close();
  }
});
