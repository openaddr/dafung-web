// Connect API 的开发者级服务账号只用于本机发布工具。凭据、JWT 和上传授权均不进入回执。
import { constants, sign } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const securityDir = join(homedir(), ".config/dafung-web/apptest");
const audience = "https://oauth-login.cloud.huawei.com/oauth2/v3/token";
const endpoint = "https://connect-api.cloud.huawei.com/api/";
type Transport = (url: string, init: RequestInit) => Promise<Response>;

function privateJson(file: string) {
  const path = join(securityDir, file);
  const stat = lstatSync(path);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0)
    throw new Error(`华为配置须为私有文件，请检查 ${path} 的权限`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`无法读取华为配置 ${path}`);
  }
}

function serviceToken() {
  const { key_id, sub_account, private_key, token_uri } = privateJson("service.json");
  if (!key_id || !sub_account || !private_key || token_uri !== audience)
    throw new Error("需要华为开发者级 Service Account 的私钥 JSON");
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const header = encode({ alg: "PS256", kid: key_id, typ: "JWT" });
  const payload = encode({ aud: audience, iss: sub_account, iat, exp: iat + 3600 });
  const data = header + "." + payload;
  const signature = sign("sha256", Buffer.from(data), {
    key: private_key,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: 32,
  });
  return data + "." + signature.toString("base64url");
}

export interface TestTarget {
  appId: string;
  groupId: string;
  groupName: string;
}

export function localConnect() {
  const target: TestTarget = privateJson("target.json");
  if (
    typeof target.appId !== "string" ||
    !/^\d{1,32}$/.test(target.appId) ||
    typeof target.groupId !== "string" ||
    !/^[a-zA-Z0-9-]{1,32}$/.test(target.groupId) ||
    typeof target.groupName !== "string" ||
    !target.groupName.trim()
  )
    throw new Error("缺少有效的 APP ID、内部群组 ID 或群组名");
  return new HuaweiConnect(target, serviceToken());
}

type Request = {
  method?: "GET" | "POST" | "PUT";
  app?: "header" | "query";
  query?: Record<string, string>;
  body?: object;
};

export class HuaweiConnect {
  readonly #token: string;
  constructor(
    readonly target: TestTarget,
    token: string,
    private readonly send: Transport = fetch,
  ) {
    this.#token = token;
  }

  async request<T>(path: string, options: Request = {}): Promise<T> {
    const query = new URLSearchParams(options.query);
    const headers: Record<string, string> = {
      Authorization: "Bearer " + this.#token,
      "Content-Type": "application/json",
    };
    if (options.app === "header") headers.appId = this.target.appId;
    if (options.app === "query") query.set("appId", this.target.appId);
    const url = endpoint + path + (query.size ? "?" + query : "");
    const response = await this.send(url, {
      method: options.method ?? "GET",
      headers,
      body: JSON.stringify(options.body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`华为 ${path} HTTP ${response.status}`);
    const data = (await response.json()) as T & { rtnCode: string | number; ret: { code: number } };
    // 测试群组与发布接口使用不同的业务返回码。HTTP 200 也可能是业务错误。
    const code = path.startsWith("app-test/") ? data.rtnCode : data.ret.code;
    if (code !== 0 && code !== "0") throw new Error(`华为 ${path} 业务码 ${code}`);
    return data;
  }

  async upload(fileName: string, bytes: Uint8Array<ArrayBuffer>, sha256: string) {
    type UploadTarget = {
      objectId: string;
      method: string;
      url: string;
      headers: Record<string, string>;
    };
    const { urlInfo } = await this.request<{ urlInfo: UploadTarget }>(
      "publish/v2/upload-url/for-obs",
      {
        app: "query",
        query: {
          fileName,
          contentLength: String(bytes.byteLength),
          sha256,
          chineseMainlandFlag: "1",
        },
      },
    );
    // 文件服务器只收到华为为这次上传签发的头，不能转发开发者 JWT 或跟随重定向。
    if (!URL.canParse(urlInfo.url)) throw new Error("华为上传地址无效");
    const url = new URL(urlInfo.url);
    const headers = new Headers(urlInfo.headers);
    if (
      url.protocol !== "https:" ||
      !/\.(?:myhuaweicloud\.(?:com|cn)|huaweicloud\.com|huawei\.com|dbankcloud\.cn)$/.test(
        url.hostname,
      ) ||
      urlInfo.method !== "PUT" ||
      typeof urlInfo.objectId !== "string" ||
      !urlInfo.objectId ||
      url.host !== headers.get("host") ||
      !headers.has("authorization") ||
      headers.get("x-amz-content-sha256") !== sha256
    )
      throw new Error("华为上传地址、授权或文件摘要不符");
    const response = await this.send(url.href, {
      method: "PUT",
      headers,
      body: bytes,
      redirect: "error",
      signal: AbortSignal.timeout(180_000),
    });
    if (response.status !== 200) throw new Error(`华为上传 APP 失败 HTTP ${response.status}`);
    return urlInfo.objectId;
  }
}
