// 落格时只剩跳过就自动结束回合。清偿不可用时，玩家仍须确认破产（ADR-0013）。
import { describe, it, expect } from "bun:test";
import type { GameEngine, SeatConfig } from "@dafung/core/engine/authority";
import type { PendingLandKind } from "@dafung/core/engine/movement-flow";
import {
  grantProperty,
  armDebt,
  armLanding,
  armPhase,
  giveTreasure,
  setCash,
} from "@dafung/core/engine/planter";
import type { ChoiceOption } from "@dafung/core/engine/choices";
import { freeProperty } from "./city-route";
import { botAct } from "@dafung/core/engine/bot";
import { testEngine } from "@dafung/core/engine/testing";
import { makeEngine, finishSetup } from "./guanzhong-opening";

const opt = (opts: ChoiceOption[], id: string): ChoiceOption | undefined =>
  opts.find((o) => o.id === id);

/** 通过 pendingLand 设置购地或城防升级的上下文。 */
function armDecision(e: GameEngine, kind: PendingLandKind, propertyId: string) {
  armLanding(e, { kind, propertyId });
  armPhase(e, { turnPhase: "AwaitingDecision" });
}

// ─────────────────────── 注册表:各相位选项集 ───────────────────────
describe("选项集注册表(choices.ts)", () => {
  it("待决策落格缺少记录时报告错误，不能只给放弃", () => {
    const e = makeEngine(1);
    finishSetup(e);
    armLanding(e, null);
    armPhase(e, { turnPhase: "AwaitingDecision" });
    expect(() => e.choicesFor()).toThrow("当前无待决策落格");
  });

  it("己城升级记录指向他人城时报告归属错误", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { def } = freeProperty(e);
    grantProperty(e, (e.activeIndex + 1) % e.players.length, def.id, 1);
    armDecision(e, "OwnProperty", def.id);
    expect(() => e.choicesFor()).toThrow(`城 ${def.id} 不在 ${e.activePlayer.guohao} 名下`);
  });

  it("购地:买得起 → buy+skip 两选均可用", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { def } = freeProperty(e);
    setCash(e, e.activeIndex, def.purchasePrice);
    armDecision(e, "PropertyAvailable", def.id);
    const opts = e.choicesFor();
    expect(opts.map((o) => o.id)).toEqual(["buy", "skip"]);
    expect(opt(opts, "buy")!.available).toBe(true);
    expect(opt(opts, "skip")!.available).toBe(true);
  });

  it("购地:买不起 → buy 不可用 reason 银两不足,只剩 skip", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { def } = freeProperty(e);
    setCash(e, e.activeIndex, def.purchasePrice - 1);
    armDecision(e, "PropertyAvailable", def.id);
    const buy = opt(e.choicesFor(), "buy")!;
    expect(buy.available).toBe(false);
    expect(buy.reason).toBe("银两不足");
  });

  it("城防升级在未满级时可用，满级时只剩放弃并显示原因", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { def } = freeProperty(e);
    grantProperty(e, e.activeIndex, def.id, 1);
    armDecision(e, "OwnProperty", def.id);
    const upgrade = opt(e.choicesFor(), "upgrade")!;
    expect(upgrade.available).toBe(true);
    expect(upgrade.reason).toBeUndefined();
    grantProperty(e, e.activeIndex, def.id, def.maxLevel);
    const maxed = opt(e.choicesFor(), "upgrade")!;
    expect(maxed.available).toBe(false);
    expect(maxed.reason).toBe("已满级");
  });

  it("破产清算:只提供整批清偿和认破产,总资产不足时禁止清偿且不自动出局", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const p = e.activePlayer;
    setCash(e, e.activeIndex, 0);
    giveTreasure(e, e.activeIndex, [{ id: "t1", name: "宝", level: 1 }]);
    e.payOrLiquidate(p, null, 101);
    expect(e.choicesFor().map((o) => o.id)).toEqual(["settle", "bankrupt"]);
    expect(opt(e.choicesFor(), "settle")!.available).toBe(false);
    expect(opt(e.choicesFor(), "bankrupt")!.available).toBe(true);
    armDebt(e, 100, null);
    expect(opt(e.choicesFor(), "settle")!.available).toBe(true);
  });

  it("未注册相位(Roll/Land)返回空数组", () => {
    const e = makeEngine(1);
    finishSetup(e);
    armPhase(e, { turnPhase: "Roll" });
    expect(e.choicesFor()).toEqual([]);
    armPhase(e, { turnPhase: "Land" });
    expect(e.choicesFor()).toEqual([]);
  });
});

describe("落格抉择与默认行为", () => {
  it("银两不足落无主城:不进 AwaitingDecision + 战报 + 宣告事件(reason=insufficient-cash)", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { tile, def } = freeProperty(e);
    const turn0 = e.turnNumber;
    setCash(e, e.activeIndex, def.purchasePrice - 1);
    testEngine(e).landActiveAt(tile.index); // 场景组合:摆位 + Land + 落格结算
    expect(e.turnPhase).not.toBe("AwaitingDecision");
    expect(e.turnNumber).toBe(turn0 + 1); // 直接结束回合
    expect(
      e.log.some((ev) => ev.detail.includes("skipAvailable") && ev.detail.includes(def.id)),
    ).toBe(true);
    expect(
      e
        .snapshot()
        .events.some((ev) => ev.kind === "propertyRejected" && ev.reason === "insufficient-cash"),
    ).toBe(true);
  });

  it("满级己城自动结束，战报和事件写明城池已满级", () => {
    const e = makeEngine(5);
    finishSetup(e);
    const { tile, def } = freeProperty(e);
    grantProperty(e, e.activeIndex, def.id, def.maxLevel);
    const turn0 = e.turnNumber;
    testEngine(e).landActiveAt(tile.index);
    expect(e.turnPhase).not.toBe("AwaitingDecision");
    expect(e.turnNumber).toBe(turn0 + 1);
    expect(e.log.some((ev) => ev.detail.includes("skipMaxed") && ev.detail.includes(def.id))).toBe(
      true,
    );
    expect(e.log.some((ev) => ev.brief.includes("城池已满级"))).toBe(true);
    expect(
      e.snapshot().events.some((ev) => ev.kind === "propertyRejected" && ev.reason === "maxed"),
    ).toBe(true);
  });

  it("银两足够时进入购地抉择", () => {
    const e = makeEngine(1);
    finishSetup(e);
    const { tile, def } = freeProperty(e);
    setCash(e, e.activeIndex, def.purchasePrice);
    testEngine(e).landActiveAt(tile.index);
    expect(e.turnPhase as string).toBe("AwaitingDecision");
    expect(e.snapshot().events.some((ev) => ev.kind === "propertyRejected")).toBe(false);
  });

  it("未满级己城进入城防升级抉择", () => {
    const e = makeEngine(5);
    finishSetup(e);
    const { tile, def } = freeProperty(e);
    grantProperty(e, e.activeIndex, def.id, 1);
    testEngine(e).landActiveAt(tile.index);
    expect(e.turnPhase as string).toBe("AwaitingDecision");
  });
});

// ─────────────────────── bot 对齐(先经 choicesFor,再启发式) ───────────────────────
describe("bot 对齐:决策经选项集过滤后行为不回归", () => {
  const botSeats: SeatConfig[] = [
    { name: "A", isBot: true, guohao: "魏" },
    { name: "B", isBot: true, guohao: "蜀" },
  ];

  it("可购相位:botAct 推进(buy 或 endDecision 都离开决策相位)", () => {
    const e = makeEngine(5, botSeats, 30000);
    finishSetup(e);
    const p = e.activePlayer;
    const { def } = freeProperty(e);
    setCash(e, e.activeIndex, def.purchasePrice * 2);
    armDecision(e, "PropertyAvailable", def.id);
    const props0 = p.properties.length;
    botAct(e);
    expect(e.turnPhase).not.toBe("AwaitingDecision");
    expect(p.properties.length - props0).toBeLessThanOrEqual(1); // 买或没买,不越界
  });

  it("电脑到达未满级的己城时选择城防升级", () => {
    const e = makeEngine(5, botSeats, 30000);
    finishSetup(e);
    const p = e.activePlayer;
    const { def } = freeProperty(e);
    grantProperty(e, e.activeIndex, def.id, 1);
    armDecision(e, "OwnProperty", def.id);
    botAct(e);
    expect(e.turnPhase).not.toBe("AwaitingDecision");
    expect(p.properties.find((x) => x.propertyId === def.id)!.level).toBe(2); // bot 必扩
  });
});

// ─────────────────────── 快照契约:choices 派生字段 ───────────────────────
describe("快照 choices 派生字段", () => {
  it("snapshot.choices 与 choicesFor() 一致;恢复 round-trip 后重算一致", () => {
    const e1 = makeEngine(9);
    finishSetup(e1);
    const { def } = freeProperty(e1);
    setCash(e1, e1.activeIndex, def.purchasePrice - 1);
    armDecision(e1, "PropertyAvailable", def.id);
    const s1 = e1.snapshot();
    expect(s1.choices).toEqual(e1.choicesFor());
    expect(s1.choices.some((o) => o.id === "skip" && o.available)).toBe(true);
    // 联机路径:恢复到同构新引擎后重算,结果一致(纯派生,零序列化负担)
    const e2 = makeEngine(2);
    e2.restoreFromSnapshot(s1);
    expect(e2.snapshot().choices).toEqual(s1.choices);
  });
});
