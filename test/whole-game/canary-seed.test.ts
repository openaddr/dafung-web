// 固定种子守住关中图六人开局的选都、摸牌和首摇落格。
import { describe, it, expect } from "bun:test";
import { defaultSetupSeats } from "@app/screens/setup/setup-defaults";
import { MAP, autoSetup, createEngine } from "../../scripts/engine-helpers";

describe("六人标准局开局种子哨兵", () => {
  it("定都长沙，结束出牌后首掷五步，跨过街亭落凉州待购", () => {
    const e = createEngine({
      seats: defaultSetupSeats("魏"),
      seed: 142_878,
      targetNetWorth: MAP.targetNetWorth,
      startingCash: MAP.startingCash,
      startingTreasures: MAP.startingTreasures,
    });
    autoSetup(e);
    expect(e.phase).toBe("Playing");
    expect(e.players).toHaveLength(6);
    expect(e.activeIndex).toBe(0);
    expect(e.board.at(e.players[0].capitalIndex).name).toBe("长沙");
    expect(e.players[0].jinnangHand).toEqual(["布防", "投石", "火烧连营", "投石"]);
    expect(e.turnPhase).toBe("AwaitingJinnang");
    e.submitCommand({ type: "useJinnang", cardId: null });
    expect(e.turnPhase).toBe("Roll");
    e.rollAndMove();
    expect(e.presentation.lastRoll?.die).toBe(5);
    expect(e.board.at(e.players[0].position).name).toBe("凉州");
    expect(e.turnPhase).toBe("AwaitingDecision");
  });
});
