// 仅供用户明确要求的单次浏览器辅助。先在仓库根目录运行 bun run browser:setup 和 bun run build。
// 临时脚本放在 tmp/，使用后关闭会话。种植操作见 @dafung/core/engine/planter。
//   import { openShotSession } from "../scripts/browser/shot";
//   const session = await openShotSession({ port: 5301 });
//   try {
//     await session.enterGame(49);
//     await session.plant({ kind: "giveJinnang", seat: 0, cards: ["兵粮寸断"] });
//     await session.shot("tmp/ui-shots/full.png");
//   } finally {
//     await session.close();
//   }
// 拍对局静帧先等演出排空，暂停时钟后再核对局面。已发出的动作和卷轴挂载仍可能继续。
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PlantOp } from "@dafung/core/engine/planter";
import { type Browser, type ViewportSize, chromium } from "playwright-core";
import { previewClient } from "../client-preview";
import { MOBILE_CONTEXT_OPTIONS, requireMobileViewport } from "./mobile-context";

export async function openShotSession({
  port = 5300,
  viewport = MOBILE_CONTEXT_OPTIONS.viewport,
  deviceScaleFactor = 2,
  /** 建局后等待的卷轴 testid(如 "scroll-jinnang";不等待传 null)。 */
  waitScroll = null,
}: {
  port?: number;
  viewport?: ViewportSize;
  deviceScaleFactor?: number;
  waitScroll?: string | null;
} = {}) {
  requireMobileViewport(viewport);
  const server = previewClient(process.cwd(), port);
  const url = server.url.href;
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
    const ctx = await browser.newContext({
      ...MOBILE_CONTEXT_OPTIONS,
      viewport,
      deviceScaleFactor,
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 300)));
    await page.addInitScript(() => localStorage.setItem("dafung-e2e-time-scale", "0.25")); // 加速演出
    // 调试桥门禁键(单源 apps/client/src/app/fx/timings.ts E2E_DEBUG_BRIDGE_KEY;字面量随其注记同步):
    // preview 服务的是生产构建,无此键 window.__dafung 不注册,plant/seedSolo 依赖的钩子全哑。
    await page.addInitScript(() => localStorage.setItem("dafung-e2e-debug-bridge", "1"));

    return {
      page,
      /** 整页或元素级截图(path 目录自动建;locator 给 CSS 选择器串)。 */
      async shot(path: string, locator: string | null = null) {
        requireMobileViewport(page.viewportSize());
        mkdirSync(dirname(path), { recursive: true });
        if (locator) await page.locator(locator).screenshot({ path, scale: "css" });
        else await page.screenshot({ path, scale: "css" });
        console.log("shot ->", path);
      },
      /** 走到对局中:选都确认落定(可再等首个决策卷轴)。 */
      async enterGame(seed: number | null = 49) {
        await page.goto(seed != null ? `${url}?seed=${seed}` : url);
        await page.getByTestId("home-screen").waitFor();
        await page.getByTestId("home-solo").tap();
        await page.getByTestId("start-game").tap();
        await page.locator(".bv-tile.bv-selectable").first().waitFor({ timeout: 30000 });
        await page.locator(".bv-tile.bv-selectable").first().tap();
        await page.getByTestId("confirm-capital-ok").waitFor({ timeout: 15000 });
        await page.getByTestId("confirm-capital-ok").tap();
        if (waitScroll) await page.getByTestId(waitScroll).waitFor({ timeout: 15000 });
        await page.evaluate(() => document.fonts.ready);
      },
      /** 和无浏览器测试使用同一组可序列化种植指令。 */
      async plant(op: PlantOp) {
        await page.evaluate((o) => {
          const d = window.__dafung!;
          d.plant(o);
          d.sync();
        }, op);
      },
      async close() {
        await Promise.all([browser!.close(), server.stop(true)]);
      },
    };
  } catch (error) {
    await Promise.all([browser?.close(), server.stop(true)]);
    throw error;
  }
}
