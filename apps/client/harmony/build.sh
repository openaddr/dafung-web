#!/usr/bin/env bash
# SDK 与签名放在工作区外，构建缓存和版本锁不与安卓共用。
set -euo pipefail
shell="$(dirname "$(realpath "$0")")"
root="$(realpath "$shell/../../..")"
cache="$HOME/.cache/dafung-web/harmony"
keys="$HOME/.config/dafung-web/harmony"
out="$root/tmp"
mkdir -p "$out"
sdk=26.0.1.470
archive="$cache/commandline-tools-linux-x64-$sdk.zip"
cli="$cache/cli-$sdk/command-line-tools"
tauri=e3bf6eb168bacc7bb5c8c32d923bb8beaf77c92b
sdk_hash=7dd9d372e70737347e8e965cad5718b1c4564b3b3a6ecd7e76891ae44526dc77
mode=${1-build}
case "$mode" in
  setup|build|sign|release) ;;
  *) echo "用法: bash apps/client/harmony/build.sh [setup|build|sign|release]" >&2; exit 2 ;;
esac

if [[ "$mode" == setup ]]; then
  mkdir -p "$cache/host" "$cache/cargo" "$cache/rustup/toolchains"
  if [[ ! -d "$cache/rustup/toolchains/stable-x86_64-unknown-linux-gnu" ]]; then
    toolchain="$(rustc +stable --print sysroot)"
    cp -a --reflink=auto "$toolchain" "$cache/rustup/toolchains/"
  fi
  if [[ ! -d "$cache/tauri/.git" ]]; then
    git init "$cache/tauri"
    git -C "$cache/tauri" fetch --depth=1 https://github.com/tauri-apps/tauri.git "$tauri"
    git -C "$cache/tauri" checkout --detach FETCH_HEAD
  fi
  if [[ ! -f "$cache/cli-$sdk/package.json" ]]; then
    if [[ ! -f "$archive" ]]; then
      echo "请从 https://developer.huawei.com/consumer/cn/download/ 下载 Linux x86 命令行工具到 $archive" >&2
      exit 1
    fi
    printf '%s  %s\n' "$sdk_hash" "$archive" | sha256sum --check
    unzip -qo "$archive" -d "$cache/cli-$sdk"
    # hvigorw 按 CommonJS 加载脚本，隔开仓库根的 type=module。
    printf '{"type":"commonjs"}\n' > "$cache/cli-$sdk/package.json"
  fi
fi

if [[ ! -x "$cli/bin/hvigorw" ]]; then
  echo "请先运行 setup，准备鸿蒙命令行工具 $sdk" >&2
  exit 1
fi
if [[ ! -d "$cache/tauri/.git" || "$(git -C "$cache/tauri" rev-parse HEAD)" != "$tauri" ]]; then
  echo "请先运行 setup，核对 $cache/tauri 是否为指定的上游版本 $tauri" >&2
  exit 1
fi
if [[ -n "$(git -C "$cache/tauri" status --porcelain)" ]]; then
  echo "鸿蒙 Tauri 源码有本地改动，请核对 $cache/tauri" >&2
  exit 1
fi
if [[ ! -e "$out/tauri" ]]; then
  ln -s "$cache/tauri" "$out/tauri"
fi
[[ "$out/tauri" -ef "$cache/tauri" ]] || { echo "tmp/tauri 不属于当前鸿蒙工具链" >&2; exit 1; }
export HOME="$cache/host" RUSTUP_HOME="$cache/rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$cache/cargo" CARGO_PROFILE_DEV_DEBUG=0 CARGO_BUILD_JOBS=7
export CARGO_NET_GIT_FETCH_WITH_CLI=true CARGO_HTTP_TIMEOUT=60
export DEVECO_SDK_HOME="$cli/sdk" OHOS_HOME="$cli/sdk/default/openharmony"
export OHOS_NDK_HOME="$OHOS_HOME" OHOS_BASE_SDK_HOME="$OHOS_HOME"
export PATH="$cache/bin:$cache/tauri/target/debug:$cache/ohrs/bin:$cli/bin:$PATH"
JAVA_HOME="$(dirname "$(dirname "$(realpath "$(command -v java)")")")"
export JAVA_HOME

if [[ "$mode" == setup ]]; then
  rustup target add aarch64-unknown-linux-ohos
  if [[ ! -x "$cache/tauri/target/debug/cargo-tauri" ]]; then
    cargo build --manifest-path "$cache/tauri/Cargo.toml" --locked -p tauri-cli \
      --no-default-features --features rustls
  fi
  CARGO_TARGET_DIR="$cache/ohrs-build" CARGO_BUILD_JOBS=4 \
    cargo install --locked --debug --root "$cache/ohrs" ohrs --version '=1.5.0'
  exit 0
fi

cargo tree --manifest-path "$shell/Cargo.toml" --target aarch64-unknown-linux-ohos --locked --depth 0 >/dev/null
if [[ "$mode" == release ]]; then
  bun "$root/scripts/build-harmony.ts" --app
  keys="$keys/release"
  key=release
  profile=release
  unsigned="$shell/gen/ohos/build/outputs/default/ohos-default-unsigned.app"
  signed="$out/dafung-release.app"
else
  bun "$root/scripts/build-harmony.ts"
  if [[ "$mode" == build ]]; then exit 0; fi
  key=debug
  profile=phone
  unsigned="$shell/gen/ohos/entry/build/default/outputs/default/entry-default-unsigned.hap"
  signed="$out/dafung-debug.hap"
fi

# 密码留在私有参数文件里，不写命令行和构建日志。
set +x
umask 077
signer="$OHOS_HOME/toolchains/lib/hap-sign-tool.jar"
args="$(mktemp "$out/sign.XXXXXX")"
trap 'unlink "$args"' EXIT
read -r password < "$keys/store.pass"
printf '"%s"\n' -jar "$signer" sign-app -mode localSign -signAlg SHA256withECDSA \
  -keyAlias "dafung-oh-$key" -keyPwd "$password" -keystorePwd "$password" \
  -keystoreFile "$keys/$key.p12" -appCertFile "$keys/$key.cer" -profileFile "$keys/$profile.p7b" \
  -inFile "$unsigned" -outFile "$signed" -compatibleVersion 12 > "$args"
unset password
java @"$args" > "$out/harmony-sign.log" 2>&1
java -jar "$signer" verify-app -inFile "$signed" -outCertChain "$out/verify.cer" \
  -outProfile "$out/verified.p7b" > "$out/harmony-verify.log" 2>&1
cmp "$keys/$profile.p7b" "$out/verified.p7b"
bun "$root/scripts/harmony-version.ts" "$signed"
echo "$key 签名已验证 $signed"
