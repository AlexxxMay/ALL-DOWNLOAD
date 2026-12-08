'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseLine, stageText } = require('../src/main/progress');

test('строка прогресса скачивания', () => {
  const p = parseLine('[download]  12.3% of 10.00MiB at  1.23MiB/s ETA 00:07');
  assert.equal(p.type, 'progress');
  assert.equal(p.percent, 12.3);
  assert.equal(p.total, '10.00MiB');
  assert.equal(p.speed, '1.23MiB/s');
  assert.equal(p.eta, '00:07');
});

test('строка прогресса с приблизительным размером', () => {
  const p = parseLine('[download]  45.2% of ~ 123.45MiB at  2.00MiB/s ETA 01:23');
  assert.equal(p.percent, 45.2);
  assert.equal(p.total, '123.45MiB');
  assert.equal(p.eta, '01:23');
});

test('строка 100% без скорости', () => {
  const p = parseLine('[download] 100% of 10.00MiB in 00:03');
  assert.equal(p.percent, 100);
  assert.equal(p.total, '10.00MiB');
  assert.equal(p.speed, null);
});

test('ETA --:-- считается отсутствующим', () => {
  const p = parseLine('[download]  50.0% of 10.00MiB at  1.00MiB/s ETA --:--');
  assert.equal(p.eta, null);
});

test('назначение файла', () => {
  const p = parseLine('[download] Destination: /home/user/Видео [abc123].f137.mp4');
  assert.equal(p.type, 'destination');
  assert.equal(p.file, '/home/user/Видео [abc123].f137.mp4');
});

test('итоговый файл после объединения', () => {
  const p = parseLine('[Merger] Merging formats into "/home/user/Видео [abc123].mp4"');
  assert.equal(p.type, 'final');
  assert.equal(p.file, '/home/user/Видео [abc123].mp4');
});

test('итоговый файл после извлечения аудио', () => {
  const p = parseLine('[ExtractAudio] Destination: /tmp/Трек [abc].mp3');
  assert.equal(p.type, 'final');
  assert.equal(p.file, '/tmp/Трек [abc].mp3');
});

test('строки обработки', () => {
  assert.equal(parseLine('[Merger] Merging...').type, 'processing');
  const p = parseLine('[ExtractAudio] Destination: /x/y.m4a');
  assert.equal(p.type, 'final');
  const pr = parseLine('[FixupM4a] Fixing filename of /x/y.m4a');
  assert.equal(pr.type, 'processing');
  assert.equal(stageText(pr.stage), 'Финальная обработка…');
  assert.equal(stageText('Merger'), 'Объединение потоков…');
});

test('маркер __FINAL__ из --print', () => {
  const p = parseLine('__FINAL__/tmp/final.mp4');
  assert.equal(p.type, 'final');
  assert.equal(p.file, '/tmp/final.mp4');
});

test('посторонние строки игнорируются', () => {
  assert.equal(parseLine(''), null);
  assert.equal(parseLine(null), null);
  assert.equal(parseLine('[download] Reading media data from cache'), null);
  assert.equal(parseLine('[info] abc123: Downloading 1 format(s)'), null);
});
