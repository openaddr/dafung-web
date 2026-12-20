// 根组件:按 store.screen 路由(setup 首页 / solo-setup 单机配置 / lobby / game)。
// 正式开局流程:首页「单机模式」→ SoloSetupScreen.onStart → loadMapById → LocalController → GameScreen。
// 联机流程(阶段 8):首页「联机模式」→ 占位图 + OnlineController
// → LobbyScreen(建房/加入);开局由服务器首帧 snapshot
// 驱动 online.ts 切 GameScreen(对照旧 main.ts enterOnline)。
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@base-ui/react/button";
import { loadMapById } from "@dafung/core/engine/map-source";
import { getDefaultMapId, getMapSource } from "@app/map-sources";
import { startWarmup } from "@app/warmup";
import { LocalController } from "@app/controllers/local";
import { OnlineController } from "@app/controllers/online";
import { setController } from "@app/controllers/registry";
import { AudioProvider } from "@app/fx/AudioProvider";
import { BackgroundMusic } from "@app/fx/BackgroundMusic";
import { BACKGROUND_MUSIC_TRACKS } from "@app/fx/background-music-tracks";
import { getAudio } from "@app/fx/audio";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { useApplicationBack } from "@app/hooks/dialog-stack";
import { returnHome } from "@app/screens/shared/return-home";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { LobbyScreen } from "@app/screens/lobby/LobbyScreen";
import { HomeScreen } from "@app/screens/home/HomeScreen";
import { SoloSetupScreen, type SetupConfig } from "@app/screens/setup/SoloSetupScreen";
import { SoundBoardPage } from "@app/screens/sound/SoundBoard";
import { ConnectionFailureSound } from "@app/screens/shared/ConnectionBanner";
import { HintBar } from "@app/screens/shared/HintBar";

// 应用首画后，空闲时预热同一个懒加载模块。
const GameScreen = lazy(() =>
  import("@app/screens/game/GameScreen").then((m) => ({ default: m.GameScreen })),
);

/** 旧 main.ts 记忆的 localStorage 键(选中地图)。 */
const MAP_PREF_KEY = "dafung.mapId";

/** ?seed= 复现参数(与旧 main.ts 同口径;设置屏不感知 URL,由接线方解析注入)。 */
function urlSeed(): number | undefined {
  const raw = new URLSearchParams(location.search).get("seed");
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function App() {
  const screen = useGameStore((s) => s.screen);
  const setScreen = useGameStore((s) => s.setScreen);
  const gameId = useGameStore((s) => (s.screen === "game" ? s.snapshot?.gameId : undefined));
  const roomMapId = useNetStore((s) => s.mapId);
  const [previousScreen, setPreviousScreen] = useState<Exclude<typeof screen, "game">>("setup");
  if (screen !== "game" && screen !== previousScreen) setPreviousScreen(screen);

  useEffect(startWarmup, []);

  // 只有冷启动到首页时题字。离屏、切后台或减少动态效果均结束本次开场。
  const reducedMotion = usePrefersReducedMotion();
  const [homeIntro, setHomeIntro] = useState(() => screen === "setup" && !document.hidden);
  if (homeIntro && (screen !== "setup" || reducedMotion)) setHomeIntro(false);
  useEffect(() => {
    if (!homeIntro) return;
    const finish = () => setHomeIntro(false);
    document.addEventListener("visibilitychange", finish);
    return () => document.removeEventListener("visibilitychange", finish);
  }, [homeIntro]);

  const [firstPaint, setFirstPaint] = useState<{ gameId: string; error?: string } | null>(null);
  const reportFirstPaint = useCallback(
    (error?: string) => {
      if (gameId !== undefined) setFirstPaint({ gameId, error });
    },
    [gameId],
  );
  const startError = firstPaint?.gameId === gameId ? firstPaint?.error : undefined;
  const preparing =
    gameId !== undefined && (firstPaint?.gameId !== gameId || startError !== undefined);
  const shownScreen = preparing ? previousScreen : screen;
  useApplicationBack(screen !== "setup", preparing);
  const [soundOpen, setSoundOpen] = useState(false);
  if (shownScreen !== "setup" && soundOpen) setSoundOpen(false);
  const pushHint = useGameStore((s) => s.pushHint);
  const hint = useGameStore((s) => s.hint);
  const hintLevel = useGameStore((s) => s.hintLevel);

  useLayoutEffect(() => {
    // 画面与全屏纹理同次提交，不在交接后再切换纹理。
    document.body.dataset.screen = shownScreen;
    getAudio().stop("all");
  }, [shownScreen]);

  // 布局提交只代表棋盘和触区交给 WebView。上屏与首触还要对照系统合成和输入。
  useLayoutEffect(() => {
    if (gameId === undefined) return;
    const marker = preparing ? "df.map.preparing" : "df.map.layout";
    performance.clearMarks(marker);
    performance.mark(marker);
  }, [gameId, preparing]);

  // 正式开局:加载地图 → 构造单机控制器(进程内房间编排,#398:引擎在房间 startGame
  // 同步段建好并驱动 bot 选都到轮到人类,不再有本地 beginCapitalSelection/aiSetupStep 直驱)→
  // 进 Game 屏。单机:guohao 预设在座位表首项,bot 国号由开局编排分配。
  const handleStart = useCallback(
    async (config: SetupConfig) => {
      try {
        const map = await loadMapById(getMapSource(), config.mapId);
        const controller = new LocalController(map, {
          seats: config.seats,
          targetNetWorth: config.targetNetWorth,
          seed: config.seed ?? urlSeed(),
          // ADR-0014 对局日志局头要素
          mapId: config.mapId,
        });
        setController(controller);
        setScreen("game");
        return true;
      } catch (err) {
        pushHint(`起兵失败:${(err as Error).message}`);
        return false;
      }
    },
    [pushHint, setScreen],
  );

  // 默认地图加载期间允许改选单机。离开首页后，迟到的结果不能覆盖新页面。
  const [openingLobby, setOpeningLobby] = useState(false);
  if (openingLobby && screen !== "setup") setOpeningLobby(false);
  useEffect(() => {
    if (!openingLobby) return;
    let active = true;
    async function openLobby() {
      try {
        const mapId = await getDefaultMapId();
        const map = await loadMapById(getMapSource(), mapId);
        if (!active) return;
        setController(new OnlineController(map, mapId));
        setScreen("lobby");
      } catch (err) {
        if (!active) return;
        setOpeningLobby(false);
        pushHint(`进入联机失败:${(err as Error).message}`);
      }
    }
    void openLobby();
    return () => {
      active = false;
    };
  }, [openingLobby, pushHint, setScreen]);

  // 退出联机回设置屏:销毁 controller(关 WS)+ 清房间态,避免残留泄漏到单机局
  const handleExitLobby = returnHome;

  const handleMapChange = useCallback((mapId: string) => {
    localStorage.setItem(MAP_PREF_KEY, mapId);
    // state 与 localStorage 同步(后续渲染读 state;两处永远一致)
    setInitialMapId(mapId);
  }, []);

  // 零兜底原则:默认地图唯一事实源 = 清单首项(getDefaultMapId,清单空即抛)。
  // 无 localStorage 记忆时异步解析;失败显式报错,不静默回退任何硬编码 id。
  const [initialMapId, setInitialMapId] = useState(() => localStorage.getItem(MAP_PREF_KEY));
  useEffect(() => {
    if (initialMapId) return;
    let alive = true;
    getDefaultMapId().then(
      (id) => alive && setInitialMapId(id),
      (err: Error) => pushHint(`地图清单加载失败:${err.message}`),
    );
    return () => {
      alive = false;
    };
  }, [initialMapId, pushHint]);

  const selectedMapId = screen === "lobby" ? roomMapId : initialMapId;
  useEffect(() => {
    if (selectedMapId === null || (screen !== "solo-setup" && screen !== "lobby")) return;
    void getMapSource()
      .loadMapData(selectedMapId)
      .then(async ({ tiles }) => {
        if (navigator.webdriver) return;
        const { prepareBoardArt } = await import("@app/components/board/board-raster");
        await prepareBoardArt(tiles);
      })
      .catch((error: Error) => {
        console.warn("地图预热失败", error);
      });
  }, [screen, selectedMapId]);

  // ?dev=sound 音效试听台:dev 工具直达,压过一切 store 路由(不进 screen 状态机);
  // SPA 内 URL 不变,挂载时读一次即可。
  const [devSound] = useState(() => new URLSearchParams(location.search).get("dev") === "sound");
  let content: ReactNode = null;
  if (devSound) return <SoundBoardPage />;

  if (shownScreen === "lobby") {
    content = <LobbyScreen onExit={handleExitLobby} />;
  } else if (shownScreen === "solo-setup") {
    // 冷启动时先开放设置，地图清单只影响选图和起兵。
    content = (
      <div className="relative h-full">
        <SoloSetupScreen
          onStart={handleStart}
          onBack={() => setScreen("setup")}
          mapId={initialMapId}
          mapSource={getMapSource()}
          onMapChange={handleMapChange}
        />
        {/* F4:统一 HintBar(起兵失败等);过期口径由 gameStore 统一 1.8s */}
        <HintBar hint={hint} level={hintLevel} />
      </div>
    );
  } else if (shownScreen === "setup") {
    // 首页:三个模式入口(单机 / 联机 / 选图),对局配置在 solo-setup 次级页
    content = (
      <div className="relative h-full">
        <HomeScreen
          intro={homeIntro}
          onSolo={() => setScreen("solo-setup")}
          onOnline={openingLobby ? undefined : () => setOpeningLobby(true)}
          soundOpen={soundOpen}
          onSoundOpenChange={setSoundOpen}
          initialMapId={initialMapId}
          onMapChange={handleMapChange}
          mapSource={getMapSource()}
        />
        {/* 设置屏也可见的错误提示:gameStore.hint 原本只在 Game 屏渲染,
            起兵/进联机失败在 setup 屏静默(e2e react-resilience 巡检发现)。 */}
        <HintBar hint={hint} level={hintLevel} />
      </div>
    );
  }
  const screens = (
    <div className="relative h-full w-full">
      {content !== null && (
        <div key={shownScreen} className="relative h-full w-full" inert={preparing}>
          {content}
        </div>
      )}
      {screen === "game" && (
        <div
          key="game"
          className={preparing ? "invisible absolute inset-0" : "absolute inset-0"}
          inert={preparing}
        >
          <Suspense fallback={null}>
            <GameScreen preparing={preparing} onFirstPaint={reportFirstPaint} />
          </Suspense>
        </div>
      )}
      {preparing && (
        <div className="absolute inset-0 z-50 grid place-items-center">
          <div className="max-w-[80vw] rounded border border-gold/30 bg-panel px-6 py-4 text-center">
            {startError === undefined ? (
              <p role="status">正在绘制棋盘…</p>
            ) : (
              <>
                <p role="alert">棋盘绘制失败。{startError}</p>
                <Button
                  type="button"
                  className="ink-btn mt-2 min-h-11 px-4 font-brush"
                  onClick={returnHome}
                >
                  回到首页
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
  return (
    <AudioProvider musicTracks={BACKGROUND_MUSIC_TRACKS}>
      <ConnectionFailureSound />
      {(shownScreen === "setup" || shownScreen === "solo-setup") && (
        <BackgroundMusic scene="home" active={!soundOpen} />
      )}
      {screens}
    </AudioProvider>
  );
}
