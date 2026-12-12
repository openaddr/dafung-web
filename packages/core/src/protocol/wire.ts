// 单机与联机共用的 JSON 协议。上行解析与提交异常由 InboundResult 报告，
// 已完成的裁决经 submissionResult 交还发起者。发送异常交给连接处理。
import type { ChooseRoundSkill } from "../engine/round-skill-draft";
import type { RoundSkillDecision } from "../room/round-skill-decisions";
import type { ChoiceOption } from "../engine/choices";
import type { GameEvent } from "../engine/game-events";
import type { PendingActiveSkill, PendingJinnang } from "../engine/jinnang-execution";
import type { LogEvent } from "../engine/model";
import type { SkillSwapAnswer } from "../engine/skill-swap";
import type { SkillSwapDecision } from "../room/skill-swap-decisions";
import type { CapitalOption } from "../engine/setup-flow";
import type { ActiveSkillCommand } from "../room/active-skill-decisions";
import type { BankruptcyDecision, BankruptcyDecisionCommand } from "../room/bankruptcy-decisions";
import {
  isLandDecisionCommand,
  type LandDecision,
  type LandDecisionCommand,
} from "../room/land-decisions";
import type { LobbyView } from "../room/seat-projection";
import type { TreasureDecision, TreasureOwnerCommand } from "../room/treasure-decisions";
import type { ReactionDecision } from "./reaction-choices";
import type {
  SeatDecisionDetails,
  SeatProgress,
  SeatReactionAnswer,
  SeatSummary,
} from "./seat-record";

export type { CapitalOption } from "../engine/setup-flow";
export {
  isLandDecisionCommand,
  type LandDecisionCommand,
  type LandDecisionOption,
} from "../room/land-decisions";

export type AutopilotCommand = { type: "setAutoPilot"; on: boolean };

export type PlayerCommand =
  | { type: "pickCapital"; tileIndex: number }
  | {
      type: "useJinnang";
      cardId: string | null;
      handIndex?: number;
      targets?: number[];
      cancel?: boolean;
    }
  | ChooseRoundSkill
  | ({ type: "respondReaction" } & SeatReactionAnswer)
  | ({ type: "resolveSkillSwap" } & SkillSwapAnswer)
  | LandDecisionCommand
  | TreasureOwnerCommand
  | BankruptcyDecisionCommand
  | ActiveSkillCommand
  | AutopilotCommand;

/** 一次玩家提交始终携带首次操作时的座位和决策点。requestId 仅用于单次传输诊断。 */
export interface PlayerSubmission {
  roomId: string;
  seat: number;
  submissionId: string;
  decisionPoint: string;
  cmd: PlayerCommand;
}

/** 没有公开日志行的操作仍有受理回执。 */
type AcceptedCommand = { outcome: "accepted" } | { outcome: "accepted"; logOffset: number };

export interface PlayerSubmissionRejection {
  outcome: "rejected";
  reason: string;
  reasonCode:
    | "wrongSeat"
    | "staleDecisionPoint"
    | "invalidCandidate"
    | "insufficientFunds"
    | "submissionIdConflict";
}

export type PlayerSubmissionResult = AcceptedCommand | PlayerSubmissionRejection;

export type SubmissionResultMsg = {
  type: "submissionResult";
  submissionId: string;
  requestId?: number;
} & PlayerSubmissionResult;

// ──────────────────────────── 上行:union + 编码 ────────────────────────────
export interface InboundMsg {
  type: "submit";
  submission: PlayerSubmission;
  requestId?: number;
}

/** 上行编码(客户端发送端单源;手写判别字面量 = 双写复辟)。 */
export function submissionMsg(submission: PlayerSubmission, requestId?: number): string {
  return JSON.stringify({ type: "submit", submission, requestId });
}

// ──────────────────────────── 下行:union + 构造 ────────────────────────────
export type JinnangDecisionOptions = {
  kind: "playJinnang";
  choices: readonly ChoiceOption[];
  pendingJinnang: PendingJinnang | null;
  pendingSkill: PendingActiveSkill | null;
};

export type DecisionOptions =
  | { kind: "pickCapital"; options: readonly CapitalOption[] }
  | JinnangDecisionOptions
  | SkillSwapDecision
  | LandDecision
  | TreasureDecision
  | BankruptcyDecision
  | ReactionDecision
  | RoundSkillDecision;

/** 仅对有权切换托管的本席交付。修订独立于局内抉择。 */
export interface AutopilotDecision {
  decisionPoint: string;
  on: boolean;
}

/** 选项随决策点只发给有权操作的座位。 */
export interface SeatDecision {
  decisionPoint: string | null;
  decisionOptions?: DecisionOptions;
  autopilot?: AutopilotDecision;
}

/** 事件批携带本席的操作权。只有授权变化时，events 可以为空。 */
export interface EventBatchMsg extends SeatDecision {
  type: "events";
  events: GameEvent[];
  progress: SeatProgress;
  decisionDetails?: SeatDecisionDetails;
  reactionTiming?: ReactionTiming;
}

/** 传输时刻的剩余时长，按权威窗号绑定。 */
export interface ReactionTiming {
  seq: number;
  remainingMs: number;
}

/** 对局诊断的公开日志尾段。offset 是首行在同局公开日志中的零基下标。 */
export interface GameLogMsg {
  type: "gameLog";
  gameId: string;
  offset: number;
  lines: LogEvent[];
  capturedAt: number;
}

/** lobby/snapshot 共带的房间字段(产出单源 seat-projection 的 clientView/lobbyView;
 *  客户端 netStore 的 NetRoomFields 从此别名投影,不再手抄同形接口)。 */
export interface WireRoomFields {
  roomId: string;
  host: number;
  started: boolean;
  mapId: string | null;
  seats: LobbyView["seats"];
}

/** 开局摘要含房间字段和接收座位可见的局面。 */
export type SnapshotMsg = {
  type: "snapshot";
  seatCount: number;
  reactionTiming?: ReactionTiming;
} & WireRoomFields &
  SeatDecision &
  SeatSummary;

export const SEAT_REPLACED = "其他设备已接替本席";

/** 下行消息 union(线上形状单源;客户端 online.ts/local.ts 从此 import)。 */
export type ServerMsg =
  | LobbyView
  | SnapshotMsg
  | EventBatchMsg
  | GameLogMsg
  | SubmissionResultMsg
  | { type: "replaced" }
  | { type: "dismissed"; roomId: string }
  | { type: "error"; error: string; requestId?: number };

/** 事件批消息构造(flush 下行;per-seat 脱敏在装配单口 assembleDownlinkShot 内部
 *  完成——#431 起 redaction 是装配必经步,本构造函数只管已装配批的封装)。 */
export function eventsMsg(
  events: GameEvent[],
  progress: SeatProgress,
  reactionTiming?: ReactionTiming,
  decisionPoint: string | null = null,
  decisionOptions?: DecisionOptions,
  autopilot?: AutopilotDecision,
  decisionDetails?: SeatDecisionDetails,
): string {
  return encodeDownlink({
    type: "events",
    events,
    progress,
    decisionDetails,
    reactionTiming,
    decisionPoint,
    decisionOptions,
    autopilot,
  });
}
/** 错误回报可按请求号配对。玩家提交的权威结果由 submissionResult 确认。 */
export function errorMsg(error: string, requestId?: number): string {
  return encodeDownlink({ type: "error", error, requestId });
}
/** 房间解散消息构造。 */
export function dismissedMsg(roomId: string): string {
  return JSON.stringify({ type: "dismissed" as const, roomId });
}
/** 下行封装单口:lobby/snapshot 等已成形的 union 成员原样序列化。 */
export function encodeDownlink(msg: ServerMsg): string {
  return JSON.stringify(msg);
}

// ──────────────────────────── 上行:parse + dispatch ────────────────────────────
/** 传输侧绑定认证房间、座位与广播回调，共用一条座位提交入口。 */
export interface InboundOps {
  submit(submission: PlayerSubmission): Promise<PlayerSubmissionResult>;
}

/** 上行分发结果——错误回报是返回值的一部分,不抛到传输层之外:
 *  - badJson:帧不是合法 JSON(文本 "bad json");
 *  - unknownShape:JSON 合法但不是 InboundMsg 任一成员(缺省文案给 WS 面的
 *    「期望形状」引导;对局未开始的房间由 WS 面覆写 unknownShapeText);
 *  - rejected:ops 执行抛错(房间编排 RoomError / 引擎零兜底 TypeError 等,
 *    文本原样透传给发送者)。 */
export type InboundResult =
  | { ok: true; requestId?: number }
  | { ok: false; reason: "badJson"; message: string }
  | { ok: false; reason: "unknownShape"; message: string }
  | { ok: false; reason: "rejected"; message: string; requestId?: number };

/** unknownShape 缺省文案(对局已开时的期望形状引导;原 server.ts else 分支同款)。 */
const UNKNOWN_SHAPE_TEXT = "expected {type:'submit',submission:...}";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlayerSubmission(value: unknown): value is PlayerSubmission {
  if (!isRecord(value) || !isRecord(value.cmd)) return false;
  const { roomId, seat, submissionId, decisionPoint, cmd } = value;
  if (
    typeof roomId !== "string" ||
    !roomId ||
    !Number.isSafeInteger(seat) ||
    typeof submissionId !== "string" ||
    !submissionId ||
    typeof decisionPoint !== "string" ||
    !decisionPoint
  )
    return false;
  if (cmd.type === "resolveSkillSwap") {
    if (cmd.action === "keep") return Object.keys(cmd).length === 2;
    return (
      cmd.action === "replace" &&
      typeof cmd.oldSkillId === "string" &&
      cmd.oldSkillId.length > 0 &&
      typeof cmd.newSkillId === "string" &&
      cmd.newSkillId.length > 0 &&
      Object.keys(cmd).length === 4
    );
  }
  if (cmd.type === "pickCapital") return Number.isSafeInteger(cmd.tileIndex);
  if (cmd.type === "setAutoPilot")
    return typeof cmd.on === "boolean" && Object.keys(cmd).length === 2;
  if (isLandDecisionCommand(cmd)) return Object.keys(cmd).length === 1;
  if (cmd.type === "resolveTreasureOwner") {
    const { action } = cmd;
    if (!isRecord(action) || Object.keys(cmd).length !== 2) return false;
    if (action.type === "skip") return Object.keys(action).length === 1;
    return (
      (action.type === "fair" || action.type === "premium") &&
      typeof action.treasureId === "string" &&
      action.treasureId.length > 0 &&
      Object.keys(action).length === 2
    );
  }
  if (cmd.type === "declareBankruptcy") return Object.keys(cmd).length === 1;
  if (cmd.type === "confirmBankruptcySettle")
    return (
      Object.keys(cmd).length === 2 &&
      Array.isArray(cmd.assets) &&
      cmd.assets.every(
        (asset: unknown) =>
          isRecord(asset) &&
          (asset.kind === "treasure" || asset.kind === "property") &&
          typeof asset.id === "string" &&
          asset.id.length > 0 &&
          Object.keys(asset).length === 2,
      )
    );
  if (cmd.type === "chooseRoundSkill")
    return (
      Number.isSafeInteger(cmd.seat) &&
      typeof cmd.skillId === "string" &&
      cmd.skillId.length > 0 &&
      Object.keys(cmd).length === 3
    );
  if (cmd.type === "useSkill")
    return (
      typeof cmd.skillId === "string" &&
      cmd.skillId.length > 0 &&
      (cmd.targets === undefined ||
        (Array.isArray(cmd.targets) && cmd.targets.every(Number.isSafeInteger))) &&
      (cmd.cancel === undefined || typeof cmd.cancel === "boolean") &&
      Object.keys(cmd).every((key) => ["type", "skillId", "targets", "cancel"].includes(key))
    );
  if (cmd.type === "useJinnang") {
    const keys = ["type", "cardId", "handIndex", "targets", "cancel"];
    return (
      Object.keys(cmd).every((key) => keys.includes(key)) &&
      (cmd.cardId === null || typeof cmd.cardId === "string") &&
      (cmd.handIndex === undefined || Number.isSafeInteger(cmd.handIndex)) &&
      (cmd.targets === undefined ||
        (Array.isArray(cmd.targets) && cmd.targets.every(Number.isSafeInteger))) &&
      (cmd.cancel === undefined || typeof cmd.cancel === "boolean")
    );
  }
  return (
    cmd.type === "respondReaction" &&
    Number.isSafeInteger(cmd.seat) &&
    typeof cmd.use === "boolean" &&
    (cmd.use
      ? typeof cmd.cardId === "string" &&
        Number.isSafeInteger(cmd.handIndex) &&
        Object.keys(cmd).length === 5
      : Object.keys(cmd).length === 3)
  );
}

/** 线上形状 → InboundMsg(逐族校验与归一;不匹配返回 null)。 */
function parseInboundMsg(m: unknown): InboundMsg | null {
  if (typeof m !== "object" || m === null) return null;
  const r = m as Record<string, unknown>;
  const { requestId } = r;
  if (
    requestId !== undefined &&
    (typeof requestId !== "number" || !Number.isSafeInteger(requestId) || requestId < 1)
  )
    return null;
  if (r.type === "submit" && isPlayerSubmission(r.submission)) {
    return { type: "submit", submission: r.submission, requestId };
  }
  return null;
}

/** 只有提交本身失败才返回 rejected。发送回执时，房间裁决已经完成。 */
export async function dispatchInbound(
  raw: string,
  ops: InboundOps,
  opts: { unknownShapeText?: string; sendCommandResult: (raw: string) => void },
): Promise<InboundResult> {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "badJson", message: "bad json" };
  }
  const msg = parseInboundMsg(m);
  if (!msg) {
    return {
      ok: false,
      reason: "unknownShape",
      message: opts.unknownShapeText ?? UNKNOWN_SHAPE_TEXT,
    };
  }
  const { requestId, submission } = msg;
  const request = requestId === undefined ? {} : { requestId };
  let outcome: PlayerSubmissionResult;
  try {
    outcome = await ops.submit(submission);
  } catch (err) {
    return {
      ok: false,
      reason: "rejected",
      message: err instanceof Error ? err.message : String(err),
      ...request,
    };
  }
  opts.sendCommandResult(
    encodeDownlink({
      type: "submissionResult",
      submissionId: submission.submissionId,
      requestId,
      ...outcome,
    }),
  );
  return { ok: true, ...request };
}
