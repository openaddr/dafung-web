// 珍宝+城主交涉域(#322,ADR-0019 委托式拆分):抽宝拼点(drawTreasureAt,珍宝城落格
// 固定事件位本体,#825)与城主交涉(resolveTreasureOwner)。域逻辑=自由函数,首参接
// GameEngine 直接读写引擎状态;与数据表 treasures.ts 分层(流程≠数据)。escrow 托管两步
// (deliverEscrow/returnEscrowToSeller)在 bankruptcy.ts(#321),本域经 g. 壳上薄委托
// 往返消费,不在本模块重复实现。
import type { GameEngine } from "./authority";
import { guidePriceOf, premiumPriceOf } from "./treasures";
import { findHolding } from "./player";
import { formatMoney } from "./money";
import { canUpgrade } from "./economy";
import { resetToFull } from "./defense";
import { emitGameEvent } from "./game-events";
import { heroDieFaces } from "./skills";
import type { Player } from "./model";
import { seatTreasureOf } from "../protocol/seat-record";

/** 抽珍宝并拼点判定(珍宝城落格固定事件位,#825 自 ADR-0024 链尾挂件迁来:探宝先于
 *  交易链,链中清算/破产不再抑制探宝——本函数结算完即返,回合收口与交易链续跑归调用方
 *  (movement-flow `resolveCityEvent` 经壳上 g.drawTreasureAt 薄委托消费,解毕续跑交易链)。
 *  牌堆空时宣告「已被搜刮一空」，交易链照常。 */
export function drawTreasureAt(g: GameEngine, mover: Player, sourceName: string): void {
  const seat = g.players.indexOf(mover);
  const tileIndex = mover.position;
  if (g.treasureDeck.length === 0) {
    emitGameEvent(g, seat, { kind: "treasureExplored", tileIndex, outcome: { kind: "empty" } });
    g.logEvent(
      "system",
      mover.guohao,
      `${mover.guohao} 至「${sourceName}」,珍宝已被搜刮一空`,
      `treasureEmpty player=${mover.id}`,
    );
    return;
  }
  // 随机抽 1 件
  const drawIdx = Math.floor(g.dice.nextFloat() * g.treasureDeck.length);
  const treasure = g.treasureDeck.splice(drawIdx, 1)[0];
  const guidePrice = guidePriceOf(treasure.level);
  // 拼点:掷双骰(面数随探索者,#1390——持英姿者各 7 面,heroDieFaces 查询口单源),
  // roll ≥ 等级 即得宝
  const faces = heroDieFaces(g, seat);
  const d1 = 1 + Math.floor(g.dice.nextFloat() * faces);
  const d2 = 1 + Math.floor(g.dice.nextFloat() * faces);
  const roll = d1 + d2;
  const gained = roll >= treasure.level;
  if (gained) {
    // 成功:获得珍宝(宣告走 treasureGained 事件:fx 面=金「得」印+treasure 音;得宝是
    // 资产入册非现金收付,#617——不推金额浮字,指导价只入机读战报)
    mover.treasures.push(treasure);
    // #617:得宝是资产入册非现金收付,不挂 amount;指导价降为机读估价(detail value=)
    g.logEvent(
      "system",
      mover.guohao,
      `${mover.guohao} 在「${sourceName}」探得「${treasure.name}」(Lv.${treasure.level}),拼点 ${d1}+${d2}=${roll} ≥ ${treasure.level},喜得珍宝!`,
      `treasureGain player=${mover.id} treasure=${treasure.id} level=${treasure.level} roll=${roll} d1=${d1} d2=${d2} value=${guidePrice}`,
    );
    g.dispatchMoment("TreasureGained", {
      subject: seat,
      treasureId: treasure.id,
    }); // 时机·TreasureGained:拼点得宝(两挂点之一,另一处在 escrow 交割)
  } else {
    // 失败:珍宝放回牌堆底
    g.treasureDeck.push(treasure);
    g.logEvent(
      "system",
      mover.guohao,
      `${mover.guohao} 在「${sourceName}」探得「${treasure.name}」(Lv.${treasure.level}),拼点 ${d1}+${d2}=${roll} < ${treasure.level},失之交臂`,
      `treasureMiss player=${mover.id} treasure=${treasure.id} level=${treasure.level} roll=${roll} d1=${d1} d2=${d2}`,
    );
  }
  emitGameEvent(g, seat, {
    kind: "treasureExplored",
    tileIndex,
    outcome: {
      kind: gained ? "gained" : "missed",
      treasure: seatTreasureOf(treasure),
      dice: [d1, d2],
    },
  });
}

/** 城主抉择:公道买卖(指导价,玩家间付银)/ 坐地起价(加价出售,玩家间付银)/ 跳过。
 *  公道买卖且成交 → 城池 +1 级(他人到达城池本身不升级,升级只挂在公道买卖上)。
 *  两种交易都是 visitor → owner 玩家间付银(无银行注入);成交后珍宝先进交割托管区(escrowTreasure),
 *  买家付清价款才交货——托管中的珍宝不可被买家变卖抵债(防"得宝后变卖抵债"白嫖套利),买家破产则退回卖家。 */
export function resolveTreasureOwner(
  g: GameEngine,
  action:
    | { type: "fair"; treasureId: string }
    | { type: "premium"; treasureId: string }
    | { type: "skip" },
): void {
  if (!g.assertPhase("AwaitingTreasureOwner", "ResolveTreasureOwner")) return;
  const tv = g.treasureVisitor!;
  const owner = g.players[tv.ownerIdx];
  const mover = g.activePlayer;
  const def = tv.def;

  if (action.type === "skip") {
    g.logEvent("system", owner.guohao, `${owner.guohao} 不交易`, `treasureSkip owner=${owner.id}`);
    g.treasureVisitor = null;
    // 不交易也是交涉终端:收口结束回合(探宝已在落格固定事件位先行,#825)
    g.endTurn();
    return;
  }

  const tIdx = owner.treasures.findIndex((t) => t.id === action.treasureId);
  if (tIdx < 0) {
    g.warnCommand("tradeTreasureUnavailable", `珍宝 ${action.treasureId} 不在手中`);
    return;
  }
  const guidePrice = guidePriceOf(owner.treasures[tIdx].level);
  // 交涉只在他人有主城触发(movement-flow 落城结算),城主必持有该城;缺失 = 引擎状态 bug
  const holding = findHolding(owner, def.id)!;
  const cityLevel = holding.level;

  // 售价:fair=指导价;premium=坐地起价(per-level 加价/乘数)
  const price = action.type === "fair" ? guidePrice : premiumPriceOf(guidePrice, def, cityLevel);

  const treasure = owner.treasures.splice(tIdx, 1)[0];

  // 公道买卖且交易达成 → 城池 +1 级(满级封顶)。升级是对城主选择公道的奖励:
  // 挂在交易达成时(城主选定 fair 且珍宝已离手入托管),此后买家破产退宝也不回滚。
  if (action.type === "fair" && canUpgrade(holding)) {
    holding.level += 1;
    resetToFull(holding); // 成交升级=等级变动,防御重置满值(升级回满=奖励,#1386)
    // 城池变更留痕(ADR-0015):公道买卖成交升级(PropertyUpgraded 另一挂点),
    // 与扩军同维度(等级变更、归属不变)
    g.propertyChanges.push({
      tileIndex: g.tileIndexOfProperty(def.id),
      level: holding.level,
      ownerColorIndex: owner.colorIndex,
      levelChanged: true,
      ownerChanged: false,
    });
    g.logEvent(
      "upgrade",
      owner.guohao,
      `${owner.guohao} 公平交易,城池「${g.tileName(def)}」升 Lv.${holding.level}`,
      `fairUpgrade prop=${def.id} owner=${owner.id} visitor=${mover.id} level=${holding.level}`,
    );
    g.dispatchMoment("PropertyUpgraded", { subject: tv.ownerIdx, propertyId: def.id }); // 时机·PropertyUpgraded:公道买卖成交升级(两挂点之一,另一处在扩军)
  }

  // 先付款后交货:珍宝进交割托管区,买家付清价款(可能经破产清算变卖其他资产自救)后才交割。
  // 托管中的珍宝不在买家 treasures 里 → 不可纳入批量清偿的可变卖资产(封堵套利);
  // 买家最终破产时,托管珍宝退回卖家。
  g.escrowTreasure = {
    treasure,
    buyerIdx: g.players.indexOf(mover),
    sellerIdx: tv.ownerIdx,
    price,
  };
  const r = g.payOrLiquidate(mover, owner, price);
  if (r === "liquidating") {
    emitGameEvent(g, tv.ownerIdx, { kind: "treasureReserved", treasureId: treasure.id });
    return;
  }
  g.deliverEscrow(); // 付款到账:交货;清算中的认破产由 declareBankruptcy 退宝
  // 直付交割银两浮字由 treasureTraded 事件在 fx 面派生(买家付/卖家收)。
  if (price > 0) g.dispatchMoment("CashLost", { subject: g.players.indexOf(mover), amount: price }); // 时机·CashLost:被动失银(珍宝交涉付款,访客不可拒)
  g.lastLandOutcome = {
    kind: "TreasureTrade",
    property: def,
    owner,
    amount: price,
    causedBankruptcy: false,
  };
  // 直付双向记账(#617):卖家 +price,买家 -price;清算挂起的交割或退宝由清算域记账。
  const kindKey = action.type === "fair" ? "treasureFair" : "treasurePremium";
  const verb = action.type === "fair" ? "公道买卖" : "坐地起价";
  // 实收为 0 不挂 amount,不写 0/-0。
  g.logEvent(
    "trade",
    owner.guohao,
    `${owner.guohao} ${verb}「${treasure.name}」给 ${mover.guohao},售价 ${formatMoney(price)}`,
    `${kindKey} owner=${owner.id} visitor=${mover.id} treasure=${treasure.id} level=${treasure.level} price=${price} bankrupt=false`,
    price > 0 ? price : undefined,
  );
  g.logEvent(
    "trade",
    mover.guohao,
    `${mover.guohao} 付 ${formatMoney(price)} 购「${treasure.name}」`,
    `treasureBuy buyer=${mover.id} seller=${owner.id} treasure=${treasure.id} price=${price} bankrupt=false`,
    price > 0 ? -price : undefined,
  );
  g.treasureVisitor = null;
  // 直付成交结束回合(探宝已在落格固定事件位先行,
  // #825 迁移:链中清算/破产不再抑制探宝——它先于本交涉已结算;链尾探宝钩子已拆除)
  g.endTurn();
}
