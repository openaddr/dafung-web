// 购地、城防升级、珍宝交易、清算和出牌的选项集（ADR-0013）。
// movement-flow 在落格时检查除跳过外是否还有可用选项，破产清算由欠款玩家确认。
import { availableStratagem } from "./trend-stratagem";
import { jinnangText, ramRange } from "./trend-range";
import type { PublicTrend, WorldTrend } from "./world-trend";
import type { GameEngine, TurnPhase } from "./authority";
import { canUpgrade } from "./economy";
import { treasureOwnerChoices } from "./treasure-trade";
import { bankruptcySaleOptions, type BankruptcySaleOption } from "./bankruptcy";
import { tileIndexOfProperty, type Board, type TileDef } from "./board";
import type { ActiveSkillDef } from "./skills";
import { isActiveSkill, skillById, skillCooldownLeft } from "./skills";
import { requireHolding } from "./player";
import { INITIAL_CITY_LEVEL } from "./constants";
import { skillSwapUnavailable } from "./skill-swap";
import { fullDefenseOf } from "./defense";
import type { Player, PropertyHolding } from "./model";
import { heldSkillOf, type HeldSkill } from "./held-skills";
import {
  CITY_JINNANG_RANGE,
  FIRE_WALL_FORWARD_STEPS,
  jinnangCardOf,
  playedCardId,
  isReactionCard,
  JINNANG_ATTACK_LIMIT_PER_TURN,
  JINNANG_TARGET_SELECTIONS,
  type JinnangEffect,
} from "./jinnang";

/** 单个选项:available=false 时 reason 说明不可用原因(「银两不足」「已满级」)。 */
export interface ChoiceOption {
  id: string; // 如 "buy" / "upgrade" / "skip" / "fair" / "premium" / "decline"
  label: string; // 玩家可读
  available: boolean;
  reason?: string; // 不可用原因
  /** 出牌阶段专属(#122/T2):牌名/标签/牌面文案随选项派生透出;
   *  id 即 cardId，handIndex 为这张牌在本席手牌中的零基位置。 */
  handIndex?: number;
  /** 本轮可用的妙计仅列一项，所有原牌共用同一套目标和使用条件。 */
  asCardId?: string;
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
  const def = e.pendingLandDef();
  const p = e.activePlayer;
  if (e.pendingLand!.kind === "PropertyAvailable") {
    const affordable = p.cash >= def.purchasePrice;
    return [
      {
        id: "buy",
        label: "购地",
        available: affordable,
        reason: affordable ? undefined : "银两不足",
      },
      { id: "skip", label: "不取", available: true },
    ];
  }
  const available = canUpgrade(requireHolding(p, def.id));
  return [
    {
      id: "upgrade",
      label: "城防升级",
      available,
      reason: available ? undefined : "已满级",
    },
    { id: "skip", label: "放弃", available: true },
  ];
}

/** 清算仅有整批出售并清偿与认破产;重大不可逆事件不自动执行。 */
export function bankruptcyChoices(
  e: GameEngine,
  assets: readonly BankruptcySaleOption[] = bankruptcySaleOptions(e),
): ChoiceOption[] {
  const availableCash = assets.reduce((sum, asset) => sum + asset.price, e.activePlayer.cash);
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

/** 席位目标须是在场对手。卡牌可用性、目标段及提交复验共用此判定。 */
export function jinnangTargetOk(
  e: {
    readonly players: readonly {
      readonly isBankrupt: boolean;
      readonly skipNextDraw: boolean;
      readonly jinnangHandCount: number;
      readonly treasures: readonly unknown[];
    }[];
  },
  user: number,
  target: number,
  effect: JinnangEffect,
): { ok: boolean; reason?: string } {
  const t = e.players[target];
  if (target === user) return { ok: false, reason: "不能指定自己" };
  if (t.isBankrupt) return { ok: false, reason: "已出局" };
  switch (effect.kind) {
    case "dismantle":
      if (t.jinnangHandCount === 0) return { ok: false, reason: "没有锦囊手牌" };
      break;
    case "skipDraw":
      if (t.skipNextDraw) return { ok: false, reason: "已中「兵粮寸断」" };
      break;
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

/** 锦囊和主动技共用城池选项编号。提交和复验直接使用 targetTileIndex。 */
function cityTargetOptionId(tileIndex: number): string {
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
  skill: Extract<ActiveSkillDef, { target: "city" }>,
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
    readonly capitalIndex: number;
    readonly position: number;
    readonly isBankrupt: boolean;
    readonly properties: readonly Pick<
      PropertyHolding,
      "propertyId" | "level" | "defense" | "shield" | "burning"
    >[];
  }[];
}

/** 出牌选项与本席越界提示共用锦囊射程。连营只限火源，全图选城不限距离。 */
export function jinnangCityRange(effect: JinnangEffect, trend: WorldTrend | PublicTrend | null) {
  if (effect.kind === "fireWall") return CITY_JINNANG_RANGE;
  if (effect.kind === "cityDamage" && effect.range === "ram") return ramRange(trend);
  if (effect.kind === "cityDefenseRecovery") return effect.maxDistance;
  return null;
}

/** 有主城池的可选条件随牌效而定，出牌阶段与电脑共享候选。 */
export function ownedJinnangCityTargets(
  e: CityTargetBoard & { readonly trend: WorldTrend | PublicTrend | null },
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
  const maxDistance = jinnangCityRange(effect, e.trend);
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
    ? fireWallSources(e, userSeat)
    : ownedJinnangCityTargets(e, userSeat, effect);
}

function cityTargetChoice(e: GameEngine, city: TileDef | OwnedJinnangCityTarget): ChoiceOption {
  const tileIndex = "tileIndex" in city ? city.tileIndex : city.index;
  let ownerSeat: number | undefined;
  if ("ownerSeat" in city) ownerSeat = city.ownerSeat;
  else {
    const owner = e.findOwner(city.propertyId);
    if (owner !== null) ownerSeat = e.players.indexOf(owner);
  }
  return {
    id: cityTargetOptionId(tileIndex),
    label: ownerSeat === undefined ? `${city.name}（无主，可作目标，本城免伤）` : city.name,
    available: true,
    targetPropertyId: city.propertyId,
    targetOwnerSeat: ownerSeat,
    targetTileIndex: tileIndex,
  };
}

/** 火源与前方溅射按统一规则给出，沙盘预览和实际结算沿相同城格顺序。 */
export function fireWallSplashTiles(board: Board, centerTileIndex: number) {
  const length = Math.min(board.count, FIRE_WALL_FORWARD_STEPS + 1);
  return Array.from({ length }, (_, step) => board.at(centerTileIndex + step));
}

/** 只限制火源与出牌者的距离，火势可沿行军方向越过射程。 */
export function fireWallSources({ board, players }: CityTargetBoard, userSeat: number) {
  const from = players[userSeat].position;
  return board.tiles.filter(({ index }) => board.distance(from, index) <= CITY_JINNANG_RANGE);
}

/** 宣布席按座位序包含免伤都城的城主。受击城与城主按驿道顺序列出，供草选、识破和电脑选城。 */
export function fireWallArea(
  { board, players }: CityTargetBoard,
  userSeat: number,
  sourceTileIndex: number,
) {
  const announcedSeats = new Set<number>();
  const ownerSeats = new Set<number>();
  const affectedTiles: number[] = [];
  const ownTiles: number[] = [];
  const enemyLevels: number[] = [];
  for (const tile of fireWallSplashTiles(board, sourceTileIndex)) {
    const city = fireWallCity(players, tile);
    if (city === null) continue;
    announcedSeats.add(city.seat);
    if (city.immune) continue;
    ownerSeats.add(city.seat);
    affectedTiles.push(tile.index);
    if (city.seat === userSeat) ownTiles.push(tile.index);
    else enemyLevels.push(city.level);
  }
  return {
    announcedSeats: [...announcedSeats].sort((a, b) => a - b),
    ownerSeats: [...ownerSeats],
    affectedTiles,
    ownTiles,
    enemyLevels,
  };
}

function fireWallCity(players: CityTargetBoard["players"], tile: TileDef) {
  for (const [seat, player] of players.entries()) {
    const holding = player.properties.find((h) => h.propertyId === tile.propertyId);
    if (holding === undefined) continue;
    const { level, defense } = holding;
    const immune =
      player.capitalIndex === tile.index && level === INITIAL_CITY_LEVEL && defense === 0;
    return { seat, level, immune };
  }
  return null;
}

/** 出牌阶段列出锦囊、主动技和结束出牌选项。进入目标段后，
 *  按锦囊或主动技的目标域列出座位或城池，并保留「作罢」。 */
function jinnangChoices(e: GameEngine): ChoiceOption[] {
  const p = e.activePlayer;
  const userSeat = e.activeIndex;
  const pending = e.pendingJinnang;
  if (pending) {
    const def = jinnangCardOf(playedCardId(pending));
    const selection = JINNANG_TARGET_SELECTIONS[def.targetDomain];
    if (selection === null) throw new Error(`锦囊【${def.id}】没有目标段`);
    if (selection.domain === "city") {
      const targets = jinnangCityTargets(e, userSeat, def.effect).map((city) =>
        cityTargetChoice(e, city),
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
    const { reason } = activeSkillCooldown(e.round, heldSkillOf(p, skill.id), skill);
    if (skill.target === "hand") {
      const targets = p.jinnangHand.map((id, handIndex) => ({
        id,
        handIndex,
        label: id,
        available: reason === undefined,
        reason,
      }));
      return [...targets, { id: "cancel", label: "作罢", available: true }];
    }
    const targets: ChoiceOption[] = skillCityTargets(e, userSeat, skill).map((city) => ({
      id: cityTargetOptionId(city.tileIndex),
      label: city.name,
      available: reason === undefined,
      reason,
      targetPropertyId: city.propertyId,
      targetOwnerSeat: city.ownerSeat,
      targetDistance: city.distance,
      targetTileIndex: city.tileIndex,
    }));
    return [...targets, { id: "cancel", label: "作罢", available: true }];
  }
  return [...jinnangPlays(e), { id: "pass", label: "今不用", available: true }];
}

/** 卡牌段按手牌、妙计、主动技的顺序列出选项。进入阶段前找到首个可用项即可。 */
function* jinnangPlays(e: GameEngine): Generator<ChoiceOption> {
  const player = e.activePlayer;
  for (const handIndex of player.jinnangHand.keys()) yield handChoice(e, handIndex);
  const stratagem = stratagemChoice(e);
  if (stratagem !== null) yield stratagem;
  for (const held of player.heldSkills) {
    const skill = skillById(held.skillId);
    if (isActiveSkill(skill)) yield activeSkillChoice(e, skill, held);
  }
}

function handChoice(e: GameEngine, handIndex: number): ChoiceOption {
  const userSeat = e.activeIndex;
  const cardId = e.activePlayer.jinnangHand[handIndex];
  const def = jinnangCardOf(cardId);
  const reason = jinnangUnavailable(e, def);
  return {
    id: cardId,
    handIndex,
    label: def.id,
    available: reason === undefined,
    reason,
    cardText: jinnangText(def, e.trend),
    cardTags: def.tags,
    ...(def.effect.kind === "levyAll"
      ? {
          levy: {
            affectedSeats: otherLivingSeats(e, userSeat),
            maxPerSeat: def.effect.amount,
          },
        }
      : {}),
  };
}

function stratagemChoice(e: GameEngine): ChoiceOption | null {
  const asCardId = availableStratagem(e.trend, e.activeIndex);
  if (asCardId === null || e.activePlayer.jinnangHand.length === 0) return null;
  const reason = jinnangUnavailable(e, jinnangCardOf(asCardId));
  return {
    id: "stratagem",
    label: asCardId,
    asCardId,
    available: reason === undefined,
    reason,
  };
}

/** 原牌位置已核对。妙计必须与本轮公布的牌名一致。 */
export function jinnangPlayChoice(
  e: GameEngine,
  handIndex: number,
  asCardId?: string,
): ChoiceOption | null {
  if (asCardId === undefined) return handChoice(e, handIndex);
  const stratagem = stratagemChoice(e);
  return stratagem !== null && stratagem.asCardId === asCardId ? stratagem : null;
}

function jinnangUnavailable(
  e: GameEngine,
  def: ReturnType<typeof jinnangCardOf>,
): string | undefined {
  const userSeat = e.activeIndex;
  // 反应锦囊选作妙计的原牌时按妙计判断。
  if (isReactionCard(def)) return "仅可在应答时打出";
  if (e.attackJinnangPlayed >= JINNANG_ATTACK_LIMIT_PER_TURN && def.tags.includes("攻"))
    return `本回合已打出 ${JINNANG_ATTACK_LIMIT_PER_TURN} 张「攻」锦囊`;
  if (def.effect.kind === "skillSwap") return skillSwapUnavailable(e, userSeat);
  const selection = JINNANG_TARGET_SELECTIONS[def.targetDomain];
  if (selection === null) return undefined;
  if (selection.domain === "city")
    return jinnangCityTargets(e, userSeat, def.effect).length < selection.min
      ? "无可指向之城"
      : undefined;
  if (e.players.some((_, seat) => jinnangTargetOk(e, userSeat, seat, def.effect).ok))
    return undefined;
  return def.effect.kind === "stealTreasure" ? "无珍宝" : "没有可指定的对手";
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

function activeSkillCooldown(round: number, held: HeldSkill, skill: ActiveSkillDef) {
  const left = skillCooldownLeft(round, held.lastFiredRound, skill.cooldown);
  return { left, reason: left > 0 ? `冷却中(还差 ${left} 轮)` : undefined };
}

/** 选技命令与卡牌列表共用持有技能的冷却和目标判定。 */
export function activeSkillChoice(
  e: GameEngine,
  skill: ActiveSkillDef,
  held = heldSkillOf(e.activePlayer, skill.id),
): ChoiceOption {
  const cooldown = activeSkillCooldown(e.round, held, skill);
  let reason = cooldown.reason;
  if (reason === undefined) {
    if (skill.target === "hand") {
      if (e.activePlayer.jinnangHand.length === 0) reason = "没有可换的锦囊";
    } else if (skillCityTargets(e, e.activeIndex, skill).length === 0) reason = "射程内无可烧之城";
  }
  return {
    id: skillOptionId(skill.id),
    label: skill.name,
    available: reason === undefined,
    reason,
    skillId: skill.id,
    skillText: skill.desc,
    skillCooldownLeft: cooldown.left,
  };
}

/** 目标段只有目标与作罢，回到卡牌段后才重新检查能否出牌。 */
export function hasUsableJinnang(e: GameEngine): boolean {
  if (e.pendingJinnang !== null || e.pendingSkill !== null) return false;
  for (const option of jinnangPlays(e)) if (option.available) return true;
  return false;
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
