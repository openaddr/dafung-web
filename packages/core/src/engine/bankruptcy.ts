// 破产清算与交割托管域:现金不足统一挂债进入确认;仅珍宝与非都城城池可卖。
// 清偿与认破产是不同公共命令;认破产复用 economy 的资产处置,持技随玩家离场。
// 域逻辑为自由函数,GameEngine 保留同名薄委托;所有模式经同一公共命令消费。
import type { GameEngine } from "./authority";
import { clearCityShield } from "./defense";
import { seizeBankruptAssets, sellValueOf } from "./economy";
import { guidePriceOf } from "./treasures";
import { TREASURE_TRADE_LABELS } from "./treasure-trade";
import { formatMoney } from "./money";
import { emitGameEvent } from "./game-events";
import { drawJinnangWithEvent } from "./jinnang-draw";
import { recordMatchCash } from "./match-statistics";
import { treasureRecordOf } from "./player-record";
import { fairTradeDrawCount } from "./trend-trade";
import { clearBankruptTarget } from "./trend-pursuit";
import type { Player } from "./model";

type Escrow = NonNullable<GameEngine["escrowTreasure"]>;

function takeEscrow(g: GameEngine) {
  const escrow = g.escrowTreasure;
  if (escrow === null) return null;
  g.escrowTreasure = null;
  return { escrow, buyer: g.players[escrow.buyerIdx], seller: g.players[escrow.sellerIdx] };
}

/** 直付和清算均按城主当笔选择的方式记账。 */
export function logTreasureProceeds(
  g: GameEngine,
  { treasure, price, mode, buyerIdx, sellerIdx }: Escrow,
  payment: { kind: "direct" } | { kind: "settled" } | { kind: "bankrupt"; received: number },
): void {
  const seller = g.players[sellerIdx];
  const buyer = g.players[buyerIdx];
  const verb = TREASURE_TRADE_LABELS[mode];
  const entry = `${mode === "fair" ? "treasureFair" : "treasurePremium"} owner=${seller.id} visitor=${buyer.id} treasure=${treasure.id} level=${treasure.level} price=${price}`;
  if (payment.kind === "bankrupt") {
    g.logEvent(
      "trade",
      seller.guohao,
      `${seller.guohao} 从 ${buyer.guohao} 的破产清算中实收 ${formatMoney(payment.received)}，「${treasure.name}」交易未成交`,
      `${entry} bankrupt=true status=notSettled received=${payment.received}`,
      payment.received,
    );
    return;
  }
  g.logEvent(
    "trade",
    seller.guohao,
    payment.kind === "direct"
      ? `${seller.guohao} ${verb}「${treasure.name}」给 ${buyer.guohao},售价 ${formatMoney(price)}`
      : `${seller.guohao} ${verb}「${treasure.name}」，实收 ${buyer.guohao} 支付的 ${formatMoney(price)}`,
    `${entry} bankrupt=false`,
    price > 0 ? price : undefined,
  );
}

/** 交割托管:买家付清价款 → 珍宝交货给买家。买家得宝(TreasureGained)/卖家售出(TreasureSold)/
 *  交易成局(TradeSettled)三个时机在此派发——无论直接付清还是清算变卖自救后付清,走到这里 =
 *  交割完成(此时卖家两路都已被付款);买家破产走退宝路径,不触发。
 *  卖家收款 CashGained 不在此派(#455 A3+A5 收款派发下沉):挂在 payOrLiquidate 直付收款点
 *  与 confirm 清偿收款点(creditor 视角),此处派会与通道派发双计。 */
export function deliverEscrow(g: GameEngine, fromReserve: boolean): void {
  const trade = takeEscrow(g);
  if (trade === null) return;
  const { escrow: e, buyer, seller } = trade;
  buyer.treasures.push(e.treasure);
  g.logEvent(
    "trade",
    buyer.guohao,
    `交割:「${e.treasure.name}」由 ${seller.guohao} 付予 ${buyer.guohao}(价款 ${formatMoney(e.price)} 已结)`,
    `escrowDeliver buyer=${buyer.id} seller=${seller.id} treasure=${e.treasure.id} price=${e.price}`,
  );
  g.dispatchMoment("TreasureGained", { subject: e.buyerIdx, treasureId: e.treasure.id }); // 时机·TreasureGained:escrow 交割买家得宝
  g.dispatchMoment("TreasureSold", {
    subject: e.sellerIdx,
    treasureId: e.treasure.id,
    amount: e.price,
  }); // 时机·TreasureSold:交涉成交(卖家视角)
  g.dispatchMoment("TradeSettled", {
    subject: e.sellerIdx,
    buyerSeat: e.buyerIdx,
    sellerSeat: e.sellerIdx,
    amount: e.price,
  }); // 时机·TradeSettled:买家付清、交割完成(主体=城主/卖家)
  emitGameEvent(g, e.sellerIdx, {
    kind: "treasureTraded",
    mode: e.mode,
    buyerSeat: e.buyerIdx,
    sellerSeat: e.sellerIdx,
    treasureId: e.treasure.id,
    price: e.price,
    sellerCashAfter: seller.cash,
    fromReserve,
  }); // 事件流(#375):珍宝交割(交易的最终事实;买卖双方银两动账已含 price)
  const count = e.mode === "fair" ? fairTradeDrawCount(g.trend) : 0;
  if (count > 0) drawJinnangWithEvent(g, e.sellerIdx, count, "trend-trade");
}

/** 买家破产时，原托管珍宝回到牌堆。 */
function returnEscrowToDeck(g: GameEngine): void {
  const trade = takeEscrow(g);
  if (trade === null) return;
  const { escrow: e, buyer, seller } = trade;
  g.treasureDeck.push(e.treasure);
  emitGameEvent(g, e.sellerIdx, {
    kind: "treasureReturnedToDeck",
    mode: e.mode,
    treasure: treasureRecordOf(e.treasure),
  });
  g.logEvent(
    "trade",
    seller.guohao,
    `托管珍宝「${e.treasure.name}」回归牌堆，交易未成交`,
    `escrowReturnToDeck seller=${seller.id} buyer=${buyer.id} treasure=${e.treasure.id} status=notSettled`,
  );
}

/** 付款或触发清算:现金够即扣款("ok"),不足统一进入 AwaitingBankruptcySettle("liquidating")。
 *  玩家间收款统一通道(#455 A3+A5):直付到账点对债主派 CashGained(收款方视角,amount=实收);
 *  creditor=null(归银行)无玩家收款,不派发。 */
export function payOrLiquidate(
  g: GameEngine,
  mover: Player,
  creditor: Player | null,
  amount: number,
): "ok" | "liquidating" {
  if (mover.cash >= amount) {
    mover.cash -= amount;
    if (creditor) {
      creditor.cash += amount;
      g.dispatchMoment("CashGained", {
        subject: g.players.indexOf(creditor),
        amount,
      }); // 时机·CashGained:被动得银(直付收款,债主)
    }
    return "ok";
  }
  g.pendingDebt = { amount, creditor };
  g.turnPhase = "AwaitingBankruptcySettle";
  g.logEvent(
    "system",
    mover.guohao,
    `${mover.guohao} 现金不足,进入清算(欠 ${formatMoney(amount - mover.cash)})`,
    `awaitingBankruptcy player=${mover.id} debt=${amount} cash=${mover.cash}`,
  );
  return "liquidating";
}

/** 确认破产时逐城记录归属变更，供水合副本和沙盘同步。债主一次收取余银和珍宝，
 *  有债主时统一派发 AssetsSeized。 */
function seizeBankruptAssetsTraced(g: GameEngine, player: Player, creditor: Player | null) {
  const sweptCash = player.cash;
  const fromSeat = g.players.indexOf(player);
  for (const holding of player.properties)
    clearCityShield(g, fromSeat, holding, "ownershipChanged");
  const seized = seizeBankruptAssets(player, creditor);
  const { properties, treasures } = seized;
  const creditorAssets =
    creditor === null
      ? null
      : {
          seat: g.players.indexOf(creditor),
          cashAfter: creditor.cash,
          treasures: treasures.map(treasureRecordOf),
        };
  const creditorSeat = creditorAssets === null ? null : creditorAssets.seat;
  recordMatchCash(g, fromSeat, -sweptCash);
  if (creditorSeat !== null) recordMatchCash(g, creditorSeat, sweptCash);
  for (const { propertyId } of properties) {
    emitGameEvent(g, fromSeat, {
      kind: "assetTransferred",
      propertyId,
      toSeat: null,
      holding: null,
    });
  }
  emitGameEvent(g, fromSeat, {
    kind: "bankruptcySwept",
    creditor: creditorAssets,
  });
  if (creditorSeat !== null) {
    g.dispatchMoment("AssetsSeized", {
      subject: creditorSeat,
      creditorSeat,
      treasureCount: treasures.length,
    });
  }
  return seized;
}

/** 破产善后清除持技，都城身份结束，锦囊手牌放入弃牌堆。
 *  PlayerBankrupt 携带债主座位，无债主时为 null。 */
function finalizeBankruptcy(
  g: GameEngine,
  p: Player,
  creditor: Player | null,
  sweptCash: number,
  treasureCount: number,
): void {
  p.heldSkills = [];
  p.skipNextDraw = false;
  const discardedCardIds = p.jinnangHand.splice(0);
  g.jinnangDiscard.push(...discardedCardIds);
  // 原都城回到无主，出局时一并结束都城身份。
  p.capitalIndex = -1;
  const seat = g.players.indexOf(p);
  g.dispatchMoment("PlayerBankrupt", {
    subject: seat,
    creditorSeat: creditor ? g.players.indexOf(creditor) : null,
    amount: sweptCash,
    treasureCount,
    discardedCardIds,
  }); // 时机·PlayerBankrupt：破产出局善后完成
  clearBankruptTarget(g, seat);
}

/** 有序逐件明细:每项按实际城池或珍宝实例编号变卖。 */
export type BankruptcyAsset = { kind: "treasure" | "property"; id: string };

export interface BankruptcySaleOption extends BankruptcyAsset {
  name: string;
  level: number;
  price: number;
}

export function sameBankruptcyAsset(a: BankruptcyAsset, b: BankruptcyAsset): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** 按持有顺序列出欠款席可变卖的珍宝实例和非都城。交割托管物已移出库存。 */
export function bankruptcySaleOptions(g: GameEngine): BankruptcySaleOption[] {
  const player = g.activePlayer;
  const assets: BankruptcySaleOption[] = player.treasures.map(({ id, name, level }) => ({
    kind: "treasure",
    id,
    name,
    level,
    price: guidePriceOf(level),
  }));
  const capitalId = g.board.at(player.capitalIndex).propertyId;
  for (const { propertyId, level } of player.properties) {
    if (propertyId === capitalId) continue;
    const definition = g.catalog.get(propertyId);
    if (definition === null) throw new Error(`清算:目录无城池 ${propertyId}`);
    assets.push({
      kind: "property",
      id: propertyId,
      name: g.tileName(definition),
      level,
      price: sellValueOf(definition),
    });
  }
  return assets;
}

function liquidateTreasure(g: GameEngine, { id, name, price: gain }: BankruptcySaleOption): void {
  const p = g.activePlayer;
  const idx = p.treasures.findIndex((t) => t.id === id);
  p.treasures.splice(idx, 1);
  p.cash += gain;
  g.logEvent(
    "system",
    p.guohao,
    `${p.guohao} 变卖「${name}」得 ${formatMoney(gain)}`,
    `bkSellTreasure player=${p.id} treasure=${id} +${gain}`,
    gain,
  );
  g.dispatchMoment("TreasureSold", {
    subject: g.activeIndex,
    treasureId: id,
    amount: gain,
  }); // 时机·TreasureSold:破产变卖珍宝(两挂点之一,另一处在交割)
  emitGameEvent(g, g.activeIndex, {
    kind: "assetLiquidated",
    asset: { kind: "treasure", id },
    amount: gain,
  }); // 事件流(#375):破产变卖(两类变卖之一)
  g.dispatchMoment("BankruptcySettle", { subject: g.activeIndex, amount: gain }); // 时机·BankruptcySettle:批次中一件珍宝变卖成功
}

function liquidateProperty(g: GameEngine, { id, name, price: gain }: BankruptcySaleOption): void {
  const p = g.activePlayer;
  const idx = p.properties.findIndex((h) => h.propertyId === id);
  const h = p.properties.splice(idx, 1)[0];
  clearCityShield(g, g.activeIndex, h, "ownershipChanged");
  p.cash += gain;
  g.logEvent(
    "system",
    p.guohao,
    `${p.guohao} 变卖城池「${name}」得 ${formatMoney(gain)}`,
    `bkSellProp player=${p.id} prop=${id} +${gain}`,
    gain,
  );
  g.dispatchMoment("BankruptcySettle", { subject: g.activeIndex, amount: gain }); // 时机·BankruptcySettle:批次中一座城池变卖成功
  emitGameEvent(g, g.activeIndex, {
    kind: "assetLiquidated",
    asset: { kind: "property", id },
    amount: gain,
  }); // 事件流(#375):破产变卖(两类变卖之一)
}

/** 提交时按当前库存重新核价，整批核验通过后才按提交顺序变现并一次清偿。 */
export function confirmBankruptcySettle(g: GameEngine, assets: BankruptcyAsset[]): string | void {
  const phaseError = g.phaseRejection("AwaitingBankruptcySettle", "ConfirmBankruptcySettle");
  if (phaseError !== undefined) return phaseError;
  const p = g.activePlayer;
  const debt = g.pendingDebt!;
  const creditor = debt.creditor;
  const available = bankruptcySaleOptions(g);
  const sale: BankruptcySaleOption[] = [];
  let proceeds = p.cash;
  for (const asset of assets) {
    if (proceeds >= debt.amount) {
      return g.rejectCommand("settlementAlreadyCovered", "清偿:已凑足债务,不可再卖");
    }
    const index = available.findIndex((option) => sameBankruptcyAsset(option, asset));
    if (index < 0) {
      if (asset.kind === "treasure") {
        return g.rejectCommand(
          "settlementTreasureUnavailable",
          `清偿:珍宝 ${asset.id} 数量不足或不在手中`,
        );
      }
      if (asset.kind !== "property") {
        return g.rejectCommand("settlementInvalidAsset", "清偿:仅可变卖珍宝与非都城城池");
      }
      if (asset.id === g.board.at(p.capitalIndex).propertyId) {
        return g.rejectCommand("capitalSaleForbidden", "清偿:都城不可变卖");
      }
      return g.rejectCommand("settlementCityUnavailable", `清偿:城 ${asset.id} 不在手中或重复选择`);
    }
    const [option] = available.splice(index, 1);
    sale.push(option);
    proceeds += option.price;
  }
  if (proceeds < debt.amount) {
    return g.rejectCommand("settlementInsufficient", "清偿:所选资产不足,请调整预选或明确认破产");
  }
  for (const option of sale) {
    if (option.kind === "treasure") liquidateTreasure(g, option);
    else liquidateProperty(g, option);
  }
  g.pendingDebt = null;
  g.treasureVisitor = null;
  p.cash -= debt.amount;
  const escrow = g.escrowTreasure; // 非空 ⟺ 本笔债即珍宝价款(玩家间债唯一入口=resolveTreasureOwner 挂起)
  if (escrow === null) recordMatchCash(g, g.activeIndex, -debt.amount);
  if (creditor) {
    creditor.cash += debt.amount;
    g.dispatchMoment("CashGained", {
      subject: g.players.indexOf(creditor),
      amount: debt.amount,
    }); // 时机·CashGained:被动得银(清偿收款,债主;#455 A3+A5 收款派发下沉,deliverEscrow 不再补派)
  }
  deliverEscrow(g, true); // 清算自救成功:托管珍宝交货给买家
  // 时机·CashLost:被动失银(清算后清偿,#452 口径归一)——与现金直付同口径,按实付
  // 现金额派发(渔翁得利等 CashLost 监听方三路径行为一致);破产分支为资产转移(非
  // 现金支出),不派发。
  g.dispatchMoment("CashLost", { subject: g.activeIndex, amount: debt.amount });
  // #617:清偿即买家现金支出,bkConfirm 挂 amount 作对账锚点(通用债同口径)
  g.logEvent(
    "system",
    p.guohao,
    `${p.guohao} 向 ${creditor ? creditor.guohao : "银行"} 清偿 ${formatMoney(debt.amount)}`,
    `bkConfirm player=${p.id} paid=${debt.amount} creditor=${creditor ? creditor.id : "bank"}`,
    -debt.amount,
  );
  if (escrow) logTreasureProceeds(g, escrow, { kind: "settled" });

  emitGameEvent(g, g.activeIndex, {
    kind: "bankruptcySettled",
    amountPaid: debt.amount,
    cashAfter: p.cash,
    creditor: creditor ? { seat: g.players.indexOf(creditor), cashAfter: creditor.cash } : null,
  });
  g.turnPhase = "Land";
  g.endTurn();
}

/** 明确认破产时扫账、清除持技，并将托管珍宝放回牌堆。 */
export function declareBankruptcy(g: GameEngine): string | void {
  const phaseError = g.phaseRejection("AwaitingBankruptcySettle", "DeclareBankruptcy");
  if (phaseError !== undefined) return phaseError;
  const p = g.activePlayer;
  const debt = g.pendingDebt!;
  const creditor = debt.creditor;
  g.pendingDebt = null;
  g.treasureVisitor = null;
  // #617:破产扫账——把买家余现金整扫给债主(无债主则现金销毁)。
  // 买家和卖家各记一笔非零现金变动。
  const swept = p.cash;
  const escrow = g.escrowTreasure; // 先于退宝捕获(有债主必在托管:玩家间债唯一入口=resolveTreasureOwner 挂起)
  const { properties, treasures } = seizeBankruptAssetsTraced(g, p, creditor);
  finalizeBankruptcy(g, p, creditor, swept, treasures.length);
  returnEscrowToDeck(g);
  const cityIds = properties.map(({ propertyId }) => propertyId);
  const treasureIds = treasures.map(({ id }) => id);
  const disposition: string[] = [];
  if (cityIds.length > 0) {
    const cities = cityIds.map((id) => `「${g.board.at(g.tileIndexOfProperty(id)).name}」`);
    disposition.push(`城池${cities.join("、")}回到无主`);
  }
  const cash = `余银 ${formatMoney(swept)}`;
  const names = treasures.map(({ name }) => `「${name}」`);
  if (creditor) {
    const assets = names.length > 0 ? `${cash}及珍宝${names.join("、")}` : cash;
    disposition.push(`${assets}移交给 ${creditor.guohao}`);
  } else {
    disposition.push(`${cash}归银行`);
    if (names.length > 0) disposition.push(`珍宝${names.join("、")}销毁`);
  }
  g.logEvent(
    "system",
    p.guohao,
    `${p.guohao} 认破产出局，${disposition.join("，")}`,
    `bkBankrupt player=${p.id} debt=${debt.amount} swept=${swept} creditor=${creditor ? creditor.id : "bank"} cities=${JSON.stringify(cityIds)} treasures=${JSON.stringify(treasureIds)}`,
    swept > 0 ? -swept : undefined,
  );
  if (escrow && swept > 0) logTreasureProceeds(g, escrow, { kind: "bankrupt", received: swept });
  g.turnPhase = "Land";
  g.endTurn();
}
