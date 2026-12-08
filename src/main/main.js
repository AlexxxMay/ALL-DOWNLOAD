'use strict';

/**
 * ALL-DOWNLOAD — менеджер загрузки видео.
 * Точка входа главного процесса Electron.
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, Notification, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');
const settings = require('./settings');
const { validateVideoUrl } = require('./validate');
const formats = require('./formats');
const ytdlp = require('./ytdlp');
const Downloads = require('./downloader');

const isMac = process.platform === 'darwin';
const CREDIT = 'Designed by Alex Abm';

let mainWindow = null;
const infoCache = new Map(); // url → { info, at }
const downloads = new Downloads();

/* ------------------------------------------------------------------ окно */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1020,
    height: 760,
    minWidth: 880,
    minHeight: 620,
    title: 'ALL-DOWNLOAD',
    backgroundColor: '#12121a',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (process.env.SMOKE_TEST) {
    mainWindow.webContents.on('did-finish-load', () => {
      console.log('[smoke] renderer loaded');
      setTimeout(() => {
        console.log('[smoke] OK');
        app.exit(0);
      }, 4000);
    });
  }
}

/* ------------------------------------------------------------------ меню */

function pickFolderFromMenu() {
  selectFolderDialog().catch(() => {});
}

function buildMenu() {
  const template = [];

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { label: 'О программе…', click: showAbout },
        { type: 'separator' },
        { role: 'services', label: 'Сервисы' },
        { type: 'separator' },
        { role: 'hide', label: 'Скрыть ALL-DOWNLOAD' },
        { role: 'hideOthers', label: 'Скрыть остальные' },
        { role: 'unhide', label: 'Показать остальные' },
        { type: 'separator' },
        { role: 'quit', label: 'Выйти' },
      ],
    });
  }

  template.push(
    {
      label: 'Файл',
      submenu: [
        {
          label: 'Выбрать папку сохранения…',
          accelerator: 'CmdOrCtrl+O',
          click: pickFolderFromMenu,
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: 'Закрыть окно' } : { role: 'quit', label: 'Выход' },
      ],
    },
    {
      label: 'Правка',
      submenu: [
        { role: 'undo', label: 'Отменить' },
        { role: 'redo', label: 'Повторить' },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать' },
        { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' },
        { role: 'selectAll', label: 'Выделить всё' },
      ],
    },
    {
      label: 'Вид',
      submenu: [
        { role: 'reload', label: 'Обновить' },
        { role: 'toggleDevTools', label: 'Инструменты разработчика' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Обычный размер' },
        { role: 'zoomIn', label: 'Увеличить' },
        { role: 'zoomOut', label: 'Уменьшить' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Полноэкранный режим' },
      ],
    },
    {
      label: 'Справка',
      submenu: [
        { label: 'О программе…', click: showAbout },
        { label: 'Свойства приложения…', click: showProperties },
      ],
    }
  );

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------- диалоги «Справка» */

function showAbout() {
  dialog.showMessageBox(mainWindow || BrowserWindow.getFocusedWindow() || undefined, {
    type: 'info',
    title: 'О программе',
    message: `ALL-DOWNLOAD ${app.getVersion()}`,
    detail:
      'Менеджер загрузки видео с YouTube, Rutube, ВКонтакте и Mail.ru.\n\n' +
      'Вставьте ссылку, выберите качество видео и аудиодорожку — ' +
      'и скачайте видео в удобную папку.\n\n' +
      CREDIT,
    buttons: ['OK'],
    defaultId: 0,
    noLink: true,
  });
}

async function getAppProperties() {
  const ver = await ytdlp.versions();
  return {
    appVersion: app.getVersion(),
    electron: process.versions.electron || '—',
    node: process.versions.node,
    platform: `${process.platform} (${process.arch})`,
    packaged: app.isPackaged,
    installDir: app.isPackaged ? process.resourcesPath : app.getAppPath(),
    downloadDir: settings.get().downloadDir,
    ytDlp: ver.ytDlp,
    ffmpeg: ver.ffmpeg,
  };
}

async function showProperties() {
  const p = await getAppProperties();
  const detail = [
    `Программа:             ALL-DOWNLOAD`,
    `Версия:                ${p.appVersion}`,
    `Electron:              ${p.electron}`,
    `Node.js:               ${p.node}`,
    `Платформа:             ${p.platform}`,
    `Тип:                   ${p.packaged ? 'установленная версия' : 'запуск из исходников'}`,
    `Каталог программы:     ${p.installDir}`,
    `Папка загрузок:        ${p.downloadDir}`,
    `yt-dlp:                ${p.ytDlp}`,
    `ffmpeg:                ${p.ffmpeg}`,
    '',
    CREDIT,
  ].join('\n');

  dialog.showMessageBox(mainWindow || BrowserWindow.getFocusedWindow() || undefined, {
    type: 'info',
    title: 'Свойства приложения',
    message: 'Свойства приложения',
    detail,
    buttons: ['OK'],
    defaultId: 0,
    noLink: true,
  });
}

/* ------------------------------------------------------------------- диалоги */

async function selectFolderDialog() {
  const win = mainWindow || BrowserWindow.getFocusedWindow() || undefined;
  const res = await dialog.showOpenDialog(win, {
    title: 'Выберите папку для сохранения видео',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: settings.get().downloadDir,
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
  const dir = res.filePaths[0];
  settings.set({ downloadDir: dir });
  return { ok: true, dir };
}

/* --------------------------------------------------------------------- IPC */

function cacheInfo(url, info) {
  infoCache.set(url, { info, at: Date.now() });
  if (infoCache.size > 30) {
    const oldest = [...infoCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) infoCache.delete(oldest[0]);
  }
}

function getCachedInfo(url) {
  const hit = infoCache.get(url);
  return hit ? hit.info : null;
}

function buildPayload(info, site) {
  const thumbnail =
    info.thumbnail ||
    (Array.isArray(info.thumbnails) && info.thumbnails.length
      ? info.thumbnails[info.thumbnails.length - 1].url
      : '');
  return {
    url: info.webpage_url || info.original_url || '',
    site,
    title: info.title || 'Без названия',
    duration: Number(info.duration) || 0,
    author: info.uploader || info.channel || info.creator || info.author || '',
    thumbnail,
    qualities: formats.buildQualityOptions(info),
    audioTracks: formats.buildAudioTrackOptions(info),
    audioFormats: formats.buildAudioFormatOptions(),
    downloadDir: settings.get().downloadDir,
    hasFfmpeg: !!ytdlp.resolve().ffmpeg,
  };
}

function registerIpc() {
  ipcMain.handle('settings:get', () => ({ downloadDir: settings.get().downloadDir }));

  ipcMain.handle('dialog:selectFolder', () => selectFolderDialog());

  ipcMain.handle('clipboard:get', () => ({ text: clipboard.readText() || '' }));

  ipcMain.handle('video:analyze', async (_e, input) => {
    const v = validateVideoUrl(input);
    if (!v.ok) return { ok: false, error: v.error };
    try {
      const info = await ytdlp.analyze(v.url);
      cacheInfo(v.url, info);
      return { ok: true, ...buildPayload(info, v.site) };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('download:start', async (_e, params) => {
    const p = params || {};
    const v = validateVideoUrl(p.url);
    if (!v.ok) return { ok: false, error: v.error };

    let dir = typeof p.dir === 'string' && p.dir.trim() ? p.dir.trim() : settings.get().downloadDir;
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      return { ok: false, error: `Не удалось создать папку: ${e.message}` };
    }

    let info = getCachedInfo(v.url);
    if (!info) {
      try {
        info = await ytdlp.analyze(v.url);
        cacheInfo(v.url, info);
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    }

    let pick;
    try {
      pick = formats.pickDownload(
        info,
        {
          qualityId: p.qualityId,
          audioTrackId: p.audioTrackId,
          audioFormatId: p.audioFormatId,
        },
        { hasFfmpeg: !!ytdlp.resolve().ffmpeg }
      );
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }

    const qualityLabel =
      p.qualityLabel ||
      formats.findOptionLabel(formats.buildQualityOptions(info), p.qualityId, p.qualityId);
    const audioTrackLabel =
      p.audioTrackId && p.audioTrackId !== 'auto'
        ? p.audioTrackLabel || p.audioTrackId
        : 'по умолчанию';

    const job = downloads.start({
      url: v.url,
      title: info.title,
      dir,
      formatSpec: pick.formatSpec,
      mergeExt: pick.mergeExt,
      extract: pick.extract,
      qualityLabel,
      audioTrackLabel,
      warning: pick.warning,
    });

    return { ok: true, job, warning: pick.warning };
  });

  ipcMain.handle('download:cancel', (_e, id) => ({ ok: downloads.cancel(id) }));

  ipcMain.handle('downloads:list', () => downloads.list());

  ipcMain.handle('app:openFolder', (_e, target) => {
    const p = typeof target === 'string' && target ? target : settings.get().downloadDir;
    shell.showItemInFolder(p);
    return { ok: true };
  });

  ipcMain.handle('app:properties', () => getAppProperties());
}

/* ---------------------------------------------------------------- жизненный цикл */

downloads.on('update', (job) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('download:update', job);
  }
  if (job.status === 'done' && Notification.isSupported()) {
    const n = new Notification({
      title: 'Загрузка завершена',
      body: job.title,
      icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    });
    n.on('click', () => {
      if (job.file) shell.showItemInFolder(job.file);
      else if (job.dir) shell.openPath(job.dir);
    });
    n.show();
  }
});

app.whenReady().then(() => {
  settings.get(); // создаёт папку загрузок и файл настроек
  registerIpc();
  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});

app.on('before-quit', () => {
  downloads.cancelAll();
});
