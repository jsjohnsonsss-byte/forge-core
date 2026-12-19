/* ============================================================
   ForgeCore — app.js (ШАГ 8, финал): главный связующий
   контроллер. Фаза 1 — обработчики интерфейса ДО обращения
   к IndexedDB и сети (каждый блок в независимом try/catch с
   выводом в красный баннер). Фаза 2 — инициализация модулей:
   БД, экономика, профиль ключа → AI, Пульт ИИ, чат, Доктор,
   менеджер файлов, Мастер старта, вкладки «Ключи» и «Проекты».
   ============================================================ */

import { initDB, listKeyProfiles, getKeyProfile, saveKeyProfile, deleteKeyProfile, getActiveKeyProfile, setActiveKeyProfile, listProjects, getActiveProject, setActiveProject, saveProject } from './db.js';
import { configureGithub } from './github.js';
import { setAiProfile, getAiSettings } from './ai.js';
import { initEconomy, saveTariff, TARIFF_ORDER } from './economy.js';
import { initConsoleUI, openConsole } from './settings-ui.js';
import { initChatUI, refreshChatProject, switchTab } from './chat-ui.js';
import { initDoctorUI, refreshDoctorContext } from './doctor.js';
import { initModals, refreshFilesScreen, openMemoryDrawer } from './modals.js';
import { initOnboarding, openOnboarding } from './onboarding.js';

const app = {
  project: null,
  keysBound: false,
  projectsBound: false,
  consoleBackdropsBound: false
};

// ===================== БАЗОВЫЕ УТИЛИТЫ =====================

function byId(id) { return document.getElementById(id); }

function showError(message) {
  if (window.forgeShowError) window.forgeShowError(String(message));
}

function toast(message, type) {
  const container = byId('toastContainer');
  if (!container) return;
  const node = document.createElement('div');
  node.className = 'toast' + (type ? ' toast--' + type : '');
  node.textContent = String(message);
  container.appendChild(node);
  container.hidden = false;
  requestAnimationFrame(() => node.classList.add('toast--visible'));
  setTimeout(() => {
    node.classList.remove('toast--visible');
    setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 320);
  }, 2600);
}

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

/** Синхронный защитник: любая ошибка блока уходит в красный баннер, не роняя приложение. */
function safe(fn, label) {
  try {
    fn();
  } catch (err) {
    showError('[' + label + '] ' + ((err && err.message) || err));
  }
}

/** Асинхронный защитник для фазы 2 (IndexedDB и сеть). */
async function safeAsync(fn, label) {
  try {
    return await fn();
  } catch (err) {
    showError('[' + label + '] ' + ((err && err.message) || err));
    return undefined;
  }
}

// ===================== ФАЗА 1: ОБРАБОТЧИКИ ДО IndexedDB И СЕТИ =====================

function handleTabSideEffects(name) {
  if (name === 'files') {
    safeAsync(refreshFilesScreen, 'Sync файлов');
  } else if (name === 'doctor') {
    safeAsync(refreshDoctorContext, 'Контекст Доктора');
  } else if (name === 'keys') {
    safeAsync(renderKeysScreen, 'Список ключей');
  } else if (name === 'projects') {
    safeAsync(renderProjectsScreen, 'Список проектов');
  }
}

function bindNavigationTabs() {
  const tabs = [
    ['tabChat', 'chat'],
    ['tabDoctor', 'doctor'],
    ['tabFiles', 'files'],
    ['tabKeys', 'keys'],
    ['tabProjects', 'projects']
  ];
  for (const pair of tabs) {
    const btn = byId(pair[0]);
    if (!btn) continue;
    btn.addEventListener('click', () => {
      safe(() => {
        switchTab(pair[1]);
        handleTabSideEffects(pair[1]);
      }, 'Вкладка «' + pair[1] + '»');
    });
  }
}

function openDrawer() {
  const drawer = byId('drawer');
  const overlay = byId('drawerOverlay');
  if (overlay) overlay.hidden = false;
  if (drawer) {
    drawer.classList.add('drawer--open');
    drawer.setAttribute('aria-hidden', 'false');
  }
}

function closeDrawer() {
  const drawer = byId('drawer');
  const overlay = byId('drawerOverlay');
  if (drawer) {
    drawer.classList.remove('drawer--open');
    drawer.setAttribute('aria-hidden', 'true');
  }
  if (overlay) overlay.hidden = true;
}

async function openProjectPages() {
  let project = app.project || await getActiveProject();
  if (!project) {
    toast('Проект не выбран — выберите проект во вкладке «Проекты»', 'error');
    return;
  }
  const url = 'https://' + project.owner + '.github.io/' + project.repo + '/';
  window.open(url, '_blank');
}

function bindDrawer() {
  const openBtn = byId('btnMenu');
  const closeBtn = byId('btnDrawerClose');
  const overlay = byId('drawerOverlay');
  const body = byId('drawerBody');
  if (openBtn) openBtn.addEventListener('click', () => safe(openDrawer, 'Меню ☰'));
  if (closeBtn) closeBtn.addEventListener('click', () => safe(closeDrawer, 'Закрытие меню'));
  if (overlay) overlay.addEventListener('click', () => safe(closeDrawer, 'Закрытие меню'));
  if (body) {
    body.addEventListener('click', (event) => {
      const target = event.target.closest('[data-action]');
      if (!target) return;
      const action = target.getAttribute('data-action');
      safe(() => {
        closeDrawer();
        if (action === 'projects') {
          switchTab('projects');
          safeAsync(renderProjectsScreen, 'Список проектов');
        } else if (action === 'files') {
          switchTab('files');
          safeAsync(refreshFilesScreen, 'Sync файлов');
        } else if (action === 'keys') {
          switchTab('keys');
          safeAsync(renderKeysScreen, 'Список ключей');
        } else if (action === 'doctor') {
          switchTab('doctor');
          safeAsync(refreshDoctorContext, 'Контекст Доктора');
        } else if (action === 'memory-arch') {
          safeAsync(() => openMemoryDrawer('ARCHITECTURE.md'), 'Память ARCHITECTURE.md');
        } else if (action === 'memory-devlog') {
          safeAsync(() => openMemoryDrawer('DEVLOG.md'), 'Память DEVLOG.md');
        } else if (action === 'console') {
          openConsole();
        } else if (action === 'github') {
          safeAsync(openProjectPages, 'GitHub Pages');
        } else if (action === 'about') {
          toast('ForgeCore v1.0.0 — автономная студия разработки у вас в кармане');
        }
      }, 'Пункт меню «' + action + '»');
    });
  }
}

function bindHeaderButtons() {
  const archBtn = byId('btnArchMemory');
  const devlogBtn = byId('btnDevlogMemory');
  const consoleBtn = byId('btnConsole');
  const pagesBtn = byId('btnGithubPages');
  if (archBtn) archBtn.addEventListener('click', () => safe(() => openMemoryDrawer('ARCHITECTURE.md'), 'Память ARCHITECTURE.md'));
  if (devlogBtn) devlogBtn.addEventListener('click', () => safe(() => openMemoryDrawer('DEVLOG.md'), 'Память DEVLOG.md'));
  if (consoleBtn) {
    consoleBtn.addEventListener('click', () => safe(() => {
      openConsole();
      safeAsync(initConsoleUI, 'Пульт ИИ');
    }, 'Пульт ИИ 🎛'));
  }
  if (pagesBtn) pagesBtn.addEventListener('click', () => safe(() => safeAsync(openProjectPages, 'GitHub Pages'), 'Ссылка 🌐'));
}

function bindStartWizard() {
  const btn = byId('btnStartWizard');
  if (btn) {
    btn.addEventListener('click', () => safe(() => openOnboarding(), 'Мастер старта'));
  }
  // Реакция на завершение мастера (событие из onboarding.js)
  window.addEventListener('forgecore:project-ready', () => {
    safeAsync(async () => {
      await refreshProjectState();
      await refreshChatProject();
      await refreshDoctorContext();
      await refreshFilesScreen();
      renderProjectsScreen();
      renderKeysScreen();
    }, 'Обновление после Мастера старта');
  });
}

function bindLegacyWizard() {
  const modal = byId('wizardModal');
  const closeBtn = byId('btnWizardClose');
  if (closeBtn && modal) closeBtn.addEventListener('click', () => safe(() => { modal.hidden = true; }, 'Старый мастер'));
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) safe(() => { modal.hidden = true; }, 'Старый мастер');
    });
  }
}

function bindConsoleBackdrop() {
  const consoleModal = byId('consoleModal');
  if (consoleModal) {
    consoleModal.addEventListener('click', (event) => {
      if (event.target === consoleModal) safe(() => { consoleModal.hidden = true; }, 'Пульт ИИ');
    });
  }
}

// ===================== ФАЗА 2: ПРОФИЛЬ КЛЮЧА → AI И ТАРИФЫ =====================

async function applyProfileToAi(profile) {
  if (!profile) return;
  const models = profile.models || {};
  const consoleSaved = profile.console || {};
  setAiProfile({
    baseUrl: profile.baseUrl || undefined,
    apiKey: profile.apiKey || '',
    fallbackModel: models.technician || 'deepseek-v4.1-flash-1017',
    models: {
      theorist: models.theorist || '',
      technician: models.technician || '',
      direct: models.direct || '',
      router: models.router || '',
      doctor: models.doctor || ''
    },
    params: {
      temperature: consoleSaved.temperature != null ? consoleSaved.temperature : 0.7,
      topP: consoleSaved.topP != null ? consoleSaved.topP : 1,
      maxTokens: consoleSaved.maxTokens != null ? consoleSaved.maxTokens : 2048,
      contextMessages: consoleSaved.context != null ? consoleSaved.context : 6
    },
    toggles: {
      includeReasoning: Boolean(consoleSaved.includeReasoning),
      directUseProjectContext: consoleSaved.directUseProjectContext !== false,
      doctorAutoPatch: true
    }
  });
  if (profile.tariffs) {
    for (const name of TARIFF_ORDER) {
      if (profile.tariffs[name]) saveTariff(name, profile.tariffs[name]);
    }
  }
}

async function applyActiveProfile() {
  const profile = await getActiveKeyProfile();
  await applyProfileToAi(profile);
  return profile;
}

async function refreshProjectState() {
  app.project = await getActiveProject();
  const headerName = byId('headerProjectName');
  if (headerName) headerName.textContent = app.project ? (app.project.repo || 'ForgeCore') : 'ForgeCore';
  if (app.project) {
    let key = null;
    if (app.project.keyId) {
      try { key = await getKeyProfile(app.project.keyId); } catch (err) { key = null; }
    }
    if (!key) key = await getActiveKeyProfile();
    configureGithub({
      owner: app.project.owner || '',
      repo: app.project.repo || '',
      branch: app.project.branch || 'main',
      token: key && key.githubToken ? key.githubToken : ''
    });
  }
  return app.project;
}

// ===================== ВКЛАДКА «КЛЮЧИ» =====================

function ensureKeysConsoleButton() {
  const header = document.querySelector('#screenKeys .screen-header');
  if (!header || byId('btnKeysConsole')) return;
  const btn = el('button', { id: 'btnKeysConsole', class: 'btn btn--ghost btn--compact', type: 'button', text: '🎛 Пульт тонких настроек ИИ' });
  btn.addEventListener('click', () => safe(() => {
    openConsole();
    safeAsync(initConsoleUI, 'Пульт ИИ');
  }, 'Пульт из вкладки «Ключи»'));
  header.appendChild(btn);
}

function renderConsoleQuickCard() {
  const box = byId('keysList');
  if (!box) return;
  let card = byId('consoleQuickCard');
  if (!card) {
    card = el('div', { id: 'consoleQuickCard', class: 'preview-card' });
    box.parentNode.insertBefore(card, box);
  }
  card.innerHTML = '';
  const settings = getAiSettings();
  const roles = [
    ['theorist', 'Теоретик'], ['technician', 'Техник'], ['direct', 'Прямой режим'], ['router', 'Маршрутизатор'], ['doctor', 'Доктор']
  ];
  card.appendChild(el('span', { class: 'preview-card__title', text: '🎛 Текущие модели ролей' }));
  for (const pair of roles) {
    const model = (settings.models && settings.models[pair[0]]) || settings.fallbackModel || '—';
    card.appendChild(el('span', { class: 'preview-card__meta', text: pair[1] + ': ' + model }));
  }
  const openBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: 'Открыть Пульт ИИ' });
  openBtn.addEventListener('click', () => safe(() => openConsole(), 'Пульт ИИ'));
  card.appendChild(openBtn);
}

async function renderKeysScreen() {
  ensureKeysConsoleButton();
  const box = byId('keysList');
  if (!box) return;
  box.innerHTML = '';
  const list = await listKeyProfiles();
  if (list.length === 0) {
    box.appendChild(el('div', { class: 'empty-state', text: 'Ключей пока нет. Добавьте первый AI-шлюз формой выше или через Мастер старта.' }));
  }
  for (const key of list) {
    const row = el('div', { class: 'key-row' + (key.isActive ? ' project-card--active' : '') });
    row.appendChild(el('span', { class: 'file-row__icon', text: '🔑' }));
    const info = el('div', { class: 'key-row__info' }, [
      el('span', { class: 'key-row__name', text: key.name || 'Шлюз' }),
      el('span', { class: 'key-row__meta', text: (key.provider || 'custom') + ' • ' + (key.baseUrl || 'без URL') }),
      el('span', { class: 'key-row__meta', text: key.isActive ? '● активный профиль' : '○ неактивен' + (key.githubToken ? ' • есть GitHub-токен' : '') })
    ]);
    row.appendChild(info);
    const actions = el('div', { class: 'preview-card__actions' });
    if (!key.isActive) {
      const activateBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: 'Активировать' });
      activateBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        safeAsync(async () => {
          await setActiveKeyProfile(key.id);
          await applyActiveProfile();
          await renderKeysScreen();
          toast('Профиль ключа активирован', 'success');
        }, 'Активация ключа');
      });
      actions.appendChild(activateBtn);
    }
    const deleteBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '🗑' });
    deleteBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!window.confirm('Удалить профиль ключа «' + (key.name || 'Шлюз') + '»?')) return;
      safeAsync(async () => {
        await deleteKeyProfile(key.id);
        await renderKeysScreen();
        toast('Профиль ключа удалён');
      }, 'Удаление ключа');
    });
    actions.appendChild(deleteBtn);
    row.appendChild(actions);
    box.appendChild(row);
  }
  renderConsoleQuickCard();
}

function bindKeysScreen() {
  if (app.keysBound) return;
  app.keysBound = true;
  const form = byId('keyForm');
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      safeAsync(async () => {
        const provider = (byId('keyProvider') || {}).value || 'custom';
        const name = String((byId('keyName') || {}).value || '').trim() || 'Новый шлюз';
        const value = String((byId('keyValue') || {}).value || '').trim();
        if (!value) {
          toast('Введите секретный ключ', 'error');
          return;
        }
        const saved = await saveKeyProfile({ name, provider, apiKey: value, isActive: false });
        await setActiveKeyProfile(saved.id);
        await applyProfileToAi(saved);
        const keyValue = byId('keyValue');
        const keyName = byId('keyName');
        if (keyValue) keyValue.value = '';
        if (keyName) keyName.value = '';
        await renderKeysScreen();
        toast('Ключ сохранён и активирован: ' + name, 'success');
      }, 'Сохранение ключа');
    });
  }
}

// ===================== ВКЛАДКА «ПРОЕКТЫ» =====================

async function selectProject(projectId) {
  await setActiveProject(projectId);
  await refreshProjectState();
  await refreshChatProject();
  await refreshDoctorContext();
  await refreshFilesScreen();
  await renderProjectsScreen();
  toast('Проект выбран: ' + (app.project ? app.project.repo : ''), 'success');
}

async function renderProjectsScreen() {
  const box = byId('projectsList');
  if (!box) return;
  box.innerHTML = '';
  const list = await listProjects();
  if (list.length === 0) {
    box.appendChild(el('div', { class: 'empty-state', text: 'Проектов пока нет. Создайте первый через «+ Проект», «⚡ За 2 клика» или Мастер старта.' }));
  }
  for (const project of list) {
    const card = el('div', { class: 'project-card' + (project.isActive ? ' project-card--active' : '') });
    card.appendChild(el('span', { class: 'file-row__icon', text: '🗂' }));
    card.appendChild(el('div', { class: 'project-card__info' }, [
      el('span', { class: 'project-card__name', text: project.repo || project.id }),
      el('span', { class: 'project-card__meta', text: (project.owner || '?') + '/' + (project.repo || '?') + ' @ ' + (project.branch || 'main') }),
      el('span', { class: 'project-card__meta', text: project.keyId ? '🔑 ключ привязан (keyId)' : '⚠ ключ не привязан' }),
      el('span', { class: 'project-card__meta', text: project.isActive ? '● активный проект' : '○ неактивен' })
    ]));
    const openBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: 'Открыть' });
    openBtn.addEventListener('click', () => safeAsync(() => selectProject(project.id), 'Выбор проекта'));
    card.appendChild(openBtn);
    card.addEventListener('click', () => safeAsync(() => selectProject(project.id), 'Выбор проекта'));
    box.appendChild(card);
  }
}

function bindProjectsScreen() {
  if (app.projectsBound) return;
  app.projectsBound = true;
  const newBtn = byId('btnNewProject');
  const form = byId('projectForm');
  if (newBtn && form) {
    newBtn.addEventListener('click', () => safe(() => { form.hidden = !form.hidden; }, 'Форма проекта'));
  }
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      safeAsync(async () => {
        const repoRaw = String((byId('projectRepo') || {}).value || '').trim();
        const branch = String((byId('projectBranch') || {}).value || '').trim() || 'main';
        const name = String((byId('projectName') || {}).value || '').trim();
        if (!repoRaw) {
          toast('Укажите репозиторий в формате owner/repo', 'error');
          return;
        }
        const parts = repoRaw.split('/').map((s) => s.trim()).filter(Boolean);
        const owner = parts.length >= 2 ? parts[0] : '';
        const repo = parts.length >= 2 ? parts[1] : parts[0];
        const key = await getActiveKeyProfile();
        const project = await saveProject({
          owner, repo, branch,
          keyId: key ? key.id : null,
          isActive: true
        });
        await setActiveProject(project.id);
        configureGithub({
          owner, repo, branch,
          token: key && key.githubToken ? key.githubToken : ''
        });
        await refreshProjectState();
        await refreshChatProject();
        await refreshDoctorContext();
        await refreshFilesScreen();
        await renderProjectsScreen();
        form.hidden = true;
        for (const id of ['projectName', 'projectRepo', 'projectBranch']) {
          const input = byId(id);
          if (input && id !== 'projectBranch') input.value = '';
        }
        toast('Проект «' + (repo || name) + '» создан, ключ привязан (keyId)', 'success');
      }, 'Создание проекта');
    });
  }
}

// ===================== ИНИЦИАЛИЗАЦИЯ ПРИЛОЖЕНИЯ =====================

export async function initApp() {
  // ФАЗА 1: только DOM — до любых обращений к IndexedDB и сети
  safe(bindNavigationTabs, 'Нижние вкладки (5 шт.)');
  safe(bindDrawer, 'Боковое меню ☰');
  safe(bindHeaderButtons, 'Шапка: память, 🎛, 🌐');
  safe(bindStartWizard, 'Мастер старта 🚀');
  safe(bindLegacyWizard, 'Старый мастер (шаблон)');
  safe(bindConsoleBackdrop, 'Пульт ИИ (фон)');

  // ФАЗА 2: IndexedDB, сеть и связка модулей
  await safeAsync(() => initDB(), 'IndexedDB');
  safe(() => initEconomy(), 'Модуль экономики');
  await safeAsync(applyActiveProfile, 'Профиль ключа → AI и тарифы');
  await safeAsync(() => initConsoleUI(), 'Пульт тонких настроек ИИ');
  await safeAsync(() => initChatUI(), 'Чат: комнаты и лента');
  await safeAsync(() => initDoctorUI(), 'Вкладка «Доктор»');
  safe(() => initModals(), 'Менеджер файлов и память');
  safe(() => initOnboarding(), 'Мастер старта (5 шагов)');
  safe(bindKeysScreen, 'Вкладка «Ключи»');
  safe(bindProjectsScreen, 'Вкладка «Проекты»');
  await safeAsync(refreshProjectState, 'Состояние активного проекта');
  await safeAsync(renderKeysScreen, 'Список ключей');
  await safeAsync(renderProjectsScreen, 'Список проектов');
  return true;
}

// Точка входа: запускаем приложение, любой критический сбой — в красный баннер
initApp().catch((err) => {
  showError('Критический сбой запуска ForgeCore: ' + ((err && err.message) || err));
});
