import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { formatMoney } from "@dafung/core/engine/money";
import type { Board } from "@dafung/core/engine/board";
import { JINNANG_VERDICT } from "@app/fx/broadcast-notice";
import { counterLinks, counterLinkText } from "@app/fx/counter-chain";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { activeSkillById } from "@dafung/core/engine/skills";
import { commitBoardOccupancy, observeBoardOccupancy } from "@app/components/board/board-occupancy";
import { MatchSkillCardFace } from "@app/components/card/MatchSkillCardFace";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { useFxStore, type PublicCardsFx } from "@app/fx/fxStore";
import { useMotionBeat } from "@app/fx/use-motion-beat";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { seatRail, visibleSeatAnchor } from "@app/fx/seat-cash";
import type { StrikeFrame } from "@app/fx/city-strike";
import { CITY_STRIKE, FX, PUBLIC_CARDS } from "@app/fx/timings";
import {
  cardLevy,
  confirmedFireWall,
  directLevy,
  previousCard,
  publicExploration,
  queuedPublicCards,
  type PublicCard,
  type PublicCardTable,
  type PublicExploration,
  type SkillPublicCard,
} from "@app/fx/public-cards";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { GameSnapshot } from "@app/store/gameStore";
import { cardAnchor, publicCardPlacement, publicCardStack } from "./public-card-placement";
import { CounterTargets, LevyAmount, PreviousCard } from "./CounterTrace";
import { TESTIDS } from "./testids";
import { MatchSeal } from "./MatchHeading";
import { ExchangeCards, exchangeReading, useBorrowedCard, useExchange } from "./SkillTransfer";
import { Sym } from "../shared/Sym";
import { TreasureExploration } from "./TreasureExploration";
import {
  TreasureTransfer,
  StolenTreasure,
  useBoardTrade,
  type BoardTrade,
} from "./TreasureTransfer";

/** 公开出牌从国号飞入，探宝成功沿相同锚点反向交给得宝席。 */
function cardFlight(
  target: Element | null,
  seat: number,
  duration: number,
  rail = seatRail(),
  scale = 1,
  fromHand = false,
) {
  const origin = fromHand
    ? rail.querySelector(`[data-hand-count-seat="${seat}"]`)
    : rail
        .querySelector(`[data-testid="${TESTIDS.seatCash(seat)}"]`)
        ?.closest(".seat")
        ?.querySelector(".pseal");
  if (origin == null || target === null) throw new Error(`亮牌缺少席位 ${seat} 或牌面锚点`);
  const from = visibleSeatAnchor(rail, origin);
  if (from === null) return null;
  return cardLanding(from, target.getBoundingClientRect(), duration, scale);
}

function cardLanding(from: DOMRect, to: DOMRect, duration: number, scale: number) {
  return {
    left: to.x,
    top: to.y,
    "--match-card-width": `${to.width / scale}px`,
    "--public-card-from-x": `${(from.x + from.width / 2 - to.x - to.width / 2) / scale}px`,
    "--public-card-from-y": `${(from.y + from.height / 2 - to.y - to.height / 2) / scale}px`,
    animationDuration: `${duration}ms`,
  };
}

function PublicCardFace({
  card,
  root,
  reply,
  scale,
  player,
  enterMs,
  discardDelay,
}: {
  card: PublicCard | SkillPublicCard["root"];
  root: boolean;
  reply: boolean;
  scale: number;
  player: GameSnapshot["players"][number];
  enterMs: number | null;
  /** 实弃从目标公开张数离手，绝不定位原手牌。 */
  discardDelay?: number;
}) {
  const discarded = discardDelay !== undefined;
  const target = useRef<HTMLDivElement>(null);
  const seal = playerSealPaint(player.colorIndex);
  // 当前环可先于串行播放器到达。每张牌只在首次入叠时起飞，恢复的静牌不会补飞。
  const [{ duration, flightScale }] = useState({
    duration: enterMs,
    flightScale: reply ? scale : 1,
  });
  const [flight, setFlight] = useState<CSSProperties | null>(null);
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (duration === null || flightScale === 0) return;
    // 识破在叠牌内入位，位移同样经过外层缩放。原牌在全屏飞行层，用屏幕坐标。
    setFlight(cardFlight(target.current, card.seat, duration, seatRail(), flightScale, discarded));
  }, [duration, card.seat, flightScale, discarded]);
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
      data-long={player.guohao.length > 1 || undefined}
      style={{ backgroundColor: rgba(seal.fill), color: rgba(seal.ink) }}
    >
      {player.guohao}
    </span>
  );
  const face =
    "cardId" in card ? (
      <MatchJinnangCardFace cardId={card.cardId} data-discarded={discarded || undefined}>
        {source}
        {discarded && <span className="public-discard-count">−1</span>}
      </MatchJinnangCardFace>
    ) : (
      <MatchSkillCardFace skill={activeSkillById(card.skillId)}>{source}</MatchSkillCardFace>
    );
  const flying = flight !== null && enterMs !== null;
  // 后续识破从既有叠牌背后入位。仍从出手席起飞，不跨到原计的国号、竖题上方。
  const moving = flying && (
    <div
      className="public-card-flight"
      aria-hidden
      style={
        reply
          ? { ...flight, left: 0, top: 0 }
          : discarded
            ? { ...flight, animationDelay: `${discardDelay}ms` }
            : flight
      }
      ref={overlay}
    >
      {face}
    </div>
  );
  return (
    <div
      className="public-card-face"
      data-root={root || undefined}
      ref={target}
      style={{ visibility: flying ? "hidden" : "visible" }}
      aria-hidden
    >
      {face}
      {reply && (
        <svg className="counter-link" viewBox="0 0 10 16">
          <path d="M1 8 9 1 7 8l2 7Z" />
        </svg>
      )}
      {reply ? moving : flying && createPortal(moving, document.body)}
    </div>
  );
}

/** 重新选位要用牌面原尺寸，不能在上次的缩放结果上继续缩小。 */
function unscaledCardSize(node: HTMLDivElement) {
  const { width, height } = node.getBoundingClientRect();
  const scale = Number(node.style.getPropertyValue("scale"));
  return scale > 0 ? { width: width / scale, height: height / scale } : { width, height };
}

/** 所有提示卡共用上下两个锚点。定位、收付和其他操作不重新选边。 */
function useCardPosition(tileIndex: number) {
  const slot = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<ReturnType<typeof publicCardPlacement> | null>(null);
  useLayoutEffect(() => {
    const node = slot.current!;
    const area = node.closest(".board-area");
    if (!area) throw new Error("亮牌缺少沙盘");
    return observeBoardOccupancy(area, "card", (read, layout) => {
      if (!layout) return;
      const { bounds, cities } = read(node);
      // 投影前只有城格，投影后取以城心对称的触区，避免城匾与回执改变定边。
      const hit = area.querySelector("#bv-tiles " + TESTIDS.city(tileIndex) + " .bv-city-press");
      const center = hit === null ? cities.get(tileIndex)! : hit.getBoundingClientRect();
      const next = publicCardPlacement(unscaledCardSize(node), bounds, center);
      setPosition((last) =>
        last &&
        last.left === next.left &&
        last.top === next.top &&
        last.scale === next.scale &&
        last.edge === next.edge
          ? last
          : next,
      );
    });
  }, [tileIndex]);
  useLayoutEffect(() => {
    commitBoardOccupancy(slot.current!.closest(".board-area")!);
  });
  const style = position
    ? { left: position.left, top: position.top, scale: position.scale }
    : undefined;
  return { slot, position, style };
}

function TradeNotice({
  trade,
  snapshot,
  board,
}: {
  trade: BoardTrade;
  snapshot: GameSnapshot;
  board: Board;
}) {
  const { tileIndex } = trade;
  const { slot, position, style } = useCardPosition(cardAnchor({ kind: "trade", tileIndex }));
  return (
    <div
      ref={slot}
      className="public-card-slot treasure-transfer-slot"
      style={style}
      data-edge={position?.edge}
    >
      <TreasureTransfer transfer={trade} snapshot={snapshot} city={board.at(tileIndex).name} />
    </div>
  );
}

function BorrowedCardFace({
  frame,
  cardId,
  player,
}: {
  frame: StrikeFrame;
  cardId: string;
  player: GameSnapshot["players"][number];
}) {
  const { tileIndex, cityName } = frame.strike;
  const { slot, position, style } = useCardPosition(tileIndex);
  const reduced = usePrefersReducedMotion();
  const moved = useRef(false);
  useLayoutEffect(() => {
    if (!position || moved.current) return;
    moved.current = true;
    if (reduced || frame.aligned) return;
    const target = slot.current!;
    const source = target
      .closest(".board-area")!
      .querySelector(`#bv-tiles ${TESTIDS.city(tileIndex)}`)!;
    const face = target.querySelector<HTMLElement>(".match-card-frame")!;
    const landing = cardLanding(
      source.getBoundingClientRect(),
      face.getBoundingClientRect(),
      FX.handDrawMs,
      position.scale,
    );
    face.style.setProperty("--public-card-from-x", landing["--public-card-from-x"]);
    face.style.setProperty("--public-card-from-y", landing["--public-card-from-y"]);
    face.style.animationDuration = landing.animationDuration;
    face.classList.add("borrowed-card");
    return () => face.classList.remove("borrowed-card");
  }, [position, tileIndex, slot, reduced, frame.aligned]);
  return (
    <div
      ref={slot}
      className="public-card-slot treasure-transfer-slot"
      style={style}
      data-edge={position?.edge}
    >
      <div
        className="treasure-transfer"
        role="status"
        aria-label={`${player.guohao}草船借箭，从${cityName}收下${cardId}`}
      >
        {cityName}
        <Sym name="back" className="rotate-180" size={16} />
        <MatchJinnangCardFace cardId={cardId} />
        <MatchSeal player={player} />
      </div>
    </div>
  );
}

function ExplorationNotice({ table, previous }: { table: PublicExploration; previous: ReactNode }) {
  const { slot, position, style } = useCardPosition(cardAnchor(table));
  const cue = useFxStore((state) => state.treasureExploration);
  const result = useFxStore((state) => state.explorationStep === "result");
  const reducedMotion = usePrefersReducedMotion();
  const active =
    !reducedMotion && position !== null && cue?.outcome === table.outcome && !cue.aligned;
  const [flight, setFlight] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!active || cue.outcome.kind !== "gained") return;
    const face = slot.current!.querySelector(".match-treasure-card");
    const rail = seatRail();
    const duration = FX.treasureExplorationMs - 2 * FX.sealSlamMs;
    // 手动滚动只改在途落点。离开可见范围就收牌，滚回时不重播。
    const place = () => {
      const next = cardFlight(face, cue.seat, duration, rail);
      setFlight(next);
      if (next === null) rail.removeEventListener("scroll", place);
    };
    rail.addEventListener("scroll", place);
    place();
    return () => rail.removeEventListener("scroll", place);
  }, [active, cue, slot]);
  return (
    <div
      className="public-card-slot exploration-slot"
      ref={slot}
      data-edge={position?.edge}
      data-reveal={active || undefined}
      style={{
        ...style,
        animationDuration: active ? `${FX.treasureExplorationMs}ms` : undefined,
      }}
    >
      <TreasureExploration event={table} />
      {previous}
      {active &&
        table.outcome.kind === "gained" &&
        flight !== null &&
        createPortal(
          <div
            className="exploration-flight"
            data-arriving={result || undefined}
            data-testid={TESTIDS.treasureFlight(cue.seat)}
            aria-hidden
            style={flight}
          >
            <TreasureCardFace treasure={table.outcome.treasure} />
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
  previous,
  board,
  levy,
}: {
  table: PublicCardTable;
  frame: PublicCardsFx | null;
  snapshot: GameSnapshot;
  previous: ReactNode;
  board: Board;
  levy?: number;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const queued = useFxStore(
    (state) =>
      queuedPublicCards(state.pendingPublicCards, snapshot.gameId, table, frame) !== undefined,
  );
  const links = table.kind === "jinnang" ? counterLinks(table) : [];
  const cards =
    table.kind === "jinnang"
      ? [table.root, ...links.map(({ card }) => card)]
      : table.kind === "skill"
        ? [table.root]
        : table.response === null
          ? []
          : [table.response];
  const count = cards.length;
  const discard = table.kind === "jinnang" ? table.dismantle : undefined;
  const grip = useMotionBeat(discard && !reducedMotion ? frame?.pawnBeat : undefined);
  const effect = table.kind === "jinnang" ? jinnangCardOf(table.root.cardId).effect.kind : null;
  const exchange = useExchange(
    table.kind === "skill" ? table.exchange : undefined,
    frame?.replacement,
  );
  let outcome = exchange ? exchangeReading(exchange) : "";
  if (
    table.kind === "jinnang" &&
    table.targets.kind === "seat" &&
    (table.stage === "played" || table.stage === "restored")
  ) {
    if (discard) {
      const name = snapshot.players[discard.targetSeat].guohao;
      outcome = `，${name}${discard.discardedCardId === null ? "无牌可弃" : "弃置" + discard.discardedCardId}`;
    } else if (levy !== undefined) {
      outcome = `，实收 ${formatMoney(levy)}`;
    } else if (effect === "peek" || effect === "skipDraw") {
      const name = snapshot.players[table.targets.ids[0]].guohao;
      outcome = effect === "peek" ? `，窥探${name}的锦囊` : `，${name}跳过下次摸牌`;
    }
  }
  const layout = publicCardStack(count, !!previous);
  const { slot, position, style: placement } = useCardPosition(cardAnchor(table));
  const chain = table.kind === "jinnang" && table.rootSeq !== null;
  const style: CSSProperties & Record<`--${string}`, number> = {
    ...placement,
    "--stack-width": layout.width,
    "--stack-pitch": layout.pitch,
    "--verdict-ms": FX.sealSlamMs,
    "--stamp-space": layout.stamp,
    "--exit-ms": frame === null ? 0 : frame.exitMs,
  };
  const label = cards
    .map((card, index) => {
      const actor = snapshot.players[card.seat].guohao;
      if ("skillId" in card) return `${actor}发动${activeSkillById(card.skillId).name}`;
      if (table.kind !== "jinnang" || index === 0) return `${actor}打出${card.cardId}`;
      return counterLinkText(links[index - 1], snapshot.players);
    })
    .join("，");

  const reached = useFxStore(
    ({ strike }) => strike.frame?.strike === frame?.strike && strike.frame?.stage === "target",
  );
  const emptyFire = reached && confirmedFireWall(table)?.ids.length === 0;
  const result =
    table.stage === "voided" || table.stage === "failed" || table.stage === "restored"
      ? "，" + JINNANG_VERDICT[table.stage]
      : "";
  // 连线接手时原牌已经落定。不能等 WebView 补发 animationend，让旧尺寸的飞牌盖住城况。
  const landed = useFxStore(
    ({ strike }) =>
      frame?.enter === "root" && frame.strike !== undefined && strike.frame?.stage !== "card",
  );
  const enterMs =
    reducedMotion || landed
      ? null
      : queued
        ? PUBLIC_CARDS.enterMs
        : frame !== null && frame.enter !== null && !frame.leaving
          ? frame.enterMs
          : null;
  return (
    <div
      className="public-card-slot"
      style={style}
      ref={slot}
      data-exchange={exchange && true}
      data-counter={chain || undefined}
      data-edge={position?.edge}
      data-theft={table.kind === "jinnang" && table.theft ? true : undefined}
      data-dismantle={discard && true}
    >
      {position !== null && count > 0 && (
        <div
          className="public-card-table"
          // 活窗由应答公告通知。整叠按序可查，只在揭晓后主动报告判词。
          role={table.stage === "waiting" ? "img" : "status"}
          aria-label={label + result + outcome + (emptyFire ? "，无城受击" : "")}
          aria-description={
            table.stage === "waiting"
              ? "等待响应"
              : table.stage === "settling"
                ? "待结算"
                : undefined
          }
          data-stage={table.stage}
          data-chain={chain || undefined}
          data-aligned={frame?.aligned || undefined}
          data-pending={
            (table.kind === "jinnang" &&
              table.responses.length > 0 &&
              (table.stage === "waiting" || table.stage === "settling")) ||
            undefined
          }
          data-leaving={frame?.leaving === true}
        >
          {cards.map((card, index) => (
            <PublicCardFace
              key={index}
              card={card}
              player={snapshot.players[card.seat]}
              root={table.kind === "jinnang" && index === 0}
              reply={index > 0}
              scale={position.scale}
              enterMs={index === count - 1 ? enterMs : null}
            />
          ))}
          {emptyFire && (
            <span
              className="public-fire-clear"
              aria-hidden="true"
              style={{
                animationDuration: `${CITY_STRIKE.feedbackMs}ms`,
                animationDelay:
                  frame?.strike && !frame.aligned
                    ? `${CITY_STRIKE.line(frame.strike.nearby)}ms`
                    : undefined,
              }}
            >
              无城受击
            </span>
          )}
        </div>
      )}
      {position !== null && chain && (
        <CounterTargets board={board} players={snapshot.players} table={table} levy={levy} />
      )}
      {position !== null && !chain && levy !== undefined && <LevyAmount amount={levy} />}
      {position !== null &&
        discard &&
        (discard.discardedCardId === null ? (
          <div className="empty-grip" aria-hidden>
            <MatchSeal player={snapshot.players[discard.targetSeat]} />
            <span>0</span>
          </div>
        ) : (
          <PublicCardFace
            card={{ seat: discard.targetSeat, cardId: discard.discardedCardId }}
            player={snapshot.players[discard.targetSeat]}
            root={false}
            reply={false}
            scale={position.scale}
            enterMs={grip && grip.delay > -grip.duration ? grip.duration : null}
            discardDelay={grip ? grip.delay : 0}
          />
        ))}
      {exchange && <ExchangeCards exchange={exchange} aligned={frame?.aligned} />}
      {table.kind === "jinnang" && table.theft && (
        <StolenTreasure snapshot={snapshot} thiefSeat={table.root.seat} {...table.theft} />
      )}
      {previous}
    </div>
  );
}

/** 公开记录仍可查阅，挂在沙盘的结果只亮一次。相邻行动交接时旧计时器随之撤销。 */
function useBriefResult<T>(key: T | null, duration: number) {
  const [expired, setExpired] = useState<T | null>(null);
  useLayoutEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => setExpired(key), duration);
    return () => clearTimeout(timer);
  }, [key, duration]);
  return key !== null && key !== expired;
}

export function NoticeBanner({
  groups,
  table,
  frame,
  snapshot,
  board,
}: {
  groups: readonly PublicActionGroup[];
  table: PublicCardTable | null;
  frame: PublicCardsFx | null;
  snapshot: GameSnapshot;
  board: Board;
}) {
  const cue = useFxStore((state) => state.treasureExploration);
  const trade = useBoardTrade(snapshot, board, groups);
  const borrowed = useBorrowedCard(groups);
  const playback = useFxStore((state) => state.strike);
  const progressSeq = useFxStore((state) => state.progress?.seq);
  const current =
    snapshot.pendingReaction !== null
      ? snapshot.pendingReaction
      : frame?.turn === snapshot.turnNumber && table?.kind === "jinnang" && directLevy(table)
        ? table
        : null;
  const prior =
    current && previousCard(groups, snapshot.turnNumber, playback, progressSeq, current);
  const showPrior = useBriefResult(prior ? prior.id : null, PUBLIC_CARDS.holdMs);
  const borrowedVisible = useBriefResult(borrowed ? borrowed.id : null, PUBLIC_CARDS.holdMs);
  const showBorrowed = borrowedVisible && snapshot.pendingReaction === null && trade === null;
  const previous = showPrior && prior && (
    <PreviousCard previous={prior} players={snapshot.players} board={board} />
  );
  // 摘要可能已经含下一张寻宝。只让未读完的识破终判优先，上席仍在行军时可立即静读。
  const readingCounter = useFxStore(
    (state) =>
      state.pendingExplorations.length > 0 &&
      (state.publicCards?.verdict !== undefined ||
        state.pendingPublicCards.some((card) => card.verdict)),
  );
  // 收窗或对齐时可先静读摘要，飞牌交还后不把同一笔结果常驻在沙盘。
  const showLast = useBriefResult(snapshot.lastExploration, FX.treasureExplorationMs);
  const exploration =
    (readingCounter || !showLast) && cue === null && snapshot.pendingReaction === null
      ? null
      : publicExploration(snapshot, cue);
  if (exploration !== null)
    return (
      <div className="notice-slot" data-testid={TESTIDS.noticeBanner}>
        <ExplorationNotice
          key={
            cue?.outcome === exploration.outcome ? `exploration-${cue.id}` : exploration.tileIndex
          }
          table={exploration}
          previous={snapshot.pendingReaction === null ? null : previous}
        />
      </div>
    );
  return (
    <div className="notice-slot" data-testid={TESTIDS.noticeBanner}>
      {table === null && trade !== null && (
        <TradeNotice
          key={`trade-${trade.tileIndex}`}
          trade={trade}
          snapshot={snapshot}
          board={board}
        />
      )}
      {showBorrowed && borrowed && (
        <BorrowedCardFace
          key={borrowed.id}
          frame={borrowed.frame}
          cardId={borrowed.cardId}
          player={snapshot.players[borrowed.seat]}
        />
      )}
      {!showBorrowed &&
        table !== null &&
        (table.kind !== "inspection" || table.response !== null || previous) && (
          <PublicCardsNotice
            key={
              table.kind === "jinnang" && table.rootSeq !== null
                ? `${snapshot.gameId}:${table.rootSeq}`
                : table.kind === "inspection" && table.stage === "waiting"
                  ? `inspection-${table.tileIndex}`
                  : frame?.replacement
                    ? `swap-${frame.id}`
                    : frame?.id
            }
            table={table}
            frame={frame}
            snapshot={snapshot}
            previous={previous}
            board={board}
            levy={cardLevy(groups, frame, playback, progressSeq)}
          />
        )}
    </div>
  );
}
