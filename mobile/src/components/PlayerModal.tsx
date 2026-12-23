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
import { AnimeOnMeta, fetchAnimeOnMeta } from '../api/franchiseClient';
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
  getPreferredRuStudioForAnime,
  getSubtitleOffsetForAudio,
  savePreferredAudioForAnime,
  savePreferredRuStudioForAnime,
  saveSubtitleOffsetForAudio,
} from '../storage/appStorage';
import { COLORS, formatTime } from '../theme/colors';
import {
  AnimeItem,
  AnimeOnResolved,
  EpisodeSource,
  RuVoiceOption,
  SubtitleCue,
  SubtitleTrack,
  VideoStreamVariant,
  WatchProgress,
} from '../types/anime';
import {
  classifyAndScoreRuStudio,
  fetchIsOfficialRuLicense,
  fetchRuVoiceOptions,
  resolveRuVoiceStreamVariants,
} from '../utils/ruVoiceResolver';
import {
  detectStreamKind,
  extractYouTubeId,
  normalizeEmbedUrl,
} from '../utils/streamUrl';
import { detectSubtitleFormat, findActiveCues, parseSubtitles } from '../utils/subtitles';
import {
  buildFilteredMasterPlaylist,
  ParsedHlsMaster,
  parseHlsMaster,
  writeLocalFilteredMaster,
} from '../utils/hlsMasterFilter';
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
  onClose: () => void;
  onChangeEpisode: (nextEpisode: number) => void;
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
  onClose,
  onChangeEpisode,
  onSaveProgress,
  onSaveCustomSource,
}) => {
  useKeepAwake();

  const videoRef = useRef<VideoSurfaceHandle | null>(null);
  const lastSavedSecRef = useRef<number>(0);

  const [activeSource, setActiveSource] = useState<EpisodeSource | null>(initialSource);
  const [selectedAudio, setSelectedAudio] = useState<string>('JP');
  const [selectedQuality, setSelectedQuality] = useState<string>('1080p');
  // 'auto' or numeric max locked height (1080, 720, 480, 360, 240, 144). Always clamped to REAL stream height!
  const [qualityTarget, setQualityTarget] = useState<'auto' | number>(1080);
  const [hlsStreamHeights, setHlsStreamHeights] = useState<number[]>([]);
  const [activeStreamHeight, setActiveStreamHeight] = useState<number | null>(null);
  const [qualityMenuOpen, setQualityMenuOpen] = useState<boolean>(false);
  const [playing, setPlaying] = useState<boolean>(true);
  const [buffering, setBuffering] = useState<boolean>(false);
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(0);
  const [durationSec, setDurationSec] = useState<number>(0);
  const [resumePositionSec, setResumePositionSec] = useState<number>(0);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [playerResetKey, setPlayerResetKey] = useState<number>(0);
  const [controlsVisible, setControlsVisible] = useState<boolean>(true);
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
  const [ruVoiceLoading, setRuVoiceLoading] = useState<boolean>(false);
  const [selectedRuVoiceId, setSelectedRuVoiceId] = useState<string | null>(null);
  const [resolvingRuStreamId, setResolvingRuStreamId] = useState<string | null>(null);
  const ruAutoAppliedEpRef = useRef<string>('');

  // AnimeOn 2.0 native-only in-app session state (on-demand WebView, zero startup hijack)
  const [aoMeta, setAoMeta] = useState<AnimeOnMeta | null>(null);
  const [aoPageUrl, setAoPageUrl] = useState<string | null>(null);
  const [aoResolved, setAoResolved] = useState<AnimeOnResolved | null>(null);
  const [aoResolving, setAoResolving] = useState<boolean>(false);
  const [aoSnifferActive, setAoSnifferActive] = useState<boolean>(false);
  const [isOfficialRuLicense, setIsOfficialRuLicense] = useState<boolean>(false);
  const aoAnimeIdRef = useRef<string>('');
  const selectedAudioRef = useRef<string>(selectedAudio);
  selectedAudioRef.current = selectedAudio;
  const pendingAoTrackRef = useRef<string | null>(null);
  const userExplicitAudioEpRef = useRef<string>('');
  const [aoRequestKey, setAoRequestKey] = useState<number>(0);
  const [aoTrackName, setAoTrackName] = useState<string | null>(null);
  const [aoFailed, setAoFailed] = useState<boolean>(false);
  const [aoToast, setAoToast] = useState<string | null>(null);
  const [aoSnifferExpanded, setAoSnifferExpanded] = useState<boolean>(false);
  const [aoStatusText, setAoStatusText] = useState<string>('');
  const [aoErrorReason, setAoErrorReason] = useState<string>('');
  const [aoMasterParsed, setAoMasterParsed] = useState<ParsedHlsMaster | null>(null);
  const [aoFilteredUri, setAoFilteredUri] = useState<string | null>(null);
  const aoFilteredKeyRef = useRef<string>('');
  const qualityTargetRef = useRef<'auto' | number>(qualityTarget);
  qualityTargetRef.current = qualityTarget;
  const aoRetryCountRef = useRef<number>(0);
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
    };
  }, []);
  const aoAutoAppliedEpRef = useRef<string>('');
  const aoToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showAoToast = useCallback((msg: string) => {
    setAoToast(msg);
    if (aoToastTimerRef.current) clearTimeout(aoToastTimerRef.current);
    aoToastTimerRef.current = setTimeout(() => {
      setAoToast(null);
      aoToastTimerRef.current = null;
    }, 4200);
  }, []);

  useEffect(() => {
    return () => {
      if (aoToastTimerRef.current) {
        clearTimeout(aoToastTimerRef.current);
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
    'none' | 'subtitles' | 'source' | 'episodes' | 'ru_voice' | 'animeon'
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
            setSubtitlesEnabled(true);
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
        setSubtitlesEnabled(true);
        if (best.syncRes.applied) {
          setSubtitleOffsetSec(0);
        }
      } catch {
        // Ignore silent background subtitle lookup errors
      }
    },
    [anime, episode, openSubtitlesApiKey, aiTranslateApiKey, serverUrl, streamHeaders]
  );

  const startAnikotoAutoSniff = useCallback(async () => {
    if (!anime) return;
    seenMaster.current = null;
    seenVtt.current.clear();
    pendingRef.current = { vtts: [] };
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
        if (subs.length > 0) setSubtitlesEnabled(true);

        const epTag = `${anime.malId}:${episode}`;
        const sp = savedProgressRef.current;
        const savedAnimeAudio = await getPreferredAudioForAnime(anime.malId);
        const shouldKeepOther =
          userExplicitAudioEpRef.current === epTag ||
          selectedAudioRef.current === 'AO' ||
          selectedAudioRef.current === 'RU' ||
          savedAnimeAudio === 'RU';
        if (!shouldKeepOther) {
          const audioPref = savedAnimeAudio || sp?.preferredAudio || '';
          const avail = Object.keys(mergedResolved.tracks || {});
          const defaultPref = avail.includes('EN') ? 'EN' : avail[0] || 'JP';
          setSelectedAudio(audioPref && avail.includes(audioPref) ? audioPref : defaultPref);
        }
        setSnifferOpen(false);
        ensureAutoRussianSubtitles(mergedResolved);
      } catch (err: any) {
        setSnifferOpen(false);
        setPlayerError(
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
      if (subs.length > 0) setSubtitlesEnabled(true);

      const epTag = `${anime.malId}:${episode}`;
      const sp = savedProgressRef.current;
      const savedAnimeAudio = await getPreferredAudioForAnime(anime.malId);
      const shouldKeepOther =
        userExplicitAudioEpRef.current === epTag ||
        selectedAudioRef.current === 'AO' ||
        selectedAudioRef.current === 'RU' ||
        (savedAnimeAudio === 'AO' && animeonLoggedIn) ||
        savedAnimeAudio === 'RU';
      if (!shouldKeepOther) {
        const audioPref = savedAnimeAudio || sp?.preferredAudio || '';
        const avail = Object.keys(mergedDirect.tracks || {});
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
  }, [anime, episode, serverUrl, ensureAutoRussianSubtitles]);

  useEffect(() => {
    if (!visible) {
      initializedEpKeyRef.current = '';
      return;
    }
    const epKey = `${anime?.malId || ''}:${episode}:${initialSource ? 'src' : 'auto'}`;
    if (initializedEpKeyRef.current === epKey) {
      return;
    }
    initializedEpKeyRef.current = epKey;

    const isEphemeralAnikoto =
      initialSource?.sourceLabel === 'Web-плеер' ||
      initialSource?.sourceLabel === 'Anikoto Direct';
    const effectiveInitial = isEphemeralAnikoto ? null : initialSource;

    setActiveSource(effectiveInitial);
    setPlayerError(null);
    setActiveDrawer('none');
    setIsSpeed2x(false);
    setSeekStreakBadge(null);
    seekStreakRef.current = { side: null, baseTimeSec: 0, totalDeltaSec: 0, targetTimeSec: 0 };
    setSelectedRuVoiceId(null);
    setRuVoiceOptions([]);
    ruAutoAppliedEpRef.current = '';
    const nextMalId = anime?.malId || '';
    if (aoAnimeIdRef.current !== nextMalId) {
      aoAnimeIdRef.current = nextMalId;
      setAoPageUrl(null);
      setAoMeta(null);
      setIsOfficialRuLicense(false);
    }
    setAoResolved(null);
    setAoResolving(false);
    setAoSnifferActive(false);
    pendingAoTrackRef.current = null;
    userExplicitAudioEpRef.current = '';
    setAoTrackName(null);
    setAoFailed(false);
    setAoSnifferExpanded(false);
    setAoStatusText('');
    setAoErrorReason('');
    setAoMasterParsed(null);
    setAoFilteredUri(null);
    aoFilteredKeyRef.current = '';
    aoRetryCountRef.current = 0;
    aoAutoAppliedEpRef.current = '';

    const sp = savedProgressRef.current;
    const startAudio = sp?.preferredAudio || 'EN';
    const startPos =
      sp && sp.episode === episode ? sp.positionSec : 0;
    const startOffset = sp ? sp.subtitleOffsetSec || 0 : 0;

    lastSavedSecRef.current = startPos;
    setPreviewTimeSec(null);
    setIsDraggingSeek(false);
    setSelectedAudio(startAudio);
    setResumePositionSec(startPos);
    setCurrentTimeSec(startPos);
    setDurationSec(0);
    setSubtitleOffsetSec(startOffset);
    setPlaying(true);

    if (anime) {
      getPreferredAudioForAnime(anime.malId).then((savedAudio) => {
        const effectiveAudio = savedAudio || startAudio;
        if (savedAudio) {
          setSelectedAudio(savedAudio);
        }
        getSubtitleOffsetForAudio(anime.malId, effectiveAudio).then((savedAudioOffset) => {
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
  }, [visible, anime?.malId, episode, initialSource, startAnikotoAutoSniff]);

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
    if (initialSource) {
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
      (selectedAudio === 'RU' && (ruVoiceLoading || resolvingRuStreamId !== null)) ||
      (selectedAudio === 'AO' && (aoResolving || aoSnifferActive))
    ) {
      return;
    }
    if (availableAudioKeys.length > 0 && !availableAudioKeys.includes(selectedAudio)) {
      const next = availableAudioKeys.includes('EN') ? 'EN' : availableAudioKeys[0];
      setSelectedAudio(next);
    }
  }, [availableAudioKeys, selectedAudio, ruVoiceLoading, resolvingRuStreamId, aoResolving, aoSnifferActive]);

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
    // On native Android AnimeOn 2.0: serve filtered local master-*.m3u8 containing ONLY
    // the locked video height (e.g. 1080p) + ALL audio tracks so ExoPlayer can never drop to 720p/480p.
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
    // Do NOT send Origin/Referer/cookie headers for AnimeOn 2.0 direct CDN URLs
    if (selectedAudio === 'AO') return undefined;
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
      activeSource?.referenceVttUrlByAudio?.[selectedAudio] || activeSource?.referenceVttUrl;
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
          rawText = await res.text();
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

  const activeSubtitleText = useMemo(() => {
    if (!subtitlesEnabled || parsedCues.length === 0) return '';
    return findActiveCues(parsedCues, currentTimeSec, subtitleOffsetSec);
  }, [subtitlesEnabled, parsedCues, currentTimeSec, subtitleOffsetSec]);

  const persistCurrentProgress = useCallback(
    (posSec: number, durSec: number, audioKey: string, offsetSec: number) => {
      if (!anime) return;
      onSaveProgress({
        malId: anime.malId,
        animeTitle: anime.titleRu,
        posterUrl: anime.posterUrl,
        episode,
        positionSec: Math.max(0, Math.floor(posSec)),
        durationSec: Math.max(0, Math.floor(durSec)),
        preferredAudio: audioKey,
        subtitleOffsetSec: Number(offsetSec.toFixed(1)),
        updatedAt: Date.now(),
      });
    },
    [anime, episode, onSaveProgress]
  );

  const handleProgress = useCallback(
    (posSec: number, durSec: number) => {
      setCurrentTimeSec(posSec);
      if (durSec > 0) {
        setDurationSec(durSec);
        setPlayerError((prev) => (prev ? null : prev));
      }
      if (Math.abs(posSec - lastSavedSecRef.current) >= 5) {
        lastSavedSecRef.current = posSec;
        persistCurrentProgress(posSec, durSec, selectedAudio, subtitleOffsetSec);
      }
    },
    [persistCurrentProgress, selectedAudio, subtitleOffsetSec]
  );

  const handleSelectRuVoice = useCallback(
    async (option: RuVoiceOption, preservePos = true, persistChoice = true) => {
      if (!anime) return;
      if (persistChoice) {
        userExplicitAudioEpRef.current = `${anime.malId}:${episode}`;
        pendingAoTrackRef.current = null;
        setAoSnifferActive(false);
        setAoResolving(false);
      }
      setResolvingRuStreamId(option.id);
      setPlayerError(null);
      try {
        const variants = await resolveRuVoiceStreamVariants(option, {
          serverUrl,
          malId: anime.malId,
          episode,
          animeonToken: animeonAccessToken,
        });
        if (!variants.length) {
          setPlayerError(`Не удалось получить видеопоток для озвучки «${option.studio}».`);
          return;
        }
        const nowPos = isEmbedMode
          ? currentTimeSec
          : videoRef.current?.getCurrentTime() ?? currentTimeSec;
        if (preservePos) {
          setResumePositionSec(nowPos);
        }
        const base = currentSourceRef.current;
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
          savePreferredAudioForAnime(anime.malId, 'RU').catch(() => {});
          savePreferredRuStudioForAnime(anime.malId, option.studio).catch(() => {});
          persistCurrentProgress(nowPos, durationSec, 'RU', subtitleOffsetSec);
        }
      } finally {
        setResolvingRuStreamId(null);
      }
    },
    [
      anime,
      episode,
      serverUrl,
      animeonAccessToken,
      isEmbedMode,
      currentTimeSec,
      durationSec,
      subtitleOffsetSec,
      persistCurrentProgress,
    ]
  );

  // Background fetch of Russian voiceover & dubbing options (EN -> JP stays default for new anime!)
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
        if (opts.length > 0 && ruAutoAppliedEpRef.current !== epTag) {
          if (userExplicitAudioEpRef.current === epTag) return;
          const [prefAudio, prefStudio] = await Promise.all([
            getPreferredAudioForAnime(anime.malId),
            getPreferredRuStudioForAnime(anime.malId),
          ]);
          if (cancelled || userExplicitAudioEpRef.current === epTag) return;

          if (prefAudio === 'AO' || prefAudio === 'EN' || prefAudio === 'JP') {
            return;
          }

          if (prefAudio === 'RU') {
            ruAutoAppliedEpRef.current = epTag;
            const chosen =
              (prefStudio &&
                !prefStudio.startsWith('AO:') &&
                opts.find((o) => o.studio.toLowerCase() === prefStudio.toLowerCase())) ||
              opts.find((o) => o.isDub) ||
              opts[0];
            if (chosen) {
              handleSelectRuVoice(chosen, true, false);
            }
          } else if (!prefAudio) {
            // New anime default is EN -> JP. Only fall back to RU if neither EN nor JP exists and Anikoto finished.
            const curTracks = currentSourceRef.current?.tracks || {};
            if (!snifferOpen && !curTracks.EN?.length && !curTracks.JP?.length && !curTracks.AO?.length) {
              ruAutoAppliedEpRef.current = epTag;
              handleSelectRuVoice(opts[0], true, false);
            }
          }
        }
      })
      .catch(() => {
        if (!cancelled) setRuVoiceOptions([]);
      })
      .finally(() => {
        if (!cancelled) setRuVoiceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, anime?.malId, episode, serverUrl, snifferOpen]);

  // Native-only: lightweight JSON pre-flight for AnimeOn 2.0 tracks + RU license check.
  // NEVER mounts the hidden WebView unless the user explicitly chose AnimeOn ('AO') for this anime!
  useEffect(() => {
    if (!visible || Platform.OS === 'web' || !animeonLoggedIn || !anime) return;
    let cancelled = false;
    Promise.all([
      fetchAnimeOnMeta(anime.malId),
      fetchIsOfficialRuLicense(anime.malId),
      getPreferredAudioForAnime(anime.malId),
      getPreferredRuStudioForAnime(anime.malId),
    ])
      .then(([meta, officialLic, prefAudio, prefStudio]) => {
        if (cancelled) return;
        setIsOfficialRuLicense(officialLic);
        setAoMeta(meta);
        const epSupported =
          meta.hasSelfHosted &&
          Boolean(meta.pageUrl) &&
          (meta.selfHostedEpisodes.length === 0 ||
            meta.selfHostedEpisodes.includes(String(episode)));
        if (!epSupported) {
          setAoPageUrl(null);
          setAoResolving(false);
          setAoSnifferActive(false);
          setAoFailed(true);
          setAoStatusText('Нет в AnimeOn 2.0 для этой серии');
          return;
        }
        setAoPageUrl(meta.pageUrl);
        setAoFailed(false);
        const epTag = `${anime.malId}:${episode}`;
        if (prefAudio === 'AO' && userExplicitAudioEpRef.current !== epTag) {
          pendingAoTrackRef.current = prefStudio?.startsWith('AO:')
            ? prefStudio.slice(3).trim()
            : null;
          setSelectedAudio('AO');
          setAoResolving(true);
          setAoSnifferActive(true);
          setAoStatusText('Подключаем AnimeOn 2.0 (1080p)…');
        } else {
          setAoResolving(false);
          setAoSnifferActive(false);
          setAoStatusText('Доступно (нажмите на озвучку ниже)');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAoPageUrl(null);
          setAoResolving(false);
          setAoSnifferActive(false);
          setAoFailed(true);
          setAoStatusText('Ошибка проверки AnimeOn 2.0');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [visible, animeonLoggedIn, anime?.malId, episode]);

  const sortedAoTracks = useMemo(() => {
    const rawList =
      aoResolved?.audioTracks && aoResolved.audioTracks.length > 0
        ? aoResolved.audioTracks
        : (aoMeta?.selfHostedTranslations?.[String(episode)] || []).map((name, idx) => ({
            index: idx,
            name,
            lang: undefined as string | undefined,
            translation: name,
            isDefault: idx === 0,
          }));

    const classifyCtx = { isOfficialRuLicense };
    return rawList
      .map((t) => {
        const label = (t.name || t.translation || `Дорожка ${t.index + 1}`)
          .replace(/_TV$/i, '')
          .trim();
        const isOrigJp = /^(?:jap|jp|jpn|japanese|оригинал|orig)$/i.test(label);
        const isEng = /^(?:eng|en|english|английский)$/i.test(label);
        const cls = classifyAndScoreRuStudio(label, classifyCtx);
        const isDub = !isOrigJp && !isEng && cls.isDub;
        return {
          ...t,
          displayName: label,
          isOrigJp,
          isEng,
          isDub,
          priorityScore: isDub ? Math.max(cls.priorityScore, 1020) : cls.priorityScore,
        };
      })
      .sort((a, b) => {
        if (a.isDub !== b.isDub) return a.isDub ? -1 : 1;
        if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
        return a.displayName.localeCompare(b.displayName, 'ru');
      });
  }, [aoResolved, aoMeta, episode, isOfficialRuLicense]);

  const fallbackFromAnimeOn = useCallback(() => {
    const curTracks = currentSourceRef.current?.tracks || {};
    const ruDub = ruVoiceOptions.find((o) => o.isDub);
    if (curTracks.EN?.length) {
      setSelectedAudio('EN');
      showAoToast('AnimeOn недоступен — переключено на EN');
    } else if (curTracks.JP?.length) {
      setSelectedAudio('JP');
      showAoToast('AnimeOn недоступен — переключено на JP');
    } else if (ruDub) {
      handleSelectRuVoice(ruDub, true, false);
      showAoToast(`AnimeOn недоступен — переключено на ${ruDub.studio}`);
    } else if (ruVoiceOptions[0]) {
      handleSelectRuVoice(ruVoiceOptions[0], true, false);
      showAoToast(`AnimeOn недоступен — переключено на ${ruVoiceOptions[0].studio}`);
    } else {
      showAoToast('AnimeOn недоступен');
    }
  }, [ruVoiceOptions, handleSelectRuVoice, showAoToast]);

  // Rebuild local filtered AnimeOn 2.0 master playlist whenever qualityTarget changes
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

    const cacheId = `${anime?.malId || 'x'}_${episode}_${aoRequestKey}_${built.chosenHeight}`;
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
  }, [aoMasterParsed, qualityTarget, selectedAudio, anime?.malId, episode, aoRequestKey]);

  const handleAoResolved = useCallback(
    async (resolved: AnimeOnResolved) => {
      if (!anime) return;
      // Immediately unmount the hidden WebView once hls_url is captured!
      setAoSnifferActive(false);
      setAoSnifferExpanded(false);
      setAoResolving(false);
      setAoFailed(false);
      setAoErrorReason('');
      setAoStatusText('1080p поток готов');
      setAoResolved(resolved);
      clearPlayerErrorNow();

      // Native Option 1: fetch & parse AnimeOn 2.0 master-*.m3u8 and build a hard-locked
      // local playlist (e.g. ONLY 1080p video + ALL audio tracks) BEFORE starting ExoPlayer!
      let parsedMaster: ParsedHlsMaster | null = null;
      if (Platform.OS !== 'web' && resolved.hlsUrl) {
        try {
          const mRes = await fetch(resolved.hlsUrl);
          if (mRes.ok) {
            const mText = await mRes.text();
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
                  const cacheId = `${anime.malId}_${episode}_${aoRequestKey}_${built.chosenHeight}`;
                  const localUri = await writeLocalFilteredMaster(cacheId, built.playlist);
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
        }
      }
      if (!parsedMaster) {
        setAoMasterParsed(null);
        setAoFilteredUri(null);
        aoFilteredKeyRef.current = '';
      }

      const prevSrc = currentSourceRef.current;
      const merged: EpisodeSource = prevSrc
        ? {
            ...prevSrc,
            tracks: {
              ...prevSrc.tracks,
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
      setPlayerError(null);
      if (resolved.durationSec > 0 && durationSec <= 0) {
        setDurationSec(resolved.durationSec);
      }

      const epTag = `${anime.malId}:${episode}`;
      const shouldApplyNow =
        selectedAudioRef.current === 'AO' || pendingAoTrackRef.current !== null;
      if (!shouldApplyNow) {
        // User already switched away (e.g. to EN/JP/RU) — keep AO cached without hijacking audio
        return;
      }

      const [prefAudio, prefStudio] = await Promise.all([
        getPreferredAudioForAnime(anime.malId),
        getPreferredRuStudioForAnime(anime.malId),
      ]);

      const classifyCtx = { isOfficialRuLicense };
      const ranked = (resolved.audioTracks || [])
        .map((t) => {
          const label = (t.name || t.translation || `Дорожка ${t.index + 1}`)
            .replace(/_TV$/i, '')
            .trim();
          const isOrigJp = /^(?:jap|jp|jpn|japanese|оригинал|orig)$/i.test(label);
          const isEng = /^(?:eng|en|english|английский)$/i.test(label);
          const cls = classifyAndScoreRuStudio(label, classifyCtx);
          const isDub = !isOrigJp && !isEng && cls.isDub;
          return { ...t, displayName: label, isDub, priorityScore: cls.priorityScore };
        })
        .sort((a, b) => {
          if (a.isDub !== b.isDub) return a.isDub ? -1 : 1;
          if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
          return a.displayName.localeCompare(b.displayName, 'ru');
        });

      const defaultTrack =
        ranked.find((t) => t.index === resolved.defaultAudioIndex) ||
        ranked.find((t) => t.isDefault) ||
        ranked[0];

      const wantedName =
        pendingAoTrackRef.current ||
        (prefAudio === 'AO' && prefStudio?.startsWith('AO:') ? prefStudio.slice(3).trim() : null);
      pendingAoTrackRef.current = null;

      // Re-check in case user switched away while awaiting AsyncStorage
      if (selectedAudioRef.current !== 'AO' && !wantedName) {
        return;
      }

      const matched = wantedName
        ? ranked.find((t) => t.displayName.toLowerCase() === wantedName.toLowerCase())
        : null;
      const chosen = matched || ranked.find((t) => t.isDub) || defaultTrack;
      aoAutoAppliedEpRef.current = epTag;
      if (chosen) setAoTrackName(chosen.displayName);
      setSelectedAudio('AO');
    },
    [anime, episode, durationSec, aoRequestKey, isOfficialRuLicense]
  );

  const handleAoError = useCallback(
    (reason: string) => {
      setAoResolving(false);
      setAoSnifferExpanded(false);
      setAoErrorReason(reason);
      if (reason === 'login_required') {
        setAoSnifferActive(false);
        setAoFailed(true);
        setAoStatusText('Требуется вход в AnimeOn');
        showAoToast('Войди в AnimeOn в Источниках (или нажми «Открыть окно»)');
        if (selectedAudioRef.current === 'AO') {
          pendingAoTrackRef.current = null;
          fallbackFromAnimeOn();
        }
        return;
      }
      if (selectedAudioRef.current === 'AO' && aoRetryCountRef.current < 1 && aoPageUrl) {
        aoRetryCountRef.current += 1;
        setAoStatusText('Повторный запрос 1080p…');
        setAoRequestKey((k) => k + 1);
        setAoResolving(true);
        setAoSnifferActive(true);
        return;
      }
      setAoSnifferActive(false);
      setAoFailed(true);
      setAoStatusText(
        reason === 'timeout'
          ? 'AnimeOn 2.0 не ответил (таймаут)'
          : `Ошибка AnimeOn 2.0 (${reason})`
      );
      if (selectedAudioRef.current === 'AO') {
        pendingAoTrackRef.current = null;
        fallbackFromAnimeOn();
      }
    },
    [aoPageUrl, showAoToast, fallbackFromAnimeOn]
  );

  const handleAoRetry = useCallback(() => {
    if (!anime) return;
    aoRetryCountRef.current = 0;
    setAoFailed(false);
    setAoErrorReason('');
    setAoStatusText('Загружаем AnimeOn 2.0…');
    if (aoPageUrl) {
      setAoRequestKey((k) => k + 1);
      setAoResolving(true);
      setAoSnifferActive(true);
    } else {
      fetchAnimeOnMeta(anime.malId)
        .then((meta) => {
          setAoMeta(meta);
          if (meta.pageUrl && meta.hasSelfHosted) {
            setAoPageUrl(meta.pageUrl);
            setAoRequestKey((k) => k + 1);
            setAoResolving(true);
            setAoSnifferActive(true);
          } else {
            setAoFailed(true);
            setAoStatusText('Тайтл не найден на AnimeOn');
          }
        })
        .catch(() => {
          setAoFailed(true);
          setAoStatusText('Ошибка загрузки страницы AnimeOn');
        });
    }
  }, [anime, aoPageUrl]);

  const handleAoOpenExpanded = useCallback(() => {
    if (!anime) return;
    setActiveDrawer('none');
    const startExpanded = (url: string) => {
      setAoPageUrl(url);
      setAoFailed(false);
      setAoErrorReason('');
      setAoSnifferExpanded(true);
      setAoSnifferActive(true);
      setAoRequestKey((k) => k + 1);
      setAoResolving(true);
    };
    if (aoPageUrl) {
      startExpanded(aoPageUrl);
    } else {
      fetchAnimeOnMeta(anime.malId).then((meta) => {
        setAoMeta(meta);
        if (meta.pageUrl) startExpanded(meta.pageUrl);
        else showAoToast('Тайтл не найден на AnimeOn');
      });
    }
  }, [anime, aoPageUrl, showAoToast]);

  const handleSelectAoTrack = useCallback(
    (trackName: string) => {
      if (!anime) return;
      userExplicitAudioEpRef.current = `${anime.malId}:${episode}`;
      const nowPos = isEmbedMode
        ? currentTimeSec
        : videoRef.current?.getCurrentTime() ?? currentTimeSec;
      setResumePositionSec(nowPos);
      setPlayerError(null);
      setAoTrackName(trackName);
      setSelectedAudio('AO');
      setActiveDrawer('none');
      setPlaying(true);
      savePreferredAudioForAnime(anime.malId, 'AO').catch(() => {});
      savePreferredRuStudioForAnime(anime.malId, `AO:${trackName}`).catch(() => {});
      persistCurrentProgress(nowPos, durationSec, 'AO', subtitleOffsetSec);

      const isExpired =
        Boolean(aoResolved?.exp) && aoResolved!.exp * 1000 - Date.now() < 60000;
      if (!aoResolved || isExpired) {
        pendingAoTrackRef.current = trackName;
        setAoFailed(false);
        setAoErrorReason('');
        setAoStatusText('Подключаем AnimeOn 2.0 (1080p)…');
        if (aoPageUrl) {
          setAoRequestKey((k) => k + 1);
          setAoResolving(true);
          setAoSnifferActive(true);
        } else {
          setAoResolving(true);
          fetchAnimeOnMeta(anime.malId)
            .then((meta) => {
              setAoMeta(meta);
              if (meta.pageUrl && meta.hasSelfHosted) {
                setAoPageUrl(meta.pageUrl);
                setAoRequestKey((k) => k + 1);
                setAoSnifferActive(true);
              } else {
                setAoResolving(false);
                setAoSnifferActive(false);
                setAoFailed(true);
                pendingAoTrackRef.current = null;
                fallbackFromAnimeOn();
              }
            })
            .catch(() => {
              setAoResolving(false);
              setAoSnifferActive(false);
              setAoFailed(true);
              pendingAoTrackRef.current = null;
              fallbackFromAnimeOn();
            });
        }
      }
    },
    [
      anime,
      episode,
      aoResolved,
      aoPageUrl,
      isEmbedMode,
      currentTimeSec,
      durationSec,
      subtitleOffsetSec,
      persistCurrentProgress,
      fallbackFromAnimeOn,
    ]
  );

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
    }
    pendingAoTrackRef.current = null;
    setAoSnifferActive(false);
    setAoResolving(false);
    if (nextAudio === selectedAudio) return;
    const nowPos = isEmbedMode
      ? currentTimeSec
      : videoRef.current?.getCurrentTime() ?? currentTimeSec;
    setResumePositionSec(nowPos);
    setPlayerError(null);
    setSelectedAudio(nextAudio);
    if (anime) {
      savePreferredAudioForAnime(anime.malId, nextAudio).catch(() => {});
    }
    const savedNextOffset = anime
      ? await getSubtitleOffsetForAudio(anime.malId, nextAudio)
      : null;
    const nextOffset = savedNextOffset !== null ? savedNextOffset : 0;
    setSubtitleOffsetSec(nextOffset);
    persistCurrentProgress(nowPos, durationSec, nextAudio, nextOffset);
  };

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
      setSubtitlesEnabled(true);
    }
    setSelectedAudio(tracks.JP ? 'JP' : 'EN');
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
      sortedAoTracks.length +
      (hasEn ? 1 : 0) +
      (hasJp ? 1 : 0);

    let activeVoiceLabel = '🎙 Озвучка';
    if (selectedAudio === 'AO' && aoTrackName) {
      activeVoiceLabel = `🎙 ${aoTrackName} • 1080p`;
    } else if (selectedAudio === 'RU' && activeRuOpt) {
      activeVoiceLabel = activeRuOpt.isDub
        ? `🎙 ${activeRuOpt.studio} (Дубляж)`
        : `🎙 ${activeRuOpt.studio}`;
    } else if (selectedAudio === 'EN') {
      activeVoiceLabel = '🇬🇧 EN Дубляж';
    } else if (selectedAudio === 'JP') {
      activeVoiceLabel = '🇯🇵 JP Оригинал';
    } else if (ruVoiceLoading || aoResolving) {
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
          style={[styles.pill, (isVoiceDrawerOpen || selectedAudio === 'AO' || selectedAudio === 'RU') && styles.pillActive]}
          onPress={() => {
            setQualityMenuOpen(false);
            setActiveDrawer((d) => (d === 'ru_voice' ? 'none' : 'ru_voice'));
          }}
        >
          <Text
            style={[
              styles.pillText,
              (isVoiceDrawerOpen || selectedAudio === 'AO' || selectedAudio === 'RU') &&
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
      </ScrollView>
    );
  };

  const renderTopHeader = () => (
    <View
      style={[
        styles.topBar,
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
          <Text style={styles.epSubtitle}>Серия {episode}</Text>
          {activeSource?.sourceLabel ? (
            <View style={styles.sourceBadge}>
              <Text style={styles.sourceBadgeText}>{activeSource.sourceLabel}</Text>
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
          ☰ Серии ({episode}/{totalEpisodes})
        </Text>
      </TouchableOpacity>

      <View style={styles.topActions}>
        {!isEmbedMode && (
          <View style={styles.qualityAnchor}>
            <TouchableOpacity
              style={[styles.gearBtn, qualityMenuOpen && styles.gearBtnActive]}
              onPress={(e) => {
                e.stopPropagation?.();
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

        {Platform.OS !== 'web' && (
          <TouchableOpacity style={styles.epNavBtn} onPress={toggleOrientation}>
            <Text style={styles.epNavBtnText}>⛶</Text>
          </TouchableOpacity>
        )}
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
        {/* On-demand AnimeOn 2.0 WebView: mounted ONLY while resolving or manually opened */}
        {visible &&
        Platform.OS !== 'web' &&
        animeonLoggedIn &&
        aoPageUrl &&
        (aoSnifferActive || aoSnifferExpanded) ? (
          <AnimeOnStreamSniffer
            pageUrl={aoPageUrl}
            episode={episode}
            requestKey={aoRequestKey}
            expanded={aoSnifferExpanded}
            onCloseExpanded={() => {
              setAoSnifferExpanded(false);
              if (!aoResolving) setAoSnifferActive(false);
            }}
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
            <View style={styles.bottomBar}>{renderActionPills()}</View>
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
                setControlsVisible((v) => !v);
              }, 240);
            }}
          >
            {effectiveVideoUri ? (
              <VideoSurface
                key={`${effectiveVideoUri}-${playerResetKey}`}
                ref={videoRef}
                uri={effectiveVideoUri}
                headers={effectiveStreamHeaders}
                playing={playing}
                playbackRate={isSpeed2x ? 2 : 1}
                preferredQuality={qualityTarget}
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
                onEnded={() => setPlaying(false)}
                onError={(msg) => {
                  if (selectedAudio === 'AO') {
                    if (aoRetryCountRef.current < 1 && aoPageUrl) {
                      aoRetryCountRef.current += 1;
                      setAoRequestKey((k) => k + 1);
                      setAoResolving(true);
                      setAoSnifferActive(true);
                      return;
                    }
                    setAoFailed(true);
                    fallbackFromAnimeOn();
                    return;
                  }
                  showPlayerErrorDeferred(msg, 1100);
                }}
              />
            ) : (
              <View style={styles.emptyVideoPlaceholder}>
                {aoResolving && selectedAudio === 'AO' ? (
                  <>
                    <ActivityIndicator size="large" color={COLORS.accent} style={{ marginBottom: 14 }} />
                    <Text style={styles.emptyVideoTitle}>
                      {aoStatusText || 'Загружаем AnimeOn 2.0 (1080p)…'}
                    </Text>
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
              <View style={styles.errorBanner}>
                <Text style={styles.errorText}>{playerError}</Text>
                <TouchableOpacity
                  style={styles.errorDemoBtn}
                  onPress={() => {
                    setIsSpeed2x(false);
                    setPlayerError(null);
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
                      disabled={episode >= totalEpisodes}
                      style={[
                        styles.skipCircle,
                        episode >= totalEpisodes && styles.skipCircleDisabled,
                      ]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        if (episode < totalEpisodes) onChangeEpisode(episode + 1);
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

                {currentStreamUri && !isEmbedMode ? (
                  <TouchableOpacity
                    style={styles.floatingSkip85}
                    onPress={(e) => {
                      e.stopPropagation?.();
                      handleSeekBy(85);
                    }}
                  >
                    <Text style={styles.floatingSkip85Text}>+85с Опенинг ▸</Text>
                  </TouchableOpacity>
                ) : null}

                <View
                  style={[
                    styles.bottomBar,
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
                      <Text style={styles.timeLabel}>{formatTime(durationSec)}</Text>
                    </View>
                  ) : null}

                  {renderActionPills()}
                </View>
              </View>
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
                    setSubtitlesEnabled(true);
                  }}
                >
                  <Text style={styles.chipBtnText}>Включить</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.chipBtn, !subtitlesEnabled && styles.chipBtnSelected]}
                  onPress={() => setSubtitlesEnabled(false)}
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
                        setSubtitlesEnabled(true);
                      }}
                    >
                      <Text style={styles.chipBtnText}>{t.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {subLoadStatus ? <Text style={styles.subStatusText}>{subLoadStatus}</Text> : null}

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

              {referenceCues.length > 0 && (
                <TouchableOpacity
                  style={styles.uploadFileBtn}
                  disabled={translatingSubs}
                  onPress={async () => {
                    try {
                      setTranslatingSubs(true);
                      setSubLoadStatus(
                        `Переводим ${referenceCues.length} фраз EN→RU (тайминг 1:1)...`
                      );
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
                        setSubtitlesEnabled(true);
                        setSubtitleOffsetSec(0);
                      };
                      const full = await translateCuesEnToRu(
                        referenceCues,
                        serverUrl,
                        applyTr,
                        {
                          animeTitle: anime?.titleRu,
                          descriptionRu: anime?.descriptionRu,
                          aiApiKey: aiTranslateApiKey,
                        }
                      );
                      if (full.length > 0) {
                        applyTr(full);
                        setSubLoadStatus(
                          `Переведено фраз EN→RU: ${full.length} (синхронно 1:1)`
                        );
                      }
                    } catch {
                      setSubLoadStatus('Не удалось перевести EN субтитры');
                    } finally {
                      setTranslatingSubs(false);
                    }
                  }}
                >
                  <Text style={styles.uploadFileBtnText}>
                    {translatingSubs
                      ? '⏳ Переводим EN→RU...'
                      : `🌐 Перевести встроенные EN сабы на русский (${referenceCues.length} фраз)`}
                  </Text>
                </TouchableOpacity>
              )}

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
                Выбор серии ({totalEpisodes})
              </Text>
              <TouchableOpacity onPress={() => setActiveDrawer('none')}>
                <Text style={styles.drawerClose}>Закрыть ✕</Text>
              </TouchableOpacity>
            </View>
            <ScrollView style={styles.drawerScroll}>
              <View style={styles.epDrawerGrid}>
                {Array.from({ length: totalEpisodes }, (_, i) => i + 1).map((epNum) => {
                  const active = epNum === episode;
                  return (
                    <TouchableOpacity
                      key={epNum}
                      style={[styles.epDrawerItem, active && styles.epDrawerItemActive]}
                      onPress={() => {
                        setActiveDrawer('none');
                        if (epNum !== episode) onChangeEpisode(epNum);
                      }}
                    >
                      <Text
                        style={[
                          styles.epDrawerItemText,
                          active && styles.epDrawerItemTextActive,
                        ]}
                      >
                        Серия {epNum}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        )}

        {/* AnimeOn 2.0 Audio Tracks Drawer (native-only) */}
        {activeDrawer === 'animeon' && (
          <View style={styles.drawer}>
            <View style={styles.drawerHeader}>
              <Text style={styles.drawerTitle}>
                ⚡ AnimeOn 2.0 (1080p) • Серия {episode}
              </Text>
              <TouchableOpacity onPress={() => setActiveDrawer('none')}>
                <Text style={styles.drawerClose}>Закрыть ✕</Text>
              </TouchableOpacity>
            </View>
            <ScrollView style={styles.drawerScroll}>
              <Text style={styles.ruVoiceHint}>
                Единый 1080p мастер-поток AnimeOn 2.0: переключение студий происходит мгновенно без перезагрузки видео.
              </Text>
              {sortedAoTracks.length === 0 ? (
                <Text style={styles.ruVoiceHint}>
                  Список аудиодорожек AnimeOn 2.0 пока пуст.
                </Text>
              ) : (
                <View style={styles.ruVoiceList}>
                  {sortedAoTracks.map((t) => {
                    const active = selectedAudio === 'AO' && aoTrackName === t.displayName;
                    return (
                      <TouchableOpacity
                        key={`ao-track-${t.index}-${t.displayName}`}
                        style={[
                          styles.ruVoiceRow,
                          t.isDub && styles.ruVoiceRowDub,
                          active && styles.ruVoiceRowActive,
                        ]}
                        onPress={() => handleSelectAoTrack(t.displayName)}
                      >
                        <View style={styles.ruVoiceRowMeta}>
                          <Text style={styles.ruVoiceStudioText}>{t.displayName}</Text>
                          <Text style={styles.ruVoicePlayerText}>
                            AnimeOn 2.0 • {t.lang || 'ru'}
                          </Text>
                        </View>
                        <View style={styles.ruVoiceBadges}>
                          {t.isDub && (
                            <View style={styles.dubBadge}>
                              <Text style={styles.dubBadgeText}>★ ДУБЛЯЖ</Text>
                            </View>
                          )}
                          {active && <Text style={styles.ruVoiceActiveMark}>✓</Text>}
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </ScrollView>
          </View>
        )}

        {/* Unified Voiceover & Audio Drawer: RU Dub -> EN Dub -> JP Orig -> Other RU Voices */}
        {activeDrawer === 'ru_voice' && (() => {
          const aoDubTracks = sortedAoTracks.filter((t) => t.isDub);
          const aoEngTracks = sortedAoTracks.filter((t) => t.isEng);
          const aoJpTracks = sortedAoTracks.filter((t) => t.isOrigJp);
          const aoOtherTracks = sortedAoTracks.filter(
            (t) => !t.isDub && !t.isEng && !t.isOrigJp
          );
          const ruDubOptions = ruVoiceOptions.filter((o) => o.isDub);
          const ruOtherOptions = ruVoiceOptions.filter((o) => !o.isDub);
          const hasEn = availableAudioKeys.includes('EN') || aoEngTracks.length > 0;
          const hasJp = availableAudioKeys.includes('JP') || aoJpTracks.length > 0;

          return (
            <View style={styles.drawer}>
              <View style={styles.drawerHeader}>
                <Text style={styles.drawerTitle}>
                  🎙 Озвучка • Серия {episode}
                </Text>
                <TouchableOpacity onPress={() => setActiveDrawer('none')}>
                  <Text style={styles.drawerClose}>Закрыть ✕</Text>
                </TouchableOpacity>
              </View>
              <ScrollView style={styles.drawerScroll}>
                {/* Native AnimeOn 2.0 status & quick actions */}
                {Platform.OS !== 'web' && animeonLoggedIn && (
                  <View style={styles.aoStatusBar}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.aoStatusBarTitle}>
                        ⚡ AnimeOn 2.0 (1080p)
                      </Text>
                      <Text style={styles.aoStatusBarSub}>
                        {aoResolved
                          ? `Готово • ${sortedAoTracks.length} дорожек${aoMasterParsed?.heights?.length ? ` (${aoMasterParsed.heights[0]}p)` : ''}`
                          : aoResolving
                          ? aoStatusText || 'Загружаем 1080p поток…'
                          : aoFailed
                          ? aoStatusText || `Ошибка (${aoErrorReason || 'не найдено'})`
                          : sortedAoTracks.length > 0
                          ? `Доступно • ${sortedAoTracks.length} дорожек (нажми для запуска)`
                          : aoStatusText || 'Ожидание…'}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={styles.aoStatusBtn}
                      onPress={handleAoRetry}
                    >
                      <Text style={styles.aoStatusBtnText}>↻</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.aoStatusBtn, styles.aoStatusBtnAccent]}
                      onPress={handleAoOpenExpanded}
                    >
                      <Text style={styles.aoStatusBtnText}>Окно</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {/* 1. РУССКИЙ ДУБЛЯЖ */}
                {(aoDubTracks.length > 0 || ruDubOptions.length > 0) && (
                  <View style={styles.voiceSection}>
                    <Text style={styles.voiceSectionTitle}>★ РУССКИЙ ДУБЛЯЖ</Text>
                    <View style={styles.ruVoiceList}>
                      {aoDubTracks.map((t) => {
                        const active = selectedAudio === 'AO' && aoTrackName === t.displayName;
                        return (
                          <TouchableOpacity
                            key={`ao-dub-${t.index}-${t.displayName}`}
                            style={[styles.ruVoiceRow, styles.ruVoiceRowDub, active && styles.ruVoiceRowActive]}
                            onPress={() => handleSelectAoTrack(t.displayName)}
                          >
                            <View style={styles.ruVoiceRowMeta}>
                              <Text style={styles.ruVoiceStudioText}>{t.displayName}</Text>
                              <Text style={styles.ruVoicePlayerText}>
                                {aoResolved ? 'AnimeOn 2.0 • Мгновенное переключение' : 'AnimeOn 2.0 • Загрузит 1080p по клику'}
                              </Text>
                            </View>
                            <View style={styles.ruVoiceBadges}>
                              <View style={styles.hdBadge}>
                                <Text style={styles.hdBadgeText}>1080p</Text>
                              </View>
                              <View style={styles.dubBadge}>
                                <Text style={styles.dubBadgeText}>ДУБЛЯЖ</Text>
                              </View>
                              {active && <Text style={styles.ruVoiceActiveMark}>✓</Text>}
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                      {ruDubOptions.map((opt) => {
                        const active = selectedAudio === 'RU' && selectedRuVoiceId === opt.id;
                        const busy = resolvingRuStreamId === opt.id;
                        return (
                          <TouchableOpacity
                            key={opt.id}
                            style={[styles.ruVoiceRow, styles.ruVoiceRowDub, active && styles.ruVoiceRowActive]}
                            disabled={Boolean(resolvingRuStreamId)}
                            onPress={() => handleSelectRuVoice(opt, true)}
                          >
                            <View style={styles.ruVoiceRowMeta}>
                              <Text style={styles.ruVoiceStudioText}>{opt.studio}</Text>
                              <Text style={styles.ruVoicePlayerText}>{opt.player}</Text>
                            </View>
                            <View style={styles.ruVoiceBadges}>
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
                    <View style={styles.ruVoiceList}>
                      {availableAudioKeys.includes('EN') && (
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
                      )}
                      {aoEngTracks.map((t) => {
                        const active = selectedAudio === 'AO' && aoTrackName === t.displayName;
                        return (
                          <TouchableOpacity
                            key={`ao-eng-${t.index}-${t.displayName}`}
                            style={[styles.ruVoiceRow, active && styles.ruVoiceRowActive]}
                            onPress={() => handleSelectAoTrack(t.displayName)}
                          >
                            <View style={styles.ruVoiceRowMeta}>
                              <Text style={styles.ruVoiceStudioText}>English Dub</Text>
                              <Text style={styles.ruVoicePlayerText}>AnimeOn 2.0 • 1080p</Text>
                            </View>
                            <View style={styles.ruVoiceBadges}>
                              <View style={styles.hdBadge}>
                                <Text style={styles.hdBadgeText}>1080p</Text>
                              </View>
                              {active && <Text style={styles.ruVoiceActiveMark}>✓</Text>}
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                )}

                {/* 3. ЯПОНСКИЙ ОРИГИНАЛ */}
                {hasJp && (
                  <View style={styles.voiceSection}>
                    <Text style={styles.voiceSectionTitle}>🇯🇵 ОРИГИНАЛ</Text>
                    <View style={styles.ruVoiceList}>
                      {availableAudioKeys.includes('JP') && (
                        <TouchableOpacity
                          style={[styles.ruVoiceRow, selectedAudio === 'JP' && styles.ruVoiceRowActive]}
                          onPress={() => {
                            handleSwitchAudio('JP');
                            setActiveDrawer('none');
                          }}
                        >
                          <View style={styles.ruVoiceRowMeta}>
                            <Text style={styles.ruVoiceStudioText}>Японский оригинал</Text>
                            <Text style={styles.ruVoicePlayerText}>Anikoto Direct</Text>
                          </View>
                          {selectedAudio === 'JP' && <Text style={styles.ruVoiceActiveMark}>✓</Text>}
                        </TouchableOpacity>
                      )}
                      {aoJpTracks.map((t) => {
                        const active = selectedAudio === 'AO' && aoTrackName === t.displayName;
                        return (
                          <TouchableOpacity
                            key={`ao-jp-${t.index}-${t.displayName}`}
                            style={[styles.ruVoiceRow, active && styles.ruVoiceRowActive]}
                            onPress={() => handleSelectAoTrack(t.displayName)}
                          >
                            <View style={styles.ruVoiceRowMeta}>
                              <Text style={styles.ruVoiceStudioText}>Японский оригинал</Text>
                              <Text style={styles.ruVoicePlayerText}>AnimeOn 2.0 • 1080p</Text>
                            </View>
                            <View style={styles.ruVoiceBadges}>
                              <View style={styles.hdBadge}>
                                <Text style={styles.hdBadgeText}>1080p</Text>
                              </View>
                              {active && <Text style={styles.ruVoiceActiveMark}>✓</Text>}
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                )}

                {/* 4. ДРУГИЕ РУССКИЕ ОЗВУЧКИ */}
                {(aoOtherTracks.length > 0 || ruOtherOptions.length > 0 || ruVoiceLoading) && (
                  <View style={styles.voiceSection}>
                    <Text style={styles.voiceSectionTitle}>🇷🇺 ДРУГИЕ РУССКИЕ ОЗВУЧКИ</Text>
                    {ruVoiceLoading && ruOtherOptions.length === 0 && aoOtherTracks.length === 0 ? (
                      <View style={styles.ruVoiceLoadingBox}>
                        <ActivityIndicator size="small" color={COLORS.accent} />
                        <Text style={styles.ruVoiceHint}>Ищем русские озвучки…</Text>
                      </View>
                    ) : (
                      <View style={styles.ruVoiceList}>
                        {aoOtherTracks.map((t) => {
                          const active = selectedAudio === 'AO' && aoTrackName === t.displayName;
                          return (
                            <TouchableOpacity
                              key={`ao-oth-${t.index}-${t.displayName}`}
                              style={[styles.ruVoiceRow, active && styles.ruVoiceRowActive]}
                              onPress={() => handleSelectAoTrack(t.displayName)}
                            >
                              <View style={styles.ruVoiceRowMeta}>
                                <Text style={styles.ruVoiceStudioText}>{t.displayName}</Text>
                                <Text style={styles.ruVoicePlayerText}>
                                  {aoResolved ? 'AnimeOn 2.0 • Мгновенное переключение' : 'AnimeOn 2.0 • Загрузит 1080p по клику'}
                                </Text>
                              </View>
                              <View style={styles.ruVoiceBadges}>
                                <View style={styles.hdBadge}>
                                  <Text style={styles.hdBadgeText}>1080p</Text>
                                </View>
                                {active && <Text style={styles.ruVoiceActiveMark}>✓</Text>}
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                        {ruOtherOptions.map((opt) => {
                          const active = selectedAudio === 'RU' && selectedRuVoiceId === opt.id;
                          const busy = resolvingRuStreamId === opt.id;
                          const has1080 = Boolean(
                            opt.directVariants?.some((v) => (v.height || 0) >= 1080)
                          );
                          return (
                            <TouchableOpacity
                              key={opt.id}
                              style={[styles.ruVoiceRow, active && styles.ruVoiceRowActive]}
                              disabled={Boolean(resolvingRuStreamId)}
                              onPress={() => handleSelectRuVoice(opt, true)}
                            >
                              <View style={styles.ruVoiceRowMeta}>
                                <Text style={styles.ruVoiceStudioText}>{opt.studio}</Text>
                                <Text style={styles.ruVoicePlayerText}>{opt.player}</Text>
                              </View>
                              <View style={styles.ruVoiceBadges}>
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

        {aoToast ? (
          <View pointerEvents="none" style={styles.aoToastWrap}>
            <Text style={styles.aoToastText}>{aoToast}</Text>
          </View>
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
    gap: 10,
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
    color: '#E2E8F0',
    fontSize: 12,
    textShadowColor: 'rgba(0, 0, 0, 0.85)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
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
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 20,
    marginHorizontal: 6,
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
    paddingHorizontal: 11,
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
  epNavBtn: {
    backgroundColor: 'rgba(15, 18, 26, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingHorizontal: 10,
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
});