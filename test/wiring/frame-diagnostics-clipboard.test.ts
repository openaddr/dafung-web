import { afterAll, aroundEach, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { copyDiagnosticSummary, exportDiagnostics } from "@app/diagExport";
import { archiveGameLog } from "@app/gameLogArchive";
import { GameEngine } from "@dafung/core/engine/authority";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createDice } from "@dafung/core/engine/dice";
import { armPhase, giveJinnang, grantProperty, setCash } from "@dafung/core/engine/planter";
import guanzhong from "../../packages/core/maps/guanzhong.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";
import { seatSummary } from "./seat-summary";
import { withIndexedDb } from "../infra/indexed-db";

aroundEach(withIndexedDb);

const file = "content://diagnostics/old-game.txt";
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
  expect(fileName.endsWith(".txt")).toBe(true);
  expect(saved).toEqual({ path: file, bytes: Buffer.byteLength(content) });
  return { content, data: JSON.parse(content.split("\n【采集明细】\n")[1]) };
}

beforeAll(() => {
  ensureHappyDom();
  Object.defineProperty(globalThis, "isTauri", { configurable: true, value: true });
  mockIPC(writeNative);
});

afterAll(async () => {
  clearMocks();
  Reflect.deleteProperty(globalThis, "isTauri");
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

  const { content, data } = await saveBundle("old-game");
  expect(content).toContain("蜀购入长安");
  expect(content).not.toContain("另一局的日志");
  expect(data).toMatchObject({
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
  const { content, data } = await saveBundle(gameId);
  expect(data.statistics).toEqual(statistics);
  const overview = content.split("【逐回合经过】")[0];
  expect(overview).toMatch(/座位 1[^\n]*护盾吸收 3 点/u);
  expect(data.missing.statistics).toBeUndefined();
  expect(content.split(JSON.stringify(statistics))).toHaveLength(2);
  expect(content.indexOf("【逐回合经过】")).toBeGreaterThan(0);
  expect(content.indexOf("【逐笔对账】")).toBeGreaterThan(content.indexOf("【逐回合经过】"));
  expect(content.length).toBeLessThan(JSON.stringify({ log, statistics }).length);
  // 按文件声明的列和行号独立读回，逐条核对同拍的护盾、受击和现金，禁止静默漏行。
  const section = (name: string) =>
    content
      .split("【" + name + "】\n")[1]
      .split("\n【")[0]
      .split("\n");
  const briefs: { round: number; turn: number; brief: string }[] = [];
  let round = -1;
  let turn = -1;
  for (const line of section("逐回合经过")) {
    if (line.startsWith("\t")) {
      briefs.push({ round, turn, brief: JSON.parse('"' + line.slice(1) + '"') });
    } else {
      const match = /^第(\d+)轮 第(\d+)回合 #(\d+)$/u.exec(line)!;
      round = Number(match[1]);
      turn = Number(match[2]);
      expect(Number(match[3])).toBe(briefs.length);
    }
  }
  const facts = new Map<number, { kind: string; seq: number }[]>();
  let kind = "";
  let columns: string[] = [];
  for (const line of section("公开播报")) {
    if (!line.startsWith("[")) {
      [kind, , ...columns] = line.split("\t");
      continue;
    }
    const [index, ...row] = JSON.parse(line);
    const body = Object.fromEntries(columns.map((key, i) => [key, row[i]]));
    const group = facts.get(index) ?? [];
    group.push({ kind, ...body, seq: body.seq });
    facts.set(index, group);
  }
  const restored = section("逐笔对账")
    .slice(1)
    .map((line, i) => {
      const [ms, player, category, field, extra] = line.split("\t");
      const detail = JSON.parse('"' + field + '"');
      const broadcast = facts.get(i);
      return {
        ...briefs[i],
        ts: data.logStartAt + Number(ms),
        player: player === "" ? null : JSON.parse(player),
        category,
        detail:
          category === "final" ? { ...JSON.parse(detail), statistics: data.statistics } : detail,
        ...(extra === undefined ? {} : JSON.parse(extra)),
        ...(broadcast === undefined ? {} : { broadcast: broadcast.sort((a, b) => a.seq - b.seq) }),
      };
    });
  expect(restored).toEqual(
    JSON.parse(
      JSON.stringify(
        log.map((row) =>
          row.category === "final" ? { ...row, detail: JSON.parse(row.detail) } : row,
        ),
      ),
    ),
  );
});
