/* ============================================================
   ForgeCore — app.js (FIX): главный связующий контроллер.
   Фаза 1 — обработчики интерфейса ДО обращения к IndexedDB и сети
   (каждый блок в независимом try/catch с выводом в красный баннер),
   плюс CSS-фикс раскладки: кнопки действий каждого раздела
   переносятся на отдельную строку и больше не обрезаются.
   Фаза 2 — инициализация модулей: БД, экономика, профиль ключа → AI,
   Пульт ИИ, чат, Доктор, менеджер файлов, Мастер старта,
   вкладки «Ключи» и «Проекты».
   ============================================================ */

import {
  initDB, listKeyProfiles, getKeyProfile, saveKeyProfile, deleteKeyProfile,
  getActiveKeyProfile, setActiveKeyProfile, listProjects, getActiveProject,
  setActiveProject, saveProject
} from './db.js';
import { configureGithub } from './github.js';
import { setAiProfile, getAiSettings } from './ai.js';
import { initEconomy, saveTariff, TARIFF_ORDER } from './economy.js';
import { initConsoleUI, openConsole } from './settings-ui.js';
import { initChatUI, refreshChatContext, switchTab } from './chat-ui.js';
import { initDoctorUI, refreshDoctorContext } from './doctor.js';
import { initModals, refreshFilesScreen, openMemoryDrawer } from './modals.js';
import { initOnboarding, openOnboarding } from './onboarding.js';

const app = {
  project: null,
  keysBound: false,
  projectsBound: false
};

// ===================== БАЗОВЫЕ УТИЛИТЫ =====================

function byId(id) {
  return document.getElementById(id);
}

function showError(message) {
  if (window.forgeShowError) window.forgeShowError(String((message && message.message) || message));
}

function toast(message, type) {
  const container = byId('toastContainer');
  if (!container) return;
  const node = document.createElement('div');
  node.className = 'toast' + (type ? ' toast--' + type : '');
  node.textContent = String(message);
  container.appendChild(node);
  container.hidden = false;
  requestAnimationFrame(function () { node.classList.add('toast--visible'); });
  setTimeout(function () {
    node.classList.remove('toast--visible');
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 320);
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

function safe(fn, label) {
  try {
    fn();
  } catch (err) {
    showError('[' + label + '] ' + ((err && err.message) || err));
  }
}

async function safeAsync(fn, label) {
  try {
    return await fn();
  } catch (err) {
    showError('[' + label + '] ' + ((err && err.message) || err));
    return undefined;
  }
}

// ===================== CSS-ФИКС РАСКЛАДКИ РАЗДЕЛОВ =====================

function injectLayoutFix() {
  if (byId('forgeLayoutFix')) return;
  const style = document.createElement('style');
  style.id = 'forgeLayoutFix';
  style.textContent = [
    '/* ForgeCore: кнопки действий разделов переносятся на отдельную строку, */',
    '/* чтобы соседние кнопки не выталкивались за кадр (mobile fix). */',
    '.screen-header { flex-wrap: wrap; row-gap: 6px; }',
    '.screen-header__actions { flex: 1 1 100%; flex-wrap: wrap; justify-content: flex-start; }',
    '.chat-controls__row { flex-wrap: wrap; }',
    '.chat-controls__row .branch-select { flex: 1 1 140px; min-width: 0; }',
    '.input-actions { flex-wrap: wrap; }',
    '.app-header__actions { flex-wrap: nowrap; overflow-x: auto; max-width: 62vw; }'
  ].join('\n');
  document.head.appendChild(style);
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
    if (!btn || btn.getAttribute('data-forge-bound')) continue;
    btn.setAttribute('data-forge-bound', '1');
    btn.addEventListener('click', function () {
      safe(function () {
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
  if (openBtn && !openBtn.getAttribute('data-forge-bound')) {
    openBtn.setAttribute('data-forge-bound', '1');
    openBtn.addEventListener('click', function () { safe(openDrawer, 'Меню ☰'); });
  }
  if (closeBtn && !closeBtn.getAttribute('data-forge-bound')) {
    closeBtn.setAttribute('data-forge-bound', '1');
    closeBtn.addEventListener('click', function () { safe(closeDrawer, 'Закрытие меню'); });
  }
  if (overlay && !overlay.getAttribute('data-forge-bound')) {
    overlay.setAttribute('data-forge-bound', '1');
    overlay.addEventListener('click', function () { safe(closeDrawer, 'Закрытие меню'); });
  }
  if (body && !body.getAttribute('data-forge-bound')) {
    body.setAttribute('data-forge-bound', '1');
    body.addEventListener('click', function (event) {
      const target = event.target.closest('[data-action]');
      if (!target) return;
      const action = target.getAttribute('data-action');
      safe(function () {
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
          safeAsync(function () { return openMemoryDrawer('ARCHITECTURE.md'); }, 'Память ARCHITECTURE.md');
        } else if (action === 'memory-devlog') {
          safeAsync(function () { return openMemoryDrawer('DEVLOG.md'); }, 'Память DEVLOG.md');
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
  if (archBtn && !archBtn.getAttribute('data-forge-bound')) {
    archBtn.setAttribute('data-forge-bound', '1');
    archBtn.addEventListener('click', function () {
      safeAsync(function () { return openMemoryDrawer('ARCHITECTURE.md'); }, 'Память ARCHITECTURE.md');
    });
  }
  if (devlogBtn && !devlogBtn.getAttribute('data-forge-bound')) {
    devlogBtn.setAttribute('data-forge-bound', '1');
    devlogBtn.addEventListener('click', function () {
      safeAsync(function () { return openMemoryDrawer('DEVLOG.md'); }, 'Память DEVLOG.md');
    });
  }
  if (consoleBtn && !consoleBtn.getAttribute('data-forge-bound')) {
    consoleBtn.setAttribute('data-forge-bound', '1');
    consoleBtn.addEventListener('click', function () {
      safe(function () { openConsole(); }, 'Пульт ИИ 🎛');
      safeAsync(initConsoleUI, 'Пульт ИИ');
    });
  }
  if (pagesBtn && !pagesBtn.getAttribute('data-forge-bound')) {
    pagesBtn.setAttribute('data-forge-bound', '1');
    pagesBtn.addEventListener('click', function () {
      safeAsync(openProjectPages, 'GitHub Pages 🌐');
    });
  }
}

function bindStartWizard() {
  const btn = byId('btnStartWizard');
  if (btn && !btn.getAttribute('data-forge-bound')) {
    btn.setAttribute('data-forge-bound', '1');
    btn.addEventListener('click', function () {
      safe(openOnboarding, 'Мастер старта 🚀');
    });
  }
  window.addEventListener('forgecore:project-ready', function () {
    safeAsync(async function () {
      await refreshProjectState();
      await refreshChatContext();
      await refreshDoctorContext();
      await refreshFilesScreen();
      renderKeysScreen();
      renderProjectsScreen();
    }, 'Обновление после Мастера старта');
  });
}

function bindLegacyWizard() {
  const modal = byId('wizardModal');
  const closeBtn = byId('btnWizardClose');
  if (closeBtn && modal && !closeBtn.getAttribute('data-forge-bound')) {
    closeBtn.setAttribute('data-forge-bound', '1');
    closeBtn.addEventListener('click', function () { safe(function () { modal.hidden = true; }, 'Старый мастер'); });
  }
  if (modal && !modal.getAttribute('data-forge-bound')) {
    modal.setAttribute('data-forge-bound', '1');
    modal.addEventListener('click', function (event) {
      if (event.target === modal) safe(function () { modal.hidden = true; }, 'Старый мастер');
    });
  }
  const consoleModal = byId('consoleModal');
  if (consoleModal && !consoleModal.getAttribute('data-forge-bound')) {
    consoleModal.setAttribute('data-forge-bound', '1');
    consoleModal.addEventListener('click', function (event) {
      if (event.target === consoleModal) safe(function () { consoleModal.hidden = true; }, 'Пульт ИИ (фон)');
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
      if (profile.tariffs[name]) {
        try {
          saveTariff(name, profile.tariffs[name]);
        } catch (err) {
          /* тариф опционален */
        }
      }
    }
  }
}

async function refreshProjectState() {
  app.project = await getActiveProject();
  const headerName = byId('headerProjectName');
  if (headerName) headerName.textContent = app.project ? (app.project.repo || 'ForgeCore') : 'ForgeCore';
  if (app.project) {
    let key = null;
    if (app.project.keyId) {
      try {
        key = await getKeyProfile(app.project.keyId);
      } catch (err) {
        key = null;
      }
    }
    if (!key) {
      try {
        key = await getActiveKeyProfile();
      } catch (err) {
        key = null;
      }
    }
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
  btn.addEventListener('click', function () {
    safe(function () { openConsole(); }, 'Пульт из вкладки «Ключи»');
    safeAsync(initConsoleUI, 'Пульт ИИ');
  });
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
    ['theorist', 'Теоретик'],
    ['technician', 'Техник'],
    ['direct', 'Прямой режим'],
    ['router', 'Маршрутизатор'],
    ['doctor', 'Доктор']
  ];
  card.appendChild(el('span', { class: 'preview-card__title', text: '🎛 Текущие модели ролей' }));
  for (const pair of roles) {
    const model = (settings.models && settings.models[pair[0]]) || settings.fallbackModel || '—';
    card.appendChild(el('span', { class: 'preview-card__meta', text: pair[1] + ': ' + model }));
  }
  const openBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: 'Открыть Пульт ИИ' });
  openBtn.addEventListener('click', function () {
    safe(function () { openConsole(); }, 'Пульт ИИ');
  });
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
    row.appendChild(el('div', { class: 'key-row__info' }, [
      el('span', { class: 'key-row__name', text: key.name || 'Шлюз' }),
      el('span', { class: 'key-row__meta', text: (key.provider || 'custom') + ' • ' + (key.baseUrl || 'без URL') }),
      el('span', { class: 'key-row__meta', text: key.isActive ? '● активный профиль' : '○ неактивен' + (key.githubToken ? ' • есть GitHub-токен' : '') })
    ]));
    const actions = el('div', { class: 'preview-card__actions' });
    if (!key.isActive) {
      const activateBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: 'Активировать' });
      activateBtn.addEventListener('click', function (event) {
        event.stopPropagation();
        safeAsync(async function () {
          await setActiveKeyProfile(key.id);
          await applyProfileToAi(key);
          await renderKeysScreen();
          toast('Профиль ключа активирован', 'success');
        }, 'Активация ключа');
      });
      actions.appendChild(activateBtn);
    }
    const deleteBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '🗑' });
    deleteBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      if (!window.confirm('Удалить профиль ключа «' + (key.name || 'Шлюз') + '»?')) return;
      safeAsync(async function () {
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
  if (form && !form.getAttribute('data-forge-bound')) {
    form.setAttribute('data-forge-bound', '1');
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      safeAsync(async function () {
        const provider = (byId('keyProvider') || {}).value || 'custom';
        const name = String((byId('keyName') || {}).value || '').trim() || 'Новый шлюз';
        const value = String((byId('keyValue') || {}).value || '').trim();
        if (!value) {
          toast('Введите секретный ключ', 'error');
          return;
        }
        const saved = await saveKeyProfile({ name: name, provider: provider, apiKey: value, isActive: false });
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
  await refreshChatContext();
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
    openBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      safeAsync(function () { return selectProject(project.id); }, 'Выбор проекта');
    });
    card.appendChild(openBtn);
    card.addEventListener('click', function () {
      safeAsync(function () { return selectProject(project.id); }, 'Выбор проекта');
    });
    box.appendChild(card);
  }
}

function bindProjectsScreen() {
  if (app.projectsBound) return;
  app.projectsBound = true;
  const newBtn = byId('btnNewProject');
  const form = byId('projectForm');
  if (newBtn && form && !newBtn.getAttribute('data-forge-bound')) {
    newBtn.setAttribute('data-forge-bound', '1');
    newBtn.addEventListener('click', function () {
      safe(function () { form.hidden = !form.hidden; }, 'Форма проекта');
    });
  }
  if (form && !form.getAttribute('data-forge-bound')) {
    form.setAttribute('data-forge-bound', '1');
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      safeAsync(async function () {
        const repoRaw = String((byId('projectRepo') || {}).value || '').trim();
        const branch = String((byId('projectBranch') || {}).value || '').trim() || 'main';
        if (!repoRaw) {
          toast('Укажите репозиторий в формате owner/repo', 'error');
          return;
        }
        const parts = repoRaw.split('/').map(function (s) { return s.trim(); }).filter(Boolean);
        const owner = parts.length >= 2 ? parts[0] : '';
        const repo = parts.length >= 2 ? parts[1] : parts[0];
        const key = await getActiveKeyProfile();
        const project = await saveProject({
          owner: owner,
          repo: repo,
          branch: branch,
          keyId: key ? key.id : null,
          isActive: true
        });
        await setActiveProject(project.id);
        configureGithub({
          owner: owner,
          repo: repo,
          branch: branch,
          token: key && key.githubToken ? key.githubToken : ''
        });
        await refreshProjectState();
        await refreshChatContext();
        await refreshDoctorContext();
        await refreshFilesScreen();
        await renderProjectsScreen();
        form.hidden = true;
        const nameInput = byId('projectName');
        const repoInput = byId('projectRepo');
        if (nameInput) nameInput.value = '';
        if (repoInput) repoInput.value = '';
        toast('Проект «' + repo + '» создан, ключ привязан (keyId)', 'success');
      }, 'Создание проекта');
    });
  }
}

// ===================== ИНИЦИАЛИЗАЦИЯ ПРИЛОЖЕНИЯ =====================

export async function initApp() {
  // ФАЗА 1: только DOM — до любых обращений к IndexedDB и сети
  safe(injectLayoutFix, 'CSS-фикс раскладки разделов');
  safe(bindNavigationTabs, 'Нижние вкладки (5 шт.)');
  safe(bindDrawer, 'Боковое меню ☰');
  safe(bindHeaderButtons, 'Шапка: память, 🎛, 🌐');
  safe(bindStartWizard, 'Мастер старта 🚀');
  safe(bindLegacyWizard, 'Старый мастер и фон Пульта');

  // ФАЗА 2: IndexedDB, сеть и связка модулей
  await safeAsync(function () { return initDB(); }, 'IndexedDB');
  safe(function () { initEconomy(); }, 'Модуль экономики');
  await safeAsync(async function () {
    const profile = await getActiveKeyProfile();
    await applyProfileToAi(profile);
    return profile;
  }, 'Профиль ключа → AI и тарифы');
  await safeAsync(function () { return initConsoleUI(); }, 'Пульт тонких настроек ИИ');
  await safeAsync(function () { return initChatUI(); }, 'Чат: комнаты, ветки и отправка');
  await safeAsync(function () { return initDoctorUI(); }, 'Вкладка «Доктор»');
  safe(function () { initModals(); }, 'Менеджер файлов и память');
  safe(function () { initOnboarding(); }, 'Мастер старта (5 шагов)');
  safe(bindKeysScreen, 'Вкладка «Ключи»');
  safe(bindProjectsScreen, 'Вкладка «Проекты»');
  await safeAsync(refreshProjectState, 'Состояние активного проекта');
  await safeAsync(renderKeysScreen, 'Список ключей');
  await safeAsync(renderProjectsScreen, 'Список проектов');
  return true;
}

// Точка входа: запускаем приложение, любой критический сбой — в красный баннер
initApp().catch(function (err) {
  showError('Критический сбой запуска ForgeCore: ' + ((err && err.message) || err));
});
