/**
 * offlineSyncOutbox.test.ts
 *
 * Deterministic unit tests for offline outbox persistence, session & daily-stat
 * union merging (preventing vanishing sessions on stale snapshots), deletion
 * tombstones, offline bounty earn queuing, and dry-run reconnect flush planning.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearOfflineOutboxDomains,
  clearProcessedOfflineBountyEarns,
  clearUserOfflineOutbox,
  getUserOutboxPendingCount,
  hasOfflineOutboxDomain,
  loadUserOfflineOutbox,
  markOfflineOutboxDomains,
  mergeFocusSessions,
  mergeFocusStats,
  mergeTasksByUpdatedAt,
  mergeTodosByUpdatedAt,
  planOfflineReconnectFlush,
  queueOfflineBountyEarn,
  recordDeletedSessionTombstones,
  setOfflineProfileSyncPending,
} from './offlineSyncOutbox';
import { Store } from './store';
import type { Session, Task, TodoItem } from '../types';

function installMemoryLocalStorage() {
  const map = new Map<string, string>();
  const mock = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
  (globalThis as any).localStorage = mock;
  return map;
}

function makeSession(id: string, endMs: number, durationMin = 25, completed = true): Session {
  const ms = durationMin * 60000;
  return {
    id,
    kind: 'focus',
    phase: 'focus',
    start: endMs - ms,
    end: endMs,
    ms,
    completed,
    hardcore: false,
    taskId: null,
    title: `Session ${id}`,
  };
}

test('mergeFocusSessions preserves locally completed sessions against stale remote snapshots and sorts newest-first', () => {
  const s1 = makeSession('s-old', 1_700_000_000_000, 25);
  const s2 = makeSession('s-recent', 1_700_003_600_000, 50);
  const s3LocalOnly = makeSession('s-just-finished', 1_700_007_200_000, 30);

  // Simulate stale remote snapshot missing `s3LocalOnly`
  const res = mergeFocusSessions([s3LocalOnly, s2, s1], [s1, s2]);

  assert.equal(res.localHadExtras, true);
  assert.equal(res.remoteHadExtras, false);
  assert.deepEqual(
    res.merged.map(s => s.id),
    ['s-just-finished', 's-recent', 's-old']
  );
});

test('mergeFocusSessions honors explicit delete tombstones and clearedAt timestamps', () => {
  const s1 = makeSession('s-1', 1_700_000_000_000);
  const s2Deleted = makeSession('s-2', 1_700_001_000_000);
  const s3New = makeSession('s-3', 1_700_005_000_000);

  const res = mergeFocusSessions([s3New], [s1, s2Deleted], {
    deletedIds: { 's-2': 1_700_002_000_000 },
    clearedAt: 1_700_000_500_000,
  });

  // s-1 dropped because end <= clearedAt; s-2 dropped by tombstone; s-3 kept
  assert.deepEqual(
    res.merged.map(s => s.id),
    ['s-3']
  );
});

test('mergeFocusStats keeps max counts and backfills totals from mergedSessions so Stats match History', () => {
  const todayBase = new Date(2026, 5, 10, 12, 0, 0).getTime();
  const s1 = makeSession('s1', todayBase, 25, true);
  const s2 = makeSession('s2', todayBase + 3_600_000, 50, true);

  const merged = mergeFocusStats(
    { '2026-06-10': { date: '2026-06-10', focusMs: 1500000, focusMinutes: 25, sessionCount: 1, breakMs: 0, breakMinutes: 0 } },
    {},
    [s2, s1]
  );

  assert.equal(merged['2026-06-10'].focusMs, 75 * 60000);
  assert.equal(merged['2026-06-10'].focusMinutes, 75);
  assert.equal(merged['2026-06-10'].sessionCount, 2);
});

test('outbox persists dirty domains, bounty earns, and tombstones per user and clears cleanly on flush', () => {
  installMemoryLocalStorage();
  const uid = 'user-abc';

  clearUserOfflineOutbox(uid);
  assert.equal(getUserOutboxPendingCount(uid), 0);

  markOfflineOutboxDomains(uid, ['history', 'pomodoro', 'notes']);
  queueOfflineBountyEarn(uid, {
    id: 'be-1',
    minutes: 50,
    isHardcore: true,
    streakDays: 3,
    earnedAt: 1_700_007_200_000,
  });
  setOfflineProfileSyncPending(uid, true);
  recordDeletedSessionTombstones(uid, ['s-deleted-offline']);

  assert.equal(hasOfflineOutboxDomain(uid, 'history'), true);
  assert.equal(hasOfflineOutboxDomain(uid, 'tasks'), false);
  // 3 domains + 1 bounty earn + 1 profile sync = 5
  assert.equal(getUserOutboxPendingCount(uid), 5);

  // Confirm reload preserves state from localStorage
  const reloaded = loadUserOfflineOutbox(uid);
  assert.deepEqual(reloaded.dirtyDomains.sort(), ['history', 'notes', 'pomodoro']);
  assert.equal(reloaded.pendingBountyEarns.length, 1);
  assert.equal(reloaded.pendingProfileSync, true);
  assert.ok(reloaded.deletedSessionIds['s-deleted-offline'] > 0);

  // Simulate flush succeeding
  clearOfflineOutboxDomains(uid, ['history', 'pomodoro', 'notes']);
  clearProcessedOfflineBountyEarns(uid, ['be-1']);
  setOfflineProfileSyncPending(uid, false);
  assert.equal(getUserOutboxPendingCount(uid), 0);
});

test('planOfflineReconnectFlush combines offline local sessions and remote multi-device sessions without loss', () => {
  installMemoryLocalStorage();
  const uid = 'user-sync';
  clearUserOfflineOutbox(uid);
  markOfflineOutboxDomains(uid, ['history', 'notes']);

  const offlineSession = makeSession('s-offline', 1_700_010_000_000, 45);
  const otherDeviceSession = makeSession('s-desktop', 1_700_008_000_000, 25);

  const plan = planOfflineReconnectFlush({
    outbox: loadUserOfflineOutbox(uid),
    localSessions: [offlineSession],
    remoteSessions: [otherDeviceSession],
    localFocusStats: {},
    remoteFocusStats: {},
  });

  assert.equal(plan.shouldPushHistory, true);
  assert.deepEqual(
    plan.mergedSessions.map(s => s.id),
    ['s-offline', 's-desktop']
  );
  assert.ok(plan.domainsToPush.includes('history'));
  assert.ok(plan.domainsToPush.includes('pomodoro'));
  assert.ok(plan.domainsToPush.includes('notes'));
});

test('mergeTasksByUpdatedAt and mergeTodosByUpdatedAt preserve offline updates over stale server versions', () => {
  const localTask: Task = {
    id: 't1',
    title: 'Revise Calculus (Edited Offline)',
    done: true,
    createdAt: 1000,
    updatedAt: 5000,
    subtasks: [],
  };
  const remoteTaskStale: Task = {
    id: 't1',
    title: 'Revise Calculus',
    done: false,
    createdAt: 1000,
    updatedAt: 2000,
    subtasks: [],
  };
  const remoteTaskOther: Task = {
    id: 't2',
    title: 'Physics Lab',
    done: false,
    createdAt: 1500,
    updatedAt: 3000,
    subtasks: [],
  };

  const mergedTasks = mergeTasksByUpdatedAt([localTask], [remoteTaskStale, remoteTaskOther]);
  assert.equal(mergedTasks.length, 2);
  assert.equal(mergedTasks.find(t => t.id === 't1')?.title, 'Revise Calculus (Edited Offline)');
  assert.equal(mergedTasks.find(t => t.id === 't1')?.done, true);

  const localTodo: TodoItem = {
    id: 'td1',
    title: 'Submit assignment',
    done: true,
    priority: 'high',
    remindAt: null,
    createdAt: 1000,
    updatedAt: 6000,
  };
  const remoteTodoStale: TodoItem = {
    id: 'td1',
    title: 'Submit assignment',
    done: false,
    priority: 'medium',
    remindAt: null,
    createdAt: 1000,
    updatedAt: 2000,
  };

  const mergedTodos = mergeTodosByUpdatedAt([localTodo], [remoteTodoStale]);
  assert.equal(mergedTodos.length, 1);
  assert.equal(mergedTodos[0].done, true);
  assert.equal(mergedTodos[0].priority, 'high');
});

test('Store.normHistory sorts sessions newest-first so latest completed sessions stay at top across reloads', () => {
  const older = makeSession('old', 1_700_000_000_000, 25);
  const newer = makeSession('new', 1_700_005_000_000, 50);

  const normalized = Store.normHistory({ sessions: [older, newer] });
  assert.deepEqual(
    normalized.sessions.map(s => s.id),
    ['new', 'old']
  );
});
