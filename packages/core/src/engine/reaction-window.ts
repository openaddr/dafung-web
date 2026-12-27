// 响应窗的开窗、应答与续结算。
// 被询问席通过 GameEngine.respondReaction 应答，收窗后回到挂起的结算点。
import type { MovePath } from "./board";
import type { GameEngine } from "./authority";
import { botReactionDecision } from "./bot";
import { jinnangCardOf, matchesReactionWindow } from "./jinnang";
import { emitGameEvent } from "./game-events";
import { REACTION_WINDOW_MS } from "./constants";
import type { Pindian, PindianPreview } from "./pindian";

// 响应窗类型
export interface JinnangCounterView {
  /** 原锦囊响应窗的公开窗号，整条识破链沿用。 */
  rootSeq: number;
  rootCardId: string;
  rootUserSeat: number;
  negatesRoot: boolean;
  /** 本环之前实际打出的全部识破，按出牌先后。当前牌仍由公告本身给出。 */
  previous: readonly Pick<ReactionCardSpend, "seat" | "cardId">[];
}

export function copyJinnangCounterView({
  rootSeq,
  rootCardId,
  rootUserSeat,
  negatesRoot,
  previous,
}: JinnangCounterView): JinnangCounterView {
  return {
    rootSeq,
    rootCardId,
    rootUserSeat,
    negatesRoot,
    previous: previous.map(({ seat, cardId }) => ({ seat, cardId })),
  };
}

/** 宣布时确定火源和受击城归属。后续易主、免伤都不改变这次公开范围。 */
export interface FireWallRange {
  sourceTileIndex: number;
  /** 有效受击城的城主，按驿道顺序去重，含施放者。 */
  ownerSeats: number[];
  /** 当次受击的施放者己城。 */
  ownTiles: number[];
}

/** 锦囊宣布响应窗的公开载荷:挂起点公告(哪个结算点、牌、使用者、目标)+ 被询问集。
 *  可见性登记(ADR-0016 逐座位投影):
 *  - public:cardId/userSeat/targets/counter —— 出牌本就公开事件,全员可见;
 *  - per-seat private:queriedBySeat 在权威记录受问全集，逐席只保留接收席自身。 */
export interface JinnangReactionView {
  kind: "jinnang";
  /** 被公告的锦囊 id(识破的对象)。 */
  cardId: string;
  /** 锦囊使用者座位。 */
  userSeat: number;
  /** 原锦囊的受击城格或受影响座位，随反识破链沿用。 */
  targets:
    | { kind: "city"; ids: number[]; fireWall?: FireWallRange }
    | { kind: "seat"; ids: number[] };
  /** 当前识破站住时，根计作废或恢复。 */
  counter?: JinnangCounterView;
  /** [per-seat private] 被询问座位集(符合应答资格的持牌目标;god-view 全集,投影见类型头注释)。 */
  queriedBySeat: number[];
  /** 开窗时长(毫秒,#284):引擎开窗时查 `constants.ts` `REACTION_WINDOW_MS` 写入,
   *  随 view 走——客户端横幅/倒计时投影读此字段,不再各自引常量表(单源收口;
   *  联机权威侧可经服务器 env 覆盖,两端同长自动成立)。 */
  windowMs: number;
}

/** 行军拦检响应窗的公开载荷:march 窗无私有档——被询问者=城主,城主归属可由棋盘推导,
 *  全字段 public。 */
export interface MarchReactionView {
  kind: "march";
  /** 本窗唯一可打的反应牌,恒「半路杀出」。 */
  cardId: string;
  /** 行军者(行人)座位。 */
  userSeat: number;
  /** 城主座位(=被询问者/拦检者)。 */
  ownerSeat: number;
  /** 原骰、含加成的计划总步数和截至拦检城的实际路径。 */
  die: number;
  totalSteps: number;
  path: MovePath;
  /** 行人途经的拦检城格。 */
  tileIndex: number;
  /** 开窗时长(毫秒,#284):同 JinnangReactionView.windowMs。 */
  windowMs: number;
}

export interface PindianReactionView {
  kind: "pindian";
  userSeat: number;
  cardId: string;
  preview: PindianPreview;
  queriedBySeat: number[];
  windowMs: number;
}

export type ReactionView = JinnangReactionView | MarchReactionView | PindianReactionView;

/** 分布式 Omit(联合类型逐成员剔除;工具类型)。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** 响应窗公告载荷的开窗前形状(#284):windowMs 不由各挂点构造时散抄常量表,
 *  引擎开新窗(openReactionWindow)时按窗种类查 REACTION_WINDOW_MS 统一写入。 */
export type ReactionViewSeed = DistributiveOmit<ReactionView, "windowMs">;

/** 每个被询问座位各答一次。用牌应答携带该张锦囊的手牌位置。 */
export interface ReactionAnswer {
  seat: number;
  use: boolean;
  cardId?: string;
  handIndex?: number;
  /** 仅在用半路杀出时指定，确认后保密至行人到达该城。 */
  targetTileIndex?: number;
}

/** 实际扣除的反应锦囊。未生效且原样退回的应答不在此列。 */
export interface ReactionCardSpend {
  seat: number;
  cardId: string;
  /** 只有持牌座位收到实际扣除的位置。 */
  handIndex?: number;
}

type ReactionPlay = ReactionCardSpend & { handIndex: number };

/** 本次行军中已做出决定的城主。放行与指定拦检城都只问一次。 */
export type MarchDecision =
  | { seat: number; use: false }
  | (ReactionPlay & { use: true; targetTileIndex: number });

interface JinnangPlay {
  userSeat: number;
  cardId: string;
  /** 妙计的实牌在弃牌堆中的位置，不随同名弃牌或后续识破改变。 */
  original?: { cardId: string; discardIndex: number };
  /** 出牌命令已确定的目标参数，随根锦囊保存至链终。 */
  targets: number[];
}

/** 响应窗续结算载荷:挂起点被挂起时,应答齐后按此续跑(全部序列化友好纯数据)。 */
export type ReactionPayload =
  | ({ kind: "jinnang" } & JinnangPlay)
  | { kind: "pindian"; pindian: Pindian }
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
      /** 完整行军路径在 lastMove。此前各席决定仅存于权威，不进入开窗公告。 */
      kind: "march";
      stepsToTile: number;
      marchTargets: number[];
      decisions: MarchDecision[];
    };

/** 响应窗挂起态(#281):公告 + 应答记录 + 续结算载荷。全部随快照序列化(SNAPSHOT_FIELDS
 *  单点清单);超时由权威侧提交普通 respondReaction 命令（ADR-0017）。
 *  结算中段停相位先例:AwaitingTreasureOwner(落他人城→城主三选)。 */
export interface PendingReaction {
  /** 窗实例号(#284):引擎每次开新窗 +1 的单调序号,跨整局递增,随快照序列化。
   *  房间编排按窗号登记截止时刻，客户端在窗号变化时重开计时。 */
  seq: number;
  /** 挂起点公告，与开窗事件同形。 */
  view: ReactionView;
  /** 应答记录(use 与不用都占座;isBot 座位在开窗时即席代答,ADR-0017「bot 持牌即时代答」)。 */
  answers: ReactionAnswer[];
  /** 续结算载荷。 */
  payload: ReactionPayload;
}

// ──────────────────────────── 响应窗(#281,ADR-0017)────────────────────────────

/** 只询问此牌针对的、仍在场并持有识破的其他玩家。 */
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
        g.players[seat].jinnangHand.some((id) => matchesReactionWindow(id, "jinnang")),
    );
}

// 结算中段停相位先例:AwaitingTreasureOwner(落他人城→城主三选)。挂起点存 pendingReaction
// (公告+应答+续结算载荷,全序列化)→ AwaitingReaction → 应答齐 → 续结算。被询问的
// isBot 座位在开窗同一调用内即席代答(botReactionDecision，按确定性策略应答);
// 人类座位(含托管/看门狗代驾)等 respondReaction 命令——权威侧超时代发的也是这条普通
// 命令。一个响应窗内，被询问座位各应答一次。

/** 单调流水号取号(#284):响应窗实例号写入 PendingReaction.seq，由快照保留上一次编号。 */
function nextJinnangSeq(g: GameEngine): number {
  return ++g.jinnangSeq;
}

/** 开响应窗(挂点共用):置挂起态 → bot 即席代答 → 应答齐则同调用内续结算(bot 全代答时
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
        ? `${user.guohao} 打出【${view.cardId}】（反识破），等待其他玩家应答`
        : `${user.guohao} 使用锦囊【${view.cardId}】，等待其他玩家应答`
      : view.kind === "march"
        ? `${user.guohao} 行军途经 ${g.players[view.ownerSeat].guohao} 的城池，城主可打出【${view.cardId}】将其拦停`
        : "拼点骰点已亮出，等待加点应答";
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

/** 拦检窗只询问城主。锦囊和拼点窗的询问名单按席投影。 */
export function reactionQueriedOf(view: ReactionView): readonly number[] {
  return view.kind === "march" ? [view.ownerSeat] : view.queriedBySeat;
}

/** 已答席等待同窗其他人时仍是受问席，继续接收本窗时限。 */
export function reactionQueriesSeat(view: ReactionView, seat: number): boolean {
  return seat >= 0 && reactionQueriedOf(view).includes(seat);
}

function hasAnswered(answers: readonly ReactionAnswer[], seat: number): boolean {
  return answers.some((answer) => answer.seat === seat);
}

/** 权威与座位副本各自按可见的公告和应答记录判断，不依赖权威的续结算载荷。 */
export function reactionSeatState(
  { view, answers }: Pick<PendingReaction, "view" | "answers">,
  seat: number,
): "unasked" | "waiting" | "answered" {
  if (!reactionQueriesSeat(view, seat)) return "unasked";
  return hasAnswered(answers, seat) ? "answered" : "waiting";
}

/** 按权威询问顺序列出待答席，选择由谁代答交给驱动方。 */
export function pendingReactionSeats({ view, answers }: PendingReaction): number[] {
  return reactionQueriedOf(view).filter((seat) => !hasAnswered(answers, seat));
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

/** 拼点参与者各自加点。识破链仍由座次在先的用牌者生效。 */
function selectedReactionPlays(pr: PendingReaction): ReactionPlay[] {
  const chosen = pr.answers.filter(({ use }) => use).sort((a, b) => a.seat - b.seat);
  return (pr.view.kind === "pindian" ? chosen : chosen.slice(0, 1)).map(
    ({ seat, cardId, handIndex }) => {
      if (cardId === undefined || handIndex === undefined)
        throw new Error("响应窗结算：用牌应答缺手牌引用");
      return { seat, cardId, handIndex };
    },
  );
}

/** 应答入账：记录本席选择供权威审计，收齐后公布扣牌清单。 */
function appendReactionAnswer(g: GameEngine, pr: PendingReaction, a: ReactionAnswer): void {
  pr.answers.push(a);
  const p = g.players[a.seat];
  const closed = reactionAllAnswered(pr);
  const spentCards = !closed
    ? undefined
    : pr.payload.kind === "march"
      ? []
      : selectedReactionPlays(pr);
  emitGameEvent(g, a.seat, {
    kind: "reactionAnswered",
    use: a.use,
    cardId: a.cardId,
    ...(a.handIndex === undefined ? {} : { handIndex: a.handIndex }),
    ...(a.targetTileIndex === undefined ? {} : { targetTileIndex: a.targetTileIndex }),
    ...(spentCards === undefined ? {} : { spentCards }),
  });
  g.logEvent(
    "system",
    p.guohao,
    a.use ? `${p.guohao} 反应:选择【${a.cardId}】` : `${p.guohao} 反应:不用`,
    `reactionRespond seat=${p.id} use=${a.use ? 1 : 0} card=${a.cardId ?? "-"}`,
  );
  if (spentCards !== undefined) {
    g.pendingReaction = null; // 续结算可在同一转移中开下一窗。
    for (const play of spentCards) consumeReactionCard(g, play);
    if (pr.payload.kind === "march") {
      const { stepsToTile, decisions } = pr.payload;
      g.marchTraverse(stepsToTile, [...decisions, marchDecision(a)]);
    } else if (pr.payload.kind === "pindian") {
      g.settlePindian(pr.payload.pindian, spentCards);
    } else {
      resolveReactionWindow(g, pr, spentCards[0]);
    }
  }
}

/** 响应窗应答(#281 公共入口,UI/bot 驱动器/联机/超时代发同走):校验「仅被询问座位、
 *  仅一次、牌位合法」后入账;应答齐即续结算。非法应答记警告并返回拒绝原因,不占应答名额。 */
export function respondReaction(
  g: GameEngine,
  seat: number,
  use: boolean,
  cardId?: string,
  handIndex?: number,
  targetTileIndex?: number,
): string | void {
  if (!g.assertPhase("AwaitingReaction", "respondReaction")) return "当前没有可应答的响应窗";
  const pr = g.pendingReaction;
  if (pr == null) throw new Error("respondReaction:AwaitingReaction 相位无挂起响应窗(状态机 bug)");
  // 拦检必须指定保留至到达的那张牌。直接驱动的识破、拼点场景仍可按牌名用首张。
  const index =
    pr.payload.kind !== "march" &&
    use &&
    handIndex === undefined &&
    cardId !== undefined &&
    reactionQueriesSeat(pr.view, seat)
      ? g.players[seat].jinnangHand.indexOf(cardId)
      : handIndex;
  const answer = { seat, use, cardId, handIndex: index, targetTileIndex };
  const error = reactionAnswerError(g, pr, answer);
  if (error !== null) {
    g.warn(error);
    return error;
  }
  appendReactionAnswer(g, pr, answer);
}

/** 权威与座位接口共同校验本席手牌、当前窗资格和可选拦检城。 */
export function reactionAnswerError(
  g: { players: readonly { jinnangHand: readonly string[] }[] },
  pr: PendingReaction,
  { seat, use, cardId, handIndex, targetTileIndex }: ReactionAnswer,
): string | null {
  const state = reactionSeatState(pr, seat);
  if (state === "unasked") return `respondReaction:座位 ${seat} 非本窗被询问者`;
  if (state === "answered") return `respondReaction:座位 ${seat} 已应答过本窗`;
  if (use) {
    if (
      cardId === undefined ||
      handIndex === undefined ||
      !Number.isSafeInteger(handIndex) ||
      handIndex < 0 ||
      g.players[seat].jinnangHand[handIndex] !== cardId
    )
      return "respondReaction:所选反应锦囊不在该位置";
    if (!matchesReactionWindow(cardId, pr.view.kind))
      return `respondReaction:【${cardId}】非本窗可打的反应牌`;
  } else if (cardId !== undefined || handIndex !== undefined)
    return "respondReaction:选择不用时不能指定反应锦囊";
  if (use && pr.payload.kind === "march") {
    if (targetTileIndex === undefined || !pr.payload.marchTargets.includes(targetTileIndex))
      return "respondReaction:请选择本次行军可拦检的己城";
  } else if (targetTileIndex !== undefined) return "respondReaction:本次应答不能指定拦检城";
  return null;
}

function marchDecision({
  seat,
  use,
  cardId,
  handIndex,
  targetTileIndex,
}: ReactionAnswer): MarchDecision {
  if (!use) return { seat, use };
  if (cardId === undefined || handIndex === undefined || targetTileIndex === undefined)
    throw new Error("拦检应答缺少指定的锦囊或城池");
  return { seat, use, cardId, handIndex, targetTileIndex };
}

/** 收窗后按挂起点继续识破链结算。 */
function resolveReactionWindow(g: GameEngine, pr: PendingReaction, play?: ReactionPlay): void {
  const { view, payload } = pr;
  if (view.kind !== "jinnang" || payload.kind === "march" || payload.kind === "pindian")
    throw new Error("识破窗结算：挂起载荷与公告不符");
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
  announceCounterLink(g, play, payload, view, pr.seq);
}

/** 反识破公告沿用根计影响范围，应答资格按本张识破针对的座位决定。 */
function announceCounterLink(
  g: GameEngine,
  { seat, cardId }: ReactionPlay,
  previous: Extract<ReactionPayload, { kind: "jinnang" | "counter" }>,
  { targets, counter }: JinnangReactionView,
  seq: number,
): void {
  const {
    userSeat: rootUserSeat,
    cardId: rootCardId,
    targets: rootTargets,
    original,
  } = previous.kind === "jinnang" ? previous : previous.root;
  const root = {
    userSeat: rootUserSeat,
    cardId: rootCardId,
    targets: rootTargets,
    ...(original === undefined ? {} : { original }),
  };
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
        rootSeq: counter === undefined ? seq : counter.rootSeq,
        rootCardId,
        rootUserSeat,
        negatesRoot,
        previous:
          counter === undefined
            ? []
            : [...counter.previous, { seat: counteredSeat, cardId: previous.cardId }],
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
    const rootUser = g.players[root.userSeat];
    g.logEvent(
      "system",
      rootUser.guohao,
      `${rootUser.guohao}所用的【${root.cardId}】恢复生效`,
      `reactionCounterRestore card=${root.cardId} user=${rootUser.id}`,
    );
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
}

/** 未采用的应答只留在权威日志，原有手牌位置未变。 */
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
export function consumeReactionCard(
  g: GameEngine,
  { seat, cardId, handIndex }: ReactionPlay,
): void {
  const p = g.players[seat];
  if (p.jinnangHand[handIndex] !== cardId)
    throw new Error("响应窗结算：所选反应锦囊已离开指定位置");
  p.jinnangHand.splice(handIndex, 1);
  g.jinnangDiscard.push(cardId);
}
