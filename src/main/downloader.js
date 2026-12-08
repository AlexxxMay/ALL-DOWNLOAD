'use strict';

/**
 * Менеджер активных загрузок: запуск yt-dlp, разбор прогресса,
 * отмена и рассылка обновлений в окно.
 */

const { EventEmitter } = require('events');
const ytdlp = require('./ytdlp');
const progress = require('./progress');

const STATUS_TEXT = {
  starting: 'Подготовка…',
  downloading: 'Скачивание…',
  processing: 'Обработка…',
  done: 'Готово',
  error: 'Ошибка',
  canceled: 'Отменено',
};

const ACTIVE_STATUSES = new Set(['starting', 'downloading', 'processing']);

class Downloads extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map();
    this.nextId = 1;
  }

  list() {
    return [...this.jobs.values()].map((j) => this._snap(j));
  }

  _snap(job) {
    return {
      id: job.id,
      url: job.url,
      title: job.title,
      dir: job.dir,
      qualityLabel: job.qualityLabel,
      audioTrackLabel: job.audioTrackLabel,
      status: job.status,
      statusText: job.statusText || STATUS_TEXT[job.status] || '',
      percent: job.percent,
      speed: job.speed,
      eta: job.eta,
      total: job.total,
      file: job.file,
      error: job.error,
      warning: job.warning || null,
      startedAt: job.startedAt,
    };
  }

  _emitUpdate(job, force) {
    const now = Date.now();
    if (!force && now - (job.lastEmit || 0) < 200) return;
    job.lastEmit = now;
    this.emit('update', this._snap(job));
  }

  start(params) {
    const id = this.nextId++;
    const job = {
      id,
      url: params.url,
      title: params.title || params.url,
      dir: params.dir,
      qualityLabel: params.qualityLabel || '',
      audioTrackLabel: params.audioTrackLabel || '',
      warning: params.warning || null,
      status: 'starting',
      statusText: STATUS_TEXT.starting,
      percent: 0,
      speed: null,
      eta: null,
      total: null,
      file: null,
      error: null,
      startedAt: Date.now(),
      child: null,
      canceled: false,
      lastEmit: 0,
      stderrTail: [],
    };
    this.jobs.set(id, job);

    const bins = ytdlp.resolve();
    if (!bins.ytDlp) {
      job.status = 'error';
      job.statusText = STATUS_TEXT.error;
      job.error = ytdlp.YT_DLP_MISSING;
      this._emitUpdate(job, true);
      return this._snap(job);
    }

    const args = ytdlp.buildDownloadArgs({
      url: job.url,
      dir: job.dir,
      formatSpec: params.formatSpec,
      mergeExt: params.mergeExt,
      extract: params.extract,
    });

    let child;
    try {
      child = ytdlp.spawnDownload({ ytDlp: bins.ytDlp, args, cwd: job.dir });
    } catch (e) {
      job.status = 'error';
      job.statusText = STATUS_TEXT.error;
      job.error = `Не удалось запустить yt-dlp: ${e.message}`;
      this._emitUpdate(job, true);
      return this._snap(job);
    }
    job.child = child;

    child.stdout.on('data', (buf) => {
      for (const line of String(buf).split(/\r?\n/)) this._onLine(job, line);
    });
    child.stderr.on('data', (buf) => {
      for (const line of String(buf).split(/\r?\n/)) {
        const t = line.trim();
        if (t) {
          job.stderrTail.push(t);
          if (job.stderrTail.length > 40) job.stderrTail.shift();
        }
      }
    });
    child.on('error', (e) => {
      job.status = 'error';
      job.statusText = STATUS_TEXT.error;
      job.error = `Не удалось запустить yt-dlp: ${e.message}`;
      job.child = null;
      this._emitUpdate(job, true);
    });
    child.on('close', (code) => {
      job.child = null;
      if (job.canceled) {
        job.status = 'canceled';
        job.statusText = STATUS_TEXT.canceled;
        job.speed = null;
        job.eta = null;
      } else if (code === 0) {
        job.status = 'done';
        job.statusText = STATUS_TEXT.done;
        job.percent = 100;
        job.speed = null;
        job.eta = null;
      } else {
        job.status = 'error';
        job.statusText = STATUS_TEXT.error;
        job.speed = null;
        job.eta = null;
        job.error = ytdlp.friendlyError(job.stderrTail.join('\n')) + (code ? ` (код ${code})` : '');
      }
      this._emitUpdate(job, true);
    });

    this._emitUpdate(job, true);
    return this._snap(job);
  }

  _onLine(job, line) {
    if (!line) return;
    const parsed = progress.parseLine(line);
    if (!parsed) return;

    if (parsed.type === 'destination') {
      job.file = parsed.file;
      this._emitUpdate(job, true);
      return;
    }
    if (parsed.type === 'final') {
      job.file = parsed.file;
      this._emitUpdate(job, true);
      return;
    }
    if (parsed.type === 'progress') {
      if (job.status === 'starting') {
        job.status = 'downloading';
        job.statusText = STATUS_TEXT.downloading;
      }
      if (job.status === 'downloading') {
        job.percent = parsed.percent;
        job.speed = parsed.speed;
        job.eta = parsed.eta;
        job.total = parsed.total;
        this._emitUpdate(job, parsed.percent >= 100);
      }
      return;
    }
    if (parsed.type === 'processing') {
      if (ACTIVE_STATUSES.has(job.status)) {
        job.status = 'processing';
        job.statusText = progress.stageText(parsed.stage);
        job.speed = null;
        job.eta = null;
        this._emitUpdate(job, true);
      }
    }
  }

  cancel(id) {
    const job = this.jobs.get(Number(id));
    if (!job || !job.child) return false;
    job.canceled = true;
    ytdlp.killTree(job.child);
    return true;
  }

  cancelAll() {
    for (const job of this.jobs.values()) {
      if (job.child) {
        job.canceled = true;
        ytdlp.killTree(job.child);
      }
    }
  }
}

module.exports = Downloads;
