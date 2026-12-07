import { afterEach, beforeEach, expect, it } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, pinDice, placePlayer } from "@dafung/core/engine/planter";
import { setAudio } from "@app/fx/audio";
import { anchorMarches, extractBatchEvents } from "@app/fx/event-extract";
import { useFxStore } from "@app/fx/fxStore";
import { present, resetFxOrchestration } from "@app/fx/orchestrator";
import { createEngineSink } from "@app/fx/sinks";
import guanzhongData from "../../packages/core/maps/guanzhong.json";
import { recordAudio } from "../wiring/record-audio";

beforeEach(resetFxOrchestration);
afterEach(() => {
  resetFxOrchestration();
  setAudio(null);
});

function marchToCapital(die: number, resupply = guanzhongData.resupply) {
  const { board, catalog } = loadMap({ ...guanzhongData, resupply });
  const engine = new GameEngine(board, catalog, createDice(7), {
    seats: [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth: 999999,
    startingCash: 10000,
    startingTreasures: 0,
  });
  engine.beginCapitalSelection();
  for (const _ of engine.players) {
    engine.pickCapital(engine.currentSetupPlayerIndex, engine.firstAvailableCapitalIndex());
  }
  const seat = engine.activeIndex;
  const player = engine.activePlayer;
  placePlayer(engine, seat, (player.capitalIndex + board.count - 1) % board.count);
  armPhase(engine, { turnPhase: "Roll" });
  pinDice(engine, "march", [die]);

  const prePositions = engine.players.map((p) => p.position);
  engine.submitCommand({ type: "rollAndMove" });
  expect(player.position).toBe(player.capitalIndex);
  const events = extractBatchEvents(engine, engine.gameEvents, prePositions);
  const sink = createEngineSink();
  anchorMarches(events, sink);
  return { play: () => present(events, sink), player };
}

function arriveSupplyCoin(playerId: string) {
  const fx = useFxStore.getState();
  const fly = fx.cashFlies.find((f) => f.playerId === playerId);
  if (!fly) throw new Error("都城补给没有发出归账铜钱");
  fx.removeCashFly(fly.id)?.onArrival?.();
}

it("路过己都城时门闩声在补给归账前发出", async () => {
  const sounds = recordAudio();
  const { play, player } = marchToCapital(3);
  await play();
  expect(sounds).toEqual(["diceLand", "haltLatch"]);
  arriveSupplyCoin(player.id);
  expect(sounds).toEqual(["diceLand", "haltLatch", "coin"]);
});

it("正落己都城时，补给声随银两归账", async () => {
  const sounds = recordAudio();
  const { play, player } = marchToCapital(1);
  await play();
  expect(sounds).toEqual(["diceLand"]);
  arriveSupplyCoin(player.id);
  expect(sounds).toEqual(["diceLand", "coin"]);
});

it("都城无补给银两时只响骰签声", async () => {
  const sounds = recordAudio();
  await marchToCapital(1, 0).play();
  expect(useFxStore.getState().cashFlies).toHaveLength(0);
  expect(sounds).toEqual(["diceLand"]);
});
