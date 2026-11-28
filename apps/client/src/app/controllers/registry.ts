// 控制器注册表:各屏经此取当前 GameController,单机注册 LocalController,联机注册 OnlineController。
// 实例持有方法与连接,放在模块级而不进入 zustand 可序列化状态。
import type { SeatBoardMap } from "@dafung/core/protocol/seat-queries";
import type { MapData } from "@dafung/core/engine/board-loader";
import type { GameController } from "./controller";

let current: GameController | null = null;
/** 当前对局地图原始数据(MapData)。快照不含地图(体积考虑),BoardView 需要它重建棋盘。 */
let currentMap: MapData | null = null;

/** 注册新对局的控制器与地图(换局时旧 controller 会先 destroy 释放 WS 等资源)。 */
export function setController(controller: GameController | null, map: MapData | null = null): void {
  if (current && current !== controller) current.destroy();
  current = controller;
  currentMap = map;
}

/** 取当前控制器(null = 尚未开局)。屏幕组件用它做交互入口。 */
export function getController(): GameController | null {
  return current;
}

/** 取当前对局地图数据(BoardView 的 map prop 来源;null = 尚未开局)。 */
export function getControllerMap(): MapData | null {
  return currentMap;
}

/** 取当前对局的静态查询上下文(board/catalog;null = 尚未开局),供渲染层查城名与地产定义。 */
export function getControllerContext(): SeatBoardMap | null {
  return current?.mapContext ?? null;
}

// ──────────────────────────── window.__dafung 调试钩子 ────────────────────────────
// 控制台与单次辅助可读座位局面、种植单机房间及控制演出与房间时钟。
// 类型声明见 src/app/debug.d.ts;使用边界见 ADR-0065。
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import { E2E_DEBUG_BRIDGE_KEY } from "@app/fx/timings";
import { catchupCounters, setSnapPin } from "@app/fx/catchup";
import { latestWorkerClock } from "@app/net/worker-clock";
import { collectFrameDiag } from "@app/frameDiag";
import { present } from "@app/fx/orchestrator";
import { anchorMarches } from "@app/fx/event-extract";
import { createEngineSink } from "@app/fx/sinks";
import type { PresentationEvent } from "@app/fx/presentation";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import { MAX_SEAT_COUNT, MIN_SEAT_COUNT } from "@dafung/core/engine/constants";
import type { PlantOp } from "@dafung/core/engine/planter";
import { HEROES } from "@dafung/core/engine/heroes";
import { loadMapById } from "@dafung/core/engine/map-source";
import { getDefaultMapId, getMapSource } from "@app/map-sources";
import {
  DEFAULT_GUOHAO,
  DEFAULT_TARGET_NET_WORTH,
  defaultSetupSeats,
} from "@app/screens/setup/setup-defaults";
import { LocalController } from "./local";

// 偏好键与 App.tsx MAP_PREF_KEY / SoloSetupScreen GUOHAO_PREF_KEY 保持一致;
// 直接导入整屏会把组件树带入调试桥。席位/身价/国号默认值共用 setup-defaults.ts。
const MAP_PREF_KEY = "dafung.mapId";
const GUOHAO_PREF_KEY = "dafung.guohao";

/** main.tsx 挂载前安装调试桥;仅 dev 构建或显式预置 E2E_DEBUG_BRIDGE_KEY 时注册。
 *  明确请求的单次辅助可预置桥键(ADR-0065)。 */
export function installDebugHooks(): void {
  const gated = import.meta.env.DEV || localStorage.getItem(E2E_DEBUG_BRIDGE_KEY) != null;
  if (!gated) return;
  // 快路径开局复用地图加载、LocalController 与 setController/sync/切屏,再经公共命令选都。
  // 默认值共用 setup-defaults.ts,地图/国号读取偏好。
  // seedSoloToRound 复用此链,开局后必须停在座位 0 选都门。
  const seedSolo = async (opts: { seed?: number; mapId?: string; seats?: number } = {}) => {
    // 显式席位数须与设置屏/引擎同界,先拒绝非整数,避免 defaultSetupSeats 截断。
    if (
      opts.seats != null &&
      (!Number.isInteger(opts.seats) || opts.seats < MIN_SEAT_COUNT || opts.seats > MAX_SEAT_COUNT)
    )
      throw new Error(
        `seedSolo:seats 须为 ${MIN_SEAT_COUNT}–${MAX_SEAT_COUNT} 的整数(收到 ${String(opts.seats)})`,
      );
    const source = getMapSource();
    // df.seed.* 分段量取参数解析、地图加载、控制器构造、注册、同步和选都;cost-probe 聚合读取。
    const tResolve = performance.now();
    const mapId = opts.mapId ?? localStorage.getItem(MAP_PREF_KEY) ?? (await getDefaultMapId());
    const guohao = localStorage.getItem(GUOHAO_PREF_KEY) ?? DEFAULT_GUOHAO;
    const seats = defaultSetupSeats(guohao, opts.seats);
    performance.measure("df.seed.resolve", { start: tResolve, end: performance.now() });
    const tMap = performance.now();
    const map = await loadMapById(source, mapId);
    performance.measure("df.seed.loadMapById", { start: tMap, end: performance.now() });
    const tCtor = performance.now();
    const controller = new LocalController(map, {
      seats,
      targetNetWorth: DEFAULT_TARGET_NET_WORTH,
      seed: opts.seed,
      mapId,
    });
    performance.measure("df.seed.ctor", { start: tCtor, end: performance.now() });
    const tSet = performance.now();
    // map-sources 缓存同图数据,注册时复用加载结果。
    setController(controller, await source.loadMapData(mapId));
    performance.measure("df.seed.setController", { start: tSet, end: performance.now() });
    const tSync = performance.now();
    useGameStore.getState().setScreen("game");
    performance.measure("df.seed.sync", { start: tSync, end: performance.now() });
    const { capital, decisionPoint } = controller.seatView;
    const candidates = capital?.options.filter((option) => option.available);
    if (candidates === undefined || candidates.length === 0)
      throw new Error("seedSolo:开局后本席缺少可用的选都选项");
    // 取棋盘序首个可用候选。
    const tPick = performance.now();
    const tileIndex = Math.min(...candidates.map((option) => option.tileIndex));
    const selected = controller.dispatchIntent({ type: "selectCapital", tileIndex }, decisionPoint);
    if (selected.status === "unavailable") throw new Error(selected.reason);
    const confirmed = controller.dispatchIntent({ type: "confirm" }, decisionPoint);
    if (confirmed.status === "unavailable") throw new Error(confirmed.reason);
    performance.measure("df.seed.pickCapital", { start: tPick, end: performance.now() });
  };

  /** 选首个可用的城池或招贤方案，交涉和反应放弃。 */
  const answerAtHumanStop = ({ decisionOptions }: GameController["seatView"]): SeatIntent => {
    switch (decisionOptions?.kind) {
      case "landDecision": {
        const option = decisionOptions.options.find(({ available }) => available);
        if (option === undefined) throw new Error("seedSoloToRound:没有可用城池选项");
        return { type: "chooseLand", command: option.command };
      }
      case "recruitment": {
        const option = decisionOptions.options.find(({ available }) => available);
        if (option === undefined) throw new Error("seedSoloToRound:没有可用招贤选项");
        return { type: "chooseRecruitment", optionId: option.id };
      }
      case "treasureOwner":
        return { type: "chooseTreasureMode", mode: "skip" };
      case "playJinnang":
      case "respondReaction":
        return { type: "pass" };
      default:
        throw new Error(`seedSoloToRound:无法应答 ${decisionOptions?.kind}`);
    }
  };

  const driveToRound = async (targetRound: number, opts?: { afterFirstRoll?: boolean }) => {
    const deadline = Date.now() + 120_000;
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    let lastProgress = "";
    let stallSince = 0;
    let rolled = false;
    for (;;) {
      if (Date.now() > deadline)
        throw new Error(`seedSoloToRound:120s 内未推进到第 ${targetRound} 回合(推进停滞)`);
      const controller = getController();
      if (!(controller instanceof LocalController) || controller.seatSnapshot === null)
        throw new Error("seedSoloToRound:活动单机对局丢失");
      const view = controller.seatView;
      const { phase, turnPhase, activeIndex, decisionOwner, turnNumber, round } = view.snapshot;
      if (phase === "Setup") {
        await sleep(0);
        continue;
      }
      if (phase === "GameOver")
        throw new Error(`seedSoloToRound:快进途中终局(round=${round},目标=${targetRound})`);
      if (phase !== "Playing") throw new Error(`seedSoloToRound:非 Playing 相位(${phase})`);
      const { lastEvents, eventBatchSeq } = useNetStore.getState();
      if (lastEvents?.some((event) => event.kind === "diceRolled" && event.seat === view.seat))
        rolled = true;
      const parked =
        activeIndex === view.seat &&
        decisionOwner === view.seat &&
        turnPhase !== "AwaitingReaction" &&
        turnPhase.startsWith("Awaiting") &&
        (!opts?.afterFirstRoll || rolled);
      if (parked && turnNumber >= targetRound) return { turnNumber, round, turnPhase };
      if (turnPhase === "Roll" || !view.interactive) {
        await sleep(0);
        continue;
      }
      const progress = `${turnNumber}/${round}/${turnPhase}/${eventBatchSeq}`;
      if (progress !== lastProgress) {
        lastProgress = progress;
        stallSince = Date.now();
      } else if (Date.now() - stallSince > 3000) {
        throw new Error(`seedSoloToRound:应答无进展 3s+(phase=${turnPhase} round=${round})`);
      }
      const result = controller.dispatchIntent(answerAtHumanStop(view), view.decisionPoint);
      if (result.status === "unavailable") throw new Error(result.reason);
      await sleep(0);
    }
  };
  const w = window as typeof window & { __dafung?: unknown };
  w.__dafung = {
    /** 表现态构造:原样走产品播放器与生产 sink;不改引擎或表现 store 字段。 */
    playPresentation: (events: PresentationEvent[]) => {
      const sink = createEngineSink();
      anchorMarches(events, sink);
      return present(events, sink);
    },
    /** 当前座位已收到的局面。 */
    snapshot: () => useGameStore.getState().snapshot,
    /** 重新发布本席的座位视图。 */
    sync: () => getController()?.sync(),
    /** 名将目录供招贤候选种植;候选行须含 def 与预掷 skillIds,引擎落定时原样入槽。 */
    heroDefs: () => [...HEROES],
    /** 与无浏览器测试共用种植件。单机宿主在下行摘要中发布结果。 */
    plant: (op: PlantOp) => {
      const controller = getController();
      if (!(controller instanceof LocalController)) throw new Error("plant:需要活动单机房间");
      controller.plantForDebug(op);
    },
    /** 当前控制器(交互入口)。 */
    controller: () => getController(),
    seedSolo,
    /** seedSolo 开局后由 driveToRound 推进到目标回合的稳定停靠态。
     *  afterFirstRoll 要求首掷已发生;演出排空由调用方等待。 */
    seedSoloToRound: async (opts: {
      seed?: number;
      mapId?: string;
      seats?: number;
      targetRound: number;
      afterFirstRoll?: boolean;
    }) => {
      if (!Number.isInteger(opts.targetRound) || opts.targetRound < 1)
        throw new Error(
          `seedSoloToRound:targetRound 须为 ≥1 整数(收到 ${String(opts.targetRound)})`,
        );
      await seedSolo(opts);
      return driveToRound(opts.targetRound, {
        afterFirstRoll: opts.afterFirstRoll,
      });
    },
    /** 瞬空钉:转发 catchup.setSnapPin,使 SnapshotEffects.dequeueChunk 常开吸附档。
     *  只弃未播演出、棋子直切终态,不改引擎;产品默认关闭,解除后恢复正常判档(ADR-0065)。 */
    setSnapPin: setSnapPin,
    // 冻结单机 Worker 时钟的看门狗/自动起摇/托管回调,resume 按到点序补放。
    // 未开局或联机没有 Worker 时钟,误用直接抛错。
    clockPause: () => {
      const c = latestWorkerClock();
      if (c == null) throw new Error("clockPause:无活动 Worker 时钟(仅单机对局可冻结)");
      c.pause();
    },
    clockResume: () => {
      const c = latestWorkerClock();
      if (c == null) throw new Error("clockResume:无活动 Worker 时钟(仅单机对局可冻结)");
      c.resume();
    },
    // 落后即校准诊断只读快照(ADR-0029;实体见 fx/catchup.ts)。
    fxCatchup: () => ({ ...catchupCounters }),
    // scripts/frame-probe.ts 经此读取活动帧诊/lastDump;只读,不启停采样(ADR-0047)。
    frameDiag: () => collectFrameDiag(),
  };
}
