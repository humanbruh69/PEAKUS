/**
 * userProfileSync.ts
 *
 * Synchronizes public profile identity & telemetry to `/publicProfiles/{uid}` while
 * transactionally preserving server-authoritative Bounty state (`bounty`, `peakBounty`,
 * `bountyTier`, `bountyVersion`, `lastActiveDate`, `lastDecayCheck`, `streakFreezeWeek`).
 */

import { doc, getDoc, runTransaction } from 'firebase/firestore';
import { auth, db } from './firebase';
import { OperationType, handleFirestoreError } from './cloudSync';
import { clampSeasonLevel } from './levelEngine';
import {
  sanitizeAvatarEmoji,
  sanitizeAvatarPhotoUrl,
  sanitizeBio,
  type PublicProfile,
} from './profileEngine';
import { BOUNTY_VERSION } from './bountyConfig';
import {
  clampBountyValue,
  computeSeedBounty,
  evaluateSeedAndDecay,
  getBountyTier,
  sanitizeBountyTier,
} from './bountyEngine';

export function buildSanitizedPublicProfile(
  uid: string,
  input: Partial<PublicProfile>
): PublicProfile {
  const displayName = (input.displayName || 'Peakus Scholar').trim().slice(0, 80) || 'Peakus Scholar';
  const level = clampSeasonLevel(input.level ?? 1);
  const highestLevel = Math.max(level, clampSeasonLevel(input.highestLevel ?? level));
  const rawFocusHours = Math.max(
    0,
    Math.min(100000, Number(Number(input.rawFocusHours || 0).toFixed(2)) || 0)
  );
  const hardcorePercent = Math.max(
    0,
    Math.min(100, Math.round(Number(input.hardcorePercent || 0)) || 0)
  );
  const streakDays = Math.max(0, Math.min(36500, Math.floor(Number(input.streakDays || 0)) || 0));
  const sessionsCount = Math.max(
    0,
    Math.min(1000000, Math.floor(Number(input.sessionsCount || 0)) || 0)
  );

  const fallbackSeed = computeSeedBounty(level, rawFocusHours);
  const bounty = clampBountyValue(input.bounty ?? fallbackSeed, fallbackSeed);
  const peakBounty = Math.max(bounty, clampBountyValue(input.peakBounty ?? bounty, bounty));
  const bountyTier = sanitizeBountyTier(input.bountyTier, bounty, rawFocusHours);

  return {
    userId: uid,
    displayName,
    bio: sanitizeBio(input.bio),
    avatarEmoji: sanitizeAvatarEmoji(input.avatarEmoji),
    avatarPhotoUrl: sanitizeAvatarPhotoUrl(input.avatarPhotoUrl),
    level,
    highestLevel,
    rawFocusHours,
    hardcorePercent,
    streakDays,
    sessionsCount,
    bounty,
    peakBounty,
    bountyTier,
    bountyVersion: BOUNTY_VERSION,
    lastActiveDate: typeof input.lastActiveDate === 'string' ? input.lastActiveDate : null,
    lastDecayCheck: typeof input.lastDecayCheck === 'string' ? input.lastDecayCheck : null,
    streakFreezeWeek: typeof input.streakFreezeWeek === 'string' ? input.streakFreezeWeek : null,
    updatedAt: Date.now(),
  };
}

/**
 * Sync profile display fields to `/publicProfiles/{uid}` inside a transaction so
 * canonical Bounty values on the server are never clobbered or regressed.
 */
export async function syncMyPublicProfile(
  input: Omit<PublicProfile, 'userId' | 'updatedAt'>
): Promise<PublicProfile | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const path = `publicProfiles/${user.uid}`;
  const ref = doc(db, 'publicProfiles', user.uid);

  try {
    return await runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      const existing = snap.exists() ? (snap.data() as Partial<PublicProfile>) : null;
      const base = buildSanitizedPublicProfile(user.uid, input);

      if (!existing || typeof existing.bounty !== 'number' || !Number.isFinite(existing.bounty) || existing.bounty <= 0) {
        const seeded = evaluateSeedAndDecay(null, {
          level: base.level,
          totalFocusHours: base.rawFocusHours,
        });
        const fullDoc: PublicProfile = {
          ...base,
          ...seeded.decay.record,
        };
        if (snap.exists()) {
          tx.update(ref, { ...fullDoc });
        } else {
          tx.set(ref, fullDoc);
        }
        return fullDoc;
      }

      const existingBounty = clampBountyValue(existing.bounty);
      const existingPeak = Math.max(
        existingBounty,
        clampBountyValue(existing.peakBounty ?? existingBounty, existingBounty)
      );
      const preservedTier = getBountyTier(existingBounty, base.rawFocusHours);
      const updatedDoc: PublicProfile = {
        ...base,
        bounty: existingBounty,
        peakBounty: existingPeak,
        bountyTier: preservedTier,
        bountyVersion: BOUNTY_VERSION,
        lastActiveDate:
          typeof existing.lastActiveDate === 'string'
            ? existing.lastActiveDate
            : base.lastActiveDate ?? null,
        lastDecayCheck:
          typeof existing.lastDecayCheck === 'string'
            ? existing.lastDecayCheck
            : base.lastDecayCheck ?? null,
        streakFreezeWeek:
          typeof existing.streakFreezeWeek === 'string'
            ? existing.streakFreezeWeek
            : base.streakFreezeWeek ?? null,
      };

      tx.update(ref, {
        displayName: updatedDoc.displayName,
        bio: updatedDoc.bio,
        avatarEmoji: updatedDoc.avatarEmoji,
        avatarPhotoUrl: updatedDoc.avatarPhotoUrl,
        level: updatedDoc.level,
        highestLevel: updatedDoc.highestLevel,
        rawFocusHours: updatedDoc.rawFocusHours,
        hardcorePercent: updatedDoc.hardcorePercent,
        streakDays: updatedDoc.streakDays,
        sessionsCount: updatedDoc.sessionsCount,
        bounty: updatedDoc.bounty,
        peakBounty: updatedDoc.peakBounty,
        bountyTier: updatedDoc.bountyTier,
        bountyVersion: updatedDoc.bountyVersion,
        lastActiveDate: updatedDoc.lastActiveDate ?? null,
        lastDecayCheck: updatedDoc.lastDecayCheck ?? null,
        streakFreezeWeek: updatedDoc.streakFreezeWeek ?? null,
        updatedAt: updatedDoc.updatedAt,
      });

      return updatedDoc;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchPublicProfile(userId: string): Promise<PublicProfile | null> {
  if (!auth.currentUser || !userId || !/^[a-zA-Z0-9_-]{1,128}$/.test(userId)) {
    return null;
  }
  const path = `publicProfiles/${userId}`;
  try {
    const snap = await getDoc(doc(db, 'publicProfiles', userId));
    if (!snap.exists()) return null;
    const raw = snap.data() as Partial<PublicProfile>;
    return buildSanitizedPublicProfile(userId, raw);
  } catch (error) {
    console.warn(`Unable to fetch public profile (${path}):`, error);
    return null;
  }
}
