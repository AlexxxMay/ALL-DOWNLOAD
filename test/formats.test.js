'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const formats = require('../src/main/formats');
const yt = require('./fixtures/youtube-info.json');
const simple = require('./fixtures/simple-info.json');

const ffmpeg = { hasFfmpeg: true };
const noFfmpeg = { hasFfmpeg: false };

test('список качества: best сверху, «Только аудио» снизу, без сторибордов', () => {
  const opts = formats.buildQualityOptions(yt);
  const ids = opts.map((o) => o.id);

  assert.equal(ids[0], 'best');
  assert.equal(ids[ids.length - 1], 'audio');
  assert.ok(ids.includes('h2160f30'), 'есть 2160p');
  assert.ok(ids.includes('h1080f60'), 'есть 1080p60');
  assert.ok(ids.includes('h1080f30'), 'есть 1080p30');
  assert.ok(ids.includes('h720f30'), 'есть 720p');
  assert.ok(!ids.includes('h90f1'), 'сториборд не попал в список');

  // порядок по убыванию
  const heights = opts.filter((o) => o.height).map((o) => o.height);
  const sorted = [...heights].sort((a, b) => b - a);
  assert.deepEqual(heights, sorted);

  // подписи
  assert.equal(opts.find((o) => o.id === 'h1080f60').label, '1080p60');
  assert.equal(opts.find((o) => o.id === 'h1080f30').label, '1080p');
});

test('список аудиодорожек: авто первым, языки из форматов', () => {
  const opts = formats.buildAudioTrackOptions(yt);
  const ids = opts.map((o) => o.id);

  assert.equal(ids[0], 'auto');
  assert.ok(ids.includes('en'));
  assert.ok(ids.includes('ru'));
  assert.ok(!ids.includes('und'));

  const ru = opts.find((o) => o.id === 'ru');
  assert.equal(ru.label, 'Русский (ru)');
});

test('список форматов аудио содержит mp3/m4a/opus', () => {
  const ids = formats.buildAudioFormatOptions().map((o) => o.id);
  assert.deepEqual(ids, ['best', 'mp3', 'm4a', 'opus']);
});

test('best: берём самый высокий видеопоток + аудио (en)', () => {
  const pick = formats.pickDownload(
    yt,
    { qualityId: 'best', audioTrackId: 'auto' },
    ffmpeg
  );
  assert.equal(pick.mode, 'video');
  assert.equal(pick.formatSpec, '313+251'); // 2160p webm + opus en
  assert.equal(pick.mergeExt, 'webm');
  assert.equal(pick.extract, null);
});

test('конкретное качество 1080p60 → mp4-видео + m4a', () => {
  const pick = formats.pickDownload(
    yt,
    { qualityId: 'h1080f60', audioTrackId: 'auto' },
    ffmpeg
  );
  assert.equal(pick.formatSpec, '299+140');
  assert.equal(pick.mergeExt, 'mp4');
});

test('720p + русская аудиодорожка', () => {
  const pick = formats.pickDownload(
    yt,
    { qualityId: 'h720f30', audioTrackId: 'ru' },
    ffmpeg
  );
  assert.equal(pick.formatSpec, '136+250'); // 720p-видео + лучший ru-звук
  assert.equal(pick.mergeExt, 'mp4');
});

test('только аудио: исходный лучший формат, без конвертации', () => {
  const pick = formats.pickDownload(
    yt,
    { qualityId: 'audio', audioTrackId: 'auto', audioFormatId: 'best' },
    ffmpeg
  );
  assert.equal(pick.mode, 'audio');
  assert.equal(pick.formatSpec, '140'); // m4a предпочтительнее opus
  assert.equal(pick.extract, null);
});

test('только аудио в mp3 → включается конвертация', () => {
  const pick = formats.pickDownload(
    yt,
    { qualityId: 'audio', audioTrackId: 'auto', audioFormatId: 'mp3' },
    ffmpeg
  );
  assert.equal(pick.formatSpec, '140');
  assert.deepEqual(pick.extract, { audioFormat: 'mp3' });
});

test('только аудио: выбор русской дорожки', () => {
  const pick = formats.pickDownload(
    yt,
    { qualityId: 'audio', audioTrackId: 'ru', audioFormatId: 'best' },
    ffmpeg
  );
  assert.equal(pick.formatSpec, '250'); // ru, больший битрейт
});

test('несуществующая дорожка → понятная ошибка', () => {
  assert.throws(
    () =>
      formats.pickDownload(
        yt,
        { qualityId: 'audio', audioTrackId: 'ja', audioFormatId: 'best' },
        ffmpeg
      ),
    /не найдена/i
  );
});

test('без ffmpeg: вместо объединения берём одиночный совместимый формат', () => {
  const pick = formats.pickDownload(
    yt,
    { qualityId: 'h1080f60', audioTrackId: 'auto' },
    noFfmpeg
  );
  assert.equal(pick.formatSpec, '22'); // 720p mp4 с аудио внутри
  assert.equal(pick.mergeExt, null);
  assert.match(pick.warning, /ffmpeg/i);
});

test('без ffmpeg: конвертация в mp3 невозможна → ошибка', () => {
  assert.throws(
    () =>
      formats.pickDownload(
        yt,
        { qualityId: 'audio', audioTrackId: 'auto', audioFormatId: 'mp3' },
        noFfmpeg
      ),
    /ffmpeg/i
  );
});

test('видео с одним потоком: скачивается как есть, ffmpeg не обязателен', () => {
  const pick = formats.pickDownload(
    simple,
    { qualityId: 'best', audioTrackId: 'auto' },
    noFfmpeg
  );
  assert.equal(pick.mode, 'video');
  assert.equal(pick.formatSpec, 'd1');
  assert.equal(pick.mergeExt, null);
  assert.equal(pick.warning, null);
});

test('видео с одним потоком: «только аудио» извлекается через ffmpeg', () => {
  const pick = formats.pickDownload(
    simple,
    { qualityId: 'audio', audioTrackId: 'auto', audioFormatId: 'best' },
    ffmpeg
  );
  assert.equal(pick.formatSpec, 'd2'); // самый лёгкий источник
  assert.deepEqual(pick.extract, { audioFormat: 'm4a' });

  assert.throws(
    () =>
      formats.pickDownload(
        simple,
        { qualityId: 'audio', audioTrackId: 'auto', audioFormatId: 'best' },
        noFfmpeg
      ),
    /ffmpeg/i
  );
});

test('некорректный id качества → ошибка', () => {
  assert.throws(
    () => formats.pickDownload(yt, { qualityId: 'bogus' }, ffmpeg),
    /качеств/i
  );
});
