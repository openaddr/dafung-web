// 组件收口：席位按钮复用 Base UI Button。目标段和沙盘传入同一意图。
// 顶栏按座次展示国号、银两、城池和锦囊张数。
import { memo } from "react";
import { Button } from "@base-ui/react/button";
import { skillById } from "@dafung/core/engine/skills";
import { formatMoney } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { useAutopilotOn, useNetStore } from "@app/store/netStore";
import { pendingStrikeCash, visibleCityCount } from "@app/fx/city-strike";
import { cardSourceSeat, useFxStore } from "@app/fx/fxStore";
import { useSeatCash } from "@app/fx/seat-cash";
import { usePendingMarchDraws } from "@app/fx/useMarch";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { getController } from "@app/controllers/registry";
import { useDeltaFloat, DeltaFloats } from "./useDeltaFloat";
import { TESTIDS } from "./testids";
import "./layout.css";
import "./seat-target.css";

/** 目标状态与回合、身份可叠加。已定首选可同时是已选和当前步骤不可选。 */
interface SeatTargetState {
  available: boolean;
  selected: boolean;
  reason?: string;
}

interface SeatTargetSlot extends SeatTargetState {
  locked?: boolean;
  onPick: (seat: number) => void;
  onUnavailable: (seat: number, reason: string) => void;
}

/** 手牌计数封顶(#743 判词 A/#751 C 批):≥10 显示「9+」。 */
const HAND_COUNT_CAP = 9;
const handCountText = (count: number): string =>
  count > HAND_COUNT_CAP ? `${HAND_COUNT_CAP}+` : String(count);

interface SeatCellProps {
  p: WarlordDetails;
  seat: number;
  self: boolean;
  active: boolean;
  winner: boolean;
  hosted: boolean;
  located: boolean;
  reactionTarget: boolean;
  target?: SeatTargetSlot;
  onLocateSeat?: (seat: number) => void;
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
    a.p.heldSkills === b.p.heldSkills &&
    a.seat === b.seat &&
    a.self === b.self &&
    a.active === b.active &&
    a.winner === b.winner &&
    a.hosted === b.hosted &&
    a.located === b.located &&
    a.reactionTarget === b.reactionTarget &&
    a.onLocateSeat === b.onLocateSeat &&
    a.target?.available === b.target?.available &&
    a.target?.selected === b.target?.selected &&
    a.target?.reason === b.target?.reason &&
    a.target?.locked === b.target?.locked &&
    a.target?.onPick === b.target?.onPick &&
    a.target?.onUnavailable === b.target?.onUnavailable
  );
}

/** 单张席位格。目标段点选目标，其余时间在沙盘定位。 */
const SeatCell = memo(function SeatCell({
  p,
  seat,
  self,
  active,
  winner,
  hosted,
  located,
  reactionTarget,
  target,
  onLocateSeat,
}: SeatCellProps) {
  const seatLabel = p.isBankrupt
    ? `${p.guohao} · 已破产`
    : active
      ? `${p.guohao} · 当前回合`
      : p.guohao;
  const reactionDescription = reactionTarget ? "本次锦囊的公开目标，待结算" : undefined;
  if (target?.available === false && target.reason == null)
    throw new Error(`席位 ${seatLabel} 不可选，但缺少原因`);
  const moving = useFxStore(
    ({ marchReadout }) => marchReadout?.stage === "moving" && marchReadout.seat === seat,
  );
  const held = useFxStore((s) => {
    const supply = s.pendingSupplies.find((entry) => entry.seat === seat);
    return pendingStrikeCash(s.strike, seat, supply);
  });
  const handCount = p.jinnangHandCount - usePendingMarchDraws(p.id);
  const handDraw = useFxStore((s) => (self ? s.handDraw : null));
  const cityCount = useFxStore((s) => visibleCityCount(s.strike, seat, p.properties.length));
  const source = useFxStore((state) => cardSourceSeat(state) === seat);
  const passive = useFxStore((s) => s.passiveSkills.get(seat));
  const exit = useFxStore(({ bankruptcyExit }) =>
    bankruptcyExit?.event.playerId === p.id ? bankruptcyExit : null,
  );
  const cash = held === null ? p.cash : held;
  const income = useFxStore(({ strike }) =>
    strike.income?.rewards.find((reward) => reward.seat === seat && reward.cashAfter === cash),
  );
  const receipt = useFxStore(({ strike: { frame } }) => {
    if (income) return income.amount;
    if (frame?.stage !== "paid" && frame?.stage !== "retained") return null;
    const { loss } = frame;
    if (loss === null) return null;
    if (frame.stage === "paid") {
      const reward = (frame.group ? frame.group.rewards : loss.rewards).find(
        (item) => item.seat === seat,
      );
      if (reward && reward.cashAfter === cash) return reward.amount;
    }
    if (loss.owner === seat && loss.capitalLoss !== null && loss.capitalLoss.cashAfter === cash)
      return -loss.capitalLoss.amount;
    return null;
  });
  const reduced = usePrefersReducedMotion();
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
  const staticReceipt = reduced && receipt !== null && receipt !== 0;
  const cashFloats = useDeltaFloat(staticReceipt ? null : cash, receipt, reduced);
  const receiptDigits = staticReceipt
    ? String(Math.abs(receipt)).length
    : Math.max(0, ...cashFloats.map(({ delta }) => String(Math.abs(delta)).length));
  const seal = playerSealPaint(p.colorIndex);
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
      <div className="seat-readout" data-long-cash={cash >= 100000 || undefined}>
        <span className="pseal">
          {p.guohao.charAt(0)}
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
        {/* 现金数字独立锚定飞钱和滚动补间。 */}
        <span className="cash">
          <span data-testid={TESTIDS.seatCash(seat)}>{cash}</span>
        </span>
        <div className="seat-counts">
          <span
            className="ai"
            data-testid={TESTIDS.seatAttr(seat, "city")}
            aria-label={`城池 ${cityCount}`}
          >
            <i className="ai-tag">城</i>
            {cityCount}
          </span>
          <span
            key={handDraw?.id}
            className="ai"
            data-testid={TESTIDS.seatAttr(seat, "hand")}
            data-drawing={handDraw !== null || undefined}
            style={
              handDraw === null ? undefined : { animationDuration: `${handDraw.durationMs}ms` }
            }
            aria-label={`锦囊手牌 ${handCount}`}
          >
            <i className="ai-tag">牌</i>
            {handCountText(handCount)}
          </span>
        </div>
      </div>
      {staticReceipt ? (
        <span role="status" className="seat-income" data-loss={receipt < 0 || undefined}>
          <span className="sr-only">
            {p.guohao}
            {receipt < 0 ? "都城失银" : income ? "守城收益" : "城池奖励"}
          </span>
          {receipt < 0 ? "−" : "+"}
          {formatMoney(Math.abs(receipt))}
        </span>
      ) : (
        <DeltaFloats
          floats={cashFloats}
          fmt={(d) => (d > 0 ? "+" : "−") + formatMoney(Math.abs(d))}
        />
      )}
      {passive && !staticReceipt && (
        <div
          role="status"
          className="seat-passive"
          data-changed={passive.cash || passive.steps ? true : undefined}
        >
          <span>
            <span className="sr-only">{p.guohao}触发</span>
            {skillById(passive.skillId).name}
          </span>
          {passive.cash !== undefined && (
            <span className="text-money">
              +{passive.cash}
              <span className="sr-only">两</span>
            </span>
          )}
          {passive.steps !== undefined && <span>+{passive.steps}步</span>}
        </div>
      )}
      {onLocateSeat && (
        <Button
          type="button"
          data-testid={TESTIDS.seatLocate(seat)}
          className="seat-target"
          aria-current={active || undefined}
          aria-pressed={located}
          aria-label={`沙盘定位 · ${seatLabel}，现金 ${cash} 两，城池 ${cityCount} 座，锦囊 ${handCount} 张`}
          aria-description={reactionDescription}
          onClick={() => onLocateSeat(seat)}
        />
      )}
      {target && (
        <Button
          type="button"
          data-testid={TESTIDS.seatTarget(seat)}
          className="seat-target"
          disabled={target.locked}
          aria-pressed={target.available || target.selected ? target.selected : undefined}
          aria-label={
            target.available ? `指定 ${seatLabel} 为目标` : `查看 ${seatLabel} · ${target.reason}`
          }
          aria-description={reactionDescription}
          onClick={() => {
            if (target.available) target.onPick(seat);
            else target.onUnavailable(seat, target.reason!);
          }}
        />
      )}
    </li>
  );
}, seatCellEqual);

/** 全员按座序显示。selfSeat 是屏前身份，热座也独立于当前回合和决策视角。 */
interface SeatRailProps {
  warlords: readonly WarlordDetails[];
  selfSeat: number;
  activeSeat: number | null;
  winner: string | null;
  locatedSeat?: number;
  announcedSeats?: readonly number[];
  onLocateSeat: (seat: number) => void;
  targets?: {
    bySeat: Map<number, SeatTargetState>;
    locked?: boolean;
    onPick: (seat: number) => void;
    onUnavailable: (seat: number, reason: string) => void;
  };
}

export function SeatRail({
  warlords,
  selfSeat,
  activeSeat,
  winner,
  locatedSeat,
  announcedSeats,
  onLocateSeat,
  targets,
}: SeatRailProps) {
  // 托管常驻微标(#770)每席位取值,与 useAutopilotOn 同一双源分式:
  // 联机 = 座位广播全席位回读(seat-projection autoPilot,ADR-0028 单一开关——
  // 大厅座位列表同源),本座走 selfHosted 同值;单机 = 控制器本地标记(热座唯一
  // 真人座=自机,bot 非托管恒 false)。seats 直取不设兜底:联机在座席查无 = 接线 bug。
  const controller = getController();
  const selfHosted = useAutopilotOn(controller);
  const netSeats = useNetStore((s) => (s.roomId !== "" ? s.seats : null));
  const hosted = (seat: number): boolean =>
    seat === selfSeat ? selfHosted : netSeats != null ? netSeats[seat].autoPilot : false;

  const targetSlot = (seat: number): SeatTargetSlot | undefined => {
    if (targets == null) return undefined;
    const t = targets.bySeat.get(seat);
    if (t == null) throw new Error(`选席时缺少席位 ${seat} 的状态`);
    return {
      ...t,
      locked: targets.locked,
      onPick: targets.onPick,
      onUnavailable: targets.onUnavailable,
    };
  };

  return (
    <ol
      data-testid={TESTIDS.seatRail}
      aria-label="玩家席位"
      className="seat-rail"
      style={{ ["--seat-count" as string]: warlords.length }}
    >
      {warlords.map((p, seat) => (
        <SeatCell
          key={p.id}
          p={p}
          seat={seat}
          self={seat === selfSeat}
          active={seat === activeSeat}
          winner={winner === p.id}
          hosted={hosted(seat)}
          located={targets == null && locatedSeat === seat}
          reactionTarget={announcedSeats?.includes(seat) === true}
          target={targetSlot(seat)}
          onLocateSeat={targets == null ? onLocateSeat : undefined}
        />
      ))}
    </ol>
  );
}
