import type { CSSProperties } from "react";
import { formatExchangeDiscard } from "@dafung/core/engine/jinnang-exchange";
import { skillById } from "@dafung/core/engine/skills";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { MatchSkillCardFace } from "@app/components/card/MatchSkillCardFace";
import { useFxStore, type PublicCardsFx } from "@app/fx/fxStore";
import type { SkillPublicCard } from "@app/fx/public-cards";
import { visibleStrikeAction, type BroadcastGroup } from "@app/fx/recent-broadcast";
import { FX } from "@app/fx/timings";
import { Sym } from "../shared/Sym";

/** 受击和收牌共用同一笔公开行动。城池易主也只看这次触发的收牌席。 */
export function useBorrowedCard(groups: readonly BroadcastGroup[]) {
  const playback = useFxStore((s) => s.strike);
  const through = useFxStore((s) => s.progress?.seq);
  const { frame } = playback;
  if (frame?.loss?.origin !== "jinnang") return null;
  for (const { actions } of groups) {
    const action = actions.find((row) => row.strike?.target === frame.strike);
    if (!action) continue;
    for (const row of visibleStrikeAction(action, playback, through).receipts) {
      if (row.kind !== "notice" || row.outcome?.kind !== "borrow") continue;
      if (row.seat === null) throw new Error("草船借箭缺少收牌席");
      return { id: action.id, frame, seat: row.seat, cardId: row.outcome.cardId };
    }
    break;
  }
  return null;
}

type Exchange = NonNullable<SkillPublicCard["exchange"] | PublicCardsFx["replacement"]>;

/** 读屏给出完整公开弃牌，牌面用牌堆和实得张数。新锦囊始终背面朝上。 */
export function exchangeReading(exchange: Exchange) {
  if ("discarded" in exchange)
    return `，${formatExchangeDiscard(exchange.discarded)}，换入 ${exchange.drawn} 张`;
  return `，以${skillById(exchange.skillId).name}换下${skillById(exchange.replacedSkillId).name}`;
}

export function ExchangeCards({ exchange, aligned }: { exchange: Exchange; aligned?: boolean }) {
  return (
    <div
      className="exchange-cards"
      aria-hidden
      data-aligned={aligned || undefined}
      style={{ "--exchange-ms": `${FX.handDrawMs}ms` } as CSSProperties}
    >
      {"discarded" in exchange ? (
        <span data-stack={exchange.discarded.length > 1 || undefined}>
          <MatchJinnangCardFace cardId={exchange.discarded[0]} />
          <span className="text-danger">−{exchange.discarded.length}</span>
        </span>
      ) : (
        <MatchSkillCardFace skill={skillById(exchange.replacedSkillId)} />
      )}
      <Sym name="back" className="rotate-180" size={16} />
      {"drawn" in exchange ? (
        <span data-stack={exchange.drawn > 1 || undefined}>
          <i className="hand-draw-back" />
          <span className="text-money">+{exchange.drawn}</span>
        </span>
      ) : (
        <MatchSkillCardFace skill={skillById(exchange.skillId)} />
      )}
    </div>
  );
}
