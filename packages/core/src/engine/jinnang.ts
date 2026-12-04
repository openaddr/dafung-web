// 锦囊目录与牌库构建。牌面和效果共用数值。

/** 锦囊标签是供规则引用的功能类别，一张牌可有多枚。使用时机由目标域声明。 */
export type JinnangTag = "谋" | "攻" | "守" | "援" | "即时";

/** 目标域由牌面固定。two-others 一次选择两名互异的其他诸侯。
 *  one-city 按牌效选择一座城，以城格编号提交。reaction 只在反应窗打出。 */
export type JinnangTargetDomain =
  | "self"
  | "one"
  | "two-others"
  | "all-others"
  | "one-city"
  | "reaction";

export const SINGLE_TARGET = { min: 1, max: 1 } as const;

interface JinnangTargetSelection {
  domain: "seat" | "city";
  min: number;
  max: number;
}

/** 选项、意图和引擎命令共用每张牌的目标数量与编号域。 */
export const JINNANG_TARGET_SELECTIONS: Readonly<
  Record<JinnangTargetDomain, JinnangTargetSelection | null>
> = {
  self: null,
  one: { domain: "seat", ...SINGLE_TARGET },
  "two-others": { domain: "seat", min: 2, max: 2 },
  "all-others": null,
  "one-city": { domain: "city", ...SINGLE_TARGET },
  reaction: null,
};

/** 效果数据(T1 只携带不执行;执行在 T2 自身域/T3 指向他人/T4 拼点窥探逐票落地;
 *  #281 反应牌(counter/ambush)在反应窗结算,不经 executeJinnang 常规通道)。 */
export type JinnangEffect =
  | { kind: "counter" } // 识破诡计使被公告的整张锦囊失效，也可被反识破。
  | { kind: "ambush" } // 半路杀出(反应):他人行军途经己城时直接拦停
  | { kind: "grantHero"; fallbackCash: number } // 求贤令:招贤一枚,名将尽折现
  | { kind: "levyAll"; amount: number } // 横征暴敛:全体其他玩家各付(上限=现金,不清算)
  | { kind: "stealTreasure" } // 窃玉偷香:随机夺目标一张珍宝
  | { kind: "staminaDamage"; damage: number; range: number } // 袭扰:近距离对手损失体力
  | { kind: "fireWall"; damage: number } // 火烧连营的逐城伤害由 fireWallSplashCities 确定受击城
  | { kind: "cityDamage"; damage: number; maxDistance: number | null }
  | { kind: "cityDefenseRecovery"; amount: number; maxDistance: number | null }
  | { kind: "cityDamageBonus"; amount: number }
  | { kind: "fortify"; amount: number }
  | { kind: "purify" }
  | { kind: "skipTurn" } // 缓兵之计:目标下回合被跳过
  | { kind: "extraTurn" } // 挟天子以令诸侯:结束出牌阶段，本回合收尾后接续额外回合
  | { kind: "marchBonus"; steps: number }
  | { kind: "staminaRecovery"; amount: number }
  | { kind: "peek" } // 军情密探:即时窥探目标锦囊手牌一次(#575,窥探弹层 viewer-only 演出)
  | { kind: "duel"; winnerBankGain: number; loserPaysUser: number }; // 连环计:二虎竞食

interface JinnangCardDef {
  id: string; // 中文,自带因果
  tags: JinnangTag[];
  targetDomain: JinnangTargetDomain;
  /** 该牌在牌库中的张数。 */
  copies: number;
  text: string; // 详情用的完整牌面文案。
  effect: JinnangEffect;
}

const LIANHUAN_WINNER_CASH = 300;
const LIANHUAN_LOSER_CASH = 400;
const LEVY_CASH = 200;
const HERO_POOL_EMPTY_CASH = 300;
const FIRE_WALL_DAMAGE = 8;
export const FIRE_WALL_RANGE = 2;
const fireWallSteps = Array.from({ length: FIRE_WALL_RANGE }, (_, i) => i + 1).join("、");
const XIRAO_DAMAGE = 10;
const XIRAO_RANGE = 3;
const STONE_SHOT_DAMAGE = 2;
const RAM_DAMAGE = 5;
const RAM_RANGE = 2;
const MARCH_ORDER_STEPS = 1;
const RATIONS_STAMINA = 10;
const SIEGE_ORDER_BONUS = 1;
const FORTIFY_REDUCTION = 1;
const CITY_MEND_DEFENSE = 2;
const REINFORCE_DEFENSE = 5;
const REINFORCE_RANGE = 2;

/** 在库锦囊，按 copies 展开。 */
export const JINNANG_CARDS: JinnangCardDef[] = [
  {
    id: "连环计",
    copies: 2,
    tags: ["谋"],
    targetDomain: "two-others",
    text: `二虎竞食:指定两名其他诸侯拼点,胜者得 ${LIANHUAN_WINNER_CASH} 两,败者向你赔 ${LIANHUAN_LOSER_CASH} 两;平局则此计作废。`,
    effect: {
      kind: "duel",
      winnerBankGain: LIANHUAN_WINNER_CASH,
      loserPaysUser: LIANHUAN_LOSER_CASH,
    },
  },
  {
    id: "军情密探",
    copies: 2,
    tags: ["谋"],
    targetDomain: "one",
    text: "细作出探:指定一名其他诸侯,窥探其锦囊手牌。",
    effect: { kind: "peek" },
  },
  {
    id: "缓兵之计",
    copies: 1,
    tags: ["谋", "攻"],
    targetDomain: "one",
    text: "拖刀之计:指定一名其他诸侯,其下回合被跳过。",
    effect: { kind: "skipTurn" },
  },
  {
    id: "横征暴敛",
    copies: 2,
    tags: ["攻"],
    targetDomain: "all-others",
    text: `强征贡赋:其余所有诸侯各向你缴纳 ${LEVY_CASH} 两;现金不足者倾囊而付。`,
    effect: { kind: "levyAll", amount: LEVY_CASH },
  },
  {
    id: "窃玉偷香",
    copies: 2,
    tags: ["攻"],
    targetDomain: "one",
    text: "巧取豪夺:指定一名其他诸侯,随机夺其一件珍宝。",
    effect: { kind: "stealTreasure" },
  },
  {
    id: "火烧连营",
    copies: 2,
    tags: ["攻"],
    targetDomain: "one-city",
    text: `火烧营寨:指定任意一座城为火源，对火源及其前方第 ${fireWallSteps} 格上的有主城各造成 ${FIRE_WALL_DAMAGE} 点火焰伤害，己城也会受伤。实际扣防且未破防的城施加燃烧，若已燃烧则续火。`,
    effect: { kind: "fireWall", damage: FIRE_WALL_DAMAGE },
  },
  {
    id: "袭扰",
    copies: 2,
    tags: ["攻"],
    targetDomain: "one",
    text: `短兵袭扰:指定 ${XIRAO_RANGE} 格内一名未休整的其他诸侯，使其损失 ${XIRAO_DAMAGE} 点体力。`,
    effect: { kind: "staminaDamage", damage: XIRAO_DAMAGE, range: XIRAO_RANGE },
  },
  {
    id: "识破诡计",
    copies: 2,
    tags: ["即时"],
    targetDomain: "reaction",
    text: "当你被其他玩家的锦囊指定，或你名下有受影响的城池时，可在反应窗打出，使整张锦囊失效。也可反识破针对你的识破。",
    effect: { kind: "counter" },
  },
  {
    id: "半路杀出",
    copies: 3,
    tags: ["即时"],
    targetDomain: "reaction",
    text: "他人行军途经你的城时，可在反应窗打出，使其立即止步，并在此城结算。",
    effect: { kind: "ambush" },
  },
  {
    id: "求贤令",
    copies: 2,
    tags: ["援"],
    targetDomain: "self",
    text: `张榜求贤:随机招来一名名将。麾下满编时将其授技印成书，名将已尽时折现 ${HERO_POOL_EMPTY_CASH} 两。`,
    effect: { kind: "grantHero", fallbackCash: HERO_POOL_EMPTY_CASH },
  },
  {
    id: "挟天子以令诸侯",
    copies: 1,
    tags: ["谋"],
    targetDomain: "self",
    text: "奉诏行事:出牌阶段，对自己使用。此牌生效后，立即结束你的出牌阶段。本回合结算完毕后，你获得一个额外回合。",
    effect: { kind: "extraTurn" },
  },
  {
    id: "投石",
    copies: 2,
    tags: ["攻"],
    targetDomain: "one-city",
    text: `指定一座其他玩家的城池，对其造成 ${STONE_SHOT_DAMAGE} 点伤害。`,
    effect: { kind: "cityDamage", damage: STONE_SHOT_DAMAGE, maxDistance: null },
  },
  {
    id: "冲车",
    copies: 2,
    tags: ["攻"],
    targetDomain: "one-city",
    text: `指定 ${RAM_RANGE} 格以内一座其他玩家的城池，对其造成 ${RAM_DAMAGE} 点伤害。`,
    effect: { kind: "cityDamage", damage: RAM_DAMAGE, maxDistance: RAM_RANGE },
  },
  {
    id: "急行令",
    copies: 2,
    tags: ["谋"],
    targetDomain: "self",
    text: `本回合内，你下一次行军的距离 +${MARCH_ORDER_STEPS} 格。`,
    effect: { kind: "marchBonus", steps: MARCH_ORDER_STEPS },
  },
  {
    id: "军粮",
    copies: 2,
    tags: ["援"],
    targetDomain: "self",
    text: `你恢复 ${RATIONS_STAMINA} 点体力。`,
    effect: { kind: "staminaRecovery", amount: RATIONS_STAMINA },
  },
  {
    id: "攻坚令",
    copies: 2,
    tags: ["谋"],
    targetDomain: "self",
    text: `本回合内，下一次以你为来源的城池伤害 +${SIEGE_ORDER_BONUS}。`,
    effect: { kind: "cityDamageBonus", amount: SIEGE_ORDER_BONUS },
  },
  {
    id: "布防",
    copies: 2,
    tags: ["守"],
    targetDomain: "one-city",
    text: `指定一座城池，其下次受到的城池伤害 −${FORTIFY_REDUCTION}。`,
    effect: { kind: "fortify", amount: FORTIFY_REDUCTION },
  },
  {
    id: "修缮",
    copies: 2,
    tags: ["守"],
    targetDomain: "one-city",
    text: `指定一座城池，恢复其 ${CITY_MEND_DEFENSE} 点防御值。`,
    effect: { kind: "cityDefenseRecovery", amount: CITY_MEND_DEFENSE, maxDistance: null },
  },
  {
    id: "驰援",
    copies: 2,
    tags: ["守"],
    targetDomain: "one-city",
    text: `指定 ${REINFORCE_RANGE} 格以内一座城池，恢复其 ${REINFORCE_DEFENSE} 点防御值。`,
    effect: {
      kind: "cityDefenseRecovery",
      amount: REINFORCE_DEFENSE,
      maxDistance: REINFORCE_RANGE,
    },
  },
  {
    id: "净化",
    copies: 2,
    tags: ["守"],
    targetDomain: "one-city",
    text: "指定一座城池，移除其所有异常状态。",
    effect: { kind: "purify" },
  },
];

/** 纯反应牌判定(#281 单源):reaction 域 = 只在反应窗打出,不经出牌阶段(反识破链环
 *  的公开宣布在 reaction-window 链环窗,#571 ADR-0060,不经出牌通道)。
 *  choices(出牌阶段灰置「唯反应」)、bot(反应决策)与引擎挂点共用此判定。 */
export function isReactionCard(def: JinnangCardDef): boolean {
  return def.targetDomain === "reaction";
}

/** 起手发牌张数:进 Playing 前座位序各发。 */
export const JINNANG_STARTING_HAND = 1;
export const JINNANG_TURN_DRAW = 1;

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
