import { buildingBitmap, rasterizeCity } from "./board-raster";
import type { CityScene } from "./city-scene";
import { buildingAppearanceKey } from "./tile-building";

interface Finished {
  scale: number;
  image: HTMLImageElement;
}

interface Sprite {
  ready?: Finished;
  pending?: { scale: number; image: Promise<HTMLImageElement> };
}

// 普通无主成片不含城名、序号、席位和触区，同页再战每档只留一张最高清的。
const vacantByPage = new WeakMap<Document, Map<string, Finished>>();
function vacantSprites() {
  let vacant = vacantByPage.get(document);
  if (!vacant) {
    vacant = new Map();
    vacantByPage.set(document, vacant);
  }
  return vacant;
}

// 容得下关中图整盘和最近几次交接。每种外观只保留最高精度的成片和在途请求。
const MAX_SPRITES = 32;

export class CitySprites {
  private readonly sprites = new Map<string, Sprite>();
  private readonly vacant = vacantSprites();

  clear() {
    this.sprites.clear();
  }

  private recent(key: string) {
    const sprite = this.sprites.get(key);
    if (sprite) {
      this.sprites.delete(key);
      this.sprites.set(key, sprite);
    }
    return sprite;
  }

  ready(key: string, scale: number) {
    const sprite = this.recent(key);
    const ready = sprite ? sprite.ready : this.vacant.get(key);
    return ready && ready.scale >= scale ? ready.image : null;
  }

  keepVacant(key: string, scale: number, image: HTMLImageElement) {
    const current = this.vacant.get(key);
    if (!current || current.scale < scale) this.vacant.set(key, { scale, image });
  }

  prepare(
    art: { keys: string[]; entries: [string, CityScene][] },
    source: SVGGElement,
    scale: number,
    gameId?: string,
  ) {
    const batch = new Map<string, HTMLImageElement | Promise<HTMLImageElement>>();
    art.entries.forEach(([key, city], index) => {
      let sprite = this.recent(key);
      if (!sprite) {
        sprite = { ready: this.vacant.get(key) };
        this.sprites.set(key, sprite);
      }
      if (sprite.ready && sprite.ready.scale >= scale) batch.set(key, sprite.ready.image);
      else if (sprite.pending && sprite.pending.scale >= scale)
        batch.set(key, sprite.pending.image);
      else {
        const vector = source.children[index] as SVGGElement;
        batch.set(key, this.load(sprite, city, vector, scale, gameId));
      }
    });
    // 本批全部命中后再淘汰，避免前面的新外观挤掉后面即将复用的贴图。
    while (this.sprites.size > MAX_SPRITES) this.sprites.delete(this.sprites.keys().next().value!);
    return art.keys.map((key) => batch.get(key)!);
  }

  private load(
    sprite: Sprite,
    city: CityScene,
    source: SVGGElement,
    scale: number,
    gameId?: string,
  ) {
    if (source.getAttribute("data-city-art") !== String(city.tile.index))
      throw new Error("城池贴图与盘面状态顺序不一致");
    const appearance = { tier: city.tier, ownerColorIndex: city.state.ownerColorIndex };
    const building = buildingBitmap(buildingAppearanceKey(appearance), source, gameId);
    const image = rasterizeCity(source, building, appearance, scale, gameId)
      .then((result) => {
        if (!sprite.ready || sprite.ready.scale < scale) sprite.ready = { scale, image: result };
        return result;
      })
      .finally(() => {
        // 更高清的请求可以先完成。迟到的成功或失败都不能撤掉后来的请求。
        if (sprite.pending?.image === image) delete sprite.pending;
      });
    sprite.pending = { scale, image };
    return image;
  }
}
