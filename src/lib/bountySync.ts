/**
 * bountySync.ts
 *
 * Firestore transaction orchestration for the Bounty system:
 * 1. `seedAndDecayBountyInFirestore` (runs on app open / sign-in BEFORE anything else)
 * 2. `earnBountyInFirestore` (runs in a Firestore transaction when any focus session ends)
 * 3. `fetchMostWantedLeaderboard` (`orderBy('bounty', 'desc'), limit(50)`)
 */

import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { OperationType, handleFirestoreError } from './cloudSync';
import type { PublicProfile } from './profileEngine';
import { buildSanitizedPublicProfile } from './userProfileSync';
import {
  applyBountyEarnToRecord,
  evaluateSeedAndDecay,
  saveLocalBountyRecord,
  type BountyDecayResult,
  type BountyEarnResult,
} from './bountyEngine';

export interface BountySyncProfileInput {
  displayName: string;
  bio: string;
  avatarEmoji: string;
  avatarPhotoUrl: string;
  level: number;
  highestLevel: number;
  rawFocusHours: number;
  hardcorePercent: number;
  streakDays: number;
  sessionsCount: number;
}

/**
 * Execute SEED (if bounty is undefined) and DECAY (if missed >= 1 day and not checked today)
 * inside a single Firestore transaction on `/publicProfiles/{uid}`.
 */
export async function seedAndDecayBountyInFirestore(
  profileInput: BountySyncProfileInput,
  now: Date = new Date()
): Promise<{ seededNow: boolean; decay: BountyDecayResult } | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const path = `publicProfiles/${user.uid}`;
  const ref = doc(db, 'publicProfiles', user.uid);

  try {
    const result = await runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      const existing = snap.exists() ? (snap.data() as Partial<PublicProfile>) : null;
      const evalLevel = Math.max(profileInput.level, existing?.level ?? 1);
      const evalHours = Math.max(profileInput.rawFocusHours, existing?.rawFocusHours ?? 0);

      const evaluated = evaluateSeedAndDecay(existing, {
        level: evalLevel,
        totalFocusHours: evalHours,
        now,
      });

      const sanitized = buildSanitizedPublicProfile(user.uid, {
        displayName: existing?.displayName || profileInput.displayName,
        bio: existing?.bio ?? profileInput.bio,
        avatarEmoji: existing?.avatarEmoji ?? profileInput.avatarEmoji,
        avatarPhotoUrl: existing?.avatarPhotoUrl ?? profileInput.avatarPhotoUrl,
        level: evalLevel,
        highestLevel: Math.max(profileInput.highestLevel, existing?.highestLevel ?? evalLevel),
        rawFocusHours: evalHours,
        hardcorePercent: existing?.hardcorePercent ?? profileInput.hardcorePercent,
        streakDays: evaluated.decay.streakReset
          ? 0
          : existing?.streakDays ?? profileInput.streakDays,
        sessionsCount: Math.max(profileInput.sessionsCount, existing?.sessionsCount ?? 0),
        ...evaluated.decay.record,
      });

      if (!snap.exists()) {
        tx.set(ref, sanitized);
      } else if (!evaluated.decay.skippedSameDay) {
        tx.update(ref, {
          bounty: evaluated.decay.record.bounty,
          peakBounty: evaluated.decay.record.peakBounty,
          bountyTier: evaluated.decay.record.bountyTier,
          bountyVersion: evaluated.decay.record.bountyVersion,
          lastActiveDate: evaluated.decay.record.lastActiveDate,
          lastDecayCheck: evaluated.decay.record.lastDecayCheck,
          streakFreezeWeek: evaluated.decay.record.streakFreezeWeek,
          ...(evaluated.decay.streakReset ? { streakDays: 0 } : {}),
          updatedAt: Date.now(),
        });
      }

      return evaluated;
    });

    saveLocalBountyRecord(result.decay.record);
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Atomically add session earnings inside a Firestore transaction when a focus session ends.
 */
export async function earnBountyInFirestore(
  params: {
    minutes: number;
    isHardcore: boolean;
    streakDays: number;
    profileInput: BountySyncProfileInput;
    now?: Date;
  }
): Promise<BountyEarnResult | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const now = params.now ?? new Date();
  const path = `publicProfiles/${user.uid}`;
  const ref = doc(db, 'publicProfiles', user.uid);

  try {
    const result = await runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      const existing = snap.exists() ? (snap.data() as Partial<PublicProfile>) : null;
      const earnRes = applyBountyEarnToRecord(existing, {
        minutes: params.minutes,
        isHardcore: params.isHardcore,
        streakDays: params.streakDays,
        level: params.profileInput.level,
        totalFocusHours: params.profileInput.rawFocusHours,
        now,
      });

      const sanitized = buildSanitizedPublicProfile(user.uid, {
        ...params.profileInput,
        displayName: params.profileInput.displayName || existing?.displayName || 'Peakus Scholar',
        ...earnRes.record,
      });

      if (!snap.exists()) {
        tx.set(ref, sanitized);
      } else {
        tx.update(ref, {
          displayName: sanitized.displayName,
          level: sanitized.level,
          highestLevel: sanitized.highestLevel,
          rawFocusHours: sanitized.rawFocusHours,
          hardcorePercent: sanitized.hardcorePercent,
          streakDays: sanitized.streakDays,
          sessionsCount: sanitized.sessionsCount,
          bounty: earnRes.record.bounty,
          peakBounty: earnRes.record.peakBounty,
          bountyTier: earnRes.record.bountyTier,
          bountyVersion: earnRes.record.bountyVersion,
          lastActiveDate: earnRes.record.lastActiveDate,
          lastDecayCheck: earnRes.record.lastDecayCheck,
          streakFreezeWeek: earnRes.record.streakFreezeWeek,
          updatedAt: sanitized.updatedAt,
        });
      }

      return earnRes;
    });

    saveLocalBountyRecord(result.record);
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Fetch the top 50 Most Wanted pirates ordered by `bounty` descending.
 */
export async function fetchMostWantedLeaderboard(maxCount = 50): Promise<PublicProfile[]> {
  if (!auth.currentUser) {
    return [];
  }
  const safeLimit = Math.min(50, Math.max(1, Math.floor(maxCount)));
  const path = 'publicProfiles';
  try {
    const q = query(
      collection(db, 'publicProfiles'),
      orderBy('bounty', 'desc'),
      limit(safeLimit)
    );
    const snap = await getDocs(q);
    const results: PublicProfile[] = [];
    snap.forEach(d => {
      const data = d.data() as Partial<PublicProfile>;
      results.push(buildSanitizedPublicProfile(d.id, data));
    });
    return results;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Replay queued offline Bounty earn events atomically inside a Firestore transaction
 * when the device comes back online, ensuring `peakBounty` never regresses and rules pass.
 */
export async function reconcileOfflineBountyInFirestore(params: {
  events: Array<{
    id: string;
    minutes: number;
    isHardcore: boolean;
    streakDays: number;
    earnedAt: number;
  }>;
  profileInput: BountySyncProfileInput;
}): Promise<{ appliedIds: string[]; record: import('./bountyEngine').BountyRecord } | null> {
  const user = auth.currentUser;
  if (!user || params.events.length === 0) return null;

  const path = `publicProfiles/${user.uid}`;
  const ref = doc(db, 'publicProfiles', user.uid);

  try {
    const out = await runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      const existing = snap.exists() ? (snap.data() as Partial<PublicProfile>) : null;
      let rollingRecord: Partial<import('./bountyEngine').BountyRecord> | null = existing;
      const appliedIds: string[] = [];

      for (const ev of params.events) {
        const res = applyBountyEarnToRecord(rollingRecord, {
          minutes: ev.minutes,
          isHardcore: ev.isHardcore,
          streakDays: ev.streakDays,
          level: params.profileInput.level,
          totalFocusHours: params.profileInput.rawFocusHours,
          now: new Date(ev.earnedAt || Date.now()),
        });
        rollingRecord = res.record;
        appliedIds.push(ev.id);
      }

      const finalRecord = rollingRecord as import('./bountyEngine').BountyRecord;
      const sanitized = buildSanitizedPublicProfile(user.uid, {
        ...params.profileInput,
        displayName:
          params.profileInput.displayName || existing?.displayName || 'Peakus Scholar',
        ...finalRecord,
      });

      if (!snap.exists()) {
        tx.set(ref, sanitized);
      } else {
        tx.update(ref, {
          displayName: sanitized.displayName,
          level: sanitized.level,
          highestLevel: sanitized.highestLevel,
          rawFocusHours: sanitized.rawFocusHours,
          hardcorePercent: sanitized.hardcorePercent,
          streakDays: sanitized.streakDays,
          sessionsCount: sanitized.sessionsCount,
          bounty: finalRecord.bounty,
          peakBounty: finalRecord.peakBounty,
          bountyTier: finalRecord.bountyTier,
          bountyVersion: finalRecord.bountyVersion,
          lastActiveDate: finalRecord.lastActiveDate,
          lastDecayCheck: finalRecord.lastDecayCheck,
          streakFreezeWeek: finalRecord.streakFreezeWeek,
          updatedAt: sanitized.updatedAt,
        });
      }

      return { appliedIds, record: finalRecord };
    });

    saveLocalBountyRecord(out.record);
    return out;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
