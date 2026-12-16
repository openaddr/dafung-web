// 组件收口:纯视觉画心，复用珍宝图册。
import type { TreasureDef } from "@dafung/core/engine/treasures";
import { cn } from "@app/utils/cn";
import { CardArt } from "./CardArt";
import { treasureCatalogEntryOf } from "./treasure-catalog";
import "./treasure-art.css";

export function TreasureArt({
  treasure,
  alt = "",
  className,
  cardLabel,
}: {
  treasure: Pick<TreasureDef, "id">;
  alt?: string;
  className?: string;
  cardLabel?: string;
}) {
  const { id, image } = treasureCatalogEntryOf(treasure.id);
  return (
    <span className={cn("treasure-art", className)} data-treasure-art={id}>
      <span className="treasure-art-scene">
        {cardLabel === undefined ? (
          <img className="treasure-art-image" src={image} alt={alt} />
        ) : (
          <CardArt className="treasure-art-image" src={image} alt={alt} label={cardLabel} />
        )}
      </span>
    </span>
  );
}
