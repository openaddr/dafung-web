import type { CSSProperties } from "react";
import { formatExchangeDiscard } from "@dafung/core/engine/jinnang-exchange";
import { skillById } from "@dafung/core/engine/skills";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { MatchSkillCardFace } from "@app/components/card/MatchSkillCardFace";
import { useFxStore, type PublicCardsFx } from "@app/fx/fxStore";
import type { SkillPublicCard } from "@app/fx/public-cards";
import { visibleStrikeAction } from "@app/fx/action-visibility";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { FX } from "@app/fx/timings";
import { Sym } from "../shared/Sym";

/** 受击和收牌共用同一笔公开行动。城池易主也只看这次触发的收牌席。 */
export function useBorrowedCard(groups: readonly PublicActionGroup[]) {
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

/** 入手和席位张数用同一公开序号。校准后直接显示已确认的两步。 */
export function useExchange(
  exchange: SkillPublicCard["exchange"],
  replacement: PublicCardsFx["replacement"],
) {
  const drawn = useFxStore(({ progress }) =>
    exchange && (!progress || exchange.draw.seq <= progress.seq) ? exchange.draw.count : undefined,
  );
  return exchange ? { discarded: exchange.discarded, drawn } : replacement;
}

type Exchange = NonNullable<ReturnType<typeof useExchange>>;

/** 读屏和牌面沿用同一份公开弃牌。新锦囊始终背面朝上。 */
export function exchangeReading(exchange: Exchange) {
  if ("discarded" in exchange) {
    const incoming = exchange.drawn === undefined ? "" : `，换入 ${exchange.drawn} 张`;
    return `，${formatExchangeDiscard(exchange.discarded)}${incoming}`;
  }
  return `，以${skillById(exchange.skillId).name}换下${skillById(exchange.replacedSkillId).name}`;
}

/** 同名牌在公开清单里相邻。种类多时改用两列题签，避免整排缩小到无法辨读。 */
function ExchangeDiscard({ cards }: { cards: readonly string[] }) {
  const stacks: { cardId: string; count: number }[] = [];
  for (const cardId of cards) {
    const last = stacks.at(-1);
    if (last?.cardId === cardId) last.count++;
    else stacks.push({ cardId, count: 1 });
  }
  const compact = stacks.length > 3;
  return (
    <div className="exchange-discard" data-compact={compact || undefined}>
      {stacks.map(({ cardId, count }) => (
        <span key={cardId} data-stack={count > 1 || undefined}>
          {compact ? cardId : <MatchJinnangCardFace cardId={cardId} />}
          <span className="text-danger">−{count}</span>
        </span>
      ))}
    </div>
  );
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
        <ExchangeDiscard cards={exchange.discarded} />
      ) : (
        <MatchSkillCardFace skill={skillById(exchange.replacedSkillId)} />
      )}
      <Sym name="back" className="rotate-180" size={16} />
      {"drawn" in exchange ? (
        exchange.drawn === undefined ? (
          <i className="hand-draw-back invisible" />
        ) : (
          <span data-stack={exchange.drawn > 1 || undefined}>
            <i className="hand-draw-back" />
            <span className="text-money">+{exchange.drawn}</span>
          </span>
        )
      ) : (
        <MatchSkillCardFace skill={skillById(exchange.skillId)} />
      )}
    </div>
  );
}
