import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function run(args: string[], stdout: number) {
  const { exitCode, signalCode } = Bun.spawnSync([process.execPath, ...args], {
    stdout,
    stderr: "inherit",
  });
  if (exitCode === null) throw new Error(`模拟进程被信号 ${signalCode} 中断`);
  return exitCode;
}

// 只编译当前入口。保留磁盘路径让 check 和 update 共用工作区台账，每次读当前源码。
export function runSimulationAot(...flags: string[]): void {
  if (Bun.isStandaloneExecutable) return;
  const dir = mkdtempSync(join(tmpdir(), "dafung-sim-"));
  const output = join(dir, "simulation.aot");
  let code: number;
  try {
    // 编译信息走 stderr，stdout 只输出原模拟报告。
    const compile = ["compile", "--compile-in-place", "--no-compile-runtime", ...flags];
    code = run([...compile, "--outfile", output, Bun.main], process.stderr.fd);
    if (code === 0)
      code = run(["--aot-program-file", output, ...process.argv.slice(2)], process.stdout.fd);
  } finally {
    rmSync(dir, { recursive: true });
  }
  process.exit(code);
}
