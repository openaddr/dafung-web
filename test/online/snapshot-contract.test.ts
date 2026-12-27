// 使用同一 seed 比较直跑引擎和从权威快照恢复后独立续跑的引擎。
// 恢复前后的完整快照逐字段一致，终局的玩家状态和日志一致。
import { describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { botAct } from "@dafung/core/engine/bot";
import { SNAPSHOT_FIELDS, type GameSnapshot } from "@dafung/core/engine/snapshot";
import {
  armFirstTrend,
  armHeldSkill,
  armPhase,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
} from "@dafung/core/engine/planter";
import guanzhongData from "../../packages/core/maps/guanzhong.json";
import { loadMap } from "@dafung/core/engine/board-loader";

const MAP = loadMap(guanzhongData);

/** 全 bot 座位:驱动完全确定(种子固定),无需人类命令注入。 */
const BOT_SEATS: SeatConfig[] = [
  { name: "A", isBot: true, guohao: "魏" },
  { name: "B", isBot: true, guohao: "蜀" },
  { name: "C", isBot: true, guohao: "吴" },
];

function makeEngine(seed: number, targetNetWorth = 30000): GameEngine {
  const cfg: EngineConfig = {
    seats: BOT_SEATS,
    targetNetWorth,
    startingCash: 10000,
    startingTreasures: 0,
  };
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), cfg);
}

/** 驱动选都到完成(bot 自动)。 */
function finishSetup(e: GameEngine): void {
  e.beginCapitalSelection();
  let guard = 0;
  while (e.phase === "Setup" && guard++ < 50) e.aiSetupStep();
}

/** 驱动一歩对局(botAct);引擎内部过渡相位返回 false 表示本步无输入可驱动。 */
function stepPlaying(e: GameEngine): boolean {
  if (e.phase !== "Playing" || e.isOver) return false;
  botAct(e);
  return true;
}

/** 日志可比视图:剔除非确定字段——ts=墙钟时间;局头行的 gameId/startedAt=引擎实例标识
 *  (ADR-0014 起 LogEvent 携带 ts,header 行内嵌 gameId/startedAt;两台独立构造的引擎
 *  这些值必然不同,序列化保真断言应剔除后比较)。 */
function comparableLog(log: GameEngine["log"]) {
  return log.map(({ ts: _ts, ...rest }) => ({
    ...rest,
    detail: rest.detail
      .replace(/"gameId":"[^"]*"/g, '"gameId":""')
      .replace(/"startedAt":\d+/g, '"startedAt":0'),
  }));
}

/** 驱动当前玩家落到无主城，挂起购地抉择。 */
function armBuyDecision(e: GameEngine): { tileIndex: number; propertyId: string } {
  const tile = e.board.tiles.find(
    (x) => x.propertyId != null && e.findOwner(x.propertyId) == null,
  )!;
  const propertyId = tile.propertyId!; // 谓词已保证非空
  const { activeIndex } = e;
  armPhase(e, { turnPhase: "Roll" });
  placePlayer(e, activeIndex, (tile.index - 1 + e.board.count) % e.board.count);
  setCash(e, activeIndex, 99999);
  pinDice(e, "march", [1]);
  expect(e.submitCommand({ type: "rollAndMove" })).toBeUndefined();
  return { tileIndex: tile.index, propertyId };
}

describe("权威快照契约", () => {
  it("换技后恢复各席冷却、获得历史以及下一组候选", () => {
    const source = makeEngine(7);
    armHeldSkill(source, 0, "delongwangshu", { lastFiredRound: 1 });
    armHeldSkill(source, 0, "chubianbujing", { lastFiredRound: null });
    source.gainSkill(0, "yingzi");
    source.gainSkill(0, "suifeng");
    source.gainSkill(0, "zhijin");
    source.replaceSkill(0, "yingzi", "huogong");
    source.gainSkill(1, "delongwangshu");

    const restored = makeEngine(1);
    restored.restoreFromSnapshot(JSON.parse(JSON.stringify(source.snapshot())));
    expect(() => restored.gainSkill(0, "yuli")).toThrow(/最多持有 5/);
    expect(() => restored.replaceSkill(0, "yingzi", "yuli")).toThrow(/未持有/);
    expect(() => restored.replaceSkill(0, "delongwangshu", "yingzi")).toThrow(/本局已获得/);
    expect(restored.players[0].heldSkills).toEqual([
      { skillId: "delongwangshu", lastFiredRound: 1 },
      { skillId: "chubianbujing", lastFiredRound: null },
      { skillId: "huogong", lastFiredRound: null },
      { skillId: "suifeng", lastFiredRound: null },
      { skillId: "zhijin", lastFiredRound: null },
    ]);
    expect(restored.players[0].learnedSkillIds).toEqual([
      "delongwangshu",
      "chubianbujing",
      "yingzi",
      "suifeng",
      "zhijin",
      "huogong",
    ]);
    expect(restored.players[1].heldSkills).toEqual([
      { skillId: "delongwangshu", lastFiredRound: null },
    ]);
    expect(restored.drawSkillCandidates(0)).toEqual(source.drawSkillCandidates(0));
  });

  // 固定步窗覆盖购地、城防升级、锦囊和交涉，每步恢复的成本受快照日志长度影响(#830)。
  const ROUND_TRIP_WINDOW = 300;
  it("每步恢复后的权威快照逐字段一致", () => {
    // 守城收入提高后，原目标会在第 281 步达成。只提高本例的目标，保留完整恢复窗口。
    const targetNetWorth = 60000;
    const a = makeEngine(7, targetNetWorth);
    finishSetup(a);
    let steps = 0;
    let guard = 0;
    while (!a.isOver && steps < ROUND_TRIP_WINDOW && guard++ < 30000) {
      if (stepPlaying(a)) {
        steps++;
        const mirror = makeEngine(7, targetNetWorth); // 种子无关紧要:恢复会覆盖 rngState
        mirror.restoreFromSnapshot(a.snapshot());
        expect(JSON.stringify(mirror.snapshot())).toBe(JSON.stringify(a.snapshot()));
      }
    }
    expect(steps).toBe(ROUND_TRIP_WINDOW);
  });

  it("序列化单点清单:serializeGame 产出键集 = SNAPSHOT_FIELDS 清单键集(双向)", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const produced = Object.keys(e.snapshot()).sort();
    const manifest = SNAPSHOT_FIELDS.map((f) => f.key).sort();
    // 产出 → 清单:每个序列化键都登记在册(防「加了字段忘了清单」)
    // 清单 → 产出:清单中每个键都真实出现在产出里(防「清单记了字段忘了产出」)
    expect(produced).toEqual(manifest);
  });

  it.each(["targetNetWorth", "startingCash"] as const)(
    "快照的 %s 与开局配置不符时，恢复前拒绝写入",
    (field) => {
      const source = makeEngine(7);
      finishSetup(source);
      const saved = source.snapshot();
      saved[field]++;
      const target = makeEngine(1);
      const before = target.snapshot();
      expect(() => target.restoreFromSnapshot(saved)).toThrow(field);
      expect(target.snapshot()).toEqual(before);
    },
  );

  it.each(["锦囊手牌", "锦囊牌库"])("恢复前拒绝%s张数与牌列不符的存档", (pile) => {
    const e = makeEngine(7);
    finishSetup(e);
    const saved = e.snapshot();
    if (pile === "锦囊手牌") saved.players[1].jinnangHand = [];
    else saved.jinnangDeckCount++;

    const target = makeEngine(1);
    expect(() => target.restoreFromSnapshot(saved)).toThrow(pile);
    expect(target.phase).toBe("Setup");
  });

  it("从 JSON 存档恢复落点和完整结果，并继续购地", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const { tileIndex, propertyId } = armBuyDecision(e);
    const encoded = JSON.stringify(e.snapshot());
    const saved: GameSnapshot = JSON.parse(encoded);
    expect(saved).not.toHaveProperty("lastLandOutcomeKind");
    expect(saved).not.toHaveProperty("lastLandOutcomeProperty");
    expect(saved.lastLandOutcome).toEqual({
      kind: "PropertyAvailable",
      propertyId,
      amount: null,
      resupply: null,
    });

    const restored = makeEngine(1);
    restored.restoreFromSnapshot(saved);
    expect(JSON.stringify(restored.snapshot())).toBe(encoded);
    expect(restored.activePlayer.position).toBe(tileIndex);
    expect(restored.pendingLand).toEqual({ kind: "PropertyAvailable", propertyId });
    expect(restored.turnPhase).toBe("AwaitingDecision");
    const buyer = restored.activePlayer;
    expect(restored.submitCommand({ type: "buyProperty" })).toBeUndefined();
    expect(buyer.properties.some((holding) => holding.propertyId === propertyId)).toBe(true);
  });

  it("修改存档中的燃烧和伤害记录不影响原引擎或恢复引擎", () => {
    const source = makeEngine(7);
    const propertyId = "prop-jinyang";
    const tileIndex = source.tileIndexOfProperty(propertyId);
    grantProperty(source, 1, propertyId, 1);
    armPhase(source, { phase: "Playing", activeIndex: 0, turnPhase: "AwaitingJinnang" });
    placePlayer(source, 0, tileIndex);
    source.gainSkill(0, "huogong");
    const command = { type: "useSkill", skillId: "huogong" } as const;
    expect(source.submitCommand(command)).toBeUndefined();
    expect(source.submitCommand({ ...command, targets: [tileIndex] })).toBeUndefined();

    const saved = source.snapshot();
    const savedHolding = saved.players[1].properties[0];
    const originalHolding = structuredClone(savedHolding);
    expect(originalHolding.burning).toBeTruthy();
    expect(originalHolding.damageRanking[0]).toBeDefined();
    const restored = makeEngine(1);
    restored.restoreFromSnapshot(saved);

    Object.assign(savedHolding.burning!, { marks: originalHolding.burning!.marks + 1 });
    Object.assign(savedHolding.damageRanking[0], {
      damage: originalHolding.damageRanking[0].damage + 1,
    });
    expect(source.snapshot().players[1].properties[0]).toEqual(originalHolding);
    expect(restored.snapshot().players[1].properties[0]).toEqual(originalHolding);
  });

  it("恢复时拒绝缺失、非法或与当前轮次不符的天下大势", () => {
    const engine = makeEngine(7);
    armPhase(engine, { round: 8, phase: "Playing" });
    armFirstTrend(engine, "东风已至");
    const snapshot = engine.snapshot();
    const wind = snapshot.trend!;
    for (const trend of [
      undefined,
      null,
      { ...wind, name: "未知" },
      { ...wind, name: ["东风已至"] },
      { ...wind, phase: "未知" },
      { ...wind, endRound: 10 },
      { ...wind, phase: "announced" },
      { ...wind, phase: "scheduled" },
      { ...wind, remaining: undefined },
      { ...wind, remaining: [] },
      { ...wind, remaining: [wind.remaining[1], ...wind.remaining.slice(1)] },
      {
        ...wind,
        name: "五谷丰登",
        remaining: ["猛攻时刻", "奇谋百出", "富甲天下", "东风已至", "锦囊妙计"],
      },
    ]) {
      const saved = JSON.parse(JSON.stringify({ ...snapshot, trend }));
      expect(() => engine.restoreFromSnapshot(saved)).toThrow(/快照 trend/);
    }
  });

  it("拒绝恢复指向目录外城池的落格结果", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const { propertyId } = armBuyDecision(e);
    const saved = e.snapshot();
    expect(saved.lastLandOutcome?.propertyId).toBe(propertyId);
    saved.lastLandOutcome!.propertyId = "prop-not-in-catalog";

    const restored = makeEngine(1);
    expect(() => restored.restoreFromSnapshot(saved)).toThrow(
      "lastLandOutcome.propertyId=prop-not-in-catalog",
    );
  });

  it("零兜底:快照 pendingLand 指向 catalog 之外的城 → restore 显式抛错(不静默丢决策)", () => {
    const e = makeEngine(7);
    finishSetup(e);
    armBuyDecision(e);
    const broken: GameSnapshot = {
      ...e.snapshot(),
      pendingLand: { kind: "PropertyAvailable", propertyId: "prop-not-in-catalog" },
    };
    const mirror = makeEngine(1);
    expect(() => mirror.restoreFromSnapshot(broken)).toThrow("pendingLand");
  });

  it("中点恢复后独立续跑到终局,终态与直跑完全一致", () => {
    // 路径 A:一台引擎直跑到底(环位调整后本 seed 对局步数上探 2.5 万,guard 同步放宽)
    const a = makeEngine(13);
    finishSetup(a);
    let n = 0;
    let guard = 0;
    while (!a.isOver && guard++ < 30000) {
      // 经济 v2 目标 30000:终局步数远超旧 500 上限
      if (stepPlaying(a)) n++;
    }
    expect(a.isOver).toBe(true);

    // 路径 B:跑到中点,从快照恢复出一台新引擎,由它独立跑完剩下的路
    const b1 = makeEngine(13);
    finishSetup(b1);
    let half = 0;
    guard = 0;
    while (half < Math.floor(n / 2) && guard++ < 500) {
      if (stepPlaying(b1)) half++;
    }
    const b2 = makeEngine(13);
    b2.restoreFromSnapshot(b1.snapshot());
    guard = 0;
    while (!b2.isOver && guard++ < 30000) {
      // 同路径 A:经济 v2 + #188 档 3 技能骰流,终局步数远超旧 500 上限
      stepPlaying(b2);
    }
    expect(b2.isOver).toBe(true);

    // 终局快照(剔除与玩法无关的瞬时字段——若快照里有)必须逐字段一致
    const fa = a.snapshot();
    const fb = b2.snapshot();
    expect(fb.phase).toBe(fa.phase);
    expect(fb.isOver).toBe(fa.isOver);
    expect(fb.winReason).toBe(fa.winReason);
    expect(JSON.stringify(fb.players)).toBe(JSON.stringify(fa.players));
    expect(fb.turnNumber).toBe(fa.turnNumber);
    // 日志:ts/局头实例标识(gameId/startedAt)非确定,剔后逐字段一致
    expect(JSON.stringify(comparableLog(fb.log))).toBe(JSON.stringify(comparableLog(fa.log)));
  });
});
