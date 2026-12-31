import type { LogEvent } from "@dafung/core/engine/model";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";

/** 字符串占一个字段。真实换行、制表符和反斜杠可按 JSON 字符串原样读回。 */
export function diagnosticField(value: string): string {
  return JSON.stringify(value)
    .slice(1, -1)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/** 中文简报与逐笔明细保持同序。播报只把字段完全相同的事实放在一张表里。 */
export function diagnosticLog(log: readonly LogEvent[]) {
  let statistics: MatchStatistics | null = null;
  const overview: string[] = [];
  if (log.length === 0)
    return { statistics, overview: ["本机保存的公开日志为 0 条。"], sections: [] };
  const story = ["【逐回合经过】"];
  const ledger = ["【逐笔对账】", "相对首行毫秒\t国号（空为无主）\t分类\t明细\t附加字段（可选）"];
  const tables = new Map<string, string[]>();
  for (const [i, entry] of log.entries()) {
    const { round, turn, ts, brief, category, player, detail, broadcast, ...extra } = entry;
    if (i === 0 || log[i - 1].round !== round || log[i - 1].turn !== turn) {
      story.push(`第${round}轮 第${turn}回合 #${i}`);
    }
    story.push("\t" + diagnosticField(brief));
    let audit = detail;
    if (category === "final") {
      const { statistics: final, ...result } = JSON.parse(detail) as {
        statistics?: MatchStatistics | null;
        players: { guohao: string; netWorth: number; isBankrupt: boolean }[];
      };
      overview.push(brief);
      if (final != null) {
        statistics = final;
        audit = JSON.stringify(result);
        for (const [seat, { city, economy, cards }] of final.seats.entries()) {
          const player = result.players[seat];
          overview.push(
            `座位 ${seat}（${player.guohao}）${player.isBankrupt ? "已破产，" : ""}终局身价 ${player.netWorth} 两，收入 ${economy.earned} 两，支出 ${economy.spent} 两，出牌 ${cards.played} 张，攻陷 ${city.captured} 座城，护盾吸收 ${city.blocked} 点。`,
          );
        }
      }
    }
    const fields = [
      ts - log[0].ts,
      player === null ? "" : JSON.stringify(player),
      category,
      diagnosticField(audit),
    ];
    const optional = JSON.stringify(broadcast?.length === 0 ? { ...extra, broadcast } : extra);
    if (optional !== "{}") fields.push(optional);
    ledger.push(fields.join("\t"));
    if (broadcast === undefined) continue;
    for (const record of broadcast) {
      const { kind, ...fact } = record;
      // 可选字段未出现和明确清空的 null 必须分开。
      const fields = Object.entries(fact).filter(([, value]) => value !== undefined);
      const header = [kind, "日志号", ...fields.map(([key]) => key)].join("\t");
      let rows = tables.get(header);
      if (rows === undefined) {
        rows = [header];
        tables.set(header, rows);
      }
      rows.push(JSON.stringify([i, ...fields.map(([, value]) => value)]));
    }
  }
  const sections = [story.join("\n"), ledger.join("\n")];
  if (tables.size > 0)
    sections.push(
      "【公开播报】\n" + [...tables.values()].map((rows) => rows.join("\n")).join("\n"),
    );
  if (overview.length === 0) {
    const latest = log[log.length - 1];
    overview.push(`公开日志截至第${latest.round}轮第${latest.turn}回合，尚未记录终局。`);
  }
  return { statistics, overview, sections };
}
