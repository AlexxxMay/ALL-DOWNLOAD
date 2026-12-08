'use strict';

/**
 * Поиск бинарников yt-dlp/ffmpeg, анализ ссылок и запуск скачивания.
 */

const { app } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { FINAL_PREFIX } = require('./progress');

const YT_DLP_MISSING =
  'Не найден yt-dlp. Запустите «npm run fetch-binaries» или установите yt-dlp и добавьте его в PATH.';
const FFMPEG_HINT =
  'Установите ffmpeg (или запустите «npm run fetch-binaries») и повторите попытку.';

function binDir() {
  try {
    if (app.isPackaged) return path.join(process.resourcesPath, 'bin');
    return path.join(app.getAppPath(), 'resources', 'bin');
  } catch {
    return path.join(__dirname, '..', '..', 'resources', 'bin');
  }
}

function fileOk(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findExecutable(bundledNames, pathBases) {
  const dir = binDir();
  for (const n of bundledNames) {
    const p = path.join(dir, n);
    if (fileOk(p)) return p;
  }
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const dirs = (process.env[pathKey] || '').split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
      : [''];
  for (const d of dirs) {
    for (const base of pathBases) {
      for (const ext of exts) {
        const p = path.join(d, base + ext);
        if (fileOk(p)) return p;
      }
    }
  }
  return null;
}

function resolveBinaries() {
  const ytNames =
    process.platform === 'win32'
      ? ['yt-dlp.exe']
      : process.platform === 'darwin'
        ? ['yt-dlp_macos', 'yt-dlp']
        : ['yt-dlp_linux', 'yt-dlp'];
  const ffNames = process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg'];
  return {
    ytDlp: findExecutable(ytNames, ['yt-dlp']),
    ffmpeg: findExecutable(ffNames, ['ffmpeg']),
  };
}

/** Окружение child-процесса: каталог приложения с бинарниками добавляется в PATH. */
function childEnv() {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = binDir() + path.delimiter + (env[pathKey] || '');
  return env;
}

/** Дружелюбное сообщение об ошибке по выводу yt-dlp. */
function friendlyError(text) {
  const t = String(text || '');
  const lines = t
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const tail = lines.slice(-3).join(' ');

  if (/Unsupported URL/i.test(t)) return 'Эта ссылка не поддерживается.';
  if (/Private video|members[- ]only|Sign in to confirm your identity/i.test(t)) {
    return 'Видео недоступно: оно приватное или доступно только участникам.';
  }
  if (/age[- ]restricted|age-restricted/i.test(t)) {
    return 'Видео с возрастным ограничением — скачать его не удалось.';
  }
  if (/Video unavailable|has been removed|deleted video/i.test(t)) {
    return 'Видео недоступно: возможно, оно удалено или заблокировано.';
  }
  if (/HTTP Error 403|403: Forbidden/i.test(t)) {
    return 'Сервер отклонил запрос (403). Возможно, требуется обновление yt-dlp.';
  }
  if (/HTTP Error 429|Too Many Requests/i.test(t)) {
    return 'Сервер временно ограничил запросы (429). Попробуйте позже.';
  }
  if (/network|timed? ?out|Temporary failure|Could not resolve/i.test(t)) {
    return 'Ошибка сети: не удалось подключиться к серверу.';
  }
  if (/ffmpeg/i.test(t) && /not found|No such file/i.test(t)) {
    return 'Не найден ffmpeg. ' + FFMPEG_HINT;
  }
  if (lines.length) return `Ошибка загрузки: ${tail}`;
  return 'Не удалось скачать видео. Попробуйте обновить yt-dlp («npm run fetch-binaries»).';
}

function extractJson(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) throw new Error('Пустой ответ от yt-dlp.');
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start !== -1 && end > start) return JSON.parse(raw.slice(start, end + 1));
    throw new Error('Не удалось разобрать информацию о видео.');
  }
}

/** Приводит результат -J к формату одного видео (плейлист → первое видео). */
function resolveSingleVideo(json) {
  let info = json;
  if (info && (info._type === 'playlist' || Array.isArray(info.entries))) {
    const entries = Array.isArray(info.entries) ? info.entries : [];
    const first = entries.find((e) => e && (e.formats || e.url));
    if (!first) {
      throw new Error('Это плейлист. Вставьте ссылку на конкретное видео.');
    }
    info = first;
  }
  if (!info || !Array.isArray(info.formats) || !info.formats.length) {
    throw new Error(
      'Не удалось получить список форматов видео. Возможно, видео недоступно или устарела версия yt-dlp — запустите «npm run fetch-binaries».'
    );
  }
  return info;
}

/** Запрашивает информацию о видео (тихо, одним JSON). */
function analyze(url) {
  return new Promise((resolve, reject) => {
    const bins = resolveBinaries();
    if (!bins.ytDlp) {
      reject(new Error(YT_DLP_MISSING));
      return;
    }
    const args = [
      '-J',
      '--no-warnings',
      '--no-playlist',
      '--playlist-items',
      '1',
      '--socket-timeout',
      '20',
      url,
    ];
    const child = spawn(bins.ytDlp, args, {
      windowsHide: true,
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      reject(new Error('Превышено время ожидания ответа от видеохостинга.'));
    }, 90000);

    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Не удалось запустить yt-dlp: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(friendlyError(err || out)));
        return;
      }
      try {
        resolve(resolveSingleVideo(extractJson(out)));
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** Аргументы командной строки для скачивания. */
function buildDownloadArgs({ url, dir, formatSpec, mergeExt, extract }) {
  const outTemplate = path.join(dir, '%(title)s [%(id)s].%(ext)s');
  const args = [
    '--newline',
    '--no-warnings',
    '--trim-filenames',
    '150',
    '-o',
    outTemplate,
    '-f',
    String(formatSpec),
  ];
  if (mergeExt) args.push('--merge-output-format', mergeExt);
  if (extract && extract.audioFormat) {
    args.push('--extract-audio', '--audio-format', extract.audioFormat);
  }
  args.push(url);
  return args;
}

function spawnDownload({ ytDlp, args, cwd }) {
  return spawn(ytDlp, args, {
    cwd,
    windowsHide: true,
    env: childEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Завершение процесса вместе с дочерними (ffmpeg) на разных ОС. */
function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {
      try {
        child.kill();
      } catch {}
    });
  } else {
    try {
      child.kill('SIGTERM');
    } catch {}
    setTimeout(() => {
      try {
        if (child.exitCode === null) child.kill('SIGKILL');
      } catch {}
    }, 3000);
  }
}

/** Версия бинарника (первая строка вывода). */
function versionOf(binPath) {
  return new Promise((resolve, reject) => {
    if (!binPath) {
      reject(new Error('не найден'));
      return;
    }
    execFile(binPath, ['--version'], { timeout: 10000, windowsHide: true }, (e, stdout) => {
      if (e) reject(e);
      else resolve(String(stdout).trim().split(/\r?\n/)[0]);
    });
  });
}

async function versions() {
  const bins = resolveBinaries();
  const [ytDlp, ffmpeg] = await Promise.all([
    versionOf(bins.ytDlp).catch(() => 'не найден'),
    versionOf(bins.ffmpeg).catch(() => 'не найден'),
  ]);
  return { ytDlp, ffmpeg, ytDlpPath: bins.ytDlp, ffmpegPath: bins.ffmpeg };
}

module.exports = {
  YT_DLP_MISSING,
  FFMPEG_HINT,
  binDir,
  resolve: resolveBinaries,
  analyze,
  buildDownloadArgs,
  spawnDownload,
  killTree,
  friendlyError,
  versions,
  FINAL_PREFIX,
};
