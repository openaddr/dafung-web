#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("harmony")
                .js_init_script("window.DafungHarmony = true;")
                .build(),
        )
        .run(tauri::generate_context!())
        .expect("鸿蒙客户端启动失败");
}
