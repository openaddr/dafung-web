// 组件收口:器物级图文行册直接用 Base UI Button 行为层；详情沿用 PileShell。
// 珍宝签(#1445):左画心、中名称与全文、右品级与指导价。目录按品级升序、同级
// 目录序陈列；详情叠层打开期间列表保持挂载，返回继续原位置。画心与价格消费单源。
import { useState } from "react";
import { Button } from "@base-ui/react/button";
import { guidePriceOf, type TreasureDef } from "@dafung/core/engine/treasures";
import { formatMoney } from "@dafung/core/engine/money";
import { TreasureArt } from "@app/components/card/TreasureArt";
import { TREASURE_CATALOG } from "@app/components/card/treasure-catalog";
import { PileShell } from "@app/screens/game/PileModal";
import { MANUAL_TID } from "./testids";

/** 珍宝大档详情体:画心大图(金框双线语义=漆金描边衬纸)+ 右列品级角标/指导价/描述。 */
function TreasureDetailBody({ treasure }: { treasure: TreasureDef }) {
  const { name, level, desc } = treasure;
  return (
    <div className="flex items-start justify-center gap-5 py-1">
      <span className="manual-treasure-art manual-treasure-art-detail">
        <TreasureArt treasure={treasure} alt={`${name}画心`} />
      </span>
      <div className="flex min-w-0 max-w-[300px] flex-col gap-3 pt-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {/* 品级角标:斜章制式(ManualModal「册」印同法),数字 tabular */}
          <span className="inline-flex rotate-[2.5deg] items-baseline gap-1.5 rounded-[3px] border border-gold/45 bg-[color-mix(in_srgb,var(--color-lacquer-gold)_22%,var(--color-bg-deep))] px-2 py-0.5 font-brush text-[15px] tracking-[0.1em] text-paper">
            品级
            <i className="not-italic text-[17px] font-variant-numeric tabular-nums">{level}</i>
          </span>
          <span className="text-[15px] font-variant-numeric tabular-nums text-[var(--color-money)]">
            指导价 {formatMoney(guidePriceOf(level))}
          </span>
        </div>
        {desc != null && <p className="m-0 text-[13.5px] leading-[1.85] text-paper-dim">{desc}</p>}
      </div>
    </div>
  );
}

/** 珍宝签:全目录图文行册 + 大档详情叠层。 */
export default function ManualTreasuresTab() {
  const [detailId, setDetailId] = useState<string | null>(null);
  const detail = detailId != null ? TREASURE_CATALOG.find((t) => t.id === detailId) : null;
  return (
    <>
      <p className="mb-2 text-sm text-paper-dim">
        公道买卖按指导价出售，获受理后未满级的城池升一级。升级不恢复防御值，超过新上限的部分舍去。坐地起价不升级。
      </p>
      <p className="mb-2 text-sm text-paper-dim">
        访客付清后才交货收款。清算期间珍宝由系统托管。若访客破产，交易未成交，珍宝回到牌堆。城主收取余银，城池保留已升的等级。
      </p>
      <div className="manual-treasure-rows">
        {TREASURE_CATALOG.map((t) => (
          <Button
            key={t.id}
            data-testid={MANUAL_TID.card(t.id)}
            onClick={() => setDetailId(t.id)}
            className="manual-treasure-row"
          >
            <span className="manual-treasure-art">
              <TreasureArt treasure={t} />
            </span>
            <span className="manual-treasure-copy">
              <span className="manual-treasure-name">{t.name}</span>
              {t.desc != null && <span className="manual-treasure-desc">{t.desc}</span>}
            </span>
            <span className="manual-treasure-value">
              <span className="manual-treasure-grade">品级 {t.level}</span>
              <span className="manual-treasure-price">
                <span className="sr-only">指导价</span>
                {formatMoney(guidePriceOf(t.level))}
              </span>
            </span>
          </Button>
        ))}
      </div>
      {detail != null && (
        <PileShell
          title={detail.name}
          seal="宝"
          sub="手册 · 珍宝"
          testid={MANUAL_TID.detail(detail.id)}
          onClose={() => setDetailId(null)}
        >
          <TreasureDetailBody treasure={detail} />
        </PileShell>
      )}
    </>
  );
}
