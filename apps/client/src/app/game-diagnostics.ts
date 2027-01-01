import type { GameController } from "./controllers/controller";
import { getController } from "./controllers/registry";
import { startFrameDiag, type FrameDiagDump } from "./frameDiag";
import { subscribeAudioPlayback } from "./fx/audio";
import { readEffectCounts } from "./fx/fxStore";
import type {
  GameArchiveIdentity,
  GameDiagnosticCapture,
  GameDiagnosticDecisions,
} from "./game-diagnostic-record";
import {
  audioFailureText,
  GameDiagnosticTimeline,
  MAX_ERROR_LENGTH,
  type GameDiagnosticControls,
  type GameDiagnosticTimelineState,
} from "./game-diagnostic-timeline";
import { archiveGameCapture } from "./gameLogArchive";
import { useGameStore } from "./store/gameStore";
import { useNetStore } from "./store/netStore";
import type { HintState } from "./store/hint";

const MAX_ERRORS = 20;

interface DiagnosticScope {
  controller: GameController;
  identity: GameArchiveIdentity;
  roomId: string;
}

interface DiagnosticScene {
  client: GameDiagnosticCapture["client"];
  state: Omit<GameDiagnosticTimelineState, "controls">;
}

interface MountedDiagnostics extends DiagnosticScope {
  appVersion: string;
  frames: ReturnType<typeof startFrameDiag>;
  timeline: GameDiagnosticTimeline;
  scene: DiagnosticScene;
  removeListeners: () => void;
  mounted: boolean;
  restart: null | { flush(): void } | "stopped";
}

let active: MountedDiagnostics | null = null;
// 联机日志错误可能先于对局屏挂载。控制器与局 ID 共同约束归属。
const recentErrors = new WeakMap<
  GameController,
  { gameId: string; entries: GameDiagnosticCapture["errors"] }
>();

function diagnosticMessage(controller: GameController, message: string): string {
  return controller
    .redactDiagnosticCredentials(message)
    .split(/[\r\n\u2028\u2029]/u, 1)[0]
    .replace(/\b(?:[a-z][a-z\d+.-]*:\/\/|blob:|data:)[^\s"'<>]+/giu, "[地址已隐去]")
    .replace(
      /\b(seatToken|connectionToken|token|authorization|claim|resume|reconnectId)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|(?:bearer\s+)?[^\s,;&}]+)/giu,
      "$1=[凭证已隐去]",
    )
    .replace(/\bbearer\s+[^\s,;&}]+/giu, "Bearer [凭证已隐去]")
    .slice(0, MAX_ERROR_LENGTH);
}

function rememberError(controller: GameController, gameId: string, message: string): void {
  let errors = recentErrors.get(controller);
  if (errors?.gameId !== gameId) {
    errors = { gameId, entries: [] };
    recentErrors.set(controller, errors);
  }
  if (errors.entries.at(-1)?.message === message) errors.entries.pop();
  errors.entries.push({ at: Date.now(), message });
  if (errors.entries.length > MAX_ERRORS) errors.entries.shift();
}

export function recordGameDiagnosticError(
  controller: GameController,
  gameId: string,
  rawMessage: string,
): void {
  if (controller.seatSnapshot?.gameId !== gameId) return;
  const message = diagnosticMessage(controller, rawMessage);
  if (message === "") return;
  rememberError(controller, gameId, message);
  if (active?.controller === controller && active.identity.gameId === gameId) {
    active.timeline.record({ kind: "error", at: performance.now(), message });
  }
}

function reactionDiagnostics(
  choices: GameController["seatView"]["reaction"],
): GameDiagnosticDecisions["reaction"] {
  if (choices === null) return null;
  const { kind, asked, answered, muted, playable } = choices;
  const canDecline = choices.canRespond && !muted;
  return {
    kind,
    asked,
    answered,
    muted,
    canDecline,
    playable: canDecline ? playable.map(({ cardId }) => cardId) : [],
  };
}

function readScene({ controller, identity, roomId }: DiagnosticScope): DiagnosticScene | null {
  const { snapshot, interactive, selfPresenting, reactionDeadlineAt } = useGameStore.getState();
  const net = useNetStore.getState();
  if (
    snapshot?.gameId !== identity.gameId ||
    controller.seatSnapshot?.gameId !== identity.gameId ||
    net.roomId !== roomId
  )
    return null;

  const { phase, setupPhase, turnPhase, round, turnNumber, activeIndex, lastLandOutcome } =
    snapshot;
  const decisionOwner =
    phase === "Setup" && setupPhase === "PickCapital"
      ? snapshot.currentSetupPlayerIndex
      : snapshot.decisionOwner;
  const turn = { phase, setupPhase, turnPhase, round, turnNumber, activeIndex, decisionOwner };
  const interaction = { interactive, selfPresenting, ...controller.diagnosticInteraction };
  const ownsDecision = interaction.seat === decisionOwner;
  const pendingLand =
    snapshot.pendingLand === null
      ? null
      : { kind: snapshot.pendingLand.kind, propertyId: snapshot.pendingLand.propertyId };
  const choices = ownsDecision
    ? snapshot.choices.map(({ id, available }) => ({ id, available }))
    : [];
  const { capital, reaction } = controller.seatView;
  const decisions = {
    capitalChoices: capital?.options.map((option) => option.tileIndex) ?? null,
    reaction: reactionDiagnostics(reaction),
  };
  const connection =
    roomId === ""
      ? null
      : {
          roomId,
          status: net.connection,
          failure:
            net.connectionFailure === null
              ? null
              : diagnosticMessage(controller, net.connectionFailure),
        };
  return {
    client: {
      ...turn,
      ...interaction,
      ...decisions,
      pendingLand,
      choices,
      lastLandOutcomeKind: lastLandOutcome === null ? null : lastLandOutcome.kind,
      lastLandOutcomeProperty: lastLandOutcome === null ? null : lastLandOutcome.propertyId,
    },
    state: {
      turn,
      interaction,
      decision: {
        ...decisions,
        pendingLand,
        choices,
        pendingDebt: snapshot.pendingDebt,
        treasureVisitor: snapshot.treasureVisitor,
        pendingJinnang: ownsDecision ? snapshot.pendingJinnang : null,
        pendingSkill: ownsDecision ? snapshot.pendingSkill : null,
        reactionSeq: snapshot.pendingReaction === null ? null : snapshot.pendingReaction.seq,
        reactionDeadlineAt,
      },
      connection,
    },
  };
}

function refreshScene(session: MountedDiagnostics): void {
  const scene = readScene(session);
  if (scene === null) return;
  session.scene = scene;
  session.timeline.observe(scene.state);
}

/** 读控制器完整同步后的投影，避免记录 store 依次写入字段时的中间态。 */
export function observeGameDiagnosticState(controller: GameController): void {
  if (active?.controller === controller) refreshScene(active);
}

export function observeGameDiagnosticControls(
  controller: GameController,
  gameId: string,
  controls: Partial<GameDiagnosticControls>,
): void {
  if (active?.controller === controller && active.identity.gameId === gameId) {
    active.timeline.observeControls(controls);
  }
}

async function saveCapture(session: MountedDiagnostics, perf: FrameDiagDump): Promise<void> {
  const { controller, identity, appVersion, scene, timeline } = session;
  const errors = recentErrors.get(controller);
  await archiveGameCapture(identity, {
    appVersion,
    capturedAt: Date.now(),
    device: {
      ua: navigator.userAgent,
      dpr: window.devicePixelRatio,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    },
    client: scene.client,
    connection: scene.state.connection,
    errors: errors?.gameId === identity.gameId ? errors.entries : [],
    perf,
    timeline: timeline.collect(),
  });
}

/** 再战在等待归档前停采，重试沿用停采时的帧诊，避免离场再次覆盖已确认的现场。 */
export async function checkpointGameDiagnostics(
  gameId: string,
  reason: "inspect" | "restart" = "inspect",
): Promise<void> {
  const session = active;
  if (session?.identity.gameId !== gameId) return;
  if (reason === "restart") {
    // 让出这次触摸的分发任务。若先切后台，立即唤醒同一笔归档，不等后台计时器。
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 0);
      session.restart = {
        flush() {
          window.clearTimeout(timer);
          resolve();
        },
      };
    });
    // 离场或换局已经由 finish 定格，迟到的任务不能覆盖旧档。
    if (active !== session) return;
    session.restart = "stopped";
  }
  refreshScene(session);
  await saveCapture(
    session,
    reason === "restart" ? session.frames.stop() : session.frames.collect(),
  );
}

function reportCaptureFailure(error: unknown): void {
  console.error("[gameDiagnostics] 对局现场归档失败:", error);
}

function finish(session: MountedDiagnostics, stopPresentation?: () => void): void {
  refreshScene(session);
  active = null;
  // 保留清理前的交互状态，音效退订留到实际收声以后。
  try {
    stopPresentation?.();
  } finally {
    session.removeListeners();
    if (session.restart !== "stopped") {
      session.restart?.flush();
      void saveCapture(session, session.frames.stop()).catch(reportCaptureFailure);
    }
  }
}

/** 正常退出时在清理交互和房间字段前同步定格，归档读取等待本次写入。 */
export function finishGameDiagnostics(
  controller: GameController,
  stopPresentation?: () => void,
): void {
  if (active?.controller === controller) finish(active, stopPresentation);
  else stopPresentation?.();
}

/** 切入对局时立即采样。对局模块、样式和首次 React 提交可能要等到下一帧以后。 */
export function watchGameEntry(appVersion: string): () => void {
  let leave: (() => void) | undefined;
  const unsubscribe = useGameStore.subscribe((state, previous) => {
    const gameId = state.screen === "game" ? state.snapshot?.gameId : undefined;
    if (gameId === (previous.screen === "game" ? previous.snapshot?.gameId : undefined)) return;
    leave?.();
    leave = undefined;
    if (gameId === undefined) return;
    const controller = getController();
    if (controller === null) throw new Error("对局入口缺少控制器");
    leave = mountGameDiagnostics(controller, gameId, appVersion, {
      preparing: true,
      peeking: false,
      target: null,
      capital: "hidden",
      jinnang: "hidden",
      reaction: "hidden",
      decisionScroll: "hidden",
    });
  });
  return () => {
    unsubscribe();
    leave?.();
  };
}

export function mountGameDiagnostics(
  controller: GameController,
  gameId: string,
  appVersion: string,
  controls: GameDiagnosticControls,
): () => void {
  const net = useNetStore.getState();
  const { roomId } = net;
  const identity: GameArchiveIdentity =
    roomId === ""
      ? { gameId, mode: "solo", mapId: controller.mapId }
      : { gameId, mode: "online", mapId: net.mapId };
  const scope = { controller, identity, roomId };
  const scene = readScene(scope);
  // 联机换局时，React 可能提交已被新局替换的屏幕。
  if (scene === null) return () => {};
  if (
    active !== null &&
    (active.controller !== controller ||
      active.identity.gameId !== gameId ||
      active.roomId !== roomId)
  ) {
    finish(active);
  }
  if (active === null) {
    const frames = startFrameDiag(readEffectCounts, gameId, scene.state);
    const timeline = new GameDiagnosticTimeline({ ...scene.state, controls }, frames.observe);
    let replayingAnchor = true;
    const unsubscribeController = controller.subscribeDiagnostics(
      ({ gameId: observedGameId, ...event }) => {
        if (observedGameId !== gameId) return;
        if ("reason" in event) event.reason = diagnosticMessage(controller, event.reason);
        timeline.record(event, replayingAnchor);
      },
    );
    replayingAnchor = false;
    const unsubscribeAudio = subscribeAudioPlayback((playback) => {
      if (controller.seatSnapshot?.gameId !== gameId) return;
      const { atMs, instanceId, sound } = playback;
      const event = { kind: "audio", at: atMs, instanceId, sound } as const;
      if (playback.kind === "start")
        timeline.record({ ...event, stage: "start", clip: playback.clip });
      else if (playback.reason === "failed") {
        const failure = {
          ...playback.failure,
          message: diagnosticMessage(controller, playback.failure.message),
        };
        if (failure.source === "play") failure.name = diagnosticMessage(controller, failure.name);
        timeline.record({ ...event, stage: "end", reason: "failed", failure });
        rememberError(controller, gameId, audioFailureText(event, failure));
      } else timeline.record({ ...event, stage: "end", reason: playback.reason });
    });
    const addError = (message: string) => recordGameDiagnosticError(controller, gameId, message);
    const recordErrorHint = (state: HintState, previous: HintState) => {
      if (
        state.hintLevel === "error" &&
        state.hint !== null &&
        (state.hint !== previous.hint || previous.hintLevel !== "error")
      )
        addError(state.hint);
    };
    const unsubscribeGame = useGameStore.subscribe((state, previous) => {
      if (state.snapshot?.gameId === gameId) recordErrorHint(state, previous);
    });
    const unsubscribeNet = useNetStore.subscribe((state, previous) => {
      if (roomId === "" || state.roomId !== roomId) return;
      if (
        state.connectionFailure !== null &&
        state.connectionFailure !== previous.connectionFailure
      ) {
        addError(state.connectionFailure);
      }
      recordErrorHint(state, previous);
    });
    const onError = (event: ErrorEvent) => addError(event.message);
    const onRejection = ({ reason }: PromiseRejectionEvent) => {
      const error: unknown = reason;
      const message = error instanceof Error ? error.message : error;
      addError(typeof message === "string" ? message : "未处理的 Promise 拒绝");
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        // 音效宿主和对局屏同拍停播，全部监听器处理完才定格。
        queueMicrotask(() => {
          if (active?.timeline !== timeline || active.restart === "stopped") return;
          if (active.restart !== null) active.restart.flush();
          else void checkpointGameDiagnostics(gameId).catch(reportCaptureFailure);
        });
      }
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    document.addEventListener("visibilitychange", onVisibility);
    active = {
      ...scope,
      appVersion,
      frames,
      timeline,
      scene,
      mounted: true,
      restart: null,
      removeListeners: () => {
        unsubscribeController();
        unsubscribeAudio();
        unsubscribeGame();
        unsubscribeNet();
        window.removeEventListener("error", onError);
        window.removeEventListener("unhandledrejection", onRejection);
        document.removeEventListener("visibilitychange", onVisibility);
      },
    };
  }
  const session = active;
  session.mounted = true;
  session.scene = scene;
  session.timeline.observe({ ...scene.state, controls });
  return () => {
    session.mounted = false;
    // StrictMode 在同一拍卸载再装订，此时继续同一采样会话。
    queueMicrotask(() => {
      if (active === session && !session.mounted) finish(session);
    });
  };
}
