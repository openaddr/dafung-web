import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal, flushSync } from "react-dom";
import { formatMoney } from "@dafung/core/engine/money";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import type { Board } from "@dafung/core/engine/board";
import { JINNANG_VERDICT, type BroadcastNotice } from "@app/fx/broadcast-notice";
import { counterLinks, counterLinkText } from "@app/fx/counter-chain";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { activeSkillById } from "@dafung/core/engine/skills";
import {
  boardClearance,
  boardTargets,
  readBoardOccupancy,
} from "@app/components/board/board-occupancy";
import { observeBoardViewport } from "@app/components/board/board-viewport";
import { MatchSkillCardFace } from "@app/components/card/MatchSkillCardFace";
import { MatchJinnangCardFace } from "@app/components/card/JinnangCardFace";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { useFxStore, type PublicCardsFx } from "@app/fx/fxStore";
import { useMotionBeat } from "@app/fx/use-motion-beat";
import type { PublicActionGroup } from "@app/fx/public-actions";
import { seatRail, visibleSeatAnchor } from "@app/fx/seat-cash";
import {
  ownFire,
  strikeReceiptFrames,
  type StrikeFrame,
  type StrikeLoss,
  type StrikeReward,
} from "@app/fx/city-strike";
import { CapitalLoss, CityLevelChange } from "@app/fx/CityCloseup";
import {
  cityDamageComparison,
  cityDecisionReading,
  cityLevelReading,
} from "@app/fx/city-settlement";
import { CityStrikeReceipt } from "./CityStrikeReceipt";
import { CITY_STRIKE, FX, PUBLIC_CARDS } from "@app/fx/timings";
import {
  confirmedFireWall,
  publicExploration,
  queuedPublicCards,
  type PublicCard,
  type PublicCardTable,
  type PublicExploration,
  type SkillPublicCard,
} from "@app/fx/public-cards";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { GameSnapshot } from "@app/store/gameStore";
import { publicCardPlacement, publicCardStack } from "./public-card-placement";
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

function useCardSlot() {
  const slot = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<ReturnType<typeof publicCardPlacement> | null>(null);
  const style = position
    ? { left: position.left, top: position.top, scale: position.scale }
    : undefined;
  return { slot, position, style, setPosition };
}

function useCardPosition(table: PublicCardTable | Pick<PublicExploration, "kind" | "tileIndex">) {
  const { slot, position, style, setPosition } = useCardSlot();
  const [announcement] = useState(table);
  const targets = useRef(new Set<Element>());
  const place = useCallback(
    (board: Element) => {
      const node = slot.current!;
      setPosition(
        publicCardPlacement(announcement, unscaledCardSize(node), readBoardOccupancy(board, node)),
      );
    },
    [announcement, slot, setPosition],
  );
  useLayoutEffect(() => {
    const board = slot.current!.closest(".board-area");
    if (!board) throw new Error("亮牌缺少沙盘");
    const map = board.querySelector("#board");
    if (!map) throw new Error("亮牌缺少城格投影");
    const location = board.querySelector("#bv-seat-location");
    if (!location) throw new Error("亮牌缺少席位定位回执");
    targets.current = new Set(boardTargets(board));
    const stop = observeBoardViewport(map, () => place(board));
    // 切席或逐格行军时回执沿用同一节点。只有变宽后真的压到牌叠才重新找空位。
    const resize = new ResizeObserver(() => {
      const node = slot.current!;
      if (!board.contains(node) || !location.matches(".bv-seat-location")) return;
      if (boardClearance(node.getBoundingClientRect(), [location.getBoundingClientRect()]) < 0)
        place(board);
    });
    resize.observe(location);
    return () => {
      stop();
      resize.disconnect();
    };
  }, [slot, place]);
  useLayoutEffect(() => {
    const node = slot.current!;
    const board = node.closest(".board-area")!;
    if (!position) {
      place(board);
      return;
    }
    // 旧判词可跨到下一次选目标。只检查新开放的入口，真正挡住时才让位。
    const choices = boardTargets(board);
    const opened = choices.filter((choice) => !targets.current.has(choice));
    targets.current = new Set(choices);
    if (opened.length === 0) return;
    const occupied = opened.map((choice) => choice.getBoundingClientRect());
    if (boardClearance(node.getBoundingClientRect(), occupied) < 0) place(board);
  });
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
  const { slot, position, style, setPosition } = useCardSlot();
  const { tileIndex } = trade;
  useLayoutEffect(() => {
    const node = slot.current!;
    const area = node.closest(".board-area");
    if (!area) throw new Error("交涉卡缺少沙盘");
    // 首次排版、横屏换向及逐笔收款改变牌面尺寸时，在绘制前贴回同一边。
    const resize = new ResizeObserver(() => {
      const bounds = area.getBoundingClientRect();
      // 沙盘有可见面积时才会投影城格。恢复布局后由同一个观察器重测。
      if (bounds.width <= 0 || bounds.height <= 0) return;
      // 整城触区以城心对称。城匾、定位与升级读数会改变外层图形的边界。
      const city = area.querySelector(`#bv-tiles ${TESTIDS.city(tileIndex)} .bv-city-press`)!;
      const cities = new Map([[tileIndex, city.getBoundingClientRect()]]);
      const next = publicCardPlacement({ kind: "trade", tileIndex }, unscaledCardSize(node), {
        bounds,
        cities,
        occupied: [],
      });
      flushSync(() => setPosition(next));
    });
    resize.observe(area);
    resize.observe(node);
    return () => resize.disconnect();
  }, [tileIndex, slot, setPosition]);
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
  const { slot, position, style } = useCardPosition({ kind: "treasure", tileIndex });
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

function ExplorationNotice({ table }: { table: PublicExploration }) {
  const { slot, position, style } = useCardPosition(table);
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
  broadcastVisible,
}: {
  broadcastVisible: boolean;
  table: PublicCardTable;
  frame: PublicCardsFx | null;
  snapshot: GameSnapshot;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const { slot, position, style: placement } = useCardPosition(table);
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
    } else if (effect === "peek" || effect === "skipDraw") {
      const name = snapshot.players[table.targets.ids[0]].guohao;
      outcome = effect === "peek" ? `，窥探${name}的锦囊` : `，${name}跳过下次摸牌`;
    }
  }
  const layout = publicCardStack(table, count);
  const style: CSSProperties & Record<`--${string}`, number> = {
    ...placement,
    "--stack-width": layout.width,
    "--stack-pitch": layout.pitch,
    "--verdict-ms": FX.sealSlamMs,
    "--stamp-space": layout.stamp,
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
  const emptyFire = !broadcastVisible && reached && confirmedFireWall(table)?.ids.length === 0;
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
      data-edge={position?.edge}
      data-theft={effect === "stealTreasure" || undefined}
      data-dismantle={effect === "dismantle" || undefined}
    >
      {position !== null && (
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
          data-chain={(table.kind === "jinnang" && table.rootSeq !== null) || undefined}
          data-aligned={frame?.aligned || undefined}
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
    </div>
  );
}

const CITY_ACTION = {
  upgrade: "升级",
  restore: "恢复",
  fortify: "布防",
  expired: "护盾到期",
  purify: "净化",
  normal: "受击",
  burning: "燃烧",
  fireWall: "火烧连营",
  fireBlast: "火攻",
  jinnang: "攻城",
};

function StrikeRewards({ rewards }: { rewards: readonly StrikeReward[] }) {
  return (
    <div className="text-money tabular-nums flex max-w-40 flex-wrap gap-x-2">
      {rewards.map(({ seat, guohao, amount }) => (
        <span key={seat} className="whitespace-nowrap">
          {guohao} +{formatMoney(amount)}
        </span>
      ))}
    </div>
  );
}

function StrikeValues({
  stage,
  loss,
  grouped,
}: {
  stage: StrikeFrame["stage"];
  loss: StrikeLoss;
  grouped: boolean;
}) {
  if (loss.origin === "purify") return <span>清除燃烧 {loss.beforeBurning.marks} 枚</span>;
  if (loss.beforeLevel === undefined)
    return (
      <span>
        盾 {loss.beforeShield}→{loss.shield} · 防 {loss.defense}
        {loss.origin === "fortify" &&
          ` · 新盾第${loss.shieldBatches.at(-1)!.expiresRound}轮${loss.ownerGuohao}席到期`}
      </span>
    );
  if (loss.origin === "restore")
    return (
      <span className="text-money">
        防 {loss.beforeDefense}→{loss.defense}
        {loss.shield > 0 && ` · 盾 ${loss.shield}`}
        {loss.rankingCleared && " · 伤害榜已清空"}
      </span>
    );
  const fire = loss.origin === "fireWall" || (grouped && loss.origin === "burning");
  if (fire && loss.impact === "hit" && loss.shieldLoss === 0)
    return (
      <span className="text-danger">
        防 −{loss.defenseLoss}（{loss.beforeDefense}→{loss.defense}）
      </span>
    );
  // 退盾和扣防分拍。全被护盾吸收时保留当时的防御值。
  const singleAttack = loss.origin === "jinnang" || loss.origin === "fireBlast";
  const defense = stage !== "shield" && (loss.defenseLoss > 0 || loss.origin === "upgrade");
  return (
    <>
      {loss.shieldLoss > 0 && (
        <span className="text-danger">
          盾 {loss.beforeShield}→{loss.shield}{" "}
        </span>
      )}
      {singleAttack && loss.shieldLoss === 0 && <span>盾 {loss.shield} · </span>}
      {!defense && (fire || singleAttack || loss.origin === "burning") && (
        <span>
          防 {loss.beforeDefense}
          {loss.defenseLoss === 0 && " 不变"}
        </span>
      )}
      {defense &&
        (loss.origin === "upgrade" || loss.impact === "demolished" ? (
          <CityLevelChange loss={loss} stage={stage} />
        ) : (
          <span className="text-danger">
            {grouped &&
            loss.impact === "conquest" &&
            !((stage === "taken" || stage === "paid") && loss.takeover?.decision === null)
              ? `防 −${loss.defenseLoss}`
              : `防 ${loss.beforeDefense}→${loss.beforeDefense - loss.defenseLoss}`}
          </span>
        ))}
    </>
  );
}

/** 多城在同一次实际命中后分别揭晓。到期燃烧也保留每座城自己的施火者。 */
function StrikeFacts({
  frame,
  groupStage,
}: {
  frame: StrikeFrame;
  groupStage?: StrikeFrame["stage"];
}) {
  const { strike, loss, stage } = frame;
  if (!loss || (stage === "shield" && loss.shieldLoss === 0)) return null;
  const takeover = stage === "taken" || stage === "paid" ? loss.takeover : null;
  const grouped = groupStage !== undefined;
  const capital = loss.impact === "capitalBreached";
  // 逐城揭晓时让当前城排在右栏最前。整组归账后，手牌架上沿优先显示都城实扣。
  const focus =
    grouped &&
    (groupStage === "paid"
      ? capital
      : stage !== "shield" && stage !== "defense" && stage !== "paid");
  return (
    <div className="tabular-nums" data-strike-focus={focus || undefined}>
      {ownFire(frame) && <span className="text-gold-bright">己方城池</span>}
      {(grouped || strike.fireSource) && (
        <>
          {strike.cityName}
          {loss.origin === "burning" && loss.sourceSeat !== null && ` · ${strike.guohao}`}{" "}
        </>
      )}
      {loss.takeover && !takeover && <span>{loss.ownerGuohao} </span>}
      {capital && stage !== "shield" && (
        <span className="text-gold-bright">
          {loss.ownerGuohao}都城 {loss.level}级{" "}
        </span>
      )}
      <StrikeValues loss={loss} stage={stage} grouped={grouped} />
      {loss.origin === "fireBlast" &&
        loss.burning &&
        (stage !== "shield" || loss.defenseLoss === 0) && <span> · 燃烧</span>}
      {groupStage === "paid" &&
        loss.impact === "hit" &&
        loss.rewards.map(({ seat, amount }) => (
          <span className="text-money float-right" key={seat}>
            +{formatMoney(amount)}
          </span>
        ))}
      {capital && (
        <>
          {" "}
          <CapitalLoss stage={stage} loss={loss} />
        </>
      )}
      {takeover && (
        <>
          <span className="strike-takeover text-gold-bright">
            {" · "}
            {grouped && takeover.decision
              ? `${takeover.ownerGuohao}接管`
              : `${loss.ownerGuohao}→${takeover.toSeat === null ? "无主" : takeover.ownerGuohao}`}
          </span>
          {grouped && takeover.decision && ` · ${takeover.decision.reason}`}
          {grouped &&
            takeover.decision &&
            loss.beforeLevel !== undefined &&
            ` · ${loss.ownerGuohao}防 ${loss.beforeDefense}→0`}
          {takeover.level !== null && ` · ${cityLevelReading(takeover.level, takeover.defense)}`}
          {takeover.decision && (
            <div className="text-paper-dim">
              {grouped && loss.sourceSeat !== null && `${strike.guohao}最后一击 · `}
              {(grouped ? cityDamageComparison : cityDecisionReading)(
                takeover.decision,
                takeover.ownerGuohao,
                loss.sourceSeat === null ? null : strike.guohao,
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 城旁实扣跟随沙盘演出。需要占用右翼的文字回执只交给播报页。 */
function StrikeReceipt({
  table,
  board,
  verdict,
  broadcastVisible,
}: {
  broadcastVisible: boolean;
  table: PublicCardTable | null;
  board: Board;
  verdict: BroadcastNotice | null;
}) {
  const frame = useFxStore((s) => s.strike.frame);
  if (frame === null) return null;
  const { strike, loss, stage, group } = frame;
  if (stage === "voided") {
    if (!verdict || table?.kind !== "jinnang" || table.stage !== "voided") return null;
    return (
      <CityStrikeReceipt frame={frame} broadcastVisible={broadcastVisible}>
        <div>{verdict.text}</div>
        <div>
          目标{strike.cityName}
          {table.targets.kind === "city" &&
            table.targets.fireWall &&
            ` · ${table.targets.ids.map((index) => board.at(index).name).join("、")}`}
          {" · "}
          {verdict.prevented}
        </div>
      </CityStrikeReceipt>
    );
  }
  if (loss === null) {
    if (stage !== "target" || confirmedFireWall(table)?.ids.length !== 0) return null;
    return (
      <CityStrikeReceipt frame={frame} broadcastVisible={broadcastVisible}>
        {strike.guohao} · {strike.cardId} · 目标{strike.cityName} · 没有城池受击
      </CityStrikeReceipt>
    );
  }
  const { fireSource } = strike;
  const cities = strikeReceiptFrames(frame);
  const label =
    strike.cardId === null
      ? CITY_ACTION[loss.origin]
      : loss.origin === "fireBlast"
        ? activeSkillById(strike.cardId).name
        : strike.cardId;
  const lastHit = !group && loss.takeover !== null && (stage === "taken" || stage === "paid");
  return (
    <CityStrikeReceipt frame={frame} broadcastVisible={broadcastVisible}>
      <div className="strike-summary">
        <span>
          {loss.sourceSeat !== null &&
            (!group || loss.origin !== "burning") &&
            `${strike.guohao}${lastHit ? "最后一击" : ""} · `}
          {label}
          {table?.stage === "restored" && "恢复生效"}
          {fireSource ? (
            <>
              {` · 目标${fireSource.cityName}`}
              {!cities.some((city) => city.strike.tileIndex === fireSource.tileIndex) && "免伤"}
            </>
          ) : group ? (
            ` · ${group.cities.length} 城`
          ) : (
            ` · ${strike.cityName}`
          )}
        </span>
        {loss.origin === "fireBlast" && loss.rewards.length === 0 && (
          <span>实收 {formatMoney(0)}</span>
        )}
        {stage === "paid" && <StrikeRewards rewards={group ? group.rewards : loss.rewards} />}
      </div>
      {cities.map((city) => (
        <StrikeFacts key={city.strike.tileIndex} frame={city} groupStage={group && stage} />
      ))}
    </CityStrikeReceipt>
  );
}

/** 放到桌面的公开牌，独立于播报页的文字记录。 */
export function NoticeBanner({
  groups,
  table,
  frame,
  snapshot,
  board,
  verdict,
  broadcastVisible,
}: {
  groups: readonly PublicActionGroup[];
  broadcastVisible: boolean;
  table: PublicCardTable | null;
  frame: PublicCardsFx | null;
  snapshot: GameSnapshot;
  board: Board;
  verdict: BroadcastNotice | null;
}) {
  const cue = useFxStore((state) => state.treasureExploration);
  const trade = useBoardTrade(snapshot, board, groups);
  const borrowed = useBorrowedCard(groups);
  // 摘要可能已经含下一张寻宝。只让未读完的识破终判优先，上席仍在行军时可立即静读。
  const readingCounter = useFxStore(
    (state) =>
      state.pendingExplorations.length > 0 &&
      (state.publicCards?.verdict !== undefined ||
        state.pendingPublicCards.some((card) => card.verdict)),
  );
  const exploration =
    readingCounter && cue === null && snapshot.pendingReaction === null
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
      {snapshot.pendingReaction === null && borrowed && (
        <BorrowedCardFace
          key={borrowed.id}
          frame={borrowed.frame}
          cardId={borrowed.cardId}
          player={snapshot.players[borrowed.seat]}
        />
      )}
      {snapshot.pendingReaction === null && (
        <StrikeReceipt
          table={table}
          board={board}
          verdict={verdict}
          broadcastVisible={broadcastVisible}
        />
      )}
      {table !== null && (table.kind !== "inspection" || table.response !== null) && (
        <PublicCardsNotice
          broadcastVisible={broadcastVisible}
          key={
            table.kind === "jinnang" && table.rootSeq !== null
              ? `${snapshot.gameId}:${table.rootSeq}`
              : frame?.replacement
                ? `swap-${frame.id}`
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
