import { connectionAuthorizationMsg } from "@dafung/core/protocol/lobby-api";
import type {
  SeatAdmission,
  SeatConnection,
  SeatEndpoint,
  SeatMessageKind,
} from "@dafung/core/room/seat-connections";

export interface WsSeat {
  roomId: string;
  seat: number;
  admit: SeatAdmission;
  connection: SeatConnection | null;
}

/** 每种消息都需明确失败是否要求重新归座。替换和解散由座位连接负责关闭。 */
type WsMessageKind = SeatMessageKind | "connectionAuthorization";
const disconnectOnFailure: Record<WsMessageKind, boolean> = {
  connectionAuthorization: true,
  events: true,
  snapshot: true,
  lobby: true,
  submissionResult: true,
  error: true, // 请求错误也可能关联未决提交，没收到时玩家无法得知应恢复。
  gameLog: false, // 保留游标，后续按原行号续传。
  dismissed: false,
  replaced: false,
};

/** Bun 的 0 表示丢弃，-1 表示已接受并排队。 */
export function seatEndpoint(
  ws: Pick<Bun.ServerWebSocket<WsSeat>, "data" | "readyState" | "send" | "close">,
): SeatEndpoint {
  let connectionToken: string | undefined;
  const send = (frame: string, kind: WsMessageKind): boolean => {
    let failure: string;
    try {
      if (ws.send(frame) !== 0) return true;
      failure = "拒发";
    } catch {
      // 不记录底层错误或原帧，避免泄露连接凭证及本席私有信息。
      failure = "发送异常";
    }
    console.error(`[server] 房间 ${ws.data.roomId} 座位 ${ws.data.seat} ${failure} ${kind}`);
    if (disconnectOnFailure[kind] && ws.data.connection!.disconnect()) ws.close();
    return false;
  };
  return {
    get open() {
      return ws.readyState === WebSocket.OPEN;
    },
    get connectionToken() {
      return connectionToken;
    },
    onAttached(connection) {
      // admit 返回前就会发送首帧，此时也必须能立即摘掉当前连接。
      ws.data.connection = connection;
    },
    send(frame, kind, accepted) {
      // 只有归座成功的连接才会收到大厅或摘要。拒绝归座时只发送 replaced。
      if (connectionToken === undefined && (kind === "lobby" || kind === "snapshot")) {
        const token = crypto.randomUUID();
        if (!send(connectionAuthorizationMsg(token), "connectionAuthorization")) return;
        connectionToken = token;
      }
      if (send(frame, kind)) accepted?.();
    },
    close: () => ws.close(),
  };
}
