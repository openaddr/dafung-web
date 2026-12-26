/** 全库静态检查一律从当前 jj 工作区取文件，路径与文档链接统一用 /。 */
export function trackedFiles(check: string): string[] {
  const proc = Bun.spawnSync(["jj", "file", "list"], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    console.error(`[${check}] jj file list 失败:\n${proc.stderr.toString()}`);
    process.exit(2);
  }
  return proc.stdout
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((path) => path.replace(/\\/g, "/"));
}
