// 行军、途经拦检、落格与都城补给。购地和城防升级通过引擎公共命令结算。
// 拦检应答通过 g.marchTraverse 从当前城续算。
import type { GameEngine } from "./authority";
import { computeChoices } from "./choices";
import { capitalSupplyAmountOf } from "./city-income";
import { formatCityUpgrade, restoreCapitalDefense } from "./defense";
import { buy, upgrade, type PropertyDef, type TransactionResult } from "./economy";
import { findHolding } from "./player";
import { jinnangCardOf, REACTION_EXPECT } from "./jinnang";
import { consumeReactionCard, openReactionWindow, type MarchDecision } from "./reaction-window";
import { cashAfterGain, formatMoney } from "./money";
import {
  emitGameEvent,
  requireMovePath,
  type LandingResolvedBody,
  type MarchArrivedBody,
} from "./game-events";
import { SIGN_FACES } from "./constants";
import { skillDieFaces } from "./skills";
import type { CommandWarningCode, Player } from "./model";
import type { TileDef } from "./board";

// 落格结果
/** 落格结果。 */
export type LandOutcomeKind = "Noop" | "PropertyAvailable" | "OwnProperty" | "TreasureTrade";

export interface LandOutcome {
  kind: LandOutcomeKind;
  property?: PropertyDef;
  owner?: Player;
  amount?: number; // 珍宝成交价
  resupply?: number; // 都城补给
}

/** 落格后可选择购入无主城或升级己城。 */
export type PendingLandKind = "PropertyAvailable" | "OwnProperty";

/** 购地和城防升级只保存决策种类和城池编号，恢复后按编号查询城池定义。 */
export interface PendingLand {
  kind: PendingLandKind;
  propertyId: string;
}

/** 权威存档、座位进度和落格事件共用的公开表现字段。 */
export interface LandOutcomeSnapshot {
  kind: LandOutcomeKind;
  propertyId: string | null;
  amount: number | null;
  resupply: number | null;
}

export function publicLandOutcomeOf(outcome: LandOutcome): LandOutcomeSnapshot {
  return {
    kind: outcome.kind,
    propertyId: outcome.property?.id ?? null,
    amount: outcome.amount ?? null,
    resupply: outcome.resupply ?? null,
  };
}

/** 结算完并挂起抉择时发布落格结果。直接结束回合时由 turnStarted 清理上一次落格。 */
function emitLandingResolved(g: GameEngine, turnPhase: LandingResolvedBody["turnPhase"]): void {
  const outcome = g.lastLandOutcome;
  if (outcome == null) throw new Error("landingResolved:决策挂起时缺少落格结果");
  emitGameEvent(g, g.activeIndex, {
    kind: "landingResolved",
    turnPhase,
    pendingLand: g.pendingLand,
    treasureVisitor:
      g.treasureVisitor == null
        ? null
        : { propertyId: g.treasureVisitor.def.id, ownerIdx: g.treasureVisitor.ownerIdx },
    outcome: {
      ...publicLandOutcomeOf(outcome),
      ownerSeat: outcome.owner == null ? null : g.players.indexOf(outcome.owner),
    },
  });
}

/** 抽签 → 移动 → 经过自己都城必停(补给+结束回合);否则落格结算。
 *  主路途经遍历(#281):每格途经棋子派发;他人城主城池可被半路杀出拦检,窗挂起时
 *  本调用返回,respondReaction 应答后续走/落格。 */
export function rollAndMove(g: GameEngine): void {
  if (!g.assertPhase("Roll", "RollAndMove")) return;
  const mover = g.activePlayer;
  g.dispatchMoment("BeforeMarch", { subject: g.activeIndex }); // 时机·BeforeMarch:掷骰前(行军加成挂点,如疾行)
  g.dispatchMoment("BeforeRoll", { subject: g.activeIndex }); // 时机·BeforeRoll:掷骰前、BeforeMarch 之后(骰子机制系技能挂点,与 BeforeMarch 的语义区分见 timing.ts)
  const roll = g.dice.roll(skillDieFaces(g, g.activeIndex)); // 面数查询口单源(#1390):持英姿者七面
  g.lastRoll = roll;
  const bonus = g.takeMarchBonus();
  const steps = roll.die + bonus;
  g.dispatchMoment("DieRolled", { subject: g.activeIndex, die: roll.die, totalSteps: steps });
  const path = g.board.computePath(mover.position, steps, mover.capitalIndex);
  const fromPos = mover.position;
  g.lastMove = path;
  // 只记已公开的起点与计划，拦检和都城必停都可能改变落点。
  g.logEvent(
    "roll",
    mover.guohao,
    `${mover.guohao} 抽签 ${SIGN_FACES[roll.die - 1]}${bonus ? `(+${bonus})` : ""}`,
    `roll player=${mover.id} die=${roll.die} steps=${steps} bonus=${bonus} from=#${fromPos}`,
  );

  marchTraverse(g, 0, []);
}

/** 路线上的己城可以从当前城开始选，原落点和必停都城以后的城池均不可选。 */
function marchTargets(g: GameEngine, owner: Player, traversed: number[], start: number): number[] {
  const targets: number[] = [];
  for (let i = start; i < traversed.length - 1; i++) {
    const tile = traversed[i];
    if (tile === g.activePlayer.capitalIndex) break;
    if (g.findOwner(g.board.at(tile).propertyId) === owner) targets.push(tile);
  }
  return targets;
}

/** 按行军进度续走。已进入的城先检查拦停，只有离开才算经过。
 *  每次开窗保存此前的决定，直至实际落格一并清除。 */
export function marchTraverse(g: GameEngine, walked: number, decisions: MarchDecision[]): void {
  const mover = g.activePlayer;
  const moverSeat = g.activeIndex;
  const path = requireMovePath(g, "marchTraverse");
  const { traversed, from } = path;
  for (let walkedCount = walked; walkedCount < traversed.length; walkedCount++) {
    if (walkedCount > 0) {
      const current = traversed[walkedCount - 1];
      const stop = decisions.find((choice) => choice.use && choice.targetTileIndex === current);
      if (stop?.use) {
        const { seat, cardId, handIndex } = stop;
        const owner = g.players[seat];
        const city = g.board.at(current);
        consumeReactionCard(g, stop);
        g.logEvent(
          "system",
          owner.guohao,
          `${owner.guohao} 打出【${cardId}】，${mover.guohao} 止步于${city.name}`,
          `reactionAmbushStop owner=${owner.id} mover=${mover.id} tile=#${city.index}`,
        );
        g.lastMove = g.board.computePath(from, walkedCount, mover.capitalIndex);
        settleMarchLanding(g, mover, current, { seat, cardId, handIndex });
        return;
      }
      settlePassedCity(g, mover, moverSeat, current);
    }
    const tIdx = traversed[walkedCount];
    // ① 途经他人棋子(座位序,确定性;主体=行军者,ctx.passedSeat=被途经者)
    for (let seat = 0; seat < g.players.length; seat++) {
      const other = g.players[seat];
      if (other === mover || other.isBankrupt || other.position !== tIdx) continue;
      g.dispatchMoment("PassedPlayer", {
        subject: moverSeat,
        passedSeat: seat,
        tileIndex: tIdx,
      });
    }
    // ② 己都城:尚有余步时必停截断(lastMove 只走到都城)
    const intermediate = walkedCount + 1 < traversed.length;
    if (tIdx === mover.capitalIndex && intermediate) {
      g.lastMove = g.board.computePath(from, walkedCount + 1, mover.capitalIndex);
      mover.position = mover.capitalIndex;
      g.dispatchMoment("AfterMarch", { subject: moverSeat }); // 时机·AfterMarch:移动完成(必停都城)、落格结算前
      g.dispatchMoment("CapitalHalt", {
        subject: moverSeat,
        tileIndex: mover.capitalIndex,
      }); // 时机·CapitalHalt:必停都城(AfterMarch 后、落格结算处)
      restoreBreachedCapitalOnArrival(g, mover);
      finishCapitalArrival(g, mover, "halt");
      return;
    }
    // ③ 半路杀出只拦检将要经过的他人城池。
    if (intermediate) {
      const owner = g.findOwner(g.board.at(tIdx).propertyId);
      if (owner != null && owner !== mover && !owner.isBankrupt) {
        const ownerSeat = g.players.indexOf(owner);
        if (decisions.some((decision) => decision.seat === ownerSeat)) continue;
        const ambushId = owner.jinnangHand.find(
          (id) => jinnangCardOf(id).effect.kind === REACTION_EXPECT.march,
        );
        if (ambushId != null) {
          if (g.lastRoll === null) throw new Error("拦检缺少行军骰点");
          openReactionWindow(
            g,
            {
              kind: "march",
              cardId: ambushId,
              userSeat: moverSeat,
              ownerSeat,
              tileIndex: tIdx,
              die: g.lastRoll.die,
              totalSteps: traversed.length,
              path: g.board.computePath(from, walkedCount + 1, mover.capitalIndex),
            },
            {
              kind: "march",
              stepsToTile: walkedCount + 1,
              marchTargets: marchTargets(g, owner, traversed, walkedCount),
              decisions,
            },
          );
          return; // 人类等应答，电脑代答已在同一次调用里续走。
        }
      }
    }
  }
  settleMarchLanding(g, mover, path.landIndex);
}

function settlePassedCity(
  g: GameEngine,
  mover: Player,
  moverSeat: number,
  tileIndex: number,
): void {
  const { propertyId } = g.board.at(tileIndex);
  const owner = g.findOwner(propertyId);
  if (owner == null || owner.isBankrupt || owner === mover) return;
  g.dispatchMoment("MarchPassedCity", {
    subject: moverSeat,
    ownerSeat: g.players.indexOf(owner),
    tileIndex,
  });
}

function restoreBreachedCapitalOnArrival(g: GameEngine, mover: Player): void {
  if (mover.position !== mover.capitalIndex) return;
  const tile = g.board.at(mover.capitalIndex);
  const holding = findHolding(mover, tile.propertyId)!;
  if (
    holding.defense > 0 ||
    requireMovePath(g, "restoreBreachedCapitalOnArrival").traversed.length === 0
  )
    return;
  const restored = restoreCapitalDefense(g, g.players.indexOf(mover), holding);
  g.logEvent(
    "system",
    mover.guohao,
    `${mover.guohao} 回到都城「${tile.name}」，恢复 ${restored} 点防御值，清空伤害排行榜`,
    `capitalDefenseRestored player=${mover.id} prop=${tile.propertyId} defense=${holding.defense}`,
  );
}

/** 到达己都城：补给后结束回合。 */
function finishCapitalArrival(g: GameEngine, mover: Player, cause: "land" | "halt"): void {
  g.turnPhase = "Land";
  const supply = applyResupply(g, mover, cause);
  g.lastLandOutcome = { kind: "OwnProperty", resupply: supply };
  g.endTurn();
}

/** 掷骰落点和拦停止步共用落格收尾：落位、都城回防和城池结算。 */
function settleMarchLanding(
  g: GameEngine,
  mover: Player,
  landIndex: number,
  interceptedBy?: MarchArrivedBody["interceptedBy"],
): void {
  mover.position = landIndex;
  emitGameEvent(g, g.players.indexOf(mover), {
    kind: "marchArrived",
    tileIndex: landIndex,
    path: requireMovePath(g, "marchArrived"), // #385:路径随事件走(合并批多段行军各播各段)
    ...(interceptedBy !== undefined && { interceptedBy }),
  }); // 事件流(#375):行军落格
  restoreBreachedCapitalOnArrival(g, mover);
  g.dispatchMoment("AfterMarch", { subject: g.players.indexOf(mover) }); // 时机·AfterMarch:移动完成(落位)、落格结算(resolveLanding)前
  g.turnPhase = "Land";
  resolveLanding(g);
}

/** 待决策落格的地产定义:价格/等级口径的单一出处(catalog 按 pendingLand.propertyId 现查;
 *  快照恢复只带 id 句柄,定义不序列化)。查无定义 = 数据 bug,显式抛错(零兜底)。 */
export function pendingLandDef(g: GameEngine): PropertyDef {
  if (g.pendingLand == null)
    throw new Error("pendingLandDef:当前无待决策落格(仅 AwaitingDecision 相位有决策上下文)");
  const def = g.catalog.get(g.pendingLand.propertyId);
  if (def == null)
    throw new Error(`pendingLand:城 ${g.pendingLand.propertyId} 不在 catalog(数据 bug)`);
  return def;
}

const PROPERTY_TRANSACTION_WARNING = {
  InsufficientFunds: "propertyInsufficientFunds",
  NotOwned: "propertyNotOwned",
  AlreadyMaxLevel: "propertyMaxLevel",
} satisfies Record<Exclude<TransactionResult["status"], "Ok">, CommandWarningCode>;

/** 购地成功后记录战报并派发 PropertyBought。 */
export function buyProperty(g: GameEngine): void {
  if (!g.assertPhase("AwaitingDecision", "BuyProperty")) return;
  const def = pendingLandDef(g);
  const buyer = g.activePlayer;
  const r = buy(buyer, def);
  if (r.status === "Ok") {
    g.logEvent(
      "buy",
      buyer.guohao,
      `${buyer.guohao} 购「${g.tileName(def)}」(${formatMoney(def.purchasePrice)})`,
      `buy player=${buyer.id} prop=${def.id} price=${def.purchasePrice} cash=${buyer.cash}`,
      -def.purchasePrice,
    );
    g.dispatchMoment("PropertyBought", { subject: g.activeIndex, propertyId: def.id }); // 时机·PropertyBought:购城成功尾
  } else {
    g.warnCommand(PROPERTY_TRANSACTION_WARNING[r.status], `购地 ${def.id} 失败（${r.status}）`);
  }
  g.endTurn();
}

/** 城防升级免费升一级，记录实际升级结果。 */
export function upgradeProperty(g: GameEngine): void {
  if (!g.assertPhase("AwaitingDecision", "UpgradeProperty")) return;
  const def = pendingLandDef(g);
  const r = upgrade(g.activePlayer, def);
  if (r.status === "Ok") {
    const holding = findHolding(g.activePlayer, def.id)!;
    g.logEvent(
      "upgrade",
      g.activePlayer.guohao,
      `${g.activePlayer.guohao}将「${g.tileName(def)}」${formatCityUpgrade(holding)}`,
      `upgrade player=${g.activePlayer.id} prop=${def.id} level=${r.newLevel} cash=${g.activePlayer.cash}`,
    );
    g.dispatchMoment("PropertyUpgraded", {
      subject: g.activeIndex,
      propertyId: def.id,
      beforeUpgrade: r.previous,
    });
  } else {
    g.warnCommand(PROPERTY_TRANSACTION_WARNING[r.status], `城防升级 ${def.id} 失败（${r.status}）`);
  }
  g.endTurn();
}

/** 放弃购地或城防升级，结束回合。 */
export function endDecision(g: GameEngine): void {
  if (!g.assertPhase("AwaitingDecision", "EndDecision")) return;
  g.logEvent(
    "system",
    g.activePlayer.guohao,
    `${g.activePlayer.guohao} 放弃本次城池操作`,
    `skip player=${g.activePlayer.id}`,
  );
  g.endTurn();
}

/** 到达己都城领取补给，其他城池按归属处理。 */
export function resolveLanding(g: GameEngine): void {
  const mover = g.activePlayer;
  if (mover.capitalIndex === mover.position) {
    finishCapitalArrival(g, mover, "land");
    return;
  }
  resolveProperty(g, mover, g.board.at(mover.position));
}

/** 无主城可购，己城可升级，他人城由持有珍宝的城主决定是否交易。 */
function resolveProperty(g: GameEngine, mover: Player, tile: TileDef): void {
  const def = g.catalog.get(tile.propertyId);
  if (!def) {
    // 城池格必进 catalog(loader 同口径入册):查无定义=引擎/loader 失步,炸出来而不是静默跳过
    throw new Error(`城池格 ${tile.propertyId} 无 catalog 定义`);
  }
  const owner = g.findOwner(def.id);
  if (owner == null) {
    // 无主城买不起时仅剩「不取」，自动执行并记入战报（ADR-0013）。
    // pendingLand 承载购地抉择，落格结果随权威进度同步并用于诊断。
    g.pendingLand = { kind: "PropertyAvailable", propertyId: def.id };
    g.lastLandOutcome = { kind: "PropertyAvailable", property: def };
    if (enterDecisionPhase(g)) {
      g.logEvent(
        "buy",
        mover.guohao,
        `${mover.guohao} 至 ${tile.name},可购(${formatMoney(def.purchasePrice)})`,
        `available player=${mover.id} prop=${def.id} price=${def.purchasePrice}`,
      );
    }
    return;
  }
  if (owner === mover) {
    // 到达己城可免费升级。满级时自动结束回合（ADR-0013）。
    g.pendingLand = { kind: "OwnProperty", propertyId: def.id };
    g.lastLandOutcome = { kind: "OwnProperty", property: def, owner };
    if (enterDecisionPhase(g)) {
      g.logEvent(
        "upgrade",
        mover.guohao,
        `${mover.guohao}到达自己的城池「${tile.name}」，可免费升一级`,
        `own player=${mover.id} prop=${def.id}`,
      );
    }
    return;
  }
  g.dispatchMoment("LandedOnProperty", {
    subject: g.players.indexOf(mover),
    ownerSeat: g.players.indexOf(owner),
    propertyId: def.id,
    tileIndex: tile.index,
  }); // 时机·LandedOnProperty:落他人城(城池有主且非本人,无论后续是否触发珍宝交涉;回合外玩家高频触发点)
  // 他人到达城池不升级:仅当城主对该访客的珍宝交涉选择公道买卖且成交时才 +1 级
  // (见 resolveTreasureOwner 的 fair 分支;坐地起价/不交易均不升级)。
  const breachedCapital =
    tile.index === owner.capitalIndex && findHolding(owner, def.id)!.defense === 0;
  if (owner.treasures.length > 0 && !breachedCapital) {
    g.treasureVisitor = { def, ownerIdx: g.players.indexOf(owner) };
    g.turnPhase = "AwaitingTreasureOwner";
    g.lastLandOutcome = { kind: "TreasureTrade", property: def, owner };
    emitLandingResolved(g, "AwaitingTreasureOwner");
    g.logEvent(
      "trade",
      owner.guohao,
      `${mover.guohao} 落「${tile.name}」,${owner.guohao} 可公道买卖/坐地起价(${owner.treasures.length}件珍宝)`,
      `treasureAwait owner=${owner.id} visitor=${mover.id} treasures=${owner.treasures.length}`,
    );
  } else {
    g.lastLandOutcome = { kind: "Noop" };
    const arrivalNote = breachedCapital
      ? "（都城防御为 0，暂停珍宝交涉）"
      : `(${owner.guohao} 无珍宝),无事发生`;
    g.logEvent(
      "system",
      mover.guohao,
      `${mover.guohao} 落「${tile.name}」${arrivalNote}`,
      `${breachedCapital ? "capitalTradeSuspended" : "noTreasure"} owner=${owner.id} visitor=${mover.id}`,
    );
    g.endTurn();
  }
}

/** 按 pendingLand 计算选项。只剩跳过时记录原因、发送 propertyRejected 并结束回合。 */
function enterDecisionPhase(g: GameEngine): boolean {
  const options = computeChoices(g, "AwaitingDecision");
  const hasRealChoice = options.some((o) => o.available && o.id !== "skip");
  if (hasRealChoice) {
    g.turnPhase = "AwaitingDecision";
    emitLandingResolved(g, "AwaitingDecision");
    return true;
  }
  const p = g.activePlayer;
  const tile = g.board.at(p.position);
  const def = g.pendingLand != null ? pendingLandDef(g) : null;
  g.lastLandOutcome = { kind: "Noop" };
  if (def != null && options.some((o) => o.id === "buy")) {
    // 银两不足，自动不取无主城。
    emitGameEvent(g, g.players.indexOf(p), {
      kind: "propertyRejected",
      propertyId: def.id,
      reason: "insufficient-cash",
    });
    g.logEvent(
      "buy",
      p.guohao,
      `${p.guohao} 至 ${tile.name},银两不足,不可购`,
      `skipAvailable player=${p.id} prop=${def.id} price=${def.purchasePrice} cash=${p.cash}`,
    );
  } else if (def != null) {
    // 城池已满级，自动结束回合。
    emitGameEvent(g, g.players.indexOf(p), {
      kind: "propertyRejected",
      propertyId: def.id,
      reason: "maxed",
    });
    g.logEvent(
      "upgrade",
      p.guohao,
      `${p.guohao} 到达自己的城池「${tile.name}」，城池已满级`,
      `skipMaxed player=${p.id} prop=${def.id} cash=${p.cash}`,
    );
  } else {
    g.logEvent("system", p.guohao, `${p.guohao} 放弃本次城池操作`, `skip player=${p.id}`);
  }
  // 自动拒绝终端(买不起/城满级):交易链收口结束回合(探宝已在落格先行 #825)
  g.endTurn();
  return false;
}

/** 查询已建都城当前等级与该级补给金额。 */
export function capitalSupplyOf(g: GameEngine, player: Player): { supply: number; level: number } {
  const tile = g.board.at(player.capitalIndex);
  const def = g.catalog.get(tile.propertyId)!;
  const h = findHolding(player, def.id)!; // 建都即持有且都城不可失
  return { supply: capitalSupplyAmountOf(def, h.level), level: h.level };
}

/** 城主到达并完成都城恢复后，按当时的都城等级发放银两。 */
function applyResupply(g: GameEngine, mover: Player, cause: "land" | "halt"): number {
  const { supply, level } = capitalSupplyOf(g, mover);
  const seat = g.players.indexOf(mover);
  if (supply > 0) {
    mover.cash = cashAfterGain(mover.cash, supply, "都城补给");
    emitGameEvent(g, seat, {
      kind: "cashChanged",
      delta: supply,
      reason: "supply",
      cashAfter: mover.cash,
    }); // 事件流(#375):金钱变更(补给铜钱雨由 fx 面按 reason=supply 派生,S7)
    g.dispatchMoment("CashGained", { subject: seat, amount: supply }); // 时机·CashGained:被动得银(都城补给,驻跸/落都城同挂)
  }
  if (cause === "halt") {
    g.logEvent(
      "halt",
      mover.guohao,
      `${mover.guohao} 军至都城「${g.board.at(mover.capitalIndex).name}」,驻跸补给(+${formatMoney(supply)})`,
      `haltSupply player=${mover.id} capital=#${mover.capitalIndex} level=${level} amount=${supply} cash=${mover.cash}`,
      supply,
    );
  } else if (supply > 0) {
    g.logEvent(
      "supply",
      mover.guohao,
      `${mover.guohao} 都城补给 +${formatMoney(supply)}`,
      `supply player=${mover.id} capital=#${mover.capitalIndex} level=${level} amount=${supply} cash=${mover.cash}`,
      supply,
    );
  }
  return supply;
}
