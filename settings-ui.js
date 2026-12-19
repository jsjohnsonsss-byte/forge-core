/* ============================================================
   ForgeCore — settings-ui.js (FIX 3): «Пульт управления ИИ».
   Шаблоны площадок, 5 моделей ролей, 4 кастомных тарифа,
   ползунки и тумблеры (в т.ч. индивидуально по чатам),
   экспорт/импорт базы по выбранному пути (AES-GCM) и
   очистка старых снапшотов. Правило «без ругани при пустых полях».
   FIX 3: ручной ввод Max Tokens и числовых параметров без сброса —
   во время набора DOM не перерисовывается и значение не подменяется
   на дефолт; валидация (пустое поле → 16384) — по change/blur
   или при нажатии «Сохранить».
   ============================================================ */

import {
  initEconomy, CURRENCIES, TARIFF_ORDER, TARIFF_LABELS, ROLE_KEYS, FALLBACK_MODEL, FALLBACK_PRICES,
  getEconomyState, setCurrency, setRate, setGatewayPricing,
  getTariffs, saveTariff, setActiveTariff, getActiveTariffName,
  setRoleTariff, getTariffForRole, formatMoney, convertMoney
} from './economy.js';
import { setAiProfile, getAiSettings, isReasoningModel, ROLES } from './ai.js';
import { setDiffGuardConfig, getDiffGuardConfig, DIFF_GUARD_DEFAULTS } from './parser.js';
import { saveKeyProfile, getActiveKeyProfile, listKeyProfiles, exportDatabase, importDatabase, listProjects, listSnapshots, deleteSnapshot } from './db.js';

const CONSOLE_STORE_KEY = 'forgecore-console-v1';
const MAX_TOKENS_SLIDER_MAX = 131072;
const MAX_TOKENS_EMPTY_FALLBACK = 16384;
const ROLE_TITLES = { theorist: 'Теоретик', technician: 'Техник', direct: 'Прямой режим', router: 'Маршрутизатор', doctor: 'Доктор' };

// ===================== ШАБЛОНЫ ПЛОЩАДОК =====================

export const PROVIDER_TEMPLATES = {
  aitunnel: {
    label: 'AITUNNEL', baseUrl: 'https://api.aitunnel.ru/v1',
    currency: 'RUB', gatewayPricing: true,
    rates: { inputPrice: 0.4, outputPrice: 80, coef: 1 },
    models: { theorist: 'deepseek-v4.1-flash-1017', technician: 'deepseek-v4.1-flash-1017', direct: 'deepseek-v4.1-flash-1017', router: 'deepseek-v4.1-flash-1017', doctor: 'deepseek-v4.1-flash-1017' }
  },
  polza: {
    label: 'Polza AI', baseUrl: 'https://api.polza.ai/v1',
    currency: 'RUB', gatewayPricing: true,
    rates: { inputPrice: 0.4, outputPrice: 80, coef: 1 },
    models: { theorist: 'deepseek-v4.1-flash-1017', technician: 'deepseek-v4.1-flash-1017', direct: 'deepseek-v4.1-flash-1017', router: 'deepseek-v4.1-flash-1017', doctor: 'deepseek-v4.1-flash-1017' }
  },
  proxyapi: {
    label: 'ProxyAPI', baseUrl: 'https://api.proxyapi.ru/v1',
    currency: 'RUB', gatewayPricing: true,
    rates: { inputPrice: 2, outputPrice: 8, coef: 1.2 },
    models: { theorist: 'gpt-4o-mini', technician: 'gpt-4o', direct: 'gpt-4o', router: 'gpt-4o-mini', doctor: 'gpt-4o-mini' }
  },
  openrouter: {
    label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1',
    currency: 'USD', gatewayPricing: false,
    rates: { inputPrice: 0.15, outputPrice: 0.6, coef: 1.2 },
    models: { theorist: 'deepseek/deepseek-chat', technician: 'deepseek/deepseek-chat', direct: 'openai/gpt-4o-mini', router: 'openai/gpt-4o-mini', doctor: 'openai/gpt-4o-mini' }
  },
  google: {
    label: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    currency: 'USD', gatewayPricing: false,
    rates: { inputPrice: 0.075, outputPrice: 0.3, coef: 1.2 },
    models: { theorist: 'gemini-2.0-flash', technician: 'gemini-2.5-pro', direct: 'gemini-2.5-flash', router: 'gemini-2.0-flash', doctor: 'gemini-2.0-flash' }
  },
  custom: {
    label: 'Свой шлюз', baseUrl: '', currency: 'RUB', gatewayPricing: true,
    rates: { inputPrice: 0.4, outputPrice: 80, coef: 1 },
    models: { theorist: '', technician: '', direct: '', router: '', doctor: '' }
  }
};

// ===================== ХРАНИМОЕ СОСТОЯНИЕ ПУЛЬТА =====================

const DEFAULT_CONSOLE = {
  template: 'aitunnel',
  models: { theorist: '', technician: '', direct: '', router: '', doctor: '' },
  perRole: {},
  params: { temperature: 0.7, topP: 1, maxTokens: 2048, contextMessages: 6 },
  toggles: {
    sendTemperature: true,
    directUseProjectContext: true,
    includeReasoning: false,
    diffGuard: true,
    massControl: true,
    autoArchTree: true,
    autoCompactHistory: true
  }
};

let consoleState = loadConsole();
let uiReady = false;

function loadConsole() {
  try {
    const raw = localStorage.getItem(CONSOLE_STORE_KEY);
    if (raw) return mergeConsole(JSON.parse(JSON.stringify(DEFAULT_CONSOLE)), JSON.parse(raw));
  } catch (err) { /* повреждённое хранилище */ }
  return JSON.parse(JSON.stringify(DEFAULT_CONSOLE));
}

function mergeConsole(base, extra) {
  if (!extra || typeof extra !== 'object') return base;
  for (const key of Object.keys(extra)) {
    const val = extra[key];
    if (val == null) continue;
    if (typeof val === 'object' && !Array.isArray(val) && base[key] && typeof base[key] === 'object') {
      base[key] = mergeConsole(base[key], val);
    } else {
      base[key] = val;
    }
  }
  return base;
}

function persistConsole() {
  try { localStorage.setItem(CONSOLE_STORE_KEY, JSON.stringify(consoleState)); } catch (err) { /* приватный режим */ }
}

export function getConsoleState() {
  return JSON.parse(JSON.stringify(consoleState));
}

export function setConsoleState(patch) {
  consoleState = mergeConsole(consoleState, patch);
  persistConsole();
  return getConsoleState();
}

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

function section(titleText, extraClass) {
  return el('section', { class: 'console-section ' + (extraClass || '') }, [
    el('h3', { class: 'console-section__title', text: titleText })
  ]);
}

function field(labelText, inputNode) {
  return el('label', { class: 'v-form' }, [el('span', { class: 'console-label', text: labelText }), inputNode]);
}

function numberInput(id, value, step) {
  return el('input', { id: id, class: 'text-input', type: 'number', step: step || '0.1', inputmode: 'decimal', value: String(value) });
}

function toggleRow(id, title, desc, checked) {
  const box = el('input', { type: 'checkbox', id: id });
  box.checked = Boolean(checked);
  const status = el('span', { class: 'choice-card__desc', id: id + 'Status', text: checked ? 'ON' : 'OFF' });
  box.addEventListener('change', function () { status.textContent = box.checked ? 'ON' : 'OFF'; });
  return el('label', { class: 'choice-card' }, [
    box,
    el('span', { class: 'choice-card__body' }, [
      el('span', { class: 'choice-card__title', text: title }),
      el('span', { class: 'choice-card__desc', text: desc }),
      status
    ])
  ]);
}

function sliderRow(id, labelText, min, max, step, value, suffix) {
  const out = el('output', { id: id + 'Value', text: String(value) + (suffix || '') });
  const input = el('input', { type: 'range', id: id, class: 'ai-slider', min: String(min), max: String(max), step: String(step), value: String(value) });
  input.addEventListener('input', function () { out.textContent = input.value + (suffix || ''); });
  return el('div', { class: 'slider-row' }, [
    el('div', { class: 'slider-row__head' }, [el('label', { for: id, text: labelText }), out]),
    input
  ]);
}

/**
 * Ползунок + свободное числовое поле без верхнего лимита (Max Tokens).
 * Правила ввода (FIX 3):
 * - движение ползунка — явное действие: синхронизирует число;
 * - ручной набор (input) — DOM не перерисовывается, значение поля не подменяется:
 *   ползунок и подпись обновляются в фоне только при валидном числе;
 * - change/blur — валидация: пустое или невалидное поле → 16384.
 */
function sliderWithNumber(id, labelText, min, max, step, value, numberId) {
  const out = el('output', { id: id + 'Value', text: String(value) });
  const num = el('input', {
    id: numberId,
    class: 'text-input',
    type: 'number',
    min: '512',
    step: '1024',
    inputmode: 'numeric',
    placeholder: 'например: 65536',
    value: String(value)
  });
  const input = el('input', {
    type: 'range', id: id, class: 'ai-slider',
    min: String(min), max: String(max), step: String(step),
    value: String(Math.min(Number(value) || value, max))
  });

  input.addEventListener('input', function () {
    out.textContent = input.value;
    num.value = input.value;
  });

  num.addEventListener('input', function () {
    const raw = num.value;
    const v = Number(raw);
    if (raw !== '' && Number.isFinite(v) && v > 0) {
      out.textContent = String(Math.round(v));
      input.value = String(Math.min(v, max));
    }
  });

  const validateOnCommit = function () {
    const raw = num.value;
    const v = Number(raw);
    if (raw === '' || !Number.isFinite(v) || v <= 0) {
      num.value = String(MAX_TOKENS_EMPTY_FALLBACK);
    }
    const finalV = Number(num.value);
    out.textContent = String(Math.round(finalV));
    input.value = String(Math.min(finalV, max));
  };
  num.addEventListener('change', validateOnCommit);
  num.addEventListener('blur', validateOnCommit);

  return el('div', { class: 'slider-row' }, [
    el('div', { class: 'slider-row__head' }, [el('label', { for: id, text: labelText }), out]),
    input,
    el('div', { class: 'console-note', text: 'Или введите точное число вручную — без верхнего потолка:' }),
    num
  ]);
}

// ===================== ПОСТРОЕНИЕ РАСШИРЕННОГО ПУЛЬТА =====================

function ensureConsoleLayout() {
  const modal = byId('consoleModal');
  if (!modal) return null;
  const body = modal.querySelector('.modal__body');
  if (!body || byId('consoleAdvanced')) return body;

  const root = el('div', { id: 'consoleAdvanced', class: 'v-form' });

  // --- Шаблон площадки ---
  const tplSection = section('1. Площадка AI-шлюза');
  const tplSelect = el('select', { id: 'consoleProviderTemplate', class: 'select-input' });
  for (const key of Object.keys(PROVIDER_TEMPLATES)) {
    tplSelect.appendChild(el('option', { value: key, text: PROVIDER_TEMPLATES[key].label }));
  }
  tplSelect.value = consoleState.template;
  tplSelect.addEventListener('change', function () { applyProviderTemplate(tplSelect.value); });
  const baseUrlInput = el('input', { id: 'consoleBaseUrl', class: 'text-input', placeholder: 'https://api.example.com/v1', 'auto-complete': 'off' });
  const currencySelect = el('select', { id: 'consoleCurrency', class: 'select-input' });
  for (const code of Object.keys(CURRENCIES)) {
    currencySelect.appendChild(el('option', { value: code, text: CURRENCIES[code].label + ' (' + CURRENCIES[code].symbol + ')' }));
  }
  const gatewayToggle = toggleRow('toggleGatewayPricing', 'Цены шлюза в рублях', 'Включено для AITUNNEL и Polza AI: расценки уже в ₽', consoleState.gatewayPricing !== false);
  const rateUsd = numberInput('consoleRateUsd', 90, 1);
  const rateEur = numberInput('consoleRateEur', 100, 1);
  tplSection.appendChild(el('div', { class: 'v-form' }, [
    field('Шаблон площадки', tplSelect),
    field('Base URL (можно править вручную)', baseUrlInput),
    field('Валюта расчётов', currencySelect),
    gatewayToggle,
    el('div', { class: 'console-grid-2' }, [field('Курс USD → RUB', rateUsd), field('Курс EUR → RUB', rateEur)])
  ]));
  root.appendChild(tplSection);

  // --- Модели ролей ---
  const modelSection = section('2. Модели для 5 ролей (пустое поле = копеечная модель по умолчанию)');
  const roleSelector = el('select', { id: 'consoleRoleSelector', class: 'select-input' });
  for (const role of ROLES) roleSelector.appendChild(el('option', { value: role, text: ROLE_TITLES[role] }));
  roleSelector.value = 'technician';
  roleSelector.addEventListener('change', function () { refreshPerRoleSliders(roleSelector.value); });
  modelSection.appendChild(field('Параметры ниже правятся для чата (индивидуально)', roleSelector));
  for (const role of ROLES) {
    modelSection.appendChild(field(ROLE_TITLES[role], el('input', {
      id: 'consoleModel_' + role, class: 'text-input',
      placeholder: 'например: deepseek-v4.1-flash-1017', 'auto-complete': 'off'
    })));
  }
  root.appendChild(modelSection);

  // --- Тарифы ---
  const tariffSection = section('3. Тарифы (модель, цена входа/выхода за 1M токенов, запас на правки)');
  const currencyNote = el('div', { class: 'console-note', id: 'consoleTariffCurrency' });
  tariffSection.appendChild(currencyNote);
  for (const name of TARIFF_ORDER) {
    const card = el('div', { class: 'preview-card', id: 'tariffCard_' + name }, [
      el('span', { class: 'preview-card__title', text: TARIFF_LABELS[name] }),
      field('ID модели', el('input', { id: 'tariffModel_' + name, class: 'text-input', placeholder: FALLBACK_MODEL, 'auto-complete': 'off' })),
      el('div', { class: 'console-grid-2' }, [
        field('Цена входа / 1M', numberInput('tariffInput_' + name, 0.4, 0.01)),
        field('Цена выхода / 1M', numberInput('tariffOutput_' + name, 80, 0.01))
      ]),
      field('Коэффициент запаса', numberInput('tariffCoef_' + name, 1, 0.1))
    ]);
    tariffSection.appendChild(card);
  }
  root.appendChild(tariffSection);

  // --- Ползунки и тумблеры ---
  const sliderSection = section('4. Ползунки Пульта ИИ');
  const sendTempToggle = toggleRow('toggleSendTemperature', 'Передавать Temperature в API', 'При OFF температура не уходит в запрос; для reasoning-моделей защита от 400 включена всегда', consoleState.toggles.sendTemperature !== false);
  sliderSection.appendChild(sendTempToggle);
  sliderSection.appendChild(sliderRow('consoleSliderTemperature', 'Temperature (0.0–1.0)', 0, 1, 0.1, consoleState.params.temperature, ''));
  sliderSection.appendChild(sliderWithNumber('consoleSliderMaxTokens', 'Max Tokens (ползунок до 131072 + свободный ввод)', 2048, MAX_TOKENS_SLIDER_MAX, 2048, consoleState.params.maxTokens, 'consoleMaxTokensNumber'));
  sliderSection.appendChild(sliderRow('consoleSliderContext', 'Глубина памяти чата (Хвост истории, 0–10)', 0, 10, 1, consoleState.params.contextMessages, ''));
  root.appendChild(sliderSection);

  const togglesSection = section('5. Тумблеры Пульта ИИ');
  togglesSection.appendChild(toggleRow('toggleDirectMemory', 'Подтягивать .md память в Прямом режиме', 'ARCHITECTURE.md и DEVLOG.md попадают в контекст прямого чата', consoleState.toggles.directUseProjectContext !== false));
  togglesSection.appendChild(toggleRow('toggleReasoning', 'Показывать мысли модели (reasoning_content)', 'Выводить рассуждения модели в чат', consoleState.toggles.includeReasoning));
  togglesSection.appendChild(toggleRow('toggleDiffGuard', 'Защита от сокращения кода (Diff Guard)', 'Предупреждает об усечении кода и предлагает вернуть полный файл', consoleState.toggles.diffGuard !== false));
  togglesSection.appendChild(toggleRow('toggleMassControl', 'Контроль массы модулей (>450 строк)', 'Следит за размером файлов и предлагает разбить модуль', consoleState.toggles.massControl !== false));
  togglesSection.appendChild(toggleRow('toggleAutoTree', 'Авто-обновление дерева файлов в ARCHITECTURE.md', 'После коммита синхронизирует только блок дерева, не трогая описания', consoleState.toggles.autoArchTree !== false));
  togglesSection.appendChild(toggleRow('toggleAutoCompact', 'Авто-сжатие старого кода в истории', 'Старые длинные блоки кода вырезаются из скользящего окна', consoleState.toggles.autoCompactHistory !== false));
  root.appendChild(togglesSection);

  // --- Экспорт / импорт ---
  const dataSection = section('6. Экспорт и импорт базы');
  const exportBtn = el('button', { id: 'btnConsoleExport', class: 'btn btn--ghost btn--compact', type: 'button', text: '📤 Экспорт базы (AES-GCM)' });
  const importBtn = el('button', { id: 'btnConsoleImport', class: 'btn btn--ghost btn--compact', type: 'button', text: '📥 Импорт базы из файла' });
  const clearSnapBtn = el('button', { id: 'btnClearSnapshots', class: 'btn btn--ghost btn--compact', type: 'button', text: '🧹 Очистить старые снапшоты' });
  const dataStatus = el('div', { class: 'console-note', id: 'consoleDataStatus', text: '' });
  exportBtn.addEventListener('click', function () { exportDatabaseInteractive().catch(function (err) { if (window.forgeShowError) window.forgeShowError(String(err.message || err)); }); });
  importBtn.addEventListener('click', function () { importDatabaseInteractive().catch(function (err) { if (window.forgeShowError) window.forgeShowError(String(err.message || err)); }); });
  clearSnapBtn.addEventListener('click', function () { cleanupOldSnapshots().catch(function (err) { if (window.forgeShowError) window.forgeShowError(String(err.message || err)); }); });
  dataSection.appendChild(el('div', { class: 'v-form' }, [
    el('div', { class: 'console-actions' }, [exportBtn, importBtn, clearSnapBtn]),
    dataStatus
  ]));
  root.appendChild(dataSection);

  body.appendChild(root);
  return body;
}

function applyProviderTemplate(key) {
  const tpl = PROVIDER_TEMPLATES[key] || PROVIDER_TEMPLATES.custom;
  const setVal = function (id, value) { const node = byId(id); if (node) node.value = value; };
  setVal('consoleBaseUrl', tpl.baseUrl);
  setVal('consoleProviderTemplate', key);
  for (const role of ROLES) setVal('consoleModel_' + role, tpl.models[role] || '');
  for (const name of TARIFF_ORDER) {
    setVal('tariffModel_' + name, tpl.models.technician || FALLBACK_MODEL);
    setVal('tariffInput_' + name, tpl.rates.inputPrice);
    setVal('tariffOutput_' + name, tpl.rates.outputPrice);
    setVal('tariffCoef_' + name, tpl.rates.coef);
  }
  const cur = byId('consoleCurrency');
  if (cur) cur.value = tpl.currency;
  const gw = byId('toggleGatewayPricing');
  if (gw) {
    gw.checked = tpl.gatewayPricing;
    const st = byId('toggleGatewayPricingStatus');
    if (st) st.textContent = tpl.gatewayPricing ? 'ON' : 'OFF';
  }
  consoleState.template = key;
  consoleState.toggles.sendTemperature = consoleState.toggles.sendTemperature !== false;
  persistConsole();
  refreshCurrencyNote();
}

function refreshCurrencyNote() {
  const note = byId('consoleTariffCurrency');
  if (!note) return;
  const currency = (byId('consoleCurrency') || {}).value || 'RUB';
  const gateway = byId('toggleGatewayPricing') ? byId('toggleGatewayPricing').checked : true;
  const cur = CURRENCIES[currency] || CURRENCIES.RUB;
  note.textContent = 'Расценки тарифов вводятся в ' + (gateway ? 'рублях (цены шлюза)' : 'долларах США') + '. Итог выводится в ' + cur.label + ' ' + cur.symbol + '.';
}

function refreshPerRoleSliders(role) {
  const perRole = consoleState.perRole[role] || {};
  const temp = byId('consoleSliderTemperature');
  const maxT = byId('consoleSliderMaxTokens');
  const maxTNum = byId('consoleMaxTokensNumber');
  const ctx = byId('consoleSliderContext');
  if (temp) temp.value = String(perRole.temperature != null ? perRole.temperature : consoleState.params.temperature);
  if (maxT) maxT.value = String(perRole.maxTokens != null ? Math.min(perRole.maxTokens, MAX_TOKENS_SLIDER_MAX) : Math.min(consoleState.params.maxTokens, MAX_TOKENS_SLIDER_MAX));
  if (maxTNum) maxTNum.value = String(perRole.maxTokens != null ? perRole.maxTokens : consoleState.params.maxTokens);
  if (ctx) ctx.value = String(perRole.context != null ? perRole.context : consoleState.params.contextMessages);
  for (const id of ['consoleSliderTemperature', 'consoleSliderMaxTokens', 'consoleSliderContext']) {
    const out = byId(id + 'Value');
    const inp = byId(id);
    if (out && inp) out.textContent = inp.value;
  }
}

// ===================== ЗАГРУЗКА СОСТОЯНИЯ В ФОРМУ =====================

export async function loadConsoleFromProfile() {
  initEconomy();
  ensureConsoleLayout();
  const profile = await getActiveKeyProfile();
  const econ = getEconomyState();
  const saved = profile || {};

  const models = saved.models || consoleState.models;
  for (const role of ROLES) {
    const input = byId('consoleModel_' + role);
    if (input) input.value = models[role] || '';
  }
  const baseUrl = byId('consoleBaseUrl');
  if (baseUrl) baseUrl.value = saved.baseUrl || PROVIDER_TEMPLATES[consoleState.template].baseUrl;
  const currency = byId('consoleCurrency');
  if (currency) currency.value = econ.currency;
  const gw = byId('toggleGatewayPricing');
  if (gw) {
    gw.checked = econ.gatewayPricing;
    const st = byId('toggleGatewayPricingStatus');
    if (st) st.textContent = econ.gatewayPricing ? 'ON' : 'OFF';
  }
  const rateUsd = byId('consoleRateUsd');
  const rateEur = byId('consoleRateEur');
  if (rateUsd) rateUsd.value = String(econ.rates.USD);
  if (rateEur) rateEur.value = String(econ.rates.EUR);

  const tariffs = saved.tariffs || getTariffs();
  for (const name of TARIFF_ORDER) {
    const t = tariffs[name] || {};
    const setVal = function (id, v) { const n = byId(id); if (n) n.value = String(v); };
    setVal('tariffModel_' + name, t.model || '');
    setVal('tariffInput_' + name, t.inputPrice != null ? t.inputPrice : FALLBACK_PRICES.inputPrice);
    setVal('tariffOutput_' + name, t.outputPrice != null ? t.outputPrice : FALLBACK_PRICES.outputPrice);
    setVal('tariffCoef_' + name, t.coef != null ? t.coef : 1);
  }
  refreshCurrencyNote();
  refreshPerRoleSliders((byId('consoleRoleSelector') || {}).value || 'technician');
  applyTogglesToUi(saved.console || {});
  refreshAllValues();
}

function applyTogglesToUi(savedConsole) {
  const toggles = Object.assign({}, consoleState.toggles, savedConsole.toggles || {});
  const map = {
    toggleSendTemperature: toggles.sendTemperature !== false,
    toggleDirectMemory: toggles.directUseProjectContext !== false,
    toggleReasoning: toggles.includeReasoning,
    toggleDiffGuard: toggles.diffGuard !== false,
    toggleMassControl: toggles.massControl !== false,
    toggleAutoTree: toggles.autoArchTree !== false,
    toggleAutoCompact: toggles.autoCompactHistory !== false
  };
  for (const id of Object.keys(map)) {
    const box = byId(id);
    if (!box) continue;
    box.checked = Boolean(map[id]);
    const st = byId(id + 'Status');
    if (st) st.textContent = box.checked ? 'ON' : 'OFF';
  }
}

/** Перерисовка значений — ТОЛЬКО при явных действиях (загрузка, сброс, смена роли).
 *  К событию 'input' эта функция больше НЕ привязана (FIX 3). */
function refreshAllValues() {
  const values = {
    consoleSliderTemperature: consoleState.params.temperature,
    consoleSliderMaxTokens: Math.min(consoleState.params.maxTokens, MAX_TOKENS_SLIDER_MAX),
    consoleSliderContext: consoleState.params.contextMessages,
    sliderTemperature: consoleState.params.temperature,
    sliderMaxTokens: Math.min(consoleState.params.maxTokens, MAX_TOKENS_SLIDER_MAX),
    sliderContext: consoleState.params.contextMessages
  };
  for (const id of Object.keys(values)) {
    const inp = byId(id);
    const out = byId(id + 'Value');
    if (inp) inp.value = String(values[id]);
    if (out) out.textContent = String(values[id]);
  }
  const maxTNum = byId('consoleMaxTokensNumber');
  if (maxTNum) maxTNum.value = String(consoleState.params.maxTokens);
  refreshCurrencyNote();
}

// ===================== СБОР И СОХРАНЕНИЕ =====================

function readNumber(id, fallback) {
  const node = byId(id);
  const value = node ? Number(node.value) : NaN;
  return Number.isFinite(value) ? value : fallback;
}

function readToggle(id, fallback) {
  const node = byId(id);
  return node ? node.checked : fallback;
}

/** Читает Max Tokens из числового поля: пустое или невалидное → 16384. */
function readMaxTokens() {
  const node = byId('consoleMaxTokensNumber');
  const raw = node ? String(node.value || '').trim() : '';
  if (raw === '') return MAX_TOKENS_EMPTY_FALLBACK;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return MAX_TOKENS_EMPTY_FALLBACK;
  return Math.round(n);
}

export function collectConsoleState() {
  const roleSelector = byId('consoleRoleSelector');
  const activeRole = roleSelector ? roleSelector.value : 'technician';
  const perRole = JSON.parse(JSON.stringify(consoleState.perRole));
  const maxTokensValue = readMaxTokens();
  const maxTokensSlider = readNumber('consoleSliderMaxTokens', consoleState.params.maxTokens);
  const resolvedMaxTokens = maxTokensValue > 0 ? maxTokensValue : (maxTokensSlider > 0 ? Math.round(maxTokensSlider) : MAX_TOKENS_EMPTY_FALLBACK);
  perRole[activeRole] = {
    temperature: readNumber('consoleSliderTemperature', consoleState.params.temperature),
    maxTokens: resolvedMaxTokens,
    context: readNumber('consoleSliderContext', consoleState.params.contextMessages)
  };
  const models = {};
  for (const role of ROLES) {
    const node = byId('consoleModel_' + role);
    const value = node ? String(node.value || '').trim() : '';
    models[role] = value; // пустое поле останется пустым до применения тарифа — ошибок не будет
  }
  const tariffs = {};
  for (const name of TARIFF_ORDER) {
    const modelNode = byId('tariffModel_' + name);
    tariffs[name] = {
      label: TARIFF_LABELS[name],
      model: modelNode && modelNode.value ? String(modelNode.value).trim() : '',
      inputPrice: readNumber('tariffInput_' + name, FALLBACK_PRICES.inputPrice),
      outputPrice: readNumber('tariffOutput_' + name, FALLBACK_PRICES.outputPrice),
      coef: readNumber('tariffCoef_' + name, 1)
    };
  }
  const currency = (byId('consoleCurrency') || {}).value || 'RUB';
  return {
    template: (byId('consoleProviderTemplate') || {}).value || consoleState.template,
    baseUrl: (byId('consoleBaseUrl') || {}).value || '',
    currency: currency,
    gatewayPricing: readToggle('toggleGatewayPricing', true),
    rates: { USD: readNumber('consoleRateUsd', 90), EUR: readNumber('consoleRateEur', 100) },
    models: models,
    tariffs: tariffs,
    perRole: perRole,
    activeRole: activeRole,
    params: {
      temperature: readNumber('consoleSliderTemperature', 0.7),
      topP: readNumber('sliderTopP', 1),
      maxTokens: resolvedMaxTokens,
      contextMessages: readNumber('consoleSliderContext', 6)
    },
    toggles: {
      sendTemperature: readToggle('toggleSendTemperature', true),
      directUseProjectContext: readToggle('toggleDirectMemory', true),
      includeReasoning: readToggle('toggleReasoning', false),
      diffGuard: readToggle('toggleDiffGuard', true),
      massControl: readToggle('toggleMassControl', true),
      autoArchTree: readToggle('toggleAutoTree', true),
      autoCompactHistory: readToggle('toggleAutoCompact', true)
    }
  };
}

export async function saveConsole() {
  const state = collectConsoleState();
  const models = {};
  for (const role of ROLES) {
    models[role] = state.models[role] || FALLBACK_MODEL; // без ругани: пустое = дефолт
  }
  const tariffs = {};
  for (const name of TARIFF_ORDER) {
    const t = state.tariffs[name] || {};
    tariffs[name] = {
      label: TARIFF_LABELS[name],
      model: String(t.model || '').trim() || FALLBACK_MODEL,
      inputPrice: Number(t.inputPrice) > 0 ? Number(t.inputPrice) : FALLBACK_PRICES.inputPrice,
      outputPrice: Number(t.outputPrice) > 0 ? Number(t.outputPrice) : FALLBACK_PRICES.outputPrice,
      coef: Number(t.coef) > 0 ? Number(t.coef) : 1
    };
  }

  // 1) Экономика
  setCurrency(state.currency);
  setGatewayPricing(state.gatewayPricing);
  setRate('USD', state.rates.USD);
  setRate('EUR', state.rates.EUR);
  for (const name of TARIFF_ORDER) saveTariff(name, tariffs[name]);

  // 2) AI-шлюз и параметры — maxTokens уходит в max_tokens без потолка
  setAiProfile({
    baseUrl: state.baseUrl,
    fallbackModel: models.technician,
    models: models,
    params: {
      temperature: state.params.temperature,
      topP: state.params.topP,
      maxTokens: state.params.maxTokens,
      contextMessages: state.params.contextMessages
    },
    toggles: {
      includeReasoning: state.toggles.includeReasoning,
      directUseProjectContext: state.toggles.directUseProjectContext,
      doctorAutoPatch: true
    }
  });

  // 3) Diff Guard и контроль массы
  const massLimit = state.toggles.massControl ? 450 : DIFF_GUARD_DEFAULTS.warnMax;
  setDiffGuardConfig({
    enabled: state.toggles.diffGuard,
    warnMax: massLimit,
    targetMax: state.toggles.massControl ? 450 : DIFF_GUARD_DEFAULTS.targetMax
  });

  // 4) Локальное состояние пульта
  consoleState = mergeConsole(consoleState, {
    template: state.template,
    models: models,
    perRole: state.perRole,
    params: state.params,
    toggles: state.toggles
  });
  persistConsole();

  // 5) Профиль ключа в IndexedDB (сохраняется «железно»)
  let profile = await getActiveKeyProfile();
  if (!profile) profile = await saveKeyProfile({ name: 'Шлюз ForgeCore' });
  await saveKeyProfile({
    id: profile.id,
    name: profile.name || 'Шлюз ForgeCore',
    provider: profile.provider || 'openai',
    baseUrl: state.baseUrl || profile.baseUrl || '',
    apiKey: profile.apiKey || '',
    githubToken: profile.githubToken || '',
    models: models,
    tariffs: tariffs,
    console: {
      temperature: state.params.temperature,
      topP: state.params.topP,
      maxTokens: state.params.maxTokens,
      context: state.params.contextMessages,
      autoScroll: true,
      soundOn: false,
      sendTemperature: state.toggles.sendTemperature,
      includeReasoning: state.toggles.includeReasoning,
      directUseProjectContext: state.toggles.directUseProjectContext,
      diffGuard: state.toggles.diffGuard,
      massControl: state.toggles.massControl,
      autoArchTree: state.toggles.autoArchTree,
      autoCompactHistory: state.toggles.autoCompactHistory
    },
    isActive: true,
    createdAt: profile.createdAt || Date.now()
  });

  refreshAllValues();
  return getConsoleState();
}

export function resetConsole() {
  consoleState = JSON.parse(JSON.stringify(DEFAULT_CONSOLE));
  persistConsole();
  applyTogglesToUi(consoleState);
  refreshPerRoleSliders('technician');
  refreshAllValues();
  return getConsoleState();
}

// ===================== ПАРАМЕТРЫ ДЛЯ ЧАТОВ =====================

export function getRoleParams(role) {
  const key = ROLES.indexOf(role) >= 0 ? role : 'direct';
  const perRole = consoleState.perRole[key] || {};
  const useTemp = consoleState.toggles.sendTemperature !== false;
  return {
    temperature: useTemp ? (perRole.temperature != null ? perRole.temperature : consoleState.params.temperature) : undefined,
    topP: consoleState.params.topP,
    maxTokens: perRole.maxTokens != null ? perRole.maxTokens : consoleState.params.maxTokens,
    contextMessages: perRole.context != null ? perRole.context : consoleState.params.contextMessages
  };
}

export function getRoleModel(role) {
  const settings = getAiSettings();
  const value = String((settings.models || {})[role] || '').trim();
  return value || FALLBACK_MODEL;
}

export function isTemperatureSafe(model) {
  return !isReasoningModel(model);
}

// ===================== ОТКРЫТИЕ И ИНИЦИАЛИЗАЦИЯ =====================

export function openConsole() {
  const modal = byId('consoleModal');
  if (!modal) return false;
  modal.hidden = false;
  refreshAllValues();
  return true;
}

export function closeConsole() {
  const modal = byId('consoleModal');
  if (modal) modal.hidden = true;
  return true;
}

export function initConsoleUI() {
  const modal = byId('consoleModal');
  if (!modal) return false;
  initEconomy();
  ensureConsoleLayout();
  if (!uiReady) {
    const openBtn = byId('btnConsole');
    const closeBtn = byId('btnConsoleClose');
    const saveBtn = byId('btnConsoleSave');
    const resetBtn = byId('btnConsoleReset');
    if (openBtn) openBtn.addEventListener('click', openConsole);
    if (closeBtn) closeBtn.addEventListener('click', closeConsole);
    if (saveBtn) {
      saveBtn.addEventListener('click', function () {
        saveConsole().catch(function (err) { if (window.forgeShowError) window.forgeShowError(String(err.message || err)); });
      });
    }
    if (resetBtn) resetBtn.addEventListener('click', function () { resetConsole(); });
    // FIX 3: числовые поля и ползунки НЕ привязаны к input-перерисовке —
    // обработчики повешены при создании элементов в sliderRow/sliderWithNumber.
    uiReady = true;
  }
  loadConsoleFromProfile().catch(function (err) { if (window.forgeShowError) window.forgeShowError(String(err.message || err)); });
  return true;
}

// ===================== ЭКСПОРТ / ИМПОРТ / СНАПШОТЫ =====================

function dateStamp() {
  const d = new Date();
  const pad = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
}

function setStatus(message) {
  const node = byId('consoleDataStatus');
  if (node) node.textContent = message;
  return message;
}

export async function exportDatabaseInteractive(opts) {
  const options = opts || {};
  const password = options.password !== undefined
    ? options.password
    : (window.prompt('Пароль для шифрования (пусто — без шифрования):') || '');
  const fileName = 'forgecore-backup-' + dateStamp() + (password ? '.enc.json' : '.json');
  const dump = await exportDatabase(password || null);
  const payload = typeof dump === 'string' ? dump : JSON.stringify(dump);
  const mime = 'application/json';

  // 1) Системный диалог сохранения файла — точный путь сохранения
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [{ description: 'ForgeCore backup', accept: { 'application/json': ['.json'] } }]
      });
      const writable = await handle.createWritable();
      await writable.write(new Blob([payload], { type: mime }));
      await writable.close();
      return { ok: true, method: 'file-picker', path: (handle.name || fileName), fileName: fileName, message: 'Сохранено: ' + (handle.name || fileName) };
    } catch (err) {
      if (err && err.name === 'AbortError') return { ok: false, method: 'aborted', message: 'Сохранение отменено' };
    }
  }

  // 2) Выбор папки с записью файла и выводом точного пути
  if (window.showDirectoryPicker) {
    try {
      const dir = await window.showDirectoryPicker();
      const fileHandle = await dir.getFileHandle(fileName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(new Blob([payload], { type: mime }));
      await writable.close();
      const path = (dir.name || 'папка') + '/' + (fileHandle.name || fileName);
      setStatus('Сохранено: ' + path);
      return { ok: true, method: 'directory-picker', path: path, fileName: fileName, message: 'Сохранено: ' + path };
    } catch (err) {
      if (err && err.name === 'AbortError') return { ok: false, method: 'aborted', message: 'Сохранение отменено' };
    }
  }

  // 3) Системный share (Android)
  if (navigator.canShare && navigator.share) {
    try {
      const file = new File([payload], fileName, { type: mime });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'ForgeCore backup' });
        return { ok: true, method: 'share', path: fileName, fileName: fileName, message: 'Файл передан через системный диалог: ' + fileName };
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return { ok: false, method: 'aborted', message: 'Передача отменена' };
    }
  }

  // 4) Фоллбэк — скачивание в папку Загрузки
  try {
    const url = URL.createObjectURL(new Blob([payload], { type: mime }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    return { ok: true, method: 'download', path: 'Загрузки/' + fileName, fileName: fileName, message: 'Сохранено в Загрузки/' + fileName };
  } catch (err) {
    return { ok: false, method: 'error', message: 'Не удалось сохранить файл: ' + (err.message || err) };
  }
}

function pickFile(accept) {
  return new Promise(function (resolve) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept || '.json,application/json';
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    document.body.appendChild(input);
    input.addEventListener('change', function () {
      const file = input.files && input.files[0];
      document.body.removeChild(input);
      resolve(file || null);
    }, { once: true });
    input.click();
  });
}

export async function importDatabaseInteractive() {
  const file = await pickFile();
  if (!file) return { ok: false, message: 'Файл не выбран' };
  const text = await file.text();
  let isEncrypted = false;
  try {
    const parsed = JSON.parse(text);
    isEncrypted = Boolean(parsed && parsed.encrypted === true);
  } catch (err) {
    isEncrypted = false;
  }
  const password = isEncrypted ? (window.prompt('Введите пароль шифрования backup:') || '') : '';
  try {
    const result = await importDatabase(text, isEncrypted ? (password || null) : null);
    const message = 'Импортировано: ключей ' + result.keys + ', проектов ' + result.projects + ', сессий ' + result.sessions + ', снапшотов ' + result.snapshots;
    setStatus(message);
    await loadConsoleFromProfile();
    return { ok: true, result: result, message: message };
  } catch (err) {
    const message = 'Ошибка импорта: ' + (err.message || err);
    setStatus(message);
    throw new Error(message);
  }
}

export async function cleanupOldSnapshots(keepPerProject) {
  const keep = Math.max(1, Number(keepPerProject) || 10);
  const projects = await listProjects();
  let removed = 0;
  for (const project of projects) {
    const snaps = await listSnapshots(project.id);
    for (const old of snaps.slice(keep)) {
      await deleteSnapshot(old.id);
      removed += 1;
    }
  }
  const message = 'Удалено старых снапшотов: ' + removed + ' (оставлено по ' + keep + ' на проект)';
  setStatus(message);
  return { ok: true, removed: removed, keep: keep, message: message };
}

/* ===== Ручной ввод числовых параметров без жёстких верхних ограничений ползунка ===== */

const MANUAL_NUMERIC = {
  maxTokens: { path: ['params', 'maxTokens'], min: 64, integer: true },
  contextMessages: { path: ['params', 'contextMessages'], min: 0, integer: true },
  temperature: { path: ['params', 'temperature'], min: 0, max: 2, integer: false },
  topP: { path: ['params', 'topP'], min: 0, max: 1, integer: false },
  budgetLimit: { path: ['budgetLimit'], min: 0, integer: false }
};

export function applyManualNumericParam(name, rawValue) {
  const spec = MANUAL_NUMERIC[name];
  if (!spec) throw new Error('Неизвестный числовой параметр: ' + name);
  const num = Number(rawValue);
  if (!Number.isFinite(num)) throw new Error('Введите корректное число');
  let value = spec.integer ? Math.round(num) : Math.round(num * 100) / 100;
  if (spec.min != null) value = Math.max(spec.min, value);
  if (spec.max != null) value = Math.min(spec.max, value);
  const patch = {};
  let cursor = patch;
  for (let i = 0; i < spec.path.length; i += 1) {
    const key = spec.path[i];
    if (i === spec.path.length - 1) cursor[key] = value;
    else { cursor[key] = {}; cursor = cursor[key]; }
  }
  const next = setConsoleState(patch);
  refreshAllValues();
  return next;
}
