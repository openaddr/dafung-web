import { LobbyApi as SharedLobbyApi } from "@dafung/core/protocol/lobby-api";
import { getServerBase } from "@app/net/server-base";
import { version } from "../../../../../package.json";

export { LobbyVersionError, type RoomJoinReply } from "@dafung/core/protocol/lobby-api";

export class LobbyApi extends SharedLobbyApi {
  constructor(getBase = getServerBase) {
    // 每次请求都读取当前地址，使大厅改址即时生效。
    super(getBase, (url, init) => fetch(url, init), version);
  }
}
