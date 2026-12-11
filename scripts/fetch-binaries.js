#!/usr/bin/env node
'use strict';

/**
 * Скачивает внешние бинарные компоненты (yt-dlp, ffmpeg; на Windows — zapret)
 * в каталог src-tauri/resources/bin для выбранной целевой платформы.
 *
 * Использование:
 *   node scripts/fetch-binaries.js
 *   node scripts/fetch-binaries.js --target=win32 --arch=x64
 *   node scripts/fetch-binaries.js --target=darwin --arch=arm64
 *
 * yt-dlp берётся из официальных релизов github.com/yt-dlp/yt-dlp,
 * ffmpeg — из npm-пакета @ffmpeg-installer (ffprobe не нужен приложению
 * и сознательно не скачивается — экономия ~80 МБ в установщике).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'src-tauri', 'resources', 'bin');

function parseArgs() {
  const args = { target: process.platform, arch: process.arch };
  for (const a of process.argv.slice(2)) {
    const m = /^--(target|arch)=(.+)$/.exec(a);
    if (m) args[m[1]] = m[2];
  }
  const alias = { mac: 'darwin', osx: 'darwin', win: 'win32', windows: 'win32' };
  args.target = alias[args.target] || args.target;
  if (!['win32', 'darwin', 'linux'].includes(args.target)) {
    fail(`Неизвестная платформа: ${args.target} (ожидается win32, darwin или linux)`);
  }
  if (args.arch === 'aarch64') args.arch = 'arm64';
  return args;
}

function fail(msg) {
  console.error('Ошибка: ' + msg);
  process.exit(1);
}

function log(msg) {
  console.log('• ' + msg);
}

// Системный набор корневых сертификатов (для корпоративных прокзи/ MITM).
// На macOS/Windows его обычно нет — тогда используется встроенный набор Node.
function systemCa() {
  const candidates = [
    '/etc/ssl/certs/ca-certificates.crt',
    '/etc/pki/tls/certs/ca-bundle.crt',
    '/etc/ssl/cert.pem',
  ];
  for (const p of candidates) {
    try {
      return fs.readFileSync(p);
    } catch {}
  }
  return undefined;
}
const SYSTEM_CA = systemCa();

function open(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'all-download-fetch-script' }, ...(SYSTEM_CA ? { ca: SYSTEM_CA } : {}) },
      (res) => {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location && redirects > 0) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          resolve(open(next, redirects - 1));
          return;
        }
        if (code !== 200) {
          res.resume();
          reject(new Error(`HTTP ${code}: ${url}`));
          return;
        }
        resolve(res);
      }
    );
    req.on('error', reject);
  });
}

async function getJson(url) {
  const res = await open(url);
  const chunks = [];
  for await (const c of res) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function downloadFile(url, dest) {
  const res = await open(url);
  await new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(dest);
    res.pipe(ws);
    ws.on('finish', resolve);
    ws.on('error', reject);
    res.on('error', reject);
  });
}

function findFile(dir, re, depth) {
  if (depth < 0) return null;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isFile() && re.test(e.name)) return p;
    if (e.isDirectory()) {
      const f = findFile(p, re, depth - 1);
      if (f) return f;
    }
  }
  return null;
}

function ytDlpAssetName(target, arch) {
  if (target === 'win32') return 'yt-dlp.exe';
  if (target === 'darwin') return 'yt-dlp_macos'; // универсальный бинарник (x64 + arm64)
  if (target === 'linux') {
    if (arch === 'arm64') return 'yt-dlp_linux_aarch64';
    if (arch === 'arm' || arch === 'armv7l') return 'yt-dlp_linux_armv7l';
    return 'yt-dlp_linux';
  }
  throw new Error(`Нет сборки yt-dlp для ${target}/${arch}`);
}

function findPython() {
  for (const cmd of ['python3', 'python']) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'pipe' });
      return cmd;
    } catch {}
  }
  return null;
}

/** Резервный путь: пакет yt-dlp с PyPI + обёртка для python3 (unix). */
async function fetchYtDlpPyPI(target) {
  if (target === 'win32') throw new Error('резервный источник доступен только для macOS/Linux');
  const py = findPython();
  if (!py) throw new Error('python3 не найден — резервный источник недоступен');

  log('yt-dlp (PyPI): получение информации о пакете…');
  const meta = await getJson('https://pypi.org/pypi/yt-dlp/json');
  const wheel = (meta.urls || []).find((u) => u.packagetype === 'bdist_wheel' && u.url);
  if (!wheel) throw new Error('в PyPI не найден wheel-пакет yt-dlp');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alldl-ytdlp-'));
  try {
    log(`yt-dlp ${meta.info.version}: скачивание ${wheel.filename}…`);
    const whl = path.join(tmp, wheel.filename);
    await downloadFile(wheel.url, whl);

    const pylib = path.join(OUT_DIR, 'pylib');
    fs.rmSync(pylib, { recursive: true, force: true });
    fs.mkdirSync(pylib, { recursive: true });
    execFileSync(py, ['-c', 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', whl, pylib], {
      stdio: 'pipe',
    });
    if (!fs.existsSync(path.join(pylib, 'yt_dlp', '__main__.py'))) {
      throw new Error('не удалось извлечь пакет yt_dlp из wheel');
    }

    const dest = path.join(OUT_DIR, 'yt-dlp');
    const wrapper =
      '#!/bin/sh\n' +
      '# Обёртка yt-dlp (PyPI fallback) для ALL-DOWNLOAD\n' +
      'BASE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\n' +
      'PYTHONPATH="$BASE/pylib${PYTHONPATH:+:$PYTHONPATH}"\n' +
      'export PYTHONPATH\n' +
      'exec python3 -m yt_dlp "$@"\n';
    fs.writeFileSync(dest, wrapper, 'utf8');
    fs.chmodSync(dest, 0o755);
    log(`yt-dlp ${meta.info.version} (PyPI, нужен python3) → ${path.relative(ROOT, dest)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function fetchYtDlp(target, arch) {
  const assetName = ytDlpAssetName(target, arch);
  const outName = target === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const dest = path.join(OUT_DIR, outName);

  log('yt-dlp: определение последней версии…');
  let tag = null;
  try {
    const release = await getJson('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest');
    tag = release.tag_name;
  } catch (e) {
    log(`API GitHub недоступен (${e.message}), пробуем через редирект релизов…`);
    const res = await open('https://github.com/yt-dlp/yt-dlp/releases/latest');
    res.resume();
    const m = /\/tag\/(.+)$/.exec(res.responseUrl || '');
    if (m) tag = m[1];
  }
  if (!tag) throw new Error('не удалось определить версию yt-dlp');

  const url = `https://github.com/yt-dlp/yt-dlp/releases/download/${tag}/${assetName}`;
  log(`yt-dlp ${tag}: скачивание ${assetName}…`);
  const tmp = dest + '.tmp';
  let dlErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await downloadFile(url, tmp);
      dlErr = null;
      break;
    } catch (e) {
      dlErr = e;
      fs.rmSync(tmp, { force: true });
      log(`Скачивание с GitHub не удалось, попытка ${attempt}/3 (${e.message})…`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 5000));
    }
  }
  if (dlErr) {
    log(`Скачивание с GitHub не удалось (${dlErr.message})…`);
    await fetchYtDlpPyPI(target);
    return;
  }
  fs.renameSync(tmp, dest);
  if (process.platform !== 'win32') fs.chmodSync(dest, 0o755);
  log(`yt-dlp → ${path.relative(ROOT, dest)}`);
}

async function fetchNpmBinary(pkgName, binRe, outName, label, target) {
  const metaUrl = `https://registry.npmjs.org/${pkgName.replace('/', '%2f')}`;
  let meta;
  try {
    meta = await getJson(metaUrl);
  } catch (e) {
    throw new Error(`пакет ${pkgName} недоступен: ${e.message}`);
  }
  const version = meta['dist-tags'].latest;
  const tarball = meta.versions[version].dist.tarball;
  log(`${label}: скачивание ${pkgName}@${version}…`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alldl-'));
  try {
    const tgz = path.join(tmp, 'pkg.tgz');
    await downloadFile(tarball, tgz);
    // относительное имя + cwd: иначе GNU tar в Git Bash трактует "C:" как remote-host
    execFileSync('tar', ['-xzf', 'pkg.tgz'], { cwd: tmp, stdio: 'pipe' });
    const found = findFile(path.join(tmp, 'package'), binRe, 4);
    if (!found) throw new Error(`в пакете ${pkgName} не найден бинарник`);
    const dest = path.join(OUT_DIR, outName);
    fs.copyFileSync(found, dest);
    if (target !== 'win32' && process.platform !== 'win32') fs.chmodSync(dest, 0o755);
    log(`${label} → ${path.relative(ROOT, dest)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function pyRun(args) {
  const tries = [['python', args], ['py', ['-3', ...args]]];
  let lastErr;
  for (const [cmd, a] of tries) {
    try {
      return execFileSync(cmd, a, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

/** Таблица импортов PE-файла через python+pefile (самопроверенная установка). */
function peImports(exe) {
  const code = [
    'import pefile, sys',
    'pe = pefile.PE(sys.argv[1], fast_load=True)',
    'pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"]])',
    'for e in getattr(pe, "DIRECTORY_ENTRY_IMPORT", []):',
    '    print(e.dll.decode("ascii", "replace"))',
  ].join('\n');
  const run = () =>
    pyRun(['-c', code, exe])
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);
  try {
    return run();
  } catch (e) {
    pyRun(['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'pefile']);
    return run();
  }
}

/**
 * Разбираем реальные зависимости winws.exe и кладём каждую несистемную DLL
 * рядом с ним (поиск начинается с каталога exe): рантайм Visual C++ — из
 * System32, MinGW-рутаймы — из Git for Windows, WinDivert и пр. уже в архиве.
 * Непонятная DLL = ошибка сборки с её именем (не молчим). Пишется манифест
 * winws-deps.txt — приложение проверяет его перед запуском.
 */
function collectWinwsDeps() {
  const exe = path.join(OUT_DIR, 'winws.exe');
  const imports = peImports(exe);
  if (!imports.length) {
    throw new Error('не удалось разобрать таблицу импортов winws.exe');
  }
  log('winws: таблица импортов — ' + imports.join(', '));

  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const gitBin = path.join(
    process.env.ProgramFiles || 'C:\\Program Files',
    'Git',
    'usr',
    'bin'
  );
  const VC_RE = /^(vcruntime\d+|msvcp\d+|concrt\d+|msvcr\d+)/i;
  const MINGW_RE = /^(libstdc\+\+-6|libwinpthread-1|libgcc_s_dw2-1|libgcc_s_seh-1)/i;
  const APISET_RE = /^(api-ms-|ext-ms-)/i;
  const SYSTEM = new Set(
    ('ntdll kernel32 kernelbase user32 gdi32 gdi32full advapi32 shell32 shlwapi shcore ' +
      'ole32 oleaut32 comdlg32 comctl32 ws2_32 winmm version iphlpapi psapi dbghelp imagehlp ' +
      'bcrypt crypt32 cryptbase secur32 netapi32 userenv dwmapi dwrite d2d1 d3d11 d3d9 dxgi ' +
      'opengl32 glu32 imm32 rpcrt4 msvcrt ucrtbase combase sechost clbcatq propsys powrprof ' +
      'setupapi cfgmgr32 devobj wintrust winspool winhttp wininet urlmon normaliz dnsapi ' +
      'dhcpcsvc wtsapi32 ntmarta profapi mscoree mpr samlib sspiapi win32u gdiplus mswsock ' +
      'wevtapi apphelp msvcp_win ntshrui oleacc slc srvcli tapi32 uxtheme wkscli wldp xmlite ' +
      'avicap32 msvfw32 msacm32 usp10 msimg32 odbc32 odbccp32 winscard hid fltlib fwpuclnt ' +
      'httpapi ksuser mfplat mfreadwrite mmdevapi msasn1 nsi rasapi32 windows.storage onecore ' +
      'dcomp win32k gdi32full cryptui shfolder bluetoothapis bthprops connect dxva2 evr wlanapi')
      .split(/\s+/)
      .filter(Boolean)
  );

  const queue = [...imports];
  const seen = new Set();
  const shipped = [];
  while (queue.length) {
    const raw = queue.shift();
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const dest = path.join(OUT_DIR, raw);
    if (fs.existsSync(dest)) {
      shipped.push(raw);
      queue.push(...peImports(dest));
      continue;
    }
    if (APISET_RE.test(key)) continue;
    if (VC_RE.test(key)) {
      const src = path.join(sys32, raw);
      if (!fs.existsSync(src)) throw new Error(`нет ${raw} в System32`);
      fs.copyFileSync(src, dest);
      shipped.push(raw);
      log(`zapret: ${raw} (Visual C++)`);
      queue.push(...peImports(dest));
      continue;
    }
    if (MINGW_RE.test(key)) {
      const src = path.join(gitBin, raw);
      if (!fs.existsSync(src)) throw new Error(`нет ${raw} в ${gitBin}`);
      fs.copyFileSync(src, dest);
      shipped.push(raw);
      log(`zapret: ${raw} (MinGW)`);
      queue.push(...peImports(dest));
      continue;
    }
    if (SYSTEM.has(key)) continue;
    const src = path.join(sys32, raw);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
      shipped.push(raw);
      log(`zapret: ${raw} (System32)`);
      queue.push(...peImports(dest));
      continue;
    }
    throw new Error(
      `winws.exe требует неизвестную DLL: ${raw} — не удалось подобрать источник`
    );
  }
  const list = [...new Set(shipped)].sort();
  fs.writeFileSync(path.join(OUT_DIR, 'winws-deps.txt'), list.join('\n') + '\n', 'utf8');
  log(`zapret: манифест winws-deps.txt (${list.length} файлов)`);
}

/**
 * Распаковка zip с откатами: на Windows в `shell: bash` первым в PATH стоит
 * GNU tar (из Git Bash), он НЕ читает zip, а unzip на раннере отсутствует —
 * поэтому основной способ там PowerShell Expand-Archive.
 */
function extractArchive(zip, dest) {
  const attempts = [
    [
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${dest}' -Force`,
      ],
    ],
    ['tar', ['-xf', zip, '-C', dest]],
    ['unzip', ['-q', zip, '-d', dest]],
  ];
  const errs = [];
  for (const [cmd, args] of attempts) {
    try {
      execFileSync(cmd, args, { stdio: 'pipe' });
      return;
    } catch (e) {
      errs.push(`${cmd}: ${e.message}`);
    }
  }
  throw new Error(`не удалось распаковать ${path.basename(zip)} — ${errs.join(' | ')}`);
}

/**
 * zapret (winws + WinDivert + fake-файлы) — обход DPI для YouTube.
 * Только Windows: из релиза github.com/bol-van/zapret берётся zip,
 * из него — ровно5 нужных файлов (остальное не тащим).
 */
async function fetchZapret() {
  log('zapret (winws): получение информации о релизе…');
  const rel = await getJson('https://api.github.com/repos/bol-van/zapret/releases/latest');
  const asset = (rel.assets || []).find((a) => /^zapret-v[\d.]+\.zip$/.test(a.name));
  if (!asset) throw new Error('в релизе zapret не найден zip-архив');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alldl-zapret-'));
  try {
    log(`zapret ${rel.tag_name}: скачивание ${asset.name}…`);
    const zip = path.join(tmp, asset.name);
    await downloadFile(asset.browser_download_url, zip);
    extractArchive(zip, tmp);

    const picks = [
      [/^winws\.exe$/i, 'winws.exe'],
      [/^WinDivert\.dll$/i, 'WinDivert.dll'],
      [/^WinDivert64\.sys$/i, 'WinDivert64.sys'],
      [/^tls_clienthello_www_google_com\.bin$/i, 'tls_clienthello_www_google_com.bin'],
      [/^quic_initial_www_google_com\.bin$/i, 'quic_initial_www_google_com.bin'],
    ];
    for (const [re, out] of picks) {
      const found = findFile(tmp, re, 6);
      if (!found) throw new Error(`в архиве zapret не найден ${out}`);
      fs.copyFileSync(found, path.join(OUT_DIR, out));
      log(`zapret: ${out}`);
    }
    // Все DLL из архива рядом с winws: его рантайм — cygwin1.dll (таблица
    // импортов: cygwin1, ADVAPI32, KERNEL32, ole32, OLEAUT32, Wlanapi, windivert).
    const dlls = [];
    (function walk(dir) {
      for (const n of fs.readdirSync(dir)) {
        const p = path.join(dir, n);
        if (fs.statSync(p).isDirectory()) walk(p);
        else if (/\.dll$/i.test(n)) dlls.push(p);
      }
    })(tmp);
    log('zapret: dll в архиве — ' + dlls.map((d) => path.basename(d)).join(', '));
    for (const dll of dlls) {
      const dest = path.join(OUT_DIR, path.basename(dll));
      if (!fs.existsSync(dest)) {
        fs.copyFileSync(dll, dest);
        log(`zapret: ${path.basename(dll)} (из архива)`);
      }
    }

    // Реальные зависимости winws.exe (таблица импортов) — кладём рядом с ним.
    collectWinwsDeps();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

(async () => {
  const { target, arch } = parseArgs();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`Цель: ${target}/${arch} → ${path.relative(ROOT, OUT_DIR) || 'resources'}`);

  const plat = `${target}-${arch}`;
  const isWin = target === 'win32';
  const errors = [];

  try {
    await fetchYtDlp(target, arch);
  } catch (e) {
    errors.push(`yt-dlp: ${e.message}`);
  }

  if (target === 'win32') {
    try {
      await fetchZapret();
    } catch (e) {
      errors.push(`zapret: ${e.message}`);
    }
  }

  try {
    await fetchNpmBinary(
      `@ffmpeg-installer/${plat}`,
      isWin ? /^ffmpeg\.exe$/i : /^ffmpeg$/,
      isWin ? 'ffmpeg.exe' : 'ffmpeg',
      'ffmpeg',
      target
    );
  } catch (e) {
    errors.push(`ffmpeg: ${e.message}`);
  }

  if (errors.length) {
    console.error('\nНе удалось получить некоторые компоненты:');
    for (const e of errors) console.error('  - ' + e);
    process.exit(1);
  }
  console.log('\nГотово. Все бинарники сохранены в src-tauri/resources/bin.');
})().catch((e) => fail(e.message));
