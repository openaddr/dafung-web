// 组件收口:纯视觉画心，复用珍宝图册。
import type { TreasureDef } from "@dafung/core/engine/treasures";
import { cn } from "@app/utils/cn";
import { treasureArtOf } from "./treasure-art";
import "./treasure-art.css";

export function TreasureArt({
  treasure,
  alt = "",
  className,
}: {
  treasure: Pick<TreasureDef, "id">;
  alt?: string;
  className?: string;
}) {
  const { id, image } = treasureArtOf(treasure);
  return (
    <span className={cn("treasure-art", className)} data-treasure-art={id}>
      <span className="treasure-art-scene">
        <img className="treasure-art-image" src={image} alt={alt} />
      </span>
    </span>
  );
}
