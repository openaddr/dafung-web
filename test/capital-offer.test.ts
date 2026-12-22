// 选都候选单测:候选生成 / pickCapital 校验 / bot 限定候选 / 快照恢复 / 八人局。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import zhongyuanData from "../packages/core/maps/zhongyuan.json";
import { loadMap } from "@dafung/core/engine/board-loader";

const GUANZHONG = loadMap(guanzhongData);
const ZHONGYUAN = loadMap(zhongyuanData);

function makeEngine(seed: number, seats: SeatConfig[], map = GUANZHONG): GameEngine {
  const cfg: EngineConfig = {
    seats,
    targetNetWorth: 30000,
    startingCash: 10000,
    startingTreasures: 0,
  };
  return new GameEngine(map.board, map.catalog, createDice(seed), cfg);
}

function humans(n: number): SeatConfig[] {
  return Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, isBot: false }));
}

/** 推进到第 stepIndex 位玩家选都轮(全人类座位,不动 rng 之外的状态)。 */
function stepToDraft(e: GameEngine, stepIndex: number): number {
  e.beginCapitalSelection();
  for (let i = 0; i < stepIndex; i++) {
    const idx = e.currentSetupPlayerIndex;
    const cap = e.firstAvailableCapitalIndex();
    if (idx < 0 || cap < 0) throw new Error("setup stalled");
    e.pickCapital(idx, cap);
  }
  return e.currentSetupPlayerIndex;
}

describe("选都三选一:候选生成", () => {
  it("候选恰 3 座、互不重复、不含已选都", () => {
    for (const seed of [1, 7, 42, 2026]) {
      const e = makeEngine(seed, humans(3));
      e.beginCapitalSelection();
      expect(e.offeredCapitals).toHaveLength(3);
      expect(new Set(e.offeredCapitals).size).toBe(3);
      for (const i of e.offeredCapitals) expect(e.takenCapitalIndices.has(i)).toBe(false);
    }
  });

  it("价格三档各一(剩余充足时:候选按城价排序分别落在低/中/高三分位)", () => {
    for (const seed of [1, 3, 5, 9, 11, 13]) {
      const e = makeEngine(seed, humans(2));
      e.beginCapitalSelection();
      // 首轮候选:三座城价应分别来自低/中/高三档(档边界:剩余城按城价三分)
      const costs = e.offeredCapitals
        .map((i) => e.catalog.get(e.board.at(i).propertyId)!.purchasePrice)
        .sort((a, b) => a - b);
      const allCosts = e.board.tiles
        .map((t) => e.catalog.get(t.propertyId)!.purchasePrice)
        .sort((a, b) => a - b);
      const cut1 = allCosts[Math.floor(allCosts.length / 3)];
      const cut2 = allCosts[Math.floor((allCosts.length * 2) / 3)];
      expect(costs[0]).toBeLessThanOrEqual(cut1); // 低档
      expect(costs[1]).toBeGreaterThanOrEqual(cut1); // 中档
      expect(costs[1]).toBeLessThanOrEqual(cut2);
      expect(costs[2]).toBeGreaterThanOrEqual(cut2); // 高档
    }
  });

  it("关中图固定种子的首席候选没有横竖相邻的两城", () => {
    // 选都看固定城心坐标。种子 1 的柴桑和吴郡隔着一个对角，近于两段行距。
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const e = makeEngine(seed, humans(2));
      e.beginCapitalSelection();
      const ts = e.offeredCapitals.map((i) => e.board.at(i));
      for (let a = 0; a < ts.length; a++) {
        for (let b = a + 1; b < ts.length; b++) {
          const d = Math.hypot(
            ts[a].position.x - ts[b].position.x,
            ts[a].position.y - ts[b].position.y,
          );
          expect(d).toBeGreaterThan(380);
        }
      }
    }
  });

  it("关中图八人每席三座候选，整桌恰好展示每座城一次", () => {
    const e = makeEngine(42, humans(8));
    e.beginCapitalSelection();
    const offered: number[] = [];
    for (let i = 0; i < e.players.length; i++) {
      expect(e.offeredCapitals).toHaveLength(3);
      offered.push(...e.offeredCapitals);
      expect(e.pickCapital(e.currentSetupPlayerIndex, e.offeredCapitals[0]).ok).toBe(true);
    }
    expect(offered.sort((a, b) => a - b)).toEqual(e.board.tiles.map((t) => t.index));
    expect(e.phase).toBe("Playing");
  });
});

describe("选都三选一:pickCapital 校验与 bot", () => {
  it("非本轮候选城被拒，选定后生成下一位的候选", () => {
    const e = makeEngine(1, humans(3));
    e.beginCapitalSelection();
    const idx = e.currentSetupPlayerIndex;
    const outsider = e.board.tiles.find(
      (t) => !e.takenCapitalIndices.has(t.index) && !e.offeredCapitals.includes(t.index),
    )!;
    expect(e.pickCapital(idx, outsider.index)).toEqual({ ok: false, reason: "非本轮候选城" });
    // 选定候选成功,候选滚换给下一位
    expect(e.pickCapital(idx, e.offeredCapitals[1]).ok).toBe(true);
    expect(e.offeredCapitals).toHaveLength(3);
  });

  it("关中图八名电脑均从自己的三座候选中定都", () => {
    const e = makeEngine(
      11,
      Array.from({ length: 8 }, (_, i) => ({ name: `B${i}`, isBot: true })),
    );
    e.beginCapitalSelection();
    for (let i = 0; i < e.players.length; i++) {
      const idx = e.currentSetupPlayerIndex;
      const offered = [...e.offeredCapitals];
      expect(offered).toHaveLength(3);
      expect(e.aiSetupStep()).toBe(true);
      expect(offered).toContain(e.players[idx].capitalIndex);
    }
    expect(e.phase).toBe("Playing");
    expect(new Set(e.players.map((p) => p.capitalIndex)).size).toBe(8);
  });
});

describe("选都三选一:快照与极端地图", () => {
  it("关中图六席选都中途恢复，候选、落点与扣款一致，最后留下十八座无主城", () => {
    const seats = humans(6);
    const a = makeEngine(21, seats);
    stepToDraft(a, 2);
    const snap = JSON.parse(JSON.stringify(a.snapshot()));
    const b = makeEngine(999, seats);
    b.restoreFromSnapshot(snap);
    expect(b.snapshot()).toEqual(snap);
    for (let i = snap.currentDraftIndex; i < seats.length; i++) {
      const picker = a.currentSetupPlayerIndex;
      const chosen = a.offeredCapitals[0];
      expect(b.offeredCapitals).toEqual(a.offeredCapitals);
      expect(a.pickCapital(picker, chosen).ok).toBe(true);
      expect(b.pickCapital(picker, chosen).ok).toBe(true);
      expect(b.players[picker].position).toBe(chosen);
    }
    expect(b.board.tiles.filter((t) => b.findOwner(t.propertyId) === null)).toHaveLength(18);
    // 续走只比较对局状态，两次提交各自写入战报时间戳。
    expect({ ...b.snapshot(), log: [] }).toEqual({ ...a.snapshot(), log: [] });
  });

  it("zhongyuan 8 城小地图退化:8 人仍可全部完成选都", () => {
    const e = makeEngine(
      3,
      Array.from({ length: 8 }, (_, i) => ({ name: `B${i}`, isBot: true })),
      ZHONGYUAN,
    );
    e.beginCapitalSelection();
    expect(e.offeredCapitals).toHaveLength(3);
    let guard = 0;
    while (e.phase === "Setup" && guard++ < 100) e.aiSetupStep();
    expect(e.phase).toBe("Playing");
    expect(e.players.every((p) => p.capitalIndex >= 0)).toBe(true);
  });

  it("中原争霸八席选都，最后一席定都于唯一剩余的城池", () => {
    const e = makeEngine(3, humans(8), ZHONGYUAN);
    e.beginCapitalSelection();
    for (let remaining = 8; remaining > 1; remaining--) {
      expect(e.offeredCapitals).toHaveLength(Math.min(3, remaining));
      expect(e.pickCapital(e.currentSetupPlayerIndex, e.offeredCapitals[0]).ok).toBe(true);
    }
    const lastCity = e.board.tiles.filter(({ index }) => !e.takenCapitalIndices.has(index));
    expect(lastCity).toHaveLength(1);
    expect(e.offeredCapitals).toEqual([lastCity[0].index]);
    expect(e.pickCapital(e.currentSetupPlayerIndex, lastCity[0].index).ok).toBe(true);
    expect(e.phase).toBe("Playing");
    expect(new Set(e.players.map(({ capitalIndex }) => capitalIndex))).toEqual(
      new Set(e.board.tiles.map(({ index }) => index)),
    );
  });
});

describe("选都落账守卫(#226):城价与都城持仓双写一致", () => {
  it("2-8 座位全座位选都后:每座位 capitalIndex 指向的城都在 properties 中且为 1 级满防、现金=起手−城价", () => {
    for (let n = 2; n <= 8; n++) {
      for (const seed of [3, 42]) {
        const e = makeEngine(
          seed,
          Array.from({ length: n }, (_, i) => ({ name: `B${i}`, isBot: true })),
        );
        e.beginCapitalSelection();
        let guard = 0;
        while (e.phase === "Setup" && guard++ < 100) e.aiSetupStep();
        expect(e.phase).toBe("Playing"); // 全员选都完成,无人轮空(轮空=另一类 bug,当场炸)
        expect(new Set(e.players.map((p) => p.capitalIndex)).size).toBe(n); // 都城互不重复
        for (const p of e.players) {
          const tile = e.board.at(p.capitalIndex);
          const holding = p.properties.find((x) => x.propertyId === tile.propertyId);
          const def = e.catalog.get(tile.propertyId)!;
          expect(
            holding,
            `${p.id}(${p.guohao}) seed=${seed} n=${n}:都城持仓缺失(#226)`,
          ).toBeDefined();
          expect(holding).toMatchObject({ level: 1, defense: 40 });
          expect(p.cash).toBe(e.startingCash - def.purchasePrice); // 钱账一致:恰好扣一次城价
        }
      }
    }
  });
});
