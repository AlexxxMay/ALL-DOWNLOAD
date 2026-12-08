//! Разбор форматов из JSON yt-dlp и построение вариантов загрузки.
//! Прямой порт src/main/ytdlp.js (analyze → качество/аудио → выбор формата).

use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;
use std::cmp::Ordering;

pub const ERR_NO_FORMATS: &str = "Не удалось получить список форматов этого видео. Возможно, оно приватное, удалено или ссылка некорректна.";

#[derive(Clone, Serialize)]
pub struct Opt {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug)]
pub struct Extract {
    pub audio_format: String,
}

#[derive(Clone, Debug)]
pub struct Pick {
    pub mode: &'static str, // "video" | "audio"
    pub format_spec: String,
    pub merge_ext: Option<String>,
    pub extract: Option<Extract>,
    pub warning: Option<String>,
}

fn as_str<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(|x| x.as_str())
}

fn is_storyboard(f: &Value) -> bool {
    as_str(f, "protocol") == Some("mhtml")
        || as_str(f, "ext") == Some("mhtml")
        || as_str(f, "format_note")
            .map(|n| n.contains("storyboard"))
            .unwrap_or(false)
}

fn codec_unknown(v: Option<&str>) -> bool {
    match v {
        None => true,
        Some(s) => {
            let t = s.trim();
            t.is_empty() || t == "unknown"
        }
    }
}

fn has_video(f: &Value) -> bool {
    match as_str(f, "vcodec") {
        Some("none") => false,
        other => !codec_unknown(other),
    }
}

fn has_audio(f: &Value) -> bool {
    match as_str(f, "acodec") {
        Some("none") => false,
        other => !codec_unknown(other),
    }
}

fn is_video_only(f: &Value) -> bool {
    has_video(f) && !has_audio(f)
}

fn is_audio_only(f: &Value) -> bool {
    has_audio(f) && !has_video(f)
}

fn is_combined(f: &Value) -> bool {
    has_video(f) && has_audio(f)
}

fn fps_of(f: &Value) -> u64 {
    f.get("fps")
        .and_then(|v| v.as_f64())
        .map(|x| x.round() as u64)
        .filter(|x| *x > 0)
        .unwrap_or(30)
}

fn height_of(f: &Value) -> Option<u64> {
    f.get("height").and_then(|v| v.as_u64())
}

fn tbr_of(f: &Value) -> f64 {
    f.get("tbr")
        .or_else(|| f.get("abr"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0)
}

fn abr_of(f: &Value) -> f64 {
    f.get("abr").and_then(|v| v.as_f64()).unwrap_or(0.0)
}

fn norm_lang(f: &Value) -> String {
    let code = as_str(f, "language").or_else(|| as_str(f, "language_code"));
    code.unwrap_or("").trim().to_lowercase()
}

fn formats_array(info: &Value) -> Vec<&Value> {
    info.get("formats")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().collect())
        .unwrap_or_default()
}

fn video_pool(info: &Value) -> Vec<&Value> {
    formats_array(info)
        .into_iter()
        .filter(|f| !is_storyboard(f) && has_video(f))
        .collect()
}

fn audio_pool(info: &Value) -> Vec<&Value> {
    formats_array(info)
        .into_iter()
        .filter(|f| !is_storyboard(f) && has_audio(f))
        .collect()
}

const LANG_NAMES: &[(&str, &str)] = &[
    ("en", "Английский"),
    ("ru", "Русский"),
    ("uk", "Украинский"),
    ("be", "Белорусский"),
    ("kk", "Казахский"),
    ("uz", "Узбекский"),
    ("az", "Азербайджанский"),
    ("ka", "Грузинский"),
    ("hy", "Армянский"),
    ("tr", "Турецкий"),
    ("de", "Немецкий"),
    ("fr", "Французский"),
    ("es", "Испанский"),
    ("pt", "Португальский"),
    ("it", "Итальянский"),
    ("pl", "Польский"),
    ("cs", "Чешский"),
    ("sk", "Словацкий"),
    ("ro", "Румынский"),
    ("bg", "Болгарский"),
    ("sr", "Сербский"),
    ("hr", "Хорватский"),
    ("sl", "Словенский"),
    ("mk", "Македонский"),
    ("sq", "Албанский"),
    ("el", "Греческий"),
    ("hu", "Венгерский"),
    ("fi", "Финский"),
    ("sv", "Шведский"),
    ("no", "Норвежский"),
    ("da", "Датский"),
    ("is", "Исландский"),
    ("et", "Эстонский"),
    ("lv", "Латышский"),
    ("lt", "Литовский"),
    ("ka-ge", "Грузинский"),
    ("zh", "Китайский"),
    ("ja", "Японский"),
    ("ko", "Корейский"),
    ("ar", "Арабский"),
    ("he", "Иврит"),
    ("hi", "Хинди"),
    ("bn", "Бенгальский"),
    ("fa", "Персидский"),
    ("ur", "Урду"),
    ("th", "Тайский"),
    ("vi", "Вьетнамский"),
    ("id", "Индонезийский"),
    ("ms", "Малайский"),
    ("fil", "Филиппинский"),
    ("ca", "Каталанский"),
    ("eu", "Баскский"),
    ("gl", "Галисийский"),
    ("cy", "Валлийский"),
    ("ga", "Ирландский"),
    ("mt", "Мальтийский"),
    ("sw", "Суахили"),
    ("am", "Амхарский"),
    ("so", "Сомалийский"),
    ("mn", "Монгольский"),
    ("km", "Кхмерский"),
    ("lo", "Лаосский"),
    ("my", "Бирманский"),
    ("ne", "Непальский"),
    ("si", "Сингальский"),
    ("ta", "Тамильский"),
    ("te", "Телугу"),
    ("ml", "Малаялам"),
    ("kn", "Каннада"),
    ("gu", "Гуджарати"),
    ("pa", "Панджаби"),
    ("mr", "Маратхи"),
    ("or", "Ория"),
    ("as", "Ассамский"),
    ("sd", "Синдхи"),
    ("ps", "Пушту"),
    ("ky", "Киргизский"),
    ("tg", "Таджикский"),
    ("tk", "Туркменский"),
    ("mn-mn", "Монгольский"),
    ("zh-CN", "Китайский (упрощённый)"),
    ("zh-Hans", "Китайский (упрощённый)"),
    ("zh-TW", "Китайский (традиционный)"),
    ("zh-Hant", "Китайский (традиционный)"),
    ("pt-BR", "Португальский (Бразилия)"),
    ("es-419", "Испанский (Латинская Америка)"),
    ("en-US", "Английский (США)"),
    ("en-GB", "Английский (Великобритания)"),
];

/// «Английский (en)» / None для неизвестных и служебных кодов.
pub fn lang_label(code: &str) -> Option<String> {
    if code.is_empty() || code == "und" || code == "zxx" || code == "none" {
        return None;
    }
    let name = LANG_NAMES
        .iter()
        .find(|(c, _)| *c == code)
        .map(|(_, n)| *n)
        .or_else(|| {
            let base = code.split('-').next().unwrap_or("");
            LANG_NAMES.iter().find(|(c, _)| *c == base).map(|(_, n)| *n)
        });
    match name {
        Some(n) => Some(format!("{} ({})", n, code)),
        None => Some(code.to_uppercase()),
    }
}

fn quality_label(height: u64, fps: u64) -> String {
    if fps > 30 {
        format!("{}p{}", height, fps)
    } else {
        format!("{}p", height)
    }
}

/// Варианты качества: Лучшее → уникальные (высота, fps) по убыванию → Только аудио.
pub fn build_quality_options(info: &Value) -> Vec<Opt> {
    let mut seen: Vec<(u64, u64, Opt)> = Vec::new();
    for f in video_pool(info) {
        let Some(height) = height_of(f) else { continue };
        let fps = fps_of(f);
        if seen.iter().any(|(h, p, _)| *h == height && *p == fps) {
            continue;
        }
        seen.push((
            height,
            fps,
            Opt {
                id: format!("h{}f{}", height, fps),
                label: quality_label(height, fps),
            },
        ));
    }
    seen.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
    let mut out = vec![Opt {
        id: "best".into(),
        label: "Лучшее доступное".into(),
    }];
    out.extend(seen.into_iter().map(|(_, _, o)| o));
    out.push(Opt {
        id: "audio".into(),
        label: "Только аудио".into(),
    });
    out
}

/// Языковые дорожки аудио: Авто + отсортированные коды, у которых есть имя.
pub fn build_audio_track_options(info: &Value) -> Vec<Opt> {
    let mut langs: BTreeSet<String> = BTreeSet::new();
    for f in audio_pool(info) {
        let code = norm_lang(f);
        if lang_label(&code).is_some() {
            langs.insert(code);
        }
    }
    let mut out = vec![Opt {
        id: "auto".into(),
        label: "Авто (по умолчанию)".into(),
    }];
    out.extend(langs.into_iter().map(|code| {
        let label = lang_label(&code).unwrap_or_else(|| code.clone());
        Opt { id: code, label }
    }));
    out
}

pub fn build_audio_format_options() -> Vec<Opt> {
    [
        ("auto", "Авто (рекомендуемый)"),
        ("m4a", "m4a"),
        ("mp3", "mp3"),
        ("opus", "opus"),
        ("wav", "wav"),
    ]
    .into_iter()
    .map(|(id, label)| Opt {
        id: id.into(),
        label: label.into(),
    })
    .collect()
}

fn rank_ext(f: &Value, order: &[&str]) -> usize {
    let ext = as_str(f, "ext").unwrap_or("").to_lowercase();
    order.iter().position(|o| *o == ext).unwrap_or(50)
}

fn pick_audio_format<'a>(
    list: &[&'a Value],
    lang: Option<&str>,
    prefer: &[&str],
) -> Option<&'a Value> {
    let mut pool: Vec<&Value> = list.to_vec();
    if let Some(l) = lang {
        pool.retain(|f| norm_lang(f) == l);
        if pool.is_empty() {
            return None;
        }
    }
    pool.sort_by(|a, b| {
        rank_ext(a, prefer)
            .cmp(&rank_ext(b, prefer))
            .then(
                abr_of(b)
                    .partial_cmp(&abr_of(a))
                    .unwrap_or(Ordering::Equal),
            )
            .then(
                tbr_of(b)
                    .partial_cmp(&tbr_of(a))
                    .unwrap_or(Ordering::Equal),
            )
    });
    pool.first().copied()
}

fn compute_merge_ext(v: &str, a: &str) -> &'static str {
    match v {
        "webm" => {
            if a == "webm" || a == "ogg" {
                "webm"
            } else {
                "mkv"
            }
        }
        "mp4" => {
            if a == "ogg" {
                "mkv"
            } else {
                "mp4"
            }
        }
        _ => "mkv",
    }
}

fn sort_video_candidates(cands: Vec<&Value>) -> Vec<&Value> {
    let mut cands = cands;
    let is_mp4 = |f: &Value| {
        as_str(f, "ext")
            .map(|e| e.eq_ignore_ascii_case("mp4"))
            .unwrap_or(false)
    };
    cands.sort_by(|a, b| {
        height_of(b).unwrap_or(0)
            .cmp(&height_of(a).unwrap_or(0))
            .then(fps_of(b).cmp(&fps_of(a)))
            .then(is_video_only(b).cmp(&is_video_only(a)))
            .then(is_mp4(b).cmp(&is_mp4(a)))
            .then(
                tbr_of(b)
                    .partial_cmp(&tbr_of(a))
                    .unwrap_or(Ordering::Equal),
            )
    });
    cands
}

fn pick_combined<'a>(
    info: &'a Value,
    target: Option<(u64, u64)>,
) -> Option<&'a Value> {
    let mut pool: Vec<&Value> = video_pool(info)
        .into_iter()
        .filter(|f| is_combined(f))
        .collect();
    if let Some((th, _tf)) = target {
        pool.retain(|f| {
            match height_of(f) {
                Some(h) => h <= th,
                None => false,
            }
        });
    }
    if pool.is_empty() {
        return None;
    }
    pool.sort_by(|a, b| {
        height_of(b).unwrap_or(0)
            .cmp(&height_of(a).unwrap_or(0))
            .then(fps_of(b).cmp(&fps_of(a)))
            .then(
                tbr_of(b)
                    .partial_cmp(&tbr_of(a))
                    .unwrap_or(Ordering::Equal),
            )
    });
    pool.first().copied()
}

fn pick_smallest_combined<'a>(info: &'a Value) -> Option<&'a Value> {
    let mut pool: Vec<&Value> = video_pool(info)
        .into_iter()
        .filter(|f| is_combined(f))
        .collect();
    if pool.is_empty() {
        return None;
    }
    pool.sort_by(|a, b| {
        height_of(a)
            .unwrap_or(u64::MAX)
            .cmp(&height_of(b).unwrap_or(u64::MAX))
            .then(
                tbr_of(a)
                    .partial_cmp(&tbr_of(b))
                    .unwrap_or(Ordering::Equal),
            )
    });
    pool.first().copied()
}

fn ext_of(f: &Value) -> String {
    as_str(f, "ext").unwrap_or("").to_lowercase()
}

pub fn parse_quality_id(id: &str) -> Result<Option<(u64, u64)>, String> {
    if id.is_empty() || id == "best" {
        return Ok(None);
    }
    let rest = id
        .strip_prefix('h')
        .ok_or_else(|| "Некорректный параметр качества.".to_string())?;
    let (h, f) = rest
        .split_once('f')
        .ok_or_else(|| "Некорректный параметр качества.".to_string())?;
    let h: u64 = h
        .parse()
        .map_err(|_| "Некорректный параметр качества.".to_string())?;
    let f: u64 = f
        .parse()
        .map_err(|_| "Некорректный параметр качества.".to_string())?;
    Ok(Some((h, f)))
}

/// Выбор варианта «Видео + аудио» (порт pickVideoDownload).
pub fn pick_video_download(
    info: &Value,
    quality_id: &str,
    audio_track_id: &str,
    _audio_format_id: &str,
    has_ffmpeg: bool,
) -> Result<Pick, String> {
    let target = parse_quality_id(quality_id)?;
    let lang = match audio_track_id {
        "" | "auto" => None,
        l => Some(l.to_string()),
    };

    if target.is_none() {
        // пул — все форматы без storyboard: иначе аудио-дорожки (без высоты)
        // не попадают в кандидаты и слияние невозможно
        let pool: Vec<&Value> = formats_array(info)
            .into_iter()
            .filter(|f| !is_storyboard(f))
            .collect();
        let v: Vec<&Value> = pool.iter().copied().filter(|f| is_video_only(f)).collect();
        let a: Vec<&Value> = pool.iter().copied().filter(|f| is_audio_only(f)).collect();
        if let Some(cf) = pool.iter().copied().find(|f| is_combined(f)) {
            let spec = as_str(cf, "format_id")
                .ok_or_else(|| ERR_NO_FORMATS.to_string())?
                .to_string();
            let warning = if a.is_empty() {
                Some(
                    "Аудиодорожка не была выбрана, поэтому будет загружено видео со встроенным звуком."
                        .to_string(),
                )
            } else {
                None
            };
            return Ok(Pick {
                mode: "video",
                format_spec: spec,
                merge_ext: None,
                extract: None,
                warning,
            });
        }
        let best_v = pick_audio_or_video_any(&v, lang.as_deref(), &["m4a", "aac", "mp4", "ogg", "opus", "webm", "flac"]);
        let best_a = pick_audio_or_video_any(&a, lang.as_deref(), &["m4a", "aac", "ogg", "opus", "mp4", "webm", "flac"]);
        return match (best_v, best_a) {
            (Some(vf), Some(af)) => {
                let mut spec = format!(
                    "{}+{}",
                    as_str(vf, "format_id").ok_or(ERR_NO_FORMATS)?,
                    as_str(af, "format_id").ok_or(ERR_NO_FORMATS)?
                );
                let mut merge_ext = None;
                let mut warning = None;
                if has_ffmpeg {
                    merge_ext = Some(compute_merge_ext(&ext_of(vf), &ext_of(af)).to_string());
                } else {
                    spec = as_str(vf, "format_id").ok_or(ERR_NO_FORMATS)?.to_string();
                    warning = Some("ffmpeg не найден: будет загружено только видео, без отдельной аудиодорожки.".into());
                }
                Ok(Pick { mode: "video", format_spec: spec, merge_ext, extract: None, warning })
            }
            _ => {
                if let Some(cf) = pick_smallest_combined(info) {
                    let spec = as_str(cf, "format_id").ok_or(ERR_NO_FORMATS)?.to_string();
                    let warning = "Аудиодорожка не была выбрана, поэтому будет загружено видео со встроенным звуком.".to_string();
                    Ok(Pick { mode: "video", format_spec: spec, merge_ext: None, extract: None, warning: Some(warning) })
                } else {
                    Err(ERR_NO_FORMATS.into())
                }
            }
        };
    }

    // Конкретное качество
    let (th, _tf) = target.unwrap();
    let all: Vec<&Value> = formats_array(info)
        .into_iter()
        .filter(|f| !is_storyboard(f))
        .collect();
    // combined с высотой ≤ target — приоритет
    if let Some(cf) = all
        .iter()
        .copied()
        .find(|f| is_combined(f) && matches!(height_of(f), Some(h) if h <= th))
    {
        return Ok(Pick {
            mode: "video",
            format_spec: as_str(cf, "format_id").ok_or(ERR_NO_FORMATS)?.to_string(),
            merge_ext: None,
            extract: None,
            warning: None,
        });
    }

    // видео ≤ target (аудио-дорожки без высоты — берутся целиком)
    let v: Vec<&Value> = all
        .iter()
        .copied()
        .filter(|f| {
            is_video_only(f) && matches!(height_of(f), Some(h) if h <= th)
        })
        .collect();
    let a: Vec<&Value> = all.iter().copied().filter(|f| is_audio_only(f)).collect();
    if v.is_empty() && a.is_empty() && all.iter().all(|f| !is_video_only(f)) {
        return Err(ERR_NO_FORMATS.into());
    }
    if v.is_empty() {
        let mut avail: Vec<u64> = video_pool(info).iter().filter_map(|f| height_of(f)).collect();
        avail.sort_unstable();
        avail.dedup();
        if avail.is_empty() {
            return Err(ERR_NO_FORMATS.into());
        }
        return Err(format!(
            "Видео высотой {}p недоступно. Доступные варианты: {}.",
            th,
            avail.iter().map(|h| format!("{}p", h)).collect::<Vec<_>>().join(", ")
        ));
    }
    let mut cands = v;
    cands = sort_video_candidates(cands);
    let v = cands;
    let best_v = pick_audio_or_video_any(&v, lang.as_deref(), &["m4a", "aac", "mp4", "ogg", "opus", "webm", "flac"]);
    let best_a = pick_audio_or_video_any(&a, lang.as_deref(), &["m4a", "aac", "ogg", "opus", "mp4", "webm", "flac"]);
    match (best_v, best_a) {
        (Some(vf), Some(af)) => {
            let mut spec = format!(
                "{}+{}",
                as_str(vf, "format_id").ok_or(ERR_NO_FORMATS)?,
                as_str(af, "format_id").ok_or(ERR_NO_FORMATS)?
            );
            let mut merge_ext = None;
            let mut warning = None;
            if has_ffmpeg {
                merge_ext = Some(compute_merge_ext(&ext_of(vf), &ext_of(af)).to_string());
            } else {
                spec = as_str(vf, "format_id").ok_or(ERR_NO_FORMATS)?.to_string();
                warning = Some("ffmpeg не найден: будет загружено только видео, без отдельной аудиодорожки.".into());
            }
            Ok(Pick { mode: "video", format_spec: spec, merge_ext, extract: None, warning })
        }
        _ => {
            let mut avail: Vec<u64> = cands.iter().filter_map(|f| height_of(f)).collect();
            avail.sort_unstable();
            avail.dedup();
            let list = if avail.is_empty() {
                "—".to_string()
            } else {
                avail.iter().map(|h| format!("{}p", h)).collect::<Vec<_>>().join(", ")
            };
            Err(format!(
                "Не удалось подобрать аудиодорожку для выбранного качества. Доступно: {}.",
                list
            ))
        }
    }
}

/// Для «только аудио» и подбора дорожек: отдельный пул + fallback без языка.
fn pick_audio_or_video_any<'a>(
    pool: &[&'a Value],
    lang: Option<&str>,
    prefer: &[&str],
) -> Option<&'a Value> {
    if pool.is_empty() {
        return None;
    }
    pick_audio_format(pool, lang, prefer).or_else(|| pick_audio_format(pool, None, prefer))
}

/// Порта pickAudioDownload: ветка «Только аудио».
pub fn pick_audio_download(
    info: &Value,
    audio_track_id: &str,
    audio_format_id: &str,
) -> Result<Pick, String> {
    let lang = match audio_track_id {
        "" | "auto" => None,
        l => Some(l.to_string()),
    };
    let pool = audio_pool(info);
    if pool.is_empty() {
        return Err(ERR_NO_FORMATS.into());
    }
    let prefer: &[&str] = match audio_format_id {
        "auto" => &["m4a", "aac", "opus", "ogg", "mp4", "webm", "flac"],
        "m4a" => &["m4a", "aac"],
        "mp3" => &["mp3"],
        "opus" => &["opus"],
        "wav" => &["wav"],
        _ => &["m4a", "aac", "opus", "ogg", "mp4", "webm", "flac"],
    };
    let found = pick_audio_format(&pool, lang.as_deref(), prefer)
        .or_else(|| pick_audio_format(&pool, None, prefer));
    let Some(f) = found else {
        if lang.is_some() {
            return Err("Для выбранного языка аудио недоступно. Выберите другой язык дорожки.".into());
        }
        return Err(ERR_NO_FORMATS.into());
    };
    let ext = ext_of(f);
    let (extract, merge) = match audio_format_id {
        "auto" => (None, Some(ext.clone())),
        fmt => {
            let fmt_owned = fmt.to_string();
            if fmt_owned == ext {
                (None, Some(ext.clone()))
            } else {
                (Some(fmt_owned), None)
            }
        }
    };
    let mode_spec = format!("bestaudio/{}", prefer[0]);
    Ok(Pick {
        mode: "audio",
        format_spec: as_str(f, "format_id").map(|s| s.to_string()).unwrap_or(mode_spec),
        merge_ext: merge,
        extract: extract.map(|audio_format| Extract { audio_format }),
        warning: None,
    })
}

/// Диспетчер: качество/аудио → конкретный вариант загрузки.
pub fn pick_download(
    info: &Value,
    quality_id: &str,
    audio_track_id: &str,
    audio_format_id: &str,
    has_ffmpeg: bool,
) -> Result<Pick, String> {
    if quality_id == "audio" {
        pick_audio_download(info, audio_track_id, audio_format_id)
    } else {
        pick_video_download(info, quality_id, audio_track_id, audio_format_id, has_ffmpeg)
    }
}

/// Метка качества из списка вариантов (fallback: само значение).
pub fn option_label(options: &[Opt], id: &str) -> String {
    options
        .iter()
        .find(|o| o.id == id)
        .map(|o| o.label.clone())
        .unwrap_or_else(|| id.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn video_only(id: &str, h: Option<u64>, fps: Option<u64>, ext: &str) -> Value {
        json!({ "format_id": id, "height": h, "fps": fps, "ext": ext, "vcodec": "vp9", "acodec": "none" })
    }

    fn audio_only(id: &str, lang: Option<&str>, ext: &str) -> Value {
        let mut v = json!({ "format_id": id, "ext": ext, "vcodec": "none", "acodec": "mp4a.40.2", "abr": 128 });
        if let Some(l) = lang {
            v["language"] = json!(l);
        }
        v
    }

    fn combined(id: &str, h: Option<u64>, fps: Option<u64>, ext: &str) -> Value {
        json!({ "format_id": id, "height": h, "fps": fps, "ext": ext, "vcodec": "avc1", "acodec": "mp4a.40.2", "tbr": 2000 })
    }

    fn info(formats: Vec<Value>) -> Value {
        json!({ "formats": formats })
    }

    #[test]
    fn quality_options_from_video_only_formats() {
        let v = info(vec![
            video_only("137", Some(1080), Some(30), "mp4"),
            video_only("248", Some(1080), Some(60), "webm"),
            video_only("136", Some(720), Some(30), "mp4"),
            audio_only("140", Some("en"), "m4a"),
        ]);
        let opts = build_quality_options(&v);
        assert_eq!(opts[0].id, "best");
        let ids: Vec<&str> = opts.iter().map(|o| o.id.as_str()).collect();
        assert!(ids.contains(&"h1080f30"));
        assert!(ids.contains(&"h1080f60"));
        assert!(ids.contains(&"h720f30"));
        assert_eq!(*ids.last().unwrap(), "audio");
        assert!(opts.iter().any(|o| o.id == "h1080f60" && o.label == "1080p60"));
    }

    #[test]
    fn quality_options_from_combined_formats() {
        let v = info(vec![combined("18", Some(360), Some(30), "mp4")]);
        let opts = build_quality_options(&v);
        assert_eq!(opts[1].id, "h360f30");
        assert_eq!(opts[1].label, "360p");
    }

    #[test]
    fn storyboard_formats_are_ignored() {
        let storyboard = json!({ "format_id": "sb0", "protocol": "mhtml", "vcodec": "none", "acodec": "none" });
        let v = info(vec![storyboard, video_only("137", Some(1080), Some(30), "mp4")]);
        let opts = build_quality_options(&v);
        assert_eq!(opts.len(), 3); // best + h1080f30 + audio
    }

    #[test]
    fn audio_track_options_sorted_and_labeled() {
        let v = info(vec![
            audio_only("a1", Some("ru"), "m4a"),
            audio_only("a2", Some("en"), "m4a"),
            audio_only("a3", Some("zzz"), "m4a"),
        ]);
        let opts = build_audio_track_options(&v);
        assert_eq!(opts[0].id, "auto");
        let ids: Vec<&str> = opts.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids, vec!["auto", "en", "ru", "zzz"]);
        let en = opts.iter().find(|o| o.id == "en").unwrap();
        assert_eq!(en.label, "Английский (en)");
        let zzz = opts.iter().find(|o| o.id == "zzz").unwrap();
        assert_eq!(zzz.label, "ZZZ");
    }

    #[test]
    fn language_parsing_falls_back_to_language_code() {
        let f = json!({ "format_id": "x", "language_code": "fr", "vcodec": "none", "acodec": "aac", "ext": "m4a" });
        let v = info(vec![f]);
        let opts = build_audio_track_options(&v);
        assert_eq!(opts[1].id, "fr");
    }

    #[test]
    fn audio_format_options() {
        let opts = build_audio_format_options();
        let ids: Vec<&str> = opts.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids, vec!["auto", "m4a", "mp3", "opus", "wav"]);
    }

    #[test]
    fn best_picks_combined_format() {
        let v = info(vec![combined("18", Some(360), Some(30), "mp4")]);
        let p = pick_download(&v, "best", "auto", "auto", true).unwrap();
        assert_eq!(p.format_spec, "18");
        assert!(p.warning.is_some());
        assert!(p.merge_ext.is_none());
        assert!(p.extract.is_none());
    }

    #[test]
    fn best_merges_video_plus_audio() {
        let v = info(vec![
            video_only("137", Some(1080), Some(30), "mp4"),
            audio_only("140", Some("en"), "m4a"),
        ]);
        let p = pick_download(&v, "best", "auto", "auto", true).unwrap();
        assert_eq!(p.format_spec, "137+140");
        assert_eq!(p.merge_ext.as_deref(), Some("mp4"));
        assert!(p.warning.is_none());
    }

    #[test]
    fn best_without_ffmpeg_falls_back_to_video_only() {
        let v = info(vec![
            video_only("137", Some(1080), Some(30), "mp4"),
            audio_only("140", Some("en"), "m4a"),
        ]);
        let p = pick_download(&v, "best", "auto", "auto", false).unwrap();
        assert_eq!(p.format_spec, "137");
        assert!(p.merge_ext.is_none());
        assert!(p.warning.unwrap().contains("ffmpeg"));
    }

    #[test]
    fn specific_quality_prefers_combined() {
        let v = info(vec![
            combined("18", Some(360), Some(30), "mp4"),
            video_only("136", Some(720), Some(30), "mp4"),
        ]);
        let p = pick_download(&v, "h720f30", "auto", "auto", true).unwrap();
        // нет combined ≤720 кроме... 18 (360) подходит? pickCombined ищет ≤720: 18 → да!
        assert_eq!(p.format_spec, "18");
    }

    #[test]
    fn specific_quality_merges_video_plus_audio() {
        let v = info(vec![
            video_only("136", Some(720), Some(30), "mp4"),
            audio_only("140", Some("en"), "m4a"),
        ]);
        let p = pick_download(&v, "h720f30", "auto", "auto", true).unwrap();
        assert_eq!(p.format_spec, "136+140");
        assert_eq!(p.merge_ext.as_deref(), Some("mp4"));
    }

    #[test]
    fn specific_quality_unavailable_lists_available() {
        // запрос720p, а доступно только1080p → кандидатов ≤720 нет
        let v = info(vec![video_only("137", Some(1080), Some(30), "mp4")]);
        let err = pick_download(&v, "h720f30", "auto", "auto", true).unwrap_err();
        assert!(err.contains("720p"));
        assert!(err.contains("1080p"));
        assert!(err.contains("Доступные варианты"));
    }

    #[test]
    fn specific_quality_without_audio_track_errors() {
        // запрос1080p, есть только видео-дорожка720p (без аудио и combined)
        let v = info(vec![video_only("136", Some(720), Some(30), "mp4")]);
        let err = pick_download(&v, "h1080f30", "auto", "auto", true).unwrap_err();
        assert!(err.contains("Не удалось подобрать аудиодорожку"));
        assert!(err.contains("720p"));
    }

    #[test]
    fn audio_mode_picks_bestaudio() {
        let v = info(vec![
            video_only("137", Some(1080), Some(30), "mp4"),
            audio_only("140", Some("en"), "m4a"),
        ]);
        let p = pick_download(&v, "audio", "auto", "m4a", true).unwrap();
        assert_eq!(p.mode, "audio");
        assert_eq!(p.format_spec, "140");
        assert!(p.extract.is_none()); // ext совпал с m4a
        assert_eq!(p.merge_ext.as_deref(), Some("m4a"));
    }

    #[test]
    fn audio_mode_extracts_to_chosen_format() {
        let v = info(vec![audio_only("140", Some("en"), "m4a")]);
        let p = pick_download(&v, "audio", "auto", "mp3", true).unwrap();
        assert_eq!(p.format_spec, "140");
        assert_eq!(p.extract.as_ref().unwrap().audio_format, "mp3");
        assert!(p.merge_ext.is_none());
    }

    #[test]
    fn audio_track_filter() {
        let v = info(vec![
            audio_only("a-ru", Some("ru"), "m4a"),
            audio_only("a-en", Some("en"), "m4a"),
        ]);
        let p = pick_download(&v, "audio", "ru", "auto", true).unwrap();
        assert_eq!(p.format_spec, "a-ru");
    }

    #[test]
    fn audio_track_missing_falls_back_to_other() {
        let v = info(vec![audio_only("a-en", Some("en"), "m4a")]);
        let p = pick_download(&v, "audio", "ru", "auto", true).unwrap();
        // языка «ru» нет → fallback на любой
        assert_eq!(p.format_spec, "a-en");
    }

    #[test]
    fn audio_no_formats_errors() {
        let v = info(vec![video_only("137", Some(1080), Some(30), "mp4")]);
        let err = pick_download(&v, "audio", "auto", "auto", true).unwrap_err();
        assert!(err.contains("Не удалось получить список форматов"));
    }

    #[test]
    fn merge_ext_rules() {
        assert_eq!(compute_merge_ext("webm", "webm"), "webm");
        assert_eq!(compute_merge_ext("webm", "ogg"), "webm");
        assert_eq!(compute_merge_ext("webm", "m4a"), "mkv");
        assert_eq!(compute_merge_ext("mp4", "m4a"), "mp4");
        assert_eq!(compute_merge_ext("mp4", "ogg"), "mkv");
        assert_eq!(compute_merge_ext("unknown", "m4a"), "mkv");
    }

    #[test]
    fn quality_id_parsing() {
        assert_eq!(parse_quality_id("best").unwrap(), None);
        assert_eq!(parse_quality_id("h1080f60").unwrap(), Some((1080, 60)));
        assert_eq!(parse_quality_id("h720f30").unwrap(), Some((720, 30)));
        assert!(parse_quality_id("720p").is_err());
        assert!(parse_quality_id("hq").is_err());
    }

    #[test]
    fn lang_labels() {
        assert_eq!(lang_label("en").unwrap(), "Английский (en)");
        assert_eq!(lang_label("und"), None);
        assert_eq!(lang_label(""), None);
        assert_eq!(lang_label("xx-yy").unwrap(), "XX-YY");
    }

    #[test]
    fn no_formats_at_all_errors() {
        let v = info(vec![]);
        let err = pick_download(&v, "best", "auto", "auto", true).unwrap_err();
        assert!(err.contains("Не удалось получить список форматов"));
    }

    #[test]
    fn audio_only_when_no_video() {
        let v = info(vec![audio_only("140", Some("en"), "m4a")]);
        let opts = build_quality_options(&v);
        // только best + audio (видео-опций нет)
        let ids: Vec<&str> = opts.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids, vec!["best", "audio"]);
    }

    #[test]
    fn highest_fps_wins_sort_order() {
        let v = info(vec![
            video_only("248", Some(1080), Some(60), "webm"),
            video_only("137", Some(1080), Some(30), "mp4"),
        ]);
        let opts = build_quality_options(&v);
        assert_eq!(opts[1].id, "h1080f60"); // 60fps раньше
        assert_eq!(opts[2].id, "h1080f30");
    }

    #[test]
    fn option_label_fallback() {
        let opts = vec![Opt { id: "best".into(), label: "Лучшее".into() }];
        assert_eq!(option_label(&opts, "best"), "Лучшее");
        assert_eq!(option_label(&opts, "h9p9"), "h9p9");
    }
}
