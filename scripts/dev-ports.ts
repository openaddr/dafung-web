// 按工作区名为单次成本探针的静态预览派生稳定端口。
function hashWs(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const STATIC_PREVIEW_BASE = 4100;

export function staticPreviewPort(ws: string): number {
  return STATIC_PREVIEW_BASE + (hashWs(ws) % 60);
}
