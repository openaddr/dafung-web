import { Tile } from "@app/components/board/Tile";
import { cityBuildingBox } from "@app/components/board/city-art";
import { Building } from "@app/components/board/tile-building";
import { CITY_ART_BOX, citySceneOf, type CitySceneSource } from "@app/components/board/city-scene";
import { cn } from "@app/utils/cn";
import { TESTIDS } from "./testids";

interface CityArtProps {
  city: CitySceneSource;
  className?: string;
}

/** 城名与级别单列时只取城楼，屋面沿用沙盘席色与裁片。 */
export function CityPortrait({ city, className }: CityArtProps) {
  const colorIndex = city.owner === null ? null : city.owner.colorIndex;
  const { x, y, width, height } = cityBuildingBox({
    tier: city.property.tier,
    ownerColorIndex: colorIndex,
  });
  return (
    <svg className={className} aria-hidden="true" viewBox={[x, y, width, height].join(" ")}>
      <Building tier={city.property.tier} ownerColorIndex={colorIndex} />
    </svg>
  );
}

export function TileThumb({ city, className }: CityArtProps) {
  const { x, y, w, h } = CITY_ART_BOX;
  const scene = citySceneOf(city);
  return (
    <svg
      data-testid={TESTIDS.cityLedgerThumb(city.property.id)}
      aria-hidden="true"
      viewBox={[x, y, w, h].join(" ")}
      width={w}
      height={h}
      className={cn("city-ledger-thumb pointer-events-none block", className)}
    >
      <Tile {...scene} />
    </svg>
  );
}
