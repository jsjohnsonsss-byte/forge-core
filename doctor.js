/* ============================================================
   ForgeCore — doctor.js (ШАГ 7): вкладка «Доктор» как живой чат.
   Изолированная история, улики из GitHub, вставка ошибки с экрана,
   рецепт Технику и авто-патч с публикацией прямо из окна Доктора.
   ============================================================ */

import { copyToClipboard } from './net.js';
import {
  createSession, listSessions, getActiveSession, appendMessage,
  clearSession, saveSnapshot, getActiveProject, getActiveKeyProfile
} from './db.js';
import {
  configureGithub, isConfigured, getFile, listAllPaths, commitEntries,
  getMemoryFiles, fetchLatestFailedRunDiagnostics
} from './github.js';
import { chatCompletion, buildSystemPrompt, summarizeSession, getAiSettings } from './ai.js';
import {
  extractRecipe, parseFilesFromResponse, stripFencedCode, makeCommitTitle, countCodeLines
} from './parser.js';
import { getRoleParams } from './settings-ui.js';
import { recordFromUsage, getExpenses, formatMoney } from './economy.js';
import { switchTab } from './chat-ui.js';

const DOCTOR_ROOM = 'doctor';
const state = {
  project: null,
  sessionId: null,
  messages: [],
  evidence: '',
  busy: false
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

// ===================== КОНТЕКСТ И СЕССИЯ =====================

export async function refreshDoctorContext() {
  state.project = await getActiveProject();
  if (!state.project) {
    state.sessionId = null;
    state.messages = [];
    renderDoctorFeed();
    updateDoctorExpense();
    return;
  }
  const key = await getActiveKeyProfile();
  configureGithub({
    owner: state.project.owner,
    repo: state.project.repo,
    branch: state.project.branch || 'main',
    token: key && key.githubToken ? key.githubToken : ''
  });
  let session = await getActiveSession(state.project.id, DOCTOR_ROOM);
  if (!session) session = await createSession(state.project.id, DOCTOR_ROOM);
  state.sessionId = session.id;
  state.messages = Array.isArray(session.messages) ? session.messages.slice() : [];
  renderDoctorFeed();
  updateDoctorExpense();
}

async function persistMessage(message) {
  state.messages.push(message);
  if (state.project && state.sessionId) {
    try { await appendMessage(state.sessionId, message); } catch (err) { /* память опциональна */ }
  }
}

// ===================== РЕНДЕР ЛЕНТЫ ДОКТОРА =====================

function renderDoctorFeed() {
  const feed = byId('doctorFeed');
  if (!feed) return;
  feed.innerHTML = '';
  if (state.messages.length === 0) {
    feed.appendChild(el('div', { class: 'msg msg--ai' }, [
      el('div', { class: 'msg__meta', text: 'Доктор' }),
      el('p', { text: 'Опишите проблему: ошибку, стек-трейс или что именно сломалось. Я соберу улики, поставлю диагноз и подготовлю рецепт лечения для Техника.' })
    ]));
    return;
  }
  for (const msg of state.messages) {
    feed.appendChild(renderDoctorMessage(msg));
  }
  requestAnimationFrame(() => { feed.scrollTop = feed.scrollHeight; });
}

function renderDoctorMessage(msg) {
  const isUser = msg.role === 'user';
  const wrap = el('div', { class: isUser ? 'msg msg--user' : 'msg msg--ai' });
  wrap.appendChild(el('div', { class: 'msg__meta', text: (isUser ? 'Вы' : 'Доктор') + ' • ' + new Date(msg.ts || Date.now()).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) }));
  const content = String(msg.content || '');
  const files = parseFilesFromResponse(content);
  const prose = stripFencedCode(content).trim();
  const body = el('div', { class: 'msg__body' });
  body.textContent = files.length > 0 && prose ? prose : content;
  wrap.appendChild(body);

  const actions = el('div', { class: 'preview-card__actions' });
  const copyBtn = el('button', { class: 'btn btn--ghost btn--compact', type: 'button', text: '📋 Копировать' });
  copyBtn.addEventListener('click', async () => {
    const ok = await copyToClipboard(content);
    toast(ok ? 'Скопировано' : 'Не удалось скопировать', ok ? 'success' : 'error');
  });
  actions.appendChild(copyBtn);
  wrap.appendChild(actions);

  if (!isUser) {
    const recipe = extractRecipe(content);
    if (recipe) {
      const passBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: 'Передать рецепт Технику ➔' });
      passBtn.addEventListener('click', () => passRecipeToTechnician(recipe));
      wrap.appendChild(passBtn);
    }
    const settings = getAiSettings();
    if (settings.toggles && settings.toggles.doctorAutoPatch && files.length > 0) {
      wrap.appendChild(renderPatchCard(files));
    }
  }
  return wrap;
}

function renderPatchCard(files) {
  const card = el('div', { class: 'preview-card' });
  card.appendChild(el('span', { class: 'preview-card__title', text: '🩹 Авто-патч: ' + files.length + ' файл(ов)' }));
  for (const file of files) {
    card.appendChild(el('span', { class: 'preview-card__meta', text: file.path + ' • ' + countCodeLines(file.code) + ' строк' }));
  }
  const pushBtn = el('button', { class: 'btn btn--primary btn--compact', type: 'button', text: '🚀 Запушить патч в GitHub' });
  pushBtn.addEventListener('click', () => applyPatchFromDoctor(files));
  card.appendChild(pushBtn);
  return card;
}

async function applyPatchFromDoctor(files) {
  if (!state.project || !isConfigured()) {
    toast('GitHub не подключён', 'error');
    return;
  }
  if (state.busy) return;
  state.busy = true;
  const status = byId('doctorStatus');
  const statusText = byId('doctorStatusText');
  if (status) status.hidden = false;
  if (statusText) statusText.textContent = '🩹 Применяю патч...';
  try {
    for (const file of files) {
      const old = await getFile(file.path);
      if (old && old.content != null) {
        await saveSnapshot(state.project.id, file.path, old.content);
      }
    }
    const result = await commitEntries(
      files.map((f) => ({ path: f.path, content: f.code })),
      makeCommitTitle('Исправление от Доктора: ' + files.map((f) => f.path).join(', '))
    );
    toast('Патч запушен, коммит ' + String(result.commitSha).slice(0, 7), 'success');
  } catch (err) {
    toast('Ошибка патча: ' + (err.message || err), 'error');
    if (window.forgeShowError) window.forgeShowError(String(err.message || err));
  } finally {
    state.busy = false;
    if (status) status.hidden = true;
  }
}

// ===================== СТАТУС С ТАЙМЕРОМ =====================

function startDoctorStatus(text) {
  const bar = byId('doctorStatus');
  const textEl = byId('doctorStatusText');
  const started = Date.now();
  if (bar) bar.hidden = false;
  if (textEl) textEl.textContent = text;
  const timer = setInterval(() => {
    if (textEl) textEl.textContent = text + ' ' + Math.floor((Date.now() - started) / 1000) + 'с';
  }, 1000);
  return {
    setText(nextText) { text = nextText; if (textEl) textEl.textContent = nextText; },
    stop() { clearInterval(timer); if (bar) bar.hidden = true; }
  };
}

// ===================== ОТПРАВКА СООБЩЕНИЯ ДОКТОРУ =====================

export async function sendDoctorMessage() {
  const input = byId('doctorInput');
  const text = input ? input.value.trim() : '';
  if (!text && !state.evidence) { toast('Опишите симптомы или вставьте ошибку'); return; }
  if (state.busy) return;
  state.busy = true;
  const ctrl = startDoctorStatus('🔬 Диагностика...');
  try {
    const userMsg = { role: 'user', content: text || 'Разберите приложенные улики', ts: Date.now() };
    await persistMessage(userMsg);
    if (input) input.value = '';
    renderDoctorFeed();

    const params = getRoleParams('doctor');
    const system = buildSystemPrompt('doctor', { evidence: state.evidence || '' });
    const windowMessages = state.messages.slice(-Math.max(4, params.contextMessages || 8));
    const messages = [{ role: 'system', content: system }].concat(
      windowMessages.map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content }))
    );
    ctrl.setText('🧠 Ставлю диагноз...');
    const res = await chatCompletion('doctor', messages, { maxTokens: params.maxTokens });
    const aiMsg = { role: 'assistant', content: res.text, ts: Date.now() };
    await persistMessage(aiMsg);
    try { await recordFromUsage(res.usage, { role: DOCTOR_ROOM, projectId: state.project ? state.project.id : null }); } catch (err) { /* опционально */ }
    renderDoctorFeed();
    updateDoctorExpense();
  } catch (err) {
    const errMsg = { role: 'assistant', content: '⚠ Ошибка диагностики: ' + (err.message || err), ts: Date.now() };
    await persistMessage(errMsg);
    renderDoctorFeed();
    if (window.forgeShowError) window.forgeShowError(String(err.message || err));
  } finally {
    state.busy = false;
    ctrl.stop();
  }
}

// ===================== УЛИКИ ИЗ GITHUB =====================

export async function pullEvidence() {
  if (!state.project || !isConfigured()) {
    toast('Сначала подключите проект и GitHub', 'error');
    return;
  }
  if (state.busy) return;
  state.busy = true;
  const ctrl = startDoctorStatus('📥 Подтягиваю улики из GitHub...');
  try {
    const diagnostics = await fetchLatestFailedRunDiagnostics();
    const memory = await getMemoryFiles();
    const parts = [];
    if (diagnostics && diagnostics.text) {
      parts.push('=== ДИАГНОСТИКА GITHUB ACTIONS ===\n' + diagnostics.text);
    } else {
      parts.push('=== GITHUB ACTIONS ===\nУпавших запусков не обнаружено.');
    }
    if (memory['ARCHITECTURE.md']) {
      parts.push('=== ARCHITECTURE.md ===\n' + memory['ARCHITECTURE.md']);
    }
    state.evidence = parts.join('\n\n').slice(0, 24000);
    const preview = state.evidence.length > 600 ? state.evidence.slice(0, 600) + '…' : state.evidence;
    await persistMessage({
      role: 'system',
      content: '📥 Улии из GitHub загружены:\n' + preview,
      ts: Date.now()
    });
    renderDoctorFeed();
    toast('Улии загружены: ' + state.evidence.length + ' симв.', 'success');
  } catch (err) {
    toast('Не удалось загрузить улики: ' + (err.message || err), 'error');
  } finally {
    state.busy = false;
    ctrl.stop();
  }
}

// ===================== ВСТАВКА ОШИБКИ С ЭКРАНА =====================

function extractMentionedPaths(text) {
  const matches = String(text || '').match(/(?:[\w.@-]+\/)*[\w.-]+\.[a-z0-9]{1,6}/gi) || [];
  const seen = new Set();
  const result = [];
  for (const raw of matches) {
    const path = raw.replace(/^[<"'`(]+|[<"'`)]+$/g, '');
    if (seen.has(path)) continue;
    if (!/\.[a-z0-9]{1,6}$/i.test(path)) continue;
    seen.add(path);
    result.push(path);
    if (result.length >= 5) break;
  }
  return result;
}

export async function pasteErrorFromClipboard() {
  let text = '';
  try {
    if (navigator.clipboard && navigator.clipboard.readText) {
      text = await navigator.clipboard.readText();
    }
  } catch (err) {
    text = '';
  }
  text = (text || '').trim() || (window.prompt('Вставьте текст ошибки с экрана:') || '').trim();
  if (!text) { toast('Текст ошибки не получен'); return; }
  if (state.busy) return;
  state.busy = true;
  const ctrl = startDoctorStatus('📋 Читаю ошибку с экрана...');
  try {
    state.evidence = (state.evidence ? state.evidence + '\n\n' : '') + '=== ОШИБКА С ЭКРАНА ===\n' + text;
    await persistMessage({ role: 'user', content: '🔴 Ошибка с экрана:\n' + text.slice(0, 4000), ts: Date.now() });

    const mentioned = extractMentionedPaths(text);
    let pulled = 0;
    if (mentioned.length > 0 && isConfigured()) {
      ctrl.setText('🔎 Тяну упомянутые файлы из репозитория...');
      for (const path of mentioned.slice(0, 3)) {
        const file = await getFile(path);
        if (file) {
          state.evidence += '\n\n=== ФАЙЛ ' + path + ' ===\n' + file.content.slice(0, 8000);
          pulled += 1;
        }
      }
    }
    if (pulled > 0) {
      await persistMessage({ role: 'system', content: '🔎 Автоматически подтянуты файлы: ' + mentioned.slice(0, pulled).join(', '), ts: Date.now() });
    }
    renderDoctorFeed();
    toast(pulled > 0 ? 'Ошибка добавлена, файлов подтянуто: ' + pulled : 'Ошибка добавлена в чат Доктора', 'success');
  } catch (err) {
    toast('Не удалось обработать ошибку: ' + (err.message || err), 'error');
  } finally {
    state.busy = false;
    ctrl.stop();
  }
}

// ===================== ПЕРЕДАЧА РЕЦЕПТА ТЕХНИКУ =====================

export async function passRecipeToTechnician(recipeText) {
  const text = String(recipeText || '').trim() || 'Выполните лечение по последнему рецепту Доктора.';
  switchTab('chat');
  const technicTab = byId('roomTechnic');
  if (technicTab) technicTab.click();
  const input = byId('messageInput');
  if (input) {
    input.value = text;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  toast('Рецепт вставлен в поле ввода Техника — проверьте и нажмите «Отправить»');
}

// ===================== СЖАТИЕ, НОВЫЙ ЧАТ, ФАЙЛЫ =====================

export async function compressDoctorHistory() {
  if (state.messages.length < 6) { toast('Сжимать пока нечего'); return; }
  if (state.busy) return;
  state.busy = true;
  const ctrl = startDoctorStatus('🧹 Сжимаю историю Доктора...');
  try {
    const res = await summarizeSession(state.messages);
    state.messages = [];
    if (state.project && state.sessionId) {
      await clearSession(state.sessionId);
      await appendMessage(state.sessionId, { role: 'system', content: '🧹 Сжатая история Доктора:\n' + res.summary, ts: Date.now() });
    }
    state.messages.push({ role: 'system', content: '🧹 Сжатая история Доктора:\n' + res.summary, ts: Date.now() });
    renderDoctorFeed();
    toast('История Доктора сжата', 'success');
  } catch (err) {
    toast('Ошибка сжатия: ' + (err.message || err), 'error');
  } finally {
    state.busy = false;
    ctrl.stop();
  }
}

export async function newDoctorChat() {
  if (!state.project) { toast('Сначала выберите проект', 'error'); return; }
  const session = await createSession(state.project.id, DOCTOR_ROOM, 'Диагностика ' + new Date().toLocaleDateString('ru-RU'));
  state.sessionId = session.id;
  state.messages = [];
  state.evidence = '';
  renderDoctorFeed();
  toast('Новый чат Доктора: ' + session.name, 'success');
}

export function attachDoctorLocalFiles() {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = '';
  input.accept = '.log,.txt,.json,.yml,.yaml,.md,.js,.html';
  input.style.position = 'fixed';
  input.style.left = '-9999px';
  document.body.appendChild(input);
  input.addEventListener('change', async () => {
    for (const file of input.files || []) {
      try {
        const text = await file.text();
        state.evidence = (state.evidence ? state.evidence + '\n\n' : '') + '=== ФАЙЛ ' + file.name + ' ===\n' + text.slice(0, 12000);
        await persistMessage({ role: 'system', content: '📎 Прикреплён файл: ' + file.name + ' (' + text.length + ' симв.)', ts: Date.now() });
      } catch (err) {
        toast('Не удалось прочитать ' + file.name, 'error');
      }
    }
    document.body.removeChild(input);
    renderDoctorFeed();
  }, { once: true });
  input.click();
}

function updateDoctorExpense() {
  const chip = byId('doctorExpense');
  if (!chip) return;
  if (!state.project) { chip.textContent = 'Доктор: —'; return; }
  const expenses = getExpenses(state.project.id);
  chip.textContent = 'Доктор: ' + (expenses.doctor ? expenses.doctor.formatted : formatMoney(0));
}

// ===================== ИНИЦИАЛИЗАЦИЯ =====================

let doctorBound = false;

export async function initDoctorUI() {
  const header = document.querySelector('#screenDoctor .screen-header__actions');
  if (header && !byId('btnDoctorNewChat')) {
    const newChatBtn = el('button', { id: 'btnDoctorNewChat', class: 'btn btn--ghost btn--compact', type: 'button', text: '+ Новый чат' });
    newChatBtn.addEventListener('click', newDoctorChat);
    const compressBtn = el('button', { id: 'btnDoctorCompress', class: 'btn btn--ghost btn--compact', type: 'button', text: '🧹 Сжать' });
    compressBtn.addEventListener('click', compressDoctorHistory);
    const attachBtn = el('button', { id: 'btnDoctorAttach', class: 'btn btn--ghost btn--compact', type: 'button', text: '+ Файлы' });
    attachBtn.addEventListener('click', attachDoctorLocalFiles);
    const pasteBtn = el('button', { id: 'btnDoctorPasteError', class: 'btn btn--ghost btn--compact', type: 'button', text: '📋 Вставить ошибку с экрана' });
    pasteBtn.addEventListener('click', pasteErrorFromClipboard);
    const expenseChip = el('span', { id: 'doctorExpense', class: 'console-note', text: 'Доктор: —' });
    header.appendChild(newChatBtn);
    header.appendChild(compressBtn);
    header.appendChild(attachBtn);
    header.appendChild(pasteBtn);
    header.appendChild(expenseChip);
  }

  if (!doctorBound) {
    doctorBound = true;
    const sendBtn = byId('btnDoctorSend');
    if (sendBtn) sendBtn.addEventListener('click', sendDoctorMessage);
    const pullBtn = byId('btnPullEvidence');
    if (pullBtn) pullBtn.addEventListener('click', pullEvidence);
    const passBtn = byId('btnPassRecipe');
    if (passBtn) {
      passBtn.addEventListener('click', () => {
        const last = [...state.messages].reverse().find((m) => m.role === 'assistant');
        const recipe = last ? (extractRecipe(last.content) || last.content) : '';
        if (!recipe) { toast('Рецепта ещё нет — сначала проведите диагностику'); return; }
        passRecipeToTechnician(recipe);
      });
    }
    const doctorInput = byId('doctorInput');
    if (doctorInput) {
      doctorInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          sendDoctorMessage();
        }
      });
    }
  }

  await refreshDoctorContext();
  return true;
}
