#!/usr/bin/env node
'use strict';

/**
 * Smoke-тест главного процесса БЕЗ запуска Electron.
 *
 * Подменяет модуль «electron» моком, загружает src/main/main.js,
 * проверяет, что окно создаётся, меню строится, IPC-обработчики
 * регистрируются и отвечают без ошибок.
 *
 * Запуск: node scripts/smoke-main.js   (npm run smoke)
 */

const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

/* ------------------------------------------------------------ мок electron */

const handlers = new Map();
const exposed = {};
const windows = [];
let menuTemplate = null;
let appMenuSet = false;

class FakeWebContents {
  constructor() {
    this.events = {};
    this.sent = [];
    this.loadedFile = null;
  }
  on(ev, cb) {
    (this.events[ev] = this.events[ev] || []).push(cb);
  }
  emit(ev, ...args) {
    for (const cb of this.events[ev] || []) cb(...args);
  }
  send(channel, ...args) {
    this.sent.push([channel, ...args]);
  }
  setWindowOpenHandler(fn) {
    this.windowOpenHandler = fn;
  }
}

class FakeBrowserWindow {
  constructor(opts) {
    this.opts = opts;
    this.webContents = new FakeWebContents();
    this.destroyed = false;
    windows.push(this);
  }
  loadFile(p) {
    this.webContents.loadedFile = p;
    // имитируем завершение загрузки
    setImmediate(() => this.webContents.emit('did-finish-load'));
  }
  on() {}
  isDestroyed() {
    return this.destroyed;
  }
  static getAllWindows() {
    return windows;
  }
}
FakeBrowserWindow.getFocusedWindow = () => windows[0] || null;

const fakeApp = {
  name: 'ALL-DOWNLOAD',
  getVersion: () => '1.0.0',
  isPackaged: false,
  getAppPath: () => ROOT,
  getPath: (name) => path.join(os.tmpdir(), 'alldl-smoke', name),
  whenReady: () => Promise.resolve(),
  on: () => {},
  quit: () => {},
  exit: (code) => {
    process.exitCode = code;
  },
};

const electronMock = {
  app: fakeApp,
  BrowserWindow: FakeBrowserWindow,
  Menu: {
    buildFromTemplate: (t) => {
      menuTemplate = t;
      return { template: t };
    },
    setApplicationMenu: () => {
      appMenuSet = true;
    },
  },
  dialog: {
    showMessageBox: async () => ({ response: 0 }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  ipcMain: {
    handle: (channel, fn) => {
      if (handlers.has(channel)) throw new Error(`дубль обработчика: ${channel}`);
      handlers.set(channel, fn);
    },
    on: () => {},
  },
  shell: {
    openExternal: async () => {},
    showItemInFolder: () => {},
    openPath: async () => {},
  },
  Notification: Object.assign(
    function FakeNotification() {
      this.on = () => {};
      this.show = () => {};
    },
    { isSupported: () => false }
  ),
  clipboard: { readText: () => 'https://youtu.be/smoke-test' },
  contextBridge: {
    exposeInMainWorld: (key, value) => {
      exposed[key] = value;
    },
  },
  ipcRenderer: {
    invoke: async (channel, ...args) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`нет обработчика: ${channel}`);
      return fn({}, ...args);
    },
    on: () => {},
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return origLoad.apply(this, arguments);
};

/* ------------------------------------------------------------ проверки */

const failures = [];
function check(name, cond, extra) {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name + (extra ? ` — ${extra}` : ''));
    console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

(async () => {
  console.log('Smoke-тест главного процесса:\n');

  // 1. загрузка main.js (создаёт окно, меню, IPC)
  require(path.join(ROOT, 'src', 'main', 'main.js'));
  await new Promise((r) => setTimeout(r, 50));

  // 2. окно
  console.log('Окно:');
  check('окно создано', windows.length === 1, `создано: ${windows.length}`);
  const win = windows[0];
  if (win) {
    const preload = win.opts.webPreferences.preload;
    check('preload указан и существует', fs.existsSync(preload), String(preload));
    check('contextIsolation включён', win.opts.webPreferences.contextIsolation === true);
    check('nodeIntegration выключен', win.opts.webPreferences.nodeIntegration === false);
    check('index.html существует', fs.existsSync(win.webContents.loadedFile));
    check(
      'иконка приложения существует',
      fs.existsSync(path.join(ROOT, 'build', 'icon.png'))
    );
  }

  // 3. меню
  console.log('\nМеню:');
  check('меню установлено', appMenuSet);
  const help = (menuTemplate || []).find((m) => m.label === 'Справка');
  check('есть раздел «Справка»', !!help);
  const helpLabels = help ? help.submenu.map((s) => s.label) : [];
  check('есть «О программе…»', helpLabels.includes('О программе…'));
  check('есть «Свойства приложения…»', helpLabels.includes('Свойства приложения…'));
  const fileMenu = (menuTemplate || []).find((m) => m.label === 'Файл');
  check(
    'есть выбор папки сохранения',
    !!fileMenu && fileMenu.submenu.some((s) => /папку сохранения/.test(s.label || ''))
  );

  // 4. IPC
  console.log('\nIPC:');
  const expected = [
    'settings:get',
    'dialog:selectFolder',
    'clipboard:get',
    'video:analyze',
    'download:start',
    'download:cancel',
    'downloads:list',
    'app:openFolder',
    'app:properties',
  ];
  for (const ch of expected) {
    check(`обработчик ${ch}`, handlers.has(ch));
  }

  // 5. вызовы обработчиков
  console.log('\nОбработчики:');
  const st = await handlers.get('settings:get')();
  check('settings:get → downloadDir', typeof st.downloadDir === 'string' && st.downloadDir.length > 0, st.downloadDir);

  const bad = await handlers.get('video:analyze')({}, 'https://facebook.com/watch?v=1');
  check('неподдерживаемая ссылка отклоняется', bad.ok === false && !!bad.error, bad.error);

  const bad2 = await handlers.get('video:analyze')({}, 'не ссылка');
  check('мусор вместо ссылки отклоняется', bad2.ok === false && !!bad2.error, bad2.error);

  const list = await handlers.get('downloads:list')();
  check('downloads:list → массив', Array.isArray(list));

  const props = await handlers.get('app:properties')();
  check(
    'app:properties содержит версии и подпись-поля',
    !!props.appVersion && !!props.electron && !!props.platform && typeof props.ytDlp === 'string'
  );

  const clip = await handlers.get('clipboard:get')();
  check('clipboard:get → текст', typeof clip.text === 'string');

  // 6. preload
  console.log('\nPreload:');
  require(path.join(ROOT, 'src', 'preload', 'preload.js'));
  const api = exposed.api;
  check('api раскрыта', !!api);
  if (api) {
    for (const key of [
      'getSettings',
      'selectFolder',
      'getClipboard',
      'analyze',
      'startDownload',
      'cancelDownload',
      'listDownloads',
      'openFolder',
      'getProperties',
      'onUpdate',
    ]) {
      check(`api.${key}`, typeof api[key] === 'function');
    }
  }

  console.log('');
  if (failures.length) {
    console.error(`ПРОВАЛЕНО: ${failures.length}`);
    failures.forEach((f) => console.error('  - ' + f));
    process.exit(1);
  }
  console.log('Smoke-тест пройден ✓');
  process.exit(0);
})().catch((e) => {
  console.error('Исключение:', e);
  process.exit(1);
});
