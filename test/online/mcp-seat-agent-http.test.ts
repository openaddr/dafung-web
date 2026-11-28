import { expect, it } from "bun:test";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { serveMcpPlayerHttp } from "../../scripts/mcp-player-http";
import { McpSeatClient, McpToolError, readMcpToolResult } from "../../scripts/mcp-seat-client";
import type { McpTestRoom } from "../../scripts/mcp-test-room";

function agent(url: URL, name: string) {
  const client = new Client({ name, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(url);
  return {
    client,
    connect: () => client.connect(transport),
    close: () => client.close(),
    async call<T>(name: string, args: Record<string, unknown>): Promise<T> {
      const response = await client.callTool({ name, arguments: args }, { timeout: 4_000 });
      return readMcpToolResult<T>(name, response);
    },
  };
}

function seatWaitIsBusy(error: unknown) {
  return error instanceof McpToolError && error.message === "wait_for_decision: 本席已有等待请求";
}

async function waitInFlight(
  client: Client,
  credentials: RoomSeatCredentials,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  // 同席的两次请求谁先到都可以。忙错误证明另一次已经进入等待。
  const attempts = Array.from({ length: 2 }, () => {
    const seat = new McpSeatClient(client, credentials, { timeout: 4_000 });
    return { seat, result: seat.waitForDecision(timeoutMs, signal) };
  });
  const busy = await Promise.race(
    attempts.map(async ({ result }, index) => {
      try {
        await result;
      } catch (error) {
        if (seatWaitIsBusy(error)) return index;
        throw error;
      }
      throw new Error("本席等待在并发检查前完成");
    }),
  );
  return attempts[1 - busy];
}

it("MCP 按本席抉择返回，另一席可以在等待期间完成选都", async () => {
  const http = await serveMcpPlayerHttp(0);
  const host = agent(http.url, "decision-host");
  const guest = agent(http.url, "decision-guest");
  try {
    await Promise.all([host.connect(), guest.connect()]);
    const { credentials: owner } = await host.call<{ credentials: RoomSeatCredentials }>(
      "create_room",
      { seats: 2, seed: 27, target: 3_900 },
    );
    const { credentials: visitor } = await guest.call<{ credentials: RoomSeatCredentials }>(
      "join_room",
      { roomId: owner.roomId },
    );
    await host.call("pick_map", { ...owner, mapId: "guanzhong" });
    await host.call("start_game", { ...owner });
    expect(await host.call("wait_for_decision", { ...owner, timeoutMs: 0 })).toMatchObject({
      status: "waiting",
    });

    const guestObservation = await guest.call<ReturnType<McpTestRoom["observe"]>>("observe_seat", {
      ...visitor,
    });
    const first = guestObservation.view?.capital?.options.find(({ available }) => available);
    if (first === undefined) throw new Error("客席缺少首个选都候选");
    const { result: hostWaiting } = await waitInFlight(host.client, owner, 2_000);
    await guest.call("act_as_seat", {
      ...visitor,
      intent: { type: "selectCapital", tileIndex: first.tileIndex },
      observedPoint: guestObservation.view?.decisionPoint,
    });
    expect(
      await guest.call("act_as_seat", { ...visitor, intent: { type: "confirm" } }),
    ).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    const hostReady = await hostWaiting;
    expect(hostReady).toMatchObject({
      status: "decision",
      decision: { seat: 0, decision: { kind: "pickCapital" } },
    });
    expect(await host.call("wait_for_decision", { ...owner, timeoutMs: 0 })).toMatchObject({
      status: "waiting",
    });

    const observation = await host.call<ReturnType<McpTestRoom["observe"]>>("observe_seat", {
      ...owner,
    });
    const choice = observation.view?.capital?.options.find(({ available }) => available);
    if (choice === undefined) throw new Error("房主缺少可以草选的都城");
    await host.call("act_as_seat", {
      ...owner,
      intent: { type: "selectCapital", tileIndex: choice.tileIndex },
      observedPoint: observation.view?.decisionPoint,
    });
    const afterDraft = await host.call("wait_for_decision", { ...owner, timeoutMs: 0 });
    expect(afterDraft).toMatchObject({
      status: "decision",
      decision: { decisionPoint: observation.view?.decisionPoint },
    });
    expect(afterDraft).not.toEqual(hostReady);
  } finally {
    await Promise.all([host.close(), guest.close(), http.close()]);
  }
});

it("MCP 等待有时限，可单次取消，并在断开后从原座恢复", async () => {
  const http = await serveMcpPlayerHttp(0);
  const host = agent(http.url, "wait-host");
  const resumed = agent(http.url, "wait-resumed");
  try {
    await Promise.all([host.connect(), resumed.connect()]);
    const { credentials } = await host.call<{ credentials: RoomSeatCredentials }>("create_room", {
      seats: 2,
      seed: 27,
    });

    const expiring = await waitInFlight(host.client, credentials, 250);
    expect(await expiring.result).toEqual({ status: "waiting" });

    const controller = new AbortController();
    const cancellable = await waitInFlight(host.client, credentials, 2_000, controller.signal);
    controller.abort(new Error("取消本次等待"));
    await expect(cancellable.result).rejects.toThrow("取消本次等待");
    // 客户端取消先完成时，下一请求可能先于取消消息到达服务端。
    const recoveryDeadline = performance.now() + 500;
    for (;;) {
      try {
        expect(await cancellable.seat.waitForDecision(0)).toEqual({ status: "waiting" });
        break;
      } catch (error) {
        if (!seatWaitIsBusy(error) || performance.now() >= recoveryDeadline) throw error;
      }
    }

    const disconnecting = await waitInFlight(host.client, credentials, 2_000);
    await host.call("disconnect_seat", credentials);
    await expect(disconnecting.result).rejects.toMatchObject({ status: 409 });
    const rejoined = await disconnecting.seat.reconnect(resumed.client);
    expect(rejoined.room.seats[credentials.seat].online).toBe(true);
    expect(await disconnecting.seat.waitForDecision(0)).toEqual({ status: "waiting" });
  } finally {
    await Promise.all([host.close(), resumed.close(), http.close()]);
  }
});
