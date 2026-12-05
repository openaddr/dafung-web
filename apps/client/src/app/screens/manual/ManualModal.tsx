// 组件收口：手册沿用受控 Dialog、ScrollArea 和拖动把手，三类目录分别展示技能、锦囊、珍宝。
import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@app/components/ui/dialog";
import { ScrollArea } from "@app/components/ui/scroll-area";
import { DialogDragHandle } from "@app/hooks/use-dialog-drag";
import { RoundClose } from "@app/screens/shared/RoundClose";
import { MANUAL_TID } from "./testids";
import ManualSkillsTab from "./ManualSkillsTab";
import ManualJinnangTab from "./ManualJinnangTab";
import ManualTreasuresTab from "./ManualTreasuresTab";

interface ManualModalProps {
  /** 开合(纯受控)。 */
  open: boolean;
  onClose: () => void;
}

/** 签键(签序=目录序,spec #1069 决议④)。 */
type ManualTabKey = "skills" | "jinnang" | "treasures";

const TABS: ReadonlyArray<{
  key: ManualTabKey;
  label: string;
  tid: string;
}> = [
  { key: "skills", label: "技能", tid: MANUAL_TID.tabSkills },
  { key: "jinnang", label: "锦囊", tid: MANUAL_TID.tabJinnang },
  { key: "treasures", label: "珍宝", tid: MANUAL_TID.tabTreasures },
];

/** 每签独立占位，签间留出空白。选中签上浮 2px 并显示金边。 */
const TAB_CLS =
  "min-h-(--touch-target) min-w-(--touch-target) flex-none rounded-[3px] border px-2.5 py-1 font-brush text-[15px] sm:px-3.5 " +
  "tracking-[0.2em] transition-[border-color,color,background-color,transform,box-shadow] " +
  "duration-[var(--dur-fast)] ease-[var(--ease-out)]";

/** 手册大弹层(#1069 决议③/⑥:入口钮与题名同名「手册」)。 */
export function ManualModal({ open, onClose }: ManualModalProps) {
  const [tab, setTab] = useState<ManualTabKey>("skills");
  if (!open) return null;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent
        data-testid={MANUAL_TID.modal}
        aria-label="手册"
        /* 挂载不夺焦(PileShell 同款):只读浮层,焦点留在入口笺钮上 */
        initialFocus={false}
        className="top-[calc((100dvh_+_24px)/2)] h-[min(max-content,calc(100dvh-64px))] max-h-[calc(100dvh-64px)] w-[min(940px,94vw)] px-5 py-4"
      >
        <div data-testid={MANUAL_TID.screen} className="flex min-h-0 flex-1 flex-col">
          {/* 题名行兼拖动把手(#674):行内 X 钮自带豁免(起点命中按钮不启动拖) */}
          <DialogDragHandle
            className="flex min-h-(--touch-dialog-control) flex-none items-center gap-4 border-b border-gold/30 pr-12 pb-2.5"
            testid={MANUAL_TID.dragHandle}
          >
            {/* 可达名:题名即 DialogTitle(视觉/读屏同一节点);朱印单字「册」随题名右落 */}
            <DialogTitle className="text-[24px] leading-none tracking-[0.1em]">
              手册
              <span
                aria-hidden="true"
                className="ml-1.5 inline-grid h-[21px] w-[21px] rotate-[2.5deg] place-items-center rounded-[3px] align-[3px] bg-[color-mix(in_srgb,var(--color-danger)_62%,var(--color-bg-deep))] text-[13px] text-paper"
              >
                册
              </span>
            </DialogTitle>
            <RoundClose testid={MANUAL_TID.close} />
          </DialogDragHandle>
          {/* 分类行(钉住不随滚):选中态=金描边+上浮,无文字标牌(§4.6) */}
          <div
            role="tablist"
            aria-label="手册分类"
            className="mt-3 flex flex-none flex-wrap items-center justify-center gap-2"
          >
            {TABS.map((t) => {
              const selected = t.key === tab;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={t.tid}
                  onClick={() => setTab(t.key)}
                  className={
                    TAB_CLS +
                    (selected
                      ? " -translate-y-0.5 border-gold-bright bg-panel-hi/60 text-paper shadow-[0_3px_10px_rgba(0,0,0,0.35)]"
                      : " border-transparent text-paper-dim ")
                  }
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          <ScrollArea data-testid={MANUAL_TID.body} className="mt-3 min-h-0 flex-1">
            {tab === "skills" && <ManualSkillsTab />}
            {tab === "jinnang" && <ManualJinnangTab />}
            {tab === "treasures" && <ManualTreasuresTab />}
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
  );
}
