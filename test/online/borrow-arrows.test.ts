import { expect, it } from "bun:test";
import { readBroadcastHistory } from "@app/fx/recent-broadcast";
import { botAct } from "@dafung/core/engine/bot";
import type { GameEngine } from "@dafung/core/engine/authority";
import { remainingJinnang } from "../jinnang-hand";
import {
  armDebt,
  armHeldSkill,
  armPhase,
  armStratagem,
  giveJinnang,
  placePlayer,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { assembleGameLogDelta, INITIAL_GAME_LOG_CURSOR } from "@dafung/core/room/seat-projection";
import { finishSetup, makeEngine } from "../guanzhong-opening";
import { applySeatEventsForTest, seatReplicaForTest } from "./seat-replica-fixture";
import { recentReceipts } from "../broadcast-receipts";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { openHeadlessTestRoom } from "./headless-player-room";
import { eventFrame, isReceipt } from "./seat-frames";

function dealPiles(game: GameEngine, discard: string[]) {
  setJinnangPiles(game, remainingJinnang(game, discard), discard);
}

it("破产与攻城合批，三席按入堆顺序借走原牌，战报和重连历史不留破产手牌顺序", () => {
  const game = makeEngine(
    7,
    [..."魏蜀吴"].map((guohao) => ({ name: guohao, guohao, isBot: guohao === "蜀" })),
  );
  finishSetup(game);
  armPhase(game, { activeIndex: 0 });
  armDebt(game, 20_000, null);
  armHeldSkill(game, 2, "caochuanjiejian");
  giveJinnang(game, 0, ["火烧连营", "投石"]);
  giveJinnang(game, 1, ["投石"]);
  giveJinnang(game, 2, []);
  setJinnangPiles(game, ["投石", "投石", "投石"], []);
  const replicas = game.players.map((_, seat) => seatReplicaForTest(game, seat));
  expect(replicas[2].snapshot.players[0].jinnangHand).toBeEmpty();
  expect(game.submitCommand({ type: "declareBankruptcy" })).toBeUndefined();
  const bankruptcy = game.gameEvents;
  const departure = bankruptcy.find((event) => event.kind === "playerBankrupt")!;
  expect(departure.discardedCardIds).toEqual(["火烧连营", "投石"]);
  botAct(game);
  const { message } = assembleGameLogDelta(game, INITIAL_GAME_LOG_CURSOR, 0);
  for (const [seat, replica] of replicas.entries()) {
    applySeatEventsForTest(replica, game, seat, [...bankruptcy, ...game.gameEvents]);
    replica.appendLog(message!);
    for (const { snapshot } of [replica, seatReplicaForTest(game, seat)]) {
      const history = snapshot.log.flatMap(({ broadcast }) =>
        broadcast === undefined ? [] : broadcast,
      );
      const exit = history.find((record) => record.kind === "playerBankrupt");
      expect(exit).toMatchObject({ seat: 0, creditorSeat: null, sweptCash: departure.sweptCash });
      expect(exit).not.toHaveProperty("discardedCardIds");
      const { groups } = readBroadcastHistory(snapshot, game.board);
      expect(
        groups.flatMap(({ actions }) => actions).some((action) => action.bankruptcy?.seat === 0),
      ).toBe(true);
      expect(snapshot.jinnangDiscard).toEqual(game.jinnangDiscard);
      expect(snapshot.players[0]).toMatchObject({ isBankrupt: true, jinnangHandCount: 0 });
      expect(snapshot.players[2]).toMatchObject({
        jinnangHand: seat === 2 ? ["投石"] : [],
        jinnangHandCount: 1,
      });
    }
  }
});

it("借箭缺原牌或混入其他技能的载荷时拒收整批，历史播报也拒绝错误回执", () => {
  const game = makeEngine();
  finishSetup(game);
  armHeldSkill(game, 0, "caochuanjiejian");
  armHeldSkill(game, 0, "suifeng");
  setJinnangPiles(game, [], ["投石"]);
  const replica = seatReplicaForTest(game, 1);
  const before = replica.snapshot;
  const base = { kind: "skillFired", seat: 0, turn: game.turnNumber, round: game.round } as const;
  const borrowed = { attackCardId: "投石", cardId: "投石", discardIndex: 0 };
  for (const event of [
    { ...base, skillId: "caochuanjiejian", moment: "SiegeHit" },
    { ...base, skillId: "suifeng", moment: "TurnStart", borrowed },
    {
      ...base,
      skillId: "caochuanjiejian",
      moment: "SiegeHit",
      borrowed,
      propertyId: "prop-xuchang",
    },
  ] as const) {
    expect(() => applySeatEventsForTest(replica, game, 1, [event])).toThrow(/草船借箭/);
    expect(replica.snapshot).toBe(before);
    expect(() => recentReceipts(game, [event])).toThrow(/草船借箭/);
  }
});

it.each(["冲车", "净化"])("重发冲车，三席只见城主收下一张【%s】", async (cardId) => {
  const skillId = "caochuanjiejian";
  const stratagem = cardId === "净化";
  const old = stratagem ? ["净化", "增援"] : [];
  const counter = stratagem ? ["识破诡计"] : [];
  const room = await openHeadlessTestRoom(["军情密探", ...counter], (game) => {
    if (stratagem) {
      armPhase(game, { round: 13 });
      armStratagem(game, "冲车");
    }
    game.gainSkill(1, skillId);
    giveJinnang(game, 0, [cardId, ...counter, "急行令"]);
    dealPiles(game, old);
    const city = game.board.at(game.players[1].capitalIndex);
    placePlayer(game, 0, city.index);
    return city;
  });
  const peers = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const [attacker, owner] = peers;
  const receive = (kind: Parameters<typeof eventFrame>[0]) =>
    Promise.all(peers.map((p) => p.readUntil(eventFrame(kind), kind)));
  try {
    const [wire] = await Promise.all(peers.map(room.connect));
    const { index, propertyId } = room.scenario!;
    const { cash } = attacker.view.snapshot.players[0];
    const type = stratagem ? "selectStratagem" : "selectCard";
    expect(attacker.act({ type, handIndex: 0 }).status).toBe("draft");
    expect(attacker.act({ type: "confirm" }).status).toBe("submitted");
    await attacker.readUntil(eventFrame("jinnangTargetStepChanged"), "冲车选城");
    const attack = {
      roomId: room.id,
      seat: 0,
      decisionPoint: attacker.view.decisionPoint!,
      submissionId: "冲车攻都",
      cmd: {
        type: "useJinnang" as const,
        cardId,
        asCardId: stratagem ? "冲车" : undefined,
        handIndex: 0,
        targets: [index],
      },
    };
    wire.sendSubmission(attack);
    if (stratagem) {
      for (const frame of await receive("reactionOpened")) {
        expect(frame.events.find((event) => event.kind === "jinnangAnnounced")).toMatchObject({
          seat: 0,
          cardId: "冲车",
          originalCardId: "净化",
          targetTiles: [index],
        });
      }
      expect(owner.act({ type: "confirm" }).status).toBe("submitted");
      await receive("reactionOpened");
      room.restart();
      await Promise.all(peers.map(room.connect));
      for (const p of peers) {
        expect(p.view.snapshot.jinnangDiscard).toEqual([...old, "净化", "识破诡计"]);
        expect(p.view.snapshot.players[1].heldSkills[0].lastFiredRound).toBeNull();
      }
      expect(attacker.act({ type: "confirm" }).status).toBe("submitted");
    }
    const frames = await receive("propertyDamaged");
    for (const [i, frame] of frames.entries()) {
      const fired = frame.events.find((event) => event.kind === "skillFired");
      expect(fired).toMatchObject({
        seat: 1,
        skillId,
        borrowed: { attackCardId: "冲车", cardId, discardIndex: old.length },
      });
      if (i === 1) expect(fired?.handIndex).toBe(1);
      else expect(fired).not.toHaveProperty("handIndex");
    }

    const isBorrow = ({ brief }: { brief: string }) => brief.includes("触发【草船借箭】");
    function verify() {
      for (const p of peers) {
        const { players, round, jinnangDiscard, jinnangDeckCount, trend, pendingDebt, turnPhase } =
          p.view.snapshot;
        expect(players[0]).toMatchObject({
          cash: cash + 45,
          jinnangHand: p === attacker ? ["急行令"] : [],
          jinnangHandCount: 1,
        });
        expect(players[1]).toMatchObject({
          jinnangHand: p === owner ? ["军情密探", cardId] : [],
          jinnangHandCount: 2,
          heldSkills: [{ skillId, lastFiredRound: round }],
        });
        expect(players[1].properties).toContainEqual(
          expect.objectContaining({ propertyId, defense: 31 }),
        );
        if (stratagem) expect(trend?.stratagem).toEqual({ cardId: "冲车", usedSeats: [0] });
        expect(jinnangDiscard).toEqual(stratagem ? [...old, "识破诡计", "识破诡计"] : []);
        const count = players.reduce((n, player) => n + player.jinnangHandCount, 0);
        expect(jinnangDeckCount + jinnangDiscard.length + count).toBe(108);
        expect(pendingDebt).toBeNull();
        expect(turnPhase).toBe("AwaitingJinnang");
        const report = p.queries.warReport.filter(isBorrow);
        expect(report).toHaveLength(1);
        expect(report[0].brief).toMatch(
          stratagem ? /吴.*草船借箭.*【冲车】.*收下.*【净化】/ : /吴.*草船借箭.*收下.*【冲车】/,
        );
        expect(JSON.stringify(p.view.snapshot.log)).not.toMatch(/handIndex|军情密探|急行令/);
      }
    }
    await Promise.all(
      peers.map((p) =>
        p.readUntil(
          (m) =>
            (m.type === "snapshot" && m.log.some(isBorrow)) ||
            (m.type === "gameLog" && m.lines.some(isBorrow)),
          "借箭战报",
        ),
      ),
    );
    verify();
    room.restart();
    const [rejoined] = await Promise.all(peers.map(room.connect));
    rejoined.sendSubmission(attack);
    expect(await attacker.readUntil(isReceipt, "重发冲车")).toMatchObject({
      outcome: "accepted",
      submissionId: attack.submissionId,
    });
    verify();
  } finally {
    for (const p of peers) p.close();
    await room.close();
  }
});

it("借来的投石能被识破保护，也参与后续逐张拆牌，三席短断后可追溯收牌与弃置", async () => {
  const hidden = ["军情密探", "急行令", "军情密探"];
  const old = ["投石", "增援"];
  const room = await openHeadlessTestRoom(["识破诡计", ...hidden], (game) => {
    game.gainSkill(1, "caochuanjiejian");
    giveJinnang(game, 0, ["投石", "过河拆桥", "过河拆桥", "过河拆桥"]);
    dealPiles(game, old);
    const city = game.players[1].capitalIndex;
    placePlayer(game, 0, city);
    return city;
  });
  const peers = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const [attacker, owner] = peers;
  const receive = (kind: Parameters<typeof eventFrame>[0]) =>
    Promise.all(
      peers.map(async (p) => {
        const frame = await p.readUntil(eventFrame(kind), kind);
        if (p !== owner) expect(JSON.stringify(frame)).not.toContain("军情密探");
        return frame;
      }),
    );
  async function play(id: number) {
    expect(attacker.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
    expect(attacker.act({ type: "confirm" }).status).toBe("submitted");
    await attacker.readUntil(eventFrame("jinnangTargetStepChanged"), "选择锦囊目标");
    expect(attacker.act({ type: "toggleTarget", id }).status).toBe("draft");
    expect(attacker.act({ type: "confirm" }).status).toBe("submitted");
  }
  function verify(hand: string[], discard: string[]) {
    for (const p of peers) {
      const { players, jinnangDiscard, jinnangDeckCount, log } = p.view.snapshot;
      expect(players[1]).toMatchObject({
        jinnangHand: p === owner ? hand : [],
        jinnangHandCount: hand.length,
      });
      expect(jinnangDiscard).toEqual(discard);
      const count = players.reduce((n, player) => n + player.jinnangHandCount, 0);
      expect(jinnangDeckCount + jinnangDiscard.length + count).toBe(108);
      expect(JSON.stringify(log)).not.toMatch(/军情密探|handIndex/);
    }
  }

  try {
    await Promise.all(peers.map(room.connect));
    await play(room.scenario!);
    await receive("reactionOpened");
    verify(["识破诡计", ...hidden], [...old, "投石"]);
    expect(owner.act({ type: "pass" }).status).toBe("submitted");
    await receive("skillFired");
    verify(["识破诡计", ...hidden, "投石"], old);
    await Promise.all(peers.map(room.connect));
    verify(["识破诡计", ...hidden, "投石"], old);

    await play(1);
    await receive("reactionOpened");
    verify(["识破诡计", ...hidden, "投石"], [...old, "过河拆桥"]);
    expect(owner.act({ type: "confirm" }).status).toBe("submitted");
    await receive("jinnangVoided");
    const countered = [...old, "过河拆桥", "识破诡计"];
    verify([...hidden, "投石"], countered);

    // 固定房间的两次随机值约为 0.308、0.892。四张中取第二张，三张中取末张。
    await play(1);
    await receive("dismantleResolved");
    const first = [...countered, "过河拆桥", "急行令"];
    verify(["军情密探", "军情密探", "投石"], first);
    await play(1);
    const frames = await receive("dismantleResolved");
    for (const [seat, frame] of frames.entries()) {
      const result = frame.events.find((event) => event.kind === "dismantleResolved");
      expect(result).toMatchObject({ seat: 0, targetSeat: 1, discardedCardId: "投石" });
      if (seat === 1) expect(result?.handIndex).toBe(2);
      else expect(result).not.toHaveProperty("handIndex");
    }
    const final = [...first, "过河拆桥", "投石"];
    verify(["军情密探", "军情密探"], final);
    await Promise.all(peers.map(room.connect));
    verify(["军情密探", "军情密探"], final);
    for (const p of peers) {
      const report = p.queries.warReport.map(({ brief }) => brief);
      expect(report.filter((line) => /收下|弃置/.test(line))).toEqual([
        expect.stringMatching(/吴.*草船借箭.*收下.*【投石】/),
        expect.stringMatching(/蜀.*过河拆桥.*吴.*弃置【急行令】/),
        expect.stringMatching(/蜀.*过河拆桥.*吴.*弃置【投石】/),
      ]);
    }
  } finally {
    for (const p of peers) p.close();
    await room.close();
  }
});
