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
  loadWatchHistory,
  saveCoverQualityMode,
  saveCustomCover,
  saveCustomEpisodeLink,
  saveCustomEpisodeLinksBatch,
  saveFavorites,
  saveServerConfig,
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

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('catalog');

  const [serverConfig, setServerConfig] = useState<ServerConfig>(DEFAULT_SERVER_CONFIG);
  const [serverHealth, setServerHealth] = useState<ServerHealthResult | null>(null);
  const [checkingServer, setCheckingServer] = useState<boolean>(false);

  const [coverQualityMode, setCoverQualityMode] =
    useState<CoverQualityMode>('anilist_uhd');
  const [customCovers, setCustomCovers] = useState<Record<string, string>>({});

  const [favorites, setFavorites] = useState<AnimeItem[]>([]);
  const [watchHistory, setWatchHistory] = useState<Record<string, WatchProgress>>({});
  const [customLinks, setCustomLinks] = useState<Record<string, EpisodeSource>>({});

  // Detail modal state
  const [selectedAnime, setSelectedAnime] = useState<AnimeItem | null>(null);
  const [detailVisible, setDetailVisible] = useState<boolean>(false);

  // Player modal state
  const [playerVisible, setPlayerVisible] = useState<boolean>(false);
  const [playingAnime, setPlayingAnime] = useState<AnimeItem | null>(null);
  const [playingEpisode, setPlayingEpisode] = useState<number>(1);
  const [playingTotalEpisodes, setPlayingTotalEpisodes] = useState<number>(1);
  const [playingSource, setPlayingSource] = useState<EpisodeSource | null>(null);

  const refreshServerHealth = useCallback(async (cfg: ServerConfig) => {
    setCheckingServer(true);
    const res = await checkServerHealth(cfg);
    setServerHealth(res);
    setCheckingServer(false);
  }, []);

  useEffect(() => {
    async function bootstrap() {
      const [cfg, favs, hist, links, coverMode, savedCovers] = await Promise.all([
        loadServerConfig(),
        loadFavorites(),
        loadWatchHistory(),
        loadCustomEpisodeLinks(),
        loadCoverQualityMode(),
        loadCustomCovers(),
      ]);
      setServerConfig(cfg);
      setFavorites(favs);
      setWatchHistory(hist);
      setCustomLinks(links);
      setCoverQualityMode(coverMode);
      setCustomCovers(savedCovers);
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

  const handleSaveAndTestServer = useCallback(
    async (nextConfig: ServerConfig) => {
      const clean: ServerConfig = {
        mode: nextConfig.mode,
        serverUrl: nextConfig.serverUrl.trim().replace(/\/+$/, ''),
        apiToken: nextConfig.apiToken.trim(),
        openSubtitlesApiKey: (nextConfig.openSubtitlesApiKey || '').trim(),
      };
      setServerConfig(clean);
      await saveServerConfig(clean);
      await refreshServerHealth(clean);
    },
    [refreshServerHealth]
  );

  const handleResumeFromHistory = useCallback(
    async (progress: WatchProgress) => {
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

      const total = Math.max(
        1,
        anime.episodesAired || anime.episodesTotal || progress.episode
      );
      await handleOpenEpisode(anime, progress.episode, total);
    },
    [favorites, handleOpenEpisode]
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
            coverQualityMode={coverQualityMode}
            customCovers={customCovers}
            onChangeCoverQualityMode={handleChangeCoverQualityMode}
            onSelectAnime={(anime) => {
              setSelectedAnime(anime);
              setDetailVisible(true);
            }}
          />
        )}

        {activeTab === 'library' && (
          <LibraryScreen
            favorites={favorites}
            watchHistory={watchHistory}
            coverQualityMode={coverQualityMode}
            customCovers={customCovers}
            onSelectAnime={(anime) => {
              setSelectedAnime(anime);
              setDetailVisible(true);
            }}
            onResumeHistory={handleResumeFromHistory}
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
        serverConfig={serverConfig}
        savedProgress={selectedAnime ? watchHistory[selectedAnime.malId] : undefined}
        customLinks={customLinks}
        coverQualityMode={coverQualityMode}
        customCovers={customCovers}
        onClose={() => setDetailVisible(false)}
        onToggleFavorite={handleToggleFavorite}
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
