// 主页与对局设置共用的对局诊断面板。
export const GAME_DIAG_TID = {
  dialog: "game-diagnostic-dialog",
  game: (id: string) => `game-diagnostic-game-${id}`,
  copy: "game-diagnostic-copy",
  turns: "game-diagnostic-turns",
  save: "game-diagnostic-save",
  focus: "game-diagnostic-focus",
} as const;
