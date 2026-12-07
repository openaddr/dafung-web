// 购地、城防升级与城池详情共用的等级表。
import { capitalSupplyAmountOf } from "@dafung/core/engine/city-income";
import { INITIAL_CITY_LEVEL } from "@dafung/core/engine/constants";
import { cityTradeTermsOf } from "@dafung/core/engine/economy";
import { formatMoney } from "@dafung/core/engine/money";

export interface ValueTableProperty {
  maxLevel: number;
  valueByLevel: number[];
  tradeMult: number[];
  tradeAdd: number[];
  resupply: number;
}

export function ValueTable({
  property,
  second,
  highlight,
}: {
  property: ValueTableProperty;
  /** 末列显示非都城的变卖价或都城的补给。 */
  second: "sell" | "supply";
  /** #92:命中的城池等级与角标文案;等级越界(如满级时的「下一档」)则自然无命中行。 */
  highlight?: { level: number; label: string };
}) {
  return (
    <div className="mx-auto mb-3 max-w-[560px] overflow-hidden rounded-[3px] border border-gold/25 text-sm">
      <div className="flex bg-panel-hi/60 font-brush text-paper">
        <span className="flex-1 px-2 py-1">等级</span>
        <span className="flex-1 px-2 py-1 text-right">交易加成</span>
        <span className="flex-1 px-2 py-1 text-right">
          {second === "supply" ? "都城补给" : "变卖价"}
        </span>
      </div>
      {property.valueByLevel.map((value, i) => {
        const level = i + INITIAL_CITY_LEVEL;
        const { multiplier, addition } = cityTradeTermsOf(property, level);
        const hit = highlight?.level === level;
        return (
          <div
            key={level}
            className={
              "flex border-t border-gold/15 text-paper-dim" +
              (hit ? " bg-[rgba(200,161,58,0.14)] border-l-2 border-l-gold text-paper" : "")
            }
          >
            <span className="flex-1 px-2 py-1">Lv.{level}</span>
            <span className="flex-1 px-2 py-1 text-right text-paper tabular-nums">
              ×{multiplier} +{formatMoney(addition)}
            </span>
            <span className="flex-1 px-2 py-1 text-right text-paper tabular-nums">
              {formatMoney(second === "supply" ? capitalSupplyAmountOf(property, level) : value)}
            </span>
            {hit && (
              <span className="self-center pr-2 whitespace-nowrap font-deco text-[10px] text-gold-deep">
                {highlight.label}
              </span>
            )}
          </div>
        );
      })}
      {/* 口径小字:主列两参数是坐地要价公式的可变部分(对齐名下城池清单的列底注) */}
      <div className="border-t border-gold/15 px-2 py-1 text-center font-wenkai text-[11.5px] text-paper-dim">
        坐地要价 = 指导价 × 系数 + 加成
      </div>
    </div>
  );
}
