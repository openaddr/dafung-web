// 手册名将用金框画心、将章、名带和技能区陈列。外层按钮负责聚焦和打开详情。
// 名将与技能分别按目录 ID 查询。画像缺失时显示姓氏朱印。
// 对局名将与技能牌面共用 Lihui 立绘组件。
import { useState, type HTMLAttributes } from "react";
import { HEROES, type HeroDef } from "@dafung/core/engine/heroes";
import { isActiveSkill, skillById } from "@dafung/core/engine/skills";
import "./hero-card.css";

/** 按名将 id 查目录(目录外 id = 数据 bug,抛错不兜底)。 */
export function heroDefOf(heroId: string): HeroDef {
  const def = HEROES.find((h) => h.id === heroId);
  if (!def) throw new Error(`名将目录外 id:${heroId}(core/heroes.ts HEROES 无此 id)`);
  return def;
}

type HeroCardFaceSize = "detail" | "compact" | "pick";

/** 手册点到技名时，返回技能 ID 供详情定位。 */
export function skillIdFromClick(e: { target: EventTarget | null }): string | null {
  const chip = (e.target as HTMLElement | null)?.closest("[data-skill]");
  return chip?.getAttribute("data-skill") ?? null;
}

interface HeroCardFaceProps extends HTMLAttributes<HTMLDivElement> {
  heroId: string;
  /** 技能区按传入顺序陈列目录中的技能。 */
  skillIds: string[];
  size?: HeroCardFaceSize;
}

/** 金框画心立绘位(#511 B 案):object-cover 裁满画心;空路径/加载失败显「姓氏朱印」
 *  占位(#511 票面口径,显式不静默)。对局技能卡可沿用名将的目录画像。 */
export function Lihui({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !src) {
    return (
      <div className="lihui is-ph">
        <span className="ph-xiang" aria-hidden="true">
          {name.slice(0, 1)}
        </span>
        <span className="ph-hint">画像未至</span>
      </div>
    );
  }
  return (
    <div className="lihui">
      <img src={src} alt={`${name}画像`} onError={() => setFailed(true)} draggable={false} />
    </div>
  );
}

/** 详情档技能区(实授技逐条,#786 双输入):●被动(TriggerSkill.name + 该技 desc 全文)/
 *  ◆主动(ActiveSkillDef.name + 「冷却 N 轮」+ desc 全文),行间虚线分隔。#604 desc
 *  挂技自带——多被动将逐行各印各的,不再共用名将根描述(太史慈双被动重复印字隐患就此修掉)。 */
function SkillRows({ skillIds }: { skillIds: string[] }) {
  return (
    <>
      {skillIds.map(skillById).map((s) => (
        <div className="sk" key={s.id}>
          <div className="shead">
            <i className={isActiveSkill(s) ? "fu fu-dia" : "fu fu-dot"} aria-hidden="true" />
            <span className="sming">{s.name}</span>
            {isActiveSkill(s) && <span className="cd">冷却 {s.cooldown} 轮</span>}
          </div>
          <div className="sdesc">{s.desc}</div>
        </div>
      ))}
    </>
  );
}

/** 技名标签关联技能 ID，手册用它定位详情中的对应条目。 */
function SkillChips({ skillIds }: { skillIds: string[] }) {
  return (
    <div className="bd-row">
      {skillIds.map(skillById).map((s) => (
        <span className="bd" key={s.id} data-skill={s.id}>
          <i className={isActiveSkill(s) ? "fu fu-dia" : "fu fu-dot"} aria-hidden="true" />
          {s.name}
        </span>
      ))}
    </div>
  );
}

/** 名将竖笺，按传入技能显示技数角标和技能区。 */
export function HeroCardFace({
  heroId,
  skillIds,
  size = "detail",
  className,
  children,
  ...rest
}: HeroCardFaceProps) {
  const def = heroDefOf(heroId);
  const ji = skillIds.length;
  const classes = [
    "hface",
    size !== "detail" ? "compact" : "",
    size === "pick" ? "pick" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={classes} {...rest}>
      {/* 金框画心:立绘+技角标(角标锚画心内右下角);带/章挂卡根——画心高度
          随技能区伸缩,竖排名带若锚在画心内会因可用高度不足换列撑宽(2026-10-14
          实拍翻车:名带盖住旁邻签),故 overlay 全部以卡根为定位上下文 */}
      <div className="stage">
        <Lihui src={def.image} name={def.name} />
        {ji > 0 && (
          <span className="j-badge" aria-label={`技能 ${ji} 个`}>
            技<i>{ji}</i>
          </span>
        )}
      </div>
      <span className="j-seal" aria-hidden="true">
        将
      </span>
      <span className="m-name">{def.name}</span>
      <div className="skz">
        {size === "detail" ? <SkillRows skillIds={skillIds} /> : <SkillChips skillIds={skillIds} />}
      </div>
      {children}
    </div>
  );
}
