import {
  ANIKOTO_DOMAIN,
  buildAnikotoEpisodeUrl,
  buildAnikotoSearchPageUrl,
  extractAnikotoBaseUrl,
  getSavedAnikotoBaseUrl,
  pickBestAnikotoCandidate,
  resolveAnikotoEpisodeDirect,
  saveAnikotoBaseUrl,
} from '../utils/anikotoResolver';


import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useKeepAwake } from 'expo-keep-awake';
import { getBuiltinDemoSource } from '../api/sourceClient';
import {
  downloadOpenSubtitleFile,
  OpenSubtitleSearchResult,
  resolveYummyAnimeSubPlayers,
  searchSubtitlesWaterfall,
  SubtitleProvider,
  YummySubPlayerOption,
} from '../api/subtitlesClient';
import {
  getPreferredAudioForAnime,
  getPreferredJpSourceForAnime,
  getPreferredRuStudioForAnime,
  getPreferredSubtitlesEnabledForAnime,
  getSubtitleOffsetForAudio,
  loadSeenThemeIds,
  markThemeIdSeen,
  savePreferredAudioForAnime,
  savePreferredJpSourceForAnime,
  savePreferredRuStudioForAnime,
  savePreferredSubtitlesEnabledForAnime,
  saveSubtitleOffsetForAudio,
} from '../storage/appStorage';
import {
  fetchAnimeEpisodeMeta,
  getNextNonFillerEpisode,
} from '../api/episodeMetaClient';
import { fetchAnimeFranchise } from '../api/franchiseClient';
import {
  FranchiseSeasonInfo,
  getFranchiseSeasonInfo,
  getMainSeasonNodes,
  getPartEpisodeOffset,
  groupMainSeasonNodes,
} from '../utils/franchiseSeasons';
import { COLORS, formatTime } from '../theme/colors';
import {
  AnimeEpisodeMeta,
  AnimeItem,
  AnimeOnResolved,
  EpisodeSource,
  FranchiseNode,
  RuVoiceOption,
  SavedTrack,
  SubtitleCue,
  SubtitleTrack,
  UpscaleMode,
  VideoStreamVariant,
  WatchProgress,
} from '../types/anime';
import {
  CensorshipProbeResult,
  fetchRuVoiceOptions,
  normalizeStudioKey,
  probeEpisodeCensorship,
  resolveRuVoiceStreamVariants,
} from '../utils/ruVoiceResolver';
import {
  detectStreamKind,
  extractYouTubeId,
  normalizeEmbedUrl,
} from '../utils/streamUrl';
import {
  decodeSubtitleBuffer,
  detectSubtitleFormat,
  findActiveCues,
  parseSubtitles,
} from '../utils/subtitles';
import { setNativeAnime4kMode } from '../utils/anime4kNative';
import {
  buildFilteredMasterPlaylist,
  ParsedHlsMaster,
  parseHlsMaster,
  writeLocalFilteredMaster,
} from '../utils/hlsMasterFilter';
import {
  AnimeThemeSong,
  checkYandexMusicTrack,
  fetchAnimeThemeSongs,
  fetchTrackCoverArt,
  openSpotifyTrack,
  openYandexMusicTrack,
  pickThemeSongForEpisode,
} from '../api/themeSongsClient';
import { fetchSkipTimes, SkipInterval } from '../utils/skipTimesClient';
import { alignSubtitlesToReference } from '../utils/subtitleAutoSync';
import { translateCuesEnToRu } from '../utils/subtitleTranslator';
import { findThumbnailCue, parseThumbnailVtt, ThumbnailCue } from '../utils/thumbnails';
import { AnimeOnStreamSniffer } from './AnimeOnSession';
import { EmbedSurface } from './EmbedSurface';
import { VideoSurface } from './VideoSurface';
import { EmbeddedAudioTrack, VideoSurfaceHandle } from './VideoSurface.types';

interface PlayerModalProps {
  visible: boolean;
  anime: AnimeItem | null;
  episode: number;
  totalEpisodes: number;
  initialSource: EpisodeSource | null;
  savedProgress?: WatchProgress;
  streamHeaders?: Record<string, string>;
  openSubtitlesApiKey?: string;
  aiTranslateApiKey?: string;
  animeonAccessToken?: string;
  animeonLoggedIn?: boolean;
  serverUrl?: string;
  upscaleMode?: UpscaleMode;
  skipFillers?: boolean;
  onChangeUpscaleMode?: (mode: UpscaleMode) => void;
  onClose: () => void;
  onChangeEpisode: (nextEpisode: number) => void;
  onAdvanceToNextSeason?: (
    nextSeasonMalId: string,
    nextSeasonNumber: number,
    franchiseInfo: FranchiseSeasonInfo,
    fallbackNode?: FranchiseNode,
    targetEpisode?: number
  ) => void;
  savedTracks?: SavedTrack[];
  onToggleSavedTrack?: (track: SavedTrack) => void;
  onSaveProgress: (progress: WatchProgress) => void;
  onSaveCustomSource: (source: EpisodeSource) => void;
}

function getEpisodePageUrl(anime: AnimeItem, episode: number): string {
  const anyAnime = anime as any;
  if (typeof anyAnime.pageUrl === 'string' && anyAnime.pageUrl) return anyAnime.pageUrl;
  return `https://anikoto.cz/ep-${episode}`;
}

export const PlayerModal: React.FC<PlayerModalProps> = ({
  visible,
  anime,
  episode,
  totalEpisodes,
  initialSource,
  savedProgress,
  streamHeaders,
  openSubtitlesApiKey = '',
  aiTranslateApiKey = '',
  animeonAccessToken = '',
  animeonLoggedIn = false,
  serverUrl = '',
  upscaleMode = 'eco',
  skipFillers = false,
  onChangeUpscaleMode,
  onClose,
  onChangeEpisode,
  onAdvanceToNextSeason,
  savedTracks = [],
  onToggleSavedTrack,
  onSaveProgress,
  onSaveCustomSource,
}) => {
  useKeepAwake();

  const videoRef = useRef<VideoSurfaceHandle | null>(null);
  const lastSavedSecRef = useRef<number>(0);
  const autoEndedKeyRef = useRef<string>('');

  const [activeSource, setActiveSource] = useState<EpisodeSource | null>(initialSource);
  const [selectedAudio, setSelectedAudio] = useState<string>('JP');
  const [selectedQuality, setSelectedQuality] = useState<string>('1080p');
  // 'auto' or numeric max locked height (1080, 720, 480, 360, 240, 144). Always clamped to REAL stream height!
  const [qualityTarget, setQualityTarget] = useState<'auto' | number>(1080);
  const [hlsStreamHeights, setHlsStreamHeights] = useState<number[]>([]);
  const [activeStreamHeight, setActiveStreamHeight] = useState<number | null>(null);
  const [qualityMenuOpen, setQualityMenuOpen] = useState<boolean>(false);
  const [upscaleMenuOpen, setUpscaleMenuOpen] = useState<boolean>(false);
  const [upscaleFallbackReason, setUpscaleFallbackReason] = useState<string | null>(null);
  const [playing, setPlaying] = useState<boolean>(true);
  const [buffering, setBuffering] = useState<boolean>(false);
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(0);
  const [durationSec, setDurationSec] = useState<number>(0);
  const [resumePositionSec, setResumePositionSec] = useState<number>(0);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [playerResetKey, setPlayerResetKey] = useState<number>(0);
  const [controlsVisible, setControlsVisible] = useState<boolean>(true);
  const [showRemainingTime, setShowRemainingTime] = useState<boolean>(false);
  const [screenLocked, setScreenLocked] = useState<boolean>(false);
  const [unlockHintVisible, setUnlockHintVisible] = useState<boolean>(false);
  const unlockHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashUnlockHint = useCallback(() => {
    setUnlockHintVisible(true);
    if (unlockHintTimerRef.current) clearTimeout(unlockHintTimerRef.current);
    unlockHintTimerRef.current = setTimeout(() => {
      unlockHintTimerRef.current = null;
      setUnlockHintVisible(false);
    }, 1800);
  }, []);

  const toggleUnlockHint = useCallback(() => {
    if (unlockHintTimerRef.current) {
      clearTimeout(unlockHintTimerRef.current);
      unlockHintTimerRef.current = null;
    }
    setUnlockHintVisible((prev) => {
      if (prev) return false;
      unlockHintTimerRef.current = setTimeout(() => {
        unlockHintTimerRef.current = null;
        setUnlockHintVisible(false);
      }, 1800);
      return true;
    });
  }, []);

  useEffect(() => {
    if (!visible) {
      setScreenLocked(false);
      setUnlockHintVisible(false);
      if (unlockHintTimerRef.current) {
        clearTimeout(unlockHintTimerRef.current);
        unlockHintTimerRef.current = null;
      }
    }
  }, [visible]);
  const [isSpeed2x, setIsSpeed2x] = useState<boolean>(false);
  const skipToggleAfterLongPressRef = useRef<boolean>(false);
  const [seekStreakBadge, setSeekStreakBadge] = useState<{
    side: 'left' | 'right';
    totalSec: number;
    targetTimeSec: number;
  } | null>(null);
  const seekStreakRef = useRef<{
    side: 'left' | 'right' | null;
    baseTimeSec: number;
    totalDeltaSec: number;
    targetTimeSec: number;
  }>({ side: null, baseTimeSec: 0, totalDeltaSec: 0, targetTimeSec: 0 });
  const seekCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekOverlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'center' | 'right' }>({
    time: 0,
    side: 'center',
  });
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [playerWidth, setPlayerWidth] = useState<number>(360);
  const [seekBarWidth, setSeekBarWidth] = useState<number>(1);
  const [isLandscape, setIsLandscape] = useState<boolean>(false);

  // Embedded HLS audio tracks
  const [embeddedAudioTracks, setEmbeddedAudioTracks] = useState<EmbeddedAudioTrack[]>([]);
  const [selectedEmbeddedAudioId, setSelectedEmbeddedAudioId] = useState<string | null>(null);

  // Russian voiceover & dubbing state (direct HLS without touching subtitles)
  const [ruVoiceOptions, setRuVoiceOptions] = useState<RuVoiceOption[]>([]);
  const ruVoiceOptionsRef = useRef<RuVoiceOption[]>([]);
  ruVoiceOptionsRef.current = ruVoiceOptions;
  const [ruVoiceLoading, setRuVoiceLoading] = useState<boolean>(false);
  const ruVoiceLoadingRef = useRef<boolean>(false);
  ruVoiceLoadingRef.current = ruVoiceLoading;
  const [selectedRuVoiceId, setSelectedRuVoiceId] = useState<string | null>(null);
  const [resolvingRuStreamId, setResolvingRuStreamId] = useState<string | null>(null);
  const ruAutoAppliedEpRef = useRef<string>('');
  const anikotoFailedRef = useRef<boolean>(false);
  const anikotoFailMsgRef = useRef<string | null>(null);

  const selectedAudioRef = useRef<string>(selectedAudio);
  selectedAudioRef.current = selectedAudio;
  const preferredAudioRef = useRef<string | null>(null);
  const ruAutoResolvingRef = useRef<boolean>(false);
  const subsEnabledPrefRef = useRef<boolean | null>(null);
  const activeEpTagRef = useRef<string>('');
  const handleSelectRuVoiceRef = useRef<
    ((option: RuVoiceOption, preservePos?: boolean, persistChoice?: boolean) => Promise<void>) | null
  >(null);
  const handleSwitchAudioRef = useRef<((nextAudio: string) => Promise<void>) | null>(null);
  const userExplicitAudioEpRef = useRef<string>('');
  const triedFallbacksRef = useRef<Map<string, Set<'ao' | 'ru_direct' | 'kodik'>>>(new Map());
  const activeRuStageRef = useRef<'ru_direct' | 'kodik'>('ru_direct');
  const lastAoFallbackOptRef = useRef<RuVoiceOption | null>(null);
  const qualityTargetRef = useRef<'auto' | number>(qualityTarget);
  qualityTargetRef.current = qualityTarget;

  // Fallback-priority AnimeOn 2.0 state (native Android ONLY, ONLY for studios lacking 1080p in AniLibria & CVH)
  const [aoSnifferReq, setAoSnifferReq] = useState<{
    pageUrl: string;
    trackName: string;
    fallbackOption: RuVoiceOption;
    active: boolean;
    expanded: boolean;
    requestKey: number;
  } | null>(null);
  const aoSnifferReqRef = useRef(aoSnifferReq);
  aoSnifferReqRef.current = aoSnifferReq;
  const aoMountedMalIdRef = useRef<string>('');
  const [aoResolved, setAoResolved] = useState<AnimeOnResolved | null>(null);
  const aoResolvedEpTagRef = useRef<string>('');
  const lastAoUrlByMalRef = useRef<Map<string, { episode: number; hlsUrl: string }>>(new Map());
  const aoDupRetryEpRef = useRef<string>('');
  const [aoMasterParsed, setAoMasterParsed] = useState<ParsedHlsMaster | null>(null);
  const [aoFilteredUri, setAoFilteredUri] = useState<string | null>(null);
  const aoFilteredKeyRef = useRef<string>('');
  const [aoTrackName, setAoTrackName] = useState<string | null>(null);
  const [aoStatusText, setAoStatusText] = useState<string>('');
  const [episodeMeta, setEpisodeMeta] = useState<AnimeEpisodeMeta | null>(null);
  const [skipIntervals, setSkipIntervals] = useState<SkipInterval[]>([]);
  const [themeSongs, setThemeSongs] = useState<AnimeThemeSong[]>([]);
  const [nowPlayingExpanded, setNowPlayingExpanded] = useState<boolean>(false);
  const [nowPlayingPopupVisible, setNowPlayingPopupVisible] = useState<boolean>(false);
  const [nowPlayingCover, setNowPlayingCover] = useState<string>('');
  const seenThemeIdsRef = useRef<Set<string>>(new Set());
  const seenThemeLoadedRef = useRef<boolean>(false);
  const nowPlayingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ymStatus, setYmStatus] = useState<{
    trackId: string;
    loading: boolean;
    found: boolean;
    url: string | null;
  }>({ trackId: '', loading: false, found: false, url: null });
  const [skipAutoVisible, setSkipAutoVisible] = useState<boolean>(false);
  const [epDrawerRangeIdx, setEpDrawerRangeIdx] = useState<number>(0);
  const [censorshipProbe, setCensorshipProbe] = useState<CensorshipProbeResult | null>(null);
  const [censorshipBannerOpen, setCensorshipBannerOpen] = useState<boolean>(false);
  const censorshipShownKeyRef = useRef<string>('');
  const censorshipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dubPeekBookmark, setDubPeekBookmark] = useState<{
    option: RuVoiceOption;
    returnTimeSec: number;
    studioLabel: string;
    peekEndSec: number;
    autoReturn: boolean;
  } | null>(null);
  const skipAutoKeyRef = useRef<string>('');
  const skipAutoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aoResolving = Boolean(aoSnifferReq && aoSnifferReq.active && !aoSnifferReq.expanded);

  const playerErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPlayerErrorNow = useCallback(() => {
    if (playerErrorTimerRef.current) {
      clearTimeout(playerErrorTimerRef.current);
      playerErrorTimerRef.current = null;
    }
    setPlayerError((prev) => (prev ? null : prev));
  }, []);

  const showPlayerErrorDeferred = useCallback((msg: string, delayMs = 1100) => {
    if (playerErrorTimerRef.current) {
      clearTimeout(playerErrorTimerRef.current);
    }
    playerErrorTimerRef.current = setTimeout(() => {
      playerErrorTimerRef.current = null;
      setPlayerError(msg);
    }, delayMs);
  }, []);

  useEffect(() => {
    return () => {
      if (playerErrorTimerRef.current) {
        clearTimeout(playerErrorTimerRef.current);
      }
      if (skipAutoTimerRef.current) {
        clearTimeout(skipAutoTimerRef.current);
      }
    };
  }, []);

  // Subtitles state
  const [subtitlesEnabled, setSubtitlesEnabled] = useState<boolean>(true);
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrack[]>([]);
  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
  const [parsedCues, setParsedCues] = useState<SubtitleCue[]>([]);
  const [subtitleOffsetSec, setSubtitleOffsetSec] = useState<number>(0);
  const [subtitleFontSize, setSubtitleFontSize] = useState<number>(18);
  const [subLoadStatus, setSubLoadStatus] = useState<string>('');
  const [openSubResults, setOpenSubResults] = useState<OpenSubtitleSearchResult[]>([]);
  const [openSubSearching, setOpenSubSearching] = useState<boolean>(false);
  const [yummyPlayers, setYummyPlayers] = useState<YummySubPlayerOption[]>([]);
  const [yummySearching, setYummySearching] = useState<boolean>(false);
  const [translatingSubs, setTranslatingSubs] = useState<boolean>(false);

  // In-player drawers
  const [activeDrawer, setActiveDrawer] = useState<
    'none' | 'subtitles' | 'source' | 'episodes' | 'ru_voice'
  >('none');
  const [customSubUrl, setCustomSubUrl] = useState<string>('');
  const [customJpUrl, setCustomJpUrl] = useState<string>('');
  const [customEnUrl, setCustomEnUrl] = useState<string>('');
  const [customSourceSubUrl, setCustomSourceSubUrl] = useState<string>('');

  // Sniffer state
  const pendingRef = useRef<{
    hls?: string;
    vtts: string[];
    headers?: Record<string, string>;
  }>({ vtts: [] });
  const seenMaster = useRef<string | null>(null);
  const seenVtt = useRef<Set<string>>(new Set());
  const currentSourceRef = useRef<EpisodeSource | null>(initialSource);
  const [snifferOpen, setSnifferOpen] = useState<boolean>(false);
  const snifferOpenRef = useRef<boolean>(false);
  snifferOpenRef.current = snifferOpen;
  const [snifferExpanded, setSnifferExpanded] = useState<boolean>(false);
  const [snifferStatus, setSnifferStatus] = useState<string>('Поиск потока…');
  const [manualAnikotoUrl, setManualAnikotoUrl] = useState<string>('');
  const [snifferUri, setSnifferUri] = useState<string>('');
  const [snifferHeaders, setSnifferHeaders] = useState<Record<string, string> | undefined>(
    undefined
  );
  const autoSubAttemptedRef = useRef<string | null>(null);
  const savedProgressRef = useRef<WatchProgress | undefined>(savedProgress);
  savedProgressRef.current = savedProgress;
  const initializedEpKeyRef = useRef<string>('');

  // Timeline storyboard thumbnail preview state
  const [thumbnailCues, setThumbnailCues] = useState<ThumbnailCue[]>([]);
  const [referenceCues, setReferenceCues] = useState<SubtitleCue[]>([]);
  const [previewTimeSec, setPreviewTimeSec] = useState<number | null>(null);
  const [previewPixelX, setPreviewPixelX] = useState<number>(0);
  const [isDraggingSeek, setIsDraggingSeek] = useState<boolean>(false);
  const [spriteSizes, setSpriteSizes] = useState<Record<string, { w: number; h: number }>>({});
  const webDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      webDragCleanupRef.current?.();
      webDragCleanupRef.current = null;
    };
  }, []);

  const ensureAutoRussianSubtitles = useCallback(
    async (sourceForEp: EpisodeSource) => {
      if (!anime) return;
      if (sourceForEp.subtitles && sourceForEp.subtitles.length > 0) {
        return;
      }
      const attemptKey = `${anime.malId}:${episode}`;
      if (autoSubAttemptedRef.current === attemptKey) return;
      autoSubAttemptedRef.current = attemptKey;

      try {
        const refHeaders =
          Platform.OS === 'web' ? undefined : sourceForEp.headers || streamHeaders;
        const refPromise: Promise<SubtitleCue[]> = sourceForEp.referenceVttUrl
          ? fetch(
              sourceForEp.referenceVttUrl,
              refHeaders && Object.keys(refHeaders).length > 0
                ? { headers: refHeaders }
                : undefined
            )
              .then((r) => (r.ok ? r.text() : ''))
              .then((txt) => (txt ? parseSubtitles(txt) : []))
              .catch(() => [])
          : Promise.resolve([]);

        const q = anime.titleEn || anime.titleRomaji || anime.titleRu;
        const [waterfall, refCues] = await Promise.all([
          searchSubtitlesWaterfall({
            apiKey: openSubtitlesApiKey,
            malId: anime.malId,
            query: q,
            titleEn: anime.titleEn,
            titleRomaji: anime.titleRomaji,
            titleRu: anime.titleRu,
            episode,
            serverUrl,
            language: 'ru',
          }),
          refPromise,
        ]);
        const found = waterfall.results;
        if (refCues.length > 0) {
          setReferenceCues(refCues);
        }

        const runAutoTranslateFallback = async () => {
          if (refCues.length === 0) return;
          const trId = `auto-tr-en-ru-${episode}`;
          const applyTranslatedTrack = (cues: SubtitleCue[]) => {
            const trTrack: SubtitleTrack = {
              id: trId,
              lang: 'ru',
              label: 'Русские (автоперевод EN→RU)',
              format: 'vtt',
              alignedCues: cues,
            };
            const base = currentSourceRef.current || sourceForEp;
            const prevSubs = (base.subtitles || []).filter((s) => s.id !== trId);
            const updated: EpisodeSource = {
              ...base,
              subtitles: [...prevSubs, trTrack],
            };
            currentSourceRef.current = updated;
            setActiveSource(updated);
            setSubtitleTracks(updated.subtitles);
            setSelectedSubId(trId);
            if (subsEnabledPrefRef.current !== false) setSubtitlesEnabled(true);
            setSubtitleOffsetSec(0);
          };

          const fullCues = await translateCuesEnToRu(
            refCues,
            serverUrl,
            applyTranslatedTrack,
            {
              animeTitle: anime.titleRu,
              descriptionRu: anime.descriptionRu,
              aiApiKey: aiTranslateApiKey,
            }
          );
          if (fullCues.length > 0) {
            applyTranslatedTrack(fullCues);
          }
        };

        if (!found.length) {
          await runAutoTranslateFallback();
          return;
        }

        // Download top 3 candidates and pick the one with highest alignment confidence
        const topCandidates = found.slice(0, 3);
        const downloaded = await Promise.allSettled(
          topCandidates.map(async (cand) => {
            const dl = await downloadOpenSubtitleFile({
              apiKey: openSubtitlesApiKey,
              fileId: cand.fileId,
              fileName: cand.fileName,
              directDownloadUrl: cand.directDownloadUrl,
            });
            const rawCues = parseSubtitles(dl.rawContent);
            const syncRes =
              refCues.length >= 15
                ? alignSubtitlesToReference(rawCues, refCues)
                : {
                    cues: rawCues,
                    primaryOffsetSec: 0,
                    secondHalfOffsetSec: 0,
                    score: 0,
                    matchedCount: 0,
                    applied: false,
                  };
            return { cand, dl, syncRes };
          })
        );

        const fulfilled = downloaded
          .filter(
            (r): r is PromiseFulfilledResult<{
              cand: OpenSubtitleSearchResult;
              dl: { fileName: string; rawContent: string };
              syncRes: ReturnType<typeof alignSubtitlesToReference>;
            }> => r.status === 'fulfilled' && r.value.syncRes.cues.length > 0
          )
          .map((r) => r.value);

        if (!fulfilled.length) {
          await runAutoTranslateFallback();
          return;
        }

        fulfilled.sort((a, b) => {
          if (a.syncRes.applied !== b.syncRes.applied) {
            return a.syncRes.applied ? -1 : 1;
          }
          if (Math.abs(b.syncRes.score - a.syncRes.score) > 5) {
            return b.syncRes.score - a.syncRes.score;
          }
          return b.syncRes.matchedCount - a.syncRes.matchedCount;
        });

        const best = fulfilled[0];
        const off = best.syncRes.primaryOffsetSec;
        const offTag =
          best.syncRes.applied && Math.abs(off) >= 0.2
            ? ` ${off > 0 ? '+' : ''}${off.toFixed(1)}с`
            : '';
        const providerNames: Record<SubtitleProvider, string> = {
          opensubtitles: 'OpenSubtitles',
          subdl: 'SubDL',
          animetosho: 'Animetosho',
          fansubs: 'Fansubs.ru',
        };
        const provLabel =
          (best.cand.provider && providerNames[best.cand.provider]) ||
          (waterfall.provider && providerNames[waterfall.provider]) ||
          'автосинхрон';

        const autoTrack: SubtitleTrack = {
          id: `os-auto-${best.cand.fileId}`,
          lang: 'ru',
          label: `Русские (${provLabel}${offTag})`,
          format: best.cand.formatHint || detectSubtitleFormat(best.cand.fileName),
          rawContent: best.dl.rawContent,
          alignedCues: best.syncRes.applied ? best.syncRes.cues : undefined,
        };
        const updated: EpisodeSource = {
          ...sourceForEp,
          subtitles: [...(sourceForEp.subtitles || []), autoTrack],
        };
        currentSourceRef.current = updated;
        setActiveSource(updated);
        setSubtitleTracks(updated.subtitles);
        setSelectedSubId(autoTrack.id);
        if (subsEnabledPrefRef.current !== false) setSubtitlesEnabled(true);
        if (best.syncRes.applied) {
          setSubtitleOffsetSec(0);
        }
      } catch {
        // Ignore silent background subtitle lookup errors
      }
    },
    [anime, episode, openSubtitlesApiKey, aiTranslateApiKey, serverUrl, streamHeaders]
  );

  const tryAutoFallbackToRuAfterAnikotoFail = useCallback(
    (reason: string) => {
      anikotoFailedRef.current = true;
      anikotoFailMsgRef.current = reason;
      if (
        selectedAudioRef.current === 'RU' ||
        selectedAudioRef.current === 'AO' ||
        preferredAudioRef.current === 'RU' ||
        preferredAudioRef.current === 'AO' ||
        ruAutoResolvingRef.current
      ) {
        return;
      }
      const opts = ruVoiceOptionsRef.current;
      if (opts.length > 0) {
        const bestRu = opts.find((o) => o.isDub) || opts[0];
        ruAutoAppliedEpRef.current = activeEpTagRef.current;
        clearPlayerErrorNow();
        handleSelectRuVoiceRef.current?.(bestRu, false, false);
        return;
      }
      if (ruVoiceLoadingRef.current) {
        // Wait for fetchRuVoiceOptions to finish before deciding whether to show an error
        return;
      }
      setPlayerError(reason);
    },
    [clearPlayerErrorNow]
  );

  const startAnikotoAutoSniff = useCallback(async () => {
    if (!anime) return;
    seenMaster.current = null;
    seenVtt.current.clear();
    pendingRef.current = { vtts: [] };
    anikotoFailedRef.current = false;
    anikotoFailMsgRef.current = null;
    setSnifferHeaders(undefined);
    setActiveDrawer('none');
    setSnifferExpanded(false);
    setPlayerError(null);

    const anyAnime = anime as any;
    const explicitBase = anyAnime.pageUrl ? extractAnikotoBaseUrl(anyAnime.pageUrl) : null;

    if (Platform.OS === 'web') {
      const apiBase = (serverUrl || 'http://localhost:4000').trim().replace(/\/+$/, '');
      setSnifferUri('');
      setSnifferStatus(`Загружаем серию ${episode} (JP/EN + RU сабы)…`);
      setSnifferOpen(true);
      try {
        const qs = new URLSearchParams({
          malId: anime.malId,
          episode: String(episode),
          titleEn: anime.titleEn || '',
          titleRomaji: anime.titleRomaji || '',
          titleRu: anime.titleRu || '',
          year: anime.year ? String(anime.year) : '',
          baseUrl: explicitBase || '',
        });
        const res = await fetch(`${apiBase}/api/anikoto/resolve?${qs.toString()}`);
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson?.error || `HTTP ${res.status}`);
        }
        const resolved: EpisodeSource = await res.json();
        const epTag = `${anime.malId}:${episode}`;
        if (activeEpTagRef.current && activeEpTagRef.current !== epTag) return;
        const prevSame =
          currentSourceRef.current &&
          currentSourceRef.current.malId === anime.malId &&
          currentSourceRef.current.episode === episode
            ? currentSourceRef.current
            : null;
        const mergedResolved: EpisodeSource = {
          ...resolved,
          tracks: {
            ...(prevSame?.tracks?.AO ? { AO: prevSame.tracks.AO } : {}),
            ...(prevSame?.tracks?.RU ? { RU: prevSame.tracks.RU } : {}),
            ...(resolved.tracks || {}),
          },
        };
        currentSourceRef.current = mergedResolved;
        setActiveSource(mergedResolved);
        const subs = mergedResolved.subtitles || [];
        setSubtitleTracks(subs);
        setSelectedSubId(subs[0]?.id || null);
        if (subs.length > 0 && subsEnabledPrefRef.current !== false) setSubtitlesEnabled(true);

        const sp = savedProgressRef.current;
        const savedAnimeAudio = await getPreferredAudioForAnime(anime.malId);
        if (activeEpTagRef.current && activeEpTagRef.current !== epTag) return;
        const shouldKeepOther =
          userExplicitAudioEpRef.current === epTag ||
          ruAutoResolvingRef.current ||
          selectedAudioRef.current === 'RU' ||
          selectedAudioRef.current === 'AO' ||
          preferredAudioRef.current === 'RU' ||
          preferredAudioRef.current === 'AO' ||
          savedAnimeAudio === 'RU' ||
          savedAnimeAudio === 'AO';
        if (!shouldKeepOther) {
          const audioPref = savedAnimeAudio || sp?.preferredAudio || '';
          const avail = Object.keys(mergedResolved.tracks || {}).filter(
            (k) => Array.isArray(mergedResolved.tracks[k]) && mergedResolved.tracks[k].length > 0
          );
          const defaultPref = avail.includes('EN') ? 'EN' : avail[0] || 'JP';
          setSelectedAudio(audioPref && avail.includes(audioPref) ? audioPref : defaultPref);
        }
        setSnifferOpen(false);
        ensureAutoRussianSubtitles(mergedResolved);
      } catch (err: any) {
        setSnifferOpen(false);
        tryAutoFallbackToRuAfterAnikotoFail(
          `Не удалось получить поток с локального сервера (${apiBase}): ${err?.message || 'запустите node server/index.js'}`
        );
      }
      return;
    }

    // Native Android/iOS: try pure-HTTP Anikoto + MegaPlay direct resolver first
    setSnifferUri('');
    setSnifferStatus(`Загружаем серию ${episode} с Anikoto…`);
    setSnifferOpen(true);

    const direct = await resolveAnikotoEpisodeDirect(anime, episode, explicitBase);
    if (direct && Object.keys(direct.tracks || {}).length > 0) {
      const epTag = `${anime.malId}:${episode}`;
      if (activeEpTagRef.current && activeEpTagRef.current !== epTag) return;
      const prevSame =
        currentSourceRef.current &&
        currentSourceRef.current.malId === anime.malId &&
        currentSourceRef.current.episode === episode
          ? currentSourceRef.current
          : null;
      const mergedDirect: EpisodeSource = {
        ...direct,
        tracks: {
          ...(prevSame?.tracks?.AO ? { AO: prevSame.tracks.AO } : {}),
          ...(prevSame?.tracks?.RU ? { RU: prevSame.tracks.RU } : {}),
          ...(direct.tracks || {}),
        },
      };
      currentSourceRef.current = mergedDirect;
      setActiveSource(mergedDirect);
      const subs = mergedDirect.subtitles || [];
      setSubtitleTracks(subs);
      setSelectedSubId(subs[0]?.id || null);
      if (subs.length > 0 && subsEnabledPrefRef.current !== false) setSubtitlesEnabled(true);

      const sp = savedProgressRef.current;
      const savedAnimeAudio = await getPreferredAudioForAnime(anime.malId);
      if (activeEpTagRef.current && activeEpTagRef.current !== epTag) return;
      const shouldKeepOther =
        userExplicitAudioEpRef.current === epTag ||
        ruAutoResolvingRef.current ||
        selectedAudioRef.current === 'RU' ||
        selectedAudioRef.current === 'AO' ||
        preferredAudioRef.current === 'RU' ||
        preferredAudioRef.current === 'AO' ||
        savedAnimeAudio === 'RU' ||
        savedAnimeAudio === 'AO';
      if (!shouldKeepOther) {
        const audioPref = savedAnimeAudio || sp?.preferredAudio || '';
        const avail = Object.keys(mergedDirect.tracks || {}).filter(
          (k) => Array.isArray(mergedDirect.tracks[k]) && mergedDirect.tracks[k].length > 0
        );
        const defaultPref = avail.includes('EN') ? 'EN' : avail[0] || 'JP';
        setSelectedAudio(audioPref && avail.includes(audioPref) ? audioPref : defaultPref);
      }
      setSnifferOpen(false);
      ensureAutoRussianSubtitles(mergedDirect);
      return;
    }

    // Fallback to background WebView sniffer with iframe unwrapping
    const cachedBase = explicitBase || (await getSavedAnikotoBaseUrl(anime.malId));
    if (cachedBase) {
      setSnifferStatus(`Резервный поиск серии ${episode}…`);
      setSnifferUri(buildAnikotoEpisodeUrl(cachedBase, episode));
    } else {
      setSnifferStatus(`Ищем «${anime.titleEn || anime.titleRomaji || anime.titleRu}»…`);
      setSnifferUri(buildAnikotoSearchPageUrl(anime));
    }
  }, [anime, episode, serverUrl, ensureAutoRussianSubtitles, tryAutoFallbackToRuAfterAnikotoFail]);

  // Native Android: if fallback Anikoto WebView hangs (e.g. ISP-blocked in RF without VPN), fall back to RU automatically
  useEffect(() => {
    if (!visible || Platform.OS === 'web' || !snifferOpen || !snifferUri) return;
    const timer = setTimeout(() => {
      if (!snifferOpenRef.current) return;
      const curTracks = currentSourceRef.current?.tracks || {};
      if (curTracks.EN?.length || curTracks.JP?.length) return;
      setSnifferOpen(false);
      setSnifferUri('');
      tryAutoFallbackToRuAfterAnikotoFail('Anikoto недоступен без VPN');
    }, 8000);
    return () => clearTimeout(timer);
  }, [visible, snifferOpen, snifferUri, tryAutoFallbackToRuAfterAnikotoFail]);

  useEffect(() => {
    if (!visible) {
      initializedEpKeyRef.current = '';
      aoMountedMalIdRef.current = '';
      setAoSnifferReq(null);
      return;
    }
    const epKey = `${anime?.malId || ''}:${episode}`;
    if (initializedEpKeyRef.current === epKey) {
      return;
    }
    initializedEpKeyRef.current = epKey;

    const isEphemeralAnikoto =
      initialSource?.sourceLabel === 'Web-плеер' ||
      initialSource?.sourceLabel === 'Anikoto Direct';
    const effectiveInitial = isEphemeralAnikoto ? null : initialSource;
    const epTagNow = anime ? `${anime.malId}:${episode}` : '';
    activeEpTagRef.current = epTagNow;
    currentSourceRef.current = effectiveInitial;

    setActiveSource(effectiveInitial);
    setPlayerError(null);
    setActiveDrawer('none');
    setIsSpeed2x(false);
    setSeekStreakBadge(null);
    seekStreakRef.current = { side: null, baseTimeSec: 0, totalDeltaSec: 0, targetTimeSec: 0 };
    setSelectedRuVoiceId(null);
    setRuVoiceOptions([]);
    ruAutoAppliedEpRef.current = '';
    userExplicitAudioEpRef.current = '';
    ruAutoResolvingRef.current = false;
    anikotoFailedRef.current = false;
    anikotoFailMsgRef.current = null;
    triedFallbacksRef.current.clear();
    activeRuStageRef.current = 'ru_direct';
    lastAoFallbackOptRef.current = null;
    const nextMalId = anime?.malId || '';
    if (aoMountedMalIdRef.current !== nextMalId) {
      aoMountedMalIdRef.current = nextMalId;
      setAoSnifferReq(null);
    } else {
      // Keep warm AnimeOn WebView mounted across episodes for instant in-place switching
      setAoSnifferReq((prev) => (prev ? { ...prev, active: false, expanded: false } : null));
    }
    setAoResolved(null);
    aoResolvedEpTagRef.current = '';
    setAoMasterParsed(null);
    setAoFilteredUri(null);
    aoFilteredKeyRef.current = '';
    setAoTrackName(null);
    setAoStatusText('');
    setSkipIntervals([]);
    setEpDrawerRangeIdx(Math.max(0, Math.floor((Math.max(1, episode) - 1) / 100)));
    skipAutoKeyRef.current = '';
    setSkipAutoVisible(false);
    if (skipAutoTimerRef.current) {
      clearTimeout(skipAutoTimerRef.current);
      skipAutoTimerRef.current = null;
    }

    const sp = savedProgressRef.current;
    const rawSpAudio = sp?.preferredAudio === 'AO' ? 'RU' : sp?.preferredAudio || '';
    const startPos = sp && sp.episode === episode ? sp.positionSec : 0;
    const startOffset = sp ? sp.subtitleOffsetSec || 0 : 0;

    lastSavedSecRef.current = startPos;
    setPreviewTimeSec(null);
    setIsDraggingSeek(false);
    setResumePositionSec(startPos);
    setCurrentTimeSec(startPos);
    setDurationSec(0);
    setCensorshipProbe(null);
    setCensorshipBannerOpen(false);
    setDubPeekBookmark(null);
    censorshipShownKeyRef.current = '';
    if (censorshipTimerRef.current) {
      clearTimeout(censorshipTimerRef.current);
      censorshipTimerRef.current = null;
    }
    setSubtitleOffsetSec(startOffset);
    setPlaying(true);

    if (rawSpAudio === 'RU') {
      preferredAudioRef.current = 'RU';
      ruAutoResolvingRef.current = true;
      setSelectedAudio('RU');
    } else if (rawSpAudio) {
      preferredAudioRef.current = rawSpAudio;
      setSelectedAudio(rawSpAudio);
    } else {
      preferredAudioRef.current = null;
      setSelectedAudio('EN');
    }

    if (anime) {
      Promise.all([
        getPreferredAudioForAnime(anime.malId),
        getPreferredSubtitlesEnabledForAnime(anime.malId),
      ]).then(([savedAudio, savedSubsEnabled]) => {
        if (activeEpTagRef.current !== epTagNow) return;
        if (savedSubsEnabled !== null) {
          subsEnabledPrefRef.current = savedSubsEnabled;
          setSubtitlesEnabled(savedSubsEnabled);
        } else {
          subsEnabledPrefRef.current = null;
          setSubtitlesEnabled(true);
        }

        const normAudio = savedAudio === 'AO' ? 'RU' : savedAudio;
        preferredAudioRef.current = normAudio;
        const effectiveAudio = normAudio || rawSpAudio || 'EN';
        if (userExplicitAudioEpRef.current !== epTagNow) {
          if (normAudio === 'RU' && selectedAudioRef.current !== 'AO') {
            ruAutoResolvingRef.current = true;
            setSelectedAudio('RU');
          } else if (normAudio && normAudio !== 'RU' && selectedAudioRef.current !== 'AO') {
            ruAutoResolvingRef.current = false;
            setSelectedAudio(normAudio);
          }
        }
        getSubtitleOffsetForAudio(anime.malId, effectiveAudio).then((savedAudioOffset) => {
          if (activeEpTagRef.current !== epTagNow) return;
          if (savedAudioOffset !== null) {
            setSubtitleOffsetSec(savedAudioOffset);
          }
        });
      });
    }

    const subs = effectiveInitial?.subtitles || [];
    setSubtitleTracks(subs);
    setSelectedSubId(subs[0]?.id || null);
    setOpenSubResults([]);
    setYummyPlayers([]);

    const jpTrack = effectiveInitial?.tracks?.JP?.[0]?.url || '';
    const enTrack = effectiveInitial?.tracks?.EN?.[0]?.url || '';
    setCustomJpUrl(effectiveInitial?.isDemo ? '' : jpTrack);
    setCustomEnUrl(effectiveInitial?.isDemo ? '' : enTrack);
    setCustomSourceSubUrl(effectiveInitial?.isDemo ? '' : subs[0]?.url || '');

    if (!effectiveInitial && anime) {
      startAnikotoAutoSniff();
    }
  }, [visible, anime?.malId, episode, startAnikotoAutoSniff]);

  // Handle late-arriving NON-ephemeral initialSource (custom link / local server / manifest)
  // without wiping ruVoiceOptions or resetting AnimeOn 2.0 state!
  useEffect(() => {
    if (!visible || !anime || !initialSource) return;
    const isEphemeral =
      initialSource.sourceLabel === 'Web-плеер' ||
      initialSource.sourceLabel === 'Anikoto Direct';
    if (isEphemeral) return;
    const prev = currentSourceRef.current;
    const prevSameEp =
      prev && prev.malId === anime.malId && prev.episode === episode ? prev : null;
    const merged: EpisodeSource = {
      ...initialSource,
      tracks: {
        ...(prevSameEp?.tracks?.AO ? { AO: prevSameEp.tracks.AO } : {}),
        ...(prevSameEp?.tracks?.RU ? { RU: prevSameEp.tracks.RU } : {}),
        ...(initialSource.tracks || {}),
      },
    };
    currentSourceRef.current = merged;
    setActiveSource(merged);
    const subs = merged.subtitles || [];
    if (subs.length > 0) {
      setSubtitleTracks(subs);
      setSelectedSubId((prevId) => prevId || subs[0]?.id || null);
    }
    seenMaster.current = null;
    seenVtt.current.clear();
    pendingRef.current = { vtts: [] };
    setSnifferOpen(false);
    setSnifferUri('');
  }, [visible, anime?.malId, episode, initialSource]);

  useEffect(() => {
    if (visible && Platform.OS !== 'web') {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE)
        .then(() => setIsLandscape(true))
        .catch(() => {});
    } else if (!visible && isLandscape && Platform.OS !== 'web') {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      setIsLandscape(false);
    }
  }, [visible, isLandscape]);

  useEffect(() => {
    currentSourceRef.current = activeSource;
  }, [activeSource]);

  useEffect(() => {
    const isEphemeral =
      initialSource?.sourceLabel === 'Web-плеер' ||
      initialSource?.sourceLabel === 'Anikoto Direct';
    if (initialSource && !isEphemeral) {
      seenMaster.current = null;
      seenVtt.current.clear();
      pendingRef.current = { vtts: [] };
      setSnifferOpen(false);
      setSnifferUri('');
    }
  }, [anime?.malId, episode, initialSource]);

  const availableAudioKeys = useMemo(() => {
    if (!activeSource?.tracks) return [];
    return Object.keys(activeSource.tracks).filter(
      (k) => Array.isArray(activeSource.tracks[k]) && activeSource.tracks[k].length > 0
    );
  }, [activeSource]);

  useEffect(() => {
    if (
      (selectedAudio === 'RU' &&
        (ruVoiceLoading || resolvingRuStreamId !== null || ruAutoResolvingRef.current)) ||
      (selectedAudio === 'AO' && (aoResolving || Boolean(aoSnifferReq?.active)))
    ) {
      return;
    }
    if (availableAudioKeys.length > 0 && !availableAudioKeys.includes(selectedAudio)) {
      const next = availableAudioKeys.includes('EN') ? 'EN' : availableAudioKeys[0];
      setSelectedAudio(next);
    }
  }, [
    availableAudioKeys,
    selectedAudio,
    ruVoiceLoading,
    resolvingRuStreamId,
    aoResolving,
    aoSnifferReq,
  ]);

  const parseVariantHeight = (v: VideoStreamVariant): number => {
    if (typeof v.height === 'number' && v.height > 0) return v.height;
    const m = String(v.quality || '').match(/(\d{3,4})/);
    return m ? Number(m[1]) : 0;
  };

  const currentTrackVariants = useMemo(() => {
    const raw = activeSource?.tracks?.[selectedAudio] || [];
    return [...raw].sort((a, b) => parseVariantHeight(b) - parseVariantHeight(a));
  }, [activeSource, selectedAudio]);

  const currentVariant = useMemo(() => {
    if (currentTrackVariants.length === 0) return null;
    if (currentTrackVariants.length === 1) return currentTrackVariants[0];
    if (qualityTarget === 'auto') {
      return currentTrackVariants[0];
    }
    const exact = currentTrackVariants.find((v) => parseVariantHeight(v) === qualityTarget);
    if (exact) return exact;
    const leq = currentTrackVariants.find((v) => {
      const h = parseVariantHeight(v);
      return h > 0 && h <= qualityTarget;
    });
    return leq || currentTrackVariants[currentTrackVariants.length - 1];
  }, [currentTrackVariants, qualityTarget]);

  const realQualityHeights = useMemo(() => {
    if (selectedAudio === 'AO' && aoMasterParsed && aoMasterParsed.heights.length > 0) {
      return aoMasterParsed.heights;
    }
    if (currentTrackVariants.length > 1) {
      const set = new Set<number>();
      for (const v of currentTrackVariants) {
        const h = parseVariantHeight(v);
        if (h > 0) set.add(h);
      }
      return Array.from(set).sort((a, b) => b - a);
    }
    return hlsStreamHeights;
  }, [selectedAudio, aoMasterParsed, currentTrackVariants, hlsStreamHeights]);

  const effectiveLockedHeight = useMemo(() => {
    if (qualityTarget === 'auto') return null;
    if (realQualityHeights.length === 0) return activeStreamHeight;
    if (realQualityHeights.includes(qualityTarget)) return qualityTarget;
    const leq = realQualityHeights.find((h) => h <= qualityTarget);
    return leq ?? realQualityHeights[realQualityHeights.length - 1];
  }, [qualityTarget, realQualityHeights, activeStreamHeight]);

  const currentStreamUri = currentVariant?.url || '';
  const currentStreamKind = useMemo(() => {
    if (!currentStreamUri) return 'mp4';
    return currentVariant?.type || detectStreamKind(currentStreamUri);
  }, [currentVariant, currentStreamUri]);

  const currentYouTubeId = useMemo(() => {
    return currentStreamKind === 'youtube' ? extractYouTubeId(currentStreamUri) : null;
  }, [currentStreamKind, currentStreamUri]);

  const isEmbedMode = currentStreamKind === 'youtube' || currentStreamKind === 'embed';

  useEffect(() => {
    if (currentTrackVariants.length <= 1) {
      setHlsStreamHeights([]);
      setActiveStreamHeight(null);
    } else {
      const h = currentVariant ? parseVariantHeight(currentVariant) : 0;
      setActiveStreamHeight(h > 0 ? h : null);
    }
  }, [currentStreamUri, currentTrackVariants.length]);

  const effectiveVideoUri = useMemo(() => {
    if (!currentStreamUri) return '';
    if (
      Platform.OS !== 'web' &&
      selectedAudio === 'AO' &&
      typeof qualityTarget === 'number' &&
      aoFilteredUri
    ) {
      return aoFilteredUri;
    }
    // On web, keep full master.m3u8 so hls.js sees ALL real levels (144..1080p) and hard-locks in place!
    // On native proxy streams with a single master URL, filter master playlist to exact locked height.
    if (
      Platform.OS !== 'web' &&
      currentTrackVariants.length === 1 &&
      typeof qualityTarget === 'number' &&
      currentStreamUri.includes('/api/proxy?') &&
      !/[?&]quality=/.test(currentStreamUri)
    ) {
      return `${currentStreamUri}&quality=${qualityTarget}p`;
    }
    return currentStreamUri;
  }, [selectedAudio, aoFilteredUri, currentStreamUri, currentTrackVariants.length, qualityTarget]);

  // PC keyboard arrow seeking (Left/Right) + Space play/pause
  useEffect(() => {
    if (Platform.OS !== 'web' || !visible || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = String((e.target as HTMLElement | null)?.tagName || '').toUpperCase();
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable
      ) {
        return;
      }
      if (!currentStreamUri || isEmbedMode) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        triggerCumulativeSeek('left');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        triggerCumulativeSeek('right');
      } else if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const effectiveStreamHeaders = useMemo<Record<string, string> | undefined>(() => {
    if (selectedAudio === 'AO') return undefined;
    // NEVER leak Anikoto/MegaPlay Referer/Origin headers onto RU streams (CVH vkuser.net / AniLibria / Kodik)
    if (selectedAudio === 'RU') {
      return currentVariant?.headers && Object.keys(currentVariant.headers).length > 0
        ? currentVariant.headers
        : undefined;
    }
    const merged: Record<string, string> = {
      ...(activeSource?.isDemo ? {} : streamHeaders || {}),
      ...(activeSource?.headers || {}),
      ...(currentVariant?.headers || {}),
    };
    return Object.keys(merged).length > 0 ? merged : undefined;
  }, [selectedAudio, activeSource?.isDemo, activeSource?.headers, currentVariant?.headers, streamHeaders]);

  // Load & parse storyboard thumbnails.vtt for seek preview
  useEffect(() => {
    let cancelled = false;
    const thumbUrl = activeSource?.thumbnailsVttUrl;
    if (!thumbUrl) {
      setThumbnailCues([]);
      return;
    }
    const headers =
      Platform.OS === 'web'
        ? undefined
        : activeSource?.headers || effectiveStreamHeaders;
    fetch(thumbUrl, headers && Object.keys(headers).length > 0 ? { headers } : undefined)
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        if (cancelled || !text) return;
        setThumbnailCues(parseThumbnailVtt(text, thumbUrl));
      })
      .catch(() => {
        if (!cancelled) setThumbnailCues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSource?.thumbnailsVttUrl, activeSource?.headers, effectiveStreamHeaders]);

  // Load & parse reference stream VTT for automatic speech-timing subtitle alignment
  useEffect(() => {
    let cancelled = false;
    const refUrl =
      activeSource?.referenceVttUrlByAudio?.[selectedAudio] ||
      activeSource?.referenceVttUrl ||
      activeSource?.referenceVttUrlByAudio?.['JP'] ||
      activeSource?.referenceVttUrlByAudio?.['EN'];
    if (!refUrl) {
      setReferenceCues([]);
      return;
    }
    const headers =
      Platform.OS === 'web'
        ? undefined
        : activeSource?.headers || effectiveStreamHeaders;
    fetch(refUrl, headers && Object.keys(headers).length > 0 ? { headers } : undefined)
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        if (cancelled || !text) return;
        setReferenceCues(parseSubtitles(text));
      })
      .catch(() => {
        if (!cancelled) setReferenceCues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeSource?.referenceVttUrlByAudio,
    activeSource?.referenceVttUrl,
    selectedAudio,
    activeSource?.headers,
    effectiveStreamHeaders,
  ]);

  const displayedSubtitleTracks = useMemo<SubtitleTrack[]>(() => {
    if (referenceCues.length === 0) return subtitleTracks;
    if (subtitleTracks.some((t) => t.id === 'en-orig-ref')) return subtitleTracks;
    return [
      ...subtitleTracks,
      {
        id: 'en-orig-ref',
        lang: 'en',
        label: '🇬🇧 English (Оригинал)',
        format: 'vtt',
        isStreamNative: true,
        alignedCues: referenceCues,
      },
    ];
  }, [subtitleTracks, referenceCues]);

  // Load & parse active subtitle track
  useEffect(() => {
    let cancelled = false;
    async function loadTrack() {
      if (!selectedSubId) {
        setParsedCues([]);
        setSubLoadStatus('');
        return;
      }
      const track = displayedSubtitleTracks.find((t) => t.id === selectedSubId);
      if (!track) {
        setParsedCues([]);
        return;
      }

      if (track.alignedCues && track.alignedCues.length > 0) {
        setParsedCues(track.alignedCues);
        setSubLoadStatus(
          `Автосинхрон активен • Фраз: ${track.alignedCues.length} (${track.format.toUpperCase()})`
        );
        return;
      }

      try {
        setSubLoadStatus('Загрузка субтитров...');
        let rawText = track.rawContent || '';
        if (!rawText && track.url) {
          const subHeaders: Record<string, string> = {
            ...(activeSource?.isDemo ? {} : streamHeaders || {}),
            ...(activeSource?.headers || {}),
            ...(currentVariant?.headers || {}),
            ...(track.headers || {}),
          };
          const res = await fetch(
            track.url,
            Object.keys(subHeaders).length > 0 ? { headers: subHeaders } : undefined
          );
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          try {
            const buf = await res.arrayBuffer();
            rawText = decodeSubtitleBuffer(buf);
          } catch {
            rawText = await res.text();
          }
        }
        if (cancelled) return;
        const rawCues = parseSubtitles(rawText);

        if (!track.isStreamNative && referenceCues.length >= 15 && rawCues.length >= 15) {
          const syncRes = alignSubtitlesToReference(rawCues, referenceCues);
          if (syncRes.applied) {
            setParsedCues(syncRes.cues);
            const off = syncRes.primaryOffsetSec;
            const splitInfo =
              Math.abs(syncRes.secondHalfOffsetSec - off) >= 0.45
                ? ` / ${syncRes.secondHalfOffsetSec > 0 ? '+' : ''}${syncRes.secondHalfOffsetSec.toFixed(1)}с`
                : '';
            setSubLoadStatus(
              `Автосинхрон (${selectedAudio}): ${off > 0 ? '+' : ''}${off.toFixed(1)}с${splitInfo} • Фраз: ${syncRes.cues.length}`
            );
            return;
          }
        }

        setParsedCues(rawCues);
        setSubLoadStatus(
          rawCues.length > 0
            ? `Загружено фраз: ${rawCues.length} (${track.format.toUpperCase()})`
            : 'Файл субтитров пуст или не распознан'
        );
      } catch (err: any) {
        if (cancelled) return;
        setParsedCues([]);
        setSubLoadStatus(`Не удалось загрузить сабы: ${err?.message || 'ошибка сети'}`);
      }
    }
    loadTrack();
    return () => {
      cancelled = true;
    };
  }, [
    selectedSubId,
    displayedSubtitleTracks,
    referenceCues,
    activeSource?.isDemo,
    activeSource?.headers,
    currentVariant?.headers,
    streamHeaders,
  ]);

  const handleAutoTranslateEnToRu = useCallback(async () => {
    if (!anime || translatingSubs) return;
    try {
      setTranslatingSubs(true);
      let sourceCues: SubtitleCue[] = referenceCues;

      // 1) If no stream-native EN cues, try any loaded English track in subtitleTracks
      if (sourceCues.length === 0) {
        const enTrack = subtitleTracks.find(
          (t) =>
            t.lang?.toLowerCase() === 'en' ||
            /english|англ/i.test(t.label || '')
        );
        if (enTrack) {
          if (enTrack.alignedCues && enTrack.alignedCues.length > 0) {
            sourceCues = enTrack.alignedCues;
          } else if (enTrack.rawContent) {
            sourceCues = parseSubtitles(enTrack.rawContent);
          } else if (enTrack.url) {
            setSubLoadStatus('Загружаем английские субтитры для перевода...');
            const res = await fetch(enTrack.url, enTrack.headers ? { headers: enTrack.headers } : undefined);
            if (res.ok) {
              let raw = '';
              try {
                raw = decodeSubtitleBuffer(await res.arrayBuffer());
              } catch {
                raw = await res.text();
              }
              sourceCues = parseSubtitles(raw);
            }
          }
        }
      }

      // 2) Fallback: automatically fetch English subtitles from the waterfall sources
      if (sourceCues.length === 0) {
        setSubLoadStatus('Ищем английские субтитры для автоперевода...');
        const q = anime.titleEn || anime.titleRomaji || anime.titleRu;
        const found = await searchSubtitlesWaterfall({
          apiKey: openSubtitlesApiKey,
          malId: anime.malId,
          query: q,
          titleEn: anime.titleEn,
          titleRomaji: anime.titleRomaji,
          titleRu: anime.titleRu,
          episode,
          serverUrl,
          language: 'en',
        });
        if (found.results.length > 0) {
          const topEn = found.results[0];
          setSubLoadStatus(`Скачиваем EN сабы (${topEn.release}) для перевода...`);
          const dl = await downloadOpenSubtitleFile({
            apiKey: openSubtitlesApiKey,
            fileId: topEn.fileId,
            fileName: topEn.fileName,
            directDownloadUrl: topEn.directDownloadUrl,
          });
          sourceCues = parseSubtitles(dl.rawContent);
        }
      }

      if (sourceCues.length === 0) {
        setSubLoadStatus('Не удалось найти EN субтитры для автоперевода этой серии.');
        return;
      }

      setSubLoadStatus(`Переводим ${sourceCues.length} фраз EN→RU...`);
      const trId = `auto-tr-en-ru-${episode}`;
      const applyTr = (cues: SubtitleCue[]) => {
        const trTrack: SubtitleTrack = {
          id: trId,
          lang: 'ru',
          label: 'Русские (автоперевод EN→RU)',
          format: 'vtt',
          alignedCues: cues,
        };
        setSubtitleTracks((prev) => [
          trTrack,
          ...prev.filter((p) => p.id !== trId),
        ]);
        setSelectedSubId(trId);
        subsEnabledPrefRef.current = true;
        setSubtitlesEnabled(true);
        savePreferredSubtitlesEnabledForAnime(anime.malId, true).catch(() => {});
        setSubtitleOffsetSec(0);
      };

      const full = await translateCuesEnToRu(sourceCues, serverUrl, applyTr, {
        animeTitle: anime.titleRu,
        descriptionRu: anime.descriptionRu,
        aiApiKey: aiTranslateApiKey,
      });
      if (full.length > 0) {
        applyTr(full);
        setSubLoadStatus(`Переведено фраз EN→RU: ${full.length}`);
      } else {
        setSubLoadStatus('Не удалось перевести EN субтитры.');
      }
    } catch (err: any) {
      setSubLoadStatus(err?.message || 'Не удалось перевести EN субтитры');
    } finally {
      setTranslatingSubs(false);
    }
  }, [
    anime,
    episode,
    translatingSubs,
    referenceCues,
    subtitleTracks,
    openSubtitlesApiKey,
    serverUrl,
    aiTranslateApiKey,
  ]);

  const activeSubtitleText = useMemo(() => {
    if (!subtitlesEnabled || parsedCues.length === 0) return '';
    return findActiveCues(parsedCues, currentTimeSec, subtitleOffsetSec);
  }, [subtitlesEnabled, parsedCues, currentTimeSec, subtitleOffsetSec]);

  const activeSkipInterval = useMemo(() => {
    if (!currentStreamUri || isEmbedMode || skipIntervals.length === 0) return null;
    return (
      skipIntervals.find(
        (it) =>
          !(durationSec > 300 && it.startTime >= durationSec - 8) &&
          currentTimeSec >= it.startTime &&
          currentTimeSec < it.endTime - 1.5
      ) || null
    );
  }, [currentStreamUri, isEmbedMode, skipIntervals, currentTimeSec, durationSec]);

  // Lazy-fetch OP/ED theme song names & direct Spotify links (delayed 2.8s so playback starts first!)
  useEffect(() => {
    if (!visible || !anime?.malId) {
      setThemeSongs([]);
      setNowPlayingExpanded(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchAnimeThemeSongs(anime.malId, serverUrl)
        .then((items) => {
          if (!cancelled) setThemeSongs(items);
        })
        .catch(() => {});
    }, 2800);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [visible, anime?.malId, serverUrl]);

  const activeThemeSong = useMemo(() => {
    if (!activeSkipInterval || (activeSkipInterval.type !== 'op' && activeSkipInterval.type !== 'ed')) {
      return null;
    }
    return pickThemeSongForEpisode(themeSongs, activeSkipInterval.type, episode);
  }, [activeSkipInterval, themeSongs, episode]);

  useEffect(() => {
    if (seenThemeLoadedRef.current) return;
    seenThemeLoadedRef.current = true;
    loadSeenThemeIds()
      .then((ids) => {
        for (const id of ids) seenThemeIdsRef.current.add(id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!activeThemeSong) {
      setNowPlayingExpanded(false);
      setNowPlayingPopupVisible(false);
      if (nowPlayingTimerRef.current) {
        clearTimeout(nowPlayingTimerRef.current);
        nowPlayingTimerRef.current = null;
      }
      return;
    }
    // Auto-show the floating card ONLY ONCE per unique song ID (so OP2 still pops up once!)
    const alreadySeen = seenThemeIdsRef.current.has(activeThemeSong.id);
    if (!alreadySeen) {
      seenThemeIdsRef.current.add(activeThemeSong.id);
      markThemeIdSeen(activeThemeSong.id).catch(() => {});
      setNowPlayingPopupVisible(true);
      if (nowPlayingTimerRef.current) clearTimeout(nowPlayingTimerRef.current);
      nowPlayingTimerRef.current = setTimeout(() => {
        nowPlayingTimerRef.current = null;
        setNowPlayingPopupVisible(false);
        setNowPlayingExpanded(false);
      }, 9000);
    } else {
      setNowPlayingPopupVisible(false);
    }
    let cancelled = false;
    setNowPlayingCover('');
    fetchTrackCoverArt(activeThemeSong.title, activeThemeSong.artist)
      .then((url) => {
        if (!cancelled && url) setNowPlayingCover(url);
      })
      .catch(() => {});
    setYmStatus({ trackId: activeThemeSong.id, loading: true, found: false, url: null });
    checkYandexMusicTrack(activeThemeSong.title, activeThemeSong.artist, serverUrl)
      .then((res) => {
        if (!cancelled) {
          setYmStatus({
            trackId: activeThemeSong.id,
            loading: false,
            found: res.found,
            url: res.url,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setYmStatus({ trackId: activeThemeSong.id, loading: false, found: false, url: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeThemeSong?.id, serverUrl]);

  useEffect(() => {
    if (!activeSkipInterval || !anime) {
      if (skipAutoTimerRef.current) {
        clearTimeout(skipAutoTimerRef.current);
        skipAutoTimerRef.current = null;
      }
      setSkipAutoVisible(false);
      return;
    }
    const key = `${anime.malId}:${episode}:${activeSkipInterval.type}:${Math.round(activeSkipInterval.startTime)}`;
    if (skipAutoKeyRef.current !== key) {
      skipAutoKeyRef.current = key;
      setSkipAutoVisible(true);
      if (skipAutoTimerRef.current) {
        clearTimeout(skipAutoTimerRef.current);
      }
      skipAutoTimerRef.current = setTimeout(() => {
        skipAutoTimerRef.current = null;
        setSkipAutoVisible(false);
      }, 10000);
    }
  }, [activeSkipInterval, anime?.malId, episode]);

  const fillerSet = useMemo(() => {
    return new Set<number>(episodeMeta?.fillerEpisodes || []);
  }, [episodeMeta]);

  const [seasonInfo, setSeasonInfo] = useState<FranchiseSeasonInfo | null>(null);
  const [seasonList, setSeasonList] = useState<FranchiseNode[]>([]);

  useEffect(() => {
    if (!visible || !anime?.malId) {
      setSeasonInfo(null);
      setSeasonList([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchAnimeFranchise(anime.malId, serverUrl)
        .then((nodes) => {
          if (cancelled) return;
          setSeasonList(getMainSeasonNodes(nodes, anime.malId));
          setSeasonInfo(getFranchiseSeasonInfo(nodes, anime.malId, anime.titleRu));
        })
        .catch(() => {
          if (!cancelled) {
            setSeasonInfo(null);
            setSeasonList([]);
          }
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [visible, anime?.malId, anime?.titleRu, serverUrl]);

  const groupedSeasons = useMemo(
    () => groupMainSeasonNodes(seasonList, anime?.malId),
    [seasonList, anime?.malId]
  );

  const currentSeasonGroup = useMemo(() => {
    if (!anime) return null;
    return groupedSeasons.find((g) => g.parts.some((p) => p.malId === anime.malId)) || null;
  }, [groupedSeasons, anime?.malId]);

  const partEpOffset = useMemo(() => {
    if (!anime || !currentSeasonGroup) return 0;
    return getPartEpisodeOffset(currentSeasonGroup, anime.malId);
  }, [anime?.malId, currentSeasonGroup]);

  const unifiedDrawerEpisodes = useMemo(() => {
    if (!anime || !currentSeasonGroup || currentSeasonGroup.parts.length < 2) return null;
    const out: Array<{
      globalEp: number;
      localEp: number;
      part: FranchiseNode;
      isCurrentPart: boolean;
    }> = [];
    let offset = 0;
    for (const part of currentSeasonGroup.parts) {
      const isCur = part.malId === anime.malId;
      if (isCur) {
        const count = Math.max(1, totalEpisodes);
        for (let epNum = 1; epNum <= count; epNum++) {
          out.push({
            globalEp: offset + epNum,
            localEp: epNum,
            part,
            isCurrentPart: true,
          });
        }
        offset += Math.max(count, Number(part.episodesTotal || 0));
      } else {
        const partCount = Math.max(0, Number(part.episodesTotal || 0));
        if (part.status !== 'anons' && partCount > 0) {
          for (let epNum = 1; epNum <= partCount; epNum++) {
            out.push({
              globalEp: offset + epNum,
              localEp: epNum,
              part,
              isCurrentPart: false,
            });
          }
        }
        offset += Math.max(partCount, 1);
      }
    }
    return out.length > 0 ? out : null;
  }, [anime, currentSeasonGroup, totalEpisodes]);

  const unifiedTotalEpisodes =
    unifiedDrawerEpisodes && unifiedDrawerEpisodes.length > 0
      ? unifiedDrawerEpisodes.length
      : totalEpisodes;
  const displayEpNumber = partEpOffset + episode;

  const currentEpMeta = useMemo(() => {
    return episodeMeta?.episodes?.find((e) => e.episode === episode) || null;
  }, [episodeMeta, episode]);

  const nextPlayableEp = useMemo(() => {
    return getNextNonFillerEpisode(episode, totalEpisodes, fillerSet, Boolean(skipFillers));
  }, [episode, totalEpisodes, fillerSet, skipFillers]);

  const canAdvanceToNextSeason =
    nextPlayableEp === null &&
    Boolean(seasonInfo?.nextNode && onAdvanceToNextSeason);

  const persistCurrentProgress = useCallback(
    (posSec: number, durSec: number, audioKey: string, offsetSec: number) => {
      if (!anime) return;
      const cleanPos = Math.max(0, Math.floor(posSec));
      const cleanDur = Math.max(0, Math.floor(durSec));
      const franchiseFields = seasonInfo
        ? {
            franchiseKey: seasonInfo.franchiseKey,
            franchiseTitle: seasonInfo.franchiseTitle,
            seasonNumber: seasonInfo.currentSeasonNumber,
          }
        : {};
      // If less than 2 minutes remain (and episode is longer than 3 min):
      // - if there is a next episode in this season, advance to it at 00:00
      // - else if there is a next main TV season, advance directly to Season N+1 Episode 1 at 00:00
      const isNearEnd = cleanDur > 180 && cleanDur - cleanPos <= 120;
      if (isNearEnd && nextPlayableEp !== null) {
        onSaveProgress({
          malId: anime.malId,
          animeTitle: anime.titleRu,
          posterUrl: anime.posterUrl,
          episode: nextPlayableEp,
          positionSec: 0,
          durationSec: 0,
          preferredAudio: audioKey,
          subtitleOffsetSec: Number(offsetSec.toFixed(1)),
          updatedAt: Date.now(),
          ...franchiseFields,
        });
        return;
      }
      if (isNearEnd && nextPlayableEp === null && seasonInfo?.nextNode) {
        onSaveProgress({
          malId: seasonInfo.nextNode.malId,
          animeTitle: seasonInfo.nextNode.titleRu || anime.titleRu,
          posterUrl: seasonInfo.nextNode.posterUrl || anime.posterUrl,
          episode: 1,
          positionSec: 0,
          durationSec: 0,
          preferredAudio: audioKey,
          subtitleOffsetSec: Number(offsetSec.toFixed(1)),
          updatedAt: Date.now(),
          franchiseKey: seasonInfo.franchiseKey,
          franchiseTitle: seasonInfo.franchiseTitle,
          seasonNumber: seasonInfo.nextSeasonNumber || seasonInfo.currentSeasonNumber + 1,
        });
        return;
      }
      onSaveProgress({
        malId: anime.malId,
        animeTitle: anime.titleRu,
        posterUrl: anime.posterUrl,
        episode,
        positionSec: cleanPos,
        durationSec: cleanDur,
        preferredAudio: audioKey,
        subtitleOffsetSec: Number(offsetSec.toFixed(1)),
        updatedAt: Date.now(),
        ...franchiseFields,
      });
    },
    [anime, episode, nextPlayableEp, onSaveProgress, seasonInfo]
  );

  const handleProgress = useCallback(
    (posSec: number, durSec: number) => {
      // Ignore trailing timeUpdate ticks from the previous episode's unmounting VideoSurface
      if (!currentSourceRef.current || currentSourceRef.current.episode !== episode) {
        return;
      }
      setCurrentTimeSec(posSec);
      if (durSec > 0) {
        setDurationSec(durSec);
        setPlayerError((prev) => (prev ? null : prev));
      }
      if (Math.abs(posSec - lastSavedSecRef.current) >= 5) {
        lastSavedSecRef.current = posSec;
        if (!ruAutoResolvingRef.current) {
          persistCurrentProgress(posSec, durSec, selectedAudioRef.current, subtitleOffsetSec);
        }
      }
    },
    [persistCurrentProgress, selectedAudio, subtitleOffsetSec]
  );

  const handleSelectRuVoice = useCallback(
    async (option: RuVoiceOption, preservePos = true, persistChoice = true) => {
      if (!anime) return;
      const nowPos = isEmbedMode
        ? currentTimeSec
        : videoRef.current?.getCurrentTime() ?? currentTimeSec;
      if (preservePos && nowPos > 0.5) {
        setResumePositionSec(nowPos);
      }

      if (persistChoice) {
        userExplicitAudioEpRef.current = `${anime.malId}:${episode}`;
        preferredAudioRef.current = 'RU';
        triedFallbacksRef.current.delete(`${anime.malId}:${episode}:${option.id}`);
        activeRuStageRef.current = 'ru_direct';
        savePreferredAudioForAnime(anime.malId, 'RU').catch(() => {});
        savePreferredRuStudioForAnime(anime.malId, option.studio).catch(() => {});
      }

      // Fallback-priority AnimeOn 2.0 (native Android ONLY, ONLY for studios lacking 1080p in AniLibria & CVH)
      const isCvhOption =
        typeof option.embedUrl === 'string' && option.embedUrl.startsWith('cvh:');
      const useAnimeOn1080 =
        !isCvhOption &&
        Platform.OS !== 'web' &&
        animeonLoggedIn &&
        Boolean(option.aoTrackName && option.aoPageUrl);

      if (useAnimeOn1080) {
        const isExpired =
          Boolean(aoResolved?.exp) && aoResolved!.exp * 1000 - Date.now() < 60000;
        lastAoFallbackOptRef.current = option;
        setSelectedRuVoiceId(option.id);
        setAoTrackName(option.aoTrackName || null);
        setSelectedAudio('AO');
        setActiveDrawer('none');
        clearPlayerErrorNow();
        setPlaying(true);

        const curEpTag = `${anime.malId}:${episode}`;
        if (aoResolved && !isExpired && aoResolvedEpTagRef.current === curEpTag) {
          const rawBase = currentSourceRef.current;
          const base =
            rawBase && rawBase.malId === anime.malId && rawBase.episode === episode
              ? rawBase
              : null;
          if (base?.tracks?.AO?.[0]?.url !== aoResolved.hlsUrl) {
            const mergedCached: EpisodeSource = base
              ? {
                  ...base,
                  tracks: {
                    ...base.tracks,
                    AO: [{ quality: 'Авто', url: aoResolved.hlsUrl, type: 'hls' }],
                  },
                }
              : {
                  malId: anime.malId,
                  episode,
                  title: `${anime.titleRu} — Серия ${episode}`,
                  tracks: {
                    AO: [{ quality: 'Авто', url: aoResolved.hlsUrl, type: 'hls' }],
                  },
                  subtitles: [],
                  sourceLabel: 'AnimeOn 2.0',
                };
            currentSourceRef.current = mergedCached;
            setActiveSource(mergedCached);
          }
          ruAutoResolvingRef.current = false;
          setAoSnifferReq((prev) => (prev ? { ...prev, active: false, expanded: false } : null));
          if (persistChoice) {
            persistCurrentProgress(nowPos, durationSec, 'RU', subtitleOffsetSec);
          }
          return;
        }

        setAoStatusText('Подключаем AnimeOn 2.0 (1080p)…');
        const curReq = aoSnifferReqRef.current;
        const reuseKey =
          curReq && curReq.pageUrl === option.aoPageUrl ? curReq.requestKey : Date.now();
        setAoSnifferReq({
          pageUrl: option.aoPageUrl!,
          trackName: option.aoTrackName!,
          fallbackOption: option,
          active: true,
          expanded: false,
          requestKey: reuseKey,
        });
        if (persistChoice) {
          persistCurrentProgress(nowPos, durationSec, 'RU', subtitleOffsetSec);
        }
        return;
      }

      // Direct AniLibria 1080p / CVH 1080p / Kodik 720p (zero WebView!)
      const reqEpTag = `${anime.malId}:${episode}`;
      setAoSnifferReq((prev) => (prev ? { ...prev, active: false, expanded: false } : null));
      setSelectedRuVoiceId(option.id);
      setSelectedAudio('RU');
      setResolvingRuStreamId(option.id);
      clearPlayerErrorNow();
      try {
        const variants = await resolveRuVoiceStreamVariants(option, {
          serverUrl,
          malId: anime.malId,
          episode,
          animeonToken: animeonAccessToken,
        });
        if (activeEpTagRef.current && activeEpTagRef.current !== reqEpTag) return;
        if (!variants.length) {
          setPlayerError(`Не удалось получить видеопоток для озвучки «${option.studio}».`);
          return;
        }
        // For CVH streams, only upgrade to AnimeOn 2.0 on Android when CVH resolves below 1080p.
        if (
          isCvhOption &&
          Platform.OS !== 'web' &&
          animeonLoggedIn &&
          option.aoTrackName &&
          option.aoPageUrl
        ) {
          const maxResolvedH = variants.reduce(
            (m, v) => Math.max(m, Number(v.height || 0)),
            0
          );
          if (maxResolvedH > 0 && maxResolvedH < 1080) {
            const fbWithVariants: RuVoiceOption = {
              ...option,
              embedUrl: '',
              directVariants: variants,
            };
            lastAoFallbackOptRef.current = fbWithVariants;
            setSelectedRuVoiceId(option.id);
            setAoTrackName(option.aoTrackName);
            setSelectedAudio('AO');
            setActiveDrawer('none');
            clearPlayerErrorNow();
            setPlaying(true);
            setAoStatusText('CVH только 720p — пробуем AnimeOn 2.0 (1080p)…');
            const curReqCvh = aoSnifferReqRef.current;
            const reuseKeyCvh =
              curReqCvh && curReqCvh.pageUrl === option.aoPageUrl
                ? curReqCvh.requestKey
                : Date.now();
            setAoSnifferReq({
              pageUrl: option.aoPageUrl,
              trackName: option.aoTrackName,
              fallbackOption: fbWithVariants,
              active: true,
              expanded: false,
              requestKey: reuseKeyCvh,
            });
            if (persistChoice) {
              persistCurrentProgress(nowPos, durationSec, 'RU', subtitleOffsetSec);
            }
            return;
          }
        }
        const rawBase = currentSourceRef.current;
        const base =
          rawBase && rawBase.malId === anime.malId && rawBase.episode === episode
            ? rawBase
            : null;
        const nextSource: EpisodeSource = {
          malId: anime.malId,
          episode,
          title: base?.title || `${anime.titleRu} — Серия ${episode}`,
          tracks: {
            ...(base?.tracks || {}),
            RU: variants,
          },
          // Keep AniFlow's own subtitle architecture untouched!
          subtitles: base?.subtitles || [],
          thumbnailsVttUrl: base?.thumbnailsVttUrl,
          referenceVttUrl: base?.referenceVttUrl,
          referenceVttUrlByAudio: base?.referenceVttUrlByAudio,
          headers: base?.headers,
          sourceLabel: base?.sourceLabel || 'Anikoto Direct',
        };
        currentSourceRef.current = nextSource;
        setActiveSource(nextSource);
        setSelectedRuVoiceId(option.id);
        setSelectedAudio('RU');
        setActiveDrawer('none');
        setPlaying(true);
        if (persistChoice) {
          persistCurrentProgress(nowPos, durationSec, 'RU', subtitleOffsetSec);
        }
      } finally {
        if (!activeEpTagRef.current || activeEpTagRef.current === reqEpTag) {
          setResolvingRuStreamId(null);
          ruAutoResolvingRef.current = false;
        }
      }
    },
    [
      anime,
      episode,
      serverUrl,
      animeonAccessToken,
      animeonLoggedIn,
      aoResolved,
      isEmbedMode,
      currentTimeSec,
      durationSec,
      subtitleOffsetSec,
      persistCurrentProgress,
    ]
  );
  handleSelectRuVoiceRef.current = handleSelectRuVoice;

  const resolveRuOptionDirectFallback = useCallback(
    async (option: RuVoiceOption) => {
      if (!anime) return;
      const plainOpt: RuVoiceOption = { ...option, aoTrackName: undefined, aoPageUrl: undefined };
      await handleSelectRuVoiceRef.current?.(plainOpt, true, false);
    },
    [anime]
  );

  // Rebuild local filtered AnimeOn 2.0 master playlist when qualityTarget changes
  useEffect(() => {
    if (Platform.OS === 'web' || !aoMasterParsed || aoMasterParsed.variants.length <= 1) {
      return;
    }
    if (qualityTarget === 'auto') {
      if (aoFilteredUri) {
        const nowPos = videoRef.current?.getCurrentTime() ?? currentTimeSec;
        if (selectedAudio === 'AO' && nowPos > 0.5) {
          setResumePositionSec(nowPos);
        }
        aoFilteredKeyRef.current = `${aoMasterParsed.baseUrl}:auto`;
        setAoFilteredUri(null);
      }
      return;
    }
    const desiredKey = `${aoMasterParsed.baseUrl}:${qualityTarget}`;
    if (aoFilteredKeyRef.current === desiredKey && aoFilteredUri) {
      return;
    }
    let cancelled = false;
    const built = buildFilteredMasterPlaylist(aoMasterParsed, qualityTarget);
    if (!built) return;
    const cacheId = `${anime?.malId || 'x'}_${episode}_${built.chosenHeight}`;
    writeLocalFilteredMaster(cacheId, built.playlist).then((localUri) => {
      if (cancelled || !localUri) return;
      const nowPos = videoRef.current?.getCurrentTime() ?? currentTimeSec;
      if (selectedAudio === 'AO' && nowPos > 0.5) {
        setResumePositionSec(nowPos);
      }
      aoFilteredKeyRef.current = desiredKey;
      setAoFilteredUri(localUri);
      setActiveStreamHeight(built.chosenHeight);
    });
    return () => {
      cancelled = true;
    };
  }, [aoMasterParsed, qualityTarget, selectedAudio, anime?.malId, episode]);

  const triggerPlaybackFallback = useCallback(
    (failedMode: 'AO' | 'RU'): boolean => {
      if (!anime) return false;
      const activeOpt =
        ruVoiceOptions.find((o) => o.id === selectedRuVoiceId) ||
        lastAoFallbackOptRef.current;
      if (!activeOpt) return false;

      const fbKey = `${anime.malId}:${episode}:${activeOpt.id}`;
      let tried = triedFallbacksRef.current.get(fbKey);
      if (!tried) {
        tried = new Set<'ao' | 'ru_direct' | 'kodik'>();
        triedFallbacksRef.current.set(fbKey, tried);
      }

      if (failedMode === 'AO') {
        tried.add('ao');
        setAoResolved(null);
        aoResolvedEpTagRef.current = '';
        setAoMasterParsed(null);
        setAoFilteredUri(null);
        aoFilteredKeyRef.current = '';

        if (
          (activeOpt.embedUrl || (activeOpt.directVariants && activeOpt.directVariants.length > 0)) &&
          !tried.has('ru_direct')
        ) {
          tried.add('ru_direct');
          activeRuStageRef.current = 'ru_direct';
          setAoStatusText('AnimeOn 2.0 недоступен — переключаем на резерв…');
          const directOpt: RuVoiceOption = {
            ...activeOpt,
            aoTrackName: undefined,
            aoPageUrl: undefined,
          };
          handleSelectRuVoiceRef.current?.(directOpt, true, false);
          return true;
        }
        if (activeOpt.fallbackEmbedUrl && !tried.has('kodik')) {
          tried.add('kodik');
          activeRuStageRef.current = 'kodik';
          setAoStatusText('AnimeOn 2.0 недоступен — переключаем на Kodik…');
          const kodikOpt: RuVoiceOption = {
            ...activeOpt,
            embedUrl: activeOpt.fallbackEmbedUrl,
            fallbackEmbedUrl: undefined,
            directVariants: undefined,
            aoTrackName: undefined,
            aoPageUrl: undefined,
          };
          handleSelectRuVoiceRef.current?.(kodikOpt, true, false);
          return true;
        }
        return false;
      }

      // failedMode === 'RU'
      tried.add(activeRuStageRef.current);

      if (
        Platform.OS !== 'web' &&
        animeonLoggedIn &&
        activeOpt.aoTrackName &&
        activeOpt.aoPageUrl &&
        !tried.has('ao')
      ) {
        tried.add('ao');
        setAoResolved(null);
        aoResolvedEpTagRef.current = '';
        setAoMasterParsed(null);
        setAoFilteredUri(null);
        aoFilteredKeyRef.current = '';
        lastAoFallbackOptRef.current = activeOpt;
        setAoTrackName(activeOpt.aoTrackName);
        setSelectedAudio('AO');
        setPlaying(true);
        setAoStatusText('Основной поток не открылся — пробуем AnimeOn 2.0 (1080p)…');
        const curReqFb = aoSnifferReqRef.current;
        const reuseKeyFb =
          curReqFb && curReqFb.pageUrl === activeOpt.aoPageUrl
            ? curReqFb.requestKey
            : Date.now();
        setAoSnifferReq({
          pageUrl: activeOpt.aoPageUrl,
          trackName: activeOpt.aoTrackName,
          fallbackOption: activeOpt,
          active: true,
          expanded: false,
          requestKey: reuseKeyFb,
        });
        return true;
      }

      if (
        activeOpt.fallbackEmbedUrl &&
        activeOpt.fallbackEmbedUrl !== activeOpt.embedUrl &&
        !tried.has('kodik')
      ) {
        tried.add('kodik');
        activeRuStageRef.current = 'kodik';
        const kodikOpt: RuVoiceOption = {
          ...activeOpt,
          embedUrl: activeOpt.fallbackEmbedUrl,
          fallbackEmbedUrl: undefined,
          directVariants: undefined,
          aoTrackName: undefined,
          aoPageUrl: undefined,
        };
        handleSelectRuVoiceRef.current?.(kodikOpt, true, false);
        return true;
      }

      return false;
    },
    [anime, episode, ruVoiceOptions, selectedRuVoiceId, animeonLoggedIn]
  );

  const handleAoResolved = useCallback(
    async (resolved: AnimeOnResolved) => {
      if (!anime) return;
      const reqEpTag = `${anime.malId}:${episode}`;
      if (activeEpTagRef.current && activeEpTagRef.current !== reqEpTag) return;

      const prevForMal = lastAoUrlByMalRef.current.get(anime.malId);
      if (prevForMal && prevForMal.episode !== episode && prevForMal.hlsUrl === resolved.hlsUrl) {
        if (aoDupRetryEpRef.current !== reqEpTag) {
          aoDupRetryEpRef.current = reqEpTag;
          setAoStatusText(`Повторный запрос серии ${episode}…`);
          setAoSnifferReq((prev) => (prev ? { ...prev, active: true, requestKey: Date.now() } : null));
          return;
        }
      }

      // Commit tracks.AO & activeSource IMMEDIATELY before any await and BEFORE clearing aoSnifferReq!
      // This prevents availableAudioKeys effect from kicking selectedAudio back to EN/JP or flashing empty state.
      const prevSrc = currentSourceRef.current;
      const prevSame =
        prevSrc && prevSrc.malId === anime.malId && prevSrc.episode === episode
          ? prevSrc
          : null;
      const merged: EpisodeSource = prevSame
        ? {
            ...prevSame,
            tracks: {
              ...prevSame.tracks,
              AO: [{ quality: 'Авто', url: resolved.hlsUrl, type: 'hls' }],
            },
          }
        : {
            malId: anime.malId,
            episode,
            title: `${anime.titleRu} — Серия ${episode}`,
            tracks: {
              AO: [{ quality: 'Авто', url: resolved.hlsUrl, type: 'hls' }],
            },
            subtitles: [],
            sourceLabel: 'AnimeOn 2.0',
          };
      currentSourceRef.current = merged;
      setActiveSource(merged);
      aoResolvedEpTagRef.current = reqEpTag;
      lastAoUrlByMalRef.current.set(anime.malId, { episode, hlsUrl: resolved.hlsUrl });
      setAoResolved(resolved);
      setAoStatusText('1080p поток готов');
      clearPlayerErrorNow();
      ruAutoResolvingRef.current = false;
      if (resolved.durationSec > 0 && durationSec <= 0) {
        setDurationSec(resolved.durationSec);
      }
      if (selectedAudioRef.current === 'AO') {
        setPlaying(true);
      }
      // Keep the warm AnimeOn WebView alive (idle & silenced) for instant next-episode switching
      setAoSnifferReq((prev) => (prev ? { ...prev, active: false, expanded: false } : null));

      // Optional background 1080p master-playlist filter (5s timeout, never blocks playback startup)
      let parsedMaster: ParsedHlsMaster | null = null;
      if (Platform.OS !== 'web' && resolved.hlsUrl) {
        const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const tId = ac ? setTimeout(() => ac.abort(), 5000) : null;
        try {
          const mRes = await fetch(resolved.hlsUrl, ac ? { signal: ac.signal } : undefined);
          if (mRes.ok) {
            const mText = await mRes.text();
            if (activeEpTagRef.current && activeEpTagRef.current !== reqEpTag) return;
            const parsed = parseHlsMaster(mText, resolved.hlsUrl);
            if (parsed.variants.length > 0) {
              parsedMaster = parsed;
              setAoMasterParsed(parsed);
              if (parsed.heights.length > 0) {
                setHlsStreamHeights(parsed.heights);
              }
              const targetQ = qualityTargetRef.current;
              if (typeof targetQ === 'number' && parsed.variants.length > 1) {
                const built = buildFilteredMasterPlaylist(parsed, targetQ);
                if (built) {
                  const cacheId = `${anime.malId}_${episode}_${built.chosenHeight}`;
                  const localUri = await writeLocalFilteredMaster(cacheId, built.playlist);
                  if (activeEpTagRef.current && activeEpTagRef.current !== reqEpTag) return;
                  if (localUri) {
                    aoFilteredKeyRef.current = `${parsed.baseUrl}:${targetQ}`;
                    setAoFilteredUri(localUri);
                    setActiveStreamHeight(built.chosenHeight);
                  }
                }
              } else {
                aoFilteredKeyRef.current = `${parsed.baseUrl}:auto`;
                setAoFilteredUri(null);
              }
            }
          }
        } catch {
          // Graceful fallback to original resolved.hlsUrl
        } finally {
          if (tId) clearTimeout(tId);
        }
      }
      if (activeEpTagRef.current && activeEpTagRef.current !== reqEpTag) return;
      if (!parsedMaster) {
        setAoMasterParsed(null);
        setAoFilteredUri(null);
        aoFilteredKeyRef.current = '';
      }
    },
    [anime, episode, durationSec, clearPlayerErrorNow]
  );

  const handleAoError = useCallback(
    (_reason: string) => {
      const fbOpt = aoSnifferReq?.fallbackOption;
      if (fbOpt) {
        lastAoFallbackOptRef.current = fbOpt;
      }
      setAoSnifferReq(null);
      if (selectedAudioRef.current === 'AO') {
        if (triggerPlaybackFallback('AO')) {
          return;
        }
        ruAutoResolvingRef.current = false;
        const curTracks = currentSourceRef.current?.tracks || {};
        if (curTracks.EN?.length) {
          setSelectedAudio('EN');
        } else if (curTracks.JP?.length) {
          setSelectedAudio('JP');
        } else {
          showPlayerErrorDeferred('AnimeOn 2.0: поток не найден', 300);
        }
      } else {
        ruAutoResolvingRef.current = false;
      }
    },
    [aoSnifferReq, triggerPlaybackFallback, showPlayerErrorDeferred]
  );

  // Background fetch of Russian voiceover & dubbing options (EN -> JP stays default for new anime!)
  // NOTE: Do NOT put `snifferOpen` in deps — changing snifferOpen would cancel/restart RU loading and break persistence!
  useEffect(() => {
    if (!visible || !anime) return;
    let cancelled = false;
    const epTag = `${anime.malId}:${episode}`;
    setRuVoiceLoading(true);
    fetchRuVoiceOptions({
      malId: anime.malId,
      episode,
      titleRu: anime.titleRu,
      titleEn: anime.titleEn,
      titleRomaji: anime.titleRomaji,
      year: anime.year,
      serverUrl,
    })
      .then(async (opts) => {
        if (cancelled) return;
        setRuVoiceOptions(opts);
        const [prefAudio, prefStudio, prefJpSrc] = await Promise.all([
          getPreferredAudioForAnime(anime.malId),
          getPreferredRuStudioForAnime(anime.malId),
          getPreferredJpSourceForAnime(anime.malId),
        ]);
        if (cancelled) return;
        const normPref = prefAudio === 'AO' ? 'RU' : prefAudio;
        preferredAudioRef.current = normPref;

        const ruOnlyOpts = opts.filter((o) => !o.isOriginalJp);
        const jpCvhOpt = opts.find((o) => o.isOriginalJp && o.jpSourceKind === 'cvh');
        const jpAoOpt = opts.find((o) => o.isOriginalJp && o.jpSourceKind === 'animeon');

        if (opts.length === 0) {
          ruAutoResolvingRef.current = false;
          const curTracks = currentSourceRef.current?.tracks || {};
          if (normPref === 'RU') {
            if (curTracks.EN?.length) setSelectedAudio('EN');
            else if (curTracks.JP?.length) setSelectedAudio('JP');
          }
          if (
            anikotoFailedRef.current &&
            !curTracks.EN?.length &&
            !curTracks.JP?.length &&
            !curTracks.RU?.length &&
            !curTracks.AO?.length
          ) {
            setPlayerError(anikotoFailMsgRef.current || 'Потоки не найдены');
          }
          return;
        }

        if (ruAutoAppliedEpRef.current !== epTag && userExplicitAudioEpRef.current !== epTag) {
          const curTracks = currentSourceRef.current?.tracks || {};
          const noAnikotoTracks = !curTracks.EN?.length && !curTracks.JP?.length;

          // Respect explicit per-title Japanese source preference (CVH 1080p / AnimeOn 1080p)
          if (normPref === 'JP') {
            if (prefJpSrc === 'cvh' && jpCvhOpt) {
              ruAutoAppliedEpRef.current = epTag;
              ruAutoResolvingRef.current = true;
              clearPlayerErrorNow();
              await handleSelectRuVoiceRef.current?.(jpCvhOpt, false, false);
              return;
            }
            if (
              prefJpSrc === 'animeon' &&
              jpAoOpt &&
              Platform.OS !== 'web' &&
              animeonLoggedIn
            ) {
              ruAutoAppliedEpRef.current = epTag;
              ruAutoResolvingRef.current = true;
              clearPlayerErrorNow();
              await handleSelectRuVoiceRef.current?.(jpAoOpt, false, false);
              return;
            }
            if ((anikotoFailedRef.current || noAnikotoTracks) && jpCvhOpt) {
              ruAutoAppliedEpRef.current = epTag;
              ruAutoResolvingRef.current = true;
              clearPlayerErrorNow();
              await handleSelectRuVoiceRef.current?.(jpCvhOpt, false, false);
              return;
            }
            if (
              (anikotoFailedRef.current || noAnikotoTracks) &&
              jpAoOpt &&
              Platform.OS !== 'web' &&
              animeonLoggedIn
            ) {
              ruAutoAppliedEpRef.current = epTag;
              ruAutoResolvingRef.current = true;
              clearPlayerErrorNow();
              await handleSelectRuVoiceRef.current?.(jpAoOpt, false, false);
              return;
            }
          }

          if (anikotoFailedRef.current && noAnikotoTracks) {
            const fallbackPool = ruOnlyOpts.length > 0 ? ruOnlyOpts : opts;
            ruAutoAppliedEpRef.current = epTag;
            ruAutoResolvingRef.current = true;
            const cleanStudio = (prefStudio || '').replace(/^AO:/i, '').trim();
            const wantedKey = normalizeStudioKey(cleanStudio);
            const chosen =
              (wantedKey &&
                fallbackPool.find((o) => normalizeStudioKey(o.studio) === wantedKey)) ||
              fallbackPool.find((o) => o.isDub) ||
              fallbackPool[0];
            clearPlayerErrorNow();
            if (chosen && handleSelectRuVoiceRef.current) {
              await handleSelectRuVoiceRef.current(chosen, false, false);
            } else {
              ruAutoResolvingRef.current = false;
            }
            return;
          }

          if (normPref === 'EN' || normPref === 'JP') {
            ruAutoResolvingRef.current = false;
            return;
          }

          if (normPref === 'RU') {
            const pool = ruOnlyOpts.length > 0 ? ruOnlyOpts : opts;
            ruAutoAppliedEpRef.current = epTag;
            ruAutoResolvingRef.current = true;
            const cleanStudio = (prefStudio || '').replace(/^AO:/i, '').trim();
            const wantedKey = normalizeStudioKey(cleanStudio);
            const chosen =
              (wantedKey &&
                pool.find((o) => normalizeStudioKey(o.studio) === wantedKey)) ||
              pool.find((o) => o.isDub) ||
              pool[0];
            if (chosen && handleSelectRuVoiceRef.current) {
              await handleSelectRuVoiceRef.current(chosen, false, false);
            } else {
              ruAutoResolvingRef.current = false;
            }
          } else if (!normPref) {
            // New anime default is EN -> JP. Only fall back to RU if neither EN nor JP exists and Anikoto finished.
            if (!snifferOpenRef.current && noAnikotoTracks) {
              const pool = ruOnlyOpts.length > 0 ? ruOnlyOpts : opts;
              ruAutoAppliedEpRef.current = epTag;
              const bestRu = pool.find((o) => o.isDub) || pool[0];
              clearPlayerErrorNow();
              await handleSelectRuVoiceRef.current?.(bestRu, false, false);
            }
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRuVoiceOptions([]);
          ruAutoResolvingRef.current = false;
          const curTracks = currentSourceRef.current?.tracks || {};
          if (
            anikotoFailedRef.current &&
            !curTracks.EN?.length &&
            !curTracks.JP?.length &&
            !curTracks.RU?.length &&
            !curTracks.AO?.length
          ) {
            setPlayerError(anikotoFailMsgRef.current || 'Потоки не найдены');
          }
        }
      })
      .finally(() => {
        if (!cancelled) setRuVoiceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, anime?.malId, episode, serverUrl]);

  // Fetch episode titles (RU/EN), official release schedule & filler flags (cached per malId)
  useEffect(() => {
    if (!visible || !anime?.malId) return;
    let cancelled = false;
    fetchAnimeEpisodeMeta({
      malId: anime.malId,
      titleEn: anime.titleEn,
      titleRomaji: anime.titleRomaji,
      totalEpisodes,
      serverUrl,
    })
      .then((meta) => {
        if (!cancelled) setEpisodeMeta(meta);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visible, anime?.malId, anime?.titleEn, anime?.titleRomaji, totalEpisodes, serverUrl]);

  // Fetch real Opening / Ending / Recap skip timestamps (YummyAnime primary + AniSkip recaps/fallback)
  useEffect(() => {
    if (!visible || !anime) return;
    let cancelled = false;
    fetchSkipTimes({
      malId: anime.malId,
      episode,
      titleRu: anime.titleRu,
      titleEn: anime.titleEn,
      titleRomaji: anime.titleRomaji,
      serverUrl,
    }).then((intervals) => {
      if (!cancelled) {
        setSkipIntervals(intervals);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [visible, anime?.malId, episode, anime?.titleRu, anime?.titleEn, anime?.titleRomaji, serverUrl]);

  // Background HLS #EXTINF duration probe (runs ONLY after playback starts and only if episode looks shorter or drawer is open)
  useEffect(() => {
    if (!visible || !anime || ruVoiceOptions.length === 0) return;
    if (selectedAudio !== 'RU' && selectedAudio !== 'AO') return;
    if (durationSec <= 300) return;
    if (durationSec >= 1415 && activeDrawer !== 'ru_voice') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      probeEpisodeCensorship({
        malId: anime.malId,
        episode,
        options: ruVoiceOptions,
        titleRu: anime.titleRu,
        titleEn: anime.titleEn,
        titleRomaji: anime.titleRomaji,
        year: anime.year,
        serverUrl,
      })
        .then((res) => {
          if (!cancelled) setCensorshipProbe(res);
        })
        .catch(() => {});
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    visible,
    anime?.malId,
    episode,
    ruVoiceOptions,
    selectedAudio,
    durationSec,
    activeDrawer,
    anime?.titleRu,
    anime?.titleEn,
    anime?.titleRomaji,
    anime?.year,
    serverUrl,
  ]);

  const activeRuOptForCensorship = useMemo(
    () => ruVoiceOptions.find((o) => o.id === selectedRuVoiceId) || null,
    [ruVoiceOptions, selectedRuVoiceId]
  );

  const censorshipInfo = useMemo(() => {
    const isRuVoicePlaying =
      (selectedAudio === 'RU' || selectedAudio === 'AO') &&
      Boolean(activeRuOptForCensorship) &&
      !activeRuOptForCensorship?.isOriginalJp;
    const uncutReferenceSec =
      (censorshipProbe?.uncutDurationSec || 0) > 300
        ? censorshipProbe!.uncutDurationSec
        : Math.max(
            aoResolved?.durationSec || 0,
            ...skipIntervals.map((it) => it.endTime || 0)
          );
    const effectiveActiveDur =
      durationSec > 300
        ? durationSec
        : (activeRuOptForCensorship &&
            censorshipProbe?.durationsByOptionId?.[activeRuOptForCensorship.id]) ||
          0;
    const rawDiffSec =
      isRuVoicePlaying &&
      effectiveActiveDur >= 500 &&
      uncutReferenceSec > effectiveActiveDur
        ? Math.round(uncutReferenceSec - effectiveActiveDur)
        : 0;
    const cutDiffSec = rawDiffSec > 5 ? rawDiffSec : 0;
    const shouldAutoBanner = cutDiffSec > 20;
    const uncutDubOpt =
      censorshipProbe?.uncutDubOptionId &&
      censorshipProbe.uncutDubOptionId !== activeRuOptForCensorship?.id
        ? ruVoiceOptions.find((o) => o.id === censorshipProbe.uncutDubOptionId) || null
        : null;
    const jpCvhOpt = ruVoiceOptions.find((o) => o.isOriginalJp && o.jpSourceKind === 'cvh') || null;
    const jpAoOpt =
      Platform.OS !== 'web' && animeonLoggedIn
        ? ruVoiceOptions.find((o) => o.isOriginalJp && o.jpSourceKind === 'animeon') || null
        : null;
    const jpKodikSubOpt =
      ruVoiceOptions.find((o) => o.isOriginalJp && o.jpSourceKind === 'kodik_sub') || null;
    const hasAnikotoJp = availableAudioKeys.includes('JP');
    const bestUncutJpKind: 'anikoto' | 'cvh' | 'animeon' | 'kodik_sub' | null = hasAnikotoJp
      ? 'anikoto'
      : jpCvhOpt
        ? 'cvh'
        : jpAoOpt
          ? 'animeon'
          : jpKodikSubOpt
            ? 'kodik_sub'
            : null;
    return {
      isRuVoicePlaying,
      uncutReferenceSec,
      effectiveActiveDur,
      cutDiffSec,
      shouldAutoBanner,
      uncutDubOpt,
      jpCvhOpt,
      jpAoOpt,
      jpKodikSubOpt,
      hasAnikotoJp,
      bestUncutJpKind,
    };
  }, [
    selectedAudio,
    activeRuOptForCensorship,
    censorshipProbe,
    aoResolved?.durationSec,
    skipIntervals,
    durationSec,
    ruVoiceOptions,
    animeonLoggedIn,
    availableAudioKeys,
  ]);

  const handlePeekUncutScene = useCallback(
    async (keepBookmark: boolean) => {
      const kind = censorshipInfo.bestUncutJpKind;
      if (!kind || !anime) return;
      const nowPos = isEmbedMode
        ? currentTimeSec
        : videoRef.current?.getCurrentTime() ?? currentTimeSec;
      const seekPos = Math.max(0, nowPos - (keepBookmark ? 5 : 0));
      if (keepBookmark && activeRuOptForCensorship) {
        setDubPeekBookmark({
          option: activeRuOptForCensorship,
          returnTimeSec: nowPos,
          studioLabel: activeRuOptForCensorship.studio,
          peekEndSec: seekPos + Math.max(8, censorshipInfo.cutDiffSec) + 4,
          autoReturn: true,
        });
      } else {
        setDubPeekBookmark(null);
      }
      if (censorshipTimerRef.current) {
        clearTimeout(censorshipTimerRef.current);
        censorshipTimerRef.current = null;
      }
      setCensorshipBannerOpen(false);
      setActiveDrawer('none');
      setResumePositionSec(seekPos);
      if (kind === 'kodik_sub' && censorshipInfo.jpKodikSubOpt) {
        setSubtitlesEnabled(false);
        await handleSelectRuVoiceRef.current?.(censorshipInfo.jpKodikSubOpt, false, !keepBookmark);
      } else if (kind === 'cvh' && censorshipInfo.jpCvhOpt) {
        setSubtitlesEnabled(true);
        await handleSelectRuVoiceRef.current?.(censorshipInfo.jpCvhOpt, false, !keepBookmark);
      } else if (kind === 'animeon' && censorshipInfo.jpAoOpt) {
        setSubtitlesEnabled(true);
        await handleSelectRuVoiceRef.current?.(censorshipInfo.jpAoOpt, false, !keepBookmark);
      } else if (kind === 'anikoto') {
        setSubtitlesEnabled(true);
        if (keepBookmark) {
          ruAutoResolvingRef.current = false;
          setAoSnifferReq(null);
          setPlayerError(null);
          setSelectedAudio('JP');
        } else {
          await handleSwitchAudioRef.current?.('JP');
        }
      }
    },
    [censorshipInfo, anime, isEmbedMode, currentTimeSec, activeRuOptForCensorship]
  );

  const handleReturnFromPeekToDub = useCallback(async () => {
    const bm = dubPeekBookmark;
    if (!bm) return;
    setDubPeekBookmark(null);
    setResumePositionSec(bm.returnTimeSec);
    setActiveDrawer('none');
    await handleSelectRuVoiceRef.current?.(bm.option, false, false);
  }, [dubPeekBookmark]);

  useEffect(() => {
    if (!dubPeekBookmark || !dubPeekBookmark.autoReturn || !playing) return;
    if (
      currentTimeSec >= dubPeekBookmark.peekEndSec &&
      currentTimeSec > dubPeekBookmark.returnTimeSec
    ) {
      handleReturnFromPeekToDub();
    }
  }, [dubPeekBookmark, currentTimeSec, playing, handleReturnFromPeekToDub]);

  const handleClose = async () => {
    setIsSpeed2x(false);
    if (seekCommitTimerRef.current) clearTimeout(seekCommitTimerRef.current);
    if (seekOverlayTimerRef.current) clearTimeout(seekOverlayTimerRef.current);
    const nowPos = isEmbedMode
      ? currentTimeSec
      : videoRef.current?.getCurrentTime() ?? currentTimeSec;
    persistCurrentProgress(nowPos, durationSec, selectedAudio, subtitleOffsetSec);
    if (isLandscape && Platform.OS !== 'web') {
      await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(
        () => {}
      );
      setIsLandscape(false);
    }
    onClose();
  };

  const handleSwitchAudio = async (nextAudio: string) => {
    if (anime) {
      userExplicitAudioEpRef.current = `${anime.malId}:${episode}`;
      preferredAudioRef.current = nextAudio;
      savePreferredAudioForAnime(anime.malId, nextAudio).catch(() => {});
    }
    ruAutoResolvingRef.current = false;
    setAoSnifferReq(null);
    const nowPos = isEmbedMode
      ? currentTimeSec
      : videoRef.current?.getCurrentTime() ?? currentTimeSec;
    if (nextAudio === selectedAudio) {
      persistCurrentProgress(nowPos, durationSec, nextAudio, subtitleOffsetSec);
      return;
    }
    setResumePositionSec(nowPos);
    setPlayerError(null);
    setSelectedAudio(nextAudio);
    const savedNextOffset = anime
      ? await getSubtitleOffsetForAudio(anime.malId, nextAudio)
      : null;
    const nextOffset = savedNextOffset !== null ? savedNextOffset : 0;
    setSubtitleOffsetSec(nextOffset);
    persistCurrentProgress(nowPos, durationSec, nextAudio, nextOffset);
  };
  handleSwitchAudioRef.current = handleSwitchAudio;

  const handleSwitchQuality = (nextQuality: string) => {
    if (nextQuality === selectedQuality) return;
    const nowPos = videoRef.current?.getCurrentTime() ?? currentTimeSec;
    setResumePositionSec(nowPos);
    setPlayerError(null);
    setSelectedQuality(nextQuality);
  };

  const handleAdjustSubtitleOffset = (delta: number, reset?: boolean) => {
    const next = reset ? 0 : Number((subtitleOffsetSec + delta).toFixed(1));
    setSubtitleOffsetSec(next);
    if (anime) {
      saveSubtitleOffsetForAudio(anime.malId, selectedAudio, next).catch(() => {});
    }
    persistCurrentProgress(currentTimeSec, durationSec, selectedAudio, next);
  };

  const handleSeekBy = (deltaSec: number) => {
    const base = videoRef.current?.getCurrentTime() ?? currentTimeSec;
    const clamped = Math.max(
      0,
      durationSec > 0 ? Math.min(durationSec, base + deltaSec) : base + deltaSec
    );
    videoRef.current?.seekTo(clamped);
    setCurrentTimeSec(clamped);
  };

  const triggerCumulativeSeek = (side: 'left' | 'right') => {
    if (singleTapTimerRef.current) {
      clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
    if (seekCommitTimerRef.current) {
      clearTimeout(seekCommitTimerRef.current);
      seekCommitTimerRef.current = null;
    }
    if (seekOverlayTimerRef.current) {
      clearTimeout(seekOverlayTimerRef.current);
      seekOverlayTimerRef.current = null;
    }

    const step = side === 'left' ? -10 : 10;
    const curStreak = seekStreakRef.current;
    const baseTime =
      curStreak.side === side
        ? curStreak.baseTimeSec
        : videoRef.current?.getCurrentTime() ?? currentTimeSec;
    const nextDelta = curStreak.side === side ? curStreak.totalDeltaSec + step : step;
    const target = Math.max(
      0,
      durationSec > 0 ? Math.min(durationSec, baseTime + nextDelta) : baseTime + nextDelta
    );

    seekStreakRef.current = {
      side,
      baseTimeSec: baseTime,
      totalDeltaSec: nextDelta,
      targetTimeSec: target,
    };
    setCurrentTimeSec(target);
    setSeekStreakBadge({ side, totalSec: nextDelta, targetTimeSec: target });

    seekCommitTimerRef.current = setTimeout(() => {
      seekCommitTimerRef.current = null;
      videoRef.current?.seekTo(target);
      lastSavedSecRef.current = target;
      persistCurrentProgress(target, durationSec, selectedAudio, subtitleOffsetSec);
    }, 180);

    seekOverlayTimerRef.current = setTimeout(() => {
      seekOverlayTimerRef.current = null;
      seekStreakRef.current = { side: null, baseTimeSec: 0, totalDeltaSec: 0, targetTimeSec: 0 };
      setSeekStreakBadge(null);
    }, 900);
  };

  const toggleOrientation = async () => {
    if (Platform.OS === 'web') return;
    try {
      if (isLandscape) {
        await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
        setIsLandscape(false);
      } else {
        await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
        setIsLandscape(true);
      }
    } catch {
      // Ignore device lock restrictions
    }
  };

  const handlePickLocalSubtitleFile = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      let content = '';

      if ((asset as any).file && typeof (asset as any).file.text === 'function') {
        content = await (asset as any).file.text();
      } else if (Platform.OS !== 'web') {
        try {
          const expoFile = new ExpoFile(asset.uri);
          content = await expoFile.text();
        } catch {
          const fetched = await fetch(asset.uri);
          content = await fetched.text();
        }
      } else {
        const fetched = await fetch(asset.uri);
        content = await fetched.text();
      }

      const newTrack: SubtitleTrack = {
        id: `local-sub-${Date.now()}`,
        lang: 'ru',
        label: `Файл: ${asset.name}`,
        format: detectSubtitleFormat(asset.name),
        rawContent: content,
      };
      setSubtitleTracks((prev) => [newTrack, ...prev]);
      setSelectedSubId(newTrack.id);
      setSubtitlesEnabled(true);
    } catch (err: any) {
      setSubLoadStatus(`Ошибка чтения файла: ${err?.message || 'неизвестная ошибка'}`);
    }
  };

  const handleAddSubtitleUrl = () => {
    const cleanUrl = customSubUrl.trim();
    if (!cleanUrl) return;
    const urlFormat = detectSubtitleFormat(cleanUrl);
    const newTrack: SubtitleTrack = {
      id: `url-sub-${Date.now()}`,
      lang: 'ru',
      label: `URL (.${urlFormat})`,
      format: urlFormat,
      url: cleanUrl,
    };
    setSubtitleTracks((prev) => [newTrack, ...prev]);
    setSelectedSubId(newTrack.id);
    setSubtitlesEnabled(true);
    setCustomSubUrl('');
  };

  const handlePickLocalVideoFile = async (targetDub: 'JP' | 'EN') => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['video/*'],
        copyToCacheDirectory: false,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      if (targetDub === 'JP') {
        setCustomJpUrl(asset.uri);
      } else {
        setCustomEnUrl(asset.uri);
      }
    } catch {
      // Ignore
    }
  };

  const handleStartBuiltinDemo = () => {
    if (!anime) return;
    const demo = getBuiltinDemoSource(anime.malId, episode);
    setActiveSource(demo);
    setSubtitleTracks(demo.subtitles);
    setSelectedSubId(demo.subtitles[0]?.id || null);
    setSubtitlesEnabled(true);
    setSelectedAudio('JP');
    setResumePositionSec(0);
    setPlayerError(null);
    setActiveDrawer('none');
    setPlaying(true);
  };

  const handleApplyCustomStream = () => {
    if (!anime) return;
    const jp = customJpUrl.trim();
    const en = customEnUrl.trim();
    if (!jp && !en) return;

    const baseSource = !activeSource?.isDemo ? activeSource || initialSource : null;
    const prevJpVariant = baseSource?.tracks?.JP?.[0];
    const prevEnVariant = baseSource?.tracks?.EN?.[0];
    const preservedSourceHeaders = baseSource?.headers;

    const tracks: EpisodeSource['tracks'] = {};
    let label = baseSource?.sourceLabel && baseSource.sourceLabel !== 'Демо 1080p'
      ? baseSource.sourceLabel
      : 'Своя ссылка';

    if (jp) {
      const kind = detectStreamKind(jp);
      if (kind === 'youtube') label = 'YouTube';
      else if (kind === 'embed') label = 'Веб-плеер';
      const finalJpUrl = kind === 'embed' ? normalizeEmbedUrl(jp) : jp;
      tracks.JP = [
        {
          quality: prevJpVariant?.quality || '1080p',
          url: finalJpUrl,
          type: kind,
          ...(prevJpVariant?.headers ? { headers: prevJpVariant.headers } : {}),
        },
      ];
    }

    if (en) {
      const kind = detectStreamKind(en);
      if (kind === 'youtube' && !jp) label = 'YouTube';
      const finalEnUrl = kind === 'embed' ? normalizeEmbedUrl(en) : en;
      tracks.EN = [
        {
          quality: prevEnVariant?.quality || '1080p',
          url: finalEnUrl,
          type: kind,
          ...(prevEnVariant?.headers ? { headers: prevEnVariant.headers } : {}),
        },
      ];
    }

    const subs: SubtitleTrack[] = [];
    const subUrl = customSourceSubUrl.trim();
    const prevSub = baseSource?.subtitles?.[0];
    if (subUrl) {
      const subFormat = detectSubtitleFormat(subUrl);
      subs.push({
        id: prevSub?.url === subUrl ? prevSub.id : `custom-ep-sub-${Date.now()}`,
        lang: 'ru',
        label: `Русские (.${subFormat})`,
        format: subFormat,
        url: subUrl,
        ...(prevSub?.headers ? { headers: prevSub.headers } : {}),
      });
    } else if (baseSource?.subtitles?.length) {
      subs.push(...baseSource.subtitles);
    }

    const customSource: EpisodeSource = {
      malId: anime.malId,
      episode,
      title: `${anime.titleRu} — Серия ${episode}`,
      tracks,
      subtitles: subs,
      ...(preservedSourceHeaders ? { headers: preservedSourceHeaders } : {}),
      sourceLabel: label,
    };

    onSaveCustomSource(customSource);
    setActiveSource(customSource);
    if (subs.length > 0) {
      setSubtitleTracks(subs);
      setSelectedSubId(subs[0].id);
      setSubtitlesEnabled(true);
    }
    setSelectedAudio(jp ? 'JP' : 'EN');
    setResumePositionSec(0);
    setPlayerError(null);
    setActiveDrawer('none');
    setPlaying(true);
  };

  const flushSniffedSource = useCallback(() => {
    const { hls, vtts, headers } = pendingRef.current;
    if (!hls && vtts.length === 0) return;
    if (!headers || !anime) return;

    const base = currentSourceRef.current;
    const baseTracks = base && !base.isDemo ? base.tracks : {};
    const tracks: EpisodeSource['tracks'] = { ...baseTracks };

    if (hls) {
      const variant: VideoStreamVariant = {
        quality: '1080p',
        url: hls,
        type: 'hls',
        headers,
      };
      tracks.EN = [variant];
    }

    const existingSubs = base && !base.isDemo ? base.subtitles || [] : [];
    const newSubs: SubtitleTrack[] = vtts.map((url, i) => ({
      id: `web-ru-${i}-${Date.now()}`,
      lang: 'ru',
      label: 'Русские (Web)',
      format: 'vtt',
      url,
      headers,
    }));
    const mergedSubs = [...existingSubs, ...newSubs].filter(
      (s, idx, arr) => arr.findIndex((x) => x.url === s.url) === idx
    );

    const next: EpisodeSource = {
      malId: anime.malId,
      episode,
      title: `${anime.titleRu} — Серия ${episode}`,
      tracks,
      subtitles: mergedSubs,
      headers,
      sourceLabel:
        base?.sourceLabel && base.sourceLabel !== 'Демо 1080p'
          ? base.sourceLabel
          : 'Web-плеер',
    };

    currentSourceRef.current = next;
    setActiveSource(next);
    if (mergedSubs.length > 0) {
      setSubtitleTracks(mergedSubs);
      setSelectedSubId((prev) =>
        prev && mergedSubs.some((s) => s.id === prev) ? prev : mergedSubs[0].id
      );
      if (subsEnabledPrefRef.current !== false) setSubtitlesEnabled(true);
    }
    const epTag = `${anime.malId}:${episode}`;
    if (
      userExplicitAudioEpRef.current !== epTag &&
      !ruAutoResolvingRef.current &&
      selectedAudioRef.current !== 'RU' &&
      selectedAudioRef.current !== 'AO' &&
      preferredAudioRef.current !== 'RU' &&
      preferredAudioRef.current !== 'AO'
    ) {
      setSelectedAudio(tracks.JP?.length ? 'JP' : 'EN');
    }
    setPlayerError(null);
    setSnifferOpen(false);
    setSnifferExpanded(false);

    ensureAutoRussianSubtitles(next);
  }, [anime, episode, ensureAutoRussianSubtitles]);

  const handleSnifferMessage = useCallback(
    (raw: string) => {
      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }

      if (msg?.type === 'anikoto-search' && anime) {
        const bestBase = pickBestAnikotoCandidate(msg.candidates || [], anime);
        if (bestBase) {
          saveAnikotoBaseUrl(anime.malId, bestBase);
          setSnifferStatus(`Найдено! Открываем серию ${episode}…`);
          setSnifferHeaders({ Referer: `${ANIKOTO_DOMAIN}/` });
          setSnifferUri(buildAnikotoEpisodeUrl(bestBase, episode));
        } else {
          setSnifferStatus('Тайтл не найден автоматически — вставьте ссылку вручную в Источниках');
        }
        return;
      }

      if (msg?.type === 'anikoto-embed' && typeof msg.embedUrl === 'string' && msg.embedUrl) {
        setSnifferStatus(`Подключаем видеопоток серии ${episode}…`);
        setSnifferHeaders({ Referer: `${ANIKOTO_DOMAIN}/` });
        setSnifferUri(msg.embedUrl);
        return;
      }

      if (!msg?.url || !msg?.origin) return;

      const origin: string = msg.origin;
      const headers: Record<string, string> = {
        Referer: origin.endsWith('/') ? origin : `${origin}/`,
        Origin: origin.replace(/\/$/, ''),
        'User-Agent':
          msg.ua ||
          'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
      };

      if (msg.type === 'hls-master') {
        if (seenMaster.current === msg.url) return;
        seenMaster.current = msg.url;
        pendingRef.current.hls = msg.url;
        pendingRef.current.headers = headers;
        flushSniffedSource();
      }

      if (msg.type === 'vtt') {
        if (!/(\b|[_-])ru(\b|[_-])|rus|russian/i.test(msg.url)) return;
        if (seenVtt.current.has(msg.url)) return;
        seenVtt.current.add(msg.url);
        pendingRef.current.vtts.push(msg.url);
        pendingRef.current.headers = pendingRef.current.headers || headers;
        flushSniffedSource();
      }
    },
    [flushSniffedSource, anime, episode]
  );

  if (!visible || !anime) return null;

  const progressRatio =
    durationSec > 0
      ? Math.min(
          1,
          Math.max(
            0,
            (isDraggingSeek && previewTimeSec !== null ? previewTimeSec : currentTimeSec) /
              durationSec
          )
        )
      : 0;

  const activePreviewCue =
    previewTimeSec !== null ? findThumbnailCue(thumbnailCues, previewTimeSec) : null;

  const computeSeekPosition = (e: any) => {
    const ne = e?.nativeEvent || {};
    const targetEl = e?.currentTarget;
    let locX = ne?.locationX;
    let width = seekBarWidth;

    const clientX =
      typeof ne?.clientX === 'number'
        ? ne.clientX
        : typeof ne?.touches?.[0]?.clientX === 'number'
          ? ne.touches[0].clientX
          : typeof ne?.changedTouches?.[0]?.clientX === 'number'
            ? ne.changedTouches[0].clientX
            : null;

    if (typeof targetEl?.getBoundingClientRect === 'function' && clientX !== null) {
      const rect = targetEl.getBoundingClientRect();
      locX = clientX - rect.left;
      if (rect.width > 0) width = rect.width;
    } else if (typeof locX !== 'number') {
      locX = ne?.offsetX ?? 0;
    }

    const safeW = Math.max(1, width);
    const clampedX = Math.min(safeW, Math.max(0, locX || 0));
    const ratio = clampedX / safeW;
    return { ratio, clampedX, width: safeW };
  };

  const commitSeekAtRatio = (ratio: number) => {
    if (durationSec <= 0) return;
    const target = Math.min(durationSec, Math.max(0, ratio * durationSec));
    videoRef.current?.seekTo(target);
    setCurrentTimeSec(target);
    lastSavedSecRef.current = target;
    persistCurrentProgress(target, durationSec, selectedAudio, subtitleOffsetSec);
  };

  const renderActionPills = () => {
    const activeRuOpt = ruVoiceOptions.find((o) => o.id === selectedRuVoiceId);
    const hasEn = availableAudioKeys.includes('EN');
    const hasJp = availableAudioKeys.includes('JP');
    const totalVoicesCount =
      ruVoiceOptions.length +
      (hasEn ? 1 : 0) +
      (hasJp ? 1 : 0);

    let activeVoiceLabel = '🎙 Озвучка';
    if (selectedAudio === 'AO' && aoTrackName) {
      activeVoiceLabel = `🎙 ${aoTrackName} • 1080p`;
    } else if (selectedAudio === 'RU' && activeRuOpt) {
      const ruVariants = activeSource?.tracks?.RU;
      const resolvedMaxH =
        Array.isArray(ruVariants) && ruVariants.length > 0
          ? ruVariants.reduce((m, v) => Math.max(m, Number(v.height || 0)), 0)
          : 0;
      const qualitySuffix =
        resolvedMaxH > 0
          ? ` • ${resolvedMaxH}p`
          : (Platform.OS !== 'web' && animeonLoggedIn && Boolean(activeRuOpt.aoTrackName)) ||
              (!activeRuOpt.aoTrackName &&
                ((activeRuOpt.maxHeight || 0) >= 1080 ||
                  Boolean(activeRuOpt.directVariants?.some((v) => (v.height || 0) >= 1080))))
            ? ' • 1080p'
            : '';
      activeVoiceLabel = activeRuOpt.isOriginalJp
        ? activeRuOpt.jpSourceKind === 'kodik_sub'
          ? `🇯🇵 Оригинал (RU сабы)${qualitySuffix}`
          : `🇯🇵 Оригинал (${activeRuOpt.jpSourceKind === 'animeon' ? 'AnimeOn 2.0' : 'CVH'})${qualitySuffix}`
        : activeRuOpt.isDub
          ? `🎙 ${activeRuOpt.studio} (Дубляж)${qualitySuffix}`
          : `🎙 ${activeRuOpt.studio}${qualitySuffix}`;
    } else if (selectedAudio === 'RU' && (ruVoiceLoading || resolvingRuStreamId)) {
      activeVoiceLabel = '🎙 RU загрузка…';
    } else if (selectedAudio === 'EN') {
      activeVoiceLabel = '🇬🇧 EN Дубляж';
    } else if (selectedAudio === 'JP') {
      activeVoiceLabel = '🇯🇵 JP Оригинал';
    } else if (ruVoiceLoading) {
      activeVoiceLabel = '🎙 Озвучки…';
    } else if (totalVoicesCount > 0) {
      activeVoiceLabel = `🎙 Озвучка (${totalVoicesCount})`;
    }

    const isVoiceDrawerOpen = activeDrawer === 'ru_voice';

    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.pillsRow}
      >
        {/* Single unified voice selector button */}
        <TouchableOpacity
          style={[
            styles.pill,
            (isVoiceDrawerOpen || selectedAudio === 'RU' || selectedAudio === 'AO') &&
              styles.pillActive,
          ]}
          onPress={() => {
            setQualityMenuOpen(false);
            setActiveDrawer((d) => (d === 'ru_voice' ? 'none' : 'ru_voice'));
          }}
        >
          <Text
            style={[
              styles.pillText,
              (isVoiceDrawerOpen || selectedAudio === 'RU' || selectedAudio === 'AO') &&
                styles.pillTextActive,
            ]}
          >
            {activeVoiceLabel} ▾
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.pill,
            subtitlesEnabled && parsedCues.length > 0 && styles.pillSubActive,
          ]}
          onPress={() => {
            setQualityMenuOpen(false);
            setActiveDrawer((d) => (d === 'subtitles' ? 'none' : 'subtitles'));
          }}
        >
          <Text style={styles.pillText}>
            CC Сабы{' '}
            {subtitlesEnabled
              ? subtitleOffsetSec !== 0
                ? `(${subtitleOffsetSec > 0 ? '+' : ''}${subtitleOffsetSec}с)`
                : '(ВКЛ)'
              : '(ВЫКЛ)'}
          </Text>
        </TouchableOpacity>

        {censorshipInfo.cutDiffSec > 5 && (
          <TouchableOpacity
            style={[
              styles.pill,
              styles.pillCensorship,
              censorshipBannerOpen && styles.pillCensorshipActive,
            ]}
            onPress={(e) => {
              e.stopPropagation?.();
              if (censorshipTimerRef.current) {
                clearTimeout(censorshipTimerRef.current);
                censorshipTimerRef.current = null;
              }
              setCensorshipBannerOpen((v) => !v);
            }}
          >
            <Text style={styles.pillCensorshipText}>
              ✂ -{formatTime(censorshipInfo.cutDiffSec)}
            </Text>
          </TouchableOpacity>
        )}

        {activeThemeSong && (
          <TouchableOpacity
            style={[
              styles.pill,
              nowPlayingPopupVisible && styles.pillActive,
            ]}
            onPress={(e) => {
              e.stopPropagation?.();
              if (nowPlayingTimerRef.current) {
                clearTimeout(nowPlayingTimerRef.current);
                nowPlayingTimerRef.current = null;
              }
              setNowPlayingPopupVisible((v) => {
                if (v) setNowPlayingExpanded(false);
                else setNowPlayingExpanded(true);
                return !v;
              });
            }}
          >
            <Text numberOfLines={1} style={styles.pillText}>
              ♪ {activeThemeSong.title}
            </Text>
          </TouchableOpacity>
        )}
      </ScrollView>
    );
  };

  const androidLandPadLeft = Platform.OS === 'android' && isLandscape ? 32 : 14;
  const androidLandPadRight = Platform.OS === 'android' && isLandscape ? 64 : 14;

  const renderTopHeader = () => (
    <View
      style={[
        styles.topBar,
        { paddingLeft: androidLandPadLeft, paddingRight: androidLandPadRight },
        Platform.OS === 'web'
          ? ({
              backgroundImage:
                'linear-gradient(to bottom, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0) 100%)',
            } as any)
          : null,
      ]}
    >
      <TouchableOpacity style={styles.backBtn} onPress={handleClose}>
        <Text style={styles.backBtnText}>← Назад</Text>
      </TouchableOpacity>

      <View style={styles.titleBlock}>
        <Text numberOfLines={1} style={styles.animeTitle}>
          {anime.titleRu}
        </Text>
        <View style={styles.epMetaRow}>
          <Text style={styles.epSubtitle}>Серия {displayEpNumber}</Text>
          {currentEpMeta?.titleRu || currentEpMeta?.titleEn ? (
            <Text numberOfLines={1} style={styles.epTitleInline}>
              {currentEpMeta.titleRu || currentEpMeta.titleEn}
            </Text>
          ) : null}
          {fillerSet.has(episode) ? (
            <View style={styles.epFillerMiniBadge}>
              <Text style={styles.epFillerMiniBadgeText}>F</Text>
            </View>
          ) : null}
        </View>
      </View>

      <TouchableOpacity
        style={[
          styles.epListBtn,
          activeDrawer === 'episodes' && styles.epListBtnActive,
        ]}
        onPress={(e) => {
          e.stopPropagation?.();
          setQualityMenuOpen(false);
          setActiveDrawer((d) => (d === 'episodes' ? 'none' : 'episodes'));
        }}
      >
        <Text style={styles.epListBtnText}>
          ☰ Серии ({displayEpNumber}/{unifiedTotalEpisodes})
        </Text>
      </TouchableOpacity>

      <View style={styles.topActions}>
        {!isEmbedMode && (
          <View style={styles.qualityAnchor}>
            <TouchableOpacity
              style={[styles.gearBtn, qualityMenuOpen && styles.gearBtnActive]}
              onPress={(e) => {
                e.stopPropagation?.();
                setUpscaleMenuOpen(false);
                setQualityMenuOpen((v) => !v);
              }}
            >
              <Text style={styles.gearBtnText}>
                {qualityTarget === 'auto'
                  ? `⚙ Авто${activeStreamHeight ? ` (${activeStreamHeight}p)` : ''}`
                  : effectiveLockedHeight
                  ? `⚙ ${effectiveLockedHeight}p`
                  : activeStreamHeight
                  ? `⚙ ${activeStreamHeight}p`
                  : '⚙ Качество'}
              </Text>
            </TouchableOpacity>

            {qualityMenuOpen && (
              <View style={styles.qualityPopover}>
                {realQualityHeights.map((h) => {
                  const active = qualityTarget !== 'auto' && effectiveLockedHeight === h;
                  const isHd = h >= 720;
                  return (
                    <TouchableOpacity
                      key={`q-${h}`}
                      style={[styles.qualityOption, active && styles.qualityOptionActive]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        if (qualityTarget !== h) {
                          const nowPos = videoRef.current?.getCurrentTime() ?? currentTimeSec;
                          setResumePositionSec(nowPos);
                          setQualityTarget(h);
                        }
                        setQualityMenuOpen(false);
                      }}
                    >
                      <Text
                        style={[
                          styles.qualityOptionText,
                          active && styles.qualityOptionTextActive,
                        ]}
                      >
                        {active ? '✓ ' : ''}
                        {h}p{isHd ? ' HD' : ''}
                      </Text>
                    </TouchableOpacity>
                  );
                })}

                <TouchableOpacity
                  style={[
                    styles.qualityOption,
                    qualityTarget === 'auto' && styles.qualityOptionActive,
                  ]}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    if (qualityTarget !== 'auto') {
                      const nowPos = videoRef.current?.getCurrentTime() ?? currentTimeSec;
                      setResumePositionSec(nowPos);
                      setQualityTarget('auto');
                    }
                    setQualityMenuOpen(false);
                  }}
                >
                  <Text
                    style={[
                      styles.qualityOptionText,
                      qualityTarget === 'auto' && styles.qualityOptionTextActive,
                    ]}
                  >
                    {qualityTarget === 'auto' ? '✓ ' : ''}Авто
                    {activeStreamHeight ? ` (${activeStreamHeight}p)` : ''}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}

        {!isEmbedMode && Boolean(effectiveVideoUri) && (
          <View style={styles.qualityAnchor}>
            <TouchableOpacity
              style={[
                styles.gearBtn,
                (upscaleMenuOpen || upscaleMode !== 'off') && styles.gearBtnActive,
              ]}
              onPress={(e) => {
                e.stopPropagation?.();
                setQualityMenuOpen(false);
                setUpscaleMenuOpen((v) => !v);
              }}
            >
              <Text style={styles.gearBtnText}>
                {upscaleMode === 'eco'
                  ? 'AI · Эконом'
                  : upscaleMode === 'max'
                  ? 'AI · Макс'
                  : 'AI'}
              </Text>
            </TouchableOpacity>

            {upscaleMenuOpen && (
              <View style={styles.upscalePopover}>
                <Text style={styles.upscaleHeader}>Апскейл (Anime4K v4)</Text>
                {(
                  [
                    {
                      mode: 'off' as UpscaleMode,
                      title: 'Выкл',
                      desc: 'Оригинальный поток без обработки',
                    },
                    {
                      mode: 'eco' as UpscaleMode,
                      title: 'Экономный',
                      desc: 'Anime4K 720p→1080p (на 1080p не нагружает GPU)',
                    },
                    {
                      mode: 'max' as UpscaleMode,
                      title: 'Максимум',
                      desc: '720p→1080p + чёткость, на 1080p лёгкий Ultra-шейдер',
                    },
                  ] as const
                ).map((item) => {
                  const active = upscaleMode === item.mode;
                  return (
                    <TouchableOpacity
                      key={`up-${item.mode}`}
                      style={[styles.upscaleOption, active && styles.upscaleOptionActive]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        if (item.mode !== upscaleMode) {
                          onChangeUpscaleMode?.(item.mode);
                          if (Platform.OS === 'android') {
                            const nowPos = videoRef.current?.getCurrentTime() ?? currentTimeSec;
                            if (nowPos > 0.5) {
                              setResumePositionSec(nowPos);
                            }
                            setNativeAnime4kMode(item.mode);
                            setTimeout(() => {
                              setPlayerResetKey((k) => k + 1);
                            }, 40);
                          }
                        }
                        setUpscaleMenuOpen(false);
                      }}
                    >
                      {active && <View style={styles.upscaleOptionBar} />}
                      <View style={styles.upscaleOptionBody}>
                        <Text
                          style={[
                            styles.upscaleOptionTitle,
                            active && styles.upscaleOptionTitleActive,
                          ]}
                        >
                          {item.title}
                        </Text>
                        <Text style={styles.upscaleOptionDesc}>{item.desc}</Text>
                      </View>
                      {active && <Text style={styles.upscaleCheck}>✓</Text>}
                    </TouchableOpacity>
                  );
                })}
                {Platform.OS === 'web' && upscaleFallbackReason && upscaleMode !== 'off' && (
                  <Text style={styles.upscaleFallbackText}>
                    Недоступно ({upscaleFallbackReason}) — показан оригинал
                  </Text>
                )}
              </View>
            )}
          </View>
        )}

        <TouchableOpacity
          style={styles.epNavBtn}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          onPress={(e) => {
            e.stopPropagation?.();
            setQualityMenuOpen(false);
            setUpscaleMenuOpen(false);
            setActiveDrawer('none');
            setControlsVisible(false);
            setScreenLocked(true);
            flashUnlockHint();
          }}
        >
          <View style={styles.lockGlyphWrap}>
            <View style={styles.lockGlyphShackle} />
            <View style={styles.lockGlyphBody}>
              <View style={styles.lockGlyphDot} />
            </View>
          </View>
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <Modal
      visible={visible}
      animationType="fade"
      statusBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
      onRequestClose={handleClose}
    >
      <View style={styles.root}>
        {/* On-demand fallback AnimeOn 2.0 WebView (ONLY for studios lacking 1080p in AniLibria & CVH) */}
        {visible && Platform.OS !== 'web' && animeonLoggedIn && aoSnifferReq ? (
          <AnimeOnStreamSniffer
            key={`ao-${anime?.malId || ''}-${aoSnifferReq.requestKey}`}
            pageUrl={aoSnifferReq.pageUrl}
            malId={anime?.malId}
            aoAnimeId={aoSnifferReq.fallbackOption?.aoAnimeId}
            trackName={aoSnifferReq.trackName}
            episode={episode}
            requestKey={aoSnifferReq.requestKey}
            active={aoSnifferReq.active}
            expanded={aoSnifferReq.expanded}
            onCloseExpanded={() =>
              setAoSnifferReq((prev) => (prev ? { ...prev, active: false, expanded: false } : null))
            }
            onStatus={(txt) => setAoStatusText(txt)}
            onResolved={handleAoResolved}
            onError={handleAoError}
          />
        ) : null}

        {isEmbedMode && currentStreamUri ? (
          <View style={styles.embedLayout}>
            {renderTopHeader()}
            <View style={styles.embedCanvas}>
              <EmbedSurface
                uri={currentStreamUri}
                youtubeId={currentYouTubeId}
                headers={effectiveStreamHeaders}
                initialPositionSec={resumePositionSec}
                onProgress={handleProgress}
              />
              {activeSubtitleText ? (
                <View pointerEvents="none" style={[styles.subtitleOverlay, { bottom: 56 }]}>
                  <View style={styles.subtitleBox}>
                    <Text style={[styles.subtitleText, { fontSize: subtitleFontSize }]}>
                      {activeSubtitleText}
                    </Text>
                  </View>
                </View>
              ) : null}
            </View>
            <View
              style={[
                styles.bottomBar,
                { paddingLeft: androidLandPadLeft, paddingRight: androidLandPadRight },
              ]}
            >
              {renderActionPills()}
            </View>
          </View>
        ) : (
          <Pressable
            style={styles.videoWrapper}
            onLayout={(e) => setPlayerWidth(Math.max(1, e.nativeEvent.layout.width))}
            delayLongPress={250}
            onLongPress={() => {
              if (currentStreamUri && !isEmbedMode) {
                if (singleTapTimerRef.current) {
                  clearTimeout(singleTapTimerRef.current);
                  singleTapTimerRef.current = null;
                }
                skipToggleAfterLongPressRef.current = true;
                setIsSpeed2x(true);
              }
            }}
            onPressOut={() => {
              setIsSpeed2x(false);
            }}
            onPress={(e) => {
              if (skipToggleAfterLongPressRef.current) {
                skipToggleAfterLongPressRef.current = false;
                return;
              }
              if (activeDrawer !== 'none') {
                setActiveDrawer('none');
                return;
              }
              if (qualityMenuOpen) {
                setQualityMenuOpen(false);
                return;
              }

              const ne = e.nativeEvent as any;
              const locX = typeof ne?.locationX === 'number' ? ne.locationX : playerWidth / 2;
              const side: 'left' | 'center' | 'right' =
                locX < playerWidth * 0.36
                  ? 'left'
                  : locX > playerWidth * 0.64
                    ? 'right'
                    : 'center';

              const now = Date.now();
              if (currentStreamUri && !isEmbedMode && side !== 'center') {
                // If already inside an active seek streak on this side, every single tap adds +10s/-10s!
                if (seekStreakRef.current.side === side) {
                  triggerCumulativeSeek(side);
                  return;
                }
                if (
                  lastTapRef.current.side === side &&
                  now - lastTapRef.current.time < 300
                ) {
                  lastTapRef.current = { time: 0, side: 'center' };
                  triggerCumulativeSeek(side);
                  return;
                }
              }

              lastTapRef.current = { time: now, side };
              if (singleTapTimerRef.current) {
                clearTimeout(singleTapTimerRef.current);
              }
              singleTapTimerRef.current = setTimeout(() => {
                singleTapTimerRef.current = null;
                setQualityMenuOpen(false);
                setUpscaleMenuOpen(false);
                setControlsVisible((v) => !v);
              }, 240);
            }}
          >
            {effectiveVideoUri ? (
              <VideoSurface
                key={`${anime?.malId || ''}-${episode}-${effectiveVideoUri}-${playerResetKey}`}
                ref={videoRef}
                uri={effectiveVideoUri}
                headers={effectiveStreamHeaders}
                contentType={
                  selectedAudio === 'AO' || currentVariant?.type === 'hls'
                    ? 'hls'
                    : currentVariant?.type === 'mp4'
                      ? 'progressive'
                      : 'auto'
                }
                playing={playing}
                playbackRate={isSpeed2x ? 2 : 1}
                preferredQuality={qualityTarget}
                upscaleMode={upscaleMode}
                onUpscaleStatusChange={({ fallbackReason }) => {
                  setUpscaleFallbackReason(fallbackReason || null);
                }}
                preferredAudioTrackName={
                  selectedAudio === 'AO' ? aoTrackName || undefined : undefined
                }
                initialPositionSec={resumePositionSec}
                onProgress={handleProgress}
                onQualitiesChanged={({ heights, activeHeight }) => {
                  if (heights.length > 0 && currentTrackVariants.length <= 1) {
                    setHlsStreamHeights(heights);
                  }
                  if (activeHeight) {
                    setActiveStreamHeight(activeHeight);
                  }
                }}
                onReady={(dur, embedded) => {
                  if (dur > 0) setDurationSec(dur);
                  setEmbeddedAudioTracks(embedded);
                  clearPlayerErrorNow();
                }}
                onBufferingChange={setBuffering}
                onPlaybackStuck={() => setIsSpeed2x(false)}
                onEnded={() => {
                  if (anime && (nextPlayableEp !== null || canAdvanceToNextSeason)) {
                    const endKey = `${anime.malId}:${episode}`;
                    if (autoEndedKeyRef.current === endKey) return;
                    autoEndedKeyRef.current = endKey;
                    const effDur = durationSec > 0 ? durationSec : currentTimeSec;
                    persistCurrentProgress(
                      effDur,
                      effDur > 180 ? effDur : 181,
                      selectedAudioRef.current,
                      subtitleOffsetSec
                    );
                    setResumePositionSec(0);
                    setCurrentTimeSec(0);
                    lastSavedSecRef.current = 0;
                    setPlaying(true);
                    if (nextPlayableEp !== null) {
                      onChangeEpisode(nextPlayableEp);
                    } else if (seasonInfo?.nextNode && onAdvanceToNextSeason) {
                      onAdvanceToNextSeason(
                        seasonInfo.nextNode.malId,
                        seasonInfo.nextSeasonNumber || seasonInfo.currentSeasonNumber + 1,
                        seasonInfo,
                        seasonInfo.nextNode
                      );
                    }
                    return;
                  }
                  setPlaying(false);
                }}
                onError={(msg) => {
                  if (
                    (selectedAudio === 'AO' || selectedAudio === 'RU') &&
                    triggerPlaybackFallback(selectedAudio)
                  ) {
                    clearPlayerErrorNow();
                    return;
                  }
                  showPlayerErrorDeferred(msg, 1100);
                }}
              />
            ) : (
              <View style={styles.emptyVideoPlaceholder}>
                {(aoResolving && selectedAudio === 'AO') ||
                Boolean(resolvingRuStreamId) ||
                (selectedAudio === 'RU' && ruAutoResolvingRef.current) ? (
                  <>
                    <ActivityIndicator size="large" color={COLORS.accent} style={{ marginBottom: 14 }} />
                    <Text style={styles.emptyVideoTitle}>
                      {selectedAudio === 'AO'
                        ? aoStatusText || 'Подключаем AnimeOn 2.0 (1080p)…'
                        : 'Подключаем русскую озвучку…'}
                    </Text>
                    {aoSnifferReq && selectedAudio === 'AO' ? (
                      <TouchableOpacity
                        style={[styles.demoPrimaryBtn, { marginTop: 12 }]}
                        onPress={() =>
                          setAoSnifferReq((prev) =>
                            prev ? { ...prev, expanded: true } : prev
                          )
                        }
                      >
                        <Text style={styles.demoPrimaryBtnText}>Открыть окно AnimeOn</Text>
                      </TouchableOpacity>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Text style={styles.emptyVideoTitle}>
                      {snifferOpen ? snifferStatus : `Серия ${episode} • Поток не загружен`}
                    </Text>
                    <TouchableOpacity style={styles.demoPrimaryBtn} onPress={startAnikotoAutoSniff}>
                      <Text style={styles.demoPrimaryBtnText}>
                        🔍 Найти и запустить серию с Anikoto
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>
            )}

            {activeSubtitleText ? (
              <View
                pointerEvents="none"
                style={[
                  styles.subtitleOverlay,
                  controlsVisible ? { bottom: 122 } : { bottom: 30 },
                ]}
              >
                <View style={styles.subtitleBox}>
                  <Text style={[styles.subtitleText, { fontSize: subtitleFontSize }]}>
                    {activeSubtitleText}
                  </Text>
                </View>
              </View>
            ) : null}

            {activeSkipInterval &&
            activeDrawer === 'none' &&
            (skipAutoVisible || controlsVisible) ? (
              <TouchableOpacity
                style={[
                  styles.smartSkipBtn,
                  { bottom: controlsVisible ? 128 : 28 },
                ]}
                onPress={(e) => {
                  e.stopPropagation?.();
                  if (skipAutoTimerRef.current) {
                    clearTimeout(skipAutoTimerRef.current);
                    skipAutoTimerRef.current = null;
                  }
                  setSkipAutoVisible(false);
                  const isEndNextEp =
                    activeSkipInterval.type === 'ed' &&
                    durationSec > 0 &&
                    activeSkipInterval.endTime >= durationSec - 12 &&
                    (nextPlayableEp !== null || canAdvanceToNextSeason);
                  if (isEndNextEp) {
                    if (nextPlayableEp !== null) {
                      onChangeEpisode(nextPlayableEp);
                    } else if (seasonInfo?.nextNode && onAdvanceToNextSeason) {
                      onAdvanceToNextSeason(
                        seasonInfo.nextNode.malId,
                        seasonInfo.nextSeasonNumber || seasonInfo.currentSeasonNumber + 1,
                        seasonInfo,
                        seasonInfo.nextNode
                      );
                    }
                    return;
                  }
                  const target = Math.max(
                    0,
                    durationSec > 0
                      ? Math.min(durationSec - 1, activeSkipInterval.endTime)
                      : activeSkipInterval.endTime
                  );
                  videoRef.current?.seekTo(target);
                  setCurrentTimeSec(target);
                  lastSavedSecRef.current = target;
                  persistCurrentProgress(target, durationSec, selectedAudio, subtitleOffsetSec);
                }}
              >
                <Text style={styles.smartSkipBtnText}>
                  {activeSkipInterval.type === 'ed' &&
                  durationSec > 0 &&
                  activeSkipInterval.endTime >= durationSec - 12 &&
                  (nextPlayableEp !== null || canAdvanceToNextSeason)
                    ? canAdvanceToNextSeason && seasonInfo?.nextSeasonNumber
                      ? `⏭ Сезон ${seasonInfo.nextSeasonNumber}, Серия 1`
                      : '⏭ Следующая серия'
                    : `⏭ ${activeSkipInterval.label}`}
                </Text>
              </TouchableOpacity>
            ) : null}

            {isSpeed2x ? (
              <View pointerEvents="none" style={styles.speed2xBadge}>
                <Text style={styles.speed2xText}>2x ▸▸</Text>
              </View>
            ) : null}

            {seekStreakBadge ? (
              <View
                pointerEvents="none"
                style={[
                  styles.doubleTapBadge,
                  seekStreakBadge.side === 'left' ? { left: 32 } : { right: 32 },
                ]}
              >
                <Text style={styles.doubleTapText}>
                  {seekStreakBadge.side === 'left'
                    ? `« ${seekStreakBadge.totalSec} сек`
                    : `+${seekStreakBadge.totalSec} сек »`}
                </Text>
                <Text style={styles.doubleTapSubText}>
                  {formatTime(seekStreakBadge.targetTimeSec)}
                </Text>
              </View>
            ) : null}

            {buffering && currentStreamUri ? (
              <View pointerEvents="none" style={styles.centerSpinner}>
                <ActivityIndicator size="large" color={COLORS.accent} />
              </View>
            ) : null}

            {playerError ? (
              <View
                style={[
                  styles.errorBanner,
                  { left: androidLandPadLeft, right: androidLandPadRight },
                ]}
              >
                <Text style={styles.errorText}>{playerError}</Text>
                <TouchableOpacity
                  style={styles.errorDemoBtn}
                  onPress={() => {
                    triedFallbacksRef.current.clear();
                    activeRuStageRef.current = 'ru_direct';
                    setIsSpeed2x(false);
                    clearPlayerErrorNow();
                    setResumePositionSec(currentTimeSec);
                    setPlayerResetKey((k) => k + 1);
                  }}
                >
                  <Text style={styles.errorDemoBtnText}>Перезапуск</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {controlsVisible && (
              <View pointerEvents="box-none" style={styles.controlsOverlay}>
                {renderTopHeader()}

                {currentStreamUri ? (
                  <View pointerEvents="box-none" style={styles.centerControls}>
                    <TouchableOpacity
                      disabled={episode <= 1}
                      style={[styles.skipCircle, episode <= 1 && styles.skipCircleDisabled]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        if (episode > 1) onChangeEpisode(episode - 1);
                      }}
                    >
                      <View style={styles.epIconRow}>
                        <View style={styles.epIconBar} />
                        <Text style={styles.epIconTriangle}>{'\u25C0\uFE0E'}</Text>
                      </View>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.playCircle}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        setPlaying((p) => !p);
                      }}
                    >
                      <Text style={styles.playText}>{playing ? '❚❚' : '▶'}</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      disabled={nextPlayableEp === null && !canAdvanceToNextSeason}
                      style={[
                        styles.skipCircle,
                        nextPlayableEp === null &&
                          !canAdvanceToNextSeason &&
                          styles.skipCircleDisabled,
                      ]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        if (nextPlayableEp !== null) {
                          onChangeEpisode(nextPlayableEp);
                        } else if (seasonInfo?.nextNode && onAdvanceToNextSeason) {
                          onAdvanceToNextSeason(
                            seasonInfo.nextNode.malId,
                            seasonInfo.nextSeasonNumber || seasonInfo.currentSeasonNumber + 1,
                            seasonInfo,
                            seasonInfo.nextNode
                          );
                        }
                      }}
                    >
                      <View style={styles.epIconRow}>
                        <Text style={styles.epIconTriangle}>{'\u25B6\uFE0E'}</Text>
                        <View style={styles.epIconBar} />
                      </View>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View />
                )}

                <View
                  style={[
                    styles.bottomBar,
                    { paddingLeft: androidLandPadLeft, paddingRight: androidLandPadRight },
                    Platform.OS === 'web'
                      ? ({
                          backgroundImage:
                            'linear-gradient(to top, rgba(0, 0, 0, 0.78) 0%, rgba(0, 0, 0, 0) 100%)',
                        } as any)
                      : null,
                  ]}
                >
                  {currentStreamUri && isDraggingSeek && previewTimeSec !== null && durationSec > 0 ? (
                    (() => {
                      const previewW = activePreviewCue ? activePreviewCue.w : 92;
                      const previewH = activePreviewCue ? activePreviewCue.h : 0;
                      const trackCenterX = 52 + previewPixelX;
                      const maxLeft = Math.max(8, 52 + seekBarWidth - previewW);
                      const leftPos = Math.min(maxLeft, Math.max(8, trackCenterX - previewW / 2));
                      return (
                        <View
                          pointerEvents="none"
                          style={[styles.seekPreviewPopup, { left: leftPos }]}
                        >
                          {activePreviewCue ? (
                            Platform.OS === 'web' ? (
                              React.createElement('div', {
                                style: {
                                  width: `${previewW}px`,
                                  height: `${previewH}px`,
                                  backgroundImage: `url("${activePreviewCue.spriteUrl}")`,
                                  backgroundPosition: `-${activePreviewCue.x}px -${activePreviewCue.y}px`,
                                  backgroundRepeat: 'no-repeat',
                                  backgroundColor: '#0B0D14',
                                },
                              })
                            ) : (
                              <View
                                style={{
                                  width: previewW,
                                  height: previewH,
                                  overflow: 'hidden',
                                  backgroundColor: '#0B0D14',
                                }}
                              >
                                <Image
                                  source={{
                                    uri: activePreviewCue.spriteUrl,
                                    headers: effectiveStreamHeaders,
                                  }}
                                  onLoad={(ev) => {
                                    const src = ev.nativeEvent?.source;
                                    if (src?.width && src?.height) {
                                      setSpriteSizes((prev) =>
                                        prev[activePreviewCue.spriteUrl]?.w === src.width
                                          ? prev
                                          : {
                                              ...prev,
                                              [activePreviewCue.spriteUrl]: {
                                                w: src.width,
                                                h: src.height,
                                              },
                                            }
                                      );
                                    }
                                  }}
                                  style={{
                                    position: 'absolute',
                                    left: -activePreviewCue.x,
                                    top: -activePreviewCue.y,
                                    width:
                                      spriteSizes[activePreviewCue.spriteUrl]?.w ||
                                      activePreviewCue.w * 10,
                                    height:
                                      spriteSizes[activePreviewCue.spriteUrl]?.h ||
                                      activePreviewCue.h * 10,
                                  }}
                                />
                              </View>
                            )
                          ) : null}
                          <View style={styles.seekPreviewTimeBadge}>
                            <Text style={styles.seekPreviewTimeText}>
                              {formatTime(previewTimeSec)}
                            </Text>
                          </View>
                        </View>
                      );
                    })()
                  ) : null}

                  {currentStreamUri ? (
                    <View style={styles.timelineRow}>
                      <Text style={styles.timeLabel}>{formatTime(currentTimeSec)}</Text>
                      <View
                        style={styles.seekTrackHitbox}
                        onLayout={(e) =>
                          setSeekBarWidth(Math.max(1, e.nativeEvent.layout.width))
                        }
                        onStartShouldSetResponder={() => true}
                        onMoveShouldSetResponder={() => true}
                        onResponderGrant={(e) => {
                          e.stopPropagation?.();
                          if (durationSec <= 0) return;
                          const { ratio, clampedX } = computeSeekPosition(e);
                          setIsDraggingSeek(true);
                          setPreviewPixelX(clampedX);
                          setPreviewTimeSec(ratio * durationSec);
                        }}
                        onResponderMove={(e) => {
                          e.stopPropagation?.();
                          if (durationSec <= 0) return;
                          const { ratio, clampedX } = computeSeekPosition(e);
                          setPreviewPixelX(clampedX);
                          setPreviewTimeSec(ratio * durationSec);
                        }}
                        onResponderRelease={(e) => {
                          e.stopPropagation?.();
                          if (durationSec > 0) {
                            const { ratio } = computeSeekPosition(e);
                            commitSeekAtRatio(ratio);
                          }
                          setIsDraggingSeek(false);
                          setPreviewTimeSec(null);
                        }}
                        onResponderTerminate={() => {
                          setIsDraggingSeek(false);
                          setPreviewTimeSec(null);
                        }}
                        {...(Platform.OS === 'web'
                          ? ({
                              onMouseDown: (e: any) => {
                                e.stopPropagation?.();
                                if (durationSec <= 0) return;
                                webDragCleanupRef.current?.();
                                const targetEl = e.currentTarget as any;
                                const rect = targetEl?.getBoundingClientRect?.();
                                if (!rect || rect.width <= 0) return;

                                const computeAtClientX = (cx: number) => {
                                  const clampedX = Math.min(rect.width, Math.max(0, cx - rect.left));
                                  const ratio = clampedX / Math.max(1, rect.width);
                                  return { clampedX, ratio };
                                };

                                const startPos = computeAtClientX(e.clientX ?? e.nativeEvent?.clientX ?? rect.left);
                                setIsDraggingSeek(true);
                                setPreviewPixelX(startPos.clampedX);
                                setPreviewTimeSec(startPos.ratio * durationSec);

                                const onWinMove = (ev: MouseEvent) => {
                                  const pos = computeAtClientX(ev.clientX);
                                  setPreviewPixelX(pos.clampedX);
                                  setPreviewTimeSec(pos.ratio * durationSec);
                                };
                                const cleanup = () => {
                                  window.removeEventListener('mousemove', onWinMove);
                                  window.removeEventListener('mouseup', onWinUp);
                                  webDragCleanupRef.current = null;
                                };
                                const onWinUp = (ev: MouseEvent) => {
                                  cleanup();
                                  const pos = computeAtClientX(ev.clientX);
                                  commitSeekAtRatio(pos.ratio);
                                  setIsDraggingSeek(false);
                                  setPreviewTimeSec(null);
                                };

                                webDragCleanupRef.current = cleanup;
                                window.addEventListener('mousemove', onWinMove);
                                window.addEventListener('mouseup', onWinUp);
                              },
                            } as any)
                          : {})}
                      >
                        <View pointerEvents="none" style={styles.seekTrackBg}>
                          <View
                            style={[styles.seekTrackFill, { width: `${progressRatio * 100}%` }]}
                          />
                        </View>
                      </View>
                      <TouchableOpacity
                        activeOpacity={0.7}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          setShowRemainingTime((v) => !v);
                        }}
                      >
                        <Text style={styles.timeLabel}>
                          {showRemainingTime
                            ? `-${formatTime(Math.max(0, durationSec - currentTimeSec))}`
                            : formatTime(durationSec)}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ) : null}

                  {renderActionPills()}
                </View>
              </View>
            )}
          </Pressable>
        )}

        {/* Compact on-tap card when user clicks the ✂ -MM:SS pill (NEVER auto-opens or auto-switches) */}
        {censorshipInfo.cutDiffSec > 5 &&
          censorshipBannerOpen &&
          !screenLocked &&
          !isEmbedMode &&
          activeDrawer === 'none' && (
            <View
              style={[
                styles.censorshipCard,
                {
                  top: controlsVisible ? 68 : 16,
                  left: androidLandPadLeft,
                  right: androidLandPadRight,
                },
              ]}
            >
              <View style={styles.censorshipHeaderRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.censorshipTitle}>
                    ✂ -{formatTime(censorshipInfo.cutDiffSec)} ({formatTime(censorshipInfo.effectiveActiveDur)} / {formatTime(censorshipInfo.uncutReferenceSec)})
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.censorshipCloseBtn}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    if (censorshipTimerRef.current) {
                      clearTimeout(censorshipTimerRef.current);
                      censorshipTimerRef.current = null;
                    }
                    setCensorshipBannerOpen(false);
                  }}
                >
                  <Text style={styles.censorshipCloseText}>✕</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.censorshipActionsRow}>
                {censorshipInfo.uncutDubOpt && (
                  <TouchableOpacity
                    style={[styles.censorshipBtn, styles.censorshipBtnDub]}
                    onPress={(e) => {
                      e.stopPropagation?.();
                      setCensorshipBannerOpen(false);
                      setDubPeekBookmark(null);
                      handleSelectRuVoiceRef.current?.(censorshipInfo.uncutDubOpt!, true, true);
                    }}
                  >
                    <Text style={styles.censorshipBtnText}>
                      🎙 {censorshipInfo.uncutDubOpt.studio}
                    </Text>
                  </TouchableOpacity>
                )}
                {censorshipInfo.bestUncutJpKind && (
                  <>
                    <TouchableOpacity
                      style={[styles.censorshipBtn, styles.censorshipBtnAccent]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        handlePeekUncutScene(true);
                      }}
                    >
                      <Text style={styles.censorshipBtnText}>
                        ✂ JP + сабы
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.censorshipBtn}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        handlePeekUncutScene(false);
                      }}
                    >
                      <Text style={styles.censorshipBtnText}>🇯🇵 Вся серия JP</Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>
            </View>
          )}

        {/* Floating Return-to-Dub Pill while peeking an uncut scene in JP + RU subs */}
        {dubPeekBookmark && !screenLocked && activeDrawer === 'none' && (() => {
          const remSec = Math.max(0, Math.ceil(dubPeekBookmark.peekEndSec - currentTimeSec));
          return (
            <View
              style={[
                styles.peekReturnWrap,
                {
                  top: controlsVisible ? 68 : 16,
                  right: androidLandPadRight,
                },
              ]}
            >
              <TouchableOpacity
                style={styles.peekReturnBtn}
                onPress={(e) => {
                  e.stopPropagation?.();
                  handleReturnFromPeekToDub();
                }}
              >
                <Text style={styles.peekReturnText}>
                  {dubPeekBookmark.autoReturn && remSec > 0
                    ? `↩ В дубляж (${formatTime(dubPeekBookmark.returnTimeSec)}) · авто ${formatTime(remSec)}`
                    : `↩ В дубляж ${dubPeekBookmark.studioLabel} (${formatTime(dubPeekBookmark.returnTimeSec)})`}
                </Text>
              </TouchableOpacity>
              {dubPeekBookmark.autoReturn && (
                <TouchableOpacity
                  style={styles.peekDismissBtn}
                  hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    setDubPeekBookmark((prev) => (prev ? { ...prev, autoReturn: false } : null));
                  }}
                >
                  <Text style={styles.peekStopAutoText}>Стоп авто</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.peekDismissBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                onPress={(e) => {
                  e.stopPropagation?.();
                  setDubPeekBookmark(null);
                }}
              >
                <Text style={styles.peekReturnText}>✕</Text>
              </TouchableOpacity>
            </View>
          );
        })()}

        {/* Now Playing OP/ED Card (auto-shows ONCE per unique song ID, reopen anytime via ♪ chip after CC Сабы) */}
        {activeThemeSong && nowPlayingPopupVisible && !screenLocked && !isEmbedMode && (
          <View
            style={[
              styles.nowPlayingWrap,
              {
                left: androidLandPadLeft,
                bottom: controlsVisible
                  ? 112
                  : activeSubtitleText && subtitlesEnabled
                  ? 106
                  : 24,
              },
            ]}
          >
            <TouchableOpacity
              activeOpacity={0.9}
              style={styles.nowPlayingCard}
              onPress={(e) => {
                e.stopPropagation?.();
                if (nowPlayingTimerRef.current) {
                  clearTimeout(nowPlayingTimerRef.current);
                  nowPlayingTimerRef.current = null;
                }
                setNowPlayingExpanded((v) => !v);
              }}
            >
              <Text style={styles.nowPlayingKicker}>
                Сейчас играет · {activeThemeSong.type.toUpperCase()}
              </Text>
              <View style={styles.nowPlayingRow}>
                {nowPlayingCover || anime?.posterUrl ? (
                  <Image
                    source={{ uri: nowPlayingCover || anime?.posterUrl }}
                    style={styles.nowPlayingCover}
                  />
                ) : (
                  <View style={[styles.nowPlayingCover, styles.nowPlayingCoverFallback]}>
                    <Text style={styles.nowPlayingNote}>♪</Text>
                  </View>
                )}
                <View style={styles.nowPlayingMeta}>
                  <Text numberOfLines={1} style={styles.nowPlayingTitle}>
                    {activeThemeSong.title}
                  </Text>
                  {activeThemeSong.artist ? (
                    <Text numberOfLines={1} style={styles.nowPlayingArtist}>
                      {activeThemeSong.artist}
                    </Text>
                  ) : null}
                </View>
              </View>
              {nowPlayingExpanded && (() => {
                const isYmChecking = ymStatus.trackId === activeThemeSong.id && ymStatus.loading;
                const ymNotFound = ymStatus.trackId === activeThemeSong.id && !ymStatus.loading && !ymStatus.found;
                const ymUrl = ymStatus.trackId === activeThemeSong.id ? ymStatus.url : null;
                const isSaved = savedTracks.some((t) => t.id === activeThemeSong.id);
                const spotifyLink =
                  activeThemeSong.spotifyUrl ||
                  `https://open.spotify.com/search/${encodeURIComponent(
                    `${activeThemeSong.artist} ${activeThemeSong.title}`.trim()
                  )}`;
                return (
                  <View style={styles.nowPlayingActions}>
                    <TouchableOpacity
                      disabled={isYmChecking || ymNotFound}
                      style={[
                        styles.nowPlayingBtn,
                        ymNotFound && styles.nowPlayingBtnMissing,
                      ]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        if (ymUrl) {
                          openYandexMusicTrack(ymUrl, activeThemeSong.artist, activeThemeSong.title);
                        }
                      }}
                    >
                      <Text
                        style={[
                          styles.nowPlayingBtnText,
                          ymNotFound && styles.nowPlayingBtnMissingText,
                        ]}
                      >
                        {isYmChecking
                          ? 'ЯМ…'
                          : ymNotFound
                          ? 'Нет в ЯМ'
                          : 'Яндекс Музыка'}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.nowPlayingBtn, styles.nowPlayingBtnSpotify]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        openSpotifyTrack(
                          activeThemeSong.spotifyUrl,
                          activeThemeSong.artist,
                          activeThemeSong.title
                        );
                      }}
                    >
                      <Text style={styles.nowPlayingBtnText}>Spotify</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.nowPlayingBtn,
                        isSaved && styles.nowPlayingBtnSaved,
                      ]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        if (!anime || !onToggleSavedTrack) return;
                        onToggleSavedTrack({
                          id: activeThemeSong.id,
                          title: activeThemeSong.title,
                          artist: activeThemeSong.artist,
                          type: activeThemeSong.type,
                          index: activeThemeSong.index,
                          coverUrl: nowPlayingCover || anime.posterUrl || undefined,
                          spotifyUrl: activeThemeSong.spotifyUrl,
                          yandexUrl: ymNotFound ? null : ymUrl || undefined,
                          animeMalId: anime.malId,
                          animeTitle: anime.titleRu,
                          episode,
                          addedAt: Date.now(),
                        });
                      }}
                    >
                      <Text style={styles.nowPlayingBtnText}>
                        {isSaved ? '✓ Сохранено' : 'Сохранить'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })()}
            </TouchableOpacity>
          </View>
        )}

        {/* Screen Lock Overlay (blocks accidental taps, unlock pill slightly below center) */}
        {screenLocked && (
          <Pressable
            style={styles.lockScreenOverlay}
            onPress={toggleUnlockHint}
          >
            {unlockHintVisible && (
              <TouchableOpacity
                style={[
                  styles.unlockBtn,
                  { bottom: activeSubtitleText && subtitlesEnabled ? 108 : 44 },
                ]}
                activeOpacity={0.85}
                onPress={(e) => {
                  e.stopPropagation?.();
                  if (unlockHintTimerRef.current) {
                    clearTimeout(unlockHintTimerRef.current);
                    unlockHintTimerRef.current = null;
                  }
                  setScreenLocked(false);
                  setUnlockHintVisible(false);
                  setControlsVisible(true);
                }}
              >
                <View style={styles.lockOpenWrap}>
                  <View style={styles.lockOpenShackle}>
                    <View style={styles.lockOpenCutout} />
                  </View>
                  <View style={[styles.lockGlyphBody, styles.lockGlyphBodyUnlock]}>
                    <View style={[styles.lockGlyphDot, styles.lockGlyphDotUnlock]} />
                  </View>
                </View>
                <Text style={styles.unlockBtnText}>Разблокировать</Text>
              </TouchableOpacity>
            )}
          </Pressable>
        )}

        {/* Subtitles & Timing Offset Drawer */}
        {activeDrawer === 'subtitles' && (
          <View style={styles.drawer}>
            <View style={styles.drawerHeader}>
              <Text style={styles.drawerTitle}>Русские субтитры и синхронизация</Text>
              <TouchableOpacity onPress={() => setActiveDrawer('none')}>
                <Text style={styles.drawerClose}>Закрыть ✕</Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.drawerScroll}>
              <View style={styles.drawerRowWrap}>
                <TouchableOpacity
                  style={[styles.chipBtn, subtitlesEnabled && styles.chipBtnSelected]}
                  onPress={() => {
                    if (!selectedSubId && displayedSubtitleTracks.length > 0) {
                      setSelectedSubId(displayedSubtitleTracks[0].id);
                    }
                    subsEnabledPrefRef.current = true;
                    setSubtitlesEnabled(true);
                    if (anime) {
                      savePreferredSubtitlesEnabledForAnime(anime.malId, true).catch(() => {});
                    }
                  }}
                >
                  <Text style={styles.chipBtnText}>Включить</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.chipBtn, !subtitlesEnabled && styles.chipBtnSelected]}
                  onPress={() => {
                    subsEnabledPrefRef.current = false;
                    setSubtitlesEnabled(false);
                    if (anime) {
                      savePreferredSubtitlesEnabledForAnime(anime.malId, false).catch(() => {});
                    }
                  }}
                >
                  <Text style={styles.chipBtnText}>Выключить</Text>
                </TouchableOpacity>

                {displayedSubtitleTracks.map((t) => {
                  const active = subtitlesEnabled && selectedSubId === t.id;
                  return (
                    <TouchableOpacity
                      key={t.id}
                      style={[styles.chipBtn, active && styles.chipBtnSelected]}
                      onPress={() => {
                        setSelectedSubId(t.id);
                        subsEnabledPrefRef.current = true;
                        setSubtitlesEnabled(true);
                        if (anime) {
                          savePreferredSubtitlesEnabledForAnime(anime.malId, true).catch(() => {});
                        }
                      }}
                    >
                      <Text style={styles.chipBtnText}>{t.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {subLoadStatus ? <Text style={styles.subStatusText}>{subLoadStatus}</Text> : null}

              <TouchableOpacity
                style={[styles.uploadFileBtn, { marginTop: 8, borderColor: COLORS.accent }]}
                disabled={translatingSubs}
                onPress={handleAutoTranslateEnToRu}
              >
                <Text style={styles.uploadFileBtnText}>
                  {translatingSubs
                    ? '⏳ Переводим EN→RU...'
                    : referenceCues.length > 0
                    ? `🌐 Перевести EN → RU (${referenceCues.length} фраз)`
                    : '🌐 Перевести EN → RU (автопоиск EN сабов)'}
                </Text>
              </TouchableOpacity>

              <Text style={styles.sectionLabel}>
                Сдвиг тайминга: {subtitleOffsetSec > 0 ? `+${subtitleOffsetSec}` : subtitleOffsetSec}{' '}
                сек{' '}
                {subtitleOffsetSec < 0
                  ? '(сабы раньше)'
                  : subtitleOffsetSec > 0
                  ? '(сабы позже)'
                  : '(норма)'}
              </Text>
              <View style={styles.drawerRowWrap}>
                <TouchableOpacity
                  style={styles.syncBtn}
                  onPress={() => handleAdjustSubtitleOffset(-2.0)}
                >
                  <Text style={styles.syncBtnText}>-2.0с</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.syncBtn, styles.syncBtnPrimary]}
                  onPress={() => handleAdjustSubtitleOffset(-0.5)}
                >
                  <Text style={styles.syncBtnText}>⏪ -0.5с (раньше)</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.syncBtn}
                  onPress={() => handleAdjustSubtitleOffset(0, true)}
                >
                  <Text style={styles.syncBtnText}>0.0с</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.syncBtn, styles.syncBtnPrimary]}
                  onPress={() => handleAdjustSubtitleOffset(0.5)}
                >
                  <Text style={styles.syncBtnText}>+0.5с (позже) ⏩</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.syncBtn}
                  onPress={() => handleAdjustSubtitleOffset(2.0)}
                >
                  <Text style={styles.syncBtnText}>+2.0с</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.sectionLabel}>Размер шрифта субтитров</Text>
              <View style={styles.drawerRowWrap}>
                {[
                  { label: 'Мелкий', size: 15 },
                  { label: 'Средний', size: 18 },
                  { label: 'Крупный', size: 22 },
                ].map((opt) => (
                  <TouchableOpacity
                    key={opt.size}
                    style={[
                      styles.chipBtn,
                      subtitleFontSize === opt.size && styles.chipBtnSelected,
                    ]}
                    onPress={() => setSubtitleFontSize(opt.size)}
                  >
                    <Text style={styles.chipBtnText}>{opt.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={styles.sectionLabel}>
                Автопоиск русских субтитров (OpenSubtitles → SubDL → Animetosho → Fansubs.ru)
              </Text>
              <TouchableOpacity
                style={styles.uploadFileBtn}
                disabled={openSubSearching}
                onPress={async () => {
                  if (!anime) return;
                  try {
                    setOpenSubSearching(true);
                    setSubLoadStatus('Поиск русских субтитров по источникам...');
                    const q = anime.titleEn || anime.titleRomaji || anime.titleRu;
                    const res = await searchSubtitlesWaterfall({
                      apiKey: openSubtitlesApiKey,
                      malId: anime.malId,
                      query: q,
                      titleEn: anime.titleEn,
                      titleRomaji: anime.titleRomaji,
                      titleRu: anime.titleRu,
                      episode,
                      serverUrl,
                      language: 'ru',
                    });
                    setOpenSubResults(res.results);
                    const provLabels: Record<SubtitleProvider, string> = {
                      opensubtitles: 'OpenSubtitles',
                      subdl: 'SubDL',
                      animetosho: 'Animetosho',
                      fansubs: 'Fansubs.ru',
                    };
                    const provName = res.provider ? provLabels[res.provider] : 'источникам';
                    setSubLoadStatus(
                      res.results.length > 0
                        ? `Найдено в ${provName}: ${res.results.length}. Нажмите на нужный релиз ниже:`
                        : `По запросу «${q}» (эп. ${episode}) ни в одном источнике сабы не найдены.`
                    );
                  } catch (err: any) {
                    setSubLoadStatus(err?.message || 'Ошибка поиска субтитров');
                  } finally {
                    setOpenSubSearching(false);
                  }
                }}
              >
                <Text style={styles.uploadFileBtnText}>
                  {openSubSearching
                    ? '⏳ Ищем по источникам...'
                    : `🔍 Найти RU сабы к серии ${episode}`}
                </Text>
              </TouchableOpacity>

              {openSubResults.length > 0 && (
                <View style={{ gap: 6, marginBottom: 10 }}>
                  {openSubResults.slice(0, 6).map((resItem) => (
                    <TouchableOpacity
                      key={resItem.id}
                      style={styles.chipBtn}
                      onPress={async () => {
                        try {
                          setSubLoadStatus(`Скачиваем ${resItem.fileName} в кэш...`);
                          const dl = await downloadOpenSubtitleFile({
                            apiKey: openSubtitlesApiKey,
                            fileId: resItem.fileId,
                            fileName: resItem.fileName,
                            directDownloadUrl: resItem.directDownloadUrl,
                          });
                          const newTrack: SubtitleTrack = {
                            id: `opensub-${resItem.fileId}`,
                            lang: 'ru',
                            label: `OS: ${resItem.release.slice(0, 32)}`,
                            format: resItem.formatHint || detectSubtitleFormat(resItem.fileName),
                            rawContent: dl.rawContent,
                          };
                          setSubtitleTracks((prev) => [
                            newTrack,
                            ...prev.filter((p) => p.id !== newTrack.id),
                          ]);
                          setSelectedSubId(newTrack.id);
                          setSubtitlesEnabled(true);
                        } catch (err: any) {
                          setSubLoadStatus(err?.message || 'Ошибка скачивания субтитров');
                        }
                      }}
                    >
                      <Text style={styles.chipBtnText}>
                        ⬇ {resItem.release} ({resItem.downloadCount} скач.)
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}

              <Text style={styles.sectionLabel}>
                Подгрузить внешние русские сабы (.SRT / .ASS / .VTT — работает и поверх YouTube!)
              </Text>
              <TouchableOpacity style={styles.uploadFileBtn} onPress={handlePickLocalSubtitleFile}>
                <Text style={styles.uploadFileBtnText}>📂 Выбрать файл .srt / .ass с телефона</Text>
              </TouchableOpacity>

              <View style={styles.inlineInputRow}>
                <TextInput
                  value={customSubUrl}
                  onChangeText={setCustomSubUrl}
                  placeholder="https://.../ep1_ru.ass / .srt / .vtt"
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.inlineInput}
                  autoCapitalize="none"
                />
                <TouchableOpacity style={styles.inlineAddBtn} onPress={handleAddSubtitleUrl}>
                  <Text style={styles.inlineAddBtnText}>Загрузить</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.sectionLabel}>
                Резерв: YummyAnime (плеер со встроенными RU субтитрами)
              </Text>
              <TouchableOpacity
                style={styles.uploadFileBtn}
                disabled={yummySearching}
                onPress={async () => {
                  if (!anime) return;
                  try {
                    setYummySearching(true);
                    setSubLoadStatus('Ищем плееры с RU субтитрами на YummyAnime...');
                    const found = await resolveYummyAnimeSubPlayers({
                      malId: anime.malId,
                      episode,
                      titleRu: anime.titleRu,
                      titleEn: anime.titleEn,
                      titleRomaji: anime.titleRomaji,
                      serverUrl,
                    });
                    setYummyPlayers(found);
                    setSubLoadStatus(
                      found.length > 0
                        ? `Найдено плееров на YummyAnime: ${found.length}. Выберите ниже:`
                        : 'На YummyAnime плееры с субтитрами для этой серии не найдены.'
                    );
                  } catch {
                    setSubLoadStatus('Не удалось получить плееры YummyAnime');
                  } finally {
                    setYummySearching(false);
                  }
                }}
              >
                <Text style={styles.uploadFileBtnText}>
                  {yummySearching
                    ? '⏳ Ищем на YummyAnime...'
                    : `🎬 Найти на YummyAnime (серия ${episode})`}
                </Text>
              </TouchableOpacity>

              {yummyPlayers.length > 0 && (
                <View style={{ gap: 6, marginBottom: 10 }}>
                  {yummyPlayers.slice(0, 6).map((yp) => (
                    <TouchableOpacity
                      key={yp.id}
                      style={styles.chipBtn}
                      onPress={() => {
                        if (!anime) return;
                        const embedSource: EpisodeSource = {
                          malId: anime.malId,
                          episode,
                          title: `${anime.titleRu} — Серия ${episode}`,
                          tracks: {
                            JP: [
                              {
                                quality: '720p',
                                url: yp.embedUrl,
                                type: 'embed',
                                headers: { Referer: 'https://old.yummyani.me/' },
                              },
                            ],
                          },
                          subtitles: [],
                          headers: { Referer: 'https://old.yummyani.me/' },
                          sourceLabel: `YummyAnime • ${yp.dubbing}`,
                        };
                        currentSourceRef.current = embedSource;
                        setActiveSource(embedSource);
                        setSelectedAudio('JP');
                        setActiveDrawer('none');
                      }}
                    >
                      <Text style={styles.chipBtnText}>
                        ▶ {yp.dubbing} ({yp.player})
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </ScrollView>
          </View>
        )}

        {/* Episode List Drawer */}
        {activeDrawer === 'episodes' && (
          <View style={styles.drawer}>
            <View style={styles.drawerHeader}>
              <Text style={styles.drawerTitle}>
                {groupedSeasons.length >= 2 && seasonInfo
                  ? `Сезон ${seasonInfo.currentSeasonNumber} · Выбор серии (${unifiedTotalEpisodes})`
                  : `Выбор серии (${unifiedTotalEpisodes})`}
              </Text>
              <TouchableOpacity onPress={() => setActiveDrawer('none')}>
                <Text style={styles.drawerClose}>Закрыть ✕</Text>
              </TouchableOpacity>
            </View>
            {seasonList.length >= 2 && onAdvanceToNextSeason && seasonInfo && groupedSeasons.length >= 2 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.seasonDrawerRow}
                style={styles.seasonDrawerScroll}
              >
                {groupedSeasons.map((group) => {
                  const isCurrentSeason = group.parts.some((p) => p.malId === anime?.malId);
                  return (
                    <TouchableOpacity
                      key={`player-season-g-${group.primaryNode.malId}`}
                      style={[
                        styles.seasonDrawerChip,
                        isCurrentSeason && styles.seasonDrawerChipActive,
                      ]}
                      disabled={isCurrentSeason}
                      onPress={() => {
                        setActiveDrawer('none');
                        setResumePositionSec(0);
                        setCurrentTimeSec(0);
                        lastSavedSecRef.current = 0;
                        setPlaying(true);
                        onAdvanceToNextSeason(
                          group.primaryNode.malId,
                          group.seasonNumber,
                          seasonInfo,
                          group.primaryNode
                        );
                      }}
                    >
                      <Text
                        style={[
                          styles.seasonDrawerChipText,
                          isCurrentSeason && styles.seasonDrawerChipTextActive,
                        ]}
                      >
                        Сезон {group.seasonNumber}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            )}
            {totalEpisodes > 120 && !unifiedDrawerEpisodes && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.seasonDrawerRow}
                style={styles.seasonDrawerScroll}
              >
                {Array.from(
                  { length: Math.ceil(totalEpisodes / 100) },
                  (_, rIdx) => {
                    const fromEp = rIdx * 100 + 1;
                    const toEp = Math.min(totalEpisodes, (rIdx + 1) * 100);
                    const maxIdx = Math.max(0, Math.ceil(totalEpisodes / 100) - 1);
                    const activeRng = rIdx === Math.min(epDrawerRangeIdx, maxIdx);
                    return (
                      <TouchableOpacity
                        key={`pl-rng-${fromEp}`}
                        style={[
                          styles.seasonDrawerChip,
                          activeRng && styles.seasonDrawerChipActive,
                        ]}
                        onPress={() => setEpDrawerRangeIdx(rIdx)}
                      >
                        <Text
                          style={[
                            styles.seasonDrawerChipText,
                            activeRng && styles.seasonDrawerChipTextActive,
                          ]}
                        >
                          {fromEp}–{toEp}
                        </Text>
                      </TouchableOpacity>
                    );
                  }
                )}
              </ScrollView>
            )}
            <ScrollView style={styles.drawerScroll}>
              <View style={styles.epDrawerGrid}>
                {unifiedDrawerEpisodes && unifiedTotalEpisodes <= 120
                  ? unifiedDrawerEpisodes.map((entry) => {
                      const active = entry.isCurrentPart && entry.localEp === episode;
                      const isFiller = entry.isCurrentPart && fillerSet.has(entry.localEp);
                      return (
                        <TouchableOpacity
                          key={`pl-u-${entry.part.malId}-${entry.localEp}`}
                          style={[
                            styles.epDrawerItem,
                            isFiller && styles.epDrawerItemFiller,
                            active && styles.epDrawerItemActive,
                          ]}
                          onPress={() => {
                            setActiveDrawer('none');
                            if (entry.isCurrentPart) {
                              if (entry.localEp !== episode) onChangeEpisode(entry.localEp);
                            } else if (onAdvanceToNextSeason && seasonInfo && currentSeasonGroup) {
                              setResumePositionSec(0);
                              setCurrentTimeSec(0);
                              lastSavedSecRef.current = 0;
                              setPlaying(true);
                              onAdvanceToNextSeason(
                                entry.part.malId,
                                currentSeasonGroup.seasonNumber,
                                seasonInfo,
                                entry.part,
                                entry.localEp
                              );
                            }
                          }}
                        >
                          <View style={styles.epDrawerItemRow}>
                            <Text
                              style={[
                                styles.epDrawerItemText,
                                active && styles.epDrawerItemTextActive,
                              ]}
                            >
                              Серия {entry.globalEp}
                            </Text>
                            {isFiller && (
                              <View style={styles.epFillerMiniBadge}>
                                <Text style={styles.epFillerMiniBadgeText}>F</Text>
                              </View>
                            )}
                          </View>
                        </TouchableOpacity>
                      );
                    })
                  : (() => {
                      const maxIdx = Math.max(0, Math.ceil(totalEpisodes / 100) - 1);
                      const safeIdx = totalEpisodes > 120 ? Math.min(epDrawerRangeIdx, maxIdx) : 0;
                      const fromEp = totalEpisodes > 120 ? safeIdx * 100 + 1 : 1;
                      const toEp =
                        totalEpisodes > 120
                          ? Math.min(totalEpisodes, (safeIdx + 1) * 100)
                          : totalEpisodes;
                      const count = Math.max(0, toEp - fromEp + 1);
                      return Array.from({ length: count }, (_, i) => fromEp + i);
                    })().map((epNum) => {
                      const active = epNum === episode;
                      const isFiller = fillerSet.has(epNum);
                      return (
                        <TouchableOpacity
                          key={epNum}
                          style={[
                            styles.epDrawerItem,
                            isFiller && styles.epDrawerItemFiller,
                            active && styles.epDrawerItemActive,
                          ]}
                          onPress={() => {
                            setActiveDrawer('none');
                            if (epNum !== episode) onChangeEpisode(epNum);
                          }}
                        >
                          <View style={styles.epDrawerItemRow}>
                            <Text
                              style={[
                                styles.epDrawerItemText,
                                active && styles.epDrawerItemTextActive,
                              ]}
                            >
                              Серия {epNum}
                            </Text>
                            {isFiller && (
                              <View style={styles.epFillerMiniBadge}>
                                <Text style={styles.epFillerMiniBadgeText}>F</Text>
                              </View>
                            )}
                          </View>
                        </TouchableOpacity>
                      );
                    })}
              </View>
            </ScrollView>
          </View>
        )}

        {/* Unified Voiceover & Audio Drawer: RU Dub -> EN Dub -> JP Orig -> Other RU Voices */}
        {activeDrawer === 'ru_voice' && (() => {
          const ruDubOptions = ruVoiceOptions.filter((o) => !o.isOriginalJp && o.isDub);
          const ruOtherOptions = ruVoiceOptions.filter((o) => !o.isOriginalJp && !o.isDub);
          const jpCvhOpt = ruVoiceOptions.find((o) => o.isOriginalJp && o.jpSourceKind === 'cvh');
          const jpAoOpt = ruVoiceOptions.find((o) => o.isOriginalJp && o.jpSourceKind === 'animeon');
          const jpKodikSubOpt = ruVoiceOptions.find(
            (o) => o.isOriginalJp && o.jpSourceKind === 'kodik_sub'
          );
          const hasEn = availableAudioKeys.includes('EN');
          const hasJp = availableAudioKeys.includes('JP');
          const aoFallbackOpt =
            Platform.OS !== 'web' && animeonLoggedIn
              ? ruVoiceOptions.find((o) => Boolean(o.aoTrackName && o.aoPageUrl))
              : undefined;
          const refDurDrawer = censorshipInfo.uncutReferenceSec;
          const cutDiffDrawer = censorshipInfo.cutDiffSec;

          return (
            <View style={styles.drawer}>
              <View style={styles.drawerHeader}>
                <Text style={styles.drawerTitle}>
                  🎙 Озвучка • Серия {displayEpNumber}
                </Text>
                <TouchableOpacity onPress={() => setActiveDrawer('none')}>
                  <Text style={styles.drawerClose}>Закрыть ✕</Text>
                </TouchableOpacity>
              </View>
              <ScrollView style={styles.drawerScroll}>
                {aoFallbackOpt && (
                  <View style={styles.aoStatusBar}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.aoStatusBarTitle}>
                        ⚡ AnimeOn 2.0 (резерв 1080p)
                      </Text>
                      <Text style={styles.aoStatusBarSub}>
                        {aoResolved
                          ? 'Поток готов • переключение мгновенное'
                          : aoResolving
                          ? aoStatusText || 'Подключаем AnimeOn 2.0…'
                          : 'Включается только если нет 1080p в AniLibria / CVH'}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={[styles.aoStatusBtn, styles.aoStatusBtnAccent]}
                      onPress={() => {
                        setActiveDrawer('none');
                        const curReqManual = aoSnifferReqRef.current;
                        setAoSnifferReq({
                          pageUrl: aoFallbackOpt.aoPageUrl!,
                          trackName: aoFallbackOpt.aoTrackName!,
                          fallbackOption: aoFallbackOpt,
                          active: true,
                          expanded: true,
                          requestKey:
                            curReqManual && curReqManual.pageUrl === aoFallbackOpt.aoPageUrl
                              ? curReqManual.requestKey
                              : Date.now(),
                        });
                      }}
                    >
                      <Text style={styles.aoStatusBtnText}>Окно</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {/* Compact bar shown ONLY when the active stream is shorter than full length */}
                {censorshipInfo.isRuVoicePlaying && cutDiffDrawer > 5 && (() => {
                  const hasJpOrSub = Boolean(censorshipInfo.bestUncutJpKind);
                  const hasUncutDub = Boolean(censorshipInfo.uncutDubOpt);
                  return (
                    <View style={[styles.aoStatusBar, styles.censorshipDrawerBar]}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.aoStatusBarTitle}>
                          ✂ -{formatTime(cutDiffDrawer)} ({formatTime(censorshipInfo.effectiveActiveDur)} / {formatTime(refDurDrawer)})
                        </Text>
                      </View>
                      {hasUncutDub && censorshipInfo.uncutDubOpt && (
                        <TouchableOpacity
                          style={[styles.aoStatusBtn, styles.aoStatusBtnAccent]}
                          onPress={() => {
                            setActiveDrawer('none');
                            setDubPeekBookmark(null);
                            handleSelectRuVoice(censorshipInfo.uncutDubOpt!, true, true);
                          }}
                        >
                          <Text style={styles.aoStatusBtnText}>{censorshipInfo.uncutDubOpt.studio}</Text>
                        </TouchableOpacity>
                      )}
                      {hasJpOrSub && (
                        <TouchableOpacity
                          style={[styles.aoStatusBtn, !hasUncutDub && styles.aoStatusBtnAccent]}
                          onPress={() => handlePeekUncutScene(true)}
                        >
                          <Text style={styles.aoStatusBtnText}>JP + Сабы</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  );
                })()}

                {/* 1. РУССКИЙ ДУБЛЯЖ */}
                {ruDubOptions.length > 0 && (
                  <View style={styles.voiceSection}>
                    <Text style={styles.voiceSectionTitle}>★ РУССКИЙ ДУБЛЯЖ</Text>
                    <View style={styles.ruVoiceList}>
                      {ruDubOptions.map((opt) => {
                        const active =
                          (selectedAudio === 'RU' || selectedAudio === 'AO') &&
                          selectedRuVoiceId === opt.id;
                        const busy = resolvingRuStreamId === opt.id;
                        const isCvhOpt =
                          typeof opt.embedUrl === 'string' && opt.embedUrl.startsWith('cvh:');
                        const useAoLabel =
                          !isCvhOpt &&
                          Platform.OS !== 'web' &&
                          animeonLoggedIn &&
                          Boolean(opt.aoTrackName && opt.aoPageUrl);
                        const has1080 =
                          (useAoLabel || isCvhOpt || !opt.aoTrackName) &&
                          ((opt.maxHeight || 0) >= 1080 ||
                            Boolean(opt.directVariants?.some((v) => (v.height || 0) >= 1080)));
                        const hasAoMeta = Boolean(opt.aoTrackName && opt.aoPageUrl);
                        const subLabel = useAoLabel
                          ? `AnimeOn 2.0 (1080p)${opt.embedUrl ? ' • резерв Kodik' : ''}`
                          : isCvhOpt && hasAoMeta
                            ? Platform.OS === 'web'
                              ? 'CVH • AnimeOn 1080p на Android'
                              : animeonLoggedIn
                                ? 'CVH • резерв AnimeOn 1080p'
                                : 'CVH'
                            : !isCvhOpt && hasAoMeta
                              ? Platform.OS === 'web'
                                ? `${opt.player} (720p) • AnimeOn 1080p на Android`
                                : `${opt.player} (720p) • войдите в AnimeOn (1080p)`
                              : opt.player;
                        const optDur = censorshipProbe?.durationsByOptionId?.[opt.id] || 0;
                        const optIsCut =
                          optDur > 300 && refDurDrawer > 600 && refDurDrawer - optDur > 5;
                        return (
                          <TouchableOpacity
                            key={opt.id}
                            style={[styles.ruVoiceRow, styles.ruVoiceRowDub, active && styles.ruVoiceRowActive]}
                            disabled={Boolean(resolvingRuStreamId)}
                            onPress={() => handleSelectRuVoice(opt, true)}
                          >
                            <View style={styles.ruVoiceRowMeta}>
                              <Text style={styles.ruVoiceStudioText}>{opt.studio}</Text>
                              <Text style={styles.ruVoicePlayerText}>{subLabel}</Text>
                            </View>
                            <View style={styles.ruVoiceBadges}>
                              {optIsCut && (
                                <View style={styles.cutBadge}>
                                  <Text style={styles.cutBadgeText}>✂ {formatTime(optDur)}</Text>
                                </View>
                              )}
                              {has1080 && (
                                <View style={styles.hdBadge}>
                                  <Text style={styles.hdBadgeText}>1080p</Text>
                                </View>
                              )}
                              <View style={styles.dubBadge}>
                                <Text style={styles.dubBadgeText}>ДУБЛЯЖ</Text>
                              </View>
                              {busy ? (
                                <ActivityIndicator size="small" color="#FFFFFF" />
                              ) : active ? (
                                <Text style={styles.ruVoiceActiveMark}>✓</Text>
                              ) : null}
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                )}

                {/* 2. АНГЛИЙСКИЙ ДУБЛЯЖ */}
                {hasEn && (
                  <View style={styles.voiceSection}>
                    <Text style={styles.voiceSectionTitle}>🇬🇧 АНГЛИЙСКИЙ ДУБЛЯЖ</Text>
                    <TouchableOpacity
                      style={[styles.ruVoiceRow, selectedAudio === 'EN' && styles.ruVoiceRowActive]}
                      onPress={() => {
                        handleSwitchAudio('EN');
                        setActiveDrawer('none');
                      }}
                    >
                      <View style={styles.ruVoiceRowMeta}>
                        <Text style={styles.ruVoiceStudioText}>English Dub</Text>
                        <Text style={styles.ruVoicePlayerText}>Anikoto Direct</Text>
                      </View>
                      {selectedAudio === 'EN' && <Text style={styles.ruVoiceActiveMark}>✓</Text>}
                    </TouchableOpacity>
                  </View>
                )}

                {/* 3. ЯПОНСКИЙ ОРИГИНАЛ (Anikoto + CVH 1080p + AnimeOn 2.0 1080p + Kodik RU сабы) */}
                {(hasJp || Boolean(jpCvhOpt) || Boolean(jpAoOpt) || Boolean(jpKodikSubOpt)) && (
                  <View style={styles.voiceSection}>
                    <Text style={styles.voiceSectionTitle}>🇯🇵 ОРИГИНАЛ</Text>
                    <View style={styles.ruVoiceList}>
                      {hasJp && (
                        <TouchableOpacity
                          style={[styles.ruVoiceRow, selectedAudio === 'JP' && styles.ruVoiceRowActive]}
                          onPress={() => {
                            if (anime) {
                              savePreferredJpSourceForAnime(anime.malId, 'anikoto').catch(() => {});
                            }
                            handleSwitchAudio('JP');
                            setActiveDrawer('none');
                          }}
                        >
                          <View style={styles.ruVoiceRowMeta}>
                            <Text style={styles.ruVoiceStudioText}>Японский оригинал</Text>
                            <Text style={styles.ruVoicePlayerText}>Anikoto Direct</Text>
                          </View>
                          <View style={styles.ruVoiceBadges}>
                            <View style={styles.hdBadge}>
                              <Text style={styles.hdBadgeText}>1080p</Text>
                            </View>
                            {selectedAudio === 'JP' && <Text style={styles.ruVoiceActiveMark}>✓</Text>}
                          </View>
                        </TouchableOpacity>
                      )}
                      {jpCvhOpt && (
                        <TouchableOpacity
                          style={[
                            styles.ruVoiceRow,
                            selectedAudio === 'RU' && selectedRuVoiceId === jpCvhOpt.id && styles.ruVoiceRowActive,
                          ]}
                          disabled={Boolean(resolvingRuStreamId)}
                          onPress={async () => {
                            if (anime) {
                              userExplicitAudioEpRef.current = `${anime.malId}:${episode}`;
                              preferredAudioRef.current = 'JP';
                              savePreferredAudioForAnime(anime.malId, 'JP').catch(() => {});
                              savePreferredJpSourceForAnime(anime.malId, 'cvh').catch(() => {});
                            }
                            await handleSelectRuVoice(jpCvhOpt, true, false);
                          }}
                        >
                          <View style={styles.ruVoiceRowMeta}>
                            <Text style={styles.ruVoiceStudioText}>Японский оригинал</Text>
                            <Text style={styles.ruVoicePlayerText}>CVH 1080p (доступно в РФ)</Text>
                          </View>
                          <View style={styles.ruVoiceBadges}>
                            <View style={styles.hdBadge}>
                              <Text style={styles.hdBadgeText}>1080p</Text>
                            </View>
                            {resolvingRuStreamId === jpCvhOpt.id ? (
                              <ActivityIndicator size="small" color="#FFFFFF" />
                            ) : selectedAudio === 'RU' && selectedRuVoiceId === jpCvhOpt.id ? (
                              <Text style={styles.ruVoiceActiveMark}>✓</Text>
                            ) : null}
                          </View>
                        </TouchableOpacity>
                      )}
                      {jpAoOpt && (
                        <TouchableOpacity
                          style={[
                            styles.ruVoiceRow,
                            selectedAudio === 'AO' && selectedRuVoiceId === jpAoOpt.id && styles.ruVoiceRowActive,
                          ]}
                          disabled={Boolean(resolvingRuStreamId) || Platform.OS === 'web' || !animeonLoggedIn}
                          onPress={async () => {
                            if (anime) {
                              userExplicitAudioEpRef.current = `${anime.malId}:${episode}`;
                              preferredAudioRef.current = 'JP';
                              savePreferredAudioForAnime(anime.malId, 'JP').catch(() => {});
                              savePreferredJpSourceForAnime(anime.malId, 'animeon').catch(() => {});
                            }
                            await handleSelectRuVoice(jpAoOpt, true, false);
                          }}
                        >
                          <View style={styles.ruVoiceRowMeta}>
                            <Text style={styles.ruVoiceStudioText}>Японский оригинал</Text>
                            <Text style={styles.ruVoicePlayerText}>
                              {Platform.OS === 'web'
                                ? 'AnimeOn 2.0 (1080p) • только на Android'
                                : animeonLoggedIn
                                  ? 'AnimeOn 2.0 (1080p)'
                                  : 'AnimeOn 2.0 (1080p) • войдите в аккаунт'}
                            </Text>
                          </View>
                          <View style={styles.ruVoiceBadges}>
                            <View style={styles.hdBadge}>
                              <Text style={styles.hdBadgeText}>1080p</Text>
                            </View>
                            {selectedAudio === 'AO' && selectedRuVoiceId === jpAoOpt.id ? (
                              <Text style={styles.ruVoiceActiveMark}>✓</Text>
                            ) : null}
                          </View>
                        </TouchableOpacity>
                      )}
                      {jpKodikSubOpt && (
                        <TouchableOpacity
                          style={[
                            styles.ruVoiceRow,
                            selectedAudio === 'RU' && selectedRuVoiceId === jpKodikSubOpt.id && styles.ruVoiceRowActive,
                          ]}
                          disabled={Boolean(resolvingRuStreamId)}
                          onPress={async () => {
                            if (anime) {
                              userExplicitAudioEpRef.current = `${anime.malId}:${episode}`;
                              preferredAudioRef.current = 'JP';
                              savePreferredAudioForAnime(anime.malId, 'JP').catch(() => {});
                            }
                            setSubtitlesEnabled(false);
                            await handleSelectRuVoice(jpKodikSubOpt, true, false);
                          }}
                        >
                          <View style={styles.ruVoiceRowMeta}>
                            <Text style={styles.ruVoiceStudioText}>{jpKodikSubOpt.studio}</Text>
                            <Text style={styles.ruVoicePlayerText}>Kodik HLS</Text>
                          </View>
                          <View style={styles.ruVoiceBadges}>
                            {resolvingRuStreamId === jpKodikSubOpt.id ? (
                              <ActivityIndicator size="small" color="#FFFFFF" />
                            ) : selectedAudio === 'RU' && selectedRuVoiceId === jpKodikSubOpt.id ? (
                              <Text style={styles.ruVoiceActiveMark}>✓</Text>
                            ) : null}
                          </View>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                )}

                {/* 4. ДРУГИЕ РУССКИЕ ОЗВУЧКИ */}
                {(ruOtherOptions.length > 0 || ruVoiceLoading) && (
                  <View style={styles.voiceSection}>
                    <Text style={styles.voiceSectionTitle}>🇷🇺 ДРУГИЕ РУССКИЕ ОЗВУЧКИ</Text>
                    {ruVoiceLoading && ruOtherOptions.length === 0 ? (
                      <View style={styles.ruVoiceLoadingBox}>
                        <ActivityIndicator size="small" color={COLORS.accent} />
                        <Text style={styles.ruVoiceHint}>Ищем русские озвучки…</Text>
                      </View>
                    ) : (
                      <View style={styles.ruVoiceList}>
                        {ruOtherOptions.map((opt) => {
                          const active =
                            (selectedAudio === 'RU' || selectedAudio === 'AO') &&
                            selectedRuVoiceId === opt.id;
                          const busy = resolvingRuStreamId === opt.id;
                          const isCvhOpt =
                            typeof opt.embedUrl === 'string' && opt.embedUrl.startsWith('cvh:');
                          const useAoLabel =
                            !isCvhOpt &&
                            Platform.OS !== 'web' &&
                            animeonLoggedIn &&
                            Boolean(opt.aoTrackName && opt.aoPageUrl);
                          const has1080 =
                            (useAoLabel || isCvhOpt || !opt.aoTrackName) &&
                            ((opt.maxHeight || 0) >= 1080 ||
                              Boolean(opt.directVariants?.some((v) => (v.height || 0) >= 1080)));
                          const hasAoMeta = Boolean(opt.aoTrackName && opt.aoPageUrl);
                          const subLabel = useAoLabel
                            ? `AnimeOn 2.0 (1080p)${opt.embedUrl ? ' • резерв Kodik' : ''}`
                            : isCvhOpt && hasAoMeta
                              ? Platform.OS === 'web'
                                ? 'CVH • AnimeOn 1080p на Android'
                                : animeonLoggedIn
                                  ? 'CVH • резерв AnimeOn 1080p'
                                  : 'CVH'
                              : !isCvhOpt && hasAoMeta
                                ? Platform.OS === 'web'
                                  ? `${opt.player} (720p) • AnimeOn 1080p на Android`
                                  : `${opt.player} (720p) • войдите в AnimeOn (1080p)`
                                : opt.player;
                          const optDur = censorshipProbe?.durationsByOptionId?.[opt.id] || 0;
                          const optIsCut =
                            optDur > 300 && refDurDrawer > 600 && refDurDrawer - optDur > 5;
                          return (
                            <TouchableOpacity
                              key={opt.id}
                              style={[styles.ruVoiceRow, active && styles.ruVoiceRowActive]}
                              disabled={Boolean(resolvingRuStreamId)}
                              onPress={() => handleSelectRuVoice(opt, true)}
                            >
                              <View style={styles.ruVoiceRowMeta}>
                                <Text style={styles.ruVoiceStudioText}>{opt.studio}</Text>
                                <Text style={styles.ruVoicePlayerText}>{subLabel}</Text>
                              </View>
                              <View style={styles.ruVoiceBadges}>
                                {optIsCut && (
                                  <View style={styles.cutBadge}>
                                    <Text style={styles.cutBadgeText}>✂ {formatTime(optDur)}</Text>
                                  </View>
                                )}
                                {has1080 && (
                                  <View style={styles.hdBadge}>
                                    <Text style={styles.hdBadgeText}>1080p</Text>
                                  </View>
                                )}
                                {busy ? (
                                  <ActivityIndicator size="small" color="#FFFFFF" />
                                ) : active ? (
                                  <Text style={styles.ruVoiceActiveMark}>✓</Text>
                                ) : null}
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}
                  </View>
                )}

                <Text style={[styles.ruVoiceHint, { marginTop: 10 }]}>
                  Субтитры AniFlow работают независимо — настраиваются в «CC Сабы».
                </Text>
              </ScrollView>
            </View>
          );
        })()}

        {/* Source / YouTube / Direct Stream Setup Drawer */}
        {activeDrawer === 'source' && (
          <View style={styles.drawer}>
            <View style={styles.drawerHeader}>
              <Text style={styles.drawerTitle}>Источник видео • Серия {episode}</Text>
              <TouchableOpacity onPress={() => setActiveDrawer('none')}>
                <Text style={styles.drawerClose}>Закрыть ✕</Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.drawerScroll}>
              <TouchableOpacity style={styles.demoPrimaryBtn} onPress={startAnikotoAutoSniff}>
                <Text style={styles.demoPrimaryBtnText}>
                  🔍 Найти серию {episode} на Anikoto автоматически
                </Text>
              </TouchableOpacity>

              <Text style={styles.sectionLabel}>
                Вставьте прямую ссылку (.mp4 / .m3u8), ссылку на YouTube или официальный веб-embed:
              </Text>

              <View style={styles.inlineInputRow}>
                <TextInput
                  value={customJpUrl}
                  onChangeText={setCustomJpUrl}
                  placeholder="🇯🇵 JP: .mp4 / .m3u8 / youtube.com/watch?v=..."
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.inlineInput}
                  autoCapitalize="none"
                />
                <TouchableOpacity
                  style={styles.filePickMiniBtn}
                  onPress={() => handlePickLocalVideoFile('JP')}
                >
                  <Text style={styles.filePickMiniText}>📂</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.inlineInputRow}>
                <TextInput
                  value={customEnUrl}
                  onChangeText={setCustomEnUrl}
                  placeholder="🇬🇧 EN: .mp4 / .m3u8 / youtube.com/... (необязательно)"
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.inlineInput}
                  autoCapitalize="none"
                />
                <TouchableOpacity
                  style={styles.filePickMiniBtn}
                  onPress={() => handlePickLocalVideoFile('EN')}
                >
                  <Text style={styles.filePickMiniText}>📂</Text>
                </TouchableOpacity>
              </View>

              <TextInput
                value={customSourceSubUrl}
                onChangeText={setCustomSourceSubUrl}
                placeholder="RU Субтитры URL (.srt или .ass — необязательно)"
                placeholderTextColor={COLORS.textMuted}
                style={[styles.inlineInput, { marginTop: 8 }]}
                autoCapitalize="none"
              />

              <Text style={styles.sectionLabel}>
                Или привязать страницу Anikoto вручную (запомнит для всех серий):
              </Text>
              <View style={styles.inlineInputRow}>
                <TextInput
                  value={manualAnikotoUrl}
                  onChangeText={setManualAnikotoUrl}
                  placeholder="https://anikoto.cz..."
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.inlineInput}
                  autoCapitalize="none"
                />
                <TouchableOpacity
                  style={styles.inlineAddBtn}
                  onPress={async () => {
                    if (!anime) return;
                    const base = extractAnikotoBaseUrl(manualAnikotoUrl);
                    if (!base) return;
                    await saveAnikotoBaseUrl(anime.malId, base);
                    setManualAnikotoUrl('');
                    setActiveDrawer('none');
                    setSnifferStatus(`Загрузка серии ${episode}…`);
                    setSnifferUri(buildAnikotoEpisodeUrl(base, episode));
                    setSnifferOpen(true);
                  }}
                >
                  <Text style={styles.inlineAddBtnText}>Найти</Text>
                </TouchableOpacity>
              </View>

              <TouchableOpacity style={styles.saveSourceBtn} onPress={handleApplyCustomStream}>
                <Text style={styles.saveSourceBtnText}>
                  Сохранить и смотреть серию {episode}
                </Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        )}

        {/* Background / Expandable Sniffer WebView */}
        {snifferOpen && snifferUri ? (
          <>
            {!snifferExpanded && (
              <View style={styles.snifferToast}>
                <ActivityIndicator size="small" color={COLORS.accent} />
                <Text style={styles.snifferToastText} numberOfLines={1}>
                  {snifferStatus}
                </Text>
                <TouchableOpacity
                  style={styles.snifferToastBtn}
                  onPress={() => setSnifferExpanded(true)}
                >
                  <Text style={styles.snifferToastBtnText}>Открыть</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => {
                    setSnifferOpen(false);
                    setSnifferExpanded(false);
                  }}
                >
                  <Text style={styles.drawerClose}>✕</Text>
                </TouchableOpacity>
              </View>
            )}
            <View
              style={snifferExpanded ? styles.snifferOverlay : styles.snifferHidden}
              pointerEvents={snifferExpanded ? 'auto' : 'none'}
            >
              {snifferExpanded && (
                <View style={styles.snifferBar}>
                  <Text style={styles.snifferTitle} numberOfLines={1}>
                    {snifferStatus}
                  </Text>
                  <TouchableOpacity
                    style={{ marginRight: 14 }}
                    onPress={() => setSnifferExpanded(false)}
                  >
                    <Text style={styles.drawerClose}>Свернуть</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => {
                      setSnifferOpen(false);
                      setSnifferExpanded(false);
                    }}
                  >
                    <Text style={styles.drawerClose}>Закрыть ✕</Text>
                  </TouchableOpacity>
                </View>
              )}
              <EmbedSurface
                uri={snifferUri}
                headers={snifferHeaders}
                onSnifferMessage={handleSnifferMessage}
                snifferMode
              />
            </View>
          </>
        ) : null}

      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  embedLayout: {
    flex: 1,
    backgroundColor: '#000000',
    justifyContent: 'space-between',
  },
  embedCanvas: {
    flex: 1,
    position: 'relative',
  },
  videoWrapper: {
    flex: 1,
    position: 'relative',
    justifyContent: 'center',
  },
  emptyVideoPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    backgroundColor: '#07090F',
  },
  emptyVideoTitle: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
  },
  emptyVideoSub: {
    color: COLORS.textSecondary,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 18,
  },
  subtitleOverlay: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 20,
  },
  subtitleBox: {
    backgroundColor: 'rgba(0, 0, 0, 0.78)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    maxWidth: '94%',
  },
  subtitleText: {
    color: '#FFFFFF',
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 25,
  },
  centerSpinner: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBanner: {
    position: 'absolute',
    top: 76,
    left: 16,
    right: 16,
    backgroundColor: 'rgba(127, 29, 29, 0.92)',
    padding: 12,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    zIndex: 35,
  },
  errorText: {
    color: '#FEE2E2',
    fontSize: 13,
    flex: 1,
  },
  errorDemoBtn: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  errorDemoBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  controlsOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'space-between',
    backgroundColor: 'rgba(0, 0, 0, 0.2)',
    zIndex: 25,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: Platform.OS === 'ios' ? 42 : 14,
    paddingHorizontal: 14,
    paddingBottom: 14,
    backgroundColor: 'transparent',
    gap: 6,
    zIndex: 30,
  },
  backBtn: {
    backgroundColor: 'rgba(15, 18, 26, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  backBtnText: {
    color: '#FFFFFF',
    fontWeight: '600',
    fontSize: 13,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
  },
  animeTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    textShadowColor: 'rgba(0, 0, 0, 0.85)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  epMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  epSubtitle: {
    color: '#F1F5F9',
    fontSize: 12,
    fontWeight: '600',
    textShadowColor: 'rgba(0, 0, 0, 0.92)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  sourceBadge: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 6,
  },
  sourceBadgeText: {
    color: '#DDD6FE',
    fontSize: 11,
    fontWeight: '600',
  },
  epListBtn: {
    backgroundColor: 'rgba(15, 18, 26, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 20,
    marginHorizontal: 2,
  },
  epListBtnActive: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(139, 92, 246, 0.28)',
  },
  epListBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  seasonDrawerScroll: {
    flexGrow: 0,
    marginBottom: 10,
  },
  seasonDrawerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: 2,
  },
  seasonDrawerChip: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  seasonDrawerChipActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  seasonDrawerChipText: {
    color: COLORS.textSecondary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  seasonDrawerChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  epDrawerGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingBottom: 10,
  },
  epDrawerItem: {
    minWidth: 96,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
  },
  epDrawerItemActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  aoToastWrap: {
    position: 'absolute',
    bottom: 92,
    alignSelf: 'center',
    backgroundColor: 'rgba(17, 17, 26, 0.94)',
    borderWidth: 1,
    borderColor: COLORS.accent,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    zIndex: 60,
  },
  aoToastText: {
    color: '#EDE9FE',
    fontSize: 12.5,
    fontWeight: '700',
  },
  aoStatusBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(139, 92, 246, 0.14)',
    borderWidth: 1,
    borderColor: COLORS.accent,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  aoStatusBarTitle: {
    color: '#EDE9FE',
    fontSize: 13,
    fontWeight: '800',
  },
  aoStatusBarSub: {
    color: COLORS.textSecondary,
    fontSize: 11.5,
    marginTop: 2,
  },
  aoStatusBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
  },
  aoStatusBtnAccent: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  aoStatusBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  voiceSection: {
    marginBottom: 12,
  },
  voiceSectionTitle: {
    color: '#C4B5FD',
    fontSize: 11.5,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  hdBadge: {
    backgroundColor: 'rgba(34, 197, 94, 0.2)',
    borderWidth: 1,
    borderColor: COLORS.success,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  hdBadgeText: {
    color: '#86EFAC',
    fontSize: 10,
    fontWeight: '900',
  },
  epDrawerItemText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  epDrawerItemTextActive: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  ruVoiceHint: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginBottom: 10,
    lineHeight: 17,
  },
  ruVoiceLoadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
  },
  ruVoiceList: {
    gap: 8,
    paddingBottom: 12,
  },
  ruVoiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  ruVoiceRowDub: {
    borderColor: 'rgba(139, 92, 246, 0.48)',
    backgroundColor: 'rgba(139, 92, 246, 0.12)',
  },
  ruVoiceRowActive: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(139, 92, 246, 0.28)',
  },
  ruVoiceRowMeta: {
    flex: 1,
    marginRight: 10,
  },
  ruVoiceStudioText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  ruVoicePlayerText: {
    color: COLORS.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  ruVoiceBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dubBadge: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  dubBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  ruVoiceActiveMark: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  qualityAnchor: {
    position: 'relative',
    zIndex: 40,
  },
  gearBtn: {
    backgroundColor: 'rgba(15, 18, 26, 0.68)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    paddingHorizontal: 9,
    paddingVertical: 8,
    borderRadius: 10,
  },
  gearBtnActive: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(139, 92, 246, 0.28)',
  },
  gearBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  qualityPopover: {
    position: 'absolute',
    top: 40,
    right: 0,
    minWidth: 112,
    backgroundColor: 'rgba(15, 18, 26, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    borderRadius: 12,
    padding: 4,
    gap: 2,
    zIndex: 60,
  },
  qualityOption: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  qualityOptionActive: {
    backgroundColor: 'rgba(139, 92, 246, 0.28)',
  },
  qualityOptionText: {
    color: '#CBD5E1',
    fontSize: 13,
    fontWeight: '600',
  },
  qualityOptionTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  upscalePopover: {
    position: 'absolute',
    top: 40,
    right: 0,
    width: 260,
    backgroundColor: '#11111A',
    borderWidth: 1,
    borderColor: '#222232',
    borderRadius: 12,
    padding: 6,
    gap: 4,
    zIndex: 60,
  },
  upscaleHeader: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#1E1E2E',
    marginBottom: 2,
  },
  upscaleOption: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 8,
    overflow: 'hidden',
    gap: 8,
  },
  upscaleOptionActive: {
    backgroundColor: 'rgba(139, 92, 246, 0.16)',
  },
  upscaleOptionBar: {
    position: 'absolute',
    left: 0,
    top: 6,
    bottom: 6,
    width: 3,
    borderRadius: 2,
    backgroundColor: COLORS.accent,
  },
  upscaleOptionBody: {
    flex: 1,
    paddingLeft: 4,
    gap: 2,
  },
  upscaleOptionTitle: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '600',
  },
  upscaleOptionTitleActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  upscaleOptionDesc: {
    color: '#94A3B8',
    fontSize: 11,
    lineHeight: 14,
  },
  upscaleCheck: {
    color: COLORS.accent,
    fontSize: 14,
    fontWeight: '700',
  },
  upscaleFallbackText: {
    color: '#FBBF24',
    fontSize: 11,
    lineHeight: 15,
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 4,
    borderTopWidth: 1,
    borderTopColor: '#1E1E2E',
  },
  epNavBtn: {
    backgroundColor: 'rgba(15, 18, 26, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: 10,
  },
  epNavBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  centerControls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 28,
  },
  skipCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  skipCircleDisabled: {
    opacity: 0.32,
  },
  epIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  epIconBar: {
    width: 2.5,
    height: 15,
    borderRadius: 1,
    backgroundColor: '#FFFFFF',
  },
  epIconTriangle: {
    color: '#FFFFFF',
    fontSize: 15,
    lineHeight: 17,
    fontWeight: '700',
  },
  skipText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  skip90Circle: {
    backgroundColor: 'rgba(139, 92, 246, 0.35)',
    borderColor: COLORS.accent,
  },
  speed2xBadge: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 62 : 34,
    alignSelf: 'center',
    backgroundColor: 'rgba(12, 14, 18, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 999,
    zIndex: 45,
  },
  speed2xText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  doubleTapBadge: {
    position: 'absolute',
    top: '42%',
    backgroundColor: 'rgba(12, 14, 18, 0.84)',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    zIndex: 45,
  },
  doubleTapText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  doubleTapSubText: {
    color: '#CBD5E1',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  floatingSkip85: {
    position: 'absolute',
    right: 26,
    bottom: 108,
    backgroundColor: 'rgba(15, 18, 26, 0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
    zIndex: 35,
  },
  floatingSkip85Text: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  smartSkipBtn: {
    position: 'absolute',
    right: 22,
    backgroundColor: 'rgba(139, 92, 246, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.35)',
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 12,
    zIndex: 40,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.45,
    shadowRadius: 8,
    elevation: 8,
  },
  smartSkipBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  playCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playText: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '700',
  },
  bottomBar: {
    paddingHorizontal: 14,
    paddingTop: 18,
    paddingBottom: Platform.OS === 'ios' ? 24 : 16,
    backgroundColor: 'transparent',
  },
  timelineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 10,
  },
  timeLabel: {
    color: '#F1F5F9',
    fontSize: 12,
    fontVariant: ['tabular-nums'],
    minWidth: 42,
    textShadowColor: 'rgba(0, 0, 0, 0.85)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  seekTrackHitbox: {
    flex: 1,
    paddingVertical: 8,
  },
  seekTrackBg: {
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.24)',
    overflow: 'hidden',
  },
  seekTrackFill: {
    height: '100%',
    backgroundColor: COLORS.accent,
  },
  seekPreviewPopup: {
    position: 'absolute',
    bottom: 92,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    backgroundColor: '#0B0D14',
    alignItems: 'center',
    zIndex: 45,
  },
  seekPreviewTimeBadge: {
    width: '100%',
    backgroundColor: 'rgba(11, 13, 20, 0.92)',
    paddingVertical: 3,
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  seekPreviewTimeText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  pillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pill: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.15)',
  },
  pillActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  pillQualityActive: {
    backgroundColor: '#2563EB',
    borderColor: '#3B82F6',
  },
  pillSubActive: {
    backgroundColor: 'rgba(34, 197, 94, 0.25)',
    borderColor: COLORS.success,
  },
  pillText: {
    color: '#F1F5F9',
    fontSize: 12,
    fontWeight: '600',
  },
  pillTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  drawer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '72%',
    backgroundColor: '#121624',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    paddingBottom: Platform.OS === 'android' ? 46 : 16,
    zIndex: 50,
  },
  drawerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  drawerTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  drawerClose: {
    color: COLORS.textSecondary,
    fontSize: 14,
    fontWeight: '600',
  },
  drawerScroll: {
    maxHeight: 380,
  },
  drawerRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  chipBtn: {
    backgroundColor: COLORS.surfaceElevated,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  chipBtnSelected: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  chipBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  subStatusText: {
    color: COLORS.success,
    fontSize: 12,
    marginBottom: 8,
  },
  sectionLabel: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
    marginTop: 8,
    marginBottom: 8,
  },
  syncBtn: {
    backgroundColor: COLORS.surfaceElevated,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  syncBtnPrimary: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  syncBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  uploadFileBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.accent,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
    marginBottom: 10,
  },
  uploadFileBtnText: {
    color: '#E0E7FF',
    fontSize: 13,
    fontWeight: '600',
  },
  inlineInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
  },
  inlineInput: {
    flex: 1,
    backgroundColor: '#0B0D14',
    color: COLORS.textPrimary,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  inlineAddBtn: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 10,
  },
  inlineAddBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  filePickMiniBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  filePickMiniText: {
    fontSize: 16,
  },
  demoPrimaryBtn: {
    backgroundColor: COLORS.accent,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
    marginBottom: 10,
  },
  demoPrimaryBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  saveSourceBtn: {
    backgroundColor: COLORS.success,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 12,
    marginBottom: 8,
  },
  saveSourceBtnText: {
    color: '#052E16',
    fontSize: 14,
    fontWeight: '800',
  },
  snifferOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#000000',
    zIndex: 60,
  },
  snifferBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingTop: Platform.OS === 'ios' ? 46 : 18,
    paddingBottom: 10,
    backgroundColor: '#121624',
  },
  snifferTitle: {
    flex: 1,
    marginRight: 12,
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  snifferHidden: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0.01,
    top: -10,
    left: -10,
  },
  snifferToast: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 92 : 66,
    left: 14,
    right: 14,
    zIndex: 55,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(18, 22, 36, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.45)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  snifferToastText: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  snifferToastBtn: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  snifferToastBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  epTitleInline: {
    flexShrink: 1,
    color: '#F1F5F9',
    fontSize: 11.5,
    fontWeight: '600',
    backgroundColor: 'rgba(15, 18, 26, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    overflow: 'hidden',
  },
  epDrawerItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  epDrawerItemFiller: {
    borderColor: 'rgba(234, 179, 8, 0.55)',
    backgroundColor: 'rgba(234, 179, 8, 0.08)',
  },
  epFillerMiniBadge: {
    backgroundColor: 'rgba(234, 179, 8, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(234, 179, 8, 0.65)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    marginLeft: 4,
  },
  epFillerMiniBadgeText: {
    color: '#FACC15',
    fontSize: 9.5,
    fontWeight: '800',
    lineHeight: 11,
  },
  lockScreenOverlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 90,
    alignItems: 'center',
  },
  unlockBtn: {
    position: 'absolute',
    bottom: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 24,
    backgroundColor: 'rgba(15, 18, 26, 0.92)',
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  unlockBtnIcon: {
    fontSize: 16,
  },
  lockGlyphWrap: {
    width: 16,
    height: 18,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  lockGlyphShackle: {
    width: 10,
    height: 8,
    borderTopLeftRadius: 5,
    borderTopRightRadius: 5,
    borderWidth: 2,
    borderBottomWidth: 0,
    borderColor: '#E2E8F0',
    marginBottom: -1,
  },
  lockOpenWrap: {
    width: 20,
    height: 19,
    alignItems: 'flex-start',
    justifyContent: 'flex-end',
  },
  lockOpenShackle: {
    position: 'relative',
    width: 10,
    height: 9,
    marginLeft: 8,
    borderTopLeftRadius: 5,
    borderTopRightRadius: 5,
    borderWidth: 2,
    borderBottomWidth: 0,
    borderColor: '#C4B5FD',
    marginBottom: -1,
  },
  lockOpenCutout: {
    position: 'absolute',
    right: -2,
    bottom: 0,
    width: 3,
    height: 4,
    backgroundColor: 'rgba(15, 18, 26, 0.92)',
  },
  lockGlyphBody: {
    width: 14,
    height: 10,
    borderRadius: 3,
    borderWidth: 2,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockGlyphBodyUnlock: {
    borderColor: '#C4B5FD',
  },
  lockGlyphDot: {
    width: 2,
    height: 4,
    borderRadius: 1,
    backgroundColor: '#E2E8F0',
  },
  lockGlyphDotUnlock: {
    backgroundColor: '#C4B5FD',
  },
  unlockBtnText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  nowPlayingWrap: {
    position: 'absolute',
    zIndex: 45,
    maxWidth: 320,
  },
  nowPlayingCard: {
    backgroundColor: 'rgba(15, 18, 26, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  nowPlayingKicker: {
    color: '#C4B5FD',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  nowPlayingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  nowPlayingCover: {
    width: 38,
    height: 38,
    borderRadius: 6,
    backgroundColor: '#11111A',
  },
  nowPlayingCoverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  nowPlayingNote: {
    color: COLORS.accent,
    fontSize: 18,
    fontWeight: '700',
  },
  nowPlayingMeta: {
    flex: 1,
    minWidth: 120,
  },
  nowPlayingTitle: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  nowPlayingArtist: {
    color: '#CBD5E1',
    fontSize: 11.5,
    marginTop: 1,
  },
  nowPlayingActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  nowPlayingBtn: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  nowPlayingBtnSpotify: {
    borderColor: 'rgba(34, 197, 94, 0.5)',
  },
  nowPlayingBtnSaved: {
    backgroundColor: 'rgba(139, 92, 246, 0.3)',
    borderColor: COLORS.accent,
  },
  nowPlayingBtnMissing: {
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
    borderColor: 'rgba(239, 68, 68, 0.38)',
  },
  nowPlayingBtnText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '600',
  },
  nowPlayingBtnMissingText: {
    color: '#FCA5A5',
  },
  pillCensorship: {
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    borderColor: 'rgba(245, 158, 11, 0.72)',
  },
  pillCensorshipActive: {
    backgroundColor: 'rgba(245, 158, 11, 0.36)',
  },
  pillCensorshipText: {
    color: '#FDE68A',
    fontSize: 12,
    fontWeight: '700',
  },
  censorshipCard: {
    position: 'absolute',
    maxWidth: 520,
    backgroundColor: 'rgba(17, 15, 24, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.65)',
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 10,
    gap: 8,
    zIndex: 34,
  },
  censorshipHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  censorshipTitle: {
    color: '#FDE68A',
    fontSize: 13,
    fontWeight: '800',
  },
  censorshipSub: {
    color: '#CBD5E1',
    fontSize: 11.5,
    marginTop: 2,
  },
  censorshipCloseBtn: {
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  censorshipCloseText: {
    color: '#CBD5E1',
    fontSize: 14,
    fontWeight: '700',
  },
  censorshipActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  censorshipBtn: {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  censorshipBtnDub: {
    backgroundColor: 'rgba(139, 92, 246, 0.4)',
    borderColor: COLORS.accent,
  },
  censorshipBtnAccent: {
    backgroundColor: 'rgba(245, 158, 11, 0.28)',
    borderColor: 'rgba(245, 158, 11, 0.8)',
  },
  censorshipBtnText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '700',
  },
  censorshipDrawerBar: {
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    borderColor: 'rgba(245, 158, 11, 0.65)',
  },
  peekReturnWrap: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(139, 92, 246, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    zIndex: 34,
  },
  peekReturnBtn: {
    paddingRight: 4,
  },
  peekDismissBtn: {
    paddingLeft: 4,
    borderLeftWidth: 1,
    borderLeftColor: 'rgba(255, 255, 255, 0.28)',
  },
  peekReturnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  peekStopAutoText: {
    color: '#EDE9FE',
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 3,
  },
  uncutBadge: {
    backgroundColor: 'rgba(34, 197, 94, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(34, 197, 94, 0.65)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  uncutBadgeText: {
    color: '#86EFAC',
    fontSize: 9.5,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  cutBadge: {
    backgroundColor: 'rgba(245, 158, 11, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.72)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  cutBadgeText: {
    color: '#FDE68A',
    fontSize: 10,
    fontWeight: '800',
  },
});