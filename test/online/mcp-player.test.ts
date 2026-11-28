import { expect, it } from "bun:test";
import { join } from "node:path";
import type { GameEvent } from "@dafung/core/engine/game-events";
import { AUTO_ROLL_DELAY_MS } from "@dafung/core/engine/timings";
import type { RoomSeatCredentials } from "@dafung/core/protocol/lobby-api";
import type { SeatIntent, SeatInteractionView } from "@dafung/core/protocol/seat-interaction";
import type { SeatSnapshot } from "@dafung/core/protocol/seat-record";
import type { PlayerSubmission, SubmissionResultMsg } from "@dafung/core/protocol/wire";
import type { LobbyView } from "@dafung/core/room/seat-projection";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { HeadlessPlayer } from "../../scripts/headless-player";

interface Observation {
  room: LobbyView;
  view: SeatInteractionView<Omit<SeatSnapshot, "events">> | null;
  events: GameEvent[];
  details?: HeadlessPlayer["queries"];
}

it("MCP 经原座鉴权、意图、回执和测试房时钟从建房打到真实终局", async () => {
  const root = join(import.meta.dir, "..", "..");
  const mcp = new Client({ name: "dafung-player-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "scripts", "mcp-player.ts")],
    cwd: root,
  });
  const protocolErrors: Error[] = [];
  mcp.onerror = (error) => protocolErrors.push(error);
  const timeout = { timeout: 3_000 };
  async function call<T>(name: string, args: Record<string, unknown>) {
    const response = await mcp.callTool({ name, arguments: args }, timeout);
    if (response.isError || response.structuredContent === undefined)
      throw new Error(`${name}: ${JSON.stringify(response.content)}`);
    return response.structuredContent as T;
  }
  async function observe(credentials: RoomSeatCredentials, details = false) {
    const result = await call<Observation>("observe_seat", { ...credentials, details });
    const { view } = result;
    if (view === null) throw new Error(`座位 ${credentials.seat} 未收到开局摘要`);
    return { ...result, view };
  }
  function act(credentials: RoomSeatCredentials, intent: SeatIntent, observedPoint: string | null) {
    return call<{ status: string; receipt?: SubmissionResultMsg; submission?: PlayerSubmission }>(
      "act_as_seat",
      { ...credentials, intent, observedPoint },
    );
  }
  async function submit(credentials: RoomSeatCredentials, submission: PlayerSubmission) {
    const { receipt } = await call<{ receipt: SubmissionResultMsg }>("submit_as_seat", {
      ...credentials,
      submission,
    });
    return receipt;
  }

  try {
    await mcp.connect(transport, timeout);
    const { tools } = await mcp.listTools({}, timeout);
    expect(tools.map(({ name }) => name)).toContain("act_as_seat");
    expect(await call("list_maps", {})).toMatchObject({
      maps: expect.arrayContaining([expect.objectContaining({ id: "guanzhong" })]),
    });
    const { credentials: host, clockToken } = await call<{
      credentials: RoomSeatCredentials;
      clockToken: string;
    }>("create_room", { seats: 2, seed: 22, target: 3900 });
    const { roomId } = host;
    const { credentials: guest } = await call<{ credentials: RoomSeatCredentials }>("join_room", {
      roomId,
    });
    const players = [host, guest];
    expect(await call("observe_seat", { ...host })).toMatchObject({
      room: { roomId, host: 0, started: false, mapId: null },
      view: null,
    });
    const notHost = await mcp.callTool(
      {
        name: "pick_map",
        arguments: { ...guest, mapId: "guanzhong" },
      },
      timeout,
    );
    expect(notHost).toMatchObject({ isError: true, structuredContent: { status: 403 } });
    await call("pick_map", { ...host, mapId: "guanzhong" });
    await call("start_game", { ...host });

    for (let index = 0; index < players.length; index++) {
      const { view } = await observe(host);
      const seat = view.snapshot.currentSetupPlayerIndex;
      const actor = players[seat];
      const observer = players[1 - seat];
      const { view: before } = await observe(actor);
      const { decisionPoint, capital } = before;
      const candidate = capital?.options.find(({ available }) => available);
      if (decisionPoint === null || candidate === undefined) throw new Error("缺少本席选都授权");
      const { view: others } = await observe(observer);
      expect(others).toMatchObject({ decisionPoint: null, interactive: false, capital: null });
      expect(others.decisionOptions).toBeUndefined();
      expect(others.snapshot.players[seat].jinnangHand).toEqual([]);
      expect(others.snapshot).not.toHaveProperty("rngState");
      expect(others.snapshot).not.toHaveProperty("treasureDeck");
      expect(
        await act(actor, { type: "selectCapital", tileIndex: candidate.tileIndex }, decisionPoint),
      ).toEqual({
        status: "draft",
      });
      expect((await observe(actor)).view.capital).toMatchObject({
        selectedOption: { tileIndex: candidate.tileIndex },
        canConfirm: true,
      });
      const result = await act(actor, { type: "confirm" }, decisionPoint);
      expect(result).toMatchObject({ status: "submitted", receipt: { outcome: "accepted" } });
      if (result.submission === undefined || result.receipt === undefined)
        throw new Error("确认选都缺少原提交或回执");
      expect((await observe(observer)).view.snapshot.players[seat]).toMatchObject({
        capitalIndex: candidate.tileIndex,
        position: candidate.tileIndex,
      });
      if (index === 0) {
        expect(await submit(observer, result.submission)).toMatchObject({
          outcome: "rejected",
          reasonCode: "wrongSeat",
        });
        expect(
          await submit(actor, { ...result.submission, submissionId: "late-capital" }),
        ).toMatchObject({
          outcome: "rejected",
          reasonCode: "staleDecisionPoint",
        });
        const current = await observe(actor);
        await call("disconnect_seat", { ...actor });
        const wrongToken = await mcp.callTool(
          {
            name: "reconnect_seat",
            arguments: { ...actor, seatToken: observer.seatToken },
          },
          timeout,
        );
        expect(wrongToken).toMatchObject({ isError: true, structuredContent: { status: 401 } });
        await call("reconnect_seat", { ...actor });
        expect((await observe(actor)).view.snapshot.players[seat].cash).toBe(
          current.view.snapshot.players[seat].cash,
        );
        const { requestId: _requestId, ...originalReceipt } = result.receipt;
        expect(await submit(actor, result.submission)).toEqual(originalReceipt);
        expect((await observe(actor)).view.snapshot.players[seat].cash).toBe(
          current.view.snapshot.players[seat].cash,
        );
      }
    }

    const { view: opening } = await observe(guest);
    const levy = opening.jinnang?.options.find(({ id }) => id === "横征暴敛");
    if (levy?.handIndex === undefined) throw new Error("种子 22 的首动席缺少横征暴敛");
    const activeHandCount = opening.snapshot.players[1].jinnangHand.length;
    const cash = opening.snapshot.players.map((p) => p.cash);
    expect((await observe(host)).view.snapshot.players[1]).toMatchObject({
      jinnangHand: [],
      jinnangHandCount: activeHandCount,
    });
    await act(guest, { type: "selectCard", handIndex: levy.handIndex }, opening.decisionPoint);
    expect(await act(guest, { type: "confirm" }, opening.decisionPoint)).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    const { view: afterLevy } = await observe(guest);
    expect(afterLevy.snapshot.players.map((p) => p.cash)).toEqual([cash[0] - 200, cash[1] + 200]);
    expect(afterLevy.snapshot.players[1].jinnangHand).toHaveLength(activeHandCount - 1);
    expect(await act(guest, { type: "pass" }, afterLevy.decisionPoint)).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    const deniedClock = await mcp.callTool(
      {
        name: "advance_room_clock",
        arguments: { roomId, clockToken: guest.seatToken, ms: AUTO_ROLL_DELAY_MS },
      },
      timeout,
    );
    expect(deniedClock).toMatchObject({ isError: true, structuredContent: { status: 403 } });
    await call("advance_room_clock", { roomId, clockToken, ms: AUTO_ROLL_DELAY_MS - 1 });
    expect((await observe(guest)).view.snapshot.turnPhase).toBe("Roll");
    await call("advance_room_clock", { roomId, clockToken, ms: 1 });
    const { view: landing, events } = await observe(guest);
    expect(events.find(({ kind }) => kind === "marchArrived")).toMatchObject({
      seat: 1,
      tileIndex: 21,
      path: { landIndex: 21 },
    });
    expect(landing.snapshot.lastLandOutcomeProperty).toBe("prop-chibi");
    expect(landing.decisionOptions).toMatchObject({
      kind: "landDecision",
      options: expect.arrayContaining([
        { command: "buyProperty", label: expect.any(String), cost: 3000, available: true },
      ]),
    });
    expect((await observe(host)).view.decisionOptions).toBeUndefined();
    expect(
      await act(guest, { type: "chooseLand", command: "buyProperty" }, landing.decisionPoint),
    ).toMatchObject({
      receipt: { outcome: "accepted" },
    });
    for (const observer of players) {
      const end = await observe(observer, true);
      expect(end.view.snapshot).toMatchObject({
        phase: "GameOver",
        winner: "p0",
        winReason: "TargetNetWorth",
      });
      expect(end.view.snapshot.players[0].netWorth).toBe(3900);
      expect(end.events.find(({ kind }) => kind === "gameOver")).toMatchObject({
        seat: 0,
        reason: "TargetNetWorth",
      });
      expect(end.details?.board.cities[21].owner).toMatchObject({ seat: 1, level: 1, defense: 40 });
    }
    expect(protocolErrors).toEqual([]);
  } finally {
    await mcp.close();
  }
}, 10_000);
