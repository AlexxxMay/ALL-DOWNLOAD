'use strict';

/* Логика окна приложения ALL-DOWNLOAD (рендерер, Tauri v2). */

/* Мост к Tauri: IPC-команды и события. */
const T = window.__TAURI__;
const invoke = T && T.core ? T.core.invoke.bind(T.core) : null;
const listen = T && T.event ? T.event.listen.bind(T.event) : null;

const api = {
  getSettings: () => invoke('get_settings'),
  selectFolder: () => invoke('select_folder'),
  getClipboard: () => invoke('get_clipboard'),
  analyze: (input) => invoke('analyze', { input }),
  startDownload: (p) => invoke('start_download', {
    url: p.url,
    qualityId: p.qualityId,
    audioTrackId: p.audioTrackId,
    audioFormatId: p.audioFormatId,
    dir: p.dir,
    qualityLabel: p.qualityLabel,
    audioTrackLabel: p.audioTrackLabel,
  }),
  cancelDownload: (id) => invoke('cancel_download', { id }),
  listDownloads: () => invoke('list_downloads'),
  openFolder: (target) => invoke('open_folder', { target }),
  getProperties: () => invoke('get_properties'),
  getDpiStatus: () => invoke('get_dpi_status'),
  setDpiBypass: (enabled, strategy) => invoke('set_dpi_bypass', { enabled, strategy }),
  setEmbedThumbnail: (enabled) => invoke('set_embed_thumbnail', { enabled }),
  onUpdate: (cb) => listen('download-update', (e) => cb(e.payload)),
};

const el = {
  urlInput: document.getElementById('urlInput'),
  pasteBtn: document.getElementById('pasteBtn'),
  analyzeBtn: document.getElementById('analyzeBtn'),
  analyzeStatus: document.getElementById('analyzeStatus'),
  errorBox: document.getElementById('errorBox'),
  videoCard: document.getElementById('videoCard'),
  thumb: document.getElementById('thumb'),
  thumbPlaceholder: document.getElementById('thumbPlaceholder'),
  siteBadge: document.getElementById('siteBadge'),
  videoTitle: document.getElementById('videoTitle'),
  videoDuration: document.getElementById('videoDuration'),
  videoAuthor: document.getElementById('videoAuthor'),
  qualitySelect: document.getElementById('qualitySelect'),
  audioTrackSelect: document.getElementById('audioTrackSelect'),
  audioFormatField: document.getElementById('audioFormatField'),
  audioFormatSelect: document.getElementById('audioFormatSelect'),
  folderInput: document.getElementById('folderInput'),
  folderBtn: document.getElementById('folderBtn'),
  downloadBtn: document.getElementById('downloadBtn'),
  pickHint: document.getElementById('pickHint'),
  downloadsList: document.getElementById('downloadsList'),
  emptyState: document.getElementById('emptyState'),
  openFolderBtn: document.getElementById('openFolderBtn'),
  statusText: document.getElementById('statusText'),
  propsBtn: document.getElementById('propsBtn'),
  propsModal: document.getElementById('propsModal'),
  propsList: document.getElementById('propsList'),
  propsClose: document.getElementById('propsClose'),
  propsFolderInput: document.getElementById('propsFolderInput'),
  propsFolderBtn: document.getElementById('propsFolderBtn'),
  embedThumb: document.getElementById('embedThumb'),
  dpiEnabled: document.getElementById('dpiEnabled'),
  dpiStrategy: document.getElementById('dpiStrategy'),
  dpiStatus: document.getElementById('dpiStatus'),
};

let current = null; // последний проанализированный ролик
const rowIds = new Set();

/* ------------------------------------------------------------- утилиты */

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDuration(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

function setStatus(text) {
  el.statusText.textContent = text;
}

function showError(text) {
  el.errorBox.hidden = false;
  el.errorBox.classList.remove('warn');
  el.errorBox.textContent = text;
}

function showWarning(text) {
  el.errorBox.hidden = false;
  el.errorBox.classList.add('warn');
  el.errorBox.textContent = text;
}

function clearError() {
  el.errorBox.hidden = true;
  el.errorBox.textContent = '';
  el.errorBox.classList.remove('warn');
}

function fillSelect(select, options) {
  select.innerHTML = '';
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.id;
    opt.textContent = o.label;
    select.appendChild(opt);
  }
}

/* ------------------------------------------------------------- анализ */

async function analyze() {
  const input = el.urlInput.value;
  if (!input.trim()) {
    showError('Вставьте ссылку на видео.');
    return;
  }
  clearError();
  el.analyzeStatus.hidden = false;
  el.analyzeBtn.disabled = true;
  setStatus('Получение информации о видео…');

  let res;
  try {
    res = await api.analyze(input);
  } catch (e) {
    res = { ok: false, error: String(e) };
  }

  el.analyzeStatus.hidden = true;
  el.analyzeBtn.disabled = false;

  if (!res.ok) {
    el.videoCard.hidden = true;
    current = null;
    showError(res.error);
    setStatus('Не удалось получить информацию о видео');
    return;
  }

  try {
    renderVideoCard(res);
  } catch (e) {
    console.error('renderVideoCard:', e);
    showError('Не удалось показать карточку видео: ' + String(e));
    setStatus('Ошибка отображения видео');
    return;
  }
  setStatus(`Найдено: ${res.title}`);
}

function renderVideoCard(res) {
  current = res;
  clearError();

  el.siteBadge.textContent = res.site;
  el.videoTitle.textContent = res.title;
  el.videoDuration.textContent = res.duration ? `⏱ ${formatDuration(res.duration)}` : '';
  el.videoAuthor.textContent = res.author ? `👤 ${res.author}` : '';

  if (res.thumbnail) {
    el.thumb.onerror = () => {
      el.thumb.hidden = true;
      el.thumbPlaceholder.hidden = false;
    };
    el.thumb.src = res.thumbnail;
    el.thumb.hidden = false;
    el.thumbPlaceholder.hidden = true;
  } else {
    el.thumb.hidden = true;
    el.thumbPlaceholder.hidden = false;
  }

  fillSelect(el.qualitySelect, res.qualities);
  fillSelect(el.audioTrackSelect, res.audioTracks);
  fillSelect(el.audioFormatSelect, res.audioFormats);
  el.audioFormatField.hidden = el.qualitySelect.value !== 'audio';
  updatePickHint();

  if (!el.folderInput.value) el.folderInput.value = res.downloadDir || '';

  el.videoCard.hidden = false;
  el.videoCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function updatePickHint() {
  const q = el.qualitySelect.value;
  const track = el.audioTrackSelect.selectedOptions[0];
  if (q === 'audio') {
    const fmt = el.audioFormatSelect.selectedOptions[0];
    el.pickHint.textContent = `Будет сохранено только аудио: ${fmt ? fmt.textContent : ''}`;
  } else {
    const ql = el.qualitySelect.selectedOptions[0];
    el.pickHint.textContent = `Качество: ${ql ? ql.textContent : ''}, аудио: ${track ? track.textContent : ''}`;
  }
}

/* ------------------------------------------------------------- скачивание */

async function startDownload() {
  if (!current) return;
  clearError();

  const qualityId = el.qualitySelect.value;
  const qualityLabel = el.qualitySelect.selectedOptions[0].textContent;
  const audioTrackId = el.audioTrackSelect.value;
  const audioTrackLabel = el.audioTrackSelect.selectedOptions[0].textContent;
  const audioFormatId = el.audioFormatSelect.value;
  const dir = el.folderInput.value.trim();

  el.downloadBtn.disabled = true;
  setStatus('Запуск загрузки…');

  let res;
  try {
    res = await api.startDownload({
      url: current.url || el.urlInput.value,
      qualityId,
      qualityLabel,
      audioTrackId,
      audioTrackLabel,
      audioFormatId,
      dir,
    });
  } catch (e) {
    res = { ok: false, error: String(e) };
  }

  el.downloadBtn.disabled = false;

  if (!res.ok) {
    showError(res.error);
    setStatus('Не удалось начать загрузку');
    return;
  }

  if (res.warning) showWarning(res.warning);
  else clearError();

  renderJob(res.job, true);
  setStatus(`Загрузка начата: ${res.job.title}`);
}

/* ------------------------------------------------------------- список */

function renderJob(job, prepend) {
  let li = document.getElementById(`dl-${job.id}`);
  if (!li) {
    li = document.createElement('li');
    li.id = `dl-${job.id}`;
    li.className = 'dl';
    li.dataset.id = String(job.id);
    rowIds.add(job.id);
    el.emptyState.hidden = true;

    li.innerHTML = `
      <div class="dl-top">
        <div class="dl-title" title="${esc(job.title)}"></div>
        <div class="dl-chips"></div>
      </div>
      <div class="dl-bar"><div class="dl-fill"></div></div>
      <div class="dl-bottom">
        <span class="dl-info"></span>
        <span class="dl-status"></span>
      </div>
      <div class="dl-error" hidden></div>
      <div class="dl-actions"></div>
    `;
    if (prepend && el.downloadsList.firstElementChild) {
      el.downloadsList.insertBefore(li, el.downloadsList.firstElementChild);
    } else {
      el.downloadsList.appendChild(li);
    }
  }

  li.className = `dl ${job.status}`;
  li.querySelector('.dl-title').textContent = job.title || job.url;
  li.querySelector('.dl-title').title = job.title || job.url;

  const chips = li.querySelector('.dl-chips');
  const chipParts = [];
  if (job.qualityLabel) chipParts.push(job.qualityLabel);
  if (job.audioTrackLabel && job.audioTrackLabel !== 'по умолчанию') {
    chipParts.push(job.audioTrackLabel);
  }
  chips.innerHTML = chipParts.map((c) => `<span class="dl-chip">${esc(c)}</span>`).join('');

  const pct = Math.max(0, Math.min(100, Number(job.percent) || 0));
  li.querySelector('.dl-fill').style.width = pct + '%';

  const infoParts = [];
  if (job.status === 'downloading') {
    infoParts.push(`${pct.toFixed(1)}%`);
    if (job.total) infoParts.push(`из ${job.total}`);
    if (job.speed) infoParts.push(job.speed);
    if (job.eta) infoParts.push(`ETA ${job.eta}`);
  } else if (job.status === 'done') {
    infoParts.push('Файл сохранён');
    if (job.file) infoParts.push(job.file.split(/[\\/]/).pop());
  } else if (job.status === 'processing') {
    infoParts.push('Подождите — идёт обработка');
  } else if (job.status === 'error' || job.status === 'canceled') {
    infoParts.push('—');
  } else {
    infoParts.push('…');
  }
  li.querySelector('.dl-info').textContent = infoParts.join(' · ');

  const statusText =
    job.status === 'downloading' && job.statusText
      ? job.statusText
      : job.statusText || job.status;
  li.querySelector('.dl-status').textContent =
    job.status === 'done' ? 'Готово ✓' : statusText;

  const errBox = li.querySelector('.dl-error');
  if (job.status === 'error' && job.error) {
    errBox.hidden = false;
    errBox.textContent = job.error;
  } else {
    errBox.hidden = true;
    errBox.textContent = '';
  }

  const actions = li.querySelector('.dl-actions');
  const active = ['starting', 'downloading', 'processing'].includes(job.status);
  const wanted =
    (active ? '<button class="btn danger-ghost small" data-act="cancel">Отмена</button>' : '') +
    (job.status === 'done'
      ? '<button class="btn ghost small" data-act="open">Открыть в папке</button>'
      : '');
  if (actions.dataset.wanted !== wanted) {
    actions.innerHTML = wanted;
    actions.dataset.wanted = wanted;
  }

  actions.onclick = async (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    try {
      if (btn.dataset.act === 'cancel') {
        await api.cancelDownload(job.id);
        setStatus('Загрузка отменена');
      } else if (btn.dataset.act === 'open') {
        await api.openFolder(job.file || job.dir);
      }
    } catch (e) {
      showError(String(e));
    }
  };
}

/* ------------------------------------------------------------- события */

el.analyzeBtn.addEventListener('click', analyze);
el.urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') analyze();
});

el.pasteBtn.addEventListener('click', async () => {
  try {
    const { text } = await api.getClipboard();
    if (text && text.trim()) {
      el.urlInput.value = text.trim();
      analyze();
    } else {
      showError('Буфер обмена пуст.');
    }
  } catch (e) {
    showError('Не удалось прочитать буфер обмена.');
  }
});

async function chooseFolder() {
  try {
    const res = await api.selectFolder();
    if (res && res.ok) {
      el.folderInput.value = res.dir;
      if (el.propsFolderInput) el.propsFolderInput.value = res.dir;
      setStatus(`Папка сохранения: ${res.dir}`);
      clearError();
    }
  } catch (e) {
    showError('Не удалось выбрать папку: ' + String(e));
  }
}

el.folderBtn.addEventListener('click', chooseFolder);
if (el.propsFolderBtn) el.propsFolderBtn.addEventListener('click', chooseFolder);

// ─── Обход DPI (zapret) ───
function showDpi(st) {
  if (!el.dpiStatus) return;
  el.dpiEnabled.checked = !!st.running;
  if (st.strategy && [...el.dpiStrategy.options].some((o) => o.value === st.strategy)) {
    el.dpiStrategy.value = st.strategy;
  }
  el.dpiEnabled.disabled = !st.supported;
  el.dpiStrategy.disabled = !st.supported;
  el.dpiStatus.textContent = st.message || '';
  el.dpiStatus.className = 'dpi-status ' + (st.running ? 'on' : st.supported ? 'off' : 'na');
}

async function refreshDpi() {
  try {
    showDpi(await api.getDpiStatus());
  } catch (e) {
    el.dpiStatus.textContent = 'Не удалось получить статус: ' + String(e);
    el.dpiStatus.className = 'dpi-status err';
  }
}

async function applyDpi() {
  el.dpiStatus.textContent = 'Применение… (ответьте на запрос Windows)';
  el.dpiStatus.className = 'dpi-status off';
  try {
    showDpi(await api.setDpiBypass(el.dpiEnabled.checked, el.dpiStrategy.value));
  } catch (e) {
    el.dpiEnabled.checked = false;
    el.dpiStatus.textContent = 'Ошибка: ' + String(e);
    el.dpiStatus.className = 'dpi-status err';
  }
}

if (el.dpiEnabled) el.dpiEnabled.addEventListener('change', applyDpi);
if (el.dpiStrategy) el.dpiStrategy.addEventListener('change', applyDpi);

if (el.embedThumb) {
  el.embedThumb.addEventListener('change', async () => {
    try {
      await api.setEmbedThumbnail(el.embedThumb.checked);
    } catch (e) {
      el.embedThumb.checked = !el.embedThumb.checked;
      showError('Не удалось сохранить настройку: ' + String(e));
    }
  });
}

el.openFolderBtn.addEventListener('click', () => {
  const t = el.folderInput.value.trim();
  if (!t) {
    showError('Папка загрузок не задана.');
    return;
  }
  api.openFolder(t).catch((e) => showError(String(e)));
});

el.downloadBtn.addEventListener('click', startDownload);
el.qualitySelect.addEventListener('change', () => {
  el.audioFormatField.hidden = el.qualitySelect.value !== 'audio';
  updatePickHint();
});
el.audioTrackSelect.addEventListener('change', updatePickHint);
el.audioFormatSelect.addEventListener('change', updatePickHint);

/* Подписка на события прогресса (защита: API может не подняться). */
if (listen) {
  api.onUpdate((job) => renderJob(job, true)).catch((e) =>
    console.error('Не удалось подписаться на события:', e)
  );
} else {
  console.error('Tauri event API недоступен');
}

/* ------------------------------------------------- свойства приложения */

function propsRows(p) {
  return [
    ['Программа', 'ALL-DOWNLOAD'],
    ['Версия', p.appVersion],
    ['Платформа', p.platform],
    ['Сборка', p.packaged ? 'упакованная' : 'разработка'],
    ['Каталог установки', p.installDir],
    ['yt-dlp', p.ytDlp],
    ['ffmpeg', p.ffmpeg],
    ['Разработчик', p.credit],
  ];
}

async function openProps() {
  try {
    const p = await api.getProperties();
    el.propsList.innerHTML = propsRows(p)
      .map(([k, v]) => `<div class="props-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
      .join('');
    if (el.propsFolderInput) el.propsFolderInput.value = p.downloadDir || '';
    const st = await api.getSettings();
    if (el.embedThumb) el.embedThumb.checked = !!st.embedThumbnail;
    refreshDpi();
  } catch (e) {
    showError('Не удалось получить свойства: ' + String(e));
    return;
  }
  el.propsModal.hidden = false;
}

el.propsBtn.addEventListener('click', openProps);
el.propsClose.addEventListener('click', () => {
  el.propsModal.hidden = true;
});
el.propsModal.addEventListener('click', (e) => {
  if (e.target === el.propsModal) el.propsModal.hidden = true;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && el.propsModal && !el.propsModal.hidden) {
    el.propsModal.hidden = true;
  }
});

/* ------------------------------------------------------------- старт */

(async function init() {
  if (!invoke) {
    showError('Ядро приложения не загружено: Tauri API недоступен.');
    setStatus('Ошибка запуска');
    return;
  }

  try {
    const st = await api.getSettings();
    if (st && st.downloadDir) el.folderInput.value = st.downloadDir;
  } catch {}

  try {
    const jobs = await api.listDownloads();
    for (const job of jobs) renderJob(job, false);
    if (jobs.length) el.emptyState.hidden = true;
  } catch {}

  el.urlInput.focus();
})();
