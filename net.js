/* ============================================================
   ForgeCore — net.js (ШАГ 3): сетевой адаптер и безопасность.
   universalFetch: CapacitorHttp внутри APK (полный обход CORS)
   и стандартный fetch в браузере; таймаут 180 000 мс,
   автоповтор при сбоях 429 / 502 / 503.
   Плюс очистка секретов и копирование в буфер обмена.
   ============================================================ */

const REQUEST_TIMEOUT_MS = 180000;
const MAX_RETRIES = 3;
const BACKOFF_BASE_MS = 500;
const RETRY_STATUSES = [429, 502, 503];

/**
 * Определяет, запущено ли приложение внутри Android APK
 * с доступным нативным плагином CapacitorHttp.
 */
export function isNativeCapacitorHttp() {
  try {
    const cap = window.Capacitor;
    if (!cap || typeof cap.isNativePlatform !== 'function') return false;
    if (!cap.isNativePlatform()) return false;
    return Boolean((cap.Plugins && cap.Plugins.CapacitorHttp) || window.CapacitorHttp);
  } catch (err) {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Приводит любой ответ (нативный или fetch) к единому виду:
 * { ok, status, statusText, headers, text, data, json }.
 */
function normalizeResponse(status, headers, text) {
  const raw = typeof text === 'string' ? text : '';
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch (err) { data = null; }
  const ok = status >= 200 && status < 300;
  return {
    ok,
    status: status || 0,
    statusText: ok ? 'OK' : 'HTTP ' + status,
    headers: headers || {},
    text: raw,
    data,
    json: data
  };
}

/**
 * Гонка «запрос против таймера»: защищает нативный путь
 * CapacitorHttp, где AbortController не действует.
 */
function withTimeout(promiseFactory, timeout) {
  let timer;
  const timeoutPromise = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Таймаут запроса ' + timeout + ' мс')), timeout);
  });
  return Promise.race([promiseFactory(), timeoutPromise]).finally(() => clearTimeout(timer));
}

/** Нативный запрос через CapacitorHttp — полный обход CORS на Android. */
async function nativeRequest(url, { method, headers, body }) {
  const cap = window.Capacitor || {};
  const plugin = (cap.Plugins && cap.Plugins.CapacitorHttp) || window.CapacitorHttp;
  if (!plugin) throw new Error('CapacitorHttp недоступен');
  const response = await plugin.request({
    url,
    method,
    headers,
    data: body == null ? undefined : body,
    connectTimeout: REQUEST_TIMEOUT_MS,
    readTimeout: REQUEST_TIMEOUT_MS
  });
  const status = response ? response.status : 0;
  const raw = response && typeof response.data === 'string'
    ? response.data
    : JSON.stringify(response && response.data != null ? response.data : '');
  return normalizeResponse(status, (response && response.headers) || {}, raw);
}

/** Обычный браузерный fetch с AbortController-таймаутом. */
async function fetchRequest(url, options, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const init = { method: options.method, headers: options.headers, signal: controller.signal };
    if (options.body != null && options.method !== 'GET' && options.method !== 'HEAD') {
      init.body = options.body;
    }
    const res = await fetch(url, init);
    const headers = {};
    res.headers.forEach((value, key) => { headers[key] = value; });
    return normalizeResponse(res.status, headers, await res.text());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * universalFetch(url, options) — единая точка сети для ForgeCore.
 * options: { method, headers, body (объект или строка), timeout, retries }.
 * Возвращает нормализованный ответ; при исчерпании повторов бросает ошибку.
 */
export async function universalFetch(url, options = {}) {
  if (!url) throw new Error('universalFetch: не задан URL');
  const method = String(options.method || 'GET').toUpperCase();
  const headers = Object.assign({}, options.headers || {});
  let body = options.body == null ? null : options.body;
  if (body !== null && typeof body !== 'string') {
    body = JSON.stringify(body);
    const hasType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
    if (!hasType) headers['Content-Type'] = 'application/json';
  }
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : REQUEST_TIMEOUT_MS;
  const maxRetries = Number.isInteger(options.retries) ? options.retries : MAX_RETRIES;
  const useNative = isNativeCapacitorHttp();
  const run = () => (useNative
    ? nativeRequest(url, { method, headers, body })
    : fetchRequest(url, { method, headers, body }, timeout));
  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let response;
    try {
      response = await withTimeout(run, timeout);
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries) break;
      await sleep(BACKOFF_BASE_MS * 2 ** attempt);
      continue;
    }
    if (RETRY_STATUSES.includes(response.status) && attempt < maxRetries) {
      await sleep(BACKOFF_BASE_MS * 2 ** attempt);
      continue;
    }
    return response;
  }
  if (lastError) throw lastError;
  throw new Error('universalFetch: превышен лимит повторов (' + (maxRetries + 1) + ')');
}

const SECRET_PATTERNS = [
  { re: /\bsk-[A-Za-z0-9_-]{8,}/g, replacement: '[REDACTED_OPENAI]' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{16,}/g, replacement: '[REDACTED_GITHUB]' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{16,}/g, replacement: '[REDACTED_GITHUB]' },
  { re: /\bAIza[0-9A-Za-z_-]{20,}/g, replacement: '[REDACTED_GOOGLE]' },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, replacement: '[REDACTED_SLACK]' },
  { re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{10,}/g, replacement: '$1[REDACTED_TOKEN]' },
  { re: /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"']{8,}/gi, replacement: '$1[REDACTED]' }
];

/**
 * redactSecrets(text): жёстко вычищает токены и ключи
 * (sk-..., ghp_..., github_pat_..., AIza..., xox..., Bearer...)
 * из любого текста перед отправкой в нейросеть или лог.
 */
export function redactSecrets(text) {
  let out = String(text == null ? '' : text);
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern.re, pattern.replacement);
  }
  return out;
}

/**
 * copyToClipboard(text): надёжное копирование для Android WebView.
 * Сначала navigator.clipboard.writeText, при отказе — фоллбэк
 * через скрытый textarea и document.execCommand('copy').
 * Возвращает true/false.
 */
export async function copyToClipboard(text) {
  const value = String(text == null ? '' : text);
  if (!value) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (err) {
    /* фоллбэк ниже */
  }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, value.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch (err) {
    return false;
  }
}
