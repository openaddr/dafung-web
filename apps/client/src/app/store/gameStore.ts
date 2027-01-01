// 控制器一次发布座位可观察的局面和交互状态，组件订阅渲染。
// 同时持有屏幕、交互门与提示等 UI 态。
import { useMemo, useRef } from "react";
import { create } from "zustand";
import type {
  SeatIntent,
  SeatIntentResult,
  SeatInteractionView,
} from "@dafung/core/protocol/seat-interaction";
import type { SeatPlayer, SeatSnapshot } from "@dafung/core/protocol/seat-record";
import { HintTimer, type HintState } from "./hint";
import { UI } from "@app/fx/timings";

/** core 玩家快照行,heldSkills 记录当前技能、冷却与标记。 */
export type SnapshotPlayer = SeatPlayer;

/** 单机和联机均由控制器发布观察座位的局面。 */
export type GameSnapshot = Readonly<SeatSnapshot>;
export type SeatView = SeatInteractionView<GameSnapshot>;
export type SeatAction = (intent: SeatIntent) => SeatIntentResult;

/** 提醒跟随权威窗号。已答或托管后撤下操作和本窗的错误，免询不创建提醒。 */
export function reactionScopeOf({ snapshot, seat, reaction, autopilotOn }: SeatView) {
  const identity =
    reaction?.asked && !reaction.muted
      ? JSON.stringify([snapshot.gameId, seat, reaction.seq])
      : null;
  const scope = reaction !== null && !reaction.answered && !autopilotOn ? identity : null;
  return { identity, scope };
}

const gameHintTimer = new HintTimer();

/** 应用当前屏(setup = 首页;solo-setup = 单机配置页;lobby = 联机大厅;game = 对局)。 */
type Screen = "setup" | "solo-setup" | "lobby" | "game";

interface GameStoreState extends HintState {
  // ── 座位局面(null = 尚未开局)──
  snapshot: GameSnapshot | null;
  seatView: SeatView | null;
  /** 当前快照的反应窗在本机单调时钟上的截止时刻。 */
  reactionDeadlineAt: number | null;
  /** 房间分配的真人座位。-1 表示尚未入座。 */
  viewSeat: number;
  /** 此刻本地玩家能否操作(由控制器判定写入:UI 不自行推导,保持单一来源)。 */
  interactive: boolean;
  /** 本座位动作在途(「行军中…」提示源,与 interactive 同拍由控制器写入):
   *  命令已发未回或本座位行军会话未落定——按钮灰且轮到我时的等待条文案来源。 */
  selfPresenting: boolean;

  // ── UI 态 ──
  screen: Screen;
  hintReaction: string | null;
  /** 仅房间明确拒绝的提交带决策点。同一步重试不能清掉其他错误。 */
  hintPoint: string | null;

  // ── actions ──
  pushHint(hint: string | null, level?: HintState["hintLevel"], point?: string): void;
  setScreen: (screen: Screen) => void;
  /** 离局时清空本席局面、操作权和提示，同时切换到首页或解散面板。 */
  reset: (screen?: "setup" | "lobby") => void;
}

const EMPTY_GAME = {
  snapshot: null,
  seatView: null,
  reactionDeadlineAt: null,
  viewSeat: -1,
  interactive: false,
  selfPresenting: false,
  hint: null,
  hintLevel: "error",
  hintReaction: null,
  hintPoint: null,
} as const;

export const useGameStore = create<GameStoreState>((set) => ({
  ...EMPTY_GAME,
  screen: "setup",

  pushHint: (hint, level = "error", point: string | null = null) => {
    gameHintTimer.replace(hint, UI.hintTtlMs, () =>
      set({ hint: null, hintReaction: null, hintPoint: null }),
    );
    set(({ seatView }) => ({
      hint,
      hintLevel: level,
      hintPoint: point,
      hintReaction:
        hint !== null && level === "error" && seatView !== null
          ? reactionScopeOf(seatView).scope
          : null,
    }));
  },
  setScreen: (screen) => set({ screen }),
  reset: (screen = "setup") => {
    gameHintTimer.clear();
    set({ ...EMPTY_GAME, screen });
  },
}));

// ──────────────────────────── 派生选择器 ────────────────────────────
// 纯函数 + useGameStore 订阅:不进 store(避免双份真源),组件按需选用。

/** 座位副本只含普通记录、数组和原始值。城池的燃烧、护盾和伤害排名也随校准重新创建。
 *  比较可选字段的增减，避免漏掉首次布防或护盾到期。 */
function samePlayerData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!samePlayerData(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !samePlayerData(left[key], right[key])) return false;
  }
  return true;
}

/** sync 会产生新的 players 引用;逐席位值等时复用元素,全部复用时连数组一起复用。
 *  内容变化仍产生新引用供下游 memo 更新;各消费方独立持有自己的上一份。 */
export function useStablePlayers(players: SnapshotPlayer[]): SnapshotPlayer[] {
  const prevRef = useRef<SnapshotPlayer[] | null>(null);
  return useMemo(() => {
    const prev = prevRef.current;
    const next = players.map((p, i) =>
      prev !== null && prev[i] !== undefined && samePlayerData(prev[i], p) ? prev[i] : p,
    );
    if (prev !== null && prev.length === next.length && next.every((p, i) => prev[i] === p)) {
      return prev;
    }
    prevRef.current = next;
    return next;
  }, [players]);
}
