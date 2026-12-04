// 锦囊+主动技+效果执行域(#122/#188 档 3,ADR-0019 委托式拆分 #319):出牌阶段
// (AwaitingJinnang)抽牌/用牌决策、出牌宣布与反应窗挂点、锦囊效果执行、名将主动技
// 结算,以及招贤共享结算单点。域逻辑=自由函数,首参接 GameEngine 直接
// 读写引擎状态;与数据表 jinnang.ts/heroes.ts 分层(执行≠数据)。GameEngine 侧保留同名
// 公共方法薄委托(authority.ts);反应窗域(reaction-window.ts)续结算经 g.executeJinnang/
// g.settleJinnangExit 壳上委托回调,本域开窗/留痕/拼点则直调 reaction-window 自由函数。
import type { GameEngine } from "./authority";
import { CITY_DAMAGE_SEVERITY, type CityDamageImpact } from "./city-damage";
import { settleCityDamageMoments } from "./city-damage-moments";
import {
  activeSkillOf,
  cityTargetOptionId,
  computeChoices,
  fireWallSplashCities,
  hasUsableJinnang,
  otherLivingSeats,
  skillOptionId,
} from "./choices";
import {
  diceShuffle,
  JINNANG_TARGET_SELECTIONS,
  JINNANG_TURN_DRAW,
  jinnangCardOf,
  SINGLE_TARGET,
} from "./jinnang";
import { formatMoney } from "./money";
import { HERO_CAPACITY } from "./constants";
import { heroById, HEROES } from "./heroes";
import {
  grantedNamesLine,
  heroSlotOf,
  learnSkillInSlot,
  rollGrantedSkills,
  skillBookLearners,
  skillBookStudyBlocked,
  type HeroSlot,
} from "./roster";
import { grantHeroOrBooks } from "./recruitment";
import { isSkillBook } from "./treasures";
import { skillById, type ActiveSkillDef } from "./skills";
import {
  counterResponders,
  openReactionWindow,
  resolveDuel,
  type JinnangReactionView,
  type ReactionPayload,
  type ReactionViewSeed,
} from "./reaction-window";
import { emitGameEvent, type JinnangDrawSource } from "./game-events";
import {
  applyCityDamage,
  applyDirectFireDamage,
  restoreCityDefense,
  setCityBurning,
  setCityDamageBonus,
  setCityFortification,
  type CityDamageSettlement,
} from "./defense";
import { findHolding } from "./player";
import { damageStamina } from "./stamina-damage";
import type { Player } from "./model";

// ── 锦囊/出牌阶段引擎态载荷(#122/#188 档 3;#326 types.ts 解散,ADR-0019 类型随域走)──
/** 锦囊目标段保留已选牌位。目标由操作席草选，确认时整组提交。 */
export interface PendingJinnang {
  cardId: string;
  handIndex: number;
}

/** 技能目标段载荷(#188 档 3;#817 携实例定位):选技后进入选人子状态(AwaitingJinnang
 *  相位内重算选项集);heroId+skillId=麾下实例定位对(与选项 id/命令同形状,拼接单源
 *  choices.skillOptionId),发动直落本实例。随快照走(目标段中途断线可恢复)。
 *  与锦囊 pendingJinnang 互斥(同一时刻至多一个子状态)。
 *  提交通道(#1388 T2 目标域分派):席位域 targets=[座位];城目标域(火攻)targets=
 *  [目标城 tileIndex](候选选项 targetTileIndex 同值,id 拼接单源 choices.cityTargetOptionId)。 */
export interface PendingHeroSkill {
  heroId: string;
  skillId: string;
}

export interface FireWallContinuation {
  kind: "fireWall";
  castSeq: number;
  userSeat: number;
  cardId: string;
  center: number;
  damage: number;
  remainingCities: { propertyId: string; tileIndex: number }[];
  /** 已结算的最重城损，随城损时机或得银选择一起保存。 */
  strongest: { propertyId: string; impact: CityDamageImpact } | "published" | null;
}

export function drawJinnang(g: GameEngine, seat: number, count = 1): number {
  return drawJinnangCards(g, seat, count).length;
}

/** 从牌库堆顶抽 count 张入手。手牌无上限(#250);
 *  牌库空而弃牌非空 → 弃牌堆骰序洗回牌库(正式机制,逐张检查,洗回后继续抽满 count)
 *  再抽;双空(牌库与弃堆皆空)→ 落空宣告(jinnangExhausted 事件,每次调用至多一次;
 *  「锦囊已空」浮字由 fx 面消费派生,#588 迁事件面)。
 *  对局日志只记张数。JinnangGained 时机每次入手派发一次，只携实际张数。 */
function drawJinnangCards(g: GameEngine, seat: number, count: number): string[] {
  const p = g.players[seat];
  if (!p || p.isBankrupt) return [];
  let emptyNotified = false;
  const cards: string[] = [];
  for (let k = 0; k < count; k++) {
    if (g.jinnangDeck.length === 0) {
      if (g.jinnangDiscard.length > 0) {
        reshuffleDiscardIntoDeck(g, seat); // 洗回后落到下方堆顶抽取,本迭代照常入手
      } else {
        if (!emptyNotified) {
          emitGameEvent(g, seat, { kind: "jinnangExhausted" }); // 落空宣告走事件面(#588):零转移纯宣告,浮字归 fx
          emptyNotified = true;
        }
        continue;
      }
    }
    const id = g.jinnangDeck.pop()!;
    g.jinnangDeckCount = g.jinnangDeck.length;
    p.jinnangHand.push(id);
    p.jinnangHandCount = p.jinnangHand.length;
    cards.push(id);
    g.logEvent(
      "system",
      p.guohao,
      `${p.guohao} 抽了一张锦囊(手牌 ${p.jinnangHand.length})`,
      `jinnangDraw player=${p.id} handSize=${p.jinnangHand.length}`,
    );
  }
  if (cards.length > 0) g.dispatchMoment("JinnangGained", { subject: seat, count: cards.length });
  return cards;
}

/** 弃牌堆洗回牌库(牌库耗尽的正式机制,非防御逻辑):弃牌堆骰序(diceShuffle 单源,
 *  g.dice 驱动——与开局 buildJinnangDeck 同一随机源,rngState 随快照序列化,联机/恢复
 *  确定性一致)整体洗成新牌库,弃堆清空,公开计数同步。宣告走事件面:对局日志一行
 *  (jinnangReshuffle 机读前缀)与 jinnangReshuffled 事件。事件只含洗回张数，
 *  洗后牌序按 ADR-0016 保密。 */
function reshuffleDiscardIntoDeck(g: GameEngine, seat: number): void {
  const deck = diceShuffle(g.jinnangDiscard, g.dice);
  g.jinnangDeck = deck;
  g.jinnangDiscard = [];
  g.jinnangDeckCount = g.jinnangDeck.length;
  const p = g.players[seat];
  g.logEvent(
    "system",
    p.guohao,
    `${p.guohao} 弃牌堆 ${deck.length} 张洗回牌库`,
    `jinnangReshuffle player=${p.id} count=${deck.length}`,
  );
  emitGameEvent(g, seat, { kind: "jinnangReshuffled", count: deck.length });
}

/** 游戏中摸牌走同一牌堆与结算，再发实际张数及仅持牌者可见的牌面。起手随开局事件交付。 */
export function drawJinnangTraced(
  g: GameEngine,
  seat: number,
  count: number,
  source: JinnangDrawSource,
): number {
  const cardIds = drawJinnangCards(g, seat, count);
  if (cardIds.length > 0)
    emitGameEvent(g, seat, { kind: "jinnangDrawn", count: cardIds.length, ...source, cardIds });
  return cardIds.length;
}

/** 实际回合开始先摸锦囊，再按摸牌后的可用选项决定是否进入出牌阶段。 */
export function beginTurnJinnang(g: GameEngine): void {
  drawJinnangTraced(g, g.activeIndex, JINNANG_TURN_DRAW, { reason: "turnStart" });
  if (hasUsableJinnang(g)) {
    g.turnPhase = "AwaitingJinnang";
    emitGameEvent(g, g.activeIndex, { kind: "jinnangPhaseResumed", turnPhase: g.turnPhase });
  }
}

function emitJinnangTargetStep(g: GameEngine): void {
  const pending = g.pendingJinnang;
  emitGameEvent(g, g.activeIndex, {
    kind: "jinnangTargetStepChanged",
    pendingJinnang: pending === null ? null : { ...pending },
    choices: g.choicesFor(),
  });
}

/** 用锦囊(#122/T2):cardId=null=今不用(收卷进 Roll);否则校验持有/时机/效果条件。
 *  结算后重算选项集，仍有可用项则留在出牌阶段，否则进 Roll。
 *  用牌是公开事件(战报+宣布事件,浮字由 fx 面派生),暗的只有持有(ADR-0016)。
 *  #188 档 3:出牌阶段内与技能目标段(pendingSkill)共存——cardId=null 时若停在技能目标段,
 *  代为作罢该技(驱动方兜子状态安全),其余锦囊命令属跨子状态误用,警告拒绝。 */
export function resolveJinnang(
  g: GameEngine,
  cardId: string | null,
  targets?: number[],
  cancel?: boolean,
  handIndex?: number,
): void {
  if (!g.assertPhase("AwaitingJinnang", "resolveJinnang")) return;
  const p = g.activePlayer;
  const userSeat = g.players.indexOf(p);
  const pending = g.pendingJinnang;

  if (
    (handIndex !== undefined && (cardId == null || g.pendingSkill)) ||
    (targets !== undefined && (!pending || cardId == null || cancel))
  ) {
    g.warnCommand("targetStepMismatch", "当前锦囊步骤不能使用所提交的牌位或目标");
    return;
  }
  if (pending) {
    if (
      (cardId != null && cardId !== pending.cardId) ||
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
      cancelPendingSkill(g);
      return;
    }
    g.warnCommand("targetStepMismatch", `技能目标段内收到锦囊命令:${cardId}`);
    return;
  }

  // ── 目标段:提交目标 / 作罢 ──
  if (pending) {
    const def = jinnangCardOf(pending.cardId);
    if (cancel || cardId == null) {
      g.logEvent(
        "system",
        p.guohao,
        `${p.guohao} 作罢【${def.id}】`,
        `jinnangCancel player=${p.id} card=${def.id}`,
      );
      g.pendingJinnang = null;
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
    // 按提交时现金降序分配连环计骰点，同额按座次，延续托管的骰点分配。
    const orderedTargets =
      def.effect.kind === "duel"
        ? [...targets].sort((a, b) => g.players[b].cash - g.players[a].cash || a - b)
        : targets;
    settleJinnangPlay(g, p, userSeat, def, pending.handIndex, orderedTargets);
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
  const option = computeChoices(g, "AwaitingJinnang").find(
    (o) => o.handIndex === index && o.id === cardId,
  );
  if (!option) {
    g.warnCommand("jinnangUnavailable", `${p.guohao} 手牌位置 ${index} 无锦囊【${cardId}】`);
    return;
  }
  if (!option.available) {
    g.warnCommand("jinnangUnavailable", `${p.guohao} 锦囊【${cardId}】不可用:${option.reason}`);
    return;
  }
  const def = jinnangCardOf(cardId);
  if (JINNANG_TARGET_SELECTIONS[def.targetDomain] !== null) {
    g.pendingJinnang = { cardId, handIndex: index };
    emitJinnangTargetStep(g);
    return;
  }
  // 无目标段:立即宣布执行
  settleJinnangPlay(g, p, userSeat, def, index, []);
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

/** 出牌时将锦囊从手牌移入弃牌堆。 */
function consumeJinnangCard(g: GameEngine, p: Player, cardId: string, handIndex: number): void {
  p.jinnangHand.splice(handIndex, 1);
  p.jinnangHandCount = p.jinnangHand.length;
  g.jinnangDiscard.push(cardId);
}

/** 锦囊宣布与反应窗挂点(#281):出牌扣账 → 公开事件(jinnangAnnounced 事件浮字+出牌指示线,fx 面派生)→
 *  JinnangAnnounced 时机 → 仅向持识破且受此牌影响的其他诸侯开窗;无有效识破则照常执行。
 *  主动技不经此口(fireHeroSkill 直结算,#229 口径:主动技不可被识破);反应牌不经
 *  出牌阶段「唯反应」灰置,根窗永不挂反应牌——识破自身的反制走 reaction-window
 *  链环窗(payload.counter,反识破,#571 ADR-0060)。 */
function settleJinnangPlay(
  g: GameEngine,
  user: Player,
  userSeat: number,
  def: ReturnType<typeof jinnangCardOf>,
  handIndex: number,
  targets: number[],
): void {
  consumeJinnangCard(g, user, def.id, handIndex); // 出牌即扣账，被识破也不回手。
  let announcedSeats: number[];
  let reactionTargets: JinnangReactionView["targets"];
  let responseTargetSeats: number[];
  if (def.effect.kind === "fireWall") {
    const splash = fireWallSplashCities(g, requireCityTileIndex(def, targets));
    const cityIds: number[] = [];
    const owners = new Set<number>();
    const affectedOwners = new Set<number>();
    for (const { tileIndex, ownerSeat, immune } of splash) {
      if (ownerSeat === null) continue;
      owners.add(ownerSeat);
      if (!immune) {
        cityIds.push(tileIndex);
        affectedOwners.add(ownerSeat);
      }
    }
    announcedSeats = [...owners].sort((a, b) => a - b);
    reactionTargets = { kind: "city", ids: cityIds };
    responseTargetSeats = [...affectedOwners];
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
  // 出牌宣告走 JinnangAnnounced 时机产事件:fx 面=出牌指示线+文案浮字(#719 死写删除)
  g.dispatchMoment("JinnangAnnounced", {
    subject: userSeat,
    cardId: def.id,
    handIndex,
    targetSeats: announcedSeats,
    ...(reactionTargets.kind === "city" ? { targetTiles: reactionTargets.ids } : {}),
  }); // 时机·JinnangAnnounced:锦囊宣布、结算前(识破诡计反应窗挂点)
  const queried = counterResponders(g, userSeat, responseTargetSeats);
  if (queried.length === 0) {
    executeJinnang(g, user, userSeat, def, targets);
    settleJinnangExit(g);
    return;
  }
  const view: ReactionViewSeed = {
    kind: "jinnang",
    cardId: def.id,
    userSeat,
    targets: reactionTargets,
    queriedBySeat: queried,
  };
  const payload: ReactionPayload = {
    kind: "jinnang",
    userSeat,
    cardId: def.id,
    targets: [...targets],
  };
  openReactionWindow(g, view, payload); // bot 全代答时窗在开窗调用内即席结算
}

// ──────────────────────────── 名将主动技(#188 档 3)────────────────────────────
// 出牌阶段(AwaitingJinnang)内与锦囊同窗决策:resolveHeroSkill 与 resolveJinnang 并列的
// 命令入口。校验(冷却/持有/目标)单源选项集(choices.ts),UI/bot 永不裁决(ADR-0013);
// 火攻沿用城池伤害与城损时机的统一结算。

/** 发动主动技(#817 实例定位):heroId+skillId 须定位到决策者麾下主动技实例且选项集
 *  可用(冷却/费用/目标门槛);无目标域发动即结算(直落本实例槽内账),席位域(other/any)
 *  与城目标域(#1388 T2 火攻)入目标段(pendingSkill,选项集重算为候选名单——席位域=
 *  候选座位,城目标域=合法城清单);cancel=作罢(回卡牌段或收卷,不记冷却)。 */
export function resolveHeroSkill(
  g: GameEngine,
  heroId: string,
  skillId: string,
  targets?: number[],
  cancel?: boolean,
): void {
  if (!g.assertPhase("AwaitingJinnang", "resolveHeroSkill")) return;
  if (g.pendingJinnang) {
    g.warnCommand("targetStepMismatch", `锦囊目标段内收到技能命令:${heroId}·${skillId}`);
    return;
  }
  const p = g.activePlayer;
  const userSeat = g.players.indexOf(p);

  // ── 目标段:提交目标 / 作罢 ──
  const pending = g.pendingSkill;
  if (pending) {
    const skill = activeSkillOf(p, pending.heroId, pending.skillId);
    if (!skill)
      throw new Error(
        `技能目标段载荷失效:${pending.heroId}·${pending.skillId}(麾下无此实例,状态机 bug)`,
      ); // 零兜底
    if (cancel) {
      cancelPendingSkill(g);
      return;
    }
    if (
      heroId !== pending.heroId ||
      skillId !== pending.skillId ||
      !targets ||
      targets.length !== SINGLE_TARGET.max
    ) {
      g.warnCommand("targetStepMismatch", `技能目标段命令与载荷不符:${heroId}·${skillId}`);
      return;
    }
    const [target] = targets;
    // 目标段复验单源=选项集(#1388 T2 目标域分派:席位域 id=t<座位>;城目标域
    // id=c<tileIndex>,拼接单源 choices.cityTargetOptionId)
    const wantId = skill.target === "city" ? cityTargetOptionId(target) : `t${target}`;
    if (!computeChoices(g, "AwaitingJinnang").some((o) => o.id === wantId && o.available)) {
      g.warnCommand(
        "targetUnavailable",
        `目标不可用:${skill.target === "city" ? "城格" : "座位"} ${target}`,
      );
      return;
    }
    g.pendingSkill = null;
    fireHeroSkill(g, userSeat, heroSlotOf(p, pending.heroId), skill, targets);
    settleJinnangExit(g);
    return;
  }

  // ── 卡牌段:发动 ──
  const skill = activeSkillOf(p, heroId, skillId);
  if (!skill) {
    g.warnCommand("heroSkillUnavailable", `${p.guohao} 无此主动技:${heroId}·${skillId}`);
    return;
  }
  // 可用性随选项集归一(#817 实例化:每实例一选项,available=本实例冷却就绪);
  // 冷却账本在槽内各记(#785),发动直落命令指定的本实例槽,「首就绪槽」代寻退役
  const option = computeChoices(g, "AwaitingJinnang").find(
    (o) => o.id === skillOptionId(heroId, skillId),
  );
  if (!option?.available) {
    g.warnCommand(
      "heroSkillUnavailable",
      `${p.guohao} 主动技【${skill.name}】不可用:${option?.reason ?? "未知原因"}`,
    );
    return;
  }
  if (skill.target !== "none") {
    g.pendingSkill = { heroId, skillId };
    return; // 留在相位,选项集重算为候选名单
  }
  fireHeroSkill(g, userSeat, heroSlotOf(p, heroId), skill, []);
  settleJinnangExit(g);
}

/** 作罢技能目标段(#188 档 3):清载荷回卡牌段或收卷,技未发动不记冷却。 */
function cancelPendingSkill(g: GameEngine): void {
  const p = g.activePlayer;
  const pending = g.pendingSkill;
  const skill = pending ? activeSkillOf(p, pending.heroId, pending.skillId) : null;
  g.pendingSkill = null;
  if (skill) {
    g.logEvent(
      "system",
      p.guohao,
      `${p.guohao} 作罢【${skill.name}】`,
      `heroSkillCancel player=${p.id} skill=${skill.id}`,
    );
  }
  settleJinnangExit(g);
}

/** 主动技结算:冷却记账入槽(#785 槽内账,同名技各槽各账)+ 公开事件(施展浮字由 fx 面按
 *  事件派生,与出牌同口径)+ 效果落账。目标合法性已由目标段选项集校验,此处不再复核。
 *  targets 语义随目标域(#1388 T2):席位域=[座位];城目标域=[目标城 tileIndex]。 */
function fireHeroSkill(
  g: GameEngine,
  userSeat: number,
  slot: HeroSlot,
  skill: ActiveSkillDef,
  targets: number[],
): void {
  const user = g.players[userSeat];
  const reliefCost = skill.params?.cost;
  slot.lastFired[skill.id] = g.round;
  // 施展宣告走 heroSkillActivated 事件(fx 面文案浮字,#719 死写删除;heroId=槽定位,
  // 折叠按槽记账,同名技多槽不串账)。事件体按目标域判别(#1388 T2,#585 口径:漏传
  // 目标在类型层面不可表达)——fireBlast 必带目标城(propId+tileIndex,fx 指向线锚城格
  // /fold 留账两处消费),relief 必带 targetSeat,warDrum 无目标字段;载荷缺失=目标段
  // 状态机 bug,响亮炸出(零兜底)。
  if (skill.kind === "fireBlast") {
    const tileIndex = targets[0];
    if (tileIndex === undefined) throw new Error("火攻宣告缺目标城格(目标段载荷缺失,状态机 bug)"); // 零兜底
    const propId = g.board.at(tileIndex).propertyId;
    emitGameEvent(g, userSeat, {
      kind: "heroSkillActivated",
      heroId: slot.heroId,
      skillId: skill.id,
      skillKind: "fireBlast",
      targetPropertyId: propId,
      targetTileIndex: tileIndex,
    });
  } else if (skill.kind === "relief") {
    const seat = targets[0];
    if (seat === undefined) throw new Error("赈济宣告缺目标座位(目标段载荷缺失,状态机 bug)"); // 零兜底
    if (reliefCost === undefined) throw new Error("赈济缺少支出参数");
    emitGameEvent(g, userSeat, {
      kind: "heroSkillActivated",
      heroId: slot.heroId,
      skillId: skill.id,
      skillKind: "relief",
      targetSeat: seat,
      cost: reliefCost,
    });
  } else {
    emitGameEvent(g, userSeat, {
      kind: "heroSkillActivated",
      heroId: slot.heroId,
      skillId: skill.id,
      skillKind: "warDrum",
    });
  } // 事件流(#384):主动技发动(发动者=seat;目标域随 skillKind 判别分支)
  const targetAudit =
    skill.target === "city"
      ? targets.length > 0
        ? `prop=${g.board.at(targets[0]).propertyId} tile=${targets[0]}`
        : "-"
      : targets.length > 0
        ? g.players[targets[0]].id
        : "-";
  g.logEvent(
    "skill",
    user.guohao,
    `${user.guohao} 施展主动技【${skill.name}】`,
    `heroSkill owner=${user.id} skill=${skill.id} kind=${skill.kind} target=${targetAudit}`,
  );
  switch (skill.kind) {
    case "fireBlast":
      fireBlastOnCity(g, user, skill, targets[0]);
      break;
    case "relief": {
      const stamina = skill.params?.stamina;
      if (reliefCost === undefined || stamina === undefined)
        throw new Error(`赈济参数缺失:params=${JSON.stringify(skill.params ?? {})}(数据 bug)`); // 零兜底
      user.cash -= reliefCost; // 费用浮字不另发，由施展文案、现金与战报体现。
      const seat = targets[0];
      const target = g.players[seat];
      const staminaBefore = target.stamina;
      const after = g.addStamina(seat, stamina);
      const gained = after - staminaBefore; // 夹紧后实际差(#568 病 B):浮字/战报增量记实际差,非技能请求数
      const signedGained = `${gained >= 0 ? "+" : "−"}${Math.abs(gained)}`;
      emitGameEvent(g, seat, {
        kind: "staminaChanged",
        delta: gained,
        reason: "heroRelief",
      }); // 事件流(#384):体力变更(赈济,夹紧后实际增减;目标浮字由 fx 面派生)
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 【${skill.name}】:付 ${formatMoney(reliefCost)},${target.guohao} 体力 ${signedGained}(现 ${after})`,
        `heroRelief owner=${user.id} skill=${skill.id} target=${target.id} cost=${reliefCost} stamina=${stamina} staminaNow=${after}`,
        -reliefCost,
      );
      break;
    }
    case "warDrum": {
      const bonus = skill.params?.bonus;
      if (bonus === undefined)
        throw new Error(`擂鼓参数缺失:params=${JSON.stringify(skill.params ?? {})}(数据 bug)`); // 零兜底
      g.heroDiceBonus = bonus;
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 【${skill.name}】:本回合掷骰步数 +${bonus}`,
        `heroWarDrum owner=${user.id} skill=${skill.id} bonus=${bonus}`,
      );
      break;
    }
    default: {
      // 穷尽守卫:ActiveSkillDef.kind 新增种类必须先实现结算案(编译期逼出)
      const exhausted: never = skill.kind;
      throw new Error(`主动技结算未接入:${String(exhausted)}(#188 档 3)`);
    }
  }
}

/** 火攻提交复验后结算火焰伤害并报告结果，城损后的时机可暂停出牌阶段收尾。 */
function fireBlastOnCity(
  g: GameEngine,
  user: Player,
  skill: ActiveSkillDef,
  tileIndex: number | undefined,
): void {
  const damage = skill.params?.damage;
  if (damage === undefined) throw new Error(`火攻技 ${skill.id} 缺伤害参数 damage(数据 bug)`); // 零兜底
  if (tileIndex === undefined) throw new Error("火攻结算缺目标城格(目标段载荷缺失,状态机 bug)"); // 零兜底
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
    `${user.guohao} 主动技【${skill.name}】:${victim.guohao} 的「${cityName}」${resultTxt}`,
    `heroFire owner=${user.id} skill=${skill.id} victim=${victim.id} prop=${propId} tile=${tileIndex} outcome=${outcome.kind}${cityDamageLogState(g, propId)}`,
  );
  settleCityDamageMoments(g, victimSeat, settlement, { kind: "jinnangExit" });
}

function cityDefenseResult(
  { impact, actualDamage }: CityDamageSettlement,
  defense: number,
): string {
  if (impact === "capitalBreached") return "防御值打空，都城仍由原城主持有";
  if (actualDamage === 0) return "未扣除防御值";
  return `防御值降至 ${defense}`;
}

function cityDamageLogState(g: GameEngine, propertyId: string): string {
  const owner = g.findOwner(propertyId);
  if (owner === null) return "";
  const holding = findHolding(owner, propertyId);
  if (holding === null) throw new Error(`城损战报:城 ${propertyId} 不在 ${owner.guohao} 名下`);
  return ` level=${holding.level} defense=${holding.defense}`;
}

function cityAfterLoss(g: GameEngine, propertyId: string): string {
  const owner = g.findOwner(propertyId);
  return owner === null ? "城回无主" : `城归${owner.guohao}`;
}

/** 待决时机结清才恢复出牌阶段或进入掷骰，并同步权威相位。 */
export function settleJinnangExit(g: GameEngine, cancelledTargets = false): void {
  if (g.pendingMoment !== null) return;
  const turnPhase = !g.pendingExtraTurn && hasUsableJinnang(g) ? "AwaitingJinnang" : "Roll";
  g.turnPhase = turnPhase;
  if (cancelledTargets) emitJinnangTargetStep(g);
  if (!cancelledTargets || turnPhase !== "AwaitingJinnang")
    emitGameEvent(g, g.activeIndex, { kind: "jinnangPhaseResumed", turnPhase });
}

// ──────────────────────────── 技能书·用书学技(#1146)────────────────────────────
/** 用书学技(#1146,出牌阶段第三类决策——与锦囊/主动技同窗的独立命令口):消耗决策者
 *  珍宝位的一册技能书,令麾下一名「池含此技且未习得」名将习得该书之技。校验单源:
 *  书在手且为技能书(isSkillBook)、目标在可学者集(skillBookLearners 槽位序)——0 名
 *  可学=书不可用(纯交易物)引擎拒绝,UI 据同口禁用;学技落账单源 learnSkillInSlot
 *  (池序入槽、lastFired 不落键)。用后书消耗(珍宝位出册,不回牌堆);skillLearned
 *  事件随批(fold 面:入槽+书出册);战报 category:"skill"(与击发/施展同族)。
 *  学技后窗口收口走 settleJinnangExit(仍有可用项停留,与用牌/出技同口径)。
 *  目标段子状态(pendingJinnang/pendingSkill)在场时=跨子状态误用,警告拒绝。 */
export function resolveBookSkill(g: GameEngine, treasureId: string, heroId: string): void {
  if (!g.assertPhase("AwaitingJinnang", "resolveBookSkill")) return;
  if (skillBookStudyBlocked(g)) {
    g.warnCommand("targetStepMismatch", `目标段内收到用书命令:${treasureId}`);
    return;
  }
  const p = g.activePlayer;
  const book = p.treasures.find((t) => t.id === treasureId);
  if (book == null || !isSkillBook(book)) {
    g.warnCommand("bookStudyUnavailable", `${p.guohao} 手中无此技能书:${treasureId}`);
    return;
  }
  const learners = skillBookLearners(p, book.skillId);
  if (learners.length === 0) {
    g.warnCommand(
      "bookStudyUnavailable",
      `${p.guohao} 无可学者:麾下无人「池含 ${book.skillId} 且未习得」`,
    );
    return;
  }
  if (!learners.some((slot) => slot.heroId === heroId)) {
    g.warnCommand(
      "bookStudyUnavailable",
      `${p.guohao} 用书目标不可学:${heroId}(可学者单源 skillBookLearners)`,
    );
    return;
  }
  p.treasures.splice(
    p.treasures.findIndex((t) => t.id === treasureId),
    1,
  );
  const skill = skillById(book.skillId);
  g.logEvent(
    "skill",
    p.guohao,
    `${p.guohao} 的「${heroById(heroId).name}」学习「${book.name}」，习得【${skill.name}】`,
    `skillLearn player=${p.id} hero=${heroId} skill=${book.skillId} treasure=${treasureId}`,
  );
  const slot = learnSkillInSlot(p, heroId, book.skillId);
  emitGameEvent(g, g.players.indexOf(p), {
    kind: "skillLearned",
    heroId,
    skillId: book.skillId,
    treasureId,
    skillIds: [...slot.skillIds],
  }); // 事件流(#1146):用书学技(fold 面:槽入技+书出册)
  settleJinnangExit(g);
}

/** 锦囊效果执行(#122):牌已在手牌段扣账(消耗/弃堆/名额);此处只做结算。
 *  targets:one/two-others=被指定座位;one-city(#1389)=[中心城 tileIndex];all-others=空(自行遍历)。
 *  出牌公开事件(浮字/指示线,fx 面按 jinnangAnnounced 事件派生)已在宣布点(settleJinnangPlay)落账。 */
export function executeJinnang(
  g: GameEngine,
  user: Player,
  userSeat: number,
  def: ReturnType<typeof jinnangCardOf>,
  targets: number[],
): void {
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
    case "staminaRecovery": {
      const before = user.stamina;
      const recovered = g.addStamina(userSeat, def.effect.amount) - before;
      emitGameEvent(g, userSeat, { kind: "staminaChanged", delta: recovered, reason: "jinnang" });
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，恢复 ${recovered} 点体力`,
        `jinnangUse player=${user.id} card=${def.id} staminaGain=${recovered}`,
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
    case "grantHero":
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【求贤令】`,
        `jinnangUse player=${user.id} card=${def.id}`,
      );
      grantHeroToPlayer(
        g,
        user,
        def.effect.fallbackCash,
        "锦囊【求贤令】张榜",
        `jinnang=${def.id}`,
      );
      break;
    case "levyAll": {
      // 横征暴敛：其余存活诸侯各付 amount，上限为各自现金。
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
        g.dispatchMoment("CashLost", { subject: seat, amount: pay });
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
        `${user.guohao} 使用锦囊【${def.id}】，本回合下一笔城池伤害加成累计为 ${g.cityDamageBonus} 点`,
        `jinnangUse player=${user.id} card=${def.id} cityDamageBonus=${g.cityDamageBonus}`,
      );
      break;
    }
    case "fortify": {
      const { tile, owner, holding, ownerSeat } = requireOwnedCity(g, def, targets);
      const { amount } = def.effect;
      const fortification =
        holding.fortification === undefined ? amount : holding.fortification + amount;
      setCityFortification(g, ownerSeat, holding, fortification);
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】，${owner.guohao} 的「${tile.name}」下次受伤减免 ${fortification} 点`,
        `jinnangUse player=${user.id} card=${def.id} prop=${tile.propertyId} tile=${tile.index} fortification=${fortification}`,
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
        `${user.guohao} 使用锦囊【${def.id}】：${owner.guohao} 的「${tile.name}」${result}`,
        `jinnangUse player=${user.id} card=${def.id} victim=${owner.id} prop=${tile.propertyId} tile=${tile.index} outcome=${outcome.kind}${cityDamageLogState(g, tile.propertyId)}`,
      );
      settleCityDamageMoments(g, ownerSeat, settlement, { kind: "jinnangExit" });
      break;
    }
    case "staminaDamage": {
      const [target] = targets;
      if (target === undefined) throw new Error(`锦囊【${def.id}】缺目标座位`);
      const victim = g.players[target];
      const before = victim.stamina;
      const stamina = damageStamina(g, target, def.effect.damage, userSeat, "jinnangExit");
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【${def.id}】：${victim.guohao} 损失 ${before - stamina} 点体力`,
        `jinnangUse player=${user.id} card=${def.id} victim=${victim.id} staminaLoss=${before - stamina}`,
      );
      break;
    }
    case "skipTurn": {
      const victim = g.players[targets[0]];
      victim.skipTurns += 1;
      g.dispatchMoment("TurnSkipImposed", {
        subject: targets[0],
        reason: "jinnang",
      }); // 时机·TurnSkipImposed:缓兵之计强加跳回合(#456,写点 +=1 语义保留)
      emitGameEvent(g, userSeat, {
        kind: "jinnangInflicted",
        cardId: def.id,
        targetSeat: targets[0],
      }); // 事件流(#385):中招宣告(fx 锚中招者位置出文案;实际跳过另有 turnSkipped)
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【缓兵之计】:${victim.guohao} 下回合被拖住`,
        `jinnangUse player=${user.id} card=${def.id} victim=${victim.id} skip=1`,
      );
      break;
    }
    case "duel": {
      // 连环计·二虎竞食(#122/T4):指定两人各掷 1d6;赢家国库 +300,输家向使用者付
      // 400(上限=现金,不清算);平局双方无事、此计作废。
      const [aSeat, bSeat] = targets;
      const a = g.players[aSeat];
      const b = g.players[bSeat];
      const { aRoll, bRoll, winnerSeat } = resolveDuel(g, aSeat, bSeat);
      const { winnerBankGain, loserPaysUser } = def.effect; // case 已收窄为 duel 变体
      g.logEvent(
        "system",
        user.guohao,
        `${user.guohao} 使用锦囊【连环计】:${a.guohao} 掷 ${aRoll} 点,${b.guohao} 掷 ${bRoll} 点`,
        `jinnangUse player=${user.id} card=${def.id} duel a=${aSeat}:${aRoll} b=${bSeat}:${bRoll}`,
      );
      if (winnerSeat == null) {
        // 平局宣告=拼点签面(duelResolved 事件,无胜者即平局作废,ADR-0030 签面即信息)
        g.logEvent(
          "system",
          null,
          `二虎相持(各 ${aRoll} 点),连环计作废`,
          `jinnangDuel tie roll=${aRoll}`,
        );
        break;
      }
      const loserSeat = winnerSeat === aSeat ? bSeat : aSeat;
      const winner = g.players[winnerSeat];
      const loser = g.players[loserSeat];
      winner.cash += winnerBankGain; // 国库出
      emitGameEvent(g, winnerSeat, { kind: "cashChanged", delta: winnerBankGain, reason: "duel" }); // 事件流(#375):金钱变更(胜者国库款)
      g.dispatchMoment("CashGained", {
        subject: winnerSeat,
        amount: winnerBankGain,
      }); // 时机·CashGained:被动得银(连环计胜者国库款,#299 派发缺口补齐)
      g.logEvent(
        "system",
        winner.guohao,
        `二虎相争:胜者 ${winner.guohao} 得 ${formatMoney(winnerBankGain)}(掷 ${Math.max(aRoll, bRoll)} 点)`,
        `jinnangDuel winner=${winner.id} gain=${winnerBankGain}`,
        winnerBankGain,
      );
      const pay = Math.min(loserPaysUser, loser.cash);
      if (pay > 0) {
        loser.cash -= pay;
        user.cash += pay;
        emitGameEvent(g, loserSeat, {
          kind: "cashChanged",
          delta: -pay,
          reason: "duel",
          counterpartSeat: userSeat,
        }); // 事件流(#375):金钱变更(败者赔付)
        g.dispatchMoment("CashLost", { subject: loserSeat, amount: pay });
        emitGameEvent(g, userSeat, {
          kind: "cashChanged",
          delta: pay,
          reason: "duel",
          counterpartSeat: loserSeat,
        }); // 事件流(#375):金钱变更(使用者收款)
        g.dispatchMoment("CashGained", { subject: userSeat, amount: pay });
      }
      g.logEvent(
        "system",
        loser.guohao,
        `二虎相争:败者 ${loser.guohao} 向 ${user.guohao} 赔 ${formatMoney(pay)}(掷 ${Math.min(aRoll, bRoll)} 点)`,
        `jinnangDuel loser=${loser.id} pay=${pay} cash=${loser.cash}`,
        pay > 0 ? -pay : undefined,
      );
      if (pay > 0) {
        g.logEvent(
          "system",
          user.guohao,
          `${user.guohao} 收到 ${loser.guohao} 的连环计赔款 ${formatMoney(pay)}`,
          `jinnangDuel payee=${user.id} payer=${loser.id} received=${pay}`,
          pay,
        );
      }
      break;
    }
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
      // 窥探专属文案浮字不另发(#719 死写删除):出牌宣布(通用浮字+指向线)已公开
      // 「谁窥了谁」,窥得内容=peekApplied 弹层仅窥方可见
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
      // 反应牌不经常规锦囊结算(#281):只在反应窗打出(settleJinnangPlay 的唯反应
      // 灰置 + respondReaction 持牌校验双重保证),走到这里 = 状态机 bug
      throw new Error(`反应牌【${def.id}】不应进入常规锦囊结算(#281 状态机 bug)`);
    default: {
      // 穷尽守卫:新 effect.kind 必须先实现结算案,目录才可投放(编译期逼出)
      const exhausted: never = def.effect;
      throw new Error(`锦囊效果未接入结算:${JSON.stringify(exhausted)}(#122)`);
    }
  }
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
  const remainingCities = fireWallSplashCities(g, center).map(({ propertyId, tileIndex }) => ({
    propertyId,
    tileIndex,
  }));
  const castSeq = g.fireWallSeq === undefined ? 1 : g.fireWallSeq + 1;
  g.fireWallSeq = castSeq;
  settleFireWallCities(g, {
    kind: "fireWall",
    castSeq,
    userSeat,
    cardId: def.id,
    center,
    damage: def.effect.damage,
    remainingCities,
    strongest: null,
  });
}

export function resumeFireWall(g: GameEngine, state: FireWallContinuation): void {
  settleFireWallCities(g, state);
  settleJinnangExit(g);
}

function settleFireWallCities(g: GameEngine, state: FireWallContinuation): void {
  const { castSeq, userSeat, cardId, center, damage, remainingCities } = state;
  const user = g.players[userSeat];
  let strongest = state.strongest;
  for (const [i, { propertyId, tileIndex }] of remainingCities.entries()) {
    const name = g.board.at(tileIndex).name;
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
      if (strongest.impact === "conquest" || i + 1 === remainingCities.length) {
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
      `${user.guohao} 使用锦囊【火烧连营】:${resultTxt}`,
      `jinnangFireWall card=${cardId} center=${center} tile=${tileIndex} prop=${propertyId} victim=${victim.id} outcome=${outcome.kind}${cityDamageLogState(g, propertyId)}`,
    );
    if (
      settleCityDamageMoments(g, ownerSeat, settlement, {
        ...state,
        remainingCities: remainingCities.slice(i + 1),
        strongest,
      })
    )
      return;
  }
  if (strongest !== "published" && strongest !== null)
    emitGameEvent(g, userSeat, { kind: "fireWallImpact", castSeq, ...strongest });
}

/** 求贤令：名将已尽则折现，麾下满编时把授技印成书，其余情况骰选一名入麾下。 */
function grantHeroToPlayer(
  g: GameEngine,
  p: Player,
  fallbackCash: number,
  prefix: string,
  auditTag: string,
): void {
  const seat = g.players.indexOf(p);
  const candidates = HEROES.filter((h) => !g.recruitedHeroIds.has(h.id));
  if (candidates.length === 0) {
    p.cash += fallbackCash;
    emitGameEvent(g, seat, { kind: "cashChanged", delta: fallbackCash, reason: "fallback" }); // 事件流(#375):招贤折现(浮字由 fx 面派生)
    g.dispatchMoment("CashGained", { subject: seat, amount: fallbackCash }); // 时机·CashGained:被动得银(招贤折现,#299 派发缺口补齐)
    g.logEvent(
      "system",
      p.guohao,
      `${p.guohao} ${prefix},名将已尽,转得 ${fallbackCash} 两`,
      `heroGrant ${auditTag} player=${p.id} fallback=${fallbackCash} cash=${p.cash}`,
      fallbackCash,
    );
    return;
  }
  const hero = candidates[Math.floor(g.dice.nextFloat() * candidates.length)];
  // 盲盒路(#787):无候选呈现,将身份落定一刻同掷授技(rollGrantedSkills 单源公式,
  // 掷骰只走 g.dice.nextFloat);战报=已授技口径(不再拼接全池被动 desc)。
  // 位满(#1146):预掷结果改印书——该次预掷照掷(零新随机),战报归单喉逐册自带。
  const granted = rollGrantedSkills(hero.skillPool, g.dice.nextFloat);
  if (p.heroes.length < HERO_CAPACITY) {
    g.logEvent(
      "system",
      p.guohao,
      `${p.guohao} ${prefix},得「${hero.name}」,授${grantedNamesLine(granted)}`,
      `heroGrant ${auditTag} player=${p.id} hero=${hero.id} skills=${granted.join("|")}`,
    );
  }
  grantHeroOrBooks(g, p, hero, granted, `${prefix},`); // 位满分叉单喉(#1146)
}
