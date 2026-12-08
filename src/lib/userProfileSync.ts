import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { OperationType, handleFirestoreError } from './cloudSync';
import { clampSeasonLevel } from './levelEngine';
import {
  sanitizeAvatarEmoji,
  sanitizeAvatarPhotoUrl,
  sanitizeBio,
  type PublicProfile,
} from './profileEngine';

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
    updatedAt: Date.now(),
  };
}

export async function syncMyPublicProfile(
  input: Omit<PublicProfile, 'userId' | 'updatedAt'>
): Promise<PublicProfile | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const path = `publicProfiles/${user.uid}`;
  const payload = buildSanitizedPublicProfile(user.uid, input);

  try {
    await setDoc(doc(db, 'publicProfiles', user.uid), payload);
    return payload;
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
