/* ============================================================
   ForgeCore — economy.js (ШАГ 6): контроль бюджета, валюты,
   4 кастомных тарифа и раздельный учёт расходов по ролям.
   Pre-flight расчёт стоимости ДО нажатия «Отправить».
   ============================================================ */

import { estimateTokens, getRoleUsage } from './ai.js';
import { addExpense, resetExpenses as dbResetExpenses } from './db.js';

export const CURRENCIES = {
  RUB: { code: 'RUB', symbol: '₽', label: 'Рубли' },
  USD: { code: 'USD', symbol: '$', label: 'Доллары' },
  EUR: { code: 'EUR', symbol: '€', label: 'Евро' }
};

export const TARIFF_ORDER = ['econom', 'expert', 'pro', 'master'];
export const TARIFF_LABELS = { econom: 'Эконом', expert: 'Знаток', pro: 'Профи', master: 'Мастер' };
export const ROLE_KEYS = ['theorist', 'technician', 'direct', 'doctor'];
export const FALLBACK_MODEL = 'deepseek-v4.1-flash-1017';
export const FALLBACK_PRICES = { inputPrice: 0.4, outputPrice: 80, coef: 1 };

const STORAGE_KEY = 'forgecore-economy-v1';
const SYSTEM_PROMPT_ALLOWANCE = 400;
const TOKENS_PER_MILLION = 1000000;

const DEFAULT_TARIFFS = {
  econom: { label: 'Эконом', model: '', inputPrice: 0.4, outputPrice: 80, coef: 1 },
  expert: { label: 'Знаток', model: '', inputPrice: 0.4, outputPrice: 80, coef: 1.2 },
  pro: { label: 'Профи', model: '', inputPrice: 0.4, outputPrice: 80, coef: 1.5 },
  master: { label: 'Мастер', model: '', inputPrice: 0.4, outputPrice: 80, coef: 2 }
};

const DEFAULT_ROLE_TARIFF = { theorist: 'econom', technician: 'econom', direct: 'econom', doctor: 'econom' };

let state = loadState();

function loadState() {
  const base = {
    currency: 'RUB',
    rates: { USD: 90, EUR: 100 },
    gatewayPricing: true,
    activeTariff: 'econom',
    tariffs: JSON.parse(JSON.stringify(DEFAULT_TARIFFS)),
    roleTariff: Object.assign({}, DEFAULT_ROLE_TARIFF),
    expenses: {},
    projectId: null
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    return mergeState(base, parsed);
  } catch (err) {
    return base;
  }
}

function mergeState(base, extra) {
  const out = Object.assign({}, base);
  if (!extra || typeof extra !== 'object') return out;
  for (const key of Object.keys(extra)) {
    const val = extra[key];
    if (val == null) continue;
    if (key === 'tariffs') {
      for (const name of TARIFF_ORDER) {
        if (val[name]) out.tariffs[name] = Object.assign({}, out.tariffs[name], val[name]);
      }
    } else if (key === 'rates' || key === 'roleTariff') {
      out[key] = Object.assign({}, out[key], val);
    } else if (typeof val === 'object') {
      out[key] = val;
    } else {
      out[key] = val;
    }
  }
  return out;
}

function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (err) { /* приватный режим */ }
}

export function initEconomy() {
  state = loadState();
  return getEconomyState();
}

// ===================== ВАЛЮТЫ И КУРСЫ =====================

export function getEconomyState() {
  return JSON.parse(JSON.stringify(state));
}

export function setCurrency(code) {
  if (!CURRENCIES[code]) throw new Error('Неизвестная валюта: ' + code);
  state.currency = code;
  saveState();
  return getCurrency();
}

export function getCurrency() { return state.currency; }

export function setRate(code, rate) {
  if (!CURRENCIES[code]) throw new Error('Неизвестная валюта курса: ' + code);
  const value = Number(rate);
  if (!(value > 0)) throw new Error('Курс должен быть положительным числом');
  state.rates[code] = value;
  saveState();
  return state.rates[code];
}

export function getRate(code) { return state.rates[code] || null; }

/** Режим «Цены шлюза в рублях» (по умолчанию включён для AITUNNEL / Polza AI). */
export function setGatewayPricing(enabled) {
  state.gatewayPricing = Boolean(enabled);
  saveState();
  return state.gatewayPricing;
}

export function isGatewayPricing() { return state.gatewayPricing; }

/** Валюта, в которой пользователь вписал расценки тарифов. */
export function getRateCurrency() {
  return state.gatewayPricing ? 'RUB' : 'USD';
}

export function convertMoney(amount, from, to) {
  const value = Number(amount) || 0;
  if (from === to) return value;
  const usd = state.rates.USD;
  const eur = state.rates.EUR;
  const toRub = (cur, sum) => (cur === 'RUB' ? sum : cur === 'USD' ? sum * usd : sum * eur);
  const fromRub = (cur, sum) => (cur === 'RUB' ? sum : cur === 'USD' ? sum / usd : sum / eur);
  return fromRub(to, toRub(from, value));
}

export function formatMoney(amount, currency) {
  const cur = CURRENCIES[currency || state.currency] || CURRENCIES.RUB;
  const num = Number(amount) || 0;
  const text = num.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return text + ' ' + cur.symbol;
}

// ===================== ЧЕТЫРЕ КАСТОМНЫХ ТАРИФОВ =====================

export function getTariffs() {
  return JSON.parse(JSON.stringify(state.tariffs));
}

export function getTariff(name) {
  const key = TARIFF_ORDER.includes(name) ? name : state.activeTariff;
  return JSON.parse(JSON.stringify(state.tariffs[key]));
}

export function saveTariff(name, patch) {
  if (!TARIFF_ORDER.includes(name)) throw new Error('Неизвестный тариф: ' + name);
  const current = state.tariffs[name];
  const next = Object.assign({}, current);
  if (!patch) return next;
  for (const field of ['label', 'model', 'inputPrice', 'outputPrice', 'coef']) {
    if (patch[field] === undefined) continue;
    if (field === 'label' || field === 'model') {
      next[field] = String(patch[field]).trim();
    } else {
      const value = Number(patch[field]);
      if (!Number.isFinite(value) || value < 0) continue;
      next[field] = value;
    }
  }
  state.tariffs[name] = next;
  saveState();
  return JSON.parse(JSON.stringify(next));
}

export function setActiveTariff(name) {
  if (!TARIFF_ORDER.includes(name)) throw new Error('Неизвестный тариф: ' + name);
  state.activeTariff = name;
  saveState();
  return state.activeTariff;
}

export function getActiveTariffName() { return state.activeTariff; }

export function setRoleTariff(role, tariffName) {
  if (!ROLE_KEYS.includes(role)) throw new Error('Неизвестная роль: ' + role);
  if (!TARIFF_ORDER.includes(tariffName)) throw new Error('Неизвестный тариф: ' + tariffName);
  state.roleTariff[role] = tariffName;
  saveState();
  return state.roleTariff[role];
}

/**
 * Тариф для роли: при переключении тарифа над полем ввода «Техник»
 * берётся именно та модель и расценка, которые вписал пользователь.
 * Ручной ввод имеет абсолютный приоритет и никогда не перезаписывается.
 */
export function getTariffForRole(role) {
  const name = state.roleTariff[role] || state.activeTariff;
  const tariff = state.tariffs[name] || state.tariffs.econom;
  return {
    tariffName: name,
    label: tariff.label,
    model: String(tariff.model || '').trim() || FALLBACK_MODEL,
    inputPrice: Number(tariff.inputPrice) || 0,
    outputPrice: Number(tariff.outputPrice) || 0,
    coef: Number(tariff.coef) > 0 ? Number(tariff.coef) : 1
  };
}

export function getActiveTariffModel() {
  const tariff = state.tariffs[state.activeTariff] || state.tariffs.econom;
  return String(tariff.model || '').trim() || FALLBACK_MODEL;
}

// ===================== РАСЧЁТ СТОИМОСТИ =====================

export function computeCost(promptTokens, completionTokens, tariff) {
  const t = tariff || getTariffForRole('technician');
  const input = Number(promptTokens) || 0;
  const output = Number(completionTokens) || 0;
  const coef = Number(t.coef) > 0 ? Number(t.coef) : 1;
  const rateCurrency = getRateCurrency();
  const inputCost = (input / TOKENS_PER_MILLION) * (Number(t.inputPrice) || 0);
  const outputCost = (output / TOKENS_PER_MILLION) * (Number(t.outputPrice) || 0);
  const subtotal = inputCost + outputCost;
  const stock = subtotal * (coef - 1);
  const totalBase = subtotal * coef;
  return {
    inputTokens: input,
    outputTokens: output,
    inputCost,
    outputCost,
    coef,
    stock,
    subtotal,
    totalBase,
    baseCurrency: rateCurrency,
    totalInCurrency: convertMoney(totalBase, rateCurrency, state.currency),
    currency: state.currency
  };
}

/** Pre-flight: оценка стоимости ДО нажатия «Отправить» (вход + прогноз выхода + запас на правки). */
export function preflightCost(opts = {}) {
  const role = ROLE_KEYS.includes(opts.role) ? opts.role : 'technician';
  const tariff = opts.tariff ? Object.assign(getTariffForRole(role), opts.tariff) : getTariffForRole(role);
  const promptText = String(opts.promptText == null ? '' : opts.promptText);
  const historyTokens = Number(opts.historyTokens) || 0;
  const inputTokens = estimateTokens(promptText) + historyTokens + SYSTEM_PROMPT_ALLOWANCE;
  const outputTokens = Number(opts.expectedOutputTokens) > 0
    ? Number(opts.expectedOutputTokens)
    : Math.min(4096, Math.max(512, estimateTokens(promptText) * 1.5));
  const cost = computeCost(inputTokens, outputTokens, tariff);
  const label = '≈ ' + formatMoney(cost.totalInCurrency, cost.currency)
    + ' (вход ' + formatMoney(convertMoney(cost.inputCost, cost.baseCurrency, cost.currency), cost.currency)
    + ' + выход ' + formatMoney(convertMoney(cost.outputCost, cost.baseCurrency, cost.currency), cost.currency)
    + ' + запас ' + formatMoney(convertMoney(cost.stock, cost.baseCurrency, cost.currency), cost.currency) + ')';
  return Object.assign({}, cost, { role, tariffName: tariff.tariffName, label });
}

// ===================== РАЗДЕЛЬНЫЙ УЧЁТ РАСХОДОВ =====================

function expenseBucket() {
  return { requests: 0, promptTokens: 0, completionTokens: 0, rubCost: 0 };
}

function ensureBucket(projectKey, role) {
  if (!state.expenses[projectKey]) state.expenses[projectKey] = {};
  if (!state.expenses[projectKey][role]) state.expenses[projectKey][role] = expenseBucket();
  return state.expenses[projectKey][role];
}

export function setExpenseProject(projectId) {
  state.projectId = projectId || null;
  saveState();
  return state.projectId;
}

export function getExpenseProjectKey(projectId) {
  return projectId || state.projectId || '__default__';
}

/**
 * Фиксирует расходы по роли: токены и деньги (считает по тарифу роли,
 * если стоимость не передана явно). Синхронизирует счётчик проекта в db.js.
 */
export async function recordExpense(opts = {}) {
  const role = ROLE_KEYS.includes(opts.role) ? opts.role : 'direct';
  const projectKey = getExpenseProjectKey(opts.projectId);
  const promptTokens = Number(opts.promptTokens) || 0;
  const completionTokens = Number(opts.completionTokens) || 0;
  const tariff = getTariffForRole(role);
  const cost = (opts.cost != null)
    ? { totalBase: Number(opts.cost) || 0, baseCurrency: opts.currency || getRateCurrency() }
    : computeCost(promptTokens, completionTokens, tariff);
  const rubCost = convertMoney(cost.totalBase, cost.baseCurrency, 'RUB');
  const bucket = ensureBucket(projectKey, role);
  bucket.requests += 1;
  bucket.promptTokens += promptTokens;
  bucket.completionTokens += completionTokens;
  bucket.rubCost += rubCost;
  saveState();
  if (opts.projectId) {
    try { await addExpense(opts.projectId, role, rubCost); } catch (err) { /* проект мог быть удалён */ }
  }
  return { role, rubCost, currency: state.currency, formatted: formatMoney(rubCost, 'RUB') };
}

/** Учёт на основе ответа API (usage) — удобно после chatCompletion. */
export async function recordFromUsage(usage, opts = {}) {
  return recordExpense({
    role: opts.role,
    projectId: opts.projectId,
    promptTokens: usage && usage.prompt_tokens,
    completionTokens: usage && usage.completion_tokens
  });
}

export function getExpenses(projectId) {
  const projectKey = getExpenseProjectKey(projectId);
  const raw = state.expenses[projectKey] || {};
  const out = {};
  for (const role of ROLE_KEYS) {
    const bucket = raw[role] || expenseBucket();
    out[role] = {
      requests: bucket.requests,
      promptTokens: bucket.promptTokens,
      completionTokens: bucket.completionTokens,
      rubCost: bucket.rubCost,
      cost: convertMoney(bucket.rubCost, 'RUB', state.currency),
      formatted: formatMoney(convertMoney(bucket.rubCost, 'RUB', state.currency), state.currency)
    };
  }
  out.total = getTotalExpenses(projectId);
  return out;
}

export function getTotalExpenses(projectId) {
  const projectKey = getExpenseProjectKey(projectId);
  const raw = state.expenses[projectKey] || {};
  let rubTotal = 0;
  for (const role of ROLE_KEYS) {
    rubTotal += (raw[role] && Number(raw[role].rubCost)) || 0;
  }
  return {
    rubCost: rubTotal,
    cost: convertMoney(rubTotal, 'RUB', state.currency),
    currency: state.currency,
    formatted: formatMoney(convertMoney(rubTotal, 'RUB', state.currency), state.currency)
  };
}

/** Строка для шапки/плашки: «Всего по проекту: 123,45 ₽». */
export function getProjectTotalLabel(projectId) {
  const total = getTotalExpenses(projectId);
  return 'Всего по проекту: ' + total.formatted;
}

/** Токены и деньги по чату с учётом статистики ai.js (без двойного счёта денег). */
export function getRoleBudgetSummary(role, projectId) {
  const expenses = getExpenses(projectId);
  const usage = getRoleUsage(role);
  return {
    role,
    requests: expenses[role].requests,
    promptTokens: expenses[role].promptTokens,
    completionTokens: expenses[role].completionTokens,
    aiRequests: usage.requests,
    aiTotalTokens: usage.totalTokens,
    cost: expenses[role].cost,
    formatted: expenses[role].formatted
  };
}

export async function resetExpenses(projectId) {
  const projectKey = getExpenseProjectKey(projectId);
  delete state.expenses[projectKey];
  saveState();
  if (projectId) {
    try { await dbResetExpenses(projectId); } catch (err) { /* проект мог быть удалён */ }
  }
  return getExpenses(projectId);
}

export function resetAllExpenses() {
  state.expenses = {};
  saveState();
  return true;
}
