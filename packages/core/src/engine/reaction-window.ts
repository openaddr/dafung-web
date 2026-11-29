// 反应窗域(#281,ADR-0017):锦囊识破窗 + 行军拦检窗的开窗/应答/结算。
// ADR-0019 委托式拆分:域逻辑=自由函数,首参接 GameEngine 直接读写引擎状态;
// GameEngine 侧保留公共方法 respondReaction 与域外挂点(openReactionWindow/
// resolveDuel)的同名薄委托,packages/core/src/engine/authority.ts 反应窗区段。
import type { GameEngine } from "./authority";
import { botReactionDecision } from "./bot";
import { jinnangCardOf, type JinnangEffect } from "./jinnang";
import { emitGameEvent } from "./game-events";
import { REACTION_WINDOW_MS } from "./constants";
import { heroDieFaces } from "./skills"; // 拼点骰面数单源(#1390):持英姿者七面

// ── 反应窗类型(#281,ADR-0017;#326 types.ts 解散,ADR-0019 类型随域走)────────
export interface JinnangCounterView {
  rootCardId: string;
  rootUserSeat: number;
  negatesRoot: boolean;
  /** 上一张被本环实际拆掉的识破。直接拆根计时没有上一张识破。 */
  countered: Pick<ReactionCardSpend, "seat" | "cardId"> | null;
}

export function copyJinnangCounterView({
  rootCardId,
  rootUserSeat,
  negatesRoot,
  countered,
}: JinnangCounterView): JinnangCounterView {
  return {
    rootCardId,
    rootUserSeat,
    negatesRoot,
    countered: countered === null ? null : { seat: countered.seat, cardId: countered.cardId },
  };
}

/** 锦囊宣布反应窗的公开载荷:挂起点公告(哪个结算点、牌、使用者、目标)+ 被询问集。
 *  可见性登记(ADR-0016 投影白名单;redact 改造归传输层下一道缝,字段形状已按两档可投影设计):
 *  - public:cardId/userSeat/targets/counter —— 出牌本就公开事件,全员可见;
 *  - per-seat private:queriedBySeat —— god-view 为被询问座位全集;联机 redact 时
 *    **身份匿名、数量保留**(自己座位保留,他人一律置换 -1 匿名占位,投影单口
 *    packages/core/src/room/seat-projection.ts redactReactionView):「谁被询问」不外泄,数量必须
 *    保留——折叠器闭窗算术读 length,压成 ≤1 会在首条应答误闭窗(#461)。 */
export interface JinnangReactionView {
  kind: "jinnang";
  /** 被公告的锦囊 id(识破的对象)。 */
  cardId: string;
  /** 锦囊使用者座位。 */
  userSeat: number;
  /** 原锦囊的受击城格或受影响座位，随反识破链沿用。 */
  targets: { kind: "city" | "seat"; ids: number[] };
  /** 当前识破站住时，根计作废或恢复。 */
  counter?: JinnangCounterView;
  /** [per-seat private] 被询问座位集(符合应答资格的持牌目标;god-view 全集,投影见类型头注释)。 */
  queriedBySeat: number[];
  /** 开窗时长(毫秒,#284):引擎开窗时查 `constants.ts` `REACTION_WINDOW_MS` 写入,
   *  随 view 走——客户端横幅/倒计时投影读此字段,不再各自引常量表(单源收口;
   *  联机权威侧可经服务器 env 覆盖,两端同长自动成立)。 */
  windowMs: number;
}

/** 行军拦检反应窗的公开载荷:march 窗无私有档——被询问者=城主,城主归属可由棋盘推导,
 *  全字段 public。 */
export interface MarchReactionView {
  kind: "march";
  /** 本窗唯一可打的反应牌,恒「半路杀出」。 */
  cardId: string;
  /** 行军者(行人)座位。 */
  userSeat: number;
  /** 城主座位(=被询问者/拦检者)。 */
  ownerSeat: number;
  /** 行人途经的拦检城格。 */
  tileIndex: number;
  /** 开窗时长(毫秒,#284):同 JinnangReactionView.windowMs。 */
  windowMs: number;
}

/** 反应窗公告载荷(快照 reaction 字段的类型;两窗判别联合)。 */
export type ReactionView = JinnangReactionView | MarchReactionView;

/** 分布式 Omit(联合类型逐成员剔除;工具类型)。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** 反应窗公告载荷的开窗前形状(#284):windowMs 不由各挂点构造时散抄常量表,
 *  引擎开新窗(openReactionWindow)时按窗种类查 REACTION_WINDOW_MS 统一写入。 */
export type ReactionViewSeed = DistributiveOmit<ReactionView, "windowMs">;

/** 每个被询问座位各答一次。用牌应答携带该张锦囊的手牌位置。 */
export interface ReactionAnswer {
  seat: number;
  use: boolean;
  cardId?: string;
  handIndex?: number;
}

/** 收窗时实际扣除的反应锦囊。未生效且原样退回的应答不在此列。 */
export interface ReactionCardSpend {
  seat: number;
  cardId: string;
  /** 只有持牌座位收到实际扣除的位置。 */
  handIndex?: number;
}

type ReactionPlay = ReactionCardSpend & { handIndex: number };

interface JinnangPlay {
  userSeat: number;
  cardId: string;
  /** 出牌命令已确定的目标参数，随根锦囊保存至链终。 */
  targets: number[];
}

/** 反应窗续结算载荷:挂起点被挂起时,应答齐后按此续跑(全部序列化友好纯数据)。 */
export type ReactionPayload =
  | ({ kind: "jinnang" } & JinnangPlay)
  | {
      /** 反识破链环(#571,ADR-0060):被公告的是一张识破诡计,站住则其否定生效。 */
      kind: "counter";
      /** 识破使用者(本环公告者)。 */
      userSeat: number;
      /** 本环打出的反应牌 id(目录唯一 counter=「识破诡计」)。 */
      cardId: string;
      /** 链根:被拆的原锦囊上下文(链终续根结算)。 */
      root: JinnangPlay;
      negatesRoot: boolean;
    }
  | {
      /** 行军途经城池被挂起:拦停成功则止步该城照常落格,否则续走余下途经格。 */
      kind: "march";
      moverSeat: number;
      /** 拦检城 tile(当前窗)。 */
      tileIndex: number;
      /** 行军起点至拦检城的总步数(拦停时 lastMove 截断重算用)。 */
      stepsToTile: number;
      /** 原途经格总数(续走截断重算的 walkedCount 基准)。 */
      totalTiles: number;
      /** 当前格之后的待遍历主路格(含原落点;拦停成功即弃)。 */
      resumeTiles: number[];
      /** 原落点(拦检失败/不用时照常落此)。 */
      landIndex: number;
      /** 行军起点(拦停/续走重算 lastMove 用)。 */
      fromPos: number;
      /** 原掷骰总步数(同上)。 */
      steps: number;
    };

/** 反应窗挂起态(#281):公告 + 应答记录 + 续结算载荷。全部随快照序列化(SNAPSHOT_FIELDS
 *  单点清单);超时由权威侧提交普通 respondReaction 命令（ADR-0017）。
 *  结算中段停相位先例:AwaitingTreasureOwner(落他人城→城主三选)。 */
export interface PendingReaction {
  /** 窗实例号(#284):引擎每次开新窗 +1 的单调序号,跨整局递增,随快照序列化。
   *  房间编排按窗号登记截止时刻，客户端在窗号变化时重开计时。 */
  seq: number;
  /** 挂起点公告(快照 reaction 派生字段直接透出此结构)。 */
  view: ReactionView;
  /** 应答记录(use 与不用都占座;isBot 座位在开窗时即席代答,ADR-0017「bot 持牌即时代答」)。 */
  answers: ReactionAnswer[];
  /** 续结算载荷。 */
  payload: ReactionPayload;
}

// ──────────────────────────── 反应窗(#281,ADR-0017)────────────────────────────

/** 窗种 → 本窗可打的反应牌 effect kind(#1067 声明式映射,单源):识破窗恒 counter、
 *  行军窗恒 ambush。引擎校验(respondReaction expect)、被询问集筛选(settleJinnangPlay/
 *  announceCounterLink/marchTraverse)与 UI 镜像(GameScreen reactPlayable)同读此表,
 *  「识破窗恒 counter/行军窗恒 ambush」的字面量三元全数退役。 */
export const REACTION_EXPECT: Record<ReactionView["kind"], JinnangEffect["kind"]> = {
  jinnang: "counter",
  march: "ambush",
};

/** 只询问此牌针对的、仍在场并持有识破的其他诸侯。 */
export function counterResponders(
  g: GameEngine,
  announcerSeat: number,
  targetSeats: readonly number[],
): number[] {
  return g
    .alivePlayers()
    .map((player) => g.players.indexOf(player))
    .filter(
      (seat) =>
        seat !== announcerSeat &&
        targetSeats.includes(seat) &&
        g.players[seat].jinnangHand.some(
          (cardId) => jinnangCardOf(cardId).effect.kind === REACTION_EXPECT.jinnang,
        ),
    );
}

// 结算中段停相位先例:AwaitingTreasureOwner(落他人城→城主三选)。挂起点存 pendingReaction
// (公告+应答+续结算载荷,全序列化)→ AwaitingReaction → 应答齐 → 续结算。被询问的
// isBot 座位在开窗同一调用内即席代答(botReactionDecision，按确定性策略应答);
// 人类座位(含托管/看门狗代驾)等 respondReaction 命令——权威侧超时代发的也是这条普通
// 命令。一个反应窗内，被询问座位各应答一次。

/** 单调流水号取号(#284):反应窗实例号写入 PendingReaction.seq，由快照保留上一次编号。 */
function nextJinnangSeq(g: GameEngine): number {
  return ++g.jinnangSeq;
}

/** 开反应窗(挂点共用):置挂起态 → bot 即席代答 → 应答齐则同调用内续结算(bot 全代答时
 *  相位不外显),否则进 AwaitingReaction 等人类应答。 */
export function openReactionWindow(
  g: GameEngine,
  viewSeed: ReactionViewSeed,
  payload: ReactionPayload,
): void {
  // windowMs 随 view 走(#284 单源):开窗时长在此一处写入——EngineConfig 覆盖值
  // (联机 env E2E_REACTION_MS)优先,缺省按窗种类查 core 配置表。客户端横幅/倒计时
  // 投影与联机权威侧定时器同读快照值(两端同长自动成立),构造点不散抄常量表。
  const windowMs =
    g.reactionWindowMsOverride > 0 ? g.reactionWindowMsOverride : REACTION_WINDOW_MS[viewSeed.kind];
  const view: ReactionView = { ...viewSeed, windowMs };
  const pr: PendingReaction = { seq: nextJinnangSeq(g), view, answers: [], payload };
  g.pendingReaction = pr; // 先入引擎态:bot 即席决策与快照投影都读引擎公开字段
  const user = g.players[view.userSeat];
  const queriedTxt = reactionQueriedOf(view)
    .map((s) => g.players[s].id)
    .join("+");
  const brief =
    view.kind === "jinnang"
      ? payload.kind === "counter"
        ? `${user.guohao} 打出【${view.cardId}】(反识破),反应窗开启`
        : `${user.guohao} 使用锦囊【${view.cardId}】,反应窗开启`
      : `${user.guohao} 行军途经 ${g.players[view.ownerSeat].guohao} 的城池,可【${view.cardId}】拦检`;
  g.logEvent(
    "system",
    user.guohao,
    brief,
    `reactionWindow kind=${view.kind} card=${view.cardId} user=${user.id} queried=${queriedTxt}`,
  );
  emitGameEvent(g, view.userSeat, { kind: "reactionOpened", seq: pr.seq, view });
  autoAnswerBots(g, pr);
  if (g.pendingReaction === pr) g.turnPhase = "AwaitingReaction";
}

/** 反应窗被询问座位集(view 单源:jinnang=queriedBySeat;march=[城主])。
 *  同式镜像:packages/core/src/room/bot-driver.ts reactionQueriedSeats(传输层,#331 自 room.ts 挪入)、
 *  src/app/controllers/reaction.ts(app 层单源,react-local/online/Banner 消费)——三层注释互指。 */
export function reactionQueriedOf(view: ReactionView): number[] {
  return view.kind === "jinnang" ? view.queriedBySeat : [view.ownerSeat];
}

function reactionAllAnswered(pr: PendingReaction): boolean {
  return pr.answers.length >= reactionQueriedOf(pr.view).length;
}

/** bot 即席代答(ADR-0017 §3「bot 持牌即时代答不等满」):被询问的 isBot 座位按策略
 *  即席应答。人类座位(含托管/看门狗代驾)也不在此代答——代驾应答由权威侧驱动链按
 *  同一决策(botReactionDecision,#580 行为单源)代发;超时兜底命令由传输层代发。 */
function autoAnswerBots(g: GameEngine, pr: PendingReaction): void {
  for (const seat of reactionQueriedOf(pr.view)) {
    if (!g.players[seat].isBot) continue;
    const answer = { seat, ...botReactionDecision(g, seat) };
    const error = reactionAnswerError(g, pr, answer);
    if (error !== null) throw new Error(error);
    appendReactionAnswer(g, pr, answer);
  }
}

/** 同窗有多个用牌应答时，座次在先的那张实际打出。 */
function selectedReactionPlay(pr: PendingReaction): ReactionPlay | undefined {
  const first = pr.answers.filter(({ use }) => use).sort((a, b) => a.seat - b.seat)[0];
  if (first === undefined) return undefined;
  const { seat, cardId, handIndex } = first;
  if (cardId === undefined || handIndex === undefined)
    throw new Error("反应窗结算：用牌应答缺手牌引用");
  return { seat, cardId, handIndex };
}

/** 应答入账(校验后的唯一写口):占座 + 战报。 */
function appendReactionAnswer(g: GameEngine, pr: PendingReaction, a: ReactionAnswer): void {
  pr.answers.push(a);
  const p = g.players[a.seat];
  const closed = reactionAllAnswered(pr);
  const play = closed ? selectedReactionPlay(pr) : undefined;
  emitGameEvent(g, a.seat, {
    kind: "reactionAnswered",
    use: a.use,
    cardId: a.cardId,
    ...(a.handIndex === undefined ? {} : { handIndex: a.handIndex }),
    ...(closed ? { spentCards: play === undefined ? [] : [play] } : {}),
  });
  g.logEvent(
    "system",
    p.guohao,
    a.use ? `${p.guohao} 反应:选择【${a.cardId}】` : `${p.guohao} 反应:不用`,
    `reactionRespond seat=${p.id} use=${a.use ? 1 : 0} card=${a.cardId ?? "-"}`,
  );
  if (closed) {
    g.pendingReaction = null; // 续结算可在同一转移中开下一窗。
    if (play !== undefined) consumeReactionCard(g, play);
    resolveReactionWindow(g, pr, play);
  }
}

/** 反应窗应答(#281 公共入口,UI/bot 驱动器/联机/超时代发同走):校验「仅被询问座位、
 *  仅一次、牌位合法」后入账;应答齐即续结算。非法应答记警告并返回拒绝原因,不占应答名额。 */
export function respondReaction(
  g: GameEngine,
  seat: number,
  use: boolean,
  cardId?: string,
  handIndex?: number,
): string | void {
  if (!g.assertPhase("AwaitingReaction", "respondReaction")) return "当前没有可应答的反应窗";
  const pr = g.pendingReaction;
  if (pr == null) throw new Error("respondReaction:AwaitingReaction 相位无挂起反应窗(状态机 bug)");
  if (!reactionQueriedOf(pr.view).includes(seat)) {
    const error = `respondReaction:座位 ${seat} 非本窗被询问者`;
    g.warn(error);
    return error;
  }
  // 引擎场景可按牌名使用规则上的首张。座位提交在房间校验具体手牌位置。
  const index =
    use && handIndex === undefined && cardId !== undefined
      ? g.players[seat].jinnangHand.indexOf(cardId)
      : handIndex;
  const answer = { seat, use, cardId, handIndex: index };
  const error = reactionAnswerError(g, pr, answer);
  if (error !== null) {
    g.warn(error);
    return error;
  }
  appendReactionAnswer(g, pr, answer);
}

/** 应答的全部合法性只依赖本席手牌、公告和已应答座位。权威与座位接口同用。 */
export function reactionAnswerError(
  g: { players: readonly { jinnangHand: readonly string[] }[] },
  pr: Pick<PendingReaction, "view" | "answers">,
  { seat, use, cardId, handIndex }: ReactionAnswer,
): string | null {
  if (!reactionQueriedOf(pr.view).includes(seat))
    return `respondReaction:座位 ${seat} 非本窗被询问者`;
  if (pr.answers.some((a) => a.seat === seat)) return `respondReaction:座位 ${seat} 已应答过本窗`;
  if (use) {
    if (
      cardId === undefined ||
      handIndex === undefined ||
      !Number.isSafeInteger(handIndex) ||
      handIndex < 0 ||
      g.players[seat].jinnangHand[handIndex] !== cardId
    )
      return "respondReaction:所选反应锦囊不在该位置";
    if (jinnangCardOf(cardId).effect.kind !== REACTION_EXPECT[pr.view.kind])
      return `respondReaction:【${cardId}】非本窗可打的反应牌`;
  } else if (cardId !== undefined || handIndex !== undefined)
    return "respondReaction:选择不用时不能指定反应锦囊";
  return null;
}

/** 收窗后按挂起点续跑；拦检沿用独立的拼点与行军结算。 */
function resolveReactionWindow(g: GameEngine, pr: PendingReaction, play?: ReactionPlay): void {
  if (pr.view.kind === "march") {
    settleAmbushWindow(g, pr, play);
    return;
  }
  const { view, payload } = pr;
  if (payload.kind === "march") throw new Error("识破窗结算：挂起载荷与公告不符");
  if (play === undefined) {
    if (payload.kind === "counter") settleCounterStands(g, payload);
    else executeRootJinnang(g, payload);
    return;
  }

  logSupersededCounters(g, pr, play.seat);
  if (payload.kind === "counter") {
    const responder = g.players[play.seat];
    const announcer = g.players[payload.userSeat];
    g.logEvent(
      "system",
      responder.guohao,
      `${responder.guohao} 反识破,${announcer.guohao} 的【${payload.cardId}】作废`,
      `reactionCounterVoid card=${payload.cardId} by=${responder.id} on=${announcer.id}`,
    );
    emitGameEvent(g, play.seat, {
      kind: "jinnangVoided",
      cardId: payload.cardId,
      result: { kind: "counter", userSeat: payload.userSeat },
    });
  }
  announceCounterLink(g, play, payload, view.targets);
}

/** 反识破公告沿用根计影响范围，应答资格按本张识破针对的座位决定。 */
function announceCounterLink(
  g: GameEngine,
  { seat, cardId }: ReactionPlay,
  previous: Exclude<ReactionPayload, { kind: "march" }>,
  targets: JinnangReactionView["targets"],
): void {
  const {
    userSeat: rootUserSeat,
    cardId: rootCardId,
    targets: rootTargets,
  } = previous.kind === "jinnang" ? previous : previous.root;
  const root = { userSeat: rootUserSeat, cardId: rootCardId, targets: rootTargets };
  const negatesRoot = previous.kind === "jinnang" || !previous.negatesRoot;
  const counteredSeat = previous.userSeat;
  const targetSeats = [counteredSeat];
  const responder = g.players[seat];
  const countered = g.players[counteredSeat];
  g.logEvent(
    "system",
    responder.guohao,
    `${responder.guohao} 打出【${cardId}】,应对 ${countered.guohao} 的锦囊`,
    `reactionCounterAnnounce by=${responder.id} on=${countered.id} root=${root.cardId}`,
  );
  g.dispatchMoment("JinnangAnnounced", {
    subject: seat,
    cardId,
    reaction: true,
    targetSeats,
  });

  const payload = { kind: "counter", userSeat: seat, cardId, root, negatesRoot } as const;
  const queried = counterResponders(g, seat, targetSeats);
  if (queried.length === 0) {
    settleCounterStands(g, payload);
    return;
  }
  openReactionWindow(
    g,
    {
      kind: "jinnang",
      cardId,
      userSeat: seat,
      targets,
      queriedBySeat: queried,
      counter: {
        rootCardId,
        rootUserSeat,
        negatesRoot,
        countered:
          previous.kind === "counter" ? { seat: counteredSeat, cardId: previous.cardId } : null,
      },
    },
    payload,
  );
}

/** 链终按最后一张识破的效力裁定根锦囊。已打出的识破都已扣账。 */
function settleCounterStands(
  g: GameEngine,
  { root, userSeat, negatesRoot }: Extract<ReactionPayload, { kind: "counter" }>,
): void {
  if (!negatesRoot) {
    emitGameEvent(g, root.userSeat, { kind: "jinnangRestored", cardId: root.cardId });
    executeRootJinnang(g, root);
    return;
  }

  const responder = g.players[userSeat];
  const domain = jinnangCardOf(root.cardId).targetDomain;
  const verdict = domain === "one" || domain === "self" ? "failed" : "voided";
  g.logEvent(
    "system",
    responder.guohao,
    `${responder.guohao} 识破【${root.cardId}】,此计${verdict === "voided" ? "作废" : "落空"}`,
    `reactionCounter card=${root.cardId} by=${responder.id} voided=all`,
  );
  emitGameEvent(g, userSeat, {
    kind: "jinnangVoided",
    cardId: root.cardId,
    result: { kind: "whole", userSeat: root.userSeat, verdict },
  });
  g.settleJinnangExit();
}

function executeRootJinnang(g: GameEngine, { userSeat, cardId, targets }: JinnangPlay): void {
  g.executeJinnang(g.players[userSeat], userSeat, jinnangCardOf(cardId), targets);
  g.settleJinnangExit();
}

/** 座次落后的应答只留战报，原有手牌位置未变。 */
function logSupersededCounters(g: GameEngine, pr: PendingReaction, winnerSeat: number): void {
  const superseded = pr.answers
    .filter((answer) => answer.use && answer.seat !== winnerSeat)
    .sort((a, b) => a.seat - b.seat);
  for (const { seat, cardId } of superseded) {
    const p = g.players[seat];
    g.logEvent(
      "system",
      p.guohao,
      `${p.guohao} 的【${cardId}】无用武之地,原样收回`,
      `reactionCounterReturn seat=${p.id} card=${cardId}`,
    );
  }
}

/** 结算已生效的反应牌，扣除手牌并放入弃牌堆。 */
function consumeReactionCard(g: GameEngine, { seat, cardId, handIndex }: ReactionPlay): void {
  const p = g.players[seat];
  if (p.jinnangHand[handIndex] !== cardId)
    throw new Error("反应窗结算：所选反应锦囊已离开指定位置");
  p.jinnangHand.splice(handIndex, 1);
  p.jinnangHandCount = p.jinnangHand.length;
  g.jinnangDiscard.push(cardId);
}

/** 拦检窗结算:城主用牌 → 与行人拼点(公共结算,与连环计共用);胜=行人止步拦检城、
 *  照常落格结算(可能被交涉);平/负=牌白耗,行人续走。拦检结算内不再询问;续走
 *  途经的下一城是新挂点,不属窗内结算(深呼吸约束,#281)。 */
function settleAmbushWindow(g: GameEngine, pr: PendingReaction, play?: ReactionPlay): void {
  if (pr.view.kind !== "march" || pr.payload.kind !== "march")
    throw new Error("拦检窗结算:载荷与公告不符(状态机 bug)"); // 零兜底
  const payload = pr.payload;
  if (play == null) {
    resumeMarch(g, payload); // 不用/超时代发:续走
    return;
  }
  const duel = resolveDuel(g, play.seat, payload.moverSeat);
  const owner = g.players[play.seat];
  const mover = g.players[payload.moverSeat];
  g.logEvent(
    "system",
    owner.guohao,
    `${owner.guohao} 【半路杀出】拦检:${owner.guohao} 掷 ${duel.aRoll} 点,${mover.guohao} 掷 ${duel.bRoll} 点`,
    `reactionAmbush owner=${owner.id} mover=${mover.id} a=${duel.aRoll} b=${duel.bRoll}`,
  );
  if (duel.winnerSeat === play.seat) {
    // 拦停成功:行人止步拦检城(宣告=拼点签面胜者+止步落格 marchArrived,文字浮字不另发,#719)
    g.logEvent(
      "system",
      owner.guohao,
      `${owner.guohao} 拦检成功,${mover.guohao} 止步于此城`,
      `reactionAmbushStop owner=${owner.id} mover=${mover.id} tile=#${payload.tileIndex}`,
    );
    settleAmbushStop(g, payload);
    return;
  }
  // 平局或落败时，牌已扣除，右栏随行人续走读出拦检结果。
  emitGameEvent(g, play.seat, {
    kind: "reactionFailed",
    windowKind: "march",
    tileIndex: payload.tileIndex,
    aRoll: duel.aRoll,
    bRoll: duel.bRoll,
  });
  g.logEvent(
    "system",
    owner.guohao,
    `${owner.guohao} 拦检失败(平局/落败),【半路杀出】白耗`,
    `reactionAmbushFail owner=${owner.id} mover=${mover.id} winner=${duel.winnerSeat == null ? "tie" : g.players[duel.winnerSeat].id}`,
  );
  resumeMarch(g, payload);
}

/** 拦停落格:行人止步拦检城、照常结算该城(可能进入珍宝交涉)。lastMove 截断到
 *  拦检城(行军动画只走此)。 */
function settleAmbushStop(
  g: GameEngine,
  payload: Extract<ReactionPayload, { kind: "march" }>,
): void {
  const mover = g.players[payload.moverSeat];
  g.lastMove = g.board.computePath(payload.fromPos, payload.stepsToTile, mover.capitalIndex);
  g.settleMarchLanding(mover, payload.tileIndex);
}

/** 拦检未拦住:行人自拦检城之后续走余下途经格(逐格,可再遇新挂点),走完照常落格。 */
function resumeMarch(g: GameEngine, payload: Extract<ReactionPayload, { kind: "march" }>): void {
  const mover = g.players[payload.moverSeat];
  const walked = g.marchTraverse(
    mover,
    payload.resumeTiles,
    payload.totalTiles,
    payload.landIndex,
    payload.fromPos,
    payload.steps,
  );
  if (walked !== "landed") return; // suspended=下一城又开窗(新挂点续链);halted=续走中必停已结算
  g.settleMarchLanding(mover, payload.landIndex);
}

/** 每轮拼点结算。各席按自身骰面掷一次，公开全部点数；终局拼点由系统发起。 */
export function resolveDuelRound(
  g: GameEngine,
  seats: readonly number[],
  initiator: number | null,
) {
  const sides = seats.map((seat) => ({ seat, roll: g.dice.rollDie(heroDieFaces(g, seat)) }));
  const highestRoll = Math.max(...sides.map(({ roll }) => roll));
  const leadingSeats = sides.filter(({ roll }) => roll === highestRoll).map(({ seat }) => seat);
  const winnerSeat = leadingSeats.length === 1 ? leadingSeats[0] : null;
  emitGameEvent(g, initiator, { kind: "duelResolved", sides, winnerSeat });
  return { sides, leadingSeats, winnerSeat };
}

/** 连环计与拦检各拼一轮，按各自规则消费点数和平局；拼点不派行军掷骰时机。 */
export function resolveDuel(
  g: GameEngine,
  aSeat: number,
  bSeat: number,
): { aRoll: number; bRoll: number; winnerSeat: number | null } {
  const { sides, winnerSeat } = resolveDuelRound(g, [aSeat, bSeat], aSeat);
  return { aRoll: sides[0].roll, bRoll: sides[1].roll, winnerSeat };
}
