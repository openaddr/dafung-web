import { parseArgs } from "node:util";
import { RoomError } from "@dafung/core/room/room";
import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { createMcpPlayerServer } from "./mcp-player-tools";
import { McpTestRooms } from "./mcp-test-rooms";

const PORT = 4380;
const MCP_PATH = "/mcp";
const allowedHosts = localhostAllowedHostnames();
const allowedOrigins = localhostAllowedOrigins();

export async function serveMcpPlayerHttp(port = PORT) {
  const rooms = new McpTestRooms();
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  let closing: Promise<void> | undefined;

  async function initialize(req: Request) {
    const disconnectSeats = new Map<string, () => void>();
    let ended = false;
    const mcp = createMcpPlayerServer(rooms, {
      assertOpen() {
        if (ended) throw new RoomError(404, "MCP 会话已终止");
      },
      attachSeat({ roomId, seat }, disconnect) {
        disconnectSeats.set(`${roomId}:${seat}`, disconnect);
      },
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized(id): void | Promise<void> {
        if (closing !== undefined) return transport.close();
        sessions.set(id, transport);
      },
      onsessionclosed(id) {
        sessions.delete(id);
        ended = true;
        // 已在执行的工具先完成，排队中的旧会话调用会在进房前报错。
        return rooms.run(() => {
          for (const disconnect of disconnectSeats.values()) disconnect();
          disconnectSeats.clear();
        });
      },
    });
    try {
      await mcp.connect(transport);
      return await transport.handleRequest(req);
    } finally {
      if (transport.sessionId === undefined) await mcp.close();
    }
  }

  let server: Bun.Server<undefined>;
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch(req, server) {
        if (new URL(req.url).pathname !== MCP_PATH) return new Response(null, { status: 404 });
        const invalidHost = hostHeaderValidationResponse(req, allowedHosts);
        if (invalidHost !== undefined) return invalidHost;
        const invalidOrigin = originValidationResponse(req, allowedOrigins);
        if (invalidOrigin !== undefined) return invalidOrigin;

        const id = req.headers.get("mcp-session-id");
        if (id === null) return initialize(req);
        const transport = sessions.get(id);
        if (transport === undefined)
          return Response.json(
            { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } },
            { status: 404 },
          );
        // GET 事件流和 POST 工具等待由 MCP 自己管理时限。
        if (req.method === "GET" || req.method === "POST") server.timeout(req, 0);
        return transport.handleRequest(req);
      },
    });
  } catch (error) {
    await rooms.close();
    throw error;
  }

  async function shutdown() {
    try {
      await Promise.all([server.stop(true), ...[...sessions.values()].map((one) => one.close())]);
    } finally {
      sessions.clear();
      await rooms.close();
    }
  }

  return {
    url: new URL(MCP_PATH, server.url),
    close: () => (closing ??= shutdown()),
  };
}

if (import.meta.main) {
  const {
    values: { port },
  } = parseArgs({ options: { port: { type: "string", default: String(PORT) } } });
  if (!/^\d+$/.test(port) || Number(port) > 65_535)
    throw new Error("--port 须为 0 至 65535 的整数");

  const http = await serveMcpPlayerHttp(Number(port));
  console.log(`[mcp-player-http] ${http.url.href}`);

  async function stop() {
    try {
      await http.close();
    } catch (error) {
      console.error("[mcp-player-http] 清理测试房失败", error);
      process.exitCode = 1;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
