import { copyFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkHarmonyVersion } from "./harmony-version";
import { assertMobileSource, prepareMobileSource } from "./mobile-source";

// 先启动异步的鸿蒙工具链，安卓在自己的目录中同时构建。两者由同一个发版锁保护。
export async function buildHarmonyApp(
  config: { buildRoot: string; bun: string },
  commit: string,
  out: string,
) {
  const root = config.buildRoot + "-harmony";
  prepareMobileSource(commit, root, config.bun);
  const signed = join(root, "tmp/dafung-release.app");
  // 发版从锁定模板重新生成工程，不能带入本地调试修改或上次签好的包。
  rmSync(join(root, "apps/client/harmony/gen"), { recursive: true, force: true });
  rmSync(signed, { force: true });
  console.log("[harmony] 构建并签名 APP");
  const build = Bun.spawn(["bash", "apps/client/harmony/build.sh", "release"], {
    cwd: root,
    env: { ...process.env, PATH: dirname(config.bun) + ":" + process.env.PATH },
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await build.exited) !== 0) throw new Error("鸿蒙 APP 构建或签名验证失败");
  assertMobileSource(commit, root);
  const meta = checkHarmonyVersion(signed);
  const path = join(out, `v${meta.version}-harmony.app`);
  copyFileSync(signed, path);
  return { path, ...meta };
}
