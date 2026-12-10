// 组件收口：珍宝点选使用 Base UI Button，滑动复用右栏正文。
import { useMemo, useState } from "react";
import { Button } from "@base-ui/react/button";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { groupHeldTreasures } from "@app/components/card/treasure-catalog";
import { formatMoney } from "@dafung/core/engine/money";
import { guidePriceOf, type TreasureDef } from "@dafung/core/engine/treasures";
import "./treasure-panel.css";

interface TreasurePanelProps {
  treasures: readonly TreasureDef[];
  hidden: boolean;
  inert: boolean;
}

export function TreasurePanel({ treasures, hidden, inert }: TreasurePanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const groups = useMemo(() => groupHeldTreasures(treasures), [treasures]);
  const selected = groups.find(({ id }) => id === selectedId);

  return (
    <section className="treasure-panel" aria-label="珍宝" hidden={hidden} inert={inert}>
      {groups.length === 0 ? (
        <p className="treasure-panel-empty">暂无珍宝</p>
      ) : (
        <div className="treasure-panel-grid">
          {groups.map(({ id, treasure, quantity }) => (
            <Button
              key={id}
              type="button"
              className="treasure-panel-card"
              aria-label={`${treasure.name}，${quantity} 件`}
              aria-pressed={id === selectedId}
              onClick={() => setSelectedId(id)}
            >
              <TreasureCardFace treasure={treasure} quantity={quantity} />
            </Button>
          ))}
        </div>
      )}
      {selected !== undefined && (
        <p className="treasure-panel-price" role="status">
          指导价 <span>{formatMoney(guidePriceOf(selected.treasure.level))}</span>
        </p>
      )}
    </section>
  );
}
