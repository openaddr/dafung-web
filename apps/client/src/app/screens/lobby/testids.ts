// 大厅屏 data-testid 常量集中导出:e2e 选择器唯一来源(同 setup/game 屏约定)。
export const LID = {
  screen: "lobby-screen",
  // 连接区(未入座时)
  create: "lobby-create",
  seatCount: "lobby-seat-count",
  target: "lobby-target",
  targetMapDefault: "lobby-target-map-default",
  targetCustom: "lobby-target-custom",
  joinInput: "lobby-join-input",
  join: "lobby-join",
  rejoin: "lobby-rejoin",
  // #279:联机服务器地址(未入座可改，手动地址会保存)
  serverBase: "lobby-server-base",
  // #766:服务器行收进「高级」details 折叠(默认收起,探活点常驻 summary;展开出地址输入)
  serverToggle: "lobby-server-toggle",
  // #559:探活状态点(挂载定性一次;checking 不渲染;点旁带文字,不只靠颜色)
  serverStatus: "lobby-server-status",
  // 房间区(已入座)
  roomCode: "room-code",
  seatRow: (n: number) => `lobby-seat-${n}` as const,
  botSeat: (n: number) => `lobby-seat-${n}-bot` as const,
  // S7:在线点文字化后,e2e 用它断言在线/离线标签(不只靠颜色)
  seatOnline: (n: number) => `lobby-seat-online-${n}` as const,
  // E7(#19):座位行国号单字方章 + 重名冲突预告行(有预告 = 开局将被前缀改名)
  seatGuohao: (n: number) => `lobby-seat-${n}-guohao` as const,
  guohaoPreview: (n: number) => `lobby-seat-${n}-guohao-preview` as const,
  mapName: "lobby-map-name",
  selectMap: "lobby-select-map",
  start: "lobby-start",
  leave: "lobby-leave",
  back: "lobby-back",
} as const;
