// 起手珍宝发放:统一牌堆 + finishSetup 单池抽取 + 地图必配校验 + 日志。
// 骰流顺序敏感纪律(setup-flow.ts 头注):发放按座位序逐人逐件、每人 count 次 nextFloat,
// 同 seed 构造两次引擎逐人所得必须一致——本文件确定性用例守住它。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { loadMap } from "@dafung/core/engine/board-loader";
import type { MapData } from "@dafung/core/engine/board-loader";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import zhongyuanData from "../packages/core/maps/zhongyuan.json";
import { createTreasureDeck } from "@dafung/core/engine/treasures";

const GUANZHONG = loadMap(guanzhongData);
const ZHONGYUAN = loadMap(zhongyuanData);
const DECK_IDS = createTreasureDeck()
  .map((t) => t.id)
  .sort();

function makeEngine(seed: number, seatCount: number, map = GUANZHONG): GameEngine {
  const cfg: EngineConfig = {
    seats: Array.from({ length: seatCount }, (_, i) => ({ name: `座${i + 1}`, isBot: true })),
    targetNetWorth: map.targetNetWorth,
    startingCash: map.startingCash,
    startingTreasures: map.startingTreasures,
  };
  return new GameEngine(map.board, map.catalog, createDice(seed), cfg);
}

/** 跑完开局三段式(全 bot:beginCapitalSelection + aiSetupStep 连锁,末位选都触发 finishSetup)。 */
function runSetup(e: GameEngine): GameEngine {
  e.beginCapitalSelection();
  let guard = 0;
  while (e.phase === "Setup" && guard++ < 100) {
    const idx = e.currentSetupPlayerIndex;
    if (idx < 0) break;
    e.aiSetupStep();
  }
  return e;
}

describe("统一珍宝牌堆", () => {
  it("发牌前共 84 件，一级起每升一级少 3 件，同级按款分配", () => {
    const deck = createTreasureDeck();
    expect(deck).toHaveLength(84);
    const counts: Record<string, number>[] = Array.from({ length: 7 }, () => ({}));
    for (const { level, name } of deck) {
      const group = counts[level - 1];
      group[name] = (group[name] ?? 0) + 1;
    }
    expect(counts).toEqual([
      { 草帽: 3, 浊酒: 3, 胡饼: 3, 算筹: 2, 蒲扇: 2, 蓑衣: 2, 青梅: 2, 石磨: 2, 豆袋: 2 },
      { 小斛: 18 },
      { 粮册: 15 },
      { 青囊书残卷: 12 },
      { 新鲜的荔枝: 5, 断弦琴: 4 },
      { 带血的诏书: 6 },
      { 传国玉玺: 3 },
    ]);
  });
});

describe("起手珍宝发放(finishSetup 锦囊发牌之后)", () => {
  for (const [name, map] of Object.entries({ 关中: GUANZHONG, 中原: ZHONGYUAN })) {
    it.each([
      [6, 72, 9],
      [8, 68, 5],
    ])(`${name} %i 人每席拿两款一级珍宝，余 %i 件含一级 %i 件`, (seats, total, levelOne) => {
      const e = runSetup(makeEngine(11, seats, map));
      for (const p of e.players) {
        expect(p.treasures.map((t) => t.level)).toEqual([1, 1]);
        expect(p.treasures[0].name).not.toBe(p.treasures[1].name);
      }
      expect(e.treasureDeck).toHaveLength(total);
      expect(e.treasureDeck.filter((t) => t.level === 1)).toHaveLength(levelOne);
      const granted = e.players.flatMap((p) => p.treasures);
      expect([...granted, ...e.treasureDeck].map((t) => t.id).sort()).toEqual(DECK_IDS);
    });
  }

  it("同一种子开局两次，各席获得的起手珍宝一致", () => {
    const a = runSetup(makeEngine(2026, 4));
    const b = runSetup(makeEngine(2026, 4));
    expect(a.players.map((p) => p.treasures.map((t) => t.id))).toEqual(
      b.players.map((p) => p.treasures.map((t) => t.id)),
    );
  });

  it("发放汇总一条 setup 日志,逐人明细与实际持有一致;位置在「群雄起兵」之后", () => {
    const e = runSetup(makeEngine(5, 3));
    const rows = e.log.filter((l) => l.category === "setup" && l.brief.startsWith("起手珍宝:"));
    expect(rows.length).toBe(1);
    const row = rows[0]!;
    const expected = `起手珍宝:${e.players
      .map((p) => `${p.guohao}得 ${p.treasures.map((t) => t.name).join("、")}`)
      .join(";")}`;
    expect(row.brief).toBe(expected);
    const perSeat = JSON.parse(row.detail.replace(/^startingTreasures perSeat=/, ""));
    expect(perSeat).toEqual(e.players.map((p) => p.treasures.map((t) => t.name)));
    const qunxiong = e.log.findIndex((l) => l.brief.startsWith("群雄起兵"));
    expect(e.log.indexOf(row)).toBeGreaterThan(qunxiong);
    // 发放先于 GameStart 时机:对局已开(进入 Playing)且发放日志先于任何回合行
    expect(e.phase).toBe("Playing");
  });

  it("对局开启 header 行补「珍宝 N 件/人」,结构化字段记 startingTreasures", () => {
    const e = runSetup(makeEngine(7, 2));
    const header = e.log[0]!;
    expect(header.category).toBe("header");
    expect(header.brief).toContain(`珍宝 ${e.startingTreasures} 件/人`);
    expect(JSON.parse(header.detail).startingTreasures).toBe(2);
  });

  it("fixture 配 0:整段跳过,玩家珍宝为空、牌堆零扣减", () => {
    const e = runSetup(makeEngine(7, 2, { ...GUANZHONG, startingTreasures: 0 }));
    for (const p of e.players) expect(p.treasures).toEqual([]);
    expect(e.treasureDeck).toHaveLength(DECK_IDS.length);
    expect(e.log[0]!.brief).toContain("珍宝 0 件/人");
    expect(e.log.some((l) => l.brief.startsWith("起手珍宝:"))).toBe(false);
  });

  it("一级珍宝不足时报告实际数量和发放需求", () => {
    const e = makeEngine(3, 8, { ...GUANZHONG, startingTreasures: 3 });
    expect(() => runSetup(e)).toThrow(/起手珍宝池不足:1 级实例 21 件 < 需求 24 件/);
  });
});

describe("地图必配校验(startingTreasures)", () => {
  const base = (): MapData => JSON.parse(JSON.stringify(guanzhongData));

  it("缺字段 fail", () => {
    const d = base();
    delete (d as Partial<MapData>).startingTreasures;
    expect(() => loadMap(d)).toThrow(/startingTreasures/);
  });
  it("非整数 fail", () => {
    const d = base();
    d.startingTreasures = 1.5;
    expect(() => loadMap(d)).toThrow(/startingTreasures/);
  });
  it("负数 fail", () => {
    const d = base();
    d.startingTreasures = -1;
    expect(() => loadMap(d)).toThrow(/startingTreasures/);
  });
});
