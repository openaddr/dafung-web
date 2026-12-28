// 锦囊摸牌、出牌和主动技结算。需要应答的锦囊由 reaction-window.ts 续接。
import { openSkillSwap } from "./skill-swap";
import type { GameEngine } from "./authority";
import { planActiveSkill, type ActiveSkillCommand } from "./active-skill-command";
import { applyExchangeDiscard, formatExchangeDiscard } from "./jinnang-exchange";
import { CITY_DAMAGE_SEVERITY, formatCityDamageLoss, type CityDamageImpact } from "./city-damage";
import { settleCityDamageMoments } from "./city-damage-moments";
import {
  computeChoices,
  fireWallArea,
  fireWallSplashTiles,
  hasUsableJinnang,
  otherLivingSeats,
} from "./choices";
import {
  diceShuffle,
  JINNANG_TARGET_SELECTIONS,
  JINNANG_TURN_DRAW,
  jinnangCardOf,
  playedCardId,
} from "./jinnang";
import { formatMoney } from "./money";
import { heldSkillOf } from "./held-skills";
import { skillById, type ActiveSkillDef } from "./skills";
import {
  counterResponders,
  openReactionWindow,
  type JinnangPlay,
  type JinnangReactionView,
  type ReactionViewSeed,
} from "./reaction-window";
import { emitGameEvent, TREND_DRAW_NAME } from "./game-events";
import { recordRestAttack, trendDrawBonus } from "./world-trend";
import { spendStratagem } from "./trend-stratagem";
import {
  applyCityDamage,
  applyDirectFireDamage,
  restoreCityDefense,
  setCityBurning,
  setCityDamageBonus,
  grantCityShield,
  type CityDamageSettlement,
} from "./defense";
import { findHolding } from "./player";
import type { Player } from "./model";

/** cardId 和 handIndex 指认实牌。只有使用妙计才提交本轮公布的 asCardId。 */
export interface UseJinnangCommand {
  type: "useJinnang";
  cardId: string | null;
  handIndex?: number;
  asCardId?: string;
  targets?: number[];
  cancel?: boolean;
}

/** 锦囊目标段保留已选牌位。目标由操作席草选，确认时整组提交。 */
export interface PendingJinnang {
  cardId: string;
  handIndex: number;
  asCardId?: string;
}

/** 出牌阶段选定的主动技，随权威存档恢复目标步骤。 */
export interface PendingActiveSkill {
  skillId: string;
}

/** 进入目标段时记录选定的实牌或主动技，作罢时清除对应选择。 */
export type JinnangTargetChange =
  | { pendingJinnang: PendingJinnang | null }
  | { pendingSkill: PendingActiveSkill | null };

export function drawJinnang(g: GameEngine, seat: number, count = 1): number {
  return drawJinnangCards(g, seat, count).length;
}

type TrendDrawOrigin = keyof typeof TREND_DRAW_NAME;

export function drawJinnangCards(g: GameEngine, seat: number, count: number): string[] {
  return dealJinnang(g, seat, count);
}

/** 活动补牌按本次实得张数公开，牌面由座位投影只交给本人。 */
export function drawTrendJinnang(
  g: GameEngine,
  seat: number,
  origin: TrendDrawOrigin,
  count: number,
): void {
  const cardIds = dealJinnang(g, seat, count, origin);
  if (cardIds.length > 0)
    emitGameEvent(g, seat, { kind: "jinnangDrawn", origin, count: cardIds.length, cardIds });
}

/** 从牌库抽牌。牌库空时洗回弃牌，两堆都空且一张也没有摸到才发 jinnangExhausted。
 *  对局日志只记张数。JinnangGained 时机每次入手派发一次，只携实际张数。 */
function dealJinnang(
  g: GameEngine,
  seat: number,
  count: number,
  origin?: TrendDrawOrigin,
): string[] {
  const p = g.players[seat];
  if (!p || p.isBankrupt) return [];
  const cards: string[] = [];
  for (let k = 0; k < count; k++) {
    if (g.jinnangDeck.length === 0) {
      if (g.jinnangDiscard.length === 0) {
        if (cards.length === 0) emitGameEvent(g, seat, { kind: "jinnangExhausted" });
        break;
      }
      reshuffleDiscardIntoDeck(g, seat);
    }
    const id = g.jinnangDeck.pop()!;
    p.jinnangHand.push(id);
    cards.push(id);
    if (origin === undefined)
      g.logEvent(
        "system",
        p.guohao,
        `${p.guohao} 抽了一张锦囊(手牌 ${p.jinnangHand.length})`,
        `jinnangDraw player=${p.id} handSize=${p.jinnangHand.length}`,
      );
  }
  if (origin !== undefined) {
    const name = TREND_DRAW_NAME[origin];
    g.logEvent(
      "system",
      p.guohao,
      `${p.guohao} 因「${name}」摸到 ${cards.length} 张锦囊`,
      `jinnangDraw player=${p.id} origin=${origin} count=${cards.length} handSize=${p.jinnangHand.length}`,
    );
  }
  if (cards.length > 0) g.dispatchMoment("JinnangGained", { subject: seat, count: cards.length });
  return cards;
}

/** 弃牌堆洗回牌库(牌库耗尽的正式机制,非防御逻辑):弃牌堆骰序(diceShuffle 单源,
 *  g.dice 驱动——与开局 buildJinnangDeck 同一随机源,rngState 随快照序列化,联机/恢复
 *  确定性一致)整体洗成新牌库,弃堆清空。宣告走事件面:对局日志一行
 *  (jinnangReshuffle 机读前缀)与 jinnangReshuffled 事件。事件只含洗回张数，
 *  洗后牌序按 ADR-0016 保密。 */
function reshuffleDiscardIntoDeck(g: GameEngine, seat: number): void {
  const deck = diceShuffle(g.jinnangDiscard, g.dice);
  g.jinnangDeck = deck;
  g.jinnangDiscard = [];
  const p = g.players[seat];
  g.logEvent(
    "system",
    p.guohao,
    `${p.guohao} 弃牌堆 ${deck.length} 张洗回牌库`,
    `jinnangReshuffle player=${p.id} count=${deck.length}`,
  );
  emitGameEvent(g, seat, { kind: "jinnangReshuffled", count: deck.length });
}

/** 实际回合开始先摸锦囊，再按摸牌后的可用选项决定是否进入出牌阶段。 */
export function beginTurnJinnang(g: GameEngine): void {
  g.attackJinnangPlayed = 0;
  const player = g.activePlayer;
  if (player.skipNextDraw) {
    player.skipNextDraw = false;
    emitGameEvent(g, g.activeIndex, { kind: "turnDrawSkipped" });
    g.logEvent(
      "system",
      player.guohao,
      `${player.guohao} 因「兵粮寸断」跳过摸牌阶段`,
      `turnDrawSkipped player=${player.id}`,
    );
  } else {
    const cardIds = drawJinnangCards(g, g.activeIndex, JINNANG_TURN_DRAW + trendDrawBonus(g.trend));
    if (cardIds.length > 0)
      emitGameEvent(g, g.activeIndex, { kind: "jinnangDrawn", count: cardIds.length, cardIds });
  }
  if (hasUsableJinnang(g)) {
    g.turnPhase = "AwaitingJinnang";
    emitGameEvent(g, g.activeIndex, { kind: "jinnangPhaseResumed", turnPhase: g.turnPhase });
  }
}

function changeJinnangTargetStep(g: GameEngine, change: JinnangTargetChange): void {
  if ("pendingJinnang" in change) g.pendingJinnang = change.pendingJinnang;
  else g.pendingSkill = change.pendingSkill;
  emitGameEvent(g, g.activeIndex, {
    kind: "jinnangTargetStepChanged",
    ...structuredClone(change),
  });
}

/** 用锦囊(#122/T2):cardId=null=今不用(收卷进 Roll);否则校验持有/时机/效果条件。
 *  结算后重算选项集，仍有可用项则留在出牌阶段，否则进 Roll。
 *  出牌后公开宣布，持有期间牌面保密（ADR-0016）。
 *  #188 档 3:出牌阶段内与技能目标段(pendingSkill)共存——cardId=null 时若停在技能目标段,
 *  代为作罢该技(驱动方兜子状态安全),其余锦囊命令属跨子状态误用,警告拒绝。 */
export function resolveJinnang(
  g: GameEngine,
  { cardId, targets, cancel, handIndex, asCardId }: UseJinnangCommand,
): void {
  if (!g.assertPhase("AwaitingJinnang", "resolveJinnang")) return;
  const p = g.activePlayer;
  const userSeat = g.players.indexOf(p);
  const pending = g.pendingJinnang;

  if (
    (asCardId !== undefined && (cardId == null || handIndex === undefined)) ||
    (handIndex !== undefined && (cardId == null || g.pendingSkill)) ||
    (targets !== undefined && (!pending || cardId == null || cancel))
  ) {
    g.warnCommand("targetStepMismatch", "当前锦囊步骤不能使用所提交的牌位或目标");
    return;
  }
  if (pending) {
    if (
      (cardId != null && (cardId !== pending.cardId || asCardId !== pending.asCardId)) ||
      (handIndex !== undefined && handIndex !== pending.handIndex)
    ) {
      g.warnCommand("targetStepMismatch", "命令指向的锦囊与已选手牌不同");
      return;
    }
    if (p.jinnangHand[pending.handIndex] !== pending.cardId) {
      g.warnCommand(
        "jinnangUnavailable",
        `已选手牌位置 ${pending.handIndex} 无锦囊【${pending.cardId}】`,
      );
      return;
    }
  }
  // ── 技能目标段在场:锦囊命令只放行「收卷」语义(#188 档 3)──
  if (g.pendingSkill) {
    if (cardId == null || cancel) {
      resolveSkill(g, { skillId: g.pendingSkill.skillId, cancel: true });
      return;
    }
    g.warnCommand("targetStepMismatch", `技能目标段内收到锦囊命令:${cardId}`);
    return;
  }

  // ── 目标段:提交目标 / 作罢 ──
  if (pending) {
    const def = jinnangCardOf(playedCardId(pending));
    if (cancel || cardId == null) {
      g.logEvent(
        "system",
        p.guohao,
        `${p.guohao} 作罢【${def.id}】`,
        `jinnangCancel player=${p.id} card=${def.id}`,
      );
      changeJinnangTargetStep(g, { pendingJinnang: null });
      settleJinnangExit(g, true); // 牌未消耗，回卡牌段或收卷
      return;
    }
    const selection = JINNANG_TARGET_SELECTIONS[def.targetDomain];
    if (selection === null) throw new Error(`锦囊【${def.id}】没有目标段`);
    if (
      !Array.isArray(targets) ||
      targets.length < selection.min ||
      targets.length > selection.max ||
      new Set(targets).size !== targets.length
    ) {
      g.warnCommand("targetStepMismatch", `目标段命令与载荷不符:${cardId}`);
      return;
    }
    // 所有目标都必须出现在本步可用选项中。
    const isCity = selection.domain === "city";
    const choices = computeChoices(g, "AwaitingJinnang");
    for (const target of targets) {
      if (
        !Number.isInteger(target) ||
        !choices.some((o) => o.available && (isCity ? o.targetTileIndex : o.targetSeat) === target)
      ) {
        g.warnCommand("targetUnavailable", `目标不可用:${isCity ? "城格" : "座位"} ${target}`);
        return;
      }
    }
    g.pendingJinnang = null;
    settleJinnangPlay(g, p, userSeat, def, pending, targets);
    return;
  }

  // ── 卡牌段 ──
  if (cancel) {
    g.warnCommand("cancelUnavailable", "当前没有可取消的锦囊目标段");
    return;
  }
  if (cardId == null) {
    g.logEvent("system", p.guohao, `${p.guohao} 锦囊今不用`, `jinnangPass player=${p.id}`);
    g.turnPhase = "Roll";
    emitGameEvent(g, userSeat, { kind: "jinnangPhaseResumed", turnPhase: "Roll" });
    return;
  }
  // 只给牌名的既有命令按从左到右的顺序出第一张同名牌。
  const index = handIndex === undefined ? p.jinnangHand.indexOf(cardId) : handIndex;
  if (p.jinnangHand[index] !== cardId) {
    g.warnCommand("jinnangUnavailable", `${p.guohao} 手牌位置 ${index} 无锦囊【${cardId}】`);
    return;
  }
  const option = computeChoices(g, "AwaitingJinnang").find((o) =>
    asCardId === undefined ? o.handIndex === index : o.asCardId === asCardId,
  );
  if (option === undefined) {
    g.warnCommand("jinnangUnavailable", "本轮没有可用的妙计机会");
    return;
  }
  if (!option.available) {
    g.warnCommand(
      "jinnangUnavailable",
      `${p.guohao} 锦囊【${option.label}】不可用:${option.reason}`,
    );
    return;
  }
  const play = { cardId, handIndex: index, ...(asCardId === undefined ? {} : { asCardId }) };
  const def = jinnangCardOf(playedCardId(play));
  if (JINNANG_TARGET_SELECTIONS[def.targetDomain] !== null) {
    changeJinnangTargetStep(g, { pendingJinnang: play });
    return;
  }
  // 无目标段:立即宣布执行
  settleJinnangPlay(g, p, userSeat, def, play, []);
}

function requireCityTileIndex(def: ReturnType<typeof jinnangCardOf>, targets: number[]): number {
  const tileIndex = targets[0];
  if (tileIndex === undefined) throw new Error(`锦囊【${def.id}】缺目标城格`);
  return tileIndex;
}

function requireOwnedCity(g: GameEngine, def: ReturnType<typeof jinnangCardOf>, targets: number[]) {
  const tile = g.board.at(requireCityTileIndex(def, targets));
  const owner = g.findOwner(tile.propertyId);
  if (owner === null) throw new Error(`锦囊【${def.id}】目标城 ${tile.propertyId} 无主`);
  const holding = findHolding(owner, tile.propertyId);
  if (holding === null) throw new Error(`城 ${tile.propertyId} 不在 ${owner.guohao} 名下`);
  return { tile, owner, holding, ownerSeat: g.players.indexOf(owner) };
}

/** 打出或弃置时，将指定牌位的锦囊移入公开弃牌堆。 */
function consumeJinnangCard(g: GameEngine, p: Player, handIndex: number): string {
  const [cardId] = p.jinnangHand.splice(handIndex, 1);
  g.jinnangDiscard.push(cardId);
  return cardId;
}

/** 扣除锦囊并公开宣布后，派发 JinnangAnnounced，再向符合条件的其他席询问识破。
 *  主动技直接结算。反识破由 reaction-window.ts 在同一条链上继续处理。 */
function settleJinnangPlay(
  g: GameEngine,
  user: Player,
  userSeat: number,
  def: ReturnType<typeof jinnangCardOf>,
  { handIndex, asCardId }: PendingJinnang,
  targets: number[],
): void {
  if (asCardId !== undefined) g.trend = spendStratagem(g.trend, userSeat, asCardId);
  const discardIndex = g.jinnangDiscard.length;
  const cardId = consumeJinnangCard(g, user, handIndex); // 出牌即扣账，被识破也不回手。
  if (def.tags.includes("攻")) {
    g.attackJinnangPlayed += 1;
    recordRestAttack(g, userSeat);
  }
  let announcedSeats: number[];
  let reactionTargets: JinnangReactionView["targets"];
  let responseTargetSeats: number[];
  if (def.effect.kind === "fireWall") {
    const sourceTileIndex = requireCityTileIndex(def, targets);
    const area = fireWallArea(g, userSeat, sourceTileIndex);
    announcedSeats = area.announcedSeats;
    responseTargetSeats = area.ownerSeats;
    reactionTargets = {
      kind: "city",
      ids: area.affectedTiles,
      fireWall: { sourceTileIndex, ownerSeats: area.ownerSeats, ownTiles: area.ownTiles },
    };
  } else if (def.targetDomain === "one-city") {
    const { tile, ownerSeat } = requireOwnedCity(g, def, targets);
    announcedSeats = [ownerSeat];
    reactionTargets = { kind: "city", ids: [tile.index] };
    responseTargetSeats = announcedSeats;
  } else {
    const levyAll = def.targetDomain === "all-others";
    announcedSeats = levyAll
      ? otherLivingSeats(g, userSeat)
      : def.targetDomain === "self"
        ? [userSeat]
        : [...targets];
    reactionTargets = { kind: "seat", ids: announcedSeats };
    responseTargetSeats = announcedSeats;
  }
  // 客户端从宣布事件提取亮牌、指示线和播报。
  g.dispatchMoment("JinnangAnnounced", {
    subject: userSeat,
    cardId: def.id,
    ...(asCardId === undefined ? {} : { originalCardId: cardId }),
    handIndex,
    targetSeats: announcedSeats,
    ...(reactionTargets.kind === "city" ? { targetTiles: reactionTargets.ids } : {}),
    ...(reactionTargets.kind === "city" && reactionTargets.fireWall !== undefined
      ? { fireWall: reactionTargets.fireWall }
      : {}),
  }); // 时机·JinnangAnnounced:锦囊宣布、结算前(识破诡计反应窗挂点)
  const play: JinnangPlay = {
    userSeat,
    cardId: def.id,
    targets: [...targets],
    ...((asCardId !== undefined || def.effect.kind === "cityDamage") && {
      original: { cardId, discardIndex },
    }),
  };
  const queried = counterResponders(g, userSeat, responseTargetSeats);
  if (queried.length === 0) {
    g.executeJinnang(play);
    return;
  }
  const view: ReactionViewSeed = {
    kind: "jinnang",
    cardId: def.id,
    userSeat,
    targets: reactionTargets,
    queriedBySeat: queried,
  };
  openReactionWindow(g, view, { kind: "jinnang", ...play });
}

/** 出牌阶段选定主动技，确认合法目标后一次结清费用、冷却和效果。 */
export function resolveSkill(g: GameEngine, command: Omit<ActiveSkillCommand, "type">): void {
  if (!g.assertPhase("AwaitingJinnang", "resolveSkill")) return;
  const { skillId } = command;
  const plan = planActiveSkill(g, command);
  if (plan.kind === "reject") return g.warnCommand(plan.code, plan.detail);
  if (plan.kind === "select") {
    changeJinnangTargetStep(g, { pendingSkill: { skillId } });
    return;
  }
  if (plan.kind === "cancel") {
    changeJinnangTargetStep(g, { pendingSkill: null });
    const p = g.activePlayer;
    g.logEvent(
      "system",
      p.guohao,
      `${p.guohao} 作罢【${skillById(skillId).name}】`,
      `skillCancel player=${p.id} skill=${skillId}`,
    );
  } else {
    g.pendingSkill = null;
    const user = g.activePlayer;
    heldSkillOf(user, skillId).lastFiredRound = g.round;
    if (plan.kind === "exchange") {
      const { skill, discard } = plan;
      applyExchangeDiscard(user, g.jinnangDiscard, discard);
      const count = discard.discardedCardIds.length;
      emitGameEvent(g, g.activeIndex, {
        kind: "skillActivated",
        skillId,
        skillKind: skill.kind,
        ...discard,
      });
      g.logEvent(
        "skill",
        user.guohao,
        `${user.guohao} 发动【${skill.name}】，换了 ${count} 张锦囊，${formatExchangeDiscard(discard.discardedCardIds)}`,
        `skillActivate owner=${user.id} skill=${skillId} kind=${skill.kind} count=${count}`,
      );
      const cardIds = drawJinnangCards(g, g.activeIndex, count);
      emitGameEvent(g, g.activeIndex, { kind: "jinnangDrawn", count, cardIds });
    } else fireActiveSkill(g, plan.skill, plan.tileIndex);
  }
  settleJinnangExit(g, plan.kind === "cancel");
}

/** 发动者冷却和效果落在同一批公开事件内。 */
function fireActiveSkill(
  g: GameEngine,
  skill: Extract<ActiveSkillDef, { target: "city" }>,
  tileIndex: number,
): void {
  const user = g.activePlayer;
  const propertyId = g.board.at(tileIndex).propertyId;
  emitGameEvent(g, g.activeIndex, {
    kind: "skillActivated",
    skillId: skill.id,
    skillKind: skill.kind,
    targetPropertyId: propertyId,
    targetTileIndex: tileIndex,
  });
  g.logEvent(
    "skill",
    user.guohao,
    `${user.guohao} 施展主动技【${skill.name}】`,
    `skillActivate owner=${user.id} skill=${skill.id} kind=${skill.kind} target=prop=${propertyId} tile=${tileIndex}`,
  );
  recordRestAttack(g, g.activeIndex);
  fireBlastOnCity(g, user, skill, tileIndex);
}

/** 火攻提交复验后结算火焰伤害、落账并派发相关时机。 */
function fireBlastOnCity(
  g: GameEngine,
  user: Player,
  skill: Extract<ActiveSkillDef, { target: "city" }>,
  tileIndex: number,
): void {
  const damage = skill.params?.damage;
  if (damage === undefined) throw new Error(`火攻技 ${skill.id} 缺伤害参数 damage(数据 bug)`); // 零兜底
  const { propertyId: propId, name: cityName } = g.board.at(tileIndex);
  const victim = g.findOwner(propId);
  if (victim == null)
    throw new Error(`火攻目标城 ${propId} 无主(无主城不受火焰伤害,目标门应已拦,状态机 bug)`);
  const victimSeat = g.players.indexOf(victim);
  const h = findHolding(victim, propId);
  if (h == null) throw new Error(`火攻目标城 ${propId} 不在 ${victim.guohao} 名下(状态机 bug)`); // 零兜底
  const settlement = applyDirectFireDamage(g, victim, propId, damage, user, "fireBlast");
  const { outcome } = settlement;
  const resultTxt =
    outcome.kind === "lost"
      ? `失守,${cityAfterLoss(g, propId)}`
      : outcome.kind === "demolished"
        ? `城防降为 ${h.level} 级`
        : cityDefenseResult(settlement, h.defense);
  g.logEvent(
    "system",
    user.guohao,
    `${user.guohao} 主动技【${skill.name}】:${victim.guohao} 的「${cityName}」${cityDamageLogText(resultTxt, settlement)}`,
    `skillFireCity owner=${user.id} skill=${skill.id} victim=${victim.id} prop=${propId} tile=${tileIndex} outcome=${outcome.kind}${cityDamageLogState(g, propId, settlement)}`,
  );
  settleCityDamageMoments(g, victimSeat, settlement);
}

function cityDefenseResult({ impact, defenseLoss }: CityDamageSettlement, defense: number): string {
  if (impact === "capitalBreached") return "防御值打空，都城仍由原城主持有";
  return defenseLoss > 0 ? `防御值降至 ${defense}` : "";
}

function cityDamageLogText(result: string, settlement: CityDamageSettlement): string {
  const losses = formatCityDamageLoss(settlement);
  return result === "" ? losses : `${result} · ${losses}`;
}

function cityDamageLogState(
  g: GameEngine,
  propertyId: string,
  { shieldLoss, defenseLoss }: CityDamageSettlement,
): string {
  const losses = ` shieldLoss=${shieldLoss} defenseLoss=${defenseLoss}`;
  const owner = g.findOwner(propertyId);
  if (owner === null) return losses;
  const holding = findHolding(owner, propertyId);
  if (holding === null) throw new Error(`城损战报:城 ${propertyId} 不在 ${owner.guohao} 名下`);
  return `${losses} level=${holding.level} defense=${holding.defense}`;
}

function cityAfterLoss(g: GameEngine, propertyId: string): string {
  const owner = g.findOwner(propertyId);
  return owner === null ? "城回无主" : `城归${owner.guohao}`;
}

/** 出牌结算完成后，恢复出牌阶段或进入掷骰。随机应变由换技应答收尾。 */
export function settleJinnangExit(g: GameEngine, cancelledTargets = false): void {
  if (g.pendingSkillSwap !== null) return;
  const turnPhase = !g.pendingExtraTurn && hasUsableJinnang(g) ? "AwaitingJinnang" : "Roll";
  g.turnPhase = turnPhase;
  if (!cancelledTargets || turnPhase !== "AwaitingJinnang")
    emitGameEvent(g, g.activeIndex, { kind: "jinnangPhaseResumed", turnPhase });
}

/** 锦囊效果执行(#122):牌已在手牌段扣账(消耗/弃堆/名额);此处只做结算。
 *  targets:one=被指定座位;one-city(#1389)=[中心城 tileIndex];all-others=空(自行遍历)。
 *  settleJinnangPlay 已发出公开的 jinnangAnnounced 事件。 */
export function executeJinnang(
  g: GameEngine,
  { userSeat, cardId, targets, original }: JinnangPlay,
): void {
  const user = g.players[userSeat];
  const def = jinnangCardOf(cardId);
  switch (def.effect.kind) {
    case "marchBonus": {
      const { steps } = def.effect;
      g.addMarchBonus(steps);
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，本回合下次行军 +${steps} 格`,
        `jinnangUse player=${user.id} card=${def.id} marchBonus=${steps}`,
      );
      break;
    }
    case "extraTurn":
      g.pendingExtraTurn = true;
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，安排一个额外回合`,
        `jinnangUse player=${user.id} card=${def.id}`,
      );
      break;
    case "skillSwap":
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】`,
        `jinnangUse player=${user.id} card=${def.id}`,
      );
      openSkillSwap(g);
      break;
    case "levyAll": {
      // 横征暴敛：其余存活玩家各付 amount，上限为各自现金。
      const amount = def.effect.amount;
      let gained = 0;
      let payers = 0;
      for (const seat of otherLivingSeats(g, userSeat)) {
        const t = g.players[seat];
        const pay = Math.min(amount, t.cash);
        t.cash -= pay;
        gained += pay;
        payers++;
        emitGameEvent(g, seat, {
          kind: "cashChanged",
          delta: -pay,
          reason: "levyAll",
          counterpartSeat: userSeat,
        }); // 事件流(#375):金钱变更(被征方)
        if (pay > 0) g.dispatchMoment("CashLost", { subject: seat, amount: pay });
        g.logEvent(
          "system",
          t.guohao,
          `${t.guohao} 被【横征暴敛】征去 ${formatMoney(pay)}`,
          `jinnangLevy payer=${t.id} amount=${pay} cash=${t.cash}`,
          -pay,
        );
      }
      user.cash += gained;
      if (gained > 0) {
        emitGameEvent(g, userSeat, { kind: "cashChanged", delta: gained, reason: "levyAll" }); // 事件流(#375):金钱变更(征银方)
        g.dispatchMoment("CashGained", { subject: userSeat, amount: gained });
      }
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【横征暴敛】:${payers} 家缴纳 ${formatMoney(gained)}`,
        `jinnangUse player=${user.id} card=${def.id} gained=${gained} payers=${payers}`,
        gained,
      );
      break;
    }
    case "stealTreasure": {
      const victim = g.players[targets[0]];
      const idx = Math.floor(g.dice.nextFloat() * victim.treasures.length);
      const treasure = victim.treasures.splice(idx, 1)[0];
      g.dispatchMoment("TreasureLost", {
        subject: g.players.indexOf(victim),
        treasureId: treasure.id,
      }); // 时机·TreasureLost:窃玉偷香失窃方(非售出流失,#457,与下得宝时机同点成对)
      user.treasures.push(treasure);
      g.dispatchMoment("TreasureGained", { subject: userSeat, treasureId: treasure.id }); // 时机·TreasureGained:窃玉偷香得宝(#455 A4 补派,subject=窃方)
      emitGameEvent(g, userSeat, {
        kind: "treasureStolen",
        victimSeat: g.players.indexOf(victim),
        treasureId: treasure.id,
        treasureName: treasure.name,
      }); // 事件流(#385):窃宝宣告(名字随事件走,牌堆实例 id 带流水号不属可查表目录)
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【窃玉偷香】:窃得 ${victim.guohao} 的「${treasure.name}」(Lv.${treasure.level})`,
        `jinnangUse player=${user.id} card=${def.id} victim=${victim.id} treasure=${treasure.id}`,
      );
      break;
    }
    case "fireWall":
      fireWallStrike(g, userSeat, def, targets);
      break;
    case "cityDamageBonus": {
      const { amount } = def.effect;
      setCityDamageBonus(g, g.cityDamageBonus + amount);
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，本回合城池伤害加成累计为 ${g.cityDamageBonus} 点`,
        `jinnangUse player=${user.id} card=${def.id} cityDamageBonus=${g.cityDamageBonus}`,
      );
      break;
    }
    case "fortify": {
      const { tile, owner, holding, ownerSeat } = requireOwnedCity(g, def, targets);
      const { amount } = def.effect;
      const shield = grantCityShield(g, ownerSeat, holding, amount);
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，${owner.guohao} 的「${tile.name}」获得 ${amount} 点护盾，剩余 ${shield.points} 点`,
        `jinnangUse player=${user.id} card=${def.id} prop=${tile.propertyId} tile=${tile.index} shieldGranted=${amount} shield=${shield.points} expiresRound=${shield.expiresRound}`,
      );
      break;
    }
    case "cityDefenseRecovery": {
      const { tile, owner, holding, ownerSeat } = requireOwnedCity(g, def, targets);
      const recovered = restoreCityDefense(g, ownerSeat, holding, def.effect.amount);
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，${owner.guohao} 的「${tile.name}」恢复 ${recovered} 点防御值`,
        `jinnangUse player=${user.id} card=${def.id} prop=${tile.propertyId} tile=${tile.index} defenseRecovery=${recovered} defense=${holding.defense}`,
      );
      break;
    }
    case "purify": {
      const { tile, owner, holding, ownerSeat } = requireOwnedCity(g, def, targets);
      setCityBurning(g, ownerSeat, holding, null);
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，清除 ${owner.guohao} 的「${tile.name}」异常状态`,
        `jinnangUse player=${user.id} card=${def.id} prop=${tile.propertyId} tile=${tile.index}`,
      );
      break;
    }
    case "cityDamage": {
      if (original === undefined) throw new Error("攻城锦囊缺少原牌");
      const { tile, owner, holding, ownerSeat } = requireOwnedCity(g, def, targets);
      const settlement = applyCityDamage(
        g,
        owner,
        tile.propertyId,
        def.effect.damage,
        user,
        "jinnang",
      );
      const { outcome } = settlement;
      const result =
        outcome.kind === "lost"
          ? `被攻陷，${cityAfterLoss(g, tile.propertyId)}`
          : outcome.kind === "demolished"
            ? `降为 ${holding.level} 级，防御值恢复至 ${holding.defense}`
            : cityDefenseResult(settlement, holding.defense);
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】：${owner.guohao} 的「${tile.name}」${cityDamageLogText(result, settlement)}`,
        `jinnangUse player=${user.id} card=${def.id} victim=${owner.id} prop=${tile.propertyId} tile=${tile.index} outcome=${outcome.kind}${cityDamageLogState(g, tile.propertyId, settlement)}`,
      );
      settleCityDamageMoments(g, ownerSeat, settlement);
      if (ownerSeat !== userSeat && (settlement.shieldLoss > 0 || settlement.defenseLoss > 0)) {
        g.dispatchMoment("SiegeHit", {
          subject: ownerSeat,
          propertyId: tile.propertyId,
          siege: { ...original, attackCardId: def.id },
        });
      }
      break;
    }
    case "dismantle": {
      const [targetSeat] = targets;
      const victim = g.players[targetSeat];
      // 识破链可能耗尽目标手牌。生效时才按现有牌位抽取，同名牌各占一位。
      const size = victim.jinnangHand.length;
      const handIndex = size === 0 ? undefined : Math.floor(g.dice.nextFloat() * size);
      const discardedCardId =
        handIndex === undefined ? null : consumeJinnangCard(g, victim, handIndex);
      emitGameEvent(g, userSeat, {
        kind: "dismantleResolved",
        targetSeat,
        discardedCardId,
        ...(handIndex === undefined ? {} : { handIndex }),
      });
      const result = discardedCardId === null ? "无牌可弃" : `弃置【${discardedCardId}】`;
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，${victim.guohao} ${result}`,
        `jinnangUse player=${user.id} card=${def.id} victim=${victim.id} discarded=${discardedCardId}`,
      );
      break;
    }
    case "skipDraw": {
      const [targetSeat] = targets;
      const victim = g.players[targetSeat];
      victim.skipNextDraw = true;
      emitGameEvent(g, userSeat, {
        kind: "jinnangInflicted",
        cardId: def.id,
        targetSeat,
      });
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，${victim.guohao} 下回合跳过摸牌阶段`,
        `jinnangUse player=${user.id} card=${def.id} victim=${victim.id} skipDraw=1`,
      );
      break;
    }
    case "exploreTreasure":
      g.drawTreasureAt(user, g.board.at(user.position).name, true);
      return;
    case "peek": {
      // 军情密探(#575 即时一次性):真生效处产出 peekApplied——窥方/被窥者+手牌内容
      // 随事件走(viewer 凭事件看一次,redact 逐座位裁,ADR-0016);被识破到不了这里。
      // 唯一目标契约(#575 自折叠侧迁入产出侧):announce 的 targetSeats 已由目标段
      // 校验,此处不唯一 = 状态机 bug,当场炸出。
      if (targets.length !== 1) throw new Error("军情密探:宣布无唯一目标(状态机 bug)");
      const target = targets[0]!;
      emitGameEvent(g, userSeat, {
        kind: "peekApplied",
        viewerSeat: userSeat,
        targetSeat: target,
        cardId: def.id, // #1067:题名按目录回查,载荷带牌 id(UI 不硬编码牌名)
        hand: [...g.players[target].jinnangHand],
      });
      g.dispatchMoment("PeekApplied", { subject: userSeat, targetSeat: target }); // 时机·PeekApplied:军情密探窥探生效(#456)
      // 窥探双方公开，peekApplied 中的牌面仅窥探者可见。
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【军情密探】:窥探 ${g.players[target].guohao} 的锦囊`,
        `jinnangUse player=${user.id} card=${def.id} peek viewer=${userSeat} target=${target}`,
      );
      break;
    }
    case "counter":
    case "ambush":
    case "pindianBonus":
      // 反应牌不经常规锦囊结算(#281):只在反应窗打出(settleJinnangPlay 的唯反应
      // 灰置 + respondReaction 持牌校验双重保证),走到这里 = 状态机 bug
      throw new Error(`反应牌【${def.id}】不应进入常规锦囊结算(#281 状态机 bug)`);
    default: {
      // 穷尽守卫:新 effect.kind 必须先实现结算案,目录才可投放(编译期逼出)
      const exhausted: never = def.effect;
      throw new Error(`锦囊效果未接入结算:${JSON.stringify(exhausted)}(#122)`);
    }
  }
  settleJinnangExit(g);
}

/** 固定火源与格序，逐城结清后按下一城届时的归属处理。 */
function fireWallStrike(
  g: GameEngine,
  userSeat: number,
  def: ReturnType<typeof jinnangCardOf>,
  targets: number[],
): void {
  if (def.effect.kind !== "fireWall")
    throw new Error(`fireWallStrike:锦囊【${def.id}】非 fireWall 效果(分派 bug)`); // 零兜底
  const center = requireCityTileIndex(def, targets);
  // 前一城的城损时机可能改变后一城的归属。这里只固定驿道顺序。
  const cities = fireWallSplashTiles(g.board, center);
  const {
    id: cardId,
    effect: { damage },
  } = def;
  const castSeq = (g.fireWallSeq ?? 0) + 1;
  g.fireWallSeq = castSeq;
  const user = g.players[userSeat];
  let strongest: { propertyId: string; impact: CityDamageImpact } | "published" | null = null;
  for (const [i, { propertyId, index: tileIndex, name }] of cities.entries()) {
    const victim = g.findOwner(propertyId);
    if (victim === null) {
      // 无主城不受火焰伤害(#1386):不调单点;溅射锚/占位照记一行(战报逐城一行)
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【火烧连营】:「${name}」无主,免于火焰`,
        `jinnangFireWall card=${cardId} center=${center} tile=${tileIndex} prop=${propertyId} victim=- outcome=unowned`,
      );
      continue;
    }
    const ownerSeat = g.players.indexOf(victim);
    const h = findHolding(victim, propertyId);
    if (h == null) throw new Error(`火烧连营目标城 ${propertyId} 不在 ${victim.guohao} 名下`);
    const settlement = applyDirectFireDamage(g, victim, propertyId, damage, user, "fireWall");
    const { outcome, impact } = settlement;
    if (strongest !== "published" && impact !== null) {
      if (
        strongest === null ||
        CITY_DAMAGE_SEVERITY[impact] > CITY_DAMAGE_SEVERITY[strongest.impact]
      )
        strongest = { propertyId, impact };
      // 攻陷已经达到最高档，公布后继续按余城的实时归属结算。
      if (strongest.impact === "conquest" || i + 1 === cities.length) {
        emitGameEvent(g, userSeat, { kind: "fireWallImpact", castSeq, ...strongest });
        strongest = "published";
      }
    }
    const resultTxt =
      outcome.kind === "lost"
        ? `${victim.guohao} 失「${name}」,${cityAfterLoss(g, propertyId)}`
        : `${victim.guohao} 的「${name}」${
            outcome.kind === "demolished"
              ? `城防降为 ${h.level} 级`
              : cityDefenseResult(settlement, h.defense)
          }`;
    g.logEvent(
      "system",
      user.guohao,
      `${user.guohao} 使用锦囊【火烧连营】:${cityDamageLogText(resultTxt, settlement)}`,
      `jinnangFireWall card=${cardId} center=${center} tile=${tileIndex} prop=${propertyId} victim=${victim.id} outcome=${outcome.kind}${cityDamageLogState(g, propertyId, settlement)}`,
    );
    settleCityDamageMoments(g, ownerSeat, settlement);
  }
  if (strongest !== "published" && strongest !== null)
    emitGameEvent(g, userSeat, { kind: "fireWallImpact", castSeq, ...strongest });
}
