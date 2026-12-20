import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { IDBFactory } from "fake-indexeddb";
import { copyDiagnosticSummary, exportDiagnostics } from "@app/diagExport";
import { archiveGameLog } from "@app/gameLogArchive";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, giveJinnang, grantProperty, setCash } from "@dafung/core/engine/planter";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { seatSummary } from "./seat-summary";

const file = "content://diagnostics/old-game.json";
const writeNative = mock((cmd: string, payload?: unknown) => {
  if (cmd === "plugin:clipboard-manager|write_text") return;
  if (cmd !== "plugin:diagnostic-save|save") throw new Error(`未预期的原生命令 ${cmd}`);
  return {
    path: file,
    bytes: new TextEncoder().encode((payload as { content: string }).content).length,
  };
});

async function saveBundle(gameId: string) {
  const { saved } = await exportDiagnostics(gameId);
  const { fileName, content } = writeNative.mock.calls.at(-1)![1] as {
    fileName: string;
    content: string;
  };
  expect(fileName).toContain(gameId);
  expect(saved).toEqual({ path: file, bytes: Buffer.byteLength(content) });
  return JSON.parse(content);
}
const indexedDb = new IDBFactory();
let originalIndexedDb: PropertyDescriptor | undefined;

beforeAll(() => {
  ensureHappyDom();
  originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: indexedDb });
  Object.defineProperty(globalThis, "isTauri", { configurable: true, value: true });
  mockIPC(writeNative);
});

afterAll(async () => {
  clearMocks();
  Reflect.deleteProperty(globalThis, "isTauri");
  await new Promise<void>((resolve, reject) => {
    const deletion = indexedDb.deleteDatabase("dafung-logs");
    deletion.onsuccess = () => resolve();
    deletion.onerror = () => reject(deletion.error);
  });
  if (originalIndexedDb) Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
  await releaseHappyDom();
});

test("旧局只有对局日志时，APK 仍可通过原生命令复制所选局摘要", async () => {
  using writeWeb = spyOn(navigator.clipboard, "writeText").mockImplementation(async () => {
    throw new DOMException("Write permission denied.", "NotAllowedError");
  });
  const ts = Date.now();
  const log = { ts, round: 1, turn: 2, player: "蜀", category: "buy" as const, detail: "" };
  await archiveGameLog(
    { gameId: "old-game", mode: "solo", mapId: "guanzhong" },
    [{ ...log, brief: "蜀购入长安" }],
    ts,
  );
  await archiveGameLog(
    { gameId: "new-game", mode: "solo", mapId: "guanzhong" },
    [{ ...log, brief: "另一局的日志" }],
    ts,
  );

  await copyDiagnosticSummary("old-game");

  const [command, payload] = writeNative.mock.calls[0];
  expect(command).toBe("plugin:clipboard-manager|write_text");
  const { text } = payload as { text: string };
  expect(text).toMatch(/^对局诊断摘要[^\n]*old-game[^\n]*\n[\s\S]*帧诊未采样[\s\S]*蜀购入长安/u);
  expect(text).not.toMatch(/new-game|另一局的日志/u);
  expect(writeWeb).not.toHaveBeenCalled();

  const bundle = await saveBundle("old-game");
  expect(bundle).toMatchObject({
    gameId: "old-game",
    statistics: null,
    timeline: null,
    perf: null,
    missing: {
      timeline: expect.any(String),
      perf: expect.any(String),
      statistics: expect.any(String),
    },
  });
});

test("保存诊断时直接交付终局行统计", async () => {
  const { board, catalog } = loadMap(guanzhong);
  const game = new GameEngine(board, catalog, createDice(7), {
    seats: ["魏", "蜀", "吴"].map((guohao) => ({ name: guohao, guohao, isBot: false })),
    mapId: "guanzhong",
    startingCash: 10000,
    targetNetWorth: 30000,
    startingTreasures: 0,
  });
  grantProperty(game, 1, board.at(1).propertyId, 3);
  for (const [activeIndex, cardId] of [
    [1, "布防"],
    [0, "投石"],
  ] as const) {
    armPhase(game, { phase: "Playing", activeIndex, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, activeIndex, [cardId]);
    game.submitCommand({ type: "useJinnang", cardId });
    game.submitCommand({ type: "useJinnang", cardId, targets: [1] });
  }
  setCash(game, 1, 30001);
  armPhase(game, { turnPhase: "EndTurn" });
  game.endTurn();

  const { gameId, log, statistics } = seatSummary(game, 0);
  expect(statistics?.seats[1].city).toMatchObject({ blocked: 3, taken: 0 });
  await archiveGameLog({ gameId, mode: "online", mapId: "guanzhong" }, log, Date.now());
  const bundle = await saveBundle(gameId);
  expect(bundle.statistics).toEqual(statistics);
  expect(bundle.missing.statistics).toBeUndefined();
});
