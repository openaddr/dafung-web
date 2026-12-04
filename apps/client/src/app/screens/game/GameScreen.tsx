// 顶栏、左侧沙盘、右侧资源与操作共享同一局的座位视图。
// 地图与席位的点击统一交给玩家意图，弹层沿用局内返回栈。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BoardView } from "@app/components/board/BoardView";
import { useGameStore, useStablePlayers, type GameSnapshot } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { getController, getControllerContext } from "@app/controllers/registry";
import type { GameController } from "@app/controllers/controller";
import { returnHome } from "@app/screens/shared/return-home";
import { OnlineController } from "@app/controllers/online";
import type { SeatIntent, SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import {
  readSeatBoard,
  readSeatDetails,
  readWarReport,
  type SeatBoardMap,
} from "@dafung/core/protocol/seat-queries";
import { tileIndexOfProperty } from "@dafung/core/engine/board";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { FxLayer } from "@app/fx/FxLayer";
import { useFxStore } from "@app/fx/fxStore";
import { visiblePublicCards } from "@app/fx/public-cards";
import { marchInspectionOf, sameMarchArrival, type ArrivalContext } from "@app/fx/presentation";
import type { GameDiagnosticControl } from "@app/game-diagnostic-timeline";
import {
  checkpointGameDiagnostics,
  mountGameDiagnostics,
  observeGameDiagnosticControls,
} from "@app/game-diagnostics";
import { VERSION } from "../../../version";
import { HandRack, JinnangDetailSheet, type RackInspection } from "./HandRack";
import { HandZone } from "./HandZone";
import { HeroResourcePanel } from "./HeroResourcePanel";
import {
  SkillBookLearnActions,
  SkillBookLearnPanel,
  useSkillBookLearning,
} from "./SkillBookLearnPanel";
import { TreasurePanel } from "./TreasurePanel";
import { ReactionAnnouncement, ReactionBanner, useReactionReminder } from "./ReactionBanner";
import { ReactionEntry, useReactionExpired } from "./ReactionCountdown";
import { GameTopBar } from "./GameTopBar";
import { MatchPanel } from "./MatchPanel";
import { MarchPanel } from "./MarchPanel";
import { SeatRail } from "./SeatRail";
import { WarlordsOverview } from "./WarlordsOverview";
import { CityQuickLook, CityQuickLookBack } from "./CityQuickLook";
import { PileButtons, type ResourceTab } from "./PileButtons";
import { SettingsDialog } from "./SettingsDialog";
import { BackgroundMusic } from "@app/fx/BackgroundMusic";
import { ActionBar, JinnangReading, JinnangTargetReading } from "./ActionBar";
import { CapitalPickPanel } from "./CapitalPickPanel";
import { CitySettlementPanel, landingCashText } from "./CitySettlementPanel";
import { LandDecisionPanel } from "./LandDecisionPanel";
import { TreasureExploration } from "./TreasureExploration";
import { TreasureTradePanel, TreasureTradeWaiting } from "./TreasureTradePanel";
import { useJinnangPlay } from "./jinnang-play";
import { reactionDiagnostics, useReactionPlay } from "./reaction-play";
import { NoticeBanner } from "./NoticeBanner";
import { WaitingBar } from "./WaitingBar";
import { WarReportDrawer } from "./WarReportDrawer";
import { PeekModal } from "./PeekModal";
import { DecisionScrollLayer } from "./scroll/DecisionScrollLayer";
import {
  DialogPeekContext,
  DialogPeekInspection,
  hasOpenGameDialog,
  useDialogStackSlot,
  useGameDialogOpen,
} from "@app/hooks/dialog-stack";
import { RestoreGameDialog, useGameDialogPeek } from "./dialog-peek";
import { useCapitalPick } from "./useCapitalPick";
import { HintBar } from "@app/screens/shared/HintBar";
import { useConnDown } from "@app/screens/shared/ConnectionBanner";
import { MatchConnectionOverlay } from "./MatchConnectionOverlay";
import { TESTIDS } from "./testids";
import "./layout.css";

function diagnosticControl(visible: boolean, available: boolean): GameDiagnosticControl {
  return !visible ? "hidden" : available ? "available" : "locked";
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
          <button
            type="button"
            data-testid={TESTIDS.notStartedBack}
            onClick={() => back("setup")}
            className="ink-btn mt-6 rounded-[5px] px-8 py-3 font-brush text-xl tracking-[0.3em] "
          >
            回到首页
          </button>
        </div>
      </div>
    );
  }
  return (
    <GameScreenLive
      key={seatView.snapshot.gameId}
      seatView={seatView}
      map={context}
      controller={controller}
      preparing={preparing}
      onFirstPaint={onFirstPaint}
    />
  );
}

/** 竖屏手机「请横屏」提示层:移动端只做横屏形态。
 *  常驻 DOM,显隐全交 layout.css 媒询(orientation: portrait + max-width: 700px +
 *  pointer: coarse 才全屏接管挡住对局)。 */
function RotateHintOverlay() {
  return (
    <div className="rotate-hint" data-testid={TESTIDS.rotateHint}>
      {/* 旋转示意:竖放手机 + 顺时针弧箭头(纯内联 SVG,零资源;符号不进字体栈,
          Sym 同款口径) */}
      <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
        <rect
          x="15"
          y="9"
          width="18"
          height="30"
          rx="3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <line
          x1="21"
          y1="34.5"
          x2="27"
          y2="34.5"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d="M 5 24 A 19 19 0 0 1 43 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d="M 43 24 l -4.5 -4 M 43 24 l 4.5 -4"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
      <span>请横屏游玩</span>
    </div>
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
  seatView: SeatInteractionView<GameSnapshot>;
  map: SeatBoardMap;
  controller: GameController;
}) {
  const {
    snapshot,
    interactive,
    seat: viewSeat,
    autopilotOn,
    ownsJinnangPhase,
    treasure,
    decisionPoint,
  } = seatView;
  // 本座位动作在途(「行军中…」提示源):与 interactive 同拍由控制器写入,
  // WaitingBar 与按钮同源消费——亮一起亮、灰一起灰。
  const selfPresenting = useGameStore((s) => s.selfPresenting);
  const hint = useGameStore((s) => s.hint);
  const hintLevel = useGameStore((s) => s.hintLevel);
  useEffect(() => {
    const discardPresentation = () => controller.discardPresentation();
    document.addEventListener("visibilitychange", discardPresentation);
    return () => document.removeEventListener("visibilitychange", discardPresentation);
  }, [controller]);
  // 联机态最小订阅:对局屏消费面仅「是否联机」——selector 收窄成
  // 布尔(zustand 按 Object.is 比对),联机每条事件批(座位广播/重连进度/
  // eventBatchSeq 递增)不再触发整屏重渲。
  const online = useNetStore((s) => s.roomId !== "");
  // 连接状态与座位权限同时驱动诊断和状态提示。
  const connDown = useConnDown();
  const selfSeat = viewSeat;
  // 内容不变时复用座位状态和查询结果，供沙盘和查阅弹层共用。
  const players = useStablePlayers(snapshot.players);
  const seatBoard = useMemo(() => readSeatBoard(players, map), [players, map]);
  const { board } = map;
  const inspectionMarch = marchInspectionOf(snapshot);
  const inspectionSeat = inspectionMarch?.seat;
  const inspectionTile = inspectionMarch?.tileIndex;
  const tokenBoard = useMemo(() => {
    if (inspectionSeat === undefined || inspectionTile === undefined) return seatBoard;
    return {
      ...seatBoard,
      seats: seatBoard.seats.map((seat, index) =>
        index === inspectionSeat ? { ...seat, position: inspectionTile } : seat,
      ),
    };
  }, [seatBoard, inspectionSeat, inspectionTile]);
  // 挂载时已入座;座位缺位表示快照与座位表不一致,直取使接线错误暴露。
  const selfPlayer = players[selfSeat];
  const { warlords, hand } = useMemo(() => readSeatDetails(players, selfSeat), [players, selfSeat]);
  const activeSeat = snapshot.phase === "Playing" ? snapshot.activeIndex : null;
  const gameOver = snapshot.phase === "GameOver";
  const { skillChoice } = seatView;
  const landOptions =
    seatView.decisionOptions?.kind === "landDecision" ? seatView.decisionOptions : null;
  const decisionKey =
    seatView.capital !== null ||
    treasure !== null ||
    skillChoice !== null ||
    landOptions !== null ||
    seatView.bankruptcy !== null ||
    seatView.recruitment !== null
      ? decisionPoint
      : null;
  const act = useCallback(
    (intent: SeatIntent) => controller.dispatchIntent(intent, decisionPoint),
    [controller, decisionPoint],
  );
  const { pending } = controller.diagnosticInteraction;
  const {
    identity: reactionIdentity,
    scope: reactionScope,
    window: reaction,
    cards: reactionCards,
    awaitingReceipt: awaitingReactionReceipt,
  } = useReactionPlay(seatView, board, hand, act, controller, pending);
  const [response, setResponse] = useState<{ scope: string; opened: boolean } | null>(null);
  const [responseInspection, setResponseInspection] = useState<RackInspection | null>(null);
  const responding = reaction !== null && response?.scope === reactionScope && response.opened;
  const waitForReaction = responding || awaitingReactionReceipt;
  const minimizeReaction = useCallback(() => {
    if (reactionScope === null || awaitingReactionReceipt) return;
    setResponse({ scope: reactionScope, opened: false });
    setResponseInspection(null);
  }, [reactionScope, awaitingReactionReceipt]);
  useLayoutEffect(() => {
    if (!responding) setResponseInspection(null);
  }, [responding]);
  useDialogStackSlot(responding && !connDown, false, minimizeReaction);
  const reactionVisible = reaction !== null && !connDown && !preparing;
  const reactionDeadline = reaction === null ? null : reaction.deadlineAt;
  const reactionExpired = useReactionExpired(reactionDeadline);
  const reactionLocked = reactionExpired || reaction?.action.locked === true;
  const gameDialogOpen = useGameDialogOpen();
  const panelContent = useRef<HTMLDivElement>(null);
  const priority =
    !waitForReaction &&
    !autopilotOn &&
    (seatView.capital !== null || snapshot.decisionOwner === viewSeat)
      ? decisionKey
      : null;
  const dialogPeek = useGameDialogPeek({
    enabled: !gameOver || responding,
    priority,
    responding: waitForReaction,
    accessory: reactionVisible && !responding,
    panelRef: panelContent,
  });
  const { peeking, minimized, readingSuspended, suspendReading } = dialogPeek;
  const openReaction = useCallback(() => {
    if (
      !reactionVisible ||
      reactionLocked ||
      reactionScope === null ||
      reactionDeadline === null ||
      performance.now() >= reactionDeadline
    )
      return;
    suspendReading();
    setResponse({ scope: reactionScope, opened: true });
  }, [reactionVisible, reactionLocked, reactionScope, reactionDeadline, suspendReading]);
  const [warlordsOpen, setWarlordsOpen] = useState(false);
  const [warlordsInspection, setWarlordsInspection] = useState(false);
  const [locatedSeat, setLocatedSeat] = useState<number>();
  const locateSeat = useCallback(
    (seat: number) => setLocatedSeat((current) => (current === seat ? undefined : seat)),
    [],
  );
  const openWarlords = useCallback(() => {
    if (responding) return;
    if (peeking) setWarlordsInspection(true);
    else setWarlordsOpen(true);
  }, [peeking, responding]);
  const closeWarlords = useCallback(() => setWarlordsOpen(false), []);
  const closeWarlordsInspection = useCallback(() => setWarlordsInspection(false), []);
  const parkedDecision = priority !== null && peeking;
  // 行军接管的棋子:fxStore.marching → BoardView.skipTokenIds,
  // 行军期间 React 声明式定位让位给 useMarch 的逐段命令式动画。
  const marching = useFxStore((s) => s.marching);
  const marchStage = useFxStore((s) => s.marchReadout?.stage);
  const marchTurn = useFxStore((s) => s.marchReadout?.turn);
  const arrivalTurn = useFxStore((s) => s.marchArrival?.turn);
  const settlement = useFxStore((s) => s.citySettlement);
  const exploration = useFxStore((s) => s.treasureExploration);
  const jinnang = useJinnangPlay(seatView, act);
  const visit = snapshot.turnPhase === "AwaitingTreasureOwner" ? snapshot.treasureVisitor : null;
  const visitTileIndex = visit === null ? null : tileIndexOfProperty(board, visit.propertyId);
  const landingTileIndex = landOptions === null ? visitTileIndex : landOptions.landing.tileIndex;
  const landing: ArrivalContext | null =
    landingTileIndex === null
      ? null
      : { seat: snapshot.activeIndex, turn: snapshot.turnNumber, tileIndex: landingTileIndex };
  const exploringLanding = useFxStore(
    (s) =>
      landing !== null &&
      s.pendingTreasureExplorations.some(
        (event) => event.gameId === snapshot.gameId && sameMarchArrival(event, landing),
      ),
  );
  if (snapshot.turnPhase === "AwaitingTreasureOwner" && visit === null)
    throw new Error("珍宝交易缺少落格城池及城主");
  const visitor = visit === null ? null : seatBoard.seats[snapshot.activeIndex];
  const visitorMarching = visitor !== null && marching.has(visitor.id);
  const tradeReady =
    !preparing && !peeking && !exploringLanding && visitor !== null && !visitorMarching;
  const ownerTrade = treasure !== null && decisionPoint !== null && !autopilotOn;
  const showOwnerTrade = !waitForReaction && tradeReady && ownerTrade && dialogPeek.priorityReady;
  const waitingCity =
    tradeReady && !ownerTrade && !waitForReaction && visitTileIndex !== null
      ? seatBoard.cities[visitTileIndex]
      : null;
  const landDecision =
    !preparing &&
    !autopilotOn &&
    !waitForReaction &&
    !exploringLanding &&
    !marching.has(selfPlayer.id) &&
    dialogPeek.priorityReady &&
    decisionPoint !== null &&
    landOptions !== null
      ? { point: decisionPoint, decision: landOptions }
      : null;
  const showLand = landDecision !== null && !parkedDecision;
  const liveExploration =
    exploration?.gameId === snapshot.gameId &&
    !preparing &&
    !gameOver &&
    !peeking &&
    !waitForReaction &&
    (priority === null || exploringLanding) &&
    !showOwnerTrade &&
    !showLand
      ? exploration
      : null;
  const shownExploration = jinnang === null ? liveExploration : null;
  const showTreasurePane = shownExploration !== null || showOwnerTrade;
  const quickLookAvailable = !responding && !showTreasurePane && !showLand;
  // 设置弹层与战报抽屉开合态;战报从设置内打开
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [warReportOpen, setWarReportOpen] = useState(false);
  // 摘要换日志引用，普通尾段推进公开行数；两者都可能改变当前战报。
  const warReport = useMemo(() => readWarReport(snapshot.log), [snapshot.log, snapshot.logCount]);
  const [warReadOffset, setWarReadOffset] = useState(-1);
  const warUnread = useMemo(() => {
    const readIndex = warReport.findIndex(({ offset }) => offset === warReadOffset);
    return warReport.length - readIndex - 1;
  }, [warReport, warReadOffset]);
  // null=随内容自动显隐;手动开/收只保持至下一次回合或决策窗边界。
  const [rackManualHidden, setRackManualHidden] = useState<boolean | null>(null);
  const [resourceTab, setResourceTab] = useState<ResourceTab>("jinnang");
  const [selectedHeroId, setSelectedHeroId] = useState<string>();
  const resourceOffsets = useRef(new Map<ResourceTab | "jinnang-target", number>());
  const handRack = useRef<HTMLElement>(null);
  const [jinnangCancelReturn, setJinnangCancelReturn] = useState<{
    gameId: string;
    seat: number;
    turn: number;
    point: string;
    hand: readonly string[];
    handIndex: number;
  } | null>(null);
  const [rackInspection, setRackInspection] = useState<RackInspection | null>(null);
  const closeRackInspection = useCallback(() => setRackInspection(null), []);
  const {
    opening,
    offeredCapitals,
    selectableTiles,
    selectedCapitalTile,
    onTileClick,
    tileDetail,
    inspection,
    closeInspection,
  } = useCapitalPick({ seatView, readOnly: peeking, keepInspection: minimized, act, preparing });
  const quickLook = inspection ?? tileDetail;
  const quickTileIndex = quickLook?.tileIndex ?? null;
  const resourceScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (quickTileIndex === null && resourceScroll.current === null) return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("城池快查缺少右栏正文");
    if (quickTileIndex !== null) viewport.scrollTop = 0;
    else if (resourceScroll.current !== null) {
      viewport.scrollTop = resourceScroll.current;
      resourceScroll.current = null;
    }
  }, [quickTileIndex]);
  useLayoutEffect(() => {
    // 弹窗可能在本拍挂载。以提交后的栈为准，并等前一窗恢复查阅。
    if (
      reactionScope !== null &&
      response?.scope !== reactionScope &&
      !readingSuspended &&
      !gameDialogOpen &&
      !hasOpenGameDialog()
    )
      openReaction();
  }, [reactionScope, response, readingSuspended, gameDialogOpen, openReaction]);
  useLayoutEffect(() => {
    if (!responding) return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("反应窗缺少右栏正文");
    viewport.scrollTop = 0;
  }, [responding, reactionScope]);
  const closeQuickLook = () => {
    if (quickLook === null) return;
    quickLook.onClose();
    if (peeking) dialogPeek.restore();
  };
  useDialogStackSlot(quickLook !== null && quickLookAvailable, false, closeQuickLook);
  useLayoutEffect(() => {
    if (!minimized) {
      closeInspection();
      closeWarlordsInspection();
    }
  }, [minimized, closeInspection, closeWarlordsInspection]);

  const draftTab = jinnang?.action.skillCard === undefined ? "jinnang" : "heroes";
  const targetingJinnang = jinnang?.action.targetCard !== undefined;
  const resourceView =
    targetingJinnang && resourceTab === "jinnang" ? "jinnang-target" : resourceTab;
  const draftTargets = resourceTab === draftTab ? (jinnang?.targetStep ?? null) : null;
  const targets = responding ? null : draftTargets;
  const pickTarget = useCallback((id: number) => act({ type: "toggleTarget", id }), [act]);
  const cityTargeting = targets?.domain === "city";
  const seatTargeting = targets?.domain === "seat";
  const visibleLocatedSeat = !seatTargeting || peeking ? locatedSeat : undefined;
  const handleTileClick = (tileIndex: number) => {
    if (cityTargeting && !peeking) {
      pickTarget(tileIndex);
      return;
    }
    if (quickLook === null && (peeking || snapshot.phase === "Playing")) {
      const viewport = panelContent.current;
      if (viewport === null) throw new Error("城池快查缺少右栏正文");
      resourceScroll.current = viewport.scrollTop;
    }
    onTileClick(tileIndex);
  };

  // 回到主页:弃局离屏——销毁控制器(LocalController 释放时钟/
  // 行军会话,OnlineController 断 WS),本屏随 screen 切换卸载;新开局由各屏流程
  // 重新 setController(registry 换局销毁契约不变)。
  const goHome = returnHome;
  const reconnect = () => {
    if (!(controller instanceof OnlineController)) throw new Error("恢复横幅缺少联机控制器");
    controller.reconnect();
  };
  // 设置弹层开合回调:引用稳定化同上(SettingsDialog memo 前提)。
  const openSettings = useCallback(() => {
    if (!peeking && !responding) setSettingsOpen(true);
  }, [peeking, responding]);
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setWarReportOpen(false);
  }, []);
  const closeWarReport = useCallback(() => setWarReportOpen(false), []);
  const openWarReport = useCallback(() => {
    setWarReadOffset(warReport.at(-1)?.offset ?? -1);
    setWarReportOpen(true);
  }, [warReport]);

  const { heroDismissal } = seatView;
  const treasureTabVisible = opening === null && !gameOver && resourceTab === "treasures";
  const heroTabVisible = opening === null && !gameOver && resourceTab === "heroes";
  const bookLearning = useSkillBookLearning({
    active: treasureTabVisible,
    locked: !interactive || peeking || responding,
    treasures: selfPlayer.treasures,
    view: seatView,
    act,
    onStudyStarted: () => jinnang?.clearReading(),
    contentRef: panelContent,
  });
  useDialogStackSlot(
    !peeking &&
      !responding &&
      quickLook === null &&
      !showTreasurePane &&
      !showLand &&
      bookLearning.book !== null,
    false,
    bookLearning.cancel,
  );
  const dismissal = useMemo(
    () => ({ view: heroDismissal, interactive: interactive && !peeking && !responding, act }),
    [heroDismissal, interactive, peeking, responding, act],
  );
  const readDiagnosticDecisions = useCallback(
    (_state: GameSnapshot, _seat: number, canAct: boolean) => ({
      capitalChoices:
        controller.seatView.capital?.options.map((option) => option.tileIndex) ?? null,
      reaction: reactionDiagnostics(controller.seatView.reaction, canAct),
    }),
    [controller],
  );
  useReactionReminder(
    reactionIdentity,
    interactive && reactionVisible ? reaction.deadlineAt : null,
  );
  const myTurnUp = snapshot.phase === "Playing" && snapshot.activeIndex === selfSeat;
  const windowUp = jinnang !== null;
  const hasRackContent = hand.length > 0;
  const autoRackHidden = !((myTurnUp || windowUp) && hasRackContent);
  const rackHidden = targetingJinnang || (rackManualHidden ?? autoRackHidden);
  const toggleRackHidden = useCallback(
    () => setRackManualHidden((manual) => !(manual === null ? autoRackHidden : manual)),
    [autoRackHidden],
  );
  const changeResourceTab = (tab: ResourceTab) => {
    if (tab === resourceTab) {
      if (resourceView === "jinnang") toggleRackHidden();
      return;
    }
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("资源页签缺少右栏正文");
    const sourceScroll = bookLearning.book === null ? viewport.scrollTop : bookLearning.cancel();
    if (sourceScroll !== null) resourceOffsets.current.set(resourceView, sourceScroll);
    if (resourceTab === "heroes" && heroDismissal?.armedHeroId != null)
      act({ type: "cancelHeroDismissal" });
    if (tab === "jinnang") setRackManualHidden(false);
    setResourceTab(tab);
  };
  useLayoutEffect(() => {
    const viewport = panelContent.current;
    if (viewport !== null) viewport.scrollTop = resourceOffsets.current.get(resourceView) ?? 0;
  }, [resourceView]);
  // 只在回合/本座实际窗态边界撤销手动控制;命令在途的交互锁不算关窗。
  useEffect(() => {
    setRackManualHidden(null);
  }, [selfSeat, snapshot.phase, snapshot.activeIndex, snapshot.turnNumber, ownsJinnangPhase]);
  const rackBreathe = !targetingJinnang && rackHidden && windowUp && hasRackContent;

  const jinnangAction = (() => {
    if (
      jinnang === null ||
      peeking ||
      responding ||
      quickLook !== null ||
      bookLearning.book !== null ||
      opening !== null ||
      showLand ||
      showTreasurePane
    )
      return null;
    const { action } = jinnang;
    if (resourceTab === draftTab || action.primaryAction === null) return action;
    if (action.targeting) return null;
    // 草选留在原资源页，其他页只显示当前出牌阶段的结束操作。
    return {
      ...action,
      primaryAction: null,
      cancelLabel: undefined,
      detail: undefined,
      readingCardId: undefined,
      skillCard: undefined,
    };
  })();
  const jinnangDraftHidden =
    resourceTab === "jinnang" &&
    rackHidden &&
    jinnangAction?.targeting === false &&
    jinnangAction.primaryAction !== null;
  const spotlightOn =
    jinnangAction?.primaryAction != null &&
    !jinnangDraftHidden &&
    jinnang?.hand.selected?.available === true &&
    !jinnang.hand.targeting;
  useEffect(() => {
    useFxStore.getState().setSpotlight(spotlightOn);
    return () => useFxStore.getState().setSpotlight(false);
  }, [spotlightOn]);
  const bankruptcyReady = shownExploration === null && !marching.has(selfPlayer.id);
  const decisionScrollInteractive =
    interactive && !connDown && !peeking && !responding && shownExploration === null;
  const diagnosticCapital = diagnosticControl(
    !preparing && !peeking && selectableTiles !== undefined,
    !connDown && !autopilotOn && !pending,
  );
  const diagnosticJinnang = diagnosticControl(
    !preparing && jinnangAction !== null && !jinnangDraftHidden,
    jinnangAction?.primaryAction === null ? jinnangAction.canPass : interactive,
  );
  const diagnosticReaction = diagnosticControl(reactionVisible, !reactionLocked);
  const diagnosticSkillChoice = diagnosticControl(
    !preparing && !peeking && !waitForReaction && dialogPeek.priorityReady && skillChoice !== null,
    decisionScrollInteractive,
  );
  const decisionScrollControl = useRef<GameDiagnosticControl>("hidden");
  const onDecisionVisibilityChange = useCallback(
    (visible: boolean) => {
      const decisionScroll = visible ? "available" : "hidden";
      decisionScrollControl.current = decisionScroll;
      observeGameDiagnosticControls(controller, snapshot.gameId, { decisionScroll });
    },
    [controller, snapshot.gameId],
  );
  const diagnosticTarget = preparing || peeking || targets === null ? null : targets.domain;
  useLayoutEffect(
    () =>
      mountGameDiagnostics(controller, snapshot.gameId, VERSION, readDiagnosticDecisions, {
        capital: diagnosticCapital,
        jinnang: diagnosticJinnang,
        reaction: diagnosticReaction,
        skillChoice: diagnosticSkillChoice,
        decisionScroll: preparing ? "hidden" : decisionScrollControl.current,
        target: diagnosticTarget,
        peeking,
        preparing: preparing === true,
      }),
    [
      controller,
      snapshot.gameId,
      readDiagnosticDecisions,
      diagnosticCapital,
      diagnosticJinnang,
      diagnosticReaction,
      diagnosticSkillChoice,
      diagnosticTarget,
      peeking,
      preparing,
    ],
  );

  const restoreLocked =
    parkedDecision &&
    snapshot.phase === "Playing" &&
    snapshot.decisionOwner === viewSeat &&
    !interactive;

  const seatTargets =
    seatTargeting && !peeking
      ? {
          bySeat: new Map(
            players.map((_, seat) => {
              const candidate = targets.candidates.find((choice) => choice.id === seat);
              return [
                seat,
                {
                  available: candidate?.available === true,
                  selected: targets.selected.includes(seat),
                  reason: candidate == null ? "不在本次影响范围" : candidate.reason,
                },
              ];
            }),
          ),
          locked: !interactive,
          onPick: pickTarget,
          onUnavailable: pickTarget,
        }
      : undefined;
  const playedCards = useFxStore((s) => s.publicCards);
  const pendingCards = useFxStore((s) => s.pendingPublicCards);
  const { table: publicTable, frame: publicFrame } = visiblePublicCards(
    snapshot,
    playedCards,
    pendingCards,
  );
  const announcedTargets =
    publicTable?.kind === "jinnang" &&
    publicFrame?.leaving !== true &&
    (publicTable.stage === "waiting" ||
      publicTable.stage === "settling" ||
      (publicTable.stage === "played" && publicFrame?.enter === "root"))
      ? publicTable.targets
      : null;
  const announcedInspectionTile =
    publicTable?.kind === "inspection" && publicTable.stage === "waiting"
      ? publicTable.tileIndex
      : undefined;
  const panelActions = (() => {
    if (responding) {
      return (
        <ReactionBanner
          key={reactionScope}
          {...reaction.action}
          deadlineAt={reaction.deadlineAt}
          durationMs={reaction.durationMs}
          expired={reactionExpired}
          error={hintLevel === "error" ? hint : null}
        />
      );
    }
    if (quickLook !== null) {
      return (
        <CityQuickLookBack onBack={closeQuickLook}>
          {peeking
            ? parkedDecision
              ? "返回抉择"
              : "返回弹窗"
            : resourceTab === "treasures"
              ? "返回珍宝"
              : resourceTab === "heroes"
                ? "返回名将"
                : "返回锦囊"}
        </CityQuickLookBack>
      );
    }
    if (!peeking && bookLearning.book !== null) {
      return (
        <SkillBookLearnActions
          canConfirm={bookLearning.canConfirm}
          onConfirm={bookLearning.confirm}
          onCancel={bookLearning.cancel}
        />
      );
    }
    if (jinnangAction !== null) {
      const { targetCard, detail, onPlay, onCancel, ...action } = jinnangAction;
      const play = () => {
        if (resourceView === "jinnang" && seatView.jinnang?.confirmAction === "selectTargets") {
          const viewport = panelContent.current;
          if (viewport === null) throw new Error("锦囊牌架缺少右栏正文");
          resourceOffsets.current.set("jinnang", viewport.scrollTop);
          resourceOffsets.current.delete("jinnang-target");
        }
        onPlay();
      };
      const cancel = () => {
        const result = onCancel();
        if (targetCard === undefined || result?.status !== "submitted") return;
        if (decisionPoint === null) throw new Error("取消锦囊目标段缺少决策点");
        setJinnangCancelReturn({
          gameId: snapshot.gameId,
          seat: selfSeat,
          turn: snapshot.turnNumber,
          point: decisionPoint,
          hand,
          handIndex: targetCard.handIndex,
        });
      };
      return (
        <ActionBar
          {...action}
          detail={targetCard === undefined ? detail : undefined}
          draftHidden={jinnangDraftHidden}
          onPlay={play}
          onCancel={cancel}
        />
      );
    }
    return null;
  })();

  const passiveEventVisible =
    !preparing &&
    !waitForReaction &&
    !peeking &&
    !showOwnerTrade &&
    !showLand &&
    opening === null &&
    (shownExploration !== null || (quickLook === null && bookLearning.book === null)) &&
    (priority === null || exploringLanding || visitorMarching || marching.has(selfPlayer.id));
  const showingMarch =
    marchStage === "moving" ||
    marchStage === "inspection" ||
    (marchStage === undefined && inspectionMarch !== null);
  const hasMarchReport = showingMarch || marchStage === "arrived";
  const shownSettlement =
    !showingMarch &&
    settlement !== null &&
    (arrivalTurn === undefined || settlement[settlement.length - 1].turn >= arrivalTurn)
      ? settlement
      : null;
  const eventPane = (() => {
    if (!passiveEventVisible) return null;
    if (shownExploration !== null) {
      const { seat, turn, tileIndex } = shownExploration;
      return {
        kind: "exploration",
        content: <TreasureExploration event={shownExploration} selfSeat={selfSeat} />,
        key: `explore/${turn}/${seat}/${tileIndex}`,
        coversContent: true,
        arrival: shownExploration,
      };
    }
    if (waitingCity !== null && visitor !== null) {
      return {
        kind: "waiting",
        content: <TreasureTradeWaiting city={waitingCity} visitor={visitor} />,
        key: `trade/${snapshot.turnNumber}/${waitingCity.tile.index}`,
        arrival: null,
      };
    }
    if (shownSettlement !== null) {
      return {
        kind: "settlement",
        content: <CitySettlementPanel readout={shownSettlement} seatBoard={seatBoard} />,
        key: `settlement/${shownSettlement[0].id}`,
        arrival: shownSettlement
          .flatMap((entry) => ("arrival" in entry && entry.arrival !== null ? [entry.arrival] : []))
          .at(-1),
      };
    }
    if (
      jinnang !== null ||
      snapshot.phase !== "Playing" ||
      (!hasMarchReport && snapshot.turnPhase !== "Roll")
    )
      return null;
    return {
      kind: "march",
      content: <MarchPanel snapshot={snapshot} board={board} />,
      key: `march/${marchTurn ?? snapshot.turnNumber}`,
      arrival: null,
    };
  })();
  const decisionArrival =
    showLand || showOwnerTrade || eventPane?.kind === "waiting" ? landing : null;
  const arrivalContext = decisionArrival ?? (jinnang === null ? eventPane?.arrival : null) ?? null;
  const landingCash =
    decisionArrival === null
      ? undefined
      : settlement?.find(
          (event) =>
            event.kind === "landingCash" &&
            event.arrival !== null &&
            sameMarchArrival(event.arrival, decisionArrival),
        );
  const eventContext = (() => {
    if (waitForReaction) return null;
    if (arrivalContext !== null)
      return (
        <MarchPanel
          snapshot={snapshot}
          board={board}
          arrival={arrivalContext}
          arrivalDetail={
            landingCash?.kind === "landingCash"
              ? landingCashText(landingCash, seatBoard)
              : undefined
          }
        />
      );
    if (jinnang === null || !passiveEventVisible) return null;
    if (liveExploration !== null)
      return <TreasureExploration event={liveExploration} selfSeat={selfSeat} compact />;
    return hasMarchReport ? <MarchPanel snapshot={snapshot} board={board} compact /> : null;
  })();
  const prioritizePanelContent =
    jinnang !== null ||
    (eventPane?.kind === "settlement" &&
      (treasureTabVisible || heroTabVisible || (!rackHidden && rackManualHidden === false)));
  const resourcePanelsHidden = responding || quickLook !== null || showOwnerTrade || showLand;
  const resourceContentCovered = !prioritizePanelContent && eventPane?.coversContent === true;
  const showHandRack = opening === null && !gameOver && resourceTab === "jinnang" && !rackHidden;
  const canRestoreHandFocus =
    showHandRack &&
    !resourcePanelsHidden &&
    !resourceContentCovered &&
    !peeking &&
    !connDown &&
    !gameDialogOpen &&
    jinnang?.hand.canSelect === true;
  const cancelReceipt =
    jinnangCancelReturn === null ? null : controller.decisionReceiptAt(jinnangCancelReturn.point);
  useLayoutEffect(() => {
    if (jinnangCancelReturn === null) return;
    const { gameId, seat, turn, point, hand: originalHand, handIndex } = jinnangCancelReturn;
    if (
      gameId !== snapshot.gameId ||
      seat !== selfSeat ||
      turn !== snapshot.turnNumber ||
      !myTurnUp ||
      hand.length !== originalHand.length ||
      hand.some((card, index) => card !== originalHand[index]) ||
      cancelReceipt === null
    ) {
      setJinnangCancelReturn(null);
      return;
    }
    // 受理回执与权威局面可分拍到达，等回到同一手牌架后再恢复焦点。
    if (cancelReceipt !== "accepted" || decisionPoint === point || !canRestoreHandFocus) return;
    const rack = handRack.current;
    if (rack === null) throw new Error("锦囊目标段取消后缺少手牌架");
    const card = rack.querySelector<HTMLButtonElement>(`[data-hand-index="${handIndex}"]`);
    if (card === null) throw new Error(`锦囊目标段取消后缺少手牌位置 ${handIndex}`);
    card.focus({ preventScroll: true });
    setJinnangCancelReturn(null);
  }, [
    canRestoreHandFocus,
    cancelReceipt,
    decisionPoint,
    hand,
    jinnangCancelReturn,
    myTurnUp,
    selfSeat,
    snapshot.gameId,
    snapshot.turnNumber,
  ]);
  const pendingCardStatus =
    !responding &&
    publicFrame?.leaving !== true &&
    publicTable?.kind === "jinnang" &&
    publicTable.stage === "waiting" ? (
      <p className="match-wait" role="status" data-testid={TESTIDS.publicReactionStatus}>
        {publicTable.response === null
          ? `「${publicTable.root.cardId}」 · 等待响应`
          : `${seatBoard.seats[publicTable.response.seat].guohao} ${publicTable.countered === null ? "识破" : "反识破"} · 站住则${publicTable.negatesRoot ? "原计作废" : "原计恢复"}`}
      </p>
    ) : null;
  const latestNotice = prioritizePanelContent && !responding ? shownSettlement?.at(-1) : undefined;
  const waitingContext =
    eventPane === null && !preparing && !peeking && !waitForReaction ? (
      <WaitingBar
        snapshot={snapshot}
        interactive={interactive}
        selfPresenting={selfPresenting}
        viewSeat={viewSeat}
        online={online}
      />
    ) : null;

  const game = (
    <>
      <BackgroundMusic
        scene="match"
        active={!preparing && !connDown && (opening !== null || snapshot.phase === "Playing")}
      />
      <div className="game-layout" inert={connDown}>
        <GameTopBar
          round={snapshot.round}
          targetNetWorth={snapshot.targetNetWorth}
          warUnread={warUnread}
          onOpenSettings={openSettings}
          settingsDisabled={peeking || responding}
          overviewOpen={peeking ? warlordsInspection : warlordsOpen}
          onOpenOverview={openWarlords}
          reactionEntry={
            reactionVisible && !responding ? (
              <ReactionEntry
                key={reactionScope}
                actor={reaction.notice.actor}
                subject={reaction.notice.subject}
                deadlineAt={reaction.deadlineAt}
                durationMs={reaction.durationMs}
                locked={reactionLocked}
                onPress={openReaction}
              />
            ) : null
          }
        >
          <SeatRail
            warlords={warlords}
            selfSeat={selfSeat}
            activeSeat={opening?.drawing === false ? opening.activeSeat : activeSeat}
            winner={snapshot.isOver ? snapshot.winner : null}
            locatedSeat={visibleLocatedSeat}
            onLocateSeat={locateSeat}
            targets={seatTargets}
            announcedSeats={announcedTargets?.kind === "seat" ? announcedTargets.ids : undefined}
          />
        </GameTopBar>
        <section id="board-wrap" className="board-area" aria-label="沙盘" inert={responding}>
          <BoardView
            board={board}
            seatBoard={tokenBoard}
            onFirstPaint={onFirstPaint}
            viewSeat={selfPlayer.id}
            onTileClick={
              quickLookAvailable || (cityTargeting && !peeking) ? handleTileClick : undefined
            }
            cityTargetTiles={
              cityTargeting && !peeking
                ? new Set(targets.available.map((option) => option.id))
                : selectableTiles
            }
            cityPickedTileIndex={
              cityTargeting && !peeking ? (targets.selected[0] ?? null) : selectedCapitalTile
            }
            fireWallPreview={cityTargeting && !peeking ? jinnang?.fireWallPreview : undefined}
            announcedCities={
              publicTable?.kind === "jinnang" && announcedTargets?.kind === "city"
                ? {
                    kind:
                      jinnangCardOf(publicTable.root.cardId).effect.kind === "fireWall"
                        ? "fire"
                        : "city",
                    ids: announcedTargets.ids,
                  }
                : undefined
            }
            inspectionTile={announcedInspectionTile}
            locatedSeat={visibleLocatedSeat}
            candidateTiles={offeredCapitals ?? undefined}
            pawnTargets={
              seatTargeting && !peeking && seatView.decisionPoint !== null
                ? {
                    scope: seatView.decisionPoint,
                    available: new Set(
                      targets.available.map((option) => seatBoard.seats[option.id].id),
                    ),
                    selected: new Set(targets.selected.map((seat) => seatBoard.seats[seat].id)),
                    locked: !interactive,
                    onPick: (id) => {
                      const seat = seatBoard.seats.findIndex((player) => player.id === id);
                      if (seat < 0) throw new Error(`找不到棋子 ${id} 的座位`);
                      pickTarget(seat);
                    },
                  }
                : undefined
            }
            activeTileIndex={
              activeSeat === null || marching.has(tokenBoard.seats[activeSeat].id)
                ? null
                : tokenBoard.seats[activeSeat].position
            }
            activePlayerId={activeSeat === null ? undefined : seatBoard.seats[activeSeat].id}
            isSetupPhase={snapshot.phase === "Setup"}
            skipTokenIds={marching}
          />
          <FxLayer />
          <NoticeBanner snapshot={snapshot} table={publicTable} frame={publicFrame} />
          {!responding && (
            <HintBar
              hint={hint}
              level={hintLevel}
              overlayTopClass="top-[var(--match-announce-height)]"
            />
          )}
        </section>
        <MatchPanel
          event={eventPane}
          prioritizeContent={prioritizePanelContent}
          contentCovered={resourceContentCovered}
          eventContext={
            pendingCardStatus ??
            eventContext ??
            (latestNotice?.kind === "notice" ? (
              <p className="match-wait" role="status">
                {latestNotice.text}
              </p>
            ) : (
              waitingContext
            ))
          }
          contentRef={panelContent}
          actions={
            !showLand &&
            (responding || !showTreasurePane) &&
            (opening === null || quickLook !== null)
              ? panelActions
              : null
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
            opening === null &&
            !gameOver && (
              <div
                hidden={responding || showOwnerTrade || showLand}
                data-covered={(shownExploration !== null && !prioritizePanelContent) || undefined}
              >
                <PileButtons
                  inert={peeking || responding || quickLook !== null}
                  player={selfPlayer}
                  resourceTab={resourceTab}
                  rackVisible={!rackHidden}
                  targetingJinnang={targetingJinnang}
                  breathe={rackBreathe}
                  heroReady={jinnang?.heroReady === true}
                  onResourceTabChange={changeResourceTab}
                />
              </div>
            )
          }
        >
          {ownerTrade && (
            <TreasureTradePanel
              key={decisionPoint}
              point={decisionPoint}
              city={seatBoard.cities[treasure.decision.tileIndex]}
              visitor={seatBoard.seats[treasure.decision.visitorSeat]}
              view={treasure}
              open={!responding && showOwnerTrade}
              interactive={interactive}
              onIntent={act}
              onDecisionVisibilityChange={onDecisionVisibilityChange}
            />
          )}
          {opening !== null && !preparing && (
            <CapitalPickPanel
              opening={opening}
              seatBoard={seatBoard}
              onDecisionVisibilityChange={onDecisionVisibilityChange}
            />
          )}
          {landDecision !== null && (
            <LandDecisionPanel
              key={landDecision.point}
              {...landDecision}
              seatBoard={seatBoard}
              actor={viewSeat}
              interactive={decisionScrollInteractive}
              onChoose={(command) => act({ type: "chooseLand", command })}
              onDecisionVisibilityChange={onDecisionVisibilityChange}
            />
          )}
          {quickLook !== null && (
            <div hidden={!quickLookAvailable}>
              <CityQuickLook city={seatBoard.cities[quickLook.tileIndex]} seats={seatBoard.seats} />
            </div>
          )}
          <div hidden={resourcePanelsHidden}>
            {opening === null && !gameOver && resourceTab === "treasures" && (
              <TreasurePanel
                treasures={selfPlayer.treasures}
                hidden={!treasureTabVisible || bookLearning.book !== null}
                inert={peeking}
                onReadBook={bookLearning.openBook}
              />
            )}
            {heroTabVisible && (
              <HeroResourcePanel
                heroes={selfPlayer.heroes}
                heroId={selectedHeroId}
                round={snapshot.round}
                onSelectHero={setSelectedHeroId}
                play={jinnang?.hand}
                dismissal={dismissal}
                hidden={
                  resourcePanelsHidden ||
                  resourceContentCovered ||
                  jinnangAction?.skillCard !== undefined
                }
                inert={peeking || connDown}
              />
            )}
            {!peeking && bookLearning.book !== null && (
              <SkillBookLearnPanel
                book={bookLearning.book}
                learnerHeroIds={bookLearning.learnerHeroIds}
                learnerHeroId={bookLearning.learnerHeroId}
                unavailableReason={bookLearning.unavailableReason}
                onSelect={bookLearning.selectLearner}
              />
            )}
            {jinnangAction?.targetCard !== undefined && (
              <JinnangTargetReading {...jinnangAction.targetCard} detail={jinnangAction.detail} />
            )}
            {showHandRack && (
              <HandZone inert={peeking}>
                <HandRack
                  ref={handRack}
                  key={`${selfSeat}:${selfPlayer.id}`}
                  hand={hand}
                  detailKey={rackInspection?.key ?? null}
                  onInspect={setRackInspection}
                  playWindow={jinnang?.hand}
                />
              </HandZone>
            )}
          </div>
          {responding && (
            <div className="reaction-response">
              <ReactionAnnouncement
                text={reaction.notice.text}
                range={reaction.notice.range}
                pending={awaitingReactionReceipt}
                onMinimize={minimizeReaction}
              />
              <fieldset className="m-0 min-w-0 border-0 p-0" disabled={reactionLocked}>
                <HandRack
                  key={reactionScope}
                  hand={reactionCards}
                  detailKey={responseInspection?.key ?? null}
                  onInspect={setResponseInspection}
                  reaction={reaction.hand}
                />
              </fieldset>
              {reaction.hand.selection !== null && (
                <JinnangReading cardId={reaction.hand.selection.cardId} />
              )}
            </div>
          )}
          {shownSettlement !== null &&
            eventPane?.kind !== "settlement" &&
            eventPane?.kind !== "exploration" &&
            !preparing &&
            !peeking && <CitySettlementPanel readout={shownSettlement} seatBoard={seatBoard} />}
        </MatchPanel>
        <div id="scroll-layer" className="pointer-events-none absolute inset-0">
          {!preparing && !waitForReaction && dialogPeek.priorityReady && (
            <DecisionScrollLayer
              seatView={seatView}
              seatBoard={seatBoard}
              players={players}
              interactive={decisionScrollInteractive}
              bankruptcyReady={bankruptcyReady}
              act={act}
              onDecisionVisibilityChange={
                opening === null && !ownerTrade && landDecision === null
                  ? onDecisionVisibilityChange
                  : undefined
              }
            />
          )}
        </div>
        {!gameOver && warlordsOpen && (
          <WarlordsOverview
            warlords={warlords}
            seatBoard={tokenBoard}
            selfSeat={selfSeat}
            activeSeat={activeSeat}
            round={snapshot.round}
            onClose={closeWarlords}
          />
        )}
        {warlordsInspection && (
          <DialogPeekInspection.Provider value={closeWarlordsInspection}>
            <WarlordsOverview
              warlords={warlords}
              seatBoard={tokenBoard}
              selfSeat={selfSeat}
              activeSeat={activeSeat}
              round={snapshot.round}
              onClose={closeWarlordsInspection}
            />
          </DialogPeekInspection.Provider>
        )}
        {!gameOver && rackInspection !== null && (
          <JinnangDetailSheet
            cardId={rackInspection.cardId}
            unavailableReason={rackInspection.unavailableReason}
            onClose={closeRackInspection}
          />
        )}
        {responding && responseInspection !== null && (
          <JinnangDetailSheet
            cardId={responseInspection.cardId}
            unavailableReason={responseInspection.unavailableReason}
            onClose={() => setResponseInspection(null)}
          />
        )}
        {!gameOver && settingsOpen && (
          <SettingsDialog
            onClose={closeSettings}
            onOpenWarReport={openWarReport}
            warReport={
              warReportOpen && (
                <WarReportDrawer report={warReport} warlords={warlords} onClose={closeWarReport} />
              )
            }
            onGoHome={goHome}
            onCaptureDiagnostic={checkpointGameDiagnostics}
          />
        )}
        {!preparing && !gameOver && <PeekModal selfSeat={selfSeat} />}
        <RotateHintOverlay />
      </div>
      {connDown && <MatchConnectionOverlay onReconnect={reconnect} onExit={goHome} />}
    </>
  );
  return <DialogPeekContext.Provider value={dialogPeek.context}>{game}</DialogPeekContext.Provider>;
}
