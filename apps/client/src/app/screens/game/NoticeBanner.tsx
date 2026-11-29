import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import type { PublicCardsFx } from "@app/fx/fxStore";
import type { PublicCard, PublicCardTable } from "@app/fx/public-cards";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { GameSnapshot } from "@app/store/gameStore";
import { TESTIDS } from "./testids";
import "./notice-banner.css";

function PublicCardFace({
  card,
  role,
  frame,
  reducedMotion,
}: {
  card: PublicCard;
  role: "root" | "countered" | "response";
  frame: PublicCardsFx | null;
  reducedMotion: boolean;
}) {
  const target = useRef<HTMLDivElement>(null);
  const entering = frame?.enter === role && !frame.leaving && !reducedMotion ? frame : null;
  const [flight, setFlight] = useState<{ id: number; style: CSSProperties } | null>(null);
  useLayoutEffect(() => {
    if (entering === null) return;
    const end = target.current;
    const seatCash = document.querySelector(`[data-testid="${TESTIDS.seatCash(card.seat)}"]`);
    const origin = seatCash?.closest(".seat")?.querySelector(".pseal");
    if (origin == null || end === null) throw new Error(`亮牌缺少席位 ${card.seat} 或牌面锚点`);
    const from = origin.getBoundingClientRect();
    const to = end.getBoundingClientRect();
    setFlight({
      id: entering.id,
      style: {
        left: to.x + (to.width - end.offsetWidth) / 2,
        top: to.y + (to.height - end.offsetHeight) / 2,
        "--match-card-width": `${end.offsetWidth}px`,
        "--public-card-from-x": `${from.x + from.width / 2 - to.x - to.width / 2}px`,
        "--public-card-from-y": `${from.y + from.height / 2 - to.y - to.height / 2}px`,
        animationDuration: `${entering.enterMs}ms`,
      } as CSSProperties,
    });
  }, [entering, card.seat]);
  const flying = flight !== null && flight.id === entering?.id;
  return (
    <div className="public-card-face" data-card-role={role} ref={target} aria-hidden>
      <MatchJinnangCardFace
        cardId={card.cardId}
        style={{ visibility: flying ? "hidden" : "visible" }}
      />
      {flying &&
        createPortal(
          <div
            className="public-card-flight"
            data-card-role={role}
            aria-hidden
            style={flight.style}
            onAnimationEnd={() => setFlight(null)}
          >
            <MatchJinnangCardFace cardId={card.cardId} />
          </div>,
          document.body,
        )}
    </div>
  );
}

function PublicCardsNotice({
  table,
  frame,
  snapshot,
}: {
  table: PublicCardTable;
  frame: PublicCardsFx | null;
  snapshot: GameSnapshot;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const root = table.kind === "jinnang" ? table.root : null;
  const countered = table.kind === "jinnang" ? table.countered : null;
  const { response } = table;
  const actorCard = root ?? response;
  if (actorCard === null) return null;
  const actor = snapshot.players[actorCard.seat];
  const seal = playerSealPaint(actor.colorIndex);
  const label = [root, countered, response]
    .filter((card) => card !== null)
    .map((card) => `${snapshot.players[card.seat].guohao}打出${card.cardId}`)
    .join("，");
  return (
    <div
      className="public-card-table"
      aria-label={label}
      data-stage={table.stage}
      data-leaving={frame?.leaving === true}
      style={{ animationDuration: frame?.leaving === true ? `${frame.exitMs}ms` : undefined }}
    >
      {root !== null && (
        <PublicCardFace
          key="root"
          card={root}
          role="root"
          frame={frame}
          reducedMotion={reducedMotion}
        />
      )}
      {countered !== null && (
        <PublicCardFace
          key="countered"
          card={countered}
          role="countered"
          frame={frame}
          reducedMotion={reducedMotion}
        />
      )}
      {response !== null && (
        <PublicCardFace
          key="response"
          card={response}
          role="response"
          frame={frame}
          reducedMotion={reducedMotion}
        />
      )}
      <span
        className="public-card-seat"
        style={{ backgroundColor: rgba(seal.fill), color: rgba(seal.ink) }}
        aria-hidden
      >
        {actor.guohao}
      </span>
    </div>
  );
}

/** 放到桌面的公开牌。行军和出牌结果在右栏读出。 */
export function NoticeBanner({
  table,
  frame,
  snapshot,
}: {
  table: PublicCardTable | null;
  frame: PublicCardsFx | null;
  snapshot: GameSnapshot;
}) {
  return (
    <div className="notice-slot" data-testid={TESTIDS.noticeBanner}>
      <div className="public-card-slot" aria-live="polite" aria-atomic="true">
        {table !== null && <PublicCardsNotice table={table} frame={frame} snapshot={snapshot} />}
      </div>
    </div>
  );
}
