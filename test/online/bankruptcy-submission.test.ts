import { expect, it } from "bun:test";
import {
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setDefense,
  setBot,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import {
  submissionMsg,
  type EventBatchMsg,
  type PlayerSubmission,
  type ServerMsg,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import {
  projectMcpSeatDecision,
  projectMcpSeatView,
  seatNotices,
} from "../../scripts/mcp/seat-decision";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { unownedRouteTo } from "../city-route";
import { takeTreasures } from "../treasure-deck";
import { openHeadlessTestRoom } from "./headless-player-room";

const isReceipt = (message: ServerMsg): message is SubmissionResultMsg =>
  message.type === "submissionResult";

function openBankruptcyRoom(buyerCash: number) {
  return openHeadlessTestRoom([], (engine) => {
    const capital = engine.board.at(engine.players[0].capitalIndex);
    const [sale] = unownedRouteTo(engine, 1, "县");
    const [start, visit] = unownedRouteTo(engine, 2, "名");
    const [grassHat, measure, seal] = takeTreasures(engine, "草帽", "小斛", "传国玉玺");
    placePlayer(engine, 0, start.index);
    setCash(engine, 1, 4100);
    setCash(engine, 0, buyerCash);
    grantProperty(engine, 0, sale.propertyId, 4);
    setDefense(engine, 0, sale.propertyId, 7);
    giveTreasure(engine, 0, [grassHat, measure]);
    engine.gainSkill(0, "huogong");
    setBot(engine, 2, true);
    grantProperty(engine, 1, visit.propertyId, 1);
    giveTreasure(engine, 1, [seal]);
    pinDice(engine, "march", [1]);
    return { capital, sale, visit, grassHat, measure, seal, engine };
  });
}

type TestRoom = Awaited<ReturnType<typeof openBankruptcyRoom>>;
type TestSocket = Awaited<ReturnType<TestRoom["socket"]>>;

async function withBankruptcyRoom(
  buyerCash: number,
  check: (
    room: TestRoom,
    debtor: HeadlessPlayer,
    creditor: HeadlessPlayer,
    debtorSocket: TestSocket,
    creditorSocket: TestSocket,
  ) => Promise<void>,
): Promise<void> {
  const room = await openBankruptcyRoom(buyerCash);
  const { visit, seal } = room.scenario!;
  const debtor = new HeadlessPlayer(room.id, 0);
  const creditor = new HeadlessPlayer(room.id, 1);
  try {
    const [debtorSocket, creditorSocket] = await Promise.all([room.socket(0), room.socket(1)]);
    await Promise.all([debtor.connect(debtorSocket), creditor.connect(creditorSocket)]);
    expect(debtor.act({ type: "pass" })).toEqual({ status: "submitted" });
    expect(await debtor.readUntil(isReceipt, "结束出牌")).toMatchObject({ outcome: "accepted" });
    await room.advance(AUTO_ROLL_DELAY_MS + 2);
    await creditor.readUntil(
      (message) =>
        message.type === "events" &&
        message.events.some(
          (event) => event.kind === "marchArrived" && event.tileIndex === visit.index,
        ),
      `到${visit.name}`,
    );
    expect(creditor.act({ type: "chooseTreasureMode", mode: "fair" })).toEqual({ status: "draft" });
    expect(creditor.act({ type: "selectTreasure", treasureId: seal.id })).toEqual({
      status: "draft",
    });
    expect(creditor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    expect(await creditor.readUntil(isReceipt, "公道买卖")).toMatchObject({ outcome: "accepted" });
    await room.advance(1);
    await creditor.readUntil(
      (message) => message.type === "snapshot" && message.pendingDebt !== null,
      "交涉挂债",
    );
    await debtor.readUntil(
      (message) => message.type === "snapshot" && message.pendingDebt !== null,
      "交涉挂债",
    );
    await check(room, debtor, creditor, debtorSocket, creditorSocket);
  } finally {
    debtor.close();
    creditor.close();
    await room.close();
  }
}

async function observeContinuedTurn(
  room: TestRoom,
  players: HeadlessPlayer[],
): Promise<EventBatchMsg[]> {
  await room.advance(1);
  const batches = await Promise.all(
    players.map((player) =>
      player.readUntil(
        (message): message is EventBatchMsg =>
          message.type === "events" &&
          message.events.some((event) => event.kind === "roundSkillDraftOpened"),
        "清算后收回资产并进入新轮",
      ),
    ),
  );
  for (const player of players) {
    if (player.view.snapshot.players[player.seat].isBankrupt) continue;
    const candidate = player.view.roundSkillDraft!.candidates.find(
      ({ id }) => id !== "huogong" && id !== "suifeng",
    )!;
    player.act({ type: "selectRoundSkill", skillId: candidate.id });
    player.act({ type: "confirm" });
    expect(await player.readUntil(isReceipt, "新轮选技")).toMatchObject({ outcome: "accepted" });
  }
  await room.advance(1);
  await Promise.all(
    players.map((player) =>
      player.readUntil(
        (message) =>
          message.type === "events" &&
          message.events.some((event) => event.kind === "turnStarted" && event.turn === 2),
        "清算后换席",
      ),
    ),
  );
  for (const player of players) {
    expect(player.view.snapshot).toMatchObject({
      turnNumber: 2,
      activeIndex: 1,
      pendingDebt: null,
    });
    expect(player.view.snapshot).not.toHaveProperty("escrowTreasure");
  }
  return batches;
}

it("满级县城按半价与珍宝整批清偿，非法资产及数量原样拒绝，重发只清偿一次", async () => {
  await withBankruptcyRoom(250, async (room, debtor, creditor, debtorSocket, creditorSocket) => {
    const { capital, sale, visit, grassHat, measure, seal } = room.scenario!;
    expect(debtor.view.decisionOptions).toMatchObject({
      kind: "bankruptcy",
      cash: 250,
      debt: { amount: 1200, creditorSeat: 1 },
      assets: [
        { kind: "treasure", id: grassHat.id, price: 100 },
        { kind: "treasure", id: measure.id, price: 200 },
        { kind: "property", id: sale.propertyId, price: 750, level: 4 },
      ],
    });
    const decision = (player: HeadlessPlayer) =>
      projectMcpSeatDecision({ view: projectMcpSeatView(player.view) });
    expect(decision(creditor)).not.toHaveProperty("decision");
    expect(decision(debtor)).toMatchObject({
      own: { cash: 250 },
      decision: { kind: "bankruptcy", debt: { amount: 1200, creditorSeat: 1 }, canConfirm: false },
    });
    const decisionPoint = debtor.view.decisionPoint;
    if (decisionPoint === null) throw new Error("清算缺少债务人的决策点");
    expect(creditor.view.decisionPoint).toBeNull();
    expect(creditor.view.decisionOptions).toBeUndefined();
    for (const player of [debtor, creditor]) {
      const { board, warlords } = player.queries;
      expect(warlords[0].heldSkills.map((skill) => skill.skillId)).toEqual(["huogong"]);
      expect(warlords[0].cash).toBe(250);
      expect(
        board.cities.find(({ property }) => property.id === sale.propertyId)?.owner,
      ).toMatchObject({ seat: 0, level: 4, defense: 7 });
      expect(warlords.flatMap(({ treasures }) => treasures.map(({ id }) => id))).not.toContain(
        seal.id,
      );
    }
    const hat = { kind: "treasure", id: grassHat.id } as const;
    const hu = { kind: "treasure", id: measure.id } as const;
    const city = { kind: "property", id: sale.propertyId } as const;
    const assets = [hat, city, hu];
    const settlement = {
      roomId: room.id,
      seat: 0,
      decisionPoint,
      submissionId: "变卖确认",
      cmd: { type: "confirmBankruptcySettle", assets },
    } satisfies PlayerSubmission;

    creditorSocket.sendRaw(submissionMsg({ ...settlement, seat: 1 }));
    expect(await creditor.readUntil(isReceipt, "债主不可代选")).toMatchObject({
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });
    debtorSocket.sendRaw('{"type":"cmd","cmd":{"type":"declareBankruptcy"},"requestId":100}');
    expect(await debtor.readUntil((message) => message.type === "error", "旧上行拒绝")).toEqual({
      type: "error",
      error: "expected {type:'submit',submission:...}",
    });
    for (const { submissionId, assets, reason } of [
      {
        submissionId: "变卖都城",
        assets: [hat, { kind: "property", id: capital.propertyId } as const, city],
        reason: "都城不可变卖",
      },
      {
        submissionId: "重复变卖同件珍宝",
        assets: [hat, hat, city],
        reason: "所选珍宝不可用于清偿",
      },
    ]) {
      debtorSocket.sendRaw(
        submissionMsg({ ...settlement, submissionId, cmd: { ...settlement.cmd, assets } }),
      );
      expect(await debtor.readUntil(isReceipt, "非法清算拒绝")).toMatchObject({
        submissionId,
        outcome: "rejected",
        reasonCode: "invalidCandidate",
        reason,
      });
      expect(debtor.view.decisionPoint).toBe(decisionPoint);
    }

    expect(debtor.act({ type: "addBankruptcyAsset", asset: hat })).toEqual({ status: "draft" });
    expect(debtor.act({ type: "addBankruptcyAsset", asset: city })).toEqual({ status: "draft" });
    expect(decision(debtor)).toMatchObject({
      decision: { selectedValue: 850, canConfirm: false },
    });
    expect(debtor.act({ type: "confirm" })).toMatchObject({ status: "unavailable" });
    expect(debtor.act({ type: "addBankruptcyAsset", asset: hu })).toEqual({ status: "draft" });
    expect(decision(debtor)).toMatchObject({
      decision: { selected: assets, selectedValue: 1050, canConfirm: true },
    });
    expect(debtor.view.snapshot.players[0]).toMatchObject({ cash: 250, isBankrupt: false });

    expect(debtor.act({ type: "confirm" })).toEqual({ status: "submitted" });
    const receipt = await debtor.readUntil(isReceipt, "清偿回执");
    expect(receipt.outcome).toBe("accepted");
    const players = [debtor, creditor];
    const batches = await observeContinuedTurn(room, players);
    for (const [index, { events }] of batches.entries()) {
      expect(seatNotices(events, index)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "treasureTraded", treasureId: seal.id }),
          expect.objectContaining({ kind: "bankruptcySettled", seat: 0 }),
        ]),
      );
      expect(seatNotices(events, 2)).toEqual([]);
      expect(
        events.filter((event) => event.kind === "assetLiquidated").map((event) => event.asset),
      ).toEqual(assets);
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "bankruptcySettled",
          seat: 0,
          amountPaid: 1200,
          cashAfter: 100,
          creditor: { seat: 1, cashAfter: 5300 },
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "treasureTraded",
          buyerSeat: 0,
          sellerSeat: 1,
          treasureId: seal.id,
          price: 1200,
          fromReserve: true,
        }),
      );
      const { board, warlords, warReport } = players[index].queries;
      expect(warReport.map(({ brief }) => brief)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/变卖「草帽」.*100 两/),
          expect.stringMatching(new RegExp(`变卖城池「${sale.name}」.*750 两`)),
          expect.stringMatching(/蜀 向 吴 清偿 1200 两/),
          expect.stringMatching(/吴 .*实收.*1200 两/),
          expect.stringMatching(/交割.*「传国玉玺」.*吴.*蜀/),
        ]),
      );
      const [buyer, seller] = warlords;
      expect(buyer.cash).toBe(100);
      // 清偿款到账后，债主再领 2 级名城的 230 两守城收益。
      expect(seller.cash).toBe(5530);
      expect(buyer.isBankrupt).toBe(false);
      expect(buyer.properties.map(({ propertyId }) => propertyId)).toEqual([capital.propertyId]);
      expect(buyer.treasures.map(({ id }) => id)).toEqual([seal.id]);
      expect(
        board.cities.find(({ property }) => property.id === sale.propertyId)?.owner,
      ).toBeNull();
      expect(
        board.cities.find(({ property }) => property.id === visit.propertyId)?.owner,
      ).toMatchObject({
        seat: 1,
        level: 2,
        defense: 30,
      });
    }

    debtor.close();
    await debtorSocket.waitClosed(1000);
    const recoveredSocket = await room.socket(0);
    await debtor.connect(recoveredSocket);
    recoveredSocket.sendRaw(
      submissionMsg({ ...settlement, submissionId: receipt.submissionId }, receipt.requestId),
    );
    expect(await debtor.readUntil(isReceipt, "重发原清偿回执")).toEqual(receipt);
    recoveredSocket.sendRaw(submissionMsg({ ...settlement, submissionId: "迟到的清偿" }));
    expect(await debtor.readUntil(isReceipt, "迟到清偿拒绝")).toMatchObject({
      outcome: "rejected",
      reasonCode: "staleDecisionPoint",
    });
    expect(debtor.view.snapshot.players[0].cash).toBe(100);
  });
});

it("买家破产后城池回到无主，债主实收余款和珍宝，托管珍宝回牌堆", async () => {
  await withBankruptcyRoom(100, async (room, debtor, creditor) => {
    const { capital, sale, grassHat, measure, seal, engine } = room.scenario!;
    expect(debtor.act({ type: "declareBankruptcy" })).toEqual({ status: "submitted" });
    expect(await debtor.readUntil(isReceipt, "认破产回执")).toMatchObject({ outcome: "accepted" });
    const players = [debtor, creditor];
    const batches = await observeContinuedTurn(room, players);
    expect(engine.treasureDeck.filter(({ id }) => id === seal.id)).toHaveLength(1);
    for (const [index, { events }] of batches.entries()) {
      expect(seatNotices(events, index)).toMatchObject([{ kind: "bankruptcySwept", seat: 0 }]);
      expect(events).toContainEqual(
        expect.objectContaining({ kind: "playerBankrupt", seat: 0, creditorSeat: 1 }),
      );
      expect(events.filter(({ kind }) => kind === "assetTransferred")).toEqual([
        expect.objectContaining({
          seat: 0,
          propertyId: capital.propertyId,
          toSeat: null,
          holding: null,
        }),
        expect.objectContaining({
          seat: 0,
          propertyId: sale.propertyId,
          toSeat: null,
          holding: null,
        }),
      ]);
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "bankruptcySwept",
          creditor: {
            seat: 1,
            cashAfter: 4200,
            treasures: [
              expect.objectContaining({ id: grassHat.id }),
              expect.objectContaining({ id: measure.id }),
            ],
          },
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "treasureReturnedToDeck",
          seat: 1,
          treasure: expect.objectContaining({ id: seal.id }),
        }),
      );
      expect(events.some(({ kind }) => kind === "treasureTraded")).toBe(false);
      const player = players[index];
      expect(player.queries.warReport.map(({ brief }) => brief)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            new RegExp(
              `蜀 .*破产.*${capital.name}.*${sale.name}.*回到无主.*余银 100 两.*草帽.*小斛.*吴`,
            ),
          ),
          expect.stringMatching(/托管珍宝「传国玉玺」.*回归牌堆.*未成交/),
          expect.stringMatching(/吴 .*实收 100 两.*未成交/),
        ]),
      );
      const {
        log,
        players: [bankrupt, seller],
      } = player.view.snapshot;
      expect(log).toContainEqual(
        expect.objectContaining({
          detail: expect.stringMatching(
            new RegExp(
              `^treasureFair .*treasure=${seal.id} .*price=1200 .*status=notSettled received=100`,
            ),
          ),
          amount: 100,
        }),
      );
      expect(bankrupt).toMatchObject({
        isBankrupt: true,
        heldSkills: [],
        cash: 0,
        capitalIndex: -1,
        properties: [],
        treasures: [],
      });
      // 4100 现钱 + 100 扫账 + 2 级名城的 230 两守城收益。
      expect(seller.cash).toBe(4430);
      expect(seller.heldSkills.map(({ skillId }) => skillId)).not.toContain("huogong");
      for (const id of [capital.propertyId, sale.propertyId]) {
        expect(
          player.queries.board.cities.find(({ property }) => property.id === id),
        ).toMatchObject({ owner: null, capital: null });
      }
      expect(seller.treasures.map(({ id }) => id)).toEqual([grassHat.id, measure.id]);
    }
  });
});
