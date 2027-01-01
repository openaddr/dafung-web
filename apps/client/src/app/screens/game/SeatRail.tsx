// 组件收口：席位按钮复用 Base UI Button。目标段和沙盘传入同一意图。
// 左翼按座次展示国号、银两、城池数、锦囊张数和珍宝件数。
import {
  memo,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { shallow } from "zustand/vanilla/shallow";
import { Button } from "@base-ui/react/button";
import { skillById } from "@dafung/core/engine/skills";
import { formatCashChange } from "@dafung/core/engine/money";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import type { WarlordDetails } from "@dafung/core/protocol/seat-queries";
import { useAutopilotOn, useNetStore } from "@app/store/netStore";
import { useGameStore } from "@app/store/gameStore";
import { strikeCashReceipt } from "@app/fx/city-strike";
import { CityRewardMarks, SeatReward } from "@app/fx/CityRewardMarks";
import { seatCashReadings } from "@app/fx/cash-lead";
import { SpearTip } from "@app/fx/SpearTip";
import { isSalaryIncome, useFxStore } from "@app/fx/fxStore";
import { useMotionBeat } from "@app/fx/use-motion-beat";
import { FX } from "@app/fx/timings";
import { skillIncomeLabel, useSeatCash } from "@app/fx/seat-cash";
import { useButtonTouch } from "@app/hooks/use-button-touch";
import { LONG_PRESS_MS } from "@app/hooks/use-long-press";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { getController } from "@app/controllers/registry";
import { Sym } from "../shared/Sym";
import type { CashStanding, CashStandings } from "./cash-standings";
import { edgePayment, observeSeatEdgeReceipts, useSeatEdgeDelta } from "./seat-edge-receipts";
import { cashChangeClass, useDeltaFloat, DeltaFloats } from "./useDeltaFloat";
import { TESTIDS } from "./testids";
import { decisionLabel, type SeatRoles } from "./seat-roles";
import type { MatchFocus } from "./match-focus";
import type { SeatTrade } from "./match-seats";
import { MatchSeal } from "./MatchHeading";
import { TradeSourceMark } from "./TreasureTransfer";
import { BroadcastSeat } from "./BroadcastLine";
import { CityIcon } from "./CityIcon";
import { HandIcon } from "./HandIcon";
import { CashFigure, SeatCash, signedAmount, SkillMark, StandingMark } from "./SeatCash";

const SUPPLEMENT = {
  "trend-rest": { label: "休养生息轮末补给", mark: "休" },
  "trend-trade": { label: "百业兴旺成交补牌", mark: <TradeSourceMark kind="treasure" /> },
  "trend-pursuit": {
    label: "文和乱武补牌",
    mark: <Sym name="target" size={12} className="text-gold-bright" />,
  },
};

/** 目标状态与回合、身份可叠加。已定首选可同时是已选和当前步骤不可选。 */
interface SeatTargetState {
  available: boolean;
  selected: boolean;
  reason?: string;
  locked: boolean;
  onPick: (seat: number) => void;
}

type RailPlayer = WarlordDetails & {
  cashHeld: boolean;
  skillIncome: ReadonlyMap<number, number>;
  trade?: SeatTrade;
};

type SeatCellProps = SeatRoles["rows"][number] & {
  emphasis?: MatchFocus["kind"];
  quiet: boolean;
  p: RailPlayer;
  seat: number;
  receiptEdge?: HTMLDivElement;
  winner: boolean;
  standing: CashStanding;
  hosted: boolean;
  located: boolean;
  reactionTarget: boolean;
  pressScope: string;
  target?: SeatTargetState;
  onLocateSeat?: (seat: number) => void;
  onInspectSeat?: (seat: number) => void;
};

/** 只比较席位格展示的数据。位置和其他席位的资产变化可以独立更新。 */
function seatCellEqual(a: SeatCellProps, b: SeatCellProps): boolean {
  return (
    a.p.guohao === b.p.guohao &&
    a.p.colorIndex === b.p.colorIndex &&
    a.p.isBankrupt === b.p.isBankrupt &&
    a.p.cash === b.p.cash &&
    a.p.cashHeld === b.p.cashHeld &&
    shallow(a.p.skillIncome, b.p.skillIncome) &&
    a.p.trade?.seq === b.p.trade?.seq &&
    a.p.properties.length === b.p.properties.length &&
    a.p.jinnangHandCount === b.p.jinnangHandCount &&
    a.p.treasures.length === b.p.treasures.length &&
    a.p.heldSkills === b.p.heldSkills &&
    a.seat === b.seat &&
    a.emphasis === b.emphasis &&
    a.quiet === b.quiet &&
    a.receiptEdge === b.receiptEdge &&
    a.self === b.self &&
    a.moving === b.moving &&
    a.source === b.source &&
    a.active === b.active &&
    a.turn?.number === b.turn?.number &&
    a.turn?.extra === b.turn?.extra &&
    shallow(a.draw, b.draw) &&
    shallow(a.supplement, b.supplement) &&
    a.turn?.reserved === b.turn?.reserved &&
    a.turn?.sharpen === b.turn?.sharpen &&
    a.confirmed === b.confirmed &&
    a.marchOrder?.text === b.marchOrder?.text &&
    a.winner === b.winner &&
    a.standing?.description === b.standing?.description &&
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

type SeatMark = NonNullable<SeatCellProps["active"]> | "turn";

/** 拦检沿用暂驻双竖，交易与清算沿用宝石和方孔钱。 */
function SeatRoleMark({ role }: { role: SeatMark }) {
  if (role === "trade" || role === "debt")
    return <TradeSourceMark kind={role === "trade" ? "treasure" : "loss"} />;
  if (role === "reply") return <HandIcon crossed={false} />;
  return (
    <svg aria-hidden viewBox="0 0 16 16" width={14} height={14} fill="currentColor">
      {role === "turn" && <path d="M3 1h10v14l-5-4-5 4Z" />}
      {role === "action" && <path d="M12 1 4 8l8 7Z" />}
      {role === "inspection" && <path d="M3 2h3v12H3ZM10 2h3v12h-3Z" />}
      {role === "prize" && (
        <path d="M4 1h8v2h4q0 6-5 6l-2 2v2h3v2H4v-2h3v-2L5 9Q0 9 0 3h4ZM2 5q0 2 2 2V5Zm10 0v2q2 0 2-2Z" />
      )}
    </svg>
  );
}

/** 矮屏只给副行一行高度。随实收位数、技名与可用宽度变化收窄整行，保留字高。 */
function SeatFeedback({ children }: { children: ReactNode }) {
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = line.current!;
    const slot = content.parentElement!;
    const resize = new ResizeObserver(() => {
      const width = content.offsetWidth;
      const available = slot.clientWidth;
      content.style.transform = width > available ? `scaleX(${available / width})` : "";
    });
    resize.observe(slot);
    resize.observe(content);
    return () => resize.disconnect();
  }, []);
  return (
    <div className="seat-feedback">
      <div ref={line}>{children}</div>
    </div>
  );
}

/** 单张席位格。目标段点选目标，其余时间在沙盘定位。 */
const SeatCell = memo(function SeatCell({
  emphasis: seatEmphasis,
  quiet,
  p,
  seat,
  receiptEdge,
  self,
  moving,
  source,
  active,
  turn,
  draw,
  supplement,
  confirmed,
  marchOrder,
  winner,
  standing,
  hosted,
  located,
  reactionTarget,
  pressScope,
  target,
  onLocateSeat,
  onInspectSeat,
}: SeatCellProps) {
  const action = active === null ? null : decisionLabel[active];
  const sharpen = turn && turn.sharpen > 0 ? turn.sharpen : null;
  const seatLabel = [
    p.guohao,
    `第${seat + 1}席`,
    self && "本席",
    located && "已定位",
    hosted && "托管中",
    turn && `当前回合 ${turn.number}${turn.extra ? "，额外回合" : ""}`,
    turn?.reserved && "已预约额外回合",
    sharpen && `临阵磨枪累计 ${sharpen} 点`,
    source,
    confirmed && `${confirmed}，等待其他席`,
    p.isBankrupt ? "已破产" : action,
    winner && "胜者",
    marchOrder?.text,
  ]
    .filter(Boolean)
    .join(" · ");
  const responding = useGameStore((s) => s.snapshot?.turnPhase === "AwaitingReaction");
  const dismantle = useFxStore(({ dismantleResults, publicCards }) =>
    dismantleResults.find(
      (result) => result.seat === seat && (responding || result.table !== publicCards?.table),
    ),
  );
  const receipts = useFxStore((s) => (standing ? s.cashReceipts.get(seat) : undefined));
  const lastShift = receipts
    ?.flatMap((row) => row.parts)
    .filter((part) => part.signal)
    .at(-1);
  const description = [
    receipts
      ?.map(({ parts, amount }) => {
        const details = parts.map((part) => part.description).join("。");
        return parts.length === 1 ? details : `合计 ${formatCashChange(amount)}，其中${details}`;
      })
      .join("。"),
    reactionTarget && "本次锦囊的公开目标，待结算",
    dismantle?.description,
    onInspectSeat && (!p.isBankrupt || target) && "长按查看玩家详情",
  ]
    .filter(Boolean)
    .join("。");
  if (target?.available === false && target.reason == null)
    throw new Error(`席位 ${seatLabel} 不可选，但缺少原因`);
  const skipNextDraw = draw?.kind === "waiting";
  const handCount = p.jinnangHandCount;
  const treasureCount = p.treasures.length;
  const cityCount = p.properties.length;
  // 细水长流只给余额着色。读屏查席位时可读出合计，不逐次打断其他技能和分银。
  const skill = useFxStore((s) => s.seatSkills.get(seat));
  const salary = skill && isSalaryIncome(skill) ? skill : null;
  const seatSkill = salary ? undefined : skill;
  const origin = seatSkill?.kind === "passiveSkill" && seatSkill.source;
  const skillName = seatSkill && skillById(seatSkill.skillId).name;
  const exit = useFxStore(({ bankruptcyExit }) =>
    bankruptcyExit?.event.playerId === p.id ? bankruptcyExit : null,
  );
  const cash = p.cash;
  const skipped = handCount > 0 ? "已跳过摸牌阶段，保留原有锦囊" : "已跳过摸牌阶段";
  const drawStatus = !draw
    ? ""
    : draw.kind === "draw"
      ? draw.count === 0
        ? "，锦囊已空，摸牌 0 张"
        : `，摸牌 ${draw.count} 张${draw.extra ? `，含五谷丰登加摸 ${draw.extra} 张` : ""}`
      : `，兵粮寸断，${draw.guohao}施计，${skipNextDraw ? "跳过下次摸牌阶段" : skipped}`;
  const bonus = supplement ? `，${SUPPLEMENT[supplement.origin].label} ${supplement.count} 张` : "";
  const assets = `现金 ${cash} 两，城池 ${cityCount} 座，锦囊 ${handCount} 张${bonus}${drawStatus}，珍宝 ${treasureCount} 件`;
  const reading = [
    assets,
    salary && `${skillById(salary.skillId).name}到账 ${salary.cash} 两`,
    standing?.description,
  ]
    .filter(Boolean)
    .join("，");
  const income = useFxStore(({ strike }) =>
    strike.income?.rewards.find((reward) => reward.seat === seat && reward.cashAfter === cash),
  );
  const readings = seatCashReadings(receipts, income?.amount);
  const reduced = usePrefersReducedMotion();
  const beat = useFxStore(({ publicCards }) => {
    const cue = publicCards?.pawnBeat;
    if (cue?.kind === "stealTreasure" && (cue.target === seat || cue.source === seat)) return cue;
    if (cue?.kind === "skipDraw" && cue.target === seat && skipNextDraw) return cue;
    if (cue?.kind === "dismantle" && cue.target === seat && cue.discarded) return cue;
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
  const rewardMotion = useFxStore(({ strike: { frame }, victoryPresentation }) => {
    if (!change?.reward) return null;
    // 中途减动已把在途奖励对齐。重新开启动效后仍保留这笔静态实收。
    if (frame?.aligned) return "static";
    return !reduced && change.delta > 0 && victoryPresentation === null ? "roll" : null;
  });
  useSeatCash(
    seat,
    cash,
    rewardMotion === "roll" ? "reward" : p.cashHeld || receipt !== null ? "held" : "live",
    reduced || quiet,
  );
  const staticReceipt = receipt !== null && (reduced || receipt === 0 || rewardMotion === "static");
  const receiptLabel = useFxStore(({ strike: { frame } }) => {
    if (!staticReceipt) return null;
    if (income) return "守城收益";
    if (frame?.group) return "城池收支合计";
    return receipt < 0 ? "都城失守扣款" : "城池奖励";
  });
  const cashFloats = useDeltaFloat(
    staticReceipt ? null : cash,
    change,
    reduced || quiet,
    seat,
    p.skillIncome,
    p.trade,
  );
  // 城旁已完整显示的实扣只保留席位余额和读屏。合计净额与旁人的收益仍各自显示。
  const payment = staticReceipt ? change : cashFloats[0];
  const showSalary =
    salary && !target && !paying && receipt === null && (!payment || payment.delta > 0);
  const delta = useSeatEdgeDelta(payment);
  const currentSkill = seatSkill?.kind === "passiveSkill" ? seatSkill.cashSeq : undefined;
  const skillShift = receipts?.find((row) => row.kind === "skill" && row.skillSeq === currentSkill)
    ?.parts[0].signal;
  // 原席技能自带实收。按公开行号认领，不让同名、同额收入借用转折印。
  const highlight = (amount: number) => (
    <SeatCash readings={readings} amount={amount} levy={cashFloats[0]?.levy} />
  );
  // 只沿用席位格已经公开的角色与本拍回执，不读取尚未揭晓的抉择或交易。
  const related =
    moving ||
    source !== undefined ||
    reactionTarget ||
    payment?.capitalLoss !== undefined ||
    payment?.reward?.parts.some(({ kind }) => kind === "conquest") ||
    (!staticReceipt && cashFloats[0]?.tradeLabel !== undefined);
  const edgeRows =
    receiptEdge &&
    readings?.filter(
      (row) =>
        !(
          payment?.capitalLoss &&
          delta === undefined &&
          row.parts.length === 1 &&
          row.parts[0].city === "capitalLoss"
        ),
    );
  const primary = edgeRows?.length ? edgePayment(edgeRows) : undefined;
  const edgeAmount = primary ? primary.amount : delta;
  const seatFloats = cashFloats.flatMap((f) =>
    f.seatAmount === null ? [] : [{ ...f, delta: f.seatAmount }],
  );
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
      data-emphasis={seatEmphasis}
      data-strike-source={seatEmphasis === "strike" || seatEmphasis === "card" ? source : undefined}
      data-march-source={(seatEmphasis === "march" && moving) || undefined}
      data-exiting={exit !== null || undefined}
      aria-label={winner ? `${p.guohao} · 胜者` : undefined}
      data-seat-reaction-target={reactionTarget || undefined}
      data-turn={receiptEdge ? undefined : turn?.number}
      data-acting={active}
      data-answered={confirmed !== null || undefined}
      data-cash-shift={lastShift?.signal}
      className={
        "seat" +
        (self ? " self" : "") +
        (active && !receiptEdge ? " active" : "") +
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
        ["--flag-fall" as string]: exit === null ? undefined : `${exit.fallMs}ms`,
      }}
    >
      {/* 只由当前席位按钮读出已揭晓的数字，跳过余额滚动的中间值。 */}
      <div className="seat-readout" data-long-cash={cash >= 100000 || undefined} aria-hidden>
        <span className="pseal" data-long={p.guohao.length > 1 || undefined}>
          {p.guohao}
          {turn && (turn.extra || turn.reserved) && (
            <svg
              className="seat-extra-turn"
              data-current={turn.extra || undefined}
              viewBox="0 0 40 40"
              aria-hidden
            >
              {turn.extra ? (
                <path d="M6 29A17 17 0 1 1 33 31L38 28 29 39 28 25 31 29A14 14 0 1 0 8 28Z" />
              ) : (
                <circle
                  cx="20"
                  cy="20"
                  r="16"
                  fill="none"
                  stroke="var(--color-gold-bright)"
                  strokeWidth="3"
                  strokeDasharray="6 4"
                />
              )}
              {turn.reserved && <path d="M4 23h4v5h5v4H8v5H4v-5H0v-4h4Z" />}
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
          className={showSalary ? "cash text-money" : "cash"}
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
            <CityIcon />
            {cityCount}
          </span>
          <span
            className="ai"
            key={beat?.kind === "dismantle" ? beat.at : "hand"}
            data-scheme-cue={
              beat?.kind === "skipDraw" ? "cut" : beat?.kind === "dismantle" ? "lose" : undefined
            }
            style={beat?.kind === "skipDraw" || beat?.kind === "dismantle" ? emphasis : undefined}
            data-testid={TESTIDS.seatAttr(seat, "hand")}
            data-dismantle-result={dismantle?.outcome}
            aria-label={`锦囊手牌 ${handCount}`}
          >
            <HandIcon crossed={skipNextDraw} />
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
      {standing && (
        <span
          className="cash-progress"
          aria-hidden
          data-lead={standing.lead}
          data-chasing={standing.chase !== null || undefined}
          data-reached={standing.reached || undefined}
        >
          <span style={{ width: `${100 * standing.ratio}%` }} />
        </span>
      )}
      {receiptEdge &&
        edgeAmount === undefined &&
        (standing?.marked || lastShift) &&
        createPortal(
          <span
            data-testid={TESTIDS.seatEdgeLead(seat)}
            data-seat={seat}
            data-cash-lead
            data-chasing={standing?.chase != null || undefined}
            data-cash-shift={lastShift?.signal}
          >
            <span data-crossing={lastShift?.signal}>{p.guohao}</span>
            {standing?.marked && (
              <>
                <span className="seat-edge-amount">
                  <StandingMark standing={standing} />
                </span>
                <span data-principal="">
                  <StandingMark standing={standing} compact />
                </span>
              </>
            )}
          </span>,
          receiptEdge,
        )}
      {receiptEdge &&
        edgeAmount !== undefined &&
        createPortal(
          <span
            data-testid={TESTIDS.seatEdgeReceipt(seat)}
            data-seat={seat}
            data-decision={action}
            data-emphasis={seatEmphasis}
            data-cash-shift={primary?.signal}
            data-major={primary?.major || undefined}
            data-related={related || undefined}
            data-amount={edgeAmount}
          >
            <span>{p.guohao}</span>
            <span className="seat-edge-amount">
              {standing?.marked && <StandingMark standing={standing} compact />}
              {edgeRows?.length ? (
                edgeRows.map((row) => <CashFigure key={row.id} row={row} edge />)
              ) : (
                <span className={cashChangeClass(edgeAmount)}>
                  {payment?.reward && <CityRewardMarks rewards={[payment.reward]} onSeat />}
                  {edgeAmount === 0 && cashFloats[0]?.levy ? "0" : signedAmount(edgeAmount)}
                </span>
              )}
            </span>
            {primary && (
              <span
                className={cashChangeClass(primary.amount)}
                data-principal={signedAmount(primary.amount)}
                data-crossing={primary.signal}
              />
            )}
          </span>,
          receiptEdge,
        )}
      {!receiptEdge && active !== null && (
        <span className="seat-decision-mark" aria-hidden>
          <SeatRoleMark role={active} />
        </span>
      )}
      <SeatFeedback>
        {winner && (
          <svg
            width="16"
            height="10"
            viewBox="0 0 16 10"
            fill="var(--color-gold-bright)"
            aria-hidden
          >
            <path d="M0 1l5 3 3-4 3 4 5-3-2 6H2ZM2 8h12v2H2Z" />
          </svg>
        )}
        {standing?.marked && (
          <StandingMark
            standing={standing}
            compact={Boolean(
              draw || supplement || seatSkill || marchOrder || sharpen || confirmed || payment,
            )}
          />
        )}
        {supplement && (
          <span className="seat-draw" aria-hidden>
            {SUPPLEMENT[supplement.origin].mark}
            <HandIcon crossed={false} />+{supplement.count}
          </span>
        )}
        {draw && (
          <span className="seat-draw" aria-hidden>
            {draw.kind !== "draw" && <BroadcastSeat seat={draw} />}
            {!skipNextDraw && <HandIcon crossed={draw.kind === "skipped"} />}
            {draw.kind === "draw"
              ? draw.count === 0
                ? "0"
                : `+${draw.count - draw.extra}`
              : skipNextDraw
                ? "兵粮寸断"
                : "跳过摸牌"}
            {draw.kind === "draw" && draw.extra > 0 && (
              <span className="text-money">谷+{draw.extra}</span>
            )}
          </span>
        )}
        {sharpen && (
          <span className="seat-spear" aria-hidden>
            <SpearTip />+{sharpen}
          </span>
        )}
        {marchOrder && (
          <span className="seat-order" key={`order-${marchOrder.orderSteps}`} aria-hidden>
            <svg viewBox="0 0 20 14" width={16} height={12}>
              <path fill="currentColor" d="M0 0H5L11 7 5 14H0L6 7ZM9 0H14L20 7 14 14H9L15 7Z" />
            </svg>
            +{marchOrder.orderSteps}
          </span>
        )}
        {payment?.capitalLoss && delta === undefined ? (
          <span role="status" className="sr-only">
            {p.guohao}都城失守扣款{formatCashChange(payment.delta)}
          </span>
        ) : staticReceipt ? (
          <span role="status" className={"seat-income " + cashChangeClass(receipt)}>
            {payment?.reward ? (
              <SeatReward reward={payment.reward} deducted={payment.deducted} />
            ) : (
              <span className="sr-only">
                {p.guohao}
                {receiptLabel}
              </span>
            )}
            {highlight(receipt)}
          </span>
        ) : (
          <DeltaFloats floats={seatFloats} fmt={highlight} guohao={p.guohao} />
        )}
        {seatSkill && (
          <div
            role="status"
            className="seat-skill"
            key={seatSkill.id}
            data-replaced={seatSkill.kind === "skillReplaced" || undefined}
            data-changed={seatSkill.cash || seatSkill.steps ? true : undefined}
            data-source={origin && seatSkill.showingSource ? origin.kind : undefined}
          >
            {origin && <SkillMark kind={origin.kind} />}
            <span>
              <span className="sr-only">
                {origin &&
                  (origin.kind === "loss"
                    ? `${origin.capital === undefined ? "" : skillIncomeLabel(origin) + "，"}${origin.guohao}失去${origin.amount}两，`
                    : `${origin.kind === "card" ? origin.guohao : ""}${skillIncomeLabel(origin)}，`)}
                {p.guohao}
                {seatSkill.kind === "skillReplaced" ? "换入" : "触发"}
                {skillName}
              </span>
              <span aria-hidden>
                {origin && seatSkill.showingSource ? skillIncomeLabel(origin) : skillName}
              </span>
            </span>
            {seatSkill.cash !== undefined && (
              <span className="text-money" data-crossing={skillShift}>
                +{seatSkill.cash}
                <span className="sr-only">两</span>
              </span>
            )}
            {seatSkill.steps !== undefined && <span>+{seatSkill.steps}步</span>}
          </div>
        )}
      </SeatFeedback>
      {onLocateSeat && (
        <Button
          {...touch}
          type="button"
          data-testid={TESTIDS.seatLocate(seat)}
          className="seat-target"
          aria-current={active !== null || undefined}
          disabled={onPress === undefined}
          aria-pressed={p.isBankrupt ? undefined : located}
          aria-label={`${p.isBankrupt ? "查看玩家详情" : located ? "取消定位" : "沙盘定位"} · ${seatLabel}，${reading}`}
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
          aria-current={active !== null || undefined}
          disabled={target.locked}
          aria-pressed={target.available || target.selected ? target.selected : undefined}
          aria-label={
            target.available
              ? `${target.selected ? "取消指定" : "指定"} ${seatLabel} 为目标，${reading}`
              : `查看 ${seatLabel} · ${target.reason}，${reading}`
          }
          aria-description={description || undefined}
          onClick={() => target.onPick(seat)}
        />
      )}
    </li>
  );
}, seatCellEqual);

export interface SeatRailHandle {
  reveal(seat: number): void;
}

/** 全员按原座序显示。回合旗、决策签与答复状态来自同一席位视图。 */
interface SeatRailProps {
  emphasis: MatchFocus | null;
  ref: RefObject<SeatRailHandle | null>;
  pressScope: string;
  round: number | null;
  onRoundInHeadingChange: (inHeading: boolean) => void;
  warlords: readonly RailPlayer[];
  rows: SeatRoles["rows"];
  winner: string | null;
  standings: CashStandings;
  locatedSeat?: number;
  announcedSeats?: readonly number[];
  onLocateSeat: (seat: number) => void;
  onInspectSeat?: (seat: number) => void;
  targets?: readonly SeatTargetState[];
}

export function SeatRail({
  emphasis,
  ref,
  pressScope,
  round,
  onRoundInHeadingChange,
  warlords,
  rows,
  winner,
  standings,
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
    rows[seat].self ? selfHosted : netSeats != null ? netSeats[seat].autoPilot : false;
  const cashFocus =
    emphasis?.kind === "lead" || emphasis?.kind === "payment" || emphasis?.kind === "bankruptcy";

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
      const { scrollTop, scrollHeight, clientHeight } = list;
      const range = scrollHeight - clientHeight;
      const progress = gauge.current!;
      const fits = range <= 1;
      if (progress.hidden !== fits) progress.hidden = fits;
      if (!fits) progress.style.setProperty("--progress", String(scrollTop / range));
      const height = scrollHeight / count;
      // 按整行判断，覆盖收入副行已裁掉、现金仍露出的情况。滚动高度有 1px 取整差。
      const next = Array.from({ length: count }, (_, seat) => {
        if (seat * height < scrollTop - 1) return above.current!;
        if ((seat + 1) * height > scrollTop + clientHeight + 1) return below.current!;
        return undefined;
      });
      setEdges((old) => (next.every((edge, i) => edge === old[i]) ? old : next));
    },
    [count],
  );
  useLayoutEffect(() => {
    const frame = wing.current!;
    const list = rail.current!;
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

  useImperativeHandle(
    ref,
    () => ({
      reveal(seat) {
        const list = rail.current!;
        if (list.scrollHeight <= list.clientHeight) return;
        const height = list.scrollHeight / count;
        // 换席可能赶在手动滚动吸附前，按整行上下沿判断是否被裁掉。
        const top = seat * height;
        const bottom = top + height;
        if (top < list.scrollTop) list.scrollTop = top;
        else if (bottom > list.scrollTop + list.clientHeight)
          list.scrollTop = bottom - list.clientHeight;
        updateSeatGauge(list);
      },
    }),
    [count, updateSeatGauge],
  );

  // 回合方与决策席最多各一人。同席只留决策签，同端把它放在最靠近边缘的位置。
  function edgeGuide(side: "above" | "below", host: HTMLDivElement | null) {
    const marks: { seat: number; role: SeatMark }[] = [];
    rows.forEach(({ active, turn }, seat) => {
      if (edges[seat] !== host) return;
      if (active !== null) marks.unshift({ seat, role: active });
      else if (turn !== null) marks.push({ seat, role: "turn" });
    });
    if (!marks.length)
      return (
        standings?.some((row, seat) => row?.marked && edges[seat] === host) && (
          <i className={side} />
        )
      );
    return (
      <span className={side}>
        {marks.map(({ seat, role }) => (
          <span key={seat} data-seat-edge={side} data-role={role}>
            <MatchSeal player={warlords[seat]} />
            <SeatRoleMark role={role} />
          </span>
        ))}
      </span>
    );
  }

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
            emphasis={emphasis?.seats.includes(seat) ? emphasis.kind : undefined}
            quiet={emphasis !== null && (!cashFocus || !emphasis.seats.includes(seat))}
            pressScope={pressScope}
            p={p}
            seat={seat}
            receiptEdge={edges[seat]}
            {...rows[seat]}
            winner={winner === p.id}
            standing={standings && standings[seat]}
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
      <span className="seat-scroll-gauge" ref={gauge} aria-hidden hidden>
        {edgeGuide("above", above.current)}
        {edgeGuide("below", below.current)}
      </span>
      {round !== null && (
        <div className="match-round">
          第 <span>{round}</span> 轮
        </div>
      )}
    </aside>
  );
}
