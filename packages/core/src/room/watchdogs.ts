// 房间计时仅负责自动掷骰、限时应答与电脑驱动故障。真人托管只受本席提交控制。
//   #188 自动起摇 autoRoll:Roll 相位超时 → 服务器代发 rollAndMove(行军自动化)
//   #281/#284 反应窗 reactionWait:开窗超时 → 代发「不用」(ADR-0017)
//   #642 驱动链停摆作废 stallAbort:no-progress 断链超时 → abortGame 响亮终局(零无声软锁)
import type { GameCommand, GameEngine } from "../engine/authority";
import { decisionSeatOf } from "../engine/decision-seat";
import { reactionQueriedOf, reactionSeatState } from "../engine/reaction-window";
// AUTO_ROLL_DELAY_MS 由引擎 timings.ts 定义，单机与联机共用。
import { AUTO_ROLL_DELAY_MS } from "../engine/timings";
import type { RoomClock, RoomEvent, RoomSession } from "./room";
import { reactionTimingOf } from "./reaction-deadline";
import { seatControlled } from "./player-submissions";

type UpdateFn = (room: RoomSession) => void;

/** 看门狗宿主:registry 注入的房间侧操作(与 bot-driver 的 DriveBotsHost 同由
 *  registry 内一个 ops 对象满足;watchdogs 不反向 import registry)。 */
export interface WatchdogHost {
  /** 房间会话仍存活:rooms.get(roomId) === r(fire 重校验用)。 */
  isCurrentRoom(r: RoomSession): boolean;
  /** 观测事件(可观测性基建,ADR-0007)。 */
  observe(r: RoomSession, event: RoomEvent): void;
  applyCommand(roomId: string, cmd: GameCommand, onUpdate?: UpdateFn): Promise<void>;
  /** #642 响亮终局房间入口:引擎 abortGame + persist + 常规下行广播(stallAbort 点火用)。 */
  abortGame(r: RoomSession, reason: string, onUpdate?: UpdateFn): void;
  readonly stallAbortMs: number;
  /** 定时原语(#399 Worker 时钟注入点):武装/撤表全经它,服务器=全局、单机=Worker。 */
  readonly clock: RoomClock;
}

/** 单组看门狗实例:clear=整房撤表(链重开/解散时);arm=按座位武装;disarm=按座位
 *  已应答时撤单席计时。fire 由工厂内部调度,不对外。 */
export interface Watchdog {
  clear(roomId: string): void;
  arm(r: RoomSession, seat: number, onUpdate?: UpdateFn): void;
  disarm(roomId: string, seat: number): void;
}

export interface Watchdogs {
  autoRoll: Watchdog; // #188 自动起摇
  reactionWait: Watchdog; // #281/#284 反应窗
  syncReactionTimers(r: RoomSession, onUpdate?: UpdateFn): void;
  stallAbort: Watchdog; // #642 驱动链停摆作废(出口②)
}

/** 同一序号沿用原截止时刻，序号变化则重新计时。 */
interface WatchdogSpec {
  window(r: RoomSession, seat: number): { tag: number; delayMs: number };
  fire(r: RoomSession, e: GameEngine, seat: number, onUpdate?: UpdateFn): Promise<void> | void;
}

/** 通用工厂:roomId → (座位 → {timer, seq}) 表 + clear/arm/disarm/fire 四件套。
 *  arm:同 tag 跳过(不重置倒计时),tag 变撤旧起新;unref 不拖延进程退出。
 *  disarm:应答后撤销本席计时，不影响其他席。
 *  fire:先核对本火仍属当前表项(seq 不同=已被重武装,本火过期,不动新表),删本火
 *  表项后确认仍是当前房间的未终局对局。具体动作另行核对相位和席位。
 *  定时全经注入时钟(#399):服务器=全局 setTimeout,单机=Worker 时钟(失焦照跑)。 */
function createWatchdog(spec: WatchdogSpec, host: WatchdogHost): Watchdog {
  const { clock } = host;
  const table = new Map<string, Map<number, { timer: unknown; seq: number }>>();
  const clear = (roomId: string): void => {
    const slots = table.get(roomId);
    if (!slots) return;
    for (const w of slots.values()) clock.clearTimeout(w.timer);
    table.delete(roomId);
  };
  const disarm = (roomId: string, seat: number): void => {
    const slots = table.get(roomId);
    const w = slots?.get(seat);
    if (!w) return;
    clock.clearTimeout(w.timer);
    slots!.delete(seat);
    if (slots!.size === 0) table.delete(roomId);
  };
  const fire = async (
    r: RoomSession,
    seat: number,
    armedTag: number,
    onUpdate?: UpdateFn,
  ): Promise<void> => {
    const slots = table.get(r.roomId);
    const cur = slots?.get(seat);
    if (cur == null || cur.seq !== armedTag) return; // 表项已换窗:本火过期,不动新表(#284)
    slots!.delete(seat);
    if (slots!.size === 0) table.delete(r.roomId);
    const engine = r.engine;
    if (!host.isCurrentRoom(r) || !engine || engine.isOver) return;
    await spec.fire(r, engine, seat, onUpdate);
  };
  const arm = (r: RoomSession, seat: number, onUpdate?: UpdateFn): void => {
    const win = spec.window(r, seat);
    let slots = table.get(r.roomId);
    const old = slots?.get(seat);
    if (old) {
      if (old.seq === win.tag) return; // 同窗已武装:到期时刻一次算死,不重置(#284)
      clock.clearTimeout(old.timer); // 换窗(行军续走下一城等):撤旧起新
    }
    const timer = clock.setTimeout(() => void fire(r, seat, win.tag, onUpdate), win.delayMs);
    (timer as { unref?: () => void }).unref?.(); // 宿主进程 courtesy(Worker 时钟句柄无 unref)
    (slots ??= new Map()).set(seat, { timer, seq: win.tag });
    table.set(r.roomId, slots);
  };
  return { clear, arm, disarm };
}

/** 自动起摇和驱动故障每次武装递增，撤销后旧回调不能干预新计时。 */

let armSeq = 0;

export function createWatchdogs(host: WatchdogHost): Watchdogs {
  // 所有待答席共用当前窗的截止。托管也只在截止前按策略答。
  const reactionWait = createWatchdog(
    {
      window: (r) => {
        const { seq, remainingMs } = reactionTimingOf(r);
        return { tag: seq, delayMs: remainingMs };
      },
      fire: async (r, e, seat, onUpdate) => {
        if (e.phase !== "Playing") return;
        if (e.turnPhase !== "AwaitingReaction" || e.pendingReaction == null) return;
        if (reactionSeatState(e.pendingReaction, seat) !== "waiting") return;
        if (reactionTimingOf(r).remainingMs > 0) {
          reactionWait.arm(r, seat, onUpdate);
          return;
        }
        host.observe(r, { ev: "reaction-decline", seat });
        await host.applyCommand(r.roomId, { type: "respondReaction", seat, use: false }, onUpdate);
      },
    },
    host,
  );
  return {
    reactionWait,
    syncReactionTimers(r, onUpdate) {
      const e = r.engine;
      if (e?.turnPhase !== "AwaitingReaction") return;
      const pending = e.pendingReaction;
      if (pending == null) throw new Error(`房间 ${r.roomId} 缺少挂起的响应窗`);
      for (const seat of reactionQueriedOf(pending.view)) {
        if (reactionSeatState(pending, seat) === "waiting") reactionWait.arm(r, seat, onUpdate);
        else reactionWait.disarm(r.roomId, seat);
      }
    },
    stallAbort: createWatchdog(
      {
        window: () => ({ tag: ++armSeq, delayMs: host.stallAbortMs }),
        fire: (r, e, seat, onUpdate) => {
          if (decisionSeatOf(e) !== seat || !seatControlled(r, seat)) return;
          host.abortGame(
            r,
            `驱动链停摆超时:${e.phase}/${e.turnPhase},决策座位 ${seat}(${e.players[seat].guohao}) 停摆 ${Math.round(host.stallAbortMs / 1000)} 秒无进展`,
            onUpdate,
          );
        },
      },
      host,
    ),
    // ──────────────────── 行军自动化(#188 第 1 步)────────────────────
    // 武装:AUTO_ROLL_DELAY_MS 后若仍停在同一未被托管的真人座位的 Roll 相位 → 服务器代发
    // rollAndMove(走 applyCommand 公共命令路径:submitCommand 记 cmd 行 + persist + 广播,
    // 与玩家手点同源)。离线冻结的座位同样代发——Roll 无决策内容,不因离线卡住行军;
    // 真人决策始终等本人提交。
    autoRoll: createWatchdog(
      {
        window: () => ({ tag: ++armSeq, delayMs: AUTO_ROLL_DELAY_MS }),
        /** 到点触发:重校验(房间还在/对局未终/仍停在该座位的 Roll/该座位仍未被托管——
         *  托管后 Roll 归 botAct 驱动,不重复代发)后经 applyCommand 起摇。 */
        fire: async (r, e, seat, onUpdate) => {
          if (e.phase !== "Playing") return;
          if (e.turnPhase !== "Roll" || decisionSeatOf(e) !== seat || seatControlled(r, seat))
            return;
          host.observe(r, { ev: "auto-roll", seat });
          await host.applyCommand(r.roomId, { type: "rollAndMove" }, onUpdate);
        },
      },
      host,
    ),
  };
}
