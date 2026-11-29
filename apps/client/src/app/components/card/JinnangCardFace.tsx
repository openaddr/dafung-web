// 手册竖笺、对局锦囊和详情共用目录与画心。牌面为纯展示，点选和查阅由外层控件负责。
import type { ComponentProps, HTMLAttributes } from "react";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { jinnangAliasSplit, JINNANG_FAMILY, JINNANG_TARGET_LABEL } from "./jinnang-face-data";
import { JINNANG_STORY_ART } from "./jinnang-art";
import { MatchCardAtlasArt, MatchCardFrame } from "./MatchCardFrame";
import "./jinnang-card.css";

/** 牌面和详情按同一目录 id 取画心，画框裁切由各处样式负责。 */
function JinnangArt({ cardId }: { cardId: string }) {
  const story = JINNANG_STORY_ART.get(cardId);
  if (story === undefined) throw new Error(`锦囊缺少画心:${cardId}`);
  if ("column" in story) return <MatchCardAtlasArt {...story} />;
  return <img className="jinnang-story-art" src={story.src} alt={story.alt} draggable={false} />;
}

type MatchJinnangCardFaceProps = Omit<
  ComponentProps<typeof MatchCardFrame>,
  "name" | "art" | "corner"
> & {
  cardId: string;
};

export function MatchJinnangCardFace({ cardId, ...props }: MatchJinnangCardFaceProps) {
  const card = jinnangCardOf(cardId);
  return (
    <MatchCardFrame
      {...props}
      name={card.id}
      art={<JinnangArt cardId={card.id} />}
      corner={card.tags.map((tag) => JINNANG_FAMILY[tag].label).join("·")}
    />
  );
}

interface JinnangCardFaceProps extends HTMLAttributes<HTMLDivElement> {
  cardId: string;
}

/** 手册牌面以笺头、标签章、金框画心和笺脚陈列，外层可挂入牌库张数。 */
export function JinnangCardFace({ cardId, className, children, ...rest }: JinnangCardFaceProps) {
  const def = jinnangCardOf(cardId); // 未知 id 引擎抛错(目录外牌不允许存在),不兜底
  const fam = JINNANG_FAMILY[def.tags[0]];
  const classes = ["jinnang-card", fam.faceClass, className].filter(Boolean).join(" ");
  return (
    <div className={classes} {...rest}>
      <div className="tou">
        <span className="jie" />
        {/* 完整目录 id。长牌名降档，超出笺头文字区时折行。 */}
        <span className={def.id.length > 3 ? "ming long" : "ming"}>{def.id}</span>
      </div>
      {/* 次枚标签章按章数向上收叠，给画心留出空间。 */}
      <div className="zhang" style={{ ["--zhang-n" as string]: def.tags.length }}>
        {def.tags.map((t) => (
          <span key={t} className="seal">
            {JINNANG_FAMILY[t].label}
          </span>
        ))}
      </div>
      <div className="yang">
        <JinnangArt cardId={def.id} />
      </div>
      <div className="jiao">{jinnangAliasSplit(def.text).body}</div>
      {children}
    </div>
  );
}

interface JinnangCardDetailProps {
  cardId: string;
  presentation?: "catalog" | "match";
  className?: string;
  unavailableReason?: string;
}

/** 详情内容面板的画心与全文并列，外层弹窗仍负责滚动、触达和关闭。 */
export function JinnangCardDetail({
  cardId,
  presentation = "catalog",
  className,
  unavailableReason,
}: JinnangCardDetailProps) {
  const def = jinnangCardOf(cardId);
  return (
    <div className={["jinnang-detail", className ?? ""].filter(Boolean).join(" ")}>
      <div className="dt-ming">{def.id}</div>
      <div className="dt-row">
        {def.tags.map((t) => (
          <span key={t} className="seal">
            {JINNANG_FAMILY[t].label}
          </span>
        ))}
        <span className="dt-meta">
          {JINNANG_TARGET_LABEL[def.targetDomain]} · 牌库 {def.copies} 张
        </span>
      </div>
      <div className="dt-body">
        {presentation === "match" ? (
          <MatchJinnangCardFace cardId={def.id} size="detail" />
        ) : (
          <div className="dt-art">
            <JinnangArt cardId={def.id} />
          </div>
        )}
        <div>
          <p className="dt-text">{def.text}</p>
          {unavailableReason !== undefined && <p className="dt-reason">{unavailableReason}</p>}
        </div>
      </div>
    </div>
  );
}
