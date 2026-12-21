//! Поиск yt-dlp/ffmpeg, вызовы yt-dlp (анализ JSON, запуск загрузки),
//! таймаут, разбор ошибок — порт src/main/ytdlp.js.

use serde_json::Value;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// Windows: не создавать окно консоли для консольных дочерних процессов
/// (yt-dlp, powershell, taskkill) — иначе при каждом вызове мелькает
/// пустое «окно командной строки».
pub fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

pub const YT_DLP_MISSING: &str =
    "Не найден yt-dlp. Запустите «npm run fetch-binaries» или установите yt-dlp и добавьте его в PATH.";

#[derive(Default)]
pub struct Binaries {
    pub yt_dlp: Option<PathBuf>,
    pub ffmpeg: Option<PathBuf>,
}

fn is_file(p: &Path) -> bool {
    p.is_file()
}

fn bundled_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join("bin")
}

pub(crate) fn find_binary(bundled_names: &[&str], path_name: &str, resource_dir: Option<&Path>) -> Option<PathBuf> {
    //1) ресурсы приложения ($RESOURCE/bin, запасной — плоско в $RESOURCE)
    if let Some(rd) = resource_dir {
        for name in bundled_names {
            let p = rd.join("bin").join(name);
            if is_file(&p) {
                return Some(p);
            }
            let flat = rd.join(name);
            if is_file(&flat) {
                return Some(flat);
            }
        }
    }
    //2) dev-режим: src-tauri/resources/bin (см. fetch-binaries)
    let dev = bundled_dir();
    for name in bundled_names {
        let p = dev.join(name);
        if is_file(&p) {
            return Some(p);
        }
    }
    //3) PATH
    let path_key = std::env::vars()
        .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
        .map(|(k, _)| k);
    if let Some(pk) = path_key {
        if let Some(val) = std::env::var_os(&pk) {
            for dir in std::env::split_paths(&val) {
                let mut candidates = vec![dir.join(path_name)];
                if cfg!(windows) {
                    candidates.push(dir.join(format!("{}.exe", path_name)));
                }
                for c in candidates {
                    if is_file(&c) {
                        return Some(c);
                    }
                }
            }
        }
    }
    None
}

pub fn resolve(resource_dir: Option<&Path>) -> Binaries {
    let yt_names: &[&str] = if cfg!(windows) {
        &["yt-dlp.exe"]
    } else if cfg!(target_os = "macos") {
        &["yt-dlp_macos", "yt-dlp"]
    } else {
        &["yt-dlp_linux", "yt-dlp"]
    };
    Binaries {
        yt_dlp: find_binary(yt_names, "yt-dlp", resource_dir),
        ffmpeg: find_binary(&["ffmpeg.exe", "ffmpeg"], "ffmpeg", resource_dir),
    }
}

/// PATH дочерних процессов: ресурсы + dev-каталог + текущий PATH.
fn apply_env(cmd: &mut Command, resource_dir: Option<&Path>) {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(rd) = resource_dir {
        dirs.push(rd.join("bin"));
        dirs.push(rd.to_path_buf());
    }
    dirs.push(bundled_dir());
    let key = std::env::vars()
        .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
        .map(|(k, _)| k)
        .unwrap_or_else(|| "PATH".to_string());
    let mut parts = dirs;
    if let Some(old) = std::env::var_os(&key) {
        parts.extend(std::env::split_paths(&old));
    }
    if let Ok(joined) = std::env::join_paths(parts) {
        cmd.env(key, joined);
    }
    // На Windows Python в pipe пишет в кодировке локали (cp1251) — это ломало
    // наших читателей и приводило к OSError [Errno 22] / exit120. Форсируем UTF-8.
    cmd.env("PYTHONUTF8", "1");
    cmd.env("PYTHONIOENCODING", "utf-8");
}

/// Дружелюбная ошибка по тексту yt-dlp (порта friendlyError).
pub fn friendly_error(text: &str) -> String {
    let lower = text.to_lowercase();
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let n = lines.len();
    let tail = lines
        .iter()
        .skip(n.saturating_sub(3))
        .copied()
        .collect::<Vec<_>>()
        .join(" ");

    if lower.contains("ffmpeg") && (lower.contains("not found") || lower.contains("no such file")) {
        return "ffmpeg не найден — для объединения потоков нужен ffmpeg. Установите его или добавьте в PATH.".into();
    }
    if lower.contains("unsupported url") {
        return "Ссылка не поддерживается или имеет неверный формат.".into();
    }
    if lower.contains("private video") || lower.contains("members-only") || lower.contains("sign in to confirm your identity") {
        return "Видео недоступно: оно приватное или требует авторизации.".into();
    }
    if lower.contains("age-restricted") || lower.contains("age restricted") {
        return "Видео недоступно: возрастное ограничение.".into();
    }
    if lower.contains("video unavailable")
        || lower.contains("has been removed")
        || lower.contains("deleted video")
    {
        return "Видео недоступно: удалено или скрыто автором.".into();
    }
    if lower.contains("http error 403") || lower.contains("403: forbidden") {
        return "Сервер запретил доступ к видео (ошибка 403). Попробуйте позже.".into();
    }
    if lower.contains("http error 429") || lower.contains("too many requests") {
        return "Слишком много запросов (ошибка 429). Попробуйте позже.".into();
    }
    if lower.contains("network")
        || lower.contains("timed out")
        || lower.contains("temporary failure")
        || lower.contains("could not resolve")
    {
        return "Ошибка сети: видеохостинг недоступен. Проверьте подключение к интернету.".into();
    }
    if !tail.is_empty() {
        return format!("Ошибка загрузки: {}", tail);
    }
    "Неизвестная ошибка yt-dlp. Попробуйте ещё раз.".into()
}

fn extract_json(out: &str) -> Result<Value, String> {
    let raw = out.trim();
    if raw.is_empty() {
        return Err("Пустой ответ от yt-dlp.".into());
    }
    if let Ok(v) = serde_json::from_str::<Value>(raw) {
        return Ok(v);
    }
    if let (Some(a), Some(b)) = (raw.find('{'), raw.rfind('}')) {
        if b > a {
            return serde_json::from_str(&raw[a..=b])
                .map_err(|_| "Не удалось разобрать информацию о видео.".to_string());
        }
    }
    Err("Не удалось разобрать информацию о видео.".into())
}

fn resolve_single_video(json: Value) -> Result<Value, String> {
    let mut info = json;
    let is_playlist = info.get("_type").and_then(|v| v.as_str()) == Some("playlist")
        || info
            .get("entries")
            .map(|e| e.is_array())
            .unwrap_or(false);
    if is_playlist {
        let entries: Vec<Value> = info
            .get("entries")
            .and_then(|e| e.as_array())
            .cloned()
            .unwrap_or_default();
        let first = entries
            .into_iter()
            .find(|e| e.get("formats").is_some() || e.get("url").is_some());
        info = first.ok_or("Это плейлист. Вставьте ссылку на конкретное видео.")?;
    }
    let has_formats = info
        .get("formats")
        .and_then(|f| f.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    if !has_formats {
        return Err(crate::formats::ERR_NO_FORMATS.into());
    }
    Ok(info)
}

/// Запуск yt-dlp -J с общим дедлайном240с → разбор JSON.
pub fn analyze(url: &str, resource_dir: Option<&Path>) -> Result<Value, String> {
    let bins = resolve(resource_dir);
    let yt = bins.yt_dlp.as_ref().ok_or(YT_DLP_MISSING)?;
    let mut cmd = Command::new(yt);
    cmd.args([
        "-J",
        "--no-warnings",
        "--no-playlist",
        "--playlist-items",
        "1",
        "--socket-timeout",
        "20",
        url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    apply_env(&mut cmd, resource_dir);
    hide_console(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Не удалось запустить yt-dlp: {}", e))?;

    let stdout = child
        .stdout
        .take()
        .ok_or("Не удалось прочитать вывод yt-dlp.")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Не удалось прочитать вывод yt-dlp.")?;
    let out_arc: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    let err_arc: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    let t1 = {
        let a = Arc::clone(&out_arc);
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = BufReader::new(stdout).read_to_end(&mut buf);
            *a.lock().unwrap() = String::from_utf8_lossy(&buf).into_owned();
        })
    };
    let t2 = {
        let a = Arc::clone(&err_arc);
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = BufReader::new(stderr).read_to_end(&mut buf);
            *a.lock().unwrap() = String::from_utf8_lossy(&buf).into_owned();
        })
    };

    // YouTube из России часто отвечает очень медленно (троттлинг) — прежних
    //90с не хватало: пользователь получал «Превышено время ожидания…».
    //240с + --socket-timeout20 (в args) дают медленному хостингу шанс,
    // а зависшему соединению — упасть с ошибкой сети, а не крутиться вечно.
    let deadline = Instant::now() + Duration::from_secs(240);
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(
                        "Превышено время ожидания ответа от видеохостинга. \
                         Проверьте подключение к интернету: если видеохостинг \
                         работает очень медленно или заблокирован, повторите \
                         попытку позже."
                            .into(),
                    );
                }
                thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(format!("Ошибка ожидания yt-dlp: {}", e)),
        }
    };
    let _ = t1.join();
    let _ = t2.join();
    let out = out_arc.lock().unwrap().clone();
    let err = err_arc.lock().unwrap().clone();
    if !status.success() {
        let text = if err.trim().is_empty() { &out } else { &err };
        return Err(friendly_error(text));
    }
    let json = extract_json(&out)?;
    resolve_single_video(json)
}

pub fn build_download_args(
    url: &str,
    dir: &str,
    format_spec: &str,
    merge_ext: Option<&str>,
    extract: Option<&str>,
    embed_thumbnail: bool,
) -> Vec<String> {
    let template = Path::new(dir).join("%(title)s [%(id)s].%(ext)s");
    let mut args = vec![
        "--newline".to_string(),
        "--no-warnings".to_string(),
        "--socket-timeout".to_string(),
        "20".to_string(),
        "--trim-filenames".to_string(),
        "150".to_string(),
        "-o".to_string(),
        template.to_string_lossy().into_owned(),
        "-f".to_string(),
        format_spec.to_string(),
    ];
    if let Some(m) = merge_ext {
        args.push("--merge-output-format".into());
        args.push(m.to_string());
    }
    if let Some(x) = extract {
        args.push("--extract-audio".into());
        args.push("--audio-format".into());
        args.push(x.to_string());
    }
    if embed_thumbnail {
        // Обложка (постер) вшивается внутрь файла — миниатюра в проводнике.
        // mp4/mkv — через ffmpeg (бандлим), mp3/m4a — mutagen из yt-dlp.exe.
        args.push("--embed-thumbnail".into());
    }
    args.push(url.to_string());
    args
}

#[cfg(test)]
mod build_args_tests {
    use super::build_download_args;

    #[test]
    fn embed_thumbnail_flag_optional() {
        let a = build_download_args("u", "d", "f", None, None, false);
        assert!(!a.iter().any(|x| x == "--embed-thumbnail"), "выключен → нет флага");
        let b = build_download_args("u", "d", "f", None, None, true);
        assert!(b.iter().any(|x| x == "--embed-thumbnail"), "включён → флаг есть");
        // флаг идёт перед URL (иначе yt-dlp примет его как аргумент URL)
        assert_eq!(b.last().unwrap(), "u");
        let pos = b.iter().position(|x| x == "--embed-thumbnail").unwrap();
        assert!(pos < b.len() - 1);
    }

    #[test]
    fn extract_mode_keeps_thumbnail_flag() {
        let a = build_download_args("u", "d", "f", None, Some("mp3"), true);
        assert!(a.iter().any(|x| x == "--extract-audio"));
        assert!(a.iter().any(|x| x == "--embed-thumbnail"));
    }
}

pub fn spawn_download(
    yt: &Path,
    args: &[String],
    cwd: &Path,
    resource_dir: Option<&Path>,
) -> Result<Child, String> {
    let mut cmd = Command::new(yt);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_env(&mut cmd, resource_dir);
    hide_console(&mut cmd);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // своя группа процессов — чтобы отмена гасила ffmpeg-детей
        cmd.process_group(0);
    }
    cmd.spawn()
        .map_err(|e| format!("Не удалось запустить yt-dlp: {}", e))
}

/// Завершение процесса вместе с детьми.
pub fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/pid", &child.id().to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console(&mut cmd);
        let _ = cmd.status();
        let _ = child.kill();
    }
    #[cfg(unix)]
    {
        let pid = child.id();
        let _ = Command::new("sh")
            .arg("-c")
            .arg(format!("kill -TERM -{} >/dev/null 2>&1 || true", pid))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = child.kill();
    }
}

/// Строка версии бинарника («yt-dlp 2026.12.06») или «не найден».
pub fn binary_version(bin: Option<&Path>) -> String {
    let Some(b) = bin else {
        return "не найден".into();
    };
    let mut cmd = Command::new(b);
    cmd.arg("--version").stdin(Stdio::null());
    hide_console(&mut cmd);
    match cmd.output()
    {
        Ok(out) => String::from_utf8_lossy(&out.stdout)
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .to_string(),
        Err(_) => "не найден".into(),
    }
}
