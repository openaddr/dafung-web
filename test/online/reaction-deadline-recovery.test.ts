import { version } from "../../package.json";
import { LobbyApi } from "@dafung/core/protocol/lobby-api";
import { expect, it } from "bun:test";
import { startSeededRoomServer } from "./production-server";
import { armPhase, giveJinnang } from "@dafung/core/engine/planter";
import {
  submissionMsg,
  type EventBatchMsg,
  type PlayerSubmission,
  type SubmissionResultMsg,
} from "@dafung/core/protocol/wire";
import { RoomRegistry } from "@dafung/core/room/room";
import { FileRoomPersistence } from "../../apps/server/src/room-persistence";
import { OnlineClient } from "../../scripts/online-client";
import { startThreeSeatRoom } from "./room-capitals";

const WINDOW_MS = 60_000;
const WAIT_MS = 2_000;
const TEST_MS = 12_000;

async function waitUntil<T>(read: () => T | undefined, desc: string): Promise<T> {
  const expires = performance.now() + WAIT_MS;
  do {
    const result = read();
    if (result !== undefined) return result;
    await Bun.sleep(10);
  } while (performance.now() < expires);
  throw new Error(`等待超时: ${desc}`);
}

async function seedPlayingRoom(persistence: FileRoomPersistence) {
  const registry = new RoomRegistry(persistence, undefined, undefined, {
    clock: { setTimeout: () => 1, clearTimeout: () => {} },
  });
  const { engine, roomId, tokens } = await startThreeSeatRoom(registry);
  armPhase(engine, { phase: "Playing", turnPhase: "AwaitingJinnang", activeIndex: 0 });
  giveJinnang(engine, 0, ["横征暴敛", "识破诡计"]);
  giveJinnang(engine, 1, ["识破诡计", "火烧连营", "识破诡计"]);
  giveJinnang(engine, 2, ["识破诡计"]);
  persistence.save({ ...persistence.load(roomId)!, snapshot: engine.snapshot() });
  return { roomId, tokens };
}

function decisionPointOf(view: { decisionPoint: string | null }): string {
  if (view.decisionPoint === null) throw new Error("本席缺少决策点");
  return view.decisionPoint;
}

function submit(peer: OnlineClient, intent: PlayerSubmission): Promise<SubmissionResultMsg> {
  peer.sendRaw(submissionMsg(intent));
  return peer.waitFor<SubmissionResultMsg>(
    (message) =>
      message.type === "submissionResult" && message.submissionId === intent.submissionId,
    intent.submissionId,
    WAIT_MS,
  );
}

it.skipIf(!process.env.DAFUNG_SLOW)(
  "真实服务器重启沿用响应窗截止、已答与回执，无人连接时到期推进并独立计时下一窗",
  async () => {
    const openedAt = Date.now();
    const server = await startSeededRoomServer(
      ({ roomsDir }) => seedPlayingRoom(new FileRoomPersistence(roomsDir)),
      { reactionMs: WINDOW_MS, startedAt: openedAt },
    );
    const peers: OnlineClient[] = [];
    try {
      const { roomId, tokens } = server.fixture;
      const persistence = new FileRoomPersistence(server.roomsDir);
      const lobby = new LobbyApi(() => server.base, fetch, version);
      const checkHealth = async () => {
        expect((await fetch(`${server.base}/health`)).ok).toBe(true);
      };
      const restart = async (now: number) => {
        await server.restart(now);
        for (const peer of peers.splice(0)) peer.close();
        await checkHealth();
      };
      const setTime = async (now: number) => {
        expect(await server.setTime(now)).toBe(now);
      };
      const connect = async (seat: number) => {
        const peer = await OnlineClient.connect(
          lobby.wsUrl({ roomId, seatToken: tokens[seat] }, seat),
          { openTimeoutMs: WAIT_MS },
        );
        peers.push(peer);
        const snapshot = await peer.waitSnapshot(null, `座位 ${seat} 的原座摘要`, WAIT_MS);
        return { peer, snapshot };
      };

      await checkHealth();
      const actor = await connect(0);
      const first = await connect(1);
      const second = await connect(2);
      expect(
        await submit(actor.peer, {
          roomId,
          seat: 0,
          decisionPoint: decisionPointOf(actor.snapshot),
          submissionId: "横征暴敛",
          cmd: { type: "useJinnang", cardId: "横征暴敛", handIndex: 0 },
        }),
      ).toMatchObject({ outcome: "accepted" });
      const opened = (peer: OnlineClient) =>
        peer.waitFor<EventBatchMsg>(
          (message) =>
            message.type === "events" && message.events.some((e) => e.kind === "reactionOpened"),
          "横征暴敛开窗",
          WAIT_MS,
        );
      const firstWindow = await opened(first.peer);
      const secondWindow = await opened(second.peer);
      if (firstWindow.reactionTiming === undefined) throw new Error("开窗缺少计时");
      const { seq } = firstWindow.reactionTiming;
      expect(secondWindow.reactionTiming).toEqual({ seq, remainingMs: WINDOW_MS });

      const counter: PlayerSubmission = {
        roomId,
        seat: 1,
        decisionPoint: decisionPointOf(firstWindow),
        submissionId: "截止前识破",
        cmd: { type: "respondReaction", seat: 1, use: true, cardId: "识破诡计", handIndex: 2 },
      };
      const late: PlayerSubmission = {
        roomId,
        seat: 2,
        decisionPoint: decisionPointOf(secondWindow),
        submissionId: "原窗到期首次作答",
        cmd: { type: "respondReaction", seat: 2, use: false },
      };
      await setTime(openedAt + 10_000);
      const debugUrl = `${server.base}/room/debug?room=${roomId}`;
      const publicDebug = async () => {
        const response = await fetch(debugUrl);
        expect(response.ok).toBe(true);
        return response.json();
      };
      const beforeAnswer = await publicDebug();
      const receipt = await submit(first.peer, counter);
      expect(receipt).toMatchObject({ outcome: "accepted" });
      expect(receipt).not.toHaveProperty("logOffset");
      expect(await publicDebug()).toEqual(beforeAnswer);
      const answered = await first.peer.waitFor<EventBatchMsg>(
        (message) =>
          message.type === "events" && message.events.some((e) => e.kind === "reactionAnswered"),
        "先答席收到自己的应答",
        WAIT_MS,
      );
      expect(answered).toMatchObject({
        decisionPoint: null,
        reactionTiming: { seq, remainingMs: 50_000 },
      });

      await restart(openedAt + 20_000);
      const stillWaiting = await connect(2);
      expect(stillWaiting.snapshot.reactionTiming).toEqual({ seq, remainingMs: 40_000 });
      expect(stillWaiting.snapshot.decisionPoint).toBe(late.decisionPoint);
      expect(stillWaiting.snapshot.pendingReaction).toMatchObject({
        seq,
      });
      expect(stillWaiting.snapshot.pendingReaction?.answers).toEqual([]);
      const alreadyAnswered = await connect(1);
      expect(alreadyAnswered.snapshot.decisionPoint).toBeNull();
      expect(alreadyAnswered.snapshot.pendingReaction?.answers).toMatchObject([
        { seat: 1, use: true, handIndex: 2 },
      ]);

      // 原生回调仍在 40 秒之后。先把权威时钟拨到原截止，验证首次到达的应答。
      await setTime(openedAt + WINDOW_MS);
      const rejected = await submit(stillWaiting.peer, late);
      expect(rejected).toMatchObject({ outcome: "rejected", reason: "原响应窗已结束" });
      expect(await submit(alreadyAnswered.peer, counter)).toEqual(receipt);

      await restart(openedAt + WINDOW_MS + 5_000);
      await waitUntil(() => {
        const next = persistence.load(roomId)?.snapshot?.pendingReaction;
        return next != null && next.seq !== seq ? next.seq : undefined;
      }, "首次重连前超时处理已保存");

      const next = await connect(0);
      const witness = await connect(2);
      const afterCounter = await connect(1);
      if (next.snapshot.pendingReaction === null) throw new Error("超时后缺少反识破窗");
      const newSeq = next.snapshot.pendingReaction.seq;
      expect(newSeq).not.toBe(seq);
      expect(next.snapshot).toMatchObject({
        reactionTiming: { seq: newSeq, remainingMs: WINDOW_MS },
        pendingReaction: { answers: [], view: { cardId: "识破诡计", userSeat: 1 } },
      });
      expect(witness.snapshot.decisionPoint).toBeNull();
      expect(witness.snapshot.reactionTiming).toBeUndefined();
      expect(witness.snapshot.players[2].jinnangHand).toEqual(["识破诡计"]);
      expect(afterCounter.snapshot.players[1].jinnangHand).toEqual(["识破诡计", "火烧连营"]);
      expect(JSON.stringify(next.snapshot.log)).not.toContain("reactionRespond ");
      const responseAudit = persistence
        .load(roomId)!
        .snapshot!.log.filter((line) => line.detail.startsWith("reactionRespond "));
      expect(responseAudit.map((line) => line.detail)).toEqual([
        `reactionRespond seat=${next.snapshot.players[1].id} use=1 card=识破诡计`,
        `reactionRespond seat=${next.snapshot.players[2].id} use=0 card=-`,
      ]);
      expect(await submit(afterCounter.peer, counter)).toEqual(receipt);
      expect(await submit(witness.peer, late)).toEqual(rejected);
      expect(
        await submit(next.peer, {
          roomId,
          seat: 0,
          decisionPoint: decisionPointOf(next.snapshot),
          submissionId: "新窗不用",
          cmd: { type: "respondReaction", seat: 0, use: false },
        }),
      ).toMatchObject({ outcome: "accepted" });
    } finally {
      for (const peer of peers) peer.close();
      await server.close();
    }
  },
  TEST_MS,
);
