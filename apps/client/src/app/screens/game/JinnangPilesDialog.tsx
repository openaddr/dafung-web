// 组件收口：公开弃牌用 Base UI Button，查阅沿用对局的单张详情。
import { useState } from "react";
import { Button } from "@base-ui/react/button";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { usePendingMarchDraws } from "@app/fx/useMarch";
import { SealEmpty } from "@app/screens/shared/ArtifactEmpty";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { JinnangDetailSheet } from "./HandRack";
import { TESTIDS } from "./testids";
import "./settings-dialog.css";

/** 只取座位副本提供的余量和弃牌。弃牌按入堆顺序追加，洗回后撤销原牌位。 */
export function JinnangPilesDialog({
  setup,
  deckCount,
  discard,
  onClose,
}: {
  setup: boolean;
  deckCount: number;
  discard: readonly string[];
  onClose: () => void;
}) {
  const [reading, setReading] = useState<{ index: number; cardId: string } | "expired" | null>(
    null,
  );
  const card = reading === "expired" ? null : reading;
  const pending = usePendingMarchDraws();
  if (card !== null && discard[card.index] !== card.cardId) setReading("expired");
  const empty = setup ? "全员定都后发牌" : "弃牌堆暂无锦囊";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-testid={TESTIDS.jinnangPiles}
        initialFocus={false}
        className="settings-panel jinnang-piles"
      >
        <header className="settings-panel-heading" data-dialog-heading>
          <DialogTitle className="settings-panel-title">牌库与弃牌</DialogTitle>
          {!setup && (
            <span className="settings-summary">
              牌库余 {deckCount + pending} 张 · 弃牌 {discard.length} 张
            </span>
          )}
        </header>
        {reading === "expired" && <p role="status">弃牌堆已更新，原牌位已失效。</p>}
        <ScrollArea className="min-h-0">
          <div className="jinnang-discard">
            {discard.length === 0 && <SealEmpty char="锦" note={empty} title={empty} />}
            {discard.map((cardId, index) => (
              <Button
                key={index}
                type="button"
                aria-haspopup="dialog"
                aria-label={`查看第 ${index + 1} 张弃牌 ${cardId}`}
                data-testid={TESTIDS.discardCard(index)}
                onClick={() => setReading({ index, cardId })}
              >
                <MatchJinnangCardFace cardId={cardId} />
              </Button>
            ))}
          </div>
        </ScrollArea>
        <RoundClose testid={TESTIDS.modalClose} />
      </DialogContent>
      {card !== null && (
        <JinnangDetailSheet cardId={card.cardId} onClose={() => setReading(null)} />
      )}
    </Dialog>
  );
}
