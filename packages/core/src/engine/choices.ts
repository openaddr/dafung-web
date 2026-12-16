// 购地、城防升级、珍宝交易、清算和出牌的选项集（ADR-0013）。
// movement-flow 在落格时检查除跳过外是否还有可用选项，破产清算由欠款玩家确认。
import type { GameEngine, TurnPhase } from "./authority";
import { canUpgrade, sellValueOf } from "./economy";
import { tileIndexOfProperty, type Board, type TileDef } from "./board";
import type { ActiveSkillDef } from "./skills";
import { isActiveSkill, skillById, skillCooldownLeft } from "./skills";
import { findHolding } from "./player";
import { INITIAL_CITY_LEVEL } from "./constants";
import { skillSwapUnavailable } from "./skill-swap";
import { fullDefenseOf } from "./defense";
import type { Player, PropertyHolding } from "./model";
import { heldSkillOf } from "./held-skills";
import { guidePriceOf } from "./treasures";
import {
  FIRE_WALL_RANGE,
  jinnangCardOf,
  isReactionCard,
  JINNANG_ATTACK_LIMIT_PER_TURN,
  JINNANG_TARGET_SELECTIONS,
  type JinnangEffect,
} from "./jinnang";

/** 已接入结算的锦囊效果种类(#122/T2 起逐票点亮;#281 反应牌 counter/ambush 经响应窗结算,
 *  同属已接入)。新增 effect.kind 而未接结算案时:灰置路径仍在(此计暂未启用)。 */
export const JINNANG_LIVE_EFFECTS: ReadonlySet<JinnangEffect["kind"]> = new Set([
  "counter",
  "ambush",
  "pindianBonus",
  "exploreTreasure",
  "skillSwap",
  "levyAll", // T3:指向他人四牌
  "stealTreasure",
  "fireWall", // 火烧连营选择火源，按前方范围溅射。
  "cityDamage",
  "cityDefenseRecovery",
  "cityDamageBonus",
  "fortify",
  "purify",
  "skipDraw",
  "extraTurn",
  "marchBonus",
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
  e: {
    readonly players: readonly {
      readonly isBankrupt: boolean;
      readonly treasures: readonly unknown[];
    }[];
  },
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
  e: CityTargetBoard,
  userSeat: number,
  skill: ActiveSkillDef,
): SkillCityTarget[] {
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

/** 锦囊与主动技草选只需公开城况，座位副本和权威引擎共用同一候选计算。 */
interface CityTargetBoard {
  readonly board: Board;
  readonly players: readonly {
    readonly position: number;
    readonly isBankrupt: boolean;
    readonly properties: readonly Pick<
      PropertyHolding,
      "propertyId" | "level" | "defense" | "shield" | "burning"
    >[];
  }[];
}

/** 有主城池的可选条件随牌效而定，出牌阶段与电脑共享候选。 */
export function ownedJinnangCityTargets(
  e: CityTargetBoard,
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
          label: c.ownerSeat == null ? `${c.name}（无主，可作目标，本城免伤）` : c.name,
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
    const targets: ChoiceOption[] = skillCityTargets(e, userSeat, skill).map((city) => ({
      id: cityTargetOptionId(city.tileIndex),
      label: city.name,
      available: block === undefined,
      reason: block,
      targetPropertyId: city.propertyId,
      targetOwnerSeat: city.ownerSeat,
      targetDistance: city.distance,
      targetTileIndex: city.tileIndex,
    }));
    return [...targets, { id: "cancel", label: "作罢", available: true }];
  }
  const attackLimitReached = e.attackJinnangPlayed >= JINNANG_ATTACK_LIMIT_PER_TURN;
  const cards = p.jinnangHand.map((cardId, handIndex): ChoiceOption => {
    const def = jinnangCardOf(cardId);
    const implemented = JINNANG_LIVE_EFFECTS.has(def.effect.kind);
    // 纯反应牌(#281):不经出牌阶段,恒灰置「唯反应」——持唯反应牌不进「出牌阶段」
    // (hasUsableJinnang 由此不计纯反应牌);只在响应窗打出。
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
          : "对手不足";
    if (reactionOnly) reason = "唯反应(响应窗打出)";
    else if (!implemented) reason = "此计暂未启用";
    else if (attackLimitReached && def.tags.includes("攻"))
      reason = `本回合已打出 ${JINNANG_ATTACK_LIMIT_PER_TURN} 张「攻」锦囊`;
    else if (def.effect.kind === "skillSwap") reason = skillSwapUnavailable(e, userSeat);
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
  return undefined;
}

/** 当前玩家的每项主动技分别核对冷却与合法目标。 */
function activeSkillChoices(e: GameEngine): ChoiceOption[] {
  const p = e.activePlayer;
  const out: ChoiceOption[] = [];
  for (const held of p.heldSkills) {
    const skill = skillById(held.skillId);
    if (!isActiveSkill(skill)) continue;
    let reason = activeSkillBlock(p, e.round, skill);
    if (reason === undefined && skillCityTargets(e, e.activeIndex, skill).length === 0)
      reason = "射程内无可烧之城";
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

/** 通过 choicesFor 查询的选项集。轮首选技、换技与响应窗各自提供座位选项。 */
export const PHASE_CHOICES: Partial<Record<TurnPhase, (e: GameEngine) => ChoiceOption[]>> = {
  AwaitingDecision: decisionChoices,
  AwaitingTreasureOwner: treasureOwnerChoices,
  AwaitingJinnang: jinnangChoices,
  AwaitingBankruptcySettle: bankruptcyChoices,
};

/** 当前相位查询与进入抉择前的预检共用注册表。 */
export function computeChoices(e: GameEngine, phase: TurnPhase): ChoiceOption[] {
  return PHASE_CHOICES[phase]?.(e) ?? [];
}
