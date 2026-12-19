/* ============================================================
   ForgeCore — parser.js (ШАГ 5): глобальный мульти-парсер
   ответов модели и адаптивный Diff Guard.
   Извлекает все файлы из ответа (4 кавычки, 3 кавычки,
   first-line // file:, XML-теги), блоки ТЗ и Рецепта,
   собирает заголовки коммитов и защищает от усечения кода.
   ============================================================ */

const FENCE_BLOCK_RE = /(`{4}|`{3})[ \t]*([A-Za-z0-9#+.-]+)?[ \t]*(?::[ \t]*([^\n`]+?))?[ \t]*\r?\n([\s\S]*?)\1(?!`)/g;
const XML_FILE_RE = /<(file|artifact)\s+(?:path|name)\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gi;
const SPEC_MARKER_RE = /===\s*ТЗ ДЛЯ ТЕХНИКА\s*===/i;
const RECIPE_MARKER_RE = /===\s*РЕЦЕПТ ДЛЯ ТЕХНИКА\s*===/i;

const EXT_LANG = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', json: 'json', html: 'html', css: 'css',
  md: 'markdown', py: 'python', yml: 'yaml', yaml: 'yaml', svg: 'xml'
};

// ===================== ВСПОМОГАТЕЛЬНЫЕ =====================

export function languageFromPath(path) {
  const m = String(path || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m && EXT_LANG[m[1]] ? EXT_LANG[m[1]] : '';
}

function normalizePath(raw) {
  let p = String(raw || '').trim();
  p = p.replace(/^[`"'<\s]+/, '').replace(/[`"'>\s]+$/, '');
  p = p.replace(/^\.\//, '').replace(/^\/+/, '');
  return p;
}

function isPlausiblePath(p) {
  if (!p || p.length > 200) return false;
  if (/^https?:\/\//i.test(p)) return false;
  if (!/^[A-Za-zА-Яа-яЁё0-9_@#%+.~\/()\[\]-]+$/.test(p)) return false;
  return /\.[A-Za-z0-9]{1,10}$/.test(p) || p.includes('/');
}

function pathFromFirstLine(line) {
  const m = String(line || '').match(/^[ \t]*(?:\/\/|#|%|<!--|;)[ \t]*(.*)$/);
  if (!m) return null;
  let rest = m[1].replace(/(?:-->|\*\/)\s*$/, '').trim();
  rest = rest.replace(/^(?:file|filename|path|файл|путь)\s*[:=]?\s*/i, '');
  rest = rest.replace(/^["'`]+/, '').replace(/["'`]+$/, '').trim();
  return rest && isPlausiblePath(rest) ? rest : null;
}

// ===================== ПАРСИНГ ФАЙЛОВ ИЗ ОТВЕТА =====================

/**
 * Глобальный (/g) поиск ВСЕХ файлов в ответе без остановки на первом совпадении.
 * Поддерживает: ````lang:path, ```lang:path, ``` с первой строкой "// file: path",
 * а также XML-теги <file path="...">...</file>.
 */
export function parseFilesFromResponse(text) {
  const source = String(text == null ? '' : text);
  const found = new Map();

  FENCE_BLOCK_RE.lastIndex = 0;
  let m;
  while ((m = FENCE_BLOCK_RE.exec(source)) !== null) {
    const fence = m[1];
    const lang = (m[2] || '').toLowerCase();
    let path = m[3] ? normalizePath(m[3]) : null;
    let code = m[4] || '';

    if (!path) {
      const firstLineEnd = code.indexOf('\n');
      const firstLine = firstLineEnd === -1 ? code : code.slice(0, firstLineEnd);
      const fromComment = pathFromFirstLine(firstLine);
      if (fromComment) {
        path = normalizePath(fromComment);
        code = firstLineEnd === -1 ? '' : code.slice(firstLineEnd + 1);
      }
    }
    if (!path || !isPlausiblePath(path)) continue;

    code = code.replace(/\s+$/, '');
    if (!code.trim()) continue;

    found.set(path, {
      path,
      language: lang || languageFromPath(path),
      code,
      fence
    });
  }

  XML_FILE_RE.lastIndex = 0;
  let x;
  while ((x = XML_FILE_RE.exec(source)) !== null) {
    const path = normalizePath(x[2]);
    if (!isPlausiblePath(path)) continue;
    const code = (x[3] || '').replace(/\s+$/, '');
    if (!code.trim()) continue;
    found.set(path, { path, language: languageFromPath(path), code, fence: 'xml' });
  }

  return Array.from(found.values());
}

/** Вырезает из текста все fenced-блоки кода (4 и 3 кавычки) и инлайн-код. */
export function stripFencedCode(text) {
  return String(text == null ? '' : text)
    .replace(/````[\s\S]*?````/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

// ===================== БЛОКИ ТЗ И РЕЦЕПТА =====================

function extractMarkedBlock(text, markerRe) {
  const source = String(text == null ? '' : text);
  markerRe.lastIndex = 0;
  const match = markerRe.exec(source);
  if (!match) return '';
  let rest = source.slice(match.index + match[0].length);
  const nextMarker = rest.search(/\n[ \t]*===[^=\n]+===[ \t]*(?:\n|$)/);
  if (nextMarker !== -1) rest = rest.slice(0, nextMarker);
  return rest.trim();
}

/** Блок «=== ТЗ ДЛЯ ТЕХНИКА ===» — для передачи в строку ввода Техника в один тап. */
export function extractTechSpec(text) {
  return extractMarkedBlock(text, SPEC_MARKER_RE);
}

/** Блок «=== РЕЦЕПТ ДЛЯ ТЕХНИКА ===» — диагностика Доктора для Техника. */
export function extractRecipe(text) {
  return extractMarkedBlock(text, RECIPE_MARKER_RE);
}

// ===================== ЗАГОЛОВОК КОММИТА =====================

function cutAtWord(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut.replace(/[,;:\s]+$/, '');
}

function capitalize(text) {
  const s = String(text || '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * Осмысленный заголовок коммита из краткой сводки ответа.
 * Никогда не возвращает пустую строку или заглушку "update".
 */
export function makeCommitTitle(text) {
  const source = String(text == null ? '' : text);
  const prose = stripFencedCode(source)
    .replace(/===\s*(?:ТЗ|РЕЦЕПТ)\s+ДЛЯ ТЕХНИКА\s*===/gi, ' ')
    .replace(/[#>*_`~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let candidate = '';
  const sentenceMatch = prose.match(/^[\s(]*([^.!?…]{6,140}[.!?…]?)/);
  if (sentenceMatch) candidate = sentenceMatch[1].trim();
  if (candidate.length > 72) candidate = cutAtWord(candidate, 72);
  const isGeneric = /^(?:готово|ок|done|update|обновление|сделано)$/i.test(candidate);
  if (candidate.length >= 8 && !isGeneric) {
    return capitalize(candidate);
  }

  const files = parseFilesFromResponse(source);
  if (files.length > 0) {
    const names = files.slice(0, 3).map((f) => f.path).join(', ');
    const more = files.length > 3 ? ' +' + (files.length - 3) : '';
    return ('Обновление файлов: ' + names + more).slice(0, 72);
  }
  return 'ForgeCore: шаг развития проекта';
}

// ===================== СЧЁТ СТРОК И DIFF GUARD =====================

export function countCodeLines(text) {
  const str = String(text == null ? '' : text);
  if (!str.trim()) return 0;
  return str.replace(/\s+$/, '').split('\n').length;
}

export const DIFF_GUARD_DEFAULTS = {
  enabled: true,      // тумблер Пульта ИИ
  targetMin: 250,      // целевой размер файла, строк
  targetMax: 450,      // верх целевого диапазона
  warnMax: 650,        // жёсткий порог оценки
  shrinkRatio: 0.3,   // порог подозрительного сокращения кода (30%)
  minOldLines: 80      // не проверяем сокращение в крошечных файлах
};

let diffConfig = Object.assign({}, DIFF_GUARD_DEFAULTS);

export function setDiffGuardConfig(partial) {
  Object.assign(diffConfig, partial || {});
  return getDiffGuardConfig();
}

export function getDiffGuardConfig() {
  return Object.assign({}, diffConfig);
}

function normalizeOldFiles(oldFiles) {
  const map = {};
  if (Array.isArray(oldFiles)) {
    for (const f of oldFiles) { if (f && f.path) map[f.path] = f.content; }
  } else if (oldFiles && typeof oldFiles === 'object') {
    Object.assign(map, oldFiles);
  }
  return map;
}

/**
 * Проверяет процент сокращения кода и размеры файлов.
 * При срабатывании предупреждения UI даёт выбор:
 * «Подтвердить сокращение (рефакторинг)» или «Вернуть полный код без сокращений».
 */
export function evaluateDiff(newFiles, oldFiles) {
  const cfg = diffConfig;
  const oldMap = normalizeOldFiles(oldFiles);
  const reports = [];
  const warnings = [];
  const notes = [];
  const warnedPaths = [];

  for (const file of Array.isArray(newFiles) ? newFiles : []) {
    if (!file || !file.path || file.content == null) continue;
    const newLines = countCodeLines(file.content);
    const hasOld = Object.prototype.hasOwnProperty.call(oldMap, file.path);
    const oldLines = hasOld ? countCodeLines(oldMap[file.path]) : null;
    let verdict = 'ok';

    if (oldLines != null && oldLines >= cfg.minOldLines && newLines < oldLines) {
      const shrink = (oldLines - newLines) / oldLines;
      if (shrink >= cfg.shrinkRatio) {
        verdict = 'shrink';
        warnings.push('⚠ ' + file.path + ': код сокращён на ' + Math.round(shrink * 100) + '% (' + oldLines + ' → ' + newLines + ' строк). Возможно, модель вырезала важные части.');
        warnedPaths.push(file.path);
      }
    }

    if (newLines > cfg.warnMax) {
      if (verdict === 'ok') verdict = 'oversize';
      warnings.push('⚠ ' + file.path + ': файл вырос до ' + newLines + ' строк (порог ' + cfg.warnMax + ') — лучше разбить на модули.');
      if (!warnedPaths.includes(file.path)) warnedPaths.push(file.path);
    } else if (newLines >= cfg.targetMax) {
      notes.push('Крупный файл: ' + file.path + ' — ' + newLines + ' строк (целевой диапазон ' + cfg.targetMin + '–' + cfg.targetMax + ').');
      if (verdict === 'ok') verdict = 'large';
    }

    reports.push({ path: file.path, newLines, oldLines, verdict });
  }

  return {
    ok: warnings.length === 0,
    enabled: cfg.enabled,
    warnings,
    notes,
    reports,
    warnedPaths
  };
}

/**
 * Применяет решение пользователя по предупреждениям Diff Guard:
 * 'accept' — подтвердить сокращение (рефакторинг), файлы применяются как есть;
 * 'restore' — вернуть полный код без сокращений: сокращённые файлы
 * пропускаются в этом коммите (остаются прежние версии).
 */
export function resolveDiffGuard(report, decision) {
  if (!report || report.ok) return { apply: true, skipPaths: [] };
  if (decision === 'restore') return { apply: true, skipPaths: report.warnedPaths.slice() };
  return { apply: true, skipPaths: [] };
}

/** Убирает из списка файлов пути из skipPaths (для 'restore' из Diff Guard). */
export function excludeFiles(files, pathsToExclude) {
  const skip = new Set(Array.isArray(pathsToExclude) ? pathsToExclude : []);
  return (Array.isArray(files) ? files : []).filter((f) => f && f.path && !skip.has(f.path));
}
