import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { MOBILE_VIEWPORTS } from "../../scripts/mobile-viewports";

test("启动入口首次应用屏幕样式时，题字、按钮、正文和城名的离线字族已经登记", async () => {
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
        if (rule instanceof win.CSSFontFaceRule) families.add(rule.style.fontFamily);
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
