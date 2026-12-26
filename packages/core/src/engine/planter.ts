// 测试可直接调用具名种植件。单次辅助通过 window.__dafung.plant(op) 将
// 可序列化的 PlantOp 交给单机房间，复用同一套实现。
// 只种植被测步骤的前态，被测操作走引擎公共命令。每类场景的构造方式见函数注释。
import type { EnginePhase, GameEngine, TurnPhase, VictoryReason } from "./authority";
import { pinDiceValues, type DiceChannel } from "./dice";
import { createPropertyHolding, resetToFull } from "./defense";
import { heldSkillOf, type HeldSkill } from "./held-skills";
import { jinnangCardOf } from "./jinnang";
import { finalizeMatchStatistics } from "./match-statistics";
import type { LogEvent } from "./model";
import type { ReactionPayload, ReactionView } from "./reaction-window";
import type { TreasureDef } from "./treasures";

/** 塞指定锦囊指令(裸写形):把 seat 的锦囊手牌直写为 cards 终态。
 *  cards=牌目录 id(中文牌名);空数组=清空手牌;重复牌原样保留(牌库同 id 多副本)。 */
export interface GiveJinnangOp {
  kind: "giveJinnang";
  seat: number;
  cards: string[];
}

export interface SetJinnangPilesOp {
  kind: "setJinnangPiles";
  deck: string[];
  discard: string[];
}

/** 整组替换指定座位的珍宝，不校验目录。追加时应同时传入原有珍宝。 */
export interface GiveTreasureOp {
  kind: "giveTreasure";
  seat: number;
  treasures: TreasureDef[];
}

/** 改现金指令(裸写形):把 seat 的现金直写为 cash 终态。 */
export interface SetCashOp {
  kind: "setCash";
  seat: number;
  cash: number;
}

/** 摆位指令(裸写形):把 seat 摆到 position 绝对格位(终态摆位,#1300)。 */
export interface PlacePlayerOp {
  kind: "placePlayer";
  seat: number;
  position: number;
}

/** 授房产/等级指令(裸写形):让 seat 名下 propertyId 这块地等级=level(未持有则
 *  入册持有行,已持有则改等级,#1300)。 */
export interface GrantPropertyOp {
  kind: "grantProperty";
  seat: number;
  propertyId: string;
  level: number;
}

/** 防御值指令(裸写形):让 seat 名下 propertyId 这座城的防御值=defense 终态(#1387)。 */
export interface SetDefenseOp {
  kind: "setDefense";
  seat: number;
  propertyId: string;
  defense: number;
}

export interface ArmHeldSkillOp {
  kind: "armHeldSkill";
  seat: number;
  skillId: string;
  state?: Pick<HeldSkill, "lastFiredRound">;
}

/** 牌堆源珍宝指令(裸写形):把 seat 的珍宝位直写为真牌堆前 count 件实例(终态
 *  替换,#1300)。 */
export interface GiveTreasureFromDeckOp {
  kind: "giveTreasureFromDeck";
  seat: number;
  count: number;
}

/** 只设置场景需要的相位、回合编号和行动席。 */
export interface ArmPhasePatch {
  /** 对局大相位(Setup/Playing/GameOver)。 */
  phase?: EnginePhase;
  /** 回合状态机相位(权威 TurnPhase 全集)。 */
  turnPhase?: TurnPhase;
  turnNumber?: number;
  /** 活跃座位(0 基,越界炸)。 */
  activeIndex?: number;
}

export interface ArmPhaseOp extends ArmPhasePatch {
  kind: "armPhase";
}

/** 破产印指令(裸写形):把 seat 玩家置破产印(isBankrupt,#1301,判词见破产终局族
 *  共同头注)。 */
export interface ArmBankruptOp {
  kind: "armBankrupt";
  seat: number;
}

/** 挂债清算窗指令(裸写形):pendingDebt 直写(creditor=座位号,过网可序列化,
 *  实现内解析成 Player 引用)+ turnPhase=AwaitingBankruptcySettle 同拍(#1301,
 *  判词见破产终局族共同头注)。 */
export interface ArmDebtOp {
  kind: "armDebt";
  amount: number;
  creditor: number | null;
}

/** 胜局宣告指令(裸写形):显式给出胜因,按座位解析胜者引用(判词见破产终局族共同头注)。 */
export interface ArmGameOverOp {
  kind: "armGameOver";
  winnerSeat: number;
  reason: Extract<VictoryReason, "TargetNetWorth" | "LastStanding">;
}

/** 挂反应载荷指令(裸写形):直种 pendingReaction 挂起态(view/payload 由种植者
 *  给形,seq 引擎自增取号,answers 恒空,turnPhase=AwaitingReaction 同拍,#1301,
 *  判词见 armReaction 函数头注)。 */
export interface ArmReactionOp {
  kind: "armReaction";
  view: ReactionView;
  payload: ReactionPayload;
}

/** 钉骰子通道(#1302):行程骰(march=dice.roll,rollAndMove 消费)或拼点骰
 *  (duel=dice.rollDie,拼点结算消费)——两注入口互不串队(判词见 pinDice)。 */
export type PinDiceChannel = DiceChannel;

/** 钉骰子指令(测试替身):channel 注入口接下来 values.length 次掷骰依序取
 *  values(判词见 pinDice 函数头注)。 */
export interface PinDiceOp {
  kind: "pinDice";
  channel: PinDiceChannel;
  values: number[];
}

/** 战报注入指令(合成行直种):向对局日志追加一条 LogEvent(判词见 injectWarLog
 *  函数头注)。 */
export interface InjectWarLogOp {
  kind: "injectWarLog";
  category: LogEvent["category"];
  player: string | null;
  brief: string;
  detail: string;
  amount?: number;
}

/** 落格投影指令(裸写形,#1303):pendingLand(决策上下文)+ lastLandOutcome(表现
 *  投影)一体置值;landing=null=双字段一体清(停车坪空闲态,判词见 armLanding)。 */
export interface ArmLandingOp {
  kind: "armLanding";
  landing:
    | null
    | { kind: "PropertyAvailable"; propertyId: string }
    | { kind: "OwnProperty"; propertyId: string };
}

/** 交涉挂起载荷指令(裸写形,#1303):直种 treasureVisitor(判词见 armVisitor)。 */
export interface ArmVisitorOp {
  kind: "armVisitor";
  /** 所访之城(目录内,def 现查)。 */
  propertyId: string;
  /** 城主座位号(引擎 ownerIdx 同形)。 */
  ownerSeat: number;
}

/** 座位旗标指令(裸写形,#1303):翻/回 seat 的 isBot(判词见 setBot)。 */
export interface SetBotOp {
  kind: "setBot";
  seat: number;
  bot: boolean;
}

/** 单机调试桥可提交的种植指令，由 applyPlant 按 kind 分发。 */
export type PlantOp =
  | GiveJinnangOp
  | SetJinnangPilesOp
  | GiveTreasureOp
  | SetCashOp
  | PlacePlayerOp
  | GrantPropertyOp
  | SetDefenseOp
  | ArmHeldSkillOp
  | GiveTreasureFromDeckOp
  | ArmPhaseOp
  | ArmBankruptOp
  | ArmDebtOp
  | ArmGameOverOp
  | ArmReactionOp
  | PinDiceOp
  | InjectWarLogOp
  | ArmLandingOp
  | ArmVisitorOp
  | SetBotOp;

/** 直接设置整手锦囊，跳过随机摸牌。逐张校验目录并同步手牌张数。 */
export function giveJinnang(e: GameEngine, seat: number, cards: string[]): void {
  const p = e.players[seat];
  if (p == null) throw new Error(`giveJinnang:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  for (const id of cards) jinnangCardOf(id); // 目录校验(未知 id 抛错,单源 jinnang.ts)
  p.jinnangHand = [...cards];
  p.jinnangHandCount = p.jinnangHand.length;
}

/** 种植指定牌序与弃牌：生产流程由骰源和历次出牌决定，布景直接替换两堆并重算公开余数。 */
export function setJinnangPiles(e: GameEngine, deck: string[], discard: string[]): void {
  for (const id of [...deck, ...discard]) jinnangCardOf(id);
  e.jinnangDeck = [...deck];
  e.jinnangDeckCount = deck.length;
  e.jinnangDiscard = [...discard];
}

/** 直接替换持有的珍宝，不查目录。需要真实牌堆实例时用 giveTreasureFromDeck。 */
export function giveTreasure(e: GameEngine, seat: number, treasures: TreasureDef[]): void {
  const p = e.players[seat];
  if (p == null) throw new Error(`giveTreasure:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  p.treasures = [...treasures];
}

/** 直接设置现金，避免触发技能、清算和收支日志。身价按当前现金计算。 */
export function setCash(e: GameEngine, seat: number, cash: number): void {
  const p = e.players[seat];
  if (p == null) throw new Error(`setCash:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  p.cash = cash;
}

/** 移至指定格位，不触发行军、拦检和落格结算。测落格时可先摆位，再钉骰并调用 rollAndMove。 */
export function placePlayer(e: GameEngine, seat: number, position: number): void {
  const p = e.players[seat];
  if (p == null) throw new Error(`placePlayer:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  if (!Number.isInteger(position) || position < 0 || position >= e.board.count)
    throw new Error(`placePlayer:格位 ${position} 出界(盘面 ${e.board.count} 格)`);
  p.position = position;
}

/** 指定城池与等级的终态，跳过购地、交易和攻陷的收支与归属结算。
 *  已持有时改等级，未持有时按目录建档。先回满防御，再用 setDefense 构造受损态。 */
export function grantProperty(
  e: GameEngine,
  seat: number,
  propertyId: string,
  level: number,
): void {
  const p = e.players[seat];
  if (p == null) throw new Error(`grantProperty:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  const def = e.catalog.get(propertyId);
  if (def == null) throw new Error(`grantProperty:目录外地块 ${propertyId}`);
  if (level > def.maxLevel)
    throw new Error(`grantProperty:城 ${propertyId} 等级 ${level} 超出上限 ${def.maxLevel}`);
  const held = p.properties.find((h) => h.propertyId === propertyId);
  if (held) {
    held.level = level;
    resetToFull(held);
    return;
  }
  p.properties.push(createPropertyHolding(def, level));
}

/** 【判词(setDefense 一处,#1387)】种植指定的防御值终态。实局的扣防、锦囊恢复和回满各按自身规则结算。
 *  未持有城当场报错。受损程度、负值和超出满防的数值由测试场景决定。 */
export function setDefense(e: GameEngine, seat: number, propertyId: string, defense: number): void {
  const p = e.players[seat];
  if (p == null) throw new Error(`setDefense:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  const held = p.properties.find((h) => h.propertyId === propertyId);
  if (held == null)
    throw new Error(`setDefense:${propertyId} 不在座位 ${seat} 名下(无主城无防御值)`);
  held.defense = defense;
}

/** 通过获得技能的规则建立持有状态与记录，可预置这项技能的冷却和标记。 */
export function armHeldSkill(
  e: GameEngine,
  seat: number,
  skillId: string,
  state?: ArmHeldSkillOp["state"],
): void {
  e.gainSkill(seat, skillId);
  if (state !== undefined) Object.assign(heldSkillOf(e.players[seat], skillId), state);
}

/** 用牌堆前 count 件真实珍宝替换持有清单。保留牌堆和骰流，避免改变后续探宝。 */
export function giveTreasureFromDeck(e: GameEngine, seat: number, count: number): void {
  const p = e.players[seat];
  if (p == null)
    throw new Error(`giveTreasureFromDeck:座位 ${seat} 不存在(共 ${e.players.length} 席)`);
  if (count > e.treasureDeck.length)
    throw new Error(`giveTreasureFromDeck:count ${count} 超牌堆深度 ${e.treasureDeck.length}`);
  p.treasures = e.treasureDeck.slice(0, count);
}

/** TurnPhase/EnginePhase 联合的运行时影子(op 过桥是无类型 JSON,未知相位要在
 *  种植点响,不落进 UI 慢性烂);联合增员时此处漏登=种植点当场炸(响,不静默)。 */
const TURN_PHASES: ReadonlySet<TurnPhase> = new Set([
  "Roll",
  "AwaitingDecision",
  "AwaitingJinnang",
  "AwaitingTreasureOwner",
  "AwaitingBankruptcySettle",
  "AwaitingRoundSkillDraft",
  "AwaitingReaction",
  "Land",
  "EndTurn",
  "GameOver",
]);
const ENGINE_PHASES: ReadonlySet<EnginePhase> = new Set(["Setup", "Playing", "GameOver"]);
/** LogEvent.category 运行时影子(injectWarLog 校验用,同 TURN_PHASES 口径:联合
 *  增员时此处漏登=种植点当场炸)。 */
const LOG_CATEGORIES: ReadonlySet<LogEvent["category"]> = new Set([
  "header",
  "system",
  "roll",
  "buy",
  "upgrade",
  "trade",
  "supply",
  "halt",
  "setup",
  "skill",
  "victory",
  "final",
  "cmd",
  "room",
]);

/** 座位界内断言(执行态族共用):越界/非整数当场炸(零兜底:种错的场要响)。 */
function assertSeat(who: string, e: GameEngine, seat: number): void {
  if (!Number.isInteger(seat) || seat < 0 || seat >= e.players.length)
    throw new Error(`${who}:座位 ${seat} 越界(共 ${e.players.length} 席)`);
}

/** 跳过中间步骤，直接构造指定回合的前态。 */
export function armPhase(e: GameEngine, patch: ArmPhasePatch): void {
  const fields = Object.keys(patch).filter((k) => patch[k as keyof ArmPhasePatch] !== undefined);
  if (fields.length === 0) throw new Error("armPhase:空补丁(至少指定一个相位字段)");
  if (patch.phase != null) {
    if (!ENGINE_PHASES.has(patch.phase)) throw new Error(`armPhase:未知相位 ${patch.phase}`);
    e.phase = patch.phase;
  }
  if (patch.turnPhase != null) {
    if (!TURN_PHASES.has(patch.turnPhase))
      throw new Error(`armPhase:未知回合相位 ${patch.turnPhase}`);
    e.turnPhase = patch.turnPhase;
  }
  if (patch.turnNumber !== undefined) {
    if (!Number.isSafeInteger(patch.turnNumber) || patch.turnNumber < 0)
      throw new Error(`armPhase:无效回合编号 ${patch.turnNumber}`);
    e.turnNumber = patch.turnNumber;
  }
  if (patch.activeIndex != null) {
    assertSeat("armPhase", e, patch.activeIndex);
    e.activeIndex = patch.activeIndex;
  }
}

/** 【判词(破产终局族 armBankrupt/armDebt/armGameOver 共一处,#1301)】破产由缴支
 *  结算产生(现金不足触发清算支线,债务数值与终局胜者不可钉),「即时破产印/挂债
 *  清算窗/直判终局」断言面形态无公共命令可达(清算通路需整局推演到破产)——直写
 *  是唯一通路。三件按字段集拆细:armBankrupt=玩家破产印(isBankrupt,席位格/总览
 *  灰化挂点形);armDebt=挂债清算窗(pendingDebt+AwaitingBankruptcySettle 一体直写
 *  ——引擎破产路径同拍双写,拆开即窗悬相位不自洽;creditor 过网带座位号,实现内
 *  解析成 Player 引用保 op 可序列化);armGameOver 同拍写入终局标记、胜者、胜因和两个
 *  GameOver 相位,供静态画面取样。越界座位与非法胜因当场炸;amount 数值不校验
 *  (债务是场景决定,同 setCash 口径)。 */
export function armBankrupt(e: GameEngine, seat: number): void {
  assertSeat("armBankrupt", e, seat);
  e.players[seat].isBankrupt = true;
}

export function armDebt(e: GameEngine, amount: number, creditor: number | null): void {
  if (creditor != null) assertSeat("armDebt", e, creditor);
  e.pendingDebt = {
    amount,
    creditor: creditor == null ? null : e.players[creditor],
  };
  e.turnPhase = "AwaitingBankruptcySettle";
}

export function armGameOver(
  e: GameEngine,
  winnerSeat: number,
  reason: ArmGameOverOp["reason"],
): void {
  assertSeat("armGameOver", e, winnerSeat);
  if (reason !== "TargetNetWorth" && reason !== "LastStanding")
    throw new Error(`armGameOver:未知胜因 ${String(reason)}`);
  e.isOver = true;
  e.winner = e.players[winnerSeat];
  e.winReason = reason;
  e.phase = "GameOver";
  e.turnPhase = "GameOver";
  finalizeMatchStatistics(e);
}

/** 直接构造待应答的响应窗，递增窗号并清空应答。跳过电脑即席代答，
 *  由测试提交实际应答。这里检查公开座位与城格，续结算载荷交给引擎校验。 */
export function armReaction(e: GameEngine, view: ReactionView, payload: ReactionPayload): void {
  const seats = (s: number[]) => s.forEach((x) => assertSeat("armReaction", e, x));
  assertSeat("armReaction", e, view.userSeat);
  if (view.kind === "jinnang") {
    if (view.targets.kind === "city") {
      view.targets.ids.forEach((x) => {
        if (!Number.isInteger(x) || x < 0 || x >= e.board.count)
          throw new Error(`armReaction:城份格越界(${x})`);
      });
    } else {
      seats(view.targets.ids);
    }
    seats(view.queriedBySeat);
  } else if (view.kind === "march") {
    assertSeat("armReaction", e, view.ownerSeat);
  } else {
    seats(view.queriedBySeat);
    seats(view.preview.rolls.map(({ seat }) => seat));
  }
  e.jinnangSeq += 1;
  e.pendingReaction = { seq: e.jinnangSeq, view, answers: [], payload };
  e.turnPhase = "AwaitingReaction";
}

/** 钉住接下来几次行军骰或决胜拼点骰，两条队列互相独立。
 *  用钉值时不推进骰流，耗尽后继续用原骰流。探宝用 nextFloat，不消耗钉值。
 *  pinDiceValues 在登记时检查取值范围，在消费时按本次实际面数复核。 */
export function pinDice(e: GameEngine, channel: PinDiceChannel, values: number[]): void {
  pinDiceValues(e.dice, channel, values);
}

/** 经 logEvent 写入指定战报，沿用引擎的时间、轮次和回合编号（ADR-0057）。 */
export function injectWarLog(e: GameEngine, line: Omit<InjectWarLogOp, "kind">): void {
  if (!LOG_CATEGORIES.has(line.category))
    throw new Error(`injectWarLog:未知日志类别 ${String(line.category)}`);
  e.logEvent(line.category, line.player, line.brief, line.detail, line.amount);
}

/** 按目录和持有关系同时设置落格抉择与表现，传 null 时同时清除。
 *  可购城须无主，己城的城主由持有记录确定。 */
export function armLanding(e: GameEngine, landing: ArmLandingOp["landing"]): void {
  if (landing == null) {
    e.lastLandOutcome = null;
    e.pendingLand = null;
    return;
  }
  const def = e.catalog.get(landing.propertyId);
  if (def == null) throw new Error(`armLanding:目录外地块 ${landing.propertyId}`);
  const owner = e.findOwner(landing.propertyId);
  if (landing.kind === "PropertyAvailable") {
    if (owner != null) throw new Error(`armLanding:${landing.propertyId} 已有主,可购投影形制矛盾`);
    e.pendingLand = { kind: "PropertyAvailable", propertyId: landing.propertyId };
    e.lastLandOutcome = { kind: "PropertyAvailable", property: def };
    return;
  }
  if (owner == null) throw new Error(`armLanding:${landing.propertyId} 无主,己城投影形制矛盾`);
  e.pendingLand = { kind: "OwnProperty", propertyId: landing.propertyId };
  e.lastLandOutcome = { kind: "OwnProperty", property: def, owner };
}

/** 【判词(armVisitor 一处,#1303)】交涉挂起载荷=裸写形:珍宝交涉窗由落到有珍宝的他人城
 *  结算产生(挂点散在落格结算中段),「凭空挂交涉」无公共流程——直写是唯一通路。
 *  字段与引擎挂点产物同构:def 按目录现查(目录外当场炸),ownerIdx=城主座位号
 *  (引擎存座位号同形,op 过网可序列化)。越界座位当场炸。 */
export function armVisitor(e: GameEngine, propertyId: string, ownerSeat: number): void {
  assertSeat("armVisitor", e, ownerSeat);
  const def = e.catalog.get(propertyId);
  if (def == null) throw new Error(`armVisitor:目录外地块 ${propertyId}`);
  e.treasureVisitor = { def, ownerIdx: ownerSeat };
}

/** 改变测试座位的电脑标记，用于控制开窗时是否即席代答（ADR-0017）。 */
export function setBot(e: GameEngine, seat: number, bot: boolean): void {
  assertSeat("setBot", e, seat);
  e.players[seat].isBot = bot;
}

/** 种植指令分发单源:桥 plant(op) 与单测共用的唯一入口(未知 kind 当场炸——
 *  分发口不吞错,零兜底)。 */
export function applyPlant(e: GameEngine, op: PlantOp): void {
  switch (op.kind) {
    case "giveJinnang":
      giveJinnang(e, op.seat, op.cards);
      return;
    case "setJinnangPiles":
      setJinnangPiles(e, op.deck, op.discard);
      return;
    case "giveTreasure":
      giveTreasure(e, op.seat, op.treasures);
      return;
    case "setCash":
      setCash(e, op.seat, op.cash);
      return;
    case "placePlayer":
      placePlayer(e, op.seat, op.position);
      return;
    case "grantProperty":
      grantProperty(e, op.seat, op.propertyId, op.level);
      return;
    case "setDefense":
      setDefense(e, op.seat, op.propertyId, op.defense);
      return;
    case "armHeldSkill":
      armHeldSkill(e, op.seat, op.skillId, op.state);
      return;
    case "giveTreasureFromDeck":
      giveTreasureFromDeck(e, op.seat, op.count);
      return;
    case "armPhase":
      armPhase(e, op);
      return;
    case "armBankrupt":
      armBankrupt(e, op.seat);
      return;
    case "armDebt":
      armDebt(e, op.amount, op.creditor);
      return;
    case "armGameOver":
      armGameOver(e, op.winnerSeat, op.reason);
      return;
    case "armReaction":
      armReaction(e, op.view, op.payload);
      return;
    case "pinDice":
      pinDice(e, op.channel, op.values);
      return;
    case "injectWarLog":
      injectWarLog(e, op);
      return;
    case "armLanding":
      armLanding(e, op.landing);
      return;
    case "armVisitor":
      armVisitor(e, op.propertyId, op.ownerSeat);
      return;
    case "setBot":
      setBot(e, op.seat, op.bot);
      return;
    default:
      throw new Error(`applyPlant:未知种植指令 kind=${String((op as { kind: unknown }).kind)}`);
  }
}
