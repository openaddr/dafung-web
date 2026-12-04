// AI 诸侯:回合 EV 决策(抽签/买/升级/锦囊),单档(#613 难度系统退役)。
// 选都决策在 GameEngine.aiChooseCapital。经过都城必停由引擎 rollAndMove 直接结算,无 bot 抉择点。
import type { GameEngine, TurnPhase } from "./authority";
import { CITY_IMMEDIATE_REWARD_PER_POINT } from "./city-damage";
import { cityDefenseLoss } from "./defense";
import type { Player } from "./model";
import { REACTION_EXPECT, type JinnangReactionView, type ReactionAnswer } from "./reaction-window";
import { JINNANG_TARGET_SELECTIONS, jinnangCardOf, type JinnangEffect } from "./jinnang";
import {
  activeSkillOf,
  fireWallCenterTargets,
  fireWallSplashCities,
  heroSkillCityTargets,
  isSkillOption,
  jinnangTargetOk,
  ownedJinnangCityTargets,
  skillOptionId,
} from "./choices";
import { netWorth } from "./networth";
import { guidePriceOf, isSkillBook } from "./treasures";
import { skillBookLearners } from "./roster";
import { beginGameEventBatch } from "./game-events";
import { EXHAUSTION_REST_TURNS, INITIAL_CITY_LEVEL } from "./constants";
import type { BankruptcyAsset } from "./bankruptcy";
import { sellValueOf } from "./economy";

/** bot 可驱动的回合相位正典(bot-driver/cli/whole-game 等消费方 import 此常量,禁再各自抄副本)。
 *  契约:除 AwaitingReaction 外各相位 botAct switch 直驱;AwaitingReaction 特判——bot
 *  座位由引擎开窗同调用即席代答(ADR-0017「bot 持牌即时代答」,全 bot 被询问时相位不外显),
 *  驱动器只停等人类待应答座位,不得对其调 botAct。 */
export const BOT_ATTENDED_PHASES: ReadonlySet<TurnPhase> = new Set([
  "Roll",
  "AwaitingDecision",
  "AwaitingHeroPick",
  "AwaitingJinnang",
  "AwaitingTreasureOwner",
  "AwaitingBankruptcySettle",
  "AwaitingReaction", // 见头注:开窗即席代答,驱动器停等人类,不走 botAct
  "AwaitingSkillChoice", // 「你可」时机内待决，驱动器调用 botAct 按策略应答
]);

// ────────────────────────── 锦囊策略(#148,T6,docs/explanation/锦囊设计.md §8)──────────────────────────

/** 单张锦囊的策略意图，包括是否使用及目标的偏好顺序。 */
interface JinnangIntent {
  use: boolean;
  /** one/two-others 域的偏好目标座位、one-city 域的偏好城格 tileIndex
   *  (优先序:排位在前者优先;连环计取优先的两位)。
   *  仅是策略偏好——真正可发性仍以目标段 choicesFor 的 available 为准(ADR-0013 同口径)。 */
  targets?: number[];
}

/** 锦囊策略表(#148):横征暴敛=可用即用;连环计=现金最高的两人相咬、次富者现金 ≥
 *  败者赔款(对表 loserPaysUser)才值得(可用目标 <2 → 不用);窃玉=珍宝最多者;火烧=城最多者;缓兵=仅对当前身价
 *  领先者(netWorth=现金,单口径;自己是领先者则无的放矢);密探=自己手牌 ≥2 才用;
 *  求贤=可用即用。并列一律取座位序小者(输入保持座位序 + 稳定排序,禁
 *  Math.random,重放安全)。
 *  目标候选的可达性预筛(非己/存活/有珍宝/有城)是 choices.ts jinnangTargetOk 的
 *  公开信息镜像,只用于「用不用 + 偏好序」;提交时引擎按目标段选项集复验。
 *  (#281:免战金牌退役,原「现金低于中位数开盾」分支随之删除;反应锦囊不经出牌阶段。) */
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
    case "grantHero": // 求贤令:可用即用
    case "extraTurn": // 挟天子以令诸侯:可用即用
    case "marchBonus":
    case "staminaRecovery":
    case "cityDamageBonus":
      return { use: true };
    case "skipTurn": {
      // 缓兵之计:仅当目标当前身价领先;自己领先则无人值得拖
      const leader = [...engine.players]
        .map((t, seat) => ({ t, seat }))
        .sort((a, b) => netWorth(b.t) - netWorth(a.t))[0];
      return leader.seat === mySeat ? { use: false } : { use: true, targets: [leader.seat] };
    }
    case "stealTreasure": {
      // 窃玉偷香:珍宝最多者(无珍宝者不入选)
      const ranked = byKeyDesc(({ t }) => t.treasures.length).filter(
        ({ t }) => t.treasures.length > 0,
      );
      return { use: ranked.length > 0, targets: ranked.map(({ seat }) => seat) };
    }
    case "staminaDamage": {
      const targets = byKeyDesc(({ t }) => -t.stamina)
        .filter(({ seat }) => jinnangTargetOk(engine, mySeat, seat, def.effect).ok)
        .map(({ seat }) => seat);
      return { use: targets.length > 0, targets };
    }
    case "fireWall": {
      // 火烧连营(#1389 溅射化,统一原则与人类同规则):择溅射收益最大的中心——
      // 有效命中(他人之城且可受损:有主、非打空都城免疫)数最多 → 受击城等级和最高
      // → 中心 tileIndex 小(确定性,全序键无并列歧义);无主城允许当锚(自身免伤,
      // 看的是它溅到的邻居)。无有效命中(溅射全为无主/免疫/己城)则不出。
      // targets=偏好序的中心城 tileIndex(城指向域提交通道,与火攻技同款)。
      const scored = fireWallCenterTargets(engine)
        .map((c) => {
          const hits = fireWallSplashCities(engine, c.tileIndex).filter(
            (b): b is typeof b & { ownerSeat: number; level: number } =>
              b.ownerSeat != null && b.ownerSeat !== mySeat && !b.immune && b.level != null,
          );
          return {
            tileIndex: c.tileIndex,
            hits: hits.length,
            levelSum: hits.reduce((s, b) => s + b.level, 0),
          };
        })
        .sort((a, b) => b.hits - a.hits || b.levelSum - a.levelSum || a.tileIndex - b.tileIndex);
      return {
        use: scored[0]!.hits > 0,
        targets: scored.filter((s) => s.hits > 0).map((s) => s.tileIndex),
      };
    }
    case "cityDamage": {
      const { damage } = def.effect;
      const targets = ownedJinnangCityTargets(engine, mySeat, def.effect)
        .map((city) => ({
          ...city,
          breach: Number(cityDefenseLoss(city, damage, engine.cityDamageBonus) === city.defense),
        }))
        .sort((a, b) => b.breach - a.breach || b.level - a.level || a.tileIndex - b.tileIndex)
        .map(({ tileIndex }) => tileIndex);
      return { use: targets.length > 0, targets };
    }
    case "fortify":
    case "purify":
    case "cityDefenseRecovery": {
      const fortifying = def.effect.kind === "fortify";
      const targets = ownedJinnangCityTargets(engine, mySeat, def.effect)
        .filter(({ ownerSeat, defense }) => ownerSeat === mySeat && (!fortifying || defense > 0))
        .sort((a, b) => b.level - a.level || a.defense - b.defense || a.tileIndex - b.tileIndex)
        .map(({ tileIndex }) => tileIndex);
      return { use: targets.length > 0, targets };
    }
    case "peek":
      // 军情密探:自己手牌 ≥2 才用(bot 拿信息无用,基本留给玩家——§8);目标取现金最高者
      return {
        use: me.jinnangHand.length >= 2,
        targets: byKeyDesc(({ t }) => t.cash).map(({ seat }) => seat),
      };
    case "duel": {
      // 连环计:现金最高的两人相咬;次富者现金低于败者赔款(门槛对表 jinnang.ts
      // loserPaysUser,#299 不再写死 400)或可用目标 <2 → 不用
      const { loserPaysUser } = def.effect; // case 已收窄为 duel 变体
      const ranked = byKeyDesc(({ t }) => t.cash);
      return {
        use: ranked.length >= 2 && ranked[1].t.cash >= loserPaysUser,
        targets: ranked.slice(0, 2).map(({ seat }) => seat),
      };
    }
    case "counter":
    case "ambush":
      // 反应锦囊不经出牌阶段(#281「唯反应」):策略表永不评估,走到这里=调用方数据 bug
      throw new Error(`反应锦囊【${cardId}】不经出牌阶段(jinnangIntent 不应评估反应锦囊)`);
  }
}

/** 反应窗用牌决策只携带所选锦囊及其牌位。 */
type ReactionDecision = Omit<ReactionAnswer, "seat">;

/** 识破估损常数与推导(#281 bot 口径,#299 对表去写死):只影响 bot 出牌倾向,不影响引擎语义。
 *  counterCardValue=一张防御牌留到手的价值底价(估损不抵底价就不拆;无真实数值表可读,
 *  取轻度失银事件 ±100~200 两行情区间的下沿作保守底价);
 *  skipTurn=被跳一回合的机会成本粗估(无真实数值表可读,按都城补给单跳 200~400 两档的
 *  下沿取 200——白扔一次补给级收入);
 *  duel=被卷入连环计拼点的期望损失,对表推导见 counterLossEstimate 的 duel 分支
 *  (等概率胜:国库 +winnerBankGain / 负:向使用者赔 loserPaysUser)。 */
const EST_COUNTER_CARD_VALUE = 100;
const EST_SKIP_TURN_LOSS = 200;
/** 每点非致耗竭伤害的识破估值。 */
const EST_STAMINA_DAMAGE_PER_POINT = 5;

/** 护己取己城总损失，救己计扣去会误伤的己城。单城攻击按实际可扣防和是否破防估值。 */
function cityAttackCounterValue(
  engine: GameEngine,
  tiles: readonly number[],
  player: Player,
  restoring: boolean,
  effect: Extract<JinnangEffect, { kind: "fireWall" | "cityDamage" }>,
): number {
  let total = 0;
  for (const tileIndex of tiles) {
    const propertyId = engine.board.at(tileIndex).propertyId;
    const owner = engine.findOwner(propertyId);
    if (owner === null) throw new Error(`bot 估损:受击城 ${propertyId} 无主`);
    if (owner !== player && !restoring) continue;
    const holding = owner.properties.find((holding) => holding.propertyId === propertyId);
    if (holding === undefined) throw new Error(`bot 估损:城 ${propertyId} 不在 ${owner.id} 名下`);
    const city = engine.catalog.get(propertyId);
    if (city === null) throw new Error(`bot 估损:城 ${propertyId} 不在 catalog`);
    const { level, defense } = holding;
    const directDamage =
      effect.kind === "cityDamage"
        ? cityDefenseLoss(holding, effect.damage, engine.cityDamageBonus)
        : null;
    const breachValue =
      directDamage !== null && directDamage < defense
        ? 0
        : level > INITIAL_CITY_LEVEL
          ? sellValueOf(city, level) - sellValueOf(city, level - 1)
          : tileIndex === owner.capitalIndex
            ? 0
            : sellValueOf(city, level);
    const value =
      directDamage === null
        ? breachValue
        : breachValue + directDamage * CITY_IMMEDIATE_REWARD_PER_POINT;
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
    case "skipTurn":
    case "extraTurn":
      return EST_SKIP_TURN_LOSS;
    case "staminaDamage":
      return def.effect.damage >= me.stamina
        ? EXHAUSTION_REST_TURNS * EST_SKIP_TURN_LOSS
        : def.effect.damage * EST_STAMINA_DAMAGE_PER_POINT;
    case "duel": {
      // 期望损失对表推导(#299):等概率胜(国库 +winnerBankGain)/负(赔 loserPaysUser)
      // → 期望净收益 (winnerBankGain − loserPaysUser)/2,损失取其相反数;
      // 连环计 300/400 下 = 50(旧写死常数的来历),改表自动跟随
      const { winnerBankGain, loserPaysUser } = def.effect;
      return (loserPaysUser - winnerBankGain) / 2;
    }
    case "stealTreasure":
      return me.treasures.length > 0
        ? Math.min(...me.treasures.map((t) => guidePriceOf(t.level)))
        : 0;
    case "peek":
    case "grantHero":
    case "marchBonus":
    case "staminaRecovery":
    case "cityDamageBonus":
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

/** 反应窗决策(#281,#571 泛化):纯函数,不掷骰不改状态,确定性(引擎即席代答、驱动器
 *  代发与重放同一路径)。托管/接管代驾与 bot 座位同走本决策(#580 行为单源,无任何
 *  代驾特殊分支)。
 *  - 识破诡计:bot 只护己利——公告伤我利才考虑,净值贪心(估损 > 牌值底价才出):
 *    根窗拆对自身不利的锦囊，链环可恢复己计或再次取消会伤及自身的对手锦囊。
 *  - 半路杀出:确定性启发——行人现金全场第一(严格大于其余存活者)才拦,否则不拦。 */
export function botReactionDecision(engine: GameEngine, seat: number): ReactionDecision {
  const pr = engine.pendingReaction;
  if (pr == null) throw new Error(`botReactionDecision:座位 ${seat} 无挂起反应窗(驱动器 bug)`); // 零兜底
  const me = engine.players[seat];
  const handIndex = me.jinnangHand.findIndex(
    (id) => jinnangCardOf(id).effect.kind === REACTION_EXPECT[pr.view.kind],
  );
  if (handIndex < 0) return { use: false };
  const play = { use: true, cardId: me.jinnangHand[handIndex], handIndex };
  if (pr.view.kind === "march") {
    const mover = engine.players[pr.view.userSeat];
    const richest = engine.players.every((p) => p === mover || p.isBankrupt || mover.cash > p.cash);
    return richest ? play : { use: false };
  }
  // 识破诡计:只护己利(#571)
  return counterValue(engine, pr.view, seat) > EST_COUNTER_CARD_VALUE ? play : { use: false };
}

/** 「你可」待决决策(#1377,与 botReactionDecision 同形制:纯函数、不掷骰、确定性,
 *  托管/接管代驾与 bot 座位同走本决策):行殇恒发动(零成本,目标=载荷既定被跳者);
 *  放逐攒满即发动,目标=身价领跑者(netWorth 单口径,与缓兵之计同一排序公式,
 *  并列取座位序小者;目标域合法子集=存活非己,领跑者出局/自己领跑时取排序首位
 *  合法目标)。无合法目标(全场皆己/出局)才放弃(标记保留,再攒再问)。 */
export function botSkillChoiceDecision(
  engine: GameEngine,
  seat: number,
): { use: boolean; targetSeat?: number } {
  const pending = engine.pendingSkillChoices[0];
  if (pending == null || pending.ownerSeat !== seat)
    throw new Error(`botSkillChoiceDecision:座位 ${seat} 无待决选择(驱动器 bug)`); // 零兜底
  if (pending.skillId === "xingshang") return { use: true, targetSeat: pending.targetSeat };
  const ranked = engine.players
    .map((t, s) => ({ t, s }))
    .filter(({ t, s }) => s !== seat && !t.isBankrupt)
    .sort((a, b) => netWorth(b.t) - netWorth(a.t)); // 稳定排序:并列保持座位序(序小在前)
  if (ranked.length === 0) return { use: false };
  return { use: true, targetSeat: ranked[0]!.s };
}

/** 主动技意图(#188 档 3;#817 实例定位对):策略表对单个技能实例的「用/不用 + 偏好目标
 *  序」。净值贪心、确定性(不掷骰);exported 供单测。可发性仍以技能目标段 choicesFor 的
 *  available 为准(ADR-0013 同口径)。意图按技评估(同技实例策略相同),实例定位对只为
 *  查技表与发动落点。
 *  火攻(#1388 T2 定向化,统一原则与人类同参数):合法城清单单源引擎
 *  (choices.heroSkillCityTargets,bot 不复制谓词),择优=等级最高→购价(purchasePrice)
 *  最高→再平手 tileIndex 小(确定性,不按玩家身份分档);无合法城不出技(与选项集
 *  「射程内无可烧之城」同口)。targets=偏好序的目标城 tileIndex(城目标域提交通道)。
 *  赈济=自身体力 <70 且付得起时自疗;擂鼓=可用即用(免费步数 +2,过都城补给更频繁)。 */
export function heroSkillIntent(
  engine: GameEngine,
  heroId: string,
  skillId: string,
): JinnangIntent {
  const me = engine.activePlayer;
  const mySeat = engine.players.indexOf(me);
  const skill = activeSkillOf(engine.players[mySeat], heroId, skillId);
  if (!skill) throw new Error(`未知主动技:${heroId}·${skillId}(决策者麾下无此实例,数据 bug)`); // 同 jinnangCardOf 口径:查不到就炸
  switch (skill.kind) {
    case "fireBlast": {
      // 合法城里择优:等级最高→购价最高→tileIndex 小(稳定排序:全序键,无并列歧义)
      const ranked = heroSkillCityTargets(engine, mySeat, skill)
        .map((c) => {
          const def = engine.catalog.get(c.propertyId);
          if (def == null)
            throw new Error(`bot 火攻择优:城 ${c.propertyId} 不在 catalog(数据 bug)`); // 零兜底
          return { tileIndex: c.tileIndex, level: c.level, price: def.purchasePrice };
        })
        .sort((a, b) => b.level - a.level || b.price - a.price || a.tileIndex - b.tileIndex);
      return { use: ranked.length > 0, targets: ranked.map(({ tileIndex }) => tileIndex) };
    }
    case "relief": {
      const cost = skill.params?.cost ?? 0;
      return { use: me.stamina < 70 && me.cash >= cost, targets: [mySeat] };
    }
    case "warDrum":
      return { use: true };
  }
}

/** 从引擎发布的候选里按策略偏好凑齐一组目标。 */
function commitJinnangTargets(engine: GameEngine, cardId: string): void {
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
    engine.resolveJinnang(cardId, undefined, true);
    return;
  }
  engine.resolveJinnang(cardId, targets);
}

/** 技能目标段提交(#188 档 3;#817 实例定位对;#1388 T2 目标域分派):按意图偏好序逐个
 *  对着引擎技能目标段选项集找可用者(席位域匹配 targetSeat、城目标域匹配
 *  targetTileIndex),偏好在前者优先成交;偏好全不可发 → 作罢(不记冷却)返回 false。
 *  (遍历序=偏好序而非选项序:选项集是座位/候选陈列序,谁先谁后与策略排序无关。) */
function commitHeroSkillTargets(engine: GameEngine, heroId: string, skillId: string): boolean {
  const prefs = heroSkillIntent(engine, heroId, skillId).targets ?? [];
  const options = engine.choicesFor();
  for (const w of prefs) {
    const opt = options.find(
      (o) =>
        o.available && (o.targetTileIndex != null ? o.targetTileIndex === w : o.targetSeat === w),
    );
    if (opt != null) {
      const target = opt.targetTileIndex ?? opt.targetSeat!;
      engine.resolveHeroSkill(heroId, skillId, [target]);
      return true;
    }
  }
  engine.resolveHeroSkill(heroId, skillId, undefined, true); // 作罢
  return false;
}

/** 出牌阶段决策(#148 锦囊 → #188 档 3 扩义 → #1146 再扩):每拍先扫珍宝位——可用技能书
 *  即用(#1146 贪心:可用即用零权衡;多名同池按槽位序取首=skillBookLearners 单源序,
 *  零新随机;书尽/不可学才让位),再按窗口顺序逐项过锦囊/主动技策略表,取第一张
 *  「值得用」的;锦囊指向域提交后入目标段按偏好序选人,偏好全不可发作罢换下一张;技能
 *  目标段同构(#817 意图/发动都携实例定位对)。有其他可用项时继续选择，记录未能
 *  结算的锦囊以免反复作罢。实际消耗一张后，手里同名的牌仍可继续出。 */
function driveJinnang(engine: GameEngine): void {
  const tried = new Set<string>();
  if (engine.pendingJinnang) {
    // 中途接管:上一调用停在锦囊目标段,先续推完这一张
    const cardId = engine.pendingJinnang.cardId;
    const count = engine.activePlayer.jinnangHandCount;
    commitJinnangTargets(engine, cardId);
    if (engine.activePlayer.jinnangHandCount === count) tried.add(cardId);
  }
  if (engine.pendingSkill) {
    // 中途接管:停在技能目标段,续推这一实例(#817 载荷携实例定位对)
    const { heroId, skillId } = engine.pendingSkill;
    tried.add(skillOptionId(heroId, skillId));
    commitHeroSkillTargets(engine, heroId, skillId);
  }
  let guard = 0;
  while (engine.turnPhase === "AwaitingJinnang" && guard++ < 12) {
    // 技能书扫描(#1146):可用即用、槽位序取首(判定单源 skillBookLearners,与引擎
    // 校验/UI 三态同口);书是普通珍宝实例,破产变卖路零特判(不卖书权衡)。
    const me = engine.activePlayer;
    let used = false;
    for (const t of me.treasures) {
      if (!isSkillBook(t)) continue;
      const learners = skillBookLearners(me, t.skillId);
      if (learners.length === 0) continue;
      engine.resolveBookSkill(t.id, learners[0]!.heroId);
      used = true;
      break;
    }
    if (used) continue;
    const chosen = engine
      .choicesFor()
      .filter((o) => o.available && (o.cardTags != null || isSkillOption(o)))
      .find((o) => {
        if (tried.has(o.id)) return false;
        return isSkillOption(o)
          ? heroSkillIntent(engine, o.skillHeroId, o.skillId).use
          : jinnangIntent(engine, o.id).use;
      });
    if (!chosen) {
      engine.resolveJinnang(null);
      break;
    }
    if (isSkillOption(chosen)) {
      tried.add(chosen.id);
      engine.resolveHeroSkill(chosen.skillHeroId, chosen.skillId); // other/any 域 → 入目标段;none 域 → 直接执行
      if (engine.pendingSkill) commitHeroSkillTargets(engine, chosen.skillHeroId, chosen.skillId);
    } else {
      const count = me.jinnangHandCount;
      engine.resolveJinnang(chosen.id); // one/two-others → 入目标段;self/all-others → 直接执行
      if (engine.pendingJinnang) commitJinnangTargets(engine, chosen.id);
      if (me.jinnangHandCount === count) tried.add(chosen.id);
    }
  }
}

/** 驱动当前 bot 回合的一步决策;UI 在 bot 回合轮询调用直到进入下一玩家或 GameOver。
 *  托管/接管代驾与 bot 座位同走本入口(#580 行为单源):代打=bot 同款,无选项管道。 */
export function botAct(engine: GameEngine): void {
  beginGameEventBatch(engine); // 事件流(#375):bot 步=一次转移,入口开新批(与 submitCommand 同批界纪律)
  const p = engine.activePlayer;

  switch (engine.turnPhase) {
    case "Roll":
      engine.rollAndMove();
      break;

    case "AwaitingDecision": {
      // ADR-0013:先经 choicesFor 选项集注册表过滤可用项(与引擎自动执行同一口径,防第三套
      // 判断漂移),再按启发式选择。引擎已保证进入该相位时 ≥2 真实选项,此处过滤是收敛口径。
      const avail = engine.choicesFor().filter((o) => o.available);
      const def = engine.pendingLand != null ? engine.pendingLandDef() : null; // 决策上下文(spec #107 C2)
      if (avail.some((o) => o.id === "buy") && def) {
        if (p.cash > def.purchasePrice * 1.5) engine.buyProperty();
        else engine.endDecision();
      } else if (avail.some((o) => o.id === "upgrade")) {
        // 扩军免费:未满级即升(满级已被引擎自动按兵不动)
        engine.upgradeProperty();
      } else {
        engine.endDecision();
      }
      break;
    }

    case "AwaitingJinnang": {
      // 出牌阶段(#122/T2 → #148/T6 策略 → #188 档 3 并入主动技):按策略表(§8)经
      // driveJinnang 推进——bot/托管/接管同一套(#580 行为单源)。
      driveJinnang(engine);
      break;
    }

    case "AwaitingSkillChoice": {
      // 「你可」待决(#1377):bot/托管/接管同走 botSkillChoiceDecision(决策单源),
      // 应答命令结清后继续当前时机。
      const seat = engine.decisionOwner;
      const d = botSkillChoiceDecision(engine, seat);
      engine.respondSkillChoice(seat, d.use, d.targetSeat);
      break;
    }

    case "AwaitingHeroPick": {
      // 有可招名将时随机选一位，其次求书，最后跳过。托管同走此决策。
      const picks = engine
        .choicesFor()
        .flatMap(({ available, heroPick }) => (available && heroPick != null ? [heroPick] : []));
      const recruits = picks.filter((pick) => "index" in pick);
      const pick =
        recruits.length > 0
          ? recruits[Math.floor(engine.dice.nextFloat() * recruits.length)]
          : (picks.find((pick) => "action" in pick && pick.action === "seekBook") ??
            picks.find((pick) => "action" in pick && pick.action === "skip"));
      if (pick == null) throw new Error("招贤相位没有可用选项");
      engine.resolveHeroPick(pick);
      break;
    }

    case "AwaitingTreasureOwner": {
      // bot 城主:公道买卖(指导价)/坐地起价(加价)/跳过——高等级珍宝(≥6)溢价卖,
      // 低等级公道卖,偶尔(20%)跳过。交涉上下文非空是该相位的引擎不变量(#615:
      // 曾有「?? 0」把不变量破坏兜成座位 0,把相位覆写 bug 掩盖到 treasure-flow 空引用
      // 才崩——删除,不变量破坏就该在读取点当场炸)。
      const owner = engine.players[engine.treasureVisitor!.ownerIdx];
      const treasures = owner.treasures;
      if (treasures.length === 0) {
        engine.resolveTreasureOwner({ type: "skip" });
        break;
      }
      const pick = treasures[Math.floor(engine.dice.nextFloat() * treasures.length)];
      if (engine.dice.nextFloat() < 0.2) {
        engine.resolveTreasureOwner({ type: "skip" });
        break;
      }
      const mode = pick.level >= 6 ? "premium" : "fair";
      engine.resolveTreasureOwner({ type: mode, treasureId: pick.id });
      break;
    }

    case "AwaitingBankruptcySettle": {
      // 先拟完整计划(低珍宝→非都城城池);不足时直接认破产,不会先部分变卖。
      const p = engine.activePlayer;
      const debt = engine.pendingDebt!;
      const cap = engine.board.at(p.capitalIndex)?.propertyId;
      const assets: BankruptcyAsset[] = [];
      let proceeds = p.cash;
      for (const treasure of [...p.treasures].sort((a, b) => a.level - b.level)) {
        if (proceeds >= debt.amount) break;
        assets.push({ kind: "treasure", id: treasure.id });
        proceeds += guidePriceOf(treasure.level);
      }
      for (const holding of p.properties) {
        if (proceeds >= debt.amount) break;
        if (holding.propertyId === cap) continue;
        assets.push({ kind: "property", id: holding.propertyId });
        proceeds += sellValueOf(engine.catalog.get(holding.propertyId)!, holding.level);
      }
      if (proceeds >= debt.amount) engine.confirmBankruptcySettle(assets);
      else engine.declareBankruptcy();
      break;
    }

    default:
      break;
  }
}
