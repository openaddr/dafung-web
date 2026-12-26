// bot 自对弈批量模拟:一条命令跑 N 局全 bot 对局,stdout 输出统计分布
//
// 用法:bun scripts/sim-batch.ts [局数=50] [起始seed=1000] [--map <id>] [--seats <人数>] [--verbose]
//
// 配置口径(全部取当前 master 真实配置,零硬编码兜底):
//   地图 = --map 显式给定;缺省 = 内置清单 maps/index.json 首项(与 cli.ts 同口径,清单空当场抛)。
//   起手现金/目标身价 = 地图顶层必配值(ADR-0041:引擎无缺省,loadMap 校验)。
//   扩展包经服务端加载器登记。
//
// 驱动与观测:整局循环单源在 whole-game.ts driveToEnd(#1161 收敛;botAct 裸调仍是
// bot 行为单源 #580);本脚本经 onStep 钩子逐步读引擎事件批(批界 = botAct 入口,#375)。
//
// 统计口径:
//   对局面 = 终局率 / 局长(轮)分布 / 终局方式 / 最终身价分布 / 破产人次;
//   技能侧(#1119 技能扩展地图)= 玩家习得次数 / 主动与触发技的击发次数/ 终局构筑多样性;
//   经济动作计数(#1121 数值校准分母)= 购城/升级/珍宝成交 局均频率。
//
// 退出码:引擎抛错 = 发现 bug,逐 seed 报告且进程非零;回合上限未终局 = 平衡发现
// (响亮上报,不算工具故障)。两者都看「终局率」行。
import { resolve } from "node:path";
import { loadExtensionPackages } from "../apps/server/src/extension-loader";
import { SKILLS, isTriggerSkill, isStaticSkill } from "@dafung/core/engine/skills";
import { runWholeGame } from "./whole-game";
import { netWorth } from "@dafung/core/engine/networth";
import { formatMoney } from "@dafung/core/engine/money";
import { runSimulationAot } from "./sim-aot";
import { parseBatchOptions } from "./sim-options";
import type { VictoryReason } from "@dafung/core/engine/authority";
import {
  ascending,
  formatValue,
  formatWinReasons,
  quantile,
  gameOutcome,
  type GameOutcome,
} from "./sim-statistics";

const {
  gameCount: N,
  startSeed: SEED0,
  lastSeed,
  mapId,
  mapName,
  map,
  seats,
  verbose,
} = parseBatchOptions(process.argv.slice(2));

// 编译约需 1.5 秒。默认批量或按局数、席数、地图格数估算的大批次才值得编译。
if (N >= 50 || N * seats.length * map.board.count >= 1_000)
  runSimulationAot("--aot-allow-code-from-disk");

// 只在实际跑局的进程装载一次扩展包，坏包当场报错。
await loadExtensionPackages(resolve(process.env.EXTENSIONS_DIR ?? "./packages/core/extensions"));

/** 回合上限，按全桌回合编号。触顶时报未终局。 */
const TURN_CAP = 3000;

// ── 单局统计载体 ──
interface GameStat extends GameOutcome {
  seed: number;
  /** 全座位终局身价(下标 = 座位)。 */
  netWorths: number[];
  /** skillId → 被动技击发次数。 */
  skillFires: Map<string, number>;
  /** skillId → 主动技发动次数。 */
  activeFires: Map<string, number>;
  /** skillId → 习得次数。 */
  grants: Map<string, number>;
  /** 终局全座位构筑(玩家持技排序拼接;无技能=「空」)。 */
  builds: string[];
  /** 经济动作计数(#1121 频率校准分母)。 */
  econ: { bought: number; upgraded: number; traded: number };
}

/** 跑一局到终局(或回合上限)。引擎抛错原样上抛 = 发现 bug,由批循环逐 seed 收账;
 *  相位守卫/无进展/僵死巡检在 driveToEnd 内(整局循环单源,#1161)。 */
function runOne(seed: number): GameStat {
  const counters = {
    skillFires: new Map<string, number>(),
    activeFires: new Map<string, number>(),
    grants: new Map<string, number>(),
    econ: { bought: 0, upgraded: 0, traded: 0 },
  };
  const result = runWholeGame({
    seed,
    seats,
    map,
    mapId,
    turnCap: TURN_CAP,
    hooks: {
      onStep: (events) => {
        for (const ev of events) {
          if (ev.kind === "skillFired") {
            counters.skillFires.set(ev.skillId, (counters.skillFires.get(ev.skillId) ?? 0) + 1);
          } else if (ev.kind === "skillActivated") {
            counters.activeFires.set(ev.skillId, (counters.activeFires.get(ev.skillId) ?? 0) + 1);
          } else if (ev.kind === "skillGained") {
            counters.grants.set(ev.skillId, (counters.grants.get(ev.skillId) ?? 0) + 1);
          } else if (ev.kind === "propertyBought") {
            counters.econ.bought += 1;
          } else if (ev.kind === "propertyUpgraded") {
            counters.econ.upgraded += 1;
          } else if (ev.kind === "treasureTraded") {
            counters.econ.traded += 1;
          }
        }
      },
    },
  });
  const { engine } = result;
  return {
    seed,
    ...gameOutcome(result),
    ...counters,
    netWorths: engine.players.map((p) => netWorth(p)),
    builds: engine.players.map(
      (p) =>
        p.heldSkills
          .map(({ skillId }) => skillId)
          .sort()
          .join("+") || "空",
    ),
  };
}

// ── 跑批 ──
const stats: GameStat[] = [];
const crashed: { seed: number; err: string }[] = [];
for (let i = 0; i < N; i++) {
  const seed = SEED0 + i;
  try {
    const s = runOne(seed);
    stats.push(s);
    if (verbose || !s.finished)
      console.error(
        `[${i + 1}/${N}] seed=${seed} ${s.finished ? `终局 ${s.rounds} 轮(${s.winReason})` : "未终局(触回合上限)"}`,
      );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err); // 显式报错:逐 seed 收账,不吞
    crashed.push({ seed, err: msg });
    console.error(`[${i + 1}/${N}] seed=${seed} 崩溃:${msg}`);
  }
}

// ── 汇总 ──
const fin = stats.filter((s) => s.finished);
const unfin = stats.filter((s) => !s.finished);
const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

console.log(`═══ sim-batch:${N} 局全 bot 自对弈 ═══`);
console.log(
  `地图:${mapName}(共 ${map.board.count} 格) 目标身价 ${formatMoney(map.targetNetWorth)} 起手 ${formatMoney(map.startingCash)}`,
);

console.log(`座位:${seats.length} bot · 种子:${SEED0}–${lastSeed}`);

// ── 对局面 ──
console.log(`\n── 对局面 ──`);
console.log(`终局率:${fin.length}/${N}(未终局 = ${TURN_CAP} 回合上限仍未分胜负)`);
if (fin.length > 0) {
  const rounds = ascending(fin.map((s) => s.rounds));
  console.log(
    `局长(轮):中位 ${quantile(rounds, 0.5)} / p90 ${quantile(rounds, 0.9)} / min ${rounds[0]} / max ${rounds[rounds.length - 1]}`,
  );
  const byReason = new Map<VictoryReason, number>();
  for (const s of fin) byReason.set(s.winReason, (byReason.get(s.winReason) ?? 0) + 1);
  console.log(`终局方式:${formatWinReasons([...byReason])}`);
  const allNW = ascending(fin.flatMap((s) => s.netWorths));
  const winnerNW = ascending(
    fin.map((s) => s.winnerNetWorth).filter((v): v is number => v != null),
  );
  console.log(
    `最终身价(终局局 · 全座位):中位 ${formatValue(quantile(allNW, 0.5))} / p90 ${formatValue(quantile(allNW, 0.9))} / min ${formatValue(allNW[0])} / max ${formatValue(allNW[allNW.length - 1])}`,
  );
  console.log(
    `胜者身价:中位 ${formatValue(quantile(winnerNW, 0.5))} / min ${formatValue(winnerNW[0])} / max ${formatValue(winnerNW[winnerNW.length - 1])}(目标 ${formatValue(map.targetNetWorth)})`,
  );
  const bankrupts = fin.reduce((a, s) => a + s.bankrupts, 0);
  console.log(`破产人次:${bankrupts}(局均 ${avg(fin.map((s) => s.bankrupts)).toFixed(2)})`);
}
if (unfin.length > 0) console.log(`未终局 seeds:${unfin.map((s) => s.seed).join(", ")}`);

// ── 技能侧(#1119 技能扩展地图指标)──
console.log(`\n── 技能侧 ──`);
const fireAgg = new Map<string, number>();
const activeAgg = new Map<string, number>();
const grantAgg = new Map<string, number>();
for (const s of stats) {
  for (const [id, n] of s.skillFires) fireAgg.set(id, (fireAgg.get(id) ?? 0) + n);
  for (const [id, n] of s.activeFires) activeAgg.set(id, (activeAgg.get(id) ?? 0) + n);
  for (const [id, n] of s.grants) grantAgg.set(id, (grantAgg.get(id) ?? 0) + n);
}
const grantSum = [...grantAgg.values()].reduce((a, b) => a + b, 0);
console.log(`习得技能 ${grantSum} 枚(局均 ${(grantSum / N).toFixed(1)})`);
const boughtTotal = stats.reduce((a, s) => a + s.econ.bought, 0);
const upgradedTotal = stats.reduce((a, s) => a + s.econ.upgraded, 0);
const tradedTotal = stats.reduce((a, s) => a + s.econ.traded, 0);
console.log(
  `经济动作(局均,频率校准分母):购城 ${(boughtTotal / N).toFixed(1)} · 升级 ${(upgradedTotal / N).toFixed(1)} · 珍宝成交 ${(tradedTotal / N).toFixed(1)}`,
);
const skillRows = SKILLS.map((d) => {
  const g = grantAgg.get(d.id) ?? 0;
  const f = fireAgg.get(d.id) ?? 0;
  const a = activeAgg.get(d.id) ?? 0;
  return {
    id: d.id,
    name: d.name,
    kind: isTriggerSkill(d) ? "触发" : isStaticSkill(d) ? "常驻" : "主动",
    g,
    f: f + a,
    per: g > 0 ? (f + a) / g : 0,
  };
}).sort((x, y) => y.g - x.g || y.f - x.f || x.id.localeCompare(y.id));
console.log("玩家习得次数与全场技能击发次数：");
for (const r of skillRows)
  console.log(
    `  [${r.kind}] ${r.id.padEnd(12)} ${r.name} 授 ${String(r.g).padStart(4)} · 发 ${String(r.f).padStart(5)} · 每授 ${r.per.toFixed(2)}`,
  );
const buildAgg = new Map<string, number>();
for (const s of stats) for (const b of s.builds) buildAgg.set(b, (buildAgg.get(b) ?? 0) + 1);
const buildInstances = [...buildAgg.values()].reduce((a, b) => a + b, 0);
const topBuild = [...buildAgg.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["—", 0];
console.log(
  `终局构筑: ${buildAgg.size} 种 / ${buildInstances} 席 · 众数「${topBuild[0]}」×${topBuild[1]}(${((topBuild[1] / Math.max(buildInstances, 1)) * 100).toFixed(0)}%)`,
);

// ── 崩溃收账(引擎/数据 bug = 进程非零;平衡发现不算工具故障)──
if (crashed.length > 0) {
  console.log(`\n═══ 崩溃 ${crashed.length} 局(引擎抛错 = 发现 bug)═══`);
  for (const c of crashed) console.log(`  seed ${c.seed}:${c.err}`);
  process.exit(1);
}
