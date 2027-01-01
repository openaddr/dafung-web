import { afterAll, afterEach, aroundEach, beforeAll, expect, it } from "bun:test";
import { TESTIDS } from "@app/screens/game/testids";
import { armFirstTrend, armPhase, giveJinnang, setJinnangPiles } from "@dafung/core/engine/planter";
import type { PlayerCommand } from "@dafung/core/protocol/wire";
import { withIndexedDb } from "../infra/indexed-db";
import { ensureGameDom, releaseHappyDom } from "./happy-dom-register";
import { click, matchScreenHost, q, seedPlayingEngine } from "./match-screen";
import { seatSummary } from "./seat-summary";

const screen = matchScreenHost();
aroundEach(withIndexedDb);
beforeAll(ensureGameDom);
afterEach(screen.cleanup);
afterAll(async () => {
  await Bun.sleep(0);
  await releaseHappyDom();
});

it.each(["首攻", "追击"])(
  "八席文和乱武%s，选牌与选城都能核对目标，得牌后可以立即继续出牌",
  async (mode) => {
    const { GameController } = await import("@app/controllers/controller");
    const { GameScreen } = await import("@app/screens/game/GameScreen");
    // 蜀为本轮首动，下一席魏在同轮接手追击。
    const g = seedPlayingEngine(
      ["魏", "吴", "燕", "赵", "齐", "楚", "秦", "蜀"].map((guohao) => ({
        name: guohao,
        guohao,
        isBot: false,
      })),
      1,
    );
    const wei = g.players[0];
    const shu = g.players[7];
    armPhase(g, {
      activeIndex: mode === "首攻" ? 0 : 7,
      turnPhase: "AwaitingJinnang",
      round: 8,
      turnNumber: mode === "首攻" ? 58 : 57,
    });
    armFirstTrend(g, "文和乱武");
    for (const seat of g.players.keys())
      giveJinnang(g, seat, seat === 0 || seat === 7 ? ["投石"] : []);
    if (mode === "追击") {
      setJinnangPiles(g, ["投石", "投石"], []);
      const cmd = { type: "useJinnang", cardId: "投石" } as const;
      expect(g.submitCommand(cmd)).toBeUndefined();
      expect(g.submitCommand({ ...cmd, targets: [wei.capitalIndex] })).toBeUndefined();
      expect(shu.jinnangHand).toEqual(["投石", "投石"]);
      g.endTurn();
      giveJinnang(g, 0, ["投石"]);
    }
    setJinnangPiles(g, ["布防", "急行令"], []);
    class Controller extends GameController {
      protected readonly mySeat = 0;
      private decision = 0;
      protected submitCommand(cmd: PlayerCommand) {
        if (cmd.type !== "useJinnang") throw new Error(`出牌阶段收到 ${cmd.type}`);
        expect(g.submitCommand(cmd)).toBeUndefined();
        this.resync();
      }
      resync() {
        const frame = seatSummary(g, 0, {
          decisionPoint: String(++this.decision),
          decisionOptions: { kind: "playJinnang" },
        });
        this.acceptSeatSummary(frame, performance.now());
        this.sync();
      }
    }
    const { el, snap } = screen.mountPlaying(g, new Controller(g), <GameScreen />);
    const trend = () => q(el, TESTIDS.worldTrend)!.getAttribute("aria-label");
    const target = mode === "首攻" ? "无人被追击" : "追击目标 蜀";
    click(q(el, TESTIDS.jinnangToggle)!);
    expect(trend()).toContain(target);
    click(q(el, TESTIDS.jinnangCard("投石"))!);
    click(q(el, TESTIDS.actionbarPlay)!);
    click(el.querySelector(TESTIDS.cityTarget(shu.capitalIndex))!);
    expect(trend()).toContain(target);
    click(q(el, TESTIDS.actionbarTarget)!);
    expect(trend()).toContain("追击目标 魏");
    expect(trend()).toContain(`${mode}得 2 张`);
    expect(trend()).toContain("本席再攻不领牌");
    expect(snap().players[0].jinnangHand).toEqual(["急行令", "布防"]);
    const observer = seatSummary(g, 3);
    expect(observer.trend!.pursuitTarget).toBe(0);
    expect(observer.players[0]).toMatchObject({ jinnangHandCount: 2, jinnangHand: [] });
    click(q(el, TESTIDS.jinnangCard("急行令"))!);
    click(q(el, TESTIDS.actionbarPlay)!);
    expect(trend()).not.toContain("得 2 张");
    expect(snap().jinnangDiscard.at(-1)).toBe("急行令");
    expect(snap().players[0].jinnangHand).toEqual(["布防"]);
  },
);
