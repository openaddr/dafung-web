import { expect, test } from "bun:test";
import { join, resolve } from "node:path";

// Tauri CLI 在没有 npm 的环境中可能漏查 JS 包。API 与插件允许补丁号不同。
test("安卓原生库与客户端 JS 包的主、次版本一致", async () => {
  const client = resolve(import.meta.dir, "../../apps/client");
  const lock = Bun.TOML.parse(await Bun.file(join(client, "src-tauri/Cargo.lock")).text()) as {
    package: { name: string; version: string }[];
  };
  for (const [pkg, crate] of [
    ["@tauri-apps/api", "tauri"],
    ["@tauri-apps/plugin-clipboard-manager", "tauri-plugin-clipboard-manager"],
  ]) {
    const js = await Bun.file(Bun.resolveSync(`${pkg}/package.json`, client)).json();
    const native = lock.package.filter((item) => item.name === crate);
    expect(native, crate).toHaveLength(1);
    expect(js.version.split(".").slice(0, 2), pkg).toEqual(
      native[0].version.split(".").slice(0, 2),
    );
  }
});
