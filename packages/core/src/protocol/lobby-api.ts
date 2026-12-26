import type { WireRoomFields } from "./wire";

export const LOBBY_VERSION_HEADER = "x-dafung-version";
const BOT_SEAT_REQUEST_TIMEOUT_MS = 5_000;

export interface RoomCreateOptions {
  seats?: number;
  /** 逗号分隔的零基 bot 座位号。 */
  bot?: string;
  seed?: number;
  target?: number;
  guohao?: string;
}

export function isCustomTarget(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** 建房或加入后交付房间信息与本席凭证。 */
export interface RoomJoinReply extends WireRoomFields {
  ok: true;
  seat: number;
  seatToken: string;
}

export type RoomSeatCredentials = Pick<RoomJoinReply, "roomId" | "seat" | "seatToken">;

type RoomCredentials = Pick<RoomSeatCredentials, "roomId" | "seatToken">;

/** 座位令牌随房间保留，连接授权只在当前 WebSocket 有效。 */
export type RoomManagementCredentials = RoomCredentials & { connectionToken: string };

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

/** 一次主动归座及其全部重试共用同一身份。 */
export type SeatEntry = { claim: string } | { resume: string };

/** 升级请求必须且只能指明一种归座意图，身份由发起端在首次拨号前生成。 */
export function readSeatEntry(params: URLSearchParams): SeatEntry | null {
  const claims = params.getAll("claim");
  const retries = params.getAll("resume");
  if (claims.length + retries.length !== 1) return null;
  const id = claims.length === 1 ? claims[0] : retries[0];
  if (!isUuid(id)) return null;
  return claims.length === 1 ? { claim: id } : { resume: id };
}

/** 传输层单独交付，不进入座位投影、对局消息或战报。 */
export function connectionAuthorizationMsg(connectionToken: string): string {
  return JSON.stringify({ type: "connectionAuthorization", connectionToken });
}

/** 两端在归档和折叠前取走私有帧。其他消息留给座位协议。 */
export function readConnectionAuthorization(frame: unknown): string | null {
  if (!isObject(frame) || frame.type !== "connectionAuthorization") return null;
  if (!isUuid(frame.connectionToken)) throw new Error("服务器下发的连接授权无效");
  return frame.connectionToken;
}

type LobbyFetch = (url: string, init: RequestInit) => Promise<Response>;

export class LobbyHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "LobbyHttpError";
  }
}

export class LobbyVersionError extends Error {
  constructor(clientVersion: string | null, serverVersion: string | null) {
    super(
      `客户端 ${clientVersion ?? "未报告"}，服务器 ${serverVersion ?? "未报告"}。联机需使用同一发版号的 APK 和服务端。`,
    );
    this.name = "LobbyVersionError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRoomSeat(row: unknown, index: number): row is WireRoomFields["seats"][number] {
  return (
    isObject(row) &&
    row.seat === index &&
    (row.kind === "human" || row.kind === "bot") &&
    typeof row.taken === "boolean" &&
    typeof row.online === "boolean" &&
    typeof row.autoPilot === "boolean" &&
    (typeof row.guohao === "string" || row.guohao === null)
  );
}

/** 入座回包和下行校准帧都要给出完整的房间信息，包含接收方的座位。 */
function isRoomFields(value: unknown, seat: number): value is WireRoomFields {
  if (!isObject(value)) return false;
  const { roomId, host, started, mapId, customTarget, seats } = value;
  return (
    typeof roomId === "string" &&
    roomId.length > 0 &&
    Array.isArray(seats) &&
    seats.every(isRoomSeat) &&
    Number.isSafeInteger(seat) &&
    seat >= 0 &&
    seat < seats.length &&
    typeof host === "number" &&
    Number.isSafeInteger(host) &&
    host >= 0 &&
    host < seats.length &&
    typeof started === "boolean" &&
    (customTarget === null || isCustomTarget(customTarget)) &&
    (typeof mapId === "string" || mapId === null)
  );
}

/** 本席只接受所连房间的完整大厅或摘要。 */
export function matchesSeatRoom(
  frame: WireRoomFields & { seatCount: number },
  roomId: string | null,
  seat: number,
): boolean {
  return (
    isRoomFields(frame, seat) && frame.roomId === roomId && frame.seatCount === frame.seats.length
  );
}

function readRoomReply(reply: Record<string, unknown>): RoomJoinReply {
  const { roomId, seat, seatToken } = reply;
  if (
    typeof roomId !== "string" ||
    roomId.length === 0 ||
    typeof seatToken !== "string" ||
    seatToken.length === 0 ||
    typeof seat !== "number" ||
    !Number.isSafeInteger(seat) ||
    seat < 0
  )
    throw new Error("服务器入座回包缺少有效的房间或座位凭证");
  if (!isRoomFields(reply, seat)) throw new Error("服务器入座回包的房间状态无效");
  const { host, started, mapId, customTarget, seats } = reply;
  return { ok: true, roomId, seat, seatToken, host, started, mapId, customTarget, seats };
}

/** 安卓与无界面玩家共用的房间请求。房间变化及首份开局摘要从认证连接接收。 */
export class LobbyApi {
  constructor(
    private readonly getServerBase: () => string,
    private readonly fetch: LobbyFetch,
    private readonly version: string,
  ) {}

  checkVersion(signal?: AbortSignal): Promise<void> {
    return this.checkVersionAt(this.getServerBase(), signal);
  }

  createRoom(options: RoomCreateOptions, signal?: AbortSignal): Promise<RoomJoinReply> {
    return this.admit("/room/new", options, signal);
  }

  joinRoom(roomId: string, guohao?: string, signal?: AbortSignal): Promise<RoomJoinReply> {
    return this.admit("/room/join", { roomId: roomId.toUpperCase(), guohao }, signal);
  }

  async pickMap(credentials: RoomManagementCredentials, mapId: string): Promise<void> {
    await this.post("/room/map", { ...credentials, mapId });
  }

  async setBotSeat(
    credentials: RoomManagementCredentials,
    seat: number,
    bot: boolean,
  ): Promise<void> {
    const request = new AbortController();
    const timeout = setTimeout(
      () => request.abort(new Error("未收到电脑座位操作回执，请查看当前座位")),
      BOT_SEAT_REQUEST_TIMEOUT_MS,
    );
    try {
      await this.post("/room/bot-seat", { ...credentials, seat, bot }, undefined, request.signal);
    } catch (error) {
      request.signal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async startGame(credentials: RoomManagementCredentials): Promise<void> {
    await this.post("/room/start", credentials);
  }

  async dismissRoom(credentials: RoomManagementCredentials): Promise<void> {
    await this.post("/room/dismiss", credentials);
  }

  wsUrl(
    { roomId, seatToken }: RoomCredentials,
    seat: number,
    entry: SeatEntry = { claim: crypto.randomUUID() },
  ): string {
    const url = this.endpoint("/ws");
    url.protocol = url.protocol.replace(/^http/, "ws");
    url.search = new URLSearchParams({
      room: roomId,
      seat: String(seat),
      token: seatToken,
      version: this.version,
      ...entry,
    }).toString();
    return url.href;
  }

  private endpoint(path: string, serverBase = this.getServerBase()): URL {
    return new URL(`${serverBase.replace(/\/+$/, "")}${path}`);
  }

  private async checkVersionAt(serverBase: string, signal?: AbortSignal): Promise<void> {
    const response = await this.fetch(this.endpoint("/health", serverBase).href, {
      method: "GET",
      cache: "no-store",
      signal,
    });
    signal?.throwIfAborted();
    if (!response.ok)
      throw new LobbyHttpError(response.status, `服务器连接失败(HTTP ${response.status})`);
    const reply: unknown = await response.json();
    if (!isObject(reply) || reply.ok !== true) throw new Error("服务器未确认就绪");
    const serverVersion =
      typeof reply.version === "string" && reply.version !== "" ? reply.version : null;
    if (serverVersion !== this.version) throw new LobbyVersionError(this.version, serverVersion);
  }

  private async admit(path: string, body: object, signal?: AbortSignal): Promise<RoomJoinReply> {
    const serverBase = this.getServerBase();
    await this.checkVersionAt(serverBase, signal);
    signal?.throwIfAborted();
    return readRoomReply(await this.post(path, body, serverBase, signal));
  }

  private async post(
    path: string,
    body: object,
    serverBase?: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const response = await this.fetch(this.endpoint(path, serverBase).href, {
      method: "POST",
      headers: { "content-type": "application/json", [LOBBY_VERSION_HEADER]: this.version },
      body: JSON.stringify(body),
      signal,
    });
    const failure = `服务器连接失败(HTTP ${response.status})`;
    let reply: unknown;
    try {
      reply = await response.json();
    } catch (cause) {
      throw new LobbyHttpError(response.status, failure, { cause });
    }
    if (!isObject(reply)) throw new LobbyHttpError(response.status, failure);
    if (!response.ok || reply.ok !== true) {
      const reason = typeof reply.error === "string" ? reply.error : failure;
      throw new LobbyHttpError(response.status, reason);
    }
    return reply;
  }
}

/** 房间操作只发请求，换图和开局由连接下行驱动。重连会换发令牌，须在每次请求时取凭证。 */
export class RoomManagement {
  constructor(
    private readonly api: LobbyApi,
    private readonly credentials: () => RoomManagementCredentials,
  ) {}

  readonly pickMap = async (mapId: string) => this.api.pickMap(this.credentials(), mapId);
  readonly setBotSeat = async (seat: number, bot: boolean) =>
    this.api.setBotSeat(this.credentials(), seat, bot);
  readonly startGame = async () => this.api.startGame(this.credentials());
  readonly dismissRoom = async () => this.api.dismissRoom(this.credentials());
}
