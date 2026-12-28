import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { armPhase, giveJinnang, grantProperty, placePlayer } from "@dafung/core/engine/planter";
import { autoSetup, createEngine, MAP, saveEngineAt } from "../../scripts/engine-helpers";

const root = resolve(import.meta.dir, "../..");

test("批量模拟拒绝多余的位置参数", () => {
  const result = Bun.spawnSync(
    [process.execPath, "scripts/sim-batch.ts", "1", "1000", "EXTRA", "--map", "guanzhong"],
    { cwd: root, stderr: "pipe" },
  );
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("多余的位置参数 EXTRA");
});

test("单局摘要拒绝重复的席位参数", () => {
  const result = Bun.spawnSync(
    [process.execPath, "scripts/sim-digest.ts", "3001", "--seats", "2", "--seats", "4"],
    { cwd: root, stderr: "pipe" },
  );
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("重复旗标 --seats");
});

function createCliGame() {
  const directory = mkdtempSync(resolve(tmpdir(), "dafung-cli-"));
  const state = resolve(directory, "state.json");
  const config = {
    seats: [
      { name: "甲", isBot: false },
      { name: "乙", isBot: true },
    ],
    targetNetWorth: MAP.targetNetWorth,
    startingCash: MAP.startingCash,
    startingTreasures: 0,
    seed: 22,
    mapId: "guanzhong",
  };
  const engine = createEngine(config);
  autoSetup(engine);
  return {
    engine,
    state,
    save: () => saveEngineAt(state, engine, config),
    run(...args: string[]) {
      const result = Bun.spawnSync(
        [process.execPath, "scripts/cli.ts", ...args, "--state", state],
        {
          cwd: root,
          stderr: "pipe",
        },
      );
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return JSON.parse(result.stdout.toString());
    },
    [Symbol.dispose]: () => rmSync(directory, { recursive: true, force: true }),
  };
}

test("自动选都买不起候选城时报告失败并保留原存档", () => {
  using game = createCliGame();
  game.run("new", "--map", "guanzhong", "--seats", "2", "--seed", "7", "--starting-cash", "0");
  const saved = readFileSync(game.state, "utf8");
  expect(() => game.run("auto-setup")).toThrow("银两不足");
  expect(readFileSync(game.state, "utf8")).toBe(saved);
});

test("本地 CLI 开局允许第 0 席为电脑，非法参数不覆盖原局面", () => {
  using game = createCliGame();
  const start = (...args: string[]) => game.run("new", "--seats", "2", ...args);
  expect(start("--bot", "0", "--seed", "0")).toMatchObject({
    players: [{ isBot: true }, { isBot: false }],
  });
  const saved = readFileSync(game.state, "utf8");
  expect(JSON.parse(saved).config.seed).toBe(0);
  function reject(message: string, ...args: string[]) {
    expect(() => start(...args), args.join(" ")).toThrow(message);
    expect(readFileSync(game.state, "utf8")).toBe(saved);
  }
  reject("重复旗标 --seed", "--seed", "bad", "--seed", "1");
  reject("重复旗标 --bot", "--bot", "99", "--bot", "1");
  reject("多余的位置参数 99", "--bot", "1", "99");
  reject("旗标 --bot 缺值", "--bot");
  for (const [flag, value] of [
    ["--seed", "9007199254740992"],
    ["--bot", "1x"],
    ["--bot", "0,,1"],
    ["--bot", "2"],
    ["--target", "0"],
    ["--starting-cash", "-1"],
    ["--reaction-window-ms", "-1"],
  ])
    reject(flag, flag, value);
});

test("本地 CLI 在选技时让电脑先作答，真人按本席候选确认并继续对局", () => {
  using game = createCliGame();
  const { engine, run } = game;
  armPhase(engine, { activeIndex: (engine.roundAnchor + 1) % 2, turnPhase: "AwaitingDecision" });
  engine.submitCommand({ type: "endDecision" });
  game.save();

  expect(run("auto")).toMatchObject({ stoppedBy: "human", turnPhase: "AwaitingRoundSkillDraft" });
  expect(run("status")).not.toHaveProperty("roundSkillDraft");
  const { roundSkillDraft } = run("status", "--seat", "0");
  expect(roundSkillDraft.confirmedSkillId).toBeNull();
  expect(roundSkillDraft.candidates).toHaveLength(3);
  const { id, name, desc } = roundSkillDraft.candidates[0];
  expect(name.length).toBeGreaterThan(0);
  expect(desc.length).toBeGreaterThan(0);
  expect(
    run("cmd", JSON.stringify({ type: "chooseRoundSkill", seat: 0, skillId: "not-offered" })),
  ).toMatchObject({ ok: false, reason: "本轮本席没有此候选技能" });
  const next = run("cmd", JSON.stringify({ type: "chooseRoundSkill", seat: 0, skillId: id }));
  expect(next).toMatchObject({ ok: true, phase: "Playing", round: 2, turnNumber: 2 });
  expect(next.turnPhase).not.toBe("AwaitingRoundSkillDraft");
});

test("本地 CLI 只向打出随机应变的座位提供实际可换的候选与旧技", () => {
  using game = createCliGame();
  const { engine, run } = game;
  engine.gainSkill(0, "huogong");
  giveJinnang(engine, 0, ["随机应变", "横征暴敛"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  game.save();
  expect(run("cmd", JSON.stringify({ type: "useJinnang", cardId: "随机应变" }))).toMatchObject({
    ok: true,
    turnPhase: "AwaitingSkillSwap",
  });

  const { skillSwap } = run("status", "--seat", "0");
  expect(skillSwap).toMatchObject({ kind: "skillSwap", held: [{ id: "huogong" }] });
  expect(skillSwap.candidates).toHaveLength(3);
  const publicStatus = run("status");
  const otherStatus = run("status", "--seat", "1");
  expect(publicStatus).not.toHaveProperty("skillSwap");
  expect(otherStatus.skillSwap).toBeNull();
  for (const { id } of skillSwap.candidates) {
    expect(JSON.stringify([publicStatus, otherStatus])).not.toContain(JSON.stringify(id));
  }
  const newSkillId = skillSwap.candidates[0].id;
  expect(
    run(
      "cmd",
      JSON.stringify({
        type: "resolveSkillSwap",
        action: "replace",
        oldSkillId: "huogong",
        newSkillId,
      }),
    ),
  ).toMatchObject({ ok: true, turnPhase: "AwaitingJinnang" });
  expect(run("full").snapshot.players[0].heldSkills).toMatchObject([{ skillId: newSkillId }]);
});

test("本地 CLI 如实报告火攻生效，仍可继续出牌，并报告相位不符的命令", () => {
  using game = createCliGame();
  const { engine, run } = game;
  engine.gainSkill(0, "huogong");
  giveJinnang(engine, 0, ["横征暴敛"]);
  armPhase(engine, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
  const propertyId = "prop-jinyang";
  const tileIndex = engine.tileIndexOfProperty(propertyId);
  grantProperty(engine, 1, propertyId, 2);
  placePlayer(engine, 0, tileIndex);
  game.save();
  expect(run("cmd", JSON.stringify({ type: "useSkill", skillId: "huogong" }))).toMatchObject({
    ok: true,
    turnPhase: "AwaitingJinnang",
  });
  const result = run(
    "cmd",
    JSON.stringify({ type: "useSkill", skillId: "huogong", targets: [tileIndex] }),
  );
  const { snapshot } = run("full");
  expect(snapshot.players[1].properties).toContainEqual(
    expect.objectContaining({ propertyId, defense: 20 }),
  );
  expect(snapshot.players[0].heldSkills).toMatchObject([
    { skillId: "huogong", lastFiredRound: snapshot.round },
  ]);
  expect(result).toMatchObject({ ok: true, turnPhase: "AwaitingJinnang" });
  expect(run("buy")).toMatchObject({
    ok: false,
    reason: expect.stringContaining("AwaitingDecision"),
  });
});
