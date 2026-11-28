// 开局域(#324,ADR-0019 委托式拆分):国号设定(setGuohao)、抽签排选都顺序
// (beginCapitalSelection)、AI/服务器代选都步进(aiSetupStep/aiSetupStepFor)、选都
// (pickCapital)、滚换候选(rollOfferedCapitals)与入局收尾(finishSetup)。
// 域逻辑=自由函数,首参接 GameEngine 直接读写引擎状态;GameEngine 侧保留同名公共
// 方法薄委托(authority.ts「开局:Setup」区段),aiChooseCapital/pickCapitalInternal/
// skipCurrentDraftPick 域内自洽不留壳。
// 开局依次使用同一骰流分配国号、排列座位和生成候选。选都顺序与候选随 rngState
// 序列化，供联机和恢复继续使用。
import type { GameEngine } from "./authority";
import { shuffle } from "./dice"; // Fisher-Yates 单源(#787 起随授技掷骰落骰子域,叶子模块)
import { GUOHAO_POOL } from "./theme";
import { JINNANG_STARTING_HAND, buildJinnangDeck } from "./jinnang";
import { beginTurnJinnang } from "./jinnang-execution";
import { createTreasureDeck } from "./treasures";
import { isSingleCjk } from "./constants";
import { formatMoney } from "./money";
import { beginGameEventBatch, emitGameEvent } from "./game-events";
import { seatHoldingOf } from "../protocol/seat-record";
import { createPropertyHolding } from "./defense";
import { INITIAL_CITY_LEVEL } from "./constants";
import type { TileDef } from "./board";

/** 设置某座位的国号(单汉字);非法/冲突清空拒绝。 */
export function setGuohao(g: GameEngine, seatIndex: number, char: string): boolean {
  if (g.setupPhase !== "Guohao") return false;
  if (seatIndex < 0 || seatIndex >= g.players.length) return false;
  const trimmed = char.trim();
  // 单个 CJK 字
  const isCjk = isSingleCjk(trimmed);
  if (!isCjk) return false;
  // 冲突检查(其他座位已用)
  for (let i = 0; i < g.players.length; i++) {
    if (i !== seatIndex && g.players[i].guohao === trimmed) return false;
  }
  g.players[seatIndex].guohao = trimmed;
  g.usedGuohao.add(trimmed);
  return true;
}

/** 补齐空国号，抽签排定选都顺序并生成首位候选。 */
export function beginCapitalSelection(g: GameEngine): void {
  if (g.setupPhase !== "Guohao") return;
  beginGameEventBatch(g); // 事件流(#375):开局驱动步=一次转移,入口开新批
  // 给 guohao 为空者分配(bot 或漏填的人类)
  const pool = shuffle(
    GUOHAO_POOL.filter((c) => !g.usedGuohao.has(c)),
    g.dice.nextFloat,
  );
  let pi = 0;
  for (const p of g.players) {
    if (!p.guohao) {
      while (pi < pool.length && g.usedGuohao.has(pool[pi])) pi++;
      if (pi < pool.length) {
        p.guohao = pool[pi];
        g.usedGuohao.add(pool[pi]);
        pi++;
      }
    }
  }
  g.draftOrder = shuffle(
    g.players.map((_, seat) => seat),
    g.dice.nextFloat,
  );
  g.logEvent(
    "setup",
    null,
    "选都顺序:" + g.draftOrder.map((seat) => g.players[seat].guohao).join("→"),
    `draftOrder=${JSON.stringify(g.draftOrder)}`,
  );
  g.setupPhase = "PickCapital";
  g.currentDraftIndex = 0;
  rollOfferedCapitals(g);
}

/** 当前选都玩家(bots 自动)。返回是否已完成本轮选都(需 UI 再次驱动)。 */
export function aiSetupStep(g: GameEngine): boolean {
  if (g.setupPhase !== "PickCapital") return false;
  beginGameEventBatch(g); // 事件流(#375):开局驱动步=一次转移,入口开新批
  const idx = g.currentSetupPlayerIndex;
  if (idx < 0) return false;
  if (!g.players[idx].isBot) return false;
  return aiSetupStepFor(g, idx);
}

/** 服务器代选(L41 联机):为指定座位按 bot 同评分选都,不校验 isBot——
 *  驱动资格(bot 座位 / 托管,含看门狗代开)由调用方(room.seatControlled)保证,
 *  单机侧真人选都不经此口(UI 手选,aiSetupStep 的 isBot 守卫保护热座)。 */
export function aiSetupStepFor(g: GameEngine, idx: number): boolean {
  if (g.setupPhase !== "PickCapital") return false;
  beginGameEventBatch(g); // 事件流(#375):开局驱动步=一次转移,入口开新批(aiSetupStep 经此口,二次开批无害)
  if (idx < 0) return false;
  const tileIdx = aiChooseCapital(g);
  if (tileIdx >= 0) {
    const r = pickCapitalInternal(g, idx, tileIdx, false);
    if (!r.ok) {
      // 极端地图(buildCost 全 > 现金):pickCapital 失败,推进 draft 防死循环
      g.warn(`AI 选都失败(${r.reason ?? "未知"}),跳过`);
      skipCurrentDraftPick(g);
    }
  } else {
    // 无候选可选(剩余城耗尽):推进 draft 防死循环
    g.warn("AI 无可选都城,跳过");
    skipCurrentDraftPick(g);
  }
  return true;
}

/** AI 选都评分:性价比 + 随机扰动,在三候选中取最高分。 */
function aiChooseCapital(g: GameEngine): number {
  const candidates = g.offeredCapitals.map((i) => g.board.at(i));
  if (candidates.length === 0) return -1;
  const score = (t: TileDef): number => {
    const def = g.catalog.get(t.propertyId);
    if (!def) return -Infinity;
    let value = (def.resupply * 8.0) / def.buildCost; // 都城价值=补给性价比(补给全图同值,分母只剩建城费——便宜城占优)
    value += g.dice.nextFloat() * 0.3; // 小扰动防同分死板
    return value;
  };
  return [...candidates].sort((a, b) => score(b) - score(a))[0].index;
}

/** 选都辅助:当前三候选首城(无则 -1)。集中"可选都城"判定,供人类选都 UI/测试/e2e 复用。 */
export function firstAvailableCapitalIndex(g: GameEngine): number {
  return g.offeredCapitals[0] ?? -1;
}

export type CapitalOption = { tileIndex: number; propertyId: string; cost: number } & (
  | { available: true }
  | { available: false; reasonCode: "insufficientFunds"; reason: string }
);

/** 房间按席下发候选，提交与引擎执行共用同一份建都资格和费用。 */
export function capitalChoiceOf(
  g: GameEngine,
  playerIndex: number,
  tileIndex: number,
): CapitalOption | { available: false; reasonCode: "invalidCandidate"; reason: string } {
  const tile = g.board.tiles[tileIndex];
  if (tile === undefined)
    return { available: false, reasonCode: "invalidCandidate", reason: "非本轮候选城" };
  if (!tile.isCapitalEligible)
    return { available: false, reasonCode: "invalidCandidate", reason: "该城不可作都城" };
  if (g.takenCapitalIndices.has(tileIndex))
    return { available: false, reasonCode: "invalidCandidate", reason: "该城已被选" };
  if (!g.offeredCapitals.includes(tileIndex))
    return { available: false, reasonCode: "invalidCandidate", reason: "非本轮候选城" };
  const def = g.catalog.get(tile.propertyId);
  if (def === null) throw new Error(`选都候选 ${tile.name} 缺少地产定义`);
  const option = { tileIndex, propertyId: def.id, cost: def.buildCost };
  return g.players[playerIndex].cash >= option.cost
    ? { ...option, available: true }
    : { ...option, available: false, reasonCode: "insufficientFunds", reason: "建城费不足" };
}

/** 公共选都入口:房间提交与规则工具共用，记 cmd 行(ADR-0014 命令流,
 *  重放的机读层;选都不是 GameCommand,detail 用 {type:"pickCapital",seat,tileIndex})。
 *  bot/托管的代选走 pickCapitalInternal(logCmd=false):确定性,重放自动重算,不记 cmd 行。 */
export function pickCapital(
  g: GameEngine,
  playerIndex: number,
  tileIndex: number,
): { ok: boolean; reason?: string } {
  beginGameEventBatch(g); // 事件流(#375):选都落子=一次转移,入口开新批
  return pickCapitalInternal(g, playerIndex, tileIndex, true);
}

function pickCapitalInternal(
  g: GameEngine,
  playerIndex: number,
  tileIndex: number,
  logCmd: boolean,
): { ok: boolean; reason?: string } {
  if (g.setupPhase !== "PickCapital") return { ok: false, reason: "非选都阶段" };
  if (g.draftOrder[g.currentDraftIndex] !== playerIndex)
    return { ok: false, reason: "未轮到该玩家" };
  const choice = capitalChoiceOf(g, playerIndex, tileIndex);
  if (!choice.available) return { ok: false, reason: choice.reason };
  const tile = g.board.at(tileIndex);
  const def = g.catalog.get(choice.propertyId)!;
  const player = g.players[playerIndex];

  if (logCmd) {
    g.logEvent(
      "cmd",
      player.guohao,
      `${player.guohao} 提交命令:选都`,
      JSON.stringify({ type: "pickCapital", seat: playerIndex, tileIndex }),
    );
  }
  player.cash -= choice.cost;
  const holding = createPropertyHolding(def, INITIAL_CITY_LEVEL);
  player.properties.push(holding);
  player.capitalIndex = tileIndex;
  player.position = tileIndex;
  g.takenCapitalIndices.add(tileIndex);
  emitGameEvent(g, playerIndex, {
    kind: "capitalSelected",
    tileIndex,
    propertyId: def.id,
    cost: choice.cost,
    holding: seatHoldingOf(holding),
  }); // 事件流(#375):选都建城
  g.logEvent(
    "setup",
    player.guohao,
    `${player.guohao} 以 ${formatMoney(choice.cost)} 建「${tile.name}」为都城`,
    `pickCapital player=${player.id} tile=${tileIndex}(${tile.name}) buildCost=${choice.cost} cashLeft=${player.cash}`,
    -choice.cost,
  );
  g.currentDraftIndex++;
  if (g.currentDraftIndex >= g.players.length) {
    g.dispatchMoment("SetupComplete", { subject: playerIndex }); // 时机·SetupComplete:最后一位选都落子成功、finishSetup 收尾前
    finishSetup(g);
  } else rollOfferedCapitals(g);
  return { ok: true };
}

/** 选都轮空推进(极端地图 pickCapital 失败 / 无候选时跳过):进下一 draft 位或收尾。 */
function skipCurrentDraftPick(g: GameEngine): void {
  g.currentDraftIndex++;
  if (g.currentDraftIndex >= g.players.length) finishSetup(g);
  else rollOfferedCapitals(g);
}

/** 三选一候选生成:剩余可选城(未选都、未进过任何候选集)按建价分低/中/高三档,
 *  每档各取一城(廉价/中档/高价拉开经济路线);档内地理分布用最远点采样——
 *  首城档内随机,后两城取「与已选候选的最小欧氏距离」最大者前 3 名中随机(避免确定性感)。
 *  退化:候选不足 3 时档位合并跨档补;剩余(排除历史候选)不足 3 时放行复用未中选的历史候选
 *  (小地图如 zhongyuan 8 城仍可完成全员选都);剩余为 0 时候选为空(沿用 pickCapital 失败推进路径)。
 *  全程用引擎骰子(rngState 随快照序列化),联机各端/恢复天然一致。 */
function rollOfferedCapitals(g: GameEngine): void {
  const eligible = g.board.tiles.filter(
    (t) => t.isCapitalEligible && !g.takenCapitalIndices.has(t.index),
  );
  const fresh = eligible.filter((t) => !g.offeredCapitalHistory.has(t.index));
  const pool = fresh.length >= 3 ? fresh : eligible;
  const priced = pool
    .map((t) => ({ tile: t, cost: g.catalog.get(t.propertyId)!.buildCost }))
    .sort((a, b) => a.cost - b.cost);
  const tiers: { tile: TileDef; cost: number }[][] = [[], [], []];
  priced.forEach((x, i) =>
    tiers[Math.min(2, Math.floor((i * 3) / Math.max(1, priced.length)))].push(x),
  );
  const dist2 = (a: TileDef, b: TileDef): number => {
    const dx = a.position.x - b.position.x;
    const dy = a.position.y - b.position.y;
    return dx * dx + dy * dy;
  };
  const chosen: TileDef[] = [];
  for (let k = 0; k < 3; k++) {
    // 本档取过/空档时跨档补齐:从全部未入候选的剩余城中继续选
    const rest = tiers[k].filter((x) => !chosen.includes(x.tile));
    const src = rest.length > 0 ? rest : priced.filter((x) => !chosen.includes(x.tile));
    if (src.length === 0) break;
    if (chosen.length === 0) {
      chosen.push(src[Math.floor(g.dice.nextFloat() * src.length)].tile);
    } else {
      const ranked = src
        .map((x) => ({ x, d: Math.min(...chosen.map((c) => dist2(c, x.tile))) }))
        .sort((a, b) => b.d - a.d);
      const top = ranked.slice(0, Math.min(3, ranked.length));
      chosen.push(top[Math.floor(g.dice.nextFloat() * top.length)].x.tile);
    }
  }
  g.offeredCapitals = chosen.map((t) => t.index);
  for (const i of g.offeredCapitals) g.offeredCapitalHistory.add(i);
  // 候选集是骰流产物，记入日志供复盘(ADR-0014)。
  const pickerIdx = g.currentSetupPlayerIndex;
  const picker = pickerIdx >= 0 ? g.players[pickerIdx] : null;
  g.logEvent(
    "setup",
    picker?.guohao ?? null,
    `${picker?.guohao ?? "待定"} 选都候选:${chosen.map((t) => `「${t.name}」`).join("")}`,
    `offerCapitals player=${picker?.id ?? "-"} tiles=[${g.offeredCapitals.join(",")}] names=${chosen.map((t) => t.name).join("|")}`,
  );
}

function finishSetup(g: GameEngine): void {
  g.setupPhase = "Done";
  g.phase = "Playing";
  g.turnPhase = "Roll";
  g.activeIndex = g.draftOrder[0];
  g.roundAnchor = g.activeIndex; // 固定轮次锚点,不随破产漂移
  g.turnNumber = 1;
  g.treasureDeck = createTreasureDeck(); // 初始化珍宝牌堆
  g.round = 1;
  g.logEvent(
    "setup",
    null,
    "群雄起兵,首战由「" + g.activePlayer.guohao + "」先行",
    `gameStart firstPlayer=${g.activePlayer.id}`,
  );
  // 锦囊发牌(#122):牌库洗序后座位序各发起手张数——先于 GameStart 时机,
  // 骰流消耗固定(洗牌 + n 人各一张),重放可复现。
  g.jinnangDeck = buildJinnangDeck(g.dice);
  g.jinnangDeckCount = g.jinnangDeck.length;
  g.players.forEach((_, seat) => g.drawJinnang(seat, JINNANG_STARTING_HAND));
  // 起手珍宝(#1100):配置 0 整段跳过、零骰流消耗(测试隔离/不发珍宝的地图);
  // >0 时按座位序逐人逐件从统一牌堆抽 1 级实例、不放回,人内不同款(同名排除仅限
  // 人内,跨人可同款)。骰流消耗固定(每人 count 次 nextFloat),重放可复现。
  const stCount = g.startingTreasures;
  if (stCount > 0) {
    const need = g.players.length * stCount;
    const level1Total = g.treasureDeck.filter((t) => t.level === 1).length;
    if (level1Total < need) {
      throw new Error(
        `起手珍宝池不足:1 级实例 ${level1Total} 件 < 需求 ${need} 件(${g.players.length} 座 × 每人 ${stCount} 件)`,
      );
    }
    const perSeat: string[][] = g.players.map(() => []);
    let pool = g.treasureDeck.filter((t) => t.level === 1); // 剩余可选 1 级实例(元素与牌堆同引用;每抽一件 pool 与牌堆各自显式收缩)
    for (let seat = 0; seat < g.players.length; seat++) {
      for (let k = 0; k < stCount; k++) {
        // 第一件全池均匀抽;其后各件排除本人已得全部款式(人内不同款;同名排除仅限
        // 人内,跨人可同款。排除后池空 = 目录数据 bug,自然抛错)
        const candidates = k === 0 ? pool : pool.filter((t) => !perSeat[seat].includes(t.name));
        const picked = candidates[Math.floor(g.dice.nextFloat() * candidates.length)];
        perSeat[seat].push(picked.name);
        pool = pool.filter((t) => t !== picked);
        g.treasureDeck.splice(g.treasureDeck.indexOf(picked), 1);
        g.players[seat].treasures.push(picked);
      }
    }
    g.logEvent(
      "setup",
      null,
      `起手珍宝:${g.players
        .map((p, i) => `${p.guohao || p.name}得 ${perSeat[i].join("、")}`)
        .join(";")}`,
      `startingTreasures perSeat=${JSON.stringify(perSeat)}`,
    );
  }
  g.dispatchMoment("GameStart", { subject: g.roundAnchor }); // 时机·GameStart:对局开始(主体=首动者),先于首个 TurnStart
  g.dispatchMoment("TurnStart", { subject: g.activeIndex }); // 时机·TurnStart:开局首个回合(进 Playing 时)
  beginTurnJinnang(g);
}
