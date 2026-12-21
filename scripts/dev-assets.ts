import type { BunPlugin } from "bun";

// 保留 WebView 同源 URL，字体和游戏资源由 public/ 直接提供。
export default {
  name: "client-public",
  setup(build) {
    build.onResolve({ filter: /^\/(assets|fonts)\// }, ({ path }) => ({ path, external: true }));
  },
} satisfies BunPlugin;
