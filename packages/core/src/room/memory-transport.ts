import type { SeatEndpoint, SeatMessageKind } from "./seat-connections";

/** 原始 JSON 按登记顺序同步交付。主动关闭只通知对端。 */
export interface SeatTransport {
  readonly seat: number;
  readonly open: boolean;
  send(data: string): void;
  close(): void;
  onMessage(cb: (data: string) => void): void;
  onClose(cb: () => void): void;
}

function listeners() {
  return { messages: new Set<(data: string) => void>(), closes: new Set<() => void>() };
}

/** 单机和测试房共用同步双工连接。任一端关闭后，两端都禁止发送。 */
export function createMemorySocketPair(seat: number): {
  client: SeatTransport;
  host: SeatTransport & SeatEndpoint;
} {
  const ends = { client: listeners(), host: listeners() };
  type Side = keyof typeof ends;
  let closedBy: Side | null = null;

  function endpoint(side: Side) {
    const local = ends[side];
    const peer = side === "host" ? ends.client : ends.host;
    return {
      seat,
      get open() {
        return closedBy === null;
      },
      send(data: string, _kind?: SeatMessageKind, accepted?: () => void) {
        if (closedBy !== null) {
          const name = side === "host" ? "宿主" : "客户端";
          throw new Error(
            `MemorySocket:${name}端点已关闭(${closedBy === side ? "本端主动" : "对端断开"}),不可发送`,
          );
        }
        // 下行监听器可以当场提交或断开，宿主必须先确认本帧已被接收。
        accepted?.();
        for (const cb of peer.messages) cb(data);
      },
      close() {
        if (closedBy !== null) return;
        closedBy = side;
        for (const cb of peer.closes) cb();
      },
      onMessage(cb: (data: string) => void) {
        local.messages.add(cb);
      },
      onClose(cb: () => void) {
        local.closes.add(cb);
      },
    };
  }

  const host: SeatTransport & SeatEndpoint = endpoint("host");
  host.onAttached = (connection) => {
    host.onMessage((raw) => void connection.receive(raw));
    host.onClose(connection.disconnect);
  };
  return { client: endpoint("client"), host };
}
