import type { Board } from "@dafung/core/engine/board";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { formatMoney } from "@dafung/core/engine/money";
import type { BoardSeat, SeatCity } from "@dafung/core/protocol/seat-queries";
import { JINNANG_VERDICT } from "@app/fx/broadcast-notice";
import { useFxStore } from "@app/fx/fxStore";
import type { ArrivalContext } from "@app/fx/presentation";
import {
  visibleBroadcast,
  visibleTradeUpgrade,
  type BroadcastGroup,
} from "@app/fx/recent-broadcast";
import type { SeatView } from "@app/store/gameStore";
import { BroadcastStatus } from "./BroadcastLine";
import { signedMoney } from "./CitySettlementPanel";
import { landReceipt } from "./LandDecisionPanel";
import { MarchPanel, pendingMarchOrder } from "./MarchPanel";
import type { useMatchPresentation } from "./match-presentation";
import type { useMatchSeats } from "./match-seats";
import { previousCounterReceipt } from "./ReactionBanner";
import { pindianAnnouncement } from "./reaction-play";
import { TESTIDS } from "./testids";
import { tradeReceipt, TreasureTradeWaiting } from "./TreasureTradePanel";
import { WaitingBar } from "./WaitingBar";

interface WaitingTrade {
  city: SeatCity;
  visitor: BoardSeat;
  landing: ArrivalContext;
  settlingTrade: boolean;
}

/** 题头、席位条与播报按同一份公开进度取轮次。待应答或轮到本席操作时回到当前局面。 */
export function useBroadcastStatus(
  seatView: SeatView,
  board: Board,
  {
    progress,
    playback,
    players,
    seatBoard,
    inspectionMarch,
    capitalBoard,
  }: ReturnType<typeof useMatchSeats>,
  groups: readonly BroadcastGroup[],
  { publicTable, publicFrame, verdict, showingTargets }: ReturnType<typeof useMatchPresentation>,
  {
    online,
    peeking,
    hasDraft,
    victoryPrelude,
    waitingTrade,
  }: {
    online: boolean;
    peeking: boolean;
    hasDraft: boolean;
    victoryPrelude: boolean;
    waitingTrade: WaitingTrade | null;
  },
) {
  const { snapshot, decisionPoint, autopilotOn } = seatView;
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
  const presenting =
    progress !== null &&
    liveWindow === undefined &&
    !waitingForTrade &&
    (decisionPoint === null || autopilotOn);
  const visibleRound = presenting ? progress.round : snapshot.round;
  // 选择技能沿用上轮末席的回合号，收齐选择才真正开始新回合。
  const choosingSkills =
    snapshot.turnPhase === "AwaitingRoundSkillDraft" && visibleRound === snapshot.round;
  const visibleTurn = choosingSkills ? null : presenting ? progress.turn : snapshot.turnNumber;
  // 本席已可操作时，上一回合的行军仍在走。回合归属立即跟上新的决定。
  const turnGroup = visibleBroadcast(groups, presenting ? progress : null).find(
    (group) => group.kind === "turn" && group.turn === visibleTurn,
  );
  // 轮末的归账沿用末回合编号，已经不是末席的行动。
  const turnSeat = presenting
    ? turnGroup?.actions.some(({ id }) => id === progress.actionId)
      ? turnGroup.seat
      : undefined
    : snapshot.activeIndex;
  // 轮首选技与轮末拼点不沿用末席。自用的挟天子以令诸侯公开即生效，
  // 只预约下一回合，等 turnStarted 归入新的实际回合才接手。
  const turn =
    snapshot.phase === "Playing" &&
    visibleTurn !== null &&
    turnSeat !== undefined &&
    !snapshot.players[turnSeat].isBankrupt &&
    snapshot.turnPhase !== "AwaitingContestPrize" &&
    !(liveWindow?.kind === "pindian" && liveWindow.preview.kind !== "treasure")
      ? {
          seat: turnSeat,
          number: visibleTurn,
          extra: turnGroup?.extra === true,
          reserved:
            turnGroup?.actions.some(
              ({ source }) =>
                source.kind === "jinnang" &&
                source.seat === turnSeat &&
                jinnangCardOf(source.cardId).effect.kind === "extraTurn",
            ) === true,
        }
      : null;
  const marchOrder = snapshot.phase === "Playing" ? pendingMarchOrder(turnGroup, snapshot) : null;
  const exiting = useFxStore((s) => s.bankruptcyExit?.event.playerId);

  // 与最近回合列表共用同一个挂载条件，其他页面没有事件文字插槽。
  function broadcastHeader() {
    // 同一席只出局一次。下一席可能已经来访，退场时仍读这一席的原交易。
    const exitAction =
      exiting === undefined || liveWindow
        ? undefined
        : groups
            .flatMap((group) => group.actions)
            .find(({ bankruptcy }) => bankruptcy && players[bankruptcy.seat].id === exiting);
    const exitReceipt = exitAction?.bankruptcy;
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
            broadcastStatus(movingTurn)
          )}
        </div>
        {liveWindow && (liveWindow.kind !== "pindian" || liveWindow.preview.kind === "treasure")
          ? previousCounterReceipt(groups, snapshot.turnNumber, seatBoard)
          : null}
      </>
    );
  }

  function broadcastStatus(movingTurn: number | undefined) {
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
      const { root, responses, negatesRoot } = publicTable;
      const response = responses.at(-1);
      return (
        <BroadcastStatus
          seat={seatBoard.seats[response === undefined ? root.seat : response.seat]}
          title={
            response === undefined
              ? `「${root.cardId}」 · 等待响应`
              : responses.length === 1
                ? "识破"
                : "反识破"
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
    return <WaitingBar seatView={seatView} online={online} />;
  }

  return {
    visibleRound,
    visibleTurn,
    marchOrder,
    turn,
    presentingProgress: presenting ? progress : null,
    broadcastHeader,
  };
}
