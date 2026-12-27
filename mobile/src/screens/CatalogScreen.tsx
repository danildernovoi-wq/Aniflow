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
import {
  AdvancedSearchFilters,
  fetchAniListCoversByMalIds,
  fetchAnimeCatalog,
  getActiveCatalogSourceLabel,
  resolveAnimePoster,
} from '../api/catalog';
import {
  AdvancedSearchModal,
  countActiveAdvancedFilters,
} from '../components/AdvancedSearchModal';
import { fetchRuVoiceOptions } from '../utils/ruVoiceResolver';
import {
  addSearchHistoryEntry,
  clearSearchHistory,
  loadCatalogCache,
  loadSearchHistory,
  removeSearchHistoryEntry,
  saveCatalogCache,
} from '../storage/appStorage';
import { COLORS, formatTime, getRatingColor } from '../theme/colors';
import { dedupeWatchHistoryByFranchise } from '../utils/franchiseSeasons';
import { AnimeItem, CatalogFilter, CoverQualityMode, WatchProgress } from '../types/anime';

interface CatalogScreenProps {
  serverAnimeIds: Set<string>;
  customLinkedAnimeIds: Set<string>;
  favoriteIds: Set<string>;
  watchedIds?: Set<string>;
  watchHistory: Record<string, WatchProgress>;
  coverQualityMode: CoverQualityMode;
  customCovers: Record<string, string>;
  serverUrl?: string;
  onChangeCoverQualityMode: (mode: CoverQualityMode) => void;
  onSelectAnime: (anime: AnimeItem) => void;
  onToggleFavorite: (anime: AnimeItem) => void;
  onToggleWatched?: (anime: AnimeItem) => void;
  onResumeHistory: (progress: WatchProgress) => void;
}

const FILTERS: { key: CatalogFilter; label: string }[] = [
  { key: 'popular', label: 'Популярное' },
  { key: 'ongoing', label: 'Онгоинги' },
  { key: 'top', label: 'Топ рейтинга' },
  { key: 'movie', label: 'Фильмы' },
];

export const CatalogScreen: React.FC<CatalogScreenProps> = ({
  serverAnimeIds,
  customLinkedAnimeIds,
  favoriteIds,
  watchedIds,
  watchHistory,
  coverQualityMode,
  customCovers,
  serverUrl,
  onChangeCoverQualityMode,
  onSelectAnime,
  onToggleFavorite,
  onToggleWatched,
  onResumeHistory,
}) => {
  const { width } = useWindowDimensions();
  const numColumns = width >= 900 ? 4 : width >= 620 ? 3 : 2;

  const continueWatchingList = useMemo(() => {
    const active = Object.values(watchHistory || {}).filter(
      (entry) => !watchedIds?.has(entry.malId)
    );
    return dedupeWatchHistoryByFranchise(active).slice(0, 12);
  }, [watchHistory, watchedIds]);

  const [filter, setFilter] = useState<CatalogFilter>('popular');
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);
  const [randomLoading, setRandomLoading] = useState<boolean>(false);
  const [advancedFilters, setAdvancedFilters] = useState<AdvancedSearchFilters>({});
  const activeAdvancedCount = useMemo(
    () => countActiveAdvancedFilters(advancedFilters),
    [advancedFilters]
  );
  const [dubCheckStatus, setDubCheckStatus] = useState<string>('');
  const [catalogSourceLabel, setCatalogSourceLabel] = useState<string>('');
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
      const activeAdv = activeAdvancedCount > 0 ? advancedFilters : null;
      const canUseCache = replace && targetPage === 1 && !debouncedSearch && !activeAdv;
      let showedCache = false;

      try {
        if (replace) {
          setErrorMsg(null);
          if (canUseCache) {
            const cached = await loadCatalogCache(filter);
            if (cached && cached.items.length > 0) {
              setItems(cached.items);
              setCatalogSourceLabel(
                cached.sourceLabel ? `${cached.sourceLabel} · кэш` : 'кэш'
              );
              setHasMore(true);
              setLoading(false);
              showedCache = true;
            } else {
              setLoading(true);
            }
          } else {
            setLoading(true);
          }
        } else {
          setLoadingMore(true);
        }

        let data = await fetchAnimeCatalog({
          page: targetPage,
          limit: activeAdv?.hasRuDub || activeAdv?.hasEnDub ? 24 : 20,
          search: debouncedSearch,
          filter,
          advanced: activeAdv,
        });

        // Optional client-side dub availability verification when checkboxes are enabled
        if (activeAdv?.hasRuDub || activeAdv?.hasEnDub) {
          setDubCheckStatus('Проверяем дубляж…');
          const checked = await Promise.all(
            data.map(async (item) => {
              let ruOk = true;
              let enOk = true;
              if (activeAdv.hasRuDub) {
                try {
                  const opts = await fetchRuVoiceOptions({
                    malId: item.malId,
                    episode: 1,
                    titleRu: item.titleRu,
                    titleEn: item.titleEn,
                    titleRomaji: item.titleRomaji,
                    year: item.year,
                    serverUrl,
                  });
                  ruOk = opts.some((o) => o.isDub);
                } catch {
                  ruOk = false;
                }
              }
              if (ruOk && activeAdv.hasEnDub) {
                try {
                  const q = encodeURIComponent(item.titleEn || item.titleRomaji || item.titleRu);
                  const base = serverUrl?.replace(/\/+$/, '') || (typeof window !== 'undefined' ? `http://${window.location.hostname || 'localhost'}:4000` : '');
                  if (base) {
                    const r = await fetch(`${base}/api/anikoto/resolve?malId=${encodeURIComponent(item.malId)}&episode=1&titleEn=${q}`);
                    if (r.ok) {
                      const j = await r.json();
                      enOk = Boolean(j?.tracks?.EN?.length);
                    } else {
                      enOk = false;
                    }
                  }
                } catch {
                  enOk = false;
                }
              }
              return ruOk && enOk ? item : null;
            })
          );
          data = checked.filter((x): x is AnimeItem => Boolean(x));
          setDubCheckStatus('');
        } else {
          setDubCheckStatus('');
        }

        const srcLabel = getActiveCatalogSourceLabel();
        setHasMore(data.length >= (activeAdv?.hasRuDub || activeAdv?.hasEnDub ? 1 : 16));
        setCatalogSourceLabel(srcLabel);
        setPage(targetPage);
        setItems((prev) => {
          if (replace) return data;
          const seen = new Set(prev.map((a) => a.malId));
          const uniqueNext = data.filter((a) => !seen.has(a.malId));
          return [...prev, ...uniqueNext];
        });

        if (canUseCache && data.length > 0) {
          saveCatalogCache(filter, data, srcLabel).catch(() => {});
        }

        // Non-blocking background AniList lookup for UHD covers (when selected) AND missing EN/Romaji titles (YummyAnime RF fallback)
        const needAniCovers =
          coverQualityMode === 'anilist_uhd' && data.some((a) => !a.posterAnilistUhd);
        const needAniTitles = data.some((a) => !a.titleEn);
        if (data.length > 0 && (needAniCovers || needAniTitles)) {
          const ids = data.map((a) => a.malId);
          fetchAniListCoversByMalIds(ids)
            .then((aniCovers) => {
              if (!aniCovers || Object.keys(aniCovers).length === 0) return;
              setItems((prev) => {
                let changed = false;
                const next = prev.map((anime) => {
                  const ani = aniCovers[anime.malId];
                  if (!ani) return anime;
                  const patchTitle = !anime.titleEn && Boolean(ani.titleEn || ani.titleRomaji);
                  const patchCover =
                    coverQualityMode === 'anilist_uhd' &&
                    Boolean(ani.extraLarge) &&
                    anime.posterAnilistUhd !== ani.extraLarge;
                  if (!patchTitle && !patchCover) {
                    return anime;
                  }
                  changed = true;
                  return {
                    ...anime,
                    ...(patchTitle
                      ? {
                          titleEn: anime.titleEn || ani.titleEn || ani.titleRomaji || '',
                          titleRomaji: anime.titleRomaji || ani.titleRomaji || '',
                          titleJp: anime.titleJp || ani.titleJp || '',
                        }
                      : {}),
                    ...(patchCover
                      ? {
                          posterAnilistUhd: ani.extraLarge,
                          posterUrl: ani.extraLarge || anime.posterShikimoriHd || anime.posterUrl,
                          bannerUrl: ani.bannerImage || anime.bannerUrl || anime.screenshots?.[0],
                        }
                      : {}),
                  };
                });
                if (changed && canUseCache) {
                  saveCatalogCache(filter, next, srcLabel).catch(() => {});
                }
                return changed ? next : prev;
              });
            })
            .catch(() => {});
        }
      } catch (err: any) {
        if (!showedCache) {
          setErrorMsg(err?.message || 'Не удалось загрузить каталог аниме.');
        }
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [debouncedSearch, filter, advancedFilters, activeAdvancedCount, serverUrl, coverQualityMode]
  );

  useEffect(() => {
    loadPage(1, true);
  }, [loadPage]);

  const handlePickRandomAnime = useCallback(
    async (draftFilters: AdvancedSearchFilters) => {
      setRandomLoading(true);
      try {
        const randPage = Math.floor(Math.random() * 3) + 1;
        let result = await fetchAnimeCatalog({
          filter,
          page: randPage,
          limit: 20,
          advanced: draftFilters,
        });
        if (!result.length && randPage > 1) {
          result = await fetchAnimeCatalog({
            filter,
            page: 1,
            limit: 20,
            advanced: draftFilters,
          });
        }
        if (result.length > 0) {
          const picked = result[Math.floor(Math.random() * result.length)];
          setAdvancedFilters(draftFilters);
          setAdvancedOpen(false);
          onSelectAnime(picked);
        } else {
          setErrorMsg('По этим фильтрам не нашлось случайного аниме.');
        }
      } catch {
        setErrorMsg('Не удалось подобрать случайное аниме.');
      } finally {
        setRandomLoading(false);
      }
    },
    [filter, onSelectAnime]
  );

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
          placeholder="Поиск аниме"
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
        <TouchableOpacity
          style={[
            styles.advFilterBtn,
            activeAdvancedCount > 0 && styles.advFilterBtnActive,
          ]}
          onPress={() => setAdvancedOpen(true)}
        >
          <Text
            style={[
              styles.advFilterBtnText,
              activeAdvancedCount > 0 && styles.advFilterBtnTextActive,
            ]}
          >
            {activeAdvancedCount > 0 ? `Фильтры (${activeAdvancedCount})` : 'Фильтры'}
          </Text>
        </TouchableOpacity>
      </View>

      {searchFocused && searchInput.trim().length < 2 && searchHistory.length > 0 && (
        <View style={styles.historyBox}>
          <View style={styles.historyHeader}>
            <Text style={styles.historyTitle}>Недавние запросы</Text>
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

      {/* Underline Filter Tabs */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filterScroll}
        contentContainerStyle={styles.filterRow}
      >
        {FILTERS.map((f) => {
          const active = filter === f.key;
          return (
            <TouchableOpacity
              key={f.key}
              style={[styles.filterTab, active && styles.filterTabActive]}
              onPress={() => setFilter(f.key)}
            >
              <Text style={[styles.filterTabText, active && styles.filterTabTextActive]}>
                {f.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {catalogSourceLabel ? (
        <View style={{ paddingHorizontal: 18, marginTop: -6, marginBottom: 8 }}>
          <Text style={{ color: COLORS.textMuted, fontSize: 11, fontWeight: '600' }}>
            Каталог: {catalogSourceLabel}
          </Text>
        </View>
      ) : null}

      {/* Content */}
      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={COLORS.accent} />
          <Text style={styles.loadingText}>
            {dubCheckStatus || 'Загрузка каталога…'}
          </Text>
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
                    const seasonPrefix =
                      entry.seasonNumber && entry.seasonNumber > 0
                        ? `${entry.seasonNumber} сезон • `
                        : '';
                    const badgeLabel =
                      entry.durationSec > 0
                        ? `${Math.max(1, Math.round(entry.durationSec / 60))} мин`
                        : entry.seasonNumber && entry.seasonNumber > 1
                        ? `С${entry.seasonNumber} · Эп. ${entry.episode}`
                        : `Эп. ${entry.episode}`;
                    const subLabel =
                      entry.positionSec > 0
                        ? `${seasonPrefix}${entry.episode} серия • ${formatTime(entry.positionSec)}`
                        : `${seasonPrefix}${entry.episode} серия`;
                    const displayTitle = entry.franchiseTitle || entry.animeTitle;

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
                          {displayTitle}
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
                      <Text style={[styles.scoreText, { color: getRatingColor(item.score) }]}>
                        ★ {item.score.toFixed(1)}
                      </Text>
                    </View>
                  )}
                  <TouchableOpacity
                    style={[
                      styles.favHeartBtn,
                      favoriteIds.has(item.malId) && styles.favHeartBtnActive,
                    ]}
                    hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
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
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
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

      <AdvancedSearchModal
        visible={advancedOpen}
        initialFilters={advancedFilters}
        randomLoading={randomLoading}
        onClose={() => setAdvancedOpen(false)}
        onApply={(next) => {
          setAdvancedFilters(next);
          setAdvancedOpen(false);
        }}
        onRandom={handlePickRandomAnime}
        onReset={() => {
          setAdvancedFilters({});
          setAdvancedOpen(false);
        }}
      />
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
    paddingHorizontal: 18,
    paddingTop: 14,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 14,
    minHeight: 42,
    color: COLORS.textPrimary,
    fontSize: 14,
  },
  clearBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    width: 42,
    height: 42,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearBtnText: {
    color: COLORS.textSecondary,
    fontSize: 14,
    fontWeight: '600',
  },
  advFilterBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 14,
    minHeight: 42,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  advFilterBtnActive: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  advFilterBtnText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  advFilterBtnTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  filterScroll: {
    flexGrow: 0,
    flexShrink: 0,
    minHeight: 46,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    marginTop: 6,
    marginBottom: 14,
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    gap: 22,
  },
  filterTab: {
    paddingVertical: 12,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  filterTabActive: {
    borderBottomColor: COLORS.accent,
  },
  filterTabText: {
    color: COLORS.textSecondary,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
  },
  filterTabTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  listContent: {
    paddingHorizontal: 18,
    paddingBottom: 28,
  },
  columnWrapper: {
    gap: 14,
    marginBottom: 18,
  },
  card: {
    flex: 1,
  },
  posterContainer: {
    width: '100%',
    aspectRatio: 0.71,
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    overflow: 'hidden',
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
    backgroundColor: 'rgba(11, 11, 16, 0.84)',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
  },
  scoreText: {
    color: '#F4F4F8',
    fontSize: 11,
    fontWeight: '700',
  },
  customCoverDot: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    backgroundColor: 'rgba(11, 11, 16, 0.84)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  favHeartBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 30,
    height: 30,
    borderRadius: 6,
    backgroundColor: 'rgba(11, 11, 16, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  favHeartBtnActive: {
    backgroundColor: 'rgba(225, 29, 72, 0.9)',
  },
  favHeartText: {
    color: '#F4F4F8',
    fontSize: 15,
    lineHeight: 17,
    fontWeight: '600',
  },
  favHeartTextActive: {
    color: '#FFFFFF',
  },
  watchedCornerBtn: {
    position: 'absolute',
    top: 44,
    right: 8,
    width: 30,
    height: 30,
    borderRadius: 6,
    backgroundColor: 'rgba(11, 11, 16, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  watchedCornerBtnActive: {
    backgroundColor: 'rgba(22, 163, 74, 0.9)',
  },
  watchedCornerText: {
    color: '#F4F4F8',
    fontSize: 13,
    fontWeight: '700',
  },
  customCoverDotText: {
    color: '#E4E4ED',
    fontSize: 9,
    fontWeight: '700',
  },
  serverBadge: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(22, 163, 74, 0.9)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
  },
  playlistBadge: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(139, 92, 246, 0.9)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
  },
  serverBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  cardBody: {
    paddingTop: 8,
  },
  cardTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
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
    marginTop: 3,
    fontWeight: '500',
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
    height: 2.5,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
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
