import { expect, it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import type { GameControllerDiagnosticEvent } from "@app/controllers/controller";
import { LocalController } from "@app/controllers/local";
import { waitForGameArchive } from "@app/gameLogArchive";
import { createWorkerClock } from "@app/net/worker-clock";
import { useGameStore } from "@app/store/gameStore";
import { MAP } from "../../scripts/engine-helpers";

it("单机座位意图的受理回执先于选都结果，非法草选不提交", async () => {
  const originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
  const clock = createWorkerClock();
  clock.pause();
  const controller = new LocalController(
    MAP,
    {
      seats: [
        { name: "诸侯1", isBot: false, guohao: "魏" },
        { name: "诸侯2", isBot: true },
      ],
      seed: 1,
      mapId: "guanzhong",
      botStepMs: 0,
    },
    clock,
  );
  const events: GameControllerDiagnosticEvent[] = [];
  const { gameId } = controller.seatSnapshot!;
  try {
    controller.subscribeDiagnostics((event) => {
      if (event.kind === "command") events.push(event);
    });
    const tileIndex = controller.seatView.capital!.options[0].tileIndex;
    expect(controller.dispatchIntent({ type: "selectCapital", tileIndex: -1 })).toEqual({
      status: "unavailable",
      reason: "本席没有此候选城",
    });
    expect(events).toEqual([]);

    const logOffset = controller.seatSnapshot!.log.length;
    expect(controller.dispatchIntent({ type: "selectCapital", tileIndex }).status).toBe("draft");
    expect(controller.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
    await Promise.resolve(); // 回执先到，状态批仍在合并。
    expect(events).toEqual([
      {
        kind: "command",
        stage: "sent",
        gameId,
        command: "pickCapital",
        id: 1,
        at: expect.any(Number),
      },
      {
        kind: "command",
        stage: "result",
        outcome: "accepted",
        gameId,
        command: "pickCapital",
        id: 1,
        at: expect.any(Number),
        logOffset,
      },
    ]);
    expect(controller.diagnosticInteraction.pending).toBe(true);
    expect(controller.seatSnapshot!.players[0].capitalIndex).toBe(-1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.seatSnapshot!.players[0].capitalIndex).toBe(tileIndex);
    expect(controller.diagnosticInteraction.pending).toBe(false);
  } finally {
    controller.destroy();
    useGameStore.getState().reset();
    await waitForGameArchive(gameId);
    if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});
