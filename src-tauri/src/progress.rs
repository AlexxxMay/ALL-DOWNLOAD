use regex::Regex;
use std::sync::LazyLock;

static RE_PROGRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\[download\]\s+([\d.]+)%\s+of\s+(?:~\s*)?(\S+)(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?")
        .unwrap()
});
static RE_DEST: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[download\]\s+Destination:\s+(.+)$").unwrap());
static RE_MERGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"^\[Merger\]\s+Merging formats into\s+"(.+)"$"#).unwrap());
static RE_EXTRACT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[ExtractAudio\]\s+Destination:\s+(.+)$").unwrap());
static RE_STAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\[(Merger|ExtractAudio|Fixup\w*|VideoConvertor|Metadata|ffmpeg)\]").unwrap()
});

#[derive(Debug, PartialEq)]
pub enum LineEvent {
    Destination { file: String },
    Final { file: String },
    Progress {
        percent: f64,
        total: String,
        speed: Option<String>,
        eta: Option<String>,
    },
    Processing { stage: String },
}

/// Разбор строки вывода yt-dlp — прямой порт parseLine.
pub fn parse_line(line: &str) -> Option<LineEvent> {
    if let Some(c) = RE_DEST.captures(line) {
        return Some(LineEvent::Destination {
            file: c[1].trim().to_string(),
        });
    }
    if let Some(c) = RE_MERGE.captures(line) {
        return Some(LineEvent::Final {
            file: c[1].to_string(),
        });
    }
    if let Some(c) = RE_EXTRACT.captures(line) {
        return Some(LineEvent::Final {
            file: c[1].trim().to_string(),
        });
    }
    if let Some(c) = RE_PROGRESS.captures(line) {
        if let Ok(percent) = c[1].parse::<f64>() {
            let eta = c
                .get(4)
                .map(|m| m.as_str().to_string())
                .filter(|e| e != "--:--");
            return Some(LineEvent::Progress {
                percent: percent.min(100.0),
                total: c[2].to_string(),
                speed: c.get(3).map(|m| m.as_str().to_string()),
                eta,
            });
        }
    }
    if let Some(c) = RE_STAGE.captures(line) {
        return Some(LineEvent::Processing {
            stage: c[1].to_string(),
        });
    }
    None
}

pub fn stage_text(stage: &str) -> String {
    match stage {
        "Merger" => "Объединение потоков…",
        "ExtractAudio" => "Извлечение аудио…",
        "VideoConvertor" => "Конвертация видео…",
        s if s.starts_with("Fixup") => "Обработка…",
        "Metadata" => "Применение метаданных…",
        _ => "Обработка…",
    }
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_video_progress() {
        let e = parse_line("[download]  27.4% of 118.92MiB at 10.63MiB/s ETA 00:08").unwrap();
        match e {
            LineEvent::Progress { percent, total, speed, eta } => {
                assert!((percent - 27.4).abs() < 1e-9);
                assert_eq!(total, "118.92MiB");
                assert_eq!(speed.as_deref(), Some("10.63MiB/s"));
                assert_eq!(eta.as_deref(), Some("00:08"));
            }
            other => panic!("не то событие: {:?}", other),
        }
    }

    #[test]
    fn parses_progress_without_speed_eta() {
        let e = parse_line("[download]  27.4% of 118.92MiB").unwrap();
        match e {
            LineEvent::Progress { percent, total, speed, eta } => {
                assert!((percent - 27.4).abs() < 1e-9);
                assert_eq!(total, "118.92MiB");
                assert!(speed.is_none());
                assert!(eta.is_none());
            }
            other => panic!("не то событие: {:?}", other),
        }
    }

    #[test]
    fn ignores_placeholder_eta() {
        let e = parse_line("[download]  50.0% of 10MiB at 1MiB/s ETA --:--").unwrap();
        match e {
            LineEvent::Progress { eta, .. } => assert!(eta.is_none()),
            other => panic!("не то событие: {:?}", other),
        }
    }

    #[test]
    fn parses_destination() {
        let e = parse_line("[download] Destination: /tmp/видео [abc].mp4").unwrap();
        assert_eq!(e, LineEvent::Destination { file: "/tmp/видео [abc].mp4".into() });
    }

    #[test]
    fn parses_final_from_merger() {
        let e = parse_line(r#"[Merger] Merging formats into "/tmp/видео [abc].mkv""#).unwrap();
        assert_eq!(e, LineEvent::Final { file: "/tmp/видео [abc].mkv".into() });
    }

    #[test]
    fn parses_final_from_extract_audio() {
        let e = parse_line("[ExtractAudio] Destination: /tmp/видео [abc].m4a").unwrap();
        assert_eq!(e, LineEvent::Final { file: "/tmp/видео [abc].m4a".into() });
    }

    #[test]
    fn parses_processing_stages() {
        assert_eq!(
            parse_line("[Merger] Merging formats into not-an-quoted.mkv"),
            Some(LineEvent::Processing { stage: "Merger".into() })
        );
        assert_eq!(
            parse_line("[ExtractAudio] Destination: x"),
            Some(LineEvent::Final { file: "x".into() })
        );
        assert_eq!(
            parse_line("[FixupM3u8] Fixing m3u8"),
            Some(LineEvent::Processing { stage: "FixupM3u8".into() })
        );
    }

    #[test]
    fn ignores_unrelated_lines() {
        assert_eq!(parse_line("[debug] Command line: yt-dlp -J"), None);
        assert_eq!(parse_line(""), None);
        assert_eq!(parse_line("ERROR: some error"), None);
    }

    #[test]
    fn stage_texts() {
        assert_eq!(stage_text("Merger"), "Объединение потоков…");
        assert_eq!(stage_text("ExtractAudio"), "Извлечение аудио…");
        assert_eq!(stage_text("FixupM3u8"), "Обработка…");
        assert_eq!(stage_text("Whatever"), "Обработка…");
    }

    #[test]
    fn clamps_over_100_percent() {
        let e = parse_line("[download] 105.0% of 10MiB").unwrap();
        match e {
            LineEvent::Progress { percent, .. } => assert!((percent - 100.0).abs() < 1e-9),
            other => panic!("не то событие: {:?}", other),
        }
    }
}
