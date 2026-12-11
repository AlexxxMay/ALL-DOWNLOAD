//! Обход DPI (zapret: winws + WinDivert) для скачивания YouTube из России.
//!
//! winws перехватывает трафик хостов из списка и подделывает пакеты так,
//! чтобы ТСПУ провайдера не распознал соединение. Запуск требует прав
//! администратора (Windows показывает запрос UAC). Работает только в Windows.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DpiStatus {
    pub supported: bool,
    pub running: bool,
    pub strategy: String,
    pub message: String,
}

pub const STRATEGIES: [&str; 2] = ["standard", "strong"];

/// Домены YouTube — попадают под перехват (hostlist zapret).
const HOSTS: &[&str] = &[
    "youtube.com",
    "youtu.be",
    "googlevideo.com",
    "ytimg.com",
    "youtube-nocookie.com",
    "googleapis.com",
    "ggpht.com",
    "googleusercontent.com",
];

/// Чистая сборка аргументов winws (тестируется без запуска процесса).
///
/// Стратегии:
/// * `standard` — `fake,split2` для TLS + `fake` для QUIC (рекомендация
///   zapret для YouTube: split2 обходит TLS 1.3, fake — QUIC);
/// * `strong` — `multisplit` с seqovl для упрямых провайдеров.
pub fn build_args(strategy: &str, hostlist: &Path, fake_dir: &Path) -> Result<Vec<String>, String> {
    let hl = hostlist.to_string_lossy().into_owned();
    let tls = fake_dir.join("tls_clienthello_www_google_com.bin");
    let quic = fake_dir.join("quic_initial_www_google_com.bin");

    let mut args: Vec<String> = vec!["--wf-tcp=443".into(), "--wf-udp=443".into()];
    match strategy {
        "standard" => {
            args.push("--filter-tcp=443".into());
            args.push(format!("--hostlist={hl}"));
            args.extend(
                [
                    "--dpi-desync=fake,split2",
                    "--dpi-desync-split-pos=1",
                    "--dpi-desync-autottl=2",
                    "--dpi-desync-fooling=md5sig",
                    "--dpi-desync-repeats=6",
                    "--dpi-desync-fake-tls=",
                ]
                .iter()
                .map(|s| s.to_string()),
            );
            // последний элемент — путь к fake-TLS
            let last = args.len() - 1;
            args[last] = format!("--dpi-desync-fake-tls={}", tls.display());
            args.push("--new".into());
            args.push("--filter-udp=443".into());
            args.push(format!("--hostlist={hl}"));
            args.extend(
                ["--dpi-desync=fake", "--dpi-desync-repeats=11"]
                    .iter()
                    .map(|s| s.to_string()),
            );
            args.push(format!("--dpi-desync-fake-quic={}", quic.display()));
        }
        "strong" => {
            args.push("--filter-tcp=443".into());
            args.push(format!("--hostlist={hl}"));
            args.extend(
                [
                    "--dpi-desync=multisplit",
                    "--dpi-desync-split-pos=1,midsld",
                    "--dpi-desync-split-seqovl=1",
                    "--dpi-desync-autottl=2",
                    "--dpi-desync-fooling=md5sig",
                ]
                .iter()
                .map(|s| s.to_string()),
            );
            args.push("--new".into());
            args.push("--filter-udp=443".into());
            args.push(format!("--hostlist={hl}"));
            args.extend(
                ["--dpi-desync=fake", "--dpi-desync-repeats=11"]
                    .iter()
                    .map(|s| s.to_string()),
            );
            args.push(format!("--dpi-desync-fake-quic={}", quic.display()));
        }
        other => return Err(format!("Неизвестная стратегия обхода DPI: {other}")),
    }
    Ok(args)
}

/// Склейка аргументов в одну строку для PowerShell `-ArgumentList`:
/// аргументы с пробелами (пути) заключаются в кавычки.
pub fn join_for_shell(args: &[String]) -> String {
    args.iter()
        .map(|a| {
            if a.contains(' ') {
                format!("\"{a}\"")
            } else {
                a.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Записывает hostlist YouTube во временный каталог и возвращает путь.
pub fn write_hostlist(dir: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Не удалось создать каталог: {e}"))?;
    let path = dir.join("list-youtube.txt");
    let mut body = HOSTS.join("\n");
    body.push('\n');
    fs::write(&path, body).map_err(|e| format!("Не удалось записать hostlist: {e}"))?;
    Ok(path)
}

fn find_winws(resource_dir: Option<&Path>) -> Option<PathBuf> {
    crate::ytdlp::find_binary(&["winws.exe"], "winws.exe", resource_dir)
}

#[cfg(windows)]
fn hide(cmd: &mut std::process::Command) {
    crate::ytdlp::hide_console(cmd);
}

#[cfg(windows)]
fn powershell_run(script: &str) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    let out = cmd
        .output()
        .map_err(|e| format!("Не удалось запустить PowerShell: {e}"))?;
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !out.status.success() {
        return Err(if err.is_empty() {
            "Команда Windows завершилась с ошибкой.".into()
        } else {
            err
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(windows)]
pub fn is_running() -> bool {
    use std::process::{Command, Stdio};
    let mut cmd = Command::new("tasklist");
    cmd.args(["/FI", "IMAGENAME eq winws.exe", "/NH"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide(&mut cmd);
    match cmd.output() {
        Ok(out) => String::from_utf8_lossy(&out.stdout)
            .to_lowercase()
            .contains("winws.exe"),
        Err(_) => false,
    }
}

#[cfg(not(windows))]
pub fn is_running() -> bool {
    false
}

/// Запуск winws от имени администратора (UAC).
#[cfg(windows)]
fn start(winws: &Path, args: &[String]) -> Result<(), String> {
    let exe = winws.display().to_string().replace('\'', "''");
    let joined = join_for_shell(args).replace('\'', "''");
    let script = format!("Start-Process -FilePath '{exe}' -ArgumentList '{joined}' -WindowStyle Hidden");
    powershell_run(&script)?;
    // UAC показывается синхронно; даём процессу время поднять драйвер WinDivert.
    std::thread::sleep(std::time::Duration::from_millis(800));
    if !is_running() {
        return Err(
            "winws не запустился — возможно, запрос администратора был отклонён.".into(),
        );
    }
    Ok(())
}

#[cfg(not(windows))]
fn start(_winws: &Path, _args: &[String]) -> Result<(), String> {
    Err("Обход DPI доступен только в Windows.".into())
}

/// Остановка winws (второй запрос UAC: процесс работает под администратором).
#[cfg(windows)]
fn stop() -> Result<(), String> {
    if !is_running() {
        return Ok(());
    }
    let script =
        "Start-Process -FilePath 'taskkill.exe' -ArgumentList '/f /im winws.exe' -Verb RunAs -WindowStyle Hidden -Wait";
    powershell_run(script)?;
    std::thread::sleep(std::time::Duration::from_millis(400));
    if is_running() {
        return Err("Не удалось остановить winws — запрос администратора отклонён.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn stop() -> Result<(), String> {
    Ok(())
}

pub fn status(resource_dir: Option<&Path>, strategy: String) -> DpiStatus {
    #[cfg(windows)]
    {
        let supported = find_winws(resource_dir).is_some();
        let running = supported && is_running();
        let message = if !supported {
            "Компоненты обхода DPI не найдены (winws.exe).".to_string()
        } else if running {
            "Обход DPI активен: трафик YouTube перехватывается.".to_string()
        } else {
            "Обход DPI выключен.".to_string()
        };
        return DpiStatus {
            supported,
            running,
            strategy,
            message,
        };
    }
    #[cfg(not(windows))]
    {
        let _ = resource_dir;
        DpiStatus {
            supported: false,
            running: false,
            strategy,
            message: "Обход DPI доступен только в Windows.".to_string(),
        }
    }
}

/// Включение/выключение обхода. Настройки (стратегия) сохраняются снаружи,
/// в команде — здесь только система.
pub fn set(
    resource_dir: Option<&Path>,
    enabled: bool,
    strategy: String,
) -> Result<DpiStatus, String> {
    if !STRATEGIES.contains(&strategy.as_str()) {
        return Err(format!("Неизвестная стратегия обхода DPI: {strategy}"));
    }
    if enabled {
        let winws = find_winws(resource_dir)
            .ok_or("winws.exe не найден — компоненты обхода DPI не скачаны.")?;
        let bin_dir = winws
            .parent()
            .map(Path::to_path_buf)
            .ok_or("Не удалось определить каталог winws.")?;
        let tls = bin_dir.join("tls_clienthello_www_google_com.bin");
        let quic = bin_dir.join("quic_initial_www_google_com.bin");
        if !tls.is_file() || !quic.is_file() {
            return Err("Не найдены файлы подделки zapret (fake TLS/QUIC).".into());
        }
        // Манифест зависимостей winws (составляется при сборке из таблицы
        // импортов): каждая DLL должна лежать рядом с winws.exe.
        let manifest = bin_dir.join("winws-deps.txt");
        if manifest.is_file() {
            let body = fs::read_to_string(&manifest).unwrap_or_default();
            for name in body.lines().map(str::trim).filter(|n| !n.is_empty()) {
                if !bin_dir.join(name).is_file() {
                    return Err(format!(
                        "Не найдена {name} рядом с winws.exe — пересоберите приложение."
                    ));
                }
            }
        } else if !bin_dir.join("vcruntime140.dll").is_file() {
            return Err(
                "Не найдены библиотеки Visual C++ (vcruntime140.dll) рядом с winws.exe. \
                 Пересоберите приложение — при сборке они копируются автоматически."
                    .into(),
            );
        }
        let list_dir = std::env::temp_dir().join("all-download-dpi");
        let hostlist = write_hostlist(&list_dir)?;
        let args = build_args(&strategy, &hostlist, &bin_dir)?;
        start(&winws, &args)?;
    } else {
        stop()?;
    }
    Ok(status(resource_dir, strategy))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn standard_strategy_has_split2_and_quic() {
        let args = build_args(
            "standard",
            Path::new("C:/tmp/list.txt"),
            Path::new("C:/bin"),
        )
        .unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("--wf-tcp=443"));
        assert!(joined.contains("--dpi-desync=fake,split2"));
        assert!(joined.contains("--dpi-desync-fake-quic="));
        assert!(joined.contains("--dpi-desync-fake-tls="));
        assert_eq!(args.iter().filter(|a| *a == "--new").count(), 1);
    }

    #[test]
    fn strong_strategy_has_multisplit() {
        let args = build_args(
            "strong",
            Path::new("C:/tmp/list.txt"),
            Path::new("C:/bin"),
        )
        .unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("--dpi-desync=multisplit"));
        assert!(joined.contains("midsld"));
        assert!(!joined.contains("split2"));
    }

    #[test]
    fn unknown_strategy_is_rejected() {
        assert!(build_args("nope", Path::new("l"), Path::new("f")).is_err());
    }

    #[test]
    fn shell_join_quotes_spaced_paths() {
        let args = vec![
            "--wf-tcp=443".to_string(),
            "--hostlist=C:/Program Files/list.txt".to_string(),
        ];
        assert_eq!(
            join_for_shell(&args),
            "--wf-tcp=443 \"--hostlist=C:/Program Files/list.txt\""
        );
    }

    #[test]
    fn hostlist_contains_youtube_domains() {
        let dir = PathBuf::from(std::env::temp_dir()).join("alldl-dpi-test");
        let path = write_hostlist(&dir).unwrap();
        let body = fs::read_to_string(&path).unwrap();
        assert!(body.contains("youtube.com"));
        assert!(body.contains("googlevideo.com"));
        let _ = fs::remove_dir_all(&dir);
    }
}
