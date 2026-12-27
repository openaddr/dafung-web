import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { formatMoney } from "@dafung/core/engine/money";
import type { Board } from "@dafung/core/engine/board";
import { JINNANG_VERDICT, type BroadcastNotice } from "@app/fx/broadcast-notice";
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
import { seatRail, visibleSeatAnchor } from "@app/fx/seat-cash";
import {
  strikeFrames,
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
import { CITY_STRIKE, FX, holdReadout, nextFrame, PUBLIC_CARDS } from "@app/fx/timings";
import {
  confirmedFireWall,
  publicExploration,
  samePublicWindow,
  type PublicCard,
  type PublicCardTable,
  type PublicExploration,
  type SkillPublicCard,
} from "@app/fx/public-cards";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import type { GameSnapshot } from "@app/store/gameStore";
import { publicCardPlacement, publicCardStack } from "./public-card-placement";
import { TESTIDS } from "./testids";
import { TreasureExploration } from "./TreasureExploration";

/** 公开出牌从国号飞入，探宝成功沿相同锚点反向交给得宝席。 */
function cardFlight(target: Element | null, seat: number, duration: number, rail = seatRail()) {
  const seatCash = rail.querySelector(`[data-testid="${TESTIDS.seatCash(seat)}"]`);
  const origin = seatCash?.closest(".seat")?.querySelector(".pseal");
  if (origin == null || target === null) throw new Error(`亮牌缺少席位 ${seat} 或牌面锚点`);
  const from = visibleSeatAnchor(rail, origin);
  if (from === null) return null;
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
  reply,
  player,
  enterMs,
}: {
  card: PublicCard | SkillPublicCard["root"];
  root: boolean;
  reply: boolean;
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
      data-long={player.guohao.length > 1 || undefined}
      style={{ backgroundColor: rgba(seal.fill), color: rgba(seal.ink) }}
    >
      {player.guohao}
    </span>
  );
  const face =
    "cardId" in card ? (
      <MatchJinnangCardFace cardId={card.cardId}>{source}</MatchJinnangCardFace>
    ) : (
      <MatchSkillCardFace skill={activeSkillById(card.skillId)}>{source}</MatchSkillCardFace>
    );
  const flying = flight !== null && enterMs !== null;
  // 后续识破从既有叠牌背后入位。仍从出手席起飞，不跨到原计的国号、竖题上方。
  const moving = flying && (
    <div
      className="public-card-flight"
      aria-hidden
      style={reply ? { ...flight, left: 0, top: 0 } : flight}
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
      {reply ? moving : flying && createPortal(moving, document.body)}
    </div>
  );
}

function stackPosition(board: Element, slot: Element, table: PublicCardTable | PublicExploration) {
  // 叠牌始终保留沙盘外框。探宝在右翼会缩窄、限高，换向时先回原容器实测。
  if (table.kind === "treasure" && !board.contains(slot)) return null;
  const geometry = readBoardOccupancy(board, slot);
  const spot = publicCardPlacement(table, slot.getBoundingClientRect(), geometry);
  // 跨栏时 Portal 会重新挂载，记住已入叠的牌与已显示的判词，避免重播。
  const stack = slot.querySelector<HTMLElement>(".public-card-table");
  const shown = stack === null ? 0 : stack.childElementCount;
  const restored = stack?.dataset.stage === "restored";
  if (spot)
    return {
      edge: spot.edge,
      style: { left: spot.left, top: spot.top },
      panel: null,
      shown,
      restored,
    };
  const panel = board.closest(".game-layout")?.querySelector(".match-panel-cards");
  if (!panel) throw new Error("亮牌缺少右栏状态区");
  return { edge: "panel", style: {}, panel, shown, restored };
}

function useCardPosition(table: PublicCardTable | PublicExploration) {
  const slot = useRef<HTMLDivElement>(null);
  const [announcement] = useState(table);
  const [{ position, relocated }, setPlacement] = useState<{
    position: ReturnType<typeof stackPosition>;
    relocated: boolean;
  }>({ position: null, relocated: false });
  const targets = useRef(new Set<Element>());
  const place = useCallback(
    (board: Element) => {
      const next = stackPosition(board, slot.current!, announcement);
      setPlacement((last) => ({
        position: next,
        relocated:
          last.relocated || (last.position !== null && last.position.panel !== next?.panel),
      }));
    },
    [announcement],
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
  }, [place]);
  useLayoutEffect(() => {
    if (position?.panel) return;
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
  return { slot, position, relocated };
}

function ExplorationNotice({ table }: { table: PublicExploration }) {
  const { slot, position, relocated } = useCardPosition(table);
  const cue = useFxStore((state) => state.treasureExploration);
  const reducedMotion = usePrefersReducedMotion();
  const active =
    !reducedMotion &&
    !relocated &&
    position !== null &&
    cue?.outcome === table.outcome &&
    !cue.aligned;
  const [flight, setFlight] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!active || cue.outcome.kind !== "gained") return;
    const face = slot.current!.querySelector(".match-treasure-card");
    const rail = seatRail();
    const duration = FX.treasureExplorationMs;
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
  const notice = (
    <div
      className="public-card-slot exploration-slot"
      ref={slot}
      data-edge={position?.edge}
      data-reveal={active || undefined}
      style={{
        ...position?.style,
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
  return position?.panel ? createPortal(notice, position.panel) : notice;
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
  const { slot, position: placement } = useCardPosition(table);
  // 席位牌落线后可在沙盘静留。借用右翼的旧牌只在播报保留，空框仍供换向时量位。
  const settledSeatCard =
    placement !== null &&
    table.stage === "played" &&
    frame?.enter === null &&
    frame.aim !== undefined &&
    !frame.strike;
  // 每次独立出牌按 frame.id 挂载。借位的牌先完整画出再计读牌时间，切回播报不重播。
  const [firstRead, setFirstRead] = useState(table.stage === "played" && !broadcastVisible);
  const borrowed = settledSeatCard && placement.panel !== null && !broadcastVisible;
  const reading = borrowed && firstRead && !frame.aligned && !reducedMotion;
  useLayoutEffect(() => {
    if (!firstRead || !settledSeatCard) return;
    if (!reading) {
      setFirstRead(false);
      return;
    }
    const timer = new AbortController();
    const { signal } = timer;
    async function readFace() {
      await nextFrame(signal);
      await holdReadout(PUBLIC_CARDS.readMs, signal);
      if (!signal.aborted) setFirstRead(false);
    }
    void readFace();
    return () => timer.abort();
  }, [firstRead, settledSeatCard, reading]);
  const position = borrowed && !reading ? null : placement;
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
  const layout = publicCardStack(table, count);
  const panel = position?.panel;
  useLayoutEffect(() => {
    if (!panel) return;
    // 叠牌和城况回执在不同挂载点。预留整链定牌宽，回执只让出已经公开的部分。
    const wing = panel.parentElement!;
    wing.style.setProperty("--public-reserved", String(layout.width));
    wing.style.setProperty("--public-visible", String(layout.visibleWidth));
    return () => {
      wing.style.removeProperty("--public-reserved");
      wing.style.removeProperty("--public-visible");
    };
  }, [panel, layout.width, layout.visibleWidth]);
  const style: CSSProperties & Record<`--${string}`, number> = {
    ...position?.style,
    "--stack-width": layout.width,
    "--stack-pitch": layout.pitch,
    "--verdict-ms": FX.sealSlamMs,
    "--stamp-space": layout.stamp,
  };
  const label = cards
    .map((card) => {
      const action =
        "skillId" in card ? `发动${activeSkillById(card.skillId).name}` : `打出${card.cardId}`;
      return snapshot.players[card.seat].guohao + action;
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
    reducedMotion || landed || (position !== null && count <= position.shown)
      ? null
      : queued
        ? PUBLIC_CARDS.enterMs
        : frame !== null && frame.enter !== null && !frame.leaving
          ? frame.enterMs
          : null;
  const stack = (
    <div className="public-card-slot" style={style} ref={slot} data-edge={position?.edge}>
      {position !== null && (
        <div
          className="public-card-table"
          // 活窗由应答公告通知。整叠按序可查，只在揭晓后主动报告判词。
          role={table.stage === "waiting" ? "img" : "status"}
          aria-label={label + result + (emptyFire ? "，无城受击" : "")}
          aria-description={
            table.stage === "waiting"
              ? "等待响应"
              : table.stage === "settling"
                ? "待结算"
                : undefined
          }
          data-stage={table.stage}
          data-chain={(table.kind === "jinnang" && table.rootSeq !== null) || undefined}
          data-aligned={frame?.aligned || position.restored || undefined}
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
    </div>
  );
  if (!panel) return stack;
  // 外层只占右翼实际牌高。内层保留整叠在沙盘的尺寸，换向时仍可直接量取。
  return createPortal(
    <div className="public-card-row" data-stacked={count > 1 || undefined}>
      {stack}
    </div>,
    panel,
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
        盾 {loss.beforeShield}→{loss.shield} ({loss.origin === "fortify" ? "+" : "−"}
        {Math.abs(loss.shield - loss.beforeShield)}) · 防 {loss.defense} 不变
        {loss.origin === "fortify" && ` · 第${loss.shieldExpiresRound}轮${loss.ownerGuohao}席到期`}
      </span>
    );
  if (loss.origin === "restore")
    return (
      <span className="text-money">
        防 {loss.beforeDefense}→{loss.defense} (+{loss.restored})
        {!loss.rankingCleared && ` · 盾 ${loss.shield} 不变`}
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
  const defense = stage !== "shield" && (loss.defenseLoss > 0 || loss.shieldLoss === 0);
  return (
    <>
      {loss.shieldLoss > 0 && (
        <span className="text-danger">
          盾 {loss.beforeShield}→{loss.shield}{" "}
        </span>
      )}
      {singleAttack && loss.shieldLoss === 0 && <span>盾 {loss.shield} · </span>}
      {!defense && (fire || singleAttack) && (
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

function ownFire({ loss }: StrikeFrame) {
  return (
    (loss?.origin === "fireWall" || loss?.origin === "burning") && loss.sourceSeat === loss.owner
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
          <span className="text-money float-end" key={seat}>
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
  const cities = strikeFrames(frame);
  // 只改回执阅读顺序，降级和接城仍按引擎的结算顺序。
  cities.sort((a, b) => Number(ownFire(b)) - Number(ownFire(a)));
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
  table,
  frame,
  snapshot,
  board,
  verdict,
  broadcastVisible,
}: {
  broadcastVisible: boolean;
  table: PublicCardTable | null;
  frame: PublicCardsFx | null;
  snapshot: GameSnapshot;
  board: Board;
  verdict: BroadcastNotice | null;
}) {
  const cue = useFxStore((state) => state.treasureExploration);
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
