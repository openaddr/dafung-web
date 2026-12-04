// 招募城与锦囊共用招募抉择，可选将、求书或跳过。
import type { GameEngine } from "./authority";
import type { Player } from "./model";
import { HERO_CAPACITY } from "./constants";
import type { HeroDef } from "./heroes";
import { HEROES } from "./heroes";
import {
  foldSkillBookIntoTreasures,
  grantHeroSlot,
  grantedNamesLine,
  rollGrantedSkills,
  skillBookLearners,
} from "./roster";
import { shuffle } from "./dice";
import { SKILLS } from "./skills";

/** 招募候选行(#787,ADR-0036 预掷明牌):候选将定义 + 生成时掷定的授技子集(按池序)。
 *  卡面亮预掷结果再选将——授技结果直接影响选将决策;resolveHeroPick 落定沿用此结果,
 *  不得重掷(卡面亮的=实际入麾下的)。纯数据,随快照走(决策窗校准快照下行)。 */
export interface HeroOffer {
  def: HeroDef;
  skillIds: string[];
}

export type HeroPick = { index: number } | { action: "seekBook" | "skip" };

/** 有空位时先洗剩余名将池,最多取三位并逐一预掷授技。无候选时仍进入求书或跳过。 */
export function tryRecruitHero(g: GameEngine, mover: Player, cardId: string | null): void {
  const available =
    mover.heroes.length < HERO_CAPACITY ? HEROES.filter((h) => !g.recruitedHeroIds.has(h.id)) : [];
  g.offeredHeroes = shuffle(available, g.dice.nextFloat)
    .slice(0, 3)
    .map((def): HeroOffer => ({
      def,
      skillIds: rollGrantedSkills(def.skillPool, g.dice.nextFloat),
    }));
  g.recruitmentCardId = cardId;
  g.turnPhase = "AwaitingHeroPick";
  g.logEvent(
    "setup",
    mover.guohao,
    `${mover.guohao} 招募`,
    `offerHeroes player=${mover.id} count=${g.offeredHeroes.length} heroes=${g.offeredHeroes.map((h) => h.def.id).join("|")}`,
  );
}

/** 按技表顺序分池,共享技能只计一册。可学池有货时先各半选池,随后抽一册。 */
function seekSkillBook(g: GameEngine, mover: Player): void {
  const learnable: string[] = [];
  const others: string[] = [];
  for (const { id } of SKILLS) {
    const pool = skillBookLearners(mover, id).length > 0 ? learnable : others;
    pool.push(id);
  }
  const pool = learnable.length > 0 && g.dice.nextFloat() < 0.5 ? learnable : others;
  const skillId = pool[Math.floor(g.dice.nextFloat() * pool.length)]!;
  foldSkillBookIntoTreasures(
    g,
    mover,
    skillId,
    null,
    (bookName) => `${mover.guohao} 求得「${bookName}」`,
    "seekBook",
  );
}

/** 招募机会只能结算一次。招募城的固定事件结清后继续交易链。 */
export function resolveHeroPick(g: GameEngine, pick: HeroPick): void {
  if (!g.assertPhase("AwaitingHeroPick", "ResolveHeroPick")) return;
  const mover = g.activePlayer;
  if ("action" in pick) {
    switch (pick.action) {
      case "seekBook":
        seekSkillBook(g, mover);
        break;
      case "skip":
        g.logEvent(
          "setup",
          mover.guohao,
          `${mover.guohao} 跳过招募`,
          `skipHero player=${mover.id}`,
        );
        break;
      default:
        throw new Error("无效的招募操作");
    }
  } else {
    const offer = Number.isInteger(pick.index) ? g.offeredHeroes[pick.index] : undefined;
    if (offer == null) throw new Error("无此招募候选");
    g.logEvent(
      "setup",
      mover.guohao,
      // 浮字文案=已授技口径(#787):授预掷子集的技名串,不再拼接全池被动 desc
      `${mover.guohao} 招募「${offer.def.name}」，授${grantedNamesLine(offer.skillIds)}`,
      `pickHero player=${mover.id} hero=${offer.def.id} skills=${offer.skillIds.join("|")}`,
    );
    // 预掷沿用(#787 契约):候选行上的授技结果原样入槽,此处不重掷
    grantHeroSlot(g, mover, offer.def, offer.skillIds);
  }
  g.offeredHeroes = [];
  if (g.recruitmentCardId !== null) {
    g.recruitmentCardId = null;
    g.settleJinnangExit();
    return;
  }
  if (g.pendingCityEvent) {
    g.turnPhase = "Land";
    g.resolveLanding(); // 固定事件解毕续跑交易链(标记由 resolveLanding 消费即清)
    return;
  }
  g.endTurn();
}
