import { expect, it } from "bun:test";
import { createClock } from "@sinonjs/fake-timers";
import type { GameEngine } from "@dafung/core/engine/authority";
import {
  armFirstTrend,
  armPhase,
  armVisitor,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setJinnangPiles,
} from "@dafung/core/engine/planter";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import type { SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { createMemorySocketPair } from "@dafung/core/room/memory-transport";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatConnections, type SeatEndpoint } from "@dafung/core/room/seat-connections";
import { HeadlessPlayer } from "../../scripts/headless-player";
import { OnlineClient } from "../../scripts/online-client";
import { unownedRouteTo } from "../city-route";
import { takeTreasures } from "../treasure-deck";
import { eventFrame, isReceipt, openHeadlessTestRoom } from "./headless-player-room";
import { startThreeSeatRoom } from "./room-capitals";

function prepareSales(g: GameEngine) {
  // 两次来访和卖家下个回合在同一轮，避免把守城收益计入货款。
  const first = g.roundAnchor;
  const buyer = (first + 1) % 3;
  const seller = (first + 2) % 3;
  const [start, city] = unownedRouteTo(g, 2, "郡");
  const [hat, edict, seal] = takeTreasures(g, "草帽", "带血的诏书", "传国玉玺");
  grantProperty(g, seller, city.propertyId, 1);
  giveTreasure(g, seller, [hat, edict]);
  giveTreasure(g, first, []);
  giveTreasure(g, buyer, [seal]);
  setCash(g, seller, 3000);
  setCash(g, first, 3000);
  setCash(g, buyer, 100);
  for (const seat of [0, 1, 2]) giveJinnang(g, seat, []);
  setJinnangPiles(g, ["急行令", "急行令", "寻宝", "增援", "布防", "冲车", "投石", "修缮"], []);
  placePlayer(g, first, city.index);
  placePlayer(g, buyer, start.index);
  pinDice(g, "march", [1]);
  armPhase(g, { round: 8, turnNumber: 22, activeIndex: first, turnPhase: "AwaitingTreasureOwner" });
  armFirstTrend(g, "百业兴旺");
  armVisitor(g, city.propertyId, seller);
  return { propertyId: city.propertyId, seats: [seller, first, buyer], hat, edict, seal };
}

type Sales = ReturnType<typeof prepareSales>;

async function openDebt(
  players: HeadlessPlayer[],
  { hat, edict }: Sales,
  advance: (ms: number) => Promise<unknown>,
) {
  const [seller, , buyer] = players;
  expect(seller.view.treasure!.decision.fairDrawCount).toBe(2);
  seller.act({ type: "selectTreasure", treasureId: hat.id });
  seller.act({ type: "chooseTreasureMode", mode: "premium" });
  expect(seller.act({ type: "confirm" }).status).toBe("submitted");
  expect((await seller.readUntil(isReceipt, "坐地起价")).outcome).toBe("accepted");
  await buyer.readUntil(eventFrame("turnStarted"), "第二位访客行动");
  expect(buyer.act({ type: "pass" }).status).toBe("submitted");
  await buyer.readUntil(isReceipt, "结束出牌");
  await advance(AUTO_ROLL_DELAY_MS + 2);
  await seller.readUntil(eventFrame("landingResolved"), "下一笔交易");
  expect(seller.view.treasure).toMatchObject({
    decision: { fairDrawCount: 2 },
    selectedTreasure: { id: edict.id },
    mode: "premium",
  });
  seller.act({ type: "chooseTreasureMode", mode: "fair" });
  expect(seller.act({ type: "confirm" }).status).toBe("submitted");
  expect((await seller.readUntil(isReceipt, "改选公道买卖")).outcome).toBe("accepted");
  await buyer.readUntil(eventFrame("treasureReserved"), "公道买卖挂债");
}

function settle(players: HeadlessPlayer[], { propertyId, hat, seal }: Sales) {
  for (const player of players) {
    const { snapshot } = player.view;
    expect(snapshot.trend).toMatchObject({ name: "百业兴旺", phase: "active" });
    expect(snapshot.pendingDebt).toMatchObject({ amount: 800 });
    const seats = players.map(({ seat }) => snapshot.players[seat]);
    expect(seats.map((p) => p.cash)).toEqual([3400, 2600, 100]);
    expect(seats.map((p) => p.treasures.map((t) => t.id))).toEqual([[], [hat.id], [seal.id]]);
    expect(seats[0].properties).toContainEqual(expect.objectContaining({ propertyId, level: 2 }));
    expect(seats.map((p) => p.jinnangHandCount)).toEqual([0, 0, 2]);
  }
  const buyer = players[2];
  buyer.act({ type: "addBankruptcyAsset", asset: { kind: "treasure", id: seal.id } });
  expect(buyer.act({ type: "confirm" }).status).toBe("submitted");
}

function checkDelivery(players: HeadlessPlayer[], { propertyId, hat, edict }: Sales) {
  // 卖家结清后恰好开始自己的回合，前两张是公道成交所得，后两张是正常摸牌。
  for (const player of players) {
    const { snapshot } = player.view;
    expect(snapshot.pendingDebt).toBeNull();
    const seats = players.map(({ seat }) => snapshot.players[seat]);
    expect(snapshot.log.filter(({ brief }) => brief.includes("因「百业兴旺」"))).toMatchObject([
      { player: seats[0].guohao, brief: expect.stringContaining("2 张锦囊") },
    ]);
    expect(seats.map((p) => p.cash)).toEqual([4200, 2600, 500]);
    expect(seats.map((p) => p.treasures.map((t) => t.id))).toEqual([[], [hat.id], [edict.id]]);
    expect(seats[0].properties).toContainEqual(expect.objectContaining({ propertyId, level: 2 }));
    expect(seats.map((p) => p.jinnangHandCount)).toEqual([4, 0, 2]);
    expect(seats[0].jinnangHand).toEqual(
      player === players[0] ? ["冲车", "布防", "增援", "寻宝"] : [],
    );
    expect(seats[2].jinnangHand).toEqual(player === players[2] ? ["修缮", "投石"] : []);
    expect(snapshot.jinnangDeckCount).toBe(2);
  }
}

it("联机直接付清，交割事件后只向卖家交付活动锦囊牌面", async () => {
  const room = await openHeadlessTestRoom([], prepareSales);
  try {
    const { seats, hat } = room.scenario!;
    const players = seats.map((seat) => new HeadlessPlayer(room.id, seat));
    const wires = await Promise.all(players.map(room.connect));
    const [seller] = players;
    seller.act({ type: "selectTreasure", treasureId: hat.id });
    seller.act({ type: "chooseTreasureMode", mode: "fair" });
    expect(seller.act({ type: "confirm" }).status).toBe("submitted");
    for (const [index, player] of players.entries()) {
      const { events } = await player.readUntil(eventFrame("treasureTraded"), "公道买卖直付");
      const [trade, draw] = events.filter(
        (event) => event.kind === "treasureTraded" || event.kind === "jinnangDrawn",
      );
      expect(trade).toMatchObject({ kind: "treasureTraded", price: 100, fromReserve: false });
      expect(draw).toMatchObject({ seat: seller.seat, origin: "trend-trade", count: 2 });
      const owner = player.view.snapshot.players[seller.seat];
      expect(owner).toMatchObject({ cash: 3100, jinnangHandCount: 2 });
      if (player === seller) expect(owner.jinnangHand).toEqual(["修缮", "投石"]);
      else {
        expect(draw).not.toHaveProperty("cardIds");
        expect(JSON.stringify(wires[index].frames)).not.toContain("修缮");
      }
    }
  } finally {
    await room.close();
  }
});

it("联机由坐地改为公道，挂债重启后变卖付清，丢回执再归座只领一次", async () => {
  const room = await openHeadlessTestRoom([], prepareSales);
  const sales = room.scenario!;
  const players = sales.seats.map((seat) => new HeadlessPlayer(room.id, seat));
  try {
    await Promise.all(players.map(room.connect));
    await openDebt(players, sales, room.advance);
    room.restart();
    const wires = await Promise.all(players.map(room.connect));
    const lost = room.dropNextReceipt();
    settle(players, sales);
    const saved = await lost;
    expect(saved.outcome).toBe("accepted");
    await Promise.all(wires.map((wire) => wire.waitClosed(2000)));
    room.restart();
    const resumed = await Promise.all(players.map(room.connect));
    expect(await players[2].readUntil(isReceipt, "重发清偿")).toEqual(saved);
    checkDelivery(players, sales);
    for (const wire of resumed.slice(1)) expect(JSON.stringify(wire.frames)).not.toContain("冲车");
  } finally {
    await room.close();
  }
});

it("单机内存双工恢复第二笔交易，交割后只向卖家交付牌面，丢回执重发不重领", async () => {
  const time = createClock(10_000);
  const registry = new RoomRegistry(new MemoryRoomPersistence(), undefined, undefined, {
    clock: {
      now: () => time.now,
      setTimeout: time.setTimeout,
      clearTimeout: (id) => time.clearTimeout(id as ReturnType<typeof time.setTimeout>),
    },
  });
  const { engine, room, roomId, tokens } = await startThreeSeatRoom(registry);
  const connections = new SeatConnections(registry);
  const sales = prepareSales(engine);
  const players = sales.seats.map((seat) => new HeadlessPlayer(roomId, seat));
  const connect = async (player: HeadlessPlayer) => {
    const { seat } = player;
    const { host, client } = createMemorySocketPair(seat);
    const wire = OnlineClient.attach(`ws://localhost/?room=${roomId}&seat=${seat}`, client);
    connections.connect(roomId, seat, tokens[seat], host);
    await player.connect(wire);
    return host;
  };
  try {
    await Promise.all(players.map(connect));
    await openDebt(players, sales, (ms) => time.tickAsync(ms));
    connections.shutdown(room);
    const hosts = await Promise.all(players.map(connect));
    const buyer: SeatEndpoint = hosts[2];
    const lost = Promise.withResolvers<SubmissionResultMsg>();
    const send = buyer.send;
    buyer.send = (frame, kind, accepted) => {
      if (kind === "submissionResult") lost.resolve(JSON.parse(frame));
      else send(frame, kind, accepted);
    };
    settle(players, sales);
    const saved = await lost.promise;
    expect(saved.outcome).toBe("accepted");
    for (const player of players) {
      const { events } = await player.readUntil(eventFrame("treasureTraded"), "清偿后交割");
      const [draw, regular] = events.filter((event) => event.kind === "jinnangDrawn");
      expect(draw).toMatchObject({ seat: players[0].seat, origin: "trend-trade", count: 2 });
      expect(regular).not.toHaveProperty("origin");
      if (player === players[0]) expect(draw.cardIds).toEqual(["冲车", "布防"]);
      else expect(draw).not.toHaveProperty("cardIds");
    }
    checkDelivery(players, sales);
    connections.shutdown(room);
    await Promise.all(players.map(connect));
    expect(await players[2].readUntil(isReceipt, "重发清偿")).toEqual(saved);
    checkDelivery(players, sales);
  } finally {
    connections.dismissRoom(roomId, tokens[0]);
  }
});
