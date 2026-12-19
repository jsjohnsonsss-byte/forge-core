/* ============================================================
   ForgeCore — db.js (ШАГ 3): локальное хранилище на IndexedDB.
   Ключи, проекты, ветки сессий, снапшоты, расходы,
   экспорт/импорт JSON с шифрованием AES-GCM (Web Crypto API).
   ============================================================ */

const DB_NAME = 'forgecore-db';
const DB_VERSION = 1;
const SNAPSHOT_LIMIT = 50;
export const ROOMS = ['theorist', 'technician', 'direct', 'doctor'];
const DEFAULT_MODELS = { theorist: '', technician: '', direct: '', router: '', doctor: '' };
const DEFAULT_TARIFFS = {
  econom: { label: 'Эконом', model: '', inputPrice: 0, outputPrice: 0, coef: 1 },
  expert: { label: 'Знаток', model: '', inputPrice: 0, outputPrice: 0, coef: 1.2 },
  pro: { label: 'Профи', model: '', inputPrice: 0, outputPrice: 0, coef: 1.5 },
  master: { label: 'Мастер', model: '', inputPrice: 0, outputPrice: 0, coef: 2 }
};
const DEFAULT_CONSOLE = { temperature: 0.7, topP: 1, maxTokens: 2048, context: 24, autoScroll: true, soundOn: false };
let dbPromise = null;

export function uid() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(16).slice(2);
}

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      for (const name of ['keys', 'projects', 'sessions', 'snapshots']) {
        if (db.objectStoreNames.contains(name)) continue;
        const store = db.createObjectStore(name, { keyPath: 'id' });
        if (name === 'sessions' || name === 'snapshots') store.createIndex('byProject', 'projectId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB недоступна'));
  }).catch((err) => { dbPromise = null; throw err; });
  return dbPromise;
}

export async function initDB() { await openDB(); return true; }

async function tx(storeName, mode, op) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    let result;
    let failure = null;
    const req = op(t.objectStore(storeName));
    if (req) {
      req.onsuccess = () => { result = req.result; };
      req.onerror = () => { failure = req.error; };
    }
    t.oncomplete = () => (failure ? reject(failure) : resolve(result));
    t.onerror = () => reject(failure || t.error);
    t.onabort = () => reject(failure || t.error || new Error('Транзакция прервана'));
  });
}

const getAll = (name) => tx(name, 'readonly', (s) => s.getAll());
const getById = (name, id) => tx(name, 'readonly', (s) => s.get(id));
const putRec = (name, value) => tx(name, 'readwrite', (s) => s.put(value));
const delRec = (name, id) => tx(name, 'readwrite', (s) => s.delete(id));
const clearStore = (name) => tx(name, 'readwrite', (s) => s.clear());
const byProject = (name, projectId) => tx(name, 'readonly', (s) => s.index('byProject').getAll(projectId));

function mergeDefaults(defaults, saved) {
  const out = {};
  for (const key of Object.keys(defaults)) {
    const defVal = defaults[key];
    const has = saved != null && saved[key] != null;
    out[key] = (defVal && typeof defVal === 'object')
      ? mergeDefaults(defVal, has ? saved[key] : null)
      : (has ? saved[key] : defVal);
  }
  return out;
}

// ===================== КЛЮЧИ: AI-шлюзы и токены GitHub =====================

export async function saveKeyProfile(profile) {
  const record = {
    id: profile.id || uid(), name: profile.name || 'Новый шлюз',
    provider: profile.provider || 'openai', baseUrl: profile.baseUrl || '',
    apiKey: profile.apiKey || '', githubToken: profile.githubToken || '',
    models: mergeDefaults(DEFAULT_MODELS, profile.models),
    tariffs: mergeDefaults(DEFAULT_TARIFFS, profile.tariffs),
    console: mergeDefaults(DEFAULT_CONSOLE, profile.console),
    isActive: !!profile.isActive, createdAt: profile.createdAt || Date.now(),
    updatedAt: Date.now()
  };
  await putRec('keys', record);
  return record;
}

export async function listKeyProfiles() {
  return (await getAll('keys')).sort((a, b) => b.createdAt - a.createdAt);
}
export async function getKeyProfile(id) { return getById('keys', id); }
export async function deleteKeyProfile(id) { return delRec('keys', id); }

export async function getActiveKeyProfile() {
  const all = await getAll('keys');
  return all.find((k) => k.isActive) || all[0] || null;
}

export async function setActiveKeyProfile(id) {
  for (const key of await getAll('keys')) {
    key.isActive = key.id === id;
    await putRec('keys', key);
  }
  return getById('keys', id);
}

// ===================== ПРОЕКТЫ: профили репозиториев и расходы =====================

const emptyExpenses = () => ({ theorist: 0, technician: 0, direct: 0, doctor: 0, total: 0 });

export async function saveProject(project) {
  const record = {
    id: project.id || uid(), owner: project.owner || '',
    repo: project.repo || '', branch: project.branch || 'main',
    keyId: project.keyId || null, routes: project.routes || null,
    expenses: project.expenses || emptyExpenses(),
    isActive: !!project.isActive,
    createdAt: project.createdAt || Date.now(), updatedAt: Date.now()
  };
  await putRec('projects', record);
  return record;
}

export async function listProjects() {
  return (await getAll('projects')).sort((a, b) => b.createdAt - a.createdAt);
}
export async function getProject(id) { return getById('projects', id); }

export async function getActiveProject() {
  const all = await getAll('projects');
  return all.find((p) => p.isActive) || null;
}

export async function setActiveProject(id) {
  for (const p of await getAll('projects')) {
    p.isActive = p.id === id;
    await putRec('projects', p);
  }
  return getById('projects', id);
}

export async function deleteProject(id) {
  const [sessions, snapshots] = await Promise.all([getAll('sessions'), getAll('snapshots')]);
  for (const s of sessions) { if (s.projectId === id) await delRec('sessions', s.id); }
  for (const s of snapshots) { if (s.projectId === id) await delRec('snapshots', s.id); }
  await delRec('projects', id);
}

export async function addExpense(projectId, room, amount) {
  const project = await getProject(projectId);
  if (!project) throw new Error('Проект не найден: ' + projectId);
  project.expenses = project.expenses || emptyExpenses();
  const value = Number(amount) || 0;
  if (room in project.expenses) project.expenses[room] += value;
  project.expenses.total += value;
  project.updatedAt = Date.now();
  await putRec('projects', project);
  return project.expenses;
}

export async function resetExpenses(projectId) {
  const project = await getProject(projectId);
  if (!project) return null;
  project.expenses = emptyExpenses();
  await putRec('projects', project);
  return project.expenses;
}

// ===================== СЕССИИ: независимые ветки чатов =====================

export async function createSession(projectId, room, name) {
  if (!ROOMS.includes(room)) throw new Error('Неизвестная комната: ' + room);
  const existing = await byProject('sessions', projectId);
  for (const s of existing) { if (s.isActive) { s.isActive = false; await putRec('sessions', s); } }
  const session = {
    id: uid(), projectId, room,
    name: name || ('Ветка ' + (existing.filter((s) => s.room === room).length + 1)),
    messages: [], isActive: true, createdAt: Date.now(), updatedAt: Date.now()
  };
  await putRec('sessions', session);
  return session;
}

export async function listSessions(projectId, room) {
  const all = await byProject('sessions', projectId);
  return room ? all.filter((s) => s.room === room) : all;
}
export async function getSession(id) { return getById('sessions', id); }

export async function getActiveSession(projectId, room) {
  const list = await listSessions(projectId, room);
  return list.find((s) => s.isActive) || list[list.length - 1] || null;
}

export async function switchSession(projectId, sessionId) {
  const all = await byProject('sessions', projectId);
  if (!all.some((s) => s.id === sessionId)) throw new Error('Ветка не найдена: ' + sessionId);
  for (const s of all) {
    s.isActive = s.id === sessionId;
    await putRec('sessions', s);
  }
  return getById('sessions', sessionId);
}

export async function appendMessage(sessionId, message) {
  const session = await getSession(sessionId);
  if (!session) throw new Error('Сессия не найдена: ' + sessionId);
  session.messages = session.messages || [];
  session.messages.push({ ...message, ts: message.ts || Date.now() });
  session.updatedAt = Date.now();
  await putRec('sessions', session);
  return session;
}

export async function compactSession(sessionId, keepLast = 24) {
  const session = await getSession(sessionId);
  if (!session) return null;
  const messages = session.messages || [];
  if (messages.length <= keepLast) return session;
  const removed = messages.length - keepLast;
  session.messages = [{ role: 'system', content: '[ForgeCore: сжато сообщений — ' + removed + ']', ts: Date.now() }, ...messages.slice(-keepLast)];
  session.compactedAt = Date.now();
  await putRec('sessions', session);
  return session;
}

export async function clearSession(sessionId) {
  const session = await getSession(sessionId);
  if (!session) return null;
  session.messages = [];
  session.updatedAt = Date.now();
  await putRec('sessions', session);
  return session;
}
export async function deleteSession(sessionId) { return delRec('sessions', sessionId); }

// ===================== СНАПШОТЫ: версии файлов для отката =====================

export async function saveSnapshot(projectId, path, content) {
  const record = { id: uid(), projectId, path, content, createdAt: Date.now() };
  await putRec('snapshots', record);
  const list = (await byProject('snapshots', projectId)).sort((a, b) => a.createdAt - b.createdAt);
  const extra = list.length - SNAPSHOT_LIMIT;
  if (extra > 0) {
    for (const old of list.slice(0, extra)) { await delRec('snapshots', old.id); }
  }
  return record;
}

export async function listSnapshots(projectId) {
  return (await byProject('snapshots', projectId)).sort((a, b) => b.createdAt - a.createdAt);
}

export async function rollbackToSnapshot(snapshotId) {
  const snap = await getById('snapshots', snapshotId);
  if (!snap) throw new Error('Снапшот не найден: ' + snapshotId);
  return { path: snap.path, content: snap.content, createdAt: snap.createdAt };
}
export async function deleteSnapshot(snapshotId) { return delRec('snapshots', snapshotId); }

// ===================== ЭКСПОРТ / ИМПОРТ (AES-GCM) =====================

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64(bytes) {
  const arr = new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function fromBase64(str) {
  const bin = atob(str);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) { arr[i] = bin.charCodeAt(i); }
  return arr;
}

async function deriveAesKey(password, salt, usages) {
  if (!crypto.subtle) throw new Error('Web Crypto API недоступна');
  const material = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, usages);
}

async function encryptText(plainText, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt, ['encrypt']);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, textEncoder.encode(plainText));
  return { encrypted: true, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(cipher) };
}

async function decryptText(payload, password) {
  const salt = fromBase64(payload.salt);
  const key = await deriveAesKey(password, salt, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(payload.iv) }, key, fromBase64(payload.data));
  return textDecoder.decode(plain);
}

export async function exportDatabase(password) {
  const data = {};
  for (const name of ['keys', 'projects', 'sessions', 'snapshots']) { data[name] = await getAll(name); }
  const json = JSON.stringify({ format: 'forgecore-db', version: 1, exportedAt: new Date().toISOString(), data });
  return password ? JSON.stringify(await encryptText(json, password)) : json;
}

export async function importDatabase(payload, password) {
  let dump = typeof payload === 'string' ? JSON.parse(payload) : payload;
  if (dump && dump.encrypted === true) {
    if (!password) throw new Error('Для импорта нужен пароль шифрования');
    dump = JSON.parse(await decryptText(dump, password));
  }
  if (!dump || dump.format !== 'forgecore-db' || !dump.data) {
    throw new Error('Файл не похож на экспорт ForgeCore');
  }
  for (const name of ['keys', 'projects', 'sessions', 'snapshots']) { await clearStore(name); }
  for (const name of ['keys', 'projects', 'sessions', 'snapshots']) {
    await Promise.all((dump.data[name] || []).map((item) => putRec(name, item)));
  }
  return {
    keys: (dump.data.keys || []).length, projects: (dump.data.projects || []).length,
    sessions: (dump.data.sessions || []).length, snapshots: (dump.data.snapshots || []).length
  };
}
