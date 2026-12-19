/* ============================================================
   ForgeCore — chat-ui.js (ШАГ 7): умный интерфейс чатов.
   Липкая панель комнат и памяти, живой статус с таймером,
   компактная сводка Техника с предпросмотром коммита и откатом,
   передача ТЗ в строку ввода, файлы, расходы и FULLSCREEN ввод.
   ============================================================ */

import { copyToClipboard } from './net.js';
import {
  createSession, listSessions, getActiveSession, switchSession,
  appendMessage, clearSession, saveSnapshot,
  rollbackToSnapshot as dbRollbackSnapshot, getActiveProject, getActiveKeyProfile
} from './db.js';
import {
  configureGithub, isConfigured, getFile, listAllPaths, commitEntries,
  getMemoryFiles, syncArchitectureTree
} from './github.js';
import { roleChat, routeFilesForTask, summarizeSession, estimateTokens } from './ai.js';
import {
  parseFilesFromResponse, stripFencedCode, extractTechSpec, makeCommitTitle,
  evaluateDiff, resolveDiffGuard, excludeFiles, countCodeLines, getDiffGuardConfig
} from './parser.js';
import {
  initEconomy, getTariffForRole, preflightCost, recordFromUsage,
  getExpenses, getTotalExpenses, formatMoney, setActiveTariff, setRoleTariff,
  getActiveTariffName, TARIFF_LABELS, CURRENCIES, getCurrency
} from './economy.js';
import { getRoleParams, openConsole, getConsoleState } from './settings-ui.js';

const ROOM_OF_TAB = { theoretic: 'theorist', technic: 'technician', direct: 'direct' };
const TAB_OF_ROOM = { theorist: 'theoretic', technician: 'technic', direct: 'direct' };
const TARIFF_MAP = { economy: 'econom', expert: 'expert', profi: 'pro', master: 'master' };
const ROLE_LABELS = { theorist: 'Теоретик', technician: 'Техник', direct: 'Прямой режим', doctor: 'Доктор' };
const STORE_KEY = 'forgecore-chat-ui-v1';

const state = {
  activeRoom: 'theoretic',
  activeSessionId: {},
  project: null,
  memory: { arch: '', devlog: '', ts: 0 },
  attached: { theorist: [], technician: [], direct: [] },
  commits: {},        // ts -> { status: 'preview'|'committed'|'rolledback', sha, snapshots, files }
  pendingDiff: {},    // ts -> { files, report }
  busy: false,
  abortRequested: false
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
  requestAnimationFrame(() => node.classList.add('toast--visible'));
  setTimeout(() => {
    node.classList.remove('toast--visible');
    setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 320);
  }, 2600);
}

function ensureModal(id, titleText, extraClass) {
  let modal = byId(id);
  if (modal) return { modal, body: modal.querySelector('.modal__body') };
  modal = el('div', { id, class: 'modal ' + (extraClass || ''), hidden: '', role: 'dialog', 'aria-modal': 'true' }, [
    el('div', { class: 'modal__card' }, [
      el('header', { class: 'modal__header' }, [
        el('h2', { class: 'modal__title', text: titleText || '' }),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Закрыть', text: '×', onclick: () => { modal.hidden = true; } })
      ]),
      el('div', { class: 'modal__body v-form' })
    ])
  ]);
  modal.addEventListener('click', (event) => { if (event.target === modal) modal.hidden = true; });
  document.body.appendChild(modal);
  return { modal, body: modal.querySelector('.modal__body') };
}

// ===================== СОСТОЯНИЕ И ПЕРСИСТЕНТНОСТЬ =====================

function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      activeRoom: state.activeRoom,
      activeSessionId: state.activeSessionId
    }));
  } catch (err) { /* приватный режим */ }
}

function restore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && ROOM_OF_TAB[saved.activeRoom]) state.activeRoom = saved.activeRoom;
    if (saved && saved.activeSessionId) state.activeSessionId = saved.activeSessionId;
  } catch (err) { /* повреждённое состояние */ }
}

function roleOfActive() { return ROOM_OF_TAB[state.activeRoom] || 'theorist'; }

// ===================== ПРОЕКТ, ПАМЯТЬ И КОНТЕКСТ =====================

export async function refreshChatProject() {
  initEconomy();
  restore();
  state.project = await getActiveProject();
  const headerName = byId('headerProjectName');
  const welcome = byId('welcomeCard');
  if (state.project) {
    if (headerName) headerName.textContent = state.project.repo || 'ForgeCore';
    if (welcome) welcome.hidden = true;
    const key = await getActiveKeyProfile();
    configureGithub({
      owner: state.project.owner,
      repo: state.project.repo,
      branch: state.project.branch || 'main',
      token: key && key.githubToken ? key.githubToken : ''
    });
  } else {
    if (headerName) headerName.textContent = 'ForgeCore';
    if (welcome) welcome.hidden = false;
  }
  await switchRoom(state.activeRoom, { silent: true });
}

async function loadMemory(force) {
  const fresh = Date.now() - state.memory.ts < 60000;
  if (!force && fresh) return state.memory;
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

// ===================== КОМНАТЫ И СЕССИИ =====================

async function ensureSession(room) {
  if (!state.project) return null;
  const known = state.activeSessionId[room];
  if (known) {
    const list = await listSessions(state.project.id, room);
    const found = list.find((s) => s.id === known);
    if (found) return found;
  }
  let session = await getActiveSession(state.project.id, room);
  if (!session) session = await createSession(state.project.id, room);
  state.activeSessionId[room] = session.id;
  persist();
  return session;
}

async function populateBranches(room) {
  const select = byId('branchSelect');
  if (!select) return;
  select.innerHTML = '';
  if (!state.project) {
    select.appendChild(el('option', { value: '', text: 'проект не выбран' }));
    return;
  }
  const sessions = await listSessions(state.project.id, room);
  if (sessions.length === 0) {
    select.appendChild(el('option', { value: '', text: 'нет веток' }));
    return;
  }
  for (const session of sessions) {
    const active = session.id === state.activeSessionId[room];
    select.appendChild(el('option', {
      value: session.id,
      text: 'ветка: ' + session.name + (active ? ' •' : '')
    }));
  }
  select.value = state.activeSessionId[room] || sessions[sessions.length - 1].id;
}

export async function switchRoom(room, opts = {}) {
  if (!ROOM_OF_TAB[room]) return;
  state.activeRoom = room;
  persist();
  for (const tabId of ['roomTheoretic', 'roomTechnic', 'roomDirect']) {
    const btn = byId(tabId);
    const active = btn && btn.dataset.room === room;
    if (btn) {
      btn.classList.toggle('room-tab--active', Boolean(active));
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }
  await ensureSession(roleOfActive());
  await populateBranches(room);
  renderFeed();
  updateTariffUi();
  updateForecast();
  updateExpensesDisplay();
  if (!opts.silent) toast('Комната: ' + ROLE_LABELS[roleOfActive()]);
}

// ===================== РЕНДЕР ЛЕНТЫ =====================

function currentSessionId() { return state.activeSessionId[state.activeRoom]; }

async function currentMessages() {
  if (!state.project || !currentSessionId()) return [];
  const list = await listSessions(state.project.id, roleOfActive());
  const session = list.find((s) => s.id === currentSessionId());
  return session && Array.isArray(session.messages) ? session.messages : [];
}

export async function renderFeed() {
  const feed = byId('chatFeed');
  if (!feed) return;
  feed.innerHTML = '';
  const messages = await currentMessages();
  for (const msg of messages) {
    feed.appendChild(renderMessage(msg));
  }
  requestAnimationFrame(() => { feed.scrollTop = feed.scrollHeight; });
}

function metaRow(msg) {
  const label = msg.role === 'user' ? 'Вы' : ROLE_LABELS[roleOfActive()] || 'AI';
  return el('div', { class: 'msg__meta', text: label + ' • ' + new Date(msg.ts || Date.now()).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) });
}

function actionButtons(msg) {
  const row = el('div', { class: 'preview-card__actions' });
  const copyBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '📋 Копировать' });
  copyBtn.addEventListener('click', async () => {
    const ok = await copyToClipboard(msg.content || '');
    toast(ok ? 'Скопировано в буфер' : 'Не удалось скопировать', ok ? 'success' : 'error');
  });
  row.appendChild(copyBtn);
  if (msg.role === 'user') {
    const editBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '✏️ Изменить' });
    editBtn.addEventListener('click', () => {
      const input = byId('messageInput');
      if (input) {
        input.value = msg.content || '';
        input.focus();
        toast('Запрос вставлен в поле ввода — поправьте и отправьте заново');
      }
    });
    row.appendChild(editBtn);
  }
  return row;
}

function renderMessage(msg) {
  const wrap = el('div', { class: msg.role === 'user' ? 'msg msg--user' : 'msg msg--ai' });
  wrap.appendChild(metaRow(msg));
  const content = String(msg.content || '');

  if (msg.role === 'assistant') {
    const files = parseFilesFromResponse(content);
    const prose = stripFencedCode(content).trim();
    if (files.length > 0) {
      const names = files.slice(0, 4).map((f) => f.path).join(', ') + (files.length > 4 ? '…' : '');
      const summary = el('div', { class: 'msg__summary', text: '📦 Файлов в ответе: ' + files.length + ' (' + names + ') | Мыслей: ' + prose.length + ' симв.' });
      const body = el('div', { class: 'msg__body', hidden: '' });
      if (prose) body.appendChild(el('p', { text: prose }));
      const toggle = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '▾ Развернуть' });
      toggle.addEventListener('click', () => {
        body.hidden = !body.hidden;
        toggle.textContent = body.hidden ? '▾ Развернуть' : '▴ Свернуть';
      });
      wrap.appendChild(summary);
      wrap.appendChild(body);
      wrap.appendChild(actionButtons(msg));
      wrap.appendChild(renderTechnicianPreview(msg, files));
      const tz = extractTechSpec(content);
      if (state.activeRoom === 'theoretic' && tz) {
        wrap.appendChild(renderPassTzButton(tz));
      }
      return wrap;
    }
    const textNode = el('div', { class: 'msg__body' });
    textNode.textContent = content;
    wrap.appendChild(textNode);
  } else {
    const textNode = el('div', { class: 'msg__body' });
    textNode.textContent = content;
    wrap.appendChild(textNode);
  }

  const tz = state.activeRoom === 'theoretic' ? extractTechSpec(content) : '';
  wrap.appendChild(actionButtons(msg));
  if (msg.role === 'assistant' && tz) wrap.appendChild(renderPassTzButton(tz));
  return wrap;
}

function renderPassTzButton(tzText) {
  const btn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: 'Передать ТЗ Технику ➔' });
  btn.addEventListener('click', () => passTextToTechnician(tzText));
  return btn;
}

export async function passTextToTechnician(text) {
  const room = ROOM_OF_TAB.technic;
  state.activeRoom = 'technic';
  await switchRoom('technic');
  const input = byId('messageInput');
  if (input) {
    input.value = String(text || '').trim();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  updateForecast();
  toast('ТЗ вставлено в поле ввода Техника — проверьте и нажмите «Отправить»');
}

// ===================== ПРЕДПРОСМОТР КОММИТА ТЕХНИКА =====================

function renderTechnicianPreview(msg, files) {
  const card = el('div', { class: 'preview-card' });
  const ts = msg.ts || 0;
  const commitState = state.commits[ts];

  const chips = el('div', { class: 'preview-card__actions' });
  for (const file of files) {
    chips.appendChild(el('span', { class: 'preview-card__meta', text: file.path + ' • ' + countCodeLines(file.code) + ' строк' }));
  }
  card.appendChild(chips);

  const pending = state.pendingDiff[ts];
  if (pending) {
    card.appendChild(el('div', { class: 'console-note', text: '⚠ Diff Guard: ' + pending.report.warnings.join(' ') }));
    const decisionRow = el('div', { class: 'preview-card__actions' });
    const accept = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: 'Подтвердить сокращение (рефакторинг)' });
    accept.addEventListener('click', () => resolveDiff(ts, 'accept'));
    const restore = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: 'Вернуть полный код без сокращений' });
    restore.addEventListener('click', () => resolveDiff(ts, 'restore'));
    decisionRow.appendChild(accept);
    decisionRow.appendChild(restore);
    card.appendChild(decisionRow);
    return card;
  }

  if (!commitState || commitState.status === 'preview') {
    const pushBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: '🚀 Запушить в GitHub' });
    pushBtn.addEventListener('click', () => startCommitFlow(ts, files));
    card.appendChild(pushBtn);
    return card;
  }

  if (commitState.status === 'committed') {
    card.appendChild(el('div', { class: 'console-note', text: '✅ Запушено (коммит ' + String(commitState.sha || '').slice(0, 7) + ')' }));
    if (commitState.snapshots && commitState.snapshots.length > 0) {
      const rollback = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '↩ Откатить коммит (Rollback)' });
      rollback.addEventListener('click', () => rollbackCommit(ts));
      card.appendChild(rollback);
    }
  } else if (commitState.status === 'rolledback') {
    card.appendChild(el('div', { class: 'console-note', text: '↩ Коммит откачен, файлы возвращены к прежней версии' }));
  }
  return card;
}

async function resolveDiff(ts, decision) {
  const pending = state.pendingDiff[ts];
  if (!pending) return;
  const resolved = resolveDiffGuard(pending.report, decision);
  delete state.pendingDiff[ts];
  if (decision === 'restore') {
    const kept = excludeFiles(pending.files, resolved.skipPaths);
    if (kept.length === 0) {
      toast('После отмены сокращений не осталось файлов для коммита', 'error');
      renderFeed();
      return;
    }
    toast('Сокращённые файлы пропущены, коммитим остальное');
    await proceedCommit(ts, kept);
  } else {
    await proceedCommit(ts, pending.files);
  }
}

async function startCommitFlow(ts, files) {
  if (!state.project) { toast('Сначала выберите проект', 'error'); return; }
  if (!isConfigured()) { toast('GitHub не подключён: проверьте проект и токен', 'error'); return; }
  if (state.busy) { toast('Дождитесь завершения текущей операции'); return; }
  state.busy = true;
  const ctrl = startExecStatus(['Читаю текущие файлы...', 'Проверяю Diff Guard...', 'Готовлю коммит...']);
  try {
    const oldMap = {};
    for (const file of files) {
      const old = await getFile(file.path);
      if (old && old.content != null) oldMap[file.path] = old.content;
    }
    ctrl.next();
    const newFiles = files.map((f) => ({ path: f.path, content: f.code }));
    const report = evaluateDiff(newFiles, oldMap);
    const cfg = getDiffGuardConfig();
    ctrl.next();
    if (!report.ok && cfg.enabled) {
      state.pendingDiff[ts] = { files, report };
      state.busy = false;
      ctrl.stop();
      toast('Diff Guard: проверьте предупреждения перед коммитом', 'error');
      renderFeed();
      return;
    }
    await proceedCommit(ts, files, oldMap);
  } catch (err) {
    toast('Ошибка коммита: ' + (err.message || err), 'error');
    if (window.forgeShowError) window.forgeShowError(String(err.message || err));
  } finally {
    state.busy = false;
    ctrl.stop();
  }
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
  const title = makeCommitTitle(files.map((f) => 'Файл ' + f.path + ' обновлён').join('. '));
  const result = await commitEntries(files.map((f) => ({ path: f.path, content: f.code })), title);
  state.commits[ts] = { status: 'committed', sha: result.commitSha, snapshots, files };
  toast('Запушено: ' + files.length + ' файл(ов), коммит ' + String(result.commitSha).slice(0, 7), 'success');
  await updateArchitectureTree();
  await loadMemory(true);
  renderFeed();
}

async function updateArchitectureTree() {
  try {
    if (getConsoleState().toggles.autoArchTree === false) return;
    const memory = await getMemoryFiles();
    const arch = memory['ARCHITECTURE.md'] || '';
    const paths = await listAllPaths();
    const updated = syncArchitectureTree(arch, paths);
    if (updated !== arch) {
      await commitEntries([{ path: 'ARCHITECTURE.md', content: updated }], 'ForgeCore: обновление дерева файлов');
    }
  } catch (err) {
    toast('Не удалось обновить ARCHITECTURE.md: ' + (err.message || err), 'error');
  }
}

async function rollbackCommit(ts) {
  const commitState = state.commits[ts];
  if (!commitState || !commitState.snapshots || commitState.snapshots.length === 0) {
    toast('Нет снапшотов для отката', 'error');
    return;
  }
  if (state.busy) return;
  state.busy = true;
  const ctrl = startExecStatus(['Возвращаю файлы из снапшотов...', 'Коммичу откат...']);
  try {
    const entries = [];
    for (const snapId of commitState.snapshots) {
      const snap = await dbRollbackSnapshot(snapId);
      if (snap && snap.path) entries.push({ path: snap.path, content: snap.content });
    }
    if (entries.length === 0) throw new Error('Снапшоты пусты');
    const result = await commitEntries(entries, 'ForgeCore: откат коммита ' + String(commitState.sha || '').slice(0, 7));
    commitState.status = 'rolledback';
    commitState.rollbackSha = result.commitSha;
    toast('Откат выполнен, коммит ' + String(result.commitSha).slice(0, 7), 'success');
    await loadMemory(true);
    renderFeed();
  } catch (err) {
    toast('Ошибка отката: ' + (err.message || err), 'error');
  } finally {
    state.busy = false;
    ctrl.stop();
  }
}

// ===================== ЖИВОЙ СТАТУС С ТАЙМЕРОМ =====================

function startExecStatus(stages) {
  const bar = byId('execStatus');
  const textEl = byId('execStatusText');
  const timerEl = byId('execStatusTimer');
  let index = 0;
  const started = Date.now();
  if (bar) bar.hidden = false;
  if (textEl) textEl.textContent = stages[0] || 'Работаю...';
  if (timerEl) timerEl.textContent = '0с';
  const timer = setInterval(() => {
    if (timerEl) timerEl.textContent = Math.floor((Date.now() - started) / 1000) + 'с';
  }, 1000);
  return {
    next(label) {
      index += 1;
      const text = label || stages[index] || stages[stages.length - 1] || 'Работаю...';
      if (textEl) textEl.textContent = text;
    },
    setText(text) { if (textEl) textEl.textContent = text; },
    stop() {
      clearInterval(timer);
      if (timerEl) timerEl.textContent = Math.floor((Date.now() - started) / 1000) + 'с';
      if (bar) bar.hidden = true;
    }
  };
}

// ===================== ОТПРАВКА СООБЩЕНИЯ =====================

export async function handleSendCurrentMessage() {
  if (state.busy) {
    state.abortRequested = true;
    const textEl = byId('execStatusText');
    if (textEl) textEl.textContent = 'Останавливаю...';
    return;
  }
  const input = byId('messageInput');
  const text = input ? input.value.trim() : '';
  const room = state.activeRoom;
  const role = ROOM_OF_TAB[room] || 'direct';
  const attached = state.attached[role] || [];
  if (!text && attached.length === 0) { toast('Введите сообщение'); return; }
  if (!state.project) { toast('Сначала выберите проект', 'error'); return; }

  const session = await ensureSession(role);
  if (!session) { toast('Не удалось создать ветку чата', 'error'); return; }

  const userMsg = { role: 'user', content: text || '[прикреплены файлы без текста]', ts: Date.now() };
  await appendMessage(session.id, userMsg);
  if (input) input.value = '';
  state.attached[role] = [];
  renderAttachChips();
  renderFeed();
  updateForecast();

  state.busy = true;
  state.abortRequested = false;
  const sendLabel = byId('sendLabel');
  if (sendLabel) sendLabel.textContent = 'Стоп';
  const ctrl = startExecStatus(['⏳ Читаю карту проекта...', '⏳ Генерация ответа...', '⏳ Разбираю файлы...']);
  try {
    const memory = await loadMemory(false);
    let opts = { archText: memory.arch, devlogText: memory.devlog };

    if (role === 'technician') {
      let routed = [];
      try {
        const paths = await listAllPaths();
        routed = await routeFilesForTask(text, paths, memory.arch);
      } catch (err) { routed = []; }
      const seen = new Set(routed);
      const manual = [];
      for (const att of attached) {
        if (!seen.has(att.path)) { seen.add(att.path); manual.push(att); }
      }
      const repoFiles = [];
      for (const path of routed) {
        const got = await getFile(path);
        if (got) repoFiles.push({ path, content: got.content });
      }
      opts.files = repoFiles.concat(manual);
    }

    const params = getRoleParams(role);
    const history = (await currentMessages()).concat();
    const res = await roleChat(role, history, {
      ...opts,
      contextMessages: params.contextMessages,
      maxTokens: params.maxTokens
    });

    if (state.abortRequested) {
      toast('Генерация остановлена');
      return;
    }
    ctrl.next();
    const aiMsg = { role: 'assistant', content: res.text, ts: Date.now() };
    await appendMessage(session.id, aiMsg);
    try { await recordFromUsage(res.usage, { role, projectId: state.project.id }); } catch (err) { /* учёт опционален */ }
    renderFeed();
    updateExpensesDisplay();
  } catch (err) {
    const aiMsg = { role: 'assistant', content: '⚠ Ошибка: ' + (err.message || err), ts: Date.now() };
    await appendMessage(session.id, aiMsg);
    renderFeed();
    if (window.forgeShowError) window.forgeShowError(String(err.message || err));
  } finally {
    ctrl.stop();
    state.busy = false;
    if (sendLabel) sendLabel.textContent = 'Отправить';
  }
}

// ===================== ФАЙЛЫ: + ФАЙЛЫ =====================

function renderAttachChips() {
  let chips = byId('attachChips');
  const zone = byId('inputZone');
  if (!chips && zone) {
    chips = el('div', { id: 'attachChips', class: 'attach-chips' });
    zone.insertBefore(chips, zone.firstChild);
  }
  if (!chips) return;
  chips.innerHTML = '';
  const role = roleOfActive();
  const list = state.attached[role] || [];
  if (list.length === 0) { chips.hidden = true; return; }
  chips.hidden = false;
  for (const att of list) {
    const chip = el('span', { class: 'file-chip', text: att.path + ' ' });
    const remove = el('button', { class: 'chip-remove', type: 'button', 'aria-label': 'Убрать файл', text: '×' });
    remove.addEventListener('click', () => {
      state.attached[role] = (state.attached[role] || []).filter((a) => a.path !== att.path);
      renderAttachChips();
      updateForecast();
    });
    chip.appendChild(remove);
    chips.appendChild(chip);
  }
}

let repoPathCache = [];

async function openAttachModal() {
  const { modal, body } = ensureModal('attachModal', '📎 Прикрепить файлы');
  body.innerHTML = '';
  const search = el('input', { class: 'text-input', type: 'search', placeholder: 'Поиск по файлам репозитория...' });
  const listWrap = el('div', { class: 'attach-list' });
  const localInput = el('input', { type: 'file', multiple: '', accept: '.js,.ts,.html,.css,.json,.md,.yml,.yaml,.txt,.py' });
  const localLabel = el('label', { class: 'btn btn--ghost btn--compact', text: '📎 Добавить файл с телефона' });
  localLabel.appendChild(localInput);
  const confirm = el('button', { class: 'btn btn--primary', type: 'button', text: 'Прикрепить выбранные' });
  const note = el('div', { class: 'console-note', text: '' });
  body.appendChild(search);
  body.appendChild(listWrap);
  body.appendChild(localLabel);
  body.appendChild(note);
  body.appendChild(confirm);

  if (!isConfigured()) {
    note.textContent = 'GitHub не подключён: доступно только добавление файлов с телефона.';
  }
  if (repoPathCache.length === 0 && isConfigured()) {
    try { repoPathCache = await listAllPaths(); } catch (err) { repoPathCache = []; }
  }
  const selected = new Set();
  const renderList = () => {
    listWrap.innerHTML = '';
    const filter = search.value.trim().toLowerCase();
    const paths = repoPathCache.filter((p) => !filter || p.toLowerCase().includes(filter)).slice(0, 60);
    for (const path of paths) {
      const checkbox = el('input', { type: 'checkbox' });
      checkbox.checked = selected.has(path);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(path); else selected.delete(path);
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

  const localFiles = [];
  localInput.addEventListener('change', () => {
    localFiles.length = 0;
    for (const file of localInput.files || []) localFiles.push(file);
    note.textContent = 'С телефона выбрано файлов: ' + localFiles.length;
  });

  confirm.addEventListener('click', async () => {
    const role = roleOfActive();
    const bucket = state.attached[role] || (state.attached[role] = []);
    for (const path of selected) {
      if (bucket.some((a) => a.path === path)) continue;
      const got = await getFile(path);
      if (got) bucket.push({ path, content: got.content, source: 'repo' });
      else toast('Не удалось прочитать ' + path, 'error');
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
    toast('Прикреплено файлов: ' + bucket.length, 'success');
  });
  modal.hidden = false;
}

// ===================== ПРОГНОЗ СТОИМОСТИ И РАСХОДЫ =====================

function updateTariffUi() {
  const active = getActiveTariffName();
  for (const btn of document.querySelectorAll('.tariff-btn')) {
    const mapped = TARIFF_MAP[btn.dataset.tariff];
    btn.classList.toggle('tariff-btn--active', mapped === active);
  }
}

export function updateForecast() {
  const input = byId('messageInput');
  const amount = byId('forecastAmount');
  const currencyEl = byId('forecastCurrency');
  if (!amount || !currencyEl) return;
  const role = roleOfActive();
  const attached = state.attached[role] || [];
  const attachedText = attached.map((a) => String(a.content || '')).join('\n');
  const promptText = ((input && input.value) || '') + '\n' + attachedText;
  const historyTokens = estimateTokens(promptText) > 0 ? estimateTokens(promptText) * 2 : 0;
  const forecast = preflightCost({ role, promptText, historyTokens });
  amount.textContent = Number(forecast.totalInCurrency).toFixed(2);
  const cur = CURRENCIES[getCurrency()] || CURRENCIES.RUB;
  currencyEl.textContent = cur.symbol;
}

function updateExpensesDisplay() {
  const modeEl = byId('expenseMode');
  const sessionEl = byId('expenseSession');
  const totalEl = byId('expenseTotal');
  if (!state.project) {
    if (modeEl) modeEl.textContent = TARIFF_LABELS[getActiveTariffName()] || 'Эконом';
    if (sessionEl) sessionEl.textContent = '—';
    if (totalEl) totalEl.textContent = '—';
    return;
  }
  const role = roleOfActive();
  const expenses = getExpenses(state.project.id);
  const total = getTotalExpenses(state.project.id);
  const tariff = getTariffForRole(role);
  if (modeEl) modeEl.textContent = tariff.label + ' • ' + ROLE_LABELS[role];
  if (sessionEl) sessionEl.textContent = expenses[role] ? expenses[role].formatted : formatMoney(0, getCurrency());
  if (totalEl) totalEl.textContent = total.formatted;
}

// ===================== НОВЫЙ ЧАТ И СЖАТИЕ =====================

export async function openNewChatFlow() {
  if (!state.project) { toast('Сначала выберите проект', 'error'); return; }
  const { modal, body } = ensureModal('newChatModal', '＋ Новый чат');
  body.innerHTML = '';
  body.appendChild(el('p', { class: 'wizard-step__hint', text: 'Как начать новую ветку в комнате «' + ROLE_LABELS[roleOfActive()] + '»?' }));
  const cleanBtn = el('button', { class: 'btn btn--primary', type: 'button', text: '📄 Чистый лист (.md память)' });
  const carryBtn = el('button', { class: 'btn btn--ghost', type: 'button', text: '📋 Перенести выжимку итогов' });
  cleanBtn.addEventListener('click', async () => {
    modal.hidden = true;
    const role = roleOfActive();
    const session = await createSession(state.project.id, role);
    state.activeSessionId[role] = session.id;
    persist();
    await populateBranches(state.activeRoom);
    renderFeed();
    toast('Новая ветка: ' + session.name, 'success');
  });
  carryBtn.addEventListener('click', async () => {
    modal.hidden = true;
    const role = roleOfActive();
    const messages = await currentMessages();
    if (messages.length < 4) { toast('История слишком короткая для выжимки'); return; }
    state.busy = true;
    const ctrl = startExecStatus(['⏳ Сжимаю итоги ветки...']);
    try {
      const res = await summarizeSession(messages);
      const session = await createSession(state.project.id, role, 'Ветка с выжимкой');
      await appendMessage(session.id, { role: 'system', content: '🧹 Выжимка предыдущей ветки:\n' + res.summary, ts: Date.now() });
      state.activeSessionId[role] = session.id;
      persist();
      await populateBranches(state.activeRoom);
      renderFeed();
      toast('Новая ветка с выжимкой готова', 'success');
    } catch (err) {
      toast('Не удалось перенести выжимку: ' + (err.message || err), 'error');
    } finally {
      state.busy = false;
      ctrl.stop();
    }
  });
  body.appendChild(cleanBtn);
  body.appendChild(carryBtn);
  modal.hidden = false;
}

export async function compressCurrentHistory() {
  if (!state.project) { toast('Сначала выберите проект', 'error'); return; }
  const messages = await currentMessages();
  if (messages.length < 6) { toast('Сжимать пока нечего'); return; }
  if (state.busy) return;
  state.busy = true;
  const ctrl = startExecStatus(['⏳ Сжимаю историю...']);
  try {
    const res = await summarizeSession(messages);
    const sessionId = currentSessionId();
    await clearSession(sessionId);
    await appendMessage(sessionId, { role: 'system', content: '🧹 Сжатая история:\n' + res.summary, ts: Date.now() });
    renderFeed();
    toast('История сжата', 'success');
  } catch (err) {
    toast('Ошибка сжатия: ' + (err.message || err), 'error');
  } finally {
    state.busy = false;
    ctrl.stop();
  }
}

// ===================== ПАМЯТЬ, STRАНИЦА GITHUB, ВКЛАДКИ =====================

export async function openMemoryViewer(path) {
  const { modal, body } = ensureModal('memoryModal', path);
  body.innerHTML = '';
  if (!state.project) {
    body.appendChild(el('div', { class: 'empty-state', text: 'Проект не выбран — память недоступна.' }));
    modal.hidden = false;
    return;
  }
  body.appendChild(el('div', { class: 'console-note', text: 'Загружаю ' + path + '...' }));
  modal.hidden = false;
  try {
    const file = await getFile(path);
    if (!file) {
      body.innerHTML = '';
      body.appendChild(el('div', { class: 'empty-state', text: 'Файл ' + path + ' ещё не создан.' }));
      return;
    }
    body.innerHTML = '';
    const pre = el('pre', { class: 'memory-pre' });
    pre.textContent = file.content;
    const copyBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '📋 Копировать' });
    copyBtn.addEventListener('click', async () => {
      const ok = await copyToClipboard(file.content);
      toast(ok ? 'Скопировано' : 'Не удалось скопировать', ok ? 'success' : 'error');
    });
    body.appendChild(copyBtn);
    body.appendChild(pre);
  } catch (err) {
    body.innerHTML = '';
    body.appendChild(el('div', { class: 'empty-state', text: 'Ошибка: ' + (err.message || err) }));
  }
}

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

let uiBound = false;

export async function initChatUI() {
  initEconomy();
  if (!uiBound) {
    uiBound = true;
    for (const tabId of ['roomTheoretic', 'roomTechnic', 'roomDirect']) {
      const btn = byId(tabId);
      if (btn) btn.addEventListener('click', () => switchRoom(btn.dataset.room));
    }
    const branchSelect = byId('branchSelect');
    if (branchSelect) {
      branchSelect.addEventListener('change', async () => {
        if (!state.project || !branchSelect.value) return;
        const role = roleOfActive();
        try {
          await switchSession(state.project.id, branchSelect.value);
          state.activeSessionId[role] = branchSelect.value;
          persist();
          renderFeed();
        } catch (err) {
          toast('Не удалось переключить ветку', 'error');
        }
      });
    }
    const newChatBtn = byId('btnNewChat');
    if (newChatBtn) newChatBtn.addEventListener('click', openNewChatFlow);
    injectControlExtras();

    const sendBtn = byId('btnSend');
    if (sendBtn) sendBtn.addEventListener('click', handleSendCurrentMessage);
    const attachBtn = byId('btnAttachFiles');
    if (attachBtn) attachBtn.addEventListener('click', openAttachModal);
    const expandBtn = byId('btnExpandInput');
    if (expandBtn) {
      expandBtn.addEventListener('click', () => {
        const zone = byId('inputZone');
        if (zone) zone.classList.toggle('input-zone--expanded');
      });
    }
    const input = byId('messageInput');
    if (input) input.addEventListener('input', updateForecast);

    for (const btn of document.querySelectorAll('.tariff-btn')) {
      btn.addEventListener('click', () => {
        const mapped = TARIFF_MAP[btn.dataset.tariff];
        if (!mapped) return;
        setActiveTariff(mapped);
        setRoleTariff(roleOfActive(), mapped);
        updateTariffUi();
        updateForecast();
        updateExpensesDisplay();
        toast('Тариф: ' + (TARIFF_LABELS[mapped] || mapped));
      });
    }

    const jumpUp = byId('btnJumpUp');
    const jumpDown = byId('btnJumpDown');
    const feed = () => byId('chatFeed');
    if (jumpUp) jumpUp.addEventListener('click', () => { const f = feed(); if (f) f.scrollTop = 0; });
    if (jumpDown) jumpDown.addEventListener('click', () => { const f = feed(); if (f) f.scrollTop = f.scrollHeight; });

    const wizardBtn = byId('btnStartWizard');
    if (wizardBtn) {
      wizardBtn.addEventListener('click', () => {
        const wizard = byId('wizardModal');
        if (wizard) wizard.hidden = false;
      });
    }
    const archBtn = byId('btnArchMemory');
    const devlogBtn = byId('btnDevlogMemory');
    if (archBtn) archBtn.addEventListener('click', () => openMemoryViewer('ARCHITECTURE.md'));
    if (devlogBtn) devlogBtn.addEventListener('click', () => openMemoryViewer('DEVLOG.md'));
    const pagesBtn = byId('btnGithubPages');
    if (pagesBtn) {
      pagesBtn.addEventListener('click', () => {
        if (!state.project) { toast('Проект не выбран'); return; }
        const url = 'https://' + state.project.owner + '.github.io/' + state.project.repo + '/';
        window.open(url, '_blank');
      });
    }
  }
  await refreshChatProject();
  renderAttachChips();
  updateTariffUi();
  updateForecast();
  updateExpensesDisplay();
  return true;
}

function injectControlExtras() {
  const panel = byId('chatControlPanel');
  if (!panel || byId('btnCompressHistory')) return;
  const row = el('div', { class: 'chat-controls__row' });
  const compressBtn = el('button', { id: 'btnCompressHistory', class: 'btn btn--ghost btn--compact', type: 'button', text: '🧹 Сжать историю' });
  compressBtn.addEventListener('click', compressCurrentHistory);
  const roomConsoleBtn = el('button', { id: 'btnRoomConsole', class: 'btn btn--ghost btn--compact', type: 'button', text: '🎛 Пульт чата', title: 'Пульт ИИ для активного чата' });
  roomConsoleBtn.addEventListener('click', () => {
    const selector = byId('consoleRoleSelector');
    if (selector) {
      selector.value = roleOfActive();
      selector.dispatchEvent(new Event('change'));
    }
    openConsole();
  });
  row.appendChild(compressBtn);
  row.appendChild(roomConsoleBtn);
  panel.appendChild(row);
}
