/* ============================================================
   ForgeCore — modals.js (ШАГ 8): менеджер файлов репозитория
   и шторка «Память проекта 🧠».
   Вкладка «Файлы»: дерево с Sync, чтение, ручное редактирование
   с сохранением в GitHub, создание новых файлов, массовое удаление
   одним коммитом и сброс проекта до нуля (с подтверждением).
   Пустой репозиторий (404/409) — плашка «Инициализировать память».
   Шторка памяти: быстрый просмотр и правка ARCHITECTURE.md,
   DEVLOG.md и .ai-rules.md прямо из закреплённой шапки чата.
   ВАЖНО: initModals() вызывается ПОСЛЕ initChatUI() — модуль
   перехватывает кнопки памяти (btnArchMemory / btnDevlogMemory),
   заменяя их обработчики чтения на полноценную шторку с редактором.
   ============================================================ */

import { copyToClipboard } from './net.js';
import { getActiveProject, getActiveKeyProfile, saveSnapshot } from './db.js';
import {
  configureGithub, isConfigured, getFile, listAllPaths, tryHead,
  commitEntries, deleteMultipleFiles, resetProjectToClean
} from './github.js';
import { makeCommitTitle, countCodeLines } from './parser.js';
import { switchTab } from './chat-ui.js';

const MEMORY_PATHS = ['ARCHITECTURE.md', 'DEVLOG.md', '.ai-rules.md'];
const BINARY_RE = /\.(png|jpe?g|gif|webp|mp3|wav|ogg|zip|apk|woff2?|ttf)$/i;

const state = {
  project: null,
  paths: [],
  selected: new Set(),
  filter: '',
  currentPath: '',
  memoryPath: 'ARCHITECTURE.md',
  bound: false
};

// ===================== DOM-УТИЛИТЫ =====================

function byId(id) { return document.getElementById(id); }

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      const value = attrs[key];
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (value !== null && value !== undefined) node.setAttribute(key, value);
    }
  }
  if (children) {
    for (const child of [].concat(children)) {
      if (child == null) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  return node;
}

function toast(message, type) {
  const container = byId('toastContainer');
  if (!container) return;
  container.hidden = false;
  const node = el('div', { class: 'toast' + (type ? ' toast--' + type : ''), text: String(message) });
  container.appendChild(node);
  requestAnimationFrame(() => node.classList.add('toast--visible'));
  setTimeout(() => {
    node.classList.remove('toast--visible');
    setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 320);
  }, 2600);
}

function reportError(err) {
  if (window.forgeShowError) window.forgeShowError(String((err && err.message) || err));
}

/** Заменяет обработчик кнопки, снимая ранее повешенные слушатели (клонирование узла). */
function rebindButton(id, handler) {
  const btn = byId(id);
  if (!btn) return null;
  const clone = btn.cloneNode(true);
  clone.setAttribute('data-forge-rebound', '1');
  if (btn.parentNode) btn.parentNode.replaceChild(clone, btn);
  clone.addEventListener('click', handler);
  return clone;
}

// ===================== ШАБЛОНЫ ПАМЯТИ =====================

function buildArchitecture(name) {
  return [
    '# ARCHITECTURE — ' + name,
    '',
    '## Назначение проекта',
    'Опишите проект одним абзацем: что делает, для кого и зачем.',
    '',
    '## Модули',
    '- (модули появятся после первых коммитов Техника)',
    ''
  ].join('\n');
}

function buildDevlog(name) {
  const today = new Date().toLocaleDateString('ru-RU');
  return [
    '# DEVLOG — ' + name,
    '',
    '| Дата | Что сделано |',
    '|---|---|',
    '| ' + today + ' | Инициализация памяти ForgeCore |',
    ''
  ].join('\n');
}

function buildAiRules() {
  return [
    '# .ai-rules — правила ИИ ForgeCore',
    '',
    '1. Пиши код полностью, без сокращений и заглушек.',
    '2. Держи файлы в диапазоне 150–300 строк.',
    '3. Не выдумывай API — сверяйся с ARCHITECTURE.md.',
    '4. Перед изменением файла сохраняй снапшот.',
    '5. Отвечай по-русски, кратко и по делу.',
    ''
  ].join('\n');
}

function buildInitialFiles(name) {
  return {
    'ARCHITECTURE.md': buildArchitecture(name),
    'DEVLOG.md': buildDevlog(name),
    '.ai-rules.md': buildAiRules()
  };
}

// ===================== КОНТЕКСТ =====================

async function ensureContext() {
  state.project = await getActiveProject();
  if (!state.project) return null;
  const key = await getActiveKeyProfile();
  configureGithub({
    owner: state.project.owner,
    repo: state.project.repo,
    branch: state.project.branch || 'main',
    token: key && key.githubToken ? key.githubToken : ''
  });
  return state.project;
}

// ===================== ЭКРАН «ФАЙЛЫ»: СПИСОК =====================

function updateDeleteButton() {
  const btn = byId('btnDeleteSelected');
  if (btn) btn.textContent = '🗑 Удалить выбранные (' + state.selected.size + ')';
}

function renderFileList() {
  const list = byId('filesList');
  if (!list) return;
  list.innerHTML = '';
  if (!state.project) {
    list.appendChild(el('div', { class: 'empty-state', text: 'Проект не выбран. Откройте вкладку «Проекты» и выберите или создайте проект.' }));
    return;
  }
  if (state.paths.length === 0) {
    renderEmptyRepoPlaque(list);
    return;
  }
  const filter = state.filter.trim().toLowerCase();
  const visible = filter ? state.paths.filter((p) => p.toLowerCase().includes(filter)) : state.paths;
  if (visible.length === 0) {
    list.appendChild(el('div', { class: 'empty-state', text: 'Ничего не найдено по запросу: ' + state.filter }));
    return;
  }
  for (const path of visible) {
    const isMemory = MEMORY_PATHS.includes(path);
    const checkbox = el('input', { type: 'checkbox' });
    checkbox.checked = state.selected.has(path);
    checkbox.addEventListener('click', (event) => event.stopPropagation());
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selected.add(path);
      else state.selected.delete(path);
      updateDeleteButton();
    });
    const row = el('div', { class: 'file-row' }, [
      checkbox,
      el('span', { class: 'file-row__icon', text: isMemory ? '🧠' : '📄' }),
      el('span', { class: 'file-row__body' }, [
        el('span', { class: 'file-row__name', text: path }),
        el('span', { class: 'file-row__meta', text: isMemory ? 'память проекта' : 'файл' })
      ])
    ]);
    row.addEventListener('click', () => openFilePreview(path));
    list.appendChild(row);
  }
}

function renderEmptyRepoPlaque(list) {
  const plaque = el('div', { class: 'preview-card' }, [
    el('span', { class: 'preview-card__title', text: '📂 Репозиторий пустой' }),
    el('span', { class: 'preview-card__meta', text: 'Ветка ещё не создана (404/409). Это нормально для нового проекта — память можно инициализировать одним нажатием.' })
  ]);
  const initBtn = el('button', { id: 'btnInitMemory', class: 'btn btn--primary', type: 'button', text: '📄 Инициализировать память' });
  initBtn.addEventListener('click', initializeMemory);
  plaque.appendChild(initBtn);
  list.appendChild(plaque);
}

async function initializeMemory() {
  if (!state.project) { toast('Сначала выберите проект', 'error'); return; }
  const btn = byId('btnInitMemory');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Создаю память...' }
  try {
    const files = buildInitialFiles(state.project.repo || 'ForgeCore');
    const entries = Object.keys(files).map((path) => ({ path, content: files[path] }));
    await commitEntries(entries, 'ForgeCore: инициализация памяти проекта');
    toast('Память инициализирована: ARCHITECTURE.md, DEVLOG.md, .ai-rules.md', 'success');
    await refreshFilesScreen();
  } catch (err) {
    toast('Ошибка инициализации памяти: ' + (err.message || err), 'error');
    reportError(err);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '📄 Инициализировать память'; }
  }
}

export async function refreshFilesScreen() {
  await ensureContext();
  const breadcrumb = byId('filesBreadcrumb');
  const preview = byId('filesPreview');
  if (preview) { preview.hidden = true; preview.innerHTML = ''; }
  state.selected.clear();
  state.currentPath = '';
  updateDeleteButton();
  if (!state.project) {
    if (breadcrumb) breadcrumb.textContent = 'проект не выбран';
    state.paths = [];
    renderFileList();
    return;
  }
  if (breadcrumb) breadcrumb.textContent = '⏳ Синхронизация...';
  try {
    const head = await tryHead();
    if (!head) {
      state.paths = [];
      if (breadcrumb) breadcrumb.textContent = state.project.owner + '/' + state.project.repo + ' @ ' + (state.project.branch || 'main') + ' • пустой репозиторий';
      renderFileList();
      return;
    }
    state.paths = await listAllPaths();
    if (breadcrumb) {
      breadcrumb.textContent = state.project.owner + '/' + state.project.repo
        + ' @ ' + (state.project.branch || 'main') + ' • ' + state.paths.length + ' файл(ов)';
    }
    renderFileList();
  } catch (err) {
    state.paths = [];
    if (breadcrumb) breadcrumb.textContent = 'ошибка синхронизации';
    renderFileList();
    toast('Sync не удался: ' + (err.message || err), 'error');
    reportError(err);
  }
}

// ===================== ЧТЕНИЕ И РЕДАКТИРОВАНИЕ ФАЙЛА =====================

async function openFilePreview(path) {
  const preview = byId('filesPreview');
  if (!preview) return;
  preview.hidden = false;
  preview.innerHTML = '';
  const card = el('div', { class: 'preview-card' });
  card.appendChild(el('span', { class: 'preview-card__title', text: path }));
  try {
    const file = await getFile(path);
    if (!file) {
      card.appendChild(el('span', { class: 'preview-card__meta', text: 'Файл не найден в репозитории (возможно, удалён или это папка).' }));
      preview.appendChild(card);
      return;
    }
    const isBinary = BINARY_RE.test(path);
    state.currentPath = path;
    card.appendChild(el('span', { class: 'preview-card__meta', text: 'строк: ' + countCodeLines(file.content) + (isBinary ? ' • бинарный файл' : '') }));

    const actions = el('div', { class: 'preview-card__actions' });
    const copyBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '📋 Копировать' });
    copyBtn.addEventListener('click', async () => {
      const ok = await copyToClipboard(file.content || '');
      toast(ok ? 'Скопировано в буфер' : 'Не удалось скопировать', ok ? 'success' : 'error');
    });
    actions.appendChild(copyBtn);

    if (MEMORY_PATHS.includes(path)) {
      const memBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '🧠 Открыть в шторке памяти' });
      memBtn.addEventListener('click', () => openMemoryDrawer(path));
      actions.appendChild(memBtn);
    }
    if (!isBinary) {
      const editBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: '✏️ Редактировать' });
      editBtn.addEventListener('click', () => openFileEditor(path, file.content));
      actions.appendChild(editBtn);
    }
    const delBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '🗑 Удалить файл' });
    delBtn.addEventListener('click', () => deleteSingleFile(path));
    actions.appendChild(delBtn);
    card.appendChild(actions);

    if (isBinary) {
      card.appendChild(el('span', { class: 'preview-card__meta', text: 'Предпросмотр бинарных файлов недоступен — доступно только удаление.' }));
    } else {
      const pre = el('pre');
      pre.textContent = file.content.length > 20000 ? file.content.slice(0, 20000) + '\n… (обрезано для предпросмотра)' : file.content;
      card.appendChild(pre);
    }
    preview.appendChild(card);
  } catch (err) {
    card.appendChild(el('span', { class: 'preview-card__meta', text: 'Ошибка чтения: ' + (err.message || err) }));
    preview.appendChild(card);
  }
}

function openFileEditor(path, content) {
  const preview = byId('filesPreview');
  if (!preview) return;
  preview.hidden = false;
  preview.innerHTML = '';
  const area = el('textarea', { class: 'message-input', rows: '12', spellcheck: 'false' });
  area.value = content == null ? '' : String(content);
  const saveBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: '💾 Сохранить в GitHub' });
  saveBtn.addEventListener('click', () => saveFileContent(path, area.value, content, preview));
  const cancelBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: 'Отмена' });
  cancelBtn.addEventListener('click', () => openFilePreview(path));
  preview.appendChild(el('div', { class: 'preview-card' }, [
    el('span', { class: 'preview-card__title', text: '✏️ Редактирование: ' + path }),
    area,
    el('div', { class: 'preview-card__actions' }, [saveBtn, cancelBtn])
  ]));
  area.focus();
}

async function saveFileContent(path, newContent, oldContent, container) {
  if (!state.project) { toast('Проект не выбран', 'error'); return; }
  if (!isConfigured()) { toast('GitHub не подключён', 'error'); return; }
  try {
    if (oldContent != null) {
      await saveSnapshot(state.project.id, path, oldContent);
    }
    await commitEntries([{ path, content: newContent }], makeCommitTitle('Ручное редактирование файла ' + path));
    toast('Сохранено: ' + path, 'success');
    await refreshFilesScreen();
  } catch (err) {
    toast('Ошибка сохранения: ' + (err.message || err), 'error');
    reportError(err);
  }
}

async function deleteSingleFile(path) {
  if (!state.project) return;
  if (!window.confirm('Удалить файл ' + path + ' одним коммитом?')) return;
  try {
    await deleteMultipleFiles([path], 'ForgeCore: удаление файла ' + path);
    toast('Файл удалён: ' + path, 'success');
    await refreshFilesScreen();
  } catch (err) {
    toast('Ошибка удаления: ' + (err.message || err), 'error');
    reportError(err);
  }
}

// ===================== НОВЫЙ ФАЙЛ =====================

function createNewFileFlow() {
  if (!state.project) { toast('Сначала выберите проект', 'error'); return; }
  const preview = byId('filesPreview');
  if (!preview) return;
  preview.hidden = false;
  preview.innerHTML = '';
  const pathInput = el('input', { class: 'text-input', placeholder: 'путь/к/файлу.js', 'auto-complete': 'off' });
  const area = el('textarea', { class: 'message-input', rows: '10', spellcheck: 'false' });
  const createBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: '💾 Создать файл' });
  const cancelBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: 'Отмена' });
  cancelBtn.addEventListener('click', () => { preview.hidden = true; preview.innerHTML = ''; });
  createBtn.addEventListener('click', async () => {
    const path = pathInput.value.trim().replace(/^\/+/, '');
    if (!path) { toast('Укажите путь файла'); return; }
    if (state.paths.includes(path)) { toast('Файл уже существует: ' + path, 'error'); return; }
    try {
      await commitEntries([{ path, content: area.value }], makeCommitTitle('Новый файл ' + path));
      toast('Файл создан: ' + path, 'success');
      await refreshFilesScreen();
    } catch (err) {
      toast('Ошибка создания файла: ' + (err.message || err), 'error');
      reportError(err);
    }
  });
  preview.appendChild(el('div', { class: 'preview-card' }, [
    el('span', { class: 'preview-card__title', text: '➕ Новый файл в репозитории' }),
    pathInput,
    area,
    el('div', { class: 'preview-card__actions' }, [createBtn, cancelBtn])
  ]));
  pathInput.focus();
}

// ===================== МАССОВОЕ УДАЛЕНИЕ И СБРОС =====================

async function deleteSelectedFiles() {
  if (!state.project) { toast('Проект не выбран', 'error'); return; }
  const paths = Array.from(state.selected);
  if (paths.length === 0) { toast('Отметьте файлы чекбоксами'); return; }
  if (!window.confirm('Удалить ' + paths.length + ' файл(ов) одним коммитом?\n' + paths.slice(0, 8).join('\n') + (paths.length > 8 ? '\n…' : ''))) return;
  try {
    await deleteMultipleFiles(paths, 'ForgeCore: массовое удаление ' + paths.length + ' файл(ов)');
    toast('Удалено файлов: ' + paths.length, 'success');
    state.selected.clear();
    await refreshFilesScreen();
  } catch (err) {
    toast('Ошибка массового удаления: ' + (err.message || err), 'error');
    reportError(err);
  }
}

async function resetProjectFlow() {
  if (!state.project) { toast('Проект не выбран', 'error'); return; }
  const message = '⚠️ Сбросить проект до нуля?\n\nВесь код в репозитории будет атомарно удалён, а ветка сохранится чистыми файлами:\n- ARCHITECTURE.md\n- DEVLOG.md\n- .ai-rules.md\n\nДействие необратимо (снапшоты старых файлов не создаются).';
  if (!window.confirm(message)) return;
  try {
    const initial = buildInitialFiles(state.project.repo || 'ForgeCore');
    await resetProjectToClean(initial, 'ForgeCore: сброс проекта до чистого состояния');
    toast('Проект сброшен до нуля — чистая память создана', 'success');
    state.selected.clear();
    await refreshFilesScreen();
  } catch (err) {
    toast('Ошибка сброса проекта: ' + (err.message || err), 'error');
    reportError(err);
  }
}

// ===================== ШТОРКА «ПАМЯТЬ ПРОЕКТА 🧠» =====================

function ensureMemoryDrawer() {
  if (byId('memoryDrawer')) return;
  const overlay = el('div', { id: 'memoryDrawerOverlay', class: 'drawer-overlay', hidden: '' });
  const closeBtn = el('button', { id: 'btnMemoryDrawerClose', class: 'icon-btn', type: 'button', 'aria-label': 'Закрыть память', text: '×' });
  const tabs = el('div', { class: 'drawer__body' });
  for (const path of MEMORY_PATHS) {
    const tab = el('button', { class: 'drawer__item', type: 'button', 'data-mem-path': path, text: (path === 'ARCHITECTURE.md' ? '📐 ' : path === 'DEVLOG.md' ? '📘 ' : '📜 ') + path });
    tab.addEventListener('click', () => openMemoryDrawer(path));
    tabs.appendChild(tab);
  }
  const editor = el('textarea', { id: 'memoryEditor', class: 'message-input', rows: '12', spellcheck: 'false' });
  const meta = el('div', { id: 'memoryEditorMeta', class: 'console-note', text: '' });
  const saveBtn = el('button', { id: 'btnSaveMemory', class: 'btn btn--primary btn--compact', type: 'button', text: '💾 Сохранить в GitHub' });
  const copyBtn = el('button', { id: 'btnCopyMemory', class: 'btn btn--ghost btn--compact', type: 'button', text: '📋 Копировать' });
  const drawer = el('aside', { id: 'memoryDrawer', class: 'drawer', 'aria-hidden': 'true', 'aria-label': 'Память проекта' }, [
    el('header', { class: 'drawer__header' }, [
      el('span', { class: 'drawer__title', text: '🧠 Память проекта' }),
      closeBtn
    ]),
    tabs,
    el('div', { class: 'drawer__body' }, [meta, editor, el('div', { class: 'preview-card__actions' }, [saveBtn, copyBtn])]),
    el('footer', { class: 'drawer__footer' }, [
      el('span', { class: 'drawer__version', text: 'Просмотр и правка памяти одним касанием' })
    ])
  ]);
  document.body.appendChild(overlay);
  document.body.appendChild(drawer);
  overlay.addEventListener('click', closeMemoryDrawer);
  closeBtn.addEventListener('click', closeMemoryDrawer);
  saveBtn.addEventListener('click', saveCurrentMemory);
  copyBtn.addEventListener('click', async () => {
    const ok = await copyToClipboard(editor.value || '');
    toast(ok ? 'Скопировано' : 'Не удалось скопировать', ok ? 'success' : 'error');
  });
}

export async function openMemoryDrawer(path) {
  ensureMemoryDrawer();
  await ensureContext();
  const drawer = byId('memoryDrawer');
  const overlay = byId('memoryDrawerOverlay');
  const editor = byId('memoryEditor');
  const meta = byId('memoryEditorMeta');
  if (!drawer || !editor) return;
  state.memoryPath = MEMORY_PATHS.includes(path) ? path : 'ARCHITECTURE.md';
  overlay.hidden = false;
  drawer.classList.add('drawer--open');
  drawer.setAttribute('aria-hidden', 'false');
  for (const tab of drawer.querySelectorAll('[data-mem-path]')) {
    tab.style.fontWeight = tab.getAttribute('data-mem-path') === state.memoryPath ? '700' : '400';
  }
  if (!state.project) {
    meta.textContent = 'Проект не выбран — память недоступна.';
    editor.value = '';
    editor.disabled = true;
    return;
  }
  editor.disabled = false;
  meta.textContent = '⏳ Загружаю ' + state.memoryPath + '...';
  try {
    const file = await getFile(state.memoryPath);
    if (file) {
      editor.value = file.content || '';
      meta.textContent = state.memoryPath + ' • строк: ' + countCodeLines(editor.value) + ' • ' + state.project.owner + '/' + state.project.repo;
    } else {
      const initial = buildInitialFiles(state.project.repo || 'ForgeCore');
      editor.value = initial[state.memoryPath] || '';
      meta.textContent = state.memoryPath + ' ещё не создан. Ниже — чистый шаблон; нажмите «Сохранить в GitHub».';
    }
  } catch (err) {
    meta.textContent = 'Ошибка загрузки: ' + (err.message || err);
    editor.value = '';
  }
}

function closeMemoryDrawer() {
  const drawer = byId('memoryDrawer');
  const overlay = byId('memoryDrawerOverlay');
  if (drawer) {
    drawer.classList.remove('drawer--open');
    drawer.setAttribute('aria-hidden', 'true');
  }
  if (overlay) overlay.hidden = true;
}

async function saveCurrentMemory() {
  const editor = byId('memoryEditor');
  if (!editor || editor.disabled) return;
  if (!state.project) { toast('Проект не выбран', 'error'); return; }
  try {
    const old = await getFile(state.memoryPath);
    if (old && old.content != null) {
      await saveSnapshot(state.project.id, state.memoryPath, old.content);
    }
    await commitEntries([{ path: state.memoryPath, content: editor.value }], makeCommitTitle('Память: обновление ' + state.memoryPath));
    toast('Сохранено: ' + state.memoryPath, 'success');
  } catch (err) {
    toast('Ошибка сохранения памяти: ' + (err.message || err), 'error');
    reportError(err);
  }
}

// ===================== ИНИЦИАЛИЗАЦИЯ =====================

export function initModals() {
  if (state.bound) return true;
  state.bound = true;

  const refreshBtn = byId('btnRefreshFiles');
  if (refreshBtn) refreshBtn.addEventListener('click', refreshFilesScreen);
  const newFileBtn = byId('btnNewFile');
  if (newFileBtn) newFileBtn.addEventListener('click', createNewFileFlow);
  const search = byId('fileSearch');
  if (search) {
    search.addEventListener('input', () => {
      state.filter = search.value || '';
      renderFileList();
    });
  }

  const headerActions = document.querySelector('#screenFiles .screen-header__actions');
  if (headerActions && !byId('btnDeleteSelected')) {
    const deleteBtn = el('button', { id: 'btnDeleteSelected', class: 'btn btn--ghost btn--compact', type: 'button', text: '🗑 Удалить выбранные (0)' });
    deleteBtn.addEventListener('click', deleteSelectedFiles);
    const resetBtn = el('button', { id: 'btnResetProject', class: 'btn btn--ghost btn--compact', type: 'button', text: '💣 Сбросить проект до нуля' });
    resetBtn.addEventListener('click', resetProjectFlow);
    headerActions.appendChild(deleteBtn);
    headerActions.appendChild(resetBtn);
  }

  rebindButton('btnArchMemory', () => openMemoryDrawer('ARCHITECTURE.md'));
  rebindButton('btnDevlogMemory', () => openMemoryDrawer('DEVLOG.md'));

  const drawerBody = byId('drawerBody');
  if (drawerBody) {
    drawerBody.addEventListener('click', (event) => {
      const target = event.target.closest('[data-action]');
      if (!target) return;
      const action = target.getAttribute('data-action');
      try {
        if (action === 'files') {
          switchTab('files');
          refreshFilesScreen();
        } else if (action === 'memory-arch') {
          openMemoryDrawer('ARCHITECTURE.md');
        } else if (action === 'memory-devlog') {
          openMemoryDrawer('DEVLOG.md');
        }
      } catch (err) {
        reportError(err);
      }
    });
  }
  return true;
}
