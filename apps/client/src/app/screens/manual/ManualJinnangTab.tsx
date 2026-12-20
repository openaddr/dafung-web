// 手册只列目录总数。持有量和牌库余量分别在对局的锦囊签和牌库窗口显示。
import { useState } from "react";
import { JINNANG_CARDS, jinnangCardOf } from "@dafung/core/engine/jinnang";
import { JinnangCardFace, JinnangCardDetail } from "@app/components/card/JinnangCardFace";
import { JINNANG_FAMILY } from "@app/components/card/jinnang-face-data";
import { SelectableFaceButton } from "@app/components/card/SelectableFaceButton";
import { PileShell } from "@app/screens/game/PileModal";
import { MANUAL_TID } from "./testids";

/** 锦囊签:全目录标准档网格 + 单卡详情叠层(spec #1069 决议⑤)。 */
export default function ManualJinnangTab() {
  const [detailId, setDetailId] = useState<string | null>(null);
  const detail = detailId != null ? jinnangCardOf(detailId) : null;
  return (
    <>
      <div className="flex flex-wrap justify-center gap-3">
        {JINNANG_CARDS.map((def) => (
          <SelectableFaceButton
            key={def.id}
            data-testid={MANUAL_TID.card(def.id)}
            aria-label={`${def.id} · 目录共 ${def.copies} 张`}
            onClick={() => setDetailId(def.id)}
          >
            <JinnangCardFace cardId={def.id} />
          </SelectableFaceButton>
        ))}
      </div>
      {detail != null && (
        <PileShell
          title={detail.id}
          seal={JINNANG_FAMILY[detail.tags[0]].label}
          sub="手册 · 锦囊"
          testid={MANUAL_TID.detail(detail.id)}
          onClose={() => setDetailId(null)}
        >
          <div className="flex justify-center py-1">
            <JinnangCardDetail cardId={detail.id} />
          </div>
        </PileShell>
      )}
    </>
  );
}
