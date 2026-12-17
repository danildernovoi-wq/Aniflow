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
  getSubtitleOffsetForAudio,
  savePreferredAudioForAnime,
  saveSubtitleOffsetForAudio,
} from '../storage/appStorage';
import { COLORS, formatTime } from '../theme/colors';
import {
  AnimeItem,
  EpisodeSource,
  SubtitleCue,
  SubtitleTrack,
  VideoStreamVariant,
  WatchProgress,
} from '../types/anime';
import {
  detectStreamKind,
  extractYouTubeId,
  normalizeEmbedUrl,
} from '../utils/streamUrl';
import { detectSubtitleFormat, findActiveCues, parseSubtitles } from '../utils/subtitles';
import { alignSubtitlesToReference } from '../utils/subtitleAutoSync';
import { translateCuesEnToRu } from '../utils/subtitleTranslator';
import { findThumbnailCue, parseThumbnailVtt, ThumbnailCue } from '../utils/thumbnails';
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
  const [qualityMode, setQualityMode] = useState<'1080p' | 'auto'>('1080p');
  const [qualityMenuOpen, setQualityMenuOpen] = useState<boolean>(false);
  const [playing, setPlaying] = useState<boolean>(true);
  const [buffering, setBuffering] = useState<boolean>(false);
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(0);
  const [durationSec, setDurationSec] = useState<number>(0);
  const [resumePositionSec, setResumePositionSec] = useState<number>(0);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [controlsVisible, setControlsVisible] = useState<boolean>(true);
  const [isSpeed2x, setIsSpeed2x] = useState<boolean>(false);
  const skipToggleAfterLongPressRef = useRef<boolean>(false);
  const [doubleTapFeedback, setDoubleTapFeedback] = useState<'left' | 'right' | null>(null);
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
  const [activeDrawer, setActiveDrawer] = useState<'none' | 'subtitles' | 'source'>('none');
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

          const fullCues = await translateCuesEnToRu(refCues, serverUrl, applyTranslatedTrack);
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
    [anime, episode, openSubtitlesApiKey, serverUrl, streamHeaders]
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
        currentSourceRef.current = resolved;
        setActiveSource(resolved);
        const subs = resolved.subtitles || [];
        setSubtitleTracks(subs);
        setSelectedSubId(subs[0]?.id || null);
        if (subs.length > 0) setSubtitlesEnabled(true);

        const sp = savedProgressRef.current;
        const savedAnimeAudio = await getPreferredAudioForAnime(anime.malId);
        const audioPref = savedAnimeAudio || sp?.preferredAudio || 'JP';
        const avail = Object.keys(resolved.tracks || {});
        setSelectedAudio(avail.includes(audioPref) ? audioPref : avail[0] || 'JP');
        setSnifferOpen(false);
        ensureAutoRussianSubtitles(resolved);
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
      currentSourceRef.current = direct;
      setActiveSource(direct);
      const subs = direct.subtitles || [];
      setSubtitleTracks(subs);
      setSelectedSubId(subs[0]?.id || null);
      if (subs.length > 0) setSubtitlesEnabled(true);

      const sp = savedProgressRef.current;
      const savedAnimeAudio = await getPreferredAudioForAnime(anime.malId);
      const audioPref = savedAnimeAudio || sp?.preferredAudio || 'JP';
      const avail = Object.keys(direct.tracks || {});
      setSelectedAudio(avail.includes(audioPref) ? audioPref : avail[0] || 'JP');
      setSnifferOpen(false);
      ensureAutoRussianSubtitles(direct);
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

    const sp = savedProgressRef.current;
    const startAudio = sp?.preferredAudio || 'JP';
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
    if (availableAudioKeys.length > 0 && !availableAudioKeys.includes(selectedAudio)) {
      setSelectedAudio(availableAudioKeys[0]);
    }
  }, [availableAudioKeys, selectedAudio]);

  const currentVariant = useMemo(() => {
    const variants = activeSource?.tracks?.[selectedAudio] || [];
    if (variants.length === 0) return null;
    return variants.find((v) => v.quality === selectedQuality) || variants[0];
  }, [activeSource, selectedAudio, selectedQuality]);

  const availableQualities = useMemo(() => {
    const list = activeSource?.tracks?.[selectedAudio] || [];
    return list.map((v) => v.quality || '1080p');
  }, [activeSource, selectedAudio]);

  const currentStreamUri = currentVariant?.url || '';
  const effectiveVideoUri = useMemo(() => {
    if (!currentStreamUri) return '';
    if (
      qualityMode === '1080p' &&
      currentStreamUri.includes('/api/proxy?') &&
      !/[?&]quality=/.test(currentStreamUri)
    ) {
      return `${currentStreamUri}&quality=1080p`;
    }
    return currentStreamUri;
  }, [currentStreamUri, qualityMode]);

  const effectiveStreamHeaders = useMemo<Record<string, string> | undefined>(() => {
    const merged: Record<string, string> = {
      ...(activeSource?.isDemo ? {} : streamHeaders || {}),
      ...(activeSource?.headers || {}),
      ...(currentVariant?.headers || {}),
    };
    return Object.keys(merged).length > 0 ? merged : undefined;
  }, [activeSource?.isDemo, activeSource?.headers, currentVariant?.headers, streamHeaders]);

  const currentStreamKind = useMemo(() => {
    if (!currentStreamUri) return 'mp4';
    return currentVariant?.type || detectStreamKind(currentStreamUri);
  }, [currentVariant, currentStreamUri]);

  const currentYouTubeId = useMemo(() => {
    return currentStreamKind === 'youtube' ? extractYouTubeId(currentStreamUri) : null;
  }, [currentStreamKind, currentStreamUri]);

  const isEmbedMode = currentStreamKind === 'youtube' || currentStreamKind === 'embed';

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

  const handleClose = async () => {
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

  const renderActionPills = () => (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.pillsRow}
    >
      {availableAudioKeys.map((dubKey) => {
        const active = selectedAudio === dubKey;
        const label =
          dubKey === 'JP'
            ? '🇯🇵 JP Оригинал'
            : dubKey === 'EN'
            ? '🇬🇧 EN Дубляж'
            : `🔊 ${dubKey}`;
        return (
          <TouchableOpacity
            key={dubKey}
            style={[styles.pill, active && styles.pillActive]}
            onPress={() => handleSwitchAudio(dubKey)}
          >
            <Text style={[styles.pillText, active && styles.pillTextActive]}>{label}</Text>
          </TouchableOpacity>
        );
      })}

      {!isEmbedMode &&
        availableQualities.length > 1 &&
        availableQualities.map((q) => {
          const active = selectedQuality === q;
          return (
            <TouchableOpacity
              key={q}
              style={[styles.pill, active && styles.pillQualityActive]}
              onPress={() => handleSwitchQuality(q)}
            >
              <Text style={[styles.pillText, active && styles.pillTextActive]}>{q}</Text>
            </TouchableOpacity>
          );
        })}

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

      {(episode > 1 || episode < totalEpisodes) && (
        <View style={styles.centerEpNav}>
          {episode > 1 && (
            <TouchableOpacity
              style={styles.epCenterNavBtn}
              onPress={(e) => {
                e.stopPropagation?.();
                onChangeEpisode(episode - 1);
              }}
            >
              <Text style={styles.epCenterNavText}>‹ {episode - 1}</Text>
            </TouchableOpacity>
          )}
          {episode < totalEpisodes && (
            <TouchableOpacity
              style={[styles.epCenterNavBtn, styles.epCenterNextBtn]}
              onPress={(e) => {
                e.stopPropagation?.();
                onChangeEpisode(episode + 1);
              }}
            >
              <Text style={styles.epCenterNavText}>Серия {episode + 1} ›</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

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
                ⚙ {qualityMode === '1080p' ? '1080p' : 'Авто'}
              </Text>
            </TouchableOpacity>

            {qualityMenuOpen && (
              <View style={styles.qualityPopover}>
                {(
                  [
                    { key: '1080p', label: '1080p' },
                    { key: 'auto', label: 'Авто' },
                  ] as const
                ).map((opt) => {
                  const active = qualityMode === opt.key;
                  return (
                    <TouchableOpacity
                      key={opt.key}
                      style={[styles.qualityOption, active && styles.qualityOptionActive]}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        if (qualityMode !== opt.key) {
                          const nowPos = videoRef.current?.getCurrentTime() ?? currentTimeSec;
                          setResumePositionSec(nowPos);
                          setQualityMode(opt.key);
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
                        {active ? `✓ ${opt.label}` : opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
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
              if (
                currentStreamUri &&
                !isEmbedMode &&
                side !== 'center' &&
                lastTapRef.current.side === side &&
                now - lastTapRef.current.time < 280
              ) {
                if (singleTapTimerRef.current) {
                  clearTimeout(singleTapTimerRef.current);
                  singleTapTimerRef.current = null;
                }
                lastTapRef.current = { time: 0, side: 'center' };
                handleSeekBy(side === 'left' ? -10 : 10);
                setDoubleTapFeedback(side);
                setTimeout(() => setDoubleTapFeedback(null), 550);
                return;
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
                ref={videoRef}
                uri={effectiveVideoUri}
                headers={effectiveStreamHeaders}
                playing={playing}
                playbackRate={isSpeed2x ? 2 : 1}
                preferredQuality={qualityMode}
                initialPositionSec={resumePositionSec}
                onProgress={handleProgress}
                onReady={(dur, embedded) => {
                  if (dur > 0) setDurationSec(dur);
                  setEmbeddedAudioTracks(embedded);
                  setPlayerError((prev) => (prev ? null : prev));
                }}
                onBufferingChange={setBuffering}
                onEnded={() => setPlaying(false)}
                onError={(msg) => setPlayerError(msg)}
              />
            ) : (
              <View style={styles.emptyVideoPlaceholder}>
                <Text style={styles.emptyVideoTitle}>
                  {snifferOpen ? snifferStatus : `Серия ${episode} • Поток не загружен`}
                </Text>
                <TouchableOpacity style={styles.demoPrimaryBtn} onPress={startAnikotoAutoSniff}>
                  <Text style={styles.demoPrimaryBtnText}>
                    🔍 Найти и запустить серию с Anikoto
                  </Text>
                </TouchableOpacity>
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

            {doubleTapFeedback ? (
              <View
                pointerEvents="none"
                style={[
                  styles.doubleTapBadge,
                  doubleTapFeedback === 'left' ? { left: 28 } : { right: 28 },
                ]}
              >
                <Text style={styles.doubleTapText}>
                  {doubleTapFeedback === 'left' ? '⏪ -10с' : '+10с ⏩'}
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
                <TouchableOpacity style={styles.errorDemoBtn} onPress={startAnikotoAutoSniff}>
                  <Text style={styles.errorDemoBtnText}>Переискать</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {controlsVisible && (
              <View pointerEvents="box-none" style={styles.controlsOverlay}>
                {renderTopHeader()}

                {currentStreamUri ? (
                  <View pointerEvents="box-none" style={styles.centerControls}>
                    <TouchableOpacity
                      style={styles.skipCircle}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        handleSeekBy(-10);
                      }}
                    >
                      <Text style={styles.skipText}>-10с</Text>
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
                      style={styles.skipCircle}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        handleSeekBy(10);
                      }}
                    >
                      <Text style={styles.skipText}>+10с</Text>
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
                      const full = await translateCuesEnToRu(referenceCues, serverUrl, applyTr);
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
  centerEpNav: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 6,
  },
  epCenterNavBtn: {
    backgroundColor: 'rgba(15, 18, 26, 0.68)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  epCenterNextBtn: {
    backgroundColor: 'rgba(139, 92, 246, 0.35)',
    borderColor: 'rgba(167, 139, 250, 0.6)',
  },
  epCenterNavText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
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
    top: '44%',
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    zIndex: 45,
  },
  doubleTapText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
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