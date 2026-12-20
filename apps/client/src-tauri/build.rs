fn main() {
    // tauri.conf.json 从根 package.json 读取应用版本。
    println!("cargo:rerun-if-changed=../../../package.json");
    // 在 rustc 启动前生成嵌入资源，供打包阶段的 Cargo 调用复用。
    let attributes = tauri_build::Attributes::new()
        .plugin(
            "client-update",
            tauri_build::InlinedPlugin::new().commands(&["check", "download", "cancel", "install"]),
        )
        .plugin(
            "diagnostic-save",
            tauri_build::InlinedPlugin::new().commands(&["save"]),
        )
        .codegen(tauri_build::CodegenContext::new());
    tauri_build::try_build(attributes).expect("生成 Tauri 应用上下文失败");
}
