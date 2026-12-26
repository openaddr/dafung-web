import { afterAll, beforeAll, expect, it } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TESTIDS } from "@app/screens/game/testids";
import { TREASURE_ART_URLS } from "@app/components/card/treasure-art";
import { GameEngine, type GameCommand } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, armVisitor, giveTreasure, setCash } from "@dafung/core/engine/planter";
import { createTreasureDeck } from "@dafung/core/engine/treasures";
import mapData from "../../packages/core/maps/guanzhong.json";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { cardPaints, ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { installControlledClock } from "./controlled-clock";

beforeAll(ensureHappyDom);
afterAll(releaseHappyDom);

function playingGame() {
  const { board, catalog } = loadMap(mapData);
  const game = new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    targetNetWorth: 30_000,
    startingCash: 10_000,
    startingTreasures: 0,
  });
  game.beginCapitalSelection();
  while (game.phase === "Setup")
    expect(
      game.pickCapital(game.currentSetupPlayerIndex, game.firstAvailableCapitalIndex()).ok,
    ).toBe(true);
  return game;
}

it("同款珍宝成交保留选择，末件入托管改选目录首件，买回也不跳回", async () => {
  const { TreasurePanel } = await import("@app/screens/game/TreasurePanel");
  const game = playingGame();
  const buyer = game.activeIndex;
  const seller = 1 - buyer;
  const deck = createTreasureDeck();
  const [first, second] = deck.filter((t) => t.name === "小斛");
  const hat = deck.find((t) => t.name === "草帽")!;
  giveTreasure(game, seller, [first, second, hat]);
  setCash(game, buyer, 200);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const selected = () => host.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label");
  const render = (treasures: typeof deck, hidden = false) =>
    act(() => {
      root.render(<TreasurePanel treasures={treasures} hidden={hidden} inert={false} />);
    });
  function sell(owner: number, treasureId: string) {
    armVisitor(game, game.board.at(game.players[owner].capitalIndex).propertyId, owner);
    armPhase(game, { activeIndex: 1 - owner, turnPhase: "AwaitingTreasureOwner" });
    const replica = seatReplicaForTest(game, seller);
    const submit = (command: GameCommand) => {
      expect(game.submitCommand(command)).toBeUndefined();
      applySeatEventsForTest(replica, game, seller);
      const { players } = replica.snapshot;
      for (const seat of [seller, buyer])
        expect(players[seat].treasures.map((item) => item.id)).toEqual(
          game.players[seat].treasures.map((item) => item.id),
        );
      render(players[seller].treasures, true);
      render(players[seller].treasures);
    };
    submit({ type: "resolveTreasureOwner", action: { type: "fair", treasureId } });
    return submit;
  }
  try {
    await render(seatReplicaForTest(game, seller).snapshot.players[seller].treasures);
    // 手册和右翼会使用不同尺寸的图稿。预热必须覆盖持有者实际打开的牌面。
    const paintings = host.querySelectorAll("canvas");
    expect(paintings).toHaveLength(2);
    for (const canvas of paintings)
      expect(TREASURE_ART_URLS).toContain(cardPaints.get(canvas)!.image.getAttribute("src")!);
    act(() => host.querySelector<HTMLButtonElement>('[aria-label^="小斛"]')!.click());
    expect(selected()).toContain("2 件");
    sell(seller, first.id);
    expect(selected()).toContain("小斛，1 件");
    const settle = sell(seller, second.id);
    expect(game.turnPhase).toBe("AwaitingBankruptcySettle");
    expect(game.players[buyer].treasures).toEqual([first]);
    expect(selected()).toContain("草帽");
    settle({ type: "confirmBankruptcySettle", assets: [{ kind: "treasure", id: first.id }] });
    sell(buyer, second.id);
    expect(selected()).toContain("草帽");
    expect(host.querySelector('[aria-label^="小斛"]')).not.toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each(["切页", "切页再切回", "blur", "resize", "visibilitychange"])(
  "持有技能在按住或等待点击时%s，旧触点不能打开查阅",
  async (interrupt) => {
    const { SkillResourcePanel } = await import("@app/screens/game/SkillResourcePanel");
    const game = playingGame();
    game.gainSkill(0, "yingzi");
    const { players, round, nextSkillDraftRound } = seatReplicaForTest(game, 0).snapshot;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const clock = installControlledClock({ monotonic: true });
    const render = (hidden: boolean) =>
      act(() => {
        root.render(
          <div data-peek-scroll="">
            <SkillResourcePanel
              heldSkills={players[0].heldSkills}
              round={round}
              nextDraftRound={nextSkillDraftRound}
              hidden={hidden}
            />
          </div>,
        );
      });
    try {
      render(false);
      const skill = host.querySelector(`[data-testid="${TESTIDS.skillCard("yingzi")}"]`)!;
      const reading = () =>
        document.querySelector(`[data-testid="${TESTIDS.skillReading}"]`) !== null;
      const touch = { bubbles: true, pointerType: "touch", pointerId: 1, isPrimary: true };
      const down = () => act(() => skill.dispatchEvent(new PointerEvent("pointerdown", touch)));
      const up = () => act(() => skill.dispatchEvent(new PointerEvent("pointerup", touch)));
      const click = () =>
        act(() => skill.dispatchEvent(new PointerEvent("click", { ...touch, detail: 1 })));
      const changingTab = interrupt === "切页" || interrupt === "切页再切回";
      const interruptTouch = () => {
        if (changingTab) render(true);
        else {
          const source = interrupt === "visibilitychange" ? document : window;
          act(() => source.dispatchEvent(new Event(interrupt)));
        }
      };
      down();
      interruptTouch();
      if (interrupt === "切页再切回") {
        await clock.advance(20);
        render(false);
      }
      await clock.advance(500);
      if (interrupt === "切页") render(false);
      expect(reading()).toBe(false);
      up();
      click();
      expect(reading()).toBe(false);

      down();
      up();
      interruptTouch();
      if (changingTab) render(false);
      click();
      expect(reading()).toBe(false);

      down();
      // 旧触点的兼容点击可能迟至下次按下才送达。
      act(() => skill.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
      expect(reading()).toBe(false);
      up();
      click();
      expect(reading()).toBe(true);
    } finally {
      act(() => root.unmount());
      host.remove();
      clock.restore();
    }
  },
);
