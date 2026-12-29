// 组件收口：席位按钮复用 Base UI Button。目标段和沙盘传入同一意图。
// 左翼按座次展示国号、银两、城池数、锦囊张数和珍宝件数。
import { memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@base-ui/react/button";
import { skillById } from "@dafung/core/engine/skills";
import { formatCashChange } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { useAutopilotOn, useNetStore } from "@app/store/netStore";
import { pendingStrikeCash, strikeCashReceipt, visibleCityCount } from "@app/fx/city-strike";
import { cardSourceSeat, useFxStore } from "@app/fx/fxStore";
import { useMotionBeat } from "@app/fx/use-motion-beat";
import { FX } from "@app/fx/timings";
import { useSeatCash } from "@app/fx/seat-cash";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { LONG_PRESS_MS } from "@app/hooks/use-long-press";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { getController } from "@app/controllers/registry";
import { observeSeatEdgeReceipts, useSeatEdgeDelta } from "./seat-edge-receipts";
import { cashChangeClass, useDeltaFloat, DeltaFloats } from "./useDeltaFloat";
import { TESTIDS } from "./testids";

/** 目标状态与回合、身份可叠加。已定首选可同时是已选和当前步骤不可选。 */
interface SeatTargetState {
  available: boolean;
  selected: boolean;
  reason?: string;
  locked: boolean;
  onPick: (seat: number) => void;
}

interface SeatCellProps {
  p: WarlordDetails;
  seat: number;
  skipNextDraw: boolean;
  receiptEdge?: HTMLDivElement;
  self: boolean;
  active: boolean;
  extraTurn: number | null;
  marchOrder: { text: string; orderSteps: number } | null;
  winner: boolean;
  hosted: boolean;
  located: boolean;
  reactionTarget: boolean;
  pressScope: string;
  target?: SeatTargetState;
  onLocateSeat?: (seat: number) => void;
  onInspectSeat?: (seat: number) => void;
}

/** 只比较席位格展示的数据。位置和其他席位的资产变化可以独立更新。 */
function seatCellEqual(a: SeatCellProps, b: SeatCellProps): boolean {
  return (
    a.p.guohao === b.p.guohao &&
    a.p.colorIndex === b.p.colorIndex &&
    a.p.isBankrupt === b.p.isBankrupt &&
    a.p.cash === b.p.cash &&
    a.p.properties.length === b.p.properties.length &&
    a.p.jinnangHandCount === b.p.jinnangHandCount &&
    a.skipNextDraw === b.skipNextDraw &&
    a.p.treasures.length === b.p.treasures.length &&
    a.p.heldSkills === b.p.heldSkills &&
    a.seat === b.seat &&
    a.receiptEdge === b.receiptEdge &&
    a.self === b.self &&
    a.active === b.active &&
    a.extraTurn === b.extraTurn &&
    a.marchOrder?.text === b.marchOrder?.text &&
    a.winner === b.winner &&
    a.hosted === b.hosted &&
    a.located === b.located &&
    a.reactionTarget === b.reactionTarget &&
    a.pressScope === b.pressScope &&
    a.onLocateSeat === b.onLocateSeat &&
    a.onInspectSeat === b.onInspectSeat &&
    a.target?.available === b.target?.available &&
    a.target?.selected === b.target?.selected &&
    a.target?.reason === b.target?.reason &&
    a.target?.locked === b.target?.locked &&
    a.target?.onPick === b.target?.onPick
  );
}

/** 单张席位格。目标段点选目标，其余时间在沙盘定位。 */
const SeatCell = memo(function SeatCell({
  p,
  seat,
  skipNextDraw,
  receiptEdge,
  self,
  active,
  extraTurn,
  marchOrder,
  winner,
  hosted,
  located,
  reactionTarget,
  pressScope,
  target,
  onLocateSeat,
  onInspectSeat,
}: SeatCellProps) {
  const seatLabel = [
    p.guohao,
    `第${seat + 1}席`,
    self && "本席",
    located && "已定位",
    hosted && "托管中",
    p.isBankrupt ? "已破产" : active && "当前行动",
    winner && "胜者",
    extraTurn !== null && "额外回合",
    marchOrder?.text,
  ]
    .filter(Boolean)
    .join(" · ");
  const description = [
    reactionTarget && "本次锦囊的公开目标，待结算",
    onInspectSeat && (!p.isBankrupt || target) && "长按查看玩家详情",
  ]
    .filter(Boolean)
    .join("。");
  if (target?.available === false && target.reason == null)
    throw new Error(`席位 ${seatLabel} 不可选，但缺少原因`);
  const moving = useFxStore(
    ({ marchReadout }) => marchReadout?.stage === "moving" && marchReadout.seat === seat,
  );
  const held = useFxStore((s) => {
    const supply = s.pendingSupplies.find((entry) => entry.seat === seat);
    const purchase = s.pendingSeatChanges.find(
      (row) => row.seat === seat && row.purchase,
    )?.purchase;
    return pendingStrikeCash(s.strike, seat, supply, purchase);
  });
  const handCount = p.jinnangHandCount;
  const treasureCount = p.treasures.length;
  const cityCount = useFxStore((s) => visibleCityCount(s.strike, seat, p.properties.length));
  const source = useFxStore((state) => cardSourceSeat(state) === seat);
  const seatSkill = useFxStore((s) => s.seatSkills.get(seat));
  const exit = useFxStore(({ bankruptcyExit }) =>
    bankruptcyExit?.event.playerId === p.id ? bankruptcyExit : null,
  );
  const cash = held === null ? p.cash : held;
  const drawStatus = skipNextDraw ? "，兵粮寸断，跳过下次摸牌" : "";
  const assets = `现金 ${cash} 两，城池 ${cityCount} 座，锦囊 ${handCount} 张${drawStatus}，珍宝 ${treasureCount} 件`;
  const income = useFxStore(({ strike }) =>
    strike.income?.rewards.find((reward) => reward.seat === seat && reward.cashAfter === cash),
  );
  const reduced = usePrefersReducedMotion();
  const beat = useFxStore(({ publicCards }) => {
    const cue = publicCards?.pawnBeat;
    if (cue?.kind === "stealTreasure" && (cue.target === seat || cue.source === seat)) return cue;
    if (cue?.kind === "skipDraw" && cue.target === seat && skipNextDraw) return cue;
    return undefined;
  });
  const timing = useMotionBeat(beat);
  const emphasis =
    timing &&
    ({
      "--card-beat": `${timing.duration}ms`,
      "--card-delay": `${timing.delay}ms`,
    } as CSSProperties);
  const paying = useFxStore(({ cashFlies }) => cashFlies.some((fly) => fly.levy?.payers.has(seat)));
  const change = useFxStore(
    useShallow(({ strike: { frame } }) =>
      income ? { delta: income.amount } : strikeCashReceipt(frame, seat, cash, reduced),
    ),
  );
  const receipt = change === null ? null : change.delta;
  const rolling = useFxStore(
    ({ strike: { frame }, victoryPresentation }) =>
      !reduced &&
      !income &&
      receipt !== null &&
      receipt > 0 &&
      frame?.stage === "paid" &&
      !frame.aligned &&
      victoryPresentation === null,
  );
  useSeatCash(
    seat,
    cash,
    rolling ? "reward" : held !== null || receipt !== null ? "held" : "live",
    reduced,
  );
  const staticReceipt = receipt !== null && (reduced || receipt === 0);
  const receiptLabel = useFxStore(({ strike: { frame } }) => {
    if (!staticReceipt) return null;
    if (income) return "守城收益";
    if (frame?.group) return "城池收支合计";
    return receipt < 0 ? "都城失守扣款" : "城池奖励";
  });
  const cashFloats = useDeltaFloat(staticReceipt ? null : cash, change, reduced);
  // 屏外只转显席位已经揭晓的同一笔收支。查阅、减动和校准仍由原回执控制。
  const delta = useSeatEdgeDelta(staticReceipt ? change : cashFloats[0]);
  const receiptDigits = staticReceipt
    ? String(Math.abs(receipt)).length
    : Math.max(0, ...cashFloats.map(({ delta }) => String(Math.abs(delta)).length));
  const seal = playerSealPaint(p.colorIndex);
  // 长按只查阅，不改变定位或出牌目标。出局席已无棋可定位，保留轻点查阅。
  const onPress = p.isBankrupt ? onInspectSeat : onLocateSeat;
  const touch = useButtonTouch(
    pressScope,
    onInspectSeat && {
      inspect: () => onInspectSeat(seat),
    },
  );
  return (
    <li
      data-testid={self ? TESTIDS.seatSelf : TESTIDS.seat(seat)}
      data-strike-source={source || undefined}
      data-march-source={moving || undefined}
      data-exiting={exit !== null || undefined}
      aria-label={winner ? `${p.guohao} · 胜者` : undefined}
      data-seat-reaction-target={reactionTarget || undefined}
      className={
        "seat" +
        (self ? " self" : "") +
        (active ? " active" : "") +
        (winner ? " won" : "") +
        (p.isBankrupt ? " bankrupt" : "") +
        (located ? " located" : "") +
        (target?.available && !target.selected ? " candidate" : "") +
        (target?.selected ? " picked" : "") +
        (target && !target.available && !target.selected ? " unavailable" : "")
      }
      style={{
        ["--pc" as string]: rgba(seal.fill),
        ["--pc-seal" as string]: rgba(seal.ink),
        ["--cash-digits" as string]: String(cash).length,
        ["--receipt-digits" as string]: receiptDigits,
        ["--flag-fall" as string]: exit === null ? undefined : `${exit.fallMs}ms`,
      }}
    >
      {/* 只由当前席位按钮读出已揭晓的数字，跳过余额滚动的中间值。 */}
      <div className="seat-readout" data-long-cash={cash >= 100000 || undefined} aria-hidden>
        <span className="pseal" data-long={p.guohao.length > 1 || undefined}>
          {p.guohao}
          {extraTurn !== null && (
            <svg key={extraTurn} className="seat-extra-turn" viewBox="0 0 40 40" aria-hidden>
              <path d="M6 29A17 17 0 1 1 33 31L38 28 29 39 28 25 31 29A14 14 0 1 0 8 28Z" />
            </svg>
          )}
          {hosted && (
            <span
              className="hosted"
              data-testid={TESTIDS.seatHosted(seat)}
              role="img"
              aria-label="托管中"
            >
              <svg viewBox="0 0 16 16" width={8} height={8} aria-hidden="true" focusable="false">
                <g stroke="currentColor" strokeWidth={1.8} fill="none" strokeLinecap="round">
                  <circle cx="8" cy="8" r="2.6" />
                  <path d="M8 1.6 V3.6 M8 12.4 V14.4 M1.6 8 H3.6 M12.4 8 H14.4 M3.5 3.5 L4.9 4.9 M11.1 11.1 L12.5 12.5 M12.5 3.5 L11.1 4.9 M4.9 11.1 L3.5 12.5" />
                </g>
              </svg>
            </span>
          )}
        </span>
        {/* 飞钱对齐本行高度，余额可独立滚动。 */}
        <span
          className="cash"
          data-scheme-cue={paying ? "pay" : undefined}
          style={paying ? { animationDuration: `${FX.cashFlyMs}ms` } : undefined}
        >
          <span data-testid={TESTIDS.seatCash(seat)}>{cash}</span>
        </span>
        <div className="seat-counts">
          <span
            className="ai"
            data-testid={TESTIDS.seatAttr(seat, "city")}
            aria-label={`城池 ${cityCount}`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
            >
              <path d="M1 14h14M2 14V6h3v2h1V3h4v5h1V6h3v8M6 14v-3a2 2 0 0 1 4 0v3" />
            </svg>
            {cityCount}
          </span>
          <span
            className="ai"
            data-scheme-cue={beat?.kind === "skipDraw" ? "cut" : undefined}
            style={beat?.kind === "skipDraw" ? emphasis : undefined}
            data-testid={TESTIDS.seatAttr(seat, "hand")}
            aria-label={`锦囊手牌 ${handCount}`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
            >
              <path d="m4 12-2-1.5V2h8v1M6 4l8 1.5-1.5 9-8-1.5zM7 7l5 1m-5 1.5 4 1" />
              {skipNextDraw && (
                <path
                  d="M2 14 14 2"
                  stroke="var(--color-danger)"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              )}
            </svg>
            <span data-hand-count-seat={seat}>{handCount}</span>
          </span>
          <span
            className="ai"
            key={beat?.kind === "stealTreasure" ? beat.at : "treasure"}
            data-scheme-cue={
              beat?.kind === "stealTreasure" ? (beat.target === seat ? "lose" : "gain") : undefined
            }
            style={beat?.kind === "stealTreasure" ? emphasis : undefined}
            data-testid={TESTIDS.seatAttr(seat, "treasure")}
            aria-label={`珍宝 ${treasureCount}`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            >
              <path d="M1 6 4 2h8l3 4-7 8zM1 6h14M5 6l3 8 3-8" />
            </svg>
            {treasureCount}
          </span>
        </div>
      </div>
      {receiptEdge &&
        delta !== undefined &&
        createPortal(
          <span
            data-testid={TESTIDS.seatEdgeReceipt(seat)}
            data-seat={seat}
            className={cashChangeClass(delta)}
          >
            <span>{p.guohao}</span>
            {formatCashChange(delta)}
          </span>,
          receiptEdge,
        )}
      {staticReceipt ? (
        <span role="status" className={"seat-income " + cashChangeClass(receipt)}>
          <span className="sr-only">
            {p.guohao}
            {receiptLabel}
          </span>
          {formatCashChange(receipt)}
        </span>
      ) : (
        <DeltaFloats floats={cashFloats} fmt={formatCashChange} />
      )}
      {marchOrder && !seatSkill && receipt === null && cashFloats.length === 0 && (
        <span className="seat-order" key={marchOrder.orderSteps} aria-hidden>
          <svg viewBox="0 0 20 14" width={16} height={12}>
            <path fill="currentColor" d="M0 0H5L11 7 5 14H0L6 7ZM9 0H14L20 7 14 14H9L15 7Z" />
          </svg>
          +{marchOrder.orderSteps}
        </span>
      )}
      {seatSkill && !staticReceipt && (
        <div
          role="status"
          className="seat-skill"
          key={seatSkill.id}
          data-replaced={seatSkill.kind === "skillReplaced" || undefined}
          data-changed={seatSkill.cash || seatSkill.steps ? true : undefined}
        >
          <span>
            <span className="sr-only">
              {p.guohao}
              {seatSkill.kind === "skillReplaced" ? "换入" : "触发"}
            </span>
            {skillById(seatSkill.skillId).name}
          </span>
          {seatSkill.cash !== undefined && (
            <span className="text-money">
              +{seatSkill.cash}
              <span className="sr-only">两</span>
            </span>
          )}
          {seatSkill.steps !== undefined && <span>+{seatSkill.steps}步</span>}
        </div>
      )}
      {onLocateSeat && (
        <Button
          {...touch}
          type="button"
          data-testid={TESTIDS.seatLocate(seat)}
          className="seat-target"
          aria-current={active || undefined}
          disabled={onPress === undefined}
          aria-pressed={p.isBankrupt ? undefined : located}
          aria-label={`${p.isBankrupt ? "查看玩家详情" : located ? "取消定位" : "沙盘定位"} · ${seatLabel}，${assets}`}
          aria-haspopup={p.isBankrupt ? "dialog" : undefined}
          aria-description={description || undefined}
          onClick={onPress && (() => onPress(seat))}
        />
      )}
      {target && (
        <Button
          {...touch}
          type="button"
          data-testid={TESTIDS.seatTarget(seat)}
          className="seat-target"
          disabled={target.locked}
          aria-pressed={target.available || target.selected ? target.selected : undefined}
          aria-label={
            target.available
              ? `${target.selected ? "取消指定" : "指定"} ${seatLabel} 为目标，${assets}`
              : `查看 ${seatLabel} · ${target.reason}，${assets}`
          }
          aria-description={description || undefined}
          onClick={() => target.onPick(seat)}
        />
      )}
    </li>
  );
}, seatCellEqual);

/** 全员按座序显示。selfSeat 标识本席，与当前行动席和决策归属分开。 */
interface SeatRailProps {
  pressScope: string;
  round: number | null;
  onRoundInHeadingChange: (inHeading: boolean) => void;
  warlords: readonly (WarlordDetails & { skipNextDraw: boolean })[];
  selfSeat: number;
  activeSeat: number | null;
  extraTurn: { seat?: number; turn: number } | null;
  marchOrder: { seat: number; text: string; orderSteps: number } | null;
  winner: string | null;
  locatedSeat?: number;
  announcedSeats?: readonly number[];
  onLocateSeat: (seat: number) => void;
  onInspectSeat?: (seat: number) => void;
  targets?: readonly SeatTargetState[];
}

export function SeatRail({
  pressScope,
  round,
  onRoundInHeadingChange,
  warlords,
  selfSeat,
  activeSeat,
  extraTurn,
  marchOrder,
  winner,
  locatedSeat,
  announcedSeats,
  onLocateSeat,
  onInspectSeat,
  targets,
}: SeatRailProps) {
  // 本席通过控制器读取托管状态。联机时其他席位的状态来自房间广播。
  const controller = getController();
  const selfHosted = useAutopilotOn(controller);
  const netSeats = useNetStore((s) => (s.roomId !== "" ? s.seats : null));
  const hosted = (seat: number): boolean =>
    seat === selfSeat ? selfHosted : netSeats != null ? netSeats[seat].autoPilot : false;

  if (targets && targets.length !== warlords.length) throw new Error("选席状态与席位数不符");

  const wing = useRef<HTMLElement>(null);
  const rail = useRef<HTMLOListElement>(null);
  const gauge = useRef<HTMLSpanElement>(null);
  const above = useRef<HTMLDivElement>(null);
  const below = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<(HTMLDivElement | undefined)[]>([]);
  useLayoutEffect(() => observeSeatEdgeReceipts(above.current!, below.current!), []);
  const count = warlords.length;
  const updateSeatGauge = useCallback(
    (list: HTMLElement) => {
      const range = list.scrollHeight - list.clientHeight;
      if (range > 0) gauge.current!.style.setProperty("--progress", String(list.scrollTop / range));
      const height = list.scrollHeight / count;
      // 按整行判断，覆盖收入副行已裁掉、现金仍露出的情况。滚动高度有 1px 取整差。
      const next = Array.from({ length: count }, (_, seat) => {
        if (seat * height < list.scrollTop - 1) return above.current!;
        if ((seat + 1) * height > list.scrollTop + list.clientHeight + 1) return below.current!;
        return undefined;
      });
      setEdges((old) => (next.every((edge, i) => edge === old[i]) ? old : next));
    },
    [count],
  );
  useLayoutEffect(() => {
    const frame = wing.current!;
    const list = rail.current!;
    const progress = gauge.current!;
    const measure = () => {
      // 先按全部安全高度算整行数。轮次挤掉一整行时才借题头，测量不受借位影响。
      const height = frame.getBoundingClientRect().height;
      if (height === 0) return;
      const style = getComputedStyle(frame);
      const minimum = parseFloat(style.getPropertyValue("--touch-target"));
      if (!(minimum > 0)) throw new Error("席位条缺少有效的最小触区高度");
      const rows = Math.min(count, Math.max(1, Math.floor(height / minimum)));
      onRoundInHeadingChange(height - parseFloat(style.paddingBottom) < rows * minimum);
      list.style.setProperty("--visible-seats", String(rows));
      if (rows < count) list.setAttribute("aria-description", `每屏 ${rows} 席，可上下滑动`);
      else list.removeAttribute("aria-description");
      progress.hidden = rows === count;
      updateSeatGauge(list);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(list);
    // 手势区高度变化时，安全高度与轮次占高可能同增同减，翼内正文高度不变。
    observer.observe(frame.parentElement!);
    return () => observer.disconnect();
  }, [count, onRoundInHeadingChange, updateSeatGauge]);

  // 只把新行动席带进可见范围。到账、翻页和定位都不改变手动阅读的位置。
  useLayoutEffect(() => {
    const list = rail.current!;
    if (activeSeat === null || list.scrollHeight <= list.clientHeight) return;
    const height = list.scrollHeight / count;
    // 换席可能赶在手动滚动吸附前，按整行上下沿判断是否被裁掉。
    const top = activeSeat * height;
    const bottom = top + height;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
    updateSeatGauge(list);
  }, [activeSeat, count, updateSeatGauge]);

  return (
    <aside
      ref={wing}
      className="seat-wing"
      aria-label="座次与轮次"
      data-full-height={round === null || undefined}
    >
      <ol
        ref={rail}
        onScroll={(event) => updateSeatGauge(event.currentTarget)}
        data-testid={TESTIDS.seatRail}
        data-inspectable={onInspectSeat !== undefined || undefined}
        aria-label="玩家席位"
        className="seat-rail"
        style={{
          ["--seat-count" as string]: count,
          ["--seat-hold" as string]: `${LONG_PRESS_MS}ms`,
        }}
      >
        {warlords.map((p, seat) => (
          <SeatCell
            key={p.id}
            pressScope={pressScope}
            p={p}
            seat={seat}
            skipNextDraw={p.skipNextDraw}
            receiptEdge={edges[seat]}
            self={seat === selfSeat}
            active={seat === activeSeat}
            extraTurn={extraTurn?.seat === seat ? extraTurn.turn : null}
            marchOrder={marchOrder?.seat === seat ? marchOrder : null}
            winner={winner === p.id}
            hosted={hosted(seat)}
            located={locatedSeat === seat}
            reactionTarget={announcedSeats?.includes(seat) === true}
            target={targets?.[seat]}
            onLocateSeat={targets == null ? onLocateSeat : undefined}
            onInspectSeat={onInspectSeat}
          />
        ))}
      </ol>
      <div className="seat-edge-receipts" ref={above} aria-hidden />
      <div className="seat-edge-receipts below" ref={below} aria-hidden />
      <span className="seat-scroll-gauge" ref={gauge} aria-hidden hidden />
      {round !== null && (
        <div className="match-round">
          第 <span>{round}</span> 轮
        </div>
      )}
    </aside>
  );
}
