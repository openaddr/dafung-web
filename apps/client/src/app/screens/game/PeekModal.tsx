// 组件收口:窥探牌列与单张查阅共用 ui/dialog 与 ScrollArea，牌钮走 Base UI Button。
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@base-ui/react/button";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { getAudio } from "@app/fx/audio";
import { useFxStore, type PeekFx } from "@app/fx/fxStore";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { TESTIDS } from "./testids";
import "./peek-modal.css";

// 同一份演出重挂时也只响一次，关闭后记录随演出回收。
const playedPeeks = new WeakSet<PeekFx>();

function PeekDialog({
  title,
  subtitle,
  testid,
  onClose,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  testid: string;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <DialogPeekInspection.Provider value={onClose}>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent className="peek-window" initialFocus={false} data-testid={testid}>
          <header className="peek-heading">
            <DialogTitle className="peek-title">{title}</DialogTitle>
            {subtitle !== undefined && <p>{subtitle}</p>}
          </header>
          <RoundClose testid={TESTIDS.modalClose} />
          <ScrollArea className="peek-scroll" data-testid={TESTIDS.modalScrollBody}>
            {children}
          </ScrollArea>
          <footer className="peek-actions">{footer}</footer>
        </DialogContent>
      </Dialog>
    </DialogPeekInspection.Provider>
  );
}

function PeekHand({ peek, onClose }: { peek: PeekFx; onClose: () => void }) {
  const [reading, setReading] = useState<number | null>(null);
  const endPeek = (
    <Button type="button" className="ink-btn" onClick={onClose}>
      结束窥探
    </Button>
  );
  const card = reading === null ? null : jinnangCardOf(peek.hand[reading]);
  return (
    <PeekDialog
      title={jinnangCardOf(peek.cardId).id}
      subtitle={`${peek.guohao}的 ${peek.hand.length} 张锦囊`}
      testid={TESTIDS.peekModal}
      onClose={onClose}
      footer={endPeek}
    >
      {peek.hand.length === 0 ? (
        <p className="peek-empty-seal" data-testid={TESTIDS.peekEmpty}>
          囊中空空
        </p>
      ) : (
        <div className="peek-body">
          {peek.hand.map((cardId, index) => (
            <Button
              key={index}
              type="button"
              className="peek-card"
              data-testid={TESTIDS.peekCard(cardId)}
              aria-label={`查看第 ${index + 1} 张锦囊 ${cardId}`}
              aria-haspopup="dialog"
              onClick={() => setReading(index)}
            >
              <MatchJinnangCardFace cardId={cardId} className="peek-card-face" />
            </Button>
          ))}
        </div>
      )}
      {card !== null && (
        <PeekDialog
          title={card.id}
          testid={TESTIDS.jinnangDetail}
          onClose={() => setReading(null)}
          footer={
            <>
              <DialogClose className="note-btn" aria-label="返回锦囊">
                返回锦囊
              </DialogClose>
              {endPeek}
            </>
          }
        >
          <article className="peek-reading" aria-label={`${card.id}详情`}>
            <MatchJinnangCardFace cardId={card.id} size="detail" className="peek-card-face" />
            <p>{card.text}</p>
          </article>
        </PeekDialog>
      )}
    </PeekDialog>
  );
}

/** 只有实际窥探事件提供牌面；公开诸侯资料始终只读张数。 */
export function PeekModal({ selfSeat }: { selfSeat: number }) {
  const peek = useFxStore((s) => (s.peek?.viewerSeat === selfSeat ? s.peek : null));
  const closePeek = useFxStore((s) => s.closePeek);
  useEffect(() => {
    if (peek === null || playedPeeks.has(peek)) return;
    playedPeeks.add(peek);
    getAudio().play("jinnangPeek");
  }, [peek]);
  if (peek === null) return null;
  return <PeekHand key={peek.id} peek={peek} onClose={closePeek} />;
}
