import { expect, test } from "bun:test";
import { checkInternal, publishInternal } from "../../scripts/apptest-internal";
import { harmonyVersion } from "../../scripts/harmony-version";
import { HuaweiConnect } from "../../scripts/huawei-connect";

const target = { appId: "1000000000000000001", groupId: "team", groupName: "内部测试" };
const file = {
  ...harmonyVersion("2027.1.1"),
  fileName: "v2027.1.1-harmony.app",
  sha256: "a".repeat(64),
  bytes: new Uint8Array([1, 2, 3]),
};
const pkg = {
  packageId: "pkg",
  versionCode: file.versionCode,
  versionName: file.version,
  buildVersion: "1",
};
const draft = { releaseType: 6, testType: 3, state: 7, versionId: "new", packageList: [pkg] };

function fixture() {
  const writes: string[] = [];
  const state = {
    appId: target.appId,
    groupType: 1,
    old: [] as (typeof draft)[],
    audit: "",
    reviewState: undefined as number | undefined,
    extraGroup: false,
    shareLink: "",
    compile: 0,
    packageId: "pkg",
    host: "obs.myhuaweicloud.com",
    saved: false,
    emptyDraft: false,
    description: `群雄逐鹿 ${file.version} 鸿蒙内部测试`,
    notify: 0,
  };
  const api = new HuaweiConnect(target, "dev-token", async (url, init) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const headers = new Headers(init.headers);
    expect(init.redirect).toBe("error");
    if (hostname === state.host) {
      writes.push("upload");
      expect(headers.get("authorization")).toBe("file-only");
      expect(init.method).toBe("PUT");
      expect(init.body).toBe(file.bytes);
      return new Response();
    }
    expect(hostname).toBe("connect-api.cloud.huawei.com");
    expect(headers.get("authorization")).toBe("Bearer dev-token");
    const ok = (data: object) => Response.json({ ret: { code: 0 }, ...data });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (pathname === "/api/publish/v2/appid-list") {
      expect(searchParams.get("packageName")).toBe("cn.oapp.dafung");
      return ok({ appids: [{ key: "群雄逐鹿", value: state.appId }] });
    }
    if (headers.get("appId") === target.appId) {
      switch (pathname) {
        case "/api/app-test/v1/test-group/list":
          expect(searchParams.get("groupType")).toBe("1");
          return Response.json({
            rtnCode: 0,
            pageInfo: { current: 1, totalPage: 1 },
            groups: [{ ...target, groupType: state.groupType, addedTestersNum: 1 }],
          });
        case "/api/publish/v3/version/brief-info/list":
          expect(init.method).toBe("POST");
          if (state.emptyDraft && !state.saved)
            return ok({ versionList: [{ ...draft, packageList: [] }, ...state.old] });
          return ok({ versionList: state.saved ? [draft, ...state.old] : state.old });
        case "/api/publish/v2/app-package-info":
          return ok({ packageInfo: { ...pkg, packageId: state.packageId } });
      }
    }
    expect(searchParams.get("appId")).toBe(target.appId);
    switch (pathname) {
      case "/api/publish/v2/upload-url/for-obs":
        return ok({
          urlInfo: {
            url: `https://${state.host}/x`,
            objectId: "x",
            method: "PUT",
            headers: {
              Host: state.host,
              Authorization: "file-only",
              "x-amz-content-sha256": file.sha256,
            },
          },
        });
      case "/api/publish/v2/test/version/pkg":
        writes.push("package");
        expect(body.file).toEqual({ fileName: file.fileName, objectId: "x" });
        return ok({ pkgVersion: ["pkg"] });
      case "/api/publish/v3/package/compile/status":
        return ok({ pkgStateList: [{ pkgId: "pkg", successStatus: state.compile }] });
      case "/api/publish/v2/test/app/version":
        if (init.method === "POST") {
          writes.push("create");
          expect(body).toMatchObject({ releaseType: 6, testType: 3, onshelfSelfDetect: 0 });
          return ok({ versionId: "new" });
        }
        expect(init.method).toBe("PUT");
        expect(body).toMatchObject({ versionId: "new", pkgId: "pkg" });
        expect((body.openTestInfo.endTime - body.openTestInfo.startTime) / 86_400_000).toBe(90);
        expect(body.openTestInfo.testTaskInfo).toEqual({
          groupInfos: [{ groupId: target.groupId, bind: 1 }],
          displayArea: "1",
          needNotify: 0,
          needShareLink: 0,
        });
        writes.push("save");
        state.saved = true;
        return ok({});
      case "/api/publish/v3/app-info":
        return ok({
          appInfo: {
            ...pkg,
            versionId: "new",
            releaseState: 7,
            versionNumber: file.version,
            reviewState: state.saved ? state.reviewState : undefined,
          },
          auditInfo: { auditOpinion: state.audit },
          openTestInfo: {
            testDesc: state.description,
            testTaskInfo: {
              needNotify: state.notify,
              shareLink: state.shareLink,
              needShareLink: 0,
              groupInfos: [
                { groupId: "team", bind: Number(!state.emptyDraft || state.saved) },
                { groupId: "outside", bind: Number(state.extraGroup) },
              ],
            },
          },
        });
      case "/api/publish/v2/test/app/version/submit":
        writes.push("submit");
        expect(body).toEqual({ versionId: "new" });
        return ok({});
    }
    throw new Error("意外请求 " + pathname);
  });
  return { api, state, writes, publish: () => publishInternal(api, file, () => {}) };
}

test("预检只读，提交前固定内部组并隔离文件上传授权，已有通过意见就不再提交", async () => {
  for (const approved of [true, false]) {
    const { api, state, writes, publish } = fixture();
    state.audit = approved ? "审核通过" : "";
    if (approved) state.host = "bucket.obs.cn-north-4.myhuaweicloud.cn";
    await checkInternal(api, file);
    expect(writes).toEqual([]);
    await publish();
    expect(writes).toEqual([
      "create",
      "upload",
      "package",
      "save",
      ...(approved ? [] : ["submit"]),
    ]);
  }
});

test("仅从回执指定的同版空草稿续传，成功后重跑只核对包和内部组", async () => {
  const { api, state, writes } = fixture();
  state.emptyDraft = true;
  const previous = { phase: "上传并解析 APP", versionId: "new" };
  const resume = () => publishInternal(api, file, () => {}, previous);
  const desc = state.description;
  state.description = "其他版本";
  await expect(resume()).rejects.toThrow("草稿");
  state.description = desc;
  state.extraGroup = true;
  await expect(resume()).rejects.toThrow("草稿");
  state.extraGroup = false;
  expect(writes).toEqual([]);
  await resume();
  expect(writes).toEqual(["upload", "package", "save", "submit"]);
  writes.length = 0;
  const verify = () =>
    publishInternal(api, file, () => {}, { ...previous, phase: "已请求提交审核", pkgId: "pkg" });
  await verify();
  state.audit = "审核通过";
  expect(await verify()).toBe("审核意见通过");
  state.extraGroup = true;
  await expect(verify()).rejects.toThrow("测试范围");
  expect(writes).toEqual([]);
});

test("解析结果不明时停止，已知包沿用原 ID，版本列表滞后时按详情里的在途审核处理", async () => {
  const { api, state, writes } = fixture();
  state.emptyDraft = true;
  const resume = (phase: string, pkgId?: string) =>
    publishInternal(api, file, () => {}, { versionId: "new", phase, pkgId });
  await expect(resume("请求解析软件包")).rejects.toThrow("解析请求结果不明");
  expect(writes).toEqual([]);
  state.reviewState = 1;
  expect(await resume("核对软件包", "pkg")).toBe("等待审核");
  state.reviewState = 2;
  expect(await resume("绑定内部组", "pkg")).toBe("正在审核");
  state.reviewState = undefined;
  await expect(resume("请求提交审核", "pkg")).rejects.toThrow("提交结果不明");
  expect(writes).toEqual(["save"]);
});

test("错应用、外部组、已上传和审核在途都在首次写入前停止", async () => {
  for (const [change, reason] of [
    [{ appId: "other" }, "华为应用不匹配"],
    [{ groupType: 0 }, "内部群组"],
    [{ old: [draft] }, "已有同版"],
    [{ old: [{ ...draft, state: 12, packageList: [] }] }, "预审中"],
  ] as const) {
    const { state, writes, publish } = fixture();
    Object.assign(state, change);
    await expect(publish()).rejects.toThrow(reason);
    expect(writes).toEqual([]);
  }
});

test("上传域名不符不发文件，解析失败或包 ID 不符不绑定，回读到额外群组、通知或分享链接不提交", async () => {
  for (const [change, reason] of [
    [{ host: "outside.invalid" }, "上传地址"],
    [{ host: "obs.myhuaweicloud.cn.outside.invalid" }, "上传地址"],
    [{ compile: 2 }, "软件包解析失败"],
    [{ packageId: "different" }, "解析结果"],
    [{ extraGroup: true }, "测试范围"],
    [{ notify: 1 }, "测试范围"],
    [{ shareLink: "https://example.test/public" }, "测试范围"],
  ] as const) {
    const { state, writes, publish } = fixture();
    Object.assign(state, change);
    await expect(publish()).rejects.toThrow(reason);
    if ("host" in change) expect(writes).toEqual(["create"]);
    else if ("compile" in change || "packageId" in change)
      expect(writes).toEqual(["create", "upload", "package"]);
    else expect(writes).toEqual(["create", "upload", "package", "save"]);
  }
});
