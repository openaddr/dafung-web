import { useId, useRef, useLayoutEffect } from "react";
import type { CityTier } from "@dafung/core/engine/economy";
import { Theme } from "@dafung/core/engine/theme";
import {
  CITY_ART_ATLAS,
  CITY_ART_CELL,
  CITY_ART_URLS,
  cityArtCell,
  cityBuildingBox,
} from "./city-art";
import { buildingBitmap, buildingStamp } from "./board-raster";

const OPAQUE_RGB = "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1";
const LUMINANCE = [
  "0.2126 0.7152 0.0722 0 0",
  "0.2126 0.7152 0.0722 0 0",
  "0.2126 0.7152 0.0722 0 0",
  "0 0 0 1 0",
].join(" ");

interface BuildingAppearance {
  tier: CityTier;
  ownerColorIndex: number | null;
}

export function buildingAppearanceKey({ tier, ownerColorIndex }: BuildingAppearance): string {
  return tier + ":" + ownerColorIndex;
}

/** V27 的本色城墙留在底片，仅按原蒙版给瓦面、飞檐或双堡垛口着色。 */
export function BuildingSource({ tier, ownerColorIndex }: BuildingAppearance) {
  const filterId = useId();
  const cell = cityArtCell(tier);
  const neutral = ownerColorIndex === null;
  const tones = neutral ? Theme.cityArt.neutral : Theme.cityArt.roofs[ownerColorIndex];
  if (tones === undefined) throw new Error("城楼画稿缺少席色 " + ownerColorIndex);
  const values = (channel: "r" | "g" | "b") => tones.map((tone) => tone[channel] / 255).join(" ");

  return (
    <svg
      {...CITY_ART_CELL}
      viewBox={[cell.x, cell.y, cell.width, cell.height].join(" ")}
      overflow="hidden"
      data-city-building={tier}
    >
      <defs>
        <filter
          id={filterId}
          {...cell}
          filterUnits="userSpaceOnUse"
          primitiveUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feColorMatrix in="SourceGraphic" values={OPAQUE_RGB} result="masonry" />
          <feColorMatrix in="masonry" values={LUMINANCE} result="light" />
          <feComponentTransfer in="light" result="pigment">
            <feFuncR type="table" tableValues={values("r")} />
            <feFuncG type="table" tableValues={values("g")} />
            <feFuncB type="table" tableValues={values("b")} />
          </feComponentTransfer>
          {!neutral ? (
            <>
              <feImage
                href={CITY_ART_URLS.roof}
                x={0}
                y={0}
                {...CITY_ART_ATLAS}
                preserveAspectRatio="none"
                result="roof"
              />
              <feComposite in="pigment" in2="roof" operator="in" result="tiles" />
              <feComposite in="tiles" in2="masonry" operator="over" result="painted" />
            </>
          ) : null}
          <feComposite in={neutral ? "pigment" : "painted"} in2="SourceAlpha" operator="in" />
        </filter>
      </defs>
      <image
        href={CITY_ART_URLS.buildings}
        x={0}
        y={0}
        {...CITY_ART_ATLAS}
        preserveAspectRatio="none"
        filter={`url(#${filterId})`}
      />
    </svg>
  );
}

/** 详情、快查、清算与局部演出共用沙盘的成片。仅当所在窗口可见时才取图。 */
export function Building(appearance: BuildingAppearance) {
  const root = useRef<SVGSVGElement>(null);
  const image = useRef<SVGImageElement>(null);
  const key = buildingAppearanceKey(appearance);
  useLayoutEffect(() => {
    const art = root.current!;
    const tile = image.current!;
    let active = true;
    const resize = new ResizeObserver(() => {
      resize.disconnect();
      void buildingBitmap(key, art).then((bitmap) => {
        if (active) tile.setAttribute("href", buildingStamp(bitmap));
      });
    });
    resize.observe(art.ownerSVGElement!);
    return () => {
      active = false;
      resize.disconnect();
    };
  }, [key]);
  return (
    <svg
      ref={root}
      {...cityBuildingBox(appearance.ownerColorIndex)}
      viewBox={`0 0 ${CITY_ART_CELL.width} ${CITY_ART_CELL.height}`}
    >
      <defs>
        <BuildingSource {...appearance} />
      </defs>
      <image ref={image} key={key} data-building-image="" {...CITY_ART_CELL} />
    </svg>
  );
}
