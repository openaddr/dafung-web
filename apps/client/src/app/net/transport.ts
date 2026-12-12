// 内存双工的两端都收发原始 JSON。宿主端同步确认接收，随后才调用客户端。
import type { SeatEndpoint, SeatMessageKind } from "@dafung/core/room/seat-connections";

/** 座位端点传输原语:一个已入座连接的收发面。
 *  - 消息收发:send(上行)/ onMessage(下行),载荷=原始 JSON 字符串;
 *  - 断线通知:close(主动)/ onClose(被动);
 *  - 座位归属:seat(连接建立即绑定,token 鉴权归建立方)。 */
export interface SeatTransport {
  readonly seat: number;
  /** 上行一条消息。连接不可用时抛错(与原生 WebSocket 对非 OPEN 态 send 同语义)。 */
  send(data: string): void;
  /** 主动断开:本端置 closed,对端收 onClose;幂等。 */
  close(): void;
  /** 连接是否可收发(WS readyState === OPEN 的接口化)。 */
  readonly open: boolean;
  /** 订阅下行消息(原始字符串;多次订阅按序广播给所有回调)。 */
  onMessage(cb: (data: string) => void): void;
  /** 订阅断线通知(对端关闭或传输层断开;重连型实现的每次断开各触发一次)。 */
  onClose(cb: () => void): void;
}

/** 内存连接的宿主侧，按到达顺序转交上行与断开事件。 */
export interface MemoryHostEnd extends SeatEndpoint {
  readonly seat: number;
  send(data: string, kind?: SeatMessageKind, accepted?: () => void): void;
  /** 客户端上行消息(原始字符串,到达序 = 发送序)。 */
  onClientMessage(cb: (data: string) => void): void;
  /** 客户端断开通知(客户端 close 触发一次)。 */
  onClientClose(cb: () => void): void;
}

/** 内存双工对(#397 实现二):同进程「客户端 ↔ 房间编排」的直连通道。
 *  与 WS 对齐的语义:载荷=字符串原样透传(契约=JSON 字符串);双向各自保序;
 *  任一端 close 后两端 open 均为 false,再 send 抛错(与对已关闭 socket 发送同语义);
 *  close 幂等,断开回调恰触发一次。内存直连无建连时延:创建即可用(open 恒真直到
 *  close),不存在 CONNECTING 中间态——这是单机「无网络级重连」语义的传输面根据。 */
export function createMemorySocketPair(seat: number): {
  client: SeatTransport;
  host: MemoryHostEnd;
} {
  let pairOpen = true;
  let closedBy: "client" | "host" | null = null;
  const clientMessageCbs = new Set<(data: string) => void>();
  const clientCloseCbs = new Set<() => void>();
  const hostMessageCbs = new Set<(data: string) => void>();
  const hostCloseCbs = new Set<() => void>();

  const closeBy = (who: "client" | "host"): void => {
    if (!pairOpen) return;
    pairOpen = false;
    closedBy = who;
    // 断开通知只发给对端(主动方自己知道;与 WS close 事件只落在对端同构)
    const cbs = who === "client" ? hostCloseCbs : clientCloseCbs;
    for (const cb of cbs) cb();
  };

  const client: SeatTransport = {
    seat,
    get open() {
      return pairOpen;
    },
    send(data: string): void {
      if (!pairOpen)
        throw new Error(
          `MemorySocket:客户端端点已关闭(${closedBy === "client" ? "本端主动" : "对端断开"}),不可发送`,
        );
      for (const cb of hostMessageCbs) cb(data);
    },
    close(): void {
      closeBy("client");
    },
    onMessage(cb: (data: string) => void): void {
      clientMessageCbs.add(cb);
    },
    onClose(cb: () => void): void {
      clientCloseCbs.add(cb);
    },
  };

  const host: MemoryHostEnd = {
    seat,
    get open() {
      return pairOpen;
    },
    onAttached(connection) {
      host.onClientMessage((raw) => void connection.receive(raw));
      host.onClientClose(connection.disconnect);
    },
    send(data, _kind, accepted): void {
      if (!pairOpen)
        throw new Error(
          `MemorySocket:宿主端点已关闭(${closedBy === "host" ? "本端主动" : "对端断开"}),不可发送`,
        );
      accepted?.();
      for (const cb of clientMessageCbs) cb(data);
    },
    close(): void {
      closeBy("host");
    },
    onClientMessage(cb: (data: string) => void): void {
      hostMessageCbs.add(cb);
    },
    onClientClose(cb: () => void): void {
      hostCloseCbs.add(cb);
    },
  };

  return { client, host };
}
