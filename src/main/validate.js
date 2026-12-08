'use strict';

/**
 * Разбор и проверка ссылок на поддерживаемые видеосервисы.
 * Модуль не зависит от Electron — его можно тестировать обычным node.
 */

const SITE_RULES = [
  { site: 'YouTube', hosts: ['youtube.com', 'youtu.be'] },
  { site: 'Rutube', hosts: ['rutube.ru'] },
  { site: 'ВКонтакте', hosts: ['vk.com', 'vk.ru', 'vkvideo.ru'] },
  { site: 'Mail.ru', hosts: ['mail.ru'] },
];

function hostMatches(host, root) {
  return host === root || host.endsWith('.' + root);
}

/**
 * Достаёт из произвольного текста первую ссылку.
 * Поддерживает «чистый» URL и URL без схемы (www.example.com/…).
 */
function extractUrl(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s) return null;

  const m = s.match(/https?:\/\/[^\s<>"']+/i);
  if (m) {
    s = m[0];
  } else if (/^(?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\/\S*$/i.test(s)) {
    s = 'https://' + s;
  } else {
    return null;
  }

  // отбираем висячую пунктуацию, попавшую в конец
  s = s.replace(/[.,;:!?)\]"']+$/, '');
  return s;
}

function validateVideoUrl(input) {
  const url = extractUrl(input);
  if (!url) {
    return {
      ok: false,
      error: 'Не удалось распознать ссылку. Вставьте ссылку на видео с YouTube, Rutube, ВКонтакте или Mail.ru.',
    };
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: 'Ссылка имеет неверный формат.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Поддерживаются только http- и https-ссылки.' };
  }

  const host = parsed.hostname.toLowerCase();
  const rule = SITE_RULES.find((r) => r.hosts.some((h) => hostMatches(host, h)));
  if (!rule) {
    return {
      ok: false,
      error: 'Поддерживаются ссылки YouTube, Rutube, ВКонтакте и Mail.ru.',
    };
  }

  return { ok: true, url: parsed.toString(), site: rule.site };
}

module.exports = { validateVideoUrl, extractUrl, SITE_RULES };
