import { expect, it } from "bun:test";
import {
  armPhase,
  armStratagem,
  giveJinnang,
  grantProperty,
  placePlayer,
  setDefense,
} from "@dafung/core/engine/planter";
import {
  type EventBatchMsg,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRoute } from "../city-route";
import { setSealPair } from "../treasure-deck";
import { eventFrame, openHeadlessTestRoom } from "./headless-player-room";

const isReceipt = (message: ServerMsg): message is SubmissionResultMsg =>
  message.type === "submissionResult";

it("用右侧净化当投石攻远城，目标段只给本人，双席同步原牌弃置与本轮机会", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    armPhase(engine, { round: 13 });
    armStratagem(engine, "投石");
    giveJinnang(engine, 0, ["净化", "急行令", "净化"]);
    const [origin, , , target] = unownedRoute(engine, 4);
    placePlayer(engine, 0, origin.index);
    grantProperty(engine, 1, target.propertyId, 1);
    setDefense(engine, 1, target.propertyId, 20);
    return target;
  });
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const wire = await room.connect(actor);
    const other = await room.connect(peer);
    const { propertyId, index } = room.scenario!;
    const card = { cardId: "净化", handIndex: 2, asCardId: "投石" };
    const cmd = { type: "useJinnang", ...card } as const;
    const submit = {
      roomId: room.id,
      seat: 0,
      submissionId: "妙计选牌",
      decisionPoint: actor.view.decisionPoint!,
      cmd,
    };
    wire.sendSubmission({
      ...submit,
      submissionId: "擅改公布名称",
      cmd: { ...cmd, asCardId: "急行令" },
    });
    expect(await actor.readUntil(isReceipt, "拒绝改名")).toMatchObject({
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });
    wire.sendSubmission(submit);
    expect(
      await actor.readUntil(
        (message) => isReceipt(message) || message.type === "error",
        "妙计选牌回执",
      ),
    ).toMatchObject({ outcome: "accepted" });
    await actor.readUntil(eventFrame("jinnangTargetStepChanged"), "投石选城");
    expect(actor.view.jinnang?.pendingJinnang).toEqual(card);
    expect(actor.view.jinnang?.targets?.available).toContainEqual(
      expect.objectContaining({ id: index }),
    );
    expect(peer.view.snapshot.pendingJinnang).toBeNull();
    expect(
      other.batches
        .flatMap(({ events }) => events)
        .some((event) => event.kind === "jinnangTargetStepChanged"),
    ).toBe(false);
    wire.sendSubmission({
      ...submit,
      submissionId: "妙计攻城",
      decisionPoint: actor.view.decisionPoint!,
      cmd: { ...cmd, targets: [index] },
    });
    for (const player of [actor, peer]) {
      const batch = await player.readUntil(eventFrame("jinnangAnnounced"), "投石命中");
      expect(batch.events).toContainEqual(
        expect.objectContaining({
          kind: "jinnangAnnounced",
          cardId: "投石",
          originalCardId: "净化",
          targetTiles: [index],
        }),
      );
      const { players, trend, jinnangDiscard } = player.view.snapshot;
      expect(players[1].properties).toContainEqual(
        expect.objectContaining({ propertyId, defense: 17 }),
      );
      expect(players[0].jinnangHand).toEqual(player === actor ? ["净化", "急行令"] : []);
      expect(jinnangDiscard).toEqual(["净化"]);
      expect(trend?.stratagem).toEqual({ cardId: "投石", usedSeats: [0] });
    }
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});

async function submitTargetStep(player: HeadlessPlayer, action: "confirm" | "cancel") {
  const originalPoint = player.view.decisionPoint;
  expect(player.act({ type: action })).toEqual({ status: "submitted" });
  let accepted = false;
  let stepChanged = false;
  await player.readUntil((message) => {
    if (isReceipt(message)) {
      expect(message.outcome).toBe("accepted");
      accepted = true;
    }
    if (
      (message.type === "events" || message.type === "snapshot") &&
      message.decisionPoint !== originalPoint &&
      message.decisionOptions?.kind === "playJinnang" &&
      (player.view.snapshot.pendingJinnang !== null) === (action === "confirm")
    )
      stepChanged = true;
    return accepted && stepChanged;
  }, "座位锦囊回执和下一步选项");
}

it("冲车妙计短断保留两格内选城，回执丢失后重发只扣一次，识破不退机会", async () => {
  const room = await openHeadlessTestRoom(["识破诡计"], (engine) => {
    armPhase(engine, { round: 13 });
    armStratagem(engine, "冲车");
    giveJinnang(engine, 0, ["净化", "急行令"]);
    const [far, near, , origin] = unownedRoute(engine, 4);
    placePlayer(engine, 0, origin.index);
    grantProperty(engine, 1, near.propertyId, 1);
    grantProperty(engine, 1, far.propertyId, 1);
    return { near, far };
  });
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const { near, far } = room.scenario!;
    await room.connect(actor);
    const defenderWire = await room.connect(peer);
    expect(actor.act({ type: "selectStratagem", handIndex: 0 })).toEqual({ status: "draft" });
    await submitTargetStep(actor, "confirm");
    expect(actor.act({ type: "toggleTarget", id: far.index }).status).toBe("unavailable");
    expect(actor.act({ type: "toggleTarget", id: near.index }).status).toBe("draft");
    const actorWire = await room.connect(actor);
    expect(actor.view.jinnang).toMatchObject({
      pendingJinnang: { cardId: "净化", asCardId: "冲车", handIndex: 0 },
      targets: { selected: [near.index] },
    });
    actorWire.sendSubmission({
      roomId: room.id,
      seat: 0,
      submissionId: "冲车越界",
      decisionPoint: actor.view.decisionPoint!,
      cmd: {
        type: "useJinnang",
        cardId: "净化",
        handIndex: 0,
        asCardId: "冲车",
        targets: [far.index],
      },
    });
    expect(await actor.readUntil(isReceipt, "拒绝三格外目标")).toMatchObject({
      outcome: "rejected",
      reasonCode: "invalidCandidate",
    });
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["净化", "急行令"]);
    expect(actor.view.snapshot.trend?.stratagem?.usedSeats).toEqual([]);
    const lost = room.dropNextReceipt();
    expect(actor.act({ type: "confirm" }).status).toBe("submitted");
    const accepted = await lost;
    expect(accepted.outcome).toBe("accepted");
    await Promise.all([actorWire, defenderWire].map((wire) => wire.waitClosed(2000)));
    room.restart();
    await room.connect(peer);
    await room.connect(actor);
    expect(await actor.readUntil(isReceipt, "重发冲车")).toEqual(accepted);
    expect(peer.view.snapshot.pendingReaction?.view).toMatchObject({
      cardId: "冲车",
      targets: { kind: "city", ids: [near.index] },
    });
    expect(peer.act({ type: "confirm" }).status).toBe("submitted");
    for (const player of [actor, peer]) {
      await player.readUntil(eventFrame("jinnangVoided"), "冲车被识破");
      const { players, trend, jinnangDiscard } = player.view.snapshot;
      expect(players[1].properties).toContainEqual(
        expect.objectContaining({
          propertyId: near.propertyId,
          defense: 40,
        }),
      );
      expect(trend?.stratagem).toEqual({ cardId: "冲车", usedSeats: [0] });
      expect(jinnangDiscard).toEqual(["净化", "识破诡计"]);
    }
    expect(actor.act({ type: "selectStratagem", handIndex: 0 }).status).toBe("unavailable");
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["急行令"]);
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});

it("把投石当作寻宝，探宝应答中恢复，重发应答后两席只见一次得宝和原牌弃置", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    armPhase(engine, { round: 13 });
    armStratagem(engine, "寻宝");
    giveJinnang(engine, 0, ["投石", "略胜一筹", "急行令"]);
    const [seal] = setSealPair(engine);
    engine.dice.setRngState(46); // 抽到第一件，原骰六点。
    return seal.id;
  });
  const sealId = room.scenario!;
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    await room.connect(actor);
    await room.connect(peer);
    const initial = actor.view.snapshot.players[0].treasures.map(({ id }) => id);
    expect(actor.act({ type: "selectStratagem", handIndex: 0 }).status).toBe("draft");
    expect(actor.view.jinnang?.confirmAction).toBe("playCard");
    expect(actor.act({ type: "confirm" }).status).toBe("submitted");
    expect(await actor.readUntil(isReceipt, "寻宝回执")).toMatchObject({ outcome: "accepted" });
    const batch = await peer.readUntil(eventFrame("reactionOpened"), "探宝拼点");
    expect(batch.events).toContainEqual(
      expect.objectContaining({ kind: "jinnangAnnounced", cardId: "寻宝", originalCardId: "投石" }),
    );
    room.restart();
    const wires = [await room.connect(actor), await room.connect(peer)];
    expect(actor.view.snapshot.pendingReaction?.view).toMatchObject({
      kind: "pindian",
      preview: {
        kind: "treasure",
        rolls: [{ seat: 0, roll: 6 }],
        treasure: { id: sealId, level: 7 },
      },
    });
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["略胜一筹", "急行令"]);
    const lost = room.dropNextReceipt();
    expect(actor.act({ type: "confirm" }).status).toBe("submitted");
    const receipt = await lost;
    expect(receipt.outcome).toBe("accepted");
    await Promise.all(wires.map((wire) => wire.waitClosed(2000)));
    await room.connect(peer);
    await room.connect(actor);
    expect(await actor.readUntil(isReceipt, "重发略胜一筹")).toEqual(receipt);
    for (const player of [actor, peer]) {
      const { players, trend, jinnangDiscard, pendingReaction } = player.view.snapshot;
      expect(players[0].treasures.map(({ id }) => id)).toEqual([...initial, sealId]);
      expect(players[0].jinnangHand).toEqual(player === actor ? ["急行令"] : []);
      expect(trend?.stratagem).toEqual({ cardId: "寻宝", usedSeats: [0] });
      expect(jinnangDiscard).toEqual(["投石", "略胜一筹"]);
      expect(pendingReaction).toBeNull();
    }
    expect(actor.view.jinnang?.stratagem).toBeNull();
    expect(actor.act({ type: "selectCard", handIndex: 0 }).status).toBe("draft");
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});

it("军情密探同一步重连保留目标草选，按原牌位提交且窥探牌面只交付本席", async () => {
  const hand = ["军情密探", "兵粮寸断", "军情密探"];
  const hiddenHand = ["随机应变", "窃玉偷香"];
  const room = await openHeadlessTestRoom(hiddenHand, (engine) => giveJinnang(engine, 0, hand));
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 2);
  try {
    let actorWire = await room.socket(0);
    const peerWire = await room.socket(2);
    await actor.connect(actorWire);
    await peer.connect(peerWire);
    const card = { type: "useJinnang", cardId: "军情密探", handIndex: 2 } as const;
    actorWire.sendRaw(
      '{"type":"cmd","cmd":{"type":"useJinnang","cardId":"军情密探","handIndex":2},"requestId":100}',
    );
    expect(
      await actor.readUntil((message) => message.type === "error", "裸锦囊命令的结果"),
    ).toEqual({
      type: "error",
      error: "expected {type:'submit',submission:...}",
    });

    expect(actor.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
    await submitTargetStep(actor, "confirm");
    const point = actor.view.decisionPoint!;
    expect(actor.view.jinnang).toMatchObject({
      stage: "target",
      selectedHandIndex: 2,
      targets: {
        domain: "seat",
        candidates: [
          { id: 0, available: false, reason: "不能指定自己" },
          { id: 1, available: true },
          { id: 2, available: true },
        ],
      },
    });
    expect(actor.act({ type: "toggleTarget", id: 0 })).toEqual({
      status: "unavailable",
      reason: "蜀 · 不能指定自己",
    });
    expect(actor.act({ type: "toggleTarget", id: 1 })).toEqual({ status: "draft" });
    actorWire = await room.socket(0);
    await actor.connect(actorWire);
    expect(actor.view.decisionPoint).toBe(point);
    expect(actor.view.jinnang).toMatchObject({
      selectedHandIndex: 2,
      canConfirm: true,
      targets: { selected: [1] },
    });
    expect(actor.view.snapshot.players[1]).toMatchObject({
      jinnangHand: [],
      jinnangHandCount: 2,
    });
    actorWire.sendSubmission({
      roomId: room.id,
      seat: 0,
      submissionId: "指定自己",
      decisionPoint: point,
      cmd: { ...card, targets: [0] },
    });
    expect(await actor.readUntil(isReceipt, "非法诸侯回执")).toMatchObject({
      outcome: "rejected",
      reasonCode: "invalidCandidate",
      reason: "所选目标不可用",
    });
    expect(actor.view.decisionPoint).toBe(point);
    await submitTargetStep(actor, "cancel");
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual(hand);

    expect(actor.act({ type: "selectCard", handIndex: 2 })).toEqual({ status: "draft" });
    await submitTargetStep(actor, "confirm");
    actorWire.sendSubmission({
      roomId: room.id,
      seat: 0,
      submissionId: "迟到的密探",
      decisionPoint: point,
      cmd: { ...card, targets: [1] },
    });
    expect(await actor.readUntil(isReceipt, "迟到提交回执")).toMatchObject({
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
    });
    expect(actor.act({ type: "toggleTarget", id: 1 })).toEqual({ status: "draft" });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReceipt, "出牌回执")).toMatchObject({
      outcome: "accepted",
    });
    for (const player of [actor, peer]) {
      const batch = await player.readUntil(
        (message): message is EventBatchMsg =>
          message.type === "events" && message.events.some((event) => event.kind === "peekApplied"),
        "窥探生效事件",
      );
      expect(batch.events.find((event) => event.kind === "peekApplied")).toMatchObject({
        viewerSeat: 0,
        targetSeat: 1,
        hand: player === actor ? hiddenHand : [],
      });
    }
    expect(
      peerWire.frames
        .filter((message) => message.type === "events" || message.type === "snapshot")
        .every((message) => message.decisionOptions === undefined),
    ).toBe(true);
    expect(peer.view.snapshot.pendingJinnang).toBeNull();
    expect(peer.view.snapshot.players[0]).toMatchObject({ jinnangHand: [], jinnangHandCount: 2 });
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["军情密探", "兵粮寸断"]);
    const rejoined = await room.socket(0);
    await actor.connect(rejoined);
    const summary = rejoined.snapshot;
    if (summary === null) throw new Error("原座重连缺少入座摘要");
    expect(summary).not.toHaveProperty("events");
    expect(
      rejoined.batches.some((batch) => batch.events.some((event) => event.kind === "peekApplied")),
    ).toBe(false);
    expect(summary.players[1]).toMatchObject({ jinnangHand: [], jinnangHandCount: 2 });
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});

it("过河拆桥逐张选牌，重连后反识破只弃一张，原牌位只交给失牌者", async () => {
  const cards = ["过河拆桥", "兵粮寸断", "识破诡计", "过河拆桥"];
  const room = await openHeadlessTestRoom(["急行令", "冲车", "冲车", "识破诡计"], (engine) => {
    giveJinnang(engine, 0, cards);
    giveJinnang(engine, 2, ["寻宝"]);
  });
  const peers = [0, 1, 2].map((seat) => new HeadlessPlayer(room.id, seat));
  const [shu, wu] = peers;
  try {
    await Promise.all(peers.map(room.connect));
    const cash = shu.view.snapshot.players.map((p) => p.cash);
    expect(shu.act({ type: "selectCard", handIndex: 3 })).toEqual({ status: "draft" });
    await submitTargetStep(shu, "confirm");
    expect(shu.act({ type: "toggleTarget", id: 2 })).toEqual({ status: "draft" });
    expect(shu.act({ type: "toggleTarget", id: 1 })).toEqual({ status: "draft" });
    expect(shu.view.jinnang?.targets?.selected).toEqual([1]);
    expect(shu.act({ type: "confirm" })).toEqual({ status: "submitted" });
    await Promise.all(peers.map((p) => p.readUntil(eventFrame("reactionOpened"), "过河拆桥开窗")));
    expect(shu.view.snapshot.players[0].jinnangHand).toEqual(cards.slice(0, 3));
    for (const p of peers) {
      expect(p.view.snapshot.players[1].jinnangHandCount).toBe(4);
      if (p !== wu) {
        expect(p.view.snapshot.players[1].jinnangHand).toEqual([]);
        expect(p.view.reaction?.playable).toEqual([]);
      }
    }
    const point = wu.view.decisionPoint;
    room.restart();
    const [wire] = await Promise.all(peers.map(room.connect));
    expect(wu.view.decisionPoint).toBe(point);
    expect(wu.view.reaction?.playable).toEqual([{ cardId: "识破诡计", handIndex: 3 }]);
    expect(wu.act({ type: "confirm" })).toEqual({ status: "submitted" });
    await Promise.all(peers.map((p) => p.readUntil(eventFrame("reactionOpened"), "反识破开窗")));
    const answer = {
      roomId: room.id,
      seat: 0,
      submissionId: "蜀反识破",
      decisionPoint: shu.view.decisionPoint!,
      cmd: { type: "respondReaction", seat: 0, use: true, cardId: "识破诡计", handIndex: 2 },
    } as const;
    wire.sendSubmission(answer);
    const frames = await Promise.all(
      peers.map((p) => p.readUntil(eventFrame("dismantleResolved"), "反识破后弃置锦囊")),
    );
    for (const [i, frame] of frames.entries()) {
      const outcome = frame.events.find((ev) => ev.kind === "dismantleResolved");
      expect(outcome).toMatchObject({ seat: 0, targetSeat: 1, discardedCardId: "急行令" });
      if (i === 1) expect(outcome?.handIndex).toBe(0);
      else expect(outcome).not.toHaveProperty("handIndex");
    }
    const verify = () => {
      for (const p of peers) {
        const { players, jinnangDiscard, turnPhase } = p.view.snapshot;
        expect(players.map((player) => player.cash)).toEqual(cash);
        expect(players[1]).toMatchObject({
          jinnangHand: p === wu ? ["冲车", "冲车"] : [],
          jinnangHandCount: 2,
        });
        expect(jinnangDiscard).toEqual(["过河拆桥", "识破诡计", "识破诡计", "急行令"]);
        expect(turnPhase).toBe("AwaitingJinnang");
        expect(p.view.snapshot.pendingDebt).toBeNull();
      }
      expect(shu.view.snapshot.players[0].jinnangHand).toEqual(["过河拆桥", "兵粮寸断"]);
    };
    verify();
    room.restart();
    const rejoined = await room.connect(shu);
    rejoined.sendSubmission(answer);
    expect(await shu.readUntil(isReceipt, "原反识破回执")).toMatchObject({
      submissionId: answer.submissionId,
      outcome: "accepted",
    });
    await Promise.all(peers.map(room.connect));
    verify();
    for (const p of peers) {
      expect(p.queries.warReport.filter(({ brief }) => brief.includes("弃置"))).toEqual([
        expect.objectContaining({ brief: expect.stringContaining("【急行令】") }),
      ]);
      expect(JSON.stringify(p.view.snapshot.log)).not.toMatch(/handIndex|冲车/);
    }
  } finally {
    for (const p of peers) p.close();
    await room.close();
  }
});

it("布防经真实房间拒绝非法目标，房间恢复后的同一提交只授盾一次", async () => {
  const room = await openHeadlessTestRoom(["识破诡计"], (engine) => {
    giveJinnang(engine, 0, ["布防"]);
    const [city] = unownedRoute(engine, 1);
    grantProperty(engine, 0, city.propertyId, 2);
    const capital = engine.board.at(engine.players[0].capitalIndex);
    setDefense(engine, 0, capital.propertyId, 0);
    return city;
  });
  const { propertyId: city, index: target } = room.scenario!;
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    let wire = await room.socket(0);
    await actor.connect(wire);
    await peer.connect(await room.socket(1));
    expect(actor.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
    await submitTargetStep(actor, "confirm");
    const point = actor.view.decisionPoint;
    if (typeof point !== "string") throw new Error("布防缺少决策点");
    expect(actor.view.jinnang?.targets?.available.map(({ id }) => id)).toEqual([target]);
    const { players, round } = actor.view.snapshot;
    const card = { type: "useJinnang", cardId: "布防", handIndex: 0 } as const;
    for (const tile of [players[0].capitalIndex, players[1].capitalIndex]) {
      wire.sendSubmission({
        roomId: room.id,
        seat: 0,
        submissionId: `非法布防-${tile}`,
        decisionPoint: point,
        cmd: { ...card, targets: [tile] },
      });
      expect(await actor.readUntil(isReceipt, "布防非法目标回执")).toMatchObject({
        outcome: "rejected",
        reasonCode: "invalidCandidate",
      });
      expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["布防"]);
    }

    const accepted = {
      roomId: room.id,
      seat: 0,
      submissionId: "街亭布防",
      decisionPoint: point,
      cmd: { ...card, targets: [target] },
    };
    wire.sendSubmission(accepted);
    const receipt = await actor.readUntil(isReceipt, "布防合法目标回执");
    expect(receipt).toMatchObject({ outcome: "accepted" });
    const batch = await peer.readUntil(
      (message): message is EventBatchMsg =>
        message.type === "events" &&
        message.events.some((event) => event.kind === "propertyShieldChanged"),
      "布防公开事件",
    );
    expect(batch.events).toContainEqual(
      expect.objectContaining({
        kind: "propertyShieldChanged",
        propertyId: city,
        reason: "granted",
        shield: { points: 6, expiresRound: round + 1 },
      }),
    );
    expect(peer.view.snapshot.pendingReaction).toBeNull();

    room.restart();
    wire = await room.socket(0);
    await actor.connect(wire);
    wire.sendSubmission(accepted);
    expect(await actor.readUntil(isReceipt, "布防重复提交回执")).toEqual(receipt);
    expect(actor.view.snapshot.players[0].jinnangHand).toEqual([]);
    expect(actor.view.snapshot.players[0].properties).toContainEqual(
      expect.objectContaining({
        propertyId: city,
        level: 2,
        defense: 30,
        shield: { points: 6, expiresRound: round + 1 },
      }),
    );
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});

it("在真实房间确认火源城格，两席观察相邻两座有主城各受击一次", async () => {
  const room = await openHeadlessTestRoom([], (engine) => {
    giveJinnang(engine, 0, ["火烧连营"]);
    const [source, own, enemy] = unownedRoute(engine, 3);
    grantProperty(engine, 0, own.propertyId, 2);
    setDefense(engine, 0, own.propertyId, 12);
    grantProperty(engine, 1, enemy.propertyId, 2);
    setDefense(engine, 1, enemy.propertyId, 13);
    return { source, own, enemy };
  });
  const { source, own, enemy } = room.scenario!;
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    await actor.connect(await room.socket(0));
    await peer.connect(await room.socket(1));
    expect(actor.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
    await submitTargetStep(actor, "confirm");
    expect(actor.view.jinnang?.targets).toMatchObject({
      domain: "city",
      min: 1,
      max: 1,
      available: expect.arrayContaining([
        expect.objectContaining({
          id: source.index,
          label: `${source.name}（无主，可作目标，本城免伤）`,
        }),
      ]),
    });
    expect(actor.act({ type: "toggleTarget", id: source.index })).toEqual({ status: "draft" });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReceipt, "火烧连营出牌回执")).toMatchObject({
      outcome: "accepted",
    });
    for (const player of [actor, peer]) {
      const batch = await player.readUntil(
        (message): message is EventBatchMsg =>
          message.type === "events" &&
          message.events.some((event) => event.kind === "fireWallImpact"),
        "火烧连营生效事件",
      );
      expect(batch.events.filter((event) => event.kind === "propertyDamaged")).toMatchObject([
        { seat: 0, propertyId: own.propertyId, defense: 9, origin: "fireWall" },
        { seat: 1, propertyId: enemy.propertyId, defense: 10, origin: "fireWall" },
      ]);
      expect(player.view.snapshot.jinnangDiscard).toEqual(["火烧连营"]);
      expect(player.view.snapshot.players[0].jinnangHandCount).toBe(0);
    }
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});

it("冲车只接受两格内的敌城，两席从事件折叠降级与实际扣防奖励", async () => {
  const room = await openHeadlessTestRoom(["识破诡计"], (engine) => {
    giveJinnang(engine, 0, ["冲车"]);
    // 从行人身后第三格起排布，前方两格也保持无主。
    const [far, enemy, own, origin] = unownedRoute(engine, 6);
    placePlayer(engine, 0, origin.index);
    placePlayer(engine, 1, far.index);
    grantProperty(engine, 0, own.propertyId, 1);
    grantProperty(engine, 1, enemy.propertyId, 2);
    setDefense(engine, 1, enemy.propertyId, 3);
    grantProperty(engine, 1, far.propertyId, 1);
    return { far, enemy, own };
  });
  const { far, enemy, own } = room.scenario!;
  const actor = new HeadlessPlayer(room.id, 0);
  const peer = new HeadlessPlayer(room.id, 1);
  try {
    const actorWire = await room.socket(0);
    await actor.connect(actorWire);
    await peer.connect(await room.socket(1));
    const cash = peer.view.snapshot.players[0].cash;
    expect(actor.act({ type: "selectCard", handIndex: 0 })).toEqual({ status: "draft" });
    await submitTargetStep(actor, "confirm");
    expect(actor.view.jinnang?.targets).toMatchObject({
      domain: "city",
      available: [expect.objectContaining({ id: enemy.index, label: enemy.name })],
    });

    const point = actor.view.decisionPoint!;
    for (const id of [far.index, own.index]) {
      actorWire.sendSubmission({
        roomId: room.id,
        seat: 0,
        submissionId: `非法城格-${id}`,
        decisionPoint: point,
        cmd: { type: "useJinnang", cardId: "冲车", handIndex: 0, targets: [id] },
      });
      expect(await actor.readUntil(isReceipt, "非法城格回执")).toMatchObject({
        outcome: "rejected",
        reasonCode: "invalidCandidate",
      });
      expect(actor.view.decisionPoint).toBe(point);
      expect(actor.view.snapshot.players[0].jinnangHand).toEqual(["冲车"]);
    }

    expect(actor.act({ type: "toggleTarget", id: enemy.index })).toEqual({ status: "draft" });
    expect(actor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await actor.readUntil(isReceipt, "冲车出牌回执")).toMatchObject({ outcome: "accepted" });
    for (const player of [actor, peer]) {
      const announcement = await player.readUntil(
        (message): message is EventBatchMsg =>
          message.type === "events" &&
          message.events.some((event) => event.kind === "reactionOpened"),
        "冲车开窗",
      );
      expect(announcement.events.find((event) => event.kind === "jinnangAnnounced")).toMatchObject({
        cardId: "冲车",
        seat: 0,
        targetSeats: [1],
        targetTiles: [enemy.index],
      });
      // 开窗后的校准摘要仍是受伤前的局面，后续城损由事件同步。
      await player.readUntil((message) => message.type === "snapshot", "开窗校准摘要");
    }
    expect(peer.view.reaction?.playable).toEqual([{ cardId: "识破诡计", handIndex: 0 }]);
    expect(peer.act({ type: "pass" })).toEqual({ status: "submitted" });
    expect(await peer.readUntil(isReceipt, "冲车应答回执")).toMatchObject({ outcome: "accepted" });
    for (const player of [actor, peer]) {
      const batch = await player.readUntil(
        (message): message is EventBatchMsg =>
          message.type === "events" &&
          message.events.some((event) => event.kind === "propertyDamaged"),
        "冲车城损批次",
      );
      expect(batch.events.find((event) => event.kind === "propertyDamaged")).toMatchObject({
        seat: 1,
        propertyId: enemy.propertyId,
        impact: "demolished",
        origin: "jinnang",
      });
      const snapshot = player.view.snapshot;
      expect(
        snapshot.players[1].properties.find((holding) => holding.propertyId === enemy.propertyId),
      ).toMatchObject({
        level: 1,
        defense: 40,
        burning: null,
        damageRanking: [{ seat: 0, damage: 3 }],
      });
      expect(snapshot.players[0]).toMatchObject({ cash: cash + 15, jinnangHandCount: 0 });
      expect(snapshot.jinnangDiscard).toContain("冲车");
      const isRamReport = ({ brief }: { brief: string }) =>
        brief.includes("使用锦囊【冲车】") && brief.includes(`${enemy.name}」降为 1 级`);
      await player.readUntil(
        (message) => message.type === "gameLog" && message.lines.some(isRamReport),
        "冲车战报",
      );
      expect(player.view.snapshot.log.some(isRamReport)).toBe(true);
    }
  } finally {
    actor.close();
    peer.close();
    await room.close();
  }
});
