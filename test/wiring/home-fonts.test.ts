import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { MOBILE_VIEWPORTS } from "../../scripts/mobile-viewports";

// 站酷小薇的四个字形是实心方块。范围声明无效会让整个分片参与选字。
const squares = Array.from("回圃圄圊", (ch) => ch.codePointAt(0)!);

function checkXiaoweiRange(range: string) {
  const part = /^U\+([\da-f]{1,6})(?:-([\da-f]{1,6}))?$/iu.exec(range);
  if (!part) throw new Error(`站酷小薇的字符范围无效 ${range}`);
  const first = Number.parseInt(part[1], 16);
  const last = part[2] === undefined ? first : Number.parseInt(part[2], 16);
  for (const code of squares) {
    if (code >= first && code <= last)
      throw new Error(`站酷小薇的 ${range} 包含方块字「${String.fromCodePoint(code)}」`);
  }
}

test("启动时已登记离线字族，站酷小薇的分片不接管四个方块字", async () => {
  const url = "http://tauri.localhost";
  const client = new URL("../../apps/client/", import.meta.url);
  const win = new Window({
    ...MOBILE_VIEWPORTS.standard,
    url,
    settings: {
      enableCSSFileLoading: true,
      fetch: { virtualServers: [{ url, directory: new URL("public/", client).pathname }] },
    },
  });
  try {
    // 只解析真实入口的初始样式，不执行 onload，也不以 happy-dom 代测 WebView 字形。
    win.document.write(await Bun.file(new URL("public/index.html", client)).text());
    await win.happyDOM.waitUntilComplete();
    const families = new Set<string>();
    for (const link of win.document.querySelectorAll("link")) {
      if (link.rel !== "stylesheet" || !win.matchMedia(link.media).matches) continue;
      for (const rule of link.sheet!.cssRules) {
        if (!(rule instanceof win.CSSFontFaceRule)) continue;
        families.add(rule.style.fontFamily);
        if (rule.style.fontFamily === '"ZCOOL XiaoWei"') {
          for (const range of rule.style.getPropertyValue("unicode-range").split(","))
            checkXiaoweiRange(range.trim());
        }
      }
    }
    const tokens = await Bun.file(new URL("src/app/styles/tokens.css", client)).text();
    for (const role of ["title", "brush", "wenkai", "deco"]) {
      const [, family] = tokens.match(new RegExp(`--font-${role}:\\s*([^,]+)`))!;
      expect(families).toContain(family);
    }
  } finally {
    await win.happyDOM.close();
  }
});
