// 收口检查的影响域、命令与输入范围。
import { existsSync, readFileSync } from "node:fs";
import { classifyChange } from "./change-classification";

export type Check = { name: string; command: string[]; env?: Record<string, string> };
type Jj = (...args: string[]) => string;

const slow: Record<string, string[]> = {
  "test:protocol": ["test/online/protocol-online.test.ts", "test/online/server-cmd-error.test.ts"],
  "test:recovery": ["test/online/room-recovery.test.ts"],
  "test:reaction-deadline-recovery": ["test/online/reaction-deadline-recovery.test.ts"],
  "test:build": ["test/infra/build-dist.test.ts"],
  "test:release-guard": ["test/infra/test-release.test.ts"],
  "test:merge": ["test/infra/pr-merge.test.ts", "test/infra/pr-release.test.ts"],
  "test:merge-cleanup": ["test/infra/pr-merge-cleanup.test.ts"],
};

const BENCH_RANGES = "test/goldens/bench-ranges.json";
const GOLDEN_LEDGER = /^test\/goldens\/.+\.json$/;
const TEST_CASE = /^test\/.+\.test\.tsx?$/;

const rules: Array<[RegExp, string[]]> = [
  [/^test\/goldens\/bench-ranges\.json$/, ["check:sim-bench"]],
  [/^test\/goldens\/(?!bench-ranges\.json$).+\.json$/, ["check:goldens"]],
  [
    /^(?:docs\/|.*\.md$|.*\/\.gitignore$|\.(?:gitignore|gitattributes|oxlintrc\.json|oxfmtrc\.json)$|test\/|apps\/client\/(?:src-tauri|harmony)\/|(?:apps\/(?:client|server)|packages\/core)\/(?:package|tsconfig[^/]*)\.json$|proto\/|(?:package\.json|bun\.lock|bunfig\.toml|tsconfig[^/]*\.json|\.fallowrc\.json|components\.json)$)/,
    [],
  ],
  [/^scripts\/(?!browser\/).+\.(?:ts|mjs)$/, ["typecheck:scripts"]],
  [
    /^scripts\/browser\/(?:[^/]+\.ts|package\.json|bun\.lock|tsconfig\.json)$/,
    ["typecheck:browser"],
  ],
  [/^scripts\/(?:client-preview|mobile-viewports|sim-options)\.ts$/, []],
  [/^scripts\/headless-(?:lobby|player)\.ts$/, ["test:protocol"]],
  [/^scripts\/mcp-seat-client\.ts$/, []],
  [
    /^scripts\/mcp\/(?:(?:stdio|http|player-tools|test-rooms?|seat-decision|seat-wait)\.ts|package\.json)$/,
    [],
  ],
  [/^scripts\/rule-docs\.ts$/, ["check:rule-docs"]],
  [/^scripts\/tracked-files\.ts$/, ["check:retired", "check:fake-bold"]],
  [/\.md$|^scripts\/check-retired-phrases\.ts$/, ["check:retired"]],
  [
    /^(?:packages\/core\/maps\/|docs\/reference\/rules\/|GLOSSARY\.md$|scripts\/check-map-docs\.ts$)/,
    ["check:map-docs"],
  ],
  [/^apps\/client\/src\/|^scripts\/check-fake-bold\.ts$/, ["check:fake-bold"]],
  [/^scripts\/build-sound-clips\.ts$/, []],
  [/^packages\/core\/src\//, ["check:core"]],
  [/^packages\/core\/src\/(?:room|protocol)\//, ["typecheck:scripts"]],
  [/^scripts\/check-core-purity\.ts$/, ["check:core"]],
  [
    /^packages\/core\/src\/room\/bot-driver\.ts$/,
    ["check:core", "check:goldens", "check:sim-bench"],
  ],
  [/^apps\/server\/src\//, ["typecheck:scripts", "test:protocol"]],
  [
    /^scripts\/(?:build-server|deploy-server|deploy-vps|server-apk|server-release-archive|server-systemd)\.ts$/,
    [],
  ],
  [
    /^(?:packages\/core\/src\/engine\/|packages\/core\/extensions\/(?!.*\.md$)|packages\/core\/maps\/|scripts\/(?:whole-game|state-digest|test-corpus|engine-helpers)\.ts$)/,
    ["check:core"],
  ],
  [
    /^(?:packages\/core\/src\/engine\/(?!timings\.ts$)|packages\/core\/extensions\/(?!.*\.md$)|packages\/core\/maps\/|scripts\/(?:whole-game|state-digest|test-corpus|engine-helpers|check-goldens|sim-aot)\.ts$)/,
    ["check:goldens"],
  ],
  [
    /^(?:packages\/core\/src\/engine\/(?!(?:theme|geometry|timings|planter|testing|game-events|event-tiers|guohao|model|snapshot|extension-contract)\.ts$)|packages\/core\/extensions\/(?!.*\.md$)|packages\/core\/maps\/|scripts\/(?:whole-game|engine-helpers|sim-bench|sim-statistics|sim-aot)\.ts$)/,
    ["check:sim-bench"],
  ],
  [
    /^packages\/core\/src\/room\/(?:room|seat-connections|seat-downlink|seat-projection|event-batch|player-submissions|room-record|watchdogs|bot-driver)\.ts$/,
    ["test:protocol"],
  ],
  [
    /^(?:packages\/core\/src\/protocol\/(?:wire|lobby-api|room-creation)|scripts\/(?:online-client|fault-proxy)|test\/online\/production-server)\.ts$/,
    ["test:protocol"],
  ],
  [
    /^packages\/core\/src\/engine\/(?:authority|model|snapshot|game-events|event-tiers)\.ts$/,
    ["test:protocol"],
  ],
  [
    /^(?:packages\/core\/src\/room\/(?:room|room-record|room-persistence)\.ts$|apps\/server\/src\/room-persistence\.ts$|packages\/core\/src\/engine\/snapshot\.ts$)/,
    ["test:recovery", "test:reaction-deadline-recovery"],
  ],
  [
    /^(?:packages\/core\/src\/room\/(?:reaction-deadline|watchdogs|player-submissions)|apps\/server\/src\/server)\.ts$/,
    ["test:reaction-deadline-recovery"],
  ],
  [
    /^(?:apps\/client\/src\/app\/components\/board\/|packages\/core\/src\/engine\/(?:geometry|theme)\.ts$)|\.css$/,
    ["check:board"],
  ],
  [/^apps\/client\/(?:src\/|public\/)/, []],
  [/^AGENTS\.md$/, ["check:agents-budget"]],
  [
    /^(?:scripts\/(?:build-dist|bundle-client|dist-freshness|packaged-maps)\.ts$|apps\/client\/asset-plugin\.ts$|bunfig\.toml$)/,
    ["test:build"],
  ],
  [/^scripts\/(?:bun-release|test-lock|test-source-scan)\.ts$/, ["test:release-guard"]],
  [
    /^scripts\/(?:pr-merge(?:-cleanup|-checks|-receipts)?|change-classification)\.ts$/,
    ["test:merge"],
  ],
  [/^scripts\/pr-merge-cleanup\.ts$/, ["test:merge-cleanup"]],
  [
    /^scripts\/(?:pr-release|release|apptest|apptest-internal|huawei-connect|android-apk|mobile-source|build-harmony|harmony-app|harmony-version)\.ts$/,
    ["test:merge"],
  ],
];

const behavior = new Set(["check:goldens", "check:sim-bench", ...Object.keys(slow)]);
const packageCheck = (name: string): Check => ({
  name,
  command: [process.execPath, "run", name],
  ...(name === "test" ? { env: { DAFUNG_SLOW: "" } } : {}),
});
const slowCheck = (name: string, files: string[]): Check => ({
  name,
  command: [process.execPath, "scripts/bun-release.ts", "--files", ...files],
  env: { DAFUNG_SLOW: "1" },
});

// 文件路径和类型始终参与回执。通用门槛保守纳入整树，模拟按运行依赖和各自台账取内容。
export function checkReadsFile(check: Check, file: string): boolean {
  if (file === BENCH_RANGES) {
    return (
      ["check:sim-bench", "check:fmt", "test:merge"].includes(check.name) ||
      check.name.startsWith("慢例:")
    );
  }
  if (check.name !== "check:sim-bench" && check.name !== "check:goldens") return true;
  if (GOLDEN_LEDGER.test(file)) return check.name === "check:goldens";
  return (
    /^(?:scripts\/|packages\/core\/|apps\/server\/|test\/fixtures\/|[^/]+$)/.test(file) ||
    file.endsWith("/package.json")
  );
}

export function checksFor(
  base: string,
  target: string,
  paths: string[],
  jj: Jj,
  preflight = false,
): Check[] {
  const selected = new Set(
    preflight
      ? ["typecheck"]
      : ["lint", "check:fmt", "check:links", "check:rule-docs", "typecheck"],
  );
  const baseFiles = new Set(jj("file", "list", "-r", base).split("\n"));
  const targetFiles = new Set(jj("file", "list", "-r", target).split("\n"));
  const changedSlow: string[] = [];
  for (const file of paths) {
    const matches = rules.filter(([pattern]) => pattern.test(file));
    const newUnregisteredScript =
      /^scripts\/.+\.(?:ts|mjs)$/.test(file) &&
      !baseFiles.has(file) &&
      matches.every(([, ids]) => ids.length === 1 && ids[0] === "typecheck:scripts");
    if ((matches.length === 0 && existsSync(file)) || newUnregisteredScript)
      throw new Error(`未知影响域:${file},请补充收口检查规则`);
    const isSlow =
      TEST_CASE.test(file) &&
      existsSync(file) &&
      readFileSync(file, "utf8").includes("DAFUNG_SLOW");
    const needsClassification =
      isSlow || matches.some(([, ids]) => ids.some((id) => behavior.has(id)));
    const commentOnly =
      needsClassification &&
      /\.[cm]?[jt]sx?$/.test(file) &&
      baseFiles.has(file) &&
      targetFiles.has(file) &&
      classifyChange(
        file,
        jj("file", "show", "-r", base, file),
        jj("file", "show", "-r", target, file),
      ) === "comment-only";
    for (const [, ids] of matches)
      for (const id of ids) if (!commentOnly || !behavior.has(id)) selected.add(id);
    if (isSlow && !commentOnly) changedSlow.push(file);
  }
  const covered = new Set([...selected].flatMap((id) => slow[id] ?? []));
  const remaining = changedSlow.filter((file) => !covered.has(file));
  const checks = [...selected].map((id) =>
    slow[id] ? slowCheck(id, slow[id]!) : packageCheck(id),
  );
  for (const file of remaining) checks.push(slowCheck(`慢例:${file}`, [file]));
  if (!preflight) checks.push(packageCheck("test"), packageCheck("build:bundle"));
  return checks;
}
