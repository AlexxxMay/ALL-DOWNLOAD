'use strict';

/**
 * Логика построения списков качества/аудиодорожек и выбора
 * конкретных форматов yt-dlp для скачивания.
 * Модуль не зависит от Electron и полностью покрыт тестами.
 */

const LANG_NAMES = {
  en: 'Английский',
  ru: 'Русский',
  uk: 'Украинский',
  be: 'Белорусский',
  kk: 'Казахский',
  de: 'Немецкий',
  fr: 'Французский',
  es: 'Испанский',
  it: 'Итальянский',
  pt: 'Португальский',
  'pt-br': 'Португальский (Бразилия)',
  ja: 'Японский',
  zh: 'Китайский',
  'zh-hans': 'Китайский (упр.)',
  'zh-hant': 'Китайский (трад.)',
  ko: 'Корейский',
  ar: 'Арабский',
  tr: 'Турецкий',
  pl: 'Польский',
  cs: 'Чешский',
  sk: 'Словацкий',
  ro: 'Румынский',
  bg: 'Болгарский',
  sr: 'Сербский',
  hr: 'Хорватский',
  sl: 'Словенский',
  el: 'Греческий',
  nl: 'Голландский',
  sv: 'Шведский',
  fi: 'Финский',
  no: 'Норвежский',
  da: 'Датский',
  hu: 'Венгерский',
  he: 'Иврит',
  hi: 'Хинди',
  bn: 'Бенгальский',
  ta: 'Тамильский',
  te: 'Телугу',
  id: 'Индонезийский',
  ms: 'Малайский',
  vi: 'Вьетнамский',
  th: 'Тайский',
  fa: 'Персидский',
  ur: 'Урду',
  fil: 'Филиппинский',
  'hy': 'Армянский',
  'ka': 'Грузинский',
  'az': 'Азербайджанский',
  'uz': 'Узбекский',
  'kk-kz': 'Казахский',
};

const AUDIO_FORMAT_OPTIONS = [
  { id: 'best', label: 'Лучшее качество (исходный формат)' },
  { id: 'mp3', label: 'MP3' },
  { id: 'm4a', label: 'M4A' },
  { id: 'opus', label: 'OPUS' },
];

const ERR_NO_FORMATS = 'Не удалось получить список форматов видео. Возможно, видео недоступно или устарела версия yt-dlp.';

function isStoryboard(f) {
  return (
    f.protocol === 'mhtml' ||
    f.ext === 'mhtml' ||
    /storyboard/i.test(String(f.format_note || ''))
  );
}

/** Кодек неизвестен (null/undefined/'unknown') — считаем, что поток есть. */
function codecUnknown(v) {
  return v === undefined || v === null || String(v).trim() === '' || String(v) === 'unknown';
}

function hasVideo(f) {
  if (codecUnknown(f.vcodec)) return true;
  return f.vcodec !== 'none';
}

function hasAudio(f) {
  if (codecUnknown(f.acodec)) return true;
  return f.acodec !== 'none';
}

function isVideoOnly(f) {
  return hasVideo(f) && !hasAudio(f);
}

function isAudioOnly(f) {
  return hasAudio(f) && !hasVideo(f);
}

function isCombined(f) {
  return hasVideo(f) && hasAudio(f);
}

function fpsOf(f) {
  const n = Math.round(Number(f.fps) || 30);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

function normLang(f) {
  return String(f.language || f.language_code || '').trim().toLowerCase();
}

function tbrOf(f) {
  return Number(f.tbr || f.abr || 0) || 0;
}

function videoPool(info) {
  return (info.formats || []).filter((f) => !isStoryboard(f) && hasVideo(f));
}

function audioPool(info) {
  return (info.formats || []).filter((f) => !isStoryboard(f) && hasAudio(f));
}

function langLabel(code) {
  if (!code || code === 'und' || code === 'zxx' || code === 'none') return null;
  const name = LANG_NAMES[code] || LANG_NAMES[code.split('-')[0]] || code.toUpperCase();
  return `${name} (${code})`;
}

function qualityLabel(height, fps) {
  return fps > 30 ? `${height}p${fps}` : `${height}p`;
}

/** Список пунктов для выбора качества. */
function buildQualityOptions(info) {
  const seen = new Map();
  for (const f of videoPool(info)) {
    if (!f.height) continue; // разрешение неизвестно (например, прямая ссылка на файл)
    const fps = fpsOf(f);
    const key = `${f.height}f${fps}`;
    if (!seen.has(key)) {
      seen.set(key, {
        id: `h${f.height}f${fps}`,
        height: f.height,
        fps,
        label: qualityLabel(f.height, fps),
      });
    }
  }
  const list = [...seen.values()].sort((a, b) => b.height - a.height || b.fps - a.fps);
  return [
    { id: 'best', label: 'Лучшее доступное' },
    ...list,
    { id: 'audio', label: 'Только аудио' },
  ];
}

/** Список аудиодорожек (языков) видео. */
function buildAudioTrackOptions(info) {
  const langs = new Set();
  for (const f of audioPool(info)) {
    const code = normLang(f);
    if (code && langLabel(code)) langs.add(code);
  }
  const list = [...langs]
    .sort()
    .map((code) => ({ id: code, label: langLabel(code) }));
  return [{ id: 'auto', label: 'Авто (по умолчанию)' }, ...list];
}

function buildAudioFormatOptions() {
  return AUDIO_FORMAT_OPTIONS.map((o) => ({ ...o }));
}

function findOptionLabel(options, id, fallback) {
  const o = options.find((x) => x.id === id);
  return o ? o.label : fallback;
}

function rankExt(ext, order) {
  const idx = order.indexOf(String(ext || '').toLowerCase());
  return idx === -1 ? 50 : idx;
}

/**
 * Подбор аудиоформата: язык → предпочтительный контейнер → битрейт.
 */
function pickAudioFormat(list, lang, preferExts) {
  let pool = list;
  if (lang) {
    pool = list.filter((f) => normLang(f) === lang);
    if (!pool.length) return null;
  }
  const order = preferExts || ['m4a', 'mp4', 'opus', 'webm', 'ogg', 'aac', 'flac', 'wav', 'mp3'];
  const sorted = pool.slice().sort(
    (a, b) =>
      rankExt(a.ext, order) - rankExt(b.ext, order) ||
      (Number(b.abr || 0) || 0) - (Number(a.abr || 0) || 0) ||
      tbrOf(b) - tbrOf(a)
  );
  return sorted[0] || null;
}

function computeMergeExt(videoExt, audioExt) {
  const v = String(videoExt || '').toLowerCase();
  const a = String(audioExt || '').toLowerCase();
  if (v === 'webm') return a === 'webm' || a === 'ogg' ? 'webm' : 'mkv';
  if (v === 'mp4') return a === 'ogg' ? 'mkv' : 'mp4';
  return 'mkv';
}

function sortVideoCandidates(list) {
  return list.slice().sort(
    (a, b) =>
      (b.height || 0) - (a.height || 0) ||
      fpsOf(b) - fpsOf(a) ||
      (isVideoOnly(b) ? 1 : 0) - (isVideoOnly(a) ? 1 : 0) ||
      (String(b.ext).toLowerCase() === 'mp4' ? 1 : 0) -
        (String(a.ext).toLowerCase() === 'mp4' ? 1 : 0) ||
      tbrOf(b) - tbrOf(a)
  );
}

/** Лучший совместимый (нераздельный) формат, при необходимости — не выше target. */
function pickCombined(info, target) {
  const list = videoPool(info).filter(isCombined);
  if (!list.length) return null;
  let filtered = list;
  if (target) filtered = list.filter((f) => f.height && f.height <= target.height);
  if (!filtered.length) return null;
  return filtered
    .slice()
    .sort((a, b) => (b.height || 0) - (a.height || 0) || fpsOf(b) - fpsOf(a) || tbrOf(b) - tbrOf(a))[0];
}

/** Самый лёгкий нераздельный формат — для извлечения аудио, когда отдельных дорожек нет. */
function pickSmallestCombined(info) {
  const list = videoPool(info).filter(isCombined);
  if (!list.length) return null;
  return list
    .slice()
    .sort((a, b) => (a.height || 0) - (b.height || 0) || tbrOf(a) - tbrOf(b))[0];
}

function parseQualityId(qualityId) {
  if (!qualityId || qualityId === 'best') return null;
  const m = /^h(\d+)f(\d+)$/.exec(qualityId);
  if (!m) throw new Error('Некорректный параметр качества.');
  return { height: Number(m[1]), fps: Number(m[2]) };
}

function pickVideoDownload(info, params, env) {
  const qualityId = params.qualityId || 'best';
  const lang = params.audioTrackId && params.audioTrackId !== 'auto' ? params.audioTrackId : null;
  const target = parseQualityId(qualityId);

  const vids = videoPool(info);
  if (!vids.length) throw new Error(ERR_NO_FORMATS);

  let candidates = target
    ? vids.filter((f) => f.height === target.height && fpsOf(f) === target.fps)
    : vids;
  if (!candidates.length) throw new Error('Выбранное качество недоступно для этого видео.');

  candidates = sortVideoCandidates(candidates);
  let video = candidates[0];
  let formatSpec = null;
  let mergeExt = null;
  let warning = null;

  if (isVideoOnly(video)) {
    const audioOnly = audioPool(info).filter(isAudioOnly);
    if (audioOnly.length) {
      const prefer =
        String(video.ext).toLowerCase() === 'webm'
          ? ['webm', 'ogg', 'm4a', 'mp4', 'opus']
          : ['m4a', 'mp4', 'opus', 'webm', 'ogg'];
      let audio = pickAudioFormat(audioOnly, lang, prefer);
      if (!audio && lang) {
        // запасной вариант: основная дорожка, если выбранная недоступна
        audio = pickAudioFormat(audioOnly, null, prefer);
        if (audio) warning = 'Выбранная аудиодорожка не найдена — использована основная.';
      }
      if (audio) {
        mergeExt = computeMergeExt(video.ext, audio.ext);
        formatSpec = `${video.format_id}+${audio.format_id}`;
      }
    }
    if (!formatSpec) {
      const combined = pickCombined(info, target);
      if (combined) {
        video = combined;
        warning = lang
          ? 'Выбранная аудиодорожка недоступна — использован совместимый формат.'
          : 'Отдельная аудиодорожка не найдена — использован совместимый формат.';
      } else {
        throw new Error('Не удалось подобрать аудиодорожку для этого видео.');
      }
    }
  } else if (lang) {
    warning = 'Это видео содержит одну аудиодорожку — выбранная дорожка не применяется.';
  }

  if (!formatSpec) formatSpec = String(video.format_id);

  if (formatSpec.includes('+') && !env.hasFfmpeg) {
    const combined = pickCombined(info, target);
    if (combined) {
      formatSpec = String(combined.format_id);
      mergeExt = null;
      warning = 'ffmpeg не найден — использован одиночный формат без объединения потоков.';
    } else {
      throw new Error(
        'Для скачивания в выбранном качестве нужен ffmpeg. Установите ffmpeg или запустите «npm run fetch-binaries».'
      );
    }
  }

  return { mode: 'video', formatSpec, mergeExt, extract: null, warning };
}

function pickAudioDownload(info, params, env) {
  const lang = params.audioTrackId && params.audioTrackId !== 'auto' ? params.audioTrackId : null;
  const want = params.audioFormatId || 'best';

  let warning = null;
  let source = null;
  let forceExtract = false;

  const audioOnly = audioPool(info).filter(isAudioOnly);
  if (audioOnly.length) {
    source = pickAudioFormat(audioOnly, lang, null);
    if (!source) {
      throw new Error('Выбранная аудиодорожка не найдена в этом видео.');
    }
  } else {
    const combined = pickSmallestCombined(info);
    if (!combined) throw new Error('На этом видео нет аудиодорожек.');
    if (!env.hasFfmpeg) {
      throw new Error(
        'Для извлечения аудио из этого видео нужен ffmpeg. Установите ffmpeg или запустите «npm run fetch-binaries».'
      );
    }
    source = combined;
    forceExtract = true;
    warning = 'Отдельных аудиодорожек нет — аудио будет извлечено из видеофайла.';
  }

  const sourceExt = String(source.ext || '').toLowerCase();
  let extract = null;
  if (forceExtract) {
    // извлекаем аудио из видео: при «лучшем качестве» берём m4a
    const format = want === 'best' ? 'm4a' : want;
    extract = { audioFormat: format };
  } else if (want !== 'best' && want !== sourceExt) {
    extract = { audioFormat: want };
  }

  if (extract && !env.hasFfmpeg) {
    throw new Error(
      'Для конвертации аудио нужен ffmpeg. Установите ffmpeg или запустите «npm run fetch-binaries».'
    );
  }

  return { mode: 'audio', formatSpec: String(source.format_id), mergeExt: null, extract, warning };
}

/**
 * Главная функция: подбор схемы скачивания.
 * @returns {{mode:string, formatSpec:string, mergeExt:string|null,
 *            extract:{audioFormat:string}|null, warning:string|null}}
 */
function pickDownload(info, params, env) {
  const options = params || {};
  const environment = env || {};
  if (options.qualityId === 'audio') return pickAudioDownload(info, options, environment);
  return pickVideoDownload(info, options, environment);
}

module.exports = {
  buildQualityOptions,
  buildAudioTrackOptions,
  buildAudioFormatOptions,
  findOptionLabel,
  pickDownload,
  langLabel,
  qualityLabel,
};
