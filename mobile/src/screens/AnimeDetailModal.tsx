import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import {
  ExternalRatings,
  fetchAnimeByMalId,
  fetchCoverOptionsForAnime,
  fetchExternalRatings,
  resolveAnimePoster,
} from '../api/catalog';
import {
  fetchAnimeEpisodeMeta,
  formatRussianDate,
  resolveResumeEpisodeSkippingFillers,
} from '../api/episodeMetaClient';
import { fetchServerEpisodes } from '../api/sourceClient';
import { fetchAnimeFranchise } from '../api/franchiseClient';
import { fetchSimilarAnime } from '../api/discoveryClient';
import {
  getPartEpisodeOffset,
  GroupedSeason,
  groupMainSeasonNodes,
  isMainSeasonNode,
  isWatchableChronologyNode,
} from '../utils/franchiseSeasons';
import {
  getPreferredAudioForAnime,
  getPreferredRuStudioForAnime,
  getPreferredSubtitlesEnabledForAnime,
  makeEpisodeKey,
  savePreferredAudioForAnime,
  savePreferredRuStudioForAnime,
} from '../storage/appStorage';
import {
  fetchRuVoiceOptions,
  getCachedRuVoiceOptions,
  normalizeStudioKey,
} from '../utils/ruVoiceResolver';
import { COLORS, formatTime, getRatingColor } from '../theme/colors';
import {
  AnimeEpisodeMeta,
  AnimeItem,
  CoverOption,
  CoverQualityMode,
  EpisodeSource,
  FranchiseNode,
  RuVoiceOption,
  ServerConfig,
  ServerEpisodeSummary,
  WatchProgress,
} from '../types/anime';
import {
  generateEpisodesFromTemplate,
  ParsedPlaylistEpisode,
  parseSeasonPlaylist,
} from '../utils/playlistParser';

interface AnimeDetailModalProps {
  visible: boolean;
  anime: AnimeItem | null;
  isFavorite: boolean;
  isWatched?: boolean;
  userRating?: number;
  serverConfig: ServerConfig;
  savedProgress?: WatchProgress;
  customLinks: Record<string, EpisodeSource>;
  coverQualityMode: CoverQualityMode;
  customCovers: Record<string, string>;
  skipFillers?: boolean;
  onClose: () => void;
  onToggleFavorite: (anime: AnimeItem) => void;
  onToggleWatched?: (anime: AnimeItem) => void;
  onRateAnime?: (anime: AnimeItem, rating: number | null) => void;
  onSelectRelatedAnime?: (malId: string, fallback?: Partial<AnimeItem>) => void;
  onPlayEpisode: (anime: AnimeItem, episode: number, totalEpisodes: number) => void;
  onSelectCustomCover: (malId: string, coverUrl: string | null) => void;
  onBatchImportSeason: (params: {
    malId: string;
    animeTitle: string;
    episodes: ParsedPlaylistEpisode[];
    targetAudio: 'JP' | 'EN';
  }) => void;
  onClearSeasonLinks: (malId: string) => void;
}

export const AnimeDetailModal: React.FC<AnimeDetailModalProps> = ({
  visible,
  anime,
  isFavorite,
  isWatched = false,
  userRating,
  serverConfig,
  savedProgress,
  customLinks,
  coverQualityMode,
  customCovers,
  skipFillers = false,
  onClose,
  onToggleFavorite,
  onToggleWatched,
  onRateAnime,
  onSelectRelatedAnime,
  onPlayEpisode,
  onSelectCustomCover,
  onBatchImportSeason,
  onClearSeasonLinks,
}) => {
  const [serverEpisodes, setServerEpisodes] = useState<Record<number, ServerEpisodeSummary>>({});
  const [franchiseNodes, setFranchiseNodes] = useState<FranchiseNode[]>([]);
  const [loadingFranchise, setLoadingFranchise] = useState<boolean>(false);
  const [descExpanded, setDescExpanded] = useState<boolean>(false);
  const [selectedEp, setSelectedEp] = useState<number>(1);
  const [ruVoices, setRuVoices] = useState<RuVoiceOption[]>([]);
  const [externalRatings, setExternalRatings] = useState<ExternalRatings>({
    kpRating: null,
    imdbRating: null,
  });
  const [episodeMeta, setEpisodeMeta] = useState<AnimeEpisodeMeta | null>(null);
  const [scheduleModalOpen, setScheduleModalOpen] = useState<boolean>(false);
  const [posterModalOpen, setPosterModalOpen] = useState<boolean>(false);
  const [hdPosterLoaded, setHdPosterLoaded] = useState<boolean>(false);
  const [prefAudio, setPrefAudio] = useState<string>('EN');
  const [prefRuStudio, setPrefRuStudio] = useState<string>('');
  const [prefSubsOn, setPrefSubsOn] = useState<boolean | null>(null);
  const [switchingSeasonId, setSwitchingSeasonId] = useState<string | null>(null);
  const [loadingVoices, setLoadingVoices] = useState<boolean>(false);
  const [rootSeasonAnime, setRootSeasonAnime] = useState<AnimeItem | null>(null);
  const rootSeasonCacheRef = useRef<Record<string, AnimeItem>>({});
  const lastSelectedStudioRef = useRef<string>('');
  const franchiseNodesRef = useRef<FranchiseNode[]>([]);
  const timelineScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const timelineScrollXRef = useRef<number>(0);

  useEffect(() => {
    franchiseNodesRef.current = franchiseNodes;
  }, [franchiseNodes]);

  useEffect(() => {
    setSwitchingSeasonId(null);
    setPosterModalOpen(false);
    setHdPosterLoaded(false);
  }, [visible, anime?.malId]);

  const scrollTimelineBy = (delta: number) => {
    const nextX = Math.max(0, timelineScrollXRef.current + delta);
    timelineScrollXRef.current = nextX;
    timelineScrollRef.current?.scrollTo({ x: nextX, animated: true });
  };

  // Cover picker state
  const [showCoverPicker, setShowCoverPicker] = useState<boolean>(false);
  const [coverOptions, setCoverOptions] = useState<CoverOption[]>([]);
  const [loadingCovers, setLoadingCovers] = useState<boolean>(false);
  const [customCoverInput, setCustomCoverInput] = useState<string>('');

  // Batch season importer state
  const [showBatchImporter, setShowBatchImporter] = useState<boolean>(false);
  const [importMode, setImportMode] = useState<'list' | 'template'>('list');
  const [importAudio, setImportAudio] = useState<'JP' | 'EN'>('JP');
  const [playlistText, setPlaylistText] = useState<string>('');
  const [startEpInput, setStartEpInput] = useState<string>('1');
  const [templateVideoUrl, setTemplateVideoUrl] = useState<string>('');
  const [templateSubUrl, setTemplateSubUrl] = useState<string>('');
  const [templateFromEp, setTemplateFromEp] = useState<string>('1');
  const [templateToEp, setTemplateToEp] = useState<string>('12');
  const [importStatusMsg, setImportStatusMsg] = useState<string>('');
  const [similarAnime, setSimilarAnime] = useState<AnimeItem[]>([]);
  const [movieDurationMin, setMovieDurationMin] = useState<number | null>(null);
  const [epRangeIdx, setEpRangeIdx] = useState<number>(0);
  const pendingPartEpRef = useRef<{ malId: string; ep: number } | null>(null);
  const similarScrollRef = useRef<any>(null);
  const similarScrollXRef = useRef<number>(0);

  useEffect(() => {
    if (!visible || !anime?.malId || anime.kind !== 'movie') {
      setMovieDurationMin(null);
      return;
    }
    if (anime.durationMin && anime.durationMin > 0) {
      setMovieDurationMin(anime.durationMin);
      return;
    }
    let cancelled = false;
    setMovieDurationMin(null);
    fetchAnimeByMalId(anime.malId)
      .then((full) => {
        if (!cancelled && full?.durationMin && full.durationMin > 0) {
          setMovieDurationMin(full.durationMin);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visible, anime?.malId, anime?.kind, anime?.durationMin]);

  useEffect(() => {
    if (!visible || !anime?.malId) {
      setSimilarAnime([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchSimilarAnime(anime.malId, 14)
        .then((res) => {
          if (!cancelled) setSimilarAnime(res);
        })
        .catch(() => {
          if (!cancelled) setSimilarAnime([]);
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [visible, anime?.malId]);

  useEffect(() => {
    let cancelled = false;
    async function checkEpisodes() {
      if (!visible || !anime) return;
      setServerEpisodes({});
      setShowCoverPicker(false);
      setShowBatchImporter(false);
      setImportStatusMsg('');
      const defaultTotal =
        anime.episodesAired > 0
          ? Math.max(anime.episodesAired, anime.episodesTotal)
          : anime.episodesTotal || 12;
      setTemplateToEp(String(Math.max(1, defaultTotal)));

      const list = await fetchServerEpisodes(serverConfig, anime.malId);
      if (cancelled) return;
      const map: Record<number, ServerEpisodeSummary> = {};
      for (const ep of list) {
        map[ep.number] = ep;
      }
      setServerEpisodes(map);
    }
    checkEpisodes();
    return () => {
      cancelled = true;
    };
  }, [visible, anime, serverConfig]);

  useEffect(() => {
    let cancelled = false;
    async function loadCovers() {
      if (!showCoverPicker || !anime) return;
      setLoadingCovers(true);
      const opts = await fetchCoverOptionsForAnime(anime);
      if (!cancelled) {
        setCoverOptions(opts);
        setLoadingCovers(false);
      }
    }
    loadCovers();
    return () => {
      cancelled = true;
    };
  }, [showCoverPicker, anime]);

  useEffect(() => {
    let cancelled = false;
    async function loadFranchise() {
      if (!visible || !anime?.malId) {
        setFranchiseNodes([]);
        return;
      }
      const alreadyInCurrent = franchiseNodesRef.current.some(
        (n) => n.malId === anime.malId
      );
      if (!alreadyInCurrent) {
        setLoadingFranchise(true);
      }
      try {
        const nodes = await fetchAnimeFranchise(anime.malId, serverConfig.serverUrl, {
          titleRu: anime.titleRu,
          titleEn: anime.titleEn,
          titleRomaji: anime.titleRomaji,
        });
        if (!cancelled && (nodes.length > 0 || !alreadyInCurrent)) {
          setFranchiseNodes(nodes);
        }
      } catch {
        if (!cancelled && !alreadyInCurrent) {
          setFranchiseNodes([]);
        }
      } finally {
        if (!cancelled) {
          setLoadingFranchise(false);
        }
      }
    }
    loadFranchise();
    return () => {
      cancelled = true;
    };
  }, [visible, anime?.malId, serverConfig.serverUrl]);

  const customEpisodeCountForAnime = useMemo(() => {
    if (!anime) return 0;
    const prefix = `${anime.malId}:`;
    return Object.keys(customLinks).filter((k) => k.startsWith(prefix)).length;
  }, [anime, customLinks]);

  const maxCustomEpisodeNum = useMemo(() => {
    if (!anime) return 0;
    const prefix = `${anime.malId}:`;
    let maxEp = 0;
    for (const k of Object.keys(customLinks)) {
      if (k.startsWith(prefix)) {
        const ep = Number(k.slice(prefix.length));
        if (ep > maxEp) maxEp = ep;
      }
    }
    return maxEp;
  }, [anime, customLinks]);

  const totalEpisodes = useMemo(() => {
    if (!anime) return 1;
    const baseCount =
      anime.episodesTotal > 0 && anime.status !== 'ongoing'
        ? anime.episodesTotal
        : anime.episodesAired > 0
        ? Math.max(anime.episodesAired, anime.episodesTotal)
        : anime.episodesTotal > 0
        ? anime.episodesTotal
        : anime.kind === 'movie'
        ? 1
        : 12;
    const maxServerEp = Object.keys(serverEpisodes).reduce(
      (max, k) => Math.max(max, Number(k)),
      0
    );
    const metaEpCount =
      anime.kind !== 'movie' && Array.isArray(episodeMeta?.episodes)
        ? episodeMeta.episodes.length
        : 0;
    return Math.min(5000, Math.max(1, baseCount, maxServerEp, maxCustomEpisodeNum, metaEpCount));
  }, [anime, serverEpisodes, maxCustomEpisodeNum, episodeMeta]);

  const todayIso = useMemo(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }, []);

  const futureEpSet = useMemo(() => {
    const s = new Set<number>();
    const eps = episodeMeta?.episodes || [];
    for (const ep of eps) {
      if (ep?.airDate && ep.airDate > todayIso) {
        s.add(ep.episode);
      }
    }
    return s;
  }, [episodeMeta, todayIso]);

  const episodeNumbers = useMemo(() => {
    const all = Array.from({ length: totalEpisodes }, (_, i) => i + 1);
    if (!anime) return all;
    const isOngoing = anime.status === 'ongoing';
    const airedCap =
      isOngoing && anime.episodesAired > 0 && anime.episodesAired < totalEpisodes
        ? anime.episodesAired
        : 0;
    const filtered = all.filter((epNum) => {
      if (serverEpisodes[epNum] || customLinks[`${anime.malId}:${epNum}`]) return true;
      if (futureEpSet.has(epNum)) return false;
      if (airedCap > 0 && epNum > airedCap) return false;
      return true;
    });
    return filtered.length > 0 ? filtered : [1];
  }, [totalEpisodes, anime, futureEpSet, serverEpisodes, customLinks]);

  const maxPlayableEp = episodeNumbers.length > 0 ? episodeNumbers[episodeNumbers.length - 1] : 1;

  const EP_PAGE_SIZE = 100;
  const epRanges = useMemo(() => {
    if (episodeNumbers.length <= 120) return [];
    const out: Array<{ label: string; items: number[] }> = [];
    for (let i = 0; i < episodeNumbers.length; i += EP_PAGE_SIZE) {
      const slice = episodeNumbers.slice(i, i + EP_PAGE_SIZE);
      if (slice.length > 0) {
        out.push({
          label: `${slice[0]}–${slice[slice.length - 1]}`,
          items: slice,
        });
      }
    }
    return out;
  }, [episodeNumbers]);

  useEffect(() => {
    if (epRanges.length === 0) {
      setEpRangeIdx(0);
      return;
    }
    const foundIdx = epRanges.findIndex((r) => r.items.includes(selectedEp));
    if (foundIdx >= 0) {
      setEpRangeIdx(foundIdx);
    }
  }, [anime?.malId, selectedEp, epRanges]);

  const visibleEpisodeNumbers = useMemo(() => {
    if (epRanges.length === 0) return episodeNumbers;
    const safeIdx = Math.min(Math.max(0, epRangeIdx), epRanges.length - 1);
    return epRanges[safeIdx].items;
  }, [episodeNumbers, epRanges, epRangeIdx]);

  useEffect(() => {
    if (selectedEp > maxPlayableEp) {
      setSelectedEp(maxPlayableEp);
    }
  }, [selectedEp, maxPlayableEp]);

  const previewParsedList = useMemo(() => {
    if (importMode === 'list') {
      return parseSeasonPlaylist(playlistText, Number(startEpInput) || 1);
    }
    return generateEpisodesFromTemplate({
      videoTemplate: templateVideoUrl,
      subtitleTemplate: templateSubUrl,
      fromEpisode: Number(templateFromEp) || 1,
      toEpisode: Number(templateToEp) || 12,
    });
  }, [
    importMode,
    playlistText,
    startEpInput,
    templateVideoUrl,
    templateSubUrl,
    templateFromEp,
    templateToEp,
  ]);

  const chronologyNodes = useMemo(() => {
    return franchiseNodes.filter((n) => isWatchableChronologyNode(n, anime?.malId));
  }, [franchiseNodes, anime?.malId]);

  const currentFranchiseIdx = useMemo(() => {
    if (!anime) return -1;
    return chronologyNodes.findIndex((n) => n.malId === anime.malId);
  }, [chronologyNodes, anime]);

  const seasonNodes = useMemo(() => {
    return franchiseNodes.filter((n) => isMainSeasonNode(n, anime?.malId));
  }, [franchiseNodes, anime?.malId]);

  const groupedSeasons = useMemo<GroupedSeason[]>(() => {
    return groupMainSeasonNodes(franchiseNodes, anime?.malId);
  }, [franchiseNodes, anime?.malId]);

  const currentGroupIdx = useMemo(() => {
    if (!anime) return -1;
    return groupedSeasons.findIndex((g) => g.parts.some((p) => p.malId === anime.malId));
  }, [groupedSeasons, anime?.malId]);

  const currentGroup = currentGroupIdx >= 0 ? groupedSeasons[currentGroupIdx] : null;
  const partEpOffset = useMemo(() => {
    if (!anime || !currentGroup) return 0;
    return getPartEpisodeOffset(currentGroup, anime.malId);
  }, [anime?.malId, currentGroup]);

  const unifiedSeasonEpisodes = useMemo(() => {
    if (!anime || !currentGroup || currentGroup.parts.length < 2) return null;
    const out: Array<{
      globalEp: number;
      localEp: number;
      part: FranchiseNode;
      isCurrentPart: boolean;
    }> = [];
    let offset = 0;
    for (const part of currentGroup.parts) {
      const isCur = part.malId === anime.malId;
      if (isCur) {
        for (const epNum of episodeNumbers) {
          out.push({
            globalEp: offset + epNum,
            localEp: epNum,
            part,
            isCurrentPart: true,
          });
        }
        offset += Math.max(totalEpisodes, Number(part.episodesTotal || 0), 1);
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
  }, [anime, currentGroup, episodeNumbers, totalEpisodes]);

  const hasMultiSeasons = groupedSeasons.length >= 2 && currentGroupIdx >= 0;
  const currentSeasonNumber = currentGroup ? currentGroup.seasonNumber : 1;
  const rootSeasonMalId = hasMultiSeasons ? groupedSeasons[0].primaryNode.malId : null;

  useEffect(() => {
    if (!visible || !anime || !rootSeasonMalId) {
      setRootSeasonAnime(null);
      return;
    }
    if (anime.malId === rootSeasonMalId) {
      rootSeasonCacheRef.current[rootSeasonMalId] = anime;
      setRootSeasonAnime(anime);
      return;
    }
    const cached = rootSeasonCacheRef.current[rootSeasonMalId];
    if (cached) {
      setRootSeasonAnime(cached);
      return;
    }
    let cancelled = false;
    fetchAnimeByMalId(rootSeasonMalId)
      .then((full) => {
        if (cancelled || !full) return;
        rootSeasonCacheRef.current[rootSeasonMalId] = full;
        setRootSeasonAnime(full);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visible, anime, rootSeasonMalId]);

  const displayAnime = useMemo<AnimeItem | null>(() => {
    if (!anime) return null;
    if (hasMultiSeasons && rootSeasonAnime && rootSeasonAnime.malId === rootSeasonMalId) {
      return rootSeasonAnime;
    }
    return anime;
  }, [anime, hasMultiSeasons, rootSeasonAnime, rootSeasonMalId]);

  const fillerSet = useMemo(() => {
    return new Set<number>(episodeMeta?.fillerEpisodes || []);
  }, [episodeMeta]);

  const scheduleListDesc = useMemo(() => {
    const eps = episodeMeta?.episodes || [];
    return [...eps].sort((a, b) => b.episode - a.episode);
  }, [episodeMeta]);

  useEffect(() => {
    if (!visible || !anime) return;
    let cancelled = false;
    setDescExpanded(false);
    const pendingPart = pendingPartEpRef.current;
    if (pendingPart && pendingPart.malId === anime.malId) {
      pendingPartEpRef.current = null;
      setSelectedEp(Math.max(1, pendingPart.ep));
    } else {
      setSelectedEp(savedProgress?.episode ? Math.max(1, savedProgress.episode) : 1);
    }
    const targetEp = savedProgress?.episode || 1;
    const cachedVoices = getCachedRuVoiceOptions(anime.malId, targetEp);
    if (cachedVoices) {
      setRuVoices(cachedVoices);
      setLoadingVoices(false);
    } else {
      setRuVoices([]);
      setLoadingVoices(true);
    }
    setEpisodeMeta(null);
    setScheduleModalOpen(false);
    setExternalRatings({ kpRating: null, imdbRating: null });

    fetchAnimeEpisodeMeta({
      malId: anime.malId,
      titleRu: anime.titleRu,
      titleEn: anime.titleEn,
      titleRomaji: anime.titleRomaji,
      totalEpisodes:
        anime.episodesTotal > 0 && anime.status !== 'ongoing'
          ? anime.episodesTotal
          : Math.max(anime.episodesAired || 0, anime.episodesTotal || 0),
      serverUrl: serverConfig.serverUrl,
    })
      .then((meta) => {
        if (cancelled) return;
        setEpisodeMeta(meta);
        if (skipFillers && savedProgress && savedProgress.positionSec < 5) {
          const fs = new Set<number>(meta.fillerEpisodes || []);
          const nextEp = resolveResumeEpisodeSkippingFillers(
            savedProgress.episode,
            savedProgress.positionSec,
            Math.max(anime.episodesAired || 0, anime.episodesTotal || 0, meta.totalPlanned || 0),
            fs,
            true
          );
          if (nextEp !== savedProgress.episode) {
            setSelectedEp(nextEp);
          }
        }
      })
      .catch(() => {});

    fetchExternalRatings({
      malId: displayAnime?.malId || anime.malId,
      titleRu: displayAnime?.titleRu || anime.titleRu,
      titleEn: displayAnime?.titleEn || anime.titleEn,
      titleRomaji: displayAnime?.titleRomaji || anime.titleRomaji,
    })
      .then((ratings) => {
        if (!cancelled) setExternalRatings(ratings);
      })
      .catch(() => {});

    const prefsPromise = Promise.all([
      getPreferredAudioForAnime(anime.malId),
      getPreferredRuStudioForAnime(anime.malId),
      getPreferredSubtitlesEnabledForAnime(anime.malId),
    ]);

    const voicesPromise = cachedVoices
      ? Promise.resolve(cachedVoices)
      : fetchRuVoiceOptions({
          malId: anime.malId,
          episode: targetEp,
          titleRu: anime.titleRu,
          titleEn: anime.titleEn,
          titleRomaji: anime.titleRomaji,
          year: anime.year,
          serverUrl: serverConfig.serverUrl,
        }).catch(() => [] as RuVoiceOption[]);

    prefsPromise.then(([a, s, subs]) => {
      if (cancelled) return;
      setPrefAudio(a === 'AO' ? 'RU' : a || savedProgress?.preferredAudio || 'EN');
      setPrefRuStudio(s || '');
      setPrefSubsOn(subs);
    });

    Promise.all([prefsPromise, voicesPromise])
      .then(([[, savedStudio], opts]) => {
        if (cancelled) return;
        setRuVoices(opts);
        const carryStudio = lastSelectedStudioRef.current;
        if (!savedStudio && carryStudio) {
          const carryKey = normalizeStudioKey(carryStudio);
          const match = opts.find(
            (o) => !o.isOriginalJp && normalizeStudioKey(o.studio) === carryKey
          );
          if (match) {
            setPrefAudio('RU');
            setPrefRuStudio(match.studio);
            savePreferredAudioForAnime(anime.malId, 'RU').catch(() => {});
            savePreferredRuStudioForAnime(anime.malId, match.studio).catch(() => {});
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingVoices(false);
      });

    return () => {
      cancelled = true;
    };
  }, [visible, anime?.malId, savedProgress?.episode, serverConfig.serverUrl]);

  if (!visible || !anime) return null;

  const isSpecialKind = (kind: string) => {
    const k = (kind || '').toLowerCase();
    return (
      k.includes('фильм') ||
      k.includes('movie') ||
      k.includes('спец') ||
      k.includes('special') ||
      k.includes('ova') ||
      k.includes('ona')
    );
  };

  const handleSelectSeason = (node: FranchiseNode) => {
    if (!anime || node.malId === anime.malId || !onSelectRelatedAnime) return;
    lastSelectedStudioRef.current = prefAudio === 'RU' ? prefRuStudio : '';
    setSwitchingSeasonId(node.malId);
    // Start fetching voiceovers in parallel with fetchAnimeByMalId
    if (!getCachedRuVoiceOptions(node.malId, 1)) {
      fetchRuVoiceOptions({
        malId: node.malId,
        episode: 1,
        titleRu: node.titleRu,
        year: node.year,
        serverUrl: serverConfig.serverUrl,
      }).catch(() => {});
    }
    onSelectRelatedAnime(node.malId, {
      id: node.malId,
      malId: node.malId,
      titleRu: node.titleRu,
      posterUrl: node.posterUrl,
      year: node.year,
      score: node.score,
      kind: node.kind,
      status: node.status,
      episodesTotal: node.episodesTotal,
      episodesAired: node.episodesTotal,
    });
  };

  const handleOpenFranchiseNode = (node: FranchiseNode) => {
    if (node.malId === anime.malId || !onSelectRelatedAnime) return;
    if (seasonNodes.some((s) => s.malId === node.malId)) {
      handleSelectSeason(node);
      return;
    }
    lastSelectedStudioRef.current = '';
    onSelectRelatedAnime(node.malId, {
      id: node.malId,
      malId: node.malId,
      titleRu: node.titleRu,
      posterUrl: node.posterUrl,
      year: node.year,
      score: node.score,
      kind: node.kind,
      status: node.status,
      episodesTotal: node.episodesTotal,
      episodesAired: node.episodesTotal,
    });
  };

  const cardAnime = displayAnime || anime;
  const activePosterUrl = resolveAnimePoster(anime, coverQualityMode, customCovers);
  const hasCustomCover = Boolean(customCovers[anime.malId]);
  const hdPosterUrl = hasCustomCover
    ? activePosterUrl
    : anime.posterAnilistUhd || anime.posterShikimoriHd || activePosterUrl;

  const statusRu =
    cardAnime.status === 'ongoing'
      ? 'Онгоинг'
      : cardAnime.status === 'anons'
      ? 'Анонс'
      : 'Вышло';

  const handlePickLocalCoverImage = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['image/*'],
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.length) return;
      onSelectCustomCover(anime.malId, res.assets[0].uri);
    } catch {
      // Ignore
    }
  };

  const handlePickPlaylistFile = async () => {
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
          content = await new ExpoFile(asset.uri).text();
        } catch {
          content = await (await fetch(asset.uri)).text();
        }
      } else {
        content = await (await fetch(asset.uri)).text();
      }

      setPlaylistText(content);
      setImportMode('list');
    } catch (err: any) {
      setImportStatusMsg(`Не удалось прочитать файл: ${err?.message || 'ошибка'}`);
    }
  };

  const handleRunBatchImport = () => {
    if (previewParsedList.length === 0) {
      setImportStatusMsg('Вставьте хотя бы одну ссылку (.mp4, .m3u8, YouTube или шаблон {ep}).');
      return;
    }
    onBatchImportSeason({
      malId: anime.malId,
      animeTitle: anime.titleRu,
      episodes: previewParsedList,
      targetAudio: importAudio,
    });
    setImportStatusMsg(
      `✓ Добавлено серий: ${previewParsedList.length} (дорожка ${importAudio}). Можно смотреть!`
    );
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        {/* Header */}
        <View style={styles.topHeader}>
          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <Text style={styles.closeBtnText}>←</Text>
          </TouchableOpacity>

          <Text numberOfLines={1} style={styles.headerTitle}>
            {cardAnime.titleRu}
          </Text>

          <View style={styles.headerActions}>
            {onToggleWatched && (
              <TouchableOpacity
                style={[styles.iconActionBtn, isWatched && styles.watchedBtnActive]}
                onPress={() => onToggleWatched(anime)}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              >
                <Text style={styles.favBtnText}>{isWatched ? '✓' : '○'}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[styles.iconActionBtn, isFavorite && styles.favBtnActive]}
              onPress={() => onToggleFavorite(anime)}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            >
              <Text style={styles.favBtnText}>{isFavorite ? '♥' : '♡'}</Text>
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.scrollContent}>
          {/* HDRezka-style Hero with subtle AnimeOn banner backdrop */}
          <View style={styles.heroWrap}>
            {anime.bannerUrl || cardAnime.bannerUrl ? (
              <Image
                source={{ uri: anime.bannerUrl || cardAnime.bannerUrl }}
                style={styles.heroBackdrop}
                resizeMode="cover"
              />
            ) : null}
            <View style={styles.heroBackdropShade} />
            <View style={styles.heroRow}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => {
                  if (activePosterUrl) setPosterModalOpen(true);
                }}
              >
                <Image
                  source={{ uri: activePosterUrl }}
                  style={styles.poster}
                  resizeMode="cover"
                />
              </TouchableOpacity>
              <View style={styles.heroMeta}>
                <Text style={styles.titleRu}>{cardAnime.titleRu}</Text>
                {cardAnime.titleEn || cardAnime.titleRomaji ? (
                  <Text style={styles.titleSub}>
                    {[cardAnime.titleRomaji, cardAnime.titleEn]
                      .filter((v, idx, arr) => v && v !== cardAnime.titleRu && arr.indexOf(v) === idx)
                      .join(' / ')}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>

          {/* 4-Column Stat Strip (HDRezka-style KP + IMDb ratings colored by score) */}
          <View style={styles.statsStrip}>
            <View style={styles.statCol}>
              <Text style={[styles.statValue, { color: getRatingColor(externalRatings.kpRating) }]}>
                {externalRatings.kpRating ? externalRatings.kpRating.toFixed(1) : '—'}
              </Text>
              <Text style={styles.statLabel}>Кинопоиск</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statCol}>
              <Text style={[styles.statValue, { color: getRatingColor(externalRatings.imdbRating) }]}>
                {externalRatings.imdbRating ? externalRatings.imdbRating.toFixed(1) : '—'}
              </Text>
              <Text style={styles.statLabel}>IMDb</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statCol}>
              <Text style={styles.statValue}>
                {hasMultiSeasons
                  ? groupedSeasons.length
                  : cardAnime.kind === 'movie' && totalEpisodes <= 1
                  ? (() => {
                      const mins = movieDurationMin || cardAnime.durationMin;
                      if (!mins || mins <= 0) return '—';
                      const h = Math.floor(mins / 60);
                      const m = mins % 60;
                      if (h > 0 && m > 0) return `${h} ч ${m} мин`;
                      if (h > 0) return `${h} ч`;
                      return `${m} мин`;
                    })()
                  : `${totalEpisodes} эп.`}
              </Text>
              <Text style={styles.statLabel}>
                {hasMultiSeasons
                  ? 'Сезонов'
                  : cardAnime.kind === 'movie' && totalEpisodes <= 1
                  ? 'Длительность'
                  : 'Эпизодов'}
              </Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statCol}>
              <Text style={styles.statValue}>{cardAnime.year || '—'}</Text>
              <Text style={styles.statLabel}>Год</Text>
            </View>
          </View>

          {/* HDRezka Metadata Lines */}
          <View style={styles.metaList}>
            <Text style={styles.metaLine}>
              <Text style={styles.metaKey}>Статус: </Text>
              {statusRu}
            </Text>
            {cardAnime.genres.length > 0 && (
              <Text style={styles.metaLine}>
                <Text style={styles.metaKey}>Жанры: </Text>
                {cardAnime.genres.slice(0, 6).join(', ')}
              </Text>
            )}
            {prefSubsOn !== null && (
              <Text style={styles.metaLine}>
                <Text style={styles.metaKey}>Субтитры: </Text>
                {prefSubsOn ? 'Включены' : 'Выключены'}
              </Text>
            )}
          </View>

          {/* Description (collapsible, HDRezka style) */}
          <View style={styles.sectionBlock}>
            <Text style={styles.blockHeading}>Описание</Text>
            <Text
              numberOfLines={descExpanded ? undefined : 4}
              style={styles.descriptionText}
            >
              {cardAnime.descriptionRu}
            </Text>
            {cardAnime.descriptionRu && cardAnime.descriptionRu.length > 180 && (
              <TouchableOpacity
                style={styles.expandDescBtn}
                onPress={() => setDescExpanded((v) => !v)}
              >
                <Text style={styles.expandDescText}>
                  {descExpanded ? 'Свернуть' : 'Развернуть'}
                </Text>
              </TouchableOpacity>
            )}
          </View>

          {/* HDRezka-style «Смотреть» block (Season -> Voiceover -> Episode -> Play CTA) */}
          <View style={styles.watchBlock}>
            <Text style={styles.blockHeading}>Смотреть</Text>

            {hasMultiSeasons && (
              <>
                <Text style={styles.watchSubLabel}>ВЫБЕРИТЕ СЕЗОН:</Text>
                <View style={styles.watchChipsWrap}>
                  {groupedSeasons.map((group) => {
                    const isActive = group.parts.some((p) => p.malId === anime.malId);
                    const isSwitching = group.parts.some((p) => switchingSeasonId === p.malId);
                    return (
                      <TouchableOpacity
                        key={`season-group-${group.primaryNode.malId}`}
                        style={[styles.watchChip, isActive && styles.watchChipActive]}
                        onPress={() => handleSelectSeason(group.primaryNode)}
                        disabled={isActive}
                      >
                        <View style={styles.epChipInnerRow}>
                          <Text
                            style={[
                              styles.watchChipText,
                              isActive && styles.watchChipTextActive,
                            ]}
                          >
                            Сезон {group.seasonNumber}
                          </Text>
                          {isSwitching && (
                            <ActivityIndicator size="small" color={COLORS.accent} />
                          )}
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <Text numberOfLines={1} style={styles.seasonCaptionText}>
                  {anime.titleRu}
                  {anime.year ? ` · ${anime.year}` : ''}
                  {currentGroup && currentGroup.totalEpisodes > 0 && currentGroup.parts.length > 1
                    ? ` · ${currentGroup.totalEpisodes} эп.`
                    : ` · ${totalEpisodes} эп.`}
                </Text>
              </>
            )}

            <Text style={styles.watchSubLabel}>ВЫБЕРИТЕ ОЗВУЧКУ:</Text>
            {loadingVoices && ruVoices.length === 0 ? (
              <View style={styles.voicesLoadingRow}>
                <ActivityIndicator size="small" color={COLORS.accent} />
                <Text style={styles.episodesHint}>Загрузка озвучек...</Text>
              </View>
            ) : (
              <View style={styles.watchChipsWrap}>
                {ruVoices
                  .filter((o) => !o.isOriginalJp)
                  .slice(0, 8)
                  .map((opt) => {
                  const isActive =
                    prefAudio === 'RU' &&
                    Boolean(prefRuStudio) &&
                    normalizeStudioKey(prefRuStudio) === normalizeStudioKey(opt.studio);
                  return (
                    <TouchableOpacity
                      key={opt.id}
                      style={[styles.watchChip, isActive && styles.watchChipActive]}
                      onPress={() => {
                        setPrefAudio('RU');
                        setPrefRuStudio(opt.studio);
                        lastSelectedStudioRef.current = opt.studio;
                        savePreferredAudioForAnime(anime.malId, 'RU').catch(() => {});
                        savePreferredRuStudioForAnime(anime.malId, opt.studio).catch(() => {});
                      }}
                    >
                      <Text
                        style={[
                          styles.watchChipText,
                          isActive && styles.watchChipTextActive,
                        ]}
                      >
                        {opt.studio}
                        {opt.isDub ? ' (дубляж)' : ''}
                        {opt.episodeCount && opt.episodeCount < maxPlayableEp
                          ? ` · ${opt.episodeCount} эп.`
                          : ''}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
                <TouchableOpacity
                  style={[styles.watchChip, prefAudio === 'EN' && styles.watchChipActive]}
                  onPress={() => {
                    setPrefAudio('EN');
                    lastSelectedStudioRef.current = '';
                    savePreferredAudioForAnime(anime.malId, 'EN').catch(() => {});
                  }}
                >
                  <Text
                    style={[
                      styles.watchChipText,
                      prefAudio === 'EN' && styles.watchChipTextActive,
                    ]}
                  >
                    English Dub
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.watchChip, prefAudio === 'JP' && styles.watchChipActive]}
                  onPress={() => {
                    setPrefAudio('JP');
                    lastSelectedStudioRef.current = '';
                    savePreferredAudioForAnime(anime.malId, 'JP').catch(() => {});
                  }}
                >
                  <Text
                    style={[
                      styles.watchChipText,
                      prefAudio === 'JP' && styles.watchChipTextActive,
                    ]}
                  >
                    Оригинал (JP)
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {(() => {
              const activeRuOpt =
                prefAudio === 'RU' && prefRuStudio
                  ? ruVoices.find(
                      (o) =>
                        !o.isOriginalJp &&
                        normalizeStudioKey(o.studio) === normalizeStudioKey(prefRuStudio)
                    )
                  : undefined;
              const voicedCount = activeRuOpt?.episodeCount || 0;
              return (
                <>
                  <View style={styles.epLabelRow}>
                    <Text style={styles.watchSubLabel}>ВЫБЕРИТЕ СЕРИЮ:</Text>
                    {voicedCount > 0 && (
                      <Text style={styles.voicedCountHint}>
                        {voicedCount < maxPlayableEp
                          ? `в озвучке ${voicedCount} из ${maxPlayableEp} эп.`
                          : `в озвучке все ${maxPlayableEp} эп.`}
                      </Text>
                    )}
                  </View>
                  {epRanges.length > 1 && (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 6, paddingBottom: 10 }}
                    >
                      {epRanges.map((rng, idx) => {
                        const activeRng = idx === Math.min(epRangeIdx, epRanges.length - 1);
                        return (
                          <TouchableOpacity
                            key={`rng-${rng.label}`}
                            style={[styles.watchChip, activeRng && styles.watchChipActive]}
                            onPress={() => setEpRangeIdx(idx)}
                          >
                            <Text
                              style={[
                                styles.watchChipText,
                                activeRng && styles.watchChipTextActive,
                              ]}
                            >
                              {rng.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                  )}
                  <View style={styles.watchChipsWrap}>
                    {unifiedSeasonEpisodes && epRanges.length === 0
                      ? unifiedSeasonEpisodes.map((entry) => {
                          const isSelected = entry.isCurrentPart && selectedEp === entry.localEp;
                          const isSaved = entry.isCurrentPart && savedProgress?.episode === entry.localEp;
                          const isFiller = entry.isCurrentPart && fillerSet.has(entry.localEp);
                          const isUnvoiced =
                            entry.isCurrentPart && voicedCount > 0 && entry.localEp > voicedCount;
                          return (
                            <TouchableOpacity
                              key={`u-${entry.part.malId}-${entry.localEp}`}
                              style={[
                                styles.epChip,
                                isFiller && styles.epChipFiller,
                                isSaved && styles.epChipSaved,
                                isUnvoiced && styles.epChipUnvoiced,
                                isSelected && styles.epChipActive,
                              ]}
                              onPress={() => {
                                if (entry.isCurrentPart) {
                                  setSelectedEp(entry.localEp);
                                } else {
                                  pendingPartEpRef.current = {
                                    malId: entry.part.malId,
                                    ep: entry.localEp,
                                  };
                                  handleSelectSeason(entry.part);
                                }
                              }}
                            >
                              <View style={styles.epChipInnerRow}>
                                <Text
                                  style={[
                                    styles.epChipText,
                                    isUnvoiced && styles.epChipTextUnvoiced,
                                    isSelected && styles.epChipTextActive,
                                  ]}
                                >
                                  Серия {entry.globalEp}
                                </Text>
                                {isFiller && (
                                  <View style={styles.fillerBadge}>
                                    <Text style={styles.fillerBadgeText}>F</Text>
                                  </View>
                                )}
                              </View>
                            </TouchableOpacity>
                          );
                        })
                      : visibleEpisodeNumbers.map((epNum) => {
                          const isSelected = selectedEp === epNum;
                          const isSaved = savedProgress?.episode === epNum;
                          const isFiller = fillerSet.has(epNum);
                          const isUnvoiced = voicedCount > 0 && epNum > voicedCount;
                          const displayNum = partEpOffset + epNum;
                          return (
                            <TouchableOpacity
                              key={epNum}
                              style={[
                                styles.epChip,
                                isFiller && styles.epChipFiller,
                                isSaved && styles.epChipSaved,
                                isUnvoiced && styles.epChipUnvoiced,
                                isSelected && styles.epChipActive,
                              ]}
                              onPress={() => setSelectedEp(epNum)}
                            >
                              <View style={styles.epChipInnerRow}>
                                <Text
                                  style={[
                                    styles.epChipText,
                                    isUnvoiced && styles.epChipTextUnvoiced,
                                    isSelected && styles.epChipTextActive,
                                  ]}
                                >
                                  Серия {displayNum}
                                </Text>
                                {isFiller && (
                                  <View style={styles.fillerBadge}>
                                    <Text style={styles.fillerBadgeText}>F</Text>
                                  </View>
                                )}
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                  </View>
                </>
              );
            })()}

            <TouchableOpacity
              style={styles.resumeBtn}
              onPress={() => onPlayEpisode(anime, selectedEp, totalEpisodes)}
            >
              <Text style={styles.resumeBtnText}>
                {savedProgress && savedProgress.episode === selectedEp && savedProgress.positionSec > 5
                  ? hasMultiSeasons
                    ? `Продолжить · Сезон ${currentSeasonNumber}, Серия ${partEpOffset + selectedEp} (${formatTime(savedProgress.positionSec)})`
                    : `Продолжить · Серия ${partEpOffset + selectedEp} (${formatTime(savedProgress.positionSec)})`
                  : hasMultiSeasons
                  ? `Смотреть · Сезон ${currentSeasonNumber}, Серия ${partEpOffset + selectedEp}`
                  : `Смотреть · Серия ${partEpOffset + selectedEp}`}
              </Text>
            </TouchableOpacity>
          </View>

          {/* HDRezka-style «Расписание серий» */}
          {scheduleListDesc.length > 0 && (
            <View style={styles.sectionBlock}>
              <Text style={styles.blockHeading}>Расписание серий</Text>
              <View style={styles.scheduleList}>
                {scheduleListDesc.slice(0, 5).map((ep) => {
                  const mainTitle = ep.titleRu || ep.titleEn || `Серия ${ep.episode}`;
                  const subTitle =
                    ep.titleRu && ep.titleEn && ep.titleRu !== ep.titleEn ? ep.titleEn : '';
                  const dateLabel = formatRussianDate(ep.airDate);
                  const canPlay =
                    ep.episode <= maxPlayableEp && !futureEpSet.has(ep.episode);
                  return (
                    <TouchableOpacity
                      key={`sched-${ep.episode}`}
                      style={[styles.scheduleRow, ep.isFiller && styles.scheduleRowFiller]}
                      disabled={!canPlay}
                      onPress={() => {
                        if (canPlay) {
                          setSelectedEp(ep.episode);
                          onPlayEpisode(anime, ep.episode, totalEpisodes);
                        }
                      }}
                    >
                      <View style={styles.scheduleRowLeft}>
                        <View style={styles.scheduleTitleRow}>
                          <Text numberOfLines={2} style={styles.scheduleTitleRu}>
                            {mainTitle}
                          </Text>
                          {ep.isFiller && (
                            <View style={styles.fillerBadge}>
                              <Text style={styles.fillerBadgeText}>F</Text>
                            </View>
                          )}
                        </View>
                        {subTitle ? (
                          <Text numberOfLines={2} style={styles.scheduleTitleEn}>
                            {subTitle}
                          </Text>
                        ) : null}
                      </View>
                      <View style={styles.scheduleRowRight}>
                        <Text style={styles.scheduleEpLabel}>{currentSeasonNumber} сезон {ep.episode} серия</Text>
                        {dateLabel ? (
                          <Text style={styles.scheduleDateLabel}>{dateLabel}</Text>
                        ) : null}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
              {scheduleListDesc.length > 5 && (
                <TouchableOpacity
                  style={styles.scheduleMoreBtn}
                  onPress={() => setScheduleModalOpen(true)}
                >
                  <Text style={styles.scheduleMoreBtnText}>Открыть полное расписание  +</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* Compact inline Personal 10/10 Rating */}
          {onRateAnime && (
            <View style={styles.sectionBlock}>
              <View style={styles.ratingHeader}>
                <Text style={styles.blockHeading}>Моя оценка</Text>
                {userRating ? (
                  <TouchableOpacity onPress={() => onRateAnime(anime, null)}>
                    <Text style={styles.ratingCurrentText}>
                      {userRating}/10 · <Text style={styles.resetLink}>Сбросить</Text>
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              <View style={styles.ratingButtonsRow}>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => {
                  const active = userRating === val;
                  return (
                    <TouchableOpacity
                      key={val}
                      style={[
                        styles.ratingNumBtn,
                        active && styles.ratingNumBtnActive,
                      ]}
                      onPress={() => onRateAnime(anime, active ? null : val)}
                    >
                      <Text
                        style={[
                          styles.ratingNumText,
                          active && styles.ratingNumTextActive,
                        ]}
                      >
                        {val}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {/* Franchise Chronology (kept clean right below Смотреть) */}
          {(loadingFranchise || chronologyNodes.length > 1) && (
            <View style={styles.sectionCard}>
              <View style={styles.franchiseHeader}>
                <Text style={styles.franchiseTitle}>⑂ Хронология франшизы</Text>
                {chronologyNodes.length > 1 && (
                  <Text style={styles.franchiseCount}>
                    {chronologyNodes.length} тайтлов
                  </Text>
                )}
              </View>

              {loadingFranchise && chronologyNodes.length === 0 ? (
                <View style={styles.coverLoadingBox}>
                  <ActivityIndicator size="small" color={COLORS.accent} />
                  <Text style={styles.episodesHint}>
                    Загружаем хронологию сезонов и фильмов...
                  </Text>
                </View>
              ) : (
                <>
                  {/* Part A: Horizontal Visual Timeline (AnimeOn style) */}
                  <View style={styles.timelineOuterWrap}>
                    <TouchableOpacity
                      style={[styles.timelineArrowBtn, styles.timelineArrowLeft]}
                      onPress={() => scrollTimelineBy(-496)}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.timelineArrowText}>‹</Text>
                    </TouchableOpacity>
                    <ScrollView
                      ref={timelineScrollRef}
                      horizontal
                      showsHorizontalScrollIndicator={Platform.OS === 'web'}
                      scrollEventThrottle={16}
                      onScroll={(e) => {
                        timelineScrollXRef.current = e.nativeEvent.contentOffset.x || 0;
                      }}
                      contentContainerStyle={styles.timelineScroll}
                    >
                    {chronologyNodes.map((node, idx) => {
                      const isCurrent = node.malId === anime.malId;
                      const isBeforeOrCurrent =
                        currentFranchiseIdx >= 0 && idx <= currentFranchiseIdx;
                      const isLineRightActive =
                        currentFranchiseIdx >= 0 && idx < currentFranchiseIdx;
                      const diamond = isSpecialKind(node.kind);

                      return (
                        <TouchableOpacity
                          key={node.malId}
                          activeOpacity={isCurrent ? 1 : 0.8}
                          style={styles.timelineCol}
                          onPress={() => handleOpenFranchiseNode(node)}
                        >
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.timelineTopLabel,
                              isCurrent && styles.timelineTopLabelCurrent,
                            ]}
                          >
                            {isCurrent ? 'ВЫ ЗДЕСЬ' : node.year || '—'}
                          </Text>

                          <View style={styles.timelineTrackRow}>
                            <View
                              style={[
                                styles.timelineLine,
                                idx === 0 && styles.timelineLineHidden,
                                isBeforeOrCurrent && styles.timelineLineActive,
                              ]}
                            />
                            <View
                              style={[
                                styles.timelineNode,
                                diamond && styles.timelineNodeDiamond,
                                isCurrent && styles.timelineNodeCurrent,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.timelineNodeText,
                                  diamond && styles.timelineNodeTextDiamond,
                                  isCurrent && styles.timelineNodeTextCurrent,
                                ]}
                              >
                                {idx + 1}
                              </Text>
                            </View>
                            <View
                              style={[
                                styles.timelineLine,
                                idx === chronologyNodes.length - 1 &&
                                  styles.timelineLineHidden,
                                isLineRightActive && styles.timelineLineActive,
                              ]}
                            />
                          </View>

                          <View
                            style={[
                              styles.timelinePosterWrap,
                              isCurrent && styles.timelinePosterWrapCurrent,
                            ]}
                          >
                            {node.posterUrl ? (
                              <Image
                                source={{ uri: node.posterUrl }}
                                style={styles.timelinePoster}
                                resizeMode="cover"
                              />
                            ) : (
                              <View
                                style={[
                                  styles.timelinePoster,
                                  styles.timelinePosterPlaceholder,
                                ]}
                              >
                                <Text style={styles.episodesHint}>Нет фото</Text>
                              </View>
                            )}
                          </View>

                          <Text
                            numberOfLines={2}
                            style={[
                              styles.timelineCardTitle,
                              isCurrent && styles.timelineCardTitleCurrent,
                            ]}
                          >
                            {node.titleRu}
                          </Text>
                          <Text numberOfLines={1} style={styles.timelineCardMeta}>
                            {node.year || '—'} • {node.kind}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                    </ScrollView>
                    <TouchableOpacity
                      style={[styles.timelineArrowBtn, styles.timelineArrowRight]}
                      onPress={() => scrollTimelineBy(496)}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.timelineArrowText}>›</Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}
            </View>
          )}

          {/* Similar anime shelf */}
          {similarAnime.length > 0 && (
            <View style={styles.sectionCard}>
              <View style={styles.similarHeaderRow}>
                <Text style={styles.sectionTitle}>Похожие аниме</Text>
                <View style={styles.similarArrows}>
                  <TouchableOpacity
                    style={styles.similarArrowBtn}
                    onPress={() => {
                      const nextX = Math.max(0, similarScrollXRef.current - 380);
                      similarScrollRef.current?.scrollTo({ x: nextX, animated: true });
                    }}
                  >
                    <Text style={styles.similarArrowText}>‹</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.similarArrowBtn}
                    onPress={() => {
                      const nextX = similarScrollXRef.current + 380;
                      similarScrollRef.current?.scrollTo({ x: nextX, animated: true });
                    }}
                  >
                    <Text style={styles.similarArrowText}>›</Text>
                  </TouchableOpacity>
                </View>
              </View>
              <ScrollView
                ref={similarScrollRef}
                horizontal
                nestedScrollEnabled
                scrollEventThrottle={16}
                onScroll={(e) => {
                  similarScrollXRef.current = e.nativeEvent.contentOffset.x;
                }}
                showsHorizontalScrollIndicator={Platform.OS === 'web'}
                contentContainerStyle={styles.similarRow}
              >
                {similarAnime.map((sim) => {
                  const simPoster = customCovers[sim.malId] || sim.posterUrl;
                  const kindLabel =
                    sim.kind === 'movie'
                      ? 'Фильм'
                      : sim.kind === 'ova'
                      ? 'OVA'
                      : sim.kind === 'ona'
                      ? 'ONA'
                      : sim.kind === 'special'
                      ? 'Спешл'
                      : 'TV';
                  return (
                    <TouchableOpacity
                      key={`sim-${sim.malId}`}
                      style={styles.similarCard}
                      activeOpacity={0.85}
                      onPress={() => onSelectRelatedAnime?.(sim.malId, sim)}
                    >
                      <View style={styles.similarPosterWrap}>
                        <Image
                          source={{ uri: simPoster }}
                          style={styles.similarPoster}
                          resizeMode="cover"
                        />
                        {sim.score > 0 && (
                          <View style={styles.similarScorePill}>
                            <Text
                              style={[
                                styles.similarScoreText,
                                { color: getRatingColor(sim.score) },
                              ]}
                            >
                              ★ {sim.score.toFixed(1)}
                            </Text>
                          </View>
                        )}
                      </View>
                      <Text numberOfLines={2} style={styles.similarTitle}>
                        {sim.titleRu}
                      </Text>
                      <Text numberOfLines={1} style={styles.similarMeta}>
                        <Text style={styles.similarYear}>{sim.year || '—'}</Text>
                        {` • ${kindLabel}`}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          )}

          {/* Secondary quiet action link for custom cover */}
          <View style={styles.footerUtilsRow}>
            <TouchableOpacity onPress={() => setShowCoverPicker((v) => !v)}>
              <Text style={styles.footerUtilLink}>
                {showCoverPicker ? 'Скрыть выбор обложки' : 'Сменить обложку'}
              </Text>
            </TouchableOpacity>
          </View>

          {showCoverPicker && (
            <View style={styles.sectionCard}>
              <View style={styles.episodesHeader}>
                <Text style={styles.sectionTitle}>Обложки</Text>
                {hasCustomCover && (
                  <TouchableOpacity onPress={() => onSelectCustomCover(anime.malId, null)}>
                    <Text style={styles.resetLink}>Сбросить</Text>
                  </TouchableOpacity>
                )}
              </View>
              {loadingCovers ? (
                <ActivityIndicator size="small" color={COLORS.accent} />
              ) : (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.coverOptionsRow}
                >
                  {coverOptions.map((opt) => {
                    const active = customCovers[anime.malId] === opt.url;
                    return (
                      <TouchableOpacity
                        key={opt.id}
                        style={[styles.coverOptionCard, active && styles.coverOptionCardActive]}
                        onPress={() => onSelectCustomCover(anime.malId, opt.url)}
                      >
                        <Image
                          source={{ uri: opt.url }}
                          style={styles.coverOptionImg}
                          resizeMode="cover"
                        />
                        <Text numberOfLines={1} style={styles.coverOptionLabel}>
                          {active ? 'Выбрано' : opt.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              )}
              <View style={styles.customCoverRow}>
                <TextInput
                  value={customCoverInput}
                  onChangeText={setCustomCoverInput}
                  placeholder="URL своей обложки"
                  placeholderTextColor={COLORS.textMuted}
                  style={styles.inlineInput}
                  autoCapitalize="none"
                />
                <TouchableOpacity
                  style={styles.inlineActionBtn}
                  onPress={() => {
                    if (customCoverInput.trim()) {
                      onSelectCustomCover(anime.malId, customCoverInput.trim());
                      setCustomCoverInput('');
                    }
                  }}
                >
                  <Text style={styles.inlineActionText}>ОК</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.fileMiniBtn}
                  onPress={handlePickLocalCoverImage}
                >
                  <Text style={styles.inlineActionText}>Файл</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </ScrollView>
        {/* Full-screen «Расписание серий» Modal (HDRezka style) */}
        <Modal
          visible={scheduleModalOpen}
          animationType="slide"
          onRequestClose={() => setScheduleModalOpen(false)}
        >
          <View style={styles.schedModalSafe}>
            <View style={styles.schedModalHeader}>
              <TouchableOpacity
                onPress={() => setScheduleModalOpen(false)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Text style={styles.schedModalBack}>←</Text>
              </TouchableOpacity>
              <Text style={styles.schedModalHeaderTitle}>Расписание серий</Text>
            </View>
            <ScrollView style={styles.schedModalScroll} contentContainerStyle={{ paddingBottom: 40 }}>
              <Text style={styles.schedModalSubTitle}>
                {anime.titleRu} — даты выхода серий {currentSeasonNumber} сезона
              </Text>
              <View style={styles.scheduleList}>
                {scheduleListDesc.map((ep) => {
                  const mainTitle = ep.titleRu || ep.titleEn || `Серия ${ep.episode}`;
                  const subTitle =
                    ep.titleRu && ep.titleEn && ep.titleRu !== ep.titleEn ? ep.titleEn : '';
                  const dateLabel = formatRussianDate(ep.airDate);
                  const canPlay =
                    ep.episode <= maxPlayableEp && !futureEpSet.has(ep.episode);
                  return (
                    <TouchableOpacity
                      key={`full-sched-${ep.episode}`}
                      style={[styles.scheduleRow, ep.isFiller && styles.scheduleRowFiller]}
                      disabled={!canPlay}
                      onPress={() => {
                        if (canPlay) {
                          setScheduleModalOpen(false);
                          setSelectedEp(ep.episode);
                          onPlayEpisode(anime, ep.episode, totalEpisodes);
                        }
                      }}
                    >
                      <View style={styles.scheduleRowLeft}>
                        <View style={styles.scheduleTitleRow}>
                          <Text numberOfLines={2} style={styles.scheduleTitleRu}>
                            {mainTitle}
                          </Text>
                          {ep.isFiller && (
                            <View style={styles.fillerBadge}>
                              <Text style={styles.fillerBadgeText}>F</Text>
                            </View>
                          )}
                        </View>
                        {subTitle ? (
                          <Text numberOfLines={2} style={styles.scheduleTitleEn}>
                            {subTitle}
                          </Text>
                        ) : null}
                      </View>
                      <View style={styles.scheduleRowRight}>
                        <Text style={styles.scheduleEpLabel}>{currentSeasonNumber} сезон {ep.episode} серия</Text>
                        {dateLabel ? (
                          <Text style={styles.scheduleDateLabel}>{dateLabel}</Text>
                        ) : null}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        </Modal>
        {/* Full-screen Poster Lightbox (always full UHD/HD quality, never stretched thumbnail) */}
        <Modal
          visible={posterModalOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setPosterModalOpen(false)}
        >
          <TouchableOpacity
            style={styles.posterModalBackdrop}
            activeOpacity={1}
            onPress={() => setPosterModalOpen(false)}
          >
            <TouchableOpacity
              style={styles.posterModalCloseBtn}
              onPress={() => setPosterModalOpen(false)}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Text style={styles.posterModalCloseText}>✕</Text>
            </TouchableOpacity>
            <View style={styles.posterModalImgWrap}>
              {!hdPosterLoaded ? (
                <ActivityIndicator size="large" color={COLORS.accent} style={styles.posterModalSpinner} />
              ) : null}
              {hdPosterUrl ? (
                <Image
                  source={{ uri: hdPosterUrl }}
                  style={[styles.posterModalImg, { opacity: hdPosterLoaded ? 1 : 0 }]}
                  resizeMode="contain"
                  onLoad={() => setHdPosterLoaded(true)}
                  onError={() => setHdPosterLoaded(true)}
                />
              ) : null}
            </View>
            <Text numberOfLines={2} style={styles.posterModalCaption}>
              {anime.titleRu}
            </Text>
          </TouchableOpacity>
        </Modal>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop:
      Platform.OS === 'ios'
        ? 48
        : Platform.OS === 'android'
        ? Math.max(36, (RNStatusBar.currentHeight || 28) + 10)
        : 12,
    paddingBottom: 12,
    paddingHorizontal: 14,
    backgroundColor: COLORS.bg,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 8,
  },
  closeBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    width: 42,
    height: 42,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '700',
  },
  headerTitle: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    marginHorizontal: 4,
  },
  favBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  watchedBtnActive: {
    backgroundColor: 'rgba(34, 197, 94, 0.22)',
    borderColor: COLORS.success,
  },
  favBtnActive: {
    backgroundColor: 'rgba(239, 68, 68, 0.2)',
    borderColor: COLORS.danger,
  },
  favBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  scrollContent: {
    padding: 14,
    paddingBottom: Platform.OS === 'android' ? 58 : 36,
  },
  bannerBox: {
    width: '100%',
    height: 118,
    borderRadius: 14,
    overflow: 'hidden',
    marginBottom: 14,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  bannerImage: {
    width: '100%',
    height: '100%',
  },
  heroRow: {
    flexDirection: 'row',
    gap: 14,
    marginBottom: 14,
  },
  posterCol: {
    width: 126,
    alignItems: 'center',
  },
  poster: {
    width: 126,
    height: 180,
    borderRadius: 12,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  changeCoverBtn: {
    marginTop: 7,
    width: '100%',
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.accent,
    paddingVertical: 6,
    paddingHorizontal: 6,
    borderRadius: 8,
    alignItems: 'center',
  },
  changeCoverBtnText: {
    color: '#E0E7FF',
    fontSize: 10,
    fontWeight: '700',
    textAlign: 'center',
  },
  heroMeta: {
    flex: 1,
    justifyContent: 'flex-start',
  },
  titleRu: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    lineHeight: 23,
  },
  titleSub: {
    color: COLORS.textSecondary,
    fontSize: 13,
    marginTop: 4,
  },
  titleJp: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  badgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  scorePill: {
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderWidth: 1,
    borderColor: COLORS.warning,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  scorePillText: {
    color: '#FBBF24',
    fontSize: 12,
    fontWeight: '700',
  },
  metaPill: {
    backgroundColor: COLORS.surfaceElevated,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  metaPillText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  genresText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 10,
    lineHeight: 17,
  },
  coverLoadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
  },
  coverOptionsRow: {
    gap: 10,
    paddingVertical: 6,
  },
  coverOptionCard: {
    width: 106,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: 10,
    padding: 5,
    borderWidth: 2,
    borderColor: COLORS.border,
  },
  coverOptionCardActive: {
    borderColor: COLORS.accent,
  },
  coverOptionImg: {
    width: '100%',
    height: 136,
    borderRadius: 7,
    backgroundColor: COLORS.bg,
  },
  coverBadgePill: {
    position: 'absolute',
    top: 10,
    left: 10,
    backgroundColor: 'rgba(11, 13, 20, 0.88)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  coverBadgeText: {
    color: '#A5B4FC',
    fontSize: 9,
    fontWeight: '800',
  },
  coverOptionLabel: {
    color: COLORS.textPrimary,
    fontSize: 10,
    fontWeight: '700',
    marginTop: 5,
    textAlign: 'center',
  },
  resetLink: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  customCoverRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
  },
  inlineInput: {
    flex: 1,
    backgroundColor: COLORS.bg,
    color: COLORS.textPrimary,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
  },
  inlineActionBtn: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
  },
  fileMiniBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  inlineActionText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  resumeBtn: {
    backgroundColor: COLORS.accent,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
    marginBottom: 14,
  },
  resumeBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    textAlign: 'center',
  },
  sectionCard: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
  },
  sectionTitle: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 4,
  },
  descriptionText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 4,
  },
  episodesHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  episodesHeaderWrap: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },
  episodesHint: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  batchImportToggleBtn: {
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1,
    borderColor: COLORS.accent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  batchImportToggleText: {
    color: '#E0E7FF',
    fontSize: 12,
    fontWeight: '700',
  },
  importerBox: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  importerTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '800',
    marginBottom: 4,
  },
  importerHint: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 10,
  },
  importerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
    alignItems: 'center',
  },
  smallModeBtn: {
    flex: 1,
    minWidth: 130,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 9,
    alignItems: 'center',
  },
  smallModeBtnActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  smallModeBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  pickM3uBtn: {
    flex: 1,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.accent,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 9,
    alignItems: 'center',
  },
  pickM3uBtnText: {
    color: '#E0E7FF',
    fontSize: 12,
    fontWeight: '600',
  },
  startEpBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  startEpLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
  },
  startEpInput: {
    width: 54,
    backgroundColor: COLORS.surface,
    color: COLORS.textPrimary,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 13,
    textAlign: 'center',
  },
  multilineInput: {
    minHeight: 96,
    backgroundColor: COLORS.surface,
    color: COLORS.textPrimary,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    padding: 10,
    fontSize: 12,
    textAlignVertical: 'top',
  },
  previewCountText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    marginTop: 8,
  },
  importStatusText: {
    color: COLORS.success,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 6,
  },
  importerActionsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
  },
  applyBatchBtn: {
    flex: 1,
    backgroundColor: COLORS.success,
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: 'center',
  },
  applyBatchBtnText: {
    color: '#052E16',
    fontSize: 13,
    fontWeight: '800',
  },
  clearSeasonBtn: {
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    borderWidth: 1,
    borderColor: COLORS.danger,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: 'center',
  },
  clearSeasonBtnText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '700',
  },
  episodeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  epButton: {
    minWidth: 74,
    paddingVertical: 10,
    paddingHorizontal: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
  },
  epButtonReady: {
    borderColor: COLORS.success,
    backgroundColor: COLORS.successSoft,
  },
  epButtonWatched: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  epNumText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  epTagServer: {
    color: COLORS.success,
    fontSize: 9,
    fontWeight: '800',
    marginTop: 2,
  },
  epTagCustom: {
    color: '#93C5FD',
    fontSize: 9,
    fontWeight: '700',
    marginTop: 2,
  },
  epTagWatched: {
    color: '#DDD6FE',
    fontSize: 9,
    fontWeight: '700',
    marginTop: 2,
  },
  ratingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  ratingCurrentText: {
    color: '#FBBF24',
    fontSize: 13,
    fontWeight: '800',
  },
  ratingButtonsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 5,
  },
  ratingNumBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ratingNumBtnActive: {
    backgroundColor: COLORS.accent,
    borderColor: '#A78BFA',
  },
  ratingNumText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  ratingNumTextActive: {
    color: '#FFFFFF',
    fontWeight: '900',
  },
  franchiseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  franchiseTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  franchiseCount: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '700',
  },
  timelineOuterWrap: {
    position: 'relative',
    justifyContent: 'center',
  },
  timelineArrowBtn: {
    position: 'absolute',
    top: 86,
    zIndex: 10,
    width: 34,
    height: 48,
    borderRadius: 10,
    backgroundColor: 'rgba(17, 17, 26, 0.92)',
    borderWidth: 1,
    borderColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineArrowLeft: {
    left: 2,
  },
  timelineArrowRight: {
    right: 2,
  },
  timelineArrowText: {
    color: '#EDE9FE',
    fontSize: 24,
    fontWeight: '800',
    lineHeight: 26,
  },
  timelineScroll: {
    paddingVertical: 4,
    paddingHorizontal: 38,
    paddingBottom: 14,
  },
  timelineCol: {
    width: 124,
    alignItems: 'center',
  },
  timelineTopLabel: {
    color: COLORS.textMuted,
    fontSize: 10.5,
    fontWeight: '700',
    marginBottom: 6,
  },
  timelineTopLabelCurrent: {
    color: '#A78BFA',
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  timelineTrackRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  timelineLine: {
    flex: 1,
    height: 2,
    backgroundColor: COLORS.border,
  },
  timelineLineActive: {
    backgroundColor: COLORS.accent,
  },
  timelineLineHidden: {
    backgroundColor: 'transparent',
  },
  timelineNode: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  timelineNodeDiamond: {
    borderRadius: 4,
    transform: [{ rotate: '45deg' }],
  },
  timelineNodeCurrent: {
    backgroundColor: COLORS.accent,
    borderColor: '#C4B5FD',
  },
  timelineNodeText: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    fontWeight: '800',
  },
  timelineNodeTextDiamond: {
    transform: [{ rotate: '-45deg' }],
  },
  timelineNodeTextCurrent: {
    color: '#FFFFFF',
  },
  timelinePosterWrap: {
    width: 114,
    height: 162,
    borderRadius: 10,
    padding: 2,
    borderWidth: 1.5,
    borderColor: 'transparent',
    overflow: 'hidden',
  },
  timelinePosterWrapCurrent: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(139, 92, 246, 0.2)',
  },
  timelinePoster: {
    width: '100%',
    height: '100%',
    borderRadius: 8,
    backgroundColor: COLORS.bg,
  },
  timelinePosterPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineCardTitle: {
    width: 114,
    color: COLORS.textPrimary,
    fontSize: 11.5,
    fontWeight: '700',
    marginTop: 7,
    lineHeight: 15,
  },
  timelineCardTitleCurrent: {
    color: '#DDD6FE',
  },
  timelineCardMeta: {
    width: 114,
    color: COLORS.textMuted,
    fontSize: 10,
    marginTop: 2,
  },
  iconActionBtn: {
    width: 42,
    height: 42,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroWrap: {
    position: 'relative',
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: COLORS.surface,
    marginBottom: 14,
  },
  heroBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0.28,
  },
  heroBackdropShade: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(11, 11, 16, 0.62)',
  },
  statsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 14,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 14,
  },
  statCol: {
    flex: 1,
    alignItems: 'center',
  },
  statValue: {
    color: COLORS.textPrimary,
    fontSize: 17,
    fontWeight: '800',
  },
  statValueGood: {
    color: '#A3E635',
  },
  statValueKp: {
    color: '#FF6B1A',
  },
  statValueImdb: {
    color: '#F5C518',
  },
  statLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    marginTop: 2,
    fontWeight: '600',
  },
  statDivider: {
    width: 1,
    height: 28,
    backgroundColor: COLORS.border,
  },
  metaList: {
    gap: 6,
    marginBottom: 16,
    paddingHorizontal: 2,
  },
  metaLine: {
    color: COLORS.textPrimary,
    fontSize: 14,
    lineHeight: 20,
  },
  metaKey: {
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  sectionBlock: {
    marginBottom: 18,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  blockHeading: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 10,
  },
  expandDescBtn: {
    marginTop: 6,
    alignSelf: 'flex-start',
  },
  expandDescText: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: '700',
  },
  watchBlock: {
    backgroundColor: COLORS.surface,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 18,
  },
  watchSubLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    marginTop: 8,
    marginBottom: 8,
  },
  epLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  voicedCountHint: {
    color: '#C4B5FD',
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 8,
    marginBottom: 8,
  },
  epChipUnvoiced: {
    opacity: 0.42,
  },
  epChipTextUnvoiced: {
    color: COLORS.textMuted,
  },
  watchChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  seasonCaptionText: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginTop: -4,
    marginBottom: 10,
  },
  voicesLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  watchChip: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 8,
  },
  watchChipActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  watchChipText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  watchChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  epChip: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    minWidth: 82,
    alignItems: 'center',
  },
  epChipSaved: {
    borderColor: 'rgba(139, 92, 246, 0.55)',
  },
  epChipActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  epChipText: {
    color: COLORS.textSecondary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  epChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  footerUtilsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  footerUtilLink: {
    color: COLORS.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
  epChipInnerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  epChipFiller: {
    borderColor: 'rgba(234, 179, 8, 0.55)',
    backgroundColor: 'rgba(234, 179, 8, 0.08)',
  },
  fillerBadge: {
    backgroundColor: 'rgba(234, 179, 8, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(234, 179, 8, 0.65)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  fillerBadgeText: {
    color: '#FACC15',
    fontSize: 9.5,
    fontWeight: '800',
    lineHeight: 11,
  },
  scheduleList: {
    gap: 2,
    marginTop: 4,
  },
  scheduleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    borderRadius: 8,
  },
  scheduleRowFiller: {
    backgroundColor: 'rgba(234, 179, 8, 0.05)',
    borderLeftWidth: 2,
    borderLeftColor: 'rgba(234, 179, 8, 0.55)',
  },
  scheduleRowLeft: {
    flex: 1,
    gap: 3,
  },
  scheduleTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  scheduleTitleRu: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 19,
  },
  scheduleTitleEn: {
    color: COLORS.textMuted,
    fontSize: 12.5,
    lineHeight: 17,
  },
  scheduleRowRight: {
    alignItems: 'flex-end',
    flexShrink: 0,
    minWidth: 102,
  },
  scheduleEpLabel: {
    color: COLORS.textSecondary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  scheduleDateLabel: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  scheduleMoreBtn: {
    marginTop: 12,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  scheduleMoreBtnText: {
    color: '#67E8F9',
    fontSize: 13.5,
    fontWeight: '700',
  },
  schedModalSafe: {
    flex: 1,
    backgroundColor: COLORS.bg,
    paddingTop: Platform.OS === 'android' ? RNStatusBar.currentHeight || 0 : 0,
  },
  schedModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    height: 52,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  schedModalBack: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  schedModalHeaderTitle: {
    color: COLORS.textPrimary,
    fontSize: 17,
    fontWeight: '800',
  },
  schedModalScroll: {
    flex: 1,
    paddingHorizontal: 14,
  },
  schedModalSubTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '800',
    marginTop: 14,
    marginBottom: 10,
  },
  posterModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 5, 10, 0.94)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'android' ? Math.max(36, (RNStatusBar.currentHeight || 28) + 12) : 44,
    paddingBottom: 28,
  },
  posterModalCloseBtn: {
    position: 'absolute',
    top: Platform.OS === 'android' ? Math.max(32, (RNStatusBar.currentHeight || 28) + 8) : 42,
    right: 16,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
  },
  posterModalCloseText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
  },
  posterModalImgWrap: {
    width: '100%',
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  posterModalImg: {
    width: '100%',
    height: '100%',
    maxWidth: 680,
    borderRadius: 10,
  },
  posterModalSpinner: {
    position: 'absolute',
    zIndex: 2,
  },
  posterModalCaption: {
    color: COLORS.textSecondary,
    fontSize: 13.5,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 12,
  },
  similarHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  similarArrows: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  similarArrowBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  similarArrowText: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 20,
    marginTop: -2,
  },
  similarRow: {
    gap: 10,
    paddingRight: 6,
    paddingBottom: Platform.OS === 'web' ? 6 : 0,
  },
  similarCard: {
    width: 118,
  },
  similarPosterWrap: {
    position: 'relative',
    width: 118,
    height: 168,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  similarPoster: {
    width: '100%',
    height: '100%',
  },
  similarScorePill: {
    position: 'absolute',
    top: 6,
    left: 6,
    backgroundColor: 'rgba(8, 8, 13, 0.84)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
  },
  similarScoreText: {
    fontSize: 10.5,
    fontWeight: '800',
  },
  similarTitle: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 15.5,
    marginTop: 6,
  },
  similarMeta: {
    color: COLORS.textMuted,
    fontSize: 10.5,
    marginTop: 2,
    fontWeight: '500',
  },
  similarYear: {
    color: '#A78BFA',
    fontWeight: '600',
  },
});
