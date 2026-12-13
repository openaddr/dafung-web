// 顶栏、左侧沙盘、右侧资源与操作共享同一局的座位视图。
// 地图与席位的点击统一交给玩家意图，弹层沿用局内返回栈。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BoardView } from "@app/components/board/BoardView";
import { heldSkillCardState } from "@app/components/card/held-skill-card-state";
import { useGameStore, useStablePlayers, type GameSnapshot } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { getController, getControllerContext } from "@app/controllers/registry";
import { alignOnInput, type GameController } from "@app/controllers/controller";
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
import { heldSkillOf } from "@dafung/core/engine/held-skills";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { AwaitingDuel, finishDuelSigns } from "@app/fx/DuelSignsOverlay";
import { LatestDuelReceipt } from "./DuelReceipts";
import { FxLayer } from "@app/fx/FxLayer";
import { strikePlaque } from "@app/fx/city-strike";
import { useFxStore } from "@app/fx/fxStore";
import { confirmedFireWall, visiblePublicCards } from "@app/fx/public-cards";
import { usePendingMarchDraws } from "@app/fx/useMarch";
import { marchInspectionOf, type ArrivalContext } from "@app/fx/presentation";
import type { GameDiagnosticControl } from "@app/game-diagnostic-timeline";
import {
  checkpointGameDiagnostics,
  mountGameDiagnostics,
  observeGameDiagnosticControls,
} from "@app/game-diagnostics";
import { VERSION } from "../../../version";
import { HandRack, JinnangDetailSheet, type RackInspection } from "./HandRack";
import { HandZone } from "./HandZone";
import { SkillReading, SkillResourcePanel } from "./SkillResourcePanel";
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
import { BroadcastStatus } from "./BroadcastLine";
import { useBroadcastReading } from "./broadcast-reading";
import { RecentBroadcastPanel } from "./RecentBroadcastPanel";
import { LandDecisionPanel } from "./LandDecisionPanel";
import { RoundSkillDraftPanel } from "./RoundSkillDraftPanel";
import { TreasureTradePanel, TreasureTradeWaiting } from "./TreasureTradePanel";
import { useJinnangPlay } from "./jinnang-play";
import { pindianAnnouncement, reactionDiagnostics, useReactionPlay } from "./reaction-play";
import { NoticeBanner } from "./NoticeBanner";
import { WaitingBar } from "./WaitingBar";
import { WarReportDrawer } from "./WarReportDrawer";
import { PeekModal } from "./PeekModal";
import { DecisionScrollLayer } from "./scroll/DecisionScrollLayer";
import { decisionScrollOf } from "./scroll/scroll-decision";
import {
  DialogPeekContext,
  DialogPeekDecision,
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

/** 主动查阅或减动时揭晓。保留上回合的明细不跳过后续的决胜拼点。 */
function inspectDuel(): void {
  const { victoryPresentation, pendingDuels } = useFxStore.getState();
  if (victoryPresentation?.phase !== "prelude" || !victoryPresentation.hasDuel) return;
  if (pendingDuels.length > 0) useFxStore.setState({ pendingDuels: [] });
  finishDuelSigns();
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
  const { snapshot, interactive, seat: viewSeat, autopilotOn, treasure, decisionPoint } = seatView;
  // 本座位动作在途(「行军中…」提示源):与 interactive 同拍由控制器写入,
  // WaitingBar 与按钮同源消费——亮一起亮、灰一起灰。
  const selfPresenting = useGameStore((s) => s.selfPresenting);
  const hint = useGameStore((s) => s.hint);
  const hintLevel = useGameStore((s) => s.hintLevel);
  useEffect(() => {
    const resumeBoard = () => controller.resumeBoard();
    document.addEventListener("visibilitychange", resumeBoard);
    return () => document.removeEventListener("visibilitychange", resumeBoard);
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
  const pendingDraws = usePendingMarchDraws(selfPlayer.id);
  const visibleHand = useMemo(
    () => (pendingDraws === 0 ? hand : hand.slice(0, -pendingDraws)),
    [hand, pendingDraws],
  );
  const activeSeat = snapshot.phase === "Playing" ? snapshot.activeIndex : null;
  const liveWindow = snapshot.pendingReaction?.view;
  const victoryPrelude = useFxStore(({ victoryPresentation }) =>
    victoryPresentation?.phase === "prelude" && victoryPresentation.gameId === snapshot.gameId
      ? victoryPresentation
      : null,
  );
  const duelPrelude = victoryPrelude?.hasDuel === true;
  const verdictPending = useFxStore((s) => s.pendingDuels.length > 0);
  // 决胜在判词拍揭晓。直接判胜要等本回合的退场、燃烧和归账交给画卷。
  const winnerPending = victoryPrelude !== null && (!duelPrelude || verdictPending);
  // 画卷接管前保留当前资源页和查阅入口，实际操作权始终取座位副本。
  const gameOver = snapshot.phase === "GameOver" && victoryPrelude === null;
  const scrollDecision = decisionScrollOf(seatView);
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
    seatView.capital !== null || treasure !== null || landOptions !== null || roundSkill !== null
      ? decisionPoint
      : (scrollDecision?.decisionPoint ?? null);
  const act = useCallback(
    (intent: SeatIntent) => controller.dispatchIntent(intent, decisionPoint),
    [controller, decisionPoint],
  );
  const { pending } = controller.diagnosticInteraction;
  const {
    identity: reactionIdentity,
    scope: reactionScope,
    window: reaction,
    awaitingReceipt: awaitingReactionReceipt,
  } = useReactionPlay(seatView, board, act, controller, pending);
  const panelContent = useRef<HTMLDivElement>(null);
  const responseRack = useRef<HTMLElement>(null);
  const responseKey =
    reactionScope === null ? null : JSON.stringify([reactionScope, decisionPoint, hand]);
  const savedResponse = useRef<{
    key: string;
    scrollTop: number;
    handIndex: string | undefined;
  } | null>(null);
  const [response, setResponse] = useState<{ scope: string; opened: boolean } | null>(null);
  const [responseInspection, setResponseInspection] = useState<RackInspection | null>(null);
  // 连续询问沿用已展开的操作区。暂收只对原窗有效。
  const responding = reaction !== null && response?.opened === true;
  const waitForReaction = responding || awaitingReactionReceipt;
  const minimizeReaction = useCallback(() => {
    if (reactionScope === null || responseKey === null || awaitingReactionReceipt) return;
    const viewport = panelContent.current;
    const rack = responseRack.current;
    if (viewport === null || rack === null) throw new Error("暂收响应窗缺少右栏牌架");
    // 激活减号时焦点已经离开牌架，沿用同一响应窗最后聚焦的牌位。
    savedResponse.current = {
      key: responseKey,
      scrollTop: viewport.scrollTop,
      handIndex:
        savedResponse.current?.key === responseKey ? savedResponse.current.handIndex : undefined,
    };
    setResponse({ scope: reactionScope, opened: false });
    setResponseInspection(null);
  }, [reactionScope, responseKey, awaitingReactionReceipt]);
  useLayoutEffect(() => {
    if (reactionScope === null && !awaitingReactionReceipt) setResponse(null);
    setResponseInspection(null);
  }, [reactionScope, awaitingReactionReceipt]);
  useDialogStackSlot(responding && !connDown, false, minimizeReaction);
  const reactionVisible = reaction !== null && !connDown && !preparing;
  const showReactionEntry = reactionVisible && (!responding || responseInspection !== null);
  const reactionDeadline = reaction === null ? null : reaction.deadlineAt;
  const reactionExpired = useReactionExpired(reactionDeadline);
  const reactionLocked = reactionExpired || reaction?.action.locked === true;
  const gameDialogOpen = useGameDialogOpen();
  // 本席的必答决策点优先于查阅，轮首选技时多席同时持有各自的决策点。
  const priority = !waitForReaction && !autopilotOn ? decisionKey : null;
  const dialogPeek = useGameDialogPeek({
    enabled: !gameOver || responding,
    priority,
    responding: waitForReaction,
    accessory: showReactionEntry,
    panelRef: panelContent,
  });
  const { peeking, minimized, readingSuspended, suspendReading } = dialogPeek;
  const [warlordsOpen, setWarlordsOpen] = useState(false);
  const [warlordsInspection, setWarlordsInspection] = useState(false);
  const [locatedSeat, setLocatedSeat] = useState<number>();
  const locateSeat = useCallback(
    (seat: number) => setLocatedSeat((current) => (current === seat ? undefined : seat)),
    [],
  );
  const openWarlords = useCallback(() => {
    if (responding) return;
    controller.alignMarches();
    controller.alignStrikes();
    inspectDuel();
    if (peeking) setWarlordsInspection(true);
    else setWarlordsOpen(true);
  }, [controller, peeking, responding]);
  const closeWarlords = useCallback(() => setWarlordsOpen(false), []);
  const closeWarlordsInspection = useCallback(() => setWarlordsInspection(false), []);
  const parkedDecision = priority !== null && peeking;
  // 行军接管的棋子:fxStore.marching → BoardView.skipTokenIds,
  // 行军期间 React 声明式定位让位给 useMarch 的逐段命令式动画。
  const marching = useFxStore((s) => s.marching);
  const marchStage = useFxStore((s) => s.marchReadout?.stage);
  const exploration = useFxStore((s) => s.treasureExploration);
  const jinnang = useJinnangPlay(seatView, act);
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
  const tradeReady = !preparing && !peeking && visitor !== null;
  const ownerTrade = treasure !== null && decisionPoint !== null && !autopilotOn;
  const showOwnerTrade = !waitForReaction && tradeReady && ownerTrade && dialogPeek.priorityReady;
  const waitingCity =
    tradeReady &&
    !ownerTrade &&
    !waitForReaction &&
    visitTileIndex !== null &&
    (!settlingTrade || viewSeat !== snapshot.activeIndex)
      ? seatBoard.cities[visitTileIndex]
      : null;
  const landDecision =
    !preparing &&
    !autopilotOn &&
    !waitForReaction &&
    dialogPeek.priorityReady &&
    decisionPoint !== null &&
    landOptions !== null
      ? { point: decisionPoint, decision: landOptions }
      : null;
  const showLand = landDecision !== null && !parkedDecision;
  const draftReady =
    roundSkill !== null && !preparing && !waitForReaction && dialogPeek.priorityReady;
  const showRoundSkill = draftReady && !parkedDecision;
  const showPanelDecision = showOwnerTrade || showLand || showRoundSkill;
  const panelOccupied = waitForReaction || showPanelDecision;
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
  // 未选资源时，右栏正文展示实时播报。
  // 自动打开的牌架只属于本回合，玩家手动选择后由玩家收起。
  const [resource, setResource] = useState<ResourceTab | { turn: number } | null>(null);
  const resourceTab =
    resource === null || typeof resource === "string"
      ? resource
      : resource.turn === snapshot.turnNumber &&
          (snapshot.turnPhase === "AwaitingJinnang" ||
            snapshot.turnPhase === "AwaitingSkillSwap" ||
            (snapshot.turnPhase === "AwaitingReaction" &&
              snapshot.pendingReaction?.view.kind !== "march"))
        ? "jinnang"
        : null;
  const resourceOffsets = useRef(new Map<ResourceTab | "jinnang-target" | "skill-draft", number>());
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
  } = useCapitalPick({
    seatView,
    readOnly: peeking,
    keepInspection: minimized,
    act,
    preparing,
    interrupted: connDown || gameDialogOpen,
  });
  const quickLook = inspection ?? tileDetail;
  const resourcePanelsHidden = panelOccupied || quickLook !== null;
  const broadcastVisible =
    resourceTab === null && !resourcePanelsHidden && opening === null && !preparing;
  const broadcastActive = broadcastVisible && !gameDialogOpen && !connDown;
  const broadcastReading = useBroadcastReading(panelContent, broadcastActive);
  const rememberBroadcastScroll = broadcastReading.rememberScroll;
  const openReaction = useCallback(() => {
    if (
      !reactionVisible ||
      reactionLocked ||
      controller.seatView.decisionPoint !== decisionPoint ||
      reactionScope === null ||
      reactionDeadline === null ||
      performance.now() >= reactionDeadline
    )
      return;
    if (responding) {
      setResponseInspection(null);
      return;
    }
    rememberBroadcastScroll();
    suspendReading();
    setResponse({ scope: reactionScope, opened: true });
  }, [
    reactionVisible,
    reactionLocked,
    reactionScope,
    reactionDeadline,
    controller,
    decisionPoint,
    responding,
    rememberBroadcastScroll,
    suspendReading,
  ]);
  const quickTileIndex = quickLook?.tileIndex ?? null;
  const resourceScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (quickTileIndex === null && resourceScroll.current === null) return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("城池快查缺少右栏正文");
    if (quickTileIndex !== null) viewport.scrollTop = 0;
    else if (resourceScroll.current !== null) {
      if (!viewport.hasAttribute("data-broadcast-scroll"))
        viewport.scrollTop = resourceScroll.current;
      resourceScroll.current = null;
    }
  }, [quickTileIndex]);
  useLayoutEffect(() => {
    // 弹窗可能在本拍挂载，以提交后的栈为准。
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
    // 暂收后只接续同一窗、同一决策点和原手牌。连续开窗时从新公告读起。
    if (savedResponse.current?.key !== responseKey) savedResponse.current = null;
    if (!responding) return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("响应窗缺少右栏正文");
    const saved = savedResponse.current;
    savedResponse.current = null;
    viewport.scrollTop = saved === null ? 0 : saved.scrollTop;
    if (saved?.handIndex !== undefined) {
      const card = responseRack.current?.querySelector<HTMLButtonElement>(
        `[data-hand-index="${saved.handIndex}"]`,
      );
      if (!card) throw new Error(`响应窗缺少手牌位置 ${saved.handIndex}`);
      card.focus({ preventScroll: true });
    }
  }, [responding, responseKey]);
  const closeQuickLook = () => {
    if (quickLook === null) return;
    quickLook.onClose();
    if (peeking) dialogPeek.restore();
  };
  useDialogStackSlot(quickLook !== null && !panelOccupied, false, closeQuickLook);
  useLayoutEffect(() => {
    if (!minimized) {
      closeInspection();
      closeWarlordsInspection();
    }
  }, [minimized, closeInspection, closeWarlordsInspection]);

  const draftTab = jinnang?.action.skillCard === undefined ? "jinnang" : "skills";
  const targetingJinnang = jinnang?.action.targetCard !== undefined;
  const resourceView =
    targetingJinnang && resourceTab === "jinnang"
      ? "jinnang-target"
      : resourceTab === "skills" && jinnang?.action.skillCard !== undefined
        ? "skill-draft"
        : (resourceTab ?? "broadcast");
  const draftTargets = resourceTab === draftTab ? (jinnang?.targetStep ?? null) : null;
  const targets = waitForReaction ? null : draftTargets;
  const pickTarget = useCallback((id: number) => act({ type: "toggleTarget", id }), [act]);
  const cityTargeting = targets?.domain === "city";
  const seatTargeting = targets?.domain === "seat";
  const visibleLocatedSeat = !seatTargeting || peeking ? locatedSeat : undefined;
  const handleTileClick = (tileIndex: number) => {
    if (cityTargeting && !peeking) {
      pickTarget(tileIndex);
      return;
    }
    // 快查只交还此次查看的城格。停留或从其他面板返回时不打断后续行军。
    if (snapshot.phase === "Playing") {
      controller.alignTreasureExploration();
      tokenBoard.seats.forEach((player, seat) => {
        if (player.position === tileIndex) controller.alignMarch(seat);
      });
      if (strikePlaque(useFxStore.getState().strike, tileIndex) !== null) controller.alignStrikes();
    }
    if (quickLook === null && (peeking || snapshot.phase === "Playing")) {
      if (broadcastVisible) rememberBroadcastScroll();
      else {
        const viewport = panelContent.current;
        if (viewport === null) throw new Error("城池快查缺少右栏正文");
        resourceScroll.current = viewport.scrollTop;
      }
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
    controller.alignMarches();
    controller.alignStrikes();
    controller.alignTreasureExploration();
    inspectDuel();
    setWarReadOffset(warReport.at(-1)?.offset ?? -1);
    setWarReportOpen(true);
  }, [controller, warReport]);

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
  const changeResourceTab = (tab: ResourceTab) => {
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("资源入口缺少右栏正文");
    if (resourceView === "broadcast") rememberBroadcastScroll();
    else resourceOffsets.current.set(resourceView, viewport.scrollTop);
    setResource(resourceTab === tab ? null : tab);
  };
  useLayoutEffect(() => {
    if (resourceView === "broadcast") return;
    const viewport = panelContent.current;
    if (viewport !== null) viewport.scrollTop = resourceOffsets.current.get(resourceView) ?? 0;
  }, [resourceView]);
  const usableCard =
    jinnang?.hand.options.some((option) => option.handIndex !== undefined && option.available) ===
    true;
  const rackBreathe = resourceTab !== "jinnang" && !targetingJinnang && usableCard;
  // 首次挂载已在出牌阶段时沿用恢复的视图，不重放本回合开场。
  const evaluatedTurn = useRef(snapshot.phase === "Playing" ? snapshot.turnNumber : null);
  useLayoutEffect(() => {
    if (evaluatedTurn.current === snapshot.turnNumber || !jinnang?.hand.canSelect) return;
    // 出牌授权可与前一抉择卸载同拍到达。先恢复原查阅，按提交后的弹层栈判断一次。
    if (readingSuspended || gameDialogOpen !== hasOpenGameDialog()) return;
    evaluatedTurn.current = snapshot.turnNumber;
    if (!broadcastActive || broadcastReading.reading || peeking || !usableCard) return;
    rememberBroadcastScroll();
    setResource({ turn: snapshot.turnNumber });
  }, [
    snapshot.turnNumber,
    jinnang?.hand.canSelect,
    readingSuspended,
    gameDialogOpen,
    broadcastActive,
    broadcastReading.reading,
    peeking,
    usableCard,
    rememberBroadcastScroll,
  ]);

  const jinnangAction = (() => {
    if (jinnang === null || peeking || resourcePanelsHidden || opening !== null) return null;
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
  useDialogStackSlot(
    jinnangAction?.skillCard !== undefined && jinnangAction.canCancel,
    false,
    jinnangAction?.onCancel,
  );
  const spotlightOn =
    jinnangAction?.primaryAction != null &&
    jinnang?.hand.selected?.available === true &&
    !jinnang.hand.targeting;
  useEffect(() => {
    useFxStore.getState().setSpotlight(spotlightOn);
    return () => useFxStore.getState().setSpotlight(false);
  }, [spotlightOn]);
  const decisionScrollInteractive = interactive && !connDown && !peeking && !responding;
  const diagnosticCapital = diagnosticControl(
    !preparing && !peeking && selectableTiles !== undefined,
    !connDown && !autopilotOn && !pending,
  );
  const diagnosticJinnang = diagnosticControl(
    !preparing && jinnangAction !== null,
    jinnangAction?.primaryAction === null ? jinnangAction.canPass : interactive,
  );
  const diagnosticReaction = diagnosticControl(reactionVisible, !reactionLocked);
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
  const pendingStrikes = useFxStore((s) => s.strike.pending);
  const strikeFrame = useFxStore((s) => s.strike.frame);
  const reducedMotion = usePrefersReducedMotion();
  // 打开弹窗时交还当前飞牌，停留期间收到的新探宝照常揭晓。
  useLayoutEffect(() => {
    if (gameDialogOpen) controller.alignTreasureExploration();
  }, [controller, gameDialogOpen]);
  useLayoutEffect(() => {
    if (reducedMotion) useFxStore.getState().freezeBoardMotion();
  }, [reducedMotion]);
  useLayoutEffect(() => {
    if (!reducedMotion) return;
    if (duelPrelude) inspectDuel();
    else finishDuelSigns();
  }, [duelPrelude, reducedMotion]);
  const alignExploration =
    decisionPoint !== null &&
    seatView.decisionOptions != null &&
    !alignOnInput(seatView) &&
    !autopilotOn;
  useLayoutEffect(() => {
    // 出牌和落地选项不打断飞牌。实际草选或提交由控制器同拍收束。
    if (alignExploration || liveWindow !== undefined || reducedMotion)
      controller.alignTreasureExploration();
  }, [controller, alignExploration, exploration, liveWindow, reducedMotion]);
  const waitingSupply = useFxStore((s) => s.pendingSupplies.length > 0);
  const inspectingLanding = parkedDecision && landOptions !== null;
  useLayoutEffect(() => {
    if (inspectingLanding) controller.alignForInput();
  }, [controller, inspectingLanding]);
  useLayoutEffect(() => {
    if (seatTargeting) controller.alignMarches();
  }, [controller, seatTargeting]);
  useLayoutEffect(() => {
    if (reducedMotion && (marching.size > 0 || waitingSupply)) controller.alignMarches();
  }, [controller, reducedMotion, marching, waitingSupply]);
  useLayoutEffect(() => {
    if (reducedMotion) controller.alignStrikes("reduce");
  }, [controller, reducedMotion, pendingStrikes, pendingCards]);
  const { table: publicTable, frame: publicFrame } = visiblePublicCards(snapshot, playedCards);
  const fireWall = confirmedFireWall(publicTable);
  // 全范围免伤时没有城损回执。静摆原牌时沿用公告中的火源和空受击清单。
  const emptyFireWall = publicFrame?.enter === null && fireWall?.ids.length === 0;
  const showingTargets =
    publicFrame?.leaving !== true &&
    (liveWindow !== undefined ||
      !publicFrame?.strike ||
      emptyFireWall ||
      (strikeFrame?.strike === publicFrame.strike && strikeFrame.stage === "target"));
  const announcedTargets =
    !cityTargeting &&
    (publicTable?.kind === "jinnang" || publicTable?.kind === "skill") &&
    showingTargets &&
    (fireWall !== null ||
      publicTable.stage === "waiting" ||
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
    if (awaitingReactionReceipt)
      return (
        <div className="reaction-action-bar" role="status">
          正在提交…
        </div>
      );
    if (quickLook !== null) {
      const backLabel = {
        broadcast: "返回播报",
        jinnang: "返回锦囊",
        treasures: "返回珍宝",
        skills: "返回技能",
      }[resourceTab ?? "broadcast"];
      return (
        <CityQuickLookBack onBack={closeQuickLook}>
          {peeking ? (parkedDecision ? "返回抉择" : "返回弹窗") : backLabel}
        </CityQuickLookBack>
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
          key={decisionPoint}
          {...action}
          detail={targetCard === undefined ? detail : undefined}
          onPlay={play}
          onCancel={cancel}
        />
      );
    }
    return null;
  })();

  const showHandRack = opening === null && !gameOver && resourceView === "jinnang";
  const canRestoreHandFocus =
    showHandRack &&
    !resourcePanelsHidden &&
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
  const supplying = useFxStore(
    ({ marchReadout, pendingSupplies }) =>
      marchReadout?.stage === "arrived" &&
      marchReadout.supply !== undefined &&
      pendingSupplies.includes(marchReadout.supply),
  );
  const liveMarch =
    (snapshot.phase === "Playing" || victoryPrelude !== null) &&
    (inspectionMarch !== null ||
      marchStage === "moving" ||
      marchStage === "inspection" ||
      supplying);
  const showMarch =
    liveMarch ||
    (snapshot.phase === "Playing" && marchStage === "arrived" && snapshot.turnPhase !== "Roll");
  const resourceMarch = resourceTab !== null && !resourcePanelsHidden && !preparing && showMarch;
  const showMarchProgress = resourceMarch || (showLand && marching.has(selfPlayer.id));
  // 已确认的本席回到原资源页，等待其余席选定的回执仍留在上沿。
  const showRoundWait =
    !resourcePanelsHidden &&
    seatView.roundSkillDraft !== null &&
    seatView.roundSkillDraft.confirmedSkillId !== null;
  const waitingForTrade =
    waitingCity !== null &&
    visitor !== null &&
    landing !== null &&
    !resourcePanelsHidden &&
    opening === null;
  const broadcastStatus = (() => {
    if (waitingForTrade)
      return (
        <TreasureTradeWaiting
          city={waitingCity}
          visitor={visitor}
          landing={landing}
          settling={settlingTrade}
        />
      );
    if (showMarchProgress) return <MarchPanel snapshot={snapshot} board={board} />;
    if (!broadcastVisible && !showRoundWait) return null;
    const view = snapshot.pendingReaction?.view;
    if (view?.kind === "pindian") {
      const { subject, range } = pindianAnnouncement(view, (seat) => seatBoard.seats[seat].guohao);
      return (
        <BroadcastStatus
          seat={seatBoard.seats[view.userSeat]}
          title={`${subject} · 等待响应`}
          secondary={range}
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
            response === undefined ? undefined : `站住则${negatesRoot ? "原计作废" : "原计恢复"}`
          }
          testId={TESTIDS.publicReactionStatus}
        />
      );
    }
    if (liveMarch) return <MarchPanel snapshot={snapshot} board={board} />;
    if (snapshot.phase === "Playing" && snapshot.turnPhase === "Roll")
      return (
        <BroadcastStatus seat={snapshot.players[snapshot.activeIndex]} title="自动掷骰行军…" />
      );
    return (
      <WaitingBar
        snapshot={snapshot}
        interactive={interactive}
        selfPresenting={selfPresenting}
        viewSeat={viewSeat}
        online={online}
      />
    );
  })();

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
            showReactionEntry ? (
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
            winner={snapshot.isOver && !winnerPending ? snapshot.winner : null}
            locatedSeat={visibleLocatedSeat}
            onLocateSeat={locateSeat}
            targets={seatTargets}
            announcedSeats={
              announcedTargets?.kind === "seat"
                ? announcedTargets.ids
                : announcedTargets?.fireWall?.ownerSeats
            }
          />
        </GameTopBar>
        <section id="board-wrap" className="board-area" aria-label="沙盘" inert={responding}>
          <BoardView
            board={board}
            seatBoard={tokenBoard}
            onFirstPaint={onFirstPaint}
            viewSeat={selfPlayer.id}
            onTileClick={
              !panelOccupied || (cityTargeting && !peeking) ? handleTileClick : undefined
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
            announcedCities={announcedTargets?.kind === "city" ? announcedTargets : undefined}
            fireWallResult={
              !cityTargeting &&
              !seatTargeting &&
              liveWindow === undefined &&
              strikeFrame?.strike.fireSource
                ? strikeFrame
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
          {liveWindow?.kind === "pindian" && liveWindow.preview.kind === "victory" && (
            <div className="duel-live">
              <AwaitingDuel rolls={liveWindow.preview.rolls} board={seatBoard} />
              <LatestDuelReceipt board={seatBoard} />
            </div>
          )}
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
          context={
            <>
              <div className="match-panel-cards" />
              {(showLand || showOwnerTrade) && !showMarchProgress && landing !== null ? (
                <MarchPanel snapshot={snapshot} board={board} arrival={landing} />
              ) : broadcastVisible || showMarchProgress || waitingForTrade || showRoundWait ? (
                <div className="match-panel-broadcast-status" role="status" aria-label="事件播报">
                  {broadcastStatus}
                </div>
              ) : null}
            </>
          }
          contentRef={panelContent}
          broadcast={
            broadcastVisible
              ? {
                  onScroll: rememberBroadcastScroll,
                  onReturnToLatest:
                    broadcastActive && broadcastReading.reading
                      ? broadcastReading.returnToLatest
                      : undefined,
                }
              : undefined
          }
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
            opening === null &&
            !gameOver && (
              <div hidden={panelOccupied}>
                <PileButtons
                  inert={peeking || quickLook !== null}
                  player={selfPlayer}
                  handCount={visibleHand.length}
                  resourceTab={resourceTab}
                  breathe={rackBreathe}
                  skillReady={jinnang?.skillReady === true}
                  onResourceTabChange={changeResourceTab}
                />
              </div>
            )
          }
        >
          {broadcastVisible && (
            <RecentBroadcastPanel
              store={controller.broadcasts}
              seatBoard={seatBoard}
              expandedAction={broadcastReading.expandedAction}
              onExpandedActionChange={(id, open, { march, strike, duel }) => {
                broadcastReading.changeExpandedAction(id, open);
                if (!open) return;
                controller.alignTreasureExploration();
                if (march) controller.alignMarch(march.seat, march.turn);
                if (strike) controller.alignStrikes();
                if (duel) inspectDuel();
              }}
              onLayout={broadcastReading.restore}
            />
          )}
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
                march={showMarch ? <MarchPanel snapshot={snapshot} board={board} /> : null}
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
                city={seatBoard.cities[quickLook.tileIndex]}
                seats={seatBoard.seats}
                round={snapshot.round}
              />
            </div>
          )}
          <div hidden={resourcePanelsHidden}>
            {opening === null && !gameOver && resourceTab === "treasures" && (
              <TreasurePanel
                treasures={selfPlayer.treasures}
                hidden={resourcePanelsHidden}
                inert={peeking}
              />
            )}
            {opening === null && !gameOver && (
              <SkillResourcePanel
                key={selfSeat}
                heldSkills={selfPlayer.heldSkills}
                round={snapshot.round}
                play={
                  jinnang === null
                    ? undefined
                    : {
                        ...jinnang.hand,
                        onSelect: (option) => {
                          const viewport = panelContent.current;
                          if (viewport === null) throw new Error("技能牌架缺少右栏正文");
                          resourceOffsets.current.set("skills", viewport.scrollTop);
                          resourceOffsets.current.delete("skill-draft");
                          jinnang.hand.onSelect(option);
                        },
                      }
                }
                hidden={
                  resourceTab !== "skills" ||
                  resourcePanelsHidden ||
                  jinnangAction?.skillCard !== undefined
                }
                inert={peeking || connDown}
              />
            )}
            {jinnangAction?.skillCard !== undefined && (
              <SkillReading
                {...heldSkillCardState(
                  heldSkillOf(selfPlayer, jinnangAction.skillCard.skillId),
                  snapshot.round,
                )}
                selected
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
                  hand={visibleHand}
                  detailKey={rackInspection?.key ?? null}
                  skillSwapUnavailable={snapshot.skillSwapUnavailable}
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
              <fieldset
                className="m-0 min-w-0 border-0 p-0"
                disabled={reactionLocked}
                onFocus={({ target }) => {
                  if (responseKey === null || !(target instanceof HTMLButtonElement)) return;
                  const { handIndex } = target.dataset;
                  if (handIndex !== undefined)
                    savedResponse.current = { key: responseKey, handIndex, scrollTop: 0 };
                }}
              >
                <HandRack
                  ref={responseRack}
                  key={reactionScope}
                  hand={hand}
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
        </MatchPanel>
        <div id="scroll-layer" className="pointer-events-none absolute inset-0">
          {!preparing && !waitForReaction && dialogPeek.priorityReady && (
            <DecisionScrollLayer
              seatView={seatView}
              scrollDecision={scrollDecision}
              seatBoard={seatBoard}
              players={players}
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
