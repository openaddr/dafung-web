// 组件收口:窥探牌列与单张查阅共用 ui/dialog 与 ScrollArea，牌钮走 Base UI Button。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@base-ui/react/button";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { getAudio } from "@app/fx/audio";
import { useFxStore, type PeekFx } from "@app/fx/fxStore";
import { DialogPeekInspection } from "@app/hooks/dialog-stack";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { TESTIDS } from "./testids";
import "./peek-modal.css";

// 同一份演出重挂时也只响一次，关闭后记录随演出回收。
const playedPeeks = new WeakSet<PeekFx>();

function PeekHand({ peek, onClose }: { peek: PeekFx; onClose: () => void }) {
  const [reading, setReading] = useState<number | null>(null);
  const listReturn = useRef<{ index: number; scrollTop: number } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLElement>(null);
  const cardButtons = useRef<(HTMLElement | null)[]>([]);
  const viewport = () =>
    scroll.current!.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  const card = reading === null ? null : jinnangCardOf(peek.hand[reading]);
  const back = () => {
    if (reading === null) onClose();
    else setReading(null);
  };

  useLayoutEffect(() => {
    const origin = listReturn.current;
    if (origin === null) return;
    if (reading !== null) {
      const article = detail.current;
      if (article === null) throw new Error("军情密探的单张锦囊详情未挂载");
      viewport().scrollTop = 0;
      article.focus({ preventScroll: true });
    } else {
      const button = cardButtons.current[origin.index];
      if (button == null) throw new Error(`军情密探的手牌位置 ${origin.index} 未挂载`);
      listReturn.current = null;
      viewport().scrollTop = origin.scrollTop;
      button.focus({ preventScroll: true });
    }
  }, [reading]);

  return (
    <DialogPeekInspection.Provider value={back}>
      <Dialog
        open
        onOpenChange={(open, event) => {
          if (open) return;
          if (event.reason === "close-press" || card === null) onClose();
          else {
            event.cancel();
            back();
          }
        }}
      >
        <DialogContent className="peek-window" initialFocus={false} data-testid={TESTIDS.peekModal}>
          <header className="peek-heading">
            <DialogTitle className="peek-title">{jinnangCardOf(peek.cardId).id}</DialogTitle>
            <p>
              {peek.guohao}的 {peek.hand.length} 张锦囊
            </p>
          </header>
          <RoundClose testid={TESTIDS.modalClose} />
          <ScrollArea className="peek-scroll" ref={scroll} data-testid={TESTIDS.modalScrollBody}>
            {card !== null ? (
              <article
                ref={detail}
                className="peek-reading"
                data-testid={TESTIDS.jinnangDetail}
                aria-label={`${card.id}详情`}
                tabIndex={-1}
              >
                <MatchJinnangCardFace cardId={card.id} size="detail" className="peek-card-face" />
                <p>{card.text}</p>
              </article>
            ) : peek.hand.length === 0 ? (
              <p className="peek-empty-seal" data-testid={TESTIDS.peekEmpty}>
                囊中空空
              </p>
            ) : (
              <div className="peek-body">
                {peek.hand.map((cardId, index) => (
                  <Button
                    ref={(node) => {
                      cardButtons.current[index] = node;
                    }}
                    key={index}
                    type="button"
                    className="peek-card"
                    data-testid={TESTIDS.peekCard(cardId)}
                    aria-label={`查看第 ${index + 1} 张锦囊 ${cardId}`}
                    onClick={() => {
                      listReturn.current = { index, scrollTop: viewport().scrollTop };
                      setReading(index);
                    }}
                  >
                    <MatchJinnangCardFace cardId={cardId} className="peek-card-face" />
                  </Button>
                ))}
              </div>
            )}
          </ScrollArea>
          <footer className="peek-actions">
            {card !== null && (
              <Button
                type="button"
                className="note-btn"
                data-testid={TESTIDS.peekReadingBack}
                onClick={back}
              >
                返回锦囊
              </Button>
            )}
            <Button type="button" className="ink-btn" onClick={onClose}>
              结束窥探
            </Button>
          </footer>
        </DialogContent>
      </Dialog>
    </DialogPeekInspection.Provider>
  );
}

/** 只有实际窥探事件提供牌面；公开玩家资料始终只读张数。 */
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
