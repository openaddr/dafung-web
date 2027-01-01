import { expect, it } from "bun:test";
import { warReportView } from "@app/fx/war-report";
import { WarReportReader } from "@dafung/core/protocol/seat-queries";
import { finishSetup, makeEngine } from "../guanzhong-opening";
import { seatReplicaForTest } from "../online/seat-replica-fixture";

it("战报按揭晓进度累计未读，续读和回退不改变已交付的阅读范围", () => {
  const game = finishSetup(makeEngine(7));
  game.endTurn();
  const { log } = seatReplicaForTest(game, 0).snapshot;
  const last = log.at(-1)!;
  const seq = last.broadcast!.at(-1)!.seq;
  const reader = new WarReportReader();
  const view = (through: number, history = log) =>
    warReportView(
      reader,
      history,
      [],
      { pending: [], frame: null },
      {
        round: last.round,
        turn: last.turn,
        seat: 1,
        actionId: through,
        seq: through,
        marching: false,
      },
      [],
      false,
    );
  const before = view(seq - 1, log.slice(0, -1));
  const read = before.read(null);
  expect(view(seq - 1).unread(read)).toBe(0);
  const revealed = view(seq);
  expect(revealed.unread(read)).toBe(1);
  expect(revealed.slice(before.length)).toEqual([expect.objectContaining({ brief: last.brief })]);
  expect(before.slice(before.length)).toEqual([]);
  expect(view(seq - 1).unread(read)).toBe(0);
  expect(view(seq, log.slice(0, -1)).unread(read)).toBe(0);
  expect(view(seq).unread(read)).toBe(1);
});
