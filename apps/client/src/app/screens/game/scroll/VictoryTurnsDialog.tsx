// 组件收口：Dialog 接管顶层返回，安卓原生选择器切换实际回合，ScrollArea 只滚动明细。
import { useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { NativeSelect } from "@app/components/ui/native-select";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { readVictoryTurns, victoryCause } from "@app/fx/victory-turns";
import { loadArchivedGame } from "@app/gameLogArchive";
import { getMapSource } from "@app/map-sources";
import { RoundClose } from "@app/screens/shared/RoundClose";
import type { TileDef } from "@dafung/core/engine/board";
import { formatCityDamageLoss } from "@dafung/core/engine/city-damage";
import type { LogEvent } from "@dafung/core/engine/model";
import { loadMapById } from "@dafung/core/engine/map-source";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { DuelReceipts } from "../DuelReceipts";
import { SCROLL_TESTIDS as T } from "./testids";

interface ReviewProps {
  log: readonly LogEvent[];
  tiles: readonly TileDef[];
  onClose: () => void;
}

/** 首页只读本机选中的公开日志和 APK 内置地图，不取客户端现场或已退出的控制器。 */
export async function archivedVictoryTurns(gameId: string, onClose: () => void) {
  const game = await loadArchivedGame(gameId);
  if (!game?.log) throw new Error("本机缺少这局的公开日志。");
  if (!game.mapId) throw new Error("本机缺少这局的地图信息。");
  const { board } = await loadMapById(getMapSource(), game.mapId);
  return <VictoryTurnsDialog log={game.log.lines} tiles={board.tiles} onClose={onClose} />;
}

function VictoryTurns({ review }: { review: ReturnType<typeof readVictoryTurns> }) {
  const { turns, players, victor, winReason, statistics } = review;
  const [index, setIndex] = useState(0);
  const selected = turns[index];
  const name = (seat: number) => players[seat].guohao;
  const cause = victoryCause(winReason, statistics);
  return (
    <>
      <NativeSelect
        aria-label="选择关键回合"
        data-testid={T.victoryTurnSelect}
        className="w-full shrink-0 font-wenkai text-sm"
        value={index}
        onChange={(event) => setIndex(Number(event.currentTarget.value))}
      >
        {turns.map(({ round, turn, actor, conquests }, i) => (
          <option key={turn} value={i}>
            第 {round} 轮 · 第 {turn} 回合 · {name(actor)}行动
            {conquests.map((hit) => ` · ${hit.city}被攻陷`).join("")}
            {i === 0 ? ` · ${cause}` : conquests.length === 0 && " · 领先变化"}
          </option>
        ))}
      </NativeSelect>
      <ScrollArea key={selected.turn} className="min-h-0 flex-1">
        <div className="grid gap-2 pr-3 font-wenkai text-sm tabular-nums">
          {index === 0 && (
            <section>
              <p className="text-gold-bright">
                {victor.guohao}获胜 · {cause} · 终局 {formatMoney(victor.cash)}
                {winReason === "TargetNetWorth" && ` · 目标 ${formatMoney(statistics.targetCash)}`}
              </p>
              <DuelReceipts board={{ seats: players }} duels={statistics.duels} />
            </section>
          )}
          {selected.before !== selected.after && (
            <p>
              回合前{selected.before}领先，结算后{selected.after}领先
            </p>
          )}
          {selected.exits.map((seat) => (
            <p key={seat}>{name(seat)}破产出局</p>
          ))}
          {selected.conquests.map((hit) => (
            <section key={hit.seq} className="rounded border border-gold/40 bg-panel px-3 py-2">
              <p className="text-gold-bright">
                {hit.city} ·{" "}
                {hit.sourceSeat === null ? "伤害无来源" : `${name(hit.sourceSeat)}最后一击`}
                {hit.origin === "burning" && "（燃烧到期）"} · {formatCityDamageLoss(hit)}
              </p>
              <p>
                原城主{name(hit.seat)} ·{" "}
                {hit.impact === "capitalBreached"
                  ? "都城仍归原城主"
                  : hit.successor === null
                    ? "回到无主"
                    : `${name(hit.successor)}接城`}
              </p>
              {hit.damageRanking.length > 0 && (
                <p>
                  累计伤害 ·{" "}
                  {hit.damageRanking
                    .map(({ seat, damage }) => `${name(seat)} ${damage} 点`)
                    .join("、")}
                </p>
              )}
            </section>
          ))}
          {selected.income.length > 0 && (
            <p className="flex flex-wrap gap-x-3">
              轮末守城收益
              {selected.income.map(({ seat, amount }) => (
                <span key={seat} className="whitespace-nowrap">
                  {name(seat)} <span className="text-attr-cash">{formatCashChange(amount)}</span>
                </span>
              ))}
            </p>
          )}
          {selected.cash.length === 0 ? (
            <p className="text-paper-dim">本回合没有收支</p>
          ) : (
            <ol aria-label="逐笔收支">
              {selected.cash.map(({ seat, brief, amount, before, after }, i) => (
                <li
                  key={i}
                  className="flex flex-wrap justify-between gap-x-3 border-t border-[var(--hairline)] py-1.5"
                >
                  <span>{brief}</span>
                  <span className={amount > 0 ? "text-attr-cash" : "text-danger"}>
                    {name(seat)} {formatCashChange(amount)} · {before} → {formatMoney(after)}
                    {selected.cash[i] === review.targetReceipt && " · 达标"}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </ScrollArea>
    </>
  );
}

export function VictoryTurnsDialog({ log, tiles, onClose }: ReviewProps) {
  const title = useRef<HTMLHeadingElement>(null);
  const review = useMemo(() => {
    try {
      return readVictoryTurns(log, tiles);
    } catch (error: unknown) {
      return error instanceof Error ? error.message : String(error);
    }
  }, [log, tiles]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-testid={T.victoryTurns}
        initialFocus={title}
        className="h-[min(92dvh,var(--safe-height))] max-h-(--safe-height) w-[min(95vw,760px)] gap-2 px-4 pt-2 pb-3"
      >
        <DialogTitle ref={title} tabIndex={-1} className="min-h-10 shrink-0 pr-12">
          关键回合
        </DialogTitle>
        <RoundClose />
        {typeof review === "string" ? (
          <p role="alert" className="overflow-y-auto text-danger">
            无法查阅关键回合。{review}
          </p>
        ) : (
          <VictoryTurns review={review} />
        )}
      </DialogContent>
    </Dialog>
  );
}
