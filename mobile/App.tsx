import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Platform,
  SafeAreaView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { fetchAnimeByMalId } from './src/api/catalog';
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
} from './src/storage/appStorage';
import { COLORS } from './src/theme/colors';
import {
  AnimeItem,
  CoverQualityMode,
  EpisodeSource,
  ServerConfig,
  WatchProgress,
} from './src/types/anime';
import { ParsedPlaylistEpisode } from './src/utils/playlistParser';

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
  const [userRatings, setUserRatings] = useState<Record<string, number>>({});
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
      const [cfg, favs, hist, links, coverMode, savedCovers, watched, ratings] =
        await Promise.all([
          loadServerConfig(),
          loadFavorites(),
          loadWatchHistory(),
          loadCustomEpisodeLinks(),
          loadCoverQualityMode(),
          loadCustomCovers(),
          loadWatchedIds(),
          loadUserRatings(),
        ]);
      setServerConfig(cfg);
      setFavorites(favs);
      setWatchHistory(hist);
      setCustomLinks(links);
      setCoverQualityMode(coverMode);
      setCustomCovers(savedCovers);
      setWatchedIds(watched);
      setUserRatings(ratings);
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

  const handleSelectRelatedAnime = useCallback(
    async (malId: string, fallback?: Partial<AnimeItem>) => {
      const full = await fetchAnimeByMalId(malId);
      const nextAnime: AnimeItem = full || {
        id: malId,
        malId,
        titleRu: fallback?.titleRu || `Anime #${malId}`,
        titleEn: fallback?.titleEn || '',
        titleJp: fallback?.titleJp || '',
        titleRomaji: fallback?.titleRomaji || '',
        posterUrl: fallback?.posterUrl || '',
        score: fallback?.score || 0,
        year: fallback?.year ?? null,
        kind: fallback?.kind || 'tv',
        status: fallback?.status || 'released',
        episodesTotal: fallback?.episodesTotal || 12,
        episodesAired: fallback?.episodesAired || fallback?.episodesTotal || 12,
        descriptionRu: fallback?.descriptionRu || '',
        genres: fallback?.genres || [],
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
      };
      setServerConfig(clean);
      await saveServerConfig(clean);
      await refreshServerHealth(clean);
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
        anime.episodesAired || anime.episodesTotal || progress.episode
      );
      await handleOpenEpisode(anime, progress.episode, total);
    },
    [resolveAnimeFromProgress, handleOpenEpisode]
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
        <View style={styles.brandRow}>
          <View style={styles.logoDot} />
          <Text style={styles.brandTitle}>AniFlow</Text>
          <Text style={styles.brandSub}>JP/EN • RU SUB • UHD</Text>
        </View>

        <TouchableOpacity
          style={[
            styles.serverIndicator,
            serverHealth?.ok && styles.serverIndicatorOk,
          ]}
          onPress={() => setActiveTab('settings')}
        >
          <Text style={styles.serverIndicatorText}>
            {serverHealth?.ok
              ? '● Сервер ОК'
              : customLinkedAnimeIds.size > 0
              ? `● Плейлистов: ${customLinkedAnimeIds.size}`
              : '○ Без сервера'}
          </Text>
        </TouchableOpacity>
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
            onChangeCoverQualityMode={handleChangeCoverQualityMode}
            onToggleFavorite={handleToggleFavorite}
            onToggleWatched={(anime) => handleToggleWatchedByMalId(anime.malId, anime)}
            onResumeHistory={handleResumeFromHistory}
            onSelectAnime={(anime) => {
              setSelectedAnime(anime);
              setDetailVisible(true);
            }}
          />
        )}

        {activeTab === 'library' && (
          <LibraryScreen
            favorites={favorites}
            watchedIds={watchedIdSet}
            watchHistory={watchHistory}
            userRatings={userRatings}
            coverQualityMode={coverQualityMode}
            customCovers={customCovers}
            onSelectAnime={(anime) => {
              setSelectedAnime(anime);
              setDetailVisible(true);
            }}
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
            onSaveAndTest={handleSaveAndTestServer}
          />
        )}
      </View>

      {/* Bottom Tab Navigation */}
      <View style={styles.bottomNav}>
        <TouchableOpacity
          style={styles.navItem}
          onPress={() => setActiveTab('catalog')}
        >
          <Text style={[styles.navIcon, activeTab === 'catalog' && styles.navActive]}>
            🧭
          </Text>
          <Text style={[styles.navLabel, activeTab === 'catalog' && styles.navActive]}>
            Каталог
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.navItem}
          onPress={() => setActiveTab('library')}
        >
          <Text style={[styles.navIcon, activeTab === 'library' && styles.navActive]}>
            ♥
          </Text>
          <Text style={[styles.navLabel, activeTab === 'library' && styles.navActive]}>
            Моё аниме
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.navItem}
          onPress={() => setActiveTab('settings')}
        >
          <Text style={[styles.navIcon, activeTab === 'settings' && styles.navActive]}>
            ⚙
          </Text>
          <Text style={[styles.navLabel, activeTab === 'settings' && styles.navActive]}>
            Источники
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
        onClose={() => setPlayerVisible(false)}
        onChangeEpisode={handleChangeEpisodeInsidePlayer}
        onSaveProgress={handleSaveProgress}
        onSaveCustomSource={handleSaveCustomSource}
      />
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
    paddingHorizontal: 14,
    paddingVertical: 11,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  logoDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.accent,
  },
  brandTitle: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  brandSub: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  serverIndicator: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
  },
  serverIndicatorOk: {
    backgroundColor: COLORS.successSoft,
    borderColor: COLORS.success,
  },
  serverIndicatorText: {
    color: COLORS.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  mainBody: {
    flex: 1,
  },
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 8,
    paddingBottom: Platform.OS === 'android' ? 46 : 10,
  },
  navItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  navIcon: {
    fontSize: 17,
    color: COLORS.textMuted,
  },
  navLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textMuted,
  },
  navActive: {
    color: COLORS.accent,
  },
});
