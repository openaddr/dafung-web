// 事件批直译单测(#385,ADR-0020 折叠切换③):extractBatchEvents 把引擎事件批
// (core/game-events.ts 词汇)直译为表现事件;提取与播放分离——播放器 present 经
// memorySink 断言顺序，驻跸和补给音效另走生产 sink。
// ADR-0015 城池宣告同管道可断言;映射缺口(无事件可表达的演出)在用例里钉 contract,
// 主线补事件后此处应随行改写。
import { describe, it, expect, beforeEach } from "bun:test";
import { withGlobal } from "@sinonjs/fake-timers";
import { FX } from "../../apps/client/src/app/fx/timings";
import { GameEngine } from "@dafung/core/engine/authority";
import type { EngineConfig, SeatConfig } from "@dafung/core/engine/authority";
import { TOKEN_SLOT_OFFSETS } from "@dafung/core/engine/constants";
import { createDice } from "@dafung/core/engine/dice";
import { beginGameEventBatch, type GameEvent } from "@dafung/core/engine/game-events";
import { makeSkillBook } from "@dafung/core/engine/treasures";
import guanzhongData from "../../packages/core/maps/guanzhong.json";
import { loadMap } from "@dafung/core/engine/board-loader";
import {
  anchorMarches,
  createExtractCursors,
  extractBatchEvents,
} from "../../apps/client/src/app/fx/event-extract";
import {
  finishPresentation,
  present,
  resetFxOrchestration,
} from "../../apps/client/src/app/fx/orchestrator";
import { createEngineSink, createMemorySink } from "../../apps/client/src/app/fx/sinks";
import {
  abandonMarch,
  animateMove,
  marchPos,
  marchStartTile,
} from "../../apps/client/src/app/fx/useMarch";
import { useFxStore } from "../../apps/client/src/app/fx/fxStore";
import {
  isBlowout,
  type MarchSegmentFrames,
  type PresentationEvent,
} from "../../apps/client/src/app/fx/presentation";
import { testEngine, armHero } from "@dafung/core/engine/testing";
import { HEROES } from "@dafung/core/engine/heroes";
import {
  armHero as plantHero,
  armPhase,
  giveJinnang,
  giveTreasure,
  grantProperty,
  pinDice,
  placePlayer,
  setCash,
  setStamina,
} from "@dafung/core/engine/planter";

const MAP = loadMap(guanzhongData);

function makeEngine(seed = 1, seats?: SeatConfig[], targetNetWorth = 8000): GameEngine {
  const cfg: EngineConfig = {
    seats: seats ?? [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
    ],
    targetNetWorth,
    startingCash: 10000,
    startingTreasures: 0,
  };
  return new GameEngine(MAP.board, MAP.catalog, createDice(seed), cfg);
}

/** 驱动选都到完成(人类选第一个空城,bot 自动;照 game.test.ts 的构造方式)。 */
function finishSetup(e: GameEngine) {
  e.beginCapitalSelection();
  let guard = 0;
  while (e.phase === "Setup" && guard++ < 50) {
    const idx = e.currentSetupPlayerIndex;
    if (idx < 0) break;
    if (e.players[idx].isBot) {
      e.aiSetupStep();
    } else {
      const capIdx = e.firstAvailableCapitalIndex();
      if (capIdx < 0) break;
      e.pickCapital(idx, capIdx);
    }
  }
  e.players.forEach((_, seat) => giveJinnang(e, seat, []));
  if (e.turnPhase === "AwaitingJinnang") e.resolveJinnang(null); // 发牌时已入相位的话放行
}

/** 事件批直译的调用形态:推进前捕获锚定基准,run() 推进后直译引擎当前批。 */
function stepEvents(e: GameEngine, run: () => void): PresentationEvent[] {
  const pre = e.players.map((p) => p.position as number | null);
  run();
  return extractBatchEvents(e, e.gameEvents, pre);
}

function kinds(events: PresentationEvent[]): string[] {
  return events.map((ev) => ev.kind);
}

beforeEach(() => {
  resetFxOrchestration();
});

// ─────────────── 事件批直译:引擎真实转移批 ───────────────
describe("事件批直译 extractBatchEvents(引擎真实转移)", () => {
  it.each([
    { result: "止步", rolls: [6, 4], destination: 15, resumed: [], duel: "stopped" },
    { result: "平局继续", rolls: [4, 4], destination: 16, resumed: [16], duel: "tie" },
    { result: "落败继续", rolls: [2, 4], destination: 16, resumed: [16], duel: "escaped" },
  ])("途经己城后暂驻咸阳，拦检 $result 时只走实际余段", async (scene) => {
    const e = makeEngine(42);
    finishSetup(e);
    const mover = e.activeIndex;
    const owner = 1 - mover;
    grantProperty(e, mover, "prop-jieting", 1);
    grantProperty(e, owner, "prop-xianyang", 1);
    giveJinnang(e, owner, ["半路杀出"]);
    placePlayer(e, mover, 13); // 汉中 → 街亭（己城）→ 咸阳（拦检）→ 凉州。
    pinDice(e, "march", [3]);
    pinDice(e, "duel", [...scene.rolls]);
    const cursors = createExtractCursors();
    const step = (command: Parameters<GameEngine["submitCommand"]>[0]) => {
      const pre = e.players.map(({ position }) => position);
      e.submitCommand(command);
      return extractBatchEvents(e, e.gameEvents, pre, mover, cursors);
    };
    const roadEnds = (events: PresentationEvent[]) =>
      events.flatMap((event) =>
        event.kind === "tokenMoved" ? event.keyframes.map(({ flow }) => flow.at(-1)) : [],
      );

    const opening = step({ type: "rollAndMove" });
    expect(e.turnPhase).toBe("AwaitingReaction");
    expect(roadEnds(opening)).toEqual([e.board.positionOf(14), e.board.positionOf(15)]);
    const engineSink = createEngineSink();
    anchorMarches(opening, engineSink);
    const sink = createMemorySink();
    const passedDraws = [{ tileIndex: 14, cityName: "街亭", count: 1 }];
    const marchReadouts = () =>
      sink.calls.flatMap((call) => (call.op === "marchReadout" ? [call.readout] : []));
    await present(opening, sink);
    expect(
      marchReadouts().filter((readout) => readout.stage === "moving" && readout.walked === 1),
    ).toMatchObject([{ passedDraws: [] }, { passedDraws }]);
    expect(marchReadouts().at(-1)).toMatchObject({
      stage: "inspection",
      cityName: "咸阳",
      walked: 2,
      seat: mover,
      die: 3,
      passedDraws,
    });
    expect(sink.calls).not.toContainEqual(
      expect.objectContaining({ op: "textFloater", text: "锦囊 +1" }),
    );

    const resolution = step({
      type: "respondReaction",
      seat: owner,
      use: true,
      cardId: "半路杀出",
      handIndex: 0,
    });
    anchorMarches(resolution, engineSink);
    expect(marchStartTile(e.players[mover].id)).toBe(13);
    expect(roadEnds(resolution)).toEqual(scene.resumed.map((tile) => e.board.positionOf(tile)));
    expect(e.players[mover].position).toBe(scene.destination);
    await present(resolution, sink);
    expect(marchReadouts().at(-1)).toMatchObject({
      stage: "arrived",
      cityName: e.board.at(scene.destination).name,
      duel: scene.duel,
      passedDraws,
    });
    expect(sink.calls).not.toContainEqual(
      expect.objectContaining({ op: "textFloater", text: "拦检失败" }),
    );
  });

  it("本座连续经过与到达己城摸牌合响一次，其他席也能看见对应城格提示", async () => {
    const e = makeEngine(42);
    finishSetup(e);
    const seat = e.activeIndex;
    for (const id of ["prop-jieting", "prop-xianyang", "prop-liangzhou"]) {
      grantProperty(e, seat, id, 1);
    }
    placePlayer(e, seat, 13); // 汉中 → 街亭 → 咸阳 → 凉州。
    pinDice(e, "march", [3]);
    const pre = e.players.map((p) => p.position);
    e.submitCommand({ type: "rollAndMove" });
    expect(e.gameEvents.filter((ev) => ev.kind === "jinnangDrawn")).toHaveLength(3);

    const heardAfterMarch = async (selfSeat: number) => {
      const sink = createMemorySink();
      await present(extractBatchEvents(e, e.gameEvents, pre, selfSeat), sink);
      return sink.calls.flatMap((c) => {
        if (c.op === "march") return ["march"];
        return c.op === "sound" && c.event === "jinnangDraw" ? [c.event] : [];
      });
    };
    expect(await heardAfterMarch(seat)).toEqual(["march", "jinnangDraw"]);
    expect(await heardAfterMarch(1 - seat)).toEqual(["march"]);
  });

  it("rollAndMove:掷骰事件带头(die=引擎 lastRoll),行军紧随;事件顺序=骰子→行军→浮字", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const seat = e.activeIndex;
    const events = stepEvents(e, () => e.submitCommand({ type: "rollAndMove" }));
    const die = e.presentation.lastRoll!.die;
    expect(events[0]).toMatchObject({ kind: "diceRolled", die, march: { seat } });
    if (e.presentation.lastMove) {
      expect(events[1].kind).toBe("tokenMoved");
      if (events[1].kind === "tokenMoved") {
        // 不变量①提取即定格(#608):首帧=路径起点中心,段数=实走格数
        const kf = events[1].keyframes;
        expect(kf.length).toBe(e.presentation.lastMove.traversed.length);
        expect(kf[0].points[0]).toEqual(e.board.positionOf(e.presentation.lastMove.from));
      }
    }
    const ks = kinds(events);
    if (ks.includes("tokenMoved")) {
      expect(ks.indexOf("diceRolled")).toBeLessThan(ks.indexOf("tokenMoved"));
    }
    expect(ks.indexOf("diceRolled")).toBe(0);
  });

  it.each([
    { route: "恰落", die: 1, capitalHalt: false },
    { route: "必停", die: 3, capitalHalt: true },
  ])("己都城 $route 按实际结算报告摸牌和补给", ({ die, capitalHalt }) => {
    const e = makeEngine(7, undefined, 999999);
    finishSetup(e);
    const seat = e.activeIndex;
    const { capitalIndex } = e.activePlayer;
    placePlayer(e, seat, (capitalIndex - 1 + e.board.count) % e.board.count);
    pinDice(e, "march", [die]);
    const events = stepEvents(e, () => e.submitCommand({ type: "rollAndMove" }));
    const march = events.find((event) => event.kind === "tokenMoved");
    expect(march?.keyframes.map((road) => road.flow.at(-1))).toEqual([
      e.board.positionOf(capitalIndex),
    ]);
    expect(events.find((event) => event.kind === "marchReadout")).toMatchObject({
      readout: {
        stage: "arrived",
        cityName: e.board.at(capitalIndex).name,
        capitalHalt,
        walked: 1,
        cards: 1,
        die,
        seat,
      },
    });
    expect(events.find((event) => event.kind === "citySettlement")?.readout).toContainEqual(
      expect.objectContaining({
        kind: "landingCash",
        reason: "supply",
        seat,
        amount: 1000,
        arrival: expect.objectContaining({ seat, tileIndex: capitalIndex }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ kind: "sealStamped", tileIndex: capitalIndex, char: "驻" }),
    );
    expect(e.activeIndex).not.toBe(seat);
  });

  function prepareCityArrival(e: GameEngine) {
    const tile = e.board.tiles.find((t) => t.event == null && e.findOwner(t.propertyId) == null)!;
    placePlayer(e, e.activeIndex, (tile.index - 1 + e.board.count) % e.board.count);
    pinDice(e, "march", [1]);
    return tile;
  }

  it("购地成功时声音贴据章，易主宣告后显示价款", () => {
    const e = makeEngine(7, undefined, 999999);
    finishSetup(e);
    const seat = e.activeIndex;
    const buyer = e.activePlayer;
    const tile = prepareCityArrival(e);
    const def = e.catalog.get(tile.propertyId)!;
    setCash(e, e.activeIndex, def.purchasePrice);
    expect(e.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    expect(e.turnPhase).toBe("AwaitingDecision");
    expect(e.pendingLand).toEqual({ kind: "PropertyAvailable", propertyId: tile.propertyId });

    const events = stepEvents(e, () => {
      expect(e.submitCommand({ type: "buyProperty" })).toBeUndefined();
    });
    expect(e.findOwner(tile.propertyId)).toBe(buyer);
    const ks = kinds(events);
    const seal = ks.indexOf("sealStamped");
    const changed = ks.indexOf("propertyChanged");
    const receipt = events.findIndex((ev) => ev.kind === "citySettlement");
    expect(events[seal]).toMatchObject({ char: "据", tileIndex: tile.index, sound: "buy" });
    expect(events[changed]).toMatchObject({
      tileIndex: tile.index,
      level: 1,
      levelChanged: false,
      ownerChanged: true,
      ownerColorIndex: buyer.colorIndex,
    });
    expect(changed).toBeGreaterThan(seal);
    expect(receipt).toBeGreaterThan(changed);
    expect(events[receipt]).toMatchObject({
      readout: [
        {
          kind: "city",
          change: "购地完成",
          cash: [{ seat, amount: -def.purchasePrice, kind: "purchase" }],
        },
      ],
    });
    expect(ks).not.toContain("cashDelta");
    expect(ks).not.toContain("sound");
  });

  it("商市欠款跨批清偿后，右栏报实际变卖所得和清偿后余银", async () => {
    const e = makeEngine(1, undefined, 999999);
    const book = makeSkillBook("jixing");
    armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
    placePlayer(e, 0, 3); // 辽东 → 襄平商市
    setCash(e, 0, 25);
    giveTreasure(e, 0, [book]);
    pinDice(e, "march", [1]);
    const cursors = createExtractCursors();
    const step = (command: Parameters<GameEngine["submitCommand"]>[0]) => {
      const pre = e.players.map(({ position }) => position);
      expect(e.submitCommand(command)).toBeUndefined();
      return extractBatchEvents(e, e.gameEvents, pre, 0, cursors);
    };
    const arrival = step({ type: "rollAndMove" });
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    expect(arrival.some((event) => event.kind === "citySettlement")).toBe(false);

    const sink = createMemorySink();
    await present(
      step({ type: "confirmBankruptcySettle", assets: [{ kind: "treasure", id: book.id }] }),
      sink,
    );
    expect(sink.calls).toContainEqual(
      expect.objectContaining({
        op: "citySettlement",
        readout: expect.arrayContaining([
          expect.objectContaining({
            kind: "bankruptcy",
            seat: 0,
            arrival: expect.objectContaining({ tileIndex: 4 }),
            saleProceeds: 200,
            cashAfter: 125,
          }),
        ]),
      }),
    );
  });

  it("银两不足自动不取无主城，右栏说明未购地", () => {
    const e = makeEngine(7, undefined, 999999);
    finishSetup(e);
    const seat = e.activeIndex;
    const mover = e.activePlayer;
    const tile = prepareCityArrival(e);
    const def = e.catalog.get(tile.propertyId)!;
    setCash(e, seat, def.purchasePrice - 1);

    const events = stepEvents(e, () => {
      expect(e.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    });
    expect(e.activeIndex).not.toBe(seat);
    expect(e.findOwner(tile.propertyId)).toBeNull();
    expect(events.find((ev) => ev.kind === "citySettlement")).toMatchObject({
      readout: [{ kind: "city", tileIndex: tile.index, change: "银两不足，本次未购地", cash: [] }],
    });
    const ks = kinds(events);
    expect(ks).not.toContain("sealStamped");
    expect(ks).not.toContain("propertyChanged");
    expect(events).not.toContainEqual(
      expect.objectContaining({ kind: "textFloat", playerId: mover.id }),
    );
    expect(events).not.toContainEqual(expect.objectContaining({ kind: "sound", event: "buy" }));
  });

  it("城防升级成功时声音跟随等级宣告", () => {
    const e = makeEngine(7, undefined, 999999);
    finishSetup(e);
    const owner = e.activePlayer;
    const tile = prepareCityArrival(e);
    grantProperty(e, e.activeIndex, tile.propertyId, 2);
    expect(e.submitCommand({ type: "rollAndMove" })).toBeUndefined();
    expect(e.turnPhase).toBe("AwaitingDecision");
    expect(e.pendingLand).toEqual({ kind: "OwnProperty", propertyId: tile.propertyId });

    const events = stepEvents(e, () => {
      expect(e.submitCommand({ type: "upgradeProperty" })).toBeUndefined();
    });
    expect(events.find((ev) => ev.kind === "propertyChanged")).toMatchObject({
      tileIndex: tile.index,
      level: 3,
      levelChanged: true,
      ownerChanged: false,
      ownerColorIndex: owner.colorIndex,
      sound: "upgrade",
    });
    expect(kinds(events)).not.toContain("sealStamped");
  });

  it("破产清算:批量售出带所得浮字;认破产逐城易主并播出局仪式", () => {
    const rescued = makeEngine(1);
    finishSetup(rescued);
    const rescuedPlayer = rescued.activePlayer;
    setCash(rescued, rescued.activeIndex, 0);
    giveTreasure(rescued, rescued.activeIndex, [
      ...rescuedPlayer.treasures,
      { id: "t1", name: "宝", level: 5 },
    ]);
    rescued.payOrLiquidate(rescuedPlayer, null, 500);
    const sellEvents = stepEvents(rescued, () =>
      rescued.submitCommand({
        type: "confirmBankruptcySettle",
        assets: [{ kind: "treasure", id: "t1" }],
      }),
    );
    expect(sellEvents).toContainEqual(expect.objectContaining({ kind: "cashDelta", amount: 600 }));
    const e = makeEngine(1);
    finishSetup(e);
    const p = e.activePlayer;
    const capTile = e.board.at(p.capitalIndex);
    p.cash = 0;
    e.payOrLiquidate(p, null, 500);
    const settleEvents = stepEvents(e, () => e.submitCommand({ type: "declareBankruptcy" }));
    expect(p.isBankrupt).toBe(true);
    // 破产批:清算资产逐城易主(#385)→ 易主宣告(都城回无主,归属色=null);
    // playerBankrupt 播放破产仪式，随后终局由胜利卷轴接手。
    const pc = settleEvents.find((ev) => ev.kind === "propertyChanged");
    expect(pc).toBeDefined();
    if (pc?.kind === "propertyChanged") {
      expect(pc.tileIndex).toBe(capTile.index);
      expect(pc.ownerChanged).toBe(true);
      expect(pc.ownerColorIndex).toBeNull(); // 无债主:回无主
      expect(pc.levelChanged).toBe(false);
    }
    expect(settleEvents.some((ev) => ev.kind === "sound" && ev.event === "bankrupt")).toBe(false);
    // S7 破产仪式(#513):playerBankrupt → bankruptCeremony(倒旗/墨渍/撒币三拍由
    // sink 编排，三音随拍发起)。
    const ceremony = settleEvents.find((ev) => ev.kind === "bankruptCeremony");
    expect(ceremony).toBeDefined();
    if (ceremony?.kind === "bankruptCeremony") {
      expect(ceremony.playerId).toBe(p.id);
      const pos = e.board.positionOf(p.position);
      expect(ceremony.x).toBe(pos.x);
      expect(ceremony.y).toBe(pos.y);
    }
    expect(settleEvents.at(-1)).toEqual(ceremony);
  });

  it("浮字事件携带提取期解析的逻辑坐标(锚玩家位置)", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const events = stepEvents(e, () => e.submitCommand({ type: "rollAndMove" }));
    for (const ev of events) {
      if (ev.kind === "cashDelta" || ev.kind === "supplyRain") {
        expect(Number.isFinite(ev.x)).toBe(true);
        expect(Number.isFinite(ev.y)).toBe(true);
        expect(typeof ev.playerId).toBe("string");
      }
    }
  });
});

// ─────────────── 事件批直译:合成批的映射表 ───────────────
/** 合成事件批直译(不跑引擎转移,纯映射表钉死):座位取 0/1,坐标按引擎现算。 */
function synth(e: GameEngine, events: GameEvent[]): PresentationEvent[] {
  return extractBatchEvents(
    e,
    events,
    e.players.map((p) => p.position as number | null),
  );
}

describe("事件→动效映射表(合成批)", () => {
  const E = () => makeEngine(7);

  it("燃烧到期使用消耗前的标记数播放实心火焰", async () => {
    const e = E();
    const tile = e.board.tiles.find((entry) => entry.propertyId === "prop-jinyang")!;
    const sink = createMemorySink();
    await present(
      synth(e, [
        {
          kind: "propertyBurningTicked",
          seat: 0,
          round: 2,
          turn: 4,
          propertyId: "prop-jinyang",
          marks: 1,
        },
      ]),
      sink,
    );
    expect(sink.calls).toEqual([{ op: "burningPulse", tileIndex: tile.index, marks: 1 }]);
  });

  it("合并批的商市回执先于下一次掷骰，补给随后入账", async () => {
    const e = E();
    const out = synth(e, [
      { kind: "cashChanged", seat: 0, round: 1, turn: 1, delta: -200, reason: "stock" },
      { kind: "diceRolled", seat: 1, round: 1, turn: 2, die: 3 },
      { kind: "cashChanged", seat: 1, round: 1, turn: 2, delta: 300, reason: "supply" },
    ]);
    const pos1 = e.board.positionOf(e.players[1].position);
    const sink = createMemorySink();
    await present(out, sink);
    expect(sink.calls.filter((call) => call.op !== "marchReadout")).toMatchObject([
      {
        op: "citySettlement",
        readout: [{ kind: "landingCash", reason: "stock", seat: 0, amount: -200 }],
      },
      { op: "dice", die: 3 },
      { op: "sound", event: "pay" },
      { op: "floater", ...pos1, amount: null, coins: true },
      {
        op: "citySettlement",
        readout: [
          { kind: "landingCash", reason: "stock", seat: 0, amount: -200 },
          { kind: "landingCash", reason: "supply", seat: 1, amount: 300 },
        ],
      },
      {
        op: "cashFly",
        playerId: e.players[1].id,
        amount: 300,
        ...pos1,
        arrivalCues: [{ event: "coin" }],
      },
    ]);
  });

  it("连环计的国库款和赔付分别发声，横征的汇总款只在收款方交接", () => {
    const e = E();
    const cash = { kind: "cashChanged", round: 1, turn: 1 } as const;
    const out = synth(e, [
      { ...cash, seat: 1, delta: 300, reason: "duel" },
      { ...cash, seat: 1, delta: 10, reason: "skill" },
      { ...cash, seat: 1, delta: -400, reason: "duel", counterpartSeat: 0 },
      { ...cash, seat: 0, delta: 400, reason: "duel", counterpartSeat: 1 },
      { ...cash, seat: 1, delta: -200, reason: "levyAll", counterpartSeat: 0 },
      { ...cash, seat: 0, delta: 200, reason: "levyAll" },
    ]);
    expect(out.map((ev) => ev.kind === "cashDelta" && [ev.amount, ev.sound])).toEqual([
      [300, { event: "coin" }],
      [10, { event: "coin" }],
      [-400, undefined],
      [400, { event: "cashTransfer" }],
      [-200, undefined],
      [200, { event: "cashTransfer" }],
    ]);
  });

  it("得宝、交割与破产直译表现，终局交给胜利卷轴", () => {
    const e = E();
    const gain = synth(e, [
      {
        kind: "treasureGained",
        seat: 0,
        round: 1,
        turn: 1,
        treasureId: "t1",
        treasure: { id: "t1", name: "草帽", level: 1 },
      },
    ]);
    const gainPos = e.board.positionOf(e.players[0].position);
    expect(gain[0]).toEqual({
      kind: "sealStamped",
      tileIndex: e.players[0].position,
      x: gainPos.x,
      y: gainPos.y,
      char: "得",
      tone: "gold",
      sound: "treasure",
    });
    expect(gain).toHaveLength(1);
    // 恢复后收到清偿交割时，没有可靠的本次落格记录也能查到双方、宝物和价款。
    const delivery = synth(e, [
      {
        kind: "treasureGained",
        seat: 0,
        round: 1,
        turn: 1,
        treasureId: "t1",
        treasure: { id: "t1", name: "草帽", level: 1 },
      },
      {
        kind: "treasureTraded",
        seat: 1,
        round: 1,
        turn: 1,
        buyerSeat: 0,
        sellerSeat: 1,
        treasureId: "t1",
        price: 120,
        fromReserve: true,
      },
    ]);
    expect(delivery.find((event) => event.kind === "citySettlement")?.readout).toMatchObject([
      {
        kind: "trade",
        arrival: null,
        buyerSeat: 0,
        sellerSeat: 1,
        treasure: { id: "t1" },
        price: 120,
      },
    ]);
    expect(delivery.filter((event) => event.kind === "cashDelta")).toMatchObject([
      {
        playerId: e.players[1].id,
        amount: 120,
        amountInReceipt: true,
        sound: { event: "cashTransfer" },
      },
    ]);
    // 破产(S7):仪式事件(三拍 sink 编排,extract 侧不再直出 bankrupt 音)
    expect(
      synth(e, [{ kind: "playerBankrupt", seat: 1, round: 1, turn: 1, creditorSeat: null }]),
    ).toEqual([
      {
        kind: "bankruptCeremony",
        playerId: e.players[1].id,
        x: e.board.positionOf(e.players[1].position).x,
        y: e.board.positionOf(e.players[1].position).y,
      },
    ]);
    expect(
      synth(e, [{ kind: "gameOver", seat: 0, round: 1, turn: 1, reason: "TargetNetWorth" }]),
    ).toEqual([]);
  });

  it("capitalSelected:筑章 + 建城宣告(易主维度);assetLiquidated(property):浮字 + 回无主宣告", () => {
    const e = E();
    const cap = e.players[0].capitalIndex;
    const capProp = e.board.at(cap).propertyId;
    // 直译按提取时刻引擎态解析归属:先落持有(建城后玩家 0 持有都城)
    e.players[0].properties.push({
      burning: null,
      damageRanking: [],
      propertyId: capProp,
      group: "g",
      level: 1,
      maxLevel: 4,
      defense: 40,
    });
    const out = synth(e, [
      {
        kind: "capitalSelected",
        seat: 0,
        round: 0,
        turn: 0,
        tileIndex: cap,
        propertyId: capProp,
        cost: 100,
        holding: e.players[0].properties[0],
      },
    ]);
    const capPos = e.board.positionOf(cap);
    expect(out[0]).toEqual({
      kind: "sealStamped",
      tileIndex: cap,
      x: capPos.x,
      y: capPos.y,
      char: "筑",
      sound: "stamp",
    });
    if (out[1].kind === "propertyChanged") {
      expect(out[1].ownerChanged).toBe(true);
      expect(out[1].levelChanged).toBe(false);
      expect(out[1].ownerColorIndex).toBe(0);
    } else {
      throw new Error("capitalSelected 应产建城宣告");
    }
    // 变卖:持有离手(回无主),直译按无归属解析。
    e.players[0].properties = [];
    const out2 = synth(e, [
      {
        kind: "assetLiquidated",
        seat: 0,
        round: 1,
        turn: 1,
        asset: { kind: "property", id: capProp },
        amount: 200,
      },
    ]);
    expect(out2.map((ev) => ev.kind)).toEqual(["cashDelta", "propertyChanged"]);
    if (out2[1].kind === "propertyChanged") {
      expect(out2[1].ownerColorIndex).toBeNull(); // 变卖给银行=回无主
      expect(out2[1].ownerChanged).toBe(true);
    } else {
      throw new Error("变卖城池应产回无主宣告");
    }
  });

  it("权威回合开始事件清空上次行军游标，不生成演出", () => {
    const e = E();
    const pre = e.players.map((p) => p.position);
    const cursors = createExtractCursors();
    const events = extractBatchEvents(
      e,
      [{ kind: "turnStarted", seat: 1, round: 1, turn: 2 }],
      pre,
      null,
      cursors,
      { seat: 0, turn: 1, die: 4, tileIndex: pre[0] },
    );
    expect(events).toEqual([]);
    expect(cursors.marchInspection).toBeNull();
    expect(cursors.marchRoll).toBeNull();
  });

  it("stamina/jinnangDrawn/turnSkipped/heroRecruited:文案浮字按事件字段直读", () => {
    const e = E();
    const out = synth(e, [
      { kind: "staminaChanged", seat: 0, round: 1, turn: 1, delta: -40, reason: "damage" },
      { kind: "staminaChanged", seat: 0, round: 1, turn: 1, delta: 100, reason: "rest" },
      { kind: "jinnangDrawn", seat: 0, round: 1, turn: 1, count: 1, reason: "turnStart" },
      { kind: "turnSkipped", seat: 1, round: 1, turn: 1 },
      {
        kind: "heroRecruited",
        seat: 0,
        round: 1,
        turn: 1,
        heroId: "zhouyu",
        skillIds: ["jixing", "huogong", "leigu"],
      },
    ]);
    expect(out.map((ev) => (ev.kind === "textFloat" ? ev.text : ev.kind))).toEqual([
      "体力 −40",
      "魏休整期满 · 体力 0 → 100",
      "获锦囊一封",
      "被跳过一回合",
      "周瑜 来投",
    ]);
  });

  it("staminaChanged 零实际差不产浮字(#568 病 A:无变化无演出,全 reason 一律)", () => {
    const e = E();
    const out = synth(e, [
      { kind: "staminaChanged", seat: 0, round: 1, turn: 1, delta: 0, reason: "skill" },
      { kind: "staminaChanged", seat: 0, round: 1, turn: 1, delta: 0, reason: "heroRelief" },
      { kind: "staminaChanged", seat: 0, round: 1, turn: 1, delta: 0, reason: "damage" },
      { kind: "staminaChanged", seat: 0, round: 1, turn: 1, delta: 0, reason: "rest" },
    ]);
    expect(out.map((ev) => (ev.kind === "textFloat" ? ev.text : ev.kind))).toEqual([]);
  });

  it("座位契约校验:座位型事件缺有效座位当场炸出(零兜底)", () => {
    const e = E();
    expect(() =>
      synth(e, [
        { kind: "cashChanged", seat: null, round: 1, turn: 1, delta: -1, reason: "stock" },
      ]),
    ).toThrow();
  });
});

// ─────────────── 事件→动效映射表(#385 缺口闭合)───────────────
describe("事件→动效映射表(#385 缺口闭合)", () => {
  const E = () => makeEngine(7);

  it("propertyRejected(maxed) 说明城池已满级", () => {
    const e = E();
    const out = synth(e, [
      {
        kind: "propertyRejected",
        seat: 0,
        round: 1,
        turn: 1,
        propertyId: "prop-jinyang",
        reason: "maxed",
      },
    ]);
    expect(out.some((event) => event.kind === "textFloat")).toBe(false);
    expect(out.find((event) => event.kind === "citySettlement")?.readout).toMatchObject([
      { kind: "city", tileIndex: 1, change: "城池已满级" },
    ]);
  });

  it("jinnangExhausted:双空落空宣告 → 「锦囊已空」文案浮字(#588 迁 fx 面)", () => {
    const e = E();
    const out = synth(e, [{ kind: "jinnangExhausted", seat: 0, round: 1, turn: 1 }]);
    expect(out.map((ev) => (ev.kind === "textFloat" ? ev.text : ev.kind))).toEqual(["锦囊已空"]);
  });

  it("assetTransferred:逐城易主宣告(缺口 2)——承让方持有时归属色随提取时刻态,回无主=null", () => {
    const e = E();
    const tile = e.board.tiles.find((t) => t.index !== e.players[0].capitalIndex)!;
    const propId = tile.propertyId;
    // 承让方已持有(提取时刻态):宣告归属色=承让方
    const holding = {
      burning: null,
      damageRanking: [],
      propertyId: propId,
      group: "g",
      level: 2,
      maxLevel: 4,
      defense: 30,
    };
    e.players[1].properties.push(holding);
    const taken = synth(e, [
      {
        kind: "assetTransferred",
        seat: 0,
        round: 1,
        turn: 1,
        propertyId: propId,
        toSeat: 1,
        holding,
      },
    ]);
    expect(taken.map((ev) => ev.kind)).toEqual(["propertyChanged"]);
    if (taken[0].kind === "propertyChanged") {
      expect(taken[0].tileIndex).toBe(tile.index);
      expect(taken[0].ownerColorIndex).toBe(1);
      expect(taken[0].ownerChanged).toBe(true);
      expect(taken[0].levelChanged).toBe(false);
    }
    // 回无主(持有离手后提取):归属色=null
    e.players[1].properties = [];
    const released = synth(e, [
      {
        kind: "assetTransferred",
        seat: 0,
        round: 1,
        turn: 1,
        propertyId: propId,
        toSeat: null,
        holding: null,
      },
    ]);
    if (released[0].kind === "propertyChanged") expect(released[0].ownerColorIndex).toBeNull();
    else throw new Error("assetTransferred 应产易主宣告");
  });

  it("jinnangInflicted / treasureStolen:文案浮字按事件字段直读(缺口 5/6)", () => {
    const e = E();
    const out = synth(e, [
      { kind: "jinnangInflicted", seat: 0, round: 1, turn: 1, cardId: "缓兵之计", targetSeat: 1 },
      {
        kind: "treasureStolen",
        seat: 0,
        round: 1,
        turn: 1,
        victimSeat: 1,
        treasureId: "seal-1",
        treasureName: "传国玉玺",
      },
    ]);
    expect(out.map((ev) => (ev.kind === "textFloat" ? ev.text : ev.kind))).toEqual([
      "中【缓兵之计】,下回合无法行动",
      "窃得「蜀」的「传国玉玺」",
    ]);
  });

  it("耗竭宣告显示归零伤害来源、降级和失城，休整回满另播浮字", () => {
    const e = E();
    const tile = e.board.at(0);
    const propId = tile.propertyId;
    const name = e.board.at(tile.index).name;
    const downgrade = synth(e, [
      {
        kind: "exhaustionResolved",
        seat: 0,
        round: 1,
        turn: 1,
        sourceSeat: null,
        downgradedPropertyIds: [propId],
        lostPropertyIds: [],
        strongestImpact: "demolished",
        restTurns: 2,
      },
    ]);
    expect(downgrade).toMatchObject([
      {
        kind: "staminaExhausted",
        text: `体力耗竭（伤害来源：无），外敌乘虚而入，「${name}」降 1 级，卧床休整 2 回合`,
      },
    ]);
    const loss = synth(e, [
      {
        kind: "exhaustionResolved",
        seat: 1,
        round: 1,
        turn: 1,
        sourceSeat: 0,
        downgradedPropertyIds: [],
        lostPropertyIds: [propId],
        strongestImpact: "conquest",
        restTurns: 2,
      },
    ]);
    expect(loss).toMatchObject([
      {
        kind: "staminaExhausted",
        text: `体力耗竭（伤害来源：魏），外敌乘虚而入，「${name}」失守，卧床休整 2 回合`,
      },
    ]);
    // 休整期可提前被治疗，同批随后又受损。每条浮字显示发生时的前后值。
    setStamina(e, 0, 85);
    const rest = synth(e, [
      {
        kind: "staminaChanged",
        seat: 0,
        round: 2,
        turn: 3,
        delta: -6,
        reason: "damage",
        depletes: true,
      },
      { kind: "staminaChanged", seat: 0, round: 2, turn: 3, delta: 25, reason: "skill" },
      { kind: "staminaChanged", seat: 0, round: 2, turn: 3, delta: 75, reason: "rest" },
      { kind: "staminaChanged", seat: 0, round: 2, turn: 3, delta: -15, reason: "damage" },
    ]);
    expect(rest.map((ev) => (ev.kind === "textFloat" ? ev.text : ev.kind))).toEqual([
      "魏体力 6 → 0",
      "体力 +25",
      "魏休整期满 · 体力 25 → 100",
      "体力 −15",
    ]);
  });

  it("cashChanged(reason=skill):被动技得银按既有金额浮字口径播出(缺口 5)", () => {
    const e = E();
    const out = synth(e, [
      { kind: "cashChanged", seat: 0, round: 1, turn: 1, delta: 50, reason: "skill" },
    ]);
    expect(out).toMatchObject([{ kind: "cashDelta", amount: 50, sound: { event: "coin" } }]);
  });

  it("落格定音(S7 #513→#826):全城池制下落格不拍 landPulse(据章即定音;生产点随功能格退役而删)", () => {
    const e = E();
    const city = e.board.tiles[0];
    // 城池格:落格不拍(购地据章/宣告承担定音)
    testEngine(e).place(0, city.index);
    const atCity = extractBatchEvents(
      e,
      [
        {
          kind: "marchArrived",
          seat: 0,
          round: 1,
          turn: 1,
          tileIndex: city.index,
          path: e.board.computePath(e.players[0].position, 1, e.players[0].capitalIndex),
        },
      ],
      [e.players[0].position],
    );
    expect(atCity.some((ev) => ev.kind === "landPulse")).toBe(false);
  });

  it("都城停全屏宣告(S7 #513):capitalHalt → haltBanner(国号/座色/都城名提取期解析)", () => {
    const e = E();
    const p = e.players[0];
    const path = e.board.computePath(p.position, 1, p.capitalIndex);
    const out = extractBatchEvents(
      e,
      [
        {
          kind: "capitalHalt",
          seat: 0,
          round: 1,
          turn: 1,
          tileIndex: p.capitalIndex,
          path,
        },
      ],
      [p.position], // pre=当前位置:marchEvent 判无余段(行军段不播),宣告/驻章照出
    );
    expect(out).toContainEqual({
      kind: "haltBanner",
      playerId: p.id,
      guohao: p.guohao,
      colorIndex: p.colorIndex,
      cityName: e.board.at(p.capitalIndex).name,
    });
    expect(out.some((ev) => ev.kind === "sealStamped" && ev.char === "驻")).toBe(true);
    expect(out.some((ev) => ev.kind === "textFloat" && ev.text === "驻跸补给")).toBe(false);
    expect(out.some((ev) => ev.kind === "landPulse")).toBe(false); // 驻跸不加定音拍
  });

  it("合并批多段行军(缺口 3):各 marchArrived 自带路径,两段各播各段", () => {
    const e = E();
    const from0 = e.players[0].position;
    const from1 = e.players[1].position;
    const path0 = e.board.computePath(from0, 2, e.players[0].capitalIndex);
    const path1 = e.board.computePath(from1, 3, e.players[1].capitalIndex);
    testEngine(e).place(0, path0.landIndex); // 快照终态:两段行军均已落位
    testEngine(e).place(1, path1.landIndex);
    const out = extractBatchEvents(
      e,
      [
        {
          kind: "marchArrived",
          seat: 0,
          round: 1,
          turn: 1,
          tileIndex: path0.landIndex,
          path: path0,
        },
        {
          kind: "marchArrived",
          seat: 1,
          round: 1,
          turn: 1,
          tileIndex: path1.landIndex,
          path: path1,
        },
      ],
      [from0, from1], // 转移前位置=各自路径起点
    );
    const marches = out.filter(
      (ev): ev is Extract<PresentationEvent, { kind: "tokenMoved" }> => ev.kind === "tokenMoved",
    );
    expect(marches).toHaveLength(2); // 旧行为:非末段依赖 lastMove 单槽,只有末段能播
    // 各段各播:末段流光终点=各自落格中心(几何提取拍烤死,#608 不变量①)
    expect(marches[0].keyframes[marches[0].keyframes.length - 1].flow.at(-1)).toEqual(
      e.board.positionOf(path0.landIndex),
    );
    expect(marches[1].keyframes[marches[1].keyframes.length - 1].flow.at(-1)).toEqual(
      e.board.positionOf(path1.landIndex),
    );
  });

  it("反应窗余段截短逻辑保持:事件内路径 + 挂起点前置位置 → 余段 tokenMoved", () => {
    const e = E();
    const mover = e.players[0];
    const from = mover.position;
    const path = e.board.computePath(from, 4, mover.capitalIndex);
    const ambushTile = path.traversed[1]; // 挂起点:途经第 2 格
    testEngine(e).place(0, path.landIndex); // 快照终态:已落格
    const out = extractBatchEvents(
      e,
      [{ kind: "marchArrived", seat: 0, round: 1, turn: 1, tileIndex: path.landIndex, path }],
      [ambushTile].concat(e.players.slice(1).map(() => 0)), // 转移前位置=挂起点(拦检止步处)
    );
    const march = out.find(
      (ev): ev is Extract<PresentationEvent, { kind: "tokenMoved" }> => ev.kind === "tokenMoved",
    );
    expect(march).toBeDefined();
    if (march != null) {
      // 不拽回起点:首帧=挂起点中心续走;段数=余段格数(路径截短,#281)
      expect(march.keyframes[0].points[0]).toEqual(e.board.positionOf(ambushTile));
      expect(march.keyframes.length).toBe(path.traversed.slice(2).length);
    }
  });
});

// ─────────────── 拼点签面直译(#637,ADR-0030)───────────────
describe("拼点签面直译(#637,ADR-0030:duelResolved → duelSigns)", () => {
  const E = () => makeEngine(7);

  it("胜负局:sides=双方座位元数据(国号/座色/掷点,按座位号升序),winnerSeat 随事件走;场景无关(拦检/连环计同式)", () => {
    const e = E();
    const out = synth(e, [
      {
        kind: "duelResolved",
        seat: 0,
        round: 1,
        turn: 1,
        sides: [
          { seat: 0, roll: 6 },
          { seat: 1, roll: 1 },
        ],
        winnerSeat: 0,
      },
    ]);
    expect(out).toEqual([
      {
        kind: "duelSigns",
        sides: [
          { seat: 0, playerId: e.players[0].id, guohao: "魏", colorIndex: 0, roll: 6 },
          { seat: 1, playerId: e.players[1].id, guohao: "蜀", colorIndex: 1, roll: 1 },
        ],
        winnerSeat: 0,
      },
    ]);
  });

  it("平局:winnerSeat=null 原样透传;sides 按座位升序重排(#639:aSeat=resolveDuel 首参不保证座位号小,错拍落定序=座位升序)", () => {
    const e = E();
    const out = synth(e, [
      {
        kind: "duelResolved",
        seat: 1,
        round: 1,
        turn: 1,
        sides: [
          { seat: 1, roll: 3 },
          { seat: 0, roll: 3 },
        ],
        winnerSeat: null,
      },
    ]);
    expect(out).toHaveLength(1);
    if (out[0].kind !== "duelSigns") throw new Error("duelResolved 应直译 duelSigns");
    expect(out[0].winnerSeat).toBeNull();
    // aSeat=1 > bSeat=0:sides 重排为 [0,1](升序),掷点仍各随其主
    expect(out[0].sides.map((s) => s.seat)).toEqual([0, 1]);
    expect(out[0].sides.map((s) => s.roll)).toEqual([3, 3]);
  });

  it("大胜负升序重排后掷点各随其主:aSeat=2/bSeat=1(aSeat 座位号更大)重排后 roll 不串位", () => {
    const e = makeEngine(7, [
      { name: "A", isBot: false, guohao: "魏" },
      { name: "B", isBot: false, guohao: "蜀" },
      { name: "C", isBot: false, guohao: "吴" },
    ]);
    const out = synth(e, [
      {
        kind: "duelResolved",
        seat: 2,
        round: 1,
        turn: 1,
        sides: [
          { seat: 2, roll: 6 },
          { seat: 1, roll: 1 },
        ],
        winnerSeat: 2,
      },
    ]);
    if (out[0].kind !== "duelSigns") throw new Error("duelResolved 应直译 duelSigns");
    expect(out[0].sides.map((s) => [s.seat, s.roll] as const)).toEqual([
      [1, 1],
      [2, 6],
    ]);
    expect(out[0].winnerSeat).toBe(2);
  });

  it("契约违反当场炸出(零兜底):winnerSeat 不在拼点双方/座位越界", () => {
    const e = E();
    expect(() =>
      synth(e, [
        {
          kind: "duelResolved",
          seat: 0,
          round: 1,
          turn: 1,
          sides: [
            { seat: 0, roll: 6 },
            { seat: 1, roll: 2 },
          ],
          winnerSeat: 2,
        },
      ]),
    ).toThrow();
    expect(() =>
      synth(e, [
        {
          kind: "duelResolved",
          seat: 0,
          round: 1,
          turn: 1,
          sides: [
            { seat: 0, roll: 6 },
            { seat: 9, roll: 2 },
          ],
          winnerSeat: 0,
        },
      ]),
    ).toThrow();
  });
});

// ─────────────── 大胜负震屏判定(#639 评审必修:行为断言取代时长表近恒真档)───────────────
describe("isBlowout(拼点大胜负震屏判定:|a−b| ≥ DUEL.blowoutMargin,判词拍消费)", () => {
  it("点差 3(恰等 margin)=震屏;方向无关", () => {
    expect(isBlowout(6, 3)).toBe(true);
    expect(isBlowout(3, 6)).toBe(true);
  });

  it("点差 2(不足 margin)=不震", () => {
    expect(isBlowout(5, 3)).toBe(false);
    expect(isBlowout(3, 5)).toBe(false);
  });
});

// ─────────────── 出牌指示线(事件批口径)───────────────
/** 出牌阶段出牌步骤(横征暴敛=A面全体域):提取事件含 jinnangPlayed(jinnangAnnounced 直译)。 */
function extractLevyStep(seed = 7): { e: GameEngine; events: PresentationEvent[] } {
  const e = makeEngine(seed);
  finishSetup(e);
  e.drawJinnang(0, 0); // 活跃玩家摸一张(目录首张=连环计,会被下面覆盖)
  e.activePlayer.jinnangHand = ["横征暴敛"];
  e.activePlayer.jinnangHandCount = 1;
  e.turnPhase = "AwaitingJinnang";
  for (const other of e.players) {
    if (other === e.activePlayer) continue;
    other.jinnangHand = []; // 清他座反应牌:不开窗,直接结算(#281 口径)
    other.jinnangHandCount = 0;
  }
  const events = stepEvents(e, () => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
  return { e, events };
}

describe("出牌指示线(#281/P2-E,事件批直译)", () => {
  it("同批横征的转账接声，前一动作擂鼓仍随施展浮字响拂纸", async () => {
    const e = makeEngine(7);
    finishSetup(e);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    plantHero(e, 0, "zhangxingcai", ["leigu"]);
    giveJinnang(e, 0, ["横征暴敛"]);
    e.submitCommand({ type: "useHeroSkill", heroId: "zhangxingcai", skillId: "leigu" });
    const drum = [...e.gameEvents];
    e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" });

    const sink = createMemorySink();
    await present(extractBatchEvents(e, [...drum, ...e.gameEvents]), sink);
    const sounds = sink.calls.filter((c) => c.op === "sound");
    expect(sounds).toEqual([{ op: "sound", event: "jinnangAnnounce" }]);
    expect(sink.calls[sink.calls.indexOf(sounds[0]) + 1]).toMatchObject({
      op: "textFloater",
      text: expect.stringContaining("施展【擂鼓】"),
    });
    expect(sink.calls.find((c) => c.op === "cashFly")).toMatchObject({
      arrivalCues: [{ event: "cashTransfer" }],
    });
  });

  it.each([1, 2, 3])("反识破链有 %i 环时只播最终有效结果", async (links) => {
    const e = makeEngine(7);
    finishSetup(e);
    giveJinnang(e, 0, links > 1 ? ["缓兵之计", "识破诡计"] : ["缓兵之计"]);
    giveJinnang(e, 1, links === 3 ? ["识破诡计", "识破诡计"] : ["识破诡计"]);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    e.submitCommand({ type: "useJinnang", cardId: "缓兵之计" });
    stepEvents(e, () => e.submitCommand({ type: "useJinnang", cardId: "缓兵之计", targets: [1] }));

    const sink = createMemorySink();
    const settle = (seat: number) =>
      present(
        stepEvents(e, () =>
          e.submitCommand({ type: "respondReaction", seat, use: true, cardId: "识破诡计" }),
        ),
        sink,
      );
    const heard = () =>
      sink.calls.flatMap((call) => {
        if (call.op === "textFloater" && call.text.includes("下回合无法行动")) return ["中计"];
        return call.op === "sound" &&
          (call.event === "jinnangCountered" || call.event === "jinnangRestored")
          ? [call.event]
          : [];
      });
    for (let link = 1; link <= links; link++) {
      await settle(link % 2);
      if (link < links) expect(heard()).toEqual([]);
    }
    expect(heard()).toEqual(links === 2 ? ["jinnangRestored", "中计"] : ["jinnangCountered"]);
    const restored = sink.calls.flatMap((call) =>
      call.op === "textFloater" && call.text.includes("恢复生效") ? [call.text] : [],
    );
    expect(restored).toEqual(links === 2 ? [`${e.players[0].guohao} 的【缓兵之计】恢复生效`] : []);
    expect(e.players[1].skipTurns).toBe(links === 2 ? 1 : 0);
  });

  it("全体域出牌:每名其他存活者一段线,端点=使用者/目标棋盘坐标;线先于文案浮字", () => {
    const { e, events } = extractLevyStep();
    const plays = events.filter((ev) => ev.kind === "jinnangPlayed");
    expect(plays.length).toBe(1);
    const play = plays[0];
    if (play.kind !== "jinnangPlayed") return; // 判别联合收窄
    const others = e.players.filter((p) => p !== e.players[0]);
    expect(play.lines.length).toBe(others.length);
    const from = e.board.positionOf(e.players[0].position);
    const to = e.board.positionOf(others[0].position);
    const slot = TOKEN_SLOT_OFFSETS[0];
    expect(play.lines[0]).toEqual({
      x1: from.x + slot.x,
      y1: from.y + slot.y,
      x2: to.x + slot.x,
      y2: to.y + slot.y,
    });
    const lineIdx = events.indexOf(play);
    const textIdx = events.findIndex((ev) => ev.kind === "textFloat");
    expect(textIdx).toBeGreaterThan(lineIdx); // 线指方向、字报其名
    if (events[textIdx]?.kind === "textFloat") {
      expect(events[textIdx].text).toContain("使用锦囊【横征暴敛】");
    }
  });

  it("无指向牌不出线:自身域(求贤令)无 jinnangAnnounced 线段", () => {
    const e = makeEngine(7);
    finishSetup(e);
    e.activePlayer.jinnangHand = ["求贤令"];
    e.activePlayer.jinnangHandCount = 1;
    e.turnPhase = "AwaitingJinnang";
    for (const other of e.players) {
      if (other === e.activePlayer) continue;
      other.jinnangHand = [];
      other.jinnangHandCount = 0;
    }
    const events = stepEvents(e, () => e.submitCommand({ type: "useJinnang", cardId: "求贤令" }));
    expect(events.some((ev) => ev.kind === "jinnangPlayed")).toBe(false);
  });

  it("整张识破指向原出牌者的棋子，判词公布识破者与被拆的锦囊", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const events = synth(e, [
      {
        kind: "jinnangVoided",
        seat: 1,
        round: 1,
        turn: 1,
        cardId: "横征暴敛",
        result: { kind: "whole", userSeat: 0, verdict: "voided" },
      },
    ]);
    const play = events.find((ev) => ev.kind === "jinnangPlayed");
    expect(play).toBeDefined();
    if (play?.kind === "jinnangPlayed") {
      const from = e.board.positionOf(e.players[1].position);
      const to = e.board.positionOf(e.players[0].position);
      const slot = TOKEN_SLOT_OFFSETS[0];
      expect(play.lines[0]).toEqual({
        x1: from.x + slot.x,
        y1: from.y + slot.y,
        x2: to.x + slot.x,
        y2: to.y + slot.y,
      });
    }
    const text = events.find((ev) => ev.kind === "textFloat");
    expect(text).toMatchObject({
      text: `${e.players[1].guohao} 识破!${e.players[0].guohao} 的【横征暴敛】作废`,
    });
  });

  it("present 播放:jinnangPlayed 每段线一次 spawnJinnangLine(memorySink 逐段录制)", async () => {
    const { events } = extractLevyStep();
    const play = events.find((ev) => ev.kind === "jinnangPlayed");
    if (play == null || play.kind !== "jinnangPlayed") throw new Error("前置场景未产出指示线事件");
    const sink = createMemorySink();
    await present(events, sink);
    const lines = sink.calls.filter((c) => c.op === "jinnangLine");
    expect(lines.length).toBe(play.lines.length);
  });
});

// ─────────────── 播放器 present + memorySink(顺序=事件数组顺序)───────────────
describe("播放器 present + memorySink(顺序=事件数组顺序)", () => {
  it("串行播放:骰子 → 行军 → 浮字,顺序与事件数组一致", async () => {
    const sink = createMemorySink();
    await present(
      [
        { kind: "diceRolled", die: 5 },
        moved("p1", marchFrames({ x: 0, y: 0 }, { x: 7, y: 8 })),
        { kind: "cashDelta", playerId: "p1", amount: -120, x: 10, y: 20, atTile: 1 },
      ],
      sink,
    );
    expect(sink.calls.map((c) => c.op)).toEqual(["dice", "march", "floater"]);
    expect(sink.calls[0]).toEqual({ op: "dice", die: 5 });
    expect(sink.calls[1]).toEqual({
      op: "march",
      playerId: "p1",
      keyframes: [
        {
          points: [
            { x: 0, y: 0 },
            { x: 7, y: 8 },
          ],
          flow: [{ x: 0, y: 0 }],
        },
      ],
    });
    expect(sink.calls[2]).toEqual({ op: "floater", x: 10, y: 20, amount: -120, coins: false });
  });

  it("supplyRain → coins=true;进账起飞一枚归账铜钱;sound 事件直通", async () => {
    const sink = createMemorySink();
    await present(
      [
        { kind: "supplyRain", playerId: "p2", amount: 300, x: 1, y: 2, atTile: null },
        { kind: "sound", event: "treasure" },
      ],
      sink,
    );
    expect(sink.calls).toEqual([
      { op: "floater", x: 1, y: 2, amount: 300, coins: true },
      // 飞行归账(#764):进账一枚铜钱,在下一个非进账事件(sound)前冲账起飞
      { op: "cashFly", playerId: "p2", amount: 300, x: 1, y: 2 },
      { op: "sound", event: "treasure" },
    ]);
  });

  it("金钱飞行合帧(#764):连续进账并一枚总差额;他事件隔开即分飞;出账不飞", async () => {
    const sink = createMemorySink();
    await present(
      [
        // 连续进账(合并批常态):成交 +300 与补给 +200 紧邻并一枚,出账 −100 不进账本
        { kind: "cashDelta", playerId: "p1", amount: 300, x: 1, y: 1, atTile: 0 },
        { kind: "supplyRain", playerId: "p1", amount: 200, x: 3, y: 4, atTile: 1 },
        { kind: "cashDelta", playerId: "p1", amount: -100, x: 5, y: 6, atTile: 2 },
      ],
      sink,
    );
    expect(sink.calls.filter((c) => c.op === "cashFly")).toEqual([
      // 批尾冲账:一枚总差额 500,来源锚点=最后一笔进账现场(3,4)
      { op: "cashFly", playerId: "p1", amount: 500, x: 3, y: 4 },
    ]);

    // 任何非进账事件(同步印章也算)隔开即分飞:前账在印章前冲账起飞,不吞后账
    const sink2 = createMemorySink();
    await present(
      [
        { kind: "cashDelta", playerId: "p1", amount: 300, x: 1, y: 1, atTile: 0 },
        { kind: "sealStamped", tileIndex: 0, x: 1, y: 1, char: "得" },
        { kind: "supplyRain", playerId: "p1", amount: 200, x: 3, y: 4, atTile: 1 },
      ],
      sink2,
    );
    expect(sink2.calls.filter((c) => c.op === "cashFly")).toEqual([
      { op: "cashFly", playerId: "p1", amount: 300, x: 1, y: 1 },
      { op: "cashFly", playerId: "p1", amount: 200, x: 3, y: 4 },
    ]);

    // 隔了占编排时长的演出(骰子)同理分帧各飞
    const sink3 = createMemorySink();
    await present(
      [
        { kind: "cashDelta", playerId: "p1", amount: 300, x: 1, y: 1, atTile: 0 },
        { kind: "diceRolled", die: 4 },
        { kind: "cashDelta", playerId: "p1", amount: 200, x: 3, y: 4, atTile: 1 },
      ],
      sink3,
    );
    expect(sink3.calls.filter((c) => c.op === "cashFly")).toEqual([
      { op: "cashFly", playerId: "p1", amount: 300, x: 1, y: 1 },
      { op: "cashFly", playerId: "p1", amount: 200, x: 3, y: 4 },
    ]);
  });

  it("S7 演出直通 sink:landPulse/haltBanner/bankruptCeremony(memorySink 录制)", async () => {
    const sink = createMemorySink();
    await present(
      [
        { kind: "landPulse", tileIndex: 3, x: 30, y: 40 },
        { kind: "haltBanner", playerId: "p1", guohao: "魏", colorIndex: 0, cityName: "洛阳" },
        { kind: "bankruptCeremony", playerId: "p1", x: 3, y: 4 },
      ],
      sink,
    );
    expect(sink.calls).toEqual([
      { op: "landPulse", x: 30, y: 40 },
      { op: "haltBanner", guohao: "魏", colorIndex: 0, cityName: "洛阳" },
      { op: "bankruptCeremony", playerId: "p1", x: 3, y: 4 },
    ]);
  });

  it("拼点签面直通 sink(#637):duelSigns 整场 await 后才播下一事件(串行=签面收场后棋盘后效才登场)", async () => {
    const sink = createMemorySink();
    await present(
      [
        {
          kind: "duelSigns",
          sides: [
            { seat: 0, playerId: "p0", guohao: "魏", colorIndex: 0, roll: 6 },
            { seat: 1, playerId: "p1", guohao: "蜀", colorIndex: 1, roll: 1 },
          ],
          winnerSeat: 0,
        },
        { kind: "cashDelta", playerId: "p1", amount: -120, x: 1, y: 2, atTile: null },
      ],
      sink,
    );
    expect(sink.calls).toEqual([
      {
        op: "duelSigns",
        sides: [
          { seat: 0, playerId: "p0", guohao: "魏", colorIndex: 0, roll: 6 },
          { seat: 1, playerId: "p1", guohao: "蜀", colorIndex: 1, roll: 1 },
        ],
        winnerSeat: 0,
      },
      { op: "floater", x: 1, y: 2, amount: -120, coins: false },
    ]);
  });

  it("textFloat → spawnTextFloater(无金额文案小字,ADR-0013)", async () => {
    const sink = createMemorySink();
    await present(
      [{ kind: "textFloat", playerId: "p1", text: "城池已满级", x: 5, y: 6, atTile: null }],
      sink,
    );
    expect(sink.calls).toEqual([{ op: "textFloater", x: 5, y: 6, text: "城池已满级" }]);
  });

  it("propertyChanged → announceTile(ADR-0015 城池宣告经 sink 直通)", async () => {
    const sink = createMemorySink();
    await present(
      [
        {
          kind: "propertyChanged",
          tileIndex: 9,
          level: 2,
          ownerColorIndex: 1,
          levelChanged: true,
          ownerChanged: false,
          sound: "upgrade",
        },
      ],
      sink,
    );
    expect(sink.calls).toEqual([
      {
        op: "announceTile",
        tileIndex: 9,
        level: 2,
        ownerColorIndex: 1,
        levelChanged: true,
        ownerChanged: false,
      },
      { op: "sound", event: "upgrade" },
    ]);
  });

  it("空事件数组:no-op", async () => {
    const sink = createMemorySink();
    await present([], sink);
    expect(sink.calls).toEqual([]);
  });

  // ── overlay 互斥与横幅错位(#849 棒2):同步件(jline/floater/cashFly)的下发时序 ──
  it("overlay 互斥(#849 棒2):拦检线与拼点签面同批时,线延后到签面收场补发", async () => {
    const e = makeEngine(7, undefined, 999999);
    armPhase(e, { phase: "Playing", activeIndex: 0, turnPhase: "Roll" });
    placePlayer(e, 0, 14);
    placePlayer(e, 1, 15);
    grantProperty(e, 1, "prop-xianyang", 2);
    giveJinnang(e, 1, ["半路杀出"]);
    pinDice(e, "march", [2]);
    pinDice(e, "duel", [6, 1]);
    e.submitCommand({ type: "rollAndMove" });
    const events = stepEvents(e, () =>
      e.submitCommand({ type: "respondReaction", seat: 1, use: true, cardId: "半路杀出" }),
    );

    const sink = createMemorySink();
    await present(events, sink);
    const ops = sink.calls.map((call) => call.op);
    expect(
      ops.filter((op) => op === "duelSigns" || op === "jinnangLine" || op === "march"),
    ).toEqual(["duelSigns", "jinnangLine", "march"]);
  });

  it("浮字和独立失银声同在签面收场后补发", async () => {
    const sink = createMemorySink();
    await present(
      [
        { kind: "textFloat", playerId: "p1", text: "中【缓兵之计】", x: 5, y: 6, atTile: null },
        { kind: "cashDelta", playerId: "p1", amount: -120, x: 5, y: 6, atTile: null, sound: "pay" },
        { kind: "diceRolled", die: 4 },
      ],
      sink,
    );
    expect(sink.calls.map((c) => c.op)).toEqual(["dice", "textFloater", "floater", "sound"]);
    expect(sink.calls[3]).toEqual({ op: "sound", event: "pay" });
  });

  it("出牌开窗时，公开演出错开指示线且不响本座开窗声", async () => {
    const e = makeEngine(7);
    finishSetup(e);
    armPhase(e, { activeIndex: 0, turnPhase: "AwaitingJinnang" });
    giveJinnang(e, 0, ["横征暴敛"]);
    giveJinnang(e, 1, ["识破诡计"]);
    const events = stepEvents(e, () => e.submitCommand({ type: "useJinnang", cardId: "横征暴敛" }));
    const sink = createMemorySink();
    const clock = withGlobal(globalThis).install({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(e.turnPhase).toBe("AwaitingReaction");
      await present(events, sink);
      expect(sink.calls).not.toContainEqual({ op: "sound", event: "reactionOpen" });
      expect(sink.calls).not.toContainEqual({ op: "sound", event: "jinnangAnnounce" });
      expect(sink.calls.some((c) => c.op === "jinnangLine")).toBe(false);
      clock.tick(250);
      expect(sink.calls.slice(-2)).toEqual([
        { op: "sound", event: "jinnangAnnounce" },
        expect.objectContaining({ op: "jinnangLine" }),
      ]);
    } finally {
      clock.uninstall();
    }
  });
});

// ─────────────── 终局封场(present 事件边界收队,orchestrator.finishPresentation)───────────────
describe("终局封场 finishPresentation(present 事件边界收队)", () => {
  /** 合成 tokenMoved 的最小 keyframes(memory sink 不渲染,形状合法即可)。 */
  const kfOf = (n: number): MarchSegmentFrames[] => [
    {
      points: [
        { x: n, y: 0 },
        { x: n, y: 1 },
      ],
      flow: [{ x: n, y: 0 }],
    },
  ];

  it("播中封场:在途事件播完即收队——剩余事件不播、未开播行军接管被收回,正常 resolve 不 reject", async () => {
    useFxStore.getState().resetFx();
    const sink = createMemorySink();
    // anchorMarches(play() 拍)会把批内全部 tokenMoved 预塞行军接管——memorySink
    // 的 marchBegin 只录制不接管,这里手工模拟锚定后的接管集。
    useFxStore.getState().addMarching("p1");
    useFxStore.getState().addMarching("p2");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const sinkGate = {
      ...sink,
      async marchToken(playerId: string, keyframes: readonly MarchSegmentFrames[]) {
        if (playerId === "p1") await gate; // 挂起 p1:封场恰好钉在两段行军之间
        sink.calls.push({ op: "march", playerId, keyframes: [...keyframes] });
      },
    };
    const events: PresentationEvent[] = [
      { kind: "diceRolled", die: 3 },
      moved("p1", kfOf(2)),
      moved("p2", kfOf(5)),
    ];
    const done = present(events, sinkGate);
    await tick(); // 骰子已播,p1 行军挂起中
    finishPresentation();
    release();
    await done; // 生命周期规则收队必须正常 resolve——throw 会被 SnapshotEffects 记成表现异常
    expect(sink.calls.map((c) => c.op)).toEqual(["dice", "march"]); // p2 行军未播
    expect(useFxStore.getState().marching.has("p2")).toBe(false); // 不收回则棋子冻结在起点挂金边
    resetFxOrchestration(); // 解封复原:封场态不得泄漏给后续用例/文件(bun test 单进程顺序跑)
  });

  it("封场后新批:整批不播,批内行军接管一并收回", async () => {
    useFxStore.getState().resetFx();
    const sink = createMemorySink();
    useFxStore.getState().addMarching("p9"); // 同上,模拟 play() 拍的锚定
    finishPresentation();
    await present(
      [
        moved("p9", kfOf(3)),
        { kind: "cashDelta", playerId: "p9", amount: 5, x: 0, y: 0, atTile: 3 },
      ],
      sink,
    );
    expect(sink.calls).toEqual([]);
    expect(useFxStore.getState().marching.has("p9")).toBe(false);
    resetFxOrchestration();
  });

  it("resetFxOrchestration 解封:封场后 reset,后续 present 照常全量播", async () => {
    finishPresentation();
    resetFxOrchestration();
    const sink = createMemorySink();
    await present([{ kind: "sound", event: "treasure" }], sink);
    expect(sink.calls).toEqual([{ op: "sound", event: "treasure" }]);
  });
});

// ─────────────── 联机消费游标(SnapshotEffects × netStore lastEvents)───────────────
import { SnapshotEffects } from "../../apps/client/src/app/net/snapshot-effects";
import { useNetStore } from "../../apps/client/src/app/store/netStore";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("SnapshotEffects 事件批消费游标(#385 联机通路)", () => {
  /** 计数 sink:只统计浮字落店(fxStore),不触音频/DOM。 */
  function floaterCount(): number {
    return useFxStore.getState().floaters.length;
  }

  it("一条 events 消息只消费一次:seq 游标去重,新 seq 才再播", async () => {
    useFxStore.getState().resetFx();
    const e = makeEngine(7);
    finishSetup(e);
    const fx = new SnapshotEffects(
      () => e,
      () => null,
    );
    const batch: GameEvent[] = [
      { kind: "cashChanged", seat: 0, round: 1, turn: 1, delta: -5, reason: "skill" },
    ];
    useNetStore.getState().pushEventBatch(batch);
    fx.play(e.players.map((p) => p.position));
    await tick();
    expect(floaterCount()).toBe(1);
    fx.play(e.players.map((p) => p.position)); // 同一批重复通知:游标未动,不重播
    await tick();
    expect(floaterCount()).toBe(1);
    useNetStore.getState().pushEventBatch(batch); // 新批( seq+1):照播
    fx.play(e.players.map((p) => p.position));
    await tick();
    expect(floaterCount()).toBe(2);
  });

  it("dropStalledBatch:断线边界废弃在途暂存批,重连后不补播旧演出", async () => {
    useFxStore.getState().resetFx();
    const e = makeEngine(7);
    finishSetup(e);
    const fx = new SnapshotEffects(
      () => e,
      () => null,
    );
    useNetStore
      .getState()
      .pushEventBatch([
        { kind: "cashChanged", seat: 0, round: 1, turn: 1, delta: -5, reason: "skill" },
      ]);
    fx.dropStalledBatch(); // 断线:当前到达序标记已消费
    fx.play(e.players.map((p) => p.position));
    await tick();
    expect(floaterCount()).toBe(0);
  });
});

// ─────────────── 行军单写者:per-id 会话与顶替/段队列(#609,ADR-0029 不变量②)───────────────
/** 行军会话用例的最小 keyframes:单段两帧(起点→终点),几何合法即可。 */
function marchFrames(...pts: Array<{ x: number; y: number }>): MarchSegmentFrames[] {
  return [{ points: pts, flow: [pts[0]] }];
}
const moved = (playerId: string, keyframes: MarchSegmentFrames[]): PresentationEvent => ({
  kind: "tokenMoved",
  playerId,
  start: { tileIndex: 0, position: keyframes[0].points[0] },
  keyframes,
});

describe("行军单写者:per-id 会话与顶替/段队列(#609,ADR-0029 不变量②)", () => {
  /** 真实会话簿记通路:anchorMarches + 生产 sink(bun 单测无 DOM,只触状态面)。 */
  const anchor = (events: PresentationEvent[]) => anchorMarches(events, createEngineSink());

  it("同批同 id 双预塞=段队列追加:锚点保持第一段首帧,不覆写(双预塞错接起点 bug 修复)", () => {
    anchor([
      moved("p1", marchFrames({ x: 1, y: 1 }, { x: 2, y: 2 })),
      moved("p1", marchFrames({ x: 2, y: 2 }, { x: 3, y: 3 })),
    ]);
    expect(marchPos.get("p1")).toEqual({ x: 1, y: 1 }); // 旧实现覆写成第二段起点
    expect(useFxStore.getState().marching.has("p1")).toBe(true);
  });

  it("跨批顶替:新批锚=新会话首帧直切;旧批 animateMove 段边界自终止,不收新主之尾", async () => {
    const stale = marchFrames({ x: 0, y: 0 }, { x: 5, y: 0 });
    anchor([moved("p1", stale)]); // 批 1:锚定(队列中,未播)
    anchor([moved("p1", marchFrames({ x: 9, y: 9 }, { x: 10, y: 9 }))]); // 批 2:顶替
    expect(marchPos.get("p1")).toEqual({ x: 9, y: 9 });
    await animateMove("p1", stale); // 旧批演出迟到:必须无主自终止,不得触碰新主接管
    expect(marchPos.get("p1")).toEqual({ x: 9, y: 9 });
    expect(useFxStore.getState().marching.has("p1")).toBe(true);
  });

  it("段队列收尾:同批两段逐段播——非末段保持接管,末段才会话收尾", async () => {
    const first = marchFrames({ x: 1, y: 1 }, { x: 2, y: 2 });
    const second = marchFrames({ x: 2, y: 2 }, { x: 3, y: 3 });
    anchor([moved("p1", first), moved("p1", second)]);
    await animateMove("p1", first);
    expect(useFxStore.getState().marching.has("p1")).toBe(true); // 非末段:会话仍在
    await animateMove("p1", second);
    expect(useFxStore.getState().marching.has("p1")).toBe(false); // 末段收尾
    expect(marchPos.has("p1")).toBe(false);
  });

  it("abandonMarch per-id:只作废目标会话,他 id 在途会话不殃及", async () => {
    const kb = marchFrames({ x: 0, y: 5 }, { x: 1, y: 5 });
    anchor([moved("pA", marchFrames({ x: 0, y: 0 }, { x: 1, y: 0 })), moved("pB", kb)]);
    abandonMarch("pA");
    expect(marchPos.has("pA")).toBe(false);
    expect(useFxStore.getState().marching.has("pA")).toBe(false);
    expect(marchPos.get("pB")).toEqual({ x: 0, y: 5 }); // B 会话健在
    await animateMove("pB", kb); // B 仍按会话主人正常收尾(旧全局代际会误杀 → 红)
    expect(useFxStore.getState().marching.has("pB")).toBe(false);
  });

  it("重连边界清会话:dropStalledBatch/resetEventFace 作废全部在途行军接管", () => {
    const e = makeEngine(7);
    finishSetup(e);
    const fx = new SnapshotEffects(
      () => e,
      () => null,
    );
    anchor([
      moved("pX", marchFrames({ x: 0, y: 0 }, { x: 1, y: 0 })),
      moved("pY", marchFrames({ x: 0, y: 2 }, { x: 1, y: 2 })),
    ]);
    fx.dropStalledBatch(); // 断线边界
    expect(marchPos.size).toBe(0);
    expect(useFxStore.getState().marching.size).toBe(0);
    anchor([moved("pX", marchFrames({ x: 4, y: 4 }, { x: 5, y: 4 }))]);
    fx.resetEventFace(); // 重连成功边界
    expect(marchPos.size).toBe(0);
    expect(useFxStore.getState().marching.size).toBe(0);
  });
});

it("事件浮字在金额浮字消失后仍可读，到期自行清理", () => {
  const clock = withGlobal(globalThis).install({ toFake: ["setTimeout", "clearTimeout"] });
  const fx = useFxStore.getState();
  fx.resetFx();
  try {
    fx.spawnFloater(40, 60, 100, false);
    fx.spawnTextFloater(40, 60, "驻跸补给");
    clock.tick(FX.floaterMs);
    expect(useFxStore.getState().floaters.map((f) => f.text)).toEqual(["驻跸补给"]);
    clock.tick(FX.textFloaterMs - FX.floaterMs);
    expect(useFxStore.getState().floaters).toEqual([]);
  } finally {
    fx.resetFx();
    clock.uninstall();
  }
});

// ─────────────── fxStore 城池宣告记录(ADR-0015:nonce 单调,两维独立)───────────────
describe("fxStore 城池宣告记录(ADR-0015:nonce 单调,两维独立)", () => {
  it("扩军只推进 level 维,易主只推进 owner 维并携带新归属;他城互不干扰;resetFx 清空", () => {
    useFxStore.getState().resetFx();
    expect(useFxStore.getState().announces.get(5)).toBeUndefined();
    useFxStore.getState().announceTileChange(5, true, false, 0);
    expect(useFxStore.getState().announces.get(5)).toEqual({
      level: 1,
      owner: 0,
      ownerColorIndex: null,
    });
    useFxStore.getState().announceTileChange(5, false, true, 2); // 易主给玩家 2
    expect(useFxStore.getState().announces.get(5)).toEqual({
      level: 1,
      owner: 1,
      ownerColorIndex: 2,
    });
    useFxStore.getState().announceTileChange(5, false, true, null); // 回无主
    expect(useFxStore.getState().announces.get(5)).toEqual({
      level: 1,
      owner: 2,
      ownerColorIndex: null,
    });
    useFxStore.getState().announceTileChange(6, true, false, 1); // 他城宣告不串扰
    expect(useFxStore.getState().announces.get(5)).toEqual({
      level: 1,
      owner: 2,
      ownerColorIndex: null,
    });
    useFxStore.getState().resetFx();
    expect(useFxStore.getState().announces.get(5)).toBeUndefined();
  });
});

// ─────────────── remainingMarchPath(反应窗余段行军截短,#281 拦停/续走)───────────────
import { remainingMarchPath } from "../../apps/client/src/app/fx/orchestrator";
import type { MovePath } from "@dafung/core/engine/board";

describe("remainingMarchPath(反应窗余段行军截短,#281 拦停/续走)", () => {
  const fullPath: MovePath = {
    from: 3,
    traversed: [4, 5, 6, 7],
    landIndex: 7,
    passedCapital: false,
    capitalIndex: -1,
    waypoints: [],
  };

  it("拦停(挂起点=途格 #5):余段只含挂起点之后到落点(#7)", () => {
    const short = remainingMarchPath(fullPath, 5, 7);
    expect(short).toEqual({
      from: 5,
      traversed: [6, 7],
      landIndex: 7,
      passedCapital: false,
      capitalIndex: -1,
      waypoints: [],
    });
  });

  it("挂起点=起点(from 格,traversed 不含起点):余段=全途格", () => {
    const short = remainingMarchPath(fullPath, 3, 7);
    expect(short?.traversed).toEqual([4, 5, 6, 7]);
    expect(short?.from).toBe(3);
  });

  it("链式窗(本次落点=途格 #6):截到本次落点为止", () => {
    const short = remainingMarchPath(fullPath, 4, 6);
    expect(short?.traversed).toEqual([5, 6]);
    expect(short?.landIndex).toBe(6);
  });

  it("无余段(挂起点即落点)返回 null;挂起点不在路径上=状态 bug 抛错", () => {
    expect(remainingMarchPath(fullPath, 7, 7)).toBeNull();
    expect(() => remainingMarchPath(fullPath, 99, 7)).toThrow();
  });
});

// ─────────────── 技能演出直译(#850:UI二轮19)───────────────
describe("技能演出补课(#850):施展金圈+升档浮字/被动技名小签", () => {
  it("heroSkillActivated:施法者 token 金圈一拍(landPulse 通道,锚当下格)在前 + 施展浮字升档(cast 档,玩家色提取烤定)", () => {
    const e = makeEngine(3);
    finishSetup(e);
    const user = e.activePlayer;
    const seat = e.players.indexOf(user);
    armHero(
      e,
      user,
      HEROES.find((h) => h.id === "zhangxingcai")!,
    );
    e.turnPhase = "AwaitingJinnang";
    beginGameEventBatch(e); // 开新批:直译只吃本转移(vocab 测试同款批界)
    const out = stepEvents(e, () => e.resolveHeroSkill("zhangxingcai", "leigu"));
    expect(out.map((ev) => ev.kind)).toEqual(["landPulse", "textFloat"]);
    const pulse = out[0]!;
    if (pulse.kind !== "landPulse") throw new Error("金圈事件缺位");
    expect(pulse.tileIndex).toBe(user.position); // 锚施法者当下所在格(提取拍烤定)
    const float = out[1]!;
    if (float.kind !== "textFloat") throw new Error("施展浮字缺位");
    expect(float.text).toBe(`${user.guohao} 施展【擂鼓】`); // 文案与旧口径同串
    expect(float.skill).toEqual({ kind: "cast", colorIndex: user.colorIndex });
    expect(float.atTile).toBe(user.position);
    expect(seat).toBeGreaterThanOrEqual(0); // 座位契约由 eventSeat 自守,此处防哑批
  });

  it("skillFired:token 侧技名小签(tag 档)先行——疾行随 rollAndMove 批产出,提取序=小签→骰子(播放侧 overlay 互斥延后归 orchestrator,提取不摆)", () => {
    const e = makeEngine(11);
    finishSetup(e);
    const mover = e.activePlayer;
    armHero(
      e,
      mover,
      HEROES.find((h) => h.id === "zhangxingcai")!,
      ["jixing"],
    ); // 疾行(BeforeMarch·moveBonus+1;#1390 周瑜池换血后载体随张星彩池,窄授免掷金互扰)
    // 摆位到不拦检、落无主地产城的合法路径(game-events-vocab 同款预言,批面保持小)
    const die = createDice(e.dice.getRngState()).roll().die;
    const steps = die + 1;
    const target = MAP.board.tiles.find((tile) => {
      const path = MAP.board.computePath(tile.index, steps, mover.capitalIndex);
      if (path.passedCapital) return false;
      const land = MAP.board.at(path.landIndex);
      return e.findOwner(land.propertyId) == null;
    });
    expect(target).toBeDefined();
    const seat = e.players.indexOf(mover);
    const t = testEngine(e);
    t.place(seat, target!.index);
    beginGameEventBatch(e); // 开新批:直译只吃本转移(vocab 测试同款批界)
    const out = stepEvents(e, () => e.rollAndMove());
    expect(out.slice(0, 2).map((ev) => ev.kind)).toEqual(["textFloat", "diceRolled"]);
    const tag = out[0]!;
    if (tag.kind !== "textFloat") throw new Error("小签缺位");
    expect(tag.text).toBe("疾行"); // 小签=技名宣告,不带国号
    expect(tag.skill).toEqual({ kind: "tag" });
    // 浮字锚=提取时刻玩家位置(文件头坐标口径):提取在推进后跑,锚终落位
    expect(tag.atTile).toBe(mover.position);
  });

  it("present 直译:skill 浮字档随 sink 原样下传(cast/tag),memorySink 录制带档位、普通文案不带键", async () => {
    const sink = createMemorySink();
    await present(
      [
        {
          kind: "textFloat",
          playerId: "p0",
          text: "魏 施展【擂鼓】",
          x: 5,
          y: 6,
          atTile: null,
          skill: { kind: "cast", colorIndex: 2 },
        },
        {
          kind: "textFloat",
          playerId: "p0",
          text: "疾行",
          x: 5,
          y: 6,
          atTile: null,
          skill: { kind: "tag" },
        },
      ],
      sink,
    );
    expect(sink.calls).toEqual([
      {
        op: "textFloater",
        x: 5,
        y: 6,
        text: "魏 施展【擂鼓】",
        skill: { kind: "cast", colorIndex: 2 },
      },
      { op: "textFloater", x: 5, y: 6, text: "疾行", skill: { kind: "tag" } },
    ]);
  });
});
