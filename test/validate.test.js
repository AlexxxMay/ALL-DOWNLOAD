'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { validateVideoUrl, extractUrl } = require('../src/main/validate');

const VALID = [
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  'https://youtu.be/dQw4w9WgXcQ',
  'https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123',
  'https://www.youtube.com/shorts/abcdef12345',
  'https://rutube.ru/video/8a9b7c6d5e4f3a2b1c0d9e8f7a6b5c4d/',
  'https://vk.com/video-123456_789012',
  'https://vkvideo.ru/video-123456_789012',
  'https://my.mail.ru/video/@videotest/123456789',
  'https://video.mail.ru/video/@music/987654321.html',
  'http://mail.ru/video/123',
];

const INVALID = [
  'https://www.facebook.com/watch/?v=123',
  'https://twitch.tv/videos/123',
  'https://example.com/video.mp4',
  'просто текст без ссылки',
  '',
  'ftp://youtube.com/video',
];

test('поддерживаемые ссылки проходят валидацию', () => {
  for (const url of VALID) {
    const res = validateVideoUrl(url);
    assert.equal(res.ok, true, `${url} → ${res.error || 'ok'}`);
    assert.ok(res.site, 'указан сайт');
  }
});

test('неподдерживаемые ссылки отклоняются с понятной ошибкой', () => {
  for (const url of INVALID) {
    const res = validateVideoUrl(url);
    assert.equal(res.ok, false, `${url} должен быть отклонён`);
    assert.ok(res.error && res.error.length > 5);
  }
});

test('ссылка внутри текста извлекается', () => {
  const res = validateVideoUrl('Смотрите это видео: https://youtu.be/abc123, класс!');
  assert.equal(res.ok, true);
  assert.equal(res.url, 'https://youtu.be/abc123');
});

test('ссылка без схемы получает https://', () => {
  const res = validateVideoUrl('www.youtube.com/watch?v=abc');
  assert.equal(res.ok, true);
  assert.equal(res.url, 'https://www.youtube.com/watch?v=abc');
});

test('extractUrl: висячая пунктуация отбрасывается', () => {
  assert.equal(
    extractUrl('https://rutube.ru/video/abc123.'),
    'https://rutube.ru/video/abc123'
  );
  assert.equal(extractUrl(null), null);
});
