import type { WebSocketLike } from "@app/net/reconnecting-socket";
import type { NetRoomFields } from "@app/store/netStore";
import { connectionAuthorizationMsg } from "@dafung/core/protocol/lobby-api";
import { encodeDownlink, type InboundMsg, type ServerMsg } from "@dafung/core/protocol/wire";

/** 对局接线按生产协议授权并编码下行，逐连接保留全部上行帧。 */
export class BoundarySocket implements WebSocketLike {
  readonly connectionToken = crypto.randomUUID();
  readonly sent: InboundMsg[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  send(data: string): void {
    this.sent.push(JSON.parse(data) as InboundMsg);
  }
  close(): void {
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen!();
    this.onmessage!({ data: connectionAuthorizationMsg(this.connectionToken) });
  }
  disconnect(): void {
    this.readyState = 3;
    this.onclose!();
  }
  lobby(fields: NetRoomFields): void {
    this.receive({ type: "lobby", seatCount: fields.seats.length, ...fields });
  }
  receive(message: ServerMsg): void {
    this.onmessage!({ data: encodeDownlink(message) });
  }
}
