import { expect, it } from "bun:test";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SubmissionResultMsg } from "@dafung/core/protocol/wire";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MAP } from "../../scripts/engine-helpers";
import { serveMcpPlayerHttp } from "../../scripts/mcp-player-http";
import {
  McpSeatClient,
  readMcpToolResult,
  type McpSeatIntentResult,
} from "../../scripts/mcp-seat-client";

const timeout = { timeout: 3_000 };

function session(url: URL) {
  const client = new Client({ name: "dafung-player-http-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(url);
  const request = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }, timeout);
  return {
    client,
    transport,
    connect: () => client.connect(transport, timeout),
    close: () => client.close(),
    async call<T>(name: string, args: Record<string, unknown>) {
      return readMcpToolResult<T>(name, await request(name, args));
    },
  };
}

async function observe(seat: McpSeatClient) {
  const result = await seat.observe();
  const { view } = result;
  if (view === null) throw new Error("座位尚未收到开局摘要");
  return { ...result, view };
}

async function chooseCapital(seat: McpSeatClient) {
  const { view } = await observe(seat);
  const candidate = view.capital?.options.find(({ available }) => available);
  if (candidate === undefined || view.decisionPoint === null)
    throw new Error("缺少本席选都候选或决策点");
  await seat.act({ type: "selectCapital", tileIndex: candidate.tileIndex }, view.decisionPoint);
  const result = await seat.act({ type: "confirm" }, view.decisionPoint);
  if (result.status !== "submitted") throw new Error("选都缺少提交或回执");
  expect(result.receipt.outcome).toBe("accepted");
  return result;
}

it("两个独立 HTTP 会话原座重连后继续对局，由测试时钟推进反应超时、起摇和终局", async () => {
  const http = await serveMcpPlayerHttp(0);
  const hostClient = session(http.url);
  const guestClient = session(http.url);
  const resumedClient = session(http.url);
  try {
    await Promise.all([hostClient.connect(), guestClient.connect()]);
    const guestSessionId = guestClient.transport.sessionId;
    if (guestSessionId === undefined) throw new Error("客席未建立 MCP 会话");
    expect(hostClient.transport.sessionId).toBeString();
    expect(hostClient.transport.sessionId).not.toBe(guestSessionId);
    const { credentials: hostCredentials, clockToken } = await hostClient.call<{
      credentials: RoomSeatCredentials;
      clockToken: string;
    }>("create_room", {
      seats: 2,
      seed: 107_571,
      target: 3900,
    });
    const { roomId } = hostCredentials;
    const { credentials: guestCredentials } = await guestClient.call<{
      credentials: RoomSeatCredentials;
    }>("join_room", { roomId });
    expect(guestCredentials).toMatchObject({ roomId, seat: 1 });
    await hostClient.call("pick_map", { ...hostCredentials, mapId: "guanzhong" });
    await hostClient.call("start_game", { ...hostCredentials });
    const host = new McpSeatClient(hostClient.client, hostCredentials, timeout);
    const guest = new McpSeatClient(guestClient.client, guestCredentials, timeout);
    const capital = await chooseCapital(guest);
    const { submissionId } = capital.submission;
    const beforeDisconnect = await observe(guest);
    const map = await guest.readMap();
    expect(map.map(({ tile }) => tile.propertyId)).toEqual(
      MAP.board.tiles.map(({ propertyId }) => propertyId),
    );
    expect(map[0]).not.toHaveProperty("owner");
    const { receipt: foreign } = await hostClient.call<{ receipt: SubmissionResultMsg }>(
      "submit_as_seat",
      { ...hostCredentials, submission: capital.submission },
    );
    expect(foreign).toMatchObject({ outcome: "rejected", reasonCode: "wrongSeat" });

    await guestClient.transport.terminateSession();
    await guestClient.close();
    expect(await guest.readMap()).toEqual(map);
    const closedSession = await fetch(http.url, {
      headers: { "Mcp-Session-Id": guestSessionId, Accept: "text/event-stream" },
    });
    expect(closedSession.status).toBe(404);
    expect((await observe(host)).room.seats[1].online).toBe(false);

    await resumedClient.connect();
    expect(resumedClient.transport.sessionId).not.toBe(guestSessionId);
    await expect(resumedClient.call("observe_seat", { ...guestCredentials })).rejects.toMatchObject(
      { status: 409 },
    );
    await chooseCapital(host);
    await expect(
      resumedClient.call("reconnect_seat", {
        ...guestCredentials,
        seatToken: hostCredentials.seatToken,
      }),
    ).rejects.toMatchObject({ status: 401 });
    const lostReply = new Error("MCP 回包在送达座位客户端之前丢失");
    let dropLandReply = false;
    let lostSubmissionId: string | undefined;
    let landAttempts = 0;
    const rejoined = await guest.reconnect({
      async callTool(request, options) {
        const reply = await resumedClient.client.callTool(request, options);
        if (dropLandReply && request.name === "act_as_seat") {
          landAttempts++;
          if (landAttempts === 1) {
            const result = readMcpToolResult<McpSeatIntentResult>(request.name, reply);
            if (result.status !== "submitted") throw new Error("服务端未生成购城提交");
            lostSubmissionId = result.submission.submissionId;
            throw lostReply;
          }
        }
        return reply;
      },
    });
    expect(rejoined.eventCursor).not.toBe(beforeDisconnect.eventCursor);
    expect(rejoined.events).toEqual([]);
    expect(rejoined.eventGap).toBeNull();
    const { view: opening } = rejoined;
    if (opening === null) throw new Error("客席重连缺少开局摘要");
    // 种子 107571 首动席走五步，按选定都城预先确定落点。
    const from = opening.snapshot.players[1].capitalIndex;
    const destination = map[(from + 5) % map.length].tile;
    const levy = opening.jinnang?.options.find(
      ({ id, available }) => id === "横征暴敛" && available,
    );
    if (levy?.handIndex === undefined || opening.decisionPoint === null)
      throw new Error("缺少客席首回合出牌决策");
    const { hand } = await guest.readSeatDetails();
    expect(hand?.[levy.handIndex]).toBe("横征暴敛");
    const { requestId: _requestId, ...originalReceipt } = capital.receipt;
    expect(await guest.retrySubmission(submissionId)).toEqual(originalReceipt);
    expect((await observe(guest)).view.snapshot.players[1].cash).toBe(
      opening.snapshot.players[1].cash,
    );

    await guest.act({ type: "selectCard", handIndex: levy.handIndex }, opening.decisionPoint);
    expect(await guest.act({ type: "confirm" }, opening.decisionPoint)).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    const { view: responding, nowMs } = await observe(host);
    expect(responding.reaction).toMatchObject({
      kind: "jinnang",
      canRespond: true,
      playable: [{ cardId: "识破诡计" }],
    });
    const deadlineAt = responding.reaction?.deadlineAt;
    if (deadlineAt === null || deadlineAt === undefined) throw new Error("反应窗缺少限期");
    const autopilot = responding.autopilot;
    if (autopilot === undefined) throw new Error("反应席缺少托管权限");
    expect(await host.waitForDecision(0)).toMatchObject({
      status: "decision",
      decision: {
        decisionPoint: responding.decisionPoint,
        decision: { kind: "respondReaction", deadlineAt },
      },
    });
    await expect(
      resumedClient.call("advance_room_clock", {
        roomId,
        clockToken: guestCredentials.seatToken,
        ms: deadlineAt - nowMs,
      }),
    ).rejects.toMatchObject({ status: 403 });
    const advance = (ms: number) =>
      hostClient.call("advance_room_clock", { roomId, clockToken, ms });
    await advance(deadlineAt - nowMs - 1);
    expect((await observe(host)).view.reaction).toMatchObject({ canRespond: true, deadlineAt });
    await advance(1);
    expect(await host.waitForDecision(0)).toEqual({
      status: "notice",
      permissions: { decisionPoint: null, autopilot },
    });
    expect(await host.waitForDecision(0)).toEqual({ status: "waiting" });
    const { view: afterReaction, events } = await observe(guest);
    expect(afterReaction.reaction).toBeNull();
    expect(events.find(({ kind }) => kind === "reactionAnswered")).toMatchObject({
      seat: null,
      spentCards: [],
    });

    expect(await guest.act({ type: "pass" }, afterReaction.decisionPoint)).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    await advance(AUTO_ROLL_DELAY_MS - 1);
    expect((await observe(guest)).view.snapshot.turnPhase).toBe("Roll");
    await advance(1);
    const { view: landing } = await observe(guest);
    expect(landing.snapshot.players[1].position).toBe(destination.index);
    dropLandReply = true;
    await expect(
      guest.act({ type: "chooseLand", command: "buyProperty" }, landing.decisionPoint),
    ).rejects.toBe(lostReply);
    expect(landAttempts).toBe(1);
    if (lostSubmissionId === undefined) throw new Error("服务端未生成购城提交");
    await expect(guest.retrySubmission(lostSubmissionId)).rejects.toThrow("未保存原提交");

    const guestEnd = await observe(guest);
    expect(guestEnd.events.find(({ kind }) => kind === "propertyBought")).toMatchObject({
      propertyId: destination.propertyId,
      seat: 1,
    });
    const { board } = await guest.readBoard();
    expect(board.cities[destination.index].owner?.seat).toBe(1);
    for (const { view } of [await observe(host), guestEnd]) {
      expect(view.snapshot).toMatchObject({
        phase: "GameOver",
        winner: "p0",
        winReason: "TargetNetWorth",
      });
    }
    if (!("logOffset" in originalReceipt)) throw new Error("选都回执缺少日志行号");
    const log = await guest.readReceiptLog(submissionId);
    expect(log.offset).toBe(originalReceipt.logOffset);
    expect(log.entries).toHaveLength(8);
    expect(log.entries[0]).toMatchObject({ offset: originalReceipt.logOffset, category: "cmd" });
    expect(log.entries[0]).not.toHaveProperty("detail");

    await hostClient.call("reconnect_seat", { ...guestCredentials });
    const newStream = await observe(guest);
    expect(newStream.eventGap).toEqual({
      reasonCode: "eventCursorExpired",
      afterCursor: guestEnd.eventCursor,
      resumedAtCursor: newStream.eventFromCursor,
    });
    await resumedClient.transport.terminateSession();
    expect((await observe(host)).room.seats[1].online).toBe(true);
  } finally {
    await Promise.all([
      hostClient.close(),
      guestClient.close(),
      resumedClient.close(),
      http.close(),
    ]);
  }
}, 10_000);

it("MCP HTTP 拒绝非本机 Host 与 Origin", async () => {
  const http = await serveMcpPlayerHttp(0);
  try {
    const foreignHost = await fetch(http.url, { headers: { Host: "other.example" } });
    expect(foreignHost.status).toBe(403);
    const foreignOrigin = await fetch(http.url, {
      headers: { Origin: "https://other.example" },
    });
    expect(foreignOrigin.status).toBe(403);
  } finally {
    await http.close();
  }
});
