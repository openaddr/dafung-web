import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createMcpPlayerServer } from "./mcp-player-tools";
import { McpTestRooms } from "./mcp-test-rooms";

const rooms = new McpTestRooms();
const transport = new StdioServerTransport();
serveStdio(() => createMcpPlayerServer(rooms), { transport });

// MCP 协议探测可能替换临时实例，测试房保留到 stdio 传输关闭。
const closeSession = transport.onclose;
transport.onclose = () => {
  closeSession?.();
  void rooms.close().catch((error) => {
    console.error("[mcp-player] 清理测试房失败", error);
    process.exitCode = 1;
  });
};
