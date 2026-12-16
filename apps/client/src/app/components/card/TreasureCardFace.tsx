// 组件收口：牌面为纯展示，右栏及公开详情由各自容器提供交互。
import type { ComponentProps } from "react";
import type { TreasureDef } from "@dafung/core/engine/treasures";
import { CardArt } from "./CardArt";
import { MatchCardFrame } from "./MatchCardFrame";
import { treasureCardArt } from "./treasure-art";
import { TreasureArt } from "./TreasureArt";
import { treasureCatalogEntryOf } from "./treasure-catalog";
import "./treasure-card-face.css";

function TreasureIllustration({ treasure }: { treasure: TreasureDef }) {
  const art = treasureCardArt(treasureCatalogEntryOf(treasure.id));
  const label = `珍宝「${treasure.name}」`;
  if (art.kind === "atlas")
    return <CardArt src={art.src} label={label} alt={treasure.name} column={art.column} row={1} />;
  if (art.kind === "card") return <CardArt src={art.src} label={label} alt="" />;
  return (
    <TreasureArt treasure={treasure} className="match-treasure-catalog-art" cardLabel={label} />
  );
}

interface TreasureCardFaceProps {
  treasure: TreasureDef;
  quantity?: number;
  size?: ComponentProps<typeof MatchCardFrame>["size"];
}

export function TreasureCardFace({ treasure, quantity = 1, size }: TreasureCardFaceProps) {
  return (
    <MatchCardFrame
      className="match-treasure-card"
      size={size}
      name={treasure.name}
      art={<TreasureIllustration treasure={treasure} />}
      corner={
        <>
          <span>{treasure.level} 级</span>
          {quantity > 1 && <span className="match-treasure-quantity">×{quantity}</span>}
        </>
      }
    />
  );
}
