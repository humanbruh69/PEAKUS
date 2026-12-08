import React, { useEffect, useState } from 'react';
import { Icon } from './Icons';
import { LevelBadge } from './LevelBadge';
import { getLevelTier } from '../lib/levelEngine';
import {
  AVATAR_EMBLEMS,
  MAX_BIO_LENGTH,
  formatFlexCardText,
  getTierVisualStyle,
  sanitizeAvatarEmoji,
  sanitizeAvatarPhotoUrl,
  sanitizeBio,
  type PublicProfile,
} from '../lib/profileEngine';
import { processAvatarFileToDataUrl } from '../lib/avatarImage';

interface FlexCardProps {
  profile: PublicProfile;
  isSelf?: boolean;
  editable?: boolean;
  googlePhotoUrl?: string;
  roomStatusLabel?: string;
  currentTask?: string;
  saving?: boolean;
  onSaveProfile?: (patch: {
    displayName: string;
    bio: string;
    avatarEmoji: string;
    avatarPhotoUrl: string;
  }) => Promise<void> | void;
  onToast?: (msg: string, type?: '' | 'err') => void;
  onClose?: () => void;
}

export const FlexCard: React.FC<FlexCardProps> = ({
  profile,
  isSelf = false,
  editable = false,
  googlePhotoUrl,
  roomStatusLabel,
  currentTask,
  saving = false,
  onSaveProfile,
  onToast,
  onClose,
}) => {
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState(profile.displayName);
  const [bioDraft, setBioDraft] = useState(profile.bio);
  const [emojiDraft, setEmojiDraft] = useState(profile.avatarEmoji);
  const [photoDraft, setPhotoDraft] = useState(profile.avatarPhotoUrl || '');
  const [processingPhoto, setProcessingPhoto] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) {
      setNameDraft(profile.displayName);
      setBioDraft(profile.bio);
      setEmojiDraft(profile.avatarEmoji);
      setPhotoDraft(profile.avatarPhotoUrl || '');
      setImgError(false);
    }
  }, [profile.displayName, profile.bio, profile.avatarEmoji, profile.avatarPhotoUrl, editing]);

  const tier = getLevelTier(profile.level);
  const highestTier = getLevelTier(profile.highestLevel);
  const tierVisual = getTierVisualStyle(tier.key);
  const initials = (profile.displayName || 'PK').slice(0, 2).toUpperCase();
  const displayPhotoUrl = sanitizeAvatarPhotoUrl(editing ? photoDraft : profile.avatarPhotoUrl);
  const cleanGooglePhotoUrl = sanitizeAvatarPhotoUrl(googlePhotoUrl);

  const handleCopyFlex = () => {
    try {
      navigator.clipboard.writeText(formatFlexCardText(profile));
      setCopied(true);
      onToast?.('Flex Card copied to clipboard!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onToast?.('Could not copy Flex Card', 'err');
    }
  };

  const handlePickPhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setProcessingPhoto(true);
    try {
      const dataUrl = await processAvatarFileToDataUrl(file);
      setImgError(false);
      setPhotoDraft(dataUrl);
      onToast?.('Photo ready — hit Save Profile to publish.');
    } catch (err: any) {
      onToast?.(err?.message || 'Could not process image.', 'err');
    } finally {
      setProcessingPhoto(false);
    }
  };

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveProfile) return;
    const cleanName = nameDraft.trim().slice(0, 80) || profile.displayName;
    await onSaveProfile({
      displayName: cleanName,
      bio: sanitizeBio(bioDraft),
      avatarEmoji: sanitizeAvatarEmoji(emojiDraft),
      avatarPhotoUrl: sanitizeAvatarPhotoUrl(photoDraft),
    });
    setEditing(false);
  };

  return (
    <div
      className="relative rounded-2xl overflow-hidden bg-[#12131d]/95 border text-white shadow-2xl"
      style={{
        borderColor: tierVisual.cardBorder,
        boxShadow: `0 22px 56px rgba(0, 0, 0, 0.6), 0 0 32px ${tierVisual.glowColor}`,
      }}
      data-testid="userFlexCard"
    >
      {/* Subtle Tier Aura Header */}
      <div
        className="h-20 w-full relative"
        style={{
          background: `radial-gradient(circle at 20% 20%, ${tierVisual.glowColor}, transparent 68%), linear-gradient(135deg, rgba(255,255,255,0.06), rgba(255,255,255,0.01))`,
        }}
      >
        <div className="absolute top-3 left-4 flex items-center gap-1.5">
          <span
            className="px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider border"
            style={{
              background: tierVisual.badgeBg,
              color: tierVisual.badgeText,
              borderColor: tierVisual.cardBorder,
            }}
          >
            Season 1 · {tier.name}
          </span>
          {isSelf && (
            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-white/10 text-white/80">
              You
            </span>
          )}
        </div>

        <div className="absolute top-2.5 right-3 flex items-center gap-1.5">
          {editable && !editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              data-testid="editProfileFlexBtn"
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-black/45 hover:bg-black/65 border border-white/15 text-white/90 transition-colors"
            >
              Edit Profile
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              data-testid="userProfileCloseBtn"
              aria-label="Close profile"
              className="w-7 h-7 rounded-lg flex items-center justify-center bg-black/45 hover:bg-black/70 text-white/75 hover:text-white transition-colors"
            >
              <Icon name="x" className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Avatar + Identity */}
      <div className="px-4 sm:px-5 pb-4 sm:pb-5 -mt-10 relative">
        <div className="flex items-end justify-between gap-3 flex-wrap">
          <div className="flex items-end gap-3 min-w-0">
            <div
              className="w-[68px] h-[68px] rounded-full p-[3px] shrink-0"
              style={{
                background: tierVisual.ringGradient,
                boxShadow: `0 0 24px ${tierVisual.glowColor}`,
              }}
            >
              <div className="w-full h-full rounded-full bg-[#13141e] flex items-center justify-center text-xl font-extrabold tracking-tight text-white select-none overflow-hidden">
                {displayPhotoUrl && !imgError ? (
                  <img
                    src={displayPhotoUrl}
                    alt={`${profile.displayName} profile photo`}
                    data-testid="flexCardAvatarImg"
                    onError={() => setImgError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : profile.avatarEmoji ? (
                  <span className="text-2xl leading-none">{profile.avatarEmoji}</span>
                ) : (
                  initials
                )}
              </div>
            </div>

            <div className="min-w-0 pb-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base sm:text-lg font-bold text-white truncate max-w-[210px]">
                  {profile.displayName}
                </h3>
                <LevelBadge level={profile.level} size="sm" showTier />
              </div>
              {roomStatusLabel ? (
                <p className="text-[11.5px] text-white/65 mt-0.5 truncate">{roomStatusLabel}</p>
              ) : (
                <p className="text-[11.5px] text-white/55 mt-0.5">
                  Peak Rank: Lv.{profile.highestLevel} · {highestTier.icon} {highestTier.name}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleCopyFlex}
            data-testid="copyFlexCardBtn"
            className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-white/[0.07] hover:bg-white/[0.14] border border-white/12 text-white/85 flex items-center gap-1.5 transition-colors shrink-0"
            title="Copy Flex Card stats"
          >
            <Icon name="copy" className="w-3 h-3" />
            <span>{copied ? 'Copied!' : 'Share Card'}</span>
          </button>
        </div>

        {/* Inline Edit Form (only when editing self) */}
        {editing ? (
          <form
            onSubmit={handleSubmitEdit}
            className="mt-3.5 p-3 rounded-xl bg-white/[0.04] border border-white/12 flex flex-col gap-2.5"
            data-testid="profileEditForm"
          >
            <div className="flex flex-col gap-1.5">
              <label className="text-[10.5px] font-bold uppercase tracking-wider text-white/55">
                Profile Photo
              </label>
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handlePickPhotoFile}
                  data-testid="profilePhotoFileInput"
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={processingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  data-testid="uploadProfilePhotoBtn"
                  className="px-2.5 py-1.5 rounded-lg text-[11.5px] font-semibold bg-white/10 hover:bg-white/15 border border-white/15 text-white flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Icon name="upload" className="w-3.5 h-3.5" />
                  <span>{processingPhoto ? 'Processing...' : photoDraft ? 'Change Photo' : 'Upload Photo'}</span>
                </button>
                {cleanGooglePhotoUrl && photoDraft !== cleanGooglePhotoUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setImgError(false);
                      setPhotoDraft(cleanGooglePhotoUrl);
                    }}
                    data-testid="useGooglePhotoBtn"
                    className="px-2.5 py-1.5 rounded-lg text-[11.5px] font-semibold bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-200 flex items-center gap-1.5"
                  >
                    <Icon name="image" className="w-3.5 h-3.5" />
                    <span>Use Google Photo</span>
                  </button>
                )}
                {photoDraft && (
                  <button
                    type="button"
                    onClick={() => {
                      setImgError(false);
                      setPhotoDraft('');
                    }}
                    data-testid="removeProfilePhotoBtn"
                    className="px-2.5 py-1.5 rounded-lg text-[11.5px] font-semibold bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 flex items-center gap-1"
                  >
                    <Icon name="trash" className="w-3 h-3" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10.5px] font-bold uppercase tracking-wider text-white/55">
                Avatar Emblem {photoDraft ? '(Fallback when no photo)' : ''}
              </label>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setEmojiDraft('')}
                  className={`h-8 px-2.5 rounded-lg text-[11px] font-bold border transition-colors ${
                    emojiDraft === ''
                      ? 'bg-[var(--accent)]/25 border-[var(--accent)] text-white'
                      : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                  }`}
                >
                  {initials}
                </button>
                {AVATAR_EMBLEMS.map(em => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => setEmojiDraft(em)}
                    className={`w-8 h-8 rounded-lg text-base flex items-center justify-center border transition-colors ${
                      emojiDraft === em
                        ? 'bg-[var(--accent)]/25 border-[var(--accent)]'
                        : 'bg-white/5 border-white/10 hover:bg-white/10'
                    }`}
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="flexDisplayNameInput"
                className="text-[10.5px] font-bold uppercase tracking-wider text-white/55"
              >
                Display Name
              </label>
              <input
                id="flexDisplayNameInput"
                type="text"
                maxLength={50}
                value={nameDraft}
                onChange={e => setNameDraft(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg bg-black/40 border border-white/15 text-xs text-white focus:outline-none focus:border-[var(--accent)]"
                placeholder="Your name"
              />
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="flexBioInput"
                  className="text-[10.5px] font-bold uppercase tracking-wider text-white/55"
                >
                  Bio
                </label>
                <span className="text-[10px] text-white/40 tabular-nums">
                  {bioDraft.length}/{MAX_BIO_LENGTH}
                </span>
              </div>
              <textarea
                id="flexBioInput"
                rows={2}
                maxLength={MAX_BIO_LENGTH}
                value={bioDraft}
                onChange={e => setBioDraft(e.target.value)}
                data-testid="profileBioInput"
                placeholder="What are you grinding for this season?"
                className="w-full px-3 py-1.5 rounded-lg bg-black/40 border border-white/15 text-xs text-white resize-none focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white/65 hover:text-white hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                data-testid="saveProfileFlexBtn"
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-[var(--accent)] text-[var(--accent-contrast)] hover:brightness-110 disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-3 px-3 py-2.5 rounded-xl bg-white/[0.035] border border-white/8 text-xs text-white/80 leading-relaxed">
            {profile.bio ? (
              <span data-testid="profileBioText">“{profile.bio}”</span>
            ) : (
              <span className="text-white/40 italic" data-testid="profileBioText">
                {editable ? 'Add a short study bio to customize your Flex Card.' : 'Locked in for Season 1.'}
              </span>
            )}
            {currentTask && (
              <div className="mt-1.5 pt-1.5 border-t border-white/8 text-[11px] text-white/60 truncate">
                🎯 Focusing on: <strong className="text-white/85">{currentTask}</strong>
              </div>
            )}
          </div>
        )}

        {/* 4 Core Flex Telemetry Tiles */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
          <div className="p-2.5 rounded-xl bg-white/[0.04] border border-white/8 flex flex-col gap-0.5 min-w-0">
            <span className="text-[9.5px] font-semibold uppercase tracking-wider text-white/45 whitespace-nowrap">
              Focus Hours
            </span>
            <span className="text-sm font-extrabold text-white tabular-nums" data-testid="flexHoursStat">
              {profile.rawFocusHours.toFixed(1)}h
            </span>
          </div>

          <div className="p-2.5 rounded-xl bg-white/[0.04] border border-white/8 flex flex-col gap-0.5 min-w-0">
            <span className="text-[9.5px] font-semibold uppercase tracking-wider text-white/45 whitespace-nowrap">
              Hardcore %
            </span>
            <span
              className={`text-sm font-extrabold tabular-nums ${
                profile.hardcorePercent >= 50 ? 'text-rose-300' : 'text-white'
              }`}
              data-testid="flexHardcoreStat"
            >
              {profile.hardcorePercent}%
            </span>
          </div>

          <div className="p-2.5 rounded-xl bg-white/[0.04] border border-white/8 flex flex-col gap-0.5 min-w-0">
            <span className="text-[9.5px] font-semibold uppercase tracking-wider text-white/45 whitespace-nowrap">
              Streak
            </span>
            <span className="text-sm font-extrabold text-amber-300 tabular-nums" data-testid="flexStreakStat">
              {profile.streakDays}d 🔥
            </span>
          </div>

          <div className="p-2.5 rounded-xl bg-white/[0.04] border border-white/8 flex flex-col gap-0.5 min-w-0">
            <span className="text-[9.5px] font-semibold uppercase tracking-wider text-white/45 whitespace-nowrap">
              Peak Rank
            </span>
            <span className="text-sm font-extrabold text-emerald-300 tabular-nums" data-testid="flexPeakRankStat">
              Lv.{profile.highestLevel}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

interface UserProfileModalProps extends FlexCardProps {
  isOpen: boolean;
  onClose: () => void;
}

export const UserProfileModal: React.FC<UserProfileModalProps> = ({
  isOpen,
  onClose,
  ...rest
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-fadeIn"
      role="dialog"
      aria-modal="true"
      aria-label={`${rest.profile.displayName} Flex Card`}
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="userProfileModal"
    >
      <div className="w-full max-w-[490px] animate-scaleUp" onClick={e => e.stopPropagation()}>
        <FlexCard {...rest} onClose={onClose} />
      </div>
    </div>
  );
};
