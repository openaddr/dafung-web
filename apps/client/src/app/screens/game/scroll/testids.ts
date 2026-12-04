// 决策卷轴/胜利屏的 data-testid 常量(kebab-case,与上层 testids.ts 约定一致)。
// 单独文件而不是并入上层 TESTIDS:卷轴组件自成目录,避免主线接线时跨文件合并冲突。
export const SCROLL_TESTIDS = {
  // ── 卷轴容器 ──
  scrollShell: "scroll-shell",
  scrollTitle: "scroll-title",
  scrollClose: "scroll-close",

  // ── 各决策卷轴 ──
  heroPickScroll: "scroll-hero-pick",
  heroPickOption: (index: number) => `scroll-hero-pick-option-${index}` as const,
  heroPickDecline: "scroll-hero-pick-decline",

  // (scroll-jinnang* 族已随旧弹窗退役删除,#256/#255:放行点迁 actionbar-pass,
  //  选项/确认 testid 族由 HandRack 的 jinnang-card-* 与动作条 actionbar-* 承担。)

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
  /** 防御值行(#1391 T5,有主城才有):「防御 当前/满值」数值本体,满值=满值表
   *  core/defense.ts 单源;无主城不渲染(免疫,无防御语义)。 */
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
