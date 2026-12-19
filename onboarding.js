/* ============================================================
   ForgeCore — onboarding.js (ШАГ 8, исправлено): полноэкранный
   «Мастер старта (Учитель-путеводитель)» на 5 шагов:
   1) шаблон AI-шлюза и ключ, 2) GitHub и права токена,
   3) инициализация памяти, 4) мини-интервью идеи, 5) первый коммит.
   Гарантия: keyId всегда сохраняется в объект проекта в IndexedDB,
   токен не слетает; новый проект на сохранённом ключе — за 2 клика.
   ============================================================ */

import { PROVIDER_TEMPLATES } from './settings-ui.js';
import {
  saveKeyProfile, getActiveKeyProfile, listKeyProfiles,
  saveProject, setActiveProject
} from './db.js';
import { configureGithub, checkAccess, commitEntries } from './github.js';
import { setAiProfile, ping } from './ai.js';
import { setCurrency, setGatewayPricing, TARIFF_ORDER, TARIFF_LABELS } from './economy.js';
import { switchTab } from './chat-ui.js';

const TOTAL_STEPS = 5;
const TEACHER_HINT = '📖 Подсказка учителя: где взять и как это работает';

const state = {
  step: 1,
  keyProfile: null,
  template: 'aitunnel',
  baseUrl: '',
  apiKey: '',
  githubToken: '',
  owner: '',
  repo: '',
  branch: 'main',
  memoryReady: false,
  interview: { what: '', who: '', main: '', rules: '' },
  bound: false
};

// ===================== DOM-УТИЛИТЫ =====================

function byId(id) {
  return document.getElementById(id);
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

function reportError(err) {
  if (window.forgeShowError) window.forgeShowError(String((err && err.message) || err));
}

function teacherHint(lines) {
  const details = el('details', { class: 'code-spoiler' });
  details.appendChild(el('summary', { text: TEACHER_HINT }));
  for (const line of lines) {
    details.appendChild(el('p', { class: 'wizard-step__hint', text: line }));
  }
  return details;
}

function rebindButton(id, handler) {
  const btn = byId(id);
  if (!btn) return null;
  const clone = btn.cloneNode(true);
  clone.setAttribute('data-forge-rebound', '1');
  if (btn.parentNode) btn.parentNode.replaceChild(clone, btn);
  clone.addEventListener('click', handler);
  return clone;
}

function labeled(labelText, inputNode, inputId) {
  const wrap = el('div', { class: 'v-form' });
  wrap.appendChild(el('label', { for: inputId || '', text: labelText }));
  wrap.appendChild(inputNode);
  return wrap;
}

function buildStep(stepId, titleText, hintLines, bodyNode) {
  const section = el('section', { id: stepId, class: 'wizard-step' });
  section.appendChild(el('h3', { class: 'wizard-step__title', text: titleText }));
  section.appendChild(bodyNode);
  section.appendChild(teacherHint(hintLines));
  return section;
}

// ===================== СБОРКА ШАГОВ =====================

function buildStep1() {
  const tplSelect = el('select', { id: 'obTemplate', class: 'select-input' });
  for (const key of Object.keys(PROVIDER_TEMPLATES)) {
    tplSelect.appendChild(el('option', { value: key, text: PROVIDER_TEMPLATES[key].label }));
  }
  tplSelect.addEventListener('change', function () {
    const tpl = PROVIDER_TEMPLATES[tplSelect.value] || PROVIDER_TEMPLATES.custom;
    state.template = tplSelect.value;
    const baseUrlInput = byId('obBaseUrl');
    if (baseUrlInput) baseUrlInput.value = tpl.baseUrl;
    const note = byId('obTemplateNote');
    if (note) note.textContent = 'Рекомендуемые модели: ' + Object.values(tpl.models).filter(Boolean).join(', ');
  });

  const form = el('div', { class: 'v-form' });
  form.appendChild(labeled('Шаблон площадки', tplSelect, 'obTemplate'));
  form.appendChild(labeled('Base URL шлюза', el('input', {
    id: 'obBaseUrl', class: 'text-input', 'auto-complete': 'off', placeholder: 'https://api.example.com/v1'
  }), 'obBaseUrl'));
  form.appendChild(labeled('API-ключ', el('input', {
    id: 'obApiKey', class: 'text-input', type: 'password', placeholder: 'sk-...'
  }), 'obApiKey'));
  form.appendChild(el('div', { id: 'obTemplateNote', class: 'console-note', text: '' }));
  form.appendChild(el('button', { id: 'btnObPing', class: 'btn btn--ghost btn--compact', type: 'button', text: '📡 Проверить ключ (ping)' }));
  form.appendChild(el('div', { id: 'obPingResult', class: 'console-note', text: '' }));

  return buildStep('obStep1', 'Шаг 1. Выбор шаблона AI-шлюза и ввод ключа', [
    'AI-шлюз — это «переходник» между ForgeCore и нейросетью. Площадки вроде AITUNNEL принимают оплату в рублях и дают сразу много моделей.',
    'Ключ (API-ключ) — длинная строка вроде sk-.... Её выдают в личном кабинете площадки после пополнения баланса. Вставьте ключ ниже: он сохранится в защищённый профиль и никогда не потеряется при настройке проектов.',
    'Поле Base URL можно править вручную: если вашей площадки нет в списке, выберите «Свой шлюз» и впишите её адрес.'
  ], form);
}

function buildStep2() {
  const form = el('div', { class: 'v-form' });
  form.appendChild(labeled('Репозиторий (owner/repo)', el('input', {
    id: 'obRepo', class: 'text-input', 'auto-complete': 'off', placeholder: 'username/my-forge-app'
  }), 'obRepo'));
  form.appendChild(labeled('Ветка', el('input', {
    id: 'obBranch', class: 'text-input', value: 'main', 'auto-complete': 'off'
  }), 'obBranch'));
  form.appendChild(labeled('Токен GitHub', el('input', {
    id: 'obGithubToken', class: 'text-input', type: 'password', placeholder: 'ghp_...'
  }), 'obGithubToken'));
  form.appendChild(el('button', { id: 'btnObCheckAccess', class: 'btn btn--ghost btn--compact', type: 'button', text: '🔐 Проверить доступ' }));
  form.appendChild(el('div', { id: 'obAccessResult', class: 'console-note', text: '' }));

  return buildStep('obStep2', 'Шаг 2. Подключение GitHub и права токена', [
    'GitHub — дом вашего кода. Репозиторий — папка проекта на сервере GitHub: owner — имя аккаунта, repo — имя репозитория.',
    'Токен создаётся в GitHub → Settings → Developer settings → Personal access tokens. Для работы нужны права repo (чтение и запись) и workflow.',
    'Если репозиторий пустой (404/409 на дереве) — это не ошибка: первый коммит создаст ветку автоматически.'
  ], form);
}

function buildStep3() {
  const form = el('div', { class: 'v-form' });
  form.appendChild(el('div', {
    id: 'obMemoryHint', class: 'console-note',
    text: 'Будут созданы: ARCHITECTURE.md, DEVLOG.md, .ai-rules.md'
  }));
  form.appendChild(el('button', { id: 'btnObInitMemory', class: 'btn btn--primary', type: 'button', text: '📄 Инициализировать память' }));
  form.appendChild(el('div', { id: 'obMemoryResult', class: 'console-note', text: '' }));

  return buildStep('obStep3', 'Шаг 3. Инициализация памяти', [
    'Память — три файла в корне репозитория. ARCHITECTURE.md — карта проекта: ИИ читает её, чтобы не потеряться в коде. DEVLOG.md — дневник изменений. .ai-rules.md — правила поведения ИИ.',
    'Их можно создать прямо сейчас одной кнопкой. Если репозиторий ещё пустой, этот шаг создаст и ветку, и файлы — вручную ничего делать не нужно.'
  ], form);
}

function buildStep4() {
  const form = el('div', { class: 'v-form' });
  form.appendChild(labeled('Что делаем? (суть продукта)', el('input', {
    id: 'obQ1', class: 'text-input', placeholder: 'Например: приложение для учёта домашних финансов', 'auto-complete': 'off'
  }), 'obQ1'));
  form.appendChild(labeled('Для кого это?', el('input', {
    id: 'obQ2', class: 'text-input', placeholder: 'Например: для себя и семьи', 'auto-complete': 'off'
  }), 'obQ2'));
  form.appendChild(labeled('Главный экран или функция?', el('input', {
    id: 'obQ3', class: 'text-input', placeholder: 'Например: список трат с итогами за месяц', 'auto-complete': 'off'
  }), 'obQ3'));
  form.appendChild(labeled('Что обязательно или запрещено?', el('input', {
    id: 'obQ4', class: 'text-input', placeholder: 'Например: без регистрации, данные только на устройстве', 'auto-complete': 'off'
  }), 'obQ4'));
  form.appendChild(el('button', { id: 'btnObMakeTz', class: 'btn btn--ghost btn--compact', type: 'button', text: '🧩 Собрать ТЗ из ответов' }));
  form.appendChild(el('pre', { id: 'obTzPreview', class: 'preview-card', text: 'Ответьте на вопросы и нажмите «Собрать ТЗ».' }));

  return buildStep('obStep4', 'Шаг 4. Мини-интервью идеи', [
    'Ответьте на четыре коротких вопроса простыми словами — как рассказали бы другу. Из ответов соберётся стартовое ТЗ для Техника.',
    'Не бойтесь неточности: на следующем шаге всё можно переписать, а Теоретик в чате поможет уточнить детали.'
  ], form);
}

function buildStep5() {
  const form = el('div', { class: 'v-form' });
  form.appendChild(el('div', { id: 'obSummary', class: 'preview-card', text: '' }));
  form.appendChild(el('div', { id: 'obFinishResult', class: 'console-note', text: '' }));

  return buildStep('obStep5', 'Шаг 5. Первый коммит', [
    'Коммит — точка сохранения в истории Git. Первый коммит положит в репозиторий README с вашим ТЗ и чистую память проекта.',
    'После завершения проект появится в списке «Проекты», ключ привяжется к нему навсегда (keyId), и можно сразу открыть чат с Теоретиком.'
  ], form);
}

// ===================== СБОРКА МОДАЛЬНОГО ОКНА =====================

function ensureOnboardingModal() {
  const existing = byId('onboardingModal');
  if (existing) return existing;

  const body = el('div', { id: 'obBody', class: 'modal__body wizard-body' });
  body.appendChild(buildStep1());
  body.appendChild(buildStep2());
  body.appendChild(buildStep3());
  body.appendChild(buildStep4());
  body.appendChild(buildStep5());

  const progress = el('span', { id: 'obProgress', class: 'wizard-step-indicator', text: '1/' + TOTAL_STEPS });
  const closeBtn = el('button', {
    id: 'btnObClose', class: 'icon-btn', type: 'button', 'aria-label': 'Закрыть мастера', text: '×'
  });
  const headerActions = el('div', { class: 'screen-header__actions' });
  headerActions.appendChild(progress);
  headerActions.appendChild(closeBtn);

  const header = el('header', { class: 'modal__header' });
  header.appendChild(el('h2', { id: 'obTitle', class: 'modal__title', text: '🚀 Мастер старта' }));
  header.appendChild(headerActions);

  const backBtn = el('button', { id: 'btnObBack', class: 'btn btn--ghost btn--compact', type: 'button', text: '← Назад' });
  const skipBtn = el('button', { id: 'btnObSkip', class: 'btn btn--ghost btn--compact', type: 'button', text: 'Пропустить' });
  const nextBtn = el('button', { id: 'btnObNext', class: 'btn btn--primary btn--compact', type: 'button', text: 'Далее →' });
  const footer = el('footer', { class: 'modal__footer' });
  footer.appendChild(backBtn);
  footer.appendChild(skipBtn);
  footer.appendChild(nextBtn);

  const card = el('div', { class: 'modal__card modal__card--fullscreen' });
  card.appendChild(header);
  card.appendChild(body);
  card.appendChild(footer);

  const modal = el('div', {
    id: 'onboardingModal', class: 'modal modal--fullscreen', hidden: '',
    role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'obTitle'
  });
  modal.appendChild(card);
  document.body.appendChild(modal);

  closeBtn.addEventListener('click', closeOnboarding);
  backBtn.addEventListener('click', function () { goStep(state.step - 1); });
  skipBtn.addEventListener('click', function () { goStep(state.step + 1); });
  nextBtn.addEventListener('click', handleNext);
  byId('btnObPing').addEventListener('click', runPing);
  byId('btnObCheckAccess').addEventListener('click', runAccessCheck);
  byId('btnObInitMemory').addEventListener('click', runInitMemory);
  byId('btnObMakeTz').addEventListener('click', renderTzPreview);

  return modal;
}

// ===================== НАВИГАЦИЯ ПО ШАГАМ =====================

function goStep(target) {
  const next = Math.max(1, Math.min(TOTAL_STEPS, target));
  state.step = next;
  for (let i = 1; i <= TOTAL_STEPS; i += 1) {
    const section = byId('obStep' + i);
    if (section) section.classList.toggle('wizard-step--active', i === next);
  }
  const progress = byId('obProgress');
  if (progress) progress.textContent = next + '/' + TOTAL_STEPS;
  const back = byId('btnObBack');
  if (back) back.style.visibility = next === 1 ? 'hidden' : 'visible';
  const nextBtn = byId('btnObNext');
  if (nextBtn) nextBtn.textContent = next === TOTAL_STEPS ? '🚀 Создать проект' : 'Далее →';
  const body = byId('obBody');
  if (body) body.scrollTop = 0;
}

async function handleNext() {
  try {
    if (state.step === 1) {
      await applyStep1();
    } else if (state.step === 2) {
      await applyStep2();
    } else if (state.step === 4) {
      collectInterview();
    }
    if (state.step === TOTAL_STEPS) {
      await finishOnboarding();
      return;
    }
    goStep(state.step + 1);
  } catch (err) {
    toast('Шаг не завершён: ' + (err.message || err), 'error');
    reportError(err);
  }
}

// ===================== ШАГ 1: ШЛЮЗ И КЛЮЧ =====================

async function applyStep1() {
  const baseUrlInput = byId('obBaseUrl');
  const apiKeyInput = byId('obApiKey');
  const baseUrl = baseUrlInput ? String(baseUrlInput.value || '').trim() : '';
  const apiKey = apiKeyInput ? String(apiKeyInput.value || '').trim() : '';
  const tpl = PROVIDER_TEMPLATES[state.template] || PROVIDER_TEMPLATES.custom;
  state.baseUrl = baseUrl || tpl.baseUrl;
  state.apiKey = apiKey;

  const tariffs = {};
  for (const name of TARIFF_ORDER) {
    tariffs[name] = {
      label: TARIFF_LABELS[name],
      model: tpl.models.technician || '',
      inputPrice: tpl.rates.inputPrice,
      outputPrice: tpl.rates.outputPrice,
      coef: tpl.rates.coef
    };
  }
  state.keyProfile = await saveKeyProfile({
    id: state.keyProfile ? state.keyProfile.id : undefined,
    name: 'Шлюз ' + tpl.label,
    provider: state.template,
    baseUrl: state.baseUrl,
    apiKey: state.apiKey,
    githubToken: state.githubToken || '',
    models: Object.assign({}, tpl.models),
    tariffs: tariffs,
    isActive: true
  });
  setCurrency(tpl.currency);
  setGatewayPricing(tpl.gatewayPricing);
  setAiProfile({
    baseUrl: state.baseUrl,
    apiKey: state.apiKey,
    fallbackModel: tpl.models.technician || 'deepseek-v4.1-flash-1017',
    models: Object.assign({}, tpl.models)
  });
  toast('Профиль ключа сохранён (ID: ' + String(state.keyProfile.id).slice(0, 8) + ')', 'success');
}

async function runPing() {
  const result = byId('obPingResult');
  const btn = byId('btnObPing');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Проверяю...'; }
  try {
    await applyStep1();
    const res = await ping();
    if (result) {
      result.textContent = res.ok
        ? '✅ Связь есть: ответ за ' + res.ms + ' мс (модель ' + res.model + ')'
        : '❌ Нет связи: ' + (res.error || 'неизвестная ошибка');
    }
    toast(res.ok ? 'Ключ работает' : 'Ключ не прошёл проверку', res.ok ? 'success' : 'error');
  } catch (err) {
    if (result) result.textContent = '❌ Ошибка проверки: ' + (err.message || err);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '📡 Проверить ключ (ping)'; }
  }
}

// ===================== ШАГ 2: GITHUB =====================

async function applyStep2() {
  const repoRaw = String((byId('obRepo') || {}).value || '').trim();
  const branch = String((byId('obBranch') || {}).value || '').trim() || 'main';
  const token = String((byId('obGithubToken') || {}).value || '').trim();
  const parts = repoRaw.split('/').map(function (s) { return s.trim(); }).filter(Boolean);
  if (parts.length === 2) {
    state.owner = parts[0];
    state.repo = parts[1];
  } else {
    state.repo = parts[0] || state.repo || '';
  }
  state.branch = branch;
  state.githubToken = token;

  if (token || repoRaw) {
    state.keyProfile = await saveKeyProfile({
      id: state.keyProfile ? state.keyProfile.id : undefined,
      name: state.keyProfile ? state.keyProfile.name : 'Шлюз ForgeCore',
      provider: state.keyProfile ? state.keyProfile.provider : 'custom',
      baseUrl: state.keyProfile ? state.keyProfile.baseUrl : state.baseUrl,
      apiKey: state.keyProfile ? state.keyProfile.apiKey : state.apiKey,
      githubToken: state.githubToken,
      models: state.keyProfile ? state.keyProfile.models : {},
      tariffs: state.keyProfile ? state.keyProfile.tariffs : {},
      isActive: true
    });
  }
  configureGithub({ owner: state.owner, repo: state.repo, branch: state.branch, token: state.githubToken });
}

async function runAccessCheck() {
  const out = byId('obAccessResult');
  const btn = byId('btnObCheckAccess');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Проверяю...'; }
  try {
    await applyStep2();
    const acc = await checkAccess();
    if (out) {
      out.textContent = (acc.ok ? '✅ Доступ к репозиторию есть' : '❌ Репозиторий недоступен')
        + '\n' + (acc.emptyRepo ? '• Репозиторий пустой — первый коммит создаст ветку' : '• Ветка ' + state.branch + ' существует')
        + '\n' + (acc.canWrite ? '✅ Права на запись подтверждены' : '⚠ Права на запись не подтверждены')
        + '\n' + (acc.hasActions ? '✅ GitHub Actions доступны' : '• GitHub Actions недоступны')
        + '\n' + acc.message;
    }
    toast(acc.ok && acc.canWrite ? 'GitHub готов к работе' : 'Проверьте токен и права', acc.ok && acc.canWrite ? 'success' : 'error');
  } catch (err) {
    if (out) out.textContent = '❌ Ошибка проверки доступа: ' + (err.message || err);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🔐 Проверить доступ'; }
  }
}

// ===================== ШАГ 3: ПАМЯТЬ =====================

async function runInitMemory() {
  const out = byId('obMemoryResult');
  const btn = byId('btnObInitMemory');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Создаю файлы...'; }
  try {
    await applyStep2();
    if (!state.owner || !state.repo) throw new Error('Сначала укажите репозиторий (owner/repo) на шаге 2');
    if (!state.githubToken) throw new Error('Сначала укажите токен GitHub на шаге 2');
    configureGithub({ owner: state.owner, repo: state.repo, branch: state.branch, token: state.githubToken });
    const files = buildMemoryFiles(state.repo);
    const entries = [];
    for (const path of Object.keys(files)) entries.push({ path: path, content: files[path] });
    await commitEntries(entries, 'ForgeCore: инициализация памяти проекта');
    state.memoryReady = true;
    if (out) out.textContent = '✅ Память создана: ARCHITECTURE.md, DEVLOG.md, .ai-rules.md в ветке ' + state.branch;
    toast('Память инициализирована', 'success');
  } catch (err) {
    if (out) out.textContent = '❌ ' + (err.message || err);
    toast('Не удалось создать память', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '📄 Инициализировать память'; }
  }
}

function buildMemoryFiles(repoName) {
  return {
    'ARCHITECTURE.md': '# ARCHITECTURE — ' + repoName
      + '\n\n## Назначение проекта\n(заполнится после интервью)\n',
    'DEVLOG.md': '# DEVLOG — ' + repoName
      + '\n\n| Дата | Что сделано |\n|---|---|\n| '
      + new Date().toLocaleDateString('ru-RU') + ' | Инициализация памяти ForgeCore |\n',
    '.ai-rules.md': '# .ai-rules — правила ИИ ForgeCore\n\n'
      + '1. Пиши код полностью, без сокращений и заглушек.\n'
      + '2. Держи файлы в диапазоне 150–300 строк.\n'
      + '3. Сверяйся с ARCHITECTURE.md перед изменениями.\n'
      + '4. Перед правкой файла сохраняй снапшот.\n'
  };
}

// ===================== ШАГ 4: ИНТЕРВЬЮ И ТЗ =====================

function collectInterview() {
  state.interview = {
    what: String((byId('obQ1') || {}).value || '').trim(),
    who: String((byId('obQ2') || {}).value || '').trim(),
    main: String((byId('obQ3') || {}).value || '').trim(),
    rules: String((byId('obQ4') || {}).value || '').trim()
  };
}

function buildTzText() {
  const iv = state.interview;
  return [
    '=== ТЗ ДЛЯ ТЕХНИКА ===',
    '',
    'Цель: ' + (iv.what || '(не описано — уточнить в чате с Теоретиком)'),
    'Аудитория: ' + (iv.who || '(не указана)'),
    'Главный экран / функция: ' + (iv.main || '(не выбрана)'),
    'Ограничения и правила: ' + (iv.rules || '(нет)'),
    '',
    'Критерии приёмки: приложение собирается, запускается на Android и выполняет главную функцию.'
  ].join('\n');
}

function renderTzPreview() {
  collectInterview();
  const preview = byId('obTzPreview');
  if (preview) preview.textContent = buildTzText();
}

// ===================== ШАГ 5: ПЕРВЫЙ КОММИТ И ПРОЕКТ =====================

function renderSummary() {
  const out = byId('obSummary');
  if (!out) return;
  out.innerHTML = '';
  const tpl = PROVIDER_TEMPLATES[state.template] || {};
  out.appendChild(el('span', { class: 'preview-card__title', text: 'Проект: ' + (state.repo || '(репозиторий не указан)') }));
  out.appendChild(el('span', {
    class: 'preview-card__meta',
    text: 'Шлюз: ' + (tpl.label || 'свой') + ' • ключ привязан (keyId будет сохранён)'
  }));
  out.appendChild(el('span', {
    class: 'preview-card__meta',
    text: 'GitHub: ' + (state.owner ? state.owner + '/' + state.repo + ' @ ' + state.branch : 'не подключён')
  }));
  out.appendChild(el('span', {
    class: 'preview-card__meta',
    text: 'Память: ' + (state.memoryReady ? 'инициализирована' : 'будет создана при первом коммите (если GitHub подключён)')
  }));
}

async function finishOnboarding() {
  if (!state.keyProfile) await applyStep1();
  collectInterview();
  renderSummary();
  const out = byId('obFinishResult');
  try {
    const project = await saveProject({
      owner: state.owner || '',
      repo: state.repo || '',
      branch: state.branch || 'main',
      keyId: state.keyProfile ? state.keyProfile.id : null,
      isActive: true
    });
    await setActiveProject(project.id);
    if (out) out.textContent = '✅ Проект «' + (state.repo || project.id) + '» создан и активен. Ключ (keyId) привязан навсегда.';
    if (state.owner && state.repo && state.githubToken) {
      try {
        configureGithub({ owner: state.owner, repo: state.repo, branch: state.branch, token: state.githubToken });
        await commitEntries(buildFirstCommitEntries(), 'ForgeCore: первый коммит — старт проекта');
        if (out) out.textContent += ' Первый коммит отправлен в GitHub.';
      } catch (commitErr) {
        if (out) out.textContent += ' ⚠ Первый коммит не отправлен: ' + (commitErr.message || commitErr);
      }
    }
    window.dispatchEvent(new CustomEvent('forgecore:project-ready', { detail: { projectId: project.id } }));
    closeOnboarding();
    switchTab('chat');
    toast('Добро пожаловать в ForgeCore! Проект готов.', 'success');
  } catch (err) {
    if (out) out.textContent = '❌ Ошибка создания проекта: ' + (err.message || err);
    toast('Проект не создан', 'error');
    reportError(err);
  }
}

function buildFirstCommitEntries() {
  const repoName = state.repo || 'project';
  const memory = buildMemoryFiles(repoName);
  const readme = '# ' + repoName + '\n\nСоздано автономной студией ForgeCore.\n\n' + buildTzText() + '\n';
  return [
    { path: 'README.md', content: readme },
    { path: 'ARCHITECTURE.md', content: memory['ARCHITECTURE.md'] },
    { path: 'DEVLOG.md', content: memory['DEVLOG.md'] },
    { path: '.ai-rules.md', content: memory['.ai-rules.md'] }
  ];
}

// ===================== ОТКРЫТИЕ / ЗАКРЫТИЕ =====================

export function openOnboarding() {
  ensureOnboardingModal();
  const modal = byId('onboardingModal');
  if (!modal) return false;
  state.step = 1;
  state.memoryReady = false;
  const tpl = PROVIDER_TEMPLATES[state.template] || PROVIDER_TEMPLATES.aitunnel;
  const baseUrlInput = byId('obBaseUrl');
  if (baseUrlInput && !baseUrlInput.value) baseUrlInput.value = tpl.baseUrl;
  const tplSelect = byId('obTemplate');
  if (tplSelect) tplSelect.value = state.template;
  goStep(1);
  modal.hidden = false;
  return true;
}

export function closeOnboarding() {
  const modal = byId('onboardingModal');
  if (modal) modal.hidden = true;
  return true;
}

// ===================== НОВЫЙ ПРОЕКТ ЗА 2 КЛИКА (СОХРАНЁННЫЙ КЛЮЧ) =====================

export async function createProjectFromSavedKey() {
  let key = await getActiveKeyProfile();
  if (!key) {
    const list = await listKeyProfiles();
    key = list[0] || null;
  }
  if (!key) {
    toast('Сохранённого ключа нет — запустите Мастер старта', 'error');
    openOnboarding();
    return null;
  }
  const modal = ensureQuickProjectModal(key);
  modal.hidden = false;
  return key;
}

function ensureQuickProjectModal(key) {
  let modal = byId('quickProjectModal');
  if (modal) return modal;

  const repoInput = el('input', { id: 'quickRepo', class: 'text-input', placeholder: 'username/my-forge-app', 'auto-complete': 'off' });
  const branchInput = el('input', { id: 'quickBranch', class: 'text-input', value: 'main', 'auto-complete': 'off' });
  const createBtn = el('button', { id: 'btnQuickCreate', class: 'btn btn--primary', type: 'button', text: '🚀 Создать проект' });
  const cancelBtn = el('button', { id: 'btnQuickCancel', class: 'btn btn--ghost', type: 'button', text: 'Отмена' });

  const form = el('div', { class: 'modal__body v-form' });
  form.appendChild(el('p', {
    class: 'wizard-step__hint',
    text: 'Ключ «' + (key.name || 'шлюз') + '» уже сохранён. Укажите репозиторий — и проект готов: keyId привяжется автоматически, токен не потеряется.'
  }));
  form.appendChild(labeled('Репозиторий (owner/repo)', repoInput, 'quickRepo'));
  form.appendChild(labeled('Ветка', branchInput, 'quickBranch'));
  const actions = el('div', { class: 'preview-card__actions' });
  actions.appendChild(createBtn);
  actions.appendChild(cancelBtn);
  form.appendChild(actions);

  const closeBtn = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Закрыть', text: '×' });
  const header = el('header', { class: 'modal__header' });
  header.appendChild(el('h2', { class: 'modal__title', text: '⚡ Новый проект на сохранённом ключе' }));
  header.appendChild(closeBtn);

  const card = el('div', { class: 'modal__card' });
  card.appendChild(header);
  card.appendChild(form);

  modal = el('div', { id: 'quickProjectModal', class: 'modal', hidden: '', role: 'dialog', 'aria-modal': 'true' });
  modal.appendChild(card);
  document.body.appendChild(modal);

  const closeModal = function () { modal.hidden = true; };
  modal.addEventListener('click', function (event) { if (event.target === modal) closeModal(); });
  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);

  createBtn.addEventListener('click', async function () {
    const raw = String(repoInput.value || '').trim();
    const parts = raw.split('/').map(function (s) { return s.trim(); }).filter(Boolean);
    if (parts.length !== 2) {
      toast('Укажите репозиторий в формате owner/repo', 'error');
      return;
    }
    createBtn.disabled = true;
    try {
      const project = await saveProject({
        owner: parts[0],
        repo: parts[1],
        branch: String(branchInput.value || '').trim() || 'main',
        keyId: key.id,
        isActive: true
      });
      await setActiveProject(project.id);
      configureGithub({ owner: parts[0], repo: parts[1], branch: project.branch, token: key.githubToken || '' });
      try {
        const memory = buildMemoryFiles(parts[1]);
        const entries = [];
        for (const path of Object.keys(memory)) entries.push({ path: path, content: memory[path] });
        await commitEntries(entries, 'ForgeCore: инициализация памяти проекта');
      } catch (commitErr) {
        toast('Проект создан, но память не отправлена: ' + (commitErr.message || commitErr), 'error');
      }
      window.dispatchEvent(new CustomEvent('forgecore:project-ready', { detail: { projectId: project.id } }));
      closeModal();
      switchTab('chat');
      toast('Проект «' + parts[1] + '» создан за 2 клика — ключ сохранён', 'success');
    } catch (err) {
      toast('Не удалось создать проект: ' + (err.message || err), 'error');
      reportError(err);
    } finally {
      createBtn.disabled = false;
    }
  });

  return modal;
}

// ===================== ИНИЦИАЛИЗАЦИЯ =====================

export function initOnboarding() {
  if (state.bound) return true;
  state.bound = true;
  ensureOnboardingModal();
  rebindButton('btnStartWizard', openOnboarding);

  const drawerBody = byId('drawerBody');
  if (drawerBody && !byId('btnDrawerWizard')) {
    const wizardItem = el('button', { id: 'btnDrawerWizard', class: 'drawer__item', type: 'button', text: '🚀 Мастер старта' });
    wizardItem.addEventListener('click', openOnboarding);
    drawerBody.insertBefore(wizardItem, drawerBody.firstChild);
  }

  const projectsHeader = document.querySelector('#screenProjects .screen-header');
  if (projectsHeader && !byId('btnQuickProject')) {
    const quickBtn = el('button', {
      id: 'btnQuickProject', class: 'btn btn--ghost btn--compact', type: 'button',
      text: '⚡ За 2 клика (сохранённый ключ)'
    });
    quickBtn.addEventListener('click', function () {
      createProjectFromSavedKey().catch(reportError);
    });
    projectsHeader.appendChild(quickBtn);
  }
  return true;
}
