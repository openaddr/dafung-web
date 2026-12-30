import { formatMoney } from "@dafung/core/engine/money";
import type { FinalSeatStatistics } from "@dafung/core/engine/match-statistics";

export type StatisticsCategory = "economy" | "city" | "cards";
type Unit = "两" | "点" | "次" | "座" | "张";
export type StatisticsMetric<Key extends string = string> = readonly [
  key: Key,
  label: string,
  unit: Unit,
];

export const STATISTICS_CATEGORIES = {
  economy: {
    label: "经济",
    panels: [
      {
        label: "银两收支",
        metrics: [
          ["cash", "终局现金", "两"],
          ["startingCash", "开局现金", "两"],
          ["earned", "累计收入", "两"],
          ["spent", "累计支出", "两"],
        ],
      },
      {
        label: "收入来源",
        metrics: [
          ["city", "守城收益", "两"],
          ["supply", "都城补给", "两"],
          ["trade", "珍宝成交", "两"],
          ["siege", "攻城奖励", "两"],
          ["other", "其他收入", "两"],
        ],
      },
    ],
  },
  city: {
    label: "城池",
    panels: [
      {
        label: "进攻与占领",
        metrics: [
          ["dealt", "造成城防伤害", "点"],
          ["downgraded", "造成降级", "次"],
          ["breached", "打出攻陷一击", "次"],
          ["captured", "接管城池", "座"],
          ["bought", "购入城池", "座"],
        ],
      },
      {
        label: "防守",
        metrics: [
          ["taken", "承受城防伤害", "点"],
          ["repaired", "修复城防", "点"],
          ["blocked", "护盾吸收", "点"],
          ["lost", "失去城池", "座"],
        ],
      },
    ],
  },
  cards: {
    label: "锦囊",
    panels: [
      {
        label: "锦囊来源",
        metrics: [
          ["drawn", "摸牌阶段", "张"],
          ["exchanged", "制衡换入", "张"],
          ["bonus", "额外获得", "张"],
          ["starting", "起手锦囊", "张"],
          ["missedDraw", "跳过摸牌", "次"],
        ],
      },
      {
        label: "出牌与应答",
        metrics: [
          ["played", "打出锦囊", "张"],
          ["voided", "出牌被识破", "张"],
          ["countered", "成功识破", "次"],
          ["intercepted", "拦停对手", "次"],
        ],
      },
    ],
  },
} satisfies {
  [K in StatisticsCategory]: {
    label: string;
    panels: readonly {
      label: string;
      metrics: readonly StatisticsMetric<keyof FinalSeatStatistics[K] & string>[];
    }[];
  };
};

export function statisticValue(
  statistics: FinalSeatStatistics,
  category: StatisticsCategory,
  key: string,
): number {
  const values: Readonly<Record<string, number>> = statistics[category];
  const value = values[key];
  if (value === undefined) throw new Error(`对局统计缺少指标 ${category}/${key}`);
  return value;
}

export function formatStatistic(value: number, unit: Unit): string {
  return unit === "两" ? formatMoney(value) : `${value} ${unit}`;
}
