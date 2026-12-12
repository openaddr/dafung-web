import { seatProgressOf } from "@dafung/core/room/seat-projection";
import { seatSummary } from "../wiring/seat-summary";
// 换图竞速回归(#415):开局摘要可能早于取图完成。等对应地图就绪后再用它的目录恢复，
// 后续事件按照原顺序折叠。更新换图指令到达时，过期取图作废。
// 注入可控图源，清单与地图不访问网络。
import { afterEach, describe, it, expect } from "bun:test";
import { GameEngine } from "@dafung/core/engine/authority";
import { createDice } from "@dafung/core/engine/dice";
import { loadMap, type MapData } from "@dafung/core/engine/board-loader";
import { OnlineController } from "@app/controllers/online";
import { beginMarch, isMarching } from "@app/fx/useMarch";
import { getControllerContext, setController } from "@app/controllers/registry";
import { setSnapPin } from "@app/fx/catchup";
import { useNetStore } from "@app/store/netStore";
import type { ServerMsg, SnapshotMsg } from "@dafung/core/protocol/wire";
import mapCatalog from "../../packages/core/maps/index.json" with { type: "json" };
import guanzhongData from "../../packages/core/maps/guanzhong.json" with { type: "json" };
import zhongyuanData from "../../packages/core/maps/zhongyuan.json" with { type: "json" };

const GUANZHONG = loadMap(guanzhongData);
const ZHONGYUAN = loadMap(zhongyuanData);

/** 只控制地图数据到达顺序，让控制器按正常路径校验和构建地图。 */
function changingMap() {
  const loads: (() => void)[] = [];
  const c = new OnlineController(
    GUANZHONG,
    "guanzhong",
    {},
    {
      listMaps: async () => mapCatalog,
      loadMapData(id) {
        if (id !== "zhongyuan") throw new Error("意外地图 " + id);
        return new Promise<MapData>((resolve) => {
          loads.push(() => resolve(zhongyuanData as MapData));
        });
      },
    },
  );
  c.seat = 0;
  setController(c);
  const x = c as unknown as { onMessage(msg: ServerMsg, receivedAt: number): void };
  return { c, x, loads };
}

const drain = () => new Promise<void>((r) => setTimeout(r, 0));

function lobbyMsg(mapId: string): ServerMsg {
  return { type: "lobby", roomId: "TEST", host: 0, started: false, mapId, seatCount: 3, seats: [] };
}

/** 服务器侧三座房开局快照。种子 27 让座位 2 先为电脑选定新野。 */
function zhongyuanRoom(): GameEngine {
  const seed = 27;
  const engine = new GameEngine(ZHONGYUAN.board, ZHONGYUAN.catalog, createDice(seed), {
    seats: [
      { name: "座 1", isBot: false },
      { name: "座 2", isBot: false },
      { name: "座 3", isBot: true },
    ],
    seed,
    mapId: "zhongyuan",
    targetNetWorth: ZHONGYUAN.targetNetWorth,
    startingCash: ZHONGYUAN.startingCash,
    startingTreasures: 0,
  });
  engine.beginCapitalSelection();
  for (let i = 0; i < 3 && engine.currentSetupPlayerIndex === 2; i++) {
    engine.aiSetupStepFor(2); // 服务器代选:只驱动 bot 座位,轮到真人即停(与 driveBots 同口径)
  }
  return engine;
}

function zhongyuanRoomSnapshot(engine: GameEngine): SnapshotMsg {
  return seatSummary(engine, 0);
}

describe("OnlineController.rebuildForMap · 落地竞速(#415)", () => {
  afterEach(() => {
    setController(null);
    setSnapPin(false);
    useNetStore.getState().reset();
  });

  it("开局快照先到时，等待对应地图再恢复城池并折叠后续事件", async () => {
    setSnapPin(true); // 只检查状态折叠，不留下跨测试的选都演出。
    const { c, x, loads } = changingMap();
    // 大厅选图广播 → 换图重建起步(取图 await 在途)
    x.onMessage(lobbyMsg("zhongyuan"), Date.now());
    // 开局快照含中原独有的新野，取图期间还收到下一座的选都事件。
    const authority = zhongyuanRoom();
    const snap = zhongyuanRoomSnapshot(authority);
    x.onMessage(snap, Date.now());
    const nextSeat = authority.currentSetupPlayerIndex;
    const nextCapital = authority.offeredCapitals[0]!;
    expect(authority.pickCapital(nextSeat, nextCapital).ok).toBe(true);
    x.onMessage(
      {
        type: "events",
        decisionPoint: null,
        progress: seatProgressOf(authority),
        events: [...authority.gameEvents],
      },
      Date.now(),
    );
    expect(c.sessionReady).toBe(false);
    expect(c.seatSnapshot).toBeNull();
    expect(c.mapContext.board).toBe(GUANZHONG.board);

    loads[0]();
    await drain();
    expect(c.sessionReady).toBe(true);
    expect(c.seatSnapshot!.players).toHaveLength(3);
    expect(c.seatSnapshot!.phase).toBe(authority.phase);
    expect(c.seatSnapshot!.setupPhase).toBe(authority.setupPhase);
    expect(c.seatSnapshot!.currentSetupPlayerIndex).toBe(authority.currentSetupPlayerIndex);
    expect(c.seatSnapshot!.players.map((p) => p.capitalIndex)).toEqual(
      authority.players.map((p) => p.capitalIndex),
    );
    expect(c.seatSnapshot!.players[2]!.properties[0]?.propertyId).toBe("prop-xinye");
    expect(c.mapContext.board.tiles).toEqual(ZHONGYUAN.board.tiles);
    expect(getControllerContext()?.catalog).toBe(c.mapContext.catalog);
  });

  it("首条摘要自带新地图时，即使未收到大厅选图也能入局", async () => {
    const { c, x, loads } = changingMap();
    x.onMessage(zhongyuanRoomSnapshot(zhongyuanRoom()), Date.now());
    loads[0]();
    await drain();
    expect(c.sessionReady).toBe(true);
    expect(c.mapContext.board.tiles).toEqual(ZHONGYUAN.board.tiles);
  });

  it("更新换图在途:过期取图落地丢弃,不回退旧图", async () => {
    const { c, x, loads } = changingMap();
    // 大厅先后两次切 zhongyuan(同图重切:首次落地前 mapId 未动,第二次照样起步
    // rebuild,竞速语义与异图连切一致);后到的取图先落地(独立 loadMap 实例,
    // board 对象身份可区分先后)
    x.onMessage(lobbyMsg("zhongyuan"), Date.now());
    x.onMessage(lobbyMsg("zhongyuan"), Date.now());
    expect(c.mapId).toBe("guanzhong"); // 两次取图都在途,mapId 未动
    loads[1]();
    await drain();
    expect(c.mapId).toBe("zhongyuan");
    const latest = c.mapContext.board;
    expect(latest.tiles).toEqual(ZHONGYUAN.board.tiles);
    // 过期的首次取图后到:必须整单丢弃(不回退、不换板)
    loads[0]();
    await drain();
    expect(c.mapId).toBe("zhongyuan");
    expect(c.mapContext.board).toBe(latest);
  });

  it("开局前换图只装载静态地图，等首份座位摘要", async () => {
    const { c, x, loads } = changingMap();
    x.onMessage(lobbyMsg("zhongyuan"), Date.now());
    expect(c.seatSnapshot).toBeNull();
    loads[0]();
    await drain();
    expect(c.mapId).toBe("zhongyuan");
    expect(c.mapContext.board.tiles).toEqual(ZHONGYUAN.board.tiles);
    expect(c.seatSnapshot).toBeNull();
  });

  it("换图边界清演出会话(复审 F5,ADR-0029 §2 边界作废同族):落地拍在途行军会话统一作废", async () => {
    const { c, x, loads } = changingMap();
    x.onMessage(lobbyMsg("zhongyuan"), Date.now());
    // 伪批锚定一枚在途会话(烤的是旧板几何;无 DOM 环境 beginMarch 只走簿记)
    const kf = [
      {
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        flow: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
      },
    ];
    beginMarch("p-f5", kf, { tileIndex: 0, position: kf[0].points[0] });
    expect(isMarching("p-f5")).toBe(true);
    loads[0]();
    await drain();
    expect(c.mapId).toBe("zhongyuan");
    // 会话已随换图边界作废:旧板行军不飞进新板(待播块同拍作废,共用 voidAllQueued)
    expect(isMarching("p-f5")).toBe(false);
  });
});
