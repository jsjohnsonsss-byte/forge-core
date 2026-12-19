/* ============================================================
   ForgeCore — chat-ui.js (FIX 3): умный интерфейс основных чатов.
   Пузырь ответа никогда не пустой; карточка файлов с кнопкой
   «🚀 Запушить в GitHub (N файлов)» внутри пузыря Техника; мгновенный
   «Стоп» через счётчик поколений requestGen; отправка только по кнопке
   (или Ctrl+Enter), Enter — перенос строки; visualViewport для экранной
   клавиатуры Android.
   FIX 3: под каждым ответом ассистента — кнопка «🔄 Повторить»:
   удаляет ответ из ветки в IndexedDB и заново запускает генерацию
   по предыдущему запросу с текущими настройками и выбранным тарифом.
   ============================================================ */

import { copyToClipboard } from './net.js';
import { getActiveProject, getActiveKeyProfile, saveSnapshot, rollbackToSnapshot as dbRollbackSnapshot } from './db.js';
import * as sessions from './sessions.js';
import { configureGithub, isConfigured, getFile, listAllPaths, commitEntries, getMemoryFiles, syncArchitectureTree } from './github.js';
import { chatCompletion, buildSystemPrompt, buildSlidingWindow, routeFilesForTask, summarizeSession, estimateTokens } from './ai.js';
import {
  parseFilesFromResponse, stripFencedCode, extractTechSpec, makeCommitTitle,
  evaluateDiff, resolveDiffGuard, excludeFiles, countCodeLines, getDiffGuardConfig
} from './parser.js';
import {
  getTariffForRole, preflightCost, recordFromUsage, getExpenses, getTotalExpenses,
  setActiveTariff, setRoleTariff, getActiveTariffName, TARIFF_LABELS,
  CURRENCIES, getCurrency
} from './economy.js';
import { getRoleParams, getConsoleState, openConsole } from './settings-ui.js';

const ROOM_TO_ROLE = { theoretic: 'theorist', technic: 'technician', direct: 'direct' };
const ROLE_LABELS = { theorist: 'Теоретик', technician: 'Техник', direct: 'Прямой режим', doctor: 'Доктор' };
const TARIFF_BUTTON_MAP = { economy: 'econom', expert: 'expert', profi: 'pro', master: 'master' };

const state = {
  activeRoom: 'theoretic',
  activeSessionId: { theorist: null, technician: null, direct: null },
  project: null,
  memory: { arch: '', devlog: '', ts: 0 },
  attached: { theorist: [], technician: [], direct: [] },
  commits: {},
  pendingDiff: {},
  busy: false,
  busyCommit: false,
  requestGen: 0,
  activeCtrl: null
};

// ===================== DOM-УТИЛИТЫ =====================

function byId(id) {
  return document.getElementById(id);
}

function showError(err) {
  if (window.forgeShowError) window.forgeShowError(String((err && err.message) || err));
}

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      const value = attrs[key];
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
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
  requestAnimationFrame(function () { node.classList.add('toast--visible'); });
  setTimeout(function () {
    node.classList.remove('toast--visible');
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 320);
  }, 2600);
}

function currentRole() {
  return ROOM_TO_ROLE[state.activeRoom] || 'direct';
}

function setSendLabel(text) {
  const label = byId('sendLabel');
  if (label) label.textContent = text;
}

// ===================== ЖИВОЙ СТАТУС С ТАЙМЕРОМ =====================

function startStatus(stages) {
  const bar = byId('execStatus');
  const textEl = byId('execStatusText');
  const timerEl = byId('execStatusTimer');
  const started = Date.now();
  let index = 0;
  if (bar) bar.hidden = false;
  if (textEl) textEl.textContent = stages[0] || 'Выполняю запрос...';
  if (timerEl) timerEl.textContent = '0с';
  const timer = setInterval(function () {
    if (timerEl) timerEl.textContent = Math.floor((Date.now() - started) / 1000) + 'с';
  }, 1000);
  const ctrl = {
    next: function (label) {
      index += 1;
      const text = label || stages[index] || stages[stages.length - 1] || 'Работаю...';
      if (textEl) textEl.textContent = text;
    },
    setText: function (text) { if (textEl) textEl.textContent = text; },
    stop: function () {
      clearInterval(timer);
      if (bar) bar.hidden = true;
    }
  };
  state.activeCtrl = ctrl;
  return ctrl;
}

// ===================== ТРЕКИНГ ЭКРАННОЙ КЛАВИАТУРЫ (visualViewport) =====================

function applyViewportState() {
  const vv = window.visualViewport;
  const fullHeight = window.innerHeight || document.documentElement.clientHeight;
  const visibleHeight = vv ? vv.height : fullHeight;
  const keyboardOpen = Boolean(vv) && visibleHeight < fullHeight - 150;
  document.documentElement.style.setProperty('--vv-height', visibleHeight + 'px');
  document.body.classList.toggle('keyboard-open', keyboardOpen);
  if (keyboardOpen) {
    const feed = byId('chatFeed');
    if (feed) feed.scrollTop = feed.scrollHeight;
    const doctorFeed = byId('doctorFeed');
    if (doctorFeed) doctorFeed.scrollTop = doctorFeed.scrollHeight;
  }
}

function setupViewportTracking() {
  if (document.getElementById('forgeViewportBound')) return;
  const marker = document.createElement('meta');
  marker.id = 'forgeViewportBound';
  marker.name = 'forge-viewport';
  document.head.appendChild(marker);
  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener('resize', applyViewportState);
    vv.addEventListener('scroll', applyViewportState);
  }
  window.addEventListener('resize', applyViewportState);
  window.addEventListener('orientationchange', applyViewportState);
  applyViewportState();
}

// ===================== КОНТЕКСТ: ПРОЕКТ И ПАМЯТЬ =====================

export async function refreshChatContext() {
  try {
    state.project = await getActiveProject();
  } catch (err) {
    state.project = null;
    showError(err);
  }
  const headerName = byId('headerProjectName');
  const welcome = byId('welcomeCard');
  if (state.project) {
    if (headerName) headerName.textContent = state.project.repo || 'ForgeCore';
    if (welcome) welcome.hidden = true;
    try {
      const key = await getActiveKeyProfile();
      configureGithub({
        owner: state.project.owner || '',
        repo: state.project.repo || '',
        branch: state.project.branch || 'main',
        token: key && key.githubToken ? key.githubToken : ''
      });
    } catch (err) {
      showError(err);
    }
    await switchRoom(state.activeRoom, true);
  } else {
    if (headerName) headerName.textContent = 'ForgeCore';
    if (welcome) welcome.hidden = false;
    const feed = byId('chatFeed');
    if (feed) feed.innerHTML = '';
    await populateBranchSelect();
  }
  updateTariffUi();
  updateForecast();
  updateExpensesDisplay();
  renderAttachChips();
  return state.project;
}

async function loadMemory(force) {
  const fresh = Date.now() - state.memory.ts < 60000;
  if (!force && fresh && state.memory.arch) return state.memory;
  try {
    const files = await getMemoryFiles();
    state.memory = {
      arch: files['ARCHITECTURE.md'] || '',
      devlog: files['DEVLOG.md'] || '',
      ts: Date.now()
    };
  } catch (err) {
    state.memory.ts = Date.now();
  }
  return state.memory;
}

// ===================== КОМНАТЫ И ВЕТКИ =====================

export async function switchRoom(room, silent) {
  if (!ROOM_TO_ROLE[room]) return;
  state.activeRoom = room;
  for (const tabId of ['roomTheoretic', 'roomTechnic', 'roomDirect']) {
    const btn = byId(tabId);
    if (!btn) continue;
    const active = btn.getAttribute('data-room') === room;
    btn.classList.toggle('room-tab--active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  if (state.project) {
    try {
      const branch = await sessions.ensureSession(state.project.id, currentRole());
      if (branch) state.activeSessionId[currentRole()] = branch.id;
    } catch (err) {
      showError(err);
    }
  }
  await populateBranchSelect();
  await renderFeed();
  updateTariffUi();
  updateForecast();
  updateExpensesDisplay();
  renderAttachChips();
  if (!silent) toast('Комната: ' + ROLE_LABELS[currentRole()]);
}

async function populateBranchSelect() {
  const select = byId('branchSelect');
  if (!select) return;
  select.innerHTML = '';
  if (!state.project) {
    select.appendChild(el('option', { value: '', text: 'проект не выбран' }));
    return;
  }
  const role = currentRole();
  let list = [];
  try {
    list = await sessions.listBranches(state.project.id, role);
  } catch (err) {
    showError(err);
  }
  if (list.length === 0) {
    select.appendChild(el('option', { value: '', text: 'нет веток — нажмите «+ Новый чат»' }));
    return;
  }
  for (const session of list) {
    select.appendChild(el('option', {
      value: session.id,
      text: sessions.branchLabel(session, state.activeSessionId[role])
    }));
  }
  if (state.activeSessionId[role]) select.value = state.activeSessionId[role];
}

async function handleNewChat() {
  if (!state.project) {
    toast('Сначала выберите или создайте проект', 'error');
    return;
  }
  const role = currentRole();
  try {
    const branch = await sessions.createNewBranch(state.project.id, role);
    state.activeSessionId[role] = branch.id;
    await populateBranchSelect();
    await renderFeed();
    updateForecast();
    toast('Новая ветка «' + branch.name + '» — чистый лист', 'success');
  } catch (err) {
    toast('Не удалось создать ветку: ' + (err.message || err), 'error');
    showError(err);
  }
}

async function handleBranchChange() {
  const select = byId('branchSelect');
  if (!select || !select.value || !state.project) return;
  try {
    await sessions.activateBranch(state.project.id, select.value);
    state.activeSessionId[currentRole()] = select.value;
    await renderFeed();
  } catch (err) {
    toast('Не удалось переключить ветку', 'error');
    showError(err);
  }
}

// ===================== РЕНДЕР: ТЕКСТ СО СПОЙЛЕРАМИ КОДА =====================

function textBlock(text) {
  const div = el('div', { class: 'msg__body' });
  div.style.whiteSpace = 'pre-wrap';
  div.style.overflowWrap = 'break-word';
  div.textContent = text;
  return div;
}

function codeSpoiler(label, code) {
  const details = el('details', { class: 'code-spoiler' });
  details.appendChild(el('summary', { text: label }));
  const pre = el('pre');
  pre.appendChild(el('code', { text: code }));
  details.appendChild(pre);
  return details;
}

/** Рендерит текст с блоками кода ```/```` как сворачиваемыми спойлерами; остальной текст — pre-wrap. */
function renderRichText(container, text) {
  const source = String(text || '');
  const re = /(`{3,4})[^\n]*\n([\s\S]*?)\1/g;
  let lastIndex = 0;
  let match;
  re.lastIndex = 0;
  while ((match = re.exec(source)) !== null) {
    if (match.index > lastIndex) {
      container.appendChild(textBlock(source.slice(lastIndex, match.index)));
    }
    const firstLineEnd = source.indexOf('\n', match.index);
    const header = source.slice(match.index, firstLineEnd === -1 ? match.index + match[0].length : firstLineEnd);
    const label = header.replace(/`{3,4}/, '').trim() || 'Код';
    container.appendChild(codeSpoiler(label, match[2]));
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < source.length) {
    container.appendChild(textBlock(source.slice(lastIndex)));
  }
}

// ===================== РЕНДЕР ЛЕНТЫ =====================

export async function renderFeed() {
  const feed = byId('chatFeed');
  if (!feed) return;
  feed.innerHTML = '';
  if (!state.project) return;
  const sessionId = state.activeSessionId[currentRole()];
  if (!sessionId) {
    feed.appendChild(el('div', { class: 'msg msg--system', text: 'Ветка не открыта — нажмите «+ Новый чат»' }));
    return;
  }
  let branch = null;
  try {
    branch = await sessions.getBranch(sessionId);
  } catch (err) {
    showError(err);
  }
  const messages = branch && Array.isArray(branch.messages) ? branch.messages : [];
  if (messages.length === 0) {
    feed.appendChild(el('div', { class: 'msg msg--system', text: 'Чистый лист — задайте вопрос' }));
    return;
  }
  for (const msg of messages) {
    feed.appendChild(renderMessage(msg));
  }
  requestAnimationFrame(function () { feed.scrollTop = feed.scrollHeight; });
}

function metaText(msg) {
  const who = msg.role === 'user' ? 'Вы' : (ROLE_LABELS[currentRole()] || 'AI');
  return who + ' • ' + new Date(msg.ts || Date.now()).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function actionButtonsRow(msg) {
  const row = el('div', { class: 'preview-card__actions' });
  const copyBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '📋 Копировать' });
  copyBtn.addEventListener('click', async function () {
    const ok = await copyToClipboard(msg.content || '');
    toast(ok ? 'Скопировано в буфер' : 'Не удалось скопировать', ok ? 'success' : 'error');
  });
  row.appendChild(copyBtn);
  if (msg.role === 'user') {
    const editBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '✏️ Изменить' });
    editBtn.addEventListener('click', function () {
      const input = byId('messageInput');
      if (input) {
        input.value = msg.content || '';
        input.focus();
        toast('Запрос вставлен в поле ввода — поправьте и отправьте заново');
      }
    });
    row.appendChild(editBtn);
  }
  if (msg.role === 'assistant') {
    const retryBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '🔄 Повторить' });
    retryBtn.addEventListener('click', function () {
      retryAssistantMessage(msg.ts).catch(showError);
    });
    row.appendChild(retryBtn);
  }
  return row;
}

function renderFilesCard(msg, files) {
  const ts = msg.ts || 0;
  const card = el('div', { class: 'preview-card' });
  card.appendChild(el('div', { class: 'msg__summary', text: '📦 Файлов в ответе: ' + files.length }));

  for (const file of files) {
    const lines = countCodeLines(file.code || '');
    card.appendChild(codeSpoiler(file.path + ' • ' + lines + ' строк', file.code || ''));
  }

  const commitState = state.commits[ts];
  const pending = state.pendingDiff[ts];

  if (pending) {
    card.appendChild(el('div', { class: 'console-note', text: '⚠ Diff Guard: ' + pending.report.warnings.join(' ') }));
    const decisionRow = el('div', { class: 'preview-card__actions' });
    const acceptBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: 'Подтвердить сокращение (рефакторинг)' });
    acceptBtn.addEventListener('click', function () { resolveDiffDecision(ts, 'accept'); });
    const restoreBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: 'Вернуть полный код без сокращений' });
    restoreBtn.addEventListener('click', function () { resolveDiffDecision(ts, 'restore'); });
    decisionRow.appendChild(acceptBtn);
    decisionRow.appendChild(restoreBtn);
    card.appendChild(decisionRow);
    return card;
  }

  if (!commitState || commitState.status === 'preview') {
    if (state.activeRoom === 'technic') {
      const pushBtn = el('button', {
        class: 'btn btn--primary btn--compact',
        type: 'button',
        text: '🚀 Запушить в GitHub (' + files.length + ' файл(ов))'
      });
      pushBtn.addEventListener('click', function () { startCommitFlow(ts, files); });
      card.appendChild(pushBtn);
    }
    return card;
  }

  if (commitState.status === 'committed') {
    card.appendChild(el('div', { class: 'console-note', text: '✅ Запушено (коммит ' + String(commitState.sha || '').slice(0, 7) + ')' }));
    if (commitState.snapshots && commitState.snapshots.length > 0) {
      const rollbackBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '↩ Откатить коммит (Rollback)' });
      rollbackBtn.addEventListener('click', function () { rollbackCommit(ts); });
      card.appendChild(rollbackBtn);
    }
    return card;
  }

  card.appendChild(el('div', { class: 'console-note', text: '↩ Коммит откачен, файлы возвращены к прежней версии' }));
  return card;
}

function renderMessage(msg) {
  if (msg.role === 'system') {
    return el('div', { class: 'msg msg--system', text: String(msg.content || '') });
  }

  const isUser = msg.role === 'user';
  const wrap = el('div', { class: isUser ? 'msg msg--user' : 'msg msg--ai' });
  wrap.appendChild(el('div', { class: 'msg__meta', text: metaText(msg) }));
  const content = String(msg.content || '');

  if (isUser) {
    wrap.appendChild(textBlock(content));
    wrap.appendChild(actionButtonsRow(msg));
    return wrap;
  }

  // ---- Ответ ассистента: пузырь никогда не пустой ----
  const files = Array.isArray(msg.files) ? msg.files : parseFilesFromResponse(content);
  const prose = String(msg.summary || msg.rawText || stripFencedCode(content).trim() || '').trim();

  if (files.length > 0) {
    const summaryText = prose || 'Готово';
    wrap.appendChild(textBlock(summaryText));
    wrap.appendChild(renderFilesCard(msg, files));
  } else {
    const raw = msg.rawText || msg.text || content || 'Готово';
    const body = el('div', { class: 'msg__body' });
    renderRichText(body, raw);
    if (!body.childNodes.length) body.appendChild(textBlock('Готово'));
    wrap.appendChild(body);
  }

  wrap.appendChild(actionButtonsRow(msg));

  if (state.activeRoom === 'theoretic') {
    const tzText = extractTechSpec(content) || content.trim();
    if (tzText) {
      const passBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: 'Передать ТЗ Технику ➔' });
      passBtn.addEventListener('click', function () {
        passTextToTechnician(tzText).catch(showError);
      });
      wrap.appendChild(passBtn);
    }
  }
  return wrap;
}

// ===================== ПЕРЕДАЧА ТЗ В ПОЛЕ ВВОДА ТЕХНИКА =====================

export async function passTextToTechnician(text) {
  await switchRoom('technic');
  const input = byId('messageInput');
  if (input) {
    input.value = String(text || '').trim();
    input.focus();
    try {
      input.setSelectionRange(input.value.length, input.value.length);
    } catch (err) {
      /* setSelectionRange недоступен — не критично */
    }
  }
  updateForecast();
  toast('ТЗ вставлено в поле ввода Техника — проверьте и нажмите «Отправить»');
}

// ===================== КОММИТ: DIFF GUARD, ПУШ, ОТКАТ =====================

async function startCommitFlow(ts, files) {
  if (!state.project) {
    toast('Сначала выберите проект', 'error');
    return;
  }
  if (!isConfigured()) {
    toast('GitHub не подключён: проверьте проект и токен', 'error');
    return;
  }
  if (state.busyCommit) {
    toast('Дождитесь завершения текущей операции');
    return;
  }
  state.busyCommit = true;
  const ctrl = startStatus(['Проверяю изменения...', 'Готовлю коммит...']);
  try {
    const oldMap = {};
    for (const file of files) {
      const old = await getFile(file.path);
      if (old && old.content != null) oldMap[file.path] = old.content;
    }
    const report = evaluateDiff(files.map(function (f) { return { path: f.path, content: f.code }; }), oldMap);
    if (!report.ok && getDiffGuardConfig().enabled) {
      state.pendingDiff[ts] = { files: files, report: report };
      toast('Diff Guard: проверьте предупреждения перед коммитом', 'error');
      await renderFeed();
      return;
    }
    await proceedCommit(ts, files, oldMap);
  } catch (err) {
    toast('Ошибка коммита: ' + (err.message || err), 'error');
    showError(err);
  } finally {
    state.busyCommit = false;
    ctrl.stop();
  }
}

async function resolveDiffDecision(ts, decision) {
  const pending = state.pendingDiff[ts];
  if (!pending) return;
  const resolved = resolveDiffGuard(pending.report, decision);
  delete state.pendingDiff[ts];
  if (decision === 'restore') {
    const kept = excludeFiles(pending.files, resolved.skipPaths);
    if (kept.length === 0) {
      toast('После отмены сокращений не осталось файлов для коммита', 'error');
      await renderFeed();
      return;
    }
    toast('Сокращённые файлы пропущены, коммитим остальное');
    await proceedCommit(ts, kept, {});
    return;
  }
  await proceedCommit(ts, pending.files, {});
}

async function proceedCommit(ts, files, knownOldMap) {
  const oldMap = knownOldMap || {};
  const snapshots = [];
  for (const file of files) {
    if (oldMap[file.path] == null) {
      const old = await getFile(file.path);
      if (old && old.content != null) oldMap[file.path] = old.content;
    }
    if (oldMap[file.path] != null) {
      const snap = await saveSnapshot(state.project.id, file.path, oldMap[file.path]);
      snapshots.push(snap.id);
    }
  }
  const title = makeCommitTitle('Обновлены файлы: ' + files.map(function (f) { return f.path; }).join(', '));
  const result = await commitEntries(files.map(function (f) { return { path: f.path, content: f.code }; }), title);
  state.commits[ts] = { status: 'committed', sha: result.commitSha, snapshots: snapshots, files: files };
  toast('Запушено: ' + files.length + ' файл(ов), коммит ' + String(result.commitSha).slice(0, 7), 'success');
  await updateArchitectureTree();
  await loadMemory(true);
  await renderFeed();
}

async function rollbackCommit(ts) {
  const commitState = state.commits[ts];
  if (!commitState || !commitState.snapshots || commitState.snapshots.length === 0) {
    toast('Нет снапшотов для отката', 'error');
    return;
  }
  if (state.busyCommit) return;
  state.busyCommit = true;
  const ctrl = startStatus(['Возвращаю файлы из снапшотов...', 'Коммичу откат...']);
  try {
    const entries = [];
    for (const snapId of commitState.snapshots) {
      const snap = await dbRollbackSnapshot(snapId);
      if (snap && snap.path) entries.push({ path: snap.path, content: snap.content });
    }
    if (entries.length === 0) throw new Error('Снапшоты пусты');
    const result = await commitEntries(entries, 'ForgeCore: откат коммита ' + String(commitState.sha || '').slice(0, 7));
    commitState.status = 'rolledback';
    toast('Откат выполнен, коммит ' + String(result.commitSha).slice(0, 7), 'success');
    await loadMemory(true);
    await renderFeed();
  } catch (err) {
    toast('Ошибка отката: ' + (err.message || err), 'error');
    showError(err);
  } finally {
    state.busyCommit = false;
    ctrl.stop();
  }
}

async function updateArchitectureTree() {
  try {
    const cs = getConsoleState();
    if (cs.toggles && cs.toggles.autoArchTree === false) return;
    const memory = await getMemoryFiles();
    const arch = memory['ARCHITECTURE.md'] || '';
    const paths = await listAllPaths();
    const updated = syncArchitectureTree(arch, paths);
    if (updated !== arch) {
      await commitEntries([{ path: 'ARCHITECTURE.md', content: updated }], 'ForgeCore: обновление дерева файлов');
    }
  } catch (err) {
    /* необязательное обновление — не роняем чат */
  }
}

// ===================== ЕДИНЫЙ ПАЙПЛАЙН ГЕНЕРАЦИИ =====================

function safeRoleParams(role) {
  const defaults = { maxTokens: 2048, contextMessages: 6 };
  try {
    const params = getRoleParams(role);
    return {
      maxTokens: params.maxTokens || defaults.maxTokens,
      contextMessages: params.contextMessages != null ? params.contextMessages : defaults.contextMessages
    };
  } catch (err) {
    return defaults;
  }
}

async function gatherTechnicianFiles(text, memory, attached) {
  const files = [];
  try {
    const paths = await listAllPaths();
    const routed = await routeFilesForTask(text, paths, memory.arch);
    for (const path of routed) {
      const got = await getFile(path);
      if (got) files.push({ path: path, content: got.content });
    }
  } catch (err) {
    /* маршрутизатор недоступен — работаем по прикреплённым файлам */
  }
  const seen = new Set(files.map(function (f) { return f.path; }));
  for (const att of attached) {
    if (!seen.has(att.path)) {
      seen.add(att.path);
      files.push({ path: att.path, content: att.content });
    }
  }
  return files;
}

/** Мгновенная остановка: увеличивает поколение запроса, скрывает плашку, разблокирует кнопку. */
function stopGeneration() {
  state.requestGen += 1;
  state.busy = false;
  if (state.activeCtrl) {
    state.activeCtrl.stop();
    state.activeCtrl = null;
  }
  const bar = byId('execStatus');
  if (bar) bar.hidden = true;
  setSendLabel('Отправить');
  toast('Генерация остановлена');
}

/**
 * Ядро генерации: по готовой ветке и тексту запроса выполняет обращение
 * к ai.js, сохраняет ответ в IndexedDB и рендерит его. Используется и при
 * обычной отправке, и при «🔄 Повторить».
 */
async function runGeneration(branchId, role, userText, attached) {
  state.busy = true;
  const gen = ++state.requestGen;
  setSendLabel('Стоп');
  const ctrl = startStatus(['Читаю карту проекта...', 'Выполняю запрос...', 'Разбираю файлы...']);

  try {
    const memory = await loadMemory(false);
    const params = safeRoleParams(role);
    const opts = { archText: memory.arch, devlogText: memory.devlog };
    if (role === 'technician') {
      opts.files = await gatherTechnicianFiles(userText, memory, attached || []);
    }

    const fresh = await sessions.getBranch(branchId);
    const history = fresh && Array.isArray(fresh.messages) ? fresh.messages : [];
    const windowMsgs = buildSlidingWindow(history, params.contextMessages);
    const messages = [{ role: 'system', content: buildSystemPrompt(role, opts) }].concat(windowMsgs);

    ctrl.next();
    const res = await chatCompletion(role, messages, { maxTokens: params.maxTokens });

    // Поздний ответ после «Стоп» или новой отправки — молча игнорируем
    if (gen !== state.requestGen) return;

    ctrl.next();
    const files = parseFilesFromResponse(res.text).map(function (f) {
      return { path: f.path, language: f.language, code: f.code };
    });
    const summary = stripFencedCode(res.text).trim();
    const aiMsg = {
      role: 'assistant',
      room: role,
      content: res.text,
      rawText: res.text,
      summary: summary,
      files: files,
      ts: Date.now()
    };
    await sessions.addMessage(branchId, aiMsg);
    try {
      await recordFromUsage(res.usage, { role: role, projectId: state.project ? state.project.id : null });
    } catch (err) {
      /* учёт расходов опционален */
    }
    await renderFeed();
    updateExpensesDisplay();
  } catch (err) {
    if (gen !== state.requestGen) return; // сбой устаревшего запроса не показываем
    const errorText = '⚠ Ошибка: ' + ((err && err.message) || err);
    const errMsg = {
      role: 'assistant',
      room: role,
      content: errorText,
      rawText: errorText,
      summary: errorText,
      files: [],
      ts: Date.now()
    };
    try {
      await sessions.addMessage(branchId, errMsg);
    } catch (e2) {
      showError(e2);
    }
    await renderFeed();
    showError(err);
  } finally {
    if (gen === state.requestGen) {
      ctrl.stop();
      state.activeCtrl = null;
      state.busy = false;
      setSendLabel('Отправить');
    }
  }
}

export async function handleSendCurrentMessage() {
  if (state.busy) {
    stopGeneration();
    return;
  }
  const input = byId('messageInput');
  const text = input ? String(input.value || '').trim() : '';
  const role = currentRole();
  const attached = (state.attached[role] || []).slice();

  if (!text && attached.length === 0) {
    toast('Введите сообщение');
    return;
  }
  if (!state.project) {
    toast('Сначала выберите или создайте проект', 'error');
    return;
  }
  let key = null;
  try {
    key = await getActiveKeyProfile();
  } catch (err) {
    showError(err);
  }
  if (!key) {
    toast('Сначала добавьте ключ ИИ в разделе «Ключи» или через Мастер старта', 'error');
    return;
  }

  let branch = null;
  try {
    branch = await sessions.ensureSession(state.project.id, role);
    if (branch) state.activeSessionId[role] = branch.id;
  } catch (err) {
    toast('Не удалось открыть ветку чата', 'error');
    showError(err);
    return;
  }
  if (!branch) {
    toast('Не удалось открыть ветку чата', 'error');
    return;
  }

  // 1) Сообщение пользователя — сразу в IndexedDB и в ленту
  const userMsg = { role: 'user', room: role, content: text || '[прикреплены файлы]', ts: Date.now() };
  try {
    await sessions.addMessage(branch.id, userMsg);
  } catch (err) {
    showError(err);
  }
  if (input) input.value = '';
  state.attached[role] = [];
  renderAttachChips();
  await populateBranchSelect();
  await renderFeed();
  updateForecast();

  // 2) Генерация ответа (единый пайплайн)
  await runGeneration(branch.id, role, text, attached);
}

/**
 * «🔄 Повторить»: удаляет выбранный ответ ассистента из ветки в IndexedDB,
 * берёт предыдущее сообщение пользователя и заново запускает генерацию
 * с текущими настройками и выбранным тарифом.
 */
export async function retryAssistantMessage(ts) {
  if (!state.project) {
    toast('Сначала выберите или создайте проект', 'error');
    return;
  }
  if (state.busy) {
    toast('Дождитесь завершения текущего запроса');
    return;
  }
  const role = currentRole();
  const sessionId = state.activeSessionId[role];
  if (!sessionId) {
    toast('Ветка не открыта');
    return;
  }
  let branch = null;
  try {
    branch = await sessions.getBranch(sessionId);
  } catch (err) {
    showError(err);
    return;
  }
  if (!branch || !Array.isArray(branch.messages)) {
    toast('Ветка пуста');
    return;
  }
  const idx = branch.messages.findIndex(function (m) {
    return m && m.ts === ts && m.role === 'assistant';
  });
  if (idx === -1) {
    toast('Ответ не найден — возможно, ветка изменилась');
    return;
  }
  let userIdx = -1;
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (branch.messages[i] && branch.messages[i].role === 'user') {
      userIdx = i;
      break;
    }
  }
  if (userIdx === -1) {
    toast('Нет запроса пользователя для повторения');
    return;
  }
  const userText = String(branch.messages[userIdx].content || '');

  // Удаляем ответ ассистента: пересобираем ветку без него (clear + повторное добавление)
  const kept = branch.messages.filter(function (m, i) { return i !== idx; });
  try {
    await sessions.clearBranch(sessionId);
    for (const m of kept) {
      await sessions.addMessage(sessionId, m);
    }
  } catch (err) {
    toast('Не удалось обновить ветку: ' + (err.message || err), 'error');
    showError(err);
    return;
  }
  delete state.commits[ts];
  delete state.pendingDiff[ts];
  await renderFeed();
  toast('Повторяю запрос с текущими настройками…');

  // Повторная генерация по тому же запросу пользователя
  await runGeneration(sessionId, role, userText, []);
}

// ===================== ФАЙЛЫ: + ФАЙЛЫ =====================

function renderAttachChips() {
  let chips = byId('attachChips');
  const zone = byId('inputZone');
  if (!chips && zone) {
    chips = el('div', { id: 'attachChips' });
    chips.style.display = 'flex';
    chips.style.flexWrap = 'wrap';
    chips.style.gap = '4px';
    zone.insertBefore(chips, zone.firstChild);
  }
  if (!chips) return;
  chips.innerHTML = '';
  const role = currentRole();
  const list = state.attached[role] || [];
  if (list.length === 0) {
    chips.hidden = true;
    return;
  }
  chips.hidden = false;
  for (const att of list) {
    const chip = el('span', {
      style: 'display:inline-flex;align-items:center;gap:4px;padding:4px 8px;border:1px solid var(--border-strong);border-radius:8px;background:var(--bg-card);font-size:12px;'
    });
    chip.appendChild(document.createTextNode(att.path + ' '));
    const remove = el('button', { type: 'button', 'aria-label': 'Убрать файл', text: '×' });
    remove.style.background = 'transparent';
    remove.style.border = 'none';
    remove.style.color = 'var(--accent)';
    remove.style.fontSize = '16px';
    remove.addEventListener('click', function () {
      state.attached[role] = (state.attached[role] || []).filter(function (a) { return a.path !== att.path; });
      renderAttachChips();
      updateForecast();
    });
    chip.appendChild(remove);
    chips.appendChild(chip);
  }
}

let repoPathCache = [];

async function openAttachModal() {
  let modal = byId('attachModal');
  if (!modal) {
    modal = el('div', { id: 'attachModal', class: 'modal', hidden: '', role: 'dialog', 'aria-modal': 'true' });
    modal.addEventListener('click', function (event) { if (event.target === modal) modal.hidden = true; });
    document.body.appendChild(modal);
  }
  modal.innerHTML = '';
  const card = el('div', { class: 'modal__card' });
  const header = el('header', { class: 'modal__header' });
  header.appendChild(el('h2', { class: 'modal__title', text: '📎 Прикрепить файлы (для Техника)' }));
  const closeBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Закрыть', text: '×' });
  closeBtn.addEventListener('click', function () { modal.hidden = true; });
  header.appendChild(closeBtn);
  card.appendChild(header);

  const body = el('div', { class: 'modal__body v-form' });
  const search = el('input', { class: 'text-input', type: 'search', placeholder: 'Поиск по файлам репозитория...' });
  const listWrap = el('div');
  listWrap.style.maxHeight = '40vh';
  listWrap.style.overflowY = 'auto';
  const note = el('div', { class: 'console-note', text: '' });
  const localInput = el('input', { type: 'file', multiple: '', accept: '.js,.ts,.html,.css,.json,.md,.yml,.yaml,.txt,.py' });
  const localLabel = el('label', { class: 'btn btn--ghost btn--compact', text: '📎 Добавить файл с телефона' });
  localLabel.appendChild(localInput);
  const confirmBtn = el('button', { class: 'btn btn--primary', type: 'button', text: 'Прикрепить выбранные' });
  body.appendChild(search);
  body.appendChild(listWrap);
  body.appendChild(localLabel);
  body.appendChild(note);
  body.appendChild(confirmBtn);
  card.appendChild(body);
  modal.appendChild(card);

  if (!isConfigured()) note.textContent = 'GitHub не подключён: доступно только добавление файлов с телефона.';
  if (repoPathCache.length === 0 && isConfigured()) {
    try {
      repoPathCache = await listAllPaths();
    } catch (err) {
      repoPathCache = [];
    }
  }
  const selected = new Set();
  const localFiles = [];

  const renderList = function () {
    listWrap.innerHTML = '';
    const filter = search.value.trim().toLowerCase();
    const paths = repoPathCache.filter(function (p) { return !filter || p.toLowerCase().includes(filter); }).slice(0, 60);
    for (const path of paths) {
      const checkbox = el('input', { type: 'checkbox' });
      checkbox.checked = selected.has(path);
      checkbox.addEventListener('change', function () {
        if (checkbox.checked) selected.add(path);
        else selected.delete(path);
      });
      listWrap.appendChild(el('label', { class: 'choice-card' }, [
        checkbox,
        el('span', { class: 'choice-card__body' }, [el('span', { class: 'choice-card__title', text: path })])
      ]));
    }
    if (paths.length === 0) listWrap.appendChild(el('div', { class: 'empty-state', text: 'Файлы не найдены' }));
  };
  search.addEventListener('input', renderList);
  renderList();

  localInput.addEventListener('change', function () {
    localFiles.length = 0;
    for (const file of localInput.files || []) localFiles.push(file);
    note.textContent = 'С телефона выбрано файлов: ' + localFiles.length;
  });

  confirmBtn.addEventListener('click', async function () {
    const role = 'technician';
    const bucket = state.attached[role] || (state.attached[role] = []);
    for (const path of selected) {
      if (bucket.some(function (a) { return a.path === path; })) continue;
      try {
        const got = await getFile(path);
        if (got) bucket.push({ path: path, content: got.content, source: 'repo' });
      } catch (err) {
        toast('Не удалось прочитать ' + path, 'error');
      }
    }
    for (const file of localFiles) {
      try {
        const text = await file.text();
        bucket.push({ path: file.name, content: text, source: 'local' });
      } catch (err) {
        toast('Не удалось прочитать ' + file.name, 'error');
      }
    }
    renderAttachChips();
    updateForecast();
    modal.hidden = true;
    toast('Прикреплено файлов: ' + bucket.length + ' — они попадут в контекст Техника', 'success');
  });

  modal.hidden = false;
}

// ===================== СЖАТИЕ ИСТОРИИ =====================

export async function compressCurrentHistory() {
  if (!state.project) {
    toast('Сначала выберите проект', 'error');
    return;
  }
  const role = currentRole();
  const sessionId = state.activeSessionId[role];
  if (!sessionId) {
    toast('История пуста — сжимать нечего');
    return;
  }
  if (state.busy) return;
  state.busy = true;
  const ctrl = startStatus(['Сжимаю историю...']);
  try {
    const branch = await sessions.getBranch(sessionId);
    const messages = branch && Array.isArray(branch.messages) ? branch.messages : [];
    if (messages.length < 6) {
      toast('Сжимать пока нечего');
      return;
    }
    const res = await summarizeSession(messages);
    await sessions.clearBranch(sessionId);
    await sessions.addMessage(sessionId, { role: 'system', room: role, content: '🧹 Сжатая история:\n' + res.summary, ts: Date.now() });
    await renderFeed();
    toast('История сжата', 'success');
  } catch (err) {
    toast('Ошибка сжатия: ' + (err.message || err), 'error');
    showError(err);
  } finally {
    state.busy = false;
    ctrl.stop();
  }
}

// ===================== ПРОГНОЗ СТОИМОСТИ И РАСХОДЫ =====================

export function updateForecast() {
  const amount = byId('forecastAmount');
  const currencyEl = byId('forecastCurrency');
  if (!amount || !currencyEl) return;
  const role = currentRole();
  const attached = state.attached[role] || [];
  const input = byId('messageInput');
  const promptText = ((input && input.value) || '') + '\n' + attached.map(function (a) { return a.content || ''; }).join('\n');
  const historyTokens = estimateTokens(promptText) * 2;
  try {
    const forecast = preflightCost({ role: role, promptText: promptText, historyTokens: historyTokens });
    amount.textContent = Number(forecast.totalInCurrency).toFixed(2);
    const cur = CURRENCIES[getCurrency()] || CURRENCIES.RUB;
    currencyEl.textContent = cur.symbol;
  } catch (err) {
    amount.textContent = '—';
  }
}

function updateExpensesDisplay() {
  const modeEl = byId('expenseMode');
  const sessionEl = byId('expenseSession');
  const totalEl = byId('expenseTotal');
  const role = currentRole();
  let tariffLabel = 'Эконом';
  try {
    tariffLabel = getTariffForRole(role).label;
  } catch (err) {
    tariffLabel = TARIFF_LABELS.econom;
  }
  if (modeEl) modeEl.textContent = tariffLabel + ' • ' + ROLE_LABELS[role];
  if (!state.project) {
    if (sessionEl) sessionEl.textContent = '—';
    if (totalEl) totalEl.textContent = '—';
    return;
  }
  try {
    const expenses = getExpenses(state.project.id);
    if (sessionEl) sessionEl.textContent = expenses[role] ? expenses[role].formatted : '—';
    if (totalEl) totalEl.textContent = getTotalExpenses(state.project.id).formatted;
  } catch (err) {
    if (sessionEl) sessionEl.textContent = '—';
    if (totalEl) totalEl.textContent = '—';
  }
}

function updateTariffUi() {
  let active = 'econom';
  try {
    active = getActiveTariffName();
  } catch (err) {
    active = 'econom';
  }
  const buttons = document.querySelectorAll('.tariff-btn');
  for (const btn of buttons) {
    const mapped = TARIFF_BUTTON_MAP[btn.getAttribute('data-tariff')];
    if (mapped) btn.classList.toggle('tariff-btn--active', mapped === active);
  }
}

// ===================== ВКЛАДКИ =====================

export function switchTab(name) {
  const screens = { chat: 'screenChat', doctor: 'screenDoctor', files: 'screenFiles', keys: 'screenKeys', projects: 'screenProjects' };
  const tabs = { chat: 'tabChat', doctor: 'tabDoctor', files: 'tabFiles', keys: 'tabKeys', projects: 'tabProjects' };
  for (const key of Object.keys(screens)) {
    const screen = byId(screens[key]);
    const tab = byId(tabs[key]);
    const active = key === name;
    if (screen) {
      screen.classList.toggle('screen--active', active);
      screen.setAttribute('aria-hidden', active ? 'false' : 'true');
    }
    if (tab) {
      tab.classList.toggle('nav-tab--active', active);
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
  }
}

// ===================== ИНИЦИАЛИЗАЦИЯ =====================

function bindRoomTabs() {
  for (const tabId of ['roomTheoretic', 'roomTechnic', 'roomDirect']) {
    const btn = byId(tabId);
    if (!btn || btn.getAttribute('data-forge-bound')) continue;
    btn.setAttribute('data-forge-bound', '1');
    btn.addEventListener('click', function () {
      switchRoom(btn.getAttribute('data-room')).catch(showError);
    });
  }
}

function bindSendControls() {
  const sendBtn = byId('btnSend');
  if (sendBtn && !sendBtn.getAttribute('data-forge-bound')) {
    sendBtn.setAttribute('data-forge-bound', '1');
    sendBtn.addEventListener('click', function () {
      handleSendCurrentMessage().catch(showError);
    });
  }
  const input = byId('messageInput');
  if (input && !input.getAttribute('data-forge-bound')) {
    input.setAttribute('data-forge-bound', '1');
    input.addEventListener('input', updateForecast);
    input.addEventListener('keydown', function (event) {
      // Отправка только по Ctrl+Enter (или Cmd+Enter); обычный Enter — перенос строки
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        handleSendCurrentMessage().catch(showError);
      }
    });
  }
  const expandBtn = byId('btnExpandInput');
  if (expandBtn && !expandBtn.getAttribute('data-forge-bound')) {
    expandBtn.setAttribute('data-forge-bound', '1');
    expandBtn.addEventListener('click', function () {
      const zone = byId('inputZone');
      if (zone) zone.classList.toggle('input-zone--expanded');
    });
  }
  const attachBtn = byId('btnAttachFiles');
  if (attachBtn && !attachBtn.getAttribute('data-forge-bound')) {
    attachBtn.setAttribute('data-forge-bound', '1');
    attachBtn.addEventListener('click', function () {
      openAttachModal().catch(showError);
    });
  }
}

function bindBranchControls() {
  const newChatBtn = byId('btnNewChat');
  if (newChatBtn && !newChatBtn.getAttribute('data-forge-bound')) {
    newChatBtn.setAttribute('data-forge-bound', '1');
    newChatBtn.addEventListener('click', function () {
      handleNewChat().catch(showError);
    });
  }
  const select = byId('branchSelect');
  if (select && !select.getAttribute('data-forge-bound')) {
    select.setAttribute('data-forge-bound', '1');
    select.addEventListener('change', function () {
      handleBranchChange().catch(showError);
    });
  }
}

function bindTariffs() {
  const buttons = document.querySelectorAll('.tariff-btn');
  for (const btn of buttons) {
    if (btn.getAttribute('data-forge-bound')) continue;
    btn.setAttribute('data-forge-bound', '1');
    btn.addEventListener('click', function () {
      const mapped = TARIFF_BUTTON_MAP[btn.getAttribute('data-tariff')];
      if (!mapped) return;
      try {
        setActiveTariff(mapped);
        setRoleTariff(currentRole(), mapped);
      } catch (err) {
        showError(err);
      }
      updateTariffUi();
      updateForecast();
      updateExpensesDisplay();
      toast('Тариф: ' + (TARIFF_LABELS[mapped] || mapped));
    });
  }
}

function bindJumpButtons() {
  const up = byId('btnJumpUp');
  const down = byId('btnJumpDown');
  if (up && !up.getAttribute('data-forge-bound')) {
    up.setAttribute('data-forge-bound', '1');
    up.addEventListener('click', function () {
      const feed = byId('chatFeed');
      if (feed) feed.scrollTop = 0;
    });
  }
  if (down && !down.getAttribute('data-forge-bound')) {
    down.setAttribute('data-forge-bound', '1');
    down.addEventListener('click', function () {
      const feed = byId('chatFeed');
      if (feed) feed.scrollTop = feed.scrollHeight;
    });
  }
}

function injectControlExtras() {
  const panel = byId('chatControlPanel');
  if (!panel || byId('btnCompressHistory')) return;
  const row = el('div', { class: 'chat-controls__row' });
  const compressBtn = el('button', { id: 'btnCompressHistory', class: 'btn btn--ghost btn--compact', type: 'button', text: '🧹 Сжать историю' });
  compressBtn.addEventListener('click', function () {
    compressCurrentHistory().catch(showError);
  });
  const consoleBtn = el('button', { id: 'btnRoomConsole', class: 'btn btn--ghost btn--compact', type: 'button', text: '🎛 Пульт чата' });
  consoleBtn.addEventListener('click', function () {
    try {
      const selector = byId('consoleRoleSelector');
      if (selector) {
        selector.value = currentRole();
        selector.dispatchEvent(new Event('change'));
      }
      openConsole();
    } catch (err) {
      showError(err);
    }
  });
  row.appendChild(compressBtn);
  row.appendChild(consoleBtn);
  panel.appendChild(row);
}

export async function initChatUI() {
  setupViewportTracking();
  try {
    bindRoomTabs();
  } catch (err) {
    showError('[' + 'Комнаты чата' + '] ' + err.message);
  }
  try {
    bindSendControls();
  } catch (err) {
    showError('[' + 'Отправка сообщения' + '] ' + err.message);
  }
  try {
    bindBranchControls();
  } catch (err) {
    showError('[' + 'Ветки истории' + '] ' + err.message);
  }
  try {
    bindTariffs();
  } catch (err) {
    showError('[' + 'Тарифы' + '] ' + err.message);
  }
  try {
    bindJumpButtons();
  } catch (err) {
    showError('[' + 'Кнопки прыжка' + '] ' + err.message);
  }
  try {
    injectControlExtras();
  } catch (err) {
    showError('[' + 'Панель управления чатом' + '] ' + err.message);
  }
  renderAttachChips();
  await refreshChatContext();
  return true;
}
