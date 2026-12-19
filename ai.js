/* ============================================================
   ForgeCore — ai.js (FIX 2): мульти-ролевой AI-шлюз.
   Chat Completions API через universalFetch. 5 ролей с индивидуальными
   моделями и шлюзами, 4 режима системных промптов, скользящее окно
   «Анти-хлам», сжатие сессий, защита от ошибок API и честный ping().
   FIX: max_tokens передаётся в API ровно тем числом, что задал
   пользователь — без потолка 32768.
   ============================================================ */

import { universalFetch, redactSecrets } from './net.js';

export const ROLES = ['theorist', 'technician', 'direct', 'router', 'doctor'];

export const ROLE_LABELS = {
  theorist: 'Теоретик',
  technician: 'Техник',
  direct: 'Прывor Прямой режим',
  router: 'Маршрутизатор',
  doctor: 'Доктор'
};

const STORAGE_KEY = 'forgecore-ai-usage-v1';
const DEFAULT_MAX_TOKENS = 2048;

const DEFAULT_SETTINGS = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  fallbackModel: 'gpt-4o-mini',
  models: { theorist: '', technician: '', direct: '', router: '', doctor: '' },
  params: { temperature: 0.7, topP: 1, maxTokens: DEFAULT_MAX_TOKENS, contextMessages: 24 },
  toggles: {
    includeReasoning: false,
    directUseProjectContext: true,
    doctorAutoPatch: false
  }
};

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

function mergeDeep(base, extra) {
  const out = clone(base);
  if (!extra || typeof extra !== 'object') return out;
  for (const key of Object.keys(extra)) {
    const val = extra[key];
    if (val == null) continue; // пустые поля молча подставляют дефолт, без блокировок
    if (typeof val === 'object' && !Array.isArray(val) && typeof out[key] === 'object' && out[key] !== null) {
      out[key] = mergeDeep(out[key], val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

let settings = clone(DEFAULT_SETTINGS);
let usage = loadUsage();

// ===================== НАСТРОЙКИ И РОЛИ =====================

export function setAiProfile(profile) {
  settings = mergeDeep(settings, profile);
  return getAiSettings();
}

export function getAiSettings() {
  return clone(settings);
}

/** Гарантированно возвращает положительное округлённое число max_tokens — без верхнего потолка. */
function normalizeMaxTokens(value, fallback) {
  const num = Number(value);
  if (Number.isFinite(num) && num > 0) return Math.round(num);
  return fallback > 0 ? fallback : DEFAULT_MAX_TOKENS;
}

export function getRoleConfig(role) {
  const key = ROLES.indexOf(role) >= 0 ? role : 'direct';
  const model = String(settings.models[key] || '').trim() || settings.fallbackModel;
  return {
    role: key,
    label: ROLE_LABELS[key],
    model: model,
    baseUrl: String(settings.baseUrl || DEFAULT_SETTINGS.baseUrl).replace(/\/+$/, ''),
    apiKey: settings.apiKey,
    params: clone(settings.params),
    toggles: clone(settings.toggles)
  };
}

// ===================== ЗАЩИТА ОТ ОШИБОК API =====================

const REASONING_RE = /(flash-1017|reasoner|thinking|deepseek-r1|(^|[^a-z0-9])r1([^a-z0-9]|$)|(^|[^a-z0-9])o[13]([^a-z0-9]|$))/i;

export function isReasoningModel(model) {
  return REASONING_RE.test(String(model || ''));
}

/** Собирает тело запроса: рассуждающие модели не принимают temperature; max_tokens — без верхнего лимита. */
export function sanitizeParamsForModel(model, params) {
  const p = params || {};
  const out = {};
  if (p.temperature != null) out.temperature = p.temperature;
  if (p.topP != null) out.top_p = p.topP;
  if (isReasoningModel(model)) delete out.temperature;
  if (p.maxTokens != null) out.max_tokens = normalizeMaxTokens(p.maxTokens, DEFAULT_MAX_TOKENS);
  return out;
}

function chatEndpoint(baseUrl) {
  const base = String(baseUrl || DEFAULT_SETTINGS.baseUrl).replace(/\/+$/, '');
  return /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
}

function apiErrorFrom(res, cfg) {
  let detail = '';
  const data = res && res.data;
  if (data && data.error && data.error.message) detail = String(data.error.message);
  else if (typeof res.text === 'string' && res.text) detail = res.text.slice(0, 300);
  const err = new Error('AI API [' + cfg.label + '] HTTP ' + res.status + ': ' + (detail || 'пустой ответ'));
  err.status = res.status;
  return err;
}

export function estimateTokens(text) {
  return Math.ceil(String(text == null ? '' : text).length / 4);
}

/** Извлекает ответ из message.content и message.reasoning_content (при тумблере или пустом content). */
export function extractAnswer(data, toggles) {
  const t = toggles || {};
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const msg = choice && choice.message ? choice.message : {};
  let text = msg.content == null ? '' : String(msg.content).trim();
  let reasoning = msg.reasoning_content == null ? '' : String(msg.reasoning_content).trim();
  if (!text && reasoning) {
    text = reasoning;
  } else if (t.includeReasoning && reasoning) {
    text = text ? text + '\n\n' + reasoning : reasoning;
  }
  return { text: text, reasoning: reasoning };
}

// ===================== УЧЁТ ТОКЕНОВ ПО РОЛЯМ =====================

function loadUsage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    return {};
  }
}

function saveUsage() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(usage)); } catch (err) { /* приватный режим */ }
}

function recordUsage(role, usageInfo, messages, answerText) {
  const entry = usage[role] || (usage[role] = { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  entry.requests += 1;
  if (usageInfo && typeof usageInfo === 'object') {
    const prompt = Number(usageInfo.prompt_tokens) || 0;
    const completion = Number(usageInfo.completion_tokens) || 0;
    entry.promptTokens += prompt;
    entry.completionTokens += completion;
    entry.totalTokens += Number(usageInfo.total_tokens) || (prompt + completion);
  } else {
    const promptChars = messages.reduce(function (sum, m) { return sum + String(m.content || '').length; }, 0);
    entry.promptTokens += estimateTokens(promptChars);
    entry.completionTokens += estimateTokens(answerText);
    entry.totalTokens = entry.promptTokens + entry.completionTokens;
  }
  saveUsage();
}

function emptyUsage() {
  return { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

export function getRoleUsage(role) {
  return Object.assign(emptyUsage(), usage[role] || {});
}

export function getAllUsage() {
  return clone(usage);
}

export function resetUsage(role) {
  if (role) delete usage[role];
  else usage = {};
  saveUsage();
  return getAllUsage();
}

// ===================== СИСТЕМНЫЕ ПРОМПТЫ 4 РЕЖИМОВ =====================

export function formatFilesForPrompt(files) {
  const list = (Array.isArray(files) ? files : [])
    .filter(function (f) { return f && f.path && f.content != null; })
    .slice(0, 12);
  if (list.length === 0) return '';
  const parts = list.map(function (f) { return '--- файл: ' + f.path + ' ---\n' + String(f.content).slice(0, 12000); });
  return '=== ФАЙЛЫ ПРОЕКТА (истина; менять только по задаче) ===\n' + parts.join('\n\n') + '\n=== КОНЕЦ ФАЙЛОВ ===';
}

function formatEvidenceForPrompt(evidence) {
  if (!evidence) return '';
  if (typeof evidence === 'string') return String(evidence).slice(0, 12000);
  try { return JSON.stringify(evidence).slice(0, 12000); } catch (err) { return String(evidence).slice(0, 12000); }
}

export function buildSystemPrompt(role, opts) {
  const options = opts || {};
  const archText = options.archText ? String(options.archText) : '';
  const devlogText = options.devlogText ? String(options.devlogText) : '';

  if (role === 'theorist') {
    const lines = [
      'Ты — Теоретик проекта ForgeCore. Общайся с пользователем простым человеческим языком, без кода.',
      'Твоя задача: расспросить пользователя, уточнить идею и собрать требования.',
      'Ты видишь только идею пользователя и файл ARCHITECTURE.md — тяжёлого кода у тебя нет, и это нормально.',
      'Задавай по одному-два коротких уточняющих вопроса за ответ. Не начинай работу, пока идея не ясна.',
      'Когда требования собраны, оформи итог в блок, который начинается со строки "=== ТЗ ДЛЯ ТЕХНИКА ===".',
      'Внутри блока: цель проекта, список задач, требования к файлам, критерии приёмки.',
      'ТЗ должно быть достаточно подробным, чтобы Техник выполнил работу без дополнительных вопросов.',
      'Пиши по-русски, дружелюбно и структурно.'
    ];
    if (archText) {
      lines.push('');
      lines.push('=== ARCHITECTURE.md (контекст проекта) ===');
      lines.push(archText.slice(0, 12000));
    }
    return lines.join('\n');
  }

  if (role === 'technician') {
    const lines = [
      'Ты — Техник проекта ForgeCore: пишешь код и правишь файлы.',
      'Ты получаешь задачу от пользователя или готовое ТЗ Теоретика (блок "=== ТЗ ДЛЯ ТЕХНИКА ===").',
      'Отвечай естественным языком: сначала краткая сводка — что сделано и почему. Без длинных лекций.',
      'Каждый новый или изменённый файл оформляй отдельным блоком ровно из ЧЕТЫРЁХ обратных кавычек, с путём файла сразу после языка:',
      '````js:src/app.js',
      '// полное содержимое файла целиком',
      '````',
      'Правила блоков:',
      '- путь указывай через двоеточие после языка: ````css:styles.css, ````md:README.md;',
      '- внутри блока — весь файл от первой до последней строки, без сокращений и без "// остальной код без изменений";',
      '- никогда не используй заглушки вроде "...": если файл большой — пиши его полностью.',
      'Если задача непонятна — задай уточняющий вопрос и файлы не создавай.'
    ];
    const filesBlock = formatFilesForPrompt(options.files);
    if (archText) {
      lines.push('');
      lines.push('=== ARCHITECTURE.md ===');
      lines.push(archText.slice(0, 8000));
    }
    if (filesBlock) {
      lines.push('');
      lines.push(filesBlock);
    }
    return lines.join('\n');
  }

  if (role === 'direct') {
    const lines = [
      'Ты — обычный AI-ассистент в прямом чате ForgeCore.',
      'Отвечай как полноценная модель в чате на сайте: код, объяснения, идеи — по запросу пользователя, без ограничений по ролям.'
    ];
    if (settings.toggles.directUseProjectContext && (archText || devlogText)) {
      lines.push('Контекст проекта (используй как справку, не упоминай, что видишь эти файлы):');
      if (archText) {
        lines.push('=== ARCHITECTURE.md ===');
        lines.push(archText.slice(0, 8000));
      }
      if (devlogText) {
        lines.push('=== DEVLOG.md ===');
        lines.push(devlogText.slice(0, 4000));
      }
    }
    return lines.join('\n');
  }

  if (role === 'doctor') {
    const lines = [
      'Ты — Доктор проекта ForgeCore: живой диагност в чате.',
      'Пользователь приносит улики: текст ошибок, логи, содержимое .github/workflows/*.yml, package.json, стек-трейсы.',
      'Разбери улики и объясни причину поломки простым языком: что сломалось, почему и что с этим делать.',
      'Когда диагноз готов, оформи план лечения в блок, начинающийся со строки "=== РЕЦЕПТ ДЛЯ ТЕХНИКА ===": пошаговые правки с указанием файлов.',
      'Если улик мало — задай уточняющий вопрос или попроси нажать кнопку "Подтянуть улики из GitHub".'
    ];
    if (settings.toggles.doctorAutoPatch) {
      lines.push('Тумблер авто-патча включён: вместе с рецептом можешь сразу выдать исправленный файл блоком из четырёх обратных кавычек с путём (пример: ````js:src/app.js).');
    }
    const evidence = formatEvidenceForPrompt(options.evidence);
    if (evidence) {
      lines.push('');
      lines.push('=== УЛИКИ (сырые данные с устройства и GitHub) ===');
      lines.push(evidence);
    }
    return lines.join('\n');
  }

  if (role === 'router') {
    return [
      'Ты — маршрутизатор файлов проекта ForgeCore.',
      'Тебе дают задачу и список путей файлов проекта (иногда с фрагментом ARCHITECTURE.md).',
      'Выбери от 1 до 3 файлов, которые нужны Технику для выполнения задачи.',
      'Ответь ТОЛЬКО валидным JSON без markdown и пояснений, формат: {"files":["path/one.js","path/two.css"]}',
      'Если подходящих файлов нет — верни {"files":[]}.'
    ].join('\n');
  }

  return 'Ты — ассистент ForgeCore. Отвечай полезно и по делу.';
}

// ===================== СКОЛЬЗЯЩЕЕ ОКНО «АНТИ-ХЛАМ» =====================

export function stripOldCodeBlocks(messages, keepRecent) {
  const keep = Math.max(0, keepRecent | 0);
  const total = messages.length;
  return messages.map(function (msg, i) {
    const isRecent = i >= total - keep;
    if (isRecent || !msg || typeof msg.content !== 'string') return msg;
    const stripped = msg.content.replace(/(`{3,4})[\s\S]*?\1/g, function (match) {
      const lineCount = match.split('\n').length;
      return '[ForgeCore: старый код скрыт, ' + lineCount + ' строк]';
    });
    return { role: msg.role, content: stripped };
  });
}

/** Берёт только последние N сообщений ветки и вырезает старые длинные блоки кода. */
export function buildSlidingWindow(history, limit) {
  const max = Math.max(2, Number(limit) > 0 ? Number(limit) : settings.params.contextMessages);
  const list = Array.isArray(history) ? history : [];
  return stripOldCodeBlocks(list.slice(-max), 4);
}

// ===================== МАРШРУТИЗАТОР ФАЙЛОВ (1–3 шт) =====================

function normalizeRoutingPath(raw) {
  return String(raw || '').trim().replace(/^[`"'\s]+|[`"'\s]+$/g, '').replace(/^\.\//, '');
}

function parseRoutingJson(text, allowed) {
  const source = String(text || '');
  const candidates = [];
  const tryParse = function (raw) {
    try {
      const value = JSON.parse(raw);
      const list = Array.isArray(value) ? value : (value && Array.isArray(value.files) ? value.files : null);
      if (list) {
        for (const item of list) {
          if (typeof item === 'string') candidates.push(item);
        }
      }
    } catch (err) { /* не JSON — пробуем дальше */ }
  };
  tryParse(source);
  if (candidates.length === 0) {
    const arrayMatch = source.match(/$$[\s\S]*?$$/);
    if (arrayMatch) tryParse('{"files":' + arrayMatch[0] + '}');
  }
  const allowedSet = new Set(allowed);
  const picked = [];
  for (const c of candidates) {
    const normalized = normalizeRoutingPath(c);
    if (allowedSet.has(normalized) && picked.indexOf(normalized) === -1) picked.push(normalized);
    if (picked.length >= 3) break;
  }
  return picked;
}

export function guessFilesHeuristically(task, filePaths) {
  const text = String(task || '').toLowerCase();
  const words = text.split(/[^a-zа-яё0-9_]+/i).filter(function (w) { return w.length > 2; });
  const scored = (Array.isArray(filePaths) ? filePaths : []).map(function (raw) {
    const path = String(raw || '');
    const lower = path.toLowerCase();
    let score = 0;
    if (text.indexOf(lower) !== -1) score += 10;
    const base = lower.split('/').pop();
    if (base) {
      const stem = base.replace(/\.[a-z0-9]+$/, '');
      if (stem.length > 2 && text.indexOf(stem) !== -1) score += 3;
    }
    for (const w of words) {
      if (lower.indexOf(w) !== -1) score += w.length;
    }
    if (/(^|\/)(index|app|main|styles)\./.test(lower)) score += 1;
    return { path: path, score: score };
  });
  return scored.sort(function (a, b) { return b.score - a.score; }).slice(0, 3).map(function (item) { return item.path; });
}

/** Запрашивает у маршрутизатора 1–3 нужных файла; при сбое — эвристический fallback. */
export async function routeFilesForTask(task, filePaths, archText) {
  const paths = (Array.isArray(filePaths) ? filePaths : [])
    .map(function (p) { return String(p || '').trim(); })
    .filter(function (p) { return p.length > 0; })
    .slice(0, 400);
  if (paths.length === 0) return [];
  const taskText = String(task || '').slice(0, 1500);
  const arch = archText ? String(archText).slice(0, 6000) : '';
  const prompt = 'Задача: ' + taskText + '\n\nСписок файлов проекта:\n' + paths.join('\n') + (arch ? '\n\nФрагмент ARCHITECTURE.md:\n' + arch : '');
  try {
    const res = await chatCompletion('router', [{ role: 'user', content: prompt }], { maxTokens: 300 });
    const picked = parseRoutingJson(res.text, paths);
    if (picked.length > 0) return picked;
  } catch (err) {
    /* сеть или API недоступны — используем эвристику */
  }
  return guessFilesHeuristically(taskText, paths);
}

// ===================== ЯДРО: ЗАПРОС К Chat CompletIONS API =====================

export async function chatCompletion(role, messages, opts) {
  const options = opts || {};
  const cfg = getRoleConfig(role);
  const cleanMessages = (Array.isArray(messages) ? messages : [])
    .filter(function (m) { return m && (m.role === 'system' || m.role === 'user' || m.role === 'assistant'); })
    .map(function (m) {
      return { role: m.role, content: redactSecrets(String(m.content == null ? '' : m.content)) };
    });
  if (cleanMessages.length === 0) throw new Error('chatCompletion: пустой запрос');
  const params = Object.assign({}, cfg.params, options.params || {});
  if (options.maxTokens != null) params.maxTokens = options.maxTokens;
  const body = sanitizeParamsForModel(cfg.model, params);
  body.model = cfg.model;
  body.messages = cleanMessages;
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers['Authorization'] = 'Bearer ' + cfg.apiKey;
  const res = await universalFetch(chatEndpoint(cfg.baseUrl), { method: 'POST', headers: headers, body: body });
  if (!res.ok) throw apiErrorFrom(res, cfg);
  const data = res.data || {};
  const answer = extractAnswer(data, cfg.toggles);
  recordUsage(cfg.role, data.usage || null, cleanMessages, answer.text);
  return {
    ok: true,
    text: answer.text,
    reasoning: answer.reasoning,
    usage: data.usage || null,
    model: cfg.model,
    finishReason: data.choices && data.choices[0] ? data.choices[0].finish_reason : null,
    raw: data
  };
}

/** Ролевой чат: строит системный промпт, скользящее окно истории и выполняет запрос. */
export async function roleChat(role, history, opts) {
  const options = opts || {};
  const cfg = getRoleConfig(role);
  const window = buildSlidingWindow(history, options.contextMessages);
  const system = buildSystemPrompt(role, options);
  const messages = [{ role: 'system', content: system }].concat(window);
  return chatCompletion(role, messages, options);
}

// ===================== СЖАТИЕ ЧАТА И PING =====================

/** Кнопка «Сжать чат 🧹»: сворачивает историю в компактную выжимку с сохранением решений. */
export async function summarizeSession(messages, opts) {
  const options = opts || {};
  const limit = Number(options.limit) > 0 ? Number(options.limit) : 30;
  const history = (Array.isArray(messages) ? messages : []).slice(-limit);
  if (history.length === 0) throw new Error('summarizeSession: история пуста');
  const transcript = history
    .map(function (m) { return (m.role === 'user' ? 'Пользователь: ' : 'AI: ') + String(m.content || '').slice(0, 2000); })
    .join('\n\n');
  const prompt = [
    'Сожми историю чата проекта в компактную выжимку для передачи модели в новом чате.',
    'Сохрани: принятые решения, договорённости, открытые вопросы, имена затронутых файлов.',
    'Не добавляй ничего нового. Пиши по-русски, максимально плотно.',
    '',
    'История:',
    transcript
  ].join('\n');
  const res = await chatCompletion('router', [{ role: 'user', content: prompt }], { maxTokens: 900 });
  return { ok: true, summary: res.text, usage: res.usage };
}

/** Честный ping: реальный запрос к шлюзу с замером latency, без ложных успехов. */
export async function ping() {
  const cfg = getRoleConfig('direct');
  const startedAt = Date.now();
  try {
    const res = await chatCompletion('direct', [
      { role: 'system', content: 'Ты эхо-сервер проверки связи. Ответь одним словом: pong.' },
      { role: 'user', content: 'ping' }
    ], { maxTokens: 8 });
    return { ok: true, ms: Date.now() - startedAt, model: cfg.model, answer: res.text };
  } catch (err) {
    return { ok: false, ms: Date.now() - startedAt, model: cfg.model, error: err.message };
  }
}
