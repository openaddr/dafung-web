// 手册按主动、触发和常驻分类展示已登记的技能与完整效果。
import type { ActiveSkillDef, SkillDef } from "@dafung/core/engine/skills";
import { SKILLS, isActiveSkill, isStaticSkill, isTriggerSkill } from "@dafung/core/engine/skills";
import type { GameMoment } from "@dafung/core/engine/timing";

/** 主动技目标域中文(§4.8 最短名词;口径随 core/skills.ts ActiveSkillDef.target 注释)。 */
const ACTIVE_TARGET_LABEL: Record<ActiveSkillDef["target"], string> = {
  none: "无目标",
  other: "一名其他诸侯",
  any: "任一诸侯(含己)",
  city: "一座合法城(射程内)", // #1388 T2 城目标域(火攻定向化)
};

/** 时机中文短名(被动技小注;全集 Record,编译期穷尽)。 */
const MOMENT_LABEL: Record<GameMoment, string> = {
  // 生命周期
  GameStart: "对局开始",
  SetupComplete: "选都完成",
  GameOver: "终局判定",
  // 回合与轮
  TurnStart: "回合开始",
  TurnEnd: "回合结束",
  RoundStart: "轮首",
  RoundEnd: "轮末",
  // 掷骰与行军
  BeforeMarch: "行军前",
  BeforeRoll: "掷骰前",
  DieRolled: "掷骰后",
  AfterMarch: "行军后",
  // 落格与路径
  CapitalHalt: "驻跸",
  LandedOnProperty: "落他人城",
  PassedPlayer: "途经他人",
  MarchPassedCity: "途经城池",
  // 城池
  PropertyBought: "购城后",
  PropertyUpgraded: "城升级后",
  PropertyDemolished: "城受损",
  PropertyLost: "失城后",
  // 珍宝与锦囊
  TreasureGained: "得宝后",
  TreasureSold: "售宝后",
  TreasureLost: "失宝后",
  TradeSettled: "交涉成交",
  JinnangGained: "得锦囊后",
  PeekApplied: "窥探生效",
  JinnangAnnounced: "锦囊宣布",
  // 玩家状态
  CashGained: "得银",
  CashLost: "失银",
  TurnSkipImposed: "被跳回合",
  StaminaLoss: "体力损耗", // #1377 放逐攒怒挂点(枚举新增的编译期穷尽项,标签随族)
  // 破产与终局
  PlayerBankrupt: "破产出局",
  AssetsSeized: "资产被收",
  BankruptcySettle: "破产变卖",
};

/** 类型章(主动/被动):主动=漆金系(卷轴金语义),被动=淡墨系。 */
const TYPE_CLS = (active: boolean) =>
  `flex-none rounded-[3px] border px-1.5 py-px text-[11px] leading-[1.6] tracking-[0.15em] ${
    active ? "border-gold/55 text-gold" : "border-paper-dim/45 text-paper-dim"
  }`;

function SkillRow({ skill }: { skill: SkillDef }) {
  const active = isActiveSkill(skill);
  return (
    <div className="rounded-[3px] border border-transparent bg-[color-mix(in_srgb,var(--color-paper-hi)_55%,transparent)] px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span className={TYPE_CLS(active)}>{active ? "主动" : "被动"}</span>
        <span className="font-brush text-[15px] tracking-[0.1em] text-paper">{skill.name}</span>
        <span className="ml-auto text-[12px] text-paper-dim">
          {active
            ? `冷却 ${skill.cooldown} 轮 · ${ACTIVE_TARGET_LABEL[skill.target]}`
            : isTriggerSkill(skill)
              ? `时机 · ${MOMENT_LABEL[skill.when]}`
              : "恒常生效"}
        </span>
      </div>
      <div className="mt-1 text-[13px] leading-[1.7] text-paper">{skill.desc}</div>
    </div>
  );
}

/** 技能签:全量直读,无详情层(spec #1069 决议⑤)。主动在前、被动次之、静态被动收尾
 *  (各自保持技表目录序)。 */
export default function ManualSkillsTab() {
  const rows = [
    ...SKILLS.filter(isActiveSkill),
    ...SKILLS.filter(isTriggerSkill),
    ...SKILLS.filter(isStaticSkill),
  ];
  return (
    <div className="mx-auto flex w-[min(720px,94%)] flex-col gap-2.5 pb-2">
      {rows.map((s) => (
        <SkillRow key={s.id} skill={s} />
      ))}
    </div>
  );
}
