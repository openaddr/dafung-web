// 左翼座次、中央沙盘、右翼操作共享同一局的座位视图。
// 地图与席位的点击统一交给玩家意图，弹层沿用局内返回栈。
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useStore } from "zustand";
import { Button } from "@base-ui/react/button";
import { Tabs } from "@base-ui/react/tabs";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import { BoardView } from "@app/components/board/BoardView";
import { burningRisks } from "@app/components/board/burning-risk";
import { primaryCityRisk, tradeDebtRisk } from "@app/components/board/city-risk";
import { heldSkillCardState } from "@app/components/card/held-skill-card-state";
import { useGameStore, type SeatAction, type SeatView } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { getController, getControllerContext } from "@app/controllers/registry";
import type { GameController } from "@app/controllers/controller";
import { returnHome } from "@app/screens/shared/return-home";
import { OnlineController } from "@app/controllers/online";
import type { SeatBoardMap } from "@dafung/core/protocol/seat-queries";
import { heldSkillOf } from "@dafung/core/engine/held-skills";
import { formatMoney } from "@dafung/core/engine/money";
import { Theme } from "@dafung/core/engine/theme";
import { useVictoryPrelude, useMatchPresentation } from "./match-presentation";
import { LiveDuel } from "./DuelReceipts";
import { useDuelOverlay } from "@app/fx/DuelSignsOverlay";
import { CityInspectionContext, useCityInspection } from "./city-inspection";
import { CityDamageRecap, useCityDamageRecap } from "@app/fx/city-damage-recap";
import { settledCityIncome } from "@app/fx/city-visibility";
import { useFxStore } from "@app/fx/fxStore";
import { trendDraws } from "@app/fx/hand-draw";
import { contestStandings } from "@app/fx/contest-standings";
import { useMatchInspection } from "./match-inspection";
import { expansionReceipt, useMatchSeats } from "./match-seats";
import { useSeatDecisions, useSeatRoles } from "./seat-roles";
import { diagnosticControl, useGameCommitWait, useMatchDiagnostics } from "./match-diagnostics";
import { HandRack, JinnangDetailSheet } from "./HandRack";
import { useJinnangRack } from "./jinnang-rack";
import { useHandDraws } from "./use-hand-draws";
import { useResourcePages } from "./resource-pages";
import { useRackInspection } from "./hand-rack-inspection";
import { useReactionResponse } from "./reaction-response";
import { HandZone } from "./HandZone";
import { SkillReading, SkillResourcePanel } from "./SkillResourcePanel";
import { TreasurePanel } from "./TreasurePanel";
import {
  DecisionProgress,
  MatchHeading,
  SubmissionStatus,
  useDecisionHeading,
} from "./MatchHeading";
import { landingTitle, nextStep } from "./decision-status";
import { MatchPanel } from "./MatchPanel";
import { LandingProgress, ResourceMarch } from "./MarchPanel";
import { SeatRail } from "./SeatRail";
import { cashStandings } from "./cash-standings";
import { useSeatFocus } from "./seat-focus";
import { useMatchDrag, useMatchFocus } from "./match-focus";
import { CityQuickLook, CityQuickLookBack } from "./CityQuickLook";
import { PileButtons } from "./PileButtons";
import { BackgroundMusic } from "@app/fx/BackgroundMusic";
import { ActionBar, ActionReading, HandReading, ReturnToDraft } from "./ActionBar";
import { CapitalPickPanel } from "./CapitalPickPanel";
import { BroadcastStatus } from "./BroadcastLine";
import { BroadcastHeader } from "./broadcast-status";
import { BroadcastReader, type BroadcastReading } from "./broadcast-reading";
import { RecentBroadcastPanel } from "./RecentBroadcastPanel";
import { LandDecisionPanel } from "./LandDecisionPanel";
import { RoundSkillDraftPanel } from "./RoundSkillDraftPanel";
import { TreasureTradePanel } from "./TreasureTradePanel";
import { pendingTrade } from "./TreasureTransfer";
import { useJinnangPlay } from "./jinnang-play";
import { useCityRange } from "./use-city-range";
import { NoticeBanner } from "./NoticeBanner";
import { MatchAnnouncements } from "./MatchAnnouncements";
import { PeekModal } from "./PeekModal";
import { DecisionScrollLayer } from "./scroll/DecisionScrollLayer";
import { ConfirmDialog } from "./scroll/ConfirmDialog";
import {
  DialogPeekContext,
  DialogPeekDecision,
  useDialogStackSlot,
  useGameDialogOpen,
  useScreenBack,
} from "@app/hooks/dialog-stack";
import { RestoreGameDialog, useGameDialogPeek } from "./dialog-peek";
import { useCapitalPick } from "./useCapitalPick";
import { useConnDown } from "@app/screens/shared/ConnectionBanner";
import { MatchConnectionOverlay } from "./MatchConnectionOverlay";
import { TESTIDS } from "./testids";

// 开发服经 Bun 热更新。生产包在首次加载对局模块时挂接独立样式，预热和直接进局都等它就绪。
if (import.meta.env.DEV) await import("./match-styles");
if (import.meta.env.PROD) {
  const sheet = document.createElement("link");
  sheet.rel = "stylesheet";
  sheet.href = "/match.css";
  await new Promise<void>((resolve, reject) => {
    sheet.onload = () => resolve();
    sheet.onerror = () => reject(new Error("对局样式加载失败"));
    document.head.append(sheet);
  });
}

type GameEntryProps = {
  preparing?: boolean;
  onFirstPaint?: (error?: string) => void;
  /** #2576 仅用于内部对照。正式入口使用三页，最终移除播报时一并删除。 */
  withBroadcast?: boolean;
};

export function GameScreen({
  preparing,
  onFirstPaint,
  withBroadcast = false,
}: GameEntryProps = {}) {
  const seatView = useGameStore((s) => s.seatView);
  const controller = getController();
  // 静态上下文由 registry 提供,门卫确认快照与地图均已就位。
  const context = getControllerContext();
  if (!seatView || seatView.seat < 0 || !context || !controller) {
    // 数据缺失时显式展示返回入口;GameScreenLive 就位后才挂载,两分支不共享 hooks。
    const back = useGameStore.getState().setScreen;
    return (
      <div className="flex h-full w-full items-center justify-center bg-bg p-6">
        <div className="rounded-lg border-2 border-gold/60 bg-panel px-10 py-8 text-center shadow">
          <div className="font-title text-3xl text-paper tracking-widest">尚未开局</div>
          <div className="mt-2 font-deco text-sm text-paper-dim">对局数据不存在或已丢失</div>
          <Button
            type="button"
            data-testid={TESTIDS.notStartedBack}
            onClick={() => back("setup")}
            className="ink-btn mt-6 rounded-[5px] px-8 py-3 font-brush text-xl tracking-[0.3em] "
          >
            回到首页
          </Button>
        </div>
      </div>
    );
  }
  return (
    <GameScreenLive
      key={JSON.stringify([seatView.snapshot.gameId, seatView.seat, withBroadcast])}
      withBroadcast={withBroadcast}
      seatView={seatView}
      map={context}
      controller={controller}
      preparing={preparing}
      onFirstPaint={onFirstPaint}
    />
  );
}

/** 已开局主体;快照与静态地图由 GameScreen 门卫注入,所有对局 hooks 在此挂载。 */
function GameScreenLive({
  seatView,
  map,
  controller,
  preparing,
  onFirstPaint,
  withBroadcast,
}: GameEntryProps & {
  seatView: SeatView;
  map: SeatBoardMap;
  controller: GameController;
}) {
  const { snapshot, interactive, seat: selfSeat, autopilotOn, decisionPoint } = seatView;
  useGameCommitWait(snapshot.gameId);
  useLayoutEffect(() => {
    // 在 WebView 交回触屏前提交位置、应答时限和按钮，避免沿用切走前的一帧。
    const resumeBoard = () => flushSync(() => controller.resumeBoard());
    document.addEventListener("visibilitychange", resumeBoard);
    return () => document.removeEventListener("visibilitychange", resumeBoard);
  }, [controller]);
  // 只订阅是否联机，座位广播和事件批序号不触发整屏重绘。
  const online = useNetStore((s) => s.roomId !== "");
  // 连接状态与座位权限同时驱动诊断和状态提示。
  const connDown = useConnDown();
  const { board } = map;
  const groups = useStore(controller.publicActions);
  const seats = useMatchSeats(seatView, map, groups);
  const { capitalBoard, seatBoard, tokenBoard, selfPlayer, hand, warlords } = seats;
  const liveWindow = snapshot.pendingReaction?.view;
  const duel = useDuelOverlay();
  const { victoryPrelude, duelPrelude, winnerPending, gameOver } = useVictoryPrelude(snapshot);
  const winner = snapshot.isOver && !winnerPending ? snapshot.winner : null;
  const racing = (snapshot.phase === "Playing" || winnerPending) && capitalBoard.capitals === null;
  const standings = useMemo(
    () => (racing ? cashStandings(warlords, snapshot.targetNetWorth) : null),
    [racing, warlords, snapshot.targetNetWorth],
  );
  // 终局已交付，查看统计和再战都在本机完成，无需等待房间重新连通。
  const connectionBlocked = connDown && !gameOver;
  const act = useCallback<SeatAction>(
    (intent) => controller.dispatchIntent(intent, decisionPoint),
    [controller, decisionPoint],
  );
  const jinnang = useJinnangPlay(seatView, map, seats.decisionBoard, tokenBoard, act);
  const { answer, rackInspection, inspectRack, closeRackInspection } = useRackInspection(
    seatView,
    hand,
    jinnang?.hand,
    act,
  );
  const receipt = decisionPoint === null ? null : controller.decisionReceiptAt(decisionPoint);
  const pending = receipt !== null;
  const panelContent = useRef<HTMLDivElement>(null);
  const gameDialogOpen = useGameDialogOpen();
  const [roundInHeading, setRoundInHeading] = useState(false);
  const response = useReactionResponse(controller, seatView, seats, answer, panelContent, {
    connDown,
    preparing,
    receipt,
    gameDialogOpen,
    roundInHeading,
    suspendReading,
  });
  const { responding, waitForReaction } = response;
  const decisions = useSeatDecisions(seatView, board, seats, response);
  const { priority, scrollDecision, roundSkill, ownerTrade, landing } = decisions;
  const dialogPeek = useGameDialogPeek({
    enabled: !gameOver || responding,
    priority,
    responding: waitForReaction,
    accessory: response.entry !== null,
    panelRef: panelContent,
  });
  const { peeking, minimized } = dialogPeek;
  const parkedDecision = priority !== null && peeking;
  const panelReady = !preparing && !waitForReaction;
  const decisionReady = panelReady && dialogPeek.priorityReady;
  const showOwnerTrade = decisionReady && !peeking && ownerTrade !== null;
  const landDecision = decisionReady ? decisions.land : null;
  const showLand = landDecision !== null && !parkedDecision;
  const draftReady = decisionReady && roundSkill !== null;
  const showRoundSkill = draftReady && !parkedDecision;
  const decisionTitle = showOwnerTrade
    ? "珍宝交易"
    : showRoundSkill
      ? "选择技能"
      : showLand
        ? landingTitle(landDecision.decision.landing.kind)
        : null;
  const showPanelDecision = decisionTitle !== null;
  const decisionHeading = useDecisionHeading(
    dialogPeek.gameLayout,
    showPanelDecision && !connectionBlocked && !gameDialogOpen ? priority : null,
    dialogPeek.readingSuspended || connectionBlocked || response.entry !== null,
  );
  const panelOccupied = waitForReaction || showPanelDecision;
  const inspection = useMatchInspection(controller, seatView, seats, dialogPeek.resumeMenu, {
    connDown,
    peeking,
    responding,
    winnerPending,
    winner,
    standings,
  });
  const { openWarlords, closeWarlordsInspection, logFailure } = inspection;
  const capital = useCapitalPick({
    seatView,
    capitals: capitalBoard.capitals,
    readOnly: peeking,
    keepInspection: minimized,
    act,
    preparing,
    interrupted: connDown || gameDialogOpen,
  });
  const {
    opening,
    offeredCapitals,
    selectableTiles,
    selectedCapitalTile,
    closeInspection,
    quickLook,
  } = capital;
  const resourcePanelsHidden = panelOccupied || quickLook !== null;
  const pages = useResourcePages(seatView, jinnang, panelContent);
  const { resourceTab, draftTab, broadcastReader } = pages;
  const broadcastVisible =
    resourceTab === "broadcast" &&
    !resourcePanelsHidden &&
    opening === null &&
    !preparing &&
    !gameOver;
  const broadcastActive = broadcastVisible && !gameDialogOpen && !connDown;
  const { quickTitle, inspectTile } = useCityInspection(
    controller,
    snapshot.phase,
    tokenBoard,
    capital,
    panelContent,
    broadcastVisible ? pages.rememberBroadcast : null,
    peeking,
  );
  function suspendReading(origin?: Element | null) {
    if (broadcastVisible) pages.rememberBroadcast();
    dialogPeek.suspendReading(origin);
  }
  const closeQuickLook = () => {
    if (quickLook === null) return;
    quickLook.onClose();
    if (peeking) dialogPeek.restore();
  };
  const quickLookVisible = quickLook !== null && !panelOccupied;
  useDialogStackSlot(quickLookVisible, false, closeQuickLook);
  useLayoutEffect(() => {
    if (!minimized) {
      closeInspection();
      closeWarlordsInspection();
    }
  }, [minimized, closeInspection, closeWarlordsInspection]);

  const roles = useSeatRoles(seatView, seats, decisions, groups, opening);
  const { visibleRound, visibleTurn, marchOrder, actingSeat, actor } = roles;
  const fireRisks = useMemo(
    () => burningRisks(tokenBoard.cities, snapshot, seats.playback, visibleRound, visibleTurn),
    [tokenBoard.cities, snapshot, seats.playback, visibleRound, visibleTurn],
  );
  const pickTarget = useCallback((id: number) => act({ type: "toggleTarget", id }), [act]);
  const { dragging, touch } = useMatchDrag();
  const focus = useSeatFocus(seatView, seats, roles, {
    capital,
    dialogPeek,
    response,
    pages,
    connDown,
    gameDialogOpen,
    showDecision: showPanelDecision || (scrollDecision !== null && !peeking),
    dragging,
    pickTarget,
  });
  const { targets, seatTargets, headingSeat, headingPlayer } = focus;
  const cityTargeting = targets?.domain === "city";
  const pickingCity = cityTargeting && !peeking;
  const { pickCity, cityIssue, rangeRejection } = useCityRange(
    board,
    seatView,
    pickingCity &&
      interactive &&
      !connDown &&
      !gameDialogOpen &&
      !resourcePanelsHidden &&
      !preparing,
    pickTarget,
  );
  // 已提交选目标，等权威候选到达再接受新的城格手势，期间不切入快查。
  const awaitingTargets = pending && seatView.jinnang?.confirmAction === "selectTargets";
  // 城格按抬要核对同一回调。选择与查阅任一入口换代都撤掉旧手势。
  const handleTileClick = pickingCity ? pickCity : inspectTile;
  const citySelection = pickingCity
    ? {
        cityTargetTiles: new Set(targets.available.map((option) => option.id)),
        cityPickedTileIndex: targets.selected[0] ?? null,
        rangeRejection,
      }
    : {
        cityTargetTiles: selectableTiles,
        cityPickedTileIndex: showLand
          ? landDecision.decision.landing.tileIndex
          : selectedCapitalTile,
      };

  // 设置、断线遮罩与系统返回共用离局确认。
  const [confirmHome, setConfirmHome] = useState(false);
  const requestLeave = useCallback(() => setConfirmHome(true), []);
  const reconnect = () => {
    if (!(controller instanceof OnlineController)) throw new Error("恢复横幅缺少联机控制器");
    controller.reconnect();
  };

  const turnAction = peeking || resourcePanelsHidden || opening !== null ? null : pages.action;
  const awayFromDraft = turnAction?.primaryAction != null && resourceTab !== draftTab;
  const jinnangAction = awayFromDraft ? null : turnAction;
  const decisionScrollInteractive = interactive && !connDown && !peeking && !responding;
  const onDecisionVisibilityChange = useMatchDiagnostics(controller, snapshot.gameId, {
    preparing: preparing === true,
    candidates: offeredCapitals !== null && offeredCapitals.length > 0 && !quickLookVisible,
    selected: selectedCapitalTile !== null,
    blocked: connDown || autopilotOn || pending || gameDialogOpen,
    peeking,
    capital: diagnosticControl(
      !preparing && !peeking && selectableTiles !== undefined,
      !connDown && !autopilotOn && !pending,
    ),
    jinnang: diagnosticControl(
      !preparing && jinnangAction !== null,
      jinnangAction?.primaryAction === null ? jinnangAction.canPass : interactive,
    ),
    reaction: diagnosticControl(response.reactionVisible, !response.reactionLocked),
    target: preparing || peeking || targets === null ? null : targets.domain,
  });

  const restoreLocked = parkedDecision && !interactive;

  const publicCards = useMatchPresentation(controller, seatView, seats, {
    gameDialogOpen,
    duelPrelude,
    inspectingLanding: parkedDecision && decisions.land !== null,
    cityTargeting,
    skillSwapPoint: scrollDecision?.kind === "skillSwap" ? scrollDecision.decisionPoint : null,
  });
  const { marching, exploration } = publicCards;
  const cardDialogMotion =
    response.reactionVisible || waitForReaction || scrollDecision?.kind === "bankruptcy"
      ? null
      : publicCards.cardDialogMotion;
  const activeScroll = cardDialogMotion === "skillSwap" ? null : scrollDecision;
  const step =
    decisionReady && activeScroll !== null && !peeking
      ? null
      : nextStep(seatView, roles, {
          receipt,
          parked: parkedDecision,
          handReady: pages.handReady,
          skillReady: jinnang?.skillReady === true,
        });
  const strikeFrame = seats.playback.frame;
  const showResources = opening === null && !gameOver;
  // 终局前奏仍可查资源，活动在进入决胜时就让位。间隔期的成绩和奖励只供结算。
  const { trend } = snapshot;
  const showTrend =
    snapshot.phase === "Playing" &&
    trend !== null &&
    !(liveWindow?.kind === "pindian" && liveWindow.preview.kind === "victory") &&
    (showRoundSkill ||
      (showResources &&
        !resourcePanelsHidden &&
        (!peeking || (parkedDecision && snapshot.trendContest?.phase === "active"))));
  const trendView = showTrend
    ? {
        seat: selfSeat,
        trend,
        // 进行中的竞赛和休养资格与左翼同时倒旗，锁榜结果仍取权威记录。
        players: seats.visiblePlayers,
        round: snapshot.round,
        jinnang: seatView.jinnang,
        standings: contestStandings(snapshot, seats),
        expansion: expansionReceipt(groups, seatView, seats),
        draws: trendDraws(
          groups,
          {
            trend,
            players: seats.visiblePlayers,
            round: snapshot.round,
            turnNumber: snapshot.turnNumber,
          },
          seats.progress?.seq,
          seats.playback,
        ),
      }
    : null;
  const handEntry = useHandDraws(selfSeat, panelContent, showResources);
  const showHandRack = showResources && resourceTab === "jinnang";
  const handSuspended = resourcePanelsHidden || peeking || gameDialogOpen || connDown;
  // 取消目标后的手牌还焦排在演出对齐之后。
  const { rack, cancelJinnang } = useJinnangRack(
    controller,
    seatView,
    hand,
    jinnang,
    showHandRack && !handSuspended,
  );
  const previewing = useStore(rack.preview, (s) => s.card !== null);
  const drafting = previewing || turnAction?.primaryAction != null;
  const { emphasis, guiding } = useMatchFocus(
    seats,
    roles,
    publicCards.publicFrame,
    decisions.trade,
    {
      selfSeat,
      responding: response.reactionVisible || waitForReaction,
      window: liveWindow !== undefined,
      deciding: !peeking && (priority !== null || opening?.decision != null),
      reading: peeking || dragging || minimized || quickLook !== null,
      drafting,
    },
  );
  const announcedTargets = guiding ? publicCards.announcedTargets : null;
  const freeToWatch =
    (emphasis === null || emphasis.kind === "trade") &&
    roles.turnSeat !== null &&
    !pending &&
    !gameDialogOpen &&
    focus.visibleLocatedSeat === undefined;
  const { trade } = decisions;
  const { pendingDebt } = snapshot;
  const risk = useMemo(() => {
    if (!freeToWatch) return null;
    if (trade?.settlingTrade)
      return tradeDebtRisk(trade.landing.tileIndex, trade.visitor, pendingDebt!.amount);
    if (trade || pendingDebt) return null;
    return primaryCityRisk(tokenBoard.cities, standings, fireRisks);
  }, [freeToWatch, trade, pendingDebt, tokenBoard.cities, standings, fireRisks]);
  useScreenBack(() => {
    if (preparing || gameOver || pending) return;
    const reader = broadcastActive ? broadcastReader.current : null;
    if (response.reactionVisible) {
      response.openReaction();
    } else if (peeking) {
      if (!restoreLocked) dialogPeek.restore();
    } else if (reader !== null && reader.expandedAction !== null) {
      reader.changeExpandedAction(reader.expandedAction, false);
    } else if (opening?.decision?.view.selectedOption != null) {
      opening.decision.onCancel();
    } else if (awayFromDraft) {
      pages.changeResourceTab(draftTab);
    } else if (jinnang?.action.canCancel) {
      cancelJinnang();
    } else if (focus.locatedSeat !== undefined) {
      focus.cancelLocation();
    } else {
      requestLeave();
    }
  });

  const panelActions = (() => {
    if (waitForReaction) return response.actions;
    if (quickLook !== null) {
      const backLabel = {
        broadcast: "返回播报",
        jinnang: "返回锦囊",
        treasures: "返回珍宝",
        skills: "返回技能",
      }[resourceTab];
      return (
        <CityQuickLookBack onBack={closeQuickLook}>
          {peeking
            ? parkedDecision
              ? "返回抉择"
              : "返回弹窗"
            : opening !== null
              ? "返回选择都城"
              : backLabel}
        </CityQuickLookBack>
      );
    }
    if (jinnangAction === null || resourceTab !== "jinnang") return null;
    return (
      <HandReading
        cityIssue={cityIssue}
        damageBonus={jinnangAction.damageBonus}
        preview={rack.preview}
        readCard={jinnangAction.readCard}
      />
    );
  })();

  const playActions = awayFromDraft ? (
    <ReturnToDraft tab={draftTab} onReturn={() => pages.changeResourceTab(draftTab)} />
  ) : (
    jinnangAction !== null && (
      <ActionBar
        key={decisionPoint}
        preview={rack.preview}
        {...jinnangAction}
        onCancel={cancelJinnang}
      />
    )
  );

  const recap = useCityDamageRecap(
    seatView,
    board,
    groups,
    visibleTurn,
    seats.playback,
    seats.progress,
  );

  // 查图时锦囊手牌架不可操作，改读题头这一席的公开资产。点城快查继续沿用原查阅位置。
  const peekPlayer =
    peeking && resourceTab === "jinnang" && quickLook === null && opening === null
      ? warlords[headingSeat]
      : null;
  const headingLocation =
    opening !== null ||
    quickLookVisible ||
    showPanelDecision ||
    marching.has(headingPlayer.id) ||
    headingPlayer.isBankrupt
      ? null
      : seatBoard.cities[headingPlayer.position].tile.name;

  const game = (broadcastReading: BroadcastReading | null) => (
    <>
      <BackgroundMusic
        scene="match"
        active={!preparing && !connDown && (opening !== null || snapshot.phase === "Playing")}
      />
      {/* 窗口已经接管操作。露出沙盘的这一拍内，连点不能落到下方的新手牌。 */}
      <div
        ref={dialogPeek.gameLayout}
        className="game-layout"
        {...touch}
        data-match-focus={emphasis?.kind}
        data-guiding={guiding || undefined}
        data-card-draft={turnAction?.primaryAction != null || undefined}
        inert={connectionBlocked || cardDialogMotion !== null}
      >
        <SeatRail
          ref={focus.rail}
          emphasis={emphasis}
          round={roundInHeading ? null : visibleRound}
          onRoundInHeadingChange={setRoundInHeading}
          warlords={warlords}
          rows={roles.rows}
          standings={standings}
          winner={winner}
          locatedSeat={focus.locatedSeat}
          onLocateSeat={focus.locateSeat}
          onInspectSeat={responding ? undefined : openWarlords}
          pressScope={JSON.stringify([
            gameDialogOpen || connectionBlocked || cardDialogMotion !== null,
            responding,
            peeking,
            seatTargets && decisionPoint,
            seatTargets && !interactive,
          ])}
          targets={seatTargets}
          announcedSeats={
            announcedTargets?.kind === "seat"
              ? announcedTargets.ids
              : announcedTargets?.fireWall?.ownerSeats
          }
        />
        <section id="board-wrap" className="board-area" aria-label="沙盘">
          <BoardView
            gameId={snapshot.gameId}
            inert={waitForReaction}
            mapId={controller.mapId}
            board={board}
            seatBoard={tokenBoard}
            income={settledCityIncome(seats.cashGroups, seats.playback.income)}
            fireRisks={fireRisks}
            risk={risk}
            onFirstPaint={onFirstPaint}
            viewSeat={selfPlayer.id}
            onTileClick={
              !awaitingTargets && (!panelOccupied || pickingCity) ? handleTileClick : undefined
            }
            {...citySelection}
            cityReadoutTiles={jinnangAction?.cityReadoutTiles}
            ramApproaches={jinnangAction?.ramApproaches}
            cityAttacks={jinnangAction?.cityAttacks}
            cityChangePreview={jinnangAction?.cityChangePreview}
            fireWallPreview={jinnangAction?.fireWallPreview}
            announcedCities={announcedTargets?.kind === "city" ? announcedTargets : undefined}
            fireWallResult={
              !cityTargeting &&
              !focus.seatTargeting &&
              guiding &&
              liveWindow === undefined &&
              strikeFrame?.strike.fireSource
                ? strikeFrame
                : undefined
            }
            inspectionTile={publicCards.announcedInspectionTile}
            quickLookTile={quickLookVisible ? quickLook.tileIndex : undefined}
            locatedSeat={focus.visibleLocatedSeat}
            onLocateSeat={focus.locatePawn}
            onInspectSeat={openWarlords}
            candidateTiles={offeredCapitals ?? undefined}
            previewPawns={jinnangAction?.previewPawns}
            pawnTargets={focus.pawnTargets}
            activeTileIndex={
              liveWindow?.kind === "march" || actor === null || marching.has(actor.id)
                ? null
                : actor.position
            }
            activePlayerId={actor?.id}
            isSetupPhase={opening !== null || capitalBoard.receipt !== null}
            skipTokenIds={marching}
          />
          <MatchAnnouncements
            active={
              showResources &&
              !preparing &&
              !panelOccupied &&
              !peeking &&
              !gameDialogOpen &&
              !connDown
            }
            inspecting={quickLook !== null}
            visit={decisions.trade}
            board={seatBoard}
            settlements={seats.cashGroups}
            seatView={seatView}
            roles={roles}
            interrupted={connDown || liveWindow !== undefined || pending || drafting}
            next={waitForReaction || step === null ? null : step.announcement}
          />
          {opening === null && (
            <NoticeBanner
              groups={groups}
              snapshot={snapshot}
              table={publicCards.publicTable}
              frame={publicCards.publicFrame}
              board={board}
            />
          )}
          {response.hint}
        </section>
        {liveWindow?.kind === "pindian" && liveWindow.preview.kind !== "treasure" ? (
          <LiveDuel
            groups={groups}
            board={seatBoard}
            rolls={liveWindow.preview.rolls}
            turn={snapshot.turnNumber}
            contest={liveWindow.preview.kind === "contest" ? liveWindow.preview.name : null}
          />
        ) : (
          duel !== null && (
            <LiveDuel
              groups={groups}
              board={seatBoard}
              overlay={duel.overlay}
              turn={duel.turn}
              contest={duel.contest}
            />
          )
        )}
        <MatchPanel
          trendView={trendView}
          handVisible={showHandRack && !resourcePanelsHidden && (!peeking || showTrend)}
          heading={
            <MatchHeading
              round={roundInHeading ? visibleRound : null}
              turnLabel={roles.turnLabel}
              player={headingPlayer}
              decisionPlayer={focus.headingDecision}
              location={headingLocation}
              responding={responding}
              onReturnToLatest={broadcastReading?.returnToLatest}
              warUnread={inspection.warUnread}
              onOpenSettings={inspection.openSettings}
              settingsDisabled={peeking || responding}
              overviewOpen={inspection.overviewOpen}
              onOpenOverview={inspection.openOverview}
              onCancelLocation={
                focus.visibleLocatedSeat === undefined ? undefined : focus.cancelLocation
              }
              reactionEntry={response.entry}
            >
              {quickLookVisible ? (
                <h2>城池快查</h2>
              ) : opening !== null ? (
                <>
                  <h2 aria-live="polite" data-submitting={pending || undefined}>
                    {receipt !== null ? (
                      <SubmissionStatus receipt={receipt} />
                    ) : opening.drawing ? (
                      "抽签"
                    ) : opening.founding && !opening.decision ? (
                      "建都"
                    ) : (
                      "选择都城"
                    )}
                  </h2>
                  <span className="capital-pick-progress" role="status">
                    {selectedCapitalTile !== null ? (
                      Theme.cityTierNames[seatBoard.cities[selectedCapitalTile].property.tier]
                    ) : (
                      <span className={headingSeat === opening.activeSeat ? "sr-only" : undefined}>
                        {seatBoard.seats[opening.activeSeat].guohao}
                      </span>
                    )}{" "}
                    {opening.draftIndex + 1}/{opening.draftOrder.length}
                  </span>
                </>
              ) : decisionTitle !== null ? (
                <>
                  <div className="match-decision-copy">
                    <h2
                      ref={decisionHeading}
                      tabIndex={-1}
                      aria-live="polite"
                      aria-description={
                        showOwnerTrade
                          ? `访客${seatBoard.seats[ownerTrade.view.decision.visitorSeat].guohao}到达${seatBoard.cities[ownerTrade.view.decision.tileIndex].tile.name}`
                          : showLand
                            ? seatBoard.cities[landDecision.decision.landing.tileIndex].tile.name
                            : undefined
                      }
                      data-submitting={pending || undefined}
                    >
                      {receipt !== null ? <SubmissionStatus receipt={receipt} /> : decisionTitle}
                    </h2>
                    {showRoundSkill && !pending && (
                      <span className="sr-only" role="status">
                        从 {roundSkill.view.candidates.length} 项技能中选择 1 项
                      </span>
                    )}
                    {showLand && !pending && landing !== null && (
                      <LandingProgress landing={landing} />
                    )}
                  </div>
                  <Button
                    type="button"
                    ref={dialogPeek.decisionMinimize}
                    className="dialog-control match-minimize"
                    aria-label={`最小化${decisionTitle}`}
                    data-testid={TESTIDS.modalMinimize}
                    onClick={dialogPeek.minimizeDecision}
                  >
                    <DialogControlIcon name="minus" />
                  </Button>
                </>
              ) : (turnAction === null || pending) && !waitForReaction ? (
                <DecisionProgress step={broadcastReading !== null && roles.rolling ? null : step} />
              ) : (
                playActions
              )}
            </MatchHeading>
          }
          context={
            <>
              {showLand && landing !== null && <LandingProgress landing={landing} breakdown />}
              {showResources && !resourcePanelsHidden && !peeking && broadcastReading === null && (
                <ResourceMarch snapshot={snapshot} board={board} order={marchOrder} />
              )}
              {broadcastReading !== null ? (
                <BroadcastHeader
                  seatView={seatView}
                  board={board}
                  seats={seats}
                  groups={groups}
                  presentation={publicCards}
                  roles={roles}
                  peeking={peeking}
                  hasDraft={Boolean(turnAction?.primaryAction)}
                  victoryPrelude={victoryPrelude !== null}
                  waitingTrade={panelReady ? decisions.waitingTrade(peeking) : null}
                />
              ) : peekPlayer !== null ? (
                <div className="match-panel-broadcast-status" role="status" aria-label="查图摘要">
                  <BroadcastStatus
                    seat={peekPlayer}
                    title={formatMoney(peekPlayer.cash)}
                    secondary={`城池 ${peekPlayer.properties.length} 座 · 锦囊 ${peekPlayer.jinnangHandCount} 张`}
                  />
                </div>
              ) : null}
            </>
          }
          contentRef={panelContent}
          resourceTab={resourceTab}
          onResourceTabChange={pages.changeResourceTab}
          onBroadcastScroll={broadcastReading?.rememberScroll}
          actions={
            !showPanelDecision && (opening === null || quickLook !== null) ? panelActions : null
          }
          restore={
            peeking && quickLook === null ? (
              <RestoreGameDialog
                decision={parkedDecision}
                locked={restoreLocked}
                buttonRef={dialogPeek.restoreButton}
                onRestore={dialogPeek.restore}
              />
            ) : null
          }
          resources={
            showResources && (
              <div hidden={resourcePanelsHidden || peeking}>
                <PileButtons
                  withBroadcast={withBroadcast}
                  handEntry={handEntry}
                  inert={peeking || quickLook !== null}
                  player={warlords[selfSeat]}
                  handReady={pages.handReady}
                  skillReady={jinnang?.skillReady === true}
                />
              </div>
            )
          }
        >
          {broadcastReading !== null && (
            <Tabs.Panel value="broadcast">
              <RecentBroadcastPanel
                groups={groups}
                gameId={snapshot.gameId}
                progress={seats.progress}
                strike={seats.playback}
                currentRound={visibleRound}
                currentTurn={visibleTurn}
                seatBoard={seatBoard}
                expandedAction={broadcastReading.expandedAction}
                onExpandedActionChange={(id, open, { march, payments, exploration: inspected }) => {
                  broadcastReading.changeExpandedAction(id, open);
                  if (!open) return;
                  // 查某次探宝只收束该笔。后续得宝仍要逐张亮出，旧播报不占用公开位。
                  if (inspected && exploration?.outcome === inspected.outcome)
                    useFxStore.getState().alignTreasureExploration("event");
                  if (march) controller.alignMarch(march.seat, march.turn);
                  if (payments.length) controller.alignStrikes({ payments });
                }}
                onLayout={broadcastReading.restore}
                history={
                  logFailure === null
                    ? broadcastReading.history
                    : {
                        ...broadcastReading.history,
                        failure: logFailure.message,
                        waiting: false,
                        hasMore: true,
                        loadEarlier: logFailure.retry,
                      }
                }
              />
            </Tabs.Panel>
          )}
          {ownerTrade !== null && (
            <TreasureTradePanel
              key={ownerTrade.point}
              point={ownerTrade.point}
              city={seatBoard.cities[ownerTrade.view.decision.tileIndex]}
              visitor={seatBoard.seats[ownerTrade.view.decision.visitorSeat]}
              view={ownerTrade.view}
              open={showOwnerTrade}
              interactive={interactive}
              onIntent={act}
              onDecisionVisibilityChange={onDecisionVisibilityChange}
            />
          )}
          {opening !== null && !preparing && (
            <CapitalPickPanel
              opening={opening}
              candidates={offeredCapitals!}
              onCandidate={handleTileClick}
              hidden={quickLook !== null}
              seatBoard={seatBoard}
              onDecisionVisibilityChange={onDecisionVisibilityChange}
            />
          )}
          {landDecision !== null && (
            <LandDecisionPanel
              key={landDecision.point}
              {...landDecision}
              seatBoard={seatBoard}
              actor={selfSeat}
              interactive={decisionScrollInteractive}
              onInspect={() => controller.alignForInput()}
              onChoose={(command) => act({ type: "chooseLand", command })}
              onDecisionVisibilityChange={onDecisionVisibilityChange}
            />
          )}
          {draftReady && (
            <DialogPeekDecision.Provider key={roundSkill.point} value={roundSkill.point}>
              <RoundSkillDraftPanel
                view={roundSkill.view}
                round={snapshot.round}
                heldSkills={selfPlayer.heldSkills}
                interactive={decisionScrollInteractive}
                pending={pending}
                onIntent={act}
                onDecisionVisibilityChange={onDecisionVisibilityChange}
              />
            </DialogPeekDecision.Provider>
          )}
          {quickLook !== null && (
            <div hidden={panelOccupied}>
              <CityQuickLook
                titleRef={quickTitle}
                city={tokenBoard.cities[quickLook.tileIndex]}
                seats={tokenBoard.seats}
                round={snapshot.round}
              />
            </div>
          )}
          <div hidden={resourcePanelsHidden}>
            {showResources && (
              <Tabs.Panel value="treasures" keepMounted>
                <TreasurePanel
                  treasures={warlords[selfSeat].treasures}
                  hidden={resourcePanelsHidden || resourceTab !== "treasures"}
                  inert={peeking}
                />
              </Tabs.Panel>
            )}
            {showResources && (
              <Tabs.Panel value="skills" keepMounted>
                <SkillResourcePanel
                  heldSkills={selfPlayer.heldSkills}
                  round={snapshot.round}
                  nextDraftRound={snapshot.nextSkillDraftRound}
                  play={pages.skillPlay}
                  hidden={
                    resourceTab !== "skills" ||
                    resourcePanelsHidden ||
                    jinnangAction?.skillCard !== undefined
                  }
                  inert={peeking || connDown}
                />
                {jinnangAction?.skillCard !== undefined && (
                  <SkillReading
                    {...heldSkillCardState(
                      heldSkillOf(selfPlayer, jinnangAction.skillCard.skillId),
                      snapshot.round,
                    )}
                    selected
                  >
                    <ActionReading detail={cityIssue} scope={jinnangAction.scope} />
                  </SkillReading>
                )}
              </Tabs.Panel>
            )}
            <Tabs.Panel value="jinnang">
              {showHandRack && (
                <HandZone inert={peeking}>
                  <HandRack
                    {...rack}
                    suspended={handSuspended}
                    key={`${selfSeat}:${selfPlayer.id}`}
                    hand={hand}
                    detailKey={rackInspection?.key ?? null}
                    skillSwapUnavailable={snapshot.skillSwapUnavailable}
                    onInspect={inspectRack}
                    playWindow={jinnang?.hand}
                  />
                </HandZone>
              )}
            </Tabs.Panel>
          </div>
          {response.panel}
        </MatchPanel>
        <div id="scroll-layer" className="pointer-events-none absolute inset-0">
          {decisionReady && (
            <DecisionScrollLayer
              seatView={seatView}
              turnGroup={groups.find(
                ({ kind, turn }) => kind === "turn" && turn === snapshot.turnNumber,
              )}
              scrollDecision={activeScroll}
              receipt={receipt}
              seatBoard={seatBoard}
              players={seats.players}
              interactive={decisionScrollInteractive}
              act={act}
              onDecisionVisibilityChange={
                opening === null && ownerTrade === null && landDecision === null && !draftReady
                  ? onDecisionVisibilityChange
                  : undefined
              }
            />
          )}
        </div>
        {!gameOver && inspection.overview(actingSeat)}
        {inspection.peekOverview(actingSeat)}
        {!gameOver && rackInspection !== null && (
          <JinnangDetailSheet
            cardId={rackInspection.cardId}
            unavailableReason={rackInspection.unavailableReason}
            onClose={closeRackInspection}
          />
        )}
        {response.detail}
        {!gameOver && inspection.menu(actingSeat, opening !== null, requestLeave)}
        <PeekModal
          selfSeat={selfSeat}
          revealing={cardDialogMotion === "peek"}
          interrupted={!!preparing || gameOver || connectionBlocked || response.reactionVisible}
        />
      </div>
      {connectionBlocked && !confirmHome && (
        <MatchConnectionOverlay onReconnect={reconnect} onExit={requestLeave} />
      )}
    </>
  );
  return (
    <>
      <DialogPeekContext.Provider value={dialogPeek.context}>
        <CityInspectionContext.Provider
          value={{
            groups,
            // 轮首选技没有行动席，仍可核对刚结束的实际回合。
            turn: visibleTurn === null ? snapshot.turnNumber : visibleTurn,
            playback: seats.playback,
            progress: seats.progress,
            pendingTrade:
              decisions.trade &&
              pendingTrade(snapshot, decisions.trade.landing.tileIndex, groups, seats.playback),
            log: snapshot.log,
            logFailure,
          }}
        >
          <CityDamageRecap.Provider value={recap}>
            {withBroadcast ? (
              <BroadcastReader
                ref={broadcastReader}
                viewport={panelContent}
                active={broadcastActive}
                snapshot={snapshot}
                board={board}
              >
                {(reading) => game(broadcastVisible ? reading : null)}
              </BroadcastReader>
            ) : (
              game(null)
            )}
          </CityDamageRecap.Provider>
        </CityInspectionContext.Provider>
      </DialogPeekContext.Provider>
      {confirmHome && !gameOver && (
        <ConfirmDialog
          title="离开对局？"
          confirmLabel="确认离开"
          cancelLabel="继续对局"
          onConfirm={returnHome}
          onCancel={() => setConfirmHome(false)}
        >
          {online ? "将退出房间。" : "本局进度将丢弃。"}
        </ConfirmDialog>
      )}
    </>
  );
}
