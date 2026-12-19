import { CITY_ART_CELL, CITY_ART_URLS, cityBuildingBox } from "./city-art";
import { CITY_ART_BOX, TILE_SCALE, cityOpacity, type CityScene } from "./city-scene";
import type { CityCenters, ViewBox, fitBoardViewport } from "./board-viewport";
import { paintRoads } from "./StaticLayers";

const SVG_NS = "http://www.w3.org/2000/svg";
const sceneImages = new Map<string, Promise<string>>();
const terrains = new WeakMap<Document, Promise<HTMLImageElement>>();

async function inlineImage(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("棋盘素材 " + url + " 加载失败（" + response.status + "）");
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function pictureDocument(box: ViewBox, width: number, height: number) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", [box.x, box.y, box.w, box.h].join(" "));
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("preserveAspectRatio", "none");
  return svg;
}

export function canvasContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("棋盘绘制需要 Canvas 2D");
  return context;
}

async function rasterize(xml: string, width: number, height: number) {
  const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvasContext(canvas).drawImage(image, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// 被序列化的 SVG 只能读取内嵌图片。准备页和城楼首次合成都取同一份内嵌图册。
function sceneImage(href: string) {
  let data = sceneImages.get(href);
  if (data === undefined) {
    data = inlineImage(href).catch((error) => {
      sceneImages.delete(href);
      throw error;
    });
    sceneImages.set(href, data);
  }
  return data;
}

async function inlineRasterImages(source: SVGSVGElement) {
  await Promise.all(
    Array.from(source.querySelectorAll("image, feImage"), async (element) => {
      const href = element.getAttribute("href");
      if (href === null) throw new Error("棋盘图稿缺少素材路径");
      element.setAttribute("href", await sceneImage(href));
    }),
  );
}

export function decodeTerrain() {
  const page = document;
  const cached = terrains.get(page);
  if (cached) return cached;
  const image = new Image();
  image.src = CITY_ART_URLS.terrain;
  const loading = image.decode().then(
    () => image,
    (error) => {
      terrains.delete(page);
      throw error;
    },
  );
  terrains.set(page, loading);
  return loading;
}

// 四档和各席色最多 36 种，与城名、等级、取景和设备像素比无关。
const buildings = new Map<string, Promise<HTMLCanvasElement>>();
const stamps = new WeakMap<HTMLCanvasElement, string>();

export function buildingBitmap(key: string, art: SVGElement) {
  const cached = buildings.get(key);
  if (cached) return cached;
  const source = art.querySelector<SVGSVGElement>("[data-city-building]");
  if (!source) throw new Error("缺少城楼图稿 " + key);
  const preparing = rasterizeBuilding(source).catch((error) => {
    if (buildings.get(key) === preparing) buildings.delete(key);
    throw error;
  });
  buildings.set(key, preparing);
  return preparing;
}

export function clearBuildingBitmaps() {
  buildings.clear();
}

/** 缩略图直接嵌入底板使用的原寸合成片，换主不会分开缩放屋檐和城墙。 */
export function buildingStamp(bitmap: HTMLCanvasElement) {
  const cached = stamps.get(bitmap);
  if (cached) return cached;
  const stamp = bitmap.toDataURL("image/png");
  stamps.set(bitmap, stamp);
  return stamp;
}

async function rasterizeBuilding(source: SVGSVGElement) {
  const svg = source.cloneNode(true) as SVGSVGElement;
  const { width, height } = CITY_ART_CELL;
  await inlineRasterImages(svg);
  return rasterize(new XMLSerializer().serializeToString(svg), width, height);
}

/** 读数在输入层按设备像素绘制。首画仍等城名与序号字形，避免换字族闪动。 */
export function loadBoardFonts(cities: readonly CityScene[]) {
  return loadCityNames(cities.map(({ tile }) => tile.name).join(""));
}

async function loadCityNames(names: string) {
  const family = getComputedStyle(document.documentElement).getPropertyValue("--font-deco").trim();
  if (!family) throw new Error("城池缺少字族 --font-deco");
  await document.fonts.load("22px " + family, names + "壹贰叁");
}

/** 选图时只准备公开资源。城况、取景与可交互的候选仍取开局后的真实布局。 */
export async function prepareBoardArt(tiles: readonly { name: string }[]) {
  const start = performance.now();
  await Promise.all([
    decodeTerrain(),
    sceneImage(CITY_ART_URLS.buildings),
    sceneImage(CITY_ART_URLS.roof),
    loadCityNames(tiles.map(({ name }) => name).join("")),
  ]);
  performance.measure("df.map.prepareArt", { start });
}

export async function rasterizeCity(
  source: SVGGElement,
  building: Promise<HTMLCanvasElement>,
  ownerColorIndex: number | null,
  scale: number,
  plinths: Map<string, Promise<HTMLCanvasElement>>,
) {
  const box = CITY_ART_BOX;
  const width = Math.ceil(box.w * scale);
  const height = Math.ceil(box.h * scale);
  const svg = pictureDocument(box, width, height);
  const city = source.cloneNode(true) as SVGGElement;
  city.querySelectorAll("[data-city-building]").forEach((node) => node.remove());
  const back = city.querySelector<SVGGElement>("[data-city-plinth-back]");
  if (back === null || back.children.length === 0) throw new Error("城池贴图缺少台基背层");
  const underlay = pictureDocument(box, width, height);
  underlay.append(back);
  svg.append(city);
  // 背层不含城号、城名和渐变 ID，整份图稿即为同尺度的外观键。
  const serializer = new XMLSerializer();
  const background = serializer.serializeToString(underlay);
  let plinth = plinths.get(background);
  if (!plinth) {
    plinth = rasterize(background, width, height);
    plinths.set(background, plinth);
  }
  const [bitmap, facade, plinthBack] = await Promise.all([
    rasterize(serializer.serializeToString(svg), width, height),
    building,
    plinth,
  ]);
  const context = canvasContext(bitmap);
  context.setTransform(
    width / box.w,
    0,
    0,
    height / box.h,
    (-box.x * width) / box.w,
    (-box.y * height) / box.h,
  );
  const placement = cityBuildingBox(ownerColorIndex);
  // 正面城池图稿、城楼和台基背面依次向后合成。
  context.globalCompositeOperation = "destination-over";
  context.drawImage(facade, placement.x, placement.y, placement.width, placement.height);
  context.drawImage(plinthBack, box.x, box.y, box.w, box.h);
  context.globalCompositeOperation = "source-over";
  return bitmap;
}

export function paintBoard(
  canvas: HTMLCanvasElement,
  viewport: ReturnType<typeof fitBoardViewport>,
  terrain: CanvasImageSource,
  width: number,
  height: number,
  centers: CityCenters,
  cities: readonly CityScene[],
  sprites: readonly (CanvasImageSource | null)[],
) {
  const context = canvasContext(canvas);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  context.drawImage(terrain, 0, 0, width, height);

  const xRatio = width / viewport.width;
  const yRatio = height / viewport.height;
  context.setTransform(
    viewport.scale * xRatio,
    0,
    0,
    viewport.scale * yRatio,
    viewport.x * xRatio,
    viewport.y * yRatio,
  );
  paintRoads(context, centers);
  const box = CITY_ART_BOX;
  const focused = cities.some(({ state }) => state.isCityTarget);
  for (const [index, city] of cities.entries()) {
    const sprite = sprites[index];
    if (sprite === null) continue; // 首次回无主的城在输入层直接显示图稿，旧屋面同拍移除。
    const center = centers[city.tile.index];
    context.globalAlpha = cityOpacity(city, focused);
    context.drawImage(
      sprite,
      center.x + box.x * TILE_SCALE,
      center.y + box.y * TILE_SCALE,
      box.w * TILE_SCALE,
      box.h * TILE_SCALE,
    );
  }
  context.globalAlpha = 1;
}
