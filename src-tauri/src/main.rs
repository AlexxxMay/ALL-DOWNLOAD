#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod dpi;
mod downloads;
mod formats;
mod progress;
mod settings;
mod validate;
mod ytdlp;

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;
use tauri::Manager;

/// Глобальное состояние приложения.
pub struct AppState {
    pub settings: Mutex<settings::SettingsStore>,
    pub downloads: downloads::Downloads,
    /// Кэш результатов анализа: url → (JSON, время).
    pub info_cache: Mutex<HashMap<String, (serde_json::Value, Instant)>>,
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let cfg = app.path().app_config_dir()?;
            let store = settings::SettingsStore::load(&cfg);
            app.manage(AppState {
                settings: Mutex::new(store),
                downloads: downloads::Downloads::default(),
                info_cache: Mutex::new(HashMap::new()),
            });
            commands::warm_versions(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::set_embed_thumbnail,
            commands::select_folder,
            commands::get_clipboard,
            commands::analyze,
            commands::start_download,
            commands::cancel_download,
            commands::list_downloads,
            commands::open_folder,
            commands::get_properties,
            commands::get_dpi_status,
            commands::set_dpi_bypass,
        ])
        .run(tauri::generate_context!())
        .expect("ошибка при запуске приложения");
}
