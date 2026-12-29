// 手册竖笺、对局锦囊和详情共用目录与画心。牌面为纯展示，点选和查阅由外层控件负责。
import type { ComponentProps } from "react";
import { jinnangCardOf, playedCardId, type JinnangCardDef } from "@dafung/core/engine/jinnang";
import { jinnangText } from "@dafung/core/engine/trend-range";
import { useGameStore } from "@app/store/gameStore";
import { JINNANG_FAMILY, JINNANG_TARGET_LABEL } from "./jinnang-face-data";
import { JINNANG_STORY_ART } from "./jinnang-art";
import { MatchCardFrame } from "./MatchCardFrame";
import { CardArt } from "./CardArt";

/** 首页手册没有对局，局内选牌和查阅均按本席已知的大势读牌。 */
export function useJinnangTrend() {
  return useGameStore(({ snapshot }) => (snapshot === null ? null : snapshot.trend));
}

export function useJinnangText() {
  const trend = useJinnangTrend();
  return (card: JinnangCardDef) => jinnangText(card, trend);
}

/** 牌面和详情按同一目录 id 取画心，画框裁切由各处样式负责。 */
function JinnangArt({ cardId }: { cardId: string }) {
  const story = JINNANG_STORY_ART.get(cardId);
  if (story === undefined) throw new Error(`锦囊缺少画心:${cardId}`);
  return (
    <CardArt
      {...story}
      className={"column" in story ? undefined : "jinnang-story-art"}
      label={`锦囊「${cardId}」`}
    />
  );
}

type MatchJinnangCardFaceProps = Omit<
  ComponentProps<typeof MatchCardFrame>,
  "name" | "art" | "corner"
> & {
  cardId: string;
  /** 本席妙计草选保留原牌题签，画心与角章按将要打出的锦囊显示。 */
  asCardId?: string;
};

export function MatchJinnangCardFace({ cardId, asCardId, ...props }: MatchJinnangCardFaceProps) {
  const card = jinnangCardOf(playedCardId({ cardId, asCardId }));
  return (
    <MatchCardFrame
      {...props}
      name={cardId}
      data-jinnang={card.id}
      art={<JinnangArt cardId={card.id} />}
      corner={card.tags.map((tag) => JINNANG_FAMILY[tag].label).join("·")}
    />
  );
}

/** 手册笺头并列完整牌名与标签章，笺脚分行显示摘要和目录总数。 */
export function JinnangCardFace({ cardId }: { cardId: string }) {
  const text = useJinnangText();
  const def = jinnangCardOf(cardId); // 未知 id 引擎抛错(目录外牌不允许存在),不兜底
  const fam = JINNANG_FAMILY[def.tags[0]];
  return (
    <div className={`jinnang-card ${fam.faceClass}`}>
      <div className="tou">
        <span className="jie" />
        {/* 完整目录 id。长牌名降档，超出笺头文字区时折行。 */}
        <span className={def.id.length > 3 ? "ming long" : "ming"}>{def.id}</span>
        <div className="zhang">
          {def.tags.map((t) => (
            <span key={t} className="seal">
              {JINNANG_FAMILY[t].label}
            </span>
          ))}
        </div>
      </div>
      <div className="yang">
        <JinnangArt cardId={def.id} />
      </div>
      <div className="jiao">{text(def)}</div>
      <span className="jinnang-copies">目录共 {def.copies} 张</span>
    </div>
  );
}

interface JinnangCardDetailProps {
  cardId: string;
  presentation?: "catalog" | "match";
  unavailableReason?: string;
}

/** 详情内容面板的画心与全文并列，外层弹窗仍负责滚动、触达和关闭。 */
export function JinnangCardDetail({
  cardId,
  presentation = "catalog",
  unavailableReason,
}: JinnangCardDetailProps) {
  const def = jinnangCardOf(cardId);
  const text = useJinnangText();
  return (
    <div className="jinnang-detail">
      {presentation === "catalog" && (
        <>
          <div className="dt-ming">{def.id}</div>
          <div className="dt-row">
            {def.tags.map((t) => (
              <span key={t} className="seal">
                {JINNANG_FAMILY[t].label}
              </span>
            ))}
            <span className="dt-meta">
              {JINNANG_TARGET_LABEL[def.targetDomain]} · 目录共 {def.copies} 张
            </span>
          </div>
        </>
      )}
      <div className="dt-body">
        {presentation === "match" ? (
          <MatchJinnangCardFace cardId={def.id} size="detail" />
        ) : (
          <div className="dt-art">
            <JinnangArt cardId={def.id} />
          </div>
        )}
        <div>
          <p className="dt-text">{text(def)}</p>
          {unavailableReason !== undefined && <p className="dt-reason">{unavailableReason}</p>}
        </div>
      </div>
    </div>
  );
}
