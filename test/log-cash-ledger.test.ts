// 对局日志现金对账不变量(#617):amount 只记现金收付(+收入/-支出),任何玩家的
// 现金变动当且仅当恰有带 amount 的日志行对应;非现金事件(得宝估价/escrow 资产交割)
// 与零实收行 amount 必须缺省。脚本化一段三人对局,覆盖得宝、直付成交(fair+premium)、
// 清算成交、破产成交、清算失败破产扫账五条路径,断言逐玩家 Σamount == 引擎观测的现金
// 净变动，包含途经轮末时发放的守城收益。另以独立用例构造现金 0 破产成交，锁定实收=0 不挂。
import { describe, it, expect } from "bun:test";
import type { GameEngine } from "@dafung/core/engine/authority";
import { TREASURE_PRICE } from "@dafung/core/engine/treasures";
import type { TreasureDef } from "@dafung/core/engine/treasures";
import { answerRoundSkillDraft } from "./round-skill-answers";
import { giveTreasure, grantProperty, setCash, setTreasureDeck } from "@dafung/core/engine/planter";
import { landActiveAt } from "./city-route";
import { finishSetupWithoutJinnang, makeThreeSeatGame, passJinnang } from "./guanzhong-opening";

// 吴直付 300 两后还剩 20 两可在破产时清偿，魏买入 600 两的珍宝仍需先变卖旧藏。
function openLedger() {
  const game = makeThreeSeatGame();
  finishSetupWithoutJinnang(game);
  expect(game.phase).toBe("Playing");
  for (const seat of game.players.keys()) setCash(game, seat, 320);
  return game;
}

/** 跨轮时确认各席真实候选，然后让过下家的出牌阶段。 */
function passOpeningChoices(e: GameEngine) {
  if (e.pendingRoundSkillDraft) answerRoundSkillDraft(e);
  passJinnang(e);
}

const tr = (id: string, level: number): TreasureDef => ({
  id,
  name: `宝·${id}`,
  level,
  count: 1,
  desc: "",
});

const rowOf = (e: GameEngine, prefix: string, need: string, from = 0) =>
  e.log.find((l, i) => i >= from && l.detail.startsWith(prefix) && l.detail.includes(need))!;

describe("对局日志现金对账(#617)", () => {
  it("一段对局:得宝/直付 fair+premium/清算成交/破产成交/清算失败扫账,逐玩家 Σamount == 现金净变动", () => {
    const e = openLedger();
    const [wei, shu, wu] = e.players;
    expect(wei.guohao).toBe("魏"); // 座位序锚点,防后续断言张冠李戴
    const mark = e.log.length;
    const cash0 = e.players.map((p) => p.cash);

    // S1(魏回):抽得 1 级珍宝并结束回合，得宝只入资产账。
    setTreasureDeck(e, [tr("probe-t", 1)]);
    e.drawTreasureAt(wei, "探宝测试");
    e.endTurn();
    passOpeningChoices(e);
    expect(wei.treasures.map((t) => t.id)).toEqual(["probe-t"]);
    const gain = rowOf(e, "treasureGain", "probe-t");
    expect(gain.amount).toBeUndefined(); // 得宝=资产入册,估价不入现金账
    expect(gain.detail.endsWith(`value=${TREASURE_PRICE[1]}`)).toBe(true); // 指导价降为 detail 估价

    // S2 蜀在魏都公道买卖 t1，直付 100 两。
    giveTreasure(e, 0, [tr("t1", 1)]);
    landActiveAt(e, wei.capitalIndex);
    e.resolveTreasureOwner({ type: "fair", treasureId: "t1" });
    passOpeningChoices(e); // → 吴
    expect(rowOf(e, "treasureFair", "treasure=t1").amount).toBe(100); // 卖家实收 +
    expect(rowOf(e, "treasureFair", "treasure=t1").player).toBe("魏");
    expect(rowOf(e, `treasureBuy buyer=${shu.id}`, "treasure=t1").amount).toBe(-100); // 买家实付 -
    expect(rowOf(e, "escrowDeliver", "treasure=t1").amount).toBeUndefined(); // 资产交割不挂 amount

    // S3 吴在一级名城街亭以指导价的三倍购入蜀的 t2，直接支付 300 两。
    grantProperty(e, 1, "prop-jieting", 1);
    giveTreasure(e, 1, [tr("t2", 1)]);
    landActiveAt(e, e.tileIndexOfProperty("prop-jieting"));
    e.resolveTreasureOwner({ type: "premium", treasureId: "t2" });
    passOpeningChoices(e); // → 魏
    expect(rowOf(e, "treasurePremium", "treasure=t2").amount).toBe(300);
    expect(rowOf(e, "treasurePremium", "treasure=t2").player).toBe("蜀");
    expect(rowOf(e, `treasureBuy buyer=${wu.id}`, "treasure=t2").amount).toBe(-300);

    // S4(魏回):魏公道买卖购蜀 t5(Lv5,价 600 超过手头现金)→ 变卖旧藏(200)自救清偿——清算成交
    giveTreasure(e, 0, [tr("spare-t", 2)]);
    giveTreasure(e, 1, [...shu.treasures, tr("t5", 5)]);
    landActiveAt(e, shu.capitalIndex);
    e.resolveTreasureOwner({ type: "fair", treasureId: "t5" });
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    const awaiting = rowOf(e, "awaitingBankruptcy", `player=${wei.id}`);
    expect(awaiting.amount).toBeUndefined(); // 挂起行非现金收付
    e.confirmBankruptcySettle([{ kind: "treasure", id: "spare-t" }]);
    expect(rowOf(e, "bkSellTreasure", "treasure=spare-t").amount).toBe(200);
    passOpeningChoices(e); // → 蜀
    expect(rowOf(e, "bkConfirm", `player=${wei.id}`).amount).toBe(-600); // 清偿=买家现金支出
    const s4Seller = rowOf(e, "treasureFair", "treasure=t5"); // 清算路径补卖家收款行
    expect(s4Seller.amount).toBe(600);
    expect(s4Seller.player).toBe("蜀");
    expect(s4Seller.detail).toContain("bankrupt=false");
    expect(rowOf(e, "escrowDeliver", "treasure=t5").amount).toBeUndefined();

    // S5(蜀回):蜀向魏公道买卖买回 t5(Lv5,价 600)——直付 fair(魏作为卖家清空手中珍宝)
    const mark5 = e.log.length;
    landActiveAt(e, wei.capitalIndex);
    e.resolveTreasureOwner({ type: "fair", treasureId: "t5" });
    passOpeningChoices(e); // → 吴
    expect(rowOf(e, "treasureFair", "treasure=t5", mark5).amount).toBe(600);
    expect(rowOf(e, `treasureBuy buyer=${shu.id}`, "treasure=t5", mark5).amount).toBe(-600);

    // S6(吴回):不交易，结束当轮
    landActiveAt(e, shu.capitalIndex);
    e.resolveTreasureOwner({ type: "skip" });
    passOpeningChoices(e); // → 魏
    expect(rowOf(e, "treasureSkip", `owner=${shu.id}`).amount).toBeUndefined();

    // S7(魏回):魏无可变卖资产，公道买卖购蜀 t7(Lv7,价 1200)后认破产。
    // 余现金全部扫给卖家，托管 t7 回到牌堆。
    giveTreasure(e, 1, [...shu.treasures, tr("t7", 7)]);
    landActiveAt(e, shu.capitalIndex);
    e.resolveTreasureOwner({ type: "fair", treasureId: "t7" });
    const s7Cash = wei.cash;
    expect(s7Cash).toBeGreaterThan(0);
    expect(s7Cash).toBeLessThan(1200);
    e.declareBankruptcy();
    expect(wei.isBankrupt).toBe(true);
    const s7Seller = rowOf(e, "treasureFair", "treasure=t7");
    expect(s7Seller.amount).toBe(s7Cash);
    expect(s7Seller.player).toBe("蜀");
    expect(s7Seller.detail).toContain("price=1200");
    expect(s7Seller.detail).toContain("bankrupt=true");
    const s7Buyer = rowOf(e, "bkBankrupt", `player=${wei.id}`);
    expect(s7Buyer.amount).toBe(-s7Cash);
    expect(rowOf(e, "escrowReturnToDeck", "treasure=t7").amount).toBeUndefined();
    expect(wei.cash).toBe(0);

    // S8(吴回):持 t2 的吴因购买另一件珍宝认破产，余现金整扫给蜀。
    landActiveAt(e, wu.capitalIndex); // 蜀到吴都，吴选择不交易
    e.resolveTreasureOwner({ type: "skip" });
    passOpeningChoices(e); // → 吴
    const mark8 = e.log.length;
    giveTreasure(e, 1, [...shu.treasures, tr("t7-second", 7)]);
    landActiveAt(e, shu.capitalIndex);
    e.resolveTreasureOwner({ type: "fair", treasureId: "t7-second" });
    expect(e.turnPhase).toBe("AwaitingBankruptcySettle");
    const s8Cash = wu.cash;
    expect(s8Cash).toBeGreaterThan(0);
    expect(s8Cash).toBeLessThan(1200);
    e.declareBankruptcy(); // 明确认破产,扫账=当时全部现金给蜀
    expect(wu.isBankrupt).toBe(true);
    expect(wu.cash).toBe(0);
    expect(rowOf(e, "bkBankrupt", `player=${wu.id}`, mark8).amount).toBe(-s8Cash);
    const s8Seller = rowOf(e, "treasureFair", "treasure=t7-second", mark8);
    expect(s8Seller.amount).toBe(s8Cash);
    expect(s8Seller.player).toBe("蜀");
    expect(s8Seller.detail).toContain("price=1200"); // detail 记录谈定价
    expect(s8Seller.detail).toContain("bankrupt=true");
    expect(rowOf(e, "escrowReturnToDeck", "treasure=t7-second", mark8).amount).toBeUndefined();

    // 总不变量:逐玩家 Σamount == 引擎观测现金净变动(含轮末收益)
    const cashEnd = e.players.map((p) => p.cash);
    for (let i = 0; i < e.players.length; i++) {
      const sum = e.log
        .slice(mark)
        .reduce(
          (s, l) => (l.player === e.players[i].guohao && l.amount !== undefined ? s + l.amount : s),
          0,
        );
      expect(sum).toBe(cashEnd[i] - cash0[i]);
    }

    // 非现金事件 amount 必须缺省(iff 的另一半:无现金变动不得挂 amount)
    const cashless = e.log
      .slice(mark)
      .filter((l) =>
        /^(treasureGain|treasureMiss|escrowDeliver|escrowReturn|treasureSkip)/.test(l.detail),
      );
    expect(cashless.length).toBeGreaterThan(0);
    expect(
      cashless.filter((l) => l.amount !== undefined).map((l) => `${l.category}:${l.detail}`),
    ).toEqual([]);

    // 全窗无零额 amount 行(0/-0 均不允许——零实收不挂,独立用例另作构造锁定)
    expect(
      e.log
        .slice(mark)
        .filter((l) => l.amount === 0)
        .map((l) => `${l.category}:${l.detail}`),
    ).toEqual([]);
  });

  it("实收=0 不挂:零现金买家认破产归堆,不记虚构的现金收付", () => {
    const e = openLedger();
    const buyer = e.activePlayer;
    const sellerSeat = (e.activeIndex + 1) % e.players.length;
    setCash(e, e.activeIndex, 0);
    giveTreasure(e, sellerSeat, [tr("t7", 7)]);
    landActiveAt(e, e.players[sellerSeat].capitalIndex);
    const mark = e.log.length;
    e.resolveTreasureOwner({ type: "fair", treasureId: "t7" });
    e.declareBankruptcy();
    expect(buyer.isBankrupt).toBe(true);
    expect(buyer.cash).toBe(0);
    expect(rowOf(e, "bkBankrupt", `player=${buyer.id}`).amount).toBeUndefined();
    expect(e.log.slice(mark).filter((line) => line.amount !== undefined)).toEqual([]);
    expect(rowOf(e, "escrowReturnToDeck", "treasure=t7").amount).toBeUndefined();
  });
});
