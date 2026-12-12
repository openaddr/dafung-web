// 房间元数据、连接状态与提示由联机控制器发布。单机和联机共用事件批的演出游标。
// 操作是否在途由控制器根据当前决策点和提交回执判定。
import { create } from "zustand";
import { useSyncExternalStore } from "react";
import type { GameController } from "@app/controllers/controller";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { useGameStore } from "@app/store/gameStore";
// #117 收编:提示 TTL 统一收口 fx/timings.ts(与 gameStore 同一常量 UI.hintTtlMs)。
import { UI } from "@app/fx/timings";
import type { WireRoomFields } from "@dafung/core/protocol/wire";
// #494 重连进度形状单源(传输层产出,本 store 只透传暂存)。
import type { ReconnectProgress } from "@app/net/reconnecting-socket";

/** 座位元数据 = 协议座位形状(服务器 seatMeta 产出,单源 seat-projection.ts;
 *  字段语义见该模块,不再手抄接口)。 */
export type NetSeatMeta = WireRoomFields["seats"][number];

/** lobby / snapshot 消息共有的房间字段(clientView 两种形态都带)= 协议形状单源
 *  WireRoomFields 的客户端别名(原手抄同形接口已退役)。 */
export type NetRoomFields = WireRoomFields;

/** 联机恢复有限态:open 仅在当前连接的权威摘要/未开局大厅校准后成立。 */
export type NetConnection =
  | "idle"
  | "connecting"
  | "calibrating"
  | "open"
  | "closed"
  | "gaveUp"
  | "failed";

interface NetStoreState extends NetRoomFields {
  /** 本端座位(-1 = 未入座)。 */
  mySeat: number;
  /** calibrating 表示已建连，open 表示已完成校准。 */
  connection: NetConnection;
  /** 当前恢复尝试收到的明确错误;常驻至下一次尝试或离开会话。 */
  connectionFailure: string | null;
  /** #494 重连进度(attempt = 正在进行的第 n 次尝试,max = 放弃上限;null = 非重连中)。
   *  写入端 online.ts(透传自 ReconnectingSocket.onProgress),读取端 ConnectionBanner;
   *  底层连上(calibrating)或启动新链时由 setConnection 归零。 */
  reconnect: ReconnectProgress | null;
  /** 房主已解散(大厅/对局都该退出)。 */
  dismissed: boolean;
  /** 操作提示(加入失败/开局失败等;F4 起过期逻辑下沉到本 store,#494 起分级 TTL:
   *  error 5s / info 1.8s)。 */
  hint: string | null;
  /** 提示级别(error = 红底白字 chip;info = 灰字面板)。 */
  hintLevel: "error" | "info";
  /** 供 SnapshotEffects 提取演出的最新座位事件批。 */
  lastEvents: GameEvent[] | null;
  /** 与 SnapshotEffects 的入队游标配对，避免同一批重复播放。 */
  eventBatchSeq: number;

  /** 入座成功(REST 回包)或收到广播后统一灌房间字段。 */
  setRoom: (v: Partial<NetRoomFields> & { roomId: string }) => void;
  setMySeat: (seat: number) => void;
  setConnection: (status: NetConnection) => void;
  setConnectionFailure: (reason: string) => void;
  /** #494:重连进度入 store(透传,不加工)。 */
  setReconnect: (p: ReconnectProgress | null) => void;
  setDismissed: () => void;
  pushHint: (hint: string | null, level?: "error" | "info") => void;
  pushEventBatch: (events: GameEvent[]) => void;
  /** 重连后在座位摘要水合前清空，同时重置 SnapshotEffects 的入队游标。 */
  resetEventFace: () => void;
  /** 退出联机(回设置屏)时清空,防止残留房间态泄漏到下一次会话。 */
  reset: () => void;
}

const EMPTY: Pick<
  NetStoreState,
  | "host"
  | "started"
  | "mapId"
  | "seats"
  | "mySeat"
  | "connection"
  | "connectionFailure"
  | "reconnect"
  | "dismissed"
  | "hint"
  | "hintLevel"
  | "lastEvents"
  | "eventBatchSeq"
> = {
  host: -1,
  started: false,
  mapId: null,
  seats: [],
  mySeat: -1,
  connection: "idle",
  connectionFailure: null,
  reconnect: null,
  dismissed: false,
  hint: null,
  hintLevel: "error",
  lastEvents: null,
  eventBatchSeq: 0,
};

// F4:hint 过期定时器归 store 持有(TTL 基准 = fx/timings.ts UI.hintTtlMs,#117 收编)。
// 原三处渲染点各自 setTimeout(game 1.5s / lobby 1.8s / App+solo-setup 永不过期——
// 评审 F4 的三套口径问题);下沉后重复 push 先清旧定时器,无论哪个屏触发、是否切屏,
// 过期时长都一致。
let netHintTimer: ReturnType<typeof setTimeout> | null = null;

// #494 错误/信息分级 TTL:失败类提示照抄 info 的 1.8s 一闪而过读不完,
// error 延长到 5s(票面口径「≥5s 或不自动过期」,取自动过期——红字常驻反成噪音);
// info 维持 UI.hintTtlMs。常量落使用处:本票文件所有权不含 fx/timings.ts,收编归口后移。
const HINT_ERROR_TTL_MS = 5000;

export const useNetStore = create<NetStoreState>((set) => ({
  roomId: "",
  ...EMPTY,
  // started=true(开局首帧的 lobby/snapshot 都带)时顺手清掉残留 hint:
  // "请先选择地图"等开局失败提示若不清,切屏(进对局)后屏上定时器已卸载,
  // 会一直留在 store,下次回大厅屏重闪(TODO #5 残留路径)。开局即视作时序已过。
  setRoom: (v) => {
    if (v.started && netHintTimer != null) {
      clearTimeout(netHintTimer);
      netHintTimer = null;
    }
    set(v.started ? { ...v, hint: null } : v);
  },
  setMySeat: (mySeat) => set({ mySeat }),
  // 新一轮连接、底层连通和退出时清除旧的重连进度。
  setConnection: (connection) =>
    set({
      connection,
      connectionFailure: null,
      ...(connection === "closed" || connection === "gaveUp" || connection === "failed"
        ? {}
        : { reconnect: null }),
    }),
  setConnectionFailure: (connectionFailure) =>
    set({ connection: "failed", reconnect: null, connectionFailure }),
  // #494:重连进度透传(写入端 online.ts 订阅 ReconnectingSocket.onProgress)。
  setReconnect: (p) => set({ reconnect: p }),
  pushEventBatch: (events) =>
    set((s) => ({ lastEvents: events, eventBatchSeq: s.eventBatchSeq + 1 })),
  // #388 重连清批:事件面归零(与 SnapshotEffects 消费游标成对,见接口注释)。
  resetEventFace: () => set({ lastEvents: null, eventBatchSeq: 0 }),
  setDismissed: () => set({ dismissed: true }),
  pushHint: (hint, level = "error") => {
    if (netHintTimer != null) clearTimeout(netHintTimer); // 重复 push 先清旧定时器
    // #494 分级 TTL:error 5s / info 1.8s(见 HINT_ERROR_TTL_MS 注)。
    netHintTimer =
      hint === null
        ? null
        : setTimeout(
            () => set({ hint: null }),
            level === "error" ? HINT_ERROR_TTL_MS : UI.hintTtlMs,
          );
    set({ hint, hintLevel: level });
  },
  reset: () => {
    if (netHintTimer != null) {
      clearTimeout(netHintTimer);
      netHintTimer = null;
    }
    set({ roomId: "", ...EMPTY });
  },
}));

/** 我的座位当前是否托管中(服务器 seats 广播回读,无本地乐观态)。 */
export function myAutoPilotOn(s: NetStoreState): boolean {
  return s.seats[s.mySeat]?.autoPilot ?? false;
}

function subscribeAutopilot(notify: () => void): () => void {
  const unsubscribeNet = useNetStore.subscribe(notify);
  // 单机先接收房间座位字段，再经 sync 通知 gameStore 的订阅者。
  const unsubscribeGame = useGameStore.subscribe(notify);
  return () => {
    unsubscribeNet();
    unsubscribeGame();
  };
}

/** 联机读取本座广播，单机读取控制器已确认的本座状态。 */
export function useAutopilotOn(controller: GameController | null): boolean {
  return useSyncExternalStore(subscribeAutopilot, () => {
    const net = useNetStore.getState();
    if (net.roomId !== "") return net.mySeat >= 0 && myAutoPilotOn(net);
    return controller !== null && controller.autoPilotOn;
  });
}
