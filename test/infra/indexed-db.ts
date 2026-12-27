import { IDBFactory } from "fake-indexeddb";
import { latestGameArchiveFailure } from "@app/gameLogArchive";

async function clearDatabases(factory: IDBFactory) {
  // 对局归档串行写入，等最后一笔落定。故障用例自行断言归档失败的内容。
  await latestGameArchiveFailure();
  for (const { name } of await factory.databases()) {
    if (name === undefined) throw new Error("测试数据库缺少名称");
    await new Promise<void>((resolve, reject) => {
      // 触发 versionchange，让客户端释放缓存的数据库连接。
      const request = factory.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error(`测试数据库仍被占用：${name}`));
    });
  }
}

/** Bun 的 aroundEach 在 beforeEach 前安装独立的 IndexedDB，在 afterEach 卸载组件和控制器后还原。 */
export async function withIndexedDb(runTest: () => Promise<void>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const factory = new IDBFactory();
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  try {
    await runTest();
  } finally {
    try {
      await clearDatabases(factory);
    } finally {
      if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
      else Reflect.deleteProperty(globalThis, "indexedDB");
    }
  }
}
