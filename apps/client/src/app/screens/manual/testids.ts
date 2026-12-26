// 手册通过 Portal 挂载，统一用 manual- 前缀区分弹层、分类、卡片和详情。
export const MANUAL_TID = {
  /** 手册题名、分类与正文的共同容器。 */
  screen: "manual-screen",
  /** 手册弹窗容器。 */
  modal: "manual-modal",
  /** 右上 X 关闭钮。 */
  close: "manual-close",
  /** 题名行拖动把手(#674 同族;手册自有前缀,不入 game 的 modal-drag-handle 族)。 */
  dragHandle: "manual-drag-handle",
  /** 体部内滚容器(#708 同规范;T4 内滚可达/不溢出断言定位口)。 */
  body: "manual-body",
  tabSkills: "manual-tab-skills",
  tabJinnang: "manual-tab-jinnang",
  tabTreasures: "manual-tab-treasures",
  /** 卡片(目录 id 参数化工厂;T2/T3 装配卡墙时挂)。 */
  card: (id: string) => `manual-card-${id}` as const,
  /** 详情叠层容器(目录 id 参数化工厂;T2/T3 装配详情时挂)。 */
  detail: (id: string) => `manual-detail-${id}` as const,
} as const;
