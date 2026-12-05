import { expect, it } from "bun:test";
import { resolve } from "node:path";
import { unregisterExtensionPackage } from "@dafung/core/engine/extension-registry";
import { availableSkillIds } from "@dafung/core/engine/held-skills";
import { loadExtensionPackages } from "../../apps/server/src/extension-loader";
import { createEngine } from "../../scripts/engine-helpers";

function makeGame() {
  return createEngine(
    {
      seats: [
        { name: "甲", isBot: false },
        { name: "乙", isBot: false },
      ],
      seed: 42,
      targetNetWorth: 30000,
      startingCash: 10000,
      startingTreasures: 0,
    },
    false,
  );
}

it("开局启用破阵、移出义从，个人候选只排除实际获得过的技能", async () => {
  const earlier = makeGame();
  const [manifest] = await loadExtensionPackages(
    resolve(import.meta.dir, "../../packages/core/extensions"),
  );
  try {
    const game = makeGame();
    const pool = availableSkillIds(game, 0);
    const pozhen = "taishici-pozhen";
    expect(pool).toContain(pozhen);
    expect(pool).not.toContain("taishici-yicong");
    expect(availableSkillIds(earlier, 0)).not.toContain(pozhen);
    expect(() => earlier.gainSkill(0, pozhen)).toThrow(/本局技能池/);

    let state = game.dice.getRngState();
    for (const seat of [0, 1]) {
      const offer = game.drawSkillCandidates(seat);
      expect(offer).toHaveLength(3);
      expect(new Set(offer).size).toBe(3);
      expect(game.dice.getRngState()).not.toBe(state);
      state = game.dice.getRngState();
    }

    // 甲已逐一学过其余技能，乙仍有整池。两次展示之间都没有确认。
    const previous = pool.filter((id) => id !== "yingzi" && id !== pozhen);
    game.gainSkill(0, previous[0]);
    for (let i = 1; i < previous.length; i++) game.replaceSkill(0, previous[i - 1], previous[i]);
    for (let draw = 0; draw < 2; draw++)
      expect(game.drawSkillCandidates(0).sort()).toEqual([pozhen, "yingzi"]);
    game.gainSkill(0, "yingzi");
    expect(game.drawSkillCandidates(0)).toEqual([pozhen]);
    game.replaceSkill(0, "yingzi", pozhen);
    expect(game.drawSkillCandidates(0)).toEqual([]);
    expect(availableSkillIds(game, 1)).toEqual(pool);
  } finally {
    unregisterExtensionPackage(manifest.id);
  }
});
