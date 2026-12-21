use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Настройки приложения (хранятся в app_config_dir/settings.json).
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub download_dir: String,
    /// Стратегия обхода DPI (zapret): "standard" | "strong".
    #[serde(default = "default_dpi_strategy")]
    pub dpi_strategy: String,
    /// Вшивать обложку (постер) внутрь файла — миниатюра в проводнике.
    #[serde(default)]
    pub embed_thumbnail: bool,
}

fn default_dpi_strategy() -> String {
    "standard".to_string()
}

pub struct SettingsStore {
    file: PathBuf,
    pub settings: Settings,
}

/// Каталог по умолчанию: ~/Downloads (HOME/USERPROFILE).
fn default_download_dir() -> String {
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let p = PathBuf::from(home).join("Downloads");
        return p.to_string_lossy().into_owned();
    }
    "./downloads".to_string()
}

impl SettingsStore {
    pub fn load(cfg_dir: &Path) -> Self {
        let file = cfg_dir.join("settings.json");
        let mut settings = Settings {
            download_dir: default_download_dir(),
            dpi_strategy: default_dpi_strategy(),
            embed_thumbnail: false,
        };
        if let Ok(raw) = fs::read_to_string(&file) {
            if let Ok(parsed) = serde_json::from_str::<Settings>(&raw) {
                if !parsed.download_dir.trim().is_empty() {
                    settings = parsed;
                }
            }
        }
        let _ = fs::create_dir_all(&settings.download_dir);
        Self { file, settings }
    }

    pub fn save(&self) {
        if let Some(parent) = self.file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&self.settings) {
            let _ = fs::write(&self.file, json);
        }
    }

    pub fn set_download_dir(&mut self, dir: String) {
        let _ = fs::create_dir_all(&dir);
        self.settings.download_dir = dir;
        self.save();
    }

    pub fn set_embed_thumbnail(&mut self, v: bool) {
        self.settings.embed_thumbnail = v;
        self.save();
    }
}
