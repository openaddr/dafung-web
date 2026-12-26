// 每次 CLI 命令从状态文件接续对局。默认路径 data/cli-state.json，可用 --state 指定。
// new 开局后用 auto-setup 完成选都，auto 推进到人类抉择，再按 status 给出的选项提交命令。
// 全电脑局可用 run-to-end 直接跑到终局。地图与状态文件读写见 engine-helpers.ts。
import { resolve } from "node:path";
import type {
  GameEngine,
  EngineConfig,
  SeatConfig,
  GameCommand,
} from "@dafung/core/engine/authority";
import { botAct, botDecisionSeatOf, BOT_ATTENDED_PHASES } from "@dafung/core/engine/bot";
import { MAX_SEAT_COUNT, MIN_SEAT_COUNT, STANDARD_SEAT_COUNT } from "@dafung/core/engine/constants";
import { reactionQueriedOf } from "@dafung/core/engine/reaction-window";
import {
  isCustomTarget,
  parseDecimalInteger,
  readBotSeats,
} from "@dafung/core/protocol/room-creation";
import { fingerprint } from "@dafung/core/room/seat-projection";
import { publicLogWarningReason } from "@dafung/core/engine/model";
import { roundSkillDecisionOf } from "@dafung/core/room/round-skill-decisions";
import { skillSwapDecisionOf } from "@dafung/core/room/skill-swap-decisions";
import {
  createEngine,
  loadEngineAt,
  saveEngineAt,
  autoSetup,
  statusOf,
  boardOf,
  builtinMapCatalog,
  loadBuiltinMapById,
} from "./engine-helpers";
import { loadExtensionPackages } from "../apps/server/src/extension-loader";
import { parseSeatCountFlag } from "./sim-options";

// ──────────────────────────── 扩展包装载(#412,与 server.ts 同口径)────────────────────────────
// 每命令一进程:启动即装载 extensions/(技能/效果注册进引擎注册面,CLI 对局与
// 服务器/单机同规则)。零兜底口径同 server.ts:坏包当场炸;空目录 = 合法零包。
// stdout 只出命令 JSON(脚本消费面),装载诊断不打印。
const EXTENSIONS_DIR = resolve(process.env.EXTENSIONS_DIR ?? "./packages/core/extensions");
await loadExtensionPackages(EXTENSIONS_DIR);

// ──────────────────────────── arg 解析 ────────────────────────────
interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string>; // --key value 形式
}
const CLI_FLAGS = new Set([
  "state",
  "seat",
  "seats",
  "bot",
  "seed",
  "target",
  "map",
  "starting-cash",
  "reaction-window-ms",
]);

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" && i === 0) {
      positionals.push(a);
    } else if (a.startsWith("--")) {
      const key = a.slice(2);
      if (!CLI_FLAGS.has(key)) throw new Error(`未知旗标 ${a}`);
      if (Object.hasOwn(flags, key)) throw new Error(`重复旗标 ${a}`);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--") || (next === "" && key !== "bot"))
        throw new Error(`旗标 ${a} 缺值`);
      flags[key] = next;
      i++;
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

// ──────────────────────────── state 路径 ────────────────────────────
// 持久化(序列化/restore)在 engine-helpers,这里只决定 state 文件路径。
function statePath(flags: Record<string, string>): string {
  return resolve(flags.state ?? "data/cli-state.json");
}

// ──────────────────────────── new 参数解析 ────────────────────────────
function intFlag(flags: Record<string, string>, key: string): number | undefined {
  if (flags[key] === undefined) return undefined;
  return parseDecimalInteger(flags[key], `--${key}`);
}

function cmdNew(flags: Record<string, string>): { engine: GameEngine; config: EngineConfig } {
  const seatsNum = parseSeatCountFlag(flags.seats);
  const botIdx = readBotSeats(flags.bot, seatsNum, 0);
  if (botIdx === null) throw new Error(`--bot 须为逗号分隔的座位号，范围 0–${seatsNum - 1}`);
  const target = intFlag(flags, "target");
  if (target !== undefined && !isCustomTarget(target)) throw new Error("--target 须为正整数");
  const seed = intFlag(flags, "seed");
  const startingCash = intFlag(flags, "starting-cash");
  if (startingCash !== undefined && startingCash < 0)
    throw new Error("--starting-cash 须为非负整数");
  const reactionWindowMs = intFlag(flags, "reaction-window-ms");
  if (reactionWindowMs !== undefined && reactionWindowMs < 0)
    throw new Error("--reaction-window-ms 须为非负整数");
  // 地图:--map <id>,缺省 = 内置清单首项;未知 id 由 loadBuiltinMapById 抛错
  const mapId = flags.map ?? builtinMapCatalog()[0].id;
  const map = loadBuiltinMapById(mapId);

  const seats: SeatConfig[] = [];
  for (let i = 0; i < seatsNum; i++) {
    seats.push({
      name: `玩家 ${i + 1}`,
      isBot: botIdx.has(i),
      // guohao 留空,beginCapitalSelection 会从字池分配(对 bot 必要,对人类也省事)
    });
  }
  // config 落盘构造参数包含地图 id。显式覆盖响应窗时长时一并保存，缺省读 core 常量表。
  // 目标线/起手现金无旗标时按地图顶层解析落盘——ADR-0041 起引擎无缺省,地图必配;
  // 起手珍宝无旗标,恒随地图顶层(#1100))
  const config: EngineConfig = {
    seats,
    targetNetWorth: target ?? map.targetNetWorth,
    ...(seed !== undefined && { seed }),
    startingCash: startingCash ?? map.startingCash,
    startingTreasures: map.startingTreasures,
    mapId,
    ...(reactionWindowMs !== undefined && { reactionWindowMs }),
  };
  const engine = createEngine(config, true, map);
  return { engine, config };
}

// ──────────────────────────── auto 驱动(LLM 演练线)────────────────────────────
// CLI 复用座位投影的进展指纹。

/** bot 在开窗时即席代答。仍开着的响应窗等待真人，其余阶段由权威决策席决定。 */
function botControls(e: GameEngine): boolean {
  if (e.phase !== "Playing") return false;
  if (e.turnPhase === "AwaitingReaction") {
    const pr = e.pendingReaction;
    if (pr == null) throw new Error("AwaitingReaction 相位 pendingReaction 缺失:状态机不一致"); // 零兜底
    const waitingHumans = reactionQueriedOf(pr.view).filter(
      (seat) => !pr.answers.some((a) => a.seat === seat) && !e.players[seat].isBot,
    );
    if (waitingHumans.length === 0)
      throw new Error("响应窗在而无未应答人类座位:bot 座位应已即席代答收窗,状态机不一致");
    return false;
  }
  if (!BOT_ATTENDED_PHASES.has(e.turnPhase)) return false;
  return e.players[botDecisionSeatOf(e)].isBot;
}

/** 连续驱动 bot 决策点直到:轮到人类(human)/ 游戏结束(over)/ 无进展(idle)。
 *  每步 botAct 前后比对指纹,不变即停(botAct 空转 = 状态机异常,交调用方暴露)。 */
function autoDrive(e: GameEngine): { stoppedBy: "human" | "over" | "idle"; steps: number } {
  let steps = 0;
  while (!e.isOver) {
    if (!botControls(e)) return { stoppedBy: "human", steps };
    const before = fingerprint(e);
    botAct(e);
    steps++;
    if (e.isOver) return { stoppedBy: "over", steps };
    if (fingerprint(e) === before) return { stoppedBy: "idle", steps };
  }
  return { stoppedBy: "over", steps };
}

/** 权威命令直接返回拒绝原因，相位和选项守卫以结构化警告给出公开原因。 */
function submitCmd(e: GameEngine, cmd: GameCommand): { ok: boolean; reason?: string } {
  const logBefore = e.log.length;
  const rejection = e.submitCommand(cmd);
  if (rejection !== undefined) return { ok: false, reason: rejection };
  const warning = e.log.slice(logBefore).find((line) => line.warning !== undefined);
  return warning ? { ok: false, reason: publicLogWarningReason(warning) } : { ok: true };
}

// ──────────────────────────── main ────────────────────────────
function main(): void {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    console.error(
      JSON.stringify(
        { ok: false, error: "缺少命令。用法:cli.ts <command> [args] [--state path]" },
        null,
        2,
      ),
    );
    process.exit(2);
  }
  try {
    const { positionals, flags } = parseArgs(argv);
    const command = positionals[0];
    const path = statePath(flags);
    // 查询命令(不改状态,无需 save)
    if (command === "help" || command === "--help" || command === "-h") {
      console.log(
        JSON.stringify(
          {
            commands: {
              "new [--seats N] [--bot 0,1] [--seed S] [--target T]":
                "开新局。仅接受带值的选项，每项限一次。自定义数值须为十进制安全整数，参数无效时保留原局面。",
              "auto-setup": "自动跑选都到 Playing",
              auto: "连续驱动 bot 决策,直到轮到人类(stoppedBy=human)/终局(over)/无进展(idle)",
              "run-to-end": "全 bot 局一键跑完到终局(任一座位非 bot 即抛错)",
              "pick-capital <tileIndex>": "当前玩家选都",
              roll: "行军(rollAndMove)",
              "buy | upgrade | skip": "购地/城防升级/跳过(AwaitingDecision)",
              "fair <id> | premium <id> | tskip": "公道买卖/坐地起价/跳过(AwaitingTreasureOwner)",
              "cmd <json> 清算示例":
                '{"type":"confirmBankruptcySettle","assets":[{"kind":"treasure","id":"<id>"}]} / {"type":"declareBankruptcy"}',
              "cmd <json>": "任意 GameCommand(JSON 字符串)",
              "status [--seat N]": "当前状态摘要。指定座位可查看本席轮首选技或随机应变的候选与旧技",
              "log [n]": "最近 n 条战报(默认 20)",
              board: "棋盘 tile 列表(owner/level)",
              full: "完整 snapshot",
            },
            options: {
              "--state path": "状态文件路径(默认 data/cli-state.json,相对 cwd)",
              "--map id": "地图编号，默认用内置清单首项",
              "--seats N": `玩家人数 ${MIN_SEAT_COUNT}–${MAX_SEAT_COUNT}，默认 ${STANDARD_SEAT_COUNT}`,
              "--bot 0,1": "用英文逗号分隔 0 到 N−1 的电脑座位号，省略或空串表示全真人",
              "--seed S": "骰子种子，可以为 0",
              "--target T": "目标身价须为正数，默认按地图设置",
              "--starting-cash N": "起手现金须为非负数，默认按地图设置",
              "--reaction-window-ms N": "响应窗时长须为非负数，0 表示沿用各类响应窗的默认时长",
            },
            注: "快捷命令(roll/buy/…/cmd)ok:false = 命令被引擎拒绝,reason 给原因(如相位不符)",
            "cmd JSON 示例(按相位)": {
              AwaitingJinnang:
                '{"type":"useJinnang","cardId":"<id>"} / {"type":"useJinnang","cardId":null}(今不用);待发动技 {"type":"useSkill","skillId":"<skillId>"}',
              AwaitingReaction:
                '{"type":"respondReaction","seat":1,"use":false}(待应答座位见 status.reaction)',
              AwaitingRoundSkillDraft:
                '{"type":"chooseRoundSkill","seat":0,"skillId":"<id>"}（候选见 status --seat 0）',
              AwaitingSkillSwap:
                '{"type":"resolveSkillSwap","action":"keep"} / {"type":"resolveSkillSwap","action":"replace","oldSkillId":"<旧技 id>","newSkillId":"<候选 id>"}（见 status --seat N 的 skillSwap）',
            },
          },
          null,
          2,
        ),
      );
      return;
    }

    if (command === "new") {
      if (positionals.length > 1)
        throw new Error(`多余的位置参数 ${positionals.slice(1).join(" ")}`);
      if (flags.seat !== undefined) throw new Error("new 不接受 --seat，请用 --seats 指定人数");
      const { engine, config } = cmdNew(flags);
      saveEngineAt(path, engine, config);
      console.log(JSON.stringify({ ok: true, command: "new", ...statusOf(engine) }, null, 2));
      return;
    }

    // 读取命令只查当前局面，操作类命令在回报前写回状态。
    const { engine, config } = loadEngineAt(path);
    function reportMove({ ok, reason }: ReturnType<typeof submitCmd>, cmd?: GameCommand): void {
      saveEngineAt(path, engine, config);
      console.log(JSON.stringify({ ok, reason, command, cmd, ...statusOf(engine) }, null, 2));
    }

    switch (command) {
      case "auto-setup": {
        autoSetup(engine);
        saveEngineAt(path, engine, config);
        console.log(
          JSON.stringify({ ok: true, command: "auto-setup", ...statusOf(engine) }, null, 2),
        );
        return;
      }
      case "auto": {
        const r = autoDrive(engine);
        saveEngineAt(path, engine, config);
        console.log(
          JSON.stringify(
            {
              ok: true,
              command: "auto",
              stoppedBy: r.stoppedBy,
              steps: r.steps,
              ...statusOf(engine),
            },
            null,
            2,
          ),
        );
        return;
      }
      case "run-to-end": {
        if (engine.players.some((p) => !p.isBot))
          throw new Error("run-to-end 仅限全 bot 局(有真人座位请用 auto)");
        if (engine.phase === "Setup") autoSetup(engine);
        const r = autoDrive(engine);
        // 全 bot 局唯一合法出口是终局;idle/human 都是引擎状态机 bug,该崩(零兜底)
        if (r.stoppedBy !== "over")
          throw new Error(
            `run-to-end 异常停止(${r.stoppedBy},steps=${r.steps}):全 bot 局必须跑完到终局,状态机 bug`,
          );
        saveEngineAt(path, engine, config);
        console.log(
          JSON.stringify(
            { ok: true, command: "run-to-end", steps: r.steps, ...statusOf(engine) },
            null,
            2,
          ),
        );
        return;
      }
      case "pick-capital": {
        const tileIndex = parseInt(positionals[1] ?? "", 10);
        if (!Number.isFinite(tileIndex)) throw new Error("用法:pick-capital <tileIndex>");
        const idx = engine.currentSetupPlayerIndex;
        if (idx < 0) throw new Error("非选都阶段");
        return reportMove(engine.pickCapital(idx, tileIndex));
      }
      case "roll":
        return reportMove(submitCmd(engine, { type: "rollAndMove" }));
      case "buy":
        return reportMove(submitCmd(engine, { type: "buyProperty" }));
      case "upgrade":
        return reportMove(submitCmd(engine, { type: "upgradeProperty" }));
      case "skip":
        return reportMove(submitCmd(engine, { type: "endDecision" }));
      case "fair":
      case "premium": {
        const treasureId = positionals[1];
        if (!treasureId) throw new Error(`用法:${command} <treasureId>`);
        return reportMove(
          submitCmd(engine, {
            type: "resolveTreasureOwner",
            action: { type: command, treasureId },
          }),
        );
      }
      case "tskip":
        return reportMove(
          submitCmd(engine, { type: "resolveTreasureOwner", action: { type: "skip" } }),
        );
      case "cmd": {
        const jsonStr = positionals[1];
        if (!jsonStr) throw new Error("用法:cmd <json>(GameCommand JSON 字符串)");
        const cmd = JSON.parse(jsonStr) as GameCommand;
        return reportMove(submitCmd(engine, cmd), cmd);
      }
      case "status": {
        const seat = intFlag(flags, "seat");
        if (seat !== undefined && (seat < 0 || seat >= engine.players.length))
          throw new Error(`本局没有座位 ${seat}`);
        const decision =
          seat === undefined
            ? {}
            : {
                roundSkillDraft: roundSkillDecisionOf(engine, seat),
                skillSwap:
                  engine.turnPhase === "AwaitingSkillSwap" && engine.activeIndex === seat
                    ? skillSwapDecisionOf(engine)
                    : null,
              };
        console.log(
          JSON.stringify(
            { ok: true, command: "status", ...statusOf(engine), ...decision },
            null,
            2,
          ),
        );
        return;
      }
      case "log": {
        const n = parseInt(positionals[1] ?? "20", 10);
        const entries = engine.log.slice(-n);
        console.log(
          JSON.stringify({ ok: true, command: "log", count: entries.length, entries }, null, 2),
        );
        return;
      }
      case "board": {
        console.log(JSON.stringify({ ok: true, command: "board", ...boardOf(engine) }, null, 2));
        return;
      }
      case "full": {
        console.log(
          JSON.stringify({ ok: true, command: "full", snapshot: engine.snapshot() }, null, 2),
        );
        return;
      }
      default:
        throw new Error(`未知命令:${command}(help 查看可用命令)`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ ok: false, error: msg }, null, 2));
    process.exit(1);
  }
}

main();
