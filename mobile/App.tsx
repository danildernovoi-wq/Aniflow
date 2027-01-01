import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { fetchAnimeByMalId } from './src/api/catalog';
import {
  fetchAnimeEpisodeMeta,
  resolveResumeEpisodeSkippingFillers,
} from './src/api/episodeMetaClient';
import {
  checkServerHealth,
  resolveEpisodeSource,
  ServerHealthResult,
} from './src/api/sourceClient';
import { PlayerModal } from './src/components/PlayerModal';
import { AnimeDetailModal } from './src/screens/AnimeDetailModal';
import { CatalogScreen } from './src/screens/CatalogScreen';
import { LibraryScreen } from './src/screens/LibraryScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import {
  clearCustomSeasonLinks,
  DEFAULT_SERVER_CONFIG,
  loadCoverQualityMode,
  loadCustomCovers,
  loadCustomEpisodeLinks,
  loadFavorites,
  loadSavedTracks,
  loadServerConfig,
  loadUserRatings,
  loadWatchedIds,
  loadWatchHistory,
  removeWatchHistoryEntry,
  saveCoverQualityMode,
  saveCustomCover,
  saveCustomEpisodeLink,
  saveCustomEpisodeLinksBatch,
  saveFavorites,
  saveServerConfig,
  saveUserRating,
  saveWatchedIds,
  saveWatchProgressEntry,
  toggleSavedTrack,
} from './src/storage/appStorage';
import { COLORS } from './src/theme/colors';
import {
  AnimeItem,
  CoverQualityMode,
  EpisodeSource,
  FranchiseNode,
  SavedTrack,
  ServerConfig,
  WatchProgress,
} from './src/types/anime';
import { FranchiseSeasonInfo } from './src/utils/franchiseSeasons';
import { ParsedPlaylistEpisode } from './src/utils/playlistParser';
import { setNativeAnime4kMode } from './src/utils/anime4kNative';

type TabKey = 'catalog' | 'library' | 'settings';

interface PersistedUiNav {
  activeTab: TabKey;
  selectedAnime: AnimeItem | null;
  detailVisible: boolean;
  playerVisible: boolean;
  playingAnime: AnimeItem | null;
  playingEpisode: number;
  playingTotalEpisodes: number;
}

const UI_NAV_STORAGE_KEY = '@aniflow/ui_nav_v1';

function readInitialUiNav(): PersistedUiNav {
  const fallback: PersistedUiNav = {
    activeTab: 'catalog',
    selectedAnime: null,
    detailVisible: false,
    playerVisible: false,
    playingAnime: null,
    playingEpisode: 1,
    playingTotalEpisodes: 1,
  };
  if (Platform.OS !== 'web' || typeof window === 'undefined') return fallback;
  try {
    const raw = window.sessionStorage?.getItem(UI_NAV_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    const tab: TabKey =
      parsed.activeTab === 'library' || parsed.activeTab === 'settings'
        ? parsed.activeTab
        : 'catalog';
    return {
      activeTab: tab,
      selectedAnime: parsed.selectedAnime || null,
      detailVisible: Boolean(parsed.detailVisible && parsed.selectedAnime),
      playerVisible: Boolean(parsed.playerVisible && parsed.playingAnime),
      playingAnime: parsed.playingAnime || null,
      playingEpisode: Math.max(1, Number(parsed.playingEpisode || 1)),
      playingTotalEpisodes: Math.max(1, Number(parsed.playingTotalEpisodes || 1)),
    };
  } catch {
    return fallback;
  }
}

export default function App() {
  const [initialNav] = useState<PersistedUiNav>(readInitialUiNav);
  const [activeTab, setActiveTab] = useState<TabKey>(initialNav.activeTab);

  const [serverConfig, setServerConfig] = useState<ServerConfig>(DEFAULT_SERVER_CONFIG);
  const [serverHealth, setServerHealth] = useState<ServerHealthResult | null>(null);
  const [checkingServer, setCheckingServer] = useState<boolean>(false);

  const [coverQualityMode, setCoverQualityMode] =
    useState<CoverQualityMode>('anilist_uhd');
  const [customCovers, setCustomCovers] = useState<Record<string, string>>({});

  const [favorites, setFavorites] = useState<AnimeItem[]>([]);
  const [watchedIds, setWatchedIds] = useState<string[]>([]);
  const [savedTracks, setSavedTracks] = useState<SavedTrack[]>([]);
  const [userRatings, setUserRatings] = useState<Record<string, number>>({});
  const [notifOpen, setNotifOpen] = useState<boolean>(false);
  const [newEpNotifs, setNewEpNotifs] = useState<
    Array<{
      malId: string;
      anime: AnimeItem;
      lastWatchedEp: number;
      airedEp: number;
      newCount: number;
    }>
  >([]);
  const notifLastCheckedAtRef = useRef<number>(0);
  const [watchHistory, setWatchHistory] = useState<Record<string, WatchProgress>>({});
  const [customLinks, setCustomLinks] = useState<Record<string, EpisodeSource>>({});

  // Detail modal state
  const [selectedAnime, setSelectedAnime] = useState<AnimeItem | null>(initialNav.selectedAnime);
  const [detailVisible, setDetailVisible] = useState<boolean>(initialNav.detailVisible);

  // Player modal state
  const [playerVisible, setPlayerVisible] = useState<boolean>(initialNav.playerVisible);
  const [playingAnime, setPlayingAnime] = useState<AnimeItem | null>(initialNav.playingAnime);
  const [playingEpisode, setPlayingEpisode] = useState<number>(initialNav.playingEpisode);
  const [playingTotalEpisodes, setPlayingTotalEpisodes] = useState<number>(
    initialNav.playingTotalEpisodes
  );
  const [playingSource, setPlayingSource] = useState<EpisodeSource | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    try {
      const payload: PersistedUiNav = {
        activeTab,
        selectedAnime,
        detailVisible,
        playerVisible,
        playingAnime,
        playingEpisode,
        playingTotalEpisodes,
      };
      window.sessionStorage?.setItem(UI_NAV_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [
    activeTab,
    selectedAnime,
    detailVisible,
    playerVisible,
    playingAnime,
    playingEpisode,
    playingTotalEpisodes,
  ]);

  const refreshServerHealth = useCallback(async (cfg: ServerConfig) => {
    setCheckingServer(true);
    const res = await checkServerHealth(cfg);
    setServerHealth(res);
    setCheckingServer(false);
  }, []);

  useEffect(() => {
    async function bootstrap() {
      const [cfg, favs, hist, links, coverMode, savedCovers, watched, ratings, tracks] =
        await Promise.all([
          loadServerConfig(),
          loadFavorites(),
          loadWatchHistory(),
          loadCustomEpisodeLinks(),
          loadCoverQualityMode(),
          loadCustomCovers(),
          loadWatchedIds(),
          loadUserRatings(),
          loadSavedTracks(),
        ]);
      setServerConfig(cfg);
      setNativeAnime4kMode(cfg.upscaleMode || 'eco');
      setFavorites(favs);
      setWatchHistory(hist);
      setCustomLinks(links);
      setCoverQualityMode(coverMode);
      setCustomCovers(savedCovers);
      setWatchedIds(watched);
      setUserRatings(ratings);
      setSavedTracks(tracks);
      if (cfg.serverUrl) {
        refreshServerHealth(cfg);
      }
    }
    bootstrap();
  }, [refreshServerHealth]);

  const serverAnimeIds = useMemo(() => {
    return new Set(serverHealth?.animeIds || []);
  }, [serverHealth]);

  const customLinkedAnimeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const key of Object.keys(customLinks)) {
      const malId = key.split(':')[0];
      if (malId) ids.add(malId);
    }
    return ids;
  }, [customLinks]);

  const favoriteIds = useMemo(() => {
    return new Set(favorites.map((f) => f.malId));
  }, [favorites]);

  const watchedIdSet = useMemo(() => {
    return new Set(watchedIds);
  }, [watchedIds]);

  // Lazy-check tracked ongoing titles ONLY when user opens the bell modal (10 min cooldown, batches of 2)
  // so startup and playback never spam Shikimori/AniList or clog Android's OkHttp connection pool.
  useEffect(() => {
    if (!notifOpen) return;
    if (Date.now() - notifLastCheckedAtRef.current < 10 * 60 * 1000) return;

    const candidateIds: string[] = [];
    const seen = new Set<string>();
    const knownById = new Map<string, AnimeItem>();
    for (const f of favorites) {
      if (!f?.malId || seen.has(f.malId) || watchedIdSet.has(f.malId)) continue;
      if (f.status === 'ongoing') {
        seen.add(f.malId);
        candidateIds.push(f.malId);
        knownById.set(f.malId, f);
      }
    }
    const recentHistory = Object.values(watchHistory)
      .filter((h) => h?.malId && !seen.has(h.malId) && !watchedIdSet.has(h.malId))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const h of recentHistory) {
      if (candidateIds.length >= 6) break;
      seen.add(h.malId);
      candidateIds.push(h.malId);
    }

    const slice = candidateIds.slice(0, 6);
    if (slice.length === 0) return;
    notifLastCheckedAtRef.current = Date.now();

    let cancelled = false;
    (async () => {
      const fetched: Array<AnimeItem | null> = [];
      for (let i = 0; i < slice.length; i += 2) {
        if (cancelled) return;
        const batch = slice.slice(i, i + 2);
        const batchRes = await Promise.all(
          batch.map(async (id) => {
            try {
              return await fetchAnimeByMalId(id);
            } catch {
              return knownById.get(id) || null;
            }
          })
        );
        fetched.push(...batchRes);
      }
      if (cancelled) return;
      const results: Array<{
        malId: string;
        anime: AnimeItem;
        lastWatchedEp: number;
        airedEp: number;
        newCount: number;
      }> = [];
      for (const a of fetched) {
        if (!a || a.status !== 'ongoing') continue;
        const aired = Math.max(0, a.episodesAired || 0);
        if (aired <= 0) continue;
        const hist = watchHistory[a.malId];
        const lastWatched = hist
          ? hist.positionSec <= 0 && hist.durationSec <= 0
            ? Math.max(0, hist.episode - 1)
            : hist.episode
          : 0;
        const diff = aired - lastWatched;
        if (diff > 0 && lastWatched >= 0 && (hist || favoriteIds.has(a.malId))) {
          results.push({
            malId: a.malId,
            anime: a,
            lastWatchedEp: lastWatched,
            airedEp: aired,
            newCount: diff,
          });
        }
      }
      setNewEpNotifs(results);
    })();
    return () => {
      cancelled = true;
    };
  }, [notifOpen, favorites, watchHistory, watchedIdSet, favoriteIds]);

  const handleChangeCoverQualityMode = useCallback(async (mode: CoverQualityMode) => {
    setCoverQualityMode(mode);
    await saveCoverQualityMode(mode);
  }, []);

  const handleSelectCustomCover = useCallback(
    async (malId: string, coverUrl: string | null) => {
      const updated = await saveCustomCover(malId, coverUrl);
      setCustomCovers(updated);
    },
    []
  );

  const handleToggleSavedTrack = useCallback(async (track: SavedTrack) => {
    const next = await toggleSavedTrack(track);
    setSavedTracks(next);
  }, []);

  const handleToggleFavorite = useCallback(
    async (anime: AnimeItem) => {
      const exists = favorites.some((f) => f.malId === anime.malId);
      const next = exists
        ? favorites.filter((f) => f.malId !== anime.malId)
        : [anime, ...favorites];
      setFavorites(next);
      await saveFavorites(next);
    },
    [favorites]
  );

  const handleToggleWatchedByMalId = useCallback(
    async (malId: string, animeMeta?: AnimeItem) => {
      const exists = watchedIds.includes(malId);
      const next = exists
        ? watchedIds.filter((id) => id !== malId)
        : [malId, ...watchedIds];
      setWatchedIds(next);
      await saveWatchedIds(next);

      if (!exists && !watchHistory[malId] && animeMeta) {
        const created = await saveWatchProgressEntry({
          malId,
          animeTitle: animeMeta.titleRu || animeMeta.titleEn || `Anime #${malId}`,
          posterUrl: animeMeta.posterUrl,
          episode: Math.max(1, animeMeta.episodesAired || animeMeta.episodesTotal || 1),
          positionSec: 0,
          durationSec: 0,
          preferredAudio: 'JP',
          subtitleOffsetSec: 0,
          updatedAt: Date.now(),
        });
        setWatchHistory(created);
      }
    },
    [watchedIds, watchHistory]
  );

  const handleOpenEpisode = useCallback(
    async (anime: AnimeItem, episodeNum: number, totalEps: number) => {
      setPlayingAnime(anime);
      setPlayingEpisode(episodeNum);
      setPlayingTotalEpisodes(Math.max(1, totalEps));
      const resolved = await resolveEpisodeSource(
        serverConfig,
        anime.malId,
        episodeNum,
        customLinks
      );
      setPlayingSource(resolved);
      setPlayerVisible(true);
    },
    [serverConfig, customLinks]
  );

  const handleChangeEpisodeInsidePlayer = useCallback(
    async (nextEp: number) => {
      if (!playingAnime) return;
      setPlayingEpisode(nextEp);
      setPlayingSource(null);
      const resolved = await resolveEpisodeSource(
        serverConfig,
        playingAnime.malId,
        nextEp,
        customLinks
      );
      setPlayingSource(resolved);
    },
    [playingAnime, serverConfig, customLinks]
  );

  const handleAdvanceToNextSeason = useCallback(
    async (
      nextSeasonMalId: string,
      nextSeasonNumber: number,
      franchiseInfo: FranchiseSeasonInfo,
      fallbackNode?: FranchiseNode,
      targetEpisode?: number
    ) => {
      let resolvedId = nextSeasonMalId;
      if (resolvedId.startsWith('yani:')) {
        try {
          const r = await fetch(
            `https://api.yani.tv/anime/${encodeURIComponent(resolvedId.slice('yani:'.length))}`,
            { headers: { Accept: 'application/json', 'X-Application': 'aniflow' } }
          );
          if (r.ok) {
            const j = await r.json();
            if (j?.response?.remote_ids?.myanimelist_id) {
              resolvedId = String(j.response.remote_ids.myanimelist_id);
            }
          }
        } catch {}
      }
      const full = resolvedId.startsWith('yani:')
        ? null
        : await fetchAnimeByMalId(resolvedId);
      const nextAnime: AnimeItem = full || {
        id: resolvedId,
        malId: resolvedId,
        titleRu: fallbackNode?.titleRu || franchiseInfo.franchiseTitle || `Anime #${nextSeasonMalId}`,
        titleEn: '',
        titleJp: '',
        titleRomaji: '',
        posterUrl: fallbackNode?.posterUrl || playingAnime?.posterUrl || '',
        score: fallbackNode?.score || 0,
        year: fallbackNode?.year ?? null,
        kind: fallbackNode?.kind || 'tv',
        status: fallbackNode?.status || 'released',
        episodesTotal: fallbackNode?.episodesTotal || 12,
        episodesAired: fallbackNode?.episodesTotal || 12,
        descriptionRu: '',
        genres: [],
      };
      const total = Math.max(
        1,
        nextAnime.episodesTotal > 0 && nextAnime.status !== 'ongoing'
          ? nextAnime.episodesTotal
          : nextAnime.episodesAired || nextAnime.episodesTotal || 12
      );
      let startEp = 1;
      if (typeof targetEpisode === 'number' && targetEpisode >= 1) {
        startEp = Math.min(total, Math.floor(targetEpisode));
      } else if (serverConfig.skipFillers) {
        try {
          const meta = await fetchAnimeEpisodeMeta({
            malId: nextAnime.malId,
            titleEn: nextAnime.titleEn,
            titleRomaji: nextAnime.titleRomaji,
            totalEpisodes: total,
            serverUrl: serverConfig.serverUrl,
          });
          const fillerSet = new Set<number>(meta.fillerEpisodes || []);
          startEp = resolveResumeEpisodeSkippingFillers(
            1,
            0,
            Math.max(total, meta.totalPlanned || 0),
            fillerSet,
            true
          );
        } catch {
          startEp = 1;
        }
      }
      setPlayingAnime(nextAnime);
      setPlayingEpisode(startEp);
      setPlayingTotalEpisodes(total);
      setPlayingSource(null);
      if (detailVisible) {
        setSelectedAnime(nextAnime);
      }
      const resolved = await resolveEpisodeSource(
        serverConfig,
        nextAnime.malId,
        startEp,
        customLinks
      );
      setPlayingSource(resolved);
      const updatedHistory = await saveWatchProgressEntry({
        malId: nextAnime.malId,
        animeTitle: nextAnime.titleRu,
        posterUrl: nextAnime.posterUrl,
        episode: startEp,
        positionSec: 0,
        durationSec: 0,
        preferredAudio: playingAnime ? watchHistory[playingAnime.malId]?.preferredAudio || 'EN' : 'EN',
        subtitleOffsetSec: 0,
        updatedAt: Date.now(),
        franchiseKey: franchiseInfo.franchiseKey,
        franchiseTitle: franchiseInfo.franchiseTitle,
        seasonNumber: nextSeasonNumber,
      });
      setWatchHistory(updatedHistory);
    },
    [serverConfig, customLinks, playingAnime, detailVisible, watchHistory]
  );

  const handleSaveProgress = useCallback(async (entry: WatchProgress) => {
    const updated = await saveWatchProgressEntry(entry);
    setWatchHistory(updated);
  }, []);

  const handleRemoveHistoryEntry = useCallback(async (malId: string) => {
    const updated = await removeWatchHistoryEntry(malId);
    setWatchHistory(updated);
  }, []);

  const handleSaveCustomSource = useCallback(
    async (source: EpisodeSource) => {
      const updated = await saveCustomEpisodeLink(source);
      setCustomLinks(updated);
      if (playingAnime?.malId === source.malId && playingEpisode === source.episode) {
        setPlayingSource(source);
      }
    },
    [playingAnime?.malId, playingEpisode]
  );

  const memoizedStreamHeaders = useMemo<Record<string, string> | undefined>(() => {
    const token = serverConfig.apiToken.trim();
    if (!token) return undefined;
    return { Authorization: `Bearer ${token}` };
  }, [serverConfig.apiToken]);

  const handleBatchImportSeason = useCallback(
    async (params: {
      malId: string;
      animeTitle: string;
      episodes: ParsedPlaylistEpisode[];
      targetAudio: 'JP' | 'EN';
    }) => {
      const updated = await saveCustomEpisodeLinksBatch(params);
      setCustomLinks(updated);
    },
    []
  );

  const handleClearSeasonLinks = useCallback(async (malId: string) => {
    const updated = await clearCustomSeasonLinks(malId);
    setCustomLinks(updated);
  }, []);

  const handleRateAnime = useCallback(
    async (
      malId: string,
      rating: number | null,
      _meta?: Partial<WatchProgress> | AnimeItem
    ) => {
      const updated = await saveUserRating(malId, rating);
      setUserRatings(updated);
    },
    []
  );

  const relatedAnimeReqRef = useRef<number>(0);

  const handleOpenAnimeDetail = useCallback((anime: AnimeItem) => {
    setSelectedAnime(anime);
    setDetailVisible(true);
    const reqId = ++relatedAnimeReqRef.current;
    fetchAnimeByMalId(anime.malId)
      .then((full) => {
        if (!full || reqId !== relatedAnimeReqRef.current) return;
        const hasCyr = (s?: string) => Boolean(s && /[а-яё]/i.test(s));
        setSelectedAnime((prev) => {
          if (!prev || prev.malId !== full.malId) return prev;
          const prevGenresRu = prev.genres.some((g) => hasCyr(g));
          const fullGenresRu = full.genres.some((g) => hasCyr(g));
          return {
            ...prev,
            ...full,
            titleRu:
              hasCyr(prev.titleRu) && !hasCyr(full.titleRu)
                ? prev.titleRu
                : full.titleRu || prev.titleRu,
            descriptionRu:
              hasCyr(prev.descriptionRu) && !hasCyr(full.descriptionRu)
                ? prev.descriptionRu
                : full.descriptionRu || prev.descriptionRu,
            genres:
              prevGenresRu && !fullGenresRu
                ? prev.genres
                : full.genres.length > 0
                ? full.genres
                : prev.genres,
            episodesTotal: full.episodesTotal > 0 ? full.episodesTotal : prev.episodesTotal,
            episodesAired: full.episodesAired > 0 ? full.episodesAired : prev.episodesAired,
            bannerUrl: full.bannerUrl || prev.bannerUrl,
            posterAnilistUhd: full.posterAnilistUhd || prev.posterAnilistUhd,
          };
        });
      })
      .catch(() => {});
  }, []);

  const handleSelectRelatedAnime = useCallback(
    async (malId: string, fallback?: Partial<AnimeItem>) => {
      const reqId = ++relatedAnimeReqRef.current;
      let resolvedMalId = malId;
      let yaniFallback: Partial<AnimeItem> | null = null;
      if (resolvedMalId.startsWith('yani:')) {
        const yId = resolvedMalId.slice('yani:'.length);
        try {
          const r = await fetch(`https://api.yani.tv/anime/${encodeURIComponent(yId)}`, {
            headers: { Accept: 'application/json', 'X-Application': 'aniflow' },
          });
          if (r.ok) {
            const j = await r.json();
            const d = j?.response;
            if (d) {
              const realMal = d?.remote_ids?.myanimelist_id || d?.remote_ids?.shikimori_id;
              if (realMal) resolvedMalId = String(realMal);
              const posterRaw =
                d?.poster?.fullsize ||
                d?.poster?.huge ||
                d?.poster?.big ||
                d?.poster?.medium ||
                '';
              const posterUrl = posterRaw.startsWith('//')
                ? `https:${posterRaw}`
                : posterRaw;
              const scoreRaw = Number(
                d?.rating?.shikimori_rating ||
                  d?.rating?.myanimelist_rating ||
                  d?.rating?.average ||
                  0
              );
              const totalEp = Number(d?.episodes?.count || 0);
              const airedEp = Number(d?.episodes?.aired || totalEp || 1);
              yaniFallback = {
                titleRu: d?.title || fallback?.titleRu || '',
                descriptionRu: d?.description ? String(d.description).trim() : '',
                posterUrl: posterUrl || fallback?.posterUrl || '',
                posterShikimoriHd: posterUrl || fallback?.posterShikimoriHd,
                posterCompact: posterUrl || fallback?.posterCompact,
                year: d?.year ? Number(d.year) : fallback?.year ?? null,
                kind: String(d?.type?.alias || fallback?.kind || 'tv').toLowerCase(),
                status:
                  String(d?.anime_status?.alias || '').toLowerCase() === 'ongoing'
                    ? 'ongoing'
                    : 'released',
                episodesTotal: totalEp || fallback?.episodesTotal || 12,
                episodesAired: airedEp || fallback?.episodesAired || totalEp || 12,
                genres: Array.isArray(d?.genres)
                  ? d.genres.map((g: any) => g?.title).filter(Boolean)
                  : fallback?.genres || [],
                score: scoreRaw > 0 ? Number(scoreRaw.toFixed(1)) : fallback?.score || 0,
              };
            }
          }
        } catch {
          // Keep fallback below if lookup fails
        }
        if (reqId !== relatedAnimeReqRef.current) return;
      }
      const full = resolvedMalId.startsWith('yani:')
        ? null
        : await fetchAnimeByMalId(resolvedMalId);
      if (reqId !== relatedAnimeReqRef.current) return;
      const mergedFallback = { ...(fallback || {}), ...(yaniFallback || {}) };
      const hasCyr = (s?: string) => Boolean(s && /[а-яё]/i.test(s));
      const nextAnime: AnimeItem = full
        ? {
            ...full,
            titleRu:
              hasCyr(mergedFallback.titleRu) && !hasCyr(full.titleRu)
                ? (mergedFallback.titleRu as string)
                : full.titleRu,
            descriptionRu:
              hasCyr(mergedFallback.descriptionRu) && !hasCyr(full.descriptionRu)
                ? (mergedFallback.descriptionRu as string)
                : full.descriptionRu,
            genres:
              Array.isArray(mergedFallback.genres) &&
              mergedFallback.genres.some((g) => hasCyr(g)) &&
              !full.genres.some((g) => hasCyr(g))
                ? mergedFallback.genres
                : full.genres,
          }
        : {
            id: resolvedMalId,
            malId: resolvedMalId,
            titleRu: mergedFallback.titleRu || `Anime #${resolvedMalId}`,
            titleEn: mergedFallback.titleEn || '',
            titleJp: mergedFallback.titleJp || '',
            titleRomaji: mergedFallback.titleRomaji || '',
            posterUrl: mergedFallback.posterUrl || '',
            posterShikimoriHd: mergedFallback.posterShikimoriHd,
            posterCompact: mergedFallback.posterCompact,
            score: mergedFallback.score || 0,
            year: mergedFallback.year ?? null,
            kind: mergedFallback.kind || 'tv',
            status: mergedFallback.status || 'released',
            episodesTotal: mergedFallback.episodesTotal || 12,
            episodesAired:
              mergedFallback.episodesAired || mergedFallback.episodesTotal || 12,
            descriptionRu: mergedFallback.descriptionRu || '',
            genres: mergedFallback.genres || [],
          };
      setSelectedAnime(nextAnime);
      setDetailVisible(true);
    },
    []
  );

  const handleSaveAndTestServer = useCallback(
    async (nextConfig: ServerConfig) => {
      const clean: ServerConfig = {
        mode: nextConfig.mode,
        serverUrl: nextConfig.serverUrl.trim().replace(/\/+$/, ''),
        apiToken: nextConfig.apiToken.trim(),
        openSubtitlesApiKey: (nextConfig.openSubtitlesApiKey || '').trim(),
        aiTranslateApiKey: (nextConfig.aiTranslateApiKey || '').trim(),
        animeonAccessToken: (nextConfig.animeonAccessToken || '').trim(),
        animeonLoggedIn: Boolean(nextConfig.animeonLoggedIn),
        animeonUserLabel: String(nextConfig.animeonUserLabel || ''),
        upscaleMode:
          nextConfig.upscaleMode === 'off' ||
          nextConfig.upscaleMode === 'max' ||
          nextConfig.upscaleMode === 'eco'
            ? nextConfig.upscaleMode
            : 'eco',
        skipFillers: Boolean(nextConfig.skipFillers),
      };
      setServerConfig(clean);
      setNativeAnime4kMode(clean.upscaleMode || 'eco');
      await saveServerConfig(clean);
      if (clean.serverUrl) {
        await refreshServerHealth(clean);
      }
    },
    [refreshServerHealth]
  );

  const resolveAnimeFromProgress = useCallback(
    async (progress: WatchProgress): Promise<AnimeItem> => {
      let anime =
        favorites.find((f) => f.malId === progress.malId) ||
        (await fetchAnimeByMalId(progress.malId));

      if (!anime) {
        anime = {
          id: progress.malId,
          malId: progress.malId,
          titleRu: progress.animeTitle,
          titleEn: '',
          titleJp: '',
          titleRomaji: '',
          posterUrl: progress.posterUrl,
          score: 0,
          year: null,
          kind: 'tv',
          status: 'released',
          episodesTotal: Math.max(12, progress.episode),
          episodesAired: Math.max(12, progress.episode),
          descriptionRu: '',
          genres: [],
        };
      }
      return anime;
    },
    [favorites]
  );

  const handleResumeFromHistory = useCallback(
    async (progress: WatchProgress) => {
      const anime = await resolveAnimeFromProgress(progress);
      const total = Math.max(
        1,
        anime.episodesTotal > 0 && anime.status !== 'ongoing'
          ? anime.episodesTotal
          : anime.episodesAired || anime.episodesTotal || progress.episode
      );
      let targetEp = progress.episode;
      if (serverConfig.skipFillers && progress.positionSec < 5) {
        try {
          const meta = await fetchAnimeEpisodeMeta({
            malId: anime.malId,
            titleEn: anime.titleEn,
            titleRomaji: anime.titleRomaji,
            totalEpisodes: total,
            serverUrl: serverConfig.serverUrl,
          });
          const fillerSet = new Set<number>(meta.fillerEpisodes || []);
          targetEp = resolveResumeEpisodeSkippingFillers(
            progress.episode,
            progress.positionSec,
            Math.max(total, meta.totalPlanned || 0),
            fillerSet,
            true
          );
        } catch {
          // Proceed with saved episode on lookup error
        }
      }
      await handleOpenEpisode(anime, targetEp, total);
    },
    [resolveAnimeFromProgress, handleOpenEpisode, serverConfig.skipFillers, serverConfig.serverUrl]
  );

  const handleOpenHistoryDetail = useCallback(
    async (progress: WatchProgress) => {
      const anime = await resolveAnimeFromProgress(progress);
      setSelectedAnime(anime);
      setDetailVisible(true);
    },
    [resolveAnimeFromProgress]
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="light" />

      {/* App Top Bar */}
      <View style={styles.appHeader}>
        <Text style={styles.brandTitle}>
          Ani<Text style={styles.brandAccent}>Flow</Text>
        </Text>

        <View style={styles.headerRight}>
          {(activeTab === 'catalog' || activeTab === 'library') && (
            <TouchableOpacity
              style={styles.bellBtn}
              onPress={() => setNotifOpen(true)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <View style={styles.bellGlyphWrap}>
                <View style={styles.bellGlyphLoop} />
                <View style={styles.bellGlyphDome} />
                <View style={styles.bellGlyphBrim} />
                <View style={styles.bellGlyphClapper} />
              </View>
              {newEpNotifs.length > 0 && (
                <View style={styles.bellBadge}>
                  <Text style={styles.bellBadgeText}>
                    {newEpNotifs.length > 9 ? '9+' : newEpNotifs.length}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          )}
          {serverConfig.animeonLoggedIn ? (
            <TouchableOpacity
              style={styles.accountLink}
              onPress={() => setActiveTab('settings')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.accountLinkText}>AnimeOn</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {/* Active Screen */}
      <View style={styles.mainBody}>
        {activeTab === 'catalog' && (
          <CatalogScreen
            serverAnimeIds={serverAnimeIds}
            customLinkedAnimeIds={customLinkedAnimeIds}
            favoriteIds={favoriteIds}
            watchedIds={watchedIdSet}
            watchHistory={watchHistory}
            coverQualityMode={coverQualityMode}
            customCovers={customCovers}
            serverUrl={serverConfig.serverUrl}
            onChangeCoverQualityMode={handleChangeCoverQualityMode}
            onToggleFavorite={handleToggleFavorite}
            onToggleWatched={(anime) => handleToggleWatchedByMalId(anime.malId, anime)}
            onResumeHistory={handleResumeFromHistory}
            onSelectAnime={handleOpenAnimeDetail}
          />
        )}

        {activeTab === 'library' && (
          <LibraryScreen
            favorites={favorites}
            watchedIds={watchedIdSet}
            watchHistory={watchHistory}
            userRatings={userRatings}
            savedTracks={savedTracks}
            onToggleSavedTrack={handleToggleSavedTrack}
            onOpenTrackAnime={(malId) => {
              handleSelectRelatedAnime(malId);
            }}
            coverQualityMode={coverQualityMode}
            customCovers={customCovers}
            onSelectAnime={handleOpenAnimeDetail}
            onOpenHistoryDetail={handleOpenHistoryDetail}
            onResumeHistory={handleResumeFromHistory}
            onRemoveHistoryEntry={handleRemoveHistoryEntry}
            onRemoveFavorite={handleToggleFavorite}
            onToggleWatched={(malId) => handleToggleWatchedByMalId(malId)}
            onRateAnime={handleRateAnime}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsScreen
            config={serverConfig}
            health={serverHealth}
            checking={checkingServer}
            coverQualityMode={coverQualityMode}
            onChangeCoverQualityMode={handleChangeCoverQualityMode}
            onSaveAndTest={handleSaveAndTestServer}
          />
        )}
      </View>

      {/* Bottom Tab Navigation */}
      <View style={styles.bottomNav}>
        <TouchableOpacity
          style={[styles.navItem, activeTab === 'catalog' && styles.navItemActive]}
          onPress={() => setActiveTab('catalog')}
        >
          <Text style={[styles.navLabel, activeTab === 'catalog' && styles.navActive]}>
            Каталог
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.navItem, activeTab === 'library' && styles.navItemActive]}
          onPress={() => setActiveTab('library')}
        >
          <Text style={[styles.navLabel, activeTab === 'library' && styles.navActive]}>
            Моё аниме
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.navItem, activeTab === 'settings' && styles.navItemActive]}
          onPress={() => setActiveTab('settings')}
        >
          <Text style={[styles.navLabel, activeTab === 'settings' && styles.navActive]}>
            Настройки
          </Text>
        </TouchableOpacity>
      </View>

      {/* Anime Detail Modal */}
      <AnimeDetailModal
        visible={detailVisible}
        anime={selectedAnime}
        isFavorite={selectedAnime ? favoriteIds.has(selectedAnime.malId) : false}
        isWatched={selectedAnime ? watchedIdSet.has(selectedAnime.malId) : false}
        userRating={selectedAnime ? userRatings[selectedAnime.malId] : undefined}
        serverConfig={serverConfig}
        savedProgress={selectedAnime ? watchHistory[selectedAnime.malId] : undefined}
        customLinks={customLinks}
        coverQualityMode={coverQualityMode}
        customCovers={customCovers}
        skipFillers={Boolean(serverConfig.skipFillers)}
        onClose={() => setDetailVisible(false)}
        onToggleFavorite={handleToggleFavorite}
        onToggleWatched={(anime) => handleToggleWatchedByMalId(anime.malId, anime)}
        onRateAnime={(anime, rating) => handleRateAnime(anime.malId, rating, anime)}
        onSelectRelatedAnime={handleSelectRelatedAnime}
        onPlayEpisode={handleOpenEpisode}
        onSelectCustomCover={handleSelectCustomCover}
        onBatchImportSeason={handleBatchImportSeason}
        onClearSeasonLinks={handleClearSeasonLinks}
      />

      {/* Built-in Clean Video Player Modal */}
      <PlayerModal
        visible={playerVisible}
        anime={playingAnime}
        episode={playingEpisode}
        totalEpisodes={playingTotalEpisodes}
        initialSource={playingSource}
        savedProgress={playingAnime ? watchHistory[playingAnime.malId] : undefined}
        streamHeaders={memoizedStreamHeaders}
        openSubtitlesApiKey={serverConfig.openSubtitlesApiKey || ''}
        aiTranslateApiKey={serverConfig.aiTranslateApiKey || ''}
        animeonAccessToken={serverConfig.animeonAccessToken || ''}
        animeonLoggedIn={Boolean(serverConfig.animeonLoggedIn)}
        serverUrl={serverConfig.serverUrl || ''}
        upscaleMode={serverConfig.upscaleMode || 'eco'}
        skipFillers={Boolean(serverConfig.skipFillers)}
        onChangeUpscaleMode={(mode) => {
          handleSaveAndTestServer({ ...serverConfig, upscaleMode: mode });
        }}
        onClose={() => setPlayerVisible(false)}
        onChangeEpisode={handleChangeEpisodeInsidePlayer}
        onAdvanceToNextSeason={handleAdvanceToNextSeason}
        savedTracks={savedTracks}
        onToggleSavedTrack={handleToggleSavedTrack}
        onSaveProgress={handleSaveProgress}
        onSaveCustomSource={handleSaveCustomSource}
      />

      {/* New Episodes Notification Modal */}
      <Modal
        visible={notifOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setNotifOpen(false)}
      >
        <TouchableOpacity
          style={styles.notifBackdrop}
          activeOpacity={1}
          onPress={() => setNotifOpen(false)}
        >
          <TouchableOpacity
            activeOpacity={1}
            style={styles.notifCard}
            onPress={() => {}}
          >
            <View style={styles.notifHeader}>
              <Text style={styles.notifTitle}>Уведомления</Text>
              <TouchableOpacity onPress={() => setNotifOpen(false)}>
                <Text style={styles.notifClose}>✕</Text>
              </TouchableOpacity>
            </View>
            {newEpNotifs.length === 0 ? (
              <Text style={styles.notifEmpty}>
                Пока нет новых серий у ваших онгоингов.
              </Text>
            ) : (
              <ScrollView style={styles.notifScroll}>
                {newEpNotifs.map((n) => (
                  <TouchableOpacity
                    key={`notif-${n.malId}`}
                    style={styles.notifRow}
                    onPress={() => {
                      setNotifOpen(false);
                      handleOpenAnimeDetail(n.anime);
                    }}
                  >
                    <Image
                      source={{ uri: customCovers[n.malId] || n.anime.posterUrl }}
                      style={styles.notifPoster}
                    />
                    <View style={styles.notifBody}>
                      <Text numberOfLines={2} style={styles.notifAnimeTitle}>
                        {n.anime.titleRu}
                      </Text>
                      <Text style={styles.notifMeta}>
                        {n.newCount === 1
                          ? `Новая серия ${n.airedEp}`
                          : `+${n.newCount} новых серий (до ${n.airedEp})`}
                      </Text>
                    </View>
                    <View style={styles.notifNewPill}>
                      <Text style={styles.notifNewPillText}>+{n.newCount}</Text>
                    </View>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.bg,
    paddingTop: Platform.OS === 'android' ? RNStatusBar.currentHeight || 0 : 0,
  },
  appHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    height: 52,
    backgroundColor: COLORS.bg,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  brandTitle: {
    color: COLORS.textPrimary,
    fontSize: 19,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  brandAccent: {
    color: COLORS.accent,
  },
  accountLink: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  accountLinkText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  bellBtn: {
    position: 'relative',
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellIcon: {
    fontSize: 15,
  },
  bellGlyphWrap: {
    width: 16,
    height: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellGlyphLoop: {
    width: 3,
    height: 2,
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
    backgroundColor: '#E2E8F0',
    marginBottom: -0.5,
  },
  bellGlyphDome: {
    width: 11,
    height: 9,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 6,
    borderWidth: 1.5,
    borderBottomWidth: 0,
    borderColor: '#E2E8F0',
  },
  bellGlyphBrim: {
    width: 14,
    height: 2,
    borderRadius: 1,
    backgroundColor: '#E2E8F0',
  },
  bellGlyphClapper: {
    width: 4,
    height: 2,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
    backgroundColor: '#E2E8F0',
    marginTop: 1,
  },
  bellBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: COLORS.accent,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: COLORS.bg,
  },
  bellBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '800',
  },
  notifBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 5, 10, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  notifCard: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '72%',
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
  },
  notifHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  notifTitle: {
    color: COLORS.textPrimary,
    fontSize: 17,
    fontWeight: '800',
  },
  notifClose: {
    color: COLORS.textMuted,
    fontSize: 17,
    fontWeight: '700',
    paddingHorizontal: 6,
  },
  notifEmpty: {
    color: COLORS.textMuted,
    fontSize: 13.5,
    textAlign: 'center',
    paddingVertical: 20,
  },
  notifScroll: {
    maxHeight: 360,
  },
  notifRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  notifPoster: {
    width: 44,
    height: 62,
    borderRadius: 7,
    backgroundColor: COLORS.bg,
  },
  notifBody: {
    flex: 1,
  },
  notifAnimeTitle: {
    color: COLORS.textPrimary,
    fontSize: 13.5,
    fontWeight: '700',
  },
  notifMeta: {
    color: '#C4B5FD',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 3,
  },
  notifNewPill: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  notifNewPillText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '800',
  },
  mainBody: {
    flex: 1,
  },
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: COLORS.bg,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingBottom: Platform.OS === 'android' ? 42 : 6,
  },
  navItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    borderTopWidth: 2,
    borderTopColor: 'transparent',
  },
  navItemActive: {
    borderTopColor: COLORS.accent,
  },
  navLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  navActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
});
