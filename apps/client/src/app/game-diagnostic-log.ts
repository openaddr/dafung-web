import type { LogEvent } from "@dafung/core/engine/model";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";

/** 字符串占一个字段。真实换行、制表符和反斜杠可按 JSON 字符串原样读回。 */
export function diagnosticField(value: string): string {
  return JSON.stringify(value)
    .slice(1, -1)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/** 精简文件只取终局与统计，不拼接随后会被舍弃的整局正文。 */
export function diagnosticResult(log: readonly LogEvent[]) {
  const line = log.find((row) => row.category === "final");
  let statistics: MatchStatistics | null = null;
  const overview: string[] = [];
  let audit: string | null = null;
  if (line !== undefined) {
    const { statistics: final, ...result } = JSON.parse(line.detail) as {
      statistics?: MatchStatistics | null;
      players: { guohao: string; netWorth: number; isBankrupt: boolean }[];
    };
    overview.push(line.brief);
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
  } else if (log.length === 0) overview.push("本机保存的公开日志为 0 条。");
  else {
    const latest = log[log.length - 1];
    overview.push(`公开日志截至第${latest.round}轮第${latest.turn}回合，尚未记录终局。`);
  }
  return { statistics, overview, audit };
}

/** 只拆固定的“事件名 键=值”形式。含空格的值、特别的空白和 JSON 明细原样保留。 */
function ledgerColumns(log: readonly LogEvent[]) {
  const layouts = new Map<string, { index: number; values: string }[]>();
  for (const [index, { category, detail }] of log.entries()) {
    if (!/^\w+(?: \w+=\S+)+$/u.test(detail)) continue;
    const [event, ...fields] = detail.split(" ");
    const keys = [category, event];
    const values = fields.map((field) => {
      const split = field.indexOf("=");
      keys.push(field.slice(0, split));
      return field.slice(split + 1);
    });
    const header = keys.join("\t");
    const row = { index, values: values.join(" ") };
    const rows = layouts.get(header);
    if (rows === undefined) layouts.set(header, [row]);
    else rows.push(row);
  }
  const headers: string[] = [];
  const entries = new Map<number, { code: string; values: string }>();
  for (const [header, rows] of layouts) {
    if (rows.length < 3) continue;
    const code = "@" + (headers.length + 1);
    headers.push(code + "\t" + header);
    for (const { index, values } of rows) entries.set(index, { code, values });
  }
  return { headers, entries };
}

/** 嵌套的城池、余额等字段也只写一次列名。数组仍是一格，保留原先的次序。 */
function broadcastFields(fact: object, prefix = ""): [string, unknown][] {
  const fields: [string, unknown][] = [];
  for (const [key, value] of Object.entries(fact)) {
    if (value === undefined) continue;
    const path = prefix + key;
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length > 0
    ) {
      fields.push(...broadcastFields(value, path + "."));
    } else fields.push([path, value]);
  }
  return fields;
}

/** 中文简报与逐笔明细保持同序。播报只把字段完全相同的事实放在一张表里。 */
export function diagnosticLogSections(log: readonly LogEvent[], finalAudit: string | null) {
  const story = ["【逐回合经过】"];
  const { headers, entries } = ledgerColumns(log);
  const ledger = [
    "【逐笔对账】",
    "相对首行毫秒\t国号（空为无主）\t分类或@列号\t明细\t附加字段（可选）",
    ...headers,
  ];
  const tables = new Map<string, string[]>();
  for (const [i, entry] of log.entries()) {
    const { round, turn, ts, brief, category, player, detail, broadcast, ...extra } = entry;
    if (i === 0 || log[i - 1].round !== round || log[i - 1].turn !== turn) {
      story.push(`第${round}轮 第${turn}回合 #${i}`);
    }
    story.push("\t" + diagnosticField(brief));
    const audit = category === "final" && finalAudit !== null ? finalAudit : detail;
    const entryColumns = entries.get(i);
    const fields = [
      ts - log[0].ts,
      player === null ? "" : JSON.stringify(player),
      entryColumns === undefined ? category : entryColumns.code,
      diagnosticField(entryColumns === undefined ? audit : entryColumns.values),
    ];
    const optional = JSON.stringify(broadcast?.length === 0 ? { ...extra, broadcast } : extra);
    if (optional !== "{}") fields.push(optional);
    ledger.push(fields.join("\t"));
    if (broadcast === undefined) continue;
    for (const record of broadcast) {
      const { kind, ...fact } = record;
      // 可选字段未出现和明确清空的 null 必须分开。
      const fields = broadcastFields(fact);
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
  return sections;
}
