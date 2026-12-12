// WS 连接 + 指数退避重连(从 controllers/online.ts 拆出,ADR-0007 的客户端对偶):
// 原来 OnlineController 一类五职责(REST 大厅 / WS 连接 / 协议分发 / 表现提取 / 换图重建),
// 重连状态机与业务协议耦合在同一文件里无法单测(e2e 才能覆盖)。本 module 只管「一条会自己
// 重连的 socket」:构造/升级 URL 后的建连、onopen/onmessage/onclose 接线、退避调度、放弃计数,
// 不 import 任何 store/引擎——纯净可注入假 WebSocket 与假 timer 做确定性单测。
// 退避参数与语义逐项照搬拆分前实现:1s 起步 ×2、上限 30s、每次 ±30% 随机抖动
// (防多端同时断线同步风暴)、校准后清零、超过 10 次放弃、close 后不再重试。

/** socket 生命周期状态:onopen → open;非主动关闭的 onclose → closed(已置 disconnected);
 *  10 次重连耗尽 → gaveUp(由宿主决定如何提示,本层不做 UI)。 */
type SocketStatus = "open" | "closed" | "gaveUp";
type SocketErrorListener = (isLatestAttempt: () => boolean) => void;

/** 重连进度(#494):attempt = 已排定/正在进行的第 n 次重连尝试(1 起),
 *  max = 放弃上限(退避次数耗尽即 gaveUp)。消费端 ConnectionBanner 显示「第 n/N 次」。 */
export interface ReconnectProgress {
  attempt: number;
  max: number;
}

/** WebSocket 的最小结构(浏览器原生 WebSocket 结构兼容;测试注入假实现)。 */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

/** 可注入 timer(测试用假 timer 驱动退避序列断言;生产走全局 setTimeout)。 */
interface TimerLike {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ReconnectingSocketOptions {
  /** 仅首次拨号可使用主动归座地址，此后所有重拨都使用重连地址。 */
  url: { initial: string; retry: string };
  /** socket 工厂(默认 new WebSocket;测试注入假实现断言建连次数)。 */
  socketFactory?: (url: string) => WebSocketLike;
  timer?: TimerLike;
  /** 抖动随机源(测试注入常量使退避序列确定)。 */
  random?: () => number;
  /** 退避参数(默认照搬拆分前常量;暴露成选项仅为测试可断言,生产不覆写)。 */
  baseMs?: number;
  maxMs?: number;
  maxAttempts?: number;
}

const OPEN = 1; // WebSocket.OPEN(避免为读一个常量引入 DOM 类型依赖)

export class ReconnectingSocket {
  private readonly url: ReconnectingSocketOptions["url"];
  private readonly socketFactory: (url: string) => WebSocketLike;
  private readonly timer: TimerLike;
  private readonly random: () => number;
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly maxAttempts: number;

  private ws: WebSocketLike | null = null;
  private reconnectTimer: unknown = null;
  private reconnectAttempts = 0;
  private closedByUs = false;
  /** 每个底层连接/退避链的生命周期令牌;已排队的旧回调也必须核对。 */
  private generation = 0;

  private readonly messageCbs = new Set<(data: string) => void>();
  private readonly statusCbs = new Set<(status: SocketStatus) => void>();
  private readonly progressCbs = new Set<(p: ReconnectProgress) => void>();
  private readonly errorCbs = new Set<SocketErrorListener>();

  constructor(opts: ReconnectingSocketOptions) {
    this.url = opts.url;
    // 默认工厂直连浏览器 WebSocket(原生事件签名与 Like 兼容,构造端断言收窄)
    this.socketFactory =
      opts.socketFactory ?? ((u) => new WebSocket(u) as unknown as WebSocketLike);
    // F2 顺带修复:不能用 `{ setTimeout, clearTimeout }` 方法简写——那只是取了
    // window.setTimeout 的引用,以本对象为 this 调用时浏览器抛 "Illegal invocation"
    // (Bun/单测的全局 setTimeout 不校验 this,所以只有浏览器里重连静默失效——
    // 断线后 socket 永远不会再拨)。箭头包装切断 this 依赖。
    this.timer = opts.timer ?? {
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    this.random = opts.random ?? Math.random;
    this.baseMs = opts.baseMs ?? 1000;
    this.maxMs = opts.maxMs ?? 30000;
    this.maxAttempts = opts.maxAttempts ?? 10;
  }

  /** 主动建连(入座成功后由协议桥调用);重复调用与 close 后调用均为 no-op。 */
  connect(): void {
    if (this.closedByUs || this.ws || this.reconnectTimer != null) return;
    this.spawn();
  }

  private spawn(): void {
    const generation = ++this.generation;
    const ws = this.socketFactory(generation === 1 ? this.url.initial : this.url.retry);
    this.ws = ws;
    // 升级被拒时，版本检查可能晚于 onclose 完成。直到下次拨号才让它失效。
    const isLatestAttempt = () => !this.closedByUs && this.generation === generation;
    const current = () => isLatestAttempt() && this.ws === ws;
    ws.onopen = () => {
      if (!current()) return;
      this.statusCbs.forEach((cb) => cb("open"));
    };
    ws.onmessage = (ev) => {
      if (!current()) return;
      const data = String(ev.data);
      this.messageCbs.forEach((cb) => cb(data));
    };
    ws.onclose = () => {
      if (!current()) return;
      this.ws = null;
      this.statusCbs.forEach((cb) => cb("closed"));
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      if (!current()) return;
      this.errorCbs.forEach((cb) => cb(isLatestAttempt));
    };
  }

  /** 由协议层在应用当前连接的大厅信息或对局摘要后确认。仅建连仍消耗重试次数。 */
  markCalibrated(): void {
    this.reconnectAttempts = 0;
  }

  /** 当前是否可发送(对应原 `ws && ws.readyState === WebSocket.OPEN` 守卫)。 */
  get isOpen(): boolean {
    return !!this.ws && this.ws.readyState === OPEN;
  }

  send(msg: string): void {
    this.ws?.send(msg);
  }

  /** 订阅消息(收到的是原始字符串,JSON 解析归协议桥——保持本层与协议无关)。 */
  onMessage(cb: (data: string) => void): () => void {
    this.messageCbs.add(cb);
    return () => this.messageCbs.delete(cb);
  }

  onStatus(cb: (status: SocketStatus) => void): () => void {
    this.statusCbs.add(cb);
    return () => this.statusCbs.delete(cb);
  }

  /** 订阅重连进度(#494):每次排定新一轮重连尝试(退避定时已挂)后回调,attempt 为
   *  即将进行的尝试序号;校准后的进度清理由宿主经 netStore 承担。 */
  onProgress(cb: (p: ReconnectProgress) => void): () => void {
    this.progressCbs.add(cb);
    return () => this.progressCbs.delete(cb);
  }

  /** 原始 onerror 透传(重连尝试期间的 error 不打扰;仅正常在线时闪提示——判定归协议桥)。 */
  onError(cb: SocketErrorListener): () => void {
    this.errorCbs.add(cb);
    return () => this.errorCbs.delete(cb);
  }

  /** 指数退避重连调度(参数语义照搬:base×2^n 封顶 max,×(0.7+rand×0.6) 抖动)。 */
  private scheduleReconnect(): void {
    if (this.closedByUs || this.ws || this.reconnectTimer != null) return;
    if (this.reconnectAttempts >= this.maxAttempts) {
      this.statusCbs.forEach((cb) => cb("gaveUp"));
      return;
    }
    const backoff = Math.min(this.baseMs * 2 ** this.reconnectAttempts, this.maxMs);
    const delayMs = backoff * (0.7 + this.random() * 0.6); // ±30% 抖动
    this.reconnectAttempts++;
    this.progressCbs.forEach((cb) =>
      cb({ attempt: this.reconnectAttempts, max: this.maxAttempts }),
    );
    const generation = this.generation;
    this.reconnectTimer = this.timer.setTimeout(() => {
      if (this.closedByUs || generation !== this.generation) return;
      this.reconnectTimer = null;
      this.spawn();
    }, delayMs);
  }

  /** 主动关闭:先置位再 close(onclose 看到 closedByUs 直接返回,不触发重连),并清退避定时器。 */
  close(): void {
    this.closedByUs = true;
    this.generation++;
    if (this.reconnectTimer != null) {
      this.timer.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}
