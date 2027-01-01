import { LobbyApi as SharedLobbyApi, LobbyVersionError } from "@dafung/core/protocol/lobby-api";
import { getServerBase } from "@app/net/server-base";
import { tauriHost } from "@app/tauri-host";
import { VERSION } from "../../version";

export { LobbyVersionError };
export type { RoomJoinReply } from "@dafung/core/protocol/lobby-api";

export function lobbyErrorText(error: unknown): string {
  if (error instanceof LobbyVersionError && tauriHost() === "harmony")
    return error.message + "请在 AppTest 检查更新。";
  return error instanceof Error ? error.message : String(error);
}

export class LobbyApi extends SharedLobbyApi {
  constructor(getBase = getServerBase) {
    // 每次请求都读取当前地址，使大厅改址即时生效。
    super(getBase, (url, init) => fetch(url, init), VERSION);
  }
}
