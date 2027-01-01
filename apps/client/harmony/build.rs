fn main() {
    // 上游 tauri-build 在构建主机上判断 target_env，交叉编译时需要在这里注册 N-API。
    napi_build_ohos::setup();
    println!("cargo:rerun-if-changed=../../../package.json");
    println!("cargo:rerun-if-changed=dist");
    tauri_build::build();
}
