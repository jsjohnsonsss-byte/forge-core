/* ============================================================
   ForgeCore — github.js (ШАГ 4): шлюз к GitHub REST API.
   Base64 для UTF-8/кириллицы, честная проверка прав доступа,
   двухрежимный коммиттер (Contents API + Git Trees API),
   откаты, массовые удаления, чистый сброс проекта,
   синхронизация дерева в ARCHITECTURE.md и диагностика
   упавших запусков GitHub Actions для вкладки «Доктор».
   ============================================================ */

import { universalFetch } from './net.js';

const API = 'https://api.github.com';
const NOT_FOUND = [404, 409]; // 404 и 409 (Git Repository is empty) — «нет данных», а не катастрофа
const CODE_EXT = /\.(html?|css|mjs|js|ts|json|ya?ml|txt|md|py|xml|svg)$/i;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|mp3|wav|ogg|zip|apk|woff2?|ttf)$/i;
const IGNORE_DIR = /(^|\/)(node_modules|dist|build|\.git)\//i;
const MEMORY_PATHS = ['ARCHITECTURE.md', 'DEVLOG.md', '.ai-rules.md'];
const TREE_START = '<!-- FORGE-TREE:START -->';
const TREE_END = '<!-- FORGE-TREE:END -->';

let ctx = { owner: '', repo: '', branch: 'main', token: '' };

// ===================== КОНФИГУРАЦИЯ И ТРАНСПОРТ =====================

export function configureGithub(cfg = {}) {
  ctx = {
    owner: cfg.owner || '',
    repo: cfg.repo || '',
    branch: cfg.branch || 'main',
    token: cfg.token || ''
  };
  return Object.assign({}, ctx);
}

export function getGithubContext() { return Object.assign({}, ctx); }

export function isConfigured() {
  return Boolean(ctx.owner && ctx.repo);
}

function rp() { return ctx.owner + '/' + ctx.repo; }

function encodePath(path) {
  return String(path).split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

// ===================== BASE64 ДЛЯ UTF-8 И КИРИЛЛИЦЫ =====================

export function encodeBase64(text) {
  const bytes = new TextEncoder().encode(String(text == null ? '' : text));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function decodeBase64(b64) {
  const bin = atob(String(b64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

/** Единый вызов GitHub API. tolerant=true прощает 404/409 (нет данных), иначе бросает ошибку. */
async function gh(method, path, body, tolerant) {
  const headers = {
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (ctx.token) headers['Authorization'] = 'Bearer ' + ctx.token;
  const res = await universalFetch(path.startsWith('http') ? path : API + path, {
    method,
    headers,
    body: body == null ? null : body
  });
  if (res.ok) return res;
  if (tolerant && NOT_FOUND.includes(res.status)) return res;
  throw new Error('GitHub ' + method + ' ' + path + ' → ' + res.status + ' ' + String(res.text || '').slice(0, 160));
}

// ===================== ЧТЕНИЕ ФАЙЛОВ (409 = 404) =====================

export async function getFile(path) {
  const res = await gh('GET', '/repos/' + rp() + '/contents/' + encodePath(path) + '?ref=' + encodeURIComponent(ctx.branch), null, true);
  if (!res.ok || !res.data || Array.isArray(res.data)) return null; // 404/409 или это папка
  const raw = res.data.content ? String(res.data.content).replace(/\s/g, '') : '';
  return { path, sha: res.data.sha || '', content: raw ? decodeBase64(raw) : '' };
}

export async function getFileSha(path) {
  const res = await gh('GET', '/repos/' + rp() + '/contents/' + encodePath(path) + '?ref=' + encodeURIComponent(ctx.branch), null, true);
  if (!res.ok || !res.data || Array.isArray(res.data)) return null;
  return { path, sha: res.data.sha || '' };
}

export async function getMemoryFiles() {
  const result = {};
  await Promise.all(MEMORY_PATHS.map(async (p) => {
    const f = await getFile(p);
    result[p] = f ? f.content : null;
  }));
  return result;
}

/** SHA головного коммита ветки; null — если репозиторий пустой (404/409). */
export async function tryHead() {
  const res = await gh('GET', '/repos/' + rp() + '/git/ref/heads/' + encodeURIComponent(ctx.branch), null, true);
  if (!res.ok || !res.data || !res.data.object) return null;
  return res.data.object.sha || null;
}

export async function getTree(sha) {
  if (!sha) return [];
  const res = await gh('GET', '/repos/' + rp() + '/git/trees/' + sha + '?recursive=1', null, true);
  if (!res.ok || !res.data) return [];
  return Array.isArray(res.data.tree) ? res.data.tree : [];
}

export async function listAllPaths() {
  const head = await tryHead();
  if (!head) return [];
  const tree = await getTree(head);
  return tree.filter((item) => item.type === 'blob').map((item) => item.path);
}

// ===================== ПРОВЕРКА ПРАВ ДОСТУПА =====================

export async function checkAccess() {
  const result = { ok: false, canRead: false, canWrite: false, hasActions: false, emptyRepo: false, message: '' };
  const repo = await gh('GET', '/repos/' + rp(), null, true);
  if (!repo.ok || !repo.data) {
    result.message = NOT_FOUND.includes(repo.status)
      ? 'Репозиторий не найден или пуст: проверьте owner/repo и токен'
      : 'Нет доступа к репозиторию (HTTP ' + repo.status + ')';
    return result;
  }
  result.ok = true;
  result.canRead = true;
  const perms = repo.data.permissions || {};
  const head = await tryHead();
  result.emptyRepo = !head;
  result.canWrite = Boolean(perms.push);
  if (result.emptyRepo && ctx.token) {
    result.canWrite = true; // пустой репозиторий + валидный токен = право записи без ложной ошибки
  }
  const runs = await gh('GET', '/repos/' + rp() + '/actions/runs?per_page=1', null, true);
  result.hasActions = Boolean(runs.ok);
  if (result.emptyRepo) {
    result.message = result.canWrite
      ? 'Репозиторий пустой — первый коммит создаст ветку ' + ctx.branch
      : 'Репозиторий пустой, но права на запись не подтверждены';
  } else if (!result.canWrite) {
    result.message = 'Доступ есть только на чтение (permissions.push = false)';
  } else {
    result.message = result.hasActions
      ? 'Доступ подтверждён: чтение, запись и GitHub Actions'
      : 'Доступ подтверждён: чтение и запись (Actions недоступны)';
  }
  return result;
}

// ===================== ДВУХРЕЖИМНЫЙ КОММИТТЕР И ОТКАТ =====================

/**
 * commitEntries(entries, message): entries — [{ path, content }] или [{ path, content: null }] для удаления.
 * Пустой репозиторий: первый файл через PUT Contents API, остальные — через Git Trees API одним коммитом.
 */
export async function commitEntries(entries, message) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('commitEntries: передан пустой список файлов');
  }
  const list = entries.filter((e) => e && e.path);
  if (list.length === 0) throw new Error('commitEntries: нет записей с путём');
  let head = await tryHead();
  const rest = [];
  if (!head) {
    const firstIdx = list.findIndex((e) => e.content != null);
    if (firstIdx < 0) throw new Error('Пустой репозиторий: нельзя начать с удалений файлов');
    const first = list[firstIdx];
    const res = await gh('PUT', '/repos/' + rp() + '/contents/' + encodePath(first.path), {
      message: message || 'ForgeCore: начальный коммит',
      content: encodeBase64(first.content),
      branch: ctx.branch
    }, false);
    head = res.data && res.data.commit ? res.data.commit.sha : null;
    if (!head) throw new Error('GitHub не вернул SHA начального коммита');
    rest.push(...list.slice(0, firstIdx), ...list.slice(firstIdx + 1));
  } else {
    rest.push(...list);
  }
  if (rest.length === 0) return { commitSha: head, files: list.length, mode: 'contents' };
  const commitInfo = await gh('GET', '/repos/' + rp() + '/git/commits/' + head, null, false);
  const baseTree = commitInfo.data && commitInfo.data.tree ? commitInfo.data.tree.sha : head;
  const tree = rest.map((e) => (e.content == null)
    ? { path: e.path, mode: '100644', type: 'blob', sha: null }
    : { path: e.path, mode: '100644', type: 'blob', content: e.content });
  const treeRes = await gh('POST', '/repos/' + rp() + '/git/trees', { base_tree: baseTree, tree }, false);
  const commitRes = await gh('POST', '/repos/' + rp() + '/git/commits', {
    message: message || 'ForgeCore: обновление файлов',
    tree: treeRes.data.sha,
    parents: [head]
  }, false);
  const newSha = commitRes.data.sha;
  try {
    await gh('PATCH', '/repos/' + rp() + '/git/refs/heads/' + ctx.branch, { sha: newSha }, false);
  } catch (err) {
    await gh('POST', '/repos/' + rp() + '/git/refs', { ref: 'refs/heads/' + ctx.branch, sha: newSha }, false);
  }
  return { commitSha: newSha, files: list.length, mode: 'tree' };
}

/** Откат: возвращает файлы снапшота { files: [{path, content}] } или { path, content } к жизни. */
export async function rollbackToSnapshot(snapshot, message) {
  const files = Array.isArray(snapshot && snapshot.files) ? snapshot.files : [snapshot];
  const entries = files
    .filter((f) => f && f.path)
    .map((f) => ({ path: f.path, content: f.content }));
  if (entries.length === 0) throw new Error('rollbackToSnapshot: в снапшоте нет файлов');
  return commitEntries(entries, message || 'ForgeCore: откат к снапшоту');
}

// ===================== МАССОВОЕ УДАЛЕНИЕ И СБРОС =====================

export async function deleteMultipleFiles(paths, message) {
  const list = (paths || []).filter((p) => typeof p === 'string' && p.length > 0);
  if (list.length === 0) throw new Error('deleteMultipleFiles: не выбраны файлы');
  const entries = list.map((path) => ({ path, content: null }));
  return commitEntries(entries, message || 'ForgeCore: удаление ' + list.length + ' файл(ов)');
}

export async function resetProjectToClean(initialFiles, message) {
  const clean = initialFiles && typeof initialFiles === 'object' ? initialFiles : {};
  const current = await listAllPaths();
  const keep = new Set(Object.keys(clean));
  const entries = current
    .filter((p) => !keep.has(p))
    .map((p) => ({ path: p, content: null }));
  for (const path of Object.keys(clean)) {
    entries.push({ path, content: clean[path] });
  }
  if (entries.length === 0) throw new Error('resetProjectToClean: нечего менять');
  return commitEntries(entries, message || 'ForgeCore: сброс проекта к чистому состоянию');
}

// ===================== КАРТА ПРОЕКТА: ARCHITECTURE.md =====================

export function syncArchitectureTree(currentArchText, filePaths) {
  const paths = (Array.isArray(filePaths) ? filePaths : [])
    .filter((p) => typeof p === 'string')
    .filter((p) => CODE_EXT.test(p))
    .filter((p) => !BINARY_EXT.test(p) && !IGNORE_DIR.test(p))
    .sort();
  const treeText = paths.length > 0 ? paths.map((p) => '- ' + p).join('\n') : '- (файлы пока не созданы)';
  const block = TREE_START + '\n### Дерево файлов\n```\n' + treeText + '\n```\n' + TREE_END;
  const markerRe = /<!-- FORGE-TREE:START -->[\s\S]*?<!-- FORGE-TREE:END -->/;
  if (markerRe.test(currentArchText || '')) {
    return currentArchText.replace(markerRe, block); // обновляем только блок дерева, описания модулей не трогаем
  }
  const base = (currentArchText || '').trimEnd();
  return (base.length > 0 ? base + '\n\n' : '# ARCHITECTURE\n\n') + block + '\n';
}

// ===================== ДИАГНОСТИКА GITHUB ACTIONS =====================

function sanitizeText(text) {
  return String(text == null ? '' : text)
    .replace(/\u0000-\u0008|\u000B|\u000C|\u000E-\u001F/g, '')
    .replace(/\r\n?/g, '\n');
}

export async function fetchLatestFailedRunDiagnostics() {
  const runsRes = await gh('GET', '/repos/' + rp() + '/actions/runs?per_page=30', null, true);
  if (!runsRes.ok || !runsRes.data) {
    return { ok: false, text: 'Нет доступа к GitHub Actions (HTTP ' + runsRes.status + ')', runUrl: '' };
  }
  const runs = Array.isArray(runsRes.data.workflow_runs) ? runsRes.data.workflow_runs : [];
  const failed = runs.find((r) => r.conclusion === 'failure');
  if (!failed) return { ok: true, text: 'Упавших запусков не найдено.', runUrl: '' };
  const lines = [];
  lines.push('Последний упавший запуск: ' + failed.name + ' (#' + failed.run_number + ')');
  lines.push('Ветка: ' + (failed.head_branch || '?') + ' | ' + new Date(failed.created_at).toLocaleString('ru'));
  lines.push('Ссылка: ' + failed.html_url);
  const jobsRes = await gh('GET', '/repos/' + rp() + '/actions/runs/' + failed.id + '/jobs', null, true);
  if (jobsRes.ok && jobsRes.data) {
    for (const job of jobsRes.data.jobs || []) {
      if (job.conclusion !== 'failure') continue;
      lines.push('');
      lines.push('❌ Job: ' + job.name);
      for (const step of job.steps || []) {
        if (step.conclusion === 'failure') lines.push('   упавший шаг: ' + step.name);
      }
      const ann = await gh('GET', '/repos/' + rp() + '/check-runs/' + job.id + '/annotations', null, true);
      if (ann.ok && Array.isArray(ann.data)) {
        for (const a of ann.data) {
          lines.push('   ⚠ ' + (a.path ? a.path + ': ' : '') + a.message);
        }
      }
    }
  }
  const wfPaths = (await listAllPaths())
    .filter((p) => p.startsWith('.github/workflows/') && /\.ya?ml$/i.test(p))
    .slice(0, 5);
  for (const p of wfPaths) {
    const f = await getFile(p);
    if (f) lines.push('', '📄 ' + p + ':', sanitizeText(f.content));
  }
  const pkg = await getFile('package.json');
  if (pkg) lines.push('', '📄 package.json:', sanitizeText(pkg.content));
  return { ok: true, text: lines.join('\n'), runUrl: failed.html_url };
}
