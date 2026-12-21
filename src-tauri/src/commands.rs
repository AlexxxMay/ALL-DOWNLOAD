//! IPC-команды Tauri: браузер ссылок, папка, настройки, анализ,
//! запуск/отмена загрузок, открытие папок, свойства приложения,
//! обход DPI (zapret) для YouTube.

use crate::dpi;
use crate::downloads::{JobSnap, StartParams};
use crate::formats::{self, Opt};
use crate::validate;
use crate::ytdlp;
use crate::AppState;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// Кэш версий внешних бинарей (один на процесс — и для «Свойств», и для прогрева).
static VERSIONS: std::sync::OnceLock<(String, String)> = std::sync::OnceLock::new();

fn versions(resource_dir: Option<&Path>) -> (String, String) {
    let bins = ytdlp::resolve(resource_dir);
    VERSIONS
        .get_or_init(|| {
            (
                ytdlp::binary_version(bins.yt_dlp.as_deref()),
                ytdlp::binary_version(bins.ffmpeg.as_deref()),
            )
        })
        .clone()
}

// ─────────────────────────── настройки ───────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsOut {
    pub download_dir: String,
    pub embed_thumbnail: bool,
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> SettingsOut {
    let st = state.settings.lock().unwrap();
    SettingsOut {
        download_dir: st.settings.download_dir.clone(),
        embed_thumbnail: st.settings.embed_thumbnail,
    }
}

#[tauri::command]
pub fn set_embed_thumbnail(state: State<'_, AppState>, enabled: bool) -> bool {
    state.settings.lock().unwrap().set_embed_thumbnail(enabled);
    true
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectFolderOut {
    pub ok: bool,
    pub dir: Option<String>,
}

#[tauri::command(async)]
pub fn select_folder(app: AppHandle, state: State<'_, AppState>) -> SelectFolderOut {
    let current = state.settings.lock().unwrap().settings.download_dir.clone();
    let picked = app
        .dialog()
        .file()
        .set_title("Выберите папку для сохранения видео")
        .set_directory(current.as_str())
        .blocking_pick_folder();
    match picked {
        Some(fp) => match fp.into_path() {
            Ok(p) => {
                let dir = p.to_string_lossy().into_owned();
                state.settings.lock().unwrap().set_download_dir(dir.clone());
                SelectFolderOut {
                    ok: true,
                    dir: Some(dir),
                }
            }
            Err(_) => SelectFolderOut {
                ok: false,
                dir: None,
            },
        },
        None => SelectFolderOut {
            ok: false,
            dir: None,
        },
    }
}

// ─────────────────────────── буфер обмена ───────────────────────────

#[derive(Serialize)]
pub struct ClipboardOut {
    pub text: String,
}

fn run_capture(program: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    ytdlp::hide_console(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn normalize_clipboard(raw: String) -> String {
    raw.replace('\u{feff}', "").trim().to_string()
}

/// Вставка из системного буфера (свой IPC — работает из UI-процесса).
#[tauri::command(async)]
pub fn get_clipboard() -> Result<ClipboardOut, String> {
    let text = if cfg!(windows) {
        run_capture(
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw",
            ],
        )
    } else if cfg!(target_os = "macos") {
        run_capture("osascript", &["-e", "the clipboard as text"])
    } else {
        run_capture("wl-paste", &["--no-newline"])
            .or_else(|| run_capture("xclip", &["-selection", "clipboard", "-o"]))
            .or_else(|| run_capture("xsel", &["--clipboard", "--output"]))
    };
    match text {
        Some(t) => Ok(ClipboardOut {
            text: normalize_clipboard(t),
        }),
        None => Err("Не удалось прочитать буфер обмена. Попробуйте вставить через Ctrl+V.".into()),
    }
}

// ─────────────────────────── анализ ───────────────────────────

fn title_of(info: &serde_json::Value, fallback: &str) -> String {
    info.get("title")
        .and_then(|t| t.as_str())
        .unwrap_or(fallback)
        .to_string()
}

fn cached_info(
    state: &State<'_, AppState>,
    url: &str,
) -> Option<serde_json::Value> {
    state
        .info_cache
        .lock()
        .unwrap()
        .get(url)
        .filter(|(_, at)| at.elapsed() < Duration::from_secs(120))
        .map(|(v, _)| v.clone())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeOut {
    pub ok: bool,
    pub url: String,
    pub site: String,
    pub title: String,
    pub author: Option<String>,
    /// Длительность в СЕКУНДАХ (фронтенд сам форматирует).
    pub duration: Option<f64>,
    pub thumbnail: Option<String>,
    pub qualities: Vec<Opt>,
    pub audio_tracks: Vec<Opt>,
    pub audio_formats: Vec<Opt>,
    pub download_dir: String,
}

#[tauri::command]
pub async fn analyze(
    app: AppHandle,
    state: State<'_, AppState>,
    input: String,
) -> Result<AnalyzeOut, String> {
    let v = validate::validate_video_url(&input)?;
    let resource_dir = app.path().resource_dir().ok();
    let info = match cached_info(&state, &v.url) {
        Some(i) => i,
        None => {
            let url = v.url.clone();
            let rd = resource_dir.clone();
            let res = tauri::async_runtime::spawn_blocking(move || {
                ytdlp::analyze(&url, rd.as_deref())
            })
            .await
            .map_err(|e| format!("Ошибка анализа: {}", e))??;
            state
                .info_cache
                .lock()
                .unwrap()
                .insert(v.url.clone(), (res.clone(), Instant::now()));
            res
        }
    };

    let thumbnail = info
        .get("thumbnail")
        .and_then(|t| t.as_str())
        .map(String::from)
        .or_else(|| {
            info.get("thumbnails")
                .and_then(|t| t.as_array())
                .and_then(|a| a.last())
                .and_then(|t| t.get("url"))
                .and_then(|u| u.as_str())
                .map(String::from)
        });
    let duration = info
        .get("duration")
        .and_then(|d| d.as_f64())
        .filter(|d| d.is_finite() && *d > 0.0);
    let author = info
        .get("uploader")
        .or_else(|| info.get("channel"))
        .or_else(|| info.get("creator"))
        .and_then(|a| a.as_str())
        .map(String::from);
    let download_dir = state.settings.lock().unwrap().settings.download_dir.clone();

    Ok(AnalyzeOut {
        ok: true,
        url: v.url,
        site: v.site,
        title: title_of(&info, ""),
        author,
        duration,
        thumbnail,
        qualities: formats::build_quality_options(&info),
        audio_tracks: formats::build_audio_track_options(&info),
        audio_formats: formats::build_audio_format_options(),
        download_dir,
    })
}

// ─────────────────────────── загрузка ───────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartOut {
    pub ok: bool,
    pub job: JobSnap,
    pub warning: Option<String>,
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn start_download(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    quality_id: String,
    audio_track_id: String,
    audio_format_id: String,
    dir: Option<String>,
    quality_label: Option<String>,
    audio_track_label: Option<String>,
) -> Result<StartOut, String> {
    let v = validate::validate_video_url(&url)?;
    let download_dir = {
        let guard = state.settings.lock().unwrap();
        match dir.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            Some(d) => d.to_string(),
            None => guard.settings.download_dir.clone(),
        }
    };
    std::fs::create_dir_all(&download_dir)
        .map_err(|e| format!("Не удалось создать папку: {}", e))?;

    let resource_dir = app.path().resource_dir().ok();
    let info = match cached_info(&state, &v.url) {
        Some(i) => i,
        None => {
            let url2 = v.url.clone();
            let rd = resource_dir.clone();
            let res = tauri::async_runtime::spawn_blocking(move || {
                ytdlp::analyze(&url2, rd.as_deref())
            })
            .await
            .map_err(|e| format!("Ошибка анализа: {}", e))??;
            state
                .info_cache
                .lock()
                .unwrap()
                .insert(v.url.clone(), (res.clone(), Instant::now()));
            res
        }
    };

    let embed_thumbnail = state.settings.lock().unwrap().settings.embed_thumbnail;
    let has_ffmpeg = ytdlp::resolve(resource_dir.as_deref())
        .ffmpeg
        .is_some();
    let pick = formats::pick_download(
        &info,
        &quality_id,
        &audio_track_id,
        &audio_format_id,
        has_ffmpeg,
    )?;

    let quality_label = quality_label.unwrap_or_else(|| {
        let opts = formats::build_quality_options(&info);
        formats::option_label(&opts, &quality_id)
    });
    let audio_track_label = audio_track_label.unwrap_or_else(|| {
        let opts = formats::build_audio_track_options(&info);
        formats::option_label(&opts, &audio_track_id)
    });

    let warning = pick.warning;
    let job = state.downloads.start(
        app.clone(),
        StartParams {
            url: v.url,
            title: title_of(&info, ""),
            dir: download_dir,
            format_spec: pick.format_spec,
            merge_ext: pick.merge_ext,
            extract: pick.extract.map(|e| e.audio_format),
            quality_label,
            audio_track_label,
            embed_thumbnail,
            warning: warning.clone(),
            resource_dir,
        },
    );
    Ok(StartOut {
        ok: true,
        job,
        warning,
    })
}

#[tauri::command]
pub fn cancel_download(state: State<'_, AppState>, id: u64) -> bool {
    state.downloads.cancel(id)
}

#[tauri::command]
pub fn list_downloads(state: State<'_, AppState>) -> Vec<JobSnap> {
    state.downloads.list()
}

// ─────────────────────────── папки ───────────────────────────

#[tauri::command]
pub fn open_folder(target: String) -> Result<(), String> {
    let (program, args): (&str, Vec<String>) = if cfg!(windows) {
        ("explorer", vec![format!("/select,{}", target)])
    } else if cfg!(target_os = "macos") {
        ("open", vec!["-R".into(), target])
    } else {
        ("xdg-open", vec![target])
    };
    let status = Command::new(program)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("Не удалось открыть папку: {}", e))?;
    if !status.success() {
        return Err(format!(
            "Не удалось открыть папку (код {}).",
            status.code().unwrap_or(-1)
        ));
    }
    Ok(())
}

// ─────────────────────────── свойства ───────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PropsOut {
    pub app_version: String,
    pub platform: String,
    pub packaged: bool,
    pub install_dir: String,
    pub download_dir: String,
    pub yt_dlp: String,
    pub ffmpeg: String,
    pub credit: String,
}

#[tauri::command(async)]
pub fn get_properties(app: AppHandle, state: State<'_, AppState>) -> PropsOut {
    let resource_dir = app.path().resource_dir().ok();
    // Версии считаются запуском процессов (долго, антивирус может задерживать) —
    // кэшируем: первый вызов фоновый, остальные мгновенные.
    let (ytv, ffv) = versions(resource_dir.as_deref());
    let install_dir = resource_dir
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .to_string_lossy()
                .into_owned()
        });
    PropsOut {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH),
        packaged: cfg!(not(debug_assertions)),
        install_dir,
        download_dir: state.settings.lock().unwrap().settings.download_dir.clone(),
        yt_dlp: ytv.clone(),
        ffmpeg: ffv.clone(),
        credit: "Designed by Alex Abm".into(),
    }
}

// ─────────────────────────── обход DPI ───────────────────────────

#[tauri::command(async)]
pub fn get_dpi_status(app: AppHandle, state: State<'_, AppState>) -> dpi::DpiStatus {
    let strategy = state
        .settings
        .lock()
        .unwrap()
        .settings
        .dpi_strategy
        .clone();
    dpi::status(app.path().resource_dir().ok().as_deref(), strategy)
}

#[tauri::command(async)]
pub fn set_dpi_bypass(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    strategy: String,
) -> Result<dpi::DpiStatus, String> {
    let resource_dir = app.path().resource_dir().ok();
    let res = dpi::set(resource_dir.as_deref(), enabled, strategy.clone());
    // Настройки сохраняем только при успешном применении: если UAC отклонён,
    // состояние системы и настройки не должны разъезжаться.
    if res.is_ok() {
        let mut st = state.settings.lock().unwrap();
        st.settings.dpi_strategy = strategy;
        st.save();
    }
    res
}

/// Прогрев кэша версий в фоне — чтобы окно «Свойства» открывалось мгновенно.
pub fn warm_versions(app: AppHandle) {
    std::thread::spawn(move || {
        let resource_dir = app.path().resource_dir().ok();
        let _ = versions(resource_dir.as_deref());
    });
}
