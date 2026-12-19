/* ============================================================
   ForgeCore — sessions.js: слой веток диалогов (FIX ШАГ 8).
   Единая точка работы с ветками чатов: создание, активация,
   переключение, добавление сообщений, сжатие и очистка.
   Нормализует имена комнат (theoretic/technic/direct из
   index.html → theorist/technician/direct в IndexedDB).
   ============================================================ */

import {
  createSession as dbCreateSession,
  listSessions as dbListSessions,
  getSession as dbGetSession,
  getActiveSession as dbGetActiveSession,
  switchSession as dbSwitchSession,
  appendMessage as dbAppendMessage,
  clearSession as dbClearSession,
  deleteSession as dbDeleteSession,
  compactSession as dbCompactSession
} from './db.js';

export const CHAT_ROOMS = ['theorist', 'technician', 'direct', 'doctor'];

export const ROOM_LABELS = {
  theorist: 'Теоретик',
  technician: 'Техник',
  direct: 'Прямой режим',
  doctor: 'Доктор'
};

/** Приводит любой псевдоним комнаты к канонической роли. */
export function normalizeRoom(room) {
  const aliases = { theoretic: 'theorist', technic: 'technician' };
  const key = aliases[room] || room;
  return CHAT_ROOMS.includes(key) ? key : 'direct';
}

/** Открывает активную ветку комнаты, а если её нет — создаёт новую. */
export async function ensureSession(projectId, room) {
  const role = normalizeRoom(room);
  const existing = await dbGetActiveSession(projectId, role);
  if (existing) return existing;
  return dbCreateSession(projectId, role);
}

/** Создаёт новую ветку и делает её активной (остальные ветки проекта деактивируются). */
export async function createNewBranch(projectId, room, name) {
  return dbCreateSession(projectId, normalizeRoom(room), name);
}

export async function listBranches(projectId, room) {
  return dbListSessions(projectId, normalizeRoom(room));
}

export async function getBranch(sessionId) {
  return dbGetSession(sessionId);
}

export async function getActiveBranch(projectId, room) {
  return dbGetActiveSession(projectId, normalizeRoom(room));
}

export async function activateBranch(projectId, sessionId) {
  return dbSwitchSession(projectId, sessionId);
}

/** Добавляет сообщение в ветку: { role: 'user'|'assistant'|'system', content, ts }. */
export async function addMessage(sessionId, message) {
  return dbAppendMessage(sessionId, message);
}

export async function clearBranch(sessionId) {
  return dbClearSession(sessionId);
}

export async function deleteBranch(sessionId) {
  return dbDeleteSession(sessionId);
}

export async function compactBranch(sessionId, keepLast) {
  return dbCompactSession(sessionId, keepLast);
}

/** Подпись ветки для выпадающего селектора веток истории. */
export function branchLabel(session, activeId) {
  const marker = session && session.id === activeId ? '● ' : '';
  return marker + ((session && session.name) || 'Ветка');
}
