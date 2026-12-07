// 决策相位选项集(choice-set)集中注册表(ADR-0013):
// 每个决策相位一个计算器,选项带 available/reason——引擎在进入决策相位前先计算选项集,
// 除默认行为外可用选项为 0 时直接自动执行默认行为(战报+浮字),不弹卷轴;
// UI/bot/联机只消费结果(snapshot.choices 透出),禁止在 UI 层私自增删选项。
// 扩展口:未来技能(低价买城)经时机框架在选项计算前修改玩家状态,
// 此处计算结果随之变化——与 timing 框架同构,无需改引擎流程。
import type { GameEngine, TurnPhase } from "./authority";
import { canUpgrade, sellValueOf } from "./economy";
import { tileIndexOfProperty, type Board, type TileDef } from "./board";
import type { ActiveSkillDef, TriggerSkill } from "./skills";
import { isActiveSkill, isTriggerSkill, skillById, skillCooldownLeft } from "./skills";
import { findHolding } from "./player";
import { INITIAL_CITY_LEVEL, STAMINA_MAX } from "./constants";
import { skillSwapUnavailable } from "./skill-swap";
import { fullDefenseOf } from "./defense";
import type { Player, PropertyHolding } from "./model";
import { heldSkillOf } from "./held-skills";
import { emitGameEvent } from "./game-events";
import { resumePendingMoment } from "./moment-stages";
import { guidePriceOf } from "./treasures";
import {
  FIRE_WALL_RANGE,
  jinnangCardOf,
  isReactionCard,
  JINNANG_TARGET_SELECTIONS,
  type JinnangEffect,
} from "./jinnang";

/** 已接入结算的锦囊效果种类(#122/T2 起逐票点亮;#281 反应牌 counter/ambush 经反应窗结算,
 *  同属已接入)。新增 effect.kind 而未接结算案时:灰置路径仍在(此计暂未启用)。 */
export const JINNANG_LIVE_EFFECTS: ReadonlySet<JinnangEffect["kind"]> = new Set([
  "counter",
  "ambush",
  "pindianBonus",
  "exploreTreasure",
  "skillSwap",
  "levyAll", // T3:指向他人四牌
  "stealTreasure",
  "staminaDamage",
  "fireWall", // 火烧连营选择火源，按前方范围溅射。
  "cityDamage",
  "cityDefenseRecovery",
  "cityDamageBonus",
  "fortify",
  "purify",
  "skipDraw",
  "extraTurn",
  "marchBonus",
  "staminaRecovery",
  "duel", // T4:连环计二虎竞食
  "peek", // T4:军情密探
]);

/** 单个选项:available=false 时 reason 说明不可用原因(「银两不足」「已满级」)。 */
export interface ChoiceOption {
  id: string; // 如 "buy" / "upgrade" / "skip" / "fair" / "premium" / "decline"
  label: string; // 玩家可读
  available: boolean;
  reason?: string; // 不可用原因
  /** 出牌阶段专属(#122/T2):牌名/标签/牌面文案随选项派生透出;
   *  id 即 cardId，handIndex 为这张牌在本席手牌中的零基位置。 */
  handIndex?: number;
  cardText?: string;
  cardTags?: string[];
  levy?: { affectedSeats: number[]; maxPerSeat: number };
  /** 目标段选项(#122/T3):候选座位(id=`t${seat}`,label=国号)。 */
  targetSeat?: number;
  /** 出牌阶段的主动技，按当前玩家所持技能定位。 */
  skillId?: string;
  skillText?: string;
  skillCooldownLeft?: number;
  /** 城目标段选项专属(#1388 T2):候选城四件随选项派生透出(快照 choices 通道,棒2 UI
   *  消费)。id=`c${targetTileIndex}`(拼接单源 cityTargetOptionId,label=城名);
   *  targetTileIndex=提交通道(命令 targets=[tileIndex],与席位域 targetSeat 同款对称);
   *  targetPropertyId/targetOwnerSeat/targetDistance=候选清单结构化载荷(城 id/城主座位/
   *  双向最短距离,呈现数据,合法性不由此判定)。席位域选项不携带本组字段。 */
  targetPropertyId?: string;
  targetOwnerSeat?: number;
  targetDistance?: number;
  targetTileIndex?: number;
}

/** 按权威落格载荷生成购地或城防升级选项。跳过始终可用。 */
function decisionChoices(e: GameEngine): ChoiceOption[] {
  const pending = e.pendingLand;
  const p = e.activePlayer;
  if (pending?.kind === "PropertyAvailable") {
    const def = e.pendingLandDef();
    const affordable = p.cash >= def.purchasePrice;
    return [
      {
        id: "buy",
        label: `购地`,
        available: affordable,
        reason: !affordable ? "银两不足" : undefined,
      },
      { id: "skip", label: "不取", available: true },
    ];
  }
  if (pending?.kind === "OwnProperty") {
    const def = e.pendingLandDef();
    const holding = findHolding(p, def.id);
    return [
      {
        id: "upgrade",
        label: "城防升级",
        available: holding != null && canUpgrade(holding),
        reason: "已满级",
      },
      { id: "skip", label: "放弃", available: true },
    ];
  }
  // 非决策性 pendingLand(理论上到不了):仅剩默认行为
  return [{ id: "skip", label: "放弃", available: true }];
}

/** AwaitingTreasureOwner(城主三选,天然 ≥2,永不自动执行;registry 供 bot/未来技能消费)。 */
function treasureOwnerChoices(): ChoiceOption[] {
  return [
    { id: "fair", label: "公道买卖", available: true },
    { id: "premium", label: "坐地起价", available: true },
    { id: "decline", label: "不交易", available: true },
  ];
}

/** 清算仅有整批出售并清偿与认破产;重大不可逆事件不自动执行。 */
function bankruptcyChoices(e: GameEngine): ChoiceOption[] {
  const p = e.activePlayer;
  const capProp = e.board.at(p.capitalIndex).propertyId;
  const availableCash =
    p.cash +
    p.treasures.reduce((sum, t) => sum + guidePriceOf(t.level), 0) +
    p.properties
      .filter((h) => h.propertyId !== capProp)
      .reduce((sum, h) => sum + sellValueOf(e.catalog.get(h.propertyId)!, h.level), 0);
  return [
    {
      id: "settle",
      label: "出售并清偿",
      available: availableCash >= e.pendingDebt!.amount,
      reason: "可变卖资产不足",
    },
    { id: "bankrupt", label: "认破产", available: true },
  ];
}

/** 席位目标须在场。兵粮寸断可指定自己，其余牌按牌面校验对手。 */
export function jinnangTargetOk(
  e: GameEngine,
  user: number,
  target: number,
  effect: JinnangEffect,
): { ok: boolean; reason?: string } {
  const t = e.players[target];
  if (target === user && effect.kind !== "skipDraw") return { ok: false, reason: "不能指定自己" };
  if (t.isBankrupt) return { ok: false, reason: "已出局" };
  switch (effect.kind) {
    case "stealTreasure":
      if (t.treasures.length === 0) return { ok: false, reason: "无珍宝" };
      break;
    case "staminaDamage":
      if (e.board.distance(e.players[user].position, t.position) > effect.range)
        return { ok: false, reason: `超出 ${effect.range} 格射程` };
      break;
    case "fireWall":
    case "cityDamage":
    case "cityDefenseRecovery":
    case "fortify":
    case "purify":
      throw new Error(`jinnangTargetOk:锦囊效果 ${effect.kind} 以城格为目标`);
  }
  return { ok: true };
}

/** 全体域自动圈定其余在场玩家，供确认、反应份与结算共用。 */
export function otherLivingSeats(e: GameEngine, userSeat: number): number[] {
  return e.players.flatMap((p, seat) => (seat !== userSeat && !p.isBankrupt ? [seat] : []));
}

/** 主动技目标有效性(#188 档 3;席位域专用):目标域按技能定义分派。
 *  注:主动技不受反应窗/锦囊任何庇护(#229/#281 口径:技能不走 announce 通道,不可被识破),
 *  故此处无锦囊类守卫。城目标域(#1388 T2)不走席位校验——合法性单源
 *  skillCityTargets,误入本口=调用方目标域分派 bug,当场炸(零兜底)。 */
function skillTargetOk(
  e: GameEngine,
  user: number,
  target: number,
  skill: ActiveSkillDef,
): { ok: boolean; reason?: string } {
  if (skill.target === "city")
    throw new Error(
      `skillTargetOk:技 ${skill.id} 为城目标域,不走席位校验(合法性单源 skillCityTargets,#1388)`,
    );
  const t = e.players[target];
  if (t.isBankrupt) return { ok: false, reason: "已出局" };
  if (target === user && skill.target !== "any") return { ok: false, reason: "不能指定自己" };
  return { ok: true };
}

/** 城目标段选项 id 拼接单源(#1388 T2):`c${tileIndex}`——候选选项 id、resolveSkill
 *  目标段复验、UI 提交(targetTileIndex)三处同一形状,唯此一处拼(与 skillOptionId 同纪律)。 */
export function cityTargetOptionId(tileIndex: number): string {
  return `c${tileIndex}`;
}

/** 火攻合法城清单(#1388 T2 城目标域,目标域谓词全局唯一单源):userSeat 视角下全部
 *  「距离 ≤ 技表 params.range(双向最短,board.distance,#1386)且城主为他人」
 *  的城。都城在域内合法(可降级,打空即停由 defense 单点管);无主城/己城/射程外
 *  一律不入选。choices 选项装配、目标段候选、bot 策略全回查本口,UI/bot 不复制谓词
 *  (ADR-0013)。确定性:座位序×持有序遍历,排序归消费方(bot 自带打分)。 */
export interface SkillCityTarget {
  propertyId: string;
  tileIndex: number;
  name: string; // 城名(候选钮 label)
  level: number; // 城池等级(候选呈现 + bot 打分第一序)
  ownerSeat: number; // 城主座位
  distance: number; // 攻方所在格→城格的双向最短距离(#1386 距离谓词)
}

export function skillCityTargets(
  e: GameEngine,
  userSeat: number,
  skill: ActiveSkillDef,
): SkillCityTarget[] {
  if (skill.target !== "city")
    throw new Error(`skillCityTargets:技 ${skill.id} 非城目标域(调用方分派 bug)`);
  const range = skill.params?.range;
  if (range === undefined) throw new Error(`火攻技 ${skill.id} 缺射程参数 range(数据 bug)`); // 零兜底
  const me = e.players[userSeat];
  const out: SkillCityTarget[] = [];
  for (const owner of e.players) {
    const seat = e.players.indexOf(owner);
    if (seat === userSeat || owner.isBankrupt) continue;
    for (const h of owner.properties) {
      const tileIndex = tileIndexOfProperty(e.board, h.propertyId);
      const distance = e.board.distance(me.position, tileIndex);
      if (distance > range) continue; // 射程门
      out.push({
        propertyId: h.propertyId,
        tileIndex,
        name: e.board.at(tileIndex).name,
        level: h.level,
        ownerSeat: seat,
        distance,
      });
    }
  }
  return out;
}

// ─────────── 火烧连营城指向域(#1389,谓词全局唯一单源,形制对齐 skillCityTargets)───────────

/** 火烧连营火源候选(#1389 城目标域):全部城池格(全城池制 #826 下棋盘每格都是城;
 *  无距离限制——任意城皆可为溅射中心,含无主城=几何中心(自身免伤)与己城)。
 *  choices 选项装配、目标段候选、bot 中心打分全回查本口,UI/bot 不复制谓词(ADR-0013)。
 *  确定性:tileIndex 序;排序归消费方(bot 自带打分)。 */
export interface FireWallCenterTarget {
  propertyId: string;
  tileIndex: number;
  name: string; // 城名(候选钮 label 基底)
  ownerSeat: number | null; // null=无主(可作火源而自身免伤,#1386)
  level: number | null; // null=无主(城池等级只在持有态上)
}

export function fireWallCenterTargets(e: GameEngine): FireWallCenterTarget[] {
  return e.board.tiles.map((tile) => {
    const owner = e.findOwner(tile.propertyId);
    const holding = owner == null ? null : findHolding(owner, tile.propertyId);
    if (owner != null && holding == null)
      throw new Error(`fireWallCenterTargets:城 ${tile.propertyId} 城主与持有失配(状态机 bug)`); // 零兜底
    return {
      propertyId: tile.propertyId,
      tileIndex: tile.index,
      name: tile.name,
      ownerSeat: owner == null ? null : e.players.indexOf(owner),
      level: holding == null ? null : holding.level,
    };
  });
}

interface OwnedJinnangCityTarget extends Pick<PropertyHolding, "shield"> {
  propertyId: string;
  tileIndex: number;
  name: string;
  ownerSeat: number;
  level: number;
  defense: number;
}

/** 有主城池的可选条件随牌效而定，出牌阶段与电脑共享候选。 */
export function ownedJinnangCityTargets(
  e: GameEngine,
  userSeat: number,
  effect: JinnangEffect,
): OwnedJinnangCityTarget[] {
  if (
    effect.kind !== "cityDamage" &&
    effect.kind !== "cityDefenseRecovery" &&
    effect.kind !== "fortify" &&
    effect.kind !== "purify"
  )
    throw new Error(`ownedJinnangCityTargets:锦囊效果 ${effect.kind} 缺少选城规则`);
  const isAttack = effect.kind === "cityDamage";
  const maxDistance = isAttack || effect.kind === "cityDefenseRecovery" ? effect.maxDistance : null;
  const from = e.players[userSeat].position;
  const targets: OwnedJinnangCityTarget[] = [];
  for (const [ownerSeat, owner] of e.players.entries()) {
    if (
      owner.isBankrupt ||
      (isAttack && ownerSeat === userSeat) ||
      (effect.kind === "fortify" && ownerSeat !== userSeat)
    )
      continue;
    for (const { propertyId, level, defense, shield, burning } of owner.properties) {
      if ((isAttack || effect.kind === "fortify") && defense <= 0) continue;
      if (
        effect.kind === "cityDefenseRecovery" &&
        (defense === 0 || defense >= fullDefenseOf(level))
      )
        continue;
      if (effect.kind === "purify" && burning === null) continue;
      const tileIndex = tileIndexOfProperty(e.board, propertyId);
      if (maxDistance !== null && e.board.distance(from, tileIndex) > maxDistance) continue;
      targets.push({
        propertyId,
        tileIndex,
        name: e.board.at(tileIndex).name,
        ownerSeat,
        level,
        defense,
        shield,
      });
    }
  }
  return targets;
}

function jinnangCityTargets(e: GameEngine, userSeat: number, effect: JinnangEffect) {
  return effect.kind === "fireWall"
    ? fireWallCenterTargets(e)
    : ownedJinnangCityTargets(e, userSeat, effect);
}

/** 火烧连营溅射清单，供结算、公告和 bot 决策。火源=中心 tileIndex,受击面=
 *  中心 + 前方距离 1、2 格上的城(#1386 前方距离谓词)。
 *  immune=有主但为打空都城(1 级防御 0)——对火焰伤害免疫
 *  (defense.applyCityDamage 吸收),仍在溅射面内
 *  (挨了打只是被吸收,果分战报照记)。按距火源的顺序处理。 */
export interface FireWallBurnCity {
  tileIndex: number;
  propertyId: string;
  name: string;
  ownerSeat: number | null; // null=无主:不受火焰伤害(不调结算单点,溅射锚/占位照记)
  level: number | null; // 与 ownerSeat 同步为 null(无主无持有态)
  defense: number | null; // 同上
  immune: boolean; // 有主打空都城:伤害被吸收(1 级都城打空即停免疫,#1386)
}

/** 火源与前方溅射按统一规则给出，沙盘预览和实际结算沿相同城格顺序。 */
export function fireWallSplashTiles(board: Board, centerTileIndex: number) {
  const forward = (tile: TileDef) => board.forwardDistance(centerTileIndex, tile.index);
  return board.tiles
    .filter((tile) => forward(tile) <= FIRE_WALL_RANGE)
    .sort((a, b) => forward(a) - forward(b) || a.index - b.index);
}

export function isFireWallCityImmune(level: number, defense: number, isCapital: boolean): boolean {
  return isCapital && level === INITIAL_CITY_LEVEL && defense === 0;
}

export function fireWallSplashCities(e: GameEngine, centerTileIndex: number): FireWallBurnCity[] {
  return fireWallSplashTiles(e.board, centerTileIndex).map((tile) => {
    const owner = e.findOwner(tile.propertyId);
    const holding = owner == null ? null : findHolding(owner, tile.propertyId);
    if (owner != null && holding == null)
      throw new Error(`fireWallSplashCities:城 ${tile.propertyId} 城主与持有失配(状态机 bug)`); // 零兜底
    const ownerSeat = owner == null ? null : e.players.indexOf(owner);
    const immune =
      holding != null &&
      isFireWallCityImmune(
        holding.level,
        holding.defense,
        tile.propertyId === e.board.at(owner!.capitalIndex).propertyId,
      );
    return {
      tileIndex: tile.index,
      propertyId: tile.propertyId,
      name: tile.name,
      ownerSeat,
      level: holding == null ? null : holding.level,
      defense: holding == null ? null : holding.defense,
      immune,
    };
  });
}

/** AwaitingJinnang(出牌阶段,#122/T2 + #188 档 3):统一决策窗——锦囊卡牌段 + 就绪主动技 +
 *  「今不用」。目标段二态:pendingJinnang(锦囊选人)或 pendingSkill(技能选人)在场时
 *  改列候选座位 +「作罢」。锦囊 effect 尚未接入结算的种类灰置。 */
function jinnangChoices(e: GameEngine): ChoiceOption[] {
  const p = e.activePlayer;
  const userSeat = e.activeIndex;
  const pending = e.pendingJinnang;
  if (pending) {
    const def = jinnangCardOf(pending.cardId);
    const selection = JINNANG_TARGET_SELECTIONS[def.targetDomain];
    if (selection === null) throw new Error(`锦囊【${def.id}】没有目标段`);
    if (selection.domain === "city") {
      const targets: ChoiceOption[] = jinnangCityTargets(e, userSeat, def.effect).map(
        (c): ChoiceOption => ({
          id: cityTargetOptionId(c.tileIndex),
          label: c.ownerSeat == null ? `${c.name}(无主,作火源自身免伤)` : c.name,
          available: true,
          targetPropertyId: c.propertyId,
          targetOwnerSeat: c.ownerSeat ?? undefined,
          targetTileIndex: c.tileIndex,
        }),
      );
      return [...targets, { id: "cancel", label: "作罢", available: true }];
    }
    const targets: ChoiceOption[] = e.players.map((t, seat): ChoiceOption => {
      const verdict = jinnangTargetOk(e, userSeat, seat, def.effect);
      return {
        id: `t${seat}`,
        label: t.guohao || t.name,
        available: verdict.ok,
        reason: verdict.ok ? undefined : verdict.reason,
        targetSeat: seat,
      };
    });
    return [...targets, { id: "cancel", label: "作罢", available: true }];
  }
  const pendingSkill = e.pendingSkill;
  if (pendingSkill) {
    const skill = activeSkillOf(p, pendingSkill.skillId);
    if (skill === null) return [{ id: "cancel", label: "作罢", available: true }];
    const block = activeSkillBlock(p, e.round, skill);
    // 城目标段(#1388 T2):候选=合法城清单(谓词单源 skillCityTargets),逐城携
    // 城名(label)/城 id/城主/距离;作罢不记冷却(与席位域同口径)。
    if (skill.target === "city") {
      const targets: ChoiceOption[] = skillCityTargets(e, userSeat, skill).map(
        (c): ChoiceOption => ({
          id: cityTargetOptionId(c.tileIndex),
          label: c.name,
          available: block === undefined,
          reason: block,
          targetPropertyId: c.propertyId,
          targetOwnerSeat: c.ownerSeat,
          targetDistance: c.distance,
          targetTileIndex: c.tileIndex,
        }),
      );
      return [...targets, { id: "cancel", label: "作罢", available: true }];
    }
    // 席位域目标段(#188 档 3):候选按技能目标域逐一校验(守卫单源 skillTargetOk)
    const targets: ChoiceOption[] = e.players.map((t, seat): ChoiceOption => {
      const verdict =
        block === undefined
          ? skillTargetOk(e, userSeat, seat, skill)
          : { ok: false, reason: block };
      return {
        id: `t${seat}`,
        label: t.guohao || t.name,
        available: verdict.ok,
        reason: verdict.ok ? undefined : verdict.reason,
        targetSeat: seat,
      };
    });
    return [...targets, { id: "cancel", label: "作罢", available: true }];
  }
  const cards = p.jinnangHand.map((cardId, handIndex): ChoiceOption => {
    const def = jinnangCardOf(cardId);
    const implemented = JINNANG_LIVE_EFFECTS.has(def.effect.kind);
    // 纯反应牌(#281):不经出牌阶段,恒灰置「唯反应」——持唯反应牌不进「出牌阶段」
    // (hasUsableJinnang 由此不计纯反应牌);只在反应窗打出。
    const reactionOnly = isReactionCard(def);
    const selection = JINNANG_TARGET_SELECTIONS[def.targetDomain];
    const targetsShort =
      selection !== null &&
      (selection.domain === "city"
        ? jinnangCityTargets(e, userSeat, def.effect).length
        : e.players.filter((_, i) => jinnangTargetOk(e, userSeat, i, def.effect).ok).length) <
        selection.min;
    let reason = !targetsShort
      ? undefined
      : selection.domain === "city"
        ? "无可指向之城"
        : def.effect.kind === "stealTreasure"
          ? "无珍宝"
          : def.effect.kind === "staminaDamage"
            ? `${def.effect.range} 格内无可选对手`
            : "对手不足";
    if (reactionOnly) reason = "唯反应(反应窗打出)";
    else if (!implemented) reason = "此计暂未启用";
    else if (def.effect.kind === "skillSwap") reason = skillSwapUnavailable(e, userSeat);
    else if (def.effect.kind === "staminaRecovery" && p.stamina >= STAMINA_MAX) reason = "体力已满";
    return {
      id: cardId,
      handIndex,
      label: def.id,
      available: reason === undefined,
      reason,
      cardText: def.text,
      cardTags: def.tags,
      ...(def.effect.kind === "levyAll"
        ? { levy: { affectedSeats: otherLivingSeats(e, userSeat), maxPerSeat: def.effect.amount } }
        : {}),
    };
  });
  return [...cards, ...activeSkillChoices(e), { id: "pass", label: "今不用", available: true }];
}

/** 技能卡与锦囊卡共用权威选项集。 */
export function isSkillOption(option: ChoiceOption): option is ChoiceOption & { skillId: string } {
  return option.skillId !== undefined;
}

export function skillOptionId(skillId: string): string {
  return `skill:${skillId}`;
}

export function activeSkillOf(
  player: Pick<Player, "heldSkills">,
  skillId: string,
): ActiveSkillDef | null {
  if (!player.heldSkills.some((held) => held.skillId === skillId)) return null;
  const skill = skillById(skillId);
  return isActiveSkill(skill) ? skill : null;
}

function activeSkillBlock(
  player: Player,
  round: number,
  skill: ActiveSkillDef,
): string | undefined {
  const held = heldSkillOf(player, skill.id);
  const left = skillCooldownLeft(round, held.lastFiredRound, skill.cooldown);
  if (left > 0) return `冷却中(还差 ${left} 轮)`;
  if (skill.kind === "relief") {
    const cost = skill.params?.cost;
    if (cost === undefined) throw new Error(`技能 ${skill.id} 缺少支出参数`);
    if (player.cash < cost) return "银两不足";
  }
  return undefined;
}

/** 当前玩家的每项主动技分别核对冷却、费用及其目标域。 */
function activeSkillChoices(e: GameEngine): ChoiceOption[] {
  const p = e.activePlayer;
  const out: ChoiceOption[] = [];
  for (const held of p.heldSkills) {
    const skill = skillById(held.skillId);
    if (!isActiveSkill(skill)) continue;
    let reason = activeSkillBlock(p, e.round, skill);
    if (reason === undefined) {
      if (skill.target === "city") {
        if (skillCityTargets(e, e.activeIndex, skill).length === 0) reason = "射程内无可烧之城";
      } else if (
        skill.target !== "none" &&
        !e.players.some((_, seat) => skillTargetOk(e, e.activeIndex, seat, skill).ok)
      ) {
        reason = "无可指定目标";
      }
    }
    out.push({
      id: skillOptionId(skill.id),
      label: skill.name,
      available: reason === undefined,
      reason,
      skillId: skill.id,
      skillText: skill.desc,
      skillCooldownLeft: skillCooldownLeft(e.round, held.lastFiredRound, skill.cooldown),
    });
  }
  return out;
}

/** 出牌阶段由当前可用的锦囊和主动技共同开启。 */
export function hasUsableJinnang(e: GameEngine): boolean {
  return computeChoices(e, "AwaitingJinnang").some(
    (o) => o.available && (o.cardTags != null || isSkillOption(o)),
  );
}

/** 决策相位 → 选项计算器。未注册的相位(Roll/Land/EndTurn/GameOver)无决策。 */
export const PHASE_CHOICES: Partial<Record<TurnPhase, (e: GameEngine) => ChoiceOption[]>> = {
  AwaitingDecision: decisionChoices,
  AwaitingTreasureOwner: treasureOwnerChoices,
  AwaitingJinnang: jinnangChoices,
  AwaitingBankruptcySettle: bankruptcyChoices,
  AwaitingSkillChoice: skillChoiceChoices,
};

/** 自动执行例外名单(ADR-0013 决议 3):这些相位即使唯一选项也照常弹卷轴。 */
export const EXCLUDED_FROM_AUTO: ReadonlySet<TurnPhase> = new Set(["AwaitingBankruptcySettle"]);

/** 按相位查注册表计算选项集(引擎 choicesFor / 进入相位前的预检共用)。
 *  注册表查无计算器即空集(choices 通路(ADR-0013)是唯一问询通路;定制问询线
 *  已整线退役,#1065)。 */
export function computeChoices(e: GameEngine, phase: TurnPhase): ChoiceOption[] {
  return PHASE_CHOICES[phase]?.(e) ?? [];
}

// ─────────────────── 「你可」选择闸(#1377,被动技可选发动形制)───────────────────
// 可选发动的被动技命中时暂停当前时机，技能属主用 respondSkillChoice 应答。

/** 「你可」待决选择。纯数据,
 *  可序列化(快照非空才产键,空队=规范缺省)。 */
export interface PendingSkillChoice {
  /** 待决技能的 id。 */
  skillId: string;
  /** 决策者=技属主座位(应答命令须同座)。 */
  ownerSeat: number;
  /** 触发主体座位(StaminaLoss 受损者 / TurnSkipImposed 被跳者)。 */
  subjectSeat: number;
  /** 既定目标座位。放逐在应答时选择另一名在场玩家。 */
  targetSeat?: number;
}

/** 当前时机一次打开一个选择，bot 由驱动器按相同命令应答。 */
export function openSkillChoice(g: GameEngine, pending: PendingSkillChoice): void {
  const skill = skillById(pending.skillId);
  if (!isTriggerSkill(skill)) throw new Error(`「你可」待决 ${pending.skillId} 非被动技(数据 bug)`); // 零兜底
  g.pendingSkillChoices = [pending];
  g.turnPhase = "AwaitingSkillChoice";
  const owner = g.players[pending.ownerSeat];
  const marks = skill.fireResetsMarks ? heldSkillOf(owner, skill.id).marks : null;
  emitGameEvent(g, pending.ownerSeat, { kind: "skillChoiceOpened", choice: pending, marks });
  const targetTxt =
    pending.targetSeat != null ? `,目标 ${g.players[pending.targetSeat].guohao}` : "";
  g.logEvent(
    "system",
    owner.guohao,
    `${owner.guohao}「${skill.name}」可达发动条件,可指定目标或暂不发${targetTxt}`,
    `skillChoiceAwait skill=${pending.skillId} owner=${owner.id} subject=${g.players[pending.subjectSeat].id}`,
  );
}

/** 「你可」应答(公共入口,UI/bot 驱动器/托管代驾同走):校验「仅决策者、目标合法」
 *  后落账;放逐发动=目标 skipTurns +1，追加一笔被强加跳回合
 *  并清空放逐标记。放弃时保留标记。应答后
 *  续跑暂停的时机。非法命令警告拒绝,
 *  不占待决名额(窗原地保留)。 */
export function respondSkillChoice(
  g: GameEngine,
  seat: number,
  use: boolean,
  targetSeat?: number,
): void {
  if (!g.assertPhase("AwaitingSkillChoice", "respondSkillChoice")) return;
  const pending = g.pendingSkillChoices[0];
  if (pending == null)
    throw new Error("respondSkillChoice:AwaitingSkillChoice 相位无待决选择(状态机 bug)"); // 零兜底
  const moment = g.pendingMoment;
  if (moment == null) throw new Error("respondSkillChoice:待决选择缺少时机续接");
  const owner = g.players[pending.ownerSeat];
  const skill = skillById(pending.skillId);
  if (!isTriggerSkill(skill)) throw new Error(`「你可」待决 ${pending.skillId} 非被动技(数据 bug)`); // 零兜底
  if (seat !== pending.ownerSeat) {
    g.warnCommand("notSkillDecisionOwner", `respondSkillChoice:座位 ${seat} 非本窗决策者`);
    return;
  }
  let chosenTarget: number | null = null;
  if (use) {
    const target = pending.targetSeat ?? targetSeat;
    if (target == null) {
      g.warnCommand("skillTargetSeatRequired", "respondSkillChoice:发动缺目标座位");
      return;
    }
    if (target === seat) {
      g.warnCommand("selfTargetForbidden", "respondSkillChoice:不能指定自己");
      return;
    }
    const victim = g.players[target];
    if (victim == null || victim.isBankrupt) {
      g.warnCommand("invalidTargetSeat", "respondSkillChoice:目标座位无效");
      return;
    }
    chosenTarget = target;
    g.pendingSkillChoices = [];
    fireSkillChoice(g, pending, skill, target);
  } else {
    g.pendingSkillChoices = [];
    g.logEvent(
      "system",
      owner.guohao,
      `${owner.guohao} 暂不发「${skill.name}」`,
      `skillChoiceDecline skill=${pending.skillId} owner=${owner.id}`,
    );
  }
  emitGameEvent(g, seat, {
    kind: "skillChoiceAnswered",
    skillId: pending.skillId,
    targetSeat: chosenTarget,
    skipTurns: chosenTarget == null ? null : g.players[chosenTarget].skipTurns,
    remainingMarks: chosenTarget != null && skill.fireResetsMarks ? 0 : null,
    resumePhase: moment.turnPhase,
  });
  resumePendingMoment(g);
}

/** 发动落账(#1377):目标 skipTurns +1，追加一笔
 *  「被强加跳回合」时机。技能声明要求清空标记时同时归零。 */
function fireSkillChoice(
  g: GameEngine,
  pending: PendingSkillChoice,
  skill: TriggerSkill,
  target: number,
): void {
  const owner = g.players[pending.ownerSeat];
  const victim = g.players[target];
  victim.skipTurns += 1;
  g.dispatchMoment("TurnSkipImposed", { subject: target, reason: "fangzhu" });
  const held = heldSkillOf(owner, skill.id);
  held.lastFiredRound = g.round;
  if (skill.fireResetsMarks) held.marks = 0;
  g.logEvent(
    "system",
    owner.guohao,
    `${owner.guohao} 发动「${skill.name}」:${victim.guohao} 下回合被拖住`,
    `skillChoiceFire skill=${skill.id} owner=${owner.id} target=${victim.id} skip=${victim.skipTurns}`,
  );
}

/** AwaitingSkillChoice 选项集(ADR-0013 注册表):发动目标候选(放逐=存活他人逐座校验,
 *  固定目标直接给出)+「暂不发」。命令面=respondSkillChoice(use+targetSeat),选项集为
 *  UI/bot 的可用性口径(快照 choices 透出)。 */
function skillChoiceChoices(e: GameEngine): ChoiceOption[] {
  const pending = e.pendingSkillChoices[0];
  if (pending == null) return []; // 非本相位无决策:注册表按相位调入,理论不达
  const options: ChoiceOption[] = e.players.map((t, seat): ChoiceOption => {
    const ok =
      pending.targetSeat != null
        ? seat === pending.targetSeat
        : seat !== pending.ownerSeat && !t.isBankrupt;
    const reason = ok
      ? undefined
      : pending.targetSeat != null
        ? "非本技目标"
        : seat === pending.ownerSeat
          ? "不能指定自己"
          : t.isBankrupt
            ? "已出局"
            : undefined;
    return { id: `t${seat}`, label: t.guohao || t.name, available: ok, reason, targetSeat: seat };
  });
  options.push({ id: "decline", label: "暂不发", available: true });
  return options;
}
