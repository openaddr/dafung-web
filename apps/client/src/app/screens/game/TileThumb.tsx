import { Tile } from "@app/components/board/Tile";
import { CITY_ART_BOX, citySceneOf, type CitySceneSource } from "@app/components/board/city-scene";
import { cn } from "@app/utils/cn";
import { TESTIDS } from "./testids";

export function TileThumb({
  city,
  className,
  pickedCandidateOrder = null,
}: {
  city: CitySceneSource;
  className?: string;
  pickedCandidateOrder?: number | null;
}) {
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
      <Tile
        {...scene}
        state={{
          ...scene.state,
          capitalCandidateOrder: pickedCandidateOrder,
          isCityPicked: pickedCandidateOrder !== null,
        }}
      />
    </svg>
  );
}
