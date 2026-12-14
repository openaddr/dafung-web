import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTOPILOT_STEP_MS } from "@dafung/core/engine/timings";
import type { SeatIntent } from "@dafung/core/protocol/seat-interaction";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { MAP } from "../../scripts/engine-helpers";
import { McpTestRoom } from "../../scripts/mcp-test-room";

type SeatCash = Readonly<{ guohao: string; cash: number }>;
type LedgerEntry = ReturnType<McpTestRoom["readLog"]>["entries"][number];

function expectCashLedger(
  opening: readonly SeatCash[],
  terminal: readonly SeatCash[],
  log: readonly LedgerEntry[],
): void {
  const header = log.find(({ category }) => category === "header");
  if (header === undefined || !("detail" in header)) throw new Error("对局日志缺少机读局头");
  const { startingCash } = JSON.parse(header.detail) as { startingCash: number };
  expect(opening.map(({ cash }) => cash)).toEqual(opening.map(() => startingCash));
  const reconstructed = new Map(opening.map(({ guohao }) => [guohao, startingCash]));
  expect(reconstructed.size).toBe(opening.length);
  for (const { player, amount, turn } of log) {
    if (amount === undefined) continue;
    const balance = player === null ? undefined : reconstructed.get(player);
    if (player === null || balance === undefined)
      throw new Error(`第 ${turn} 回合的现金收支缺少已知国号 (${player})`);
    reconstructed.set(player, balance + amount);
  }
  expect(Object.fromEntries(reconstructed)).toEqual(
    Object.fromEntries(terminal.map(({ guohao, cash }) => [guohao, cash])),
  );
}

// 关中种子 1662 第 104 回合，滇欠幽 2,400 两，手头仅有 2,117 两。
const seed = 1662;
const settlements = [
  {
    label: "变卖清偿",
    assets: [
      { kind: "treasure", id: "suanchou-18" },
      { kind: "property", id: "prop-xiapi" },
    ],
  },
  { label: "认破产", assets: [] },
] as const;

// 两局都走完选都、托管和终局，定向验证时才运行。
const itSlow = it.skipIf(!process.env.DAFUNG_SLOW);
for (const { label, assets } of settlements) {
  itSlow(
    `关中种子 ${seed} ${label}后可按对局日志逐席回算终局现金`,
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "dafung-mcp-ledger-"));
      const room = new McpTestRoom(new FileRoomPersistence(directory), {
        seatCount: 4,
        botIdx: new Set(),
        hostConfig: { seed, target: 10_000 },
      });
      try {
        const seats = [room.host, room.join(), room.join(), room.join()];
        room.pickMap(room.host, "guanzhong", new Set(["guanzhong"]));
        await room.start(room.host, () => MAP);

        function observe(seat = 0) {
          const { view } = room.observe(seats[seat]);
          if (view === null) throw new Error(`种子 ${seed} 的座位 ${seat} 缺少开局摘要`);
          return view;
        }

        async function act(
          seat: number,
          intent: SeatIntent,
          status: "draft" | "submitted" = "submitted",
        ) {
          const view = observe(seat);
          const point =
            intent.type === "setAutoPilot" ? view.autopilot?.decisionPoint : view.decisionPoint;
          if (point == null)
            throw new Error(`种子 ${seed} 的座位 ${seat} 缺少 ${intent.type} 授权`);
          const result = await room.act(seats[seat], intent, point);
          expect(result).toMatchObject(
            status === "draft" ? { status } : { status, receipt: { outcome: "accepted" } },
          );
        }

        async function advanceUntil(
          stop: (snapshot: ReturnType<typeof observe>["snapshot"]) => boolean,
        ) {
          let { snapshot } = observe();
          for (let step = 0; step < 600; step++) {
            if (stop(snapshot)) return snapshot;
            if (snapshot.phase === "GameOver") break;
            await room.advance(room.clockToken, AUTOPILOT_STEP_MS);
            snapshot = observe().snapshot;
          }
          throw new Error(
            `种子 ${seed} 在第 ${snapshot.turnNumber} 回合 ${snapshot.turnPhase} 未到达预期局面`,
          );
        }

        const opening = observe().snapshot;
        const first = opening.currentSetupPlayerIndex;
        for (const { seat } of seats) {
          if (seat !== first) await act(seat, { type: "setAutoPilot", on: true });
        }
        await act(first, { type: "setAutoPilot", on: true });

        const debt = await advanceUntil(
          ({ turnPhase }) => turnPhase === "AwaitingBankruptcySettle",
        );
        expect(debt).toMatchObject({ turnNumber: 104, decisionOwner: 3 });
        const debtor = debt.decisionOwner;
        await act(debtor, { type: "setAutoPilot", on: false });
        for (const asset of assets)
          await act(debtor, { type: "addBankruptcyAsset", asset }, "draft");
        const declaresBankruptcy = assets.length === 0;
        await act(debtor, { type: declaresBankruptcy ? "declareBankruptcy" : "confirm" });
        expect(observe().snapshot.players[debtor].isBankrupt).toBe(declaresBankruptcy);
        if (!declaresBankruptcy) await act(debtor, { type: "setAutoPilot", on: true });

        const terminal = await advanceUntil(({ phase }) => phase === "GameOver");
        const log: LedgerEntry[] = [];
        for (let offset = 0; offset < terminal.logCount;) {
          const page = room.readLog(room.host, offset, 100, "structured");
          if (page.nextOffset <= offset) throw new Error(`对局日志停在第 ${offset} 行`);
          log.push(...page.entries);
          offset = page.nextOffset;
        }
        expect(log).toHaveLength(terminal.logCount);
        expectCashLedger(opening.players, terminal.players, log);
      } finally {
        room.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
    60_000,
  );
}
