#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_clipboard_manager::init())
    .setup(|app| {
      #[cfg(target_os = "android")]
      app.handle().plugin(
        tauri::plugin::Builder::<_, ()>::new("client-update")
          .setup(|_, api| {
            api.register_android_plugin("com.dafung.web", "ClientUpdatePlugin")?;
            Ok(())
          })
          .build(),
      )?;
      #[cfg(target_os = "android")]
      app.handle().plugin(
        tauri::plugin::Builder::<_, ()>::new("diagnostic-save")
          .setup(|_, api| {
            api.register_android_plugin("com.dafung.web", "DiagnosticSavePlugin")?;
            Ok(())
          })
          .build(),
      )?;
      // 日志插件两档都挂(#1060):构建档位切 release 后不再丢 logcat 排查通道
      // (原 cfg!(debug_assertions) 门控使 release 包原生日志静默);级别仍 Info。
      app.handle().plugin(
        tauri_plugin_log::Builder::default()
          .level(log::LevelFilter::Info)
          .build(),
      )?;
      Ok(())
    })
    .run(tauri::tauri_build_context!())
    .expect("error while running tauri application");
}
