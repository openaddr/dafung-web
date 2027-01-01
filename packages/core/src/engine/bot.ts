import { decisionSeatOf } from "./decision-seat";
import { botRoundSkillCommand, pendingRoundSkillSeats } from "./round-skill-draft";
// 电脑和托管共用的锦囊、技能、地产与交涉策略。
// 选都由 setup-flow.ts 的 aiChooseCapital 决策。经过都城必停，无需选择。
import type { GameEngine, TurnPhase } from "./authority";
import type { SkillHandCard } from "./active-skill-command";
import {
  cityAttackDamage,
  estimateAttack,
  estimateDueBurning,
  type CityAttack,
} from "./attack-estimate";
import { CITY_IMMEDIATE_REWARD_PER_POINT } from "./city-damage";
import { capitalSupplyAmountOf, cityIncomeOf } from "./city-income";
import { estimateCityDamageLoss } from "./defense";
import type { Player } from "./model";
import type { JinnangReactionView, ReactionAnswer } from "./reaction-window";
import {
  JINNANG_TARGET_SELECTIONS,
  isReactionCard,
  jinnangCardOf,
  matchesReactionWindow,
  pindianBonusOf,
  playedCardId,
  type JinnangEffect,
} from "./jinnang";
import {
  activeSkillOf,
  fireWallSources,
  skillCityTargets,
  isSkillOption,
  jinnangPlayChoice,
  jinnangTargetOk,
  ownedJinnangCityTargets,
  skillOptionId,
  type ChoiceOption,
} from "./choices";
import { netWorth } from "./networth";
import { shouldBuyProperty } from "./bot-purchase";
import { botTreasureSale } from "./bot-treasure-sale";
import { guidePriceOf } from "./treasures";
import { beginGameEventBatch } from "./game-events";
import { bankruptcySaleOptions, type BankruptcyAsset } from "./bankruptcy";
import { sellValueOf } from "./economy";
import { activeSkillById, type ActiveSkillDef } from "./skills";

/** bot 可驱动的回合相位正典(bot-driver/cli/whole-game 等消费方 import 此常量,禁再各自抄副本)。
 *  契约:除 AwaitingReaction 外各相位 botAct switch 直驱;AwaitingReaction 特判——bot
 *  座位由引擎开窗同调用即席代答(ADR-0017「bot 持牌即时代答」,全 bot 被询问时相位不外显),
 *  驱动器只停等人类待应答座位,不得对其调 botAct。 */
export const BOT_ATTENDED_PHASES: ReadonlySet<TurnPhase> = new Set([
  "Roll",
  "AwaitingDecision",
  "AwaitingSkillSwap",
  "AwaitingJinnang",
  "AwaitingTreasureOwner",
  "AwaitingBankruptcySettle",
  "AwaitingRoundSkillDraft",
  "AwaitingContestPrize",
  "AwaitingReaction", // 开窗即席代答，驱动器停等人类，不走 botAct
]);

// 锦囊策略

/** 单张锦囊的策略意图，包括是否使用及目标的偏好顺序。 */
interface JinnangIntent {
  use: boolean;
  /** 座位或城格的编号，按策略偏好排列。
   *  仅是策略偏好——真正可发性仍以目标段 choicesFor 的 available 为准(ADR-0013 同口径)。 */
  targets?: number[];
}

function attackTargets(g: GameEngine, attack: CityAttack) {
  switch (attack.kind) {
    case "fireBlast":
      return skillCityTargets(g, g.activeIndex, attack).map((city) => city.tileIndex);
    case "fireWall":
      return fireWallSources(g, g.activeIndex).map((tile) => tile.index);
    case "cityDamage":
      return ownedJinnangCityTargets(g, g.activeIndex, attack).map((city) => city.tileIndex);
  }
}

interface AttackValue {
  leading: number;
  score: number;
  levels: number;
  income: number;
}

function compareAttacks(a: AttackValue, b: AttackValue) {
  return b.leading - a.leading || b.score - a.score || b.levels - a.levels || b.income - a.income;
}

/** 达标先比现金。其余按各席收支、城损与接城估值，领跑对手的得失与本席等重。 */
function attackValue(
  g: GameEngine,
  estimate: ReturnType<typeof estimateAttack>,
  kind: "attack" | "burning",
): AttackValue | undefined {
  const { cities, reached, cashAfter } = estimate;
  const me = g.activeIndex;
  const richest = Math.max(
    ...g.players.flatMap((p, seat) => (seat !== me && !p.isBankrupt ? [p.cash] : [])),
  );
  const alreadyLeading = g.activePlayer.cash >= g.targetNetWorth && g.activePlayer.cash >= richest;
  if (reached.some((seat) => cashAfter[seat] > cashAfter[me])) return undefined;
  const tied = reached.some((seat) => seat !== me && cashAfter[seat] === cashAfter[me]);
  const leading = !reached.includes(me) ? 0 : tied ? 1 : 2;
  // 留牌也能保住现有胜机，不用独占第一换取决胜拼点。
  if (alreadyLeading && (leading === 0 || (tied && g.activePlayer.cash > richest)))
    return undefined;
  const gains = cashAfter.map((cash, seat) => cash - g.players[seat].cash);
  let levels = 0;
  let income = 0;
  for (const { ownerSeat, outcome, level, levelsLost, shieldLoss, defenseLoss } of cities) {
    const damage = shieldLoss + defenseLoss;
    if (damage === 0) continue;
    const property = g.catalog.get(outcome.propertyId);
    if (property === null) throw new Error(`电脑攻城：${outcome.propertyId} 不在目录`);
    const isCapital = g.players[ownerSeat].capitalIndex === outcome.tileIndex;
    const earnings = isCapital ? capitalSupplyAmountOf : cityIncomeOf;
    // 城防按每点即时奖励估值。降级比较一轮收益差，易主按变卖价计算双方得失。
    gains[ownerSeat] -= damage * CITY_IMMEDIATE_REWARD_PER_POINT;
    if (levelsLost > 0)
      gains[ownerSeat] -= earnings(property, level) - earnings(property, level - levelsLost);
    if (outcome.kind === "lost") {
      const price = sellValueOf(property);
      gains[ownerSeat] -= price;
      if (outcome.toSeat !== null) gains[outcome.toSeat] += price;
    }
    const sign = ownerSeat === me ? -1 : 1;
    levels += sign * level;
    income += sign * earnings(property, level);
  }
  const score = gains.reduce((sum, gain, seat) => {
    if (seat === me) return sum + gain;
    return sum - (g.players[seat].cash === richest ? gain : gain / 2);
  }, 0);
  // 到期燃烧无法放弃，即使整批净亏也要比较磨枪能否改善结果。
  if (kind === "attack" && score <= 0 && (leading === 0 || cashAfter[me] <= g.activePlayer.cash))
    return undefined;
  return { leading, score, levels, income };
}

function rankedAttacks(g: GameEngine, attack: CityAttack, cityDamageBonus = g.cityDamageBonus) {
  return attackTargets(g, attack)
    .flatMap((tileIndex) => {
      const value = attackValue(g, estimateAttack(g, attack, tileIndex, cityDamageBonus), "attack");
      return value === undefined ? [] : [{ tileIndex, ...value }];
    })
    .sort((a, b) => compareAttacks(a, b) || a.tileIndex - b.tileIndex);
}

function attackIntent(g: GameEngine, attack: CityAttack) {
  const targets = rankedAttacks(g, attack).map(({ tileIndex }) => tileIndex);
  return { use: targets.length > 0, targets };
}

/** 目标排序按座位打破平局，提交时由引擎按选项集校验目标。 */
export function jinnangIntent(engine: GameEngine, cardId: string): JinnangIntent {
  const def = jinnangCardOf(cardId);
  const me = engine.activePlayer;
  const mySeat = engine.players.indexOf(me);
  const others = engine.players
    .map((t, seat) => ({ t, seat }))
    .filter(({ t, seat }) => seat !== mySeat && !t.isBankrupt);
  const byKeyDesc = (key: (x: { t: Player; seat: number }) => number) =>
    [...others].sort((a, b) => key(b) - key(a)); // 稳定排序:并列保持座位序(序小在前)
  switch (def.effect.kind) {
    case "levyAll": // 横征暴敛:可用即用
    case "skillSwap": // 随机应变：可用即用
    case "extraTurn": // 挟天子以令诸侯:可用即用
    case "marchBonus":
      return { use: true };
    case "cityDamageBonus":
      return { use: planAttack(engine, availablePlays(engine)).sharpen !== undefined };
    case "exploreTreasure":
      return { use: engine.treasureDeck.length > 0 };
    case "skipDraw": {
      const leader = [...engine.players]
        .map((t, seat) => ({ t, seat }))
        .filter(({ t }) => !t.isBankrupt)
        .sort((a, b) => netWorth(b.t) - netWorth(a.t))[0];
      return leader.seat === mySeat || leader.t.skipNextDraw
        ? { use: false }
        : { use: true, targets: [leader.seat] };
    }
    case "stealTreasure": {
      // 窃玉偷香:珍宝最多者(无珍宝者不入选)
      const ranked = byKeyDesc(({ t }) => t.treasures.length).filter(
        ({ t }) => t.treasures.length > 0,
      );
      return { use: ranked.length > 0, targets: ranked.map(({ seat }) => seat) };
    }
    case "fireWall":
    case "cityDamage":
      return attackIntent(engine, def.effect);
    case "fortify":
    case "purify":
    case "cityDefenseRecovery": {
      const targets = ownedJinnangCityTargets(engine, mySeat, def.effect)
        .filter(({ ownerSeat }) => ownerSeat === mySeat)
        .sort((a, b) => b.level - a.level || a.defense - b.defense || a.tileIndex - b.tileIndex)
        .map(({ tileIndex }) => tileIndex);
      return { use: targets.length > 0, targets };
    }
    case "peek":
      // 军情密探仅在手牌至少两张时使用，目标取现金最高者。
      return {
        use: me.jinnangHand.length >= 2,
        targets: byKeyDesc(({ t }) => t.cash).map(({ seat }) => seat),
      };
    case "dismantle": {
      const turnOrder = (seat: number) =>
        (seat - mySeat + engine.players.length) % engine.players.length;
      const targets = others
        .filter(({ seat }) => jinnangTargetOk(engine, mySeat, seat, def.effect).ok)
        .sort(
          (a, b) =>
            netWorth(b.t) - netWorth(a.t) ||
            b.t.jinnangHandCount - a.t.jinnangHandCount ||
            turnOrder(a.seat) - turnOrder(b.seat),
        )
        .map(({ seat }) => seat);
      return { use: targets.length > 0, targets };
    }
    case "counter":
    case "ambush":
    case "pindianBonus":
      // 反应锦囊不经出牌阶段(#281「唯反应」):策略表永不评估,走到这里=调用方数据 bug
      throw new Error(`反应锦囊【${cardId}】不经出牌阶段(jinnangIntent 不应评估反应锦囊)`);
  }
}

/** 反应窗用牌决策只携带所选锦囊及其牌位。 */
type ReactionDecision = Omit<ReactionAnswer, "seat">;

/** 识破诡计本身的估值，也用于估算少摸一张牌的损失。 */
const EST_COUNTER_CARD_VALUE = 100;
// 评估是否识破对手的额外回合。
const EST_SKIP_TURN_LOSS = 200;
// 识破时沿用城价两成估算降一级的损失，变卖价不随等级变化。
const EST_CITY_DOWNGRADE_RATE = 0.2;

/** 护己取己城总损失，救己计扣去会误伤的己城。单城攻击按实际可扣防和是否破防估值。 */
function cityAttackCounterValue(
  engine: GameEngine,
  tiles: readonly number[],
  player: Player,
  restoring: boolean,
  effect: Extract<JinnangEffect, { kind: "fireWall" | "cityDamage" }>,
): number {
  let total = 0;
  const { base, wind } = cityAttackDamage(effect, engine.trend);
  const protectedSeats = new Set<number>();
  for (const tileIndex of tiles) {
    const propertyId = engine.board.at(tileIndex).propertyId;
    const owner = engine.findOwner(propertyId);
    if (owner === null) throw new Error(`bot 估损:受击城 ${propertyId} 无主`);
    if (owner !== player && !restoring) continue;
    const holding = owner.properties.find((holding) => holding.propertyId === propertyId);
    if (holding === undefined) throw new Error(`bot 估损:城 ${propertyId} 不在 ${owner.id} 名下`);
    const city = engine.catalog.get(propertyId);
    if (city === null) throw new Error(`bot 估损:城 ${propertyId} 不在 catalog`);
    const seat = engine.players.indexOf(owner);
    const loss = estimateCityDamageLoss(
      { ...holding, seat },
      base + wind,
      engine,
      protectedSeats.has(seat),
    );
    if (loss.protected) protectedSeats.add(seat);
    const { defenseLoss, levelsLost, remainingDefense } = loss;
    const breachValue =
      remainingDefense === 0 && tileIndex !== owner.capitalIndex
        ? sellValueOf(city)
        : levelsLost * Math.round(city.purchasePrice * EST_CITY_DOWNGRADE_RATE);
    const value = breachValue + defenseLoss * CITY_IMMEDIATE_REWARD_PER_POINT;
    total += restoring && owner === player ? -value : value;
  }
  return total;
}

/** 按各锦囊效果估算一席损失，沿用 bot 的牌值底价。 */
function counterLossEstimate(engine: GameEngine, seat: number, cardId: string): number {
  const def = jinnangCardOf(cardId);
  const me = engine.players[seat];
  switch (def.effect.kind) {
    case "levyAll":
      return Math.min(def.effect.amount, me.cash);
    case "skipDraw":
      return me.skipNextDraw ? 0 : EST_COUNTER_CARD_VALUE;
    case "extraTurn":
      return EST_SKIP_TURN_LOSS;
    case "stealTreasure":
      return me.treasures.length > 0
        ? Math.min(...me.treasures.map((t) => guidePriceOf(t.level)))
        : 0;
    case "dismantle":
    case "peek":
    case "skillSwap":
    case "marchBonus":
    case "cityDamageBonus":
    case "pindianBonus":
    case "exploreTreasure":
      return 0;
    case "fireWall":
    case "cityDamage":
    case "cityDefenseRecovery":
    case "fortify":
    case "purify":
    case "counter":
    case "ambush":
      throw new Error(`锦囊【${cardId}】的公告缺少可估值的座位范围`);
  }
}

/** 按根计公告估算取消整张或恢复整张的价值。 */
function counterValue(engine: GameEngine, view: JinnangReactionView, seat: number): number {
  const { counter, targets } = view;
  if (counter?.negatesRoot && counter.rootUserSeat !== seat) return 0;
  const restoring = counter?.negatesRoot === true;
  const cardId = counter === undefined ? view.cardId : counter.rootCardId;
  const effect = jinnangCardOf(cardId).effect;
  if (targets.kind === "city") {
    if (
      effect.kind === "fortify" ||
      effect.kind === "cityDefenseRecovery" ||
      effect.kind === "purify"
    )
      return 0;
    if (effect.kind === "fireWall" || effect.kind === "cityDamage")
      return cityAttackCounterValue(engine, targets.ids, engine.players[seat], restoring, effect);
    throw new Error(`锦囊【${cardId}】的城池效果缺少识破估值`);
  }
  if (!restoring) return targets.ids.includes(seat) ? counterLossEstimate(engine, seat, cardId) : 0;
  if (effect.kind === "levyAll")
    return targets.ids.reduce(
      (sum, target) => sum + counterLossEstimate(engine, target, cardId),
      0,
    );
  const estimateSeat = targets.ids.length === 1 ? targets.ids[0] : seat;
  return counterLossEstimate(engine, estimateSeat, cardId);
}

/** 电脑即席应答与托管代答共用的纯决策，不掷骰也不改变状态。
 *  - 识破诡计:bot 只护己利——公告伤我利才考虑,净值贪心(估损 > 牌值底价才出):
 *    根窗拆对自身不利的锦囊，链环可恢复己计或再次取消会伤及自身的对手锦囊。
 *  - 半路杀出:确定性启发——行人现金全场第一(严格大于其余存活者)才拦,否则不拦。 */
export function botReactionDecision(engine: GameEngine, seat: number): ReactionDecision {
  const pr = engine.pendingReaction;
  if (pr == null) throw new Error(`botReactionDecision:座位 ${seat} 无挂起响应窗(驱动器 bug)`); // 零兜底
  const me = engine.players[seat];
  const handIndex = me.jinnangHand.findIndex((id) => matchesReactionWindow(id, pr.view.kind));
  if (handIndex < 0) return { use: false };
  const play = { use: true, cardId: me.jinnangHand[handIndex], handIndex };
  if (pr.view.kind === "march") {
    const mover = engine.players[pr.view.userSeat];
    const richest = engine.players.every((p) => p === mover || p.isBankrupt || mover.cash > p.cash);
    return richest ? { ...play, targetTileIndex: pr.view.tileIndex } : { use: false };
  }
  if (pr.view.kind === "pindian") {
    const { preview } = pr.view;
    const side = preview.rolls.find((side) => side.seat === seat);
    if (side === undefined) throw new Error(`座位 ${seat} 未参与本次拼点`);
    const bonus = pindianBonusOf(play.cardId);
    if (preview.kind === "treasure") {
      const level = preview.treasure.level;
      return side.roll < level && side.roll + bonus >= level ? play : { use: false };
    }
    const highestOther = Math.max(
      ...preview.rolls.filter((side) => side.seat !== seat).map((side) => side.roll),
    );
    return Math.abs(highestOther - side.roll) <= bonus ? play : { use: false };
  }
  // 识破诡计:只护己利(#571)
  return counterValue(engine, pr.view, seat) > EST_COUNTER_CARD_VALUE ? play : { use: false };
}

type SkillIntent =
  | { use: boolean; targets: number[] }
  | { use: boolean; cards: SkillHandCard[]; targets?: never };

/** 按可出的实际牌位逐张累加。制衡选牌时也按出牌条件核对原牌。 */
function sharpenBonuses(engine: GameEngine) {
  const bonuses: number[] = [];
  let extra = 0;
  for (const [index, id] of engine.activePlayer.jinnangHand.entries()) {
    const { effect } = jinnangCardOf(id);
    if (effect.kind !== "cityDamageBonus" || !jinnangPlayChoice(engine, index)!.available) continue;
    extra += effect.amount;
    bonuses.push(extra);
  }
  return bonuses;
}

/** 火攻与攻城锦囊共用公开估算。制衡按本席原牌位逐张指定。 */
export function activeSkillIntent(engine: GameEngine, skillId: string): SkillIntent {
  const skill = activeSkillOf(engine.activePlayer, skillId);
  if (!skill) throw new Error(`未知主动技:${skillId}(决策者未持有此技)`); // 同 jinnangCardOf 口径:查不到就炸
  if (skill.target === "hand") {
    const hand = engine.activePlayer.jinnangHand;
    const bonuses = sharpenBonuses(engine);
    const cards = hand.flatMap((cardId, handIndex) => {
      const def = jinnangCardOf(cardId);
      if (isReactionCard(def) || def.effect.kind === "cityDamageBonus") return [];
      // 进入制衡后，选项集只说明能否换出。仍按原牌的出牌条件和用途判断。
      if (jinnangPlayChoice(engine, handIndex)!.available) {
        if (jinnangIntent(engine, cardId).use) return [];
        const { effect } = def;
        if (
          isAttack(effect) &&
          bonuses.some(
            (extra) => rankedAttacks(engine, effect, engine.cityDamageBonus + extra).length > 0,
          )
        )
          return [];
      }
      return [{ cardId, handIndex }];
    });
    return { use: cards.length > 0, cards };
  }
  return attackIntent(engine, skill);
}

/** 从引擎发布的候选里按策略偏好凑齐一组目标。 */
function commitJinnangTargets(
  engine: GameEngine,
  play: NonNullable<GameEngine["pendingJinnang"]>,
): void {
  const cardId = playedCardId(play);
  const selection = JINNANG_TARGET_SELECTIONS[jinnangCardOf(cardId).targetDomain];
  if (selection === null) throw new Error(`锦囊【${cardId}】没有目标段`);
  const prefs = jinnangIntent(engine, cardId).targets ?? [];
  const options = engine.choicesFor();
  const targets = prefs
    .filter((id) =>
      options.some(
        (o) =>
          o.available && (selection.domain === "city" ? o.targetTileIndex : o.targetSeat) === id,
      ),
    )
    .slice(0, selection.max);
  if (targets.length < selection.min) {
    engine.resolveJinnang({ type: "useJinnang", ...play, cancel: true });
    return;
  }
  engine.resolveJinnang({ type: "useJinnang", ...play, targets });
}

/** 在当前事件批里提交整组选牌或一座目标城。 */
function commitSkillTargets(engine: GameEngine, skillId: string, tried: Set<string>): void {
  const intent = activeSkillIntent(engine, skillId);
  if ("cards" in intent) {
    if (intent.use) {
      engine.resolveSkill({ type: "useSkill", skillId, cards: intent.cards });
      // 换牌后，先前作罢的同名牌也可能有了新搭配。技能是否冷却由选项集判定。
      tried.clear();
      return;
    }
  } else {
    const options = engine.choicesFor();
    for (const tile of intent.targets) {
      if (options.some((option) => option.available && option.targetTileIndex === tile)) {
        engine.resolveSkill(skillId, [tile]);
        return;
      }
    }
  }
  engine.resolveSkill(skillId, undefined, true); // 作罢
  tried.add(skillOptionId(skillId));
}

interface Play {
  option: ChoiceOption;
  effect: JinnangEffect | ActiveSkillDef;
}

/** 只看当前可用的原牌和主动技。同名牌只算一次，下一张等本次结算后再看。 */
function availablePlays(engine: GameEngine, tried?: ReadonlySet<string>) {
  const seen = new Set(tried);
  const plays: Play[] = [];
  for (const option of engine.choicesFor()) {
    if (!option.available || seen.has(option.id)) continue;
    if (option.cardTags === undefined && !isSkillOption(option)) continue;
    seen.add(option.id);
    const effect = isSkillOption(option)
      ? activeSkillById(option.skillId)
      : jinnangCardOf(option.id).effect;
    plays.push({ option, effect });
  }
  return plays;
}

function isAttack(effect: Play["effect"]): effect is CityAttack {
  return effect.kind === "fireBlast" || effect.kind === "cityDamage" || effect.kind === "fireWall";
}

/** 逐档比较叠加磨枪后的最佳攻法。找到有利组合只出第一张，结算后按实际局面重评。 */
function planAttack(engine: GameEngine, plays: Play[]) {
  function bestAttack(bonus: number) {
    let best: { option: ChoiceOption; value: AttackValue } | undefined;
    for (const { option, effect } of plays) {
      if (!isAttack(effect)) continue;
      const [value] = rankedAttacks(engine, effect, bonus);
      if (value !== undefined && (best === undefined || compareAttacks(value, best.value) < 0))
        best = { option, value };
    }
    return best;
  }
  const bonus = engine.cityDamageBonus;
  const best = bestAttack(bonus);
  const sharpen = plays.find(({ effect }) => effect.kind === "cityDamageBonus");
  if (!sharpen) return { attack: best?.option };
  const bonuses = sharpenBonuses(engine);
  for (const extra of bonuses) {
    const boosted = bestAttack(bonus + extra);
    if (
      boosted !== undefined &&
      (best === undefined || compareAttacks(boosted.value, best.value) < 0)
    )
      return { sharpen: sharpen.option, attack: boosted.option };
  }
  // 可等下一击结算后再看燃烧。破城会清火，施火也会改写来源。
  if (best !== undefined) return { attack: best.option };
  for (const extra of bonuses) {
    const due = estimateDueBurning(engine, extra);
    if (due === null) break;
    const value = attackValue(engine, due.boosted, "burning");
    if (value === undefined) continue;
    const plain = attackValue(engine, due.current, "burning");
    if (plain === undefined || compareAttacks(value, plain) < 0)
      return { sharpen: sharpen.option, attack: undefined };
  }
  return { attack: undefined };
}

function nextPlay(engine: GameEngine, tried: ReadonlySet<string>) {
  const plays = availablePlays(engine, tried);
  for (const { option, effect } of plays) {
    if (effect.kind === "exchange" && activeSkillIntent(engine, effect.id).use) return option;
  }
  const { attack, sharpen } = planAttack(engine, plays);
  for (const { option, effect } of plays) {
    if (effect.kind === "cityDamageBonus" || effect.kind === "exchange") continue;
    if (isAttack(effect)) {
      if (attack !== undefined) return sharpen === undefined ? attack : sharpen;
      continue;
    }
    if (jinnangIntent(engine, option.id).use) return option;
  }
  return sharpen;
}

/** 每次实际出牌后按最新城况重选。 */
function driveJinnang(engine: GameEngine): void {
  const tried = new Set<string>();
  if (engine.pendingJinnang) {
    // 中途接管:上一调用停在锦囊目标段,先续推完这一张
    const cardId = engine.pendingJinnang.cardId;
    const count = engine.activePlayer.jinnangHandCount;
    commitJinnangTargets(engine, engine.pendingJinnang);
    if (engine.activePlayer.jinnangHandCount === count) tried.add(cardId);
  }
  if (engine.pendingSkill) {
    // 中途托管时按已选技能继续选城或选牌。
    const { skillId } = engine.pendingSkill;
    commitSkillTargets(engine, skillId, tried);
  }
  let guard = 0;
  while (engine.turnPhase === "AwaitingJinnang" && guard++ < 12) {
    const me = engine.activePlayer;
    const chosen = nextPlay(engine, tried);
    if (!chosen) {
      engine.resolveJinnang(null);
      break;
    }
    if (isSkillOption(chosen)) {
      engine.resolveSkill(chosen.skillId);
      if (engine.pendingSkill) commitSkillTargets(engine, chosen.skillId, tried);
    } else {
      const count = me.jinnangHandCount;
      engine.resolveJinnang(chosen.id);
      if (engine.pendingJinnang) commitJinnangTargets(engine, engine.pendingJinnang);
      if (me.jinnangHandCount === count) tried.add(chosen.id);
    }
  }
}

/** 同时选技时先服务仍待答的 bot，随后 CLI 或整局回放可交给真人回调。 */
export function botDecisionSeatOf(engine: GameEngine): number {
  if (engine.turnPhase !== "AwaitingRoundSkillDraft") return decisionSeatOf(engine);
  const pending = pendingRoundSkillSeats(engine);
  return pending.find((seat) => engine.players[seat].isBot) ?? pending[0];
}

/** 房间和整局脚本通过同一入口推进电脑席或托管席的一步决策。 */
export function botAct(engine: GameEngine): void {
  beginGameEventBatch(engine); // 事件流(#375):bot 步=一次转移,入口开新批(与 submitCommand 同批界纪律)

  switch (engine.turnPhase) {
    case "AwaitingContestPrize":
      // 与轮首选技同样按候选顺序代答，发放仍由获奖席的公开命令完成。
      engine.submitCommand({ type: "chooseContestPrize", index: 0 });
      break;
    case "AwaitingRoundSkillDraft": {
      const { seat, skillId } = botRoundSkillCommand(engine, botDecisionSeatOf(engine));
      engine.chooseRoundSkill(seat, skillId);
      break;
    }
    case "Roll":
      engine.rollAndMove();
      break;

    case "AwaitingDecision": {
      // ADR-0013:先经 choicesFor 选项集注册表过滤可用项(与引擎自动执行同一口径,防第三套
      // 判断漂移),再按启发式选择。引擎已保证进入该相位时 ≥2 真实选项,此处过滤是收敛口径。
      const avail = engine.choicesFor().filter((o) => o.available);
      if (avail.some((o) => o.id === "buy") && shouldBuyProperty(engine)) {
        engine.buyProperty();
      } else if (avail.some((o) => o.id === "upgrade")) {
        // 城防升级免费，有可用选项就升级。
        engine.upgradeProperty();
      } else {
        engine.endDecision();
      }
      break;
    }

    case "AwaitingJinnang": {
      driveJinnang(engine);
      break;
    }

    case "AwaitingSkillSwap": {
      const pending = engine.pendingSkillSwap!;
      engine.resolveSkillSwap({
        action: "replace",
        oldSkillId: engine.activePlayer.heldSkills[0].skillId,
        newSkillId: pending.candidates[0],
      });
      break;
    }
    case "AwaitingTreasureOwner":
      engine.resolveTreasureOwner(botTreasureSale(engine));
      break;

    case "AwaitingBankruptcySettle": {
      // 先拟完整计划(低珍宝→非都城城池);不足时直接认破产,不会先部分变卖。
      const debt = engine.pendingDebt!;
      const options = bankruptcySaleOptions(engine).sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "treasure" ? -1 : 1;
        return a.kind === "treasure" ? a.level - b.level : 0;
      });
      const assets: BankruptcyAsset[] = [];
      let proceeds = engine.activePlayer.cash;
      for (const { kind, id, price } of options) {
        if (proceeds >= debt.amount) break;
        assets.push({ kind, id });
        proceeds += price;
      }
      if (proceeds >= debt.amount) engine.confirmBankruptcySettle(assets);
      else engine.declareBankruptcy();
      break;
    }

    default:
      break;
  }
}
