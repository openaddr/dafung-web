// 核对下行帧结构和上行分发的错误分类。发送失败由传输层处理。
import { describe, it, expect } from "bun:test";
import { createMemorySocketPair } from "@dafung/core/room/memory-transport";
import { RoomRegistry } from "@dafung/core/room/room";
import { MemoryRoomPersistence } from "@dafung/core/room/room-persistence";
import { SeatConnections } from "@dafung/core/room/seat-connections";
import {
  dispatchInbound,
  submissionMsg,
  type InboundOps,
  type PlayerSubmission,
  type ServerMsg,
} from "@dafung/core/protocol/wire";

const noCallOps: InboundOps = {
  submit: () => {
    throw new Error("无效上行不应触达房间");
  },
};
const noReply = {
  sendCommandResult: () => {
    throw new Error("解析失败不应发送座位回执");
  },
};

describe("座位提交与下行回执", () => {
  const submission: PlayerSubmission = {
    roomId: "ABCD",
    seat: 0,
    decisionPoint: "capital-step",
    submissionId: "confirm",
    cmd: { type: "pickCapital", tileIndex: 3 },
  };
  const autopilot: PlayerSubmission = {
    roomId: "ABCD",
    seat: 0,
    decisionPoint: "autopilot-step",
    submissionId: "enable-autopilot",
    cmd: { type: "setAutoPilot", on: true },
  };

  it("座位提交从编码到分发保留载荷和回执编号", async () => {
    const seen: unknown[] = [];
    const results: ServerMsg[] = [];
    const ops: InboundOps = {
      submit: async (input) => {
        seen.push(input);
        return { outcome: "accepted" };
      },
    };
    expect(
      await dispatchInbound(submissionMsg(submission, 8), ops, {
        sendCommandResult: (frame) => results.push(JSON.parse(frame)),
      }),
    ).toEqual({ ok: true, requestId: 8 });
    expect(
      await dispatchInbound(submissionMsg(autopilot, 9), ops, {
        sendCommandResult: (frame) => results.push(JSON.parse(frame)),
      }),
    ).toEqual({ ok: true, requestId: 9 });
    expect(results).toEqual([
      { type: "submissionResult", outcome: "accepted", submissionId: "confirm", requestId: 8 },
      {
        type: "submissionResult",
        outcome: "accepted",
        submissionId: "enable-autopilot",
        requestId: 9,
      },
    ]);
    expect(seen).toEqual([submission, autopilot]);
  });

  it("提交已受理后发送回执抛错，向传输层报告原错误", async () => {
    const failure = new Error("回执发送失败");
    await expect(
      dispatchInbound(
        submissionMsg(submission, 8),
        { submit: async () => ({ outcome: "accepted" }) },
        {
          sendCommandResult() {
            throw failure;
          },
        },
      ),
    ).rejects.toBe(failure);
  });

  it("保存失败的错误帧保留托管提交的请求号，解散通知标明原房间", async () => {
    const persistence = new MemoryRoomPersistence();
    const rooms = new RoomRegistry(persistence);
    const seats = new SeatConnections(rooms);
    const { room, token } = rooms.createRoom({ seatCount: 2, botIdx: new Set(), hostConfig: {} });
    const { roomId } = room;
    const { host, client } = createMemorySocketPair(0);
    const connection = seats.connect(roomId, 0, token, host);
    const frames: ServerMsg[] = [];
    client.onMessage((frame) => frames.push(JSON.parse(frame)));
    persistence.save = () => {
      throw new Error("房间保存失败");
    };
    await connection.receive(submissionMsg({ ...autopilot, roomId }, 9));
    seats.dismissRoom(roomId, token);
    expect(frames).toEqual([
      { type: "error", error: "房间保存失败", requestId: 9 },
      { type: "dismissed", roomId },
    ]);
  });

  it("badJson:JSON 解析失败归 badJson,ops 不被触达", async () => {
    const r = await dispatchInbound("not-json{", noCallOps, noReply);
    expect(r).toEqual({ ok: false, reason: "badJson", message: "bad json" });
  });

  it("unknownShape:形状不符逐字分类(缺字段/错类型/未知 type/非对象),缺省文案 + 可覆写", async () => {
    const shapes = [
      "{}",
      "null",
      "5",
      '"str"',
      "[]",
      JSON.stringify({ type: "bogus" }),
      JSON.stringify({ type: "cmd" }), // 缺 cmd
      JSON.stringify({ type: "cmd", cmd: null }),
      JSON.stringify({ type: "cmd", cmd: { type: "buyProperty" }, requestId: 3 }),
      JSON.stringify({
        type: "submit",
        submission: { ...submission, cmd: { type: "rollAndMove" } },
      }),
      JSON.stringify({ type: "pickCapital", tileIndex: 3 }), // 裸选都形状已退役
      submissionMsg({ ...submission, cmd: { type: "pickCapital", tileIndex: 1.5 } }),
      // decline 只用于诊断。不交易不带珍宝，出售时必须指定珍宝。
      ...[{ type: "decline" }, { type: "skip", treasureId: "hat-0" }, { type: "fair" }].map(
        (action) =>
          JSON.stringify({
            type: "submit",
            submission: { ...submission, cmd: { type: "resolveTreasureOwner", action } },
          }),
      ),
      JSON.stringify({ type: "autoPilot", on: true }), // 裸托管形状已退役
      JSON.stringify({
        type: "submit",
        submission: { ...autopilot, cmd: { type: "setAutoPilot", on: "yes" } },
      }),
    ];
    for (const raw of shapes) {
      expect(await dispatchInbound(raw, noCallOps, noReply)).toEqual({
        ok: false,
        reason: "unknownShape",
        message: "expected {type:'submit',submission:...}",
      });
    }
    // WS 面按房间状态覆写文案(对局未开始引导),分类不变
    const r = await dispatchInbound("{}", noCallOps, {
      ...noReply,
      unknownShapeText: "对局未开始",
    });
    expect(r).toEqual({ ok: false, reason: "unknownShape", message: "对局未开始" });
  });

  it("房间裁决抛错归入传输错误，保留关联请求", async () => {
    const reason = new TypeError("房间当前状态异常");
    const result = await dispatchInbound(
      submissionMsg(submission, 6),
      {
        submit: () => {
          throw reason;
        },
      },
      noReply,
    );
    expect(result).toEqual({
      ok: false,
      reason: "rejected",
      message: "房间当前状态异常",
      requestId: 6,
    });
  });
});
