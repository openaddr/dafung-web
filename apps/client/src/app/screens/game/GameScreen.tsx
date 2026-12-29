// 左翼座次、中央沙盘、右翼操作共享同一局的座位视图。
// 地图与席位的点击统一交给玩家意图，弹层沿用局内返回栈。
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@base-ui/react/button";
import { Tabs } from "@base-ui/react/tabs";
import { DialogControlIcon } from "@app/components/ui/dialog-controls";
import { BoardView } from "@app/components/board/BoardView";
import { heldSkillCardState } from "@app/components/card/held-skill-card-state";
import { useGameStore, type SeatAction, type SeatView } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { getController, getControllerContext } from "@app/controllers/registry";
import type { GameController } from "@app/controllers/controller";
import { returnHome } from "@app/screens/shared/return-home";
import { OnlineController } from "@app/controllers/online";
import type { SeatBoardMap } from "@dafung/core/protocol/seat-queries";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { heldSkillOf } from "@dafung/core/engine/held-skills";
import { formatMoney } from "@dafung/core/engine/money";
import { Theme } from "@dafung/core/engine/theme";
import { useVictoryPrelude, useMatchPresentation } from "./match-presentation";
import { LiveDuel } from "./DuelReceipts";
import { useDuelOverlay } from "@app/fx/DuelSignsOverlay";
import { CityInspectionContext, useCityInspection } from "./city-inspection";
import { CityDamageRecap, useCityDamageRecap } from "@app/fx/city-damage-recap";
import { useFxStore } from "@app/fx/fxStore";
import { trendDraws } from "@app/fx/hand-draw";
import { contestSettling, contestStandings } from "@app/fx/contest-standings";
import { useMatchInspection } from "./match-inspection";
import { expansionReceipt, useMatchSeats } from "./match-seats";
import type { ArrivalContext } from "@app/fx/presentation";
import { diagnosticControl, useMatchDiagnostics } from "./match-diagnostics";
import { HandRack, JinnangDetailSheet } from "./HandRack";
import { useJinnangRack } from "./jinnang-rack";
import { useHandDraws } from "./use-hand-draws";
import { useResourcePages } from "./resource-pages";
import { useRackInspection } from "./hand-rack-inspection";
import { useReactionResponse } from "./reaction-response";
import { HandZone } from "./HandZone";
import { SkillReading, SkillResourcePanel } from "./SkillResourcePanel";
import { TreasurePanel } from "./TreasurePanel";
import { MatchHeading } from "./MatchHeading";
import { MatchPanel } from "./MatchPanel";
import { LandingProgress, ResourceMarch } from "./MarchPanel";
import { SeatRail } from "./SeatRail";
import { cashStandings } from "./cash-standings";
import { seatTargetViews } from "./seat-targets";
import { CityQuickLook, CityQuickLookBack } from "./CityQuickLook";
import { PileButtons } from "./PileButtons";
import { BackgroundMusic } from "@app/fx/BackgroundMusic";
import { ActionBar, ActionReading, HandReading, ReturnToDraft } from "./ActionBar";
import { CapitalPickPanel } from "./CapitalPickPanel";
import { BroadcastStatus } from "./BroadcastLine";
import { useBroadcastStatus } from "./broadcast-status";
import { RecentBroadcastPanel } from "./RecentBroadcastPanel";
import { LandDecisionPanel } from "./LandDecisionPanel";
import { RoundSkillDraftPanel } from "./RoundSkillDraftPanel";
import { TreasureTradePanel } from "./TreasureTradePanel";
import { useJinnangPlay } from "./jinnang-play";
import { NoticeBanner } from "./NoticeBanner";
import { PeekModal } from "./PeekModal";
import { DecisionScrollLayer } from "./scroll/DecisionScrollLayer";
import { ConfirmDialog } from "./scroll/ConfirmDialog";
import { decisionScrollOf } from "./scroll/scroll-decision";
import {
  DialogPeekContext,
  DialogPeekDecision,
  hasOpenGameDialog,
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
};

export function GameScreen({ preparing, onFirstPaint }: GameEntryProps = {}) {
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
      key={JSON.stringify([seatView.snapshot.gameId, seatView.seat])}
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
}: GameEntryProps & {
  seatView: SeatView;
  map: SeatBoardMap;
  controller: GameController;
}) {
  const { snapshot, interactive, seat: selfSeat, autopilotOn, treasure, decisionPoint } = seatView;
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
  const seats = useMatchSeats(seatView, map);
  const { capitalBoard, seatBoard, tokenBoard, selfPlayer, hand, warlords } = seats;
  const liveWindow = snapshot.pendingReaction?.view;
  const duel = useDuelOverlay();
  const contestVerdictPending = useFxStore(({ pendingDuels }) =>
    pendingDuels.some(({ contest }) => contest === snapshot.trendContest?.name),
  );
  const { victoryPrelude, duelPrelude, winnerPending, gameOver } = useVictoryPrelude(snapshot);
  const winner = snapshot.isOver && !winnerPending ? snapshot.winner : null;
  const racing = (snapshot.phase === "Playing" || winnerPending) && capitalBoard.capitals === null;
  const standings = useMemo(
    () => (racing ? cashStandings(warlords, snapshot.targetNetWorth) : null),
    [racing, warlords, snapshot.targetNetWorth],
  );
  // 终局已交付，查看统计和再战都在本机完成，无需等待房间重新连通。
  const connectionBlocked = connDown && !gameOver;
  // 轮末尚未结清或拼点判词未落时，连同榜单一起暂缓领奖与获奖席高亮。
  const settlingContest = contestSettling(snapshot, seats.playback);
  const prizePending =
    (settlingContest || contestVerdictPending) && snapshot.turnPhase === "AwaitingContestPrize";
  const scrollDecision = prizePending ? null : decisionScrollOf(seatView);
  const landOptions =
    seatView.decisionOptions?.kind === "landDecision" ? seatView.decisionOptions : null;
  // 已确认席的摘要仍含本席候选。只有仍获授权的决策点占用右栏。
  const roundSkill =
    seatView.decisionOptions?.kind === "roundSkillDraft" &&
    seatView.roundSkillDraft !== null &&
    decisionPoint !== null &&
    !autopilotOn
      ? { point: decisionPoint, view: seatView.roundSkillDraft }
      : null;
  const decisionKey =
    treasure !== null || landOptions !== null || roundSkill !== null
      ? decisionPoint
      : (scrollDecision?.decisionPoint ?? null);
  const act = useCallback<SeatAction>(
    (intent) => controller.dispatchIntent(intent, decisionPoint),
    [controller, decisionPoint],
  );
  const jinnang = useJinnangPlay(seatView, board, seats.decisionBoard, tokenBoard, act);
  const { answer, rackInspection, inspectRack, closeRackInspection } = useRackInspection(
    seatView,
    hand,
    jinnang?.hand,
    act,
  );
  const { pending } = controller.diagnosticInteraction;
  const panelContent = useRef<HTMLDivElement>(null);
  const gameDialogOpen = useGameDialogOpen();
  const [roundInHeading, setRoundInHeading] = useState(false);
  const response = useReactionResponse(controller, seatView, seats, answer, panelContent, {
    connDown,
    preparing,
    pending,
    gameDialogOpen,
    roundInHeading,
    suspendReading,
  });
  const { responding, waitForReaction, march, marchChoiceScope } = response;
  // 本席的必答决策点优先于查阅，轮首选技时多席同时持有各自的决策点。
  const priority = !waitForReaction && !autopilotOn ? decisionKey : null;
  const dialogPeek = useGameDialogPeek({
    enabled: !gameOver || responding,
    priority,
    responding: waitForReaction,
    accessory: response.entry !== null,
    panelRef: panelContent,
  });
  const { peeking, minimized } = dialogPeek;
  const parkedDecision = priority !== null && peeking;
  const settlingTrade =
    snapshot.turnPhase === "AwaitingBankruptcySettle" && snapshot.treasureVisitor !== null;
  const visit =
    snapshot.turnPhase === "AwaitingTreasureOwner" || settlingTrade
      ? snapshot.treasureVisitor
      : null;
  const visitTileIndex = visit === null ? null : tileIndexOfProperty(board, visit.propertyId);
  const landingTileIndex = landOptions === null ? visitTileIndex : landOptions.landing.tileIndex;
  const landing: ArrivalContext | null =
    landingTileIndex === null
      ? null
      : { seat: snapshot.activeIndex, turn: snapshot.turnNumber, tileIndex: landingTileIndex };
  if (snapshot.turnPhase === "AwaitingTreasureOwner" && visit === null)
    throw new Error("珍宝交易缺少落格城池及城主");
  const visitor = visit === null ? null : seatBoard.seats[snapshot.activeIndex];
  const panelReady = !preparing && !waitForReaction;
  const decisionReady = panelReady && dialogPeek.priorityReady;
  const tradeReady = (!peeking || settlingTrade) && visitor !== null;
  const ownerTrade = treasure !== null && decisionPoint !== null && !autopilotOn;
  const showOwnerTrade = decisionReady && tradeReady && ownerTrade;
  const waitingCity =
    panelReady &&
    tradeReady &&
    !ownerTrade &&
    visitTileIndex !== null &&
    (!settlingTrade || selfSeat !== snapshot.activeIndex || peeking)
      ? seatBoard.cities[visitTileIndex]
      : null;
  const landDecision =
    decisionReady && !autopilotOn && decisionPoint !== null && landOptions !== null
      ? { point: decisionPoint, decision: landOptions }
      : null;
  const showLand = landDecision !== null && !parkedDecision;
  const draftReady = decisionReady && roundSkill !== null;
  const showRoundSkill = draftReady && !parkedDecision;
  const decisionTitle = showOwnerTrade
    ? "珍宝交易"
    : showRoundSkill
      ? "选择技能"
      : showLand
        ? landDecision.decision.landing.kind === "PropertyAvailable"
          ? "购置城池"
          : "城防升级"
        : null;
  const showPanelDecision = decisionTitle !== null;
  const panelOccupied = waitForReaction || showPanelDecision;
  const inspection = useMatchInspection(controller, seatView, seats, dialogPeek.resumeMenu, {
    connDown,
    peeking,
    responding,
    winnerPending,
    winner,
    standings,
  });
  const { locatedSeat, locateSeat, openWarlords, closeWarlordsInspection, groups, logFailure } =
    inspection;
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
  const pages = useResourcePages(seatView, board, jinnang, panelContent, dialogPeek, {
    connDown,
    gameDialogOpen,
    canBroadcast: !resourcePanelsHidden && opening === null && !preparing,
  });
  const { resourceTab, draftTab, broadcastVisible, broadcastReading } = pages;
  const { quickTitle, inspectTile } = useCityInspection(
    controller,
    snapshot.phase,
    tokenBoard,
    capital,
    panelContent,
    pages,
    peeking,
  );
  function suspendReading(origin?: Element | null) {
    broadcastReading.rememberScroll();
    dialogPeek.suspendReading(origin);
  }
  useLayoutEffect(() => {
    // 快查还焦后按提交后的弹窗栈决定是否进入应答，再恢复资源页。
    if (
      response.autoOpen &&
      !dialogPeek.readingSuspended &&
      !gameDialogOpen &&
      !hasOpenGameDialog()
    )
      response.openReaction();
  });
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

  const targets = waitForReaction ? null : pages.draftTargets;
  const pickTarget = useCallback((id: number) => act({ type: "toggleTarget", id }), [act]);
  const pickMarchCity = useCallback(
    (id: number) => {
      // 长帧后抬指可能先于截止回调到达。
      if (controller.interactive) pickTarget(id);
    },
    [controller, pickTarget, marchChoiceScope],
  );
  const cityTargeting = targets?.domain === "city";
  const pickingCity = cityTargeting && !peeking;
  // 已提交选目标，等权威候选到达再接受新的城格手势，期间不切入快查。
  const awaitingTargets = pending && seatView.jinnang?.confirmAction === "selectTargets";
  const seatTargeting = targets?.domain === "seat";
  const visibleLocatedSeat = !seatTargeting || peeking ? locatedSeat : undefined;
  // 城格按抬要核对同一回调。选择与查阅任一入口换代都撤掉旧手势。
  const handleTileClick = useCallback(
    (tileIndex: number) => {
      if (pickingCity) pickTarget(tileIndex);
      else inspectTile(tileIndex);
    },
    [cityTargeting, peeking, pickTarget, inspectTile],
  );
  // 暂驻城由棋子缺口环指示，选城时只给本席的实际目标描实线。
  const citySelection =
    march !== null
      ? {
          cityTargetTiles: new Set(march.marchTargets),
          cityPickedTileIndex: march.selectedMarchTarget,
        }
      : pickingCity
        ? {
            cityTargetTiles: new Set(targets.available.map((option) => option.id)),
            cityPickedTileIndex: targets.selected[0] ?? null,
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
  // 快查还焦和应答接管在前，恢复资源页滚动后再决定是否自动开架。
  useLayoutEffect(pages.restoreScroll, [pages.restoreScroll]);
  useLayoutEffect(pages.openHandOnTurnStart);

  const turnAction = peeking || resourcePanelsHidden || opening !== null ? null : pages.action;
  const awayFromDraft = turnAction?.primaryAction != null && resourceTab !== draftTab;
  const jinnangAction = awayFromDraft ? null : turnAction;
  const decisionScrollInteractive = interactive && !connDown && !peeking && !responding;
  const onDecisionVisibilityChange = useMatchDiagnostics(controller, snapshot.gameId, {
    preparing: preparing === true,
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

  const restoreLocked =
    parkedDecision &&
    snapshot.phase === "Playing" &&
    snapshot.decisionOwner === selfSeat &&
    !interactive;

  const { seatTargets, pawnTargets } = seatTargetViews(
    peeking ? null : targets,
    seatView,
    seatBoard.seats,
    pickTarget,
  );
  const publicCards = useMatchPresentation(controller, seatView, board, seats, {
    gameDialogOpen,
    duelPrelude,
    inspectingLanding: parkedDecision && landOptions !== null,
    cityTargeting,
    skillSwapPoint: scrollDecision?.kind === "skillSwap" ? scrollDecision.decisionPoint : null,
  });
  const { cardDialogMotion, announcedTargets, marching, exploration } = publicCards;
  const strikeFrame = seats.playback.frame;
  const showResources = opening === null && !gameOver;
  const showTrend =
    showRoundSkill ||
    (showResources &&
      !resourcePanelsHidden &&
      (!peeking || (parkedDecision && snapshot.trendContest !== null)));
  // 榜单可照常查阅。判词前只暂缓显示领奖者，归座没有待播签面，直接显示已确认的结果。
  const trendView = {
    seat: selfSeat,
    snapshot,
    jinnang: seatView.jinnang,
    standings: contestStandings(snapshot, groups, seats, contestVerdictPending, settlingContest),
  };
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
  useScreenBack(() => {
    if (preparing || gameOver || pending) return;
    if (response.reactionVisible) {
      response.openReaction();
    } else if (peeking) {
      if (!restoreLocked) dialogPeek.restore();
    } else if (pages.broadcastActive && broadcastReading.expandedAction !== null) {
      broadcastReading.changeExpandedAction(broadcastReading.expandedAction, false);
    } else if (opening?.decision?.view.selectedOption != null) {
      opening.decision.onCancel();
    } else if (jinnang?.action.canCancel) {
      cancelJinnang();
    } else if (locatedSeat !== undefined) {
      inspection.cancelLocation();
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

  const waitingTrade =
    seats.approaching?.turn !== snapshot.turnNumber &&
    (!seats.progress || (seats.progress.marching && seats.progress.turn === snapshot.turnNumber)) &&
    waitingCity !== null &&
    visitor !== null &&
    landing !== null &&
    !resourcePanelsHidden &&
    opening === null
      ? { city: waitingCity, visitor, landing, settlingTrade }
      : null;
  const { visibleRound, visibleTurn, presentingProgress, broadcastHeader, marchOrder, turn } =
    useBroadcastStatus(seatView, board, seats, groups, publicCards, {
      online,
      peeking,
      hasDraft: Boolean(turnAction?.primaryAction),
      victoryPrelude: victoryPrelude !== null,
      waitingTrade,
    });
  const recap = useCityDamageRecap(
    seatView,
    board,
    groups,
    visibleTurn,
    seats.playback,
    seats.progress,
  );

  // 响应与交易只移交抉择，行军、出牌仍属于原回合。
  const decisionSeat =
    liveWindow !== undefined
      ? response.responder
      : snapshot.turnPhase === "AwaitingRoundSkillDraft"
        ? roundSkill === null || !interactive
          ? null
          : selfSeat
        : snapshot.decisionOwner;
  const confirmed =
    seatView.reaction?.answered && !waitForReaction
      ? "已答"
      : snapshot.turnPhase === "AwaitingRoundSkillDraft" &&
          snapshot.roundSkillDraft?.confirmedSkillId
        ? "已确认选技"
        : null;
  const activeSeat =
    opening !== null || prizePending || confirmed !== null
      ? null
      : presentingProgress !== null
        ? presentingProgress.seat
        : snapshot.phase === "Playing"
          ? decisionSeat
          : null;
  const actingSeat = opening === null ? activeSeat : opening.activeSeat;
  const headingSeat = visibleLocatedSeat ?? actingSeat ?? turn?.seat ?? selfSeat;
  const headingPlayer = tokenBoard.seats[headingSeat];
  const headingDecision =
    showPanelDecision || (scrollDecision !== null && !peeking && !waitForReaction)
      ? tokenBoard.seats[selfSeat]
      : visibleLocatedSeat !== undefined &&
          activeSeat !== null &&
          !waitForReaction &&
          response.entry === null
        ? tokenBoard.seats[activeSeat]
        : null;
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

  const game = (
    <>
      <BackgroundMusic
        scene="match"
        active={!preparing && !connDown && (opening !== null || snapshot.phase === "Playing")}
      />
      {/* 窗口已经接管操作。露出沙盘的这一拍内，连点不能落到下方的新手牌。 */}
      <div
        className="game-layout"
        data-card-draft={turnAction?.primaryAction != null || undefined}
        inert={connectionBlocked || cardDialogMotion !== null}
      >
        <SeatRail
          round={roundInHeading ? null : visibleRound}
          onRoundInHeadingChange={setRoundInHeading}
          warlords={seats.railPlayers}
          standings={standings}
          selfSeat={selfSeat}
          activeSeat={actingSeat}
          asking={liveWindow !== undefined}
          turn={opening === null ? turn : null}
          confirmed={confirmed}
          marchOrder={
            marchOrder !== null && marchOrder.orderSteps > 0
              ? { ...marchOrder, seat: snapshot.activeIndex }
              : null
          }
          winner={winner}
          locatedSeat={locatedSeat}
          onLocateSeat={locateSeat}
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
            inert={waitForReaction && marchChoiceScope === null}
            marchChoiceScope={marchChoiceScope}
            mapId={controller.mapId}
            board={board}
            seatBoard={tokenBoard}
            onFirstPaint={onFirstPaint}
            viewSeat={selfPlayer.id}
            onTileClick={
              marchChoiceScope !== null
                ? pickMarchCity
                : !awaitingTargets && (!panelOccupied || pickingCity)
                  ? handleTileClick
                  : undefined
            }
            {...citySelection}
            cityReadoutTiles={jinnangAction?.cityReadoutTiles}
            cityChangePreview={jinnangAction?.cityChangePreview}
            fireWallPreview={jinnangAction?.fireWallPreview}
            announcedCities={announcedTargets?.kind === "city" ? announcedTargets : undefined}
            fireWallResult={
              !cityTargeting &&
              !seatTargeting &&
              liveWindow === undefined &&
              strikeFrame?.strike.fireSource
                ? strikeFrame
                : undefined
            }
            inspectionTile={march === null ? publicCards.announcedInspectionTile : undefined}
            marchTargetTileIndex={seats.marchTargetTileIndex}
            quickLookTile={quickLookVisible ? quickLook.tileIndex : undefined}
            locatedSeat={visibleLocatedSeat}
            onLocateSeat={
              !waitForReaction && !seatTargeting && !cityTargeting && snapshot.phase === "Playing"
                ? locateSeat
                : undefined
            }
            onInspectSeat={openWarlords}
            candidateTiles={offeredCapitals ?? undefined}
            previewPawns={jinnangAction?.previewPawns}
            pawnTargets={pawnTargets}
            activeTileIndex={
              march !== null || activeSeat === null || marching.has(tokenBoard.seats[activeSeat].id)
                ? null
                : tokenBoard.seats[activeSeat].position
            }
            activePlayerId={activeSeat === null ? undefined : seatBoard.seats[activeSeat].id}
            isSetupPhase={opening !== null || capitalBoard.receipt !== null}
            skipTokenIds={marching}
          />
          {opening === null && (
            <NoticeBanner
              broadcastVisible={broadcastVisible}
              groups={groups}
              snapshot={snapshot}
              table={publicCards.publicTable}
              frame={publicCards.publicFrame}
              board={board}
              verdict={publicCards.verdict}
            />
          )}
          {response.hint}
        </section>
        {liveWindow?.kind === "pindian" && liveWindow.preview.kind !== "treasure" ? (
          <LiveDuel
            board={seatBoard}
            rolls={liveWindow.preview.rolls}
            turn={snapshot.turnNumber}
            contest={liveWindow.preview.kind === "contest" ? liveWindow.preview.name : null}
          />
        ) : (
          duel !== null && (
            <LiveDuel
              board={seatBoard}
              overlay={duel.overlay}
              turn={duel.turn}
              contest={duel.contest}
            />
          )
        )}
        <MatchPanel
          trendView={showTrend ? trendView : null}
          expansion={showTrend ? expansionReceipt(groups, seatView, seats) : null}
          draws={
            showTrend ? trendDraws(groups, snapshot, seats.progress?.seq, seats.playback) : null
          }
          handVisible={showHandRack && !resourcePanelsHidden}
          heading={
            <MatchHeading
              round={roundInHeading ? visibleRound : null}
              player={headingPlayer}
              decisionPlayer={headingDecision}
              location={headingLocation}
              responding={responding}
              onReturnToLatest={
                pages.broadcastActive && broadcastReading.reading
                  ? broadcastReading.returnToLatest
                  : undefined
              }
              warUnread={inspection.warUnread}
              onOpenSettings={inspection.openSettings}
              settingsDisabled={peeking || responding}
              overviewOpen={inspection.overviewOpen}
              onOpenOverview={inspection.openOverview}
              onCancelLocation={
                visibleLocatedSeat === undefined ? undefined : inspection.cancelLocation
              }
              reactionEntry={response.entry}
            >
              {quickLookVisible ? (
                <h2>城池快查</h2>
              ) : opening !== null ? (
                <>
                  <h2>
                    {opening.drawing
                      ? "抽签"
                      : opening.founding && !opening.decision
                        ? "建都"
                        : "选择都城"}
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
                    <h2>{decisionTitle}</h2>
                    {showRoundSkill && (
                      <span
                        className={pending ? "round-skill-draft-count" : "sr-only"}
                        role="status"
                      >
                        {pending
                          ? "提交中"
                          : `从 ${roundSkill.view.candidates.length} 项技能中选择 1 项`}
                      </span>
                    )}
                    {showLand && landing !== null && <LandingProgress landing={landing} />}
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
              ) : (
                playActions
              )}
            </MatchHeading>
          }
          context={
            <>
              <div className="match-panel-receipts" />
              {showLand && landing !== null && <LandingProgress landing={landing} breakdown />}
              {showResources &&
                !resourcePanelsHidden &&
                !peeking &&
                resourceTab !== "broadcast" && (
                  <ResourceMarch snapshot={snapshot} board={board} order={marchOrder} />
                )}
              {broadcastVisible ? (
                broadcastHeader()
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
          onBroadcastScroll={broadcastVisible ? broadcastReading.rememberScroll : undefined}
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
                  handEntry={handEntry}
                  inert={peeking || quickLook !== null}
                  player={warlords[selfSeat]}
                  handCount={hand.length}
                  handReady={pages.handReady}
                  skillReady={jinnang?.skillReady === true}
                />
              </div>
            )
          }
        >
          {broadcastVisible && (
            <Tabs.Panel value="broadcast">
              <RecentBroadcastPanel
                store={controller.broadcasts}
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
          {ownerTrade && (
            <TreasureTradePanel
              key={decisionPoint}
              point={decisionPoint}
              city={seatBoard.cities[treasure.decision.tileIndex]}
              visitor={seatBoard.seats[treasure.decision.visitorSeat]}
              view={treasure}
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
                    <ActionReading detail={jinnangAction.detail} scope={jinnangAction.scope} />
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
              scrollDecision={cardDialogMotion === "skillSwap" ? null : scrollDecision}
              seatBoard={seatBoard}
              players={seats.players}
              interactive={decisionScrollInteractive}
              act={act}
              onDecisionVisibilityChange={
                opening === null && !ownerTrade && landDecision === null && !draftReady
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
            log: snapshot.log,
            logFailure,
          }}
        >
          <CityDamageRecap.Provider value={recap}>{game}</CityDamageRecap.Provider>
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
