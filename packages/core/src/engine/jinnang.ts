// 锦囊目录与牌库。牌面和效果共用数值。
import type { ReactionView } from "./reaction-window";
import type { GameSnapshot } from "./snapshot";
import { CITY_SHIELD_ROUNDS } from "./city-shield";
import { SKILL_CANDIDATE_LIMIT } from "./constants";

/** 锦囊标签是供规则引用的功能类别，一张牌可有多枚。使用时机由目标域声明。 */
export type JinnangTag = "谋" | "攻" | "守" | "援" | "即时";

/** 目标域由牌面固定。one 选择一名合法玩家。
 *  one-city 按牌效选择一座城，以城格编号提交。reaction 只在响应窗打出。 */
export type JinnangTargetDomain = "self" | "one" | "all-others" | "one-city" | "reaction";

export const SINGLE_TARGET = { min: 1, max: 1 } as const;
export const SKILL_SWAP_CARD = "随机应变";

export type SingleTargetSelection = typeof SINGLE_TARGET & { readonly domain: "seat" | "city" };

/** 选项、意图和引擎命令共用每张牌的目标数量与编号域。 */
export const JINNANG_TARGET_SELECTIONS: Readonly<
  Record<JinnangTargetDomain, SingleTargetSelection | null>
> = {
  self: null,
  one: { domain: "seat", ...SINGLE_TARGET },
  "all-others": null,
  "one-city": { domain: "city", ...SINGLE_TARGET },
  reaction: null,
};

/** 锦囊效果数据。识破诡计和半路杀出在响应窗结算。 */
export type JinnangEffect =
  | { kind: "counter" } // 识破诡计使被公告的整张锦囊失效，也可被反识破。
  | { kind: "ambush" } // 半路杀出(反应):他人行军途经己城时直接拦停
  | { kind: "pindianBonus"; amount: number }
  | { kind: "exploreTreasure" }
  | { kind: "skillSwap" }
  | { kind: "levyAll"; amount: number } // 横征暴敛:全体其他玩家各付(上限=现金,不清算)
  | { kind: "stealTreasure" } // 窃玉偷香:随机夺目标一张珍宝
  | { kind: "fireWall"; damage: number } // 火烧连营按驿道顺序逐城结算
  | { kind: "cityDamage"; damage: number; range: "ram" | "global" }
  | { kind: "cityDefenseRecovery"; amount: number; maxDistance: number | null }
  | { kind: "cityDamageBonus"; amount: number }
  | { kind: "fortify"; amount: number }
  | { kind: "purify"; drawCount: number }
  | { kind: "skipDraw" }
  | { kind: "dismantle" }
  | { kind: "extraTurn" } // 挟天子以令诸侯:结束出牌阶段，本回合收尾后接续额外回合
  | { kind: "marchBonus"; steps: number }
  | { kind: "peek" }; // 军情密探即时窥探目标手牌，仅窥方可见。

export interface JinnangCardDef {
  id: string; // 中文,自带因果
  tags: JinnangTag[];
  targetDomain: JinnangTargetDomain;
  /** 该牌在牌库中的张数。 */
  copies: number;
  text: string; // 详情用的完整牌面文案。
  effect: JinnangEffect;
}

const LEVY_CASH = 20;
const FIRE_WALL_DAMAGE = 3;
export const FIRE_WALL_FORWARD_STEPS = 2;
const STONE_SHOT_DAMAGE = 3;
const RAM_DAMAGE = 9;
export const CITY_JINNANG_RANGE = 3;
const MARCH_ORDER_STEPS = 1;
const SHARPEN_SPEAR_BONUS = 1;
const CITY_SHIELD_POINTS = 6;
export const CITY_MEND_DEFENSE = 9;
export const REINFORCE_DEFENSE = 3;
const PURIFY_DRAW_COUNT = 1;
export const PINDIAN_BONUS_CARD = "略胜一筹";

const PINDIAN_BONUS = 2;

export function ramText(range: number): string {
  return `指定驿道 ${range} 格内一座仍有防御值的敌城，造成 ${RAM_DAMAGE} 点伤害。`;
}

export function recoveryText(amount: number, maxDistance: number | null): string {
  const range = maxDistance === null ? "全图" : `驿道 ${maxDistance} 格内`;
  return `指定${range}一座防御值大于 0 且未满的有主城池，恢复 ${amount} 点防御值。`;
}

/** 在库锦囊，按 copies 展开。 */
export const JINNANG_CARDS: JinnangCardDef[] = [
  {
    id: "军情密探",
    copies: 2,
    tags: ["谋"],
    targetDomain: "one",
    text: "指定一名其他玩家，窥探其锦囊手牌。",
    effect: { kind: "peek" },
  },
  {
    id: "兵粮寸断",
    copies: 2,
    tags: ["谋", "攻"],
    targetDomain: "one",
    text: "指定一名对手，令其跳过下一次实际回合的摸牌阶段。跳过前不能再对其使用此计。",
    effect: { kind: "skipDraw" },
  },
  {
    id: "横征暴敛",
    copies: 2,
    tags: ["攻"],
    targetDomain: "all-others",
    text: `获取每名其他玩家 ${LEVY_CASH} 两银子。`,
    effect: { kind: "levyAll", amount: LEVY_CASH },
  },
  {
    id: "窃玉偷香",
    copies: 3,
    tags: ["攻"],
    targetDomain: "one",
    text: "指定一名其他玩家，随机夺其一件珍宝。",
    effect: { kind: "stealTreasure" },
  },
  {
    id: "火烧连营",
    copies: 10,
    tags: ["攻"],
    targetDomain: "one-city",
    text: `指定一座城为火源。火源及其前方 ${FIRE_WALL_FORWARD_STEPS} 格沿驿道距你都不得超过 ${CITY_JINNANG_RANGE} 格。对其中每座有主城池造成 ${FIRE_WALL_DAMAGE} 点火焰伤害并施加燃烧。`,
    effect: { kind: "fireWall", damage: FIRE_WALL_DAMAGE },
  },
  {
    id: "识破诡计",
    copies: 5,
    tags: ["即时"],
    targetDomain: "reaction",
    text: "当你被其他玩家的锦囊指定，或你名下有受影响的城池时，可在应答时打出，使整张锦囊失效。也可反识破针对你的识破。",
    effect: { kind: "counter" },
  },
  {
    id: "半路杀出",
    copies: 6,
    tags: ["即时"],
    targetDomain: "reaction",
    text: "每次行军，其他玩家首次途经你的城池时，可选沿途一座你的城池。对方走到那里时打出此牌，使其停下。",
    effect: { kind: "ambush" },
  },
  {
    id: SKILL_SWAP_CARD,
    copies: 2,
    tags: ["援"],
    targetDomain: "self",
    text: `从你本局尚未获得的技能中随机抽取至多 ${SKILL_CANDIDATE_LIMIT} 项。你可以用其中一项替换自己的一项技能。`,
    effect: { kind: "skillSwap" },
  },
  {
    id: "挟天子以令诸侯",
    copies: 1,
    tags: ["谋"],
    targetDomain: "self",
    text: "立即结束你的出牌阶段，本回合结算完毕后，你获得一个额外回合。",
    effect: { kind: "extraTurn" },
  },
  {
    id: "投石",
    copies: 14,
    tags: ["攻"],
    targetDomain: "one-city",
    text: `指定一座其他玩家的城池，对其造成 ${STONE_SHOT_DAMAGE} 点伤害。`,
    effect: { kind: "cityDamage", damage: STONE_SHOT_DAMAGE, range: "global" },
  },
  {
    id: "冲车",
    copies: 16,
    tags: ["攻"],
    targetDomain: "one-city",
    text: ramText(CITY_JINNANG_RANGE),
    effect: { kind: "cityDamage", damage: RAM_DAMAGE, range: "ram" },
  },
  {
    id: "急行令",
    copies: 6,
    tags: ["谋"],
    targetDomain: "self",
    text: `本回合内，你下一次行军的距离 +${MARCH_ORDER_STEPS} 格。`,
    effect: { kind: "marchBonus", steps: MARCH_ORDER_STEPS },
  },
  {
    id: "临阵磨枪",
    copies: 6,
    tags: ["谋"],
    targetDomain: "self",
    text: `本回合内，你对城池造成的伤害 +${SHARPEN_SPEAR_BONUS}。`,
    effect: { kind: "cityDamageBonus", amount: SHARPEN_SPEAR_BONUS },
  },
  {
    id: "布防",
    copies: 8,
    tags: ["守"],
    targetDomain: "one-city",
    text: `指定一座仍有防御值的己方城池，增加 ${CITY_SHIELD_POINTS} 点护盾，持续 ${CITY_SHIELD_ROUNDS} 轮。叠加时先扣旧盾。`,
    effect: { kind: "fortify", amount: CITY_SHIELD_POINTS },
  },
  {
    id: "修缮",
    copies: 6,
    tags: ["守"],
    targetDomain: "one-city",
    text: recoveryText(CITY_MEND_DEFENSE, CITY_JINNANG_RANGE),
    effect: {
      kind: "cityDefenseRecovery",
      amount: CITY_MEND_DEFENSE,
      maxDistance: CITY_JINNANG_RANGE,
    },
  },
  {
    id: "增援",
    copies: 7,
    tags: ["守"],
    targetDomain: "one-city",
    text: recoveryText(REINFORCE_DEFENSE, null),
    effect: { kind: "cityDefenseRecovery", amount: REINFORCE_DEFENSE, maxDistance: null },
  },
  {
    id: "净化",
    copies: 4,
    tags: ["守"],
    targetDomain: "one-city",
    text: `从全图指定一座燃烧中的有主城池。清除其全部火焰标记后，你随机摸 ${PURIFY_DRAW_COUNT} 张锦囊。`,
    effect: { kind: "purify", drawCount: PURIFY_DRAW_COUNT },
  },
  {
    id: PINDIAN_BONUS_CARD,
    copies: 2,
    tags: ["即时"],
    targetDomain: "reaction",
    text: `你参与拼点时，亮出骰点后、判定结果前使用，使你的本次拼点值 +${PINDIAN_BONUS}。`,
    effect: { kind: "pindianBonus", amount: PINDIAN_BONUS },
  },
  {
    id: "寻宝",
    copies: 2,
    tags: ["谋"],
    targetDomain: "self",
    text: "执行一次探宝。",
    effect: { kind: "exploreTreasure" },
  },
  {
    id: "过河拆桥",
    copies: 4,
    tags: ["谋"],
    targetDomain: "one",
    text: "指定一名对手，随机弃置其一张锦囊手牌。",
    effect: { kind: "dismantle" },
  },
];

/** 反应锦囊只在响应窗打出，不经出牌阶段。 */
export function isReactionCard(def: JinnangCardDef): boolean {
  return def.targetDomain === "reaction";
}

const REACTION_EFFECTS = {
  jinnang: "counter",
  march: "ambush",
  pindian: "pindianBonus",
} as const satisfies Record<ReactionView["kind"], JinnangEffect["kind"]>;

/** 开窗、按席选牌和应答复验共用牌效判断。座位资格和牌位由各自的调用方核对。 */
export function matchesReactionWindow(cardId: string, kind: ReactionView["kind"]): boolean {
  const card = jinnangCardOf(cardId);
  return isReactionCard(card) && card.effect.kind === REACTION_EFFECTS[kind];
}

/** 电脑估算与实际结算读取同一张牌的加点值。 */
export function pindianBonusOf(cardId: string): number {
  const { effect } = jinnangCardOf(cardId);
  if (effect.kind !== REACTION_EFFECTS.pindian) throw new Error(`拼点用牌效果不符：${cardId}`);
  return effect.amount;
}

/** 起手发牌张数:进 Playing 前座位序各发。 */
export const JINNANG_STARTING_HAND = 2;
export const JINNANG_TURN_DRAW = 2;
export const JINNANG_ATTACK_LIMIT_PER_TURN = 3;

/** 牌库构成由锦囊目录的 copies 展平。 */
export const JINNANG_DECK_LIST: string[] = JINNANG_CARDS.flatMap((c) =>
  Array.from({ length: c.copies }, () => c.id),
);

/** 按 id 查牌面定义;未知 id 直接抛错(目录外牌不允许存在)。 */
export function jinnangCardOf(id: string): JinnangCardDef {
  const def = JINNANG_CARDS.find((c) => c.id === id);
  if (!def) throw new Error(`未知锦囊:${id}`);
  return def;
}

/** 选牌命令和目标段保留原牌名，选目标与结算一律按本次牌效。 */
export function playedCardId(
  play: { asCardId?: string } & ({ cardId: string } | { id: string }),
): string {
  if (play.asCardId !== undefined) return play.asCardId;
  return "cardId" in play ? play.cardId : play.id;
}

/** 骰序洗牌(Fisher-Yates,骰子驱动):同 seed 同序,开局牌库与耗尽洗回共用单源。 */
export function diceShuffle<T>(arr: T[], dice: { nextFloat(): number }): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(dice.nextFloat() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** 开局洗牌:目录展平副本骰序打乱,抽牌从牌堆顶(pop)出。 */
export function buildJinnangDeck(dice: { nextFloat(): number }): string[] {
  return diceShuffle([...JINNANG_DECK_LIST], dice);
}

export type JinnangPiles = Pick<GameSnapshot, "jinnangDeck" | "jinnangDiscard">;

/** 牌库耗尽后可洗回弃牌，预览可摸总数时不提前洗牌。 */
export function drawableJinnangCount({ jinnangDeck, jinnangDiscard }: JinnangPiles): number {
  return jinnangDeck.length + jinnangDiscard.length;
}
