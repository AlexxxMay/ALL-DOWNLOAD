use regex::Regex;
use std::sync::LazyLock;

static RE_URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"https?://[^\s<>"\']+"#).unwrap());
static RE_DOMAIN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/\S*$").unwrap()
});

const RULES: [(&str, &[&str]); 4] = [
    ("YouTube", &["youtube.com", "youtu.be"]),
    ("Rutube", &["rutube.ru"]),
    ("ВКонтакте", &["vk.com", "vk.ru", "vkvideo.ru"]),
    ("Mail.ru", &["mail.ru"]),
];

/// Достаёт ссылку из произвольного текста (как раньше в рендере).
pub fn extract_url(input: &str) -> Option<String> {
    let s = input.trim();
    if s.is_empty() {
        return None;
    }
    let cand = if let Some(m) = RE_URL.find(s) {
        m.as_str().to_string()
    } else if RE_DOMAIN.is_match(s) {
        format!("https://{}", s)
    } else {
        return None;
    };
    let trimmed = cand.trim_end_matches(|c: char| {
        matches!(c, ',' | '.' | ';' | ':' | '!' | ')' | ']' | '"' | '\'')
    });
    Some(trimmed.to_string())
}

fn host_matches(host: &str, root: &str) -> bool {
    host == root || host.ends_with(&format!(".{}", root))
}

fn host_of(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?;
    let host = authority.split(':').next()?;
    Some(host.trim_end_matches('.').to_lowercase())
}

#[derive(Debug)]
pub struct Validated {
    pub url: String,
    pub site: String,
}

/// Проверка ссылки: поддерживаемые хосты → Ok, иначе дружелюбная ошибка.
pub fn validate_video_url(input: &str) -> Result<Validated, String> {
    let url = extract_url(input).ok_or(
        "Не удалось распознать ссылку. Вставьте ссылку на видео с YouTube, Rutube, ВКонтакте или Mail.ru.",
    )?;
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Поддерживаются только http- и https-ссылки.".into());
    }
    let host = host_of(&url).ok_or("Ссылка имеет неверный формат.")?;
    for (site, roots) in RULES {
        if roots.iter().any(|r| host_matches(&host, r)) {
            return Ok(Validated {
                url,
                site: site.to_string(),
            });
        }
    }
    Err("Поддерживаются ссылки YouTube, Rutube, ВКонтакте и Mail.ru.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn err(input: &str) -> String {
        validate_video_url(input).unwrap_err()
    }

    #[test]
    fn extract_plain_https() {
        assert_eq!(
            extract_url("https://www.youtube.com/watch?v=abc123").as_deref(),
            Some("https://www.youtube.com/watch?v=abc123")
        );
    }

    #[test]
    fn extract_without_scheme() {
        assert_eq!(
            extract_url("youtube.com/watch?v=abc").as_deref(),
            Some("https://youtube.com/watch?v=abc")
        );
    }

    #[test]
    fn extract_pastes_around_url() {
        assert_eq!(
            extract_url("  смотри сюда: https://vk.com/video-1_2, быстро!  ").as_deref(),
            Some("https://vk.com/video-1_2")
        );
    }

    #[test]
    fn extract_none_for_empty() {
        assert_eq!(extract_url(""), None);
        assert_eq!(extract_url("   "), None);
    }

    #[test]
    fn valid_youtube_www() {
        let r = validate_video_url("https://www.youtube.com/watch?v=abc").unwrap();
        assert_eq!(r.site, "YouTube");
        assert_eq!(r.url, "https://www.youtube.com/watch?v=abc");
    }

    #[test]
    fn valid_youtu_be() {
        let r = validate_video_url("https://youtu.be/abc").unwrap();
        assert_eq!(r.site, "YouTube");
    }

    #[test]
    fn valid_youtube_subdomain() {
        assert_eq!(validate_video_url("https://music.youtube.com/watch?v=a").unwrap().site, "YouTube");
    }

    #[test]
    fn valid_rutube() {
        assert_eq!(validate_video_url("https://rutube.ru/video/abc/").unwrap().site, "Rutube");
    }

    #[test]
    fn valid_vk() {
        assert_eq!(validate_video_url("https://vk.com/video-1_2").unwrap().site, "ВКонтакте");
        assert_eq!(validate_video_url("https://vk.ru/video-1_2").unwrap().site, "ВКонтакте");
        assert_eq!(validate_video_url("https://vkvideo.ru/video-1_2").unwrap().site, "ВКонтакте");
    }

    #[test]
    fn valid_mail() {
        assert_eq!(validate_video_url("https://my.mail.ru/video/abc/").unwrap().site, "Mail.ru");
        assert_eq!(validate_video_url("https://mail.ru/video/abc/").unwrap().site, "Mail.ru");
    }

    #[test]
    fn valid_bare_domain_without_scheme() {
        let r = validate_video_url("youtube.com/watch?v=abc").unwrap();
        assert_eq!(r.site, "YouTube");
        assert!(r.url.starts_with("https://"));
    }

    #[test]
    fn invalid_rejects_empty() {
        assert_eq!(err(""), "Не удалось распознать ссылку. Вставьте ссылку на видео с YouTube, Rutube, ВКонтакте или Mail.ru.");
    }

    #[test]
    fn invalid_rejects_plain_text() {
        assert_eq!(err("просто текст"), "Не удалось распознать ссылку. Вставьте ссылку на видео с YouTube, Rutube, ВКонтакте или Mail.ru.");
    }

    #[test]
    fn invalid_rejects_other_hosts() {
        assert_eq!(err("https://example.com/video"), "Поддерживаются ссылки YouTube, Rutube, ВКонтакте и Mail.ru.");
        assert_eq!(err("https://github.com/tauri"), "Поддерживаются ссылки YouTube, Rutube, ВКонтакте и Mail.ru.");
    }

    #[test]
    fn invalid_rejects_non_http_scheme() {
        assert_eq!(err("ftp://youtube.com/watch?v=a"), "Не удалось распознать ссылку. Вставьте ссылку на видео с YouTube, Rutube, ВКонтакте или Mail.ru.");
    }

    #[test]
    fn extracts_url_from_sentence() {
        let r = validate_video_url("вот ссылка https://rutube.ru/video/xyz/ посмотри").unwrap();
        assert_eq!(r.site, "Rutube");
        assert_eq!(r.url, "https://rutube.ru/video/xyz/");
    }

    #[test]
    fn rejects_lookalike_hosts() {
        // «notyoutube.com» — не YouTube
        assert_eq!(err("https://notyoutube.com/watch?v=a"), "Поддерживаются ссылки YouTube, Rutube, ВКонтакте и Mail.ru.");
        // «youtube.com.evil.example» — тоже не YouTube
        assert_eq!(err("https://youtube.com.evil.example/watch"), "Поддерживаются ссылки YouTube, Rutube, ВКонтакте и Mail.ru.");
    }

    #[test]
    fn trims_trailing_punctuation() {
        let r = validate_video_url("https://youtu.be/abc123.").unwrap();
        assert_eq!(r.url, "https://youtu.be/abc123");
    }
}
