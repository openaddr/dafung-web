// wire 协议编解码单源(#429)单测:锁消息形状 + 错误分类。
// 守卫两条契约:①下行构造函数产出的线上形状逐字固定(收编自 server.ts/room.ts 双写);
// ②上行 dispatch 的错误回报是返回值的一部分(badJson/unknownShape/rejected 三类),
// 发送失败单独交给传输层处理。
import { describe, it, expect } from "bun:test";
import type { SeatProgress } from "@dafung/core/protocol/seat-record";
import type { GameEvent } from "@dafung/core/engine/game-events";
import {
  dispatchInbound,
  dismissedMsg,
  encodeDownlink,
  errorMsg,
  eventsMsg,
  submissionMsg,
  type InboundOps,
  type PlayerSubmission,
  type ServerMsg,
} from "@dafung/core/protocol/wire";

/** 任意合法形状事件(事件载荷透传,编解码不关心词汇表——core GameEvent 为准)。 */
function sampleEvent(): GameEvent {
  return {
    kind: "capitalSelected",
    offeredCapitals: [0, 1, 4],
    seat: 2,
    round: 0,
    turn: 0,
    tileIndex: 0,
    propertyId: "prop-changan",
    cost: 2000,
    holding: {
      propertyId: "prop-changan",
      group: "a",
      level: 1,
      defense: 40,
      burning: null,
      damageRanking: [],
    },
  };
}

const progress: SeatProgress = {
  phase: "Setup",
  setupPhase: "PickCapital",
  turnPhase: "Roll",
  decisionOwner: 0,
  currentSetupPlayerIndex: 1,
  currentDraftIndex: 1,
  offeredCapitals: [2, 3],
  pendingLand: null,
  pendingDebt: null,
  treasureVisitor: null,
  lastLandOutcome: null,
};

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

describe("wire 下行构造(#429 形状单源)", () => {
  it("events/error/dismissed 三构造:JSON 文本解出即线上形状", () => {
    const ev = sampleEvent();
    expect(JSON.parse(eventsMsg([ev], progress))).toEqual({
      type: "events",
      events: [ev],
      progress,
      decisionPoint: null,
    });
    expect(JSON.parse(errorMsg("非法命令"))).toEqual({ type: "error", error: "非法命令" });
    expect(JSON.parse(dismissedMsg("ABCD"))).toEqual({ type: "dismissed", roomId: "ABCD" });
  });

  it("encodeDownlink:任意 ServerMsg 成员原样序列化(lobby/snapshot 由 seat-projection 产出,编解码只管封装)", () => {
    const msg: ServerMsg = { type: "dismissed", roomId: "XYZ" };
    expect(JSON.parse(encodeDownlink(msg))).toEqual({ type: "dismissed", roomId: "XYZ" });
    const batch: ServerMsg = {
      type: "events",
      events: [sampleEvent()],
      progress,
      decisionPoint: null,
    };
    expect(JSON.parse(encodeDownlink(batch))).toEqual(batch);
  });
});

describe("wire 上行 dispatch(#429 错误回报=返回值)", () => {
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

  it("托管提交保存失败保留诊断请求号", async () => {
    expect(
      await dispatchInbound(
        submissionMsg(autopilot, 9),
        { submit: () => Promise.reject(new Error("房间保存失败")) },
        noReply,
      ),
    ).toEqual({
      ok: false,
      reason: "rejected",
      message: "房间保存失败",
      requestId: 9,
    });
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
