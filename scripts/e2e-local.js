#!/usr/bin/env node
'use strict';

/**
 * Локальный E2E-тест конвейера загрузки БЕЗ обращения к видеохостингам.
 *
 * Поднимает локальный HTTP-сервер с тестовым видео, прогоняет:
 *   1) анализ ссылки реальным yt-dlp (парсинг JSON);
 *   2) выбор форматов через formats.pickDownload;
 *   3) скачивание через менеджер Downloads (прогресс, статусы);
 *   4) извлечение аудио в m4a через ffmpeg;
 *   5) отмену загрузки.
 *
 * Требования: выполненный `npm run fetch-binaries` (yt-dlp + ffmpeg),
 * для варианта с PyPI — наличие python3.
 *
 * Запуск: node scripts/e2e-local.js   (npm run e2e)
 */

const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BIN_DIR = path.join(ROOT, 'resources', 'bin');

/* --------------------------------------------------- мок electron для модулей */

const electronMock = {
  app: {
    name: 'ALL-DOWNLOAD-e2e',
    isPackaged: false,
    getAppPath: () => ROOT,
    getPath: (n) => path.join(os.tmpdir(), 'alldl-e2e-home', n),
    getVersion: () => '1.0.0',
    whenReady: () => Promise.resolve(),
    on: () => {},
  },
};
const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return electronMock;
  return origLoad.apply(this, arguments);
};

const ytdlp = require(path.join(ROOT, 'src', 'main', 'ytdlp.js'));
const formats = require(path.join(ROOT, 'src', 'main', 'formats.js'));
const Downloads = require(path.join(ROOT, 'src', 'main', 'downloader.js'));

/* ------------------------------------------------------------ утилиты */

const failures = [];
function check(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures.push(name);
    console.log(`  ✗ ${name}${extra !== undefined ? ` — ${extra}` : ''}`);
  }
}

function fail(msg) {
  console.error('Ошибка:', msg);
  process.exit(1);
}

function waitFor(updates, pred, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const hit = updates.find(pred);
      if (hit) {
        clearInterval(timer);
        resolve(hit);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`таймаут ожидания: ${label}`));
      }
    }, 100);
  });
}

/* ------------------------------------------------------------ подготовка */

function ensureBinaries() {
  const yt = ytdlp.resolve();
  if (!yt.ytDlp) fail('yt-dlp не найден — сначала выполните: npm run fetch-binaries');
  if (!yt.ffmpeg) fail('ffmpeg не найден — сначала выполните: npm run fetch-binaries');
  console.log(`yt-dlp:  ${yt.ytDlp}`);
  console.log(`ffmpeg:  ${yt.ffmpeg}\n`);
  return yt;
}

function makeWorkDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alldl-e2e-'));
  const out = path.join(dir, 'out');
  fs.mkdirSync(out);
  return { dir, out };
}

function generateSample(file, seconds) {
  console.log(`Генерация тестового видео (${seconds} c)…`);
  execFileSync(
    ytdlp.resolve().ffmpeg,
    [
      '-y',
      '-f', 'lavfi', '-i', `testsrc2=duration=${seconds}:size=320x240:rate=15`,
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
      '-c:v', 'mpeg4', '-q:v', '6',
      '-c:a', 'aac', '-b:a', '64k',
      '-shortest',
      file,
    ],
    { stdio: 'pipe' }
  );
  const size = fs.statSync(file).size;
  if (size < 1024) fail('не удалось сгенерировать тестовое видео');
  console.log(`  размер: ${(size / 1024).toFixed(1)} KiB\n`);
}

/* ------------------------------------------------------------ HTTP-сервер */

function startServer(files) {
  // files: { '/name.mp4': { path, throttle } }
  const server = http.createServer((req, res) => {
    const urlPath = req.url.split('?')[0];
    const entry = files[urlPath];
    if (!entry) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const stat = fs.statSync(entry.path);
    const range = req.headers.range;
    let start = 0;
    let end = stat.size - 1;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        if (m[1]) start = parseInt(m[1], 10);
        if (m[2]) end = parseInt(m[2], 10);
      }
      if (start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
      });
    } else {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': stat.size,
        'Accept-Ranges': 'bytes',
      });
    }

    const fd = fs.openSync(entry.path, 'r');
    let pos = start;
    let first = true;
    const step = entry.chunk || 65536;
    const delay = entry.throttle || 0;

    function pump() {
      if (pos > end) {
        fs.closeSync(fd);
        res.end();
        return;
      }
      const len = Math.min(step, end - pos + 1);
      const buf = Buffer.allocUnsafe(len);
      let bytesRead;
      try {
        bytesRead = fs.readSync(fd, buf, 0, len, pos);
      } catch {
        fs.closeSync(fd);
        res.destroy();
        return;
      }
      res.write(buf.slice(0, bytesRead));
      pos += bytesRead;
      if (delay && !first) {
        setTimeout(pump, delay);
      } else {
        first = false;
        setImmediate(pump);
      }
    }
    pump();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

/* ------------------------------------------------------------ основной сценарий */

(async () => {
  console.log('E2E-тест локального конвейера ALL-DOWNLOAD\n');
  ensureBinaries();

  const { out } = makeWorkDir();
  const sample = path.join(out, '..', 'sample.mp4');
  generateSample(sample, 60);

  const { server, port } = await startServer({
    '/sample.mp4': { path: sample },
    '/slow.mp4': { path: sample, throttle: 700, chunk: 32768 },
  });
  const fastUrl = `http://127.0.0.1:${port}/sample.mp4`;
  const slowUrl = `http://127.0.0.1:${port}/slow.mp4`;
  console.log(`Локальный сервер: ${fastUrl}\n`);

  const downloads = new Downloads();
  const updates = [];
  downloads.on('update', (job) => updates.push(job));

  try {
    /* 1. анализ */
    console.log('1. Анализ ссылки (реальный yt-dlp -J):');
    const info = await ytdlp.analyze(fastUrl);
    check('получен JSON', !!info && typeof info === 'object');
    check('есть форматы', Array.isArray(info.formats) && info.formats.length > 0, info.formats && info.formats.length);
    check('есть заголовок', typeof info.title === 'string' && info.title.length > 0, info.title);
    console.log(`   заголовок: ${info.title}`);

    /* 2. выбор форматов */
    console.log('\n2. Выбор форматов:');
    const qOpts = formats.buildQualityOptions(info);
    const qIds = qOpts.map((o) => o.id);
    check(
      'список качества построен (best + аудио)',
      qIds.includes('best') && qIds.includes('audio'),
      JSON.stringify(qIds)
    );
    const pick = formats.pickDownload(info, { qualityId: 'best', audioTrackId: 'auto' }, { hasFfmpeg: true });
    check('схема скачивания выбрана', !!pick.formatSpec, pick.formatSpec);
    console.log(`   схема: ${pick.formatSpec}, режим: ${pick.mode}`);

    /* 3. скачивание */
    console.log('\n3. Скачивание:');
    const job1 = downloads.start({
      url: fastUrl,
      title: info.title,
      dir: out,
      formatSpec: pick.formatSpec,
      mergeExt: pick.mergeExt,
      extract: pick.extract,
      qualityLabel: 'best',
      audioTrackLabel: 'по умолчанию',
    });
    const done1 = await waitFor(updates, (j) => j.id === job1.id && ['done', 'error', 'canceled'].includes(j.status), 60000, 'завершения скачивания');
    check('статус done', done1.status === 'done', `${done1.status}: ${done1.error || ''}`);
    check('прогресс 100%', done1.percent === 100, done1.percent);
    check('путь к файлу известен', !!done1.file, done1.file);
    if (done1.file) {
      check('файл существует', fs.existsSync(done1.file));
      check('файл не пустой', fs.existsSync(done1.file) && fs.statSync(done1.file).size > 1024);
      console.log(`   файл: ${done1.file}`);
    }
    check('был прогресс скачивания', updates.some((j) => j.id === job1.id && j.percent > 0));

    /* 4. только аудио (m4a) */
    console.log('\n4. Извлечение аудио (m4a):');
    const pickAudio = formats.pickDownload(
      info,
      { qualityId: 'audio', audioTrackId: 'auto', audioFormatId: 'm4a' },
      { hasFfmpeg: true }
    );
    check('схема аудио выбрана', !!pickAudio.formatSpec && !!pickAudio.extract, JSON.stringify(pickAudio));
    const job2 = downloads.start({
      url: fastUrl,
      title: info.title + ' [audio]',
      dir: out,
      formatSpec: pickAudio.formatSpec,
      mergeExt: pickAudio.mergeExt,
      extract: pickAudio.extract,
      qualityLabel: 'audio',
      audioTrackLabel: 'по умолчанию',
    });
    const done2 = await waitFor(updates, (j) => j.id === job2.id && ['done', 'error', 'canceled'].includes(j.status), 60000, 'завершения извлечения аудио');
    check('статус done', done2.status === 'done', `${done2.status}: ${done2.error || ''}`);
    if (done2.file) {
      check('файл .m4a', done2.file.endsWith('.m4a'), done2.file);
      check('аудиофайл существует', fs.existsSync(done2.file));
      console.log(`   файл: ${done2.file}`);
    } else {
      check('путь к аудиофайлу известен', false);
    }

    /* 5. отмена медленной загрузки */
    console.log('\n5. Отмена загрузки:');
    const job3 = downloads.start({
      url: slowUrl,
      title: 'медленная загрузка',
      dir: out,
      formatSpec: pick.formatSpec,
      mergeExt: pick.mergeExt,
      extract: null,
      qualityLabel: 'best',
      audioTrackLabel: 'по умолчанию',
    });
    await waitFor(updates, (j) => j.id === job3.id && (j.status === 'downloading' || j.percent > 0), 30000, 'начала медленного скачивания');
    downloads.cancel(job3.id);
    const done3 = await waitFor(updates, (j) => j.id === job3.id && ['done', 'error', 'canceled'].includes(j.status), 30000, 'отмены');
    check('статус canceled', done3.status === 'canceled', `${done3.status}: ${done3.error || ''}`);
  } catch (e) {
    check('сценарий выполнен без исключений', false, e.message);
  } finally {
    server.close();
    try {
      server.closeAllConnections && server.closeAllConnections();
    } catch {}
  }

  console.log('');
  if (failures.length) {
    console.error(`E2E ПРОВАЛЕН: ${failures.length}`);
    failures.forEach((f) => console.error('  - ' + f));
    process.exit(1);
  }
  console.log('E2E-тест пройден ✓');
  process.exit(0);
})().catch((e) => {
  console.error('Исключение:', e);
  process.exit(1);
});
