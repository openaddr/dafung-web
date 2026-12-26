// 按工作区名为静态预览和联机测试派生稳定的端口偏移。不同工作区可能碰到同一偏移。
function hashWs(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** workspace 名 → 端口偏移(0-59):各族端口 = 各自基址 + 本偏移。 */
function wsPortOffset(ws: string): number {
  return hashWs(ws) % 60;
}

// 基址:各族端口段互不重叠,族内两端口(4280/4281)保持历史 1 间隔——同 workspace
// 的 cmd-error 与 protocol-online 两测试同跑时各占一口,不互撞。
const STATIC_PREVIEW_BASE = 4100; // 单次成本探针
const CMD_ERROR_TEST_BASE = 4280; // test/online/server-cmd-error 真 server(#1181)
const PROTOCOL_TEST_BASE = 4281; // test/online/protocol-online 真 server(#1181)

export function staticPreviewPort(ws: string): number {
  return STATIC_PREVIEW_BASE + wsPortOffset(ws);
}
export function cmdErrorTestPort(ws: string): number {
  return CMD_ERROR_TEST_BASE + wsPortOffset(ws);
}
export function protocolTestPort(ws: string): number {
  return PROTOCOL_TEST_BASE + wsPortOffset(ws);
}
