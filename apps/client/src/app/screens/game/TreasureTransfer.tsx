import { useLayoutEffect, useState } from "react";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { useFxStore } from "@app/fx/fxStore";
import { deliveredTreasure, type TreasureTradeSettlement } from "@app/fx/city-settlement";
import type { StrikePlayback } from "@app/fx/city-strike";
import { visibleStrikeAction, visibleTradeUpgrade } from "@app/fx/action-visibility";
import type { PublicAction, PublicActionGroup } from "@app/fx/public-actions";
import { tradeIncomePayment } from "@app/fx/settlement-reading";
import { UI } from "@app/fx/timings";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { tileIndexOfProperty, type Board } from "@dafung/core/engine/board";
import { formatCashChange, formatMoney } from "@dafung/core/engine/money";
import { TREASURE_TRADE_LABELS, type TreasureSaleMode } from "@dafung/core/engine/treasure-trade";
import { treasureCatalogEntryOf, type TreasureDef } from "@dafung/core/engine/treasures";
import { Sym } from "../shared/Sym";
import { MatchSeal } from "./MatchHeading";
import { TESTIDS } from "./testids";

/** 报价、交涉卡和查城沿用同一件器物。满级城也能从天平认出公道买卖。 */
export function TradeModeMark({ mode }: { mode: TreasureSaleMode }) {
  return (
    <svg
      aria-hidden
      className="trade-mode-mark"
      viewBox="0 0 20 20"
      width="1.15em"
      height="1.15em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {mode === "fair" ? (
        <path d="M10 2v15M6 17h8M2 5h16M4 5l-3 7h6ZM1 12q3 4 6 0M16 5l-3 7h6ZM13 12q3 4 6 0" />
      ) : (
        <>
          <ellipse cx="12" cy="5" rx="6" ry="2.5" />
          <path d="M18 5v8q0 2-5 2.5M18 9q0 2-5 2.5M6 5v2" />
          <circle cx="6" cy="13" r="4.8" />
          <path d="M5 12h2v2H5Z" />
        </>
      )}
    </svg>
  );
}

/** 成交的两条方向与受益席共用图形。减动时保留同一组指向。 */
export function TradeSourceMark({ kind }: { kind: "treasure" | "loss" }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" width="1em" height="1em" className="trade-source">
      {kind === "treasure" ? (
        <path
          d="M1 6 4 2h8l3 4-7 8zM1 6h14M5 2l3 12 3-12"
          fill="none"
          stroke="var(--color-gold-bright)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1M5.5 5.5h5v5h-5Z"
          fill="var(--color-danger)"
          fillRule="evenodd"
        />
      )}
    </svg>
  );
}

type Offer = { mode: TreasureSaleMode; treasure: TreasureDef; price: number };

export type BoardTrade = {
  tileIndex: number;
  sellerSeat: number;
  buyerSeat: number;
  upgrade?: PublicAction["tradeUpgrade"];
} & (
  | { kind: "waiting" }
  | { kind: "refused" }
  | {
      kind: "returned";
      mode: TreasureSaleMode;
      treasure: TreasureDef;
      sweptCash: number;
      treasureCount: number;
    }
  | ({ kind: "reserved"; cash: number } & Offer)
  | ({ kind: "paying"; saleProceeds: number } & Offer)
  | ({ kind: "paid"; saleProceeds: number; lossIncome: TreasureTradeSettlement["income"] } & Pick<
      TreasureTradeSettlement,
      "mode" | "treasure" | "price" | "fromReserve" | "income"
    >)
);

/** 城主尚未答复时没有收付回执。沙盘和查城只读公开的来访和托管，不取本席草选。 */
export function pendingTrade(
  snapshot: GameSnapshot,
  tileIndex: number,
  groups: readonly PublicActionGroup[],
  playback: StrikePlayback,
): BoardTrade {
  const { treasureVisitor, pendingDebt, activeIndex, turnNumber } = snapshot;
  if (treasureVisitor === null) throw new Error("珍宝交易缺少来访记录");
  const visit = { tileIndex, sellerSeat: treasureVisitor.ownerIdx, buyerSeat: activeIndex };
  if (pendingDebt === null) return { ...visit, kind: "waiting" };
  if (pendingDebt.reservedTreasureId === null) throw new Error("珍宝交易待付款缺少托管珍宝");
  return {
    ...visit,
    kind: "reserved",
    mode: pendingDebt.mode,
    treasure: treasureCatalogEntryOf(pendingDebt.reservedTreasureId),
    price: pendingDebt.amount,
    cash: snapshot.players[activeIndex].cash,
    upgrade: visibleTradeUpgrade(groups, turnNumber, playback),
  };
}

/** 在途铜钱仍带着完整交割事件，只有可见回执里出现的成交才算付清。 */
export function tradeResult(
  visible: PublicAction,
  playback: StrikePlayback,
  through: number | undefined,
): BoardTrade | null {
  const { visit, refusedBy, bankruptcy, receipts, tradeUpgrade } = visible;
  if (!visit) return null;
  const parties = {
    tileIndex: visit.tileIndex,
    sellerSeat: visit.sellerSeat,
    buyerSeat: visit.seat,
  };
  if (refusedBy !== undefined) return { kind: "refused", ...parties };
  if (bankruptcy?.returned)
    return {
      kind: "returned",
      ...parties,
      mode: bankruptcy.returned.mode,
      treasure: bankruptcy.returned.treasure,
      sweptCash: bankruptcy.sweptCash,
      treasureCount: bankruptcy.treasureCount,
      upgrade: tradeUpgrade,
    };
  const delivery = visible.trade;
  if (!delivery) return null;
  const { saleProceeds } = delivery;
  const trade = deliveredTreasure(receipts);
  if (!trade) {
    // 升级、变卖和货款可以同批到达。播放到这笔交割才取在途原价，不提前读实收和得宝。
    if (through === undefined || through < delivery.seq) return null;
    for (const row of playback.pending) {
      if (row.kind !== "treasureTraded" || row.payment !== delivery.payment) continue;
      const { mode, treasure, price } = row;
      return {
        kind: "paying",
        ...parties,
        mode,
        treasure,
        price,
        saleProceeds,
        upgrade: tradeUpgrade,
      };
    }
    return null;
  }
  if (trade.arrival === null) return null;
  // 归座后演出沿用旧付款对象。技能与交割必须比较同一组已揭晓回执里的原付款。
  const lossIncome = receipts.flatMap((row) => {
    if (row.kind !== "notice" || !row.trigger?.loss || row.trigger.loss.payment !== trade.payment)
      return [];
    if (row.figure?.kind !== "money" || row.seat === null)
      throw new Error(`${row.trigger.name}缺少收款席或金额`);
    return [{ seat: row.seat, skill: row.trigger.name, amount: row.figure.amount }];
  });
  return {
    ...trade,
    kind: "paid",
    saleProceeds,
    lossIncome,
    tileIndex: trade.arrival.tileIndex,
    upgrade: tradeUpgrade,
  };
}

/** 每个实际回合至多一次交涉。只给实时结果留位，归座和补页带回的历史只供查阅。 */
function useLiveTradeTurn() {
  const [liveTurn, setLiveTurn] = useState<number | null>(null);
  useLayoutEffect(() => {
    const dismiss = () => setLiveTurn(null);
    document.addEventListener("visibilitychange", dismiss);
    const unsubscribe = useNetStore.subscribe(({ lastEvents, connection }, previous) => {
      if (connection !== previous.connection) return dismiss();
      if (lastEvents === previous.lastEvents) return;
      if (lastEvents === null) return dismiss();
      // 换席和摸牌仍可核账。下一次公开操作接手后，即使旧铜钱还在飞也不补牌。
      let granted = false;
      for (let i = lastEvents.length - 1; i >= 0; i--) {
        const event = lastEvents[i];
        switch (event.kind) {
          case "treasureTradeSkipped":
          case "treasureTraded":
          case "treasureReturnedToDeck":
            return setLiveTurn(event.turn);
          case "jinnangPhaseResumed":
            if (event.turnPhase === "Roll") return dismiss();
            break;
          case "contestPrizeGranted":
          case "skillGained":
            granted = true;
            break;
          case "roundSkillDraftOpened":
            if (granted) return dismiss();
            break;
          case "diceRolled":
          case "skillActivated":
          case "jinnangAnnounced":
          case "jinnangTargetStepChanged":
          case "reactionOpened":
            return dismiss();
        }
      }
      // 同批随交涉自动发奖、授技时保留结果。另批领奖或全桌选技收齐才收起。
      if (granted) dismiss();
    });
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", dismiss);
    };
  }, []);
  return [liveTurn, setLiveTurn] as const;
}

/** 落城后只读公开交涉。归账和明细同拍，本席实际草选才让出沙盘。 */
export function useBoardTrade(
  snapshot: GameSnapshot,
  board: Board,
  groups: readonly PublicActionGroup[],
): BoardTrade | null {
  const progress = useFxStore((state) => state.progress);
  const playback = useFxStore((state) => state.strike);
  const covered = useFxStore(
    (state) =>
      state.marchReadout?.stage === "moving" ||
      state.publicCards !== null ||
      state.treasureExploration !== null,
  );
  const prelude = useFxStore((state) => state.victoryPresentation?.phase === "prelude");
  const selecting = useGameStore(({ seatView }) => {
    if (seatView === null) return false;
    const { jinnang, roundSkillDraft, contestPrize } = seatView;
    return (
      (jinnang !== null && (jinnang.selectedOption !== null || jinnang.stage !== "hand")) ||
      roundSkillDraft?.selectedSkillId != null ||
      contestPrize?.selectedIndex != null
    );
  });
  const [liveTurn, setLiveTurn] = useLiveTradeTurn();
  const { treasureVisitor } = snapshot;
  const turn = progress === null ? snapshot.turnNumber : progress.turn;
  const hidden =
    (snapshot.phase !== "Playing" && !prelude) || covered || snapshot.pendingReaction !== null;
  const pending = treasureVisitor !== null && turn === snapshot.turnNumber;
  const action =
    hidden || pending || selecting || liveTurn === null
      ? null
      : groups
          .find((group) => group.kind === "turn" && group.turn === liveTurn)
          ?.actions.find((row) => row.source.kind === "trade");
  const result =
    action && (!progress || action.id <= progress.actionId)
      ? tradeResult(visibleStrikeAction(action, playback, progress?.seq), playback, progress?.seq)
      : null;
  // 同一笔货款可同时触发多席渔翁得利。只有最后一枚归账才开始读秒，不等轮末守城收益。
  const receiving =
    action &&
    result?.kind === "paid" &&
    playback.pending.some(
      (row) => row.kind === "sellerChange" && tradeIncomePayment(row, action.trade),
    );
  const duration =
    !result || result.kind === "paying" || receiving
      ? null
      : result.kind === "refused"
        ? UI.tradeRefusedMs
        : UI.tradeResultMs;
  useLayoutEffect(() => {
    if (liveTurn === null) return;
    if (selecting) return setLiveTurn(null);
    if (duration === null) return;
    const timer = setTimeout(
      () => setLiveTurn((turn) => (turn === liveTurn ? null : turn)),
      duration,
    );
    return () => clearTimeout(timer);
  }, [liveTurn, duration, selecting, setLiveTurn]);
  if (hidden) return null;
  if (pending) {
    return pendingTrade(
      snapshot,
      tileIndexOfProperty(board, treasureVisitor.propertyId),
      groups,
      playback,
    );
  }
  return result;
}

function tradeReading(transfer: BoardTrade, seller: string, buyer: string) {
  switch (transfer.kind) {
    case "waiting":
      return {
        label: `${buyer}来访，等待城主${seller}决定是否交易`,
        mark: (
          <svg
            aria-hidden
            viewBox="0 0 18 18"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M3 2h12M3 16h12M5 2v2q0 3 4 5 4 2 4 5v2M13 2v2q0 3-4 5-4 2-4 5v2M6 5h6M7 14h4" />
          </svg>
        ),
      };
    case "refused":
      return {
        label: `${seller}拒绝向${buyer}出售珍宝`,
        mark: <Sym name="close" size={18} className="text-danger" />,
      };
    case "reserved":
      return {
        label: `${transfer.treasure.name}托管，${buyer}待付${seller} ${formatMoney(transfer.price)}，现银 ${formatMoney(transfer.cash)}，还差 ${formatMoney(transfer.price - transfer.cash)}`,
        description: `等待${buyer}决定是否变卖清偿`,
        mark: "待付",
        itemMark: <TradeLock />,
      };
    case "paying":
      return {
        label: `${buyer}向${seller}支付 ${formatMoney(transfer.price)}，货款在途，${transfer.treasure.name}待交割`,
        mark: (
          <svg
            aria-hidden
            viewBox="0 0 40 18"
            width="40"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M38 9H3" strokeDasharray="3 2" className="trade-payment-path" />
            <path d="M8 4 3 9l5 5" />
            <circle cx="21" cy="9" r="7" fill="var(--color-panel)" />
            <path d="M19 7h4v4h-4z" />
          </svg>
        ),
        itemMark: <TradeLock />,
      };
    case "returned":
      return {
        label:
          `${buyer}破产，未成交，${transfer.treasure.name}归还牌堆，${seller}收余银 ${formatMoney(transfer.sweptCash)}` +
          (transfer.treasureCount > 0 ? `，另收${buyer}原有珍宝 ${transfer.treasureCount} 件` : ""),
        mark: <Sym name="close" size={18} className="text-danger" />,
        itemMark: (
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden
          >
            <path d="M12 1v10m-4-4 4 4 4-4M6 11l-4 2 10 4 10-4-4-2M2 16l10 4 10-4M2 19l10 4 10-4" />
          </svg>
        ),
      };
    case "paid":
      return {
        label: `${seller}交付${transfer.treasure.name}给${buyer}，实收${buyer} ${formatMoney(transfer.price)}`,
        description: transfer.fromReserve ? `${buyer}变卖后付清` : undefined,
        mark: <Sym name="back" className="rotate-180" size={18} />,
        itemMark: transfer.fromReserve && (
          <svg aria-hidden viewBox="0 0 20 20" width="18" height="18">
            <path d="m3 10 5 5 9-10" stroke="var(--color-money)" strokeWidth={2.5} fill="none" />
          </svg>
        ),
      };
  }
}

function TradeLock() {
  return (
    <svg
      viewBox="0 0 20 20"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden
    >
      <rect x="3" y="8" width="14" height="10" rx="2" />
      <path d="M6 8V6a4 4 0 0 1 8 0v2m-4 4v3" />
    </svg>
  );
}

export function StolenTreasure({
  snapshot,
  victimSeat,
  thiefSeat,
  treasure,
}: {
  snapshot: GameSnapshot;
  victimSeat: number;
  thiefSeat: number;
  treasure: TreasureDef;
}) {
  const victim = snapshot.players[victimSeat];
  const thief = snapshot.players[thiefSeat];
  return (
    <div
      className="treasure-transfer"
      role="img"
      aria-label={`${thief.guohao}从${victim.guohao}窃得${treasure.name}`}
      data-testid={TESTIDS.treasureTransfer}
    >
      <TreasureCardFace treasure={treasure} />
      <MatchSeal player={victim} />
      <Sym name="back" className="rotate-180" size={18} />
      <MatchSeal player={thief} />
    </div>
  );
}

export function TreasureTransfer({
  transfer,
  snapshot,
  city,
}: {
  transfer: BoardTrade;
  snapshot: GameSnapshot;
  city: string;
}) {
  const { sellerSeat, buyerSeat, kind, upgrade } = transfer;
  const seller = snapshot.players[sellerSeat];
  const buyer = snapshot.players[buyerSeat];
  const { label, mark, itemMark, description } = tradeReading(
    transfer,
    seller.guohao,
    buyer.guohao,
  );
  const readIncome = ({ seat, skill, amount }: TreasureTradeSettlement["income"][number]) =>
    `${snapshot.players[seat].guohao}${skill} ${formatCashChange(amount)}`;
  const gainIncome = kind === "paid" ? transfer.income.map(readIncome) : [];
  const lossIncome = kind === "paid" ? transfer.lossIncome.map(readIncome) : [];
  // 屏外也能在本笔实付旁看见受益人。仅把已到账、技名与实额都相同的席合写。
  const recipients = new Map<string, { skill: string; amount: number; names: string[] }>();
  if (kind === "paid") {
    for (const { seat, skill, amount } of transfer.lossIncome) {
      const key = `${skill}/${amount}`;
      const group = recipients.get(key);
      const name = snapshot.players[seat].guohao;
      if (group) group.names.push(name);
      else recipients.set(key, { skill, amount, names: [name] });
    }
  }
  const transferred =
    kind === "paid" ? transfer.price : kind === "returned" ? transfer.sweptCash : 0;
  const sale = kind === "paying" || kind === "paid" ? transfer.saleProceeds : 0;
  const cityLabel = !upgrade ? city : kind === "returned" ? upgrade.retained : upgrade.completed;
  return (
    <div
      className="treasure-transfer"
      role="img"
      data-trade={kind}
      aria-label={[
        cityLabel,
        ...("mode" in transfer ? [TREASURE_TRADE_LABELS[transfer.mode]] : []),
        ...(sale > 0 ? [`${buyer.guohao}变卖所得 ${formatMoney(sale)}`] : []),
        label,
        ...gainIncome,
        ...lossIncome,
      ].join("，")}
      aria-description={description}
      data-testid={TESTIDS.treasureTransfer}
    >
      {"treasure" in transfer ? (
        <div className="trade-item">
          <TreasureCardFace treasure={transfer.treasure} />
          {itemMark && <span className="trade-item-mark">{itemMark}</span>}
        </div>
      ) : (
        <svg
          width="32"
          height="32"
          viewBox="0 0 32 32"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.5"
          aria-hidden
        >
          <path d="M2 13 6 6h20l4 7v13H2ZM2 13h28M8 6l-2 7v13M24 6l2 7v13M13 13v5l3 2 3-2v-5" />
        </svg>
      )}
      <div className="grid justify-items-center gap-1">
        <span className="trade-city">
          {"mode" in transfer && <TradeModeMark mode={transfer.mode} />}
          {city}
          {upgrade &&
            (kind === "returned"
              ? ` 保留 ${upgrade.level} 级`
              : ` ${upgrade.previous}→${upgrade.level} 级`)}
          {sale > 0 && <span className="text-money">变卖 {formatCashChange(sale)}</span>}
        </span>
        <div className={transferred ? "trade-directions" : "flex items-center gap-1"}>
          <span className="trade-seller">
            <MatchSeal player={seller} />
            {kind === "returned" && transfer.treasureCount > 0 && (
              <span className="trade-seized">
                <TradeSourceMark kind="treasure" />+{transfer.treasureCount}
              </span>
            )}
          </span>
          <span>
            {gainIncome.length > 0 && <TradeSourceMark kind="treasure" />}
            {mark}
          </span>
          <span className="trade-buyer">
            <MatchSeal player={buyer} />
          </span>
          {transferred > 0 && (
            <>
              <span>
                {kind === "returned" && "余银 "}
                <span className="text-money">{formatCashChange(transferred)}</span>
              </span>
              <span>
                <Sym name="back" size={18} />
                {lossIncome.length > 0 && <TradeSourceMark kind="loss" />}
              </span>
              <span className="text-danger">{formatCashChange(-transferred)}</span>
            </>
          )}
        </div>
        {kind === "paying" && <span>{formatMoney(transfer.price)}</span>}
        {kind === "reserved" && (
          <div className="flex gap-2">
            <span className="text-paper">
              {transfer.cash}/{formatMoney(transfer.price)}
            </span>
            <span className="text-danger">差 {formatMoney(transfer.price - transfer.cash)}</span>
          </div>
        )}
        {gainIncome.map((item) => (
          <span className="text-money" key={item}>
            {item}
          </span>
        ))}
        {[...recipients].map(([key, { skill, amount, names }]) => (
          <span key={key} className="trade-recipients text-money">
            {names.join("、")}
            <span>
              {skill} {names.length > 1 && "各"}
              {formatCashChange(amount)}
            </span>
          </span>
        ))}
        {kind === "returned" && transfer.sweptCash === 0 && <span>余银 {formatMoney(0)}</span>}
      </div>
    </div>
  );
}
