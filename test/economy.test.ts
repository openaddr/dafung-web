import { describe, it, expect } from "bun:test";
import { loadMap } from "@dafung/core/engine/board-loader";
import { buy, upgrade, sellValueOf } from "@dafung/core/engine/economy";
import { createPlayer } from "@dafung/core/engine/player";
import guanzhongData from "../packages/core/maps/guanzhong.json";

const { catalog } = loadMap(guanzhongData);

const changan = catalog.get("prop-changan")!;

function mk(cash = 10000) {
  return createPlayer({
    id: "p",
    name: "A",
    guohao: "魏",
    colorIndex: 0,
    isBot: false,
    startingCash: cash,
  });
}

describe("地产交易", () => {
  it("购买:扣现金、获 1 级城池", () => {
    const p = mk();
    const r = buy(p, changan);
    expect(r.status).toBe("Ok");
    expect(p.cash).toBe(7200);
    expect(p.properties).toHaveLength(1);
    expect(p.properties[0].level).toBe(1);
  });

  it("现金不足拒绝购买", () => {
    const p = mk(2799);
    expect(buy(p, changan).status).toBe("InsufficientFunds");
    expect(p.cash).toBe(2799);
    expect(p.properties).toHaveLength(0);
  });

  it("升级:免费,L+1(无升级费)", () => {
    const p = mk();
    buy(p, changan);
    const r = upgrade(p, changan);
    expect(r.status).toBe("Ok");
    if (r.status === "Ok") expect(r.newLevel).toBe(2); // 判别联合:Ok 恒带 newLevel
    expect(p.cash).toBe(7200); // 升级免费,现金不变
  });

  it("满级拒绝升级(已达 4 级)", () => {
    const p = mk(100000);
    buy(p, changan);
    upgrade(p, changan); // Lv2
    upgrade(p, changan); // Lv3
    upgrade(p, changan); // Lv4
    expect(upgrade(p, changan).status).toBe("AlreadyMaxLevel");
    expect(p.properties[0].level).toBe(4);
    expect(changan.valueByLevel).toHaveLength(4);
  });

  it("变卖价 = valueByLevel 逐档显式定义(#671 正名,旧称城池价值)", () => {
    const p = mk(100000);
    buy(p, changan);
    expect(sellValueOf(changan, 1)).toBe(1400);
    expect(sellValueOf(changan, 2)).toBe(1960);
    expect(sellValueOf(changan, 3)).toBe(2520);
    expect(sellValueOf(changan, 4)).toBe(3080);
  });
});
