// 扫描 jj 跟踪的 Markdown，检查现行指引中是否残留 RETIRED 登记的旧用语。
// 明确标注为历史记录的行按 RETIRE_MARK 豁免。
//
// 用法:bun scripts/check-retired-phrases.ts
// 退出码:0=全绿;1=有残留;2=自身运行出错

import { readFileSync } from "node:fs";

if (process.argv.length > 2) {
  console.error("[retired] 不接受参数;用法:bun scripts/check-retired-phrases.ts");
  process.exit(2);
}

function jj(...jjArgs: string[]): string {
  const proc = Bun.spawnSync(["jj", ...jjArgs], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    console.error(`[retired] jj ${jjArgs.join(" ")} 失败:\n${proc.stderr.toString()}`);
    process.exit(2);
  }
  return proc.stdout.toString();
}

const RETIRED: { phrase: string; note: string }[] = [
  { phrase: "全量 `bun test`", note: "#1438 完整放行走 bun run test,裸命令只供诊断" },
  { phrase: "build + bun test", note: "#1438 同上,完整放行增加聚焦与零执行拒绝" },
  { phrase: "@ 即提交", note: "S2 收窄:主树 @ 只做停靠位(#581)" },
  { phrase: "主树就地直改", note: "S2:任何改动先开工作区(#581)" },
  { phrase: "主树直改", note: "S2:任何改动先开工作区(#581)" },
  { phrase: "小体量零构建", note: "S2:不分体量一律 workspace(#581)" },
  { phrase: "小体量纯文档", note: "S2:不分体量一律 workspace(#581)" },
  { phrase: "jj 优先", note: "口径升级:一律先开工作区(#581)" },
  { phrase: "点席位即出", note: "#417 目标选择统一口径:点席位=选中/再点取消,打出走动作条「出」" },
  { phrase: "点卡即出", note: "#417 同上(席位卡词条旧口径,#633 勘误时人工发现漏网)" },
  {
    phrase: "1280×800",
    note: "标准视口翻面:视觉/回归以移动横屏 844×390 为唯一标准,shot.ts 默认随之(#731/#733)",
  },
  {
    phrase: "诸侯总览",
    note: "当前入口称「玩家详情」。GLOSSARY 与 ADR-0032 记录旧称。",
  },
  {
    phrase: "技卡",
    note: "#818 术语收官:「技能卡」正典(GLOSSARY Avoid 登记; Avoid 行本身带已废标记豁免)",
  },
  { phrase: "锦囊格", note: "#1595 固定抽牌城退役，按普通城结算" },
  { phrase: "锦囊城", note: "#1595 己城按实际经过或到达补给锦囊" },
  {
    phrase: "宝物城",
    note: "#825 引入的探宝城池随 ADR-0037 退役",
  },
  { phrase: "天命格", note: "#1595 固定声望城退役，按普通城结算" },
  { phrase: "天命城", note: "#1595 固定声望城退役，按普通城结算" },
  {
    phrase: "商市格",
    note: "商市的城池触发随 ADR-0037 退役",
  },
  {
    phrase: "功能格",
    note: "所有城池按归属结算，城池固定事件随 ADR-0037 退役",
  },
  {
    phrase: "税关格",
    note: "#826 税关机制退役:格型不再存在,不入清单(曾作为环游图城名存活;环游图亦已整图退役)",
  },
  {
    phrase: "构建戳",
    note: "#951 发版号上屏翻面:版本显示=package.json 发版号,构建时刻戳退役(2026-11-01)",
  },
  {
    phrase: "每分支一次",
    note: "常驻浏览器回归已退役。验证范围见 docs/how-to/开发与测试.md 和 ADR-0065。",
  },
  {
    phrase: "每分支只跑一次",
    note: "按改动选择定向测试，完成后执行一次完整默认池和构建。",
  },
  {
    phrase: "已知族",
    note: "#987 概率性不可靠用例零容忍:flake 台账(不稳定例登记观察)机制退役,发现即删(2026-11-02)",
  },
  {
    phrase: "repeat-each 取证",
    note: "#987 同上:多轮定性取证退役,处置序=挂例→疑测试本身→串行复验一次→判不可靠即删(2026-11-02)",
  },
  {
    phrase: "定性放行",
    note: "#987 同上:「复验绿=放行」翻面为「复验绿=不可靠例,删」(2026-11-02)",
  },
  { phrase: "机遇必出", note: "#1595 普通落格直接进入城池结算" },
  { phrase: "AwaitingEncounter", note: "#1595 旧落格抉择相位退役" },
  { phrase: "jiyu.json", note: "#1595 旧机遇配置退役" },
  { phrase: "JIYU_CONFIG", note: "#1595 服务端不再读取旧机遇配置" },
  {
    phrase: "force 判词",
    note: "用 packages/core/src/engine/planter.ts 的具名种植件构造前态。",
  },
  {
    phrase: "force 直写",
    note: "用具名种植件设置字段，执行命令直接调用引擎公共方法。",
  },
  {
    phrase: "force 引擎直写",
    note: "#1303 同上(force 引擎直写=force 直写变体)(2026-11-08)",
  },
  {
    phrase: "force 零处",
    note: "#1303 force 全仓归零后「零 force」审计话语恒真失效,现口径=零种植/全真(2026-11-08)",
  },
  {
    phrase: "零 force",
    note: "#1303 同上(2026-11-08)",
  },
  {
    phrase: "force 逃生口",
    note: "#1303 逃生口拆除:缺能力=补种植件,force 不复活;历史叙事行带翻面标记豁免(2026-11-08)",
  },
];

// 行内翻面标记:命中即视为历史叙事/退役记录,合法保留
const RETIRE_MARK = /(退役|收窄|取代|已废|翻面|实锤)/;

const mdFiles = jj("file", "list")
  .split("\n")
  .filter(Boolean)
  .map((p) => p.replace(/\\/g, "/"))
  .filter((f) => f.toLowerCase().endsWith(".md"));

type Hit = { file: string; line: number; phrase: string; note: string; text: string };
const hits: Hit[] = [];

for (const file of mdFiles) {
  readFileSync(file, "utf8")
    .split(/\r?\n/)
    .forEach((text, i) => {
      if (RETIRE_MARK.test(text)) return;
      for (const { phrase, note } of RETIRED) {
        if (text.includes(phrase)) hits.push({ file, line: i + 1, phrase, note, text });
      }
    });
}

if (hits.length === 0) {
  console.log(`[retired] 全绿:${mdFiles.length} 个 md 文件,退役口径词零残留。`);
  process.exit(0);
}
for (const hit of hits) {
  console.error(`${hit.file}:${hit.line} → 「${hit.phrase}」(${hit.note})\n    ${hit.text.trim()}`);
}
console.error(`[retired] ${hits.length} 处退役口径词残留——翻面未完成或该行缺翻面标记。`);
process.exit(1);
