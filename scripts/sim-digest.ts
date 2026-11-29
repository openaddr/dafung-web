// 单局逐回合摘要导出(#1161):固定 (图, seed) 跑一局全 bot,stdout 出逐回合摘要表 +
// --json 落完整摘要文件。三用:①票二黄金台账的语料入口;②确定性先红时逐回合对表的
// 诊断取证;③单局耗时记录(完成门证据)。驱动/摘要单源在 whole-game.ts/state-digest.ts,
// 本文件只做参数解析与呈现(严格解析,非法当场抛,零兜底,同 sim-batch 口径)。
//
// 用法:bun scripts/sim-digest.ts <seed> [--map <id>] [--seats <人数>] [--json <path>]
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseDigestOptions } from "./sim-options";
import { runWholeGame } from "./whole-game";

const {
  map,
  mapId,
  seats,
  seed: SEED,
  jsonOut: JSON_OUT,
} = parseDigestOptions(process.argv.slice(2));
const SEATS_N = seats.length;

// ── 跑局 + 计时 ──
const t0 = performance.now();
const result = runWholeGame({
  map,
  mapId,
  seed: SEED,
  seats,
});
const elapsedMs = Math.round(performance.now() - t0);

// ── 呈现 ──
console.log(`═══ sim-digest:seed ${SEED} @ ${mapId}(${SEATS_N} bot)═══`);
console.log(
  `${result.finished ? `终局` : "未终局(触回合上限)"} · ${result.rounds} 轮 · ${result.digests.length} 笔摘要 · 单局耗时 ${elapsedMs}ms`,
);
for (const d of result.digests) {
  const last = d.events[d.events.length - 1];
  console.log(
    `  t${String(d.turn).padStart(4)} r${String(d.round).padStart(3)} ${d.turnPhase.padEnd(22)} act=${d.activeIndex} rng=${String(d.rngState).padEnd(10)} ev=${String(d.events.length).padStart(2)}${last ? ` last=${last.kind}` : ""}  ${d.stateHash.slice(0, 12)} log:${d.logHash.slice(0, 8)}#${d.logCount}`,
  );
}
const winner = result.engine.winner;
console.log(
  `胜者:${winner ? `${winner.name}(${winner.guohao})` : "无"} · 末摘要 ${result.digests[result.digests.length - 1].stateHash.slice(0, 12)}`,
);

// ── JSON 导出 ──
if (JSON_OUT !== undefined) {
  const outPath = resolve(JSON_OUT);
  const payload = {
    mapId,
    seed: SEED,
    seats: SEATS_N,
    elapsedMs,
    finished: result.finished,
    rounds: result.rounds,
    digests: result.digests,
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  console.log(`逐回合摘要已落 ${outPath}`);
}
