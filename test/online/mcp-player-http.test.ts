import { expect, it } from "bun:test";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent, SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { PlayerSubmission, SubmissionResultMsg } from "@dafung/core/protocol/wire";
import type { LobbyView } from "@dafung/core/room/seat-projection";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { serveMcpPlayerHttp } from "../../scripts/mcp-player-http";

const timeout = { timeout: 3_000 };

type SeatView = Pick<
  SeatInteractionView<SeatSnapshot>,
  "capital" | "decisionPoint" | "jinnang" | "reaction"
> & {
  snapshot: Pick<SeatSnapshot, "phase" | "turnPhase" | "winner" | "winReason">;
};

interface Observation {
  room: LobbyView;
  nowMs: number;
  view: SeatView | null;
  events: readonly GameEvent[];
}

function session(url: URL) {
  const client = new Client({ name: "dafung-player-http-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(url);
  const request = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }, timeout);
  return {
    transport,
    connect: () => client.connect(transport, timeout),
    close: () => client.close(),
    request,
    async call<T>(name: string, args: Record<string, unknown>) {
      const result = await request(name, args);
      if (result.isError || result.structuredContent === undefined)
        throw new Error(`${name}: ${JSON.stringify(result.content)}`);
      return result.structuredContent as T;
    },
  };
}

function player(client: ReturnType<typeof session>, credentials: RoomSeatCredentials) {
  return {
    async observe() {
      const result = await client.call<Observation>("observe_seat", { ...credentials });
      const { view } = result;
      if (view === null) throw new Error(`座位 ${credentials.seat} 尚未收到开局摘要`);
      return { ...result, view };
    },
    act(intent: SeatIntent, observedPoint: string | null) {
      return client.call<{
        status: string;
        receipt?: SubmissionResultMsg;
        submission?: PlayerSubmission;
      }>("act_as_seat", { ...credentials, intent, observedPoint });
    },
    async submit(submission: PlayerSubmission) {
      const { receipt } = await client.call<{ receipt: SubmissionResultMsg }>("submit_as_seat", {
        ...credentials,
        submission,
      });
      return receipt;
    },
  };
}

async function chooseCapital(seat: ReturnType<typeof player>) {
  const { view } = await seat.observe();
  const candidate = view.capital?.options.find(({ available }) => available);
  if (candidate === undefined || view.decisionPoint === null)
    throw new Error("缺少本席选都候选或决策点");
  await seat.act({ type: "selectCapital", tileIndex: candidate.tileIndex }, view.decisionPoint);
  const { submission, receipt } = await seat.act({ type: "confirm" }, view.decisionPoint);
  if (submission === undefined || receipt === undefined) throw new Error("选都缺少提交或回执");
  expect(receipt.outcome).toBe("accepted");
  return { submission, receipt };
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
      seed: 27,
      target: 3900,
    });
    const { roomId } = hostCredentials;
    const { credentials: guestCredentials } = await guestClient.call<{
      credentials: RoomSeatCredentials;
    }>("join_room", { roomId });
    expect(guestCredentials).toMatchObject({ roomId, seat: 1 });
    await hostClient.call("pick_map", { ...hostCredentials, mapId: "guanzhong" });
    await hostClient.call("start_game", { ...hostCredentials });
    const host = player(hostClient, hostCredentials);
    const capital = await chooseCapital(player(guestClient, guestCredentials));
    expect(await host.submit(capital.submission)).toMatchObject({
      outcome: "rejected",
      reasonCode: "wrongSeat",
    });

    await guestClient.transport.terminateSession();
    await guestClient.close();
    const closedSession = await fetch(http.url, {
      headers: { "Mcp-Session-Id": guestSessionId, Accept: "text/event-stream" },
    });
    expect(closedSession.status).toBe(404);
    expect((await host.observe()).room.seats[1].online).toBe(false);

    await resumedClient.connect();
    expect(resumedClient.transport.sessionId).not.toBe(guestSessionId);
    expect(await resumedClient.request("observe_seat", { ...guestCredentials })).toMatchObject({
      isError: true,
      structuredContent: { status: 409 },
    });
    await chooseCapital(host);
    expect(
      await resumedClient.request("reconnect_seat", {
        ...guestCredentials,
        seatToken: hostCredentials.seatToken,
      }),
    ).toMatchObject({ isError: true, structuredContent: { status: 401 } });
    await resumedClient.call("reconnect_seat", { ...guestCredentials });
    const guest = player(resumedClient, guestCredentials);
    const { view: opening } = await guest.observe();
    const levy = opening.jinnang?.options.find(
      ({ id, available }) => id === "横征暴敛" && available,
    );
    if (levy?.handIndex === undefined || opening.decisionPoint === null)
      throw new Error("缺少客席首回合出牌决策");
    const { requestId: _requestId, ...originalReceipt } = capital.receipt;
    expect(await guest.submit(capital.submission)).toEqual(originalReceipt);

    await guest.act({ type: "selectCard", handIndex: levy.handIndex }, opening.decisionPoint);
    expect(await guest.act({ type: "confirm" }, opening.decisionPoint)).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    const { view: responding, nowMs } = await host.observe();
    expect(responding.reaction).toMatchObject({
      kind: "jinnang",
      canRespond: true,
      playable: [{ cardId: "识破诡计" }],
    });
    const deadlineAt = responding.reaction?.deadlineAt;
    if (deadlineAt === null || deadlineAt === undefined) throw new Error("反应窗缺少限期");
    expect(
      await resumedClient.request("advance_room_clock", {
        roomId,
        clockToken: guestCredentials.seatToken,
        ms: deadlineAt - nowMs,
      }),
    ).toMatchObject({ isError: true, structuredContent: { status: 403 } });
    const advance = (ms: number) =>
      hostClient.call("advance_room_clock", { roomId, clockToken, ms });
    await advance(deadlineAt - nowMs - 1);
    expect((await host.observe()).view.reaction).toMatchObject({ canRespond: true, deadlineAt });
    await advance(1);
    const { view: afterReaction, events } = await guest.observe();
    expect(afterReaction.reaction).toBeNull();
    expect(events.find(({ kind }) => kind === "reactionAnswered")).toMatchObject({
      seat: 0,
      use: false,
    });

    expect(await guest.act({ type: "pass" }, afterReaction.decisionPoint)).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    await advance(AUTO_ROLL_DELAY_MS - 1);
    expect((await guest.observe()).view.snapshot.turnPhase).toBe("Roll");
    await advance(1);
    const { view: landing } = await guest.observe();
    expect(
      await guest.act({ type: "chooseLand", command: "buyProperty" }, landing.decisionPoint),
    ).toMatchObject({ receipt: { outcome: "accepted" } });

    const guestEnd = await guest.observe();
    expect(guestEnd.events.find(({ kind }) => kind === "propertyBought")).toMatchObject({
      propertyId: "prop-jiange",
      seat: 1,
    });
    for (const { view } of [await host.observe(), guestEnd]) {
      expect(view.snapshot).toMatchObject({
        phase: "GameOver",
        winner: "p0",
        winReason: "TargetNetWorth",
      });
    }

    await hostClient.call("reconnect_seat", { ...guestCredentials });
    await guest.observe();
    await resumedClient.transport.terminateSession();
    expect((await host.observe()).room.seats[1].online).toBe(true);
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
