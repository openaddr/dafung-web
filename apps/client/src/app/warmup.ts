// 首页只抢先解码手册首组。对局图片与查阅画心按公开目录分批准备，不读取持牌。
import { SKILLS, isActiveSkill } from "@dafung/core/engine/skills";
import { CITY_ART_URLS } from "@app/components/board/city-art";
import { cardImage } from "@app/components/card/card-image";
import { JINNANG_ART_URLS } from "@app/components/card/jinnang-art";
import { SKILL_ART_URLS, skillCardArt } from "@app/components/card/skill-card-art";
import { TREASURE_ART_URLS, TREASURE_CATALOG_ART_URLS } from "@app/components/card/treasure-art";

// 锦囊和珍宝共用的图集只需解码一次。地形和城楼由准备页按真实棋盘所需的格式加载。
const CARD_URLS = [...new Set([...JINNANG_ART_URLS, ...SKILL_ART_URLS, ...TREASURE_ART_URLS])];
const TEXTURE_URLS = [
  CITY_ART_URLS.table,
  ...TREASURE_CATALOG_ART_URLS,
  "/assets/textures/texture-zhulin.webp",
  "/assets/textures/texture-gongxian-shanshui.webp",
];

function nextIdle(): Promise<void> {
  return new Promise((resolve) => window.requestIdleCallback(() => resolve()));
}

// 每次空闲只交一小批给 WebView。若已起兵，先让出解码队列给首张底图和城楼。
async function decodeBatches(urls: readonly string[], load: (url: string) => unknown) {
  const batchSize = 4;
  for (let i = 0; i < urls.length; i += batchSize) {
    if (i > 0) await nextIdle();
    await Promise.all(urls.slice(i, i + batchSize).map(load));
  }
}

export function warmupCardImages() {
  return decodeBatches(CARD_URLS, cardImage);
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
  await nextIdle();
  await Promise.all([import("@app/screens/game/GameScreen"), warmupCardImages()]);
  await nextIdle();
  await decodeBatches(TEXTURE_URLS, async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
  });
}

const sessions = new WeakSet<Document>();

/** 同一启动会话从对局返回或重复挂载首页时不再发起预热。 */
export function startWarmup(): void {
  if (navigator.webdriver || sessions.has(document)) return;
  sessions.add(document);
  void warmup().catch((err: unknown) => {
    console.warn("[warmup] 资产预热中断:", err);
  });
}
