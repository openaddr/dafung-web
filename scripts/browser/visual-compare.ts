// 明确请求页面观察、截图对比或浏览器复现时的一次性辅助(ADR-0065),不接入验证门槛。
// 比较指定 tag 与当前工作树。每个场景保留 844×390 横屏原图与上下对照图。
// 用法:bun run visual:compare [--tag vX.Y.Z];缺省取最新 v* tag。
// tag 侧在工作区 tmp 快照中构建并以 :4330 预览,当前侧构建后以 :4331 预览。
//
// 场景:主页、单机设置、对局静帧、终局。对局经 UI 开局,parkMyTurn 停靠后冻结时钟;
// 冻结不拦同步命令链,因此须复核停靠态。终局经 armGameOver 布置暂停的客户端副本,
// 造态失败报告 exit 3 并保留前三场景。
// 确定性输入:固定 seed、clockPause、reducedMotion、禁用截图动画、
// fonts.ready 与双 rAF;两侧各用独立 context,避免 localStorage 残留。
// 上为 tag、下为工作树，差异由人工判读。
// 产出:tmp/visual-compare/<tag>/NN-<场景名>.png 与控制台 sha256。
// 退出码:0=四场景齐,3=终局造态失败,1=硬失败。
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import type { GameSnapshot } from "@app/store/gameStore";
import { type Browser, type Page, chromium } from "playwright-core";
import { previewClient } from "../client-preview";
import { MOBILE_CONTEXT_OPTIONS } from "./mobile-context";

const PORT_TRUTH = 4330;
const PORT_CURRENT = 4331;
const SEED = 1486;
const VIEWPORT = MOBILE_CONTEXT_OPTIONS.viewport;

// testid 字面量(随各 testids.ts 注记同步;两侧 tag 使用同一驱动):
// home/setup: src/app/screens/home/testids.ts、src/app/screens/setup/testids.ts;
// 对局/终局: src/app/screens/game/testids.ts、src/app/screens/game/scroll/testids.ts。
const TID = {
  homeScreen: "home-screen",
  homeSolo: "home-solo",
  setupScreen: "solo-setup-screen",
  startGame: "start-game",
  confirmCapitalOk: "confirm-capital-ok",
  treasureSkip: "scroll-treasure-skip",
  reactionDecline: "reaction-decline",
  victoryScreen: "victory-screen",
};

const tagArg = (() => {
  const i = process.argv.indexOf("--tag");
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const inline = process.argv.find((a) => a.startsWith("--tag="));
  if (inline) return inline.slice("--tag=".length);
  return null;
})();

const cwd = process.cwd();
const tag = tagArg ?? (await $`git tag -l 'v*' --sort=-v:refname`.text()).split("\n")[0];
if (!/^v\d+\.\d+\.\d+(?:-android)?$/.test(tag)) throw new Error(`发版标签无效 ${tag}`);
const outDir = join(cwd, "tmp", "visual-compare", tag);
mkdirSync(outDir, { recursive: true });
const wt = mkdtempSync(join(outDir, "source-"));
try {
  await $`git archive ${"refs/tags/" + tag} | tar -xf - -C ${wt}`;
  await $`bun install --frozen-lockfile`.cwd(wt);
  await $`bun run build`.cwd(wt);
  await $`bun run build`;
  using serverTruth = previewClient(wt, PORT_TRUTH);
  using serverCurrent = previewClient(cwd, PORT_CURRENT);
  await using browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  await compare(browser, serverTruth.url.href, serverCurrent.url.href);
} finally {
  rmSync(wt, { recursive: true });
}

async function compare(browser: Browser, truthUrl: string, currentUrl: string) {
  /** 读当前 store 的全量快照。 */
  const snap = (page: Page) => page.evaluate(() => window.__dafung!.snapshot()!);
  const waitFxIdle = (page: Page) =>
    page.waitForFunction(() => !window.__dafung!.controller()!.fxBusy, undefined, {
      timeout: 20_000,
      polling: 100,
    });
  const fontsReady = (page: Page) => page.evaluate(() => document.fonts.ready);
  /** 双 rAF:等布局与绘制沉降(确定性闸,非盲睡)。 */
  const twoFrames = (page: Page) =>
    page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  async function shot(page: Page, path: string) {
    await fontsReady(page);
    await twoFrames(page);
    await page.screenshot({ path, animations: "disabled", scale: "css" });
    console.log("shot ->", path);
  }

  const park = (s: GameSnapshot) =>
    s.phase === "Playing" &&
    s.activeIndex === 0 &&
    s.decisionOwner === 0 &&
    s.turnPhase.startsWith("Awaiting");

  /** 人类自身回合 Awaiting 停靠后冻结时钟:
   *  轮询体内代发「暂不交易/不用」两类 bot 回合询问窗,停靠即冻结后复核——冻结 gap 内被
   *  同步链推走则解冻续等下一拍。锦囊「不出」不放行(AwaitingJinnang 本身是合法停靠)。 */
  async function parkMyTurn(page: Page, timeoutMs = 90_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (Date.now() > deadline)
        throw new Error(`parkMyTurn:${timeoutMs}ms 内未停到人类自身回合 Awaiting 态`);
      for (const tid of [TID.treasureSkip, TID.reactionDecline]) {
        const el = page.getByTestId(tid);
        if (await el.isVisible()) {
          await el.tap({ timeout: 2_000 });
        }
      }
      if (park(await snap(page))) {
        await page.evaluate(() => window.__dafung!.clockPause());
        if (park(await snap(page))) return;
        await page.evaluate(() => window.__dafung!.clockResume());
      }
      await page.waitForTimeout(150);
    }
  }

  /** 一侧四场景采集,返回 { gameoverError } —— 终局屏造态失败不炸整轮(降级三场景)。 */
  async function captureSide(url: string, sideDir: string) {
    mkdirSync(sideDir, { recursive: true });
    const ctx = await browser.newContext({
      ...MOBILE_CONTEXT_OPTIONS,
      deviceScaleFactor: 2,
      reducedMotion: "reduce", // M-9 静态口径,常驻氛围动画钉死(见头注确定性段)
    });
    const page = await ctx.newPage();
    // 演出加速 + 调试桥门禁键(单源 src/app/fx/timings.ts;字面量
    // 随 shot.ts 注记同步)。
    await page.addInitScript(() => localStorage.setItem("dafung-e2e-time-scale", "0.25"));
    await page.addInitScript(() => localStorage.setItem("dafung-e2e-debug-bridge", "1"));

    // ① 主页
    await page.goto(`${url}?seed=${SEED}`);
    await page.getByTestId(TID.homeScreen).waitFor({ timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await shot(page, join(sideDir, "01-home.png"));

    // ② 单机设置屏
    await page.getByTestId(TID.homeSolo).tap();
    await page.getByTestId(TID.setupScreen).waitFor({ timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await shot(page, join(sideDir, "02-setup.png"));

    // ③ 对局静帧:UI 旅程开局(同 shot.ts enterGame 三步)→ 停靠冻结
    await page.getByTestId(TID.startGame).tap();
    await page.locator(".bv-tile.bv-selectable").first().waitFor({ timeout: 30_000 });
    await page.locator(".bv-tile.bv-selectable").first().tap();
    await page.getByTestId(TID.confirmCapitalOk).waitFor({ timeout: 15_000 });
    await page.getByTestId(TID.confirmCapitalOk).tap();
    await parkMyTurn(page);
    await waitFxIdle(page);
    await shot(page, join(sideDir, "03-game.png"));

    // ④ 终局屏：在暂停的客户端副本种植富甲天下胜局，供截图对照。
    let gameoverError = null;
    try {
      await waitFxIdle(page);
      await page.evaluate(() => {
        const bridge = window.__dafung!;
        bridge.plant({ kind: "armGameOver", winnerSeat: 0, reason: "TargetNetWorth" });
        bridge.sync();
      });
      await page.getByTestId(TID.victoryScreen).waitFor({ timeout: 15_000 });
      await waitFxIdle(page);
      await shot(page, join(sideDir, "04-gameover.png"));
    } catch (e) {
      gameoverError = String(e).slice(0, 500);
    }
    await ctx.close();
    return { gameoverError };
  }

  /** 在移动视口中滚读两个画面。图片路径相对 outDir。 */
  async function compose(sceneName: string, truthRel: string, currentRel: string, outPng: string) {
    const htmlPath = join(outDir, "_compose.html");
    writeFileSync(
      htmlPath,
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { margin:0; background:#1c1a17; color:#e8dfcf; font:16px/1.4 system-ui,sans-serif; }
  h1 { margin:0; padding:8px 12px; font-size:20px; }
  figure { margin:0; }
  figcaption { padding:5px 12px; color:#b9ad97; }
  img { display:block; width:100%; height:auto; }
</style>
<body>
<h1>${sceneName}</h1>
<figure>
  <figcaption>上一版 ${tag}</figcaption>
  <img width="${VIEWPORT.width}" height="${VIEWPORT.height}" src="./${truthRel}" alt="上一版画面">
</figure>
<figure>
  <figcaption>当前工作树</figcaption>
  <img width="${VIEWPORT.width}" height="${VIEWPORT.height}" src="./${currentRel}" alt="当前版画面">
</figure>
</body>`,
    );
    const ctx = await browser.newContext(MOBILE_CONTEXT_OPTIONS);
    const page = await ctx.newPage();
    await page.goto(`file:///${htmlPath.replace(/\\/g, "/")}`);
    await page.waitForFunction(() =>
      [...document.images].every((i) => i.complete && i.naturalWidth > 0),
    );
    await page.screenshot({ path: outPng, fullPage: true, animations: "disabled", scale: "css" });
    await ctx.close();
    rmSync(htmlPath);
  }

  console.log(`[visual-compare] 采集真值侧(${tag})…`);
  const truth = await captureSide(truthUrl, join(outDir, "side-truth"));
  console.log("[visual-compare] 采集当前侧(工作树)…");
  const current = await captureSide(currentUrl, join(outDir, "side-current"));

  const scenes = [
    ["01-home", "主页"],
    ["02-setup", "设置屏"],
    ["03-game", "对局静帧(停靠冻结)"],
    ["04-gameover", "终局屏（客户端副本种植）"],
  ];
  const report = [];
  const degraded = truth.gameoverError != null || current.gameoverError != null;
  for (const [id, label] of scenes) {
    if (id === "04-gameover" && degraded) continue;
    const outPng = join(outDir, `${id}.png`);
    await compose(
      label,
      join("side-truth", `${id}.png`),
      join("side-current", `${id}.png`),
      outPng,
    );
    const h = createHash("sha256").update(readFileSync(outPng)).digest("hex");
    report.push(`${id}.png  sha256=${h}\n          ${outPng}`);
  }
  for (const line of report) console.log(line);

  if (degraded) {
    console.error(
      `\n[visual-compare][WARN] 终局屏造态失败,降级三场景——上报如下:\n  真值侧: ${truth.gameoverError}\n  当前侧: ${current.gameoverError}`,
    );
    process.exitCode = 3;
  } else {
    console.log(`\n[visual-compare] 完成:四场景移动端对照图已落盘 ${outDir}`);
  }
}
