import { expect, it } from "bun:test";
import { visibleStrikeAction, visibleWarReport } from "@app/fx/action-visibility";
import { readPublicActions } from "@app/fx/public-actions";
import { JINNANG_DECK_LIST } from "@dafung/core/engine/jinnang";
import { armPhase, giveJinnang, setJinnangPiles } from "@dafung/core/engine/planter";
import { readWarReport } from "@dafung/core/protocol/seat-queries";
import { makeEngine } from "./guanzhong-opening";
import { applySeatEventsForTest, seatReplicaForTest } from "./online/seat-replica-fixture";

const exchange = { type: "useSkill", skillId: "zhiheng" } as const;

function table(seats = 6) {
  const game = makeEngine(
    24,
    ["魏", "蜀", "吴", "汉", "晋", "燕", "赵", "齐"]
      .slice(0, seats)
      .map((guohao) => ({ name: guohao, guohao, isBot: false })),
  );
  armPhase(game, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  return game;
}

it("六席制衡可取消，再指定后一张同名牌；恰好摸够便停，保留原有牌序", () => {
  const game = table();
  const hand = ["冲车", "识破诡计", "冲车"];
  game.gainSkill(0, exchange.skillId);
  giveJinnang(game, 0, hand);
  setJinnangPiles(game, ["急行令"], ["投石"]);
  game.submitCommand(exchange);
  game.submitCommand({ ...exchange, cancel: true });
  expect(game.activePlayer.jinnangHand).toEqual(hand);
  expect(game.jinnangDiscard).toEqual(["投石"]);
  expect(game.activePlayer.heldSkills[0].lastFiredRound).toBeNull();

  game.submitCommand(exchange);
  game.submitCommand({ ...exchange, cards: [{ handIndex: 2, cardId: "冲车" }] });
  expect(game.activePlayer.jinnangHand).toEqual(["冲车", "识破诡计", "急行令"]);
  expect(game.jinnangDeckCount).toBe(0);
  expect(game.jinnangDiscard).toEqual(["投石", "冲车"]);
  expect(game.activePlayer.heldSkills[0].lastFiredRound).toBe(game.round);
  expect(game.choicesFor().find(({ id }) => id === "急行令")?.available).toBe(true);
});

it("换牌事件按本人原牌位扣牌，其他席和战报只保留按牌名排列的公开弃牌", () => {
  const game = table();
  game.gainSkill(0, exchange.skillId);
  giveJinnang(game, 0, ["冲车", "急行令", "冲车", "识破诡计"]);
  setJinnangPiles(game, ["布防", "投石", "增援"], []);
  game.submitCommand(exchange);
  const actor = seatReplicaForTest(game, 0);
  const peer = seatReplicaForTest(game, 1);
  game.submitCommand({
    ...exchange,
    cards: [
      { handIndex: 3, cardId: "识破诡计" },
      { handIndex: 0, cardId: "冲车" },
      { handIndex: 2, cardId: "冲车" },
    ],
  });
  applySeatEventsForTest(actor, game, 0);
  applySeatEventsForTest(peer, game, 1);
  const discardedCardIds = ["冲车", "冲车", "识破诡计"];
  expect(actor.snapshot.players[0].jinnangHand).toEqual(["急行令", "增援", "投石", "布防"]);
  expect(peer.snapshot.players[0]).toMatchObject({ jinnangHand: [], jinnangHandCount: 4 });
  expect(peer.snapshot.jinnangDiscard).toEqual(discardedCardIds);
  const history = seatReplicaForTest(game, 1).snapshot.log;
  const fact = history
    .flatMap(({ broadcast }) => broadcast ?? [])
    .find((event) => event.kind === "skillActivated");
  expect(fact).toMatchObject({ seat: 0, skillId: exchange.skillId, discardedCardIds });
  expect(JSON.stringify([history, peer.snapshot.events])).not.toMatch(
    /handInd|急行令|增援|投石|布防/,
  );
});

it("八席持有 23 张，牌库剩 1 张时全换 5 张，洗回后播报仍只列公开弃牌", () => {
  const game = table(8);
  game.gainSkill(0, exchange.skillId);
  const pile = [...JINNANG_DECK_LIST];
  for (const [seat, count] of [5, 3, 3, 3, 3, 2, 2, 2].entries())
    giveJinnang(game, seat, pile.splice(0, count));
  const firstDraw = pile.pop()!;
  setJinnangPiles(game, [firstDraw], pile);
  const discardCount = JINNANG_DECK_LIST.length - 23 - 1;
  expect(game.jinnangDiscard).toHaveLength(discardCount);
  const cards = game.activePlayer.jinnangHand.map((cardId, handIndex) => ({ cardId, handIndex }));
  game.submitCommand(exchange);
  game.submitCommand({ ...exchange, cards });
  // 种子 24 下，两张兵粮寸断刚才都在魏手中，洗回后摸回其中一张。
  expect(game.activePlayer.jinnangHand).toEqual([
    firstDraw,
    "冲车",
    "兵粮寸断",
    "冲车",
    "随机应变",
  ]);
  expect(game.gameEvents.find((e) => e.kind === "jinnangReshuffled")).toMatchObject({
    count: discardCount + 5,
  });
  expect(game.jinnangDeckCount).toBe(JINNANG_DECK_LIST.length - 23);
  expect(game.jinnangDiscard).toEqual([]);
  const hands = game.players.flatMap((player) => player.jinnangHand);
  expect(hands).toHaveLength(23);
  expect([...game.jinnangDeck, ...hands].sort()).toEqual([...JINNANG_DECK_LIST].sort());
  const peer = seatReplicaForTest(game, 1).snapshot;
  const groups = readPublicActions(peer, game.board, 1);
  const [latest] = groups[0].actions;
  const playback = { frame: null, pending: [] };
  const discarded = visibleStrikeAction(latest, playback, latest.id);
  expect(discarded.draw).toBeUndefined();
  expect(discarded.receipts).toHaveLength(1);
  const report = visibleWarReport(readWarReport(peer.log), peer.log, groups, playback, {
    round: game.round,
    turn: game.turnNumber,
    seat: 0,
    actionId: latest.id,
    seq: latest.id,
    marching: false,
  });
  expect(report.at(-1)!.brief).toContain("弃置兵粮寸断 ×2");
  expect(latest.source).toEqual({ kind: "skill", seat: 0, skillId: "zhiheng" });
  expect(latest.draw).toEqual({ seq: latest.lastSeq, origin: "exchange", seat: 0, count: 5 });
  expect(latest.receipts).toMatchObject([
    {
      seat: 0,
      outcome: {
        kind: "exchange",
        discarded: ["兵粮寸断", "兵粮寸断", "军情密探", "军情密探", "横征暴敛"],
      },
      figure: { kind: "cards", count: 5 },
      text: expect.stringContaining("弃置兵粮寸断 ×2、军情密探 ×2、横征暴敛 ×1"),
    },
    { text: "魏 换入 5 张锦囊" },
  ]);
  expect(JSON.stringify([latest, peer.log])).not.toMatch(/过河拆桥|冲车|随机应变|handInd/);
});

it("空手无法制衡；被断粮后仍能换走即时牌，换来的识破诡计只能在响应窗使用", () => {
  const game = table();
  game.gainSkill(1, exchange.skillId);
  armPhase(game, { activeIndex: 1 });
  expect(game.choicesFor().find((c) => c.skillId === exchange.skillId)).toMatchObject({
    available: false,
    reason: "没有可换的锦囊",
  });
  game.submitCommand(exchange);
  expect(game.pendingSkill).toBeNull();

  const cutSupplies = (seat: number) => {
    armPhase(game, { activeIndex: seat, turnPhase: "AwaitingJinnang" });
    giveJinnang(game, seat, ["兵粮寸断"]);
    const cmd = { type: "useJinnang", cardId: "兵粮寸断", handIndex: 0 } as const;
    game.submitCommand(cmd);
    game.submitCommand({ ...cmd, targets: [1] });
  };
  giveJinnang(game, 1, ["半路杀出"]);
  setJinnangPiles(game, ["识破诡计"], []);
  cutSupplies(0);
  expect(game.players[1].skipNextDraw).toBe(true);
  game.endTurn();
  expect(game.activePlayer.jinnangHand).toEqual(["半路杀出"]);
  game.submitCommand(exchange);
  game.submitCommand({ ...exchange, cards: [{ handIndex: 0, cardId: "半路杀出" }] });
  expect(game.activePlayer.jinnangHand).toEqual(["识破诡计"]);
  expect(game.turnPhase).toBe("Roll");
  cutSupplies(2);
  expect(game.turnPhase).toBe("AwaitingReaction");
  game.submitCommand({
    type: "respondReaction",
    seat: 1,
    use: true,
    cardId: "识破诡计",
    handIndex: 0,
  });
  expect(game.players[1].jinnangHand).toEqual([]);
  expect(game.players[1].skipNextDraw).toBe(false);
});

it("第 4 轮随机应变换入后立刻制衡，额外回合不重置，第 6 轮恢复，另一持有人独立冷却", () => {
  const game = table(2);
  // 甲两次轮首都能选择别的技能，乙第 2 轮一定有制衡可选。
  for (const [seat, remaining] of [["suifeng", "yingzi"], ["suifeng"]].entries()) {
    const learned = game.skillPoolIds.filter(
      (id) => id !== exchange.skillId && !remaining.includes(id),
    );
    game.gainSkill(seat, learned[0]);
    for (let i = 1; i < learned.length; i++) game.replaceSkill(seat, learned[i - 1], learned[i]);
  }
  const nextRound = () => {
    armPhase(game, { activeIndex: 1, turnPhase: "AwaitingDecision" });
    game.submitCommand({ type: "endDecision" });
    if (game.pendingRoundSkillDraft === null) return;
    for (const { seat, candidates, confirmedSkillId } of game.pendingRoundSkillDraft.offers) {
      if (confirmedSkillId !== null) continue;
      const skillId =
        seat === 1 ? exchange.skillId : candidates.find((id) => id !== exchange.skillId)!;
      game.submitCommand({ type: "chooseRoundSkill", seat, skillId });
    }
  };
  const choice = () => game.choicesFor().find((c) => c.skillId === exchange.skillId);
  setJinnangPiles(game, Array<string>(6).fill("急行令"), []);
  for (let i = 0; i < 3; i++) nextRound();
  expect(game.round).toBe(4);
  expect(game.turnPhase).toBe("AwaitingJinnang");
  giveJinnang(game, 0, ["随机应变", "识破诡计", "挟天子以令诸侯"]);
  setJinnangPiles(game, Array<string>(9).fill("急行令"), []);
  game.submitCommand({ type: "useJinnang", cardId: "随机应变", handIndex: 0 });
  expect(game.turnPhase).toBe("AwaitingSkillSwap");
  game.submitCommand({
    type: "resolveSkillSwap",
    action: "replace",
    oldSkillId: game.activePlayer.heldSkills[0].skillId,
    newSkillId: exchange.skillId,
  });
  expect(choice()).toMatchObject({ available: true, skillCooldownLeft: 0 });
  game.submitCommand(exchange);
  game.submitCommand({ ...exchange, cards: [{ handIndex: 0, cardId: "识破诡计" }] });
  game.submitCommand({ type: "useJinnang", cardId: "挟天子以令诸侯", handIndex: 0 });
  game.endTurn();
  expect(game.activeIndex).toBe(0);
  expect(game.round).toBe(4);
  expect(choice()).toMatchObject({ available: false, skillCooldownLeft: 2 });
  game.endTurn();
  expect(game.activeIndex).toBe(1);
  expect(choice()).toMatchObject({ available: true, skillCooldownLeft: 0 });
  nextRound();
  expect(choice()).toMatchObject({ available: false, skillCooldownLeft: 1 });
  nextRound();
  expect(game.round).toBe(6);
  expect(choice()).toMatchObject({ available: true, skillCooldownLeft: 0 });
});
