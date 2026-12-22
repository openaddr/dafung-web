import type { BunPlugin } from "bun";
import tailwind from "bun-plugin-tailwind";

// 保留 WebView 同源 URL，字体和游戏资源由 public/ 直接提供。
export default {
  name: "client-assets",
  setup(build) {
    build.onResolve({ filter: /^\/(assets|fonts)\// }, ({ path }) => ({ path, external: true }));
    return tailwind.setup(build);
  },
} satisfies BunPlugin;
