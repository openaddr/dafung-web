export interface HintState {
  hint: string | null;
  hintLevel: "error" | "info";
  pushHint(hint: string | null, level?: HintState["hintLevel"]): void;
}

/** 大厅与对局各自持有计时器。重复提示重新计时，主动撤销和离局都取消倒计时。 */
export class HintTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;

  replace(hint: string | null, durationMs: number, expire: () => void): void {
    this.clear();
    if (hint !== null) this.timer = setTimeout(expire, durationMs);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
