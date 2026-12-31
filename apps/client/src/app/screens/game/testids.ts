// data-testid 单源:测试与明确请求的单次辅助从这里导入,避免字符串拼写漂移。
// 命名用 kebab-case;棋盘格定位由 BoardView/Tile 的 data-tile 承载。
import type { TreasureSaleMode } from "@dafung/core/engine/treasure-trade";

export const TESTIDS = {
  // ── 对局菜单与席位格 ──
  /** 题头国号印打开玩家详情弹窗。 */
  topbarOverview: "topbar-overview",
  worldTrend: "world-trend",
  trendStandings: "trend-standings",
  /** 三横菜单打开设置弹层。 */
  settingsButton: "settings-button",
  /** 设置钮上的战报未读金点,打开抽屉即清;已读游标归 GameScreen 本地态。 */
  settingsUnreadDot: "settings-unread-dot",
  /** 席位格列容器,一人一格。 */
  seatRail: "seat-rail",
  turnOpening: "turn-opening",
  /** 对手席位格(seat=绝对座位号);自机格单挂 seatSelf。 */
  seat: (seat: number) => `seat-${seat}` as const,
  seatCash: (seat: number) => `seat-cash-${seat}` as const,
  seatEdgeReceipt: (seat: number) => `seat-edge-receipt-${seat}` as const,
  seatEdgeLead: (seat: number) => `seat-edge-lead-${seat}` as const,
  cashFly: (seat: number) => `cash-fly-${seat}` as const,
  fxSeal: (char: string) => `fx-seal-${char}` as const,
  /** 席位计数，图标旁只显示数字。 */
  seatAttr: (seat: number, attr: "city" | "hand" | "treasure") =>
    `seat-attr-${attr}-${seat}` as const,
  /** 托管席位的常驻展示标记;开关入口为设置弹层 settingsAutopilot(ADR-0028)。 */
  seatHosted: (seat: number) => `seat-hosted-${seat}` as const,
  /** 自机格根;只在目标段挂候选点击层。 */
  seatSelf: "seat-self",

  // ── 手牌区 ──
  /** 手牌区容器(签面 + 锦囊手牌架;锦囊开关收起时不挂载)。 */
  handZone: "hand-zone",

  // ── 右栏探宝与珍宝交易 ──
  treasureExploration: "treasure-exploration",
  treasureTransfer: "treasure-transfer",
  treasureFlight: (seat: number) => `treasure-flight-${seat}` as const,
  treasureTrade: "treasure-trade",
  treasureTradeWaiting: "treasure-trade-waiting",
  treasureTradeReading: "treasure-trade-reading",
  treasureTradeItem: (id: string) => `treasure-trade-item-${id}` as const,
  treasureTradeMode: (mode: TreasureSaleMode) => `treasure-trade-mode-${mode}` as const,
  treasureTradeConfirm: "treasure-trade-confirm",
  treasureTradeSkip: "treasure-trade-skip",

  // ── 右栏资源入口 ──
  broadcastLatest: "broadcast-latest",
  broadcastEarlier: "broadcast-earlier",
  /** 锦囊、珍宝、技能和播报的页签栏。 */
  pileButtons: "pile-buttons",
  /** 锦囊页入口，重开沿用暂存的出牌步骤。 */
  jinnangToggle: "jinnang-toggle",
  /** 珍宝页入口，角标是珍宝件数。 */
  pileTreasures: "pile-treasures",
  /** 技能资源入口，角标显示持有数量。 */
  pileSkills: "pile-skills",
  pileBroadcast: "pile-broadcast",

  // ── 设置弹层 ──
  /** 弹层容器(ui/dialog 底件,题名可拖)。 */
  settingsDialog: "settings-dialog",
  settingsOverview: "settings-overview",
  settingsJinnangPiles: "settings-jinnang-piles",
  jinnangPiles: "jinnang-piles",
  discardCard: (index: number) => `discard-card-${index}` as const,
  settingsManual: "settings-manual",
  /** 音效开关(Base UI Switch;开=有声,接原 AudioProvider 单通道静音账本)。 */
  settingsSfx: "settings-sfx",
  settingsMusic: "settings-music",
  settingsMusicVolume: "settings-music-volume",
  /** 设置内的战报入口。 */
  settingsWarReport: "settings-war-report",
  settingsDiagnostic: "settings-diagnostic",
  /** 回到主页行(弃局离屏:销毁控制器回 setup)。 */
  settingsHome: "settings-home",
  /** 从座位视图回读，通过座位意图切换本席托管。 */
  settingsAutopilot: "settings-autopilot",

  // ── 战报弹窗──
  logDrawer: "log-drawer",
  /** 战报按窗口渲染,此按钮放开更早历史。 */
  logEarlier: "log-earlier",

  // ── 玩家持技 ──
  heldSkills: "held-skills",
  roundSkillDraft: "round-skill-draft",
  roundSkillHeld: "round-skill-held",
  roundSkillConfirm: "round-skill-confirm",
  modalClose: "modal-close",
  modalMinimize: "modal-minimize",
  modalBackdrop: "modal-backdrop",
  modalRestore: "modal-restore",
  /** 题名拖动把手，叠层时按容器作用域区分。 */
  modalDragHandle: "modal-drag-handle",
  /** 详情正文滚动容器。 */
  modalScrollBody: "modal-scroll-body",

  // ── 军情密探窥探弹层 ──
  /** 窥探牌列与单张查阅共用的弹窗，仅对窥方显示。 */
  peekModal: "peek-modal",
  peekReadingBack: "peek-reading-back",
  /** 被窥锦囊的查阅按钮，点牌打开该张锦囊的详情。 */
  peekCard: (cardId: string) => `peek-card-${cardId}` as const,
  /** 空手牌空态(「囊中空空」浅印;目标有效性对手牌数无守卫,真业务态)。 */
  peekEmpty: "peek-empty",

  skillCard: (skillId: string) => `skill-card-${skillId}` as const,
  skillReading: "skill-reading",
  skillReadingBack: "skill-reading-back",

  // ── 玩家详情的城池页 ──
  /** 单席名下城池清单。 */
  cityLedger: "city-ledger",
  /** 城池卡(propertyId 为城池 ID)，点按打开城池详情。 */
  cityLedgerRow: (propertyId: string) => `city-ledger-row-${propertyId}` as const,
  /** 城池行首的非交互 Tile 缩略图(propertyId=城 id)。 */
  cityLedgerThumb: (propertyId: string) => `city-ledger-thumb-${propertyId}` as const,
  /** 空态(「名下暂无城池」浅印;名下无城=真业务态,未购地/破产清场均可达)。 */
  cityLedgerEmpty: "city-ledger-empty",

  // ── 出牌动作条 ──
  /** 右栏出牌动作条。 */
  actionbar: "actionbar",
  /** 卡牌段主按钮「选择目标」「出牌」或「发动」。 */
  actionbarPlay: "actionbar-play",
  stratagemToggle: "stratagem-toggle",
  /** 无草选时的「结束出牌」按钮。 */
  actionbarPass: "actionbar-pass",
  /** 目标段主按钮，锦囊按草选显示确认动作，主动技显示「发动」。 */
  actionbarTarget: "actionbar-target",
  /** 目标段「取消」或「作罢」。 */
  actionbarCancel: "actionbar-cancel",
  actionbarReturn: "actionbar-return",
  /** 轻点切换定位，长按查阅该席。 */
  seatLocate: (seat: number) => `seat-locate-${seat}` as const,
  /** 定位期间题头国号印取消定位。 */
  seatLocateCancel: "seat-locate-cancel",
  /** 目标段席位按钮(含自机);首点选中、再点取消,打出经动作条确认。 */
  seatTarget: (seat: number) => `seat-target-${seat}` as const,
  /** 沙盘上对应已高亮棋子的目标按钮。 */
  pawnTarget: (playerId: string) => `pawn-target-${playerId}` as const,
  /** 目标城的 Tile 根挂 data-city-target;同格再点取消、点他格改选,确认/作罢走动作条。 */
  cityTarget: (tileIndex: number) => `[data-tile="${tileIndex}"][data-city-target]`,
  city: (tileIndex: number) => `[data-tile="${tileIndex}"]`,
  /** 目标段选城·选中定靶态(实金双环停持,呼吸停;Tile 根挂 data-city-target-selected)。 */
  cityTargetPicked: (tileIndex: number) => `[data-tile="${tileIndex}"][data-city-target-selected]`,
  /** 全局计数选择器，核对候选和选中总数。 */
  cityTargetAny: "[data-city-target]",
  cityTargetPickedAny: "[data-city-target-selected]",

  // ── 手牌架 ──
  /** 己方手牌行,有牌才挂载;牌架本体另挂 jinnangRack。 */
  jinnangHand: "jinnang-hand",
  jinnangCard: (cardId: string) => `jinnang-card-${cardId}` as const,
  /** 手牌架容器,承载牌行或空态。 */
  jinnangRack: "jinnang-rack",
  /** 点牌详情弹层容器,使用 ui/dialog 底件。 */
  jinnangDetail: "jinnang-detail",
  selectedJinnangText: "selected-jinnang-text",
  jinnangTargetCard: "jinnang-target-card",
  /** 决策卷轴内的操作按钮。 */
  actionButton: (action: string) => `action-${action}` as const, // action-buy / action-skip / …

  // ── 拼点签面(ADR-0030)──
  /** 沙盘上的拼点幕，按本轮参与席位显示各签与判词。 */
  duelOverlay: "duel-overlay",
  /** 参与者签面(seat = 绝对座位号;签头=玩家色底+国号,签身=骨牌大字)。 */
  duelSign: (seat: number) => `duel-sign-${seat}` as const,
  /** 中缝朱砂「拼」印(data-verdict = pending|win|tie 判词态;tie 钤变金「平」)。 */
  duelVerdict: "duel-verdict",

  // ── 响应窗 ──
  /** 当前可答窗收起时的入口，位于对局题头或正在查阅的弹窗题头。 */
  reactionEntry: "reaction-entry",
  publicReactionStatus: "public-reaction-status",
  reactionMinimize: "reaction-minimize",
  reactionHand: "reaction-hand",
  /** 进入应答后的右栏动作条。 */
  reactionBanner: "reaction-banner",
  /** 响应窗的来者和事件名称。 */
  reactionText: "reaction-text",
  /** 响应窗倒计时。 */
  reactionTimer: "reaction-timer",
  /** 「出牌」确认钮，选中可用反应锦囊即可提交。 */
  reactionConfirm: "reaction-confirm",
  /** 「不出」立即应答钮。 */
  reactionDecline: "reaction-decline",
  /** 降噪口「本回合不再询问」(点下即对当前窗应答不出,同回合后续询问静默代发)。 */
  reactionMute: "reaction-mute",

  // ── 覆盖提示 ──
  hint: "hint", // App.tsx 的提示也共用此挂点
  decisionProgress: "decision-progress", // 右栏题头在操作空位显示提交与等待进度
  /** 沙盘知会槽，承载公开亮牌、探宝结果和城损回执。 */
  noticeBanner: "notice-banner",

  landDecision: "land-decision",
  citySettlement: "city-settlement",

  // ── 选都确认 ──
  capitalCandidate: (tile: number) => `capital-candidate-${tile}` as const,
  /** 右栏选都的「确认建城」按钮。 */
  confirmCapitalOk: "confirm-capital-ok",

  // ── 未开局空态 ──
  /** 「尚未开局」卡片的「回到首页」按钮(快照缺失时的引导逃生口)。 */
  notStartedBack: "not-started-back",

  // ── 玩家详情钻入明细 ──
  /** 单席技能与珍宝页正文。 */
  seatSkills: "seat-skills",
  seatGemModal: "seat-gem-modal",

  // ── 玩家详情总览 ──
  /** 玩家详情查阅窗。 */
  warlordsOverview: "warlords-overview",
  warlordTab: (category: "skill" | "city" | "treasure" | "cash" | "cards") =>
    `warlord-tab-${category}` as const,
  seatCardHistory: "seat-card-history",
  cashLedger: "cash-ledger",
  cashAction: "cash-action",
  /** 总览行，按座次一席一行。 */
  warlordsRow: (seat: number) => `warlords-row-${seat}` as const,
  /** 行内现金与锦囊张数，仅含数值文本。 */
  warlordsCash: (seat: number) => `warlords-cash-${seat}` as const,
  warlordsHand: (seat: number) => `warlords-hand-${seat}` as const,
  /** 城池数量。 */
  warlordsCities: (seat: number) => `warlords-cities-${seat}` as const,
  /** 技能数量。 */
  warlordsSkills: (seat: number) => `warlords-skills-${seat}` as const,
  /** 珍宝数量。 */
  warlordsGems: (seat: number) => `warlords-gems-${seat}` as const,

  // ── 联机连接横幅(shared/ConnectionBanner)──
  connectionBanner: "connection-banner",
  connectionRetry: "connection-retry",
  connectionExit: "connection-exit",
} as const;
