import { useId } from "react";
import type { CityTier } from "@dafung/core/engine/economy";
import { Theme } from "@dafung/core/engine/theme";
import { CITY_ART_ATLAS, CITY_ART_URLS, cityArtCell, cityBuildingBox } from "./city-art";

const OPAQUE_RGB = "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1";

/** V27 的本色城墙留在底片，仅按原蒙版给瓦面、飞檐或双堡垛口着色。 */
export function Building({ tier, level }: { tier: CityTier; level: number | null }) {
  const filterId = useId();
  const cell = cityArtCell(tier);
  const tones = level === null ? Theme.cityArt.neutral : Theme.cityArt.roofs[level - 1];
  if (tones === undefined) throw new Error("城楼画稿缺少等级 " + level);
  const values = (channel: "r" | "g" | "b") => tones.map((tone) => tone[channel] / 255).join(" ");

  return (
    <svg
      {...cityBuildingBox(level)}
      viewBox={[cell.x, cell.y, cell.width, cell.height].join(" ")}
      overflow="hidden"
      data-city-building={tier}
    >
      <defs>
        <filter
          id={filterId}
          {...cell}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feColorMatrix in="SourceGraphic" values={OPAQUE_RGB} result="masonry" />
          <feColorMatrix in="masonry" type="saturate" values="0" result="light" />
          <feComponentTransfer in="light" result="pigment">
            <feFuncR type="table" tableValues={values("r")} />
            <feFuncG type="table" tableValues={values("g")} />
            <feFuncB type="table" tableValues={values("b")} />
          </feComponentTransfer>
          {level !== null ? (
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
          <feComposite
            in={level === null ? "pigment" : "painted"}
            in2="SourceAlpha"
            operator="in"
          />
        </filter>
      </defs>
      <image href={CITY_ART_URLS.buildings} {...CITY_ART_ATLAS} filter={`url(#${filterId})`} />
    </svg>
  );
}
