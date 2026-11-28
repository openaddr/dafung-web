// 组件收口：珍宝点选使用 Base UI Button，滑动复用右栏正文。
import { useMemo, useState } from "react";
import { Button } from "@base-ui/react/button";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { treasureArtId } from "@app/components/card/treasure-art";
import { formatMoney } from "@dafung/core/engine/money";
import { guidePriceOf, isSkillBook, type TreasureDef } from "@dafung/core/engine/treasures";
import { TESTIDS } from "./testids";
import "./treasure-panel.css";

interface TreasurePanelProps {
  treasures: readonly TreasureDef[];
  hidden: boolean;
  inert: boolean;
  onReadBook: (id: string) => void;
}

export function TreasurePanel({ treasures, hidden, inert, onReadBook }: TreasurePanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const groups = useMemo(() => {
    const byId = new Map<string, { treasure: TreasureDef; quantity: number }>();
    for (const treasure of treasures) {
      const id = treasureArtId(treasure.id);
      const group = byId.get(id);
      if (group === undefined) byId.set(id, { treasure, quantity: 1 });
      else group.quantity++;
    }
    return byId;
  }, [treasures]);
  const selected = selectedId === null ? undefined : groups.get(selectedId);

  return (
    <section className="treasure-panel" aria-label="珍宝" hidden={hidden} inert={inert}>
      {groups.size === 0 ? (
        <p className="treasure-panel-empty">暂无珍宝</p>
      ) : (
        <div className="treasure-panel-grid">
          {Array.from(groups, ([id, { treasure, quantity }]) => {
            const book = isSkillBook(treasure);
            return (
              <Button
                key={id}
                type="button"
                className="treasure-panel-card"
                data-testid={book ? TESTIDS.bookUse(treasure.id) : undefined}
                aria-label={`${treasure.name}，${quantity} ${book ? "册" : "件"}`}
                aria-pressed={id === selectedId}
                onClick={() => {
                  setSelectedId(id);
                  if (book) onReadBook(treasure.id);
                }}
              >
                <TreasureCardFace treasure={treasure} quantity={quantity} />
              </Button>
            );
          })}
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
