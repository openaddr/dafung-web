// 每种事件分别登记座位副本的折叠方式和客户端的表现方式（ADR-0020）。
//
// ── 消费档位词汇(#430 票面五档的坐标化:fold 面 × fx 面两格)──
//   fold 面(protocol/event-fold.ts 消费):
//     must-fold        精确折:折叠落账即精确,无已知漂移;
//     fold+calibration 折+校准双覆盖:折叠落账,已知漂移窗由快照校准纠正(#384 判定表
//                      「事件+校准」双覆盖档);
//     declarative      声明性无转移:宣告性事件,折叠面零状态转移(行为=忽略,理由登记);
//     calibration-only 校准兜底:折叠面刻意不折,转移由校准节点全量覆盖。
//   fx 面(fx/event-extract.ts 消费):presented 提取演出或维护其上下文 / silent 无直接处理。
//   票面五档映射:「must-fold 精确折」「折+校准双覆盖」「声明性无转移」= fold 面三档;
//   「无折叠纯表现」= calibration-only × presented;「双面全登记」= 每 kind 恒有两格
//   (fold+fx),这正是本表的存在意义。
//
// ── 穷尽性(本票的防遗漏机器)──
//   1. 表对 GameEventBody["kind"] 穷尽(satisfies 映射类型):词汇表新增 kind 未登记
//      档位 = 编译期红(写码那一刻,非运行时);
//   2. 派生集 FoldHandledKind / FxPresentedKind(从表按面推导):两消费器 switch 只
//      case 本面活跃 kind,default 分支守卫 `Exclude<Kind, 活跃集>`——漏 case 的活跃
//      kind 落入 default = 编译期红;线上未知 kind 不在联合内,运行时照旧忽略
//      (ADR-0020 既定口径,范围定义非吞错);
//   3. 折叠器不折清单与 server 侧校准集合的「同决策对账」(#431 下行装配票)以本表为
//      对账底册:calibration-only 与 fold+calibration 的漂移窗即校准集合的消费面。
import type { GameEvent, GameEventBody } from "./game-events";

// ─────────────────────── 档位与条目型 ───────────────────────
/** 折叠面档位(protocol/event-fold.ts 对表消费)。 */
type EventFoldTier = "must-fold" | "fold+calibration" | "declarative" | "calibration-only";

/** 表现面档位(fx/event-extract.ts 对表消费)。 */
type EventFxFace = "presented" | "silent";

/** 单 kind 消费档位条目:fold/fx 两格 + 判据,词汇缺口显式声明(零消费面登记)。 */
interface EventTier {
  /** 折叠面档位。 */
  readonly fold: EventFoldTier;
  /** 表现面档位。 */
  readonly fx: EventFxFace;
  /** 判据:该档位的决策理由(判定表的机器可查正文)。 */
  readonly why: string;
  /** 词汇缺口声明(#430 票项 4):已知占位/无消费面在此显式登记,不留散文注释。 */
  readonly declaredGaps?: readonly string[];
}

// ─────────────────────── per-kind 档位表(全 kind 登记)───────────────────────
export const EVENT_TIERS = {
  // ── 回合/胜负族 ──
  gameStarted: {
    fold: "must-fold",
    fx: "presented",
    why: "公布首动者、轮次锚点及逐席起手资产，同批首回合摸牌与出牌接续落账",
  },
  setupCompleted: {
    fold: "calibration-only",
    fx: "silent",
    why: "Setup 期字段(draftOrder/offeredCapitals 等)不在事件面=校准兜底五项之五,开局全量覆盖",
  },
  turnEnded: {
    fold: "must-fold",
    fx: "silent",
    why: "回合收口:交涉窗口此时必已 resolution,清 treasureVisitor",
  },
  turnStarted: {
    fold: "fold+calibration",
    fx: "presented",
    why: "折叠推进回合并清理待处理抉择，出牌阶段由校准确认。提取时清空行军游标，终局从最后一个实际开始的回合切批",
  },
  trendRestUnpaid: {
    fold: "declarative",
    fx: "silent",
    why: "守城后余牌不足以均分，公开可领席，不触发入手或摸牌音效",
  },
  trendChanged: {
    fold: "must-fold",
    fx: "silent",
    why: "全桌同步天下大势，选择技能和出牌时直接读取已公开的活动",
  },
  trendContestChanged: {
    fold: "must-fold",
    fx: "silent",
    why: "权威逐笔公布竞赛成绩，座位直接读取全桌分数与本场结算结果",
  },
  contestPrizeGranted: {
    fold: "must-fold",
    fx: "presented",
    why: "随榜单保留公开领奖回执，资产按入账事件更新。同次领奖的三件珍宝共用一次得印",
  },
  roundSkillDraftOpened: {
    fold: "must-fold",
    fx: "presented",
    why: "上轮守城收益已结清。新轮号随事件头更新，各席候选由该席授权交付",
  },
  roundStarted: { fold: "must-fold", fx: "presented", why: "确认上一轮守城收益结算结束" },
  roundEnded: {
    fold: "must-fold",
    fx: "silent",
    why: "同步轮次锚点。守城收益从实际入账开始显示",
  },
  gameOver: {
    fold: "must-fold",
    fx: "silent",
    why: "终局同步胜者、缘由与相位，终局画面和胜利声由卷轴收口",
  },
  // ── 掷骰/行军族 ──
  diceRolled: {
    fold: "must-fold",
    fx: "presented",
    why: "lastRoll 记录原骰，含加成步数作为本次行军的计划总数",
  },
  marchArrived: {
    fold: "must-fold",
    fx: "presented",
    why: "行军落位与路径，拦停时按 interceptedBy 亮牌扣牌",
  },
  landingResolved: {
    fold: "must-fold",
    fx: "silent",
    why: "权威落格决策事实:相位/pendingLand/落格表现态/交涉到来",
  },
  capitalHalt: {
    fold: "must-fold",
    fx: "presented",
    why: "驻跸落位+OwnProperty 态;补给金额由相邻 cashChanged(reason=supply)回填",
  },
  // ── 城池族 ──
  capitalSelected: {
    fold: "must-fold",
    fx: "presented",
    why: "按权威成交费用扣款，应用都城、落位和初始持有期。下一组选都候选沿用开局校准",
  },
  propertyBought: {
    fold: "must-fold",
    fx: "presented",
    why: "现金-价/地产入册,主动支出随领域事件不产 cashChanged",
  },
  propertyUpgraded: {
    fold: "fold+calibration",
    fx: "presented",
    why: "按升级后的持有记录更新等级和防御值，防御值不超过新上限",
  },
  propertyDamaged: {
    fold: "must-fold",
    fx: "presented",
    why: "更新护盾、防御值、燃烧和伤害排行榜，公布实扣和城损结果",
  },
  propertyDefenseRestored: {
    fold: "must-fold",
    fx: "presented",
    why: "更新城池防御值与回城后清空的伤害榜，右栏公布实际恢复量",
  },
  fireWallImpact: {
    fold: "declarative",
    fx: "presented",
    why: "按施放编号指定火烧连营的声音重拍，城况与实收逐城公布",
  },
  propertyBurningChanged: {
    fold: "must-fold",
    fx: "presented",
    why: "净化生效后熄火，普通燃烧进度只随座位副本更新",
  },
  propertyShieldChanged: {
    fold: "must-fold",
    fx: "presented",
    why: "落账护盾，并在右栏回执公布授予、常规席位到期或易主清除",
  },
  cityDamageBonusChanged: {
    fold: "must-fold",
    fx: "presented",
    why: "记录行动者本实际回合的临阵磨枪加成，逐击核对实际加伤",
  },
  propertyBurningTicked: {
    fold: "declarative",
    fx: "presented",
    why: "公布到期实扣防御、护盾和消耗前的标记数，余下标记随城损事件同步",
  },
  propertyRejected: {
    fold: "declarative",
    fx: "silent",
    why: "公布自动略过城池抉择的原因，玩家可在战报查阅",
  },
  assetTransferred: {
    fold: "must-fold",
    fx: "presented",
    why: "原城主逐城出册。接手者保等级、满防、清空伤害排行榜；无接手者时回无主",
  },
  // ── 金钱族 ──
  cashChanged: {
    fold: "must-fold",
    fx: "presented",
    why: "按带符号的 delta 更新现金，客户端按结算原因展示收支",
  },
  // ── 珍宝族 ──
  treasureExplored: {
    fold: "declarative",
    fx: "presented",
    why: "公开探宝的骰点和得失，珍宝入册随 treasureGained 更新",
  },
  treasureGained: {
    fold: "must-fold",
    fx: "presented",
    why: "按权威交付的珍宝记录入册，表现为得宝音效",
  },
  treasureSold: {
    fold: "fold+calibration",
    fx: "silent",
    why: "成交时由 treasureTraded 对账，变卖时由 assetLiquidated 对账；保留既有窗沿校准",
  },
  treasureTradeSkipped: {
    fold: "declarative",
    fx: "silent",
    why: "播报列出城池和城主不交易的决定，交涉随回合结束收起",
  },
  treasureReserved: {
    fold: "must-fold",
    fx: "silent",
    why: "挂债时卖家已移出一件珍宝；之后清偿交割只更新买家库存",
  },
  treasureReturnedToDeck: {
    fold: "declarative",
    fx: "silent",
    why: "珍宝已随 treasureReserved 离开卖家库存，播报列出归还牌堆的珍宝",
  },
  treasureTraded: {
    fold: "must-fold",
    fx: "presented",
    why: "双方按成交价动账，直付时从卖家库存移出一件珍宝",
  },
  treasureStolen: {
    fold: "fold+calibration",
    fx: "presented",
    why: "从失主库存移出一件珍宝，窃方由得宝事件入册，对应的得宝印静音",
  },
  // ── 玩家技能 ──
  skillGained: {
    fold: "must-fold",
    fx: "presented",
    why: "更新持技；确实换下旧技时在来源席回显新技，普通习得只列入播报",
  },
  playerBankrupt: {
    fold: "must-fold",
    fx: "presented",
    why: "破产出局清都城、持技和手牌，按公开次序入弃牌堆，演出为破产仪式",
  },
  skillFired: {
    fold: "must-fold",
    fx: "presented",
    why: "触发成功后更新该玩家的技能冷却，渔翁得利按付款席计次，公开技名",
  },
  skillActivated: {
    fold: "must-fold",
    fx: "presented",
    why: "更新发动者的冷却。火攻指向目标城，制衡按席扣除所选手牌并公开弃牌",
  },
  // ── 锦囊族 ──
  jinnangDrawn: {
    fold: "must-fold",
    fx: "presented",
    why: "更新锦囊手牌和牌库张数，牌面按座位裁剪。本席飞入新牌并响一次纸声，其他席只提示张数",
  },
  jinnangReshuffled: {
    fold: "must-fold",
    fx: "silent",
    why: "弃牌堆全量洗回，牌库增加 count 张，弃牌堆清空。洗后牌序为暗信息，洗牌张数记入战报",
  },
  jinnangExhausted: {
    fold: "declarative",
    fx: "silent",
    why: "牌库和弃牌堆都已空，未摸到牌，播报提示锦囊已空",
  },
  jinnangTargetStepChanged: {
    fold: "must-fold",
    fx: "silent",
    why: "仅出牌席收到选定或作罢的锦囊牌位或主动技，选项集随拍末局面交付。",
  },
  jinnangAnnounced: {
    fold: "fold+calibration",
    fx: "presented",
    why: "主动出牌扣账与清除目标段载荷；反应锦囊公告提供表现。直接结算后是否还有可用暗牌由权威端判定，出牌阶段闭沿由校准同步相位。沙盘显示出牌线，右栏公示出牌。",
  },
  skillSwapOpened: {
    fold: "must-fold",
    fx: "silent",
    why: "打出随机应变后全桌进入换技相位，候选只在本席决策选项交付",
  },
  jinnangPhaseResumed: {
    fold: "must-fold",
    fx: "silent",
    why: "城损技能应答后，批内折叠出牌或出技结清后的权威相位",
  },
  reactionOpened: {
    fold: "must-fold",
    fx: "presented",
    why: "权威窗号、影响范围与时长置窗 + AwaitingReaction;表现面=窗体 UI 直读副本 pendingReaction(窗体本身不经提取器)+ 开窗轻叩音(sound=reactionOpen,#751 窎开音,窗开即响单机/联机同见)",
    declaredGaps: ["权威续结算载荷由引擎保管；事件下行只携公告与应答，副本不消费占位载荷"],
  },
  reactionAnswered: {
    fold: "must-fold",
    fx: "presented",
    why: "收窗按权威清单扣账。拦检的实际出牌见 marchArrived",
  },
  duelResolved: {
    fold: "declarative",
    fx: "presented",
    why: "公开拼点结算与签面，列参与座位、各点数及胜者。银两和终局随既有状态事件折叠",
  },
  jinnangVoided: {
    fold: "declarative",
    fx: "presented",
    why: "整张锦囊或链环作废宣告，反应锦囊已随最终应答扣账；沙盘显示识破线，右栏公示结算结果",
  },
  jinnangRestored: {
    fold: "declarative",
    fx: "presented",
    why: "根锦囊实际执行前宣布反识破恢复；效果随其自身事件折叠，表现为短回音",
  },
  jinnangInflicted: {
    fold: "must-fold",
    fx: "presented",
    why: "为兵粮寸断的目标登记跳过下次摸牌，席位标记随生效播报揭晓",
  },
  dismantleResolved: {
    fold: "must-fold",
    fx: "presented",
    why: "过河拆桥结算，实际弃牌时扣除目标的锦囊并记入公开弃牌堆，空手时只播报结果",
  },
  peekApplied: {
    fold: "declarative",
    fx: "presented",
    why: "窥探生效宣告(#575 即时一次性):窥探零客户端状态(账本已删,弹层纯演出、关闭即逝),fold 面零转移;表现=viewer-only 窥探弹层(hand 随事件走,redact 逐座位裁)",
  },
  turnDrawSkipped: {
    fold: "must-fold",
    fx: "presented",
    why: "清除兵粮寸断的待消费状态，跳过摸牌的播报与席位标记一同更新",
  },
  // ── 破产族 ──
  assetLiquidated: {
    fold: "must-fold",
    fx: "presented",
    why: "批量变卖珍宝与非都城城池:逐件现金+所得,城池出册(珍宝由 treasureSold 唯一出册);右栏公示所得(变卖城池另产回无主宣告)",
  },
  bankruptcySettled: {
    fold: "must-fold",
    fx: "presented",
    why: "清偿完成:清待偿债务与交涉,按交割及现金技能结算后的绝对余额落双方现金,避免与 treasureTraded 重复计款;表现=清偿响一次账册合拢,同次交割沿用铜钱交接",
  },
  bankruptcySwept: {
    fold: "must-fold",
    fx: "silent",
    why: "破产者清空现金和珍宝，债主应用扫账后的余额并逐件接收珍宝",
  },
} as const satisfies {
  readonly [K in GameEventBody["kind"]]: EventTier;
};

/** 事件 kind 全集(档位表的键域,消费器守卫与派生集共用)。 */
export type EventKind = GameEventBody["kind"];

/** 折叠面活跃 kind 集(从表推导):must-fold / fold+calibration 需要 switch case。 */
export type FoldHandledKind = {
  [K in EventKind]: (typeof EVENT_TIERS)[K]["fold"] extends "declarative" | "calibration-only"
    ? never
    : K;
}[EventKind];

/** 表现面活跃 kind 集(从表推导):fx=presented 需要 switch case。 */
export type FxPresentedKind = {
  [K in EventKind]: (typeof EVENT_TIERS)[K]["fx"] extends "presented" ? K : never;
}[EventKind];

// ─────────────────────── 双消费器共享批上下文(#430 票项 3)───────────────────────
/** 行动者座位契约校验(零兜底):座位型事件恒带有效 seat;null/越界=产出侧 bug,
 *  当场炸出。fold(折叠目标解析)与 extract(表现锚定)共用同一校验与文案。 */
export function eventSeat(
  players: readonly unknown[],
  ev: Pick<GameEvent, "kind" | "seat">,
): number {
  if (ev.seat === null || !Number.isInteger(ev.seat) || ev.seat < 0 || ev.seat >= players.length)
    throw new Error(`事件消费:${ev.kind} 无有效座位(seat=${ev.seat},产出侧契约违反)`);
  return ev.seat;
}

/** 目标座位解析(零兜底):事件携带的座位越界=契约违反,当场炸出(不静默写 undefined)。 */
export function eventSeatPlayer<P>(players: readonly P[], seat: number, label: string): P {
  const p = players[seat];
  if (p == null) throw new Error(`事件消费:${label} 目标座位越界 seat=${seat}(契约违反)`);
  return p;
}
