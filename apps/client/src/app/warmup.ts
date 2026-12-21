// 首页只抢先解码手册首组。上屏后按公开目录优先准备锦囊，不读取持牌。
import { SKILLS, isActiveSkill } from "@dafung/core/engine/skills";
import { CITY_ART_URLS } from "@app/components/board/city-art";
import { cardImage } from "@app/components/card/card-image";
import { JINNANG_ART_URLS } from "@app/components/card/jinnang-art";
import { SKILL_ART_URLS, skillCardArt } from "@app/components/card/skill-card-art";
import { TREASURE_ART_URLS, TREASURE_CATALOG_ART_URLS } from "@app/components/card/treasure-art";

// 预热和起兵复用同一个 Promise，避免点按后再次等待动态导入的调度。
function preload<T>(load: () => Promise<T>) {
  let pending: Promise<T>;
  return () => (pending ??= load());
}

export const loadLocalController = preload(() => import("@app/controllers/local"));
export const loadGameScreen = preload(async () => ({
  default: (await import("@app/screens/game/GameScreen")).GameScreen,
}));

const MAX_IMAGES = 4;
// 共用图集随锦囊准备。地形和城楼由准备页按真实棋盘所需的格式加载。
const OTHER_CARD_URLS = [...SKILL_ART_URLS, ...TREASURE_ART_URLS].filter(
  (url) => !JINNANG_ART_URLS.includes(url),
);
const TEXTURE_URLS = [
  CITY_ART_URLS.table,
  ...TREASURE_CATALOG_ART_URLS,
  "/assets/textures/texture-zhulin.webp",
  "/assets/textures/texture-gongxian-shanshui.webp",
];

function nextIdle(): Promise<void> {
  return new Promise((resolve) => window.requestIdleCallback(() => resolve()));
}

// 查阅图稿每次空闲只交一小批给 WebView，给首张底图和城楼留出解码时间。
async function decodeWhenIdle(urls: readonly string[], load: (url: string) => unknown) {
  for (let i = 0; i < urls.length; i += MAX_IMAGES) {
    await nextIdle();
    await Promise.all(urls.slice(i, i + MAX_IMAGES).map(load));
  }
}

export async function warmupCardImages() {
  // 快速进局时可能一直没有空闲。每解完一张就从同一个公开目录取下一张。
  const remaining = JINNANG_ART_URLS.values();
  async function decodeJinnang() {
    for (const url of remaining) await cardImage(url);
  }
  await Promise.all(Array.from({ length: MAX_IMAGES }, decodeJinnang));
  await decodeWhenIdle(OTHER_CARD_URLS, cardImage);
}

/** 手册先展示主动技。在首页字画加载期间就准备好，不阻塞入口。 */
export async function prepareManualCover() {
  await Promise.all(SKILLS.filter(isActiveSkill).map(({ id }) => cardImage(skillCardArt(id).src)));
}

async function warmup() {
  // #1273 空闲回调可能早于上屏。首页首画后才执行对局代码，避免推迟可操作时刻。
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  await Promise.all([nextIdle().then(loadGameScreen), warmupCardImages()]);
  await decodeWhenIdle(TEXTURE_URLS, async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
  });
}

const sessions = new WeakSet<Document>();

/** 同一启动会话只准备一次，切屏、归座与重挂都复用原图。 */
export function startWarmup(): void {
  if (navigator.webdriver || sessions.has(document)) return;
  sessions.add(document);
  void warmup().catch((err: unknown) => {
    console.warn("[warmup] 资产预热中断:", err);
  });
}
