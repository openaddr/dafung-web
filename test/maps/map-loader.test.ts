import { describe, it, expect } from "bun:test";
import { loadMap } from "@dafung/core/engine/board-loader";
import guanzhongData from "../../packages/core/maps/guanzhong.json";

describe("地图加载器(合法)", () => {
  it("内置三国地图加载成功", () => {
    const m = loadMap(guanzhongData);
    expect(m.board.count).toBe(m.tiles.length);
    expect(m.targetNetWorth).toBe(guanzhongData.targetNetWorth);
    expect(m.startingCash).toBe(5000);
    expect(m.catalog.get("prop-changan")?.purchasePrice).toBe(4800); // ADR-0041 回调:长安=名城 48 档
    expect(m.catalog.get("prop-changan")?.tier).toBe("名"); // ADR-0042:tier 显式注入 PropertyDef
  });

  it("关中图四行六列排满，沿环道每步只进相邻行或列，共转弯八次", () => {
    const { board } = loadMap(guanzhongData);
    const columns = [...new Set(board.tiles.map((t) => t.position.x))].sort((a, b) => a - b);
    const rows = [...new Set(board.tiles.map((t) => t.position.y))].sort((a, b) => a - b);
    expect(columns).toHaveLength(6);
    expect(rows).toHaveLength(4);
    expect(board.count).toBe(columns.length * rows.length);
    const horizontal = board.tiles.map(({ index, name, position }) => {
      const next = board.positionOf(board.next(index));
      const dx = Math.abs(columns.indexOf(position.x) - columns.indexOf(next.x));
      const dy = Math.abs(rows.indexOf(position.y) - rows.indexOf(next.y));
      expect(dx + dy, `从${name}出发的驿道`).toBe(1);
      return dx === 1;
    });
    expect(horizontal.filter((edge, i) => edge !== horizontal[board.next(i)])).toHaveLength(8);
  });
});

describe("地图校验(非法应抛可读错误)", () => {
  const base = () => JSON.parse(JSON.stringify(guanzhongData));

  it("版本不符", () => {
    const d = base();
    d.version = 99;
    expect(() => loadMap(d)).toThrow(/版本/);
  });
  it("tiles 为空", () => {
    const d = base();
    d.tiles = [];
    expect(() => loadMap(d)).toThrow(/tiles 为空/);
  });
  it("坐标完全重叠", () => {
    const d = base();
    d.tiles[1].pos = [...d.tiles[0].pos];
    expect(() => loadMap(d)).toThrow(/重叠/);
  });
  it("坐标过近(不足 MIN_TILE_DIST)", () => {
    const d = base();
    d.tiles[1].pos = [d.tiles[0].pos[0] + 10, d.tiles[0].pos[1]]; // 距离 10 < 80
    expect(() => loadMap(d)).toThrow(/重叠/);
  });
  it("首城横坐标为字符串，指出对应城格和坐标位置", () => {
    const d = base();
    d.tiles[0].pos[0] = "bad-x";
    expect(() => loadMap(d)).toThrow(/第 1 格 pos\[0\].*有限数/);
  });
  it("首城购价为字符串，指出对应城格和 price", () => {
    const d = base();
    d.tiles[0].price = "500";
    expect(() => loadMap(d)).toThrow(/第 1 城 price.*有限非负数/);
  });
  it("首城显式写入空格型，指出对应城格和 type", () => {
    const d = base();
    d.tiles[0].type = null;
    expect(() => loadMap(d)).toThrow(/第 1 格 type/);
  });
  it("首城编号为数字，指出对应城格和 id", () => {
    const d = base();
    d.tiles[0].id = 42;
    expect(() => loadMap(d)).toThrow(/第 1 格 id.*非空字符串/);
  });
  it("价格为负", () => {
    const d = base();
    d.tiles[0].price = -1;
    expect(() => loadMap(d)).toThrow(/第 1 城 price.*有限非负数/);
  });
  it("城缺 tradeAdd(坐地起价逐城必配,零兜底)", () => {
    const d = base();
    delete d.tiles[0].tradeAdd;
    expect(() => loadMap(d)).toThrow(/tradeAdd/);
  });
  it("城 tradeMult 长度与等级数不符(越界等级会静默换公式,当场拒绝)", () => {
    const d = base();
    d.tiles[0].tradeMult = [2, 4];
    expect(() => loadMap(d)).toThrow(/tradeMult/);
  });
  it("缺 maxLevel(等级上限逐图必配)", () => {
    const d = base();
    delete d.maxLevel;
    expect(() => loadMap(d)).toThrow(/maxLevel/);
  });
  it("缺顶层 resupply(地图级都城补给必配,固定值)", () => {
    const d = base();
    delete d.resupply;
    expect(() => loadMap(d)).toThrow(/resupply/);
  });
  it("城缺 price(免费城须显式写 0,不再默认 0)", () => {
    const d = base();
    delete d.tiles[0].price;
    expect(() => loadMap(d)).toThrow(/price/);
  });
  it("城缺 buildCost(建城费必配,不再默认 0)", () => {
    const d = base();
    delete d.tiles[0].buildCost;
    expect(() => loadMap(d)).toThrow(/buildCost/);
  });
  it("城缺 group(区域分组必配,不再默认 z)", () => {
    const d = base();
    delete d.tiles[0].group;
    expect(() => loadMap(d)).toThrow(/group/);
  });
  it("城缺 tier(城池档位逐城必配,ADR-0042 显式化,零兜底)", () => {
    const d = base();
    delete d.tiles[0].tier;
    expect(() => loadMap(d)).toThrow(/tier/);
  });
  it("城 tier 非法值(白名单县/郡/奇/名,不按数值形状反推档位)", () => {
    const d = base();
    d.tiles[0].tier = "都";
    expect(() => loadMap(d)).toThrow(/tier/);
  });
});
