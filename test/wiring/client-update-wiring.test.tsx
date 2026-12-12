// 不启动设备，只核对同一次更新的下载确认、取消和授权重试命令。
import { afterAll, beforeAll, expect, test } from "bun:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { HOME_TID } from "@app/screens/home/testids";
import { version } from "../../package.json";
import { ensureHappyDom, releaseHappyDom } from "./happy-dom-register";

let ClientUpdate: (typeof import("@app/screens/home/ClientUpdate"))["ClientUpdate"];

beforeAll(async () => {
  ensureHappyDom();
  (globalThis as Record<string, unknown>).__APP_VERSION__ = version;
  ({ ClientUpdate } = await import("@app/screens/home/ClientUpdate"));
});
afterAll(releaseHappyDom);

async function click(id: string) {
  const button = document.querySelector(`[data-testid="${id}"]`);
  if (!(button instanceof HTMLButtonElement)) throw new Error(`缺少按钮 ${id}`);
  await act(async () => button.click());
}

const offer = { version: "2030.1.2", bytes: 1000, newer: true };

async function withUpdate(ipc: Parameters<typeof mockIPC>[0], run: () => Promise<void>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  mockIPC(ipc);
  try {
    await act(async () => root.render(<ClientUpdate />));
    await run();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    clearMocks();
  }
}

test("仅确认新版后下载，授权未通过时可直接再次安装", async () => {
  const commands: string[] = [];
  let denied = true;
  await withUpdate(
    (command, args) => {
      commands.push(command);
      if (command === "plugin:client-update|check") return offer;
      if (command === "plugin:client-update|download") {
        expect(args).toMatchObject({ version: offer.version, bytes: offer.bytes });
      }
      if (command === "plugin:client-update|install" && denied) {
        denied = false;
        return Promise.reject({ message: "未授权" });
      }
      return null;
    },
    async () => {
      await click(HOME_TID.checkUpdate);
      expect(commands).toEqual(["plugin:client-update|check"]);
      await click(HOME_TID.updateDownload);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("未授权");
      await click(HOME_TID.updateInstall);
      expect(commands.slice(1)).toEqual([
        "plugin:client-update|download",
        "plugin:client-update|install",
        "plugin:client-update|install",
      ]);
    },
  );
});

test("取消下载后重开检查，旧下载即使完成也不会打开系统安装器", async () => {
  const download = Promise.withResolvers<void>();
  const commands: string[] = [];
  await withUpdate(
    (command) => {
      commands.push(command);
      if (command === "plugin:client-update|check") return offer;
      if (command === "plugin:client-update|download") return download.promise;
      return null;
    },
    async () => {
      await click(HOME_TID.checkUpdate);
      await click(HOME_TID.updateDownload);
      await click(HOME_TID.updateClose);
      await click(HOME_TID.checkUpdate);
      await act(async () => download.resolve());
      expect(commands).toEqual([
        "plugin:client-update|check",
        "plugin:client-update|download",
        "plugin:client-update|cancel",
        "plugin:client-update|check",
      ]);
    },
  );
});
