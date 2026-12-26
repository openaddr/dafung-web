import type { VictoryReason } from "@dafung/core/engine/authority";
import { netWorth } from "@dafung/core/engine/networth";
import type { runWholeGame } from "./whole-game";

export interface GameOutcome {
  finished: boolean;
  rounds: number;
  winReason: VictoryReason;
  /** 胜者终局身价(未终局 = null;finished 而 null 会在断言处炸)。 */
  winnerNetWorth: number | null;
  bankrupts: number;
}

export function gameOutcome({ engine, finished }: ReturnType<typeof runWholeGame>): GameOutcome {
  return {
    finished,
    rounds: engine.round,
    winReason: engine.winReason,
    winnerNetWorth: engine.winner === null ? null : netWorth(engine.winner),
    bankrupts: engine.players.filter((player) => player.isBankrupt).length,
  };
}

const reasonNames: Record<VictoryReason, string> = {
  TargetNetWorth: "身价达标",
  LastStanding: "群雄尽灭",
  None: "无",
  aborted: "异常作废",
};

export function formatWinReasons(counts: readonly [VictoryReason, number][]): string {
  return counts.map(([reason, count]) => `${reasonNames[reason]} ×${count}`).join(" · ");
}

export const ascending = (values: readonly number[]) => [...values].sort((a, b) => a - b);

/** 批量报告与基准区间按已升序样本的下取整位置取分位数。 */
export function quantile(sorted: readonly number[], p: number): number {
  return sorted[Math.floor(p * (sorted.length - 1))];
}

export const formatValue = (value: number) => value.toLocaleString("en-US");
