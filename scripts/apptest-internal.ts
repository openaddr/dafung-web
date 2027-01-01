// 只处理已有的 AppTest 内部群组。版本列表、审核意见与群组可安装状态是三件事。
import project from "../apps/client/harmony/tauri.conf.json";
import type { HuaweiConnect } from "./huawei-connect";
import type { harmonyVersion } from "./harmony-version";

type Version = ReturnType<typeof harmonyVersion>;
type Package = {
  packageId: string;
  versionName: string;
  versionCode: number;
  buildVersion: string;
};
type Brief = {
  versionId: string;
  releaseType: number;
  testType?: number;
  state: number;
  packageList?: Package[];
};
type Group = { groupId: string; groupName: string; groupType: number; addedTestersNum: number };
type Task = {
  groupInfos: { groupId: string; bind: number }[];
  needNotify: number;
  needShareLink: number;
  shareLink?: string;
};
type Detail = {
  appInfo: {
    versionId: string;
    releaseState: number;
    reviewState?: number;
    versionNumber: string;
    versionCode: number;
    buildVersion: string;
  };
  auditInfo?: { auditOpinion: string };
  openTestInfo?: { testDesc: string; testTaskInfo: Task };
};
export const MAX_INVITATION_TEST_DAYS = 90;
const invitation = { releaseType: 6, testType: 3 };
const testVersion = "publish/v2/test/app/version";
const states: Record<number, string> = {
  0: "正在测试",
  1: "审核不通过",
  2: "已失效",
  3: "待生效",
  4: "正在审核",
  7: "准备提交",
  10: "已停止",
  11: "已撤销",
  12: "预审中",
  13: "预审不通过",
};

async function internalGroup(api: HuaweiConnect) {
  const { appids } = await api.request<{ appids: { key: string; value: string }[] }>(
    "publish/v2/appid-list",
    { query: { packageTypes: "7", packageName: project.identifier } },
  );
  const { appId, groupId, groupName } = api.target;
  if (appids.length !== 1 || appids[0]!.key !== project.productName || appids[0]!.value !== appId)
    throw new Error(`${project.identifier} 与华为应用不匹配`);
  for (let page = 1; ; page++) {
    const { groups, pageInfo } = await api.request<{
      groups: Group[];
      pageInfo: { current: number; totalPage: number };
    }>("app-test/v1/test-group/list", {
      app: "header",
      query: { groupType: "1", current: String(page), pageSize: "10" },
    });
    if (pageInfo.current !== page || !Number.isSafeInteger(pageInfo.totalPage))
      throw new Error("华为群组分页信息异常");
    const group = groups.find((g) => g.groupId === groupId);
    if (group) {
      if (
        group.groupName !== groupName ||
        group.groupType !== 1 ||
        !Number.isSafeInteger(group.addedTestersNum) ||
        group.addedTestersNum < 1
      )
        throw new Error("指定群组不是预期的非空内部群组");
      return group;
    }
    if (page >= pageInfo.totalPage) throw new Error("未找到指定的鸿蒙内部群组");
  }
}

async function versions(api: HuaweiConnect) {
  const { versionList } = await api.request<{ versionList: Brief[] }>(
    "publish/v3/version/brief-info/list",
    {
      app: "header",
      method: "POST",
      body: { packageName: project.identifier },
    },
  );
  return versionList;
}

async function detail(api: HuaweiConnect, brief: Brief) {
  const data = await api.request<Detail>("publish/v3/app-info", {
    app: "query",
    query: { releaseType: String(invitation.releaseType), versionId: brief.versionId },
  });
  if (data.appInfo.versionId !== brief.versionId || data.appInfo.releaseState !== brief.state)
    throw new Error("华为版本详情与列表不一致，请稍后重新查询");
  const task = data.openTestInfo?.testTaskInfo;
  const bound = task?.groupInfos.filter((g) => g.bind !== 0);
  const internal =
    bound?.length === 1 && bound[0]!.bind === 1 && bound[0]!.groupId === api.target.groupId;
  const opinion = data.auditInfo?.auditOpinion;
  const approved = Boolean(
    opinion && opinion.includes("审核通过") && !/不通过|未通过|未审核通过|驳回/.test(opinion),
  );
  // 邀请测试即使已在审核，版本列表也可能仍为「准备提交」。
  const { reviewState } = data.appInfo;
  if (reviewState !== undefined && reviewState !== 1 && reviewState !== 2)
    throw new Error("华为审核状态未知，请核对后台");
  const review = reviewState === 1 ? "等待审核" : reviewState === 2 ? "正在审核" : undefined;
  return {
    app: data.appInfo,
    task,
    internal,
    opinion,
    approved,
    review,
    description: data.openTestInfo?.testDesc,
  };
}

function description(file: Version) {
  return `${project.productName} ${file.version} 鸿蒙内部测试`;
}

export async function checkInternal(api: HuaweiConnect, next?: Version, draftId?: string) {
  const group = await internalGroup(api);
  const list = await versions(api);
  if (draftId && list.filter((item) => item.versionId === draftId).length !== 1)
    throw new Error("未找到回执对应的唯一草稿");
  const lines = [
    `${project.productName} · ${project.identifier} · ${group.groupName} · ${group.addedTestersNum} 人`,
  ];
  for (const version of list) {
    const { releaseType, state, testType, packageList } = version;
    if (next && draftId && version.versionId === draftId) {
      if (
        releaseType !== invitation.releaseType ||
        testType !== invitation.testType ||
        state !== 7 ||
        packageList?.length
      )
        throw new Error("回执对应的测试已不是空草稿");
      const draft = await detail(api, version);
      if (
        draft.description !== description(next) ||
        draft.opinion ||
        draft.review ||
        !draft.task ||
        draft.task.groupInfos.some((g) => g.bind !== 0)
      )
        throw new Error("草稿版本说明、审核或群组有变化，停止续传");
      continue;
    }
    if (
      next &&
      packageList?.some(
        (pkg) =>
          !Number.isSafeInteger(pkg.versionCode) ||
          pkg.versionCode >= next.versionCode ||
          pkg.versionName === next.version,
      )
    )
      throw new Error("华为已有同版、更高版本或无法核对升级码的软件包");
    if (![1, 6, 7].includes(releaseType)) throw new Error("无法识别华为发布方式");
    if (releaseType !== invitation.releaseType) continue;
    const label = states[state];
    if (!Number.isInteger(state) || !label) throw new Error("未知华为测试状态 " + state);
    const packages = packageList
      ?.map(
        (pkg) =>
          `${pkg.versionName} (${pkg.versionCode}${pkg.buildVersion ? "_" + pkg.buildVersion : ""})`,
      )
      .join("、");
    let message = `${packages || "未绑定软件包"} · ${label}`;
    let resolved = [0, 1, 2, 10, 11, 13].includes(state);
    if (testType === invitation.testType && (state === 7 || state === 0)) {
      const { internal, approved, review } = await detail(api, version);
      message += internal ? " · 仅绑定目标内部组" : " · 未绑定目标组或另有群组";
      if (review) message += " · " + review;
      if (approved) message += " · 审核意见通过";
      // 已测试的内部版本也会长时间显示 7。仅在明确有通过意见且已绑定时排除这个阻塞项。
      if (state === 7) resolved = internal && approved && !review && packageList?.length === 1;
    }
    if (next && !resolved) throw new Error("有未解决的测试版本，请先在华为后台核实 " + message);
    lines.push(message);
  }
  return { lines, list, group };
}

type AppFile = Version & { fileName: string; sha256: string; bytes: Uint8Array<ArrayBuffer> };
export type Progress = { phase: string; versionId?: string; pkgId?: string };

function checkPackage(pkg: Package, pkgId: string, file: AppFile) {
  if (
    pkg.packageId !== pkgId ||
    pkg.versionName !== file.version ||
    pkg.versionCode !== file.versionCode ||
    pkg.buildVersion !== file.buildVersion
  )
    throw new Error("华为解析结果与本机鸿蒙包不一致");
}

async function waitForPackage(api: HuaweiConnect, pkgId: string, file: AppFile) {
  for (let count = 0; count < 30; count++) {
    const { pkgStateList } = await api.request<{
      pkgStateList: { pkgId: string; successStatus: number }[];
    }>("publish/v3/package/compile/status", { app: "query", query: { pkgIds: pkgId } });
    const [pkg] = pkgStateList;
    if (pkgStateList.length !== 1 || !pkg || pkg.pkgId !== pkgId)
      throw new Error("华为返回的软件包 ID 不符");
    if (pkg.successStatus === 0) {
      const { packageInfo } = await api.request<{ packageInfo: Package }>(
        "publish/v2/app-package-info",
        {
          app: "header",
          query: { packageId: pkgId },
        },
      );
      checkPackage(packageInfo, pkgId, file);
      return;
    }
    if (pkg.successStatus !== 1) throw new Error("华为软件包解析失败，状态码 " + pkg.successStatus);
    await Bun.sleep(10_000);
  }
  throw new Error("华为软件包解析超过五分钟，请在后台核对");
}

type RecordProgress = (progress: Progress) => void;

async function createDraft(
  api: HuaweiConnect,
  list: Brief[],
  file: AppFile,
  record: RecordProgress,
) {
  record({ phase: "创建邀请测试" });
  const { versionId } = await api.request<{ versionId: string }>(testVersion, {
    method: "POST",
    app: "query",
    body: { ...invitation, testDesc: description(file), onshelfSelfDetect: 0 },
  });
  if (typeof versionId !== "string" || !versionId || list.some((v) => v.versionId === versionId))
    throw new Error("华为未返回新的测试版本 ID");
  record({ phase: "上传并解析 APP", versionId });
  return versionId;
}

async function uploadPackage(
  api: HuaweiConnect,
  file: AppFile,
  versionId: string,
  record: RecordProgress,
) {
  const objectId = await api.upload(file.fileName, file.bytes, file.sha256);
  record({ phase: "请求解析软件包", versionId });
  const { pkgVersion } = await api.request<{ pkgVersion: string[] }>(
    "publish/v2/test/version/pkg",
    {
      method: "POST",
      app: "query",
      // 使用 GitHub 上按 app_gallery 发布 Profile 签名的原包。
      body: { distributeMode: 2, file: { fileName: file.fileName, objectId } },
    },
  );
  const [pkgId] = pkgVersion;
  if (pkgVersion.length !== 1 || typeof pkgId !== "string" || !pkgId)
    throw new Error("缺少唯一的软件包 ID");
  record({ versionId, pkgId, phase: "核对软件包" });
  return pkgId;
}

// 已保存或保存结果不明时只回查。只有明确停在上传前或已拿到包 ID 的空草稿能继续写入。
export async function publishInternal(
  api: HuaweiConnect,
  file: AppFile,
  record: RecordProgress,
  previous?: Progress,
) {
  if (previous) {
    const { versionId, pkgId, phase } = previous;
    if (!versionId) throw new Error("创建测试结果不明，请核对华为后台和回执");
    if (pkgId && phase !== "核对软件包") {
      await internalGroup(api);
      return verifySaved(api, file, { versionId, pkgId }, record, previous);
    }
    if (!pkgId && phase !== "上传并解析 APP")
      throw new Error("软件包解析请求结果不明，请核对华为后台和回执");
  }
  const { list, group } = await checkInternal(api, file, previous?.versionId);
  const versionId = previous ? previous.versionId! : await createDraft(api, list, file, record);
  const pkgId =
    previous?.pkgId !== undefined
      ? previous.pkgId
      : await uploadPackage(api, file, versionId, record);
  const ids = { versionId, pkgId };
  await waitForPackage(api, pkgId, file);
  if ((await internalGroup(api)).addedTestersNum !== group.addedTestersNum)
    throw new Error("上传期间内部成员数量已变化");
  record({ ...ids, phase: "绑定内部组" });
  const startTime = Date.now();
  await api.request(testVersion, {
    method: "PUT",
    app: "query",
    body: {
      ...ids,
      openTestInfo: {
        startTime,
        endTime: startTime + MAX_INVITATION_TEST_DAYS * 86_400_000,
        testDesc: description(file),
        testTaskInfo: {
          groupInfos: [{ groupId: group.groupId, bind: 1 }],
          displayArea: "1",
          needNotify: 0,
          needShareLink: 0,
        },
      },
    },
  });

  return verifySaved(api, file, ids, record);
}

async function verifySaved(
  api: HuaweiConnect,
  file: AppFile,
  ids: { versionId: string; pkgId: string },
  record: RecordProgress,
  previous?: Progress,
) {
  const { versionId, pkgId } = ids;
  const brief = (await versions(api)).find((v) => v.versionId === versionId);
  if (
    !brief ||
    brief.releaseType !== invitation.releaseType ||
    brief.testType !== invitation.testType ||
    brief.packageList?.length !== 1
  )
    throw new Error("未找到匹配的邀请测试和软件包");
  checkPackage(brief.packageList[0]!, pkgId, file);
  const { app, internal, task, approved, opinion, review } = await detail(api, brief);
  if (
    !internal ||
    task?.needNotify !== 0 ||
    task.needShareLink !== 0 ||
    task.shareLink ||
    app.versionCode !== file.versionCode ||
    app.versionNumber !== file.version ||
    app.buildVersion !== file.buildVersion
  )
    throw new Error("保存后的测试范围、通知、分享或版本不符，已停止");
  if (brief.state === 7 && !opinion) {
    if (review) {
      record({ ...ids, phase: review });
      return review;
    }
    if (previous) {
      if (previous.phase === "已请求提交审核") return previous.phase;
      throw new Error("测试已保存，提交结果不明，请核对华为后台");
    }
    record({ ...ids, phase: "请求提交审核" });
    await api.request(testVersion + "/submit", {
      method: "POST",
      app: "query",
      body: { versionId },
    });
    record({ ...ids, phase: "已请求提交审核" });
    return "已请求提交审核";
  }
  if (![0, 3, 4, 12].includes(brief.state) && !(brief.state === 7 && approved))
    throw new Error("保存后审核状态不明确或未通过，请在华为后台核实");
  const phase = brief.state === 7 ? "审核意见通过" : states[brief.state]!;
  record({ ...ids, phase });
  return phase;
}
