import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { JINNANG_CARDS } from "@dafung/core/engine/jinnang";
import { fullDefenseOf } from "@dafung/core/engine/defense";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { activeSkillById } from "@dafung/core/engine/skills";
import { MatchSkillCardFace } from "@app/components/card/MatchSkillCardFace";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { useFxStore, type PublicCardsFx } from "@app/fx/fxStore";
import { FX, PUBLIC_CARDS } from "@app/fx/timings";
import {
  publicExploration,
  samePublicWindow,
  type PublicCard,
  type PublicCardTable,
  type PublicExploration,
  type SkillPublicCard,
} from "@app/fx/public-cards";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { GameSnapshot } from "@app/store/gameStore";
import { TESTIDS } from "./testids";
import { TreasureExploration } from "./TreasureExploration";
import "./notice-banner.css";

// 按公开目录预留整链。间距以牌宽为单位，第一张另留作废印的位置。
const counterCount = JINNANG_CARDS.reduce(
  (sum, card) => (card.effect.kind === "counter" ? sum + card.copies : sum),
  0,
);
const pitch = (count: number) => 0.35 + 0.3 / count;
const stamp = 0.34;

function stackPosition(
  slot: HTMLDivElement,
  table: PublicCardTable | PublicExploration,
  snapshot: GameSnapshot,
) {
  const board = slot.closest(".board-area");
  if (!board) throw new Error("亮牌缺少沙盘");
  const targets = new Set<number>();
  if (table.kind === "inspection" || table.kind === "treasure") targets.add(table.tileIndex);
  else if (table.targets.kind === "city") {
    for (const tile of table.targets.ids) targets.add(tile);
    if (table.targets.fireWall) targets.add(table.targets.fireWall.sourceTileIndex);
  } else {
    for (const seat of table.targets.ids) targets.add(snapshot.players[seat].position);
  }

  // 沿用沙盘触区的实际投影，整叠只在原牌出现时选位一次。
  const bounds = board.getBoundingClientRect();
  const stack = slot.getBoundingClientRect();
  const obstacles = Array.from(board.querySelectorAll("[data-tile], .bv-token-target"))
    .filter(
      (node) =>
        node.matches("[data-city-target], .bv-token-target") ||
        targets.has(Number(node.getAttribute("data-tile"))),
    )
    .map((node) => node.getBoundingClientRect());
  const clearance = (top: number) =>
    Math.min(
      ...obstacles.map((box) =>
        Math.max(
          box.left - stack.right,
          stack.left - box.right,
          top - box.bottom,
          box.top - top - stack.height,
        ),
      ),
    );
  const above = clearance(stack.top);
  const below = clearance(bounds.bottom - (stack.top - bounds.top) - stack.height);
  if (above < 0 && below < 0) {
    const panel = board.closest(".game-layout")?.querySelector(".match-panel-cards");
    if (!panel) throw new Error("亮牌缺少右栏状态区");
    return panel;
  }
  return below > above ? "bottom" : "top";
}

/** 公开出牌从国号飞入，探宝成功沿相同锚点反向交给得宝席。 */
function cardFlight(target: Element | null, seat: number, duration: number) {
  const seatCash = document.querySelector(`[data-testid="${TESTIDS.seatCash(seat)}"]`);
  const origin = seatCash?.closest(".seat")?.querySelector(".pseal");
  if (origin == null || target === null) throw new Error(`亮牌缺少席位 ${seat} 或牌面锚点`);
  const from = origin.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  return {
    left: to.x,
    top: to.y,
    "--match-card-width": `${to.width}px`,
    "--public-card-from-x": `${from.x + from.width / 2 - to.x - to.width / 2}px`,
    "--public-card-from-y": `${from.y + from.height / 2 - to.y - to.height / 2}px`,
    animationDuration: `${duration}ms`,
  } as CSSProperties;
}

function PublicCardFace({
  card,
  root,
  player,
  enterMs,
}: {
  card: PublicCard | SkillPublicCard["root"];
  root: boolean;
  player: GameSnapshot["players"][number];
  enterMs: number | null;
}) {
  const target = useRef<HTMLDivElement>(null);
  const seal = playerSealPaint(player.colorIndex);
  // 当前环可先于串行播放器到达。每张牌只在首次入叠时起飞，恢复的静牌不会补飞。
  const [duration] = useState(enterMs);
  const [flight, setFlight] = useState<CSSProperties | null>(null);
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (duration === null) return;
    setFlight(cardFlight(target.current, card.seat, duration));
  }, [duration, card.seat]);
  useLayoutEffect(() => {
    if (flight === null) return;
    if (enterMs === null) {
      setFlight(null);
      return;
    }
    const node = overlay.current!;
    const land = () => setFlight(null);
    node.addEventListener("animationcancel", land);
    node.addEventListener("animationend", land);
    return () => {
      node.removeEventListener("animationcancel", land);
      node.removeEventListener("animationend", land);
    };
  }, [flight, enterMs]);
  const source = (
    <span
      className="public-card-seat"
      style={{ backgroundColor: rgba(seal.fill), color: rgba(seal.ink) }}
    >
      {player.guohao}
    </span>
  );
  const face =
    "cardId" in card ? (
      <MatchJinnangCardFace
        cardId={card.cardId}
        style={{ "--characters": card.cardId.length } as CSSProperties}
      >
        {source}
      </MatchJinnangCardFace>
    ) : (
      <MatchSkillCardFace skill={activeSkillById(card.skillId)}>{source}</MatchSkillCardFace>
    );
  const flying = flight !== null && enterMs !== null;
  return (
    <div
      className="public-card-face"
      data-root={root || undefined}
      ref={target}
      style={{ visibility: flying ? "hidden" : "visible" }}
      aria-hidden
    >
      {face}
      {flying &&
        createPortal(
          <div className="public-card-flight" aria-hidden style={flight} ref={overlay}>
            {face}
          </div>,
          document.body,
        )}
    </div>
  );
}

function useCardPosition(table: PublicCardTable | PublicExploration, snapshot: GameSnapshot) {
  const slot = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<ReturnType<typeof stackPosition> | null>(null);
  useLayoutEffect(() => {
    if (position === null && slot.current)
      setPosition(stackPosition(slot.current, table, snapshot));
  }, [position, table, snapshot]);
  return { slot, position };
}

function ExplorationNotice({
  table,
  snapshot,
}: {
  table: PublicExploration;
  snapshot: GameSnapshot;
}) {
  const { slot, position } = useCardPosition(table, snapshot);
  const cue = useFxStore((state) => state.treasureExploration);
  const reducedMotion = usePrefersReducedMotion();
  const active = !reducedMotion && position !== null && cue?.outcome === table.outcome;
  const [flight, setFlight] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!active || cue.outcome.kind !== "gained") return;
    const face = slot.current!.querySelector(".match-treasure-card");
    setFlight(cardFlight(face, cue.seat, FX.treasureExplorationMs));
  }, [active, cue, slot]);
  const notice = (
    <div
      className="public-card-slot exploration-slot"
      ref={slot}
      data-edge={typeof position === "string" ? position : undefined}
      data-reveal={active || undefined}
      style={{ animationDuration: active ? `${FX.treasureExplorationMs}ms` : undefined }}
    >
      <TreasureExploration event={table} />
      {active &&
        table.outcome.kind === "gained" &&
        flight !== null &&
        createPortal(
          <div className="exploration-flight" aria-hidden style={flight}>
            <TreasureCardFace treasure={table.outcome.treasure} />
          </div>,
          document.body,
        )}
    </div>
  );
  return position !== null && typeof position !== "string"
    ? createPortal(notice, position)
    : notice;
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
  const { slot, position } = useCardPosition(table, snapshot);
  const queued = useFxStore(
    (state) =>
      frame === null &&
      state.pendingPublicCards.some(
        (cue) => cue.gameId === snapshot.gameId && samePublicWindow(table, cue.table),
      ),
  );
  const cards =
    table.kind === "jinnang"
      ? [table.root, ...table.responses]
      : table.kind === "skill"
        ? [table.root]
        : table.response === null
          ? []
          : [table.response];
  const count = cards.length;
  const capacity =
    table.kind === "jinnang" && table.rootSeq !== null ? Math.max(count, 1 + counterCount) : count;
  const style = {
    "--stack-width": capacity === 1 ? 1 : 1 + stamp + (capacity - 1) * pitch(capacity),
    "--stack-pitch": pitch(count),
    "--stamp-space": stamp,
  } as CSSProperties;
  const label = cards
    .map((card) => {
      const action =
        "skillId" in card ? `发动${activeSkillById(card.skillId).name}` : `打出${card.cardId}`;
      return snapshot.players[card.seat].guohao + action;
    })
    .join("，");
  const verdict = { voided: "原计作废", failed: "原计落空", restored: "原计恢复" };
  const result =
    table.stage === "voided" || table.stage === "failed" || table.stage === "restored"
      ? "，" + verdict[table.stage]
      : "";
  const enterMs = reducedMotion
    ? null
    : queued
      ? PUBLIC_CARDS.enterMs
      : frame !== null && frame.enter !== null && !frame.leaving
        ? frame.enterMs
        : null;
  const stack = (
    <div
      className="public-card-slot"
      style={style}
      ref={slot}
      data-edge={typeof position === "string" ? position : undefined}
    >
      {position !== null && (
        <div
          className="public-card-table"
          role="status"
          aria-label={label + result}
          data-stage={table.stage}
          data-pending={
            (table.kind === "jinnang" &&
              table.responses.length > 0 &&
              (table.stage === "waiting" || table.stage === "settling")) ||
            undefined
          }
          data-leaving={frame?.leaving === true}
          style={{ animationDuration: frame?.leaving === true ? `${frame.exitMs}ms` : undefined }}
        >
          {cards.map((card, index) => (
            <PublicCardFace
              key={index}
              card={card}
              player={snapshot.players[card.seat]}
              root={table.kind === "jinnang" && index === 0}
              enterMs={index === count - 1 ? enterMs : null}
            />
          ))}
        </div>
      )}
    </div>
  );
  return position !== null && typeof position !== "string" ? createPortal(stack, position) : stack;
}

const CITY_ACTION = {
  upgrade: "升级",
  restore: "恢复",
  normal: "受击",
  burning: "燃烧",
  fireWall: "火烧连营",
  fireBlast: "火攻",
  jinnang: "攻城",
};

/** 短时牌面收起以后，手牌展开时也能读到最近一次实扣与归账。 */
function StrikeReceipt() {
  const frame = useFxStore((s) => s.strike.frame);
  if (frame === null) return null;
  const { strike, loss, stage } = frame;
  if (stage === "voided")
    return (
      <div className="strike-receipt" data-stage={stage} role="status">
        {strike.guohao} · {strike.cardId} · {strike.cityName} · 作废
      </div>
    );
  if (loss === null) return null;
  const label =
    strike.cardId === null
      ? CITY_ACTION[loss.origin]
      : loss.origin === "fireBlast"
        ? activeSkillById(strike.cardId).name
        : strike.cardId;
  const { group } = frame;
  if (group && (stage === "shield" || stage === "defense" || stage === "paid"))
    return (
      <div className="strike-receipt" data-stage={stage} role="status">
        <div>
          {loss.origin === "fireWall" && `${strike.guohao} · `}
          {label} · {group.cities.length} 城
        </div>
        {stage === "paid" && (
          <div className="text-money tabular-nums flex max-w-40 flex-wrap gap-x-2">
            {group.rewards.map(({ seat, guohao, amount }) => (
              <span key={seat}>
                {guohao} +{amount} 两
              </span>
            ))}
          </div>
        )}
      </div>
    );
  const takeover = stage === "taken" || stage === "paid" ? loss.takeover : null;
  return (
    <div className="strike-receipt" data-stage={stage} role="status">
      <div>
        {loss.sourceSeat !== null && `${strike.guohao} · `}
        {label} · {strike.cityName}
        {takeover && (
          <span className="text-gold-bright">
            {" "}
            · {loss.ownerGuohao}→{takeover.ownerGuohao === null ? "无主" : takeover.ownerGuohao}
          </span>
        )}
      </div>
      <div className="tabular-nums">
        {loss.shieldLoss > 0 && (
          <span>
            盾 {loss.beforeShield}→{loss.shield}{" "}
          </span>
        )}
        {stage === "upgrade" ? (
          <span>
            {loss.beforeLevel}→{loss.level}级 · {loss.beforeDefense}/
            {fullDefenseOf(loss.beforeLevel)}→{loss.defense}/{fullDefenseOf(loss.level)}
          </span>
        ) : stage === "restore" ? (
          <span className="text-money">
            防 {loss.beforeDefense}→{loss.defense} (+{loss.restored})
          </span>
        ) : (
          stage !== "shield" && (
            <span>
              防 {loss.beforeDefense}→{loss.beforeDefense - loss.defenseLoss}
              {loss.level < loss.beforeLevel &&
                stage !== "defense" &&
                ` · ${loss.beforeLevel}→${loss.level}级`}
              {loss.level < loss.beforeLevel &&
                (stage === "rebuilt" || stage === "paid") &&
                ` 防 ${loss.defense}`}
              {takeover &&
                takeover.level !== null &&
                ` · ${takeover.level}级 防 ${takeover.defense}`}
            </span>
          )
        )}
      </div>
      {takeover && takeover.reason && <div>{takeover.reason}</div>}
      {stage === "paid" && (
        <div className="text-money tabular-nums flex max-w-40 flex-wrap gap-x-2">
          {loss.rewards.map(({ seat, guohao, amount }) => (
            <span key={seat}>
              {guohao} +{amount} 两
            </span>
          ))}
        </div>
      )}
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
  const exploration = publicExploration(
    snapshot,
    useFxStore((state) => state.treasureExploration),
  );
  if (exploration !== null)
    return (
      <div className="notice-slot" data-testid={TESTIDS.noticeBanner}>
        <ExplorationNotice table={exploration} snapshot={snapshot} />
      </div>
    );
  return (
    <div className="notice-slot" data-testid={TESTIDS.noticeBanner}>
      {snapshot.pendingReaction === null && <StrikeReceipt />}
      {table !== null && (table.kind !== "inspection" || table.response !== null) && (
        <PublicCardsNotice
          key={
            table.kind === "jinnang" && table.rootSeq !== null
              ? `${snapshot.gameId}:${table.rootSeq}`
              : frame?.id
          }
          table={table}
          frame={frame}
          snapshot={snapshot}
        />
      )}
    </div>
  );
}
