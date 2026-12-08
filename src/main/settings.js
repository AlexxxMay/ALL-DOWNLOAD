'use strict';

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

let cache = null;

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function defaults() {
  return {
    downloadDir: path.join(app.getPath('downloads'), 'ALL-DOWNLOAD'),
  };
}

function load() {
  if (cache) return cache;
  cache = defaults();
  try {
    const raw = fs.readFileSync(settingsFile(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') Object.assign(cache, parsed);
  } catch {
    // файла ещё нет или он повреждён — используем значения по умолчанию
  }
  try {
    fs.mkdirSync(cache.downloadDir, { recursive: true });
  } catch {
    // каталог создать не удалось — сообщим позже при попытке скачивания
  }
  return cache;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(cache, null, 2), 'utf8');
  } catch (e) {
    console.error('Не удалось сохранить настройки:', e.message);
  }
}

function get() {
  return load();
}

function set(patch) {
  Object.assign(load(), patch);
  save();
  return load();
}

module.exports = { get, set };
