// 协议故障测试只透传帧。按方向、按连接独立计数，配置为 N 时丢弃每第 N 帧。
// 切换丢帧策略不重置计数。killNow 同时关闭两侧连接，保留监听以便客户端重连。
import type { ServerWebSocket } from "bun";

type RelayFrame = string | Uint8Array<ArrayBuffer>;

/** 帧方向:toServer = 客户端侧 → 真实服务器(上行);toClient = 反向(下行)。 */
type FaultDirection = "toServer" | "toClient";

/** 代理观测事件(onNotice 回调;测试据此断言故障发生点,不靠猜)。 */
export type FaultProxyNotice =
  | { kind: "ready"; port: number; targetOrigin: string }
  | { kind: "pair-open"; connection: number }
  | { kind: "pair-closed"; connection: number }
  | { kind: "dropped"; direction: FaultDirection; ordinal: number; connection: number }
  | { kind: "killed"; pairs: number };

export interface FaultProxyStats {
  /** 已转发帧数(按方向)。 */
  relayed: Record<FaultDirection, number>;
  /** 已丢弃帧数(按方向;dropEveryN 的产物)。 */
  dropped: Record<FaultDirection, number>;
  /** killNow 执行次数。 */
  kills: number;
  /** 曾建立的连接对总数。 */
  pairs: number;
}

/** 一条连接对(客户端 WS ↔ 上游 WS)的转发状态。 */
interface Pair {
  clientWs: ServerWebSocket<{ path: string }>;
  upstream: WebSocket;
  connection: number;
  ordinal: Record<FaultDirection, number>;
}

interface FaultProxyOptions {
  /** 代理监听端口;0 = 系统分配(port 读回实际值)。 */
  port?: number;
  /** 真实服务器 origin(如 ws://127.0.0.1:4281);上游 URL = origin + 客户端请求的
   *  path+search 原样拼接——哑管道不认识 /ws?room=&seat=&token= 的语义,只透传。 */
  targetOrigin: string;
  /** 观测回调(可选;同步调用,异常原样上抛——观测面不许静默)。 */
  onNotice?: (notice: FaultProxyNotice) => void;
}

export class FaultProxy {
  private dropEveryN: Record<FaultDirection, number> = { toServer: 0, toClient: 0 };

  private readonly targetOrigin: string;
  private readonly onNotice: (notice: FaultProxyNotice) => void;
  private readonly pairs = new Map<ServerWebSocket<{ path: string }>, Pair>();
  private readonly stats: FaultProxyStats = {
    relayed: { toServer: 0, toClient: 0 },
    dropped: { toServer: 0, toClient: 0 },
    kills: 0,
    pairs: 0,
  };
  private connectionSeq = 0;
  private server: ReturnType<typeof Bun.serve> | null = null;

  private constructor(options: FaultProxyOptions) {
    this.targetOrigin = options.targetOrigin;
    this.onNotice = options.onNotice ?? (() => {});
  }

  /** 启动代理(Bun.serve 同步返回即监听就绪,端口已定)。 */
  static start(options: FaultProxyOptions): FaultProxy {
    const proxy = new FaultProxy(options);
    proxy.server = Bun.serve<{ path: string }>({
      port: options.port ?? 0,
      hostname: "127.0.0.1",
      fetch(req, srv) {
        const url = new URL(req.url);
        // 任意路径都可升级:客户端按真实服务器的 URL 形状连(含 /ws?room=...),
        // 代理只透传 path+search,不关心协议语义。
        if (!srv.upgrade(req, { data: { path: url.pathname + url.search } })) {
          return new Response("WebSocket upgrade failed", { status: 500 });
        }
        return undefined;
      },
      websocket: {
        open: (ws) => proxy.openPair(ws),
        message: (ws, message) => proxy.relayFromClient(ws, message),
        close: (ws) => proxy.closePair(ws, "client"),
      },
    });
    proxy.onNotice({ kind: "ready", port: proxy.server.port!, targetOrigin: proxy.targetOrigin });
    return proxy;
  }

  /** 代理实际监听端口(port 0 时读回系统分配值;建连 URL 用)。 */
  get port(): number {
    if (this.server == null) throw new Error("故障代理未启动:start() 后才可取端口");
    return this.server.port!; // 已监听,Bun.serve 返回后端口必已定
  }

  /** 计数器快照(测试断言「丢了几帧/转发了几帧」)。 */
  getStats(): FaultProxyStats {
    return {
      relayed: { ...this.stats.relayed },
      dropped: { ...this.stats.dropped },
      kills: this.stats.kills,
      pairs: this.stats.pairs,
    };
  }

  setDropEveryN(direction: FaultDirection, n: number | null): void {
    const v = n ?? 0;
    if (!Number.isInteger(v) || v < 0) throw new Error(`dropEveryN 非法:${n}(须非负整数)`);
    this.dropEveryN[direction] = v;
  }

  killNow(): void {
    this.stats.kills += 1;
    this.onNotice({ kind: "killed", pairs: this.pairs.size });
    // 快照后逐对硬断:hardClose 会从 pairs 删表,边迭代边删不可靠,先落一份快照。
    const targets = [...this.pairs.values()];
    for (const pair of targets) this.hardClose(pair);
  }

  /** 收尾:硬断全部连接对 + 撤监听(测试 teardown;幂等)。 */
  stop(): void {
    this.killNow();
    this.server?.stop(true);
    this.server = null;
  }

  // ──────────────────────────── 转发内核 ────────────────────────────
  /** 新连接对:客户端侧 open 即拨上游(上游 URL = targetOrigin + 透传的 path+search)。 */
  private openPair(clientWs: ServerWebSocket<{ path: string }>): void {
    const upstream = new WebSocket(this.targetOrigin + clientWs.data.path);
    const pair: Pair = {
      clientWs,
      upstream,
      connection: ++this.connectionSeq,
      ordinal: { toServer: 0, toClient: 0 },
    };
    this.pairs.set(clientWs, pair);
    this.stats.pairs += 1;
    upstream.addEventListener("message", (ev) =>
      this.forward(pair, "toClient", normalizeFrame(ev.data)),
    );
    upstream.addEventListener("close", () => this.closePair(clientWs, "upstream"));
    upstream.addEventListener("error", () => this.closePair(clientWs, "upstream"));
    this.onNotice({ kind: "pair-open", connection: pair.connection });
  }

  /** 中继一帧(客户端侧入口,Bun websocket message 处理器):按方向计数 → 判丢 → 转发。 */
  private relayFromClient(from: ServerWebSocket<{ path: string }>, frame: unknown): void {
    const pair = this.pairs.get(from);
    if (pair == null) throw new Error("故障代理收到无主帧:连接对表缺失(客户端 WS 未登记)");
    this.forward(pair, "toServer", normalizeFrame(frame));
  }

  /** 转发内核(两方向共用):序号计数 → 丢帧判定 → 转发。 */
  private forward(pair: Pair, direction: FaultDirection, frame: RelayFrame): void {
    const ordinal = ++pair.ordinal[direction];
    const everyN = this.dropEveryN[direction];
    if (everyN > 0 && ordinal % everyN === 0) {
      this.stats.dropped[direction] += 1;
      this.onNotice({
        kind: "dropped",
        direction,
        ordinal,
        connection: pair.connection,
      });
      return;
    }
    const target = direction === "toServer" ? pair.upstream : pair.clientWs;
    if (target.readyState === WebSocket.OPEN) {
      target.send(frame);
      this.stats.relayed[direction] += 1;
    }
  }

  private closePair(
    clientWs: ServerWebSocket<{ path: string }>,
    side: "client" | "upstream",
  ): void {
    const pair = this.pairs.get(clientWs);
    if (pair == null) return;
    this.pairs.delete(clientWs);
    if (side === "client") {
      tryCloseUpstream(pair.upstream);
    } else {
      tryCloseClient(clientWs);
    }
    this.onNotice({ kind: "pair-closed", connection: pair.connection });
  }

  /** 硬断一对连接:两侧立即 close(非优雅挥手;close 事件各自照常到达对端)。 */
  private hardClose(pair: Pair): void {
    this.pairs.delete(pair.clientWs);
    tryCloseClient(pair.clientWs);
    tryCloseUpstream(pair.upstream);
  }
}

// ──────────────────────────── 帧形状(哑管道只搬字节,不认语义)────────────────────────────
/** 帧形状归一:string 原样;二进制归一 Uint8Array;其余(Blob 等)炸出——本仓协议
 *  全文本 JSON,二进制通路只是哑管道的通用能力,不应出现非预期载荷形状。 */
function normalizeFrame(frame: unknown): RelayFrame {
  if (typeof frame === "string") return frame;
  if (frame instanceof ArrayBuffer || frame instanceof Uint8Array) return new Uint8Array(frame);
  throw new Error(`故障代理收到不可转发的帧形状:${String(frame)}`);
}

function tryCloseClient(ws: ServerWebSocket<{ path: string }>): void {
  if (ws.readyState !== WebSocket.CLOSED) ws.close();
}

function tryCloseUpstream(ws: WebSocket): void {
  if (ws.readyState !== WebSocket.CLOSED) ws.close();
}
