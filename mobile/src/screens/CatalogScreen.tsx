import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { fetchAnimeCatalog, resolveAnimePoster } from '../api/catalog';
import {
  addSearchHistoryEntry,
  clearSearchHistory,
  loadSearchHistory,
  removeSearchHistoryEntry,
} from '../storage/appStorage';
import { COLORS, formatTime } from '../theme/colors';
import { AnimeItem, CatalogFilter, CoverQualityMode, WatchProgress } from '../types/anime';

interface CatalogScreenProps {
  serverAnimeIds: Set<string>;
  customLinkedAnimeIds: Set<string>;
  favoriteIds: Set<string>;
  watchedIds?: Set<string>;
  watchHistory: Record<string, WatchProgress>;
  coverQualityMode: CoverQualityMode;
  customCovers: Record<string, string>;
  onChangeCoverQualityMode: (mode: CoverQualityMode) => void;
  onSelectAnime: (anime: AnimeItem) => void;
  onToggleFavorite: (anime: AnimeItem) => void;
  onToggleWatched?: (anime: AnimeItem) => void;
  onResumeHistory: (progress: WatchProgress) => void;
}

const FILTERS: { key: CatalogFilter; label: string }[] = [
  { key: 'popular', label: '🔥 Популярное' },
  { key: 'ongoing', label: '📺 Онгоинги' },
  { key: 'top', label: '⭐ Топ рейтинга' },
  { key: 'movie', label: '🎬 Фильмы' },
];

const COVER_MODES: { key: CoverQualityMode; label: string }[] = [
  { key: 'anilist_uhd', label: 'Ultra HD (AniList)' },
  { key: 'shikimori_hd', label: 'Full HD (Оригинал)' },
  { key: 'compact', label: 'Экономия' },
];

export const CatalogScreen: React.FC<CatalogScreenProps> = ({
  serverAnimeIds,
  customLinkedAnimeIds,
  favoriteIds,
  watchedIds,
  watchHistory,
  coverQualityMode,
  customCovers,
  onChangeCoverQualityMode,
  onSelectAnime,
  onToggleFavorite,
  onToggleWatched,
  onResumeHistory,
}) => {
  const { width } = useWindowDimensions();
  const numColumns = width >= 900 ? 4 : width >= 620 ? 3 : 2;

  const continueWatchingList = useMemo(() => {
    return Object.values(watchHistory || {})
      .filter((entry) => !watchedIds?.has(entry.malId))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 12);
  }, [watchHistory, watchedIds]);

  const [filter, setFilter] = useState<CatalogFilter>('popular');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [suggestions, setSuggestions] = useState<AnimeItem[]>([]);
  const [showSuggestions, setShowSuggestions] = useState<boolean>(false);
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  const [searchFocused, setSearchFocused] = useState<boolean>(false);
  const [items, setItems] = useState<AnimeItem[]>([]);

  useEffect(() => {
    loadSearchHistory().then(setSearchHistory).catch(() => {});
  }, []);
  const [page, setPage] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [hasMore, setHasMore] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const q = searchInput.trim();
    if (q.length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
    } else {
      const lower = q.toLowerCase();
      const localMatches = items.filter((a) =>
        [a.titleRu, a.titleEn, a.titleRomaji, a.titleJp].some(
          (t) => t && t.toLowerCase().includes(lower)
        )
      );
      if (localMatches.length > 0) {
        setSuggestions(localMatches.slice(0, 6));
        setShowSuggestions(true);
      }
    }

    const suggestTimer = setTimeout(async () => {
      if (q.length < 2) return;
      try {
        const res = await fetchAnimeCatalog({
          page: 1,
          limit: 6,
          search: q,
          filter: 'popular',
        });
        setSuggestions(res.slice(0, 6));
        setShowSuggestions(res.length > 0);
      } catch {
        // Ignore suggestion fetch errors
      }
    }, 200);

    const timer = setTimeout(() => {
      setDebouncedSearch(q);
    }, 350);

    return () => {
      clearTimeout(suggestTimer);
      clearTimeout(timer);
    };
  }, [searchInput]);

  const loadPage = useCallback(
    async (targetPage: number, replace: boolean) => {
      try {
        if (replace) {
          setLoading(true);
          setErrorMsg(null);
        } else {
          setLoadingMore(true);
        }

        const data = await fetchAnimeCatalog({
          page: targetPage,
          limit: 20,
          search: debouncedSearch,
          filter,
        });

        setHasMore(data.length >= 16);
        setPage(targetPage);
        setItems((prev) => {
          if (replace) return data;
          const seen = new Set(prev.map((a) => a.malId));
          const uniqueNext = data.filter((a) => !seen.has(a.malId));
          return [...prev, ...uniqueNext];
        });
      } catch (err: any) {
        setErrorMsg(err?.message || 'Не удалось загрузить каталог аниме.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [debouncedSearch, filter]
  );

  useEffect(() => {
    loadPage(1, true);
  }, [loadPage]);

  return (
    <View style={styles.container}>
      {/* Search Bar */}
      <View style={styles.searchRow}>
        <TextInput
          value={searchInput}
          onChangeText={(txt) => {
            setSearchInput(txt);
            if (txt.trim().length >= 2) setShowSuggestions(true);
          }}
          onFocus={() => {
            setSearchFocused(true);
            if (suggestions.length > 0 && searchInput.trim().length >= 2) {
              setShowSuggestions(true);
            }
          }}
          onBlur={() => {
            setTimeout(() => setSearchFocused(false), 180);
          }}
          onSubmitEditing={() => {
            const q = searchInput.trim();
            if (q.length >= 2) {
              addSearchHistoryEntry(q).then(setSearchHistory).catch(() => {});
            }
          }}
          placeholder="Поиск (RU / EN / Romaji, от 2 букв)..."
          placeholderTextColor={COLORS.textMuted}
          style={styles.searchInput}
          returnKeyType="search"
        />
        {searchInput.length > 0 && (
          <TouchableOpacity
            style={styles.clearBtn}
            onPress={() => {
              setSearchInput('');
              setSuggestions([]);
              setShowSuggestions(false);
            }}
          >
            <Text style={styles.clearBtnText}>✕</Text>
          </TouchableOpacity>
        )}
      </View>

      {searchFocused && searchInput.trim().length < 2 && searchHistory.length > 0 && (
        <View style={styles.historyBox}>
          <View style={styles.historyHeader}>
            <Text style={styles.historyTitle}>🕘 История поиска</Text>
            <TouchableOpacity
              onPress={() => {
                clearSearchHistory().then(setSearchHistory).catch(() => {});
              }}
            >
              <Text style={styles.historyClear}>Очистить</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.historyChips}>
            {searchHistory.map((q) => (
              <View key={q} style={styles.historyChip}>
                <TouchableOpacity
                  onPress={() => {
                    setSearchInput(q);
                    setDebouncedSearch(q);
                    setSearchFocused(false);
                    setShowSuggestions(true);
                  }}
                >
                  <Text style={styles.historyChipText}>{q}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.historyDelBtn}
                  onPress={() => {
                    removeSearchHistoryEntry(q).then(setSearchHistory).catch(() => {});
                  }}
                >
                  <Text style={styles.historyDelText}>✕</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        </View>
      )}

      {showSuggestions && suggestions.length > 0 && (
        <View style={styles.suggestionsBox}>
          {suggestions.map((sug) => {
            const subTitle = [sug.titleEn, sug.titleRomaji]
              .filter((v, idx, arr) => v && v !== sug.titleRu && arr.indexOf(v) === idx)
              .join(' • ');
            return (
              <TouchableOpacity
                key={sug.malId}
                style={styles.suggestionRow}
                onPress={() => {
                  const q = searchInput.trim();
                  if (q.length >= 2) {
                    addSearchHistoryEntry(q).then(setSearchHistory).catch(() => {});
                  }
                  setShowSuggestions(false);
                  setSearchFocused(false);
                  onSelectAnime(sug);
                }}
              >
                <Image
                  source={{ uri: resolveAnimePoster(sug, coverQualityMode, customCovers) }}
                  style={styles.suggestionThumb}
                />
                <View style={styles.suggestionMeta}>
                  <Text numberOfLines={1} style={styles.suggestionTitle}>
                    {sug.titleRu}
                  </Text>
                  {subTitle ? (
                    <Text numberOfLines={1} style={styles.suggestionSub}>
                      {subTitle}
                    </Text>
                  ) : null}
                </View>
                {sug.score > 0 ? (
                  <Text style={styles.suggestionScore}>★ {sug.score.toFixed(1)}</Text>
                ) : null}
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {/* Filter Chips */}
      <View style={styles.filterRow}>
        {FILTERS.map((f) => {
          const active = filter === f.key;
          return (
            <TouchableOpacity
              key={f.key}
              style={[styles.filterChip, active && styles.filterChipActive]}
              onPress={() => setFilter(f.key)}
            >
              <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                {f.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Cover Art Quality / Source Switcher */}
      <View style={styles.coverModeBar}>
        <Text style={styles.coverModeLabel}>🖼 Обложки:</Text>
        <View style={styles.coverModeGroup}>
          {COVER_MODES.map((m) => {
            const active = coverQualityMode === m.key;
            return (
              <TouchableOpacity
                key={m.key}
                style={[styles.coverModeBtn, active && styles.coverModeBtnActive]}
                onPress={() => onChangeCoverQualityMode(m.key)}
              >
                <Text
                  style={[
                    styles.coverModeBtnText,
                    active && styles.coverModeBtnTextActive,
                  ]}
                >
                  {m.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Content */}
      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={COLORS.accent} />
          <Text style={styles.loadingText}>Загрузка каталога и HD-обложек...</Text>
        </View>
      ) : errorMsg ? (
        <View style={styles.centerBox}>
          <Text style={styles.errorTitle}>{errorMsg}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={() => loadPage(1, true)}>
            <Text style={styles.retryBtnText}>Повторить</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          key={`grid-${numColumns}`}
          data={items}
          numColumns={numColumns}
          keyExtractor={(item) => item.malId}
          contentContainerStyle={styles.listContent}
          columnWrapperStyle={styles.columnWrapper}
          ListHeaderComponent={
            !debouncedSearch && continueWatchingList.length > 0 ? (
              <View style={styles.continueSection}>
                <Text style={styles.continueHeading}>Продолжить просмотр</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.continueRow}
                >
                  {continueWatchingList.map((entry) => {
                    const thumbUri = customCovers[entry.malId] || entry.posterUrl;
                    const ratio =
                      entry.durationSec > 0
                        ? Math.min(1, Math.max(0.03, entry.positionSec / entry.durationSec))
                        : 0.12;
                    const badgeLabel =
                      entry.durationSec > 0
                        ? `${Math.max(1, Math.round(entry.durationSec / 60))} мин`
                        : `Эп. ${entry.episode}`;
                    const subLabel =
                      entry.positionSec > 0
                        ? `${entry.episode} серия • ${formatTime(entry.positionSec)}`
                        : `${entry.episode} серия`;

                    return (
                      <TouchableOpacity
                        key={entry.malId}
                        style={styles.continueCard}
                        activeOpacity={0.85}
                        onPress={() => onResumeHistory(entry)}
                      >
                        <View style={styles.continueThumbWrap}>
                          <Image
                            source={{ uri: thumbUri }}
                            style={styles.continueThumb}
                            resizeMode="cover"
                          />
                          <View style={styles.continueThumbShade} />
                          <View style={styles.continueMinBadge}>
                            <Text style={styles.continueMinText}>{badgeLabel}</Text>
                          </View>
                          <View style={styles.continueProgressBg}>
                            <View
                              style={[
                                styles.continueProgressFill,
                                { width: `${Math.round(ratio * 100)}%` },
                              ]}
                            />
                          </View>
                        </View>
                        <Text numberOfLines={1} style={styles.continueTitle}>
                          {entry.animeTitle}
                        </Text>
                        <Text numberOfLines={1} style={styles.continueSub}>
                          {subLabel}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            ) : undefined
          }
          renderItem={({ item }) => {
            const onServer = serverAnimeIds.has(item.malId);
            const hasCustomPlaylist = customLinkedAnimeIds.has(item.malId);
            const hasCustomCover = Boolean(customCovers[item.malId]);
            const resolvedPoster = resolveAnimePoster(item, coverQualityMode, customCovers);

            const epText =
              item.episodesTotal > 0
                ? `${item.episodesTotal} эп.`
                : item.episodesAired > 0
                ? `${item.episodesAired}+ эп.`
                : 'Онгоинг';

            return (
              <TouchableOpacity
                style={styles.card}
                activeOpacity={0.85}
                onPress={() => onSelectAnime(item)}
              >
                <View style={styles.posterContainer}>
                  <Image
                    source={{ uri: resolvedPoster }}
                    style={styles.poster}
                    resizeMode="cover"
                  />
                  {item.score > 0 && (
                    <View style={styles.scoreBadge}>
                      <Text style={styles.scoreText}>★ {item.score.toFixed(1)}</Text>
                    </View>
                  )}
                  <TouchableOpacity
                    style={[
                      styles.favHeartBtn,
                      favoriteIds.has(item.malId) && styles.favHeartBtnActive,
                    ]}
                    activeOpacity={0.8}
                    onPress={(e) => {
                      e.stopPropagation?.();
                      onToggleFavorite(item);
                    }}
                  >
                    <Text
                      style={[
                        styles.favHeartText,
                        favoriteIds.has(item.malId) && styles.favHeartTextActive,
                      ]}
                    >
                      {favoriteIds.has(item.malId) ? '♥' : '♡'}
                    </Text>
                  </TouchableOpacity>
                  {onToggleWatched && (
                    <TouchableOpacity
                      style={[
                        styles.watchedCornerBtn,
                        watchedIds?.has(item.malId) && styles.watchedCornerBtnActive,
                      ]}
                      activeOpacity={0.8}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        onToggleWatched(item);
                      }}
                    >
                      <Text style={styles.watchedCornerText}>
                        {watchedIds?.has(item.malId) ? '✓' : '○'}
                      </Text>
                    </TouchableOpacity>
                  )}
                  {hasCustomCover && (
                    <View style={styles.customCoverDot}>
                      <Text style={styles.customCoverDotText}>HD</Text>
                    </View>
                  )}
                  {onServer ? (
                    <View style={styles.serverBadge}>
                      <Text style={styles.serverBadgeText}>На сервере</Text>
                    </View>
                  ) : hasCustomPlaylist ? (
                    <View style={styles.playlistBadge}>
                      <Text style={styles.serverBadgeText}>Добавлено</Text>
                    </View>
                  ) : null}
                </View>

                <View style={styles.cardBody}>
                  <Text numberOfLines={2} style={styles.cardTitle}>
                    {item.titleRu}
                  </Text>
                  {item.titleEn ? (
                    <Text numberOfLines={1} style={styles.cardSubtitle}>
                      {item.titleEn}
                    </Text>
                  ) : null}
                  <Text style={styles.cardMeta}>
                    {item.year ? `${item.year} • ` : ''}
                    {epText}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          }}
          ListEmptyComponent={
            <View style={styles.centerBox}>
              <Text style={styles.loadingText}>По запросу ничего не найдено</Text>
            </View>
          }
          ListFooterComponent={
            items.length > 0 && hasMore ? (
              <TouchableOpacity
                style={styles.loadMoreBtn}
                disabled={loadingMore}
                onPress={() => loadPage(page + 1, false)}
              >
                {loadingMore ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.loadMoreText}>Загрузить ещё</Text>
                )}
              </TouchableOpacity>
            ) : undefined
          }
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: COLORS.textPrimary,
    fontSize: 14,
  },
  clearBtn: {
    backgroundColor: COLORS.surfaceElevated,
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearBtnText: {
    color: COLORS.textSecondary,
    fontSize: 15,
    fontWeight: '700',
  },
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 6,
    gap: 8,
  },
  filterChip: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 18,
  },
  filterChipActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  filterChipText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  filterChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  coverModeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    paddingHorizontal: 14,
    paddingBottom: 10,
    gap: 8,
  },
  coverModeLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  coverModeGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  coverModeBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
  },
  coverModeBtnActive: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  coverModeBtnText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  coverModeBtnTextActive: {
    color: '#E0E7FF',
    fontWeight: '700',
  },
  listContent: {
    paddingHorizontal: 14,
    paddingBottom: 24,
  },
  columnWrapper: {
    gap: 12,
    marginBottom: 12,
  },
  card: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  posterContainer: {
    width: '100%',
    aspectRatio: 0.71,
    backgroundColor: '#1E2438',
    position: 'relative',
  },
  poster: {
    width: '100%',
    height: '100%',
  },
  scoreBadge: {
    position: 'absolute',
    top: 8,
    left: 8,
    backgroundColor: 'rgba(11, 13, 20, 0.85)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  scoreText: {
    color: '#FBBF24',
    fontSize: 12,
    fontWeight: '700',
  },
  customCoverDot: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    backgroundColor: 'rgba(124, 92, 255, 0.9)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  favHeartBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(11, 13, 20, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  favHeartBtnActive: {
    backgroundColor: 'rgba(225, 29, 72, 0.88)',
    borderColor: '#FB7185',
  },
  favHeartText: {
    color: '#FFFFFF',
    fontSize: 16,
    lineHeight: 18,
    fontWeight: '700',
  },
  favHeartTextActive: {
    color: '#FFFFFF',
  },
  watchedCornerBtn: {
    position: 'absolute',
    top: 46,
    right: 8,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(11, 13, 20, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  watchedCornerBtnActive: {
    backgroundColor: 'rgba(22, 163, 74, 0.9)',
    borderColor: '#4ADE80',
  },
  watchedCornerText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  customCoverDotText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  serverBadge: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(22, 163, 74, 0.92)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  playlistBadge: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(37, 99, 235, 0.92)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  serverBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  cardBody: {
    padding: 10,
  },
  cardTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
  },
  cardSubtitle: {
    color: COLORS.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  cardMeta: {
    color: COLORS.textSecondary,
    fontSize: 11,
    marginTop: 5,
    fontWeight: '600',
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  loadingText: {
    color: COLORS.textSecondary,
    fontSize: 14,
    marginTop: 10,
  },
  errorTitle: {
    color: COLORS.danger,
    fontSize: 14,
    textAlign: 'center',
    marginBottom: 12,
  },
  retryBtn: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
  },
  retryBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  loadMoreBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 6,
  },
  loadMoreText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  suggestionsBox: {
    marginHorizontal: 14,
    marginTop: 6,
    marginBottom: 4,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    overflow: 'hidden',
  },
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  suggestionThumb: {
    width: 34,
    height: 46,
    borderRadius: 6,
    backgroundColor: COLORS.surface,
  },
  suggestionMeta: {
    flex: 1,
  },
  suggestionTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  suggestionSub: {
    color: COLORS.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  suggestionScore: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: '700',
  },
  historyBox: {
    marginHorizontal: 14,
    marginTop: 6,
    marginBottom: 4,
    padding: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
  },
  historyHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  historyTitle: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  historyClear: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  historyChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  historyChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    paddingLeft: 10,
    paddingRight: 6,
    paddingVertical: 5,
    gap: 6,
  },
  historyChipText: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  historyDelBtn: {
    paddingHorizontal: 3,
  },
  historyDelText: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  continueSection: {
    marginBottom: 16,
  },
  continueHeading: {
    color: COLORS.textPrimary,
    fontSize: 17,
    fontWeight: '800',
    marginBottom: 10,
  },
  continueRow: {
    gap: 10,
    paddingRight: 4,
  },
  continueCard: {
    width: 210,
  },
  continueThumbWrap: {
    width: 210,
    height: 118,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: '#1E2438',
    position: 'relative',
  },
  continueThumb: {
    width: '100%',
    height: '100%',
  },
  continueThumbShade: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 38,
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  },
  continueMinBadge: {
    position: 'absolute',
    right: 8,
    bottom: 9,
  },
  continueMinText: {
    color: '#F1F5F9',
    fontSize: 11,
    fontWeight: '700',
    textShadowColor: 'rgba(0, 0, 0, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  continueProgressBg: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 3.5,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
  },
  continueProgressFill: {
    height: '100%',
    backgroundColor: COLORS.accent,
  },
  continueTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 7,
  },
  continueSub: {
    color: COLORS.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
});
