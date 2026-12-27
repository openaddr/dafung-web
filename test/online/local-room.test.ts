// 单机通路测试。LocalController 通过内存双工连接 SeatConnections，由 RoomRegistry 编排对局。
//   ① 构造即经房间编排就位(startGame 同步段建引擎 + bot 选都驱动到人类);
//   ② 命令真的走内存双工上行(选都提交 → room.submitFromSeat 生效),
//      下行拍(events 先行)驱动 netStore 暂存通道与 store 快照;
//   ③ 托管上行经房间 driveBots 代打推进对局;
//   ④ 单机不启用联机读口(netStore 房间字段恒空,useCapitalPick/ConnectionBanner
//      的 solo 分支由空 roomId 门控);
//   ⑤ 销毁即进程内解散(在途看门狗随房清撤,对局不再自行推进)。
// 不挂载演出，保留真实的单机日志归档。使用真实计时器的场景单独放宽预算。
// 慢例池(测试管线提速批):托管走内存双工例整局托管骑局,实测 4.2s(2026-10-30)——
// 按「单例实测 ≥3s」判据入慢例池(口径见 docs/how-to/开发与测试.md「把测试跑起来」),
// DAFUNG_SLOW=1 才跑(bun run test:slow),默认池 skip(skip 行可见);其余四例轻,常驻默认池。
import { aroundEach, describe, it, expect, spyOn } from "bun:test";
import { withIndexedDb } from "../infra/indexed-db";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import { latestWorkerClock } from "@app/net/worker-clock";
import { loadArchivedGame } from "@app/gameLogArchive";
import { abandonMarch, beginMarch } from "@app/fx/useMarch";
import { MAP } from "../../scripts/engine-helpers";
import { LocalController } from "../../apps/client/src/app/controllers/local";
import { useGameStore } from "../../apps/client/src/app/store/gameStore";
import { useNetStore } from "../../apps/client/src/app/store/netStore";

// 慢例池开关:DAFUNG_SLOW=1(bun run test:slow)才跑,默认池 skip(skip 行可见);判据与实测耗时见文件头注。
const itSlow = it.skipIf(!process.env.DAFUNG_SLOW);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** seed 1:人类先手(ADR-0027 换图重钉:候选采样吃坐标,seed 7 先手漂成 bot),
 * 构造返回即停在人类选都三选一。 */
function makeController(mapId = "guanzhong"): LocalController {
  return new LocalController(MAP, {
    seats: [
      { name: "玩家1", isBot: false, guohao: "魏" },
      { name: "玩家2", isBot: true },
      { name: "玩家3", isBot: true },
    ],
    seed: 1,
    mapId,
    botStepMs: 0, // bun 单测预算按 0ms bot 连锁书写(#730 配速不进既有用例)
  });
}

function chooseCapital(c: LocalController): void {
  const tileIndex = c.seatView.capital!.options[0].tileIndex;
  c.dispatchIntent({ type: "selectCapital", tileIndex });
  expect(c.dispatchIntent({ type: "confirm" }).status).toBe("submitted");
}

describe("单机通路(#398):进程内房间编排 + 内存双工", () => {
  aroundEach(withIndexedDb);

  it("待出牌时他席行军不重复发布本席操作，本席行军状态仍即时交接", async () => {
    const c = makeController();
    try {
      chooseCapital(c);
      await sleep(0);
      const { seatView } = useGameStore.getState();
      expect(seatView?.jinnang?.canPass).toBe(true);
      const [self, other] = c.seatSnapshot!.players;
      const march = (id: string) =>
        beginMarch(id, [{ from: 0, to: { tileIndex: 1 }, distance: 380 }], {
          tileIndex: 0,
          offset: { x: 0, y: 0 },
        });
      march(other.id);
      expect(useGameStore.getState().seatView === seatView).toBe(true);
      abandonMarch(other.id);
      expect(useGameStore.getState().seatView === seatView).toBe(true);
      march(self.id);
      expect(useGameStore.getState().selfPresenting).toBe(true);
      abandonMarch(self.id);
      expect(useGameStore.getState().selfPresenting).toBe(false);
      expect(c.dispatchIntent({ type: "pass" }).status).toBe("submitted");
      expect(c.dispatchIntent({ type: "pass" }).status).toBe("unavailable");
    } finally {
      c.destroy();
    }
  });

  it("内存房间用编辑器传入的静态地图开局，首份摘要给出本席选都并按单机局归档", async () => {
    const c = makeController("");
    try {
      expect(c.mapId).toBeNull();
      expect(c.mapContext.board).toBe(MAP.board);
      const e = c.seatSnapshot!;
      expect(e.phase).toBe("Setup");
      expect(e.setupPhase).toBe("PickCapital");
      expect(e.currentSetupPlayerIndex).toBe(0); // 人类先手:构造同步段 bot 无都可选
      expect(e.offeredCapitals.length).toBe(3);
      expect(useGameStore.getState().snapshot?.phase).toBe("Setup");
      expect(c.viewSeat).toBe(0);
      expect(c.interactive).toBe(true);
      expect(c.seatView.capital?.options).toHaveLength(3);
      expect(await loadArchivedGame(e.gameId)).toMatchObject({
        mode: "solo",
        mapId: null,
        log: { lines: e.log },
      });
    } finally {
      c.destroy();
    }
  }, 20_000);

  it("选都走内存双工:上行进 room.submitFromSeat,下行拍推进到 Playing 并驱动事件通道", async () => {
    const c = makeController();
    try {
      chooseCapital(c);
      // 内存双工命令同步生效(无网络时延),下行拍经 setTimeout(0) 合并——等一拍
      await sleep(100);
      expect(c.seatSnapshot!.phase).toBe("Playing");
      expect(useGameStore.getState().snapshot?.phase).toBe("Playing");
      expect(useNetStore.getState().eventBatchSeq).toBeGreaterThan(0); // events 通道已驱动
      // #611 交互锁解绑(ADR-0029 §4):interactive 改绑「本座位演出落定」——选都批
      // (筑章/宣告/横幅)无本座位行军,轮到人类即开门,不待全局队列排空(①);
      // 全局表现队列最终排空是另一件事,独立断言(②)——两件事分开验。
      const deadline = Date.now() + 3000;
      while (!c.interactive && Date.now() < deadline) await sleep(20);
      expect(c.interactive).toBe(true);
      // fxBusy 用于观察全局演出队列是否排空，独立于本席能否操作。
      const drainDeadline = Date.now() + 5000;
      while (c.fxBusy && Date.now() < drainDeadline) await sleep(20);
      expect(c.fxBusy).toBe(false);
    } finally {
      c.destroy();
    }
  }, 20_000);

  itSlow(
    "托管走内存双工:setAutoPilot 上行,房间 driveBots 代打推进对局",
    async () => {
      const c = makeController();
      try {
        chooseCapital(c);
        await sleep(100);
        expect(c.autoPilotOn).toBe(false);
        c.setAutoPilot(true);
        await sleep(100);
        expect(c.autoPilotOn).toBe(true);
        // 代打推进:setAutoPilot 即接 driveBots(座位受控,无看门狗等待),轮次前进
        const turn0 = c.seatSnapshot!.turnNumber;
        let advanced = false;
        for (let i = 0; i < 100 && !advanced; i++) {
          await sleep(100);
          advanced = c.seatSnapshot!.turnNumber > turn0 || c.seatSnapshot!.isOver;
        }
        expect(advanced).toBe(true);
      } finally {
        c.destroy();
      }
    },
    30_000,
  );

  it("单机不启用联机读口:netStore 房间字段恒空(大厅/断线横幅/联机选都分支不被激活)", async () => {
    const c = makeController();
    try {
      chooseCapital(c);
      await sleep(100);
      const net = useNetStore.getState();
      expect(net.roomId).toBe("");
      expect(net.connection).toBe("idle");
      expect(net.mySeat).toBe(-1);
    } finally {
      c.destroy();
    }
  }, 20_000);

  it("销毁:进程内房间解散,在途看门狗随房清撤(销毁后对局不再自行推进)", async () => {
    const c = makeController();
    const clock = latestWorkerClock()!;
    clock.pause(); // 只冻结到点投递，仍由真实 Worker 时钟登记并撤销自动起摇。
    using armed = spyOn(clock, "setTimeout");
    using cleared = spyOn(clock, "clearTimeout");
    let autoRoll: unknown;
    try {
      chooseCapital(c);
      await sleep(0); // 等本次下行合并拍
      expect(c.dispatchIntent({ type: "pass" }).status).toBe("submitted");
      await sleep(0);
      expect(c.seatSnapshot).toMatchObject({ phase: "Playing", turnPhase: "Roll" });
      const index = armed.mock.calls.findIndex(([, ms]) => ms === AUTO_ROLL_DELAY_MS);
      expect(index).toBeGreaterThanOrEqual(0);
      autoRoll = armed.mock.results[index].value;
      expect(cleared).not.toHaveBeenCalledWith(autoRoll);
    } finally {
      c.destroy();
    }
    expect(cleared).toHaveBeenCalledWith(autoRoll);
    expect(latestWorkerClock()).toBeNull();
    expect(c.seatSnapshot).toBeNull();
    expect(useNetStore.getState().eventBatchSeq).toBe(0); // 事件面已归零(destroy)
  });
});
