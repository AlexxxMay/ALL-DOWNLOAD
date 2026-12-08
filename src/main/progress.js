'use strict';

/**
 * Разбор строк прогресса yt-dlp.
 * Модуль не зависит от Electron.
 */

const FINAL_PREFIX = '__FINAL__';

function parseLine(line) {
  if (typeof line !== 'string' || !line) return null;

  if (line.startsWith(FINAL_PREFIX)) {
    return { type: 'final', file: line.slice(FINAL_PREFIX.length).trim() };
  }

  let m;

  if ((m = line.match(/^\[download\]\s+Destination:\s+(.+)$/))) {
    return { type: 'destination', file: m[1].trim() };
  }

  if ((m = line.match(/^\[Merger\]\s+Merging formats into\s+"(.+)"\s*$/))) {
    return { type: 'final', file: m[1] };
  }

  if ((m = line.match(/^\[ExtractAudio\]\s+Destination:\s+(.+)$/))) {
    return { type: 'final', file: m[1].trim() };
  }

  if (
    (m = line.match(
      /^\[download\]\s+([\d.]+)%\s+of\s+(?:~\s*)?(\S+)(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/
    ))
  ) {
    const percent = parseFloat(m[1]);
    if (Number.isFinite(percent)) {
      return {
        type: 'progress',
        percent: Math.min(100, percent),
        total: m[2],
        speed: m[3] || null,
        eta: m[4] && m[4] !== '--:--' ? m[4] : null,
      };
    }
  }

  if ((m = line.match(/^\[(Merger|ExtractAudio|Fixup\w*|VideoConvertor|Metadata|ffmpeg)\]/))) {
    return { type: 'processing', stage: m[1] };
  }

  return null;
}

function stageText(stage) {
  switch (stage) {
    case 'Merger':
      return 'Объединение потоков…';
    case 'ExtractAudio':
      return 'Извлечение аудио…';
    case 'Metadata':
      return 'Запись метаданных…';
    case 'VideoConvertor':
      return 'Конвертация…';
    default:
      return 'Финальная обработка…';
  }
}

module.exports = { parseLine, stageText, FINAL_PREFIX };
