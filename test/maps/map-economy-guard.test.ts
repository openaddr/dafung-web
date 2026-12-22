// 内置图按城档核对统一城价、交易加成和变卖价，同时锁定城池数量与开局参数。
import { describe, it, expect } from "bun:test";
import { loadMap } from "@dafung/core/engine/board-loader";
import type { CityTier } from "@dafung/core/engine/economy";
import { TREASURE_PRICE } from "@dafung/core/engine/treasures";
import zhongyuanData from "../../packages/core/maps/zhongyuan.json";
import guanzhongData from "../../packages/core/maps/guanzhong.json";

/** 变卖价依次为购入价的 50%、70%、90%、110%。 */
const STANDARD: Record<
  CityTier,
  {
    price: number;
    tradeMult: number[];
    tradeAdd: number[];
    valueByLevel: number[];
  }
> = {
  县: {
    price: 1800,
    tradeMult: [1, 1, 1, 1],
    tradeAdd: [100, 200, 400, 800],
    valueByLevel: [900, 1260, 1620, 1980],
  },
  郡: {
    price: 2300,
    tradeMult: [1, 1, 1, 1],
    tradeAdd: [200, 400, 800, 1600],
    valueByLevel: [1150, 1610, 2070, 2530],
  },
  奇: {
    price: 2300,
    tradeMult: [2, 3, 4, 7],
    tradeAdd: [0, 0, 0, 0],
    valueByLevel: [1150, 1610, 2070, 2530],
  },
  名: {
    price: 2800,
    tradeMult: [2, 3, 4, 5],
    tradeAdd: [200, 400, 600, 1200],
    valueByLevel: [1400, 1960, 2520, 3080],
  },
};

/** 各图四档城池数量见 ADR-0034 和 ADR-0084。 */
const GUANZHONG_COUNTS: Record<CityTier, number> = { 县: 10, 郡: 8, 奇: 3, 名: 3 };
const ZY_COUNTS: Record<CityTier, number> = { 县: 3, 郡: 2, 奇: 2, 名: 1 };

function checkMap(name: string, data: unknown, counts: Record<CityTier, number>) {
  const m = loadMap(data);
  it(`${name} 的标准局目标、起手现金与都城基础补给`, () => {
    expect(m.targetNetWorth).toBe(15000);
    expect(m.startingCash).toBe(5000);
    for (const p of m.properties) expect(p.resupply, `${p.id} resupply`).toBe(1000);
  });
  it(`${name}:逐城 tier 声明与该档标准曲线对账`, () => {
    expect(m.properties.length).toBe(Object.values(counts).reduce((a, b) => a + b, 0)); // 无城遗漏/多城
    const seen: Record<CityTier, number> = { 县: 0, 郡: 0, 奇: 0, 名: 0 };
    for (const p of m.properties) {
      const std = STANDARD[p.tier];
      expect(p.purchasePrice, `${p.id} price(tier=${p.tier})`).toBe(std.price);
      expect(p.tradeAdd, `${p.id} tradeAdd(tier=${p.tier})`).toEqual(std.tradeAdd);
      expect(p.tradeMult, `${p.id} tradeMult(tier=${p.tier})`).toEqual(std.tradeMult);
      expect(p.valueByLevel, `${p.id} valueByLevel(tier=${p.tier})`).toEqual(std.valueByLevel);
      seen[p.tier] += 1;
    }
    expect(seen, `${name} 各档数量盘子`).toEqual(counts);
  });
}

describe("经济数值守卫(四档城制,ADR-0034;两图同表,ADR-0041;tier 显式对账,ADR-0042)", () => {
  checkMap("guanzhong", guanzhongData, GUANZHONG_COUNTS);
  checkMap("zhongyuan", zhongyuanData, ZY_COUNTS);

  it("地图基础补给按该图最高等级折算时仍须为有限数", () => {
    const map = { ...guanzhongData, resupply: 1.2e308 };
    expect(() => {
      loadMap(map);
    }).toThrow(/resupply.*4 级.*有限数/);

    const maxLevel = 3;
    const limitedMap = loadMap({
      ...map,
      maxLevel,
      tiles: map.tiles.map((tile) => ({
        ...tile,
        valueByLevel: tile.valueByLevel.slice(0, maxLevel),
        tradeAdd: tile.tradeAdd.slice(0, maxLevel),
        tradeMult: tile.tradeMult.slice(0, maxLevel),
      })),
    });
    expect(limitedMap.properties[0].resupply).toBe(1.2e308);
  });

  it("地图起手现金加最高等级的都城补给仍须为有限数", () => {
    const map = {
      ...guanzhongData,
      resupply: 1.1e308,
      targetNetWorth: Number.MAX_VALUE,
      startingCash: 2e307,
    };
    expect(() => {
      loadMap(map);
    }).toThrow(/startingCash.*resupply.*4 级.*有限数/);
    expect(loadMap({ ...map, startingCash: 2e306 }).startingCash).toBe(2e306);
  });

  it("珍宝指导价覆盖 1–7 级", () => {
    expect(TREASURE_PRICE).toEqual({
      1: 100,
      2: 200,
      3: 300,
      4: 400,
      5: 600,
      6: 800,
      7: 1200,
    });
  });
});
