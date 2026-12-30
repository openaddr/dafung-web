import type { Board } from "@dafung/core/engine/board";
import { formatMoney } from "@dafung/core/engine/money";
import { JINNANG_VERDICT } from "@app/fx/broadcast-notice";
import { counterLinks, counterTargetText } from "@app/fx/counter-chain";
import { useFxStore } from "@app/fx/fxStore";
import { bankruptcySummary } from "@app/fx/settlement-reading";
import { visibleTradeUpgrade } from "@app/fx/action-visibility";
import type { PublicActionGroup } from "@app/fx/public-actions";
import type { SeatView } from "@app/store/gameStore";
import { BroadcastStatus } from "./BroadcastLine";
import { signedMoney } from "./CitySettlementPanel";
import { landReceipt } from "./LandDecisionPanel";
import { MarchPanel } from "./MarchPanel";
import type { SeatRoles, useSeatDecisions } from "./seat-roles";
import type { useMatchPresentation } from "./match-presentation";
import type { useMatchSeats } from "./match-seats";
import { previousCounterReceipt } from "./ReactionBanner";
import { pindianAnnouncement } from "./reaction-play";
import { TESTIDS } from "./testids";
import { tradeReceipt, TreasureTradeWaiting } from "./TreasureTradePanel";
import { WaitingBar } from "./WaitingBar";

/** 只在播报页呈现当前进展，回合和行军准备与席位条共用同一次判断。 */
export function BroadcastHeader({
  seatView,
  board,
  seats,
  groups,
  presentation,
  roles,
  online,
  peeking,
  hasDraft,
  victoryPrelude,
  waitingTrade,
}: {
  seatView: SeatView;
  board: Board;
  seats: ReturnType<typeof useMatchSeats>;
  groups: readonly PublicActionGroup[];
  presentation: ReturnType<typeof useMatchPresentation>;
  roles: SeatRoles;
  online: boolean;
  peeking: boolean;
  hasDraft: boolean;
  victoryPrelude: boolean;
  waitingTrade: ReturnType<typeof useSeatDecisions>["trade"];
}) {
  const { progress, playback, players, seatBoard, inspectionMarch, capitalBoard } = seats;
  const { publicTable, publicFrame, verdict, showingTargets } = presentation;
  const { snapshot } = seatView;
  const { visibleTurn, choosingSkills, marchOrder } = roles;
  const liveWindow = snapshot.pendingReaction?.view;
  const marchStage = useFxStore((s) => s.marchReadout?.stage);
  const marchTurn = useFxStore(({ marchReadout, marchArrival }) =>
    marchReadout !== null
      ? marchReadout.turn
      : marchArrival?.stage === "arrived"
        ? marchArrival.turn
        : undefined,
  );
  // 拦检后的止步、续行落点和回都补给均保留到实际换骰或落点回执退场。
  const showingStop = useFxStore(
    ({ marchReadout, pendingSupplies }) =>
      marchReadout?.stage === "arrived" &&
      (marchReadout.interceptedBy !== undefined ||
        marchReadout.resumed === true ||
        (marchReadout.ownCapital && snapshot.turnPhase === "Roll") ||
        (marchReadout.supply !== undefined && pendingSupplies.includes(marchReadout.supply))),
  );
  const waitingForTrade = waitingTrade !== null;
  const exiting = useFxStore((s) => s.bankruptcyExit?.event.playerId);

  // 同一席只出局一次。下一席可能已经来访，退场时仍读这一席的原交易。
  const exitAction =
    exiting === undefined || liveWindow
      ? undefined
      : groups
          .flatMap((group) => group.actions)
          .find(({ bankruptcy }) => bankruptcy && players[bankruptcy.seat].id === exiting);
  const exitReceipt = exitAction?.bankruptcy && {
    ...exitAction.bankruptcy,
    ...bankruptcySummary(exitAction.bankruptcy, seatBoard.seats, exitAction.tradeUpgrade),
  };
  const movingTurn = marchStage === "moving" ? marchTurn : undefined;
  const paidTrade =
    !liveWindow && visibleTurn !== null && !peeking && !exitReceipt
      ? tradeReceipt(
          groups,
          progress,
          playback,
          seatBoard.seats,
          visibleTurn,
          waitingForTrade && !waitingTrade.settlingTrade ? visibleTurn : movingTurn,
        )
      : null;
  return (
    <>
      <div className="match-panel-broadcast-status" role="status" aria-label="事件播报">
        {paidTrade}
        {exitReceipt ? (
          <BroadcastStatus
            seat={seatBoard.seats[exitReceipt.seat]}
            title={exitReceipt.title}
            secondary={
              exitAction.source.kind === "trade" &&
              exitReceipt.creditorSeat !== null &&
              exitReceipt.sweptCash > 0 ? (
                <span className="treasure-trade-remainder">
                  {exitAction.tradeUpgrade?.retained}
                  <span>
                    {seatBoard.seats[exitReceipt.creditorSeat].guohao}收余银{" "}
                    <span className="text-attr-cash">{signedMoney(exitReceipt.sweptCash)}</span>
                  </span>
                </span>
              ) : (
                exitReceipt.secondary
              )
            }
          />
        ) : (
          broadcastStatus()
        )}
      </div>
      {liveWindow && (liveWindow.kind !== "pindian" || liveWindow.preview.kind === "treasure")
        ? previousCounterReceipt(groups, snapshot.turnNumber, seatBoard, playback, progress?.seq)
        : null}
    </>
  );

  function broadcastStatus() {
    // 城主早答时棋子仍在途，晚答时落点可能已退场。只把拒售接回访客的原回合。
    const marchActions = groups.find(
      ({ kind, turn }) => kind === "turn" && turn === marchTurn,
    )?.actions;
    const marchReceipt = marchActions?.find(({ march }) => march !== null)?.march;
    const refusedBy = marchActions?.find((action) => action.refusedBy !== undefined)?.refusedBy;
    const liveMarch =
      (snapshot.phase === "Playing" || victoryPrelude) &&
      (inspectionMarch !== null ||
        refusedBy !== undefined ||
        marchStage === "moving" ||
        marchStage === "inspection" ||
        showingStop);
    const rolling = !progress && snapshot.phase === "Playing" && snapshot.turnPhase === "Roll";
    const marchPanel = (
      <MarchPanel snapshot={snapshot} board={board} receipt={marchReceipt} refusedBy={refusedBy} />
    );
    const landResult =
      (!liveMarch || movingTurn !== undefined) &&
      !choosingSkills &&
      !liveWindow &&
      !peeking &&
      !hasDraft
        ? landReceipt(groups, progress, seatBoard, movingTurn)
        : null;
    const receipt = capitalBoard.receipt;
    if (receipt)
      return (
        <BroadcastStatus
          seat={seatBoard.seats[receipt.seat]}
          title={`定都${board.at(receipt.seal.tileIndex).name} · ${formatMoney(receipt.cost)}`}
          secondary={`余银 ${formatMoney(receipt.balance)}`}
        />
      );
    if (waitingForTrade) {
      return (
        <TreasureTradeWaiting
          city={waitingTrade.city}
          visitor={waitingTrade.visitor}
          landing={waitingTrade.landing}
          debt={snapshot.pendingDebt}
          settling={seatView.bankruptcy !== null}
          upgrade={visibleTradeUpgrade(groups, waitingTrade.landing.turn, playback)?.completed}
        />
      );
    }
    if (verdict !== null && !publicFrame?.strike)
      return (
        <BroadcastStatus
          seat={seatBoard.seats[verdict.seat!]}
          title={verdict.title}
          secondary={verdict.prevented}
          testId={TESTIDS.publicReactionStatus}
        />
      );
    if (!liveMarch && marchOrder?.broadcast)
      return (
        <BroadcastStatus
          seat={snapshot.players[snapshot.activeIndex]}
          title={rolling ? `自动掷骰行军… · ${marchOrder.text}` : marchOrder.text}
        />
      );
    if (landResult)
      return liveMarch ? (
        <div className="land-march-status">
          {landResult}
          {marchPanel}
        </div>
      ) : (
        landResult
      );
    if (liveWindow?.kind === "pindian") {
      const { subject, range } = pindianAnnouncement(
        liveWindow,
        (seat) => seatBoard.seats[seat].guohao,
      );
      return (
        <BroadcastStatus
          seat={seatBoard.seats[liveWindow.userSeat]}
          title={`${subject} · 等待响应`}
          secondary={<span className="whitespace-pre-line">{range}</span>}
          testId={TESTIDS.publicReactionStatus}
        />
      );
    }
    if (showingTargets && publicTable?.kind === "jinnang" && publicTable.stage === "waiting") {
      const { root, negatesRoot } = publicTable;
      const response = counterLinks(publicTable).at(-1);
      return (
        <BroadcastStatus
          seat={seatBoard.seats[response === undefined ? root.seat : response.card.seat]}
          title={
            response === undefined
              ? `「${root.cardId}」 · 等待响应`
              : `${response.order === 1 ? "识破" : "反识破"} · ${counterTargetText(response, seatBoard.seats)}`
          }
          secondary={
            response === undefined
              ? undefined
              : `若识破成功，${negatesRoot ? JINNANG_VERDICT.voided : JINNANG_VERDICT.restored}`
          }
          testId={TESTIDS.publicReactionStatus}
        />
      );
    }
    if (liveMarch) return marchPanel;
    if (progress !== null && !choosingSkills) return null;
    if (rolling)
      return (
        <BroadcastStatus seat={snapshot.players[snapshot.activeIndex]} title="自动掷骰行军…" />
      );
    return <WaitingBar seatView={seatView} roles={roles} online={online} />;
  }
}
