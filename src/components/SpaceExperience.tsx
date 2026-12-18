import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Icon } from './Icons';
import type { Settings, TimerPhase, TimerStatus, ModeKey } from '../types';
import { fmtClock } from '../lib/utils';
import {
  formatTimeDisplay,
  getClockFontInlineStyle,
  isEffectiveNowMode,
} from '../lib/clockDisplay';
import {
  computeInfiniteElapsedMs,
  formatCountUpClock,
} from '../lib/infiniteEngine';
import {
  SPACE_CATEGORIES,
  SPACES_CUSTOM_EVENT,
  SPACES_FAVORITES_EVENT,
  buildRoomSpacesPool,
  fetchYouTubeSpaceMeta,
  filterRoomSpaces,
  getSpaceThumbnailUrl,
  loadCustomSpaces,
  loadFavoriteSpaceIds,
  saveFavoriteSpaceIds,
  toggleFavoriteSpace,
  upsertCustomSpace,
  type RoomSpace,
  type SpaceCategory,
  type SpacePreset,
} from '../lib/spacesCatalog';
import { extractYouTubeId } from '../lib/youtube';
import {
  sendRoomMessage,
  subscribeToRoomMessages,
  type RoomMember,
  type RoomMessage,
  type StudyRoom,
} from '../lib/studyRooms';
import {
  computeSyncedSpacePositionSeconds,
  formatSpaceTime,
  getSpaceAudioBlockMessage,
  getSpacePhaseOptions,
  getSpaceVolumeFillPercent,
  isSpaceRoomActive,
  type SpaceAudioBlocker,
} from '../lib/spacesExperience';

interface SpaceExperienceProps {
  settings: Settings;
  onUpdateSettings: (s: Settings, path?: string) => void;
  timerState: {
    mode?: 'pomodoro' | 'countdown' | 'infinite';
    status: TimerStatus;
    phase: TimerPhase;
    remainingMs: number;
    durationMs: number;
    elapsedMs?: number;
    runs?: [number, number][];
    runStart?: number | null;
    cycle: number;
  };
  onToggleTimer: () => void;
  onResetTimer: () => void;
  onFinishInfiniteTimer?: () => void;
  onSkipTimer: () => void;
  onSetPhase: (p: TimerPhase) => void;
  onOpenTasks: () => void;
  onOpenSounds: () => void;
  onOpenNotes: () => void;
  onOpenMusic: () => void;
  onOpenSettings: () => void;
  onOpenThemes?: () => void;
  onOpenCalculator?: () => void;
  onOpenTodo?: () => void;
  onOpenWeather?: () => void;
  onOpenStudyTube?: () => void;
  onOpenPdfStudio?: () => void;
  onOpenRooms?: () => void;
  currentRoomCode?: string | null;
  activeRoom?: StudyRoom | null;
  roomMembers?: RoomMember[];
  activeRoomSpace?: RoomSpace | null;
  onSelectSpace: (space: RoomSpace | null) => Promise<void> | void;
  spaceMuted: boolean;
  spaceVolume: number;
  spaceAudioBlockedBy?: SpaceAudioBlocker;
  onPauseBlockingAudio?: () => void;
  spacePlaybackSample?: { currentTime: number; duration: number };
  onSyncSpacePosition?: (seconds: number, duration?: number) => Promise<void> | void;
  onToggleSpaceMuted: () => void;
  onChangeSpaceVolume: (vol: number) => void;
  onToast: (msg: string, type?: 'err' | '') => void;
  isHost?: boolean;
  nowMode?: boolean;
  isFs?: boolean;
  onToggleFs?: () => void;
  onSwitchMode?: (mode: ModeKey) => void;
}

export const SpaceExperience: React.FC<SpaceExperienceProps> = ({
  settings,
  timerState,
  onToggleTimer,
  onResetTimer,
  onFinishInfiniteTimer,
  onSetPhase,
  onOpenTasks,
  onOpenSounds,
  onOpenNotes,
  onOpenSettings,
  onOpenCalculator,
  onOpenWeather,
  onOpenStudyTube,
  onOpenPdfStudio,
  onOpenRooms,
  currentRoomCode,
  activeRoom,
  roomMembers = [],
  activeRoomSpace,
  onSelectSpace,
  spaceMuted,
  spaceVolume,
  spaceAudioBlockedBy = null,
  onPauseBlockingAudio,
  spacePlaybackSample,
  onSyncSpacePosition,
  onToggleSpaceMuted,
  onChangeSpaceVolume,
  onToast,
  isHost = false,
  nowMode,
  isFs = false,
  onToggleFs,
  onSwitchMode,
}) => {
  const inRoom = isSpaceRoomActive(currentRoomCode, activeRoom);

  // Drawer states
  const [spacesDrawerOpen, setSpacesDrawerOpen] = useState(false);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const [toolsDrawerOpen, setToolsDrawerOpen] = useState(false);
  const [leftNavCollapsed, setLeftNavCollapsed] = useState(false);

  // Timer card collapse & pace state
  const [timerCollapsed, setTimerCollapsed] = useState(false);
  const [timerPace, setTimerPace] = useState<'personal' | 'synced'>('personal');
  const [showPaceMenu, setShowPaceMenu] = useState(false);

  // Spaces catalog state
  const [catalogTab, setCatalogTab] = useState<'videos' | 'favorites'>('videos');
  const [catalogCategory, setCatalogCategory] = useState<SpaceCategory>('all');
  const [catalogQuery, setCatalogQuery] = useState('');
  const [customPasteInput, setCustomPasteInput] = useState('');
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => loadFavoriteSpaceIds());
  const [customSpaces, setCustomSpaces] = useState<SpacePreset[]>(() => loadCustomSpaces());

  // Room chat state
  const [roomMessages, setRoomMessages] = useState<RoomMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const chatMessagesEndRef = useRef<HTMLDivElement>(null);

  const animDisabled = settings.appearance.animation === 'off';
  const lang = settings.language || 'en';
  const phaseOptions = useMemo(() => getSpacePhaseOptions(lang), [lang]);

  const isInfinite =
    settings.timer.mode === 'infinite' ||
    timerState.mode === 'infinite' ||
    activeRoom?.timer?.mode === 'infinite';
  const effectiveNow = isEffectiveNowMode(
    nowMode ?? settings.clock.nowMode,
    activeRoom?.nowMode
  );
  const isRoomSyncedFollower = Boolean(activeRoom?.timerMode === 'synced' && !isHost);
  const clockFontStyle = getClockFontInlineStyle(settings.clock.style);
  const infiniteElapsedMs = isInfinite ? computeInfiniteElapsedMs(timerState) : 0;
  const spaceTimerDisplay = formatTimeDisplay(
    isInfinite ? formatCountUpClock(infiniteElapsedMs) : fmtClock(timerState.remainingMs),
    effectiveNow
  );
  const showFinishInfiniteBtn =
    isInfinite && (timerState.status !== 'idle' || infiniteElapsedMs > 0) && Boolean(onFinishInfiniteTimer);

  // Enforce Room Synced pace whenever inside an Infinite room / Infinite mode
  useEffect(() => {
    if (inRoom && (isInfinite || activeRoom?.timerMode === 'synced')) {
      setTimerPace('synced');
    }
  }, [inRoom, isInfinite, activeRoom?.timerMode]);

  // Close room drawers if user leaves room
  useEffect(() => {
    if (!inRoom) {
      setSpacesDrawerOpen(false);
      setChatDrawerOpen(false);
      setToolsDrawerOpen(false);
      setShowPaceMenu(false);
    }
  }, [inRoom]);

  // Subscribe to room chat when room is active
  useEffect(() => {
    if (!inRoom || !currentRoomCode) {
      setRoomMessages([]);
      return;
    }
    const unsub = subscribeToRoomMessages(
      currentRoomCode,
      messages => {
        setRoomMessages(messages);
      },
      err => {
        console.warn('Space chat subscription warning:', err);
      }
    );
    return () => unsub();
  }, [inRoom, currentRoomCode]);

  // Auto-scroll chat to bottom
  useEffect(() => {
    if (chatDrawerOpen && chatMessagesEndRef.current) {
      chatMessagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatDrawerOpen, roomMessages.length]);

  // Handle chat sending
  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inRoom || !currentRoomCode) {
      onToast('Join or create a study room to chat in Spaces.', 'err');
      return;
    }
    const trimmed = chatDraft.trim();
    if (!trimmed || sendingMsg) return;
    try {
      setSendingMsg(true);
      await sendRoomMessage(currentRoomCode, trimmed, 'chat');
      setChatDraft('');
    } catch {
      onToast('Could not send message. Please try again.', 'err');
    } finally {
      setSendingMsg(false);
    }
  };

  const handleSendReaction = async (reaction: string) => {
    if (!inRoom || !currentRoomCode) {
      onToast('Join or create a study room to send reactions.', 'err');
      return;
    }
    try {
      await sendRoomMessage(currentRoomCode, reaction, 'reaction');
    } catch {
      onToast('Could not send reaction.', 'err');
    }
  };

  // Keep favorites & custom pasted spaces synced across RoomSpacesPanel and SpaceExperience
  useEffect(() => {
    const syncFavs = () => setFavoriteIds(loadFavoriteSpaceIds());
    const syncCustom = () => setCustomSpaces(loadCustomSpaces());
    window.addEventListener(SPACES_FAVORITES_EVENT, syncFavs);
    window.addEventListener(SPACES_CUSTOM_EVENT, syncCustom);
    return () => {
      window.removeEventListener(SPACES_FAVORITES_EVENT, syncFavs);
      window.removeEventListener(SPACES_CUSTOM_EVENT, syncCustom);
    };
  }, []);

  // Filtered curated + custom + favorited spaces
  const allSpacesPool = useMemo(
    () =>
      buildRoomSpacesPool({
        customSpaces,
        activeSpace: activeRoomSpace,
        favoriteIds,
      }),
    [customSpaces, activeRoomSpace, favoriteIds]
  );

  const filteredSpaces = useMemo(() => {
    return filterRoomSpaces(allSpacesPool, {
      category: catalogTab === 'favorites' ? catalogCategory : catalogCategory,
      query: catalogQuery,
      favoritesOnly: catalogTab === 'favorites',
      favoriteIds,
    });
  }, [allSpacesPool, catalogCategory, catalogQuery, catalogTab, favoriteIds]);

  const handleToggleFav = (youtubeId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const match = allSpacesPool.find(sp => sp.youtubeId === youtubeId);
    if (match && !favoriteIds.includes(youtubeId)) {
      setCustomSpaces(upsertCustomSpace(match));
    }
    const updated = toggleFavoriteSpace(favoriteIds, youtubeId);
    setFavoriteIds(updated);
    saveFavoriteSpaceIds(updated);
  };

  const [syncTickNow, setSyncTickNow] = useState(() => Date.now());
  const [scrubSeconds, setScrubSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!spacesDrawerOpen || !activeRoomSpace?.startedAt) return;
    setSyncTickNow(Date.now());
    const id = window.setInterval(() => setSyncTickNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [spacesDrawerOpen, activeRoomSpace?.startedAt]);

  const handleSelectPreset = async (preset: SpacePreset) => {
    if (!inRoom) {
      onToast('Join or create a Study Room to pick a shared space.', 'err');
      return;
    }
    const now = Date.now();
    try {
      await onSelectSpace({
        youtubeId: preset.youtubeId,
        title: preset.title,
        author: preset.author,
        category: preset.category,
        updatedAt: now,
        startedAt: now,
        anchorSeconds: 0,
      });
      onToast(`Space set: ${preset.title}`);
    } catch {
      onToast('Could not apply space.', 'err');
    }
  };

  const handleApplyCustomLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inRoom) return;
    const raw = customPasteInput.trim();
    if (!raw) return;
    const ytid = extractYouTubeId(raw);
    if (!ytid) {
      onToast('Invalid YouTube URL or Video ID.', 'err');
      return;
    }
    const meta = await fetchYouTubeSpaceMeta(ytid);
    const newPreset: SpacePreset = {
      youtubeId: ytid,
      title: meta.title,
      author: meta.author,
      category: 'lofi',
    };
    setCustomSpaces(upsertCustomSpace(newPreset));
    setCustomPasteInput('');
    await handleSelectPreset(newPreset);
  };

  // Determine current active space info
  const currentActiveSpace = useMemo(() => {
    if (activeRoomSpace?.youtubeId) return activeRoomSpace;
    const defBg = settings.modes.spaces?.bg;
    if (defBg?.youtubeId) {
      return {
        youtubeId: defBg.youtubeId,
        title: defBg.youtubeTitle || 'Lofi Beats to Relax / Study To',
        author: 'Lofi Girl',
        updatedAt: Date.now(),
      };
    }
    return {
      youtubeId: 'n61ULEU7CO0',
      title: 'Lofi Beats to Relax / Study To',
      author: 'Lofi Girl',
      updatedAt: Date.now(),
    };
  }, [activeRoomSpace, settings.modes.spaces?.bg]);

  const totalCycles = 4;
  const currentCycle = Math.min(totalCycles, Math.max(0, timerState.cycle));

  // Gate: Study Spaces only works when inside an active Study Room
  if (!inRoom) {
    return (
      <div className="absolute inset-0 z-30 flex items-center justify-center p-4 pointer-events-auto font-sans">
        <motion.div
          initial={animDisabled ? false : { opacity: 0, y: 12, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 420, damping: 30 }}
          className="w-full max-w-md rounded-3xl bg-[#0e101c]/82 backdrop-blur-2xl border border-white/15 p-6 sm:p-7 text-center text-white shadow-2xl"
          data-testid="spaceRoomRequiredGate"
        >
          <div className="mx-auto mb-4 w-12 h-12 rounded-2xl bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent-text)]">
            <Icon name="users" className="w-6 h-6" />
          </div>
          <h2 className="text-lg sm:text-xl font-bold tracking-tight text-white">
            Join a Study Room to Enter Spaces
          </h2>
          <p className="mt-2 text-xs sm:text-sm text-white/65 leading-relaxed">
            Study Spaces share a distraction-free video room background, synced timer options, and group chat exclusively inside active Study Rooms.
          </p>

          <div className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => onOpenRooms?.()}
              data-testid="spaceGateOpenRoomsBtn"
              className="px-4 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--accent-contrast)] text-xs sm:text-sm font-semibold shadow-lg hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2"
            >
              <Icon name="users" className="w-4 h-4" />
              <span>Join or Create Room</span>
            </button>
            <button
              type="button"
              onClick={() => onSwitchMode?.('focus')}
              data-testid="spaceGateBackFocusBtn"
              className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs sm:text-sm font-semibold text-white active:scale-95 transition-all"
            >
              Back to Focus
            </button>
          </div>

          <div className="mt-5 pt-4 border-t border-white/10 flex items-center justify-center gap-1.5">
            {(
              [
                { id: 'home', label: 'Home' },
                { id: 'focus', label: 'Focus' },
                { id: 'ambient', label: 'Ambient' },
                { id: 'spaces', label: 'Spaces' },
              ] as const
            ).map(m => (
              <button
                key={m.id}
                type="button"
                onClick={() => onSwitchMode?.(m.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors ${
                  settings.mode === m.id
                    ? 'bg-white/15 text-white border border-white/20'
                    : 'text-white/55 hover:text-white hover:bg-white/5'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 pointer-events-none select-none z-20 overflow-hidden font-sans">
      {/* 1. COMPACT TOP-RIGHT FLOATING TIMER HUD */}
      <aside
        aria-label="Study Space Timer"
        className="space-hud-scale absolute top-2.5 right-2.5 sm:top-4 sm:right-5 pointer-events-auto z-30 max-w-[calc(100vw-20px)]"
      >
        <motion.div
          layout
          initial={animDisabled ? false : { opacity: 0, y: -12, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 420, damping: 28 }}
          className="bg-[#0e101c]/75 backdrop-blur-2xl border border-white/15 rounded-xl px-2.5 py-2 shadow-2xl text-white w-[188px] sm:w-[206px] max-w-full"
          data-testid="spaceTimerCard"
        >
          {/* Top Header: Pace Selector + Cycle Dots + Collapse */}
          <div className="flex items-center justify-between gap-1 pb-1 mb-1 border-b border-white/10 text-[11px]">
            <div className="relative">
              <button
                type="button"
                className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/15 active:scale-95 transition-all text-white/90 font-medium text-[10.5px]"
                onClick={() => setShowPaceMenu(prev => !prev)}
                aria-expanded={showPaceMenu}
                aria-label={`Timer pace: ${timerPace}`}
                data-testid="spacePaceDropdown"
              >
                <span>{timerPace === 'synced' ? 'Synced' : 'Personal'}</span>
                <Icon name="chevronDown" className="w-3 h-3 text-white/60" />
              </button>

              <AnimatePresence>
                {showPaceMenu && (
                  <motion.div
                    initial={{ opacity: 0, y: 4, scale: 0.95 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.95 }}
                    transition={{ duration: 0.14 }}
                    className="absolute left-0 mt-1.5 w-44 bg-[#121424]/95 backdrop-blur-xl border border-white/15 rounded-xl shadow-2xl p-1 z-40 text-xs flex flex-col gap-0.5"
                  >
                    <button
                      type="button"
                      disabled={isInfinite}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg flex flex-col gap-0.5 transition-colors ${
                        isInfinite
                          ? 'opacity-40 cursor-not-allowed text-white/50'
                          : timerPace === 'personal'
                          ? 'bg-[var(--accent)]/25 text-white font-medium'
                          : 'text-white/70 hover:bg-white/10 hover:text-white'
                      }`}
                      onClick={() => {
                        if (isInfinite) return;
                        setTimerPace('personal');
                        setShowPaceMenu(false);
                        onToast('Switched to Personal Pace.');
                      }}
                    >
                      <span className="font-semibold text-[11px]">Personal Pace</span>
                      <span className="text-[10px] text-white/50">
                        {isInfinite ? 'Disabled in Infinite Mode' : 'Run your own focus intervals'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg flex flex-col gap-0.5 transition-colors ${
                        timerPace === 'synced'
                          ? 'bg-[var(--accent)]/25 text-white font-medium'
                          : 'text-white/70 hover:bg-white/10 hover:text-white'
                      }`}
                      onClick={() => {
                        setTimerPace('synced');
                        setShowPaceMenu(false);
                        onToast('Timer synced with Room Host.');
                      }}
                    >
                      <span className="font-semibold text-[11px]">Room Synced</span>
                      <span className="text-[10px] text-white/50">Follow room host clock</span>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Cycle Dots (or Infinite badge) */}
            {isInfinite ? (
              <span className="px-1.5 py-0.5 rounded-full bg-white/10 text-[9.5px] font-semibold text-white/80">
                ∞ Up
              </span>
            ) : (
              <div
                className="flex items-center gap-1 px-1.5 py-0.5 bg-white/5 rounded-full"
                title={`Cycle progress: ${currentCycle}/${totalCycles} focus sessions`}
                aria-label={`Cycle progress: ${currentCycle} of ${totalCycles}`}
              >
                {Array.from({ length: totalCycles }).map((_, i) => (
                  <span
                    key={i}
                    className={`w-1.5 h-1.5 rounded-full transition-all duration-300 ${
                      i < currentCycle
                        ? 'bg-[var(--accent,#ff8a00)] shadow-[0_0_6px_var(--accent,#ff8a00)]'
                        : 'bg-white/20'
                    }`}
                  />
                ))}
              </div>
            )}

            {/* Collapse / Expand Toggle */}
            <button
              type="button"
              className="p-1 rounded-md text-white/50 hover:text-white hover:bg-white/10 active:scale-90 transition-all"
              onClick={() => setTimerCollapsed(prev => !prev)}
              aria-label={timerCollapsed ? 'Expand timer' : 'Minimize timer'}
              title={timerCollapsed ? 'Expand timer' : 'Minimize timer'}
            >
              <Icon name={timerCollapsed ? 'plus' : 'minus'} className="w-3.5 h-3.5" />
            </button>
          </div>

          {timerCollapsed ? (
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="text-base tabular-nums tracking-tight" style={clockFontStyle}>
                {spaceTimerDisplay}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={isRoomSyncedFollower}
                  className="px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 disabled:opacity-40 text-[10px] font-semibold"
                  onClick={onToggleTimer}
                >
                  {timerState.status === 'running' ? 'Pause' : 'Start'}
                </button>
                {showFinishInfiniteBtn && onFinishInfiniteTimer && (
                  <button
                    type="button"
                    disabled={isRoomSyncedFollower}
                    className="px-2 py-0.5 rounded-md bg-emerald-500/30 hover:bg-emerald-500/45 disabled:opacity-40 text-[10px] font-semibold text-emerald-100"
                    onClick={onFinishInfiniteTimer}
                  >
                    Finish
                  </button>
                )}
                <button
                  type="button"
                  disabled={isRoomSyncedFollower}
                  className="p-1 text-white/60 hover:text-white disabled:opacity-40"
                  onClick={onResetTimer}
                  title="Reset (R)"
                  aria-label="Reset Timer"
                >
                  <Icon name="reset" className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Compact Main Timer Display & Primary Actions */}
              <div className="flex items-center justify-between gap-1.5 my-1">
                <div
                  className="text-xl sm:text-[21px] tabular-nums tracking-tight text-white leading-none"
                  style={clockFontStyle}
                  data-testid="spaceTimerReadout"
                >
                  {spaceTimerDisplay}
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={isRoomSyncedFollower}
                    className={`px-2.5 py-1 rounded-lg font-semibold text-[10.5px] transition-all duration-200 active:scale-95 disabled:opacity-40 ${
                      timerState.status === 'running'
                        ? 'bg-amber-400 hover:bg-amber-300 text-black'
                        : 'bg-[var(--accent)] hover:brightness-110 text-[var(--accent-contrast)]'
                    }`}
                    onClick={onToggleTimer}
                    data-testid="spaceTimerToggleBtn"
                  >
                    {timerState.status === 'running' ? 'Pause' : 'Start'}
                  </button>

                  {showFinishInfiniteBtn && onFinishInfiniteTimer && (
                    <button
                      type="button"
                      disabled={isRoomSyncedFollower}
                      className="px-2 py-1 rounded-lg bg-emerald-500/25 hover:bg-emerald-500/40 border border-emerald-400/40 text-emerald-100 text-[10px] font-semibold disabled:opacity-40 transition-all"
                      onClick={onFinishInfiniteTimer}
                      data-testid="spaceFinishInfiniteBtn"
                    >
                      Finish
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isRoomSyncedFollower}
                    className="p-1 rounded-lg bg-white/10 hover:bg-white/15 text-white/70 hover:text-white disabled:opacity-40 active:scale-90 transition-all"
                    onClick={onResetTimer}
                    title="Reset Timer (R)"
                    aria-label="Reset Timer"
                  >
                    <Icon name="reset" className="w-3 h-3" />
                  </button>
                </div>
              </div>

              {/* Bottom Phase Selectors (Focus | Short Break | Long Break) & Settings */}
              <div className="flex items-center justify-between gap-1 pt-1 border-t border-white/10">
                <div className="flex items-center gap-0.5 min-w-0">
                  {isInfinite ? (
                    <span className="text-[10px] font-medium text-white/60 px-1 truncate">
                      {isRoomSyncedFollower ? 'Host controls timer' : 'Infinite · Host Synced'}
                    </span>
                  ) : (
                    phaseOptions.map(opt => {
                      const isActive = timerState.phase === opt.key;
                      const shortText =
                        opt.key === 'short' ? 'Short' : opt.key === 'long' ? 'Long' : opt.label;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          title={opt.label}
                          className={`relative px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap transition-colors ${
                            isActive ? 'text-white font-semibold' : 'text-white/50 hover:text-white/80'
                          }`}
                          onClick={() => onSetPhase(opt.key)}
                        >
                          {shortText}
                          {isActive && (
                            <motion.div
                              layoutId="spaceActivePhaseIndicator"
                              className="absolute bottom-0 left-1 right-1 h-0.5 bg-[var(--accent,#ff8a00)] rounded-full"
                            />
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                <button
                  type="button"
                  className="p-1 rounded-md text-white/45 hover:text-white hover:bg-white/10 transition-colors shrink-0"
                  onClick={onOpenSettings}
                  title="Timer & App Settings (,)"
                  aria-label="Settings"
                >
                  <Icon name="gear" className="w-3 h-3" />
                </button>
              </div>
            </>
          )}
        </motion.div>
      </aside>

      {/* 2. LEFT-SIDE COLLAPSIBLE FLOATING BAR (with '>' trigger icon) */}
      {leftNavCollapsed ? (
        <button
          type="button"
          className="space-hud-scale space-hud-rail-anchor pointer-events-auto z-30 w-7 h-9 rounded-xl bg-[#0e101c]/75 backdrop-blur-2xl border border-white/20 text-white hover:bg-[#0e101c]/90 shadow-2xl transition-all active:scale-95 flex items-center justify-center font-bold text-sm"
          onClick={() => setLeftNavCollapsed(false)}
          title="Expand navigation"
          aria-label="Expand navigation"
          data-testid="spaceNavExpandBtn"
        >
          &gt;
        </button>
      ) : (
        <nav
          aria-label="Study Space Navigation"
          className="space-hud-scale space-hud-rail-anchor pointer-events-auto z-30 flex flex-col items-center gap-1 bg-[#0e101c]/72 backdrop-blur-2xl border border-white/15 p-1 rounded-xl shadow-2xl"
        >
          {/* Collapse button */}
          <button
            type="button"
            className="w-6 h-5 rounded-md text-white/45 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center font-bold text-[11px]"
            onClick={() => setLeftNavCollapsed(true)}
            title="Collapse navigation"
            aria-label="Collapse navigation"
            data-testid="spaceNavCollapseBtn"
          >
            &lt;
          </button>

          {/* Spaces Catalog Drawer Toggle */}
          <button
            type="button"
            className={`px-2 py-1.5 rounded-lg transition-all active:scale-90 flex flex-col items-center gap-0.5 group relative ${
              spacesDrawerOpen
                ? 'bg-[var(--accent,#ff8a00)] text-black shadow-lg'
                : 'text-white/80 hover:text-white hover:bg-white/15'
            }`}
            onClick={() => {
              setSpacesDrawerOpen(prev => !prev);
              setChatDrawerOpen(false);
            }}
            aria-expanded={spacesDrawerOpen}
            aria-label="Spaces Catalog"
            title="Spaces Catalog: Browse ambient video backgrounds"
            data-testid="spaceCatalogBtn"
          >
            <Icon name="compass" className="w-3.5 h-3.5" />
            <span className="text-[8.5px] font-semibold leading-none tracking-wide">Spaces</span>
          </button>

          {/* Room Chat Drawer Toggle */}
          <button
            type="button"
            className={`px-2 py-1.5 rounded-lg transition-all active:scale-90 flex flex-col items-center gap-0.5 group relative ${
              chatDrawerOpen
                ? 'bg-[var(--accent,#ff8a00)] text-black shadow-lg'
                : 'text-white/80 hover:text-white hover:bg-white/15'
            }`}
            onClick={() => {
              setChatDrawerOpen(prev => !prev);
              setSpacesDrawerOpen(false);
            }}
            aria-expanded={chatDrawerOpen}
            aria-label="Study Room Chat"
            title="Room Chat: Chat and celebrate with group members"
            data-testid="spaceChatBtn"
          >
            <Icon name="messageSquare" className="w-3.5 h-3.5" />
            <span className="text-[8.5px] font-semibold leading-none tracking-wide">Chat</span>
            <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-emerald-400" />
          </button>

          <div className="w-4 h-px bg-white/15" />

          {/* Room / Members Pill */}
          <button
            type="button"
            className="px-2 py-1 rounded-lg text-white/75 hover:text-white hover:bg-white/15 transition-all active:scale-90 flex flex-col items-center gap-0.5"
            onClick={onOpenRooms}
            title={`Room ${currentRoomCode} (${roomMembers.length} active). Click to manage.`}
            aria-label="Study Rooms"
            data-testid="spaceRoomsBtn"
          >
            <Icon name="users" className="w-3.5 h-3.5" />
            <span className="text-[8px] font-bold leading-none text-white/65">
              {roomMembers.length || 1}
            </span>
          </button>
        </nav>
      )}

      {/* 3. SLIDE-OUT SPACES CATALOG DRAWER */}
      <AnimatePresence>
        {spacesDrawerOpen && (
          <motion.div
            initial={{ x: -420, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: -420, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 30 }}
            className="absolute left-0 top-0 bottom-0 w-[390px] max-w-[92vw] bg-neutral-950/92 backdrop-blur-3xl border-r border-white/15 z-40 pointer-events-auto flex flex-col shadow-2xl"
            data-testid="spaceCatalogDrawer"
          >
            <div className="flex items-center justify-between p-4 border-b border-white/10">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  className={`text-sm font-semibold pb-1 relative transition-colors ${
                    catalogTab === 'videos' ? 'text-white' : 'text-white/40 hover:text-white/70'
                  }`}
                  onClick={() => setCatalogTab('videos')}
                >
                  Videos
                  {catalogTab === 'videos' && (
                    <motion.div
                      layoutId="catalogTabUnderline"
                      className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--accent,#ff8a00)]"
                    />
                  )}
                </button>

                <button
                  type="button"
                  data-testid="spaceCatalogFavoritesTab"
                  className={`text-sm font-semibold pb-1 relative transition-colors ${
                    catalogTab === 'favorites' ? 'text-white' : 'text-white/40 hover:text-white/70'
                  }`}
                  onClick={() => {
                    setCatalogTab('favorites');
                    setCatalogCategory('all');
                    setCatalogQuery('');
                  }}
                >
                  Favorites ({favoriteIds.length})
                  {catalogTab === 'favorites' && (
                    <motion.div
                      layoutId="catalogTabUnderline"
                      className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--accent,#ff8a00)]"
                    />
                  )}
                </button>
              </div>

              <button
                type="button"
                className="p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/10 active:scale-90 transition-all"
                onClick={() => setSpacesDrawerOpen(false)}
                aria-label="Close catalog"
              >
                <Icon name="arrowLeft" className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-3 border-b border-white/10 bg-white/[0.02]">
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-white/40">
                  <Icon name="search" className="w-4 h-4" />
                </span>
                <input
                  type="text"
                  placeholder="Search space..."
                  value={catalogQuery}
                  onChange={e => setCatalogQuery(e.target.value)}
                  className="w-full bg-white/10 border border-white/15 rounded-xl pl-9 pr-8 py-2 text-sm text-white placeholder-white/40 focus:outline-none focus:border-[var(--accent,#ff8a00)] transition-colors"
                />
                {catalogQuery && (
                  <button
                    type="button"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/40 hover:text-white"
                    onClick={() => setCatalogQuery('')}
                  >
                    <Icon name="x" className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <form onSubmit={handleApplyCustomLink} className="flex gap-2">
                <input
                  type="text"
                  placeholder="Paste YouTube link or ID..."
                  value={customPasteInput}
                  onChange={e => setCustomPasteInput(e.target.value)}
                  className="flex-1 min-w-0 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white placeholder-white/30 focus:outline-none focus:border-white/30"
                />
                <button
                  type="submit"
                  disabled={!customPasteInput.trim()}
                  className="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 disabled:opacity-30 disabled:pointer-events-none text-xs font-semibold text-white transition-all shrink-0"
                >
                  Apply
                </button>
              </form>

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1">
                {SPACE_CATEGORIES.map(cat => {
                  const active = catalogCategory === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      className={`px-3 py-1 rounded-xl text-xs font-medium whitespace-nowrap transition-all flex items-center gap-1.5 ${
                        active
                          ? 'bg-white text-black font-semibold shadow-md'
                          : 'bg-white/5 text-white/70 hover:bg-white/10 hover:text-white'
                      }`}
                      onClick={() => setCatalogCategory(cat.id)}
                    >
                      <span>{cat.emoji}</span>
                      <span>{cat.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-semibold text-white/50 uppercase tracking-wider">
                <span>{catalogTab === 'favorites' ? 'Favorite Spaces' : 'Featured Spaces'}</span>
                <span>{filteredSpaces.length}</span>
              </div>

              {filteredSpaces.length === 0 ? (
                <div className="text-center py-12 text-white/40 text-xs">
                  No spaces found. Try a different query or paste any YouTube link above!
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  {filteredSpaces.map(preset => {
                    const isCurrent = currentActiveSpace.youtubeId === preset.youtubeId;
                    const isFav = favoriteIds.includes(preset.youtubeId);
                    return (
                      <div
                        key={preset.youtubeId}
                        role="button"
                        tabIndex={0}
                        onClick={() => handleSelectPreset(preset)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') handleSelectPreset(preset);
                        }}
                        className={`group relative rounded-2xl overflow-hidden bg-white/5 border transition-all cursor-pointer text-left ${
                          isCurrent
                            ? 'border-[var(--accent,#ff8a00)] ring-2 ring-[var(--accent,#ff8a00)]/40 shadow-lg'
                            : 'border-white/10 hover:border-white/30 hover:scale-[1.02]'
                        }`}
                      >
                        <div className="relative aspect-video w-full bg-neutral-900 overflow-hidden">
                          <img
                            src={getSpaceThumbnailUrl(preset.youtubeId)}
                            alt={preset.title}
                            className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                            loading="lazy"
                          />
                          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 backdrop-blur-sm text-[9px] font-bold text-amber-400">
                            4K
                          </span>
                          <button
                            type="button"
                            className="absolute top-1.5 right-1.5 p-1 rounded-full bg-black/60 text-white/70 hover:text-rose-400 hover:bg-black/80 transition-colors"
                            onClick={e => handleToggleFav(preset.youtubeId, e)}
                            aria-label={isFav ? 'Remove from favorites' : 'Add to favorites'}
                          >
                            <Icon
                              name="heart"
                              className={`w-3.5 h-3.5 ${isFav ? 'text-rose-400 fill-current' : ''}`}
                            />
                          </button>
                        </div>

                        <div className="p-2.5">
                          <h4 className="text-xs font-semibold text-white truncate group-hover:text-[var(--accent,#ff8a00)] transition-colors">
                            {preset.title}
                          </h4>
                          <p className="text-[10px] text-white/50 truncate mt-0.5">
                            @{preset.author}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="p-3.5 border-t border-white/10 bg-black/80 flex flex-col gap-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white truncate">
                    {currentActiveSpace.title}
                  </div>
                  <div className="text-[10px] text-white/50 truncate">
                    @{currentActiveSpace.author || 'Space Creator'}
                  </div>
                </div>

                {activeRoomSpace?.youtubeId && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-semibold text-emerald-300 tabular-nums"
                      title="Simultaneous room playback timestamp"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      {formatSpaceTime(
                        scrubSeconds ??
                          computeSyncedSpacePositionSeconds(activeRoomSpace, syncTickNow)
                      )}
                    </span>

                    {isHost && onSyncSpacePosition && (
                      <button
                        type="button"
                        onClick={() => {
                          const livePos =
                            spacePlaybackSample && spacePlaybackSample.currentTime > 0
                              ? spacePlaybackSample.currentTime
                              : computeSyncedSpacePositionSeconds(activeRoomSpace, Date.now());
                          const liveDur =
                            spacePlaybackSample?.duration || activeRoomSpace.durationSeconds || 0;
                          onSyncSpacePosition(livePos, liveDur);
                        }}
                        className="px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/20 border border-white/15 text-[10px] font-semibold text-white/90 transition-colors"
                        title="Sync everyone in the room to your current playback timestamp"
                        data-testid="spaceSyncTimestampBtn"
                      >
                        Sync
                      </button>
                    )}
                  </div>
                )}
              </div>

              {activeRoomSpace?.youtubeId &&
                isHost &&
                onSyncSpacePosition &&
                (spacePlaybackSample?.duration || activeRoomSpace.durationSeconds || 0) > 10 && (() => {
                  const totalDur =
                    spacePlaybackSample?.duration || activeRoomSpace.durationSeconds || 0;
                  const pos =
                    scrubSeconds ??
                    computeSyncedSpacePositionSeconds(activeRoomSpace, syncTickNow);
                  const pct = Math.max(0, Math.min(100, (pos / totalDur) * 100));
                  return (
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min={0}
                        max={Math.floor(totalDur)}
                        value={Math.floor(pos)}
                        onChange={e => setScrubSeconds(Number(e.target.value))}
                        onMouseUp={e => {
                          const target = Number((e.target as HTMLInputElement).value);
                          setScrubSeconds(null);
                          onSyncSpacePosition(target, totalDur);
                        }}
                        onTouchEnd={e => {
                          const target = Number((e.target as HTMLInputElement).value);
                          setScrubSeconds(null);
                          onSyncSpacePosition(target, totalDur);
                        }}
                        style={{ '--p': `${pct.toFixed(1)}%` } as React.CSSProperties}
                        className="music-range"
                        aria-label="Seek synced room space position"
                      />
                      <span className="text-[10px] text-white/50 font-mono tabular-nums shrink-0">
                        {formatSpaceTime(totalDur)}
                      </span>
                    </div>
                  );
                })()}

              {spaceAudioBlockedBy && (
                <div
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-amber-500/12 border border-amber-400/30 text-[10.5px] text-amber-200"
                  role="status"
                  data-testid="spaceAudioBlockedNotice"
                >
                  <span className="leading-snug">
                    {getSpaceAudioBlockMessage(spaceAudioBlockedBy)}
                  </span>
                  {onPauseBlockingAudio && (
                    <button
                      type="button"
                      onClick={onPauseBlockingAudio}
                      className="px-2 py-1 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/40 text-amber-100 font-semibold whitespace-nowrap shrink-0 transition-colors"
                      data-testid="spacePauseBlockingAudioBtn"
                    >
                      {spaceAudioBlockedBy === 'music' ? 'Pause Music' : 'Pause Video'}
                    </button>
                  )}
                </div>
              )}

              <div className="space-vol-row">
                <button
                  type="button"
                  className={`space-vol-btn ${!spaceMuted && spaceVolume > 0 ? 'is-live' : 'is-muted'}`}
                  onClick={onToggleSpaceMuted}
                  title={
                    getSpaceAudioBlockMessage(spaceAudioBlockedBy) ||
                    (spaceMuted ? 'Unmute space sound' : 'Mute space sound')
                  }
                  aria-label={spaceMuted ? 'Unmute space sound' : 'Mute space sound'}
                  aria-pressed={!spaceMuted}
                  data-testid="spaceCatalogMuteBtn"
                >
                  <Icon name={spaceMuted || spaceVolume === 0 ? 'volumeMute' : 'volume'} />
                </button>

                <input
                  type="range"
                  min={0}
                  max={100}
                  disabled={Boolean(spaceAudioBlockedBy)}
                  value={spaceMuted ? 0 : spaceVolume}
                  onChange={e => onChangeSpaceVolume(Number(e.target.value))}
                  style={
                    {
                      '--p': getSpaceVolumeFillPercent(spaceMuted, spaceVolume),
                    } as React.CSSProperties
                  }
                  className="music-range"
                  aria-label="Space Ambient Volume"
                  title={getSpaceAudioBlockMessage(spaceAudioBlockedBy) || 'Space Ambient Volume'}
                />

                <span className="space-vol-pct">
                  {spaceMuted ? '0%' : `${spaceVolume}%`}
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 4. SLIDE-OUT STUDY ROOM CHAT DRAWER */}
      <AnimatePresence>
        {chatDrawerOpen && (
          <motion.div
            initial={{ x: -420, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: -420, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 30 }}
            className="absolute left-0 top-0 bottom-0 w-[370px] max-w-[92vw] bg-neutral-950/92 backdrop-blur-3xl border-r border-white/15 z-40 pointer-events-auto flex flex-col shadow-2xl"
            data-testid="spaceChatDrawer"
          >
            <div className="flex items-center justify-between p-4 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                <div>
                  <h3 className="text-sm font-bold text-white">
                    {activeRoom?.name || 'Study Space Chat'}
                  </h3>
                  <p className="text-[10px] text-white/50">
                    Code: {currentRoomCode} · {roomMembers.length} in space
                  </p>
                </div>
              </div>

              <button
                type="button"
                className="p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/10 active:scale-90 transition-all"
                onClick={() => setChatDrawerOpen(false)}
                aria-label="Close chat"
              >
                <Icon name="arrowLeft" className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {roomMessages.length === 0 ? (
                <div className="text-center py-10 text-white/40 text-xs">
                  No messages yet. Send a high-five or message below to start!
                </div>
              ) : (
                roomMessages.map(msg => {
                  const isReaction = msg.type === 'reaction';
                  const isSystem = msg.type === 'system' || msg.type === 'nudge';
                  if (isSystem) {
                    return (
                      <div
                        key={msg.id}
                        className="text-center text-[11px] text-amber-300/80 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-1.5 my-1"
                      >
                        {msg.text}
                      </div>
                    );
                  }
                  return (
                    <div key={msg.id} className="flex items-start gap-2.5 text-left">
                      <div className="w-7 h-7 rounded-full bg-white/15 border border-white/20 flex items-center justify-center text-xs font-bold text-white shrink-0 overflow-hidden">
                        {(msg.senderName || 'U').charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0 max-w-[80%]">
                        <div className="flex items-center gap-2 mb-0.5">
                          <span className="text-[11px] font-semibold text-white/80">
                            {msg.senderName}
                          </span>
                          <span
                            className="text-[9px] text-white/40"
                            style={effectiveNow ? clockFontStyle : undefined}
                          >
                            {effectiveNow
                              ? 'NOW'
                              : new Date(msg.createdAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                          </span>
                        </div>
                        <div
                          className={`rounded-2xl px-3 py-1.5 text-xs ${
                            isReaction
                              ? 'text-2xl bg-transparent p-0'
                              : 'bg-white/10 text-white border border-white/10'
                          }`}
                        >
                          {msg.text}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={chatMessagesEndRef} />
            </div>

            <div className="px-4 py-2 bg-white/[0.02] border-t border-white/5 flex items-center justify-around">
              {['✋ High-five', '🔥 Fire', '👏 Clap', '☕ Coffee', '💯 100'].map(r => (
                <button
                  key={r}
                  type="button"
                  className="px-2 py-1 rounded-lg text-sm hover:bg-white/15 active:scale-90 transition-all"
                  onClick={() => handleSendReaction(r.split(' ')[0])}
                  title={`Send ${r}`}
                >
                  {r.split(' ')[0]}
                </button>
              ))}
            </div>

            <form onSubmit={handleSendMessage} className="p-3 border-t border-white/10 flex gap-2">
              <input
                type="text"
                placeholder="Type a message..."
                value={chatDraft}
                onChange={e => setChatDraft(e.target.value)}
                className="flex-1 min-w-0 bg-white/10 border border-white/15 rounded-xl px-3 py-2 text-xs text-white placeholder-white/40 focus:outline-none focus:border-[var(--accent,#ff8a00)]"
              />
              <button
                type="submit"
                disabled={!chatDraft.trim() || sendingMsg}
                className="px-3.5 py-2 rounded-xl bg-[var(--accent,#ff8a00)] text-black font-semibold text-xs hover:opacity-90 disabled:opacity-30 disabled:pointer-events-none active:scale-95 transition-all flex items-center justify-center shrink-0"
                aria-label="Send message"
              >
                <Icon name="send" className="w-3.5 h-3.5" />
              </button>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 5. SLEEK RETRACTABLE TOOL DOCK ON BOTTOM-RIGHT CORNER */}
      <div
        className="space-hud-scale absolute bottom-2.5 right-2.5 sm:bottom-4 sm:right-5 pointer-events-auto z-30 flex flex-col items-end"
        data-testid="spaceRetractableHub"
      >
        <AnimatePresence>
          {toolsDrawerOpen && (
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 440, damping: 30 }}
              className="mb-2 bg-[#0e101c]/88 backdrop-blur-2xl border border-white/15 rounded-2xl p-2 shadow-2xl text-white w-[244px] max-w-[calc(100vw-20px)] flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-between px-1 pb-1 border-b border-white/10">
                <span className="text-[10.5px] font-semibold tracking-wide text-white/70">
                  Quick Tools
                </span>
                <button
                  type="button"
                  className="p-0.5 rounded-md text-white/45 hover:text-white hover:bg-white/10 transition-colors"
                  onClick={() => setToolsDrawerOpen(false)}
                  aria-label="Close tools menu"
                >
                  <Icon name="x" className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-4 gap-1">
                {[
                  { icon: 'cloud' as const, label: 'Sounds', action: onOpenSounds, tip: 'Ambient Sounds (M)' },
                  { icon: 'youtube' as const, label: 'StudyTube', action: () => onOpenStudyTube?.(), tip: 'StudyTube (Y)' },
                  { icon: 'fileText' as const, label: 'PDF', action: () => onOpenPdfStudio?.(), tip: 'PDF Studio (P)' },
                  { icon: 'tasks' as const, label: 'Tasks', action: onOpenTasks, tip: 'Tasks (T)' },
                  { icon: 'pencil' as const, label: 'Notes', action: onOpenNotes, tip: 'Notes (N)' },
                  { icon: 'calculator' as const, label: 'Calc', action: () => onOpenCalculator?.(), tip: 'Calculator (C)' },
                  { icon: 'sunCloud' as const, label: 'Weather', action: () => onOpenWeather?.(), tip: 'Weather (W)' },
                  { icon: 'gear' as const, label: 'Settings', action: onOpenSettings, tip: 'Settings (,)' },
                  {
                    icon: (isFs ? 'compress' : 'expand') as 'compress' | 'expand',
                    label: isFs ? 'Exit FS' : 'Full',
                    action: () => onToggleFs?.(),
                    tip: 'Fullscreen (F)',
                  },
                ].map(item => (
                  <button
                    key={item.label}
                    type="button"
                    title={item.tip}
                    onClick={() => {
                      item.action();
                      setToolsDrawerOpen(false);
                    }}
                    className="flex flex-col items-center justify-center gap-0.5 py-1.5 px-1 rounded-xl bg-white/[0.04] hover:bg-white/[0.11] border border-white/[0.06] hover:border-white/20 active:scale-95 transition-all text-white/80 hover:text-white"
                  >
                    <Icon name={item.icon} className="w-3.5 h-3.5" />
                    <span className="text-[9.5px] font-medium whitespace-nowrap">{item.label}</span>
                  </button>
                ))}
              </div>

              {/* Single-row segmented mode bar */}
              <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-white/[0.05] border border-white/[0.08]">
                {(
                  [
                    { id: 'home', label: 'Home' },
                    { id: 'focus', label: 'Focus' },
                    { id: 'ambient', label: 'Ambient' },
                    { id: 'spaces', label: 'Spaces' },
                  ] as const
                ).map(m => (
                  <button
                    key={m.id}
                    type="button"
                    className={`py-1 rounded-lg text-[10px] font-semibold whitespace-nowrap transition-all ${
                      settings.mode === m.id
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-sm'
                        : 'text-white/65 hover:text-white hover:bg-white/10'
                    }`}
                    onClick={() => {
                      onSwitchMode?.(m.id);
                      setToolsDrawerOpen(false);
                    }}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Sleek Glass Trigger Pill */}
        <button
          type="button"
          onClick={() => setToolsDrawerOpen(prev => !prev)}
          className={`px-2.5 py-1.5 rounded-full backdrop-blur-2xl border text-[11px] font-semibold shadow-2xl flex items-center gap-1.5 transition-all active:scale-95 ${
            toolsDrawerOpen
              ? 'bg-[var(--accent)]/25 text-white border-[var(--accent)]/60'
              : 'bg-[#0e101c]/75 hover:bg-[#0e101c]/90 text-white/90 border-white/15 hover:border-white/30'
          }`}
          aria-expanded={toolsDrawerOpen}
          aria-label="Toggle retractable tools hub"
          data-testid="spaceRetractableToggle"
        >
          <Icon name="tools" className="w-3 h-3" />
          <span>Tools</span>
          <Icon
            name={toolsDrawerOpen ? 'chevronDown' : 'chevronUp'}
            className="w-3 h-3 opacity-70"
          />
        </button>
      </div>
    </div>
  );
};
