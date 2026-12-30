// 决策卷轴/胜利屏的 data-testid 常量(kebab-case,与上层 testids.ts 约定一致)。
// 单独文件而不是并入上层 TESTIDS:卷轴组件自成目录,避免主线接线时跨文件合并冲突。
export const SCROLL_TESTIDS = {
  // ── 卷轴容器 ──
  scrollShell: "scroll-shell",
  scrollTitle: "scroll-title",
  scrollClose: "scroll-close",

  // ── 各决策卷轴 ──
  contestPrizeOption: (index: number) => `scroll-contest-prize-${index}` as const,
  contestPrizeConfirm: "scroll-contest-prize-confirm",
  bankruptcyScroll: "scroll-bankruptcy",
  bankruptcyDebt: "scroll-bankruptcy-debt",
  bankruptcyProgress: "scroll-bankruptcy-progress",
  // ── 清算预选:同种归组、逐件数量及分页,最终只提交一次清偿 ──
  bankruptcyAsset: (kind: "treasure" | "property", id: string) =>
    `scroll-bankruptcy-${kind}-${id}` as const,
  bankruptcyIncrease: (id: string) => `scroll-bankruptcy-increase-${id}` as const,
  bankruptcyDecrease: (id: string) => `scroll-bankruptcy-decrease-${id}` as const,
  bankruptcyQuantity: (id: string) => `scroll-bankruptcy-quantity-${id}` as const,
  bankruptcyConfirm: "scroll-bankruptcy-confirm",
  bankruptcyDeclare: "scroll-bankruptcy-declare",

  confirmDialog: "scroll-confirm",
  confirmOk: "scroll-confirm-ok",
  confirmCancel: "scroll-confirm-cancel",

  // ── 城池详情 ──
  tileDetailScroll: "scroll-tile-detail",
  cityLevels: (tile: number) => `city-levels-${tile}` as const,
  cityLevelsDialog: "city-levels-dialog",
  /** 有主城的当前防御与防御上限。 */
  tileDetailDefense: "scroll-tile-detail-defense",

  // ── 胜利屏 ──
  victoryScreen: "victory-screen",
  victoryTitle: "victory-title",
  victorySub: "victory-sub",
  victorySeal: "victory-seal",
  victoryInfo: "victory-info",
  /** E4(#16):终榜一行(身价降序 + 破产标注)。 */
  victoryStandings: "victory-standings",
  victoryRankSeat: (seat: number) => `victory-rank-${seat}`,
  victoryStatistics: "victory-statistics",
  victoryRestart: "victory-restart",
  statisticsDialog: "statistics-dialog",
  statisticsDiagnostic: "statistics-diagnostic",
  statisticsTurns: "statistics-turns",
  victoryTurns: "victory-turns",
  victoryTurnSelect: "victory-turn-select",
  statisticsBack: "statistics-back",
  statisticsChartSeat: (seat: number) => `statistics-chart-${seat}`,
  statisticsChooseSeat: (seat: number) => `statistics-seat-${seat}`,
  statisticsCategory: (category: string) => `statistics-category-${category}`,
  statisticsMetric: "statistics-metric",
  statisticsDetail: "statistics-detail",
  /** #642 异常终局(对局作废):作废标题 + 说明文案(壳体沿用 victory-screen,
   *  出口按钮复用 victory-restart,零新增)。 */
  victoryAbortedTitle: "victory-aborted-title",
  victoryAbortedNote: "victory-aborted-note",
} as const;
