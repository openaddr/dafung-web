import { useCallback, useState } from "react";
import { useStore } from "zustand";
import type { GameController } from "@app/controllers/controller";
import { OnlineController } from "@app/controllers/online";
import { syncMarchPosition } from "@app/fx/useMarch";
import { checkpointGameDiagnostics } from "@app/game-diagnostics";
import { DialogPeekInspection, DialogPeekMenu } from "@app/hooks/dialog-stack";
import type { SeatView } from "@app/store/gameStore";
import { alignCityStrikes } from "./city-inspection";
import type { CashStandings } from "./cash-standings";
import { JinnangPilesDialog } from "./JinnangPilesDialog";
import type { useMatchSeats } from "./match-seats";
import { SettingsDialog } from "./SettingsDialog";
import { WarlordsOverview } from "./WarlordsOverview";
import { useWarReport, WarReportDrawer } from "./WarReportDrawer";

/** 定位跟随在途棋子。查单席才对齐该席，打开总览则对齐全桌。 */
export function useMatchInspection(
  controller: GameController,
  { snapshot, seat: selfSeat }: SeatView,
  { players, tokenBoard, warlords, playback, progress, piles }: ReturnType<typeof useMatchSeats>,
  resumeMenu: () => void,
  {
    connDown,
    peeking,
    responding,
    winnerPending,
    winner,
    standings,
  }: {
    connDown: boolean;
    peeking: boolean;
    responding: boolean;
    winnerPending: boolean;
    winner: string | null;
    standings: CashStandings;
  },
) {
  const [warlordsOpen, setWarlordsOpen] = useState<{
    initialSeat: number | null;
    request: number;
  }>();
  // 暂收后另开的总览由查阅栈管理。undefined 为关闭，null 打开总览，座位号直达单席。
  const [peekSeat, setPeekSeat] = useState<number | null>();
  const [locatedSeat, setLocatedSeat] = useState<number>();
  // 破产后副本仍保留出局格供退场使用，不再作为沙盘与题头的定位。
  if (locatedSeat !== undefined && players[locatedSeat].isBankrupt) setLocatedSeat(undefined);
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
  const inspectCity = useCallback(
    (tileIndex: number) => alignCityStrikes(controller, tileIndex),
    [controller],
  );
  const openWarlords = useCallback(
    (initialSeat: number | null) => {
      inspectWarlords(initialSeat);
      if (peeking) {
        setPeekSeat(initialSeat);
        return;
      }
      // 抉择可能暂停了上次打开的详情。再次点名要从指定席位进入，不能沿用旧窗的页内导航。
      setWarlordsOpen((previous) => ({
        initialSeat,
        request: previous === undefined ? 0 : previous.request + 1,
      }));
    },
    [inspectWarlords, peeking],
  );
  const closeWarlords = useCallback(() => setWarlordsOpen(undefined), []);
  const openOverview = useCallback(() => openWarlords(null), [openWarlords]);
  const closeWarlordsInspection = useCallback(() => setPeekSeat(undefined), []);

  function details(
    initialSeat: number | null,
    activeSeat: number | null,
    onClose: () => void,
    request?: number,
  ) {
    return (
      <WarlordsOverview
        key={request}
        board={controller.mapContext.board}
        snapshot={snapshot}
        initialSeat={initialSeat}
        onInspect={inspectWarlords}
        onInspectCity={inspectCity}
        warlords={warlords}
        standings={standings}
        winner={winner}
        seatBoard={tokenBoard}
        selfSeat={selfSeat}
        activeSeat={activeSeat}
        targetNetWorth={snapshot.targetNetWorth}
        round={snapshot.round}
        onClose={onClose}
      />
    );
  }

  // 从设置查看战报、牌堆或玩家详情时，设置作为返回位置一直挂载。
  const [query, setQuery] = useState<"settings" | "report" | "piles" | "players" | null>(null);
  const settingsOpen = query !== null;
  const groups = useStore(controller.broadcasts);
  const logFailure = controller instanceof OnlineController ? controller.publicLogFailure : null;
  const report = useWarReport({
    snapshot,
    groups,
    playback,
    progress,
    winnerPending,
    open: query === "report",
  });
  // 保持回调引用稳定，设置沿用原有的 memo 边界。
  const openSettings = useCallback(() => {
    if (peeking || responding) return;
    if (settingsOpen) resumeMenu();
    else setQuery("settings");
  }, [peeking, responding, settingsOpen, resumeMenu]);
  const closeSettings = useCallback(() => setQuery(null), []);
  const openMenuOverview = useCallback(() => {
    inspectWarlords(null);
    setQuery("players");
  }, [inspectWarlords]);
  const closeQuery = useCallback(() => setQuery("settings"), []);
  const openJinnangPiles = useCallback(() => setQuery("piles"), []);
  const openWarReport = useCallback(() => {
    controller.alignMarches();
    controller.alignStrikes();
    controller.alignTreasureExploration();
    setQuery("report");
  }, [controller]);

  function menu(activeSeat: number | null, setup: boolean, requestLeave: () => void) {
    if (!settingsOpen) return null;
    const settings = (
      <SettingsDialog
        targetNetWorth={snapshot.targetNetWorth}
        onClose={closeSettings}
        onOpenOverview={openMenuOverview}
        onOpenJinnangPiles={openJinnangPiles}
        onOpenWarReport={openWarReport}
        onGoHome={requestLeave}
        onCaptureDiagnostic={checkpointGameDiagnostics}
      >
        {query === "report" ? (
          <WarReportDrawer
            report={report.entries}
            waiting={report.waiting || connDown}
            failure={logFailure}
            warlords={warlords}
            onRead={report.onRead}
            onClose={closeQuery}
          />
        ) : query === "piles" ? (
          <JinnangPilesDialog
            setup={setup}
            deckCount={piles.jinnangDeckCount}
            discard={piles.jinnangDiscard}
            onClose={closeQuery}
          />
        ) : query === "players" ? (
          details(null, activeSeat, closeQuery)
        ) : null}
      </SettingsDialog>
    );
    return <DialogPeekMenu.Provider value={true}>{settings}</DialogPeekMenu.Provider>;
  }

  return {
    locatedSeat,
    locateSeat,
    cancelLocation: () => setLocatedSeat(undefined),
    openWarlords,
    openOverview,
    closeWarlordsInspection,
    overviewOpen: (peeking ? peekSeat : warlordsOpen) !== undefined,
    overview: (activeSeat: number | null) =>
      warlordsOpen !== undefined &&
      details(warlordsOpen.initialSeat, activeSeat, closeWarlords, warlordsOpen.request),
    peekOverview: (activeSeat: number | null) =>
      peekSeat !== undefined && (
        <DialogPeekInspection.Provider value={closeWarlordsInspection}>
          {details(peekSeat, activeSeat, closeWarlordsInspection)}
        </DialogPeekInspection.Provider>
      ),
    groups,
    logFailure,
    openSettings,
    warUnread: report.unread,
    menu,
  };
}
