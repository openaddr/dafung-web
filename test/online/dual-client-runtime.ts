// 每个子进程只装配一个完整生产客户端;模块缓存、store、控制器、WS 与父端/另一端隔离。
import { loadMap } from "@dafung/core/engine/board-loader";
import { OnlineController } from "@app/controllers/online";
import { setController } from "@app/controllers/registry";
import { useGameStore } from "@app/store/gameStore";
import { useNetStore } from "@app/store/netStore";
import type { WebSocketLike } from "@app/net/reconnecting-socket";
import { readConnectionAuthorization } from "@dafung/core/protocol/lobby-api";
import { submissionMsg, type ServerMsg } from "@dafung/core/protocol/wire";
import guanzhongData from "../../packages/core/maps/guanzhong.json" with { type: "json" };
import type {
  DualClientObservation,
  DualClientOperation,
  DualClientRequest,
  DualClientResponse,
} from "./dual-client-observation";

const serverBase = process.argv[2];
const retryMode = process.argv[3];
if (serverBase === undefined || process.send === undefined)
  throw new Error("dual-client-runtime 必须由双端装配传入服务器地址并开启 IPC");
if (retryMode !== "automatic" && retryMode !== "held" && retryMode !== "exhausted")
  throw new Error(`未知重连控制方式:${String(retryMode)}`);

// Bun 1.3.14 无 localStorage;只补地址覆写既有通路需要的三个方法,零 DOM。
const storage = new Map<string, string>([["dafung.server-base", serverBase]]);
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string): string | null => storage.get(key) ?? null,
    setItem: (key: string, value: string): void => void storage.set(key, value),
    removeItem: (key: string): void => void storage.delete(key),
  },
  configurable: true,
});

// 只在系统边界捕获真 WS;监听历史供瞬态事件屏障使用,控制器仍收原始同一消息。
const sockets: WebSocket[] = [];
const urls: string[] = [];
const receivedTypes: string[] = [];
const events: DualClientObservation["wire"]["events"] = [];
const errors: string[] = [];
let lastReactionPoint: string | null = null;
const retryDelays: number[] = [];
const retries = new Map<number, () => void>();
let retryId = 0;
let controller: OnlineController | null = new OnlineController(
  loadMap(guanzhongData),
  "guanzhong",
  {
    socketFactory: (url) => {
      const socket = new WebSocket(url);
      sockets.push(socket);
      urls.push(url);
      socket.addEventListener("message", (message) => {
        const data = JSON.parse(String(message.data)) as ServerMsg;
        if (readConnectionAuthorization(data) !== null) return;
        receivedTypes.push(data.type);
        if (data.type === "events") events.push(...data.events);
        if (data.type === "error") errors.push(data.error);
        if (data.type === "submissionResult" && data.outcome === "rejected")
          errors.push(data.reason);
      });
      return socket as unknown as WebSocketLike;
    },
    ...(retryMode === "exhausted" ? { maxAttempts: 0 } : {}),
    ...(retryMode === "held"
      ? {
          random: () => 0.5,
          // 只冻结这一端生产 ReconnectingSocket 的退避回调,不改全局时钟或真 WS。
          timer: {
            setTimeout: (callback: () => void, ms: number): number => {
              const id = ++retryId;
              retryDelays.push(ms);
              retries.set(id, callback);
              return id;
            },
            clearTimeout: (id: unknown): void => {
              if (typeof id !== "number") throw new Error("重连定时器句柄不是数字");
              retries.delete(id);
            },
          },
        }
      : {}),
  },
);
let credentials: DualClientObservation["credentials"] = null;

function observe(): DualClientObservation {
  const game = useGameStore.getState();
  const net = useNetStore.getState();
  const snapshot = controller?.seatSnapshot ?? null;
  return {
    seat: controller === null ? -1 : controller.seat,
    hydrated: snapshot !== null,
    sessionReady: controller !== null && controller.sessionReady,
    pending: controller !== null && controller.diagnosticInteraction.pending,
    snapshot,
    game: {
      snapshot: game.snapshot,
      viewSeat: game.viewSeat,
      screen: game.screen,
      hint: game.hint,
    },
    net: {
      roomId: net.roomId,
      host: net.host,
      started: net.started,
      mapId: net.mapId,
      customTarget: net.customTarget,
      seats: net.seats,
      mySeat: net.mySeat,
      connection: net.connection,
      connectionFailure: net.connectionFailure,
      reconnect: net.reconnect,
      eventBatchSeq: net.eventBatchSeq,
      lastEvents: net.lastEvents,
    },
    wire: {
      urls: [...urls],
      readyStates: sockets.map((socket) => socket.readyState),
      receivedTypes: [...receivedTypes],
      events: [...events],
      errors: [...errors],
      retryDelays: [...retryDelays],
      retryPending: retries.size,
    },
    credentials,
  };
}

function reset(): void {
  controller?.destroy();
  controller = null;
  setController(null);
  useNetStore.getState().reset();
  useGameStore.getState().reset();
  credentials = null;
}

async function execute(operation: DualClientOperation): Promise<void> {
  if (operation.kind === "observe") return;
  if (operation.kind === "reset") {
    reset();
    return;
  }
  if (controller === null) throw new Error(`已重置的客户端不能执行 ${operation.kind}`);
  switch (operation.kind) {
    case "createRoom": {
      const { seats, seed, guohao } = operation;
      const opening = { seats, seed, guohao };
      const reply = await controller.createRoom(opening);
      credentials = { roomId: reply.roomId, seatToken: reply.seatToken };
      return;
    }
    case "joinRoom": {
      const reply = await controller.joinRoom(operation.roomId);
      credentials = { roomId: reply.roomId, seatToken: reply.seatToken };
      return;
    }
    case "pickMap":
      await controller.pickMap(operation.mapId);
      return;
    case "startGame":
      await controller.startGame();
      return;
    case "dismissRoom":
      await controller.dismissRoom();
      return;
    case "pickCapital": {
      if (
        controller.dispatchIntent({ type: "selectCapital", tileIndex: operation.tileIndex })
          .status !== "draft"
      )
        throw new Error("候选城草选失败");
      const confirmed = controller.dispatchIntent({ type: "confirm" });
      if (confirmed.status !== "submitted") throw new Error("都城确认失败");
      return;
    }
    case "declineJinnang":
      if (controller.seatSnapshot !== null && controller.seatView.jinnang?.canPass) {
        const result = controller.dispatchIntent({ type: "pass" });
        if (result.status !== "submitted") throw new Error("结束出牌未提交");
      }
      return;
    case "setAutoPilot":
      controller.setAutoPilot(operation.on);
      return;
    case "reconnect":
      controller.reconnect();
      return;
    case "closeSocket": {
      const socket = sockets.at(-1);
      if (socket === undefined || socket.readyState !== WebSocket.OPEN)
        throw new Error("没有已连接的真实 WebSocket 可断开");
      socket.close();
      return;
    }
    case "advanceReconnect": {
      if (retries.size !== 1) throw new Error(`应恰有一条待执行退避,实际:${retries.size}`);
      const [id, callback] = [...retries][0]!;
      retries.delete(id);
      callback();
      return;
    }
    case "chooseLand": {
      const result = controller.dispatchIntent({ type: "chooseLand", command: operation.command });
      if (result.status !== "submitted") throw new Error("城池抉择未提交");
      return;
    }
    case "passReaction": {
      const { decisionPoint, reaction } = controller.seatView;
      if (decisionPoint === null || !reaction?.canRespond) throw new Error("本席没有反应授权");
      lastReactionPoint = decisionPoint;
      const result = controller.dispatchIntent({ type: "pass" }, decisionPoint);
      if (result.status !== "submitted") throw new Error("反应应答未提交");
      return;
    }
    case "repeatReaction": {
      // 用旧窗曾下发的权限和新提交编号验证房间的迟到拒绝。
      const socket = sockets.at(-1);
      if (!controller.sessionReady || socket?.readyState !== WebSocket.OPEN)
        throw new Error("当前会话未校准");
      if (credentials === null || lastReactionPoint === null) throw new Error("本席未见过反应授权");
      socket.send(
        submissionMsg({
          roomId: credentials.roomId,
          seat: controller.seat,
          decisionPoint: lastReactionPoint,
          submissionId: crypto.randomUUID(),
          cmd: { type: "respondReaction", seat: controller.seat, use: false },
        }),
      );
      return;
    }
  }
}

process.on("message", async (request: DualClientRequest) => {
  let response: DualClientResponse;
  try {
    await execute(request.operation);
    response = { id: request.id, ok: true, observation: observe() };
  } catch (error) {
    response = { id: request.id, ok: false, error: String(error) };
  }
  process.send!(response);
});

// 父端正常关闭/异常退出都会断 IPC;关闭生产 WS 和重连计时器后结束本端运行环境。
process.on("disconnect", () => {
  reset();
  Reflect.deleteProperty(globalThis, "localStorage");
  process.exit(0);
});
