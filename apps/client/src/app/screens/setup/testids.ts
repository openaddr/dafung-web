// 本屏 data-testid 常量集中导出:测试选择器唯一来源,避免散落字符串拼写漂移。
// 命名约定:kebab-case,语义 = 区块 + 用途;带参数的用工厂函数。
// screen 指单机准备页。首页的定位标识见 home/testids.ts。
export const TID = {
  screen: "solo-setup-screen",
  backTop: "setup-back-top",
  seatCount: "setup-seat-count",
  target: "setup-target",
  /** 座位行(N = 0 起的座位下标;0 = 真人,其余 bot)。 */
  seatRow: (n: number) => `setup-seat-${n}`,
  seatGuohaoInput: (n: number) => `setup-seat-${n}-guohao`,
  seatType: (n: number) => `setup-seat-${n}-type`,
  guohaoTrigger: "setup-guohao-trigger",
  guohaoClose: "setup-guohao-close",
  guohaoPool: "guohao-pool",
  guohaoChar: (ch: string) => `guohao-char-${ch}`,
  /** 国号校验错误行(内联即时提示;#664 补登,SoloSetupScreen 渲染)。 */
  guohaoError: "setup-guohao-error",
  startGame: "start-game",
  currentMapName: "current-map-name",
  selectMap: "setup-select-map",
  mapPanel: "map-select-panel",
  mapItem: (id: string) => `map-item-${id}`,
  mapPreview: "map-preview",
  mapConfirm: "map-confirm",
  mapCancel: "map-cancel",
} as const;
