// 左翼座次、中央沙盘、右翼操作共享同一局的座位视图。
// 地图与席位的点击统一交给玩家意图，弹层沿用局内返回栈。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@base-ui/react/button";
import { useStore } from "zustand";
import { Tabs } from "@base-ui/react/tabs";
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
import { SKILL_SWAP_CARD } from "@dafung/core/engine/jinnang";
import { formatMoney } from "@dafung/core/engine/money";
import { Theme } from "@dafung/core/engine/theme";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { finishDuelSigns } from "@app/fx/DuelSignsOverlay";
import { LiveDuel } from "./DuelReceipts";
import { pendingCities } from "@app/fx/city-strike";
import { useFxStore } from "@app/fx/fxStore";
import { formatBroadcastNotice } from "@app/fx/broadcast-notice";
import { visibleStrikeAction, visibleWarReport } from "@app/fx/recent-broadcast";
import { visibleTradePlayers } from "@app/fx/settlement-reading";
import { confirmedFireWall, visiblePublicCards } from "@app/fx/public-cards";
import { syncMarchPosition, usePendingMarchDraws } from "@app/fx/useMarch";
import { marchInspectionOf, type ArrivalContext } from "@app/fx/presentation";
import type { GameDiagnosticControl } from "@app/game-diagnostic-timeline";
import {
  checkpointGameDiagnostics,
  mountGameDiagnostics,
  observeGameDiagnosticControls,
} from "@app/game-diagnostics";
import { VERSION } from "../../../version";
import {
  HandRack,
  JinnangDetailSheet,
  type HandRackHandle,
  type HandRackPosition,
  type RackInspection,
} from "./HandRack";
import { HandZone } from "./HandZone";
import { SkillReading, SkillResourcePanel } from "./SkillResourcePanel";
import { TreasurePanel } from "./TreasurePanel";
import { ReactionAnnouncement, ReactionBanner, useReactionReminder } from "./ReactionBanner";
import { ReactionEntry, useReactionExpired } from "./ReactionCountdown";
import { MatchHeading } from "./MatchHeading";
import { MatchPanel } from "./MatchPanel";
import { MarchPanel, pendingMarchOrder } from "./MarchPanel";
import { SeatRail } from "./SeatRail";
import { WarlordsOverview } from "./WarlordsOverview";
import { CityQuickLook, CityQuickLookBack } from "./CityQuickLook";
import { PileButtons, type ResourceTab } from "./PileButtons";
import { SettingsDialog } from "./SettingsDialog";
import { BackgroundMusic } from "@app/fx/BackgroundMusic";
import {
  ActionBar,
  ActionReading,
  JinnangReading,
  JinnangTargetReading,
  ReturnToDraft,
} from "./ActionBar";
import { CapitalPickPanel } from "./CapitalPickPanel";
import { BroadcastStatus } from "./BroadcastLine";
import { useBroadcastReading } from "./broadcast-reading";
import { RecentBroadcastPanel } from "./RecentBroadcastPanel";
import { RoundIncome } from "./CitySettlementPanel";
import { LandDecisionPanel, landReceipt } from "./LandDecisionPanel";
import { RoundSkillDraftPanel } from "./RoundSkillDraftPanel";
import { TreasureTradePanel, TreasureTradeWaiting } from "./TreasureTradePanel";
import { useJinnangPlay } from "./jinnang-play";
import { pindianAnnouncement, reactionDiagnostics, useReactionPlay } from "./reaction-play";
import { NoticeBanner } from "./NoticeBanner";
import { WaitingBar } from "./WaitingBar";
import { WarReportDrawer } from "./WarReportDrawer";
import { JinnangPilesDialog } from "./JinnangPilesDialog";
import { PeekModal } from "./PeekModal";
import { DecisionScrollLayer } from "./scroll/DecisionScrollLayer";
import { ConfirmDialog } from "./scroll/ConfirmDialog";
import { decisionScrollOf } from "./scroll/scroll-decision";
import {
  DialogPeekContext,
  DialogPeekDecision,
  DialogPeekInspection,
  hasOpenGameDialog,
  useDialogStackSlot,
  useGameDialogOpen,
  useScreenBack,
} from "@app/hooks/dialog-stack";
import { RestoreGameDialog, useGameDialogPeek } from "./dialog-peek";
import { useCapitalBoard, useCapitalPick } from "./useCapitalPick";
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
  const capitalBoard = useCapitalBoard(seatView);
  const players = useStablePlayers(capitalBoard.players);
  const seatBoard = useMemo(() => readSeatBoard(players, map), [players, map]);
  const progress = useFxStore((s) => s.progress);
  const pendingSeatChanges = useFxStore((s) => s.pendingSeatChanges);
  // 决策始终用权威城况。落「据」印前，沙盘与名下城池仍按进驻前显示。
  const visiblePlayers = useMemo(() => {
    if (!progress) return players;
    const purchases = pendingSeatChanges.flatMap(({ seq, seat, purchase }) =>
      purchase && seq > progress.seq ? [{ seat, ...purchase }] : [],
    );
    if (!purchases.length) return players;
    return players.map((player, seat) => {
      const pending = purchases.filter((row) => row.seat === seat);
      if (!pending.length) return player;
      return {
        ...player,
        cash: pending[0].cashBefore,
        properties: player.properties.filter(
          (city) => !pending.some((row) => row.propertyId === city.propertyId),
        ),
      };
    });
  }, [players, progress, pendingSeatChanges]);
  const { board } = map;
  const inspectionMarch = marchInspectionOf(snapshot);
  const inspectionSeat = inspectionMarch?.seat;
  const inspectionTile = inspectionMarch?.tileIndex;
  const tokenBoard = useMemo(() => {
    const visible = visiblePlayers === players ? seatBoard : readSeatBoard(visiblePlayers, map);
    if (inspectionSeat === undefined || inspectionTile === undefined) return visible;
    return {
      ...visible,
      seats: visible.seats.map((seat, index) =>
        index === inspectionSeat ? { ...seat, position: inspectionTile } : seat,
      ),
    };
  }, [seatBoard, visiblePlayers, players, map, inspectionSeat, inspectionTile]);
  // 挂载时已入座;座位缺位表示快照与座位表不一致,直取使接线错误暴露。
  const selfPlayer = players[selfSeat];
  const { warlords: publicSeats, hand } = useMemo(
    () => readSeatDetails(visiblePlayers, selfSeat),
    [visiblePlayers, selfSeat],
  );
  const playback = useFxStore((s) => s.strike);
  const warlords = useMemo(
    () => visibleTradePlayers(publicSeats, playback),
    [publicSeats, playback],
  );
  const pendingDraws = usePendingMarchDraws(selfPlayer.id);
  const visibleHand = useMemo(
    () => (pendingDraws === 0 ? hand : hand.slice(0, -pendingDraws)),
    [hand, pendingDraws],
  );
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
  // 终局已交付，查看统计和再战都在本机完成，无需等待房间重新连通。
  const connectionBlocked = connDown && !gameOver;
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
    treasure !== null || landOptions !== null || roundSkill !== null
      ? decisionPoint
      : (scrollDecision?.decisionPoint ?? null);
  const act = useCallback(
    (intent: SeatIntent) => {
      const result = controller.dispatchIntent(intent, decisionPoint);
      if (
        result.status === "draft" &&
        (intent.type === "selectCard" || intent.type === "selectSkill")
      ) {
        // 控制器已对齐上次城损，只撤去其回执，保留其他待归账的收支。
        const { strike } = useFxStore.getState();
        if (strike.frame?.aligned) useFxStore.setState({ strike: { ...strike, frame: null } });
      }
      return result;
    },
    [controller, decisionPoint],
  );
  const [savedRack, setSavedRack] = useState<{
    card: RackInspection;
    scope: string;
    hand: readonly string[];
    submitted?: number;
  } | null>(null);
  const answer = (intent: SeatIntent) => {
    const result = act(intent);
    const selected = seatView.reaction?.selectedCard;
    if (savedRack && intent.type === "confirm" && selected && result.status === "submitted")
      setSavedRack((saved) => saved && { ...saved, submitted: selected.handIndex });
    return result;
  };
  const { pending } = controller.diagnosticInteraction;
  const {
    identity: reactionIdentity,
    scope: reactionScope,
    window: reaction,
    awaitingReceipt: awaitingReactionReceipt,
  } = useReactionPlay(seatView, seatBoard, answer, controller, pending);
  const panelContent = useRef<HTMLDivElement>(null);
  const responseRack = useRef<HandRackHandle>(null);
  const responsePosition = useRef<HandRackPosition | null>(null);
  const responseKey =
    reaction === null
      ? null
      : JSON.stringify([reactionScope, decisionPoint, hand, reaction.hand.playable]);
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
  }, [reactionScope, awaitingReactionReceipt]);
  const reactionVisible = reaction !== null && !connDown && !preparing;
  const showReactionEntry = reactionVisible && (!responding || responseInspection !== null);
  const reactionDeadline = reaction === null ? null : reaction.deadlineAt;
  const reactionExpired = useReactionExpired(reactionDeadline);
  const reactionLocked = reactionExpired || reaction?.action.locked === true;
  useDialogStackSlot(responding && reactionVisible, false, () => {
    if (reactionLocked) return;
    if (reaction?.hand.selection != null) act({ type: "cancel" });
    else minimizeReaction();
  });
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
  const [warlordsOpen, setWarlordsOpen] = useState<{ initialSeat: number | null } | null>(null);
  const [warlordsInspection, setWarlordsInspection] = useState<{
    initialSeat: number | null;
  } | null>(null);
  const [locatedSeat, setLocatedSeat] = useState<number>();
  // 破产后副本仍保留出局格供退场使用，不再作为沙盘与题头的定位。
  if (locatedSeat !== undefined && players[locatedSeat].isBankrupt) setLocatedSeat(undefined);
  const [roundInHeading, setRoundInHeading] = useState(false);
  const locateSeat = useCallback(
    (seat: number) => {
      syncMarchPosition(players[seat].id);
      setLocatedSeat((current) => (current === seat ? undefined : seat));
    },
    [players],
  );
  const inspectWarlords = useCallback(
    (seat: number | null) => {
      if (seat === null) controller.alignMarches();
      else controller.alignMarch(seat);
      controller.alignStrikes();
    },
    [controller],
  );
  const openWarlords = useCallback(
    (initialSeat: number | null) => {
      inspectWarlords(initialSeat);
      if (peeking) setWarlordsInspection({ initialSeat });
      else setWarlordsOpen({ initialSeat });
    },
    [inspectWarlords, peeking],
  );
  const closeWarlords = useCallback(() => setWarlordsOpen(null), []);
  const openOverview = useCallback(() => openWarlords(null), [openWarlords]);
  const closeWarlordsInspection = useCallback(() => setWarlordsInspection(null), []);
  const parkedDecision = priority !== null && peeking;
  // 行军接管的棋子:fxStore.marching → BoardView.skipTokenIds,
  // 行军期间 React 声明式定位让位给 useMarch 的逐段命令式动画。
  const marching = useFxStore((s) => s.marching);
  const marchStage = useFxStore((s) => s.marchReadout?.stage);
  const exploration = useFxStore((s) => s.treasureExploration);
  const jinnang = useJinnangPlay(seatView, board, seatBoard, act);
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
  const tradeReady = !preparing && (!peeking || settlingTrade) && visitor !== null;
  const ownerTrade = treasure !== null && decisionPoint !== null && !autopilotOn;
  const showOwnerTrade = !waitForReaction && tradeReady && ownerTrade && dialogPeek.priorityReady;
  const waitingCity =
    tradeReady &&
    !ownerTrade &&
    !waitForReaction &&
    visitTileIndex !== null &&
    (!settlingTrade || viewSeat !== snapshot.activeIndex || peeking)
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
  // 菜单内的查阅窗口沿用同一层设置。
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [query, setQuery] = useState<"report" | "piles" | null>(null);
  // 已打开的战报也等判词。保留公开行号，未读数和跟读位置随同一条目更新。
  const reportEntries = useMemo(() => {
    const entries = readWarReport(snapshot.log);
    return winnerPending
      ? entries.filter(({ offset }) => snapshot.log[offset].category !== "victory")
      : entries;
  }, [snapshot.log, snapshot.logCount, winnerPending]);
  // 权威手牌和决策始终取最新副本。席位格与读屏只提前交还需要即时操作的本席。
  const railPlayers = useMemo(() => {
    if (capitalBoard.capitals || !progress || !pendingSeatChanges.length) return warlords;
    return warlords.map((player, seat) => {
      if (seat === selfSeat && (pendingDraws > 0 || (decisionPoint !== null && !autopilotOn)))
        return player;
      let { jinnangHandCount, cash } = player;
      for (const change of pendingSeatChanges) {
        if (change.seq <= progress.seq || change.seat !== seat) continue;
        // 同席额外回合已交还旧摸牌，仍在途的行军会话只扣下一段未揭晓的牌。
        if (!progress.marching || progress.seat !== seat) jinnangHandCount -= change.hand;
        cash -= change.cash;
      }
      return { ...player, jinnangHandCount, cash };
    });
  }, [
    capitalBoard.capitals,
    progress,
    pendingSeatChanges,
    warlords,
    selfSeat,
    decisionPoint,
    autopilotOn,
    pendingDraws,
  ]);
  const groups = useStore(controller.broadcasts);
  const logFailure = controller instanceof OnlineController ? controller.publicLogFailure : null;
  // 事件先到时，同一实际回合内也可能还有新的收付没有写到战报。
  const reportWaiting = useMemo(() => {
    if (query !== "report") return false;
    let seq = -1;
    for (let i = snapshot.log.length - 1; i >= 0; --i) {
      const records = snapshot.log[i].broadcast;
      if (records !== undefined) {
        seq = records.at(-1)!.seq;
        break;
      }
    }
    return groups.some((group) => group.actions.some((action) => action.lastSeq > seq));
  }, [query, snapshot.log, groups]);
  const warReport = useMemo(
    () => visibleWarReport(reportEntries, snapshot.log, groups, playback, progress),
    [reportEntries, snapshot.log, groups, playback, progress],
  );
  const [warReadOffset, setWarReadOffset] = useState(-1);
  const warUnread = useMemo(() => {
    const readIndex = warReport.findIndex(({ offset }) => offset === warReadOffset);
    return warReport.length - readIndex - 1;
  }, [warReport, warReadOffset]);
  // 手动切页保持到下次选择。仅自动打开的锦囊页随本次掷骰退回播报。
  const [resource, setResource] = useState<ResourceTab | { turn: number }>("broadcast");
  const resourceTab =
    typeof resource === "string"
      ? resource
      : resource.turn === snapshot.turnNumber &&
          (snapshot.turnPhase === "AwaitingJinnang" ||
            snapshot.turnPhase === "AwaitingSkillSwap" ||
            (snapshot.turnPhase === "AwaitingReaction" &&
              snapshot.pendingReaction?.view.kind !== "march"))
        ? "jinnang"
        : "broadcast";
  const resourceOffsets = useRef(new Map<ResourceTab | "jinnang-target" | "skill-draft", number>());
  const handRack = useRef<HandRackHandle>(null);
  const handPosition = useRef<HandRackPosition | null>(null);
  const [jinnangCancelReturn, setJinnangCancelReturn] = useState<{
    gameId: string;
    seat: number;
    turn: number;
    point: string;
    hand: readonly string[];
    handIndex: number;
  } | null>(null);
  // 响应暂时压住普通查阅。复核原牌位、同名牌和出牌资格，后排其他牌
  // 被消耗不影响当前详情。旁观查牌不绑定临时响应窗。
  const rackScope = ({ cardId, handIndex }: RackInspection) =>
    JSON.stringify([
      snapshot.gameId,
      selfSeat,
      visibleHand.slice(0, handIndex + 1),
      jinnang === null
        ? null
        : [
            decisionPoint,
            jinnang.hand.canSelect,
            jinnang.hand.options.find((option) => option.handIndex === handIndex),
          ],
      cardId === SKILL_SWAP_CARD ? snapshot.skillSwapUnavailable : null,
    ]);
  const closeRackInspection = useCallback(() => setSavedRack(null), []);
  const rackInspection =
    savedRack && savedRack.scope === rackScope(savedRack.card) ? savedRack.card : null;
  // 本席的实扣牌位只随私有事件到达。按批消费，防止同拍多次应答覆盖上一次。
  useLayoutEffect(() => {
    if (!rackInspection) return;
    return useNetStore.subscribe(({ lastEvents }, previous) => {
      if (!lastEvents || lastEvents === previous.lastEvents) return;
      for (const event of lastEvents) {
        if (event.kind !== "reactionAnswered" || !event.spentCards) continue;
        for (const spent of event.spentCards) {
          if (spent.seat !== selfSeat) continue;
          const { handIndex } = spent;
          if (handIndex === undefined) throw new Error("本席响应缺少实扣牌位");
          if (handIndex <= rackInspection.handIndex) closeRackInspection();
          else
            setSavedRack(
              (saved) =>
                saved && {
                  ...saved,
                  hand: saved.hand.filter((_, index) => index !== handIndex),
                  submitted: undefined,
                },
            );
        }
      }
    });
  }, [rackInspection, selfSeat, closeRackInspection]);
  useLayoutEffect(() => {
    if (!savedRack) return;
    if (!rackInspection) return closeRackInspection();
    const { hand: before, submitted } = savedRack;
    if (before.length === hand.length && before.every((card, i) => card === hand[i])) return;
    // 只收到权威摘要时，须与本席提交的牌位和扣除后的整手牌吻合。
    const paidLater =
      submitted !== undefined &&
      submitted > rackInspection.handIndex &&
      before.length === hand.length + 1 &&
      hand.every((card, i) => card === before[i < submitted ? i : i + 1]);
    const copies = (cards: readonly string[]) =>
      cards.filter((id) => id === rackInspection.cardId).length;
    if (!paidLater && copies(hand) < copies(before)) return closeRackInspection();
    setSavedRack({ ...savedRack, hand, submitted: undefined });
  }, [savedRack, rackInspection, closeRackInspection, hand]);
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
    capitals: capitalBoard.capitals,
    readOnly: peeking,
    keepInspection: minimized,
    act,
    preparing,
    interrupted: connDown || gameDialogOpen,
  });
  const quickLook = inspection ?? tileDetail;
  const resourcePanelsHidden = panelOccupied || quickLook !== null;
  const broadcastVisible =
    resourceTab === "broadcast" && !resourcePanelsHidden && opening === null && !preparing;
  const broadcastActive = broadcastVisible && !gameDialogOpen && !connDown;
  const broadcastReading = useBroadcastReading(panelContent, broadcastActive, snapshot, map.board);
  const rememberBroadcastScroll = broadcastReading.rememberScroll;
  const openReaction = useCallback(
    (origin?: Element | null) => {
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
      suspendReading(origin);
      setResponse({ scope: reactionScope, opened: true });
    },
    [
      reactionVisible,
      reactionLocked,
      reactionScope,
      reactionDeadline,
      controller,
      decisionPoint,
      responding,
      rememberBroadcastScroll,
      suspendReading,
    ],
  );
  const quickTileIndex = quickLook?.tileIndex ?? null;
  const quickTitle = useRef<HTMLHeadingElement>(null);
  const quickOrigin = useRef<HTMLElement | SVGElement | null>(null);
  const resourceScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (quickTileIndex === null && resourceScroll.current === null && quickOrigin.current === null)
      return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("城池快查缺少右栏正文");
    if (quickTileIndex !== null) {
      viewport.scrollTop = 0;
      quickTitle.current!.focus({ preventScroll: true });
      return;
    }
    if (resourceScroll.current !== null) {
      if (!viewport.hasAttribute("data-broadcast-scroll"))
        viewport.scrollTop = resourceScroll.current;
      resourceScroll.current = null;
    }
    const origin = quickOrigin.current;
    quickOrigin.current = null;
    if (origin?.isConnected && !origin.closest("[hidden], [inert], :disabled"))
      origin.focus({ preventScroll: true });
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
    setResponseInspection(null);
    if (savedResponse.current?.key !== responseKey) savedResponse.current = null;
    if (!responding) return;
    const viewport = panelContent.current;
    if (viewport === null) throw new Error("响应窗缺少右栏正文");
    const saved = savedResponse.current;
    savedResponse.current = null;
    viewport.scrollTop = saved === null ? 0 : saved.scrollTop;
    if (saved?.handIndex !== undefined) {
      if (responseRack.current === null) throw new Error("响应窗缺少手牌架");
      responseRack.current.focusCard(Number(saved.handIndex));
    }
  }, [responding, responseKey]);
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

  const draftTab = jinnang?.action.skillCard === undefined ? "jinnang" : "skills";
  const targetingJinnang = jinnang?.action.targetCard !== undefined;
  const resourceView =
    targetingJinnang && resourceTab === "jinnang"
      ? "jinnang-target"
      : resourceTab === "skills" && jinnang?.action.skillCard !== undefined
        ? "skill-draft"
        : resourceTab;
  const draftTargets = resourceTab === draftTab ? (jinnang?.targetStep ?? null) : null;
  const targets = waitForReaction ? null : draftTargets;
  const pickTarget = useCallback((id: number) => act({ type: "toggleTarget", id }), [act]);
  const cityTargeting = targets?.domain === "city";
  // 已提交选目标，等权威候选到达再接受新的城格手势，期间不切入快查。
  const awaitingTargets = pending && seatView.jinnang?.confirmAction === "selectTargets";
  const seatTargeting = targets?.domain === "seat";
  const visibleLocatedSeat = !seatTargeting || peeking ? locatedSeat : undefined;
  const handleTileClick = useCallback(
    (tileIndex: number) => {
      if (cityTargeting && !peeking) {
        pickTarget(tileIndex);
        return;
      }
      // 快查只交还此次查看的城格。停留或从其他面板返回时不打断后续行军。
      if (snapshot.phase === "Playing") {
        tokenBoard.seats.forEach((player, seat) => {
          if (player.position === tileIndex) controller.alignMarch(seat);
        });
        const payments = useFxStore
          .getState()
          .strike.pending.filter((entry) =>
            pendingCities(entry).some(({ strike }) => strike.tileIndex === tileIndex),
          );
        if (payments.length) controller.alignStrikes({ payments });
      }
      // 连查多城只保存第一次的来源。暂收抉择由弹窗栈还焦，直接改选都城则留在新选择。
      if (selectableTiles?.has(tileIndex)) quickOrigin.current = null;
      else if (quickTileIndex === null && !peeking) {
        const source = document.activeElement;
        if (source instanceof HTMLElement || source instanceof SVGElement)
          quickOrigin.current = source;
      }
      if (quickTileIndex === null && (peeking || snapshot.phase === "Playing")) {
        if (broadcastVisible) rememberBroadcastScroll();
        else {
          const viewport = panelContent.current;
          if (viewport === null) throw new Error("城池快查缺少右栏正文");
          resourceScroll.current = viewport.scrollTop;
        }
      }
      onTileClick(tileIndex);
    },
    [
      cityTargeting,
      peeking,
      pickTarget,
      snapshot.phase,
      controller,
      tokenBoard.seats,
      selectableTiles,
      quickTileIndex,
      broadcastVisible,
      rememberBroadcastScroll,
      onTileClick,
    ],
  );

  // 回到主页:弃局离屏——销毁控制器(LocalController 释放时钟/
  // 行军会话,OnlineController 断 WS),本屏随 screen 切换卸载;新开局由各屏流程
  // 重新 setController(registry 换局销毁契约不变)。
  const [confirmHome, setConfirmHome] = useState(false);
  const requestLeave = useCallback(() => setConfirmHome(true), []);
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
    setQuery(null);
    setWarlordsOpen(null);
  }, []);
  const closeQuery = useCallback(() => setQuery(null), []);
  const openJinnangPiles = useCallback(() => setQuery("piles"), []);
  const openWarReport = useCallback(() => {
    controller.alignMarches();
    controller.alignStrikes();
    controller.alignTreasureExploration();
    setQuery("report");
  }, [controller]);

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
    setResource(tab);
  };
  useLayoutEffect(() => {
    if (resourceView === "broadcast") return;
    const viewport = panelContent.current;
    if (viewport !== null) viewport.scrollTop = resourceOffsets.current.get(resourceView) ?? 0;
  }, [resourceView]);
  const usableCard =
    jinnang?.hand.options.some((option) => option.handIndex !== undefined && option.available) ===
    true;
  const handReady = jinnang?.hand.canSelect === true && usableCard;
  // 首次挂载已在出牌阶段时沿用恢复的视图，不重放本回合开场。
  const evaluatedTurn = useRef(snapshot.phase === "Playing" ? snapshot.turnNumber : null);
  const wasDisconnected = useRef(connDown);
  useLayoutEffect(() => {
    // 校准摘要可能在撤下遮罩的同一拍交付断线期间开始的新回合。
    if (connDown || wasDisconnected.current) {
      wasDisconnected.current = connDown;
      if (snapshot.phase === "Playing") evaluatedTurn.current = snapshot.turnNumber;
      return;
    }
    if (evaluatedTurn.current === snapshot.turnNumber || !jinnang?.hand.canSelect) return;
    // 出牌授权可与前一抉择卸载同拍到达。先恢复原查阅，按提交后的弹层栈判断一次。
    if (readingSuspended || gameDialogOpen !== hasOpenGameDialog()) return;
    evaluatedTurn.current = snapshot.turnNumber;
    if (
      !broadcastActive ||
      broadcastReading.reading ||
      peeking ||
      !usableCard ||
      jinnang.hand.selected !== null
    )
      return;
    rememberBroadcastScroll();
    setResource({ turn: snapshot.turnNumber });
  }, [
    connDown,
    snapshot.phase,
    snapshot.turnNumber,
    jinnang?.hand.canSelect,
    jinnang?.hand.selected,
    readingSuspended,
    gameDialogOpen,
    broadcastActive,
    broadcastReading.reading,
    peeking,
    usableCard,
    rememberBroadcastScroll,
  ]);

  const turnAction =
    jinnang === null || peeking || resourcePanelsHidden || opening !== null ? null : jinnang.action;
  const awayFromDraft = turnAction?.primaryAction != null && resourceTab !== draftTab;
  const jinnangAction = awayFromDraft ? null : turnAction;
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

  const cancelJinnang = () => {
    if (!jinnang?.action.canCancel) return;
    const { onCancel, targetCard } = jinnang.action;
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
  useScreenBack(() => {
    if (preparing || gameOver || pending) return;
    if (reactionVisible) {
      openReaction();
    } else if (peeking) {
      if (!restoreLocked) dialogPeek.restore();
    } else if (broadcastActive && broadcastReading.expandedAction !== null) {
      broadcastReading.changeExpandedAction(broadcastReading.expandedAction, false);
    } else if (opening?.decision?.view.selectedOption != null) {
      opening.decision.onCancel();
    } else if (jinnang?.action.canCancel) {
      cancelJinnang();
    } else if (locatedSeat !== undefined) {
      setLocatedSeat(undefined);
    } else {
      requestLeave();
    }
  });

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
  const { pending: pendingStrikes, frame: strikeFrame } = playback;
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
    // 只有减动或恢复可以跳过判词。主动核账不揭晓胜者。
    if (duelPrelude) useFxStore.setState({ pendingDuels: [] });
    finishDuelSigns();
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
    if (reducedMotion && (marching.size > 0 || waitingSupply)) controller.alignMarches();
  }, [controller, reducedMotion, marching, waitingSupply]);
  useLayoutEffect(() => {
    if (reducedMotion) controller.alignStrikes("reduce");
  }, [controller, reducedMotion, pendingStrikes, pendingCards]);
  const { table: publicTable, frame: publicFrame } = visiblePublicCards(snapshot, playedCards);
  const verdict = publicFrame?.verdict
    ? formatBroadcastNotice({ gameId: snapshot.gameId, board, players }, publicFrame.verdict)
    : null;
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
          key={responseKey}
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
      }[resourceTab];
      return (
        <CityQuickLookBack onBack={closeQuickLook}>
          {peeking
            ? parkedDecision
              ? "返回抉择"
              : "返回弹窗"
            : opening !== null
              ? "返回选都"
              : backLabel}
        </CityQuickLookBack>
      );
    }
    if (jinnangAction === null || jinnangAction.skillCard !== undefined) return null;
    const detail = jinnangAction.targetCard === undefined ? jinnangAction.detail : undefined;
    const { readingCardId } = jinnangAction;
    if (readingCardId === undefined && detail === undefined) return null;
    return (
      <ActionReading
        key={jinnang?.hand.selectedHandIndex}
        readingCardId={readingCardId}
        detail={detail}
        scope={jinnangAction.scope}
      />
    );
  })();

  const playActions = awayFromDraft ? (
    <ReturnToDraft tab={draftTab} onReturn={() => changeResourceTab(draftTab)} />
  ) : (
    jinnangAction !== null && (
      <ActionBar
        key={decisionPoint}
        {...jinnangAction}
        onPlay={() => {
          if (resourceView === "jinnang" && seatView.jinnang?.confirmAction === "selectTargets") {
            const viewport = panelContent.current;
            if (viewport === null) throw new Error("锦囊目标段缺少右栏正文");
            resourceOffsets.current.set("jinnang", viewport.scrollTop);
            resourceOffsets.current.delete("jinnang-target");
          }
          jinnangAction.onPlay();
        }}
        onCancel={cancelJinnang}
      />
    )
  );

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
    rack.focusCard(handIndex);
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
  // 城主早答时棋子仍在途，晚答时落点可能已退场。只把拒售接回访客的原回合。
  const marchTurn = useFxStore(({ marchReadout, marchArrival }) =>
    marchReadout !== null
      ? marchReadout.turn
      : marchArrival?.stage === "arrived"
        ? marchArrival.turn
        : undefined,
  );
  const marchActions = groups.find(
    ({ kind, turn }) => kind === "turn" && turn === marchTurn,
  )?.actions;
  const marchReceipt = marchActions?.find(({ march }) => march !== null)?.march;
  const refusedBy = marchActions?.find((action) => action.refusedBy !== undefined)?.refusedBy;
  // 拦检后的止步、续行落点和回都补给均保留到实际换骰或落点回执退场。
  const showingStop = useFxStore(
    ({ marchReadout, pendingSupplies }) =>
      marchReadout?.stage === "arrived" &&
      (marchReadout.interceptedBy !== undefined ||
        marchReadout.resumed === true ||
        (marchReadout.ownCapital && snapshot.turnPhase === "Roll") ||
        (marchReadout.supply !== undefined && pendingSupplies.includes(marchReadout.supply))),
  );
  const liveMarch =
    (snapshot.phase === "Playing" || victoryPrelude !== null) &&
    (inspectionMarch !== null ||
      refusedBy !== undefined ||
      marchStage === "moving" ||
      marchStage === "inspection" ||
      showingStop);
  const showMarch =
    liveMarch ||
    (snapshot.phase === "Playing" && marchStage === "arrived" && snapshot.turnPhase !== "Roll");
  const resourceVisible = resourceTab !== "broadcast" && !resourcePanelsHidden && !preparing;
  const showVerdict =
    verdict !== null && !publicFrame?.strike && (broadcastVisible || resourceVisible);
  const resourceMarch = resourceVisible && showMarch;
  const rolling = !progress && snapshot.phase === "Playing" && snapshot.turnPhase === "Roll";
  const marchOrder =
    !liveMarch && snapshot.phase === "Playing" && (broadcastVisible || resourceVisible)
      ? pendingMarchOrder(groups, progress, snapshot)
      : null;
  const showMarchProgress = resourceMarch || (showLand && marching.has(selfPlayer.id));
  const marchPanel = (
    <MarchPanel snapshot={snapshot} board={board} receipt={marchReceipt} refusedBy={refusedBy} />
  );
  const waitingForTrade =
    (!progress || (progress.marching && progress.turn === snapshot.turnNumber)) &&
    waitingCity !== null &&
    visitor !== null &&
    landing !== null &&
    !resourcePanelsHidden &&
    opening === null;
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
  const showRoundWait = !resourcePanelsHidden && choosingSkills;
  // 轮末守城收入等末笔一起揭晓，选技和回看共用已归账的逐城记录。
  const previousIncome = choosingSkills
    ? groups
        .find(({ kind, round }) => kind === "roundEnd" && round === snapshot.round - 1)
        ?.actions.flatMap((action) => visibleStrikeAction(action, playback).receipts)
        .find((row) => row.kind === "round")
    : undefined;
  const landResult =
    (broadcastVisible || resourceVisible) && !liveMarch && !showRoundWait && !liveWindow
      ? landReceipt(groups, progress, seatBoard)
      : null;
  const broadcastStatus = (() => {
    // 本席首动已可直接出牌。建都回执在手牌架上沿逐席交接。
    const receipt = capitalBoard.receipt;
    if (receipt)
      return (
        <BroadcastStatus
          seat={seatBoard.seats[receipt.seat]}
          title={`定都${board.at(receipt.seal.tileIndex).name} · ${formatMoney(receipt.cost)}`}
          secondary={`余银 ${formatMoney(receipt.balance)}`}
        />
      );
    if (waitingForTrade)
      return (
        <TreasureTradeWaiting
          city={waitingCity}
          visitor={visitor}
          landing={landing}
          debt={snapshot.pendingDebt}
        />
      );
    if (showVerdict)
      return (
        <BroadcastStatus
          seat={seatBoard.seats[verdict.seat!]}
          title={verdict.title}
          secondary={verdict.prevented}
          testId={TESTIDS.publicReactionStatus}
        />
      );
    if (marchOrder !== null)
      return (
        <BroadcastStatus
          seat={snapshot.players[snapshot.activeIndex]}
          title={rolling ? `自动掷骰行军… · ${marchOrder}` : marchOrder}
        />
      );
    if (landResult) return landResult;
    if (showMarchProgress) return marchPanel;
    if (!broadcastVisible && !showRoundWait && !(resourceVisible && rolling)) return null;
    const view = snapshot.pendingReaction?.view;
    if (view?.kind === "pindian") {
      const { subject, range } = pindianAnnouncement(view, (seat) => seatBoard.seats[seat].guohao);
      return (
        <BroadcastStatus
          seat={seatBoard.seats[view.userSeat]}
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
            response === undefined ? undefined : `站住则${negatesRoot ? "原计作废" : "原计恢复"}`
          }
          testId={TESTIDS.publicReactionStatus}
        />
      );
    }
    if (liveMarch) return marchPanel;
    if (progress !== null && !showRoundWait) return null;
    if (rolling)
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

  // 同步选择技能时回合仍停在上轮末席。只标本席尚有选择的决策点，
  // 等待其他席时没有唯一行动席。行军者仍由行军会话独立标明。
  const decisionSeat =
    snapshot.turnPhase === "AwaitingRoundSkillDraft"
      ? roundSkill === null
        ? null
        : selfSeat
      : snapshot.decisionOwner;
  const activeSeat =
    opening !== null
      ? null
      : presenting
        ? progress.seat
        : snapshot.phase === "Playing"
          ? decisionSeat
          : null;
  const actingSeat = opening === null ? activeSeat : opening.activeSeat;
  const headingSeat = visibleLocatedSeat ?? actingSeat ?? selfSeat;
  const headingPlayer = tokenBoard.seats[headingSeat];
  const headingDecision =
    showPanelDecision || (scrollDecision !== null && !peeking && !waitForReaction)
      ? tokenBoard.seats[selfSeat]
      : null;
  // 查图时锦囊手牌架不可操作，改读题头这一席的公开资产。点城快查继续沿用原查阅位置。
  const peekPlayer =
    peeking && resourceTab === "jinnang" && quickLook === null && opening === null
      ? warlords[headingSeat]
      : null;
  const headingLocation =
    opening !== null ||
    quickLookVisible ||
    showRoundSkill ||
    showOwnerTrade ||
    marching.has(headingPlayer.id) ||
    headingPlayer.isBankrupt
      ? null
      : seatBoard.cities[headingPlayer.position].tile.name;

  // 从设置进入总览时，弹层仍属原来的设置窗口，系统返回逐层交还焦点。
  const overview = !gameOver && warlordsOpen !== null && (
    <WarlordsOverview
      initialSeat={warlordsOpen.initialSeat}
      onInspect={inspectWarlords}
      warlords={warlords}
      seatBoard={tokenBoard}
      selfSeat={selfSeat}
      activeSeat={actingSeat}
      targetNetWorth={snapshot.targetNetWorth}
      round={snapshot.round}
      onClose={closeWarlords}
    />
  );

  const game = (
    <>
      <BackgroundMusic
        scene="match"
        active={!preparing && !connDown && (opening !== null || snapshot.phase === "Playing")}
      />
      <div className="game-layout" inert={connectionBlocked}>
        <SeatRail
          round={roundInHeading ? null : visibleRound}
          onRoundInHeadingChange={setRoundInHeading}
          warlords={railPlayers}
          selfSeat={selfSeat}
          activeSeat={actingSeat}
          winner={snapshot.isOver && !winnerPending ? snapshot.winner : null}
          locatedSeat={locatedSeat}
          onLocateSeat={locateSeat}
          onInspectSeat={responding ? undefined : openWarlords}
          targets={seatTargets}
          announcedSeats={
            announcedTargets?.kind === "seat"
              ? announcedTargets.ids
              : announcedTargets?.fireWall?.ownerSeats
          }
        />
        <section id="board-wrap" className="board-area" aria-label="沙盘">
          <BoardView
            inert={responding}
            mapId={controller.mapId}
            board={board}
            seatBoard={tokenBoard}
            onFirstPaint={onFirstPaint}
            viewSeat={selfPlayer.id}
            onTileClick={
              !awaitingTargets && (!panelOccupied || (cityTargeting && !peeking))
                ? handleTileClick
                : undefined
            }
            cityTargetTiles={
              cityTargeting && !peeking
                ? new Set(targets.available.map((option) => option.id))
                : selectableTiles
            }
            cityReadoutTiles={jinnangAction?.cityReadoutTiles}
            cityPickedTileIndex={
              cityTargeting && !peeking
                ? (targets.selected[0] ?? null)
                : showLand
                  ? landDecision.decision.landing.tileIndex
                  : selectedCapitalTile
            }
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
            inspectionTile={announcedInspectionTile}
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
            isSetupPhase={opening !== null || capitalBoard.receipt !== null}
            skipTokenIds={marching}
          />
          {opening === null && (
            <NoticeBanner
              snapshot={snapshot}
              table={publicTable}
              frame={publicFrame}
              board={board}
              verdict={verdict}
            />
          )}
          {!responding && <HintBar hint={hint} level={hintLevel} overlayTopClass="top-2 z-10" />}
        </section>
        {duelPrelude ? (
          <LiveDuel board={seatBoard} />
        ) : (
          liveWindow?.kind === "pindian" &&
          liveWindow.preview.kind === "victory" && (
            <LiveDuel rolls={liveWindow.preview.rolls} board={seatBoard} />
          )
        )}
        <MatchPanel
          heading={
            <MatchHeading
              round={roundInHeading ? visibleRound : null}
              player={headingPlayer}
              decisionPlayer={headingDecision}
              location={headingLocation}
              responding={responding}
              onReturnToLatest={
                broadcastActive && broadcastReading.reading
                  ? broadcastReading.returnToLatest
                  : undefined
              }
              warUnread={warUnread}
              onOpenSettings={openSettings}
              settingsDisabled={peeking || responding}
              overviewOpen={(peeking ? warlordsInspection : warlordsOpen) !== null}
              onOpenOverview={openOverview}
              onCancelLocation={
                visibleLocatedSeat === undefined ? undefined : () => setLocatedSeat(undefined)
              }
              reactionEntry={
                showReactionEntry ? (
                  <ReactionEntry
                    key={reactionScope}
                    actor={reaction.notice.actor}
                    subject={reaction.notice.subject}
                    deadlineAt={reaction.deadlineAt}
                    durationMs={reaction.durationMs}
                    expired={reactionExpired}
                    locked={reactionLocked}
                    onPress={openReaction}
                  />
                ) : null
              }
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
                    {selectedCapitalTile === null
                      ? seatBoard.seats[opening.activeSeat].guohao
                      : Theme.cityTierNames[
                          seatBoard.cities[selectedCapitalTile].property.tier
                        ]}{" "}
                    {opening.draftIndex + 1}/{opening.draftOrder.length}
                  </span>
                </>
              ) : showRoundSkill ? (
                <>
                  <h2>选择技能</h2>
                  <span className="round-skill-draft-count" role="status">
                    {!roundInHeading && <span className="block">第 {visibleRound} 轮</span>}
                    {pending ? "提交中" : `${roundSkill.view.candidates.length} 选 1`}
                  </span>
                </>
              ) : showOwnerTrade ? (
                <h2>城主</h2>
              ) : (
                playActions
              )}
            </MatchHeading>
          }
          context={
            <>
              <div className="match-panel-cards" />
              {(showLand || showOwnerTrade) && !showMarchProgress && landing !== null ? (
                <MarchPanel snapshot={snapshot} board={board} arrival={landing} />
              ) : broadcastVisible ||
                showVerdict ||
                (resourceVisible && capitalBoard.receipt !== null) ||
                landResult !== null ||
                marchOrder !== null ||
                showMarchProgress ||
                waitingForTrade ||
                showRoundWait ||
                (resourceVisible && rolling) ? (
                <div className="match-panel-broadcast-status" role="status" aria-label="事件播报">
                  {broadcastStatus}
                </div>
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
          onResourceTabChange={changeResourceTab}
          onBroadcastScroll={broadcastVisible ? rememberBroadcastScroll : undefined}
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
                  player={warlords[selfSeat]}
                  handCount={visibleHand.length}
                  handReady={handReady}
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
              open={!responding && showOwnerTrade}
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
                status={
                  previousIncome?.complete && (!showMarch || marchStage === "arrived") ? (
                    <>
                      {showMarch && marchPanel}
                      <BroadcastStatus
                        seat="轮"
                        title={`第 ${previousIncome.number} 轮 · 守城收益`}
                        secondary={<RoundIncome round={previousIncome} board={seatBoard} />}
                      />
                    </>
                  ) : showMarch ? (
                    marchPanel
                  ) : null
                }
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
                city={seatBoard.cities[quickLook.tileIndex]}
                seats={tokenBoard.seats}
                round={snapshot.round}
              />
            </div>
          )}
          <div hidden={resourcePanelsHidden}>
            {opening === null && !gameOver && (
              <Tabs.Panel value="treasures" keepMounted>
                <TreasurePanel
                  key={selfSeat}
                  treasures={warlords[selfSeat].treasures}
                  hidden={resourcePanelsHidden || resourceTab !== "treasures"}
                  inert={peeking}
                />
              </Tabs.Panel>
            )}
            {opening === null && !gameOver && (
              <Tabs.Panel value="skills" keepMounted>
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
              {jinnangAction?.targetCard !== undefined && (
                <JinnangTargetReading
                  {...jinnangAction.targetCard}
                  detail={jinnangAction.detail}
                  scope={jinnangAction.scope}
                />
              )}
              {showHandRack && (
                <HandZone inert={peeking}>
                  <HandRack
                    ref={handRack}
                    memory={handPosition}
                    memoryScope={JSON.stringify([snapshot.gameId, selfSeat])}
                    scope={JSON.stringify([snapshot.gameId, selfSeat, decisionPoint])}
                    suspended={resourcePanelsHidden || peeking || gameDialogOpen || connDown}
                    key={`${selfSeat}:${selfPlayer.id}`}
                    hand={visibleHand}
                    detailKey={rackInspection?.key ?? null}
                    skillSwapUnavailable={snapshot.skillSwapUnavailable}
                    onInspect={(card) => setSavedRack({ card, scope: rackScope(card), hand })}
                    playWindow={jinnang?.hand}
                  />
                </HandZone>
              )}
            </Tabs.Panel>
          </div>
          {responding && (
            <div
              key={responseKey}
              className="reaction-response"
              data-inspection={inspectionMarch !== null || undefined}
              data-exploring={
                (liveWindow?.kind === "pindian" && liveWindow.preview.kind === "treasure") ||
                undefined
              }
            >
              <ReactionAnnouncement
                text={reaction.notice.text}
                range={
                  roundInHeading
                    ? `${reaction.notice.range} · 第${snapshot.round}轮`
                    : reaction.notice.range
                }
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
                  memory={responsePosition}
                  scope={responseKey}
                  suspended={reactionLocked || gameDialogOpen || connDown}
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
        {!settingsOpen && overview}
        {warlordsInspection && (
          <DialogPeekInspection.Provider value={closeWarlordsInspection}>
            <WarlordsOverview
              initialSeat={warlordsInspection.initialSeat}
              onInspect={inspectWarlords}
              warlords={warlords}
              seatBoard={tokenBoard}
              selfSeat={selfSeat}
              activeSeat={actingSeat}
              targetNetWorth={snapshot.targetNetWorth}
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
            targetNetWorth={snapshot.targetNetWorth}
            onClose={closeSettings}
            onOpenOverview={openOverview}
            onOpenJinnangPiles={openJinnangPiles}
            onOpenWarReport={openWarReport}
            onGoHome={requestLeave}
            onCaptureDiagnostic={checkpointGameDiagnostics}
          >
            {query === "report" ? (
              <WarReportDrawer
                report={warReport}
                waiting={reportWaiting || connDown}
                failure={logFailure}
                warlords={warlords}
                onRead={setWarReadOffset}
                onClose={closeQuery}
              />
            ) : query === "piles" ? (
              <JinnangPilesDialog
                setup={opening !== null}
                deckCount={snapshot.jinnangDeckCount}
                discard={snapshot.jinnangDiscard}
                onClose={closeQuery}
              />
            ) : (
              overview
            )}
          </SettingsDialog>
        )}
        {!preparing && !gameOver && <PeekModal selfSeat={selfSeat} />}
      </div>
      {connectionBlocked && !confirmHome && (
        <MatchConnectionOverlay onReconnect={reconnect} onExit={requestLeave} />
      )}
    </>
  );
  return (
    <>
      <DialogPeekContext.Provider value={dialogPeek.context}>{game}</DialogPeekContext.Provider>
      {confirmHome && !gameOver && (
        <ConfirmDialog
          title="离开对局？"
          confirmLabel="确认离开"
          cancelLabel="继续对局"
          danger
          onConfirm={returnHome}
          onCancel={() => setConfirmHome(false)}
        >
          {online ? "将退出房间。" : "本局进度将丢弃。"}
        </ConfirmDialog>
      )}
    </>
  );
}
