import { afterEach, expect, it } from "bun:test";
import { useFxStore } from "@app/fx/fxStore";
import { extractBatchEvents } from "@app/fx/event-extract";
import { seatDraw } from "@app/fx/hand-draw";
import { PublicActions } from "@app/fx/public-actions";
import { present, resetFxOrchestration } from "@app/fx/orchestrator";
import { createMemorySink } from "@app/fx/sinks";
import { SnapshotEffects } from "@app/net/snapshot-effects";
import { useNetStore } from "@app/store/netStore";
import { armPhase, giveJinnang, setJinnangPiles } from "@dafung/core/engine/planter";
import { redactEvents } from "@dafung/core/room/seat-projection";
import { applySeatEventsForTest, seatReplicaForTest } from "../online/seat-replica-fixture";
import { finishSetup, makeEngine } from "../guanzhong-opening";
import { finishTurn } from "../turn-end";

afterEach(() => {
  useNetStore.getState().reset();
  resetFxOrchestration();
});

it("公开日志晚于连续六次换手的事件，仍可定位兵粮寸断的施计席", () => {
  const game = makeEngine(
    1,
    Array.from({ length: 8 }, (_, i) => ({ name: String(i), isBot: false })),
  );
  finishSetup(game);
  const caster = game.activeIndex;
  const target = (caster + 7) % 8;
  const card = { type: "useJinnang", cardId: "兵粮寸断" } as const;
  game.players.forEach((_, seat) => giveJinnang(game, seat, seat === caster ? [card.cardId] : []));
  const replica = seatReplicaForTest(game, target);
  const actions = new PublicActions();
  actions.calibrate(replica.snapshot, game.board);
  expect(game.submitCommand(card)).toBeUndefined();
  expect(game.submitCommand({ ...card, targets: [target] })).toBeUndefined();
  const events = [...game.gameEvents];
  for (let i = 0; i < 6; i++) events.push(...finishTurn(game));
  applySeatEventsForTest(replica, game, target, events);
  actions.accept(game, replica.snapshot.events);
  expect(
    seatDraw(replica.snapshot, actions.store.getState(), target, undefined, undefined),
  ).toMatchObject({
    kind: "waiting",
    guohao: game.players[caster].guohao,
  });
});

it("同批摸牌后立即打出寻宝，旁观席先收到一次张数提示，再揭晓探宝结果", async () => {
  const game = makeEngine();
  finishSetup(game);
  const viewer = game.activeIndex;
  giveJinnang(game, 1 - viewer, []);
  setJinnangPiles(game, ["急行令", "寻宝"], []);
  armPhase(game, { turnPhase: "AwaitingDecision" });
  game.submitCommand({ type: "endDecision" });
  const events = [...game.gameEvents];
  expect(game.submitCommand({ type: "useJinnang", cardId: "寻宝" })).toBeUndefined();
  const batch = redactEvents(events.concat(game.gameEvents), viewer);
  const sink = createMemorySink();
  await present(extractBatchEvents(game, batch, undefined, viewer), sink);
  expect(
    sink.calls.filter(({ op }) => op === "handDraw" || op === "treasureExploration"),
  ).toMatchObject([
    { op: "handDraw", seat: 1 - viewer, count: 2, self: false },
    { op: "treasureExploration" },
  ]);
});

it("开局同批的起手锦囊静放，只有其后的摸牌飞入，未查看的牌在校准后不补亮", async () => {
  const game = makeEngine();
  finishSetup(game);
  const self = game.activeIndex;
  const batch = redactEvents(game.gameEvents, self);
  const hand = useFxStore.getState().handDraws;
  const idle = Promise.withResolvers<void>();
  const fx = new SnapshotEffects(
    () => game,
    () => self,
    idle.resolve,
  );
  useNetStore.getState().pushEventBatch(batch);
  fx.play([]);
  const visible = new Set([0, 1, 2]);
  expect(hand.reveal(visible)).toEqual([]);
  useFxStore.getState().alignCapitals();
  await idle.promise;
  expect(hand.reveal(visible)).toEqual([{ kind: "rack", handIndex: 2 }, { kind: "entry" }]);
  fx.resetEventFace();
  expect(hand.reveal(new Set([3]))).toEqual([]);
});

it("摸到最后一张同名牌时只飞向入口，先打出旧牌后按新牌位亮一次", async () => {
  const game = makeEngine();
  finishSetup(game);
  const first = game.activeIndex;
  const self = 1 - first;
  giveJinnang(game, first, []);
  giveJinnang(game, self, ["急行令", "急行令"]);
  setJinnangPiles(game, ["急行令"], []);
  armPhase(game, { activeIndex: first, turnPhase: "AwaitingDecision" });
  const hand = useFxStore.getState().handDraws;
  let idle = Promise.withResolvers<void>();
  const fx = new SnapshotEffects(
    () => game,
    () => self,
    () => idle.resolve(),
  );
  const play = (command: Parameters<typeof game.submitCommand>[0]) => {
    const before = seatReplicaForTest(game, self).snapshot;
    expect(game.submitCommand(command)).toBeUndefined();
    useNetStore.getState().pushEventBatch(redactEvents(game.gameEvents, self));
    fx.play(
      before.players.map(({ position }) => position),
      null,
      null,
      before,
    );
    return idle.promise;
  };
  const visible = new Set([0, 1]);
  await play({ type: "endDecision" });
  expect(hand.reveal(visible)).toEqual([{ kind: "entry" }]);
  idle = Promise.withResolvers<void>();
  await play({ type: "useJinnang", cardId: "急行令", handIndex: 0 });
  expect(hand.reveal(visible)).toEqual([{ kind: "glow", handIndex: 1 }]);
  expect(hand.reveal(visible)).toEqual([]);
});
