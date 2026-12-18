/**
 * offlineSyncOutbox.ts
 *
 * Durable per-user Offline Sync Outbox and deterministic merge utilities for Peakus.
 * Prevents completed focus sessions, daily focus stats, tasks, todos, and Bounty
 * earnings from vanishing when stale Firestore snapshots arrive or while offline.
 *
 * Edge cases handled:
 * - Browser restarts/reloads while offline retain dirty domains & pending bounty earns in localStorage.
 * - Stale remote `onSnapshot` payloads cannot drop locally completed sessions unless explicitly
 *   tombstoned via user delete (`deletedSessionIds`) or history clear (`clearedAt`).
 * - Concurrent offline/online edits across devices merge deterministically by ID and `updatedAt`.
 * - Dry-run planner (`planOfflineReconnectFlush`) simulates reconnect merges without mutating state.
 */

import type { Session, Task, TodoItem } from '../types';
import { toLocalDateKey } from './statsEngine';

export type OutboxSyncDomain =
  | 'settings'
  | 'savedLinks'
  | 'tasks'
  | 'todos'
  | 'todoPrefs'
  | 'history'
  | 'notes'
  | 'presets'
  | 'timer'
  | 'pomodoro'
  | 'dopamine'
  | 'displayName';

export interface PendingOfflineBountyEarn {
  id: string;
  minutes: number;
  isHardcore: boolean;
  streakDays: number;
  earnedAt: number;
}

export interface UserOfflineOutboxState {
  dirtyDomains: OutboxSyncDomain[];
  deletedSessionIds: Record<string, number>;
  clearedAt: number;
  pendingBountyEarns: PendingOfflineBountyEarn[];
  pendingProfileSync: boolean;
  updatedAt: number;
}

export interface FocusDayStatRecord {
  date: string;
  focusMinutes: number;
  focusMs: number;
  sessionCount: number;
  breakMinutes: number;
  breakMs: number;
}

export const OFFLINE_OUTBOX_STORAGE_KEY = 'peakus.offline_outbox.v1';
export const OFFLINE_TOMBSTONE_TTL_MS = 180 * 86400000;
export const MAX_TOMBSTONED_SESSION_IDS = 500;
export const MAX_PENDING_BOUNTY_EARNS = 200;

const VALID_DOMAINS = new Set<OutboxSyncDomain>([
  'settings',
  'savedLinks',
  'tasks',
  'todos',
  'todoPrefs',
  'history',
  'notes',
  'presets',
  'timer',
  'pomodoro',
  'dopamine',
  'displayName',
]);

type AllOutboxStore = Record<string, UserOfflineOutboxState>;

function createEmptyUserOutbox(): UserOfflineOutboxState {
  return {
    dirtyDomains: [],
    deletedSessionIds: {},
    clearedAt: 0,
    pendingBountyEarns: [],
    pendingProfileSync: false,
    updatedAt: 0,
  };
}

function readAllOutbox(): AllOutboxStore {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(OFFLINE_OUTBOX_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as AllOutboxStore;
  } catch {
    return {};
  }
}

function writeAllOutbox(store: AllOutboxStore): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(OFFLINE_OUTBOX_STORAGE_KEY, JSON.stringify(store));
  } catch {}
}

function sanitizeUserOutbox(
  raw: Partial<UserOfflineOutboxState> | undefined,
  now = Date.now()
): UserOfflineOutboxState {
  if (!raw || typeof raw !== 'object') return createEmptyUserOutbox();

  const dirtySet = new Set<OutboxSyncDomain>();
  if (Array.isArray(raw.dirtyDomains)) {
    for (const d of raw.dirtyDomains) {
      if (VALID_DOMAINS.has(d)) dirtySet.add(d);
    }
  }

  const deletedSessionIds: Record<string, number> = {};
  if (raw.deletedSessionIds && typeof raw.deletedSessionIds === 'object') {
    const entries = Object.entries(raw.deletedSessionIds)
      .filter(([, ts]) => Number.isFinite(Number(ts)) && now - Number(ts) <= OFFLINE_TOMBSTONE_TTL_MS)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, MAX_TOMBSTONED_SESSION_IDS);
    for (const [id, ts] of entries) {
      if (id) deletedSessionIds[id] = Number(ts);
    }
  }

  const pendingBountyEarns: PendingOfflineBountyEarn[] = Array.isArray(raw.pendingBountyEarns)
    ? raw.pendingBountyEarns
        .filter(
          item =>
            item &&
            typeof item.id === 'string' &&
            Number.isFinite(Number(item.minutes)) &&
            Number(item.minutes) > 0
        )
        .slice(-MAX_PENDING_BOUNTY_EARNS)
        .map(item => ({
          id: item.id,
          minutes: Number(item.minutes),
          isHardcore: !!item.isHardcore,
          streakDays: Math.max(0, Math.floor(Number(item.streakDays) || 0)),
          earnedAt: Number(item.earnedAt) || now,
        }))
    : [];

  return {
    dirtyDomains: Array.from(dirtySet),
    deletedSessionIds,
    clearedAt: Math.max(0, Number(raw.clearedAt) || 0),
    pendingBountyEarns,
    pendingProfileSync: !!raw.pendingProfileSync,
    updatedAt: Math.max(0, Number(raw.updatedAt) || 0),
  };
}

/**
 * Load a user's persisted offline outbox state from localStorage.
 */
export function loadUserOfflineOutbox(userId: string): UserOfflineOutboxState {
  if (!userId) return createEmptyUserOutbox();
  const all = readAllOutbox();
  return sanitizeUserOutbox(all[userId]);
}

function saveUserOfflineOutbox(userId: string, state: UserOfflineOutboxState): void {
  if (!userId) return;
  const all = readAllOutbox();
  all[userId] = sanitizeUserOutbox(state);
  writeAllOutbox(all);
}

/**
 * Count how many queued offline updates are awaiting cloud flush for a user.
 */
export function getUserOutboxPendingCount(userId: string | null | undefined): number {
  if (!userId) return 0;
  const outbox = loadUserOfflineOutbox(userId);
  return (
    outbox.dirtyDomains.length +
    outbox.pendingBountyEarns.length +
    (outbox.pendingProfileSync ? 1 : 0)
  );
}

/**
 * Mark specific cloud sync domains as dirty in durable offline storage.
 */
export function markOfflineOutboxDomains(
  userId: string,
  domains: OutboxSyncDomain[],
  now = Date.now()
): UserOfflineOutboxState {
  if (!userId || domains.length === 0) return loadUserOfflineOutbox(userId);
  const current = loadUserOfflineOutbox(userId);
  const set = new Set<OutboxSyncDomain>(current.dirtyDomains);
  for (const d of domains) {
    if (VALID_DOMAINS.has(d)) set.add(d);
  }
  const next: UserOfflineOutboxState = {
    ...current,
    dirtyDomains: Array.from(set),
    updatedAt: now,
  };
  saveUserOfflineOutbox(userId, next);
  return next;
}

/**
 * Clear specific domains from the persistent outbox after a confirmed online push.
 */
export function clearOfflineOutboxDomains(
  userId: string,
  domains: OutboxSyncDomain[],
  now = Date.now()
): UserOfflineOutboxState {
  if (!userId || domains.length === 0) return loadUserOfflineOutbox(userId);
  const current = loadUserOfflineOutbox(userId);
  const toRemove = new Set(domains);
  const next: UserOfflineOutboxState = {
    ...current,
    dirtyDomains: current.dirtyDomains.filter(d => !toRemove.has(d)),
    updatedAt: now,
  };
  saveUserOfflineOutbox(userId, next);
  return next;
}

/**
 * Check whether a specific domain has unpushed local changes in the offline outbox.
 */
export function hasOfflineOutboxDomain(userId: string, domain: OutboxSyncDomain): boolean {
  if (!userId) return false;
  return loadUserOfflineOutbox(userId).dirtyDomains.includes(domain);
}

/**
 * Record explicit session deletions (or clear-all) so remote merges never resurrect deleted rows.
 */
export function recordDeletedSessionTombstones(
  userId: string,
  sessionIds: string[],
  clearedAt?: number,
  now = Date.now()
): UserOfflineOutboxState {
  if (!userId) return createEmptyUserOutbox();
  const current = loadUserOfflineOutbox(userId);
  const deletedSessionIds = { ...current.deletedSessionIds };
  for (const id of sessionIds) {
    if (typeof id === 'string' && id) {
      deletedSessionIds[id] = now;
    }
  }
  const nextClearedAt = clearedAt ? Math.max(current.clearedAt, clearedAt) : current.clearedAt;
  const next: UserOfflineOutboxState = {
    ...current,
    deletedSessionIds,
    clearedAt: nextClearedAt,
    updatedAt: now,
  };
  saveUserOfflineOutbox(userId, next);
  return next;
}

/**
 * Queue a Bounty earn event locally while offline so it replays transactionally upon reconnect.
 */
export function queueOfflineBountyEarn(
  userId: string,
  event: PendingOfflineBountyEarn
): UserOfflineOutboxState {
  if (!userId) return createEmptyUserOutbox();
  const current = loadUserOfflineOutbox(userId);
  if (current.pendingBountyEarns.some(e => e.id === event.id)) {
    return current;
  }
  const next: UserOfflineOutboxState = {
    ...current,
    pendingBountyEarns: [...current.pendingBountyEarns, event].slice(-MAX_PENDING_BOUNTY_EARNS),
    updatedAt: Date.now(),
  };
  saveUserOfflineOutbox(userId, next);
  return next;
}

/**
 * Remove processed Bounty earn events after they have been committed to Firestore.
 */
export function clearProcessedOfflineBountyEarns(
  userId: string,
  processedIds: string[]
): UserOfflineOutboxState {
  if (!userId || processedIds.length === 0) return loadUserOfflineOutbox(userId);
  const current = loadUserOfflineOutbox(userId);
  const done = new Set(processedIds);
  const next: UserOfflineOutboxState = {
    ...current,
    pendingBountyEarns: current.pendingBountyEarns.filter(e => !done.has(e.id)),
    updatedAt: Date.now(),
  };
  saveUserOfflineOutbox(userId, next);
  return next;
}

/**
 * Mark or clear whether public profile metadata needs a push once back online.
 */
export function setOfflineProfileSyncPending(userId: string, pending: boolean): void {
  if (!userId) return;
  const current = loadUserOfflineOutbox(userId);
  saveUserOfflineOutbox(userId, {
    ...current,
    pendingProfileSync: pending,
    updatedAt: Date.now(),
  });
}

/**
 * Wipe a user's offline outbox (only on intentional logout or account deletion).
 */
export function clearUserOfflineOutbox(userId?: string): void {
  if (!userId) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(OFFLINE_OUTBOX_STORAGE_KEY);
      }
    } catch {}
    return;
  }
  const all = readAllOutbox();
  delete all[userId];
  writeAllOutbox(all);
}

function isValidSession(s: unknown): s is Session {
  if (!s || typeof s !== 'object') return false;
  const obj = s as Session;
  return (
    typeof obj.id === 'string' &&
    obj.id.length > 0 &&
    (obj.kind === 'focus' || obj.kind === 'break') &&
    Number.isFinite(Number(obj.start)) &&
    Number.isFinite(Number(obj.end)) &&
    Number(obj.end) >= Number(obj.start)
  );
}

function pickRicherSession(a: Session, b: Session): Session {
  // Prefer completed sessions, then longer recorded duration, then later end timestamp.
  if (!!a.completed !== !!b.completed) {
    return a.completed ? a : b;
  }
  const aMs = Math.max(0, Number(a.ms) || (Number(a.end) - Number(a.start)));
  const bMs = Math.max(0, Number(b.ms) || (Number(b.end) - Number(b.start)));
  if (aMs !== bMs) {
    return aMs >= bMs ? a : b;
  }
  return (Number(a.end) || 0) >= (Number(b.end) || 0) ? a : b;
}

/**
 * Deterministically merge local and remote session arrays without ever dropping
 * valid completed or partial focus sessions unless explicitly tombstoned.
 * Output is always sorted newest-first (`end` desc, then `start` desc).
 */
export function mergeFocusSessions(
  localSessions: Session[] = [],
  remoteSessions: Session[] = [],
  options?: {
    deletedIds?: Record<string, number>;
    clearedAt?: number;
  }
): {
  merged: Session[];
  localHadExtras: boolean;
  remoteHadExtras: boolean;
} {
  const deletedIds = options?.deletedIds || {};
  const clearedAt = Math.max(0, Number(options?.clearedAt) || 0);
  const byId = new Map<string, Session>();
  const localValidIds = new Set<string>();
  const remoteValidIds = new Set<string>();

  for (const s of localSessions) {
    if (!isValidSession(s)) continue;
    if (deletedIds[s.id] !== undefined || Number(s.end) <= clearedAt) continue;
    localValidIds.add(s.id);
    const prev = byId.get(s.id);
    byId.set(s.id, prev ? pickRicherSession(prev, s) : s);
  }

  for (const s of remoteSessions) {
    if (!isValidSession(s)) continue;
    if (deletedIds[s.id] !== undefined || Number(s.end) <= clearedAt) continue;
    remoteValidIds.add(s.id);
    const prev = byId.get(s.id);
    byId.set(s.id, prev ? pickRicherSession(prev, s) : s);
  }

  const merged = Array.from(byId.values()).sort((a, b) => {
    const endDiff = (Number(b.end) || 0) - (Number(a.end) || 0);
    if (endDiff !== 0) return endDiff;
    return (Number(b.start) || 0) - (Number(a.start) || 0);
  });

  let localHadExtras = false;
  for (const id of localValidIds) {
    if (!remoteValidIds.has(id)) {
      localHadExtras = true;
      break;
    }
  }

  let remoteHadExtras = false;
  for (const id of remoteValidIds) {
    if (!localValidIds.has(id)) {
      remoteHadExtras = true;
      break;
    }
  }

  return { merged, localHadExtras, remoteHadExtras };
}

/**
 * Reconcile local and remote daily focusStats maps and ensure totals never lag behind
 * the merged session history for any local date.
 */
export function mergeFocusStats(
  localStats: Record<string, any> = {},
  remoteStats: Record<string, any> = {},
  mergedSessions: Session[] = []
): Record<string, FocusDayStatRecord> {
  const out: Record<string, FocusDayStatRecord> = {};

  const absorb = (src: Record<string, any> | undefined) => {
    if (!src || typeof src !== 'object') return;
    for (const [dateKey, raw] of Object.entries(src)) {
      if (!raw || typeof raw !== 'object') continue;
      const cur = out[dateKey] || {
        date: dateKey,
        focusMinutes: 0,
        focusMs: 0,
        sessionCount: 0,
        breakMinutes: 0,
        breakMs: 0,
      };
      const focusMs = Math.max(cur.focusMs, Math.max(0, Number(raw.focusMs) || 0));
      const breakMs = Math.max(cur.breakMs, Math.max(0, Number(raw.breakMs) || 0));
      const sessionCount = Math.max(cur.sessionCount, Math.max(0, Math.round(Number(raw.sessionCount) || 0)));
      out[dateKey] = {
        date: dateKey,
        focusMs,
        focusMinutes: Math.max(cur.focusMinutes, Math.round(focusMs / 60000), Number(raw.focusMinutes) || 0),
        sessionCount,
        breakMs,
        breakMinutes: Math.max(cur.breakMinutes, Math.round(breakMs / 60000), Number(raw.breakMinutes) || 0),
      };
    }
  };

  absorb(localStats);
  absorb(remoteStats);

  // Backfill per-day aggregates from mergedSessions so Focus Stats and History cannot diverge.
  const fromSessions: Record<
    string,
    { focusMs: number; breakMs: number; completedFocusCount: number }
  > = {};
  for (const s of mergedSessions) {
    if (!isValidSession(s)) continue;
    const dateKey = toLocalDateKey(Number(s.start));
    const ms = Math.max(0, Number(s.ms) || (Number(s.end) - Number(s.start)));
    if (!fromSessions[dateKey]) {
      fromSessions[dateKey] = { focusMs: 0, breakMs: 0, completedFocusCount: 0 };
    }
    if (s.kind === 'focus') {
      fromSessions[dateKey].focusMs += ms;
      if (s.completed) fromSessions[dateKey].completedFocusCount += 1;
    } else {
      fromSessions[dateKey].breakMs += ms;
    }
  }

  for (const [dateKey, agg] of Object.entries(fromSessions)) {
    const cur = out[dateKey] || {
      date: dateKey,
      focusMinutes: 0,
      focusMs: 0,
      sessionCount: 0,
      breakMinutes: 0,
      breakMs: 0,
    };
    const focusMs = Math.max(cur.focusMs, agg.focusMs);
    const breakMs = Math.max(cur.breakMs, agg.breakMs);
    const sessionCount = Math.max(cur.sessionCount, agg.completedFocusCount);
    out[dateKey] = {
      date: dateKey,
      focusMs,
      focusMinutes: Math.max(cur.focusMinutes, Math.round(focusMs / 60000)),
      sessionCount,
      breakMs,
      breakMinutes: Math.max(cur.breakMinutes, Math.round(breakMs / 60000)),
    };
  }

  return out;
}

/**
 * Deterministic union merge for Task arrays using `updatedAt` timestamps.
 */
export function mergeTasksByUpdatedAt(
  localTasks: Task[] = [],
  remoteTasks: Task[] = []
): Task[] {
  const byId = new Map<string, Task>();
  const orderIds: string[] = [];

  for (const t of [...localTasks, ...remoteTasks]) {
    if (!t || typeof t.id !== 'string') continue;
    if (!byId.has(t.id)) orderIds.push(t.id);
    const prev = byId.get(t.id);
    if (!prev || (Number(t.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
      byId.set(t.id, t);
    }
  }

  return orderIds.map(id => byId.get(id)!).filter(Boolean);
}

/**
 * Deterministic union merge for TodoItem arrays using `updatedAt` timestamps.
 */
export function mergeTodosByUpdatedAt(
  localTodos: TodoItem[] = [],
  remoteTodos: TodoItem[] = []
): TodoItem[] {
  const byId = new Map<string, TodoItem>();
  const orderIds: string[] = [];

  for (const t of [...localTodos, ...remoteTodos]) {
    if (!t || typeof t.id !== 'string') continue;
    if (!byId.has(t.id)) orderIds.push(t.id);
    const prev = byId.get(t.id);
    if (!prev || (Number(t.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
      byId.set(t.id, t);
    }
  }

  return orderIds.map(id => byId.get(id)!).filter(Boolean);
}

/**
 * Pure dry-run reconnect planner for tests and diagnostics: computes merged sessions,
 * merged daily focus stats, and which domains should be pushed to Firestore when back online.
 */
export function planOfflineReconnectFlush(params: {
  outbox: UserOfflineOutboxState;
  localSessions: Session[];
  remoteSessions: Session[];
  localFocusStats: Record<string, any>;
  remoteFocusStats: Record<string, any>;
}): {
  mergedSessions: Session[];
  mergedFocusStats: Record<string, FocusDayStatRecord>;
  domainsToPush: OutboxSyncDomain[];
  shouldPushHistory: boolean;
} {
  const sessionMerge = mergeFocusSessions(params.localSessions, params.remoteSessions, {
    deletedIds: params.outbox.deletedSessionIds,
    clearedAt: params.outbox.clearedAt,
  });
  const mergedFocusStats = mergeFocusStats(
    params.localFocusStats,
    params.remoteFocusStats,
    sessionMerge.merged
  );

  const domainsSet = new Set<OutboxSyncDomain>(params.outbox.dirtyDomains);
  const shouldPushHistory = sessionMerge.localHadExtras || domainsSet.has('history');
  if (shouldPushHistory) {
    domainsSet.add('history');
    domainsSet.add('pomodoro');
  }

  return {
    mergedSessions: sessionMerge.merged,
    mergedFocusStats,
    domainsToPush: Array.from(domainsSet),
    shouldPushHistory,
  };
}
