// 组件收口：珍宝点选使用 Base UI Button，滑动复用右栏正文。
import { memo, useMemo, useState } from "react";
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

export const TreasurePanel = memo(function TreasurePanel({
  treasures,
  hidden,
  inert,
}: TreasurePanelProps) {
  const groups = useMemo(() => groupHeldTreasures(treasures), [treasures]);
  const firstId = groups.length === 0 ? null : groups[0].id;
  const [selectedId, setSelectedId] = useState(firstId);
  const selected = groups.find(({ id }) => id === selectedId);
  // 即使切到别页也要清掉末件已转出的选择，买回同款时不再跳回。
  if (selected === undefined && selectedId !== firstId) setSelectedId(firstId);

  return (
    <section className="treasure-panel" aria-label="珍宝" hidden={hidden} inert={inert}>
      {groups.length === 0 ? (
        <p className="treasure-panel-empty" role="status">
          暂无珍宝
        </p>
      ) : (
        <div className="treasure-panel-grid">
          {groups.map(({ id, treasure, quantity }) => (
            <Button
              key={id}
              type="button"
              className="treasure-panel-card"
              aria-label={`${treasure.name}，${quantity} 件`}
              aria-description={`${treasure.level} 级，指导价 ${formatMoney(guidePriceOf(treasure.level))}`}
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
          <span className="treasure-panel-name">{selected.treasure.name}</span>
          <span>
            {selected.treasure.level} 级 · {selected.quantity} 件
          </span>
          <span>指导价 {formatMoney(guidePriceOf(selected.treasure.level))}</span>
        </p>
      )}
    </section>
  );
});
