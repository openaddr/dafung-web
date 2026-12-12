import { rgba, Theme } from "@dafung/core/engine/theme";
import { CITY_ART_CELL, CITY_ART_URLS, cityBuildingBox } from "./city-art";
import { CITY_ART_BOX, TILE_SCALE, cityOpacity, type CityScene } from "./city-scene";
import type { ViewBox, fitBoardViewport } from "./board-viewport";

const SVG_NS = "http://www.w3.org/2000/svg";
const sceneImages = new Map<string, Promise<string>>();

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

async function rasterize(svg: SVGSVGElement, width: number, height: number) {
  const xml = new XMLSerializer().serializeToString(svg);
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

// 被序列化的 SVG 只能读取内嵌图片，地形与建筑图册按路径共用一次加载。
async function inlineRasterImages(source: SVGSVGElement) {
  await Promise.all(
    Array.from(source.querySelectorAll("image, feImage"), async (element) => {
      const href = element.getAttribute("href");
      if (href === null) throw new Error("棋盘图稿缺少素材路径");
      let data = sceneImages.get(href);
      if (data === undefined) {
        data = inlineImage(href).catch((error) => {
          sceneImages.delete(href);
          throw error;
        });
        sceneImages.set(href, data);
      }
      element.setAttribute("href", await data);
    }),
  );
}

export async function rasterizeTerrain(
  source: SVGGElement,
  viewport: ReturnType<typeof fitBoardViewport>,
  width: number,
  height: number,
) {
  const { scale, x, y } = viewport;
  const box = {
    x: -x / scale,
    y: -y / scale,
    w: viewport.width / scale,
    h: viewport.height / scale,
  };
  const svg = pictureDocument(box, width, height);
  const image = document.createElementNS(SVG_NS, "image");
  image.setAttribute("href", CITY_ART_URLS.terrain);
  image.setAttribute("x", String(box.x));
  image.setAttribute("y", String(box.y));
  image.setAttribute("width", String(box.w));
  image.setAttribute("height", String(box.h));
  image.setAttribute("preserveAspectRatio", "none");
  const roads = source.cloneNode(true) as SVGGElement;
  roads.removeAttribute("display");
  svg.append(image, roads);
  await inlineRasterImages(svg);
  return rasterize(svg, width, height);
}

/** 城楼底片按外观栅格化一次，棋盘缩放和同外观的城池共享。 */
export async function rasterizeBuilding(source: SVGSVGElement) {
  const svg = source.cloneNode(true) as SVGSVGElement;
  const { width, height } = CITY_ART_CELL;
  svg.removeAttribute("x");
  svg.removeAttribute("y");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  await inlineRasterImages(svg);
  return rasterize(svg, width, height);
}

function glyphMatrix(glyph: SVGTextElement, city: SVGGElement): DOMMatrix {
  let matrix = new DOMMatrix();
  for (let node: Element = glyph; node !== city; node = node.parentElement!) {
    if (!node.hasAttribute("transform")) continue;
    const list = (node as SVGGraphicsElement).transform.baseVal;
    let local = new DOMMatrix();
    for (let i = 0; i < list.numberOfItems; i++) local = local.multiply(list.getItem(i).matrix);
    matrix = local.multiply(matrix);
  }
  return matrix;
}

function readGlyphs(source: SVGGElement) {
  const styles = getComputedStyle(document.documentElement);
  return Array.from(source.querySelectorAll("text"), (node) => {
    const family = node.getAttribute("font-family");
    const size = node.getAttribute("font-size");
    const fill = node.getAttribute("fill");
    const anchor = node.getAttribute("text-anchor");
    if (
      !family ||
      !size ||
      !fill ||
      (anchor !== "start" && anchor !== "middle" && anchor !== "end")
    )
      throw new Error("城池字形需要字号、色值、字族和有效锚点");
    const variable = family.match(/^var\((--[^)]+)\)$/)?.[1];
    const fontFamily = variable === undefined ? family : styles.getPropertyValue(variable).trim();
    if (!fontFamily) throw new Error("城池缺少字族 " + family);
    const weight = node.getAttribute("font-weight");
    const align: CanvasTextAlign = anchor === "middle" ? "center" : anchor;
    const baseline: CanvasTextBaseline =
      node.getAttribute("dominant-baseline") === "central" ? "middle" : "alphabetic";
    const lineJoin: CanvasLineJoin =
      node.getAttribute("stroke-linejoin") === "round" ? "round" : "miter";
    return {
      matrix: glyphMatrix(node, source),
      text: node.textContent,
      x: Number(node.getAttribute("x")),
      y: Number(node.getAttribute("y")),
      align,
      baseline,
      font: (weight === null ? "" : weight + " ") + size + "px " + fontFamily,
      fill,
      stroke: node.getAttribute("stroke"),
      lineWidth: Number(node.getAttribute("stroke-width")),
      lineJoin,
    };
  });
}

export async function rasterizeCity(
  source: SVGGElement,
  building: Promise<HTMLCanvasElement>,
  ownerColorIndex: number | null,
  scale: number,
) {
  const box = CITY_ART_BOX;
  const width = Math.ceil(box.w * scale);
  const height = Math.ceil(box.h * scale);
  const svg = pictureDocument(box, width, height);
  const city = source.cloneNode(true) as SVGGElement;
  city.querySelectorAll("text, [data-city-building]").forEach((node) => node.remove());
  const back = city.querySelector<SVGGElement>("[data-city-plinth-back]");
  if (back === null || back.children.length === 0) throw new Error("城池贴图缺少台基背层");
  const underlay = pictureDocument(box, width, height);
  underlay.append(back);
  svg.append(city);
  // 字形由主文档的字体绘制，复用现役字体和 Unicode 子集。
  const glyphs = readGlyphs(source);
  const [bitmap, facade, plinthBack] = await Promise.all([
    rasterize(svg, width, height),
    building,
    rasterize(underlay, width, height),
    Promise.all(glyphs.map(({ font, text }) => document.fonts.load(font, text))),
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
  for (const glyph of glyphs) {
    context.save();
    const { a, b, c, d, e, f } = glyph.matrix;
    context.transform(a, b, c, d, e, f);
    context.textAlign = glyph.align;
    context.textBaseline = glyph.baseline;
    context.font = glyph.font;
    if (glyph.stroke !== null) {
      context.strokeStyle = glyph.stroke;
      context.lineWidth = glyph.lineWidth;
      context.lineJoin = glyph.lineJoin;
      context.strokeText(glyph.text, glyph.x, glyph.y);
    }
    context.fillStyle = glyph.fill;
    context.fillText(glyph.text, glyph.x, glyph.y);
    context.restore();
  }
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
  cities: readonly CityScene[],
  sprites: readonly CanvasImageSource[],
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
  // 火源到范围末端沿环道铺在城楼下方，与台基同拍提交，保留无主、免伤的途经格。
  const source = cities.findIndex(({ state }) => state.firePreview !== null && state.isCityPicked);
  if (source >= 0) {
    const start = cities[source].tile.position;
    context.save();
    context.beginPath();
    context.moveTo(start.x, start.y);
    for (let offset = 1; offset < cities.length; offset++) {
      const { state, tile } = cities[(source + offset) % cities.length];
      if (state.firePreview === null) break;
      context.lineTo(tile.position.x, tile.position.y);
    }
    context.strokeStyle = rgba(Theme.cityArt.firePlinthEdge);
    context.lineWidth = 18;
    context.stroke();
    context.strokeStyle = rgba(Theme.cityArt.firePlinth);
    context.lineWidth = 9;
    context.stroke();
    context.restore();
  }
  const box = CITY_ART_BOX;
  const focused = cities.some(({ state }) => state.isCityTarget);
  for (const [index, city] of cities.entries()) {
    context.globalAlpha = cityOpacity(city, focused);
    context.filter = city.state.isTaken ? "grayscale(1)" : "none";
    context.drawImage(
      sprites[index],
      city.tile.position.x + box.x * TILE_SCALE,
      city.tile.position.y + box.y * TILE_SCALE,
      box.w * TILE_SCALE,
      box.h * TILE_SCALE,
    );
  }
  context.globalAlpha = 1;
  context.filter = "none";
}
