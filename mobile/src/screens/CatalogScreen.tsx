import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  fetchRandomAnimePool,
  fetchSeasonalAnime,
  fetchWeeklySchedule,
  formatDayMonthRu,
  ScheduleEntry,
  SeasonKey,
  toLocalDateKey,
} from '../api/discoveryClient';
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

type CatalogTab = 'home' | CatalogFilter | 'seasons' | 'schedule';

const TABS: { key: CatalogTab; label: string }[] = [
  { key: 'home', label: 'Главная' },
  { key: 'popular', label: 'Популярное' },
  { key: 'ongoing', label: 'Онгоинги' },
  { key: 'top', label: 'Топ-100' },
  { key: 'movie', label: 'Фильмы' },
  { key: 'seasons', label: 'Сезоны' },
];

const SEASON_OPTIONS: { key: SeasonKey; label: string }[] = [
  { key: 'winter', label: 'Зима' },
  { key: 'spring', label: 'Весна' },
  { key: 'summer', label: 'Лето' },
  { key: 'fall', label: 'Осень' },
];

const WEEKDAYS_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const CURRENT_YEAR = new Date().getFullYear();
const SEASON_YEARS = Array.from({ length: 12 }, (_, i) => CURRENT_YEAR - i);

function formatCountdownRu(diffMs: number): string {
  const totalMin = Math.max(1, Math.round(diffMs / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h <= 0) return `${m} мин`;
  if (m === 0) return `${h} ч`;
  return `${h} ч ${m} мин`;
}

function getDefaultSeasonKey(): SeasonKey {
  const m = new Date().getMonth() + 1;
  if (m >= 3 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  if (m >= 9 && m <= 11) return 'fall';
  return 'winter';
}

function getKindLabelRu(kind?: string): string {
  if (kind === 'movie') return 'Фильм';
  if (kind === 'ova') return 'OVA';
  if (kind === 'ona') return 'ONA';
  if (kind === 'special') return 'Спешл';
  return 'TV Сериал';
}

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
  const numColumns =
    width >= 1360
      ? 7
      : width >= 1120
      ? 6
      : width >= 900
      ? 5
      : width >= 680
      ? 4
      : width >= 460
      ? 3
      : 2;
  const listHPad = 18;
  const gridGap = 12;
  const gridCardWidth = Math.max(
    110,
    Math.floor((width - listHPad * 2 - gridGap * (numColumns - 1)) / numColumns)
  );

  const continueWatchingList = useMemo(() => {
    const active = Object.values(watchHistory || {}).filter(
      (entry) => !watchedIds?.has(entry.malId)
    );
    return dedupeWatchHistoryByFranchise(active).slice(0, 12);
  }, [watchHistory, watchedIds]);

  const [activeTab, setActiveTab] = useState<CatalogTab>('home');
  const filter: CatalogFilter =
    activeTab === 'popular' || activeTab === 'ongoing' || activeTab === 'top' || activeTab === 'movie'
      ? activeTab
      : 'popular';
  const [selectedSeason, setSelectedSeason] = useState<SeasonKey>(getDefaultSeasonKey);
  const [selectedSeasonYear, setSelectedSeasonYear] = useState<number>(CURRENT_YEAR);
  const [seasonItems, setSeasonItems] = useState<AnimeItem[]>([]);
  const [seasonLoading, setSeasonLoading] = useState<boolean>(false);
  const [selectedDayOffset, setSelectedDayOffset] = useState<number>(0);
  const [scheduleItems, setScheduleItems] = useState<ScheduleEntry[]>([]);
  const [scheduleLoading, setScheduleLoading] = useState<boolean>(false);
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
  const [ongoingShelf, setOngoingShelf] = useState<AnimeItem[]>([]);
  const [popularShelf, setPopularShelf] = useState<AnimeItem[]>([]);
  const [topShelf, setTopShelf] = useState<AnimeItem[]>([]);
  const [movieShelf, setMovieShelf] = useState<AnimeItem[]>([]);
  const [freshShelf, setFreshShelf] = useState<AnimeItem[]>([]);
  const [actionShelf, setActionShelf] = useState<AnimeItem[]>([]);
  const [fantasyShelf, setFantasyShelf] = useState<AnimeItem[]>([]);
  const [homeLoading, setHomeLoading] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let hadCache = false;
      try {
        const [cachedOng, cachedPop, cachedTop, cachedMov] = await Promise.all([
          loadCatalogCache('ongoing'),
          loadCatalogCache('popular'),
          loadCatalogCache('top'),
          loadCatalogCache('movie'),
        ]);
        if (!cancelled) {
          if (cachedOng?.items?.length) {
            setOngoingShelf(cachedOng.items.slice(0, 12));
            hadCache = true;
          }
          if (cachedPop?.items?.length) {
            setPopularShelf(cachedPop.items.slice(0, 12));
            hadCache = true;
          }
          if (cachedTop?.items?.length) {
            setTopShelf(cachedTop.items.slice(0, 10));
            hadCache = true;
          }
          if (cachedMov?.items?.length) {
            setMovieShelf(cachedMov.items.slice(0, 12));
            hadCache = true;
          }
          if (hadCache) setHomeLoading(false);
        }
      } catch {}

      try {
        const [ongRes, popRes, topRes, movRes] = await Promise.all([
          fetchAnimeCatalog({ filter: 'ongoing', page: 1, limit: 20 }),
          fetchAnimeCatalog({ filter: 'popular', page: 1, limit: 24 }),
          fetchAnimeCatalog({ filter: 'top', page: 1, limit: 10 }),
          fetchAnimeCatalog({ filter: 'movie', page: 1, limit: 20 }),
        ]);
        if (!cancelled) {
          if (ongRes.length > 0) setOngoingShelf(ongRes);
          if (popRes.length > 0) setPopularShelf(popRes);
          if (topRes.length > 0) setTopShelf(topRes.slice(0, 10));
          if (movRes.length > 0) setMovieShelf(movRes);
          const srcLabel = getActiveCatalogSourceLabel();
          if (srcLabel) setCatalogSourceLabel(srcLabel);
        }
      } catch {} finally {
        if (!cancelled) setHomeLoading(false);
      }

      try {
        const [freshRes, actionRes, fantasyRes] = await Promise.all([
          fetchAnimeCatalog({
            filter: 'popular',
            page: 1,
            limit: 24,
            advanced: { order: 'popularity', status: 'released', yearPreset: '2024_2026', minScore: 6 },
          }),
          fetchAnimeCatalog({
            filter: 'popular',
            page: 1,
            limit: 24,
            advanced: { genreIds: [1], order: 'popularity' },
          }),
          fetchAnimeCatalog({
            filter: 'popular',
            page: 1,
            limit: 24,
            advanced: { genreIds: [10], order: 'popularity' },
          }),
        ]);
        if (!cancelled) {
          if (freshRes.length > 0) setFreshShelf(freshRes);
          if (actionRes.length > 0) setActionShelf(actionRes);
          if (fantasyRes.length > 0) setFantasyShelf(fantasyRes);
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const dedupedHomeShelves = useMemo(() => {
    const seen = new Set<string>();
    const takeUnique = (list: AnimeItem[], max: number) => {
      const out: AnimeItem[] = [];
      for (const a of list) {
        if (seen.has(a.malId)) continue;
        seen.add(a.malId);
        out.push(a);
        if (out.length >= max) break;
      }
      return out;
    };
    const top = topShelf.slice(0, 10);
    for (const a of top) seen.add(a.malId);

    const ongoing = takeUnique(ongoingShelf, 12);
    const fresh = takeUnique(freshShelf, 12);
    const popular = takeUnique(popularShelf, 12);
    const movie = takeUnique(movieShelf, 12);
    const action = takeUnique(actionShelf, 12);
    const fantasy = takeUnique(fantasyShelf, 12);

    return { top, ongoing, fresh, popular, movie, action, fantasy };
  }, [ongoingShelf, freshShelf, topShelf, popularShelf, movieShelf, actionShelf, fantasyShelf]);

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

  const isHomeView = activeTab === 'home' && !debouncedSearch && activeAdvancedCount === 0;
  const isSeasonsView = activeTab === 'seasons' && !debouncedSearch && activeAdvancedCount === 0;
  const isScheduleView = activeTab === 'schedule' && !debouncedSearch && activeAdvancedCount === 0;

  useEffect(() => {
    if (isHomeView || isSeasonsView || isScheduleView) return;
    loadPage(1, true);
  }, [isHomeView, isSeasonsView, isScheduleView, loadPage]);

  useEffect(() => {
    if (!isSeasonsView) return;
    let cancelled = false;
    setSeasonLoading(true);
    fetchSeasonalAnime({
      season: selectedSeason,
      year: selectedSeasonYear,
      page: 1,
      limit: 30,
    })
      .then((res) => {
        if (!cancelled) setSeasonItems(res);
      })
      .catch(() => {
        if (!cancelled) setSeasonItems([]);
      })
      .finally(() => {
        if (!cancelled) setSeasonLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isSeasonsView, selectedSeason, selectedSeasonYear]);

  useEffect(() => {
    if (!isScheduleView) return;
    if (scheduleItems.length > 0) return;
    let cancelled = false;
    setScheduleLoading(true);
    fetchWeeklySchedule()
      .then((res) => {
        if (!cancelled) setScheduleItems(res);
      })
      .catch(() => {
        if (!cancelled) setScheduleItems([]);
      })
      .finally(() => {
        if (!cancelled) setScheduleLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isScheduleView, scheduleItems.length]);

  const upcomingDays = useMemo(() => {
    const now = new Date();
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    return Array.from({ length: 7 }, (_, offset) => {
      const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
      const weekdayIdx = (dt.getDay() + 6) % 7;
      return {
        offset,
        dateKey: toLocalDateKey(dt),
        title: offset === 0 ? 'Сегодня' : offset === 1 ? 'Завтра' : WEEKDAYS_RU[weekdayIdx],
        subDate: formatDayMonthRu(dt),
      };
    });
  }, [scheduleItems.length]);

  const scheduleForDay = useMemo(() => {
    const targetKey = upcomingDays[selectedDayOffset]?.dateKey;
    if (!targetKey) return [];
    return scheduleItems.filter((e) => e.dateKey === targetKey);
  }, [scheduleItems, upcomingDays, selectedDayOffset]);

  const recentRandomIdsRef = useRef<Set<string>>(new Set());
  const recentRandomRootsRef = useRef<Set<string>>(new Set());

  const handlePickRandomAnime = useCallback(
    async (draftFilters: AdvancedSearchFilters) => {
      setRandomLoading(true);
      try {
        const result = await fetchRandomAnimePool(draftFilters);
        if (result.length > 0) {
          const getRootTitle = (item: AnimeItem) =>
            String(item.titleRu || item.titleEn || '')
              .toLowerCase()
              .replace(/ё/g, 'е')
              .replace(/[^a-zа-я0-9\s]+/gi, ' ')
              .trim()
              .split(/\s+/)
              .slice(0, 2)
              .join(' ');

          let candidates = result.filter((item) => {
            if (recentRandomIdsRef.current.has(item.malId)) return false;
            const root = getRootTitle(item);
            if (root && recentRandomRootsRef.current.has(root)) return false;
            return true;
          });
          if (candidates.length === 0) {
            recentRandomIdsRef.current.clear();
            recentRandomRootsRef.current.clear();
            candidates = result;
          }

          const picked = candidates[Math.floor(Math.random() * candidates.length)];
          recentRandomIdsRef.current.add(picked.malId);
          const pickedRoot = getRootTitle(picked);
          if (pickedRoot) recentRandomRootsRef.current.add(pickedRoot);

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
    [onSelectAnime]
  );

  const renderContinueWatchingSection = () => {
    if (continueWatchingList.length === 0) return undefined;
    return (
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
    );
  };

  const renderHorizontalShelf = (
    keyPrefix: string,
    title: string,
    data: AnimeItem[],
    onMore?: () => void
  ) => {
    if (!data.length) return null;
    return (
      <View style={styles.shelfSection}>
        <View style={styles.shelfHeader}>
          <Text style={styles.shelfHeading}>{title}</Text>
          {onMore ? (
            <TouchableOpacity
              onPress={onMore}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.shelfMoreText}>Смотреть все →</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.shelfRow}
        >
          {data.map((a) => {
            const poster = resolveAnimePoster(a, coverQualityMode, customCovers);
            const kindRu = getKindLabelRu(a.kind);
            return (
              <TouchableOpacity
                key={`${keyPrefix}-${a.malId}`}
                style={styles.shelfCard}
                activeOpacity={0.85}
                onPress={() => onSelectAnime(a)}
              >
                <View style={styles.shelfPosterWrap}>
                  <Image source={{ uri: poster }} style={styles.shelfPoster} resizeMode="cover" />
                  {a.score > 0 && (
                    <View style={styles.shelfScorePill}>
                      <Text style={[styles.shelfScoreText, { color: getRatingColor(a.score) }]}>
                        ★ {a.score.toFixed(1)}
                      </Text>
                    </View>
                  )}
                </View>
                <Text numberOfLines={2} style={styles.shelfCardTitle}>
                  {a.titleRu}
                </Text>
                <Text numberOfLines={1} style={styles.shelfCardMeta}>
                  <Text style={styles.shelfYear}>{a.year || '—'}</Text>
                  {` • ${kindRu}`}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>
    );
  };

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

      {/* Quick Actions Row: Schedule + Random */}
      <View style={styles.quickActionsRow}>
        <TouchableOpacity
          style={[
            styles.quickActionBtn,
            isScheduleView && styles.quickActionBtnActive,
          ]}
          activeOpacity={0.85}
          onPress={() => {
            if (isScheduleView) {
              setActiveTab('home');
            } else {
              setSearchInput('');
              setDebouncedSearch('');
              setShowSuggestions(false);
              setAdvancedFilters({});
              setActiveTab('schedule');
            }
          }}
        >
          <Text
            style={[
              styles.quickActionText,
              isScheduleView && styles.quickActionTextActive,
            ]}
          >
            Расписание
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.quickActionBtn, styles.quickActionBtnRandom]}
          activeOpacity={0.85}
          disabled={randomLoading}
          onPress={() => handlePickRandomAnime(advancedFilters)}
        >
          {randomLoading ? (
            <ActivityIndicator size="small" color="#C4B5FD" />
          ) : (
            <Text style={styles.quickActionTextRandom}>
              {activeAdvancedCount > 0 ? 'Случайное · по фильтру' : 'Случайное аниме'}
            </Text>
          )}
        </TouchableOpacity>
      </View>

      {/* Underline Filter Tabs */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filterScroll}
        contentContainerStyle={styles.filterRow}
      >
        {TABS.map((t) => {
          const active = activeTab === t.key && !debouncedSearch && activeAdvancedCount === 0;
          return (
            <TouchableOpacity
              key={t.key}
              style={[styles.filterTab, active && styles.filterTabActive]}
              onPress={() => {
                setActiveTab(t.key);
                if (activeAdvancedCount > 0 && t.key === 'home') {
                  setAdvancedFilters({});
                }
              }}
            >
              <Text style={[styles.filterTabText, active && styles.filterTabTextActive]}>
                {t.label}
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
      {isHomeView ? (
        homeLoading &&
        !ongoingShelf.length &&
        !topShelf.length &&
        !popularShelf.length &&
        !movieShelf.length ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={COLORS.accent} />
            <Text style={styles.loadingText}>Загрузка каталога…</Text>
          </View>
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={styles.homeContent}
            showsVerticalScrollIndicator={false}
          >
            {renderContinueWatchingSection()}

            {renderHorizontalShelf('ong', 'Онгоинги', dedupedHomeShelves.ongoing, () => setActiveTab('ongoing'))}

            {renderHorizontalShelf('fresh', 'Популярные новинки', dedupedHomeShelves.fresh, () => {
              setAdvancedFilters({ order: 'popularity', status: 'released', yearPreset: '2024_2026', minScore: 6 });
              setActiveTab('popular');
            })}

            {dedupedHomeShelves.top.length > 0 && (
              <View style={styles.shelfSection}>
                <View style={styles.shelfHeader}>
                  <Text style={styles.shelfHeading}>Топ-100</Text>
                  <TouchableOpacity
                    onPress={() => setActiveTab('top')}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Text style={styles.shelfMoreText}>Смотреть все →</Text>
                  </TouchableOpacity>
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.shelfTopRow}
                >
                  {dedupedHomeShelves.top.map((a, idx) => {
                    const poster = resolveAnimePoster(a, coverQualityMode, customCovers);
                    const kindRu = getKindLabelRu(a.kind);
                    return (
                      <TouchableOpacity
                        key={`shelf-top-${a.malId}`}
                        style={styles.shelfTopCard}
                        activeOpacity={0.85}
                        onPress={() => onSelectAnime(a)}
                      >
                        <View style={styles.shelfTopPosterArea}>
                          <Text style={styles.shelfRankNum}>{idx + 1}</Text>
                          <View style={styles.shelfPosterWrap}>
                            <Image source={{ uri: poster }} style={styles.shelfPoster} resizeMode="cover" />
                            {a.score > 0 && (
                              <View style={styles.shelfScorePill}>
                                <Text style={[styles.shelfScoreText, { color: getRatingColor(a.score) }]}>
                                  ★ {a.score.toFixed(1)}
                                </Text>
                              </View>
                            )}
                          </View>
                        </View>
                        <Text numberOfLines={2} style={[styles.shelfCardTitle, { paddingLeft: 26 }]}>
                          {a.titleRu}
                        </Text>
                        <Text numberOfLines={1} style={[styles.shelfCardMeta, { paddingLeft: 26 }]}>
                          <Text style={styles.shelfYear}>{a.year || '—'}</Text>
                          {` • ${kindRu}`}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            {renderHorizontalShelf('pop', 'Популярное за всё время', dedupedHomeShelves.popular, () => setActiveTab('popular'))}

            {renderHorizontalShelf('mov', 'Фильмы', dedupedHomeShelves.movie, () => setActiveTab('movie'))}

            {renderHorizontalShelf('act', 'Экшен', dedupedHomeShelves.action, () => {
              setAdvancedFilters({ genreIds: [1], order: 'popularity' });
              setActiveTab('popular');
            })}

            {renderHorizontalShelf('fan', 'Фэнтези', dedupedHomeShelves.fantasy, () => {
              setAdvancedFilters({ genreIds: [10], order: 'popularity' });
              setActiveTab('popular');
            })}
          </ScrollView>
        )
      ) : isSeasonsView ? (
        <View style={{ flex: 1 }}>
          <View style={styles.seasonBarWrap}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.seasonChipsRow}
            >
              {SEASON_OPTIONS.map((s) => {
                const active = selectedSeason === s.key;
                return (
                  <TouchableOpacity
                    key={s.key}
                    style={[styles.seasonChip, active && styles.seasonChipActive]}
                    onPress={() => setSelectedSeason(s.key)}
                  >
                    <Text style={[styles.seasonChipText, active && styles.seasonChipTextActive]}>
                      {s.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.seasonYearsRow}
            >
              {SEASON_YEARS.map((yr) => {
                const active = selectedSeasonYear === yr;
                return (
                  <TouchableOpacity
                    key={yr}
                    style={[styles.yearChip, active && styles.yearChipActive]}
                    onPress={() => setSelectedSeasonYear(yr)}
                  >
                    <Text style={[styles.yearChipText, active && styles.yearChipTextActive]}>
                      {yr}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
          {seasonLoading ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color={COLORS.accent} />
              <Text style={styles.loadingText}>Загрузка сезона…</Text>
            </View>
          ) : (
            <FlatList
              key={`season-grid-${numColumns}`}
              data={seasonItems}
              numColumns={numColumns}
              keyExtractor={(item) => `s-${item.malId}`}
              contentContainerStyle={styles.listContent}
              columnWrapperStyle={styles.columnWrapper}
              renderItem={({ item }) => {
                const resolvedPoster = resolveAnimePoster(item, coverQualityMode, customCovers);
                const kindRu = getKindLabelRu(item.kind);
                return (
                  <TouchableOpacity
                    style={[styles.card, { width: gridCardWidth }]}
                    activeOpacity={0.85}
                    onPress={() => onSelectAnime(item)}
                  >
                    <View style={styles.posterContainer}>
                      <Image source={{ uri: resolvedPoster }} style={styles.poster} resizeMode="cover" />
                      {item.score > 0 && (
                        <View style={styles.scoreBadge}>
                          <Text style={[styles.scoreText, { color: getRatingColor(item.score) }]}>
                            ★ {item.score.toFixed(1)}
                          </Text>
                        </View>
                      )}
                    </View>
                    <View style={styles.cardBody}>
                      <Text numberOfLines={2} style={styles.cardTitle}>
                        {item.titleRu || item.titleEn || item.titleRomaji}
                      </Text>
                      <Text numberOfLines={1} style={styles.cardMeta}>
                        <Text style={styles.shelfYear}>{item.year || selectedSeasonYear}</Text>
                        {` • ${kindRu}`}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <View style={styles.centerBox}>
                  <Text style={styles.loadingText}>В этом сезоне ничего не найдено</Text>
                </View>
              }
            />
          )}
        </View>
      ) : isScheduleView ? (
        <View style={{ flex: 1 }}>
          <View style={styles.scheduleHeaderRow}>
            <Text style={styles.scheduleRangeText}>
              Ближайшие 7 дней ({upcomingDays[0]?.subDate} — {upcomingDays[6]?.subDate})
            </Text>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0 }}
            contentContainerStyle={styles.weekdayRow}
          >
            {upcomingDays.map((day) => {
              const active = selectedDayOffset === day.offset;
              const count = scheduleItems.filter((e) => e.dateKey === day.dateKey).length;
              return (
                <TouchableOpacity
                  key={day.dateKey}
                  style={[styles.weekdayChip, active && styles.weekdayChipActive]}
                  onPress={() => setSelectedDayOffset(day.offset)}
                >
                  <View style={styles.weekdayChipCol}>
                    <Text style={[styles.weekdayChipText, active && styles.weekdayChipTextActive]}>
                      {day.title}
                    </Text>
                    <Text style={[styles.weekdaySubDate, active && styles.weekdaySubDateActive]}>
                      {day.subDate}
                    </Text>
                  </View>
                  {count > 0 && (
                    <View style={[styles.weekdayCountPill, active && styles.weekdayCountPillActive]}>
                      <Text style={[styles.weekdayCount, active && styles.weekdayCountActive]}>
                        {count}
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
          {scheduleLoading ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color={COLORS.accent} />
              <Text style={styles.loadingText}>Загрузка расписания…</Text>
            </View>
          ) : (
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={styles.scheduleList}
              showsVerticalScrollIndicator={false}
            >
              {scheduleForDay.length === 0 ? (
                <View style={styles.centerBox}>
                  <Text style={styles.loadingText}>На этот день релизов не запланировано</Text>
                </View>
              ) : (
                scheduleForDay.map((entry) => {
                  const nowMs = Date.now();
                  const isAired = entry.airAtMs <= nowMs;
                  const isTodayUpcoming = !isAired && selectedDayOffset === 0;
                  const statusText = isAired
                    ? `✓ Вышла в ${entry.timeLabel}`
                    : isTodayUpcoming
                      ? `Через ${formatCountdownRu(entry.airAtMs - nowMs)} · ${entry.timeLabel}`
                      : `Выход в ${entry.timeLabel}`;
                  return (
                    <TouchableOpacity
                      key={`cal-${entry.malId}-${entry.episode}`}
                      style={styles.scheduleCard}
                      activeOpacity={0.85}
                      onPress={() =>
                        onSelectAnime({
                          id: entry.malId,
                          malId: entry.malId,
                          titleRu: entry.titleRu,
                          titleEn: entry.titleEn,
                          titleJp: '',
                          titleRomaji: entry.titleEn,
                          posterUrl: entry.posterUrl,
                          posterShikimoriHd: entry.posterUrl,
                          posterCompact: entry.posterUrl,
                          score: entry.score,
                          year: entry.year,
                          kind: entry.kind,
                          status: 'ongoing',
                          episodesTotal: 0,
                          episodesAired: isAired ? entry.episode : Math.max(0, entry.episode - 1),
                          descriptionRu: '',
                          genres: [],
                        })
                      }
                    >
                      <View style={styles.schedulePosterWrap}>
                        <Image
                          source={{ uri: customCovers[entry.malId] || entry.posterUrl }}
                          style={styles.schedulePoster}
                          resizeMode="cover"
                        />
                        {entry.score > 0 && (
                          <View style={styles.scheduleScoreBadge}>
                            <Text style={[styles.scheduleScoreText, { color: getRatingColor(entry.score) }]}>
                              ★ {entry.score.toFixed(1)}
                            </Text>
                          </View>
                        )}
                      </View>
                      <View style={styles.scheduleMeta}>
                        <Text numberOfLines={2} style={styles.scheduleTitle}>
                          {entry.titleRu}
                        </Text>
                        <Text style={styles.scheduleSub}>
                          {getKindLabelRu(entry.kind)}
                          {entry.year ? ` • ${entry.year}` : ''}
                        </Text>
                        <View
                          style={[
                            styles.scheduleStatusBadge,
                            isAired && styles.scheduleStatusAired,
                            isTodayUpcoming && styles.scheduleStatusSoon,
                          ]}
                        >
                          <Text
                            style={[
                              styles.scheduleStatusText,
                              isAired && styles.scheduleStatusTextAired,
                              isTodayUpcoming && styles.scheduleStatusTextSoon,
                            ]}
                          >
                            {statusText}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.scheduleRight}>
                        <View
                          style={[
                            styles.scheduleEpPill,
                            isAired && styles.scheduleEpPillAired,
                          ]}
                        >
                          <Text
                            style={[
                              styles.scheduleEpText,
                              isAired && styles.scheduleEpTextAired,
                            ]}
                          >
                            Серия {entry.episode}
                          </Text>
                        </View>
                        <Text style={styles.scheduleDateSmall}>{entry.dayShortDate}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
          )}
        </View>
      ) : loading ? (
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
          renderItem={({ item }) => {
            const onServer = serverAnimeIds.has(item.malId);
            const hasCustomPlaylist = customLinkedAnimeIds.has(item.malId);
            const hasCustomCover = Boolean(customCovers[item.malId]);
            const resolvedPoster = resolveAnimePoster(item, coverQualityMode, customCovers);
            const kindRu = getKindLabelRu(item.kind);
            const epText =
              item.kind !== 'movie' && item.episodesTotal > 0
                ? `${item.episodesTotal} эп.`
                : item.kind !== 'movie' && item.episodesAired > 0
                ? `${item.episodesAired}+ эп.`
                : '';

            return (
              <TouchableOpacity
                style={[styles.card, { width: gridCardWidth }]}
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
                    {item.titleRu || item.titleEn || item.titleRomaji}
                  </Text>
                  <Text numberOfLines={1} style={styles.cardMeta}>
                    <Text style={styles.shelfYear}>{item.year || '—'}</Text>
                    {` • ${kindRu}`}
                    {epText ? ` • ${epText}` : ''}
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
  quickActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    paddingHorizontal: 18,
    marginTop: 10,
    gap: 8,
  },
  quickActionBtn: {
    minHeight: 34,
    borderRadius: 10,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  quickActionBtnActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  quickActionBtnRandom: {
    backgroundColor: 'rgba(139, 92, 246, 0.14)',
    borderColor: 'rgba(139, 92, 246, 0.42)',
  },
  quickActionText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  quickActionTextActive: {
    color: '#FFFFFF',
  },
  quickActionTextRandom: {
    color: '#DDD6FE',
    fontSize: 13,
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
  homeContent: {
    paddingHorizontal: 18,
    paddingBottom: 32,
    paddingTop: 2,
  },
  listContent: {
    paddingHorizontal: 18,
    paddingBottom: 28,
  },
  columnWrapper: {
    gap: 12,
    marginBottom: 16,
    justifyContent: 'flex-start',
  },
  card: {
    flexShrink: 0,
  },
  posterContainer: {
    width: '100%',
    aspectRatio: 0.7,
    backgroundColor: COLORS.surface,
    borderRadius: 10,
    overflow: 'hidden',
    position: 'relative',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  poster: {
    width: '100%',
    height: '100%',
  },
  scoreBadge: {
    position: 'absolute',
    top: 7,
    left: 7,
    backgroundColor: 'rgba(8, 8, 13, 0.84)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  scoreText: {
    color: '#F4F4F8',
    fontSize: 10.5,
    fontWeight: '800',
  },
  customCoverDot: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    backgroundColor: 'rgba(11, 11, 16, 0.84)',
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  favHeartBtn: {
    position: 'absolute',
    top: 7,
    right: 7,
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: 'rgba(11, 11, 16, 0.74)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  favHeartBtnActive: {
    backgroundColor: 'rgba(225, 29, 72, 0.9)',
  },
  favHeartText: {
    color: '#F4F4F8',
    fontSize: 13.5,
    lineHeight: 15,
    fontWeight: '600',
  },
  favHeartTextActive: {
    color: '#FFFFFF',
  },
  watchedCornerBtn: {
    position: 'absolute',
    top: 37,
    right: 7,
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: 'rgba(11, 11, 16, 0.74)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  watchedCornerBtnActive: {
    backgroundColor: 'rgba(22, 163, 74, 0.9)',
  },
  watchedCornerText: {
    color: '#F4F4F8',
    fontSize: 11.5,
    fontWeight: '700',
  },
  customCoverDotText: {
    color: '#E4E4ED',
    fontSize: 9,
    fontWeight: '700',
  },
  serverBadge: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    backgroundColor: 'rgba(22, 163, 74, 0.9)',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  playlistBadge: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    backgroundColor: 'rgba(139, 92, 246, 0.9)',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  serverBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '700',
  },
  cardBody: {
    paddingTop: 6,
  },
  cardTitle: {
    color: COLORS.textPrimary,
    fontSize: 12.5,
    fontWeight: '700',
    lineHeight: 16.5,
  },
  cardSubtitle: {
    color: COLORS.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  cardMeta: {
    color: COLORS.textMuted,
    fontSize: 11,
    marginTop: 2,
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
  shelfSection: {
    marginBottom: 22,
  },
  shelfGridHeader: {
    marginBottom: 12,
    marginTop: 4,
  },
  shelfHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  shelfHeading: {
    color: COLORS.textPrimary,
    fontSize: 19,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  shelfMoreText: {
    color: COLORS.textSecondary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  shelfRow: {
    gap: 12,
    paddingRight: 8,
  },
  shelfTopRow: {
    gap: 16,
    paddingRight: 12,
  },
  shelfCard: {
    width: 142,
  },
  shelfTopCard: {
    width: 168,
  },
  shelfTopPosterArea: {
    position: 'relative',
    paddingLeft: 26,
    justifyContent: 'flex-end',
  },
  shelfRankNum: {
    position: 'absolute',
    left: -2,
    bottom: -6,
    fontSize: 78,
    fontWeight: '900',
    color: 'rgba(139, 92, 246, 0.22)',
    lineHeight: 78,
    includeFontPadding: false,
    zIndex: 0,
  },
  shelfPosterWrap: {
    position: 'relative',
    width: 142,
    height: 202,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    zIndex: 1,
  },
  shelfPoster: {
    width: '100%',
    height: '100%',
  },
  shelfScorePill: {
    position: 'absolute',
    top: 8,
    left: 8,
    backgroundColor: 'rgba(8, 8, 13, 0.84)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  shelfScoreText: {
    fontSize: 11,
    fontWeight: '800',
  },
  shelfCardTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 7,
    lineHeight: 17,
  },
  shelfCardMeta: {
    color: COLORS.textMuted,
    fontSize: 11.5,
    fontWeight: '500',
    marginTop: 2,
  },
  shelfYear: {
    color: '#A78BFA',
    fontWeight: '600',
  },
  seasonBarWrap: {
    paddingHorizontal: 18,
    marginBottom: 12,
    gap: 8,
  },
  seasonChipsRow: {
    gap: 8,
    paddingRight: 8,
  },
  seasonChip: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  seasonChipActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  seasonChipText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  seasonChipTextActive: {
    color: '#FFFFFF',
  },
  seasonYearsRow: {
    gap: 6,
    paddingRight: 8,
  },
  yearChip: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  yearChipActive: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  yearChipText: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  yearChipTextActive: {
    color: '#C4B5FD',
    fontWeight: '700',
  },
  scheduleHeaderRow: {
    paddingHorizontal: 18,
    paddingBottom: 8,
  },
  scheduleRangeText: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  weekdayRow: {
    paddingHorizontal: 18,
    paddingBottom: 12,
    gap: 8,
  },
  weekdayChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  weekdayChipActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  weekdayChipCol: {
    alignItems: 'center',
  },
  weekdayChipText: {
    color: COLORS.textPrimary,
    fontSize: 12.5,
    fontWeight: '700',
  },
  weekdayChipTextActive: {
    color: '#FFFFFF',
  },
  weekdaySubDate: {
    color: COLORS.textMuted,
    fontSize: 10.5,
    fontWeight: '600',
    marginTop: 1,
  },
  weekdaySubDateActive: {
    color: 'rgba(255,255,255,0.85)',
  },
  weekdayCountPill: {
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: 999,
    minWidth: 20,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    alignItems: 'center',
  },
  weekdayCountPillActive: {
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
  weekdayCount: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    fontWeight: '800',
  },
  weekdayCountActive: {
    color: '#FFFFFF',
  },
  scheduleList: {
    paddingHorizontal: 18,
    paddingBottom: 32,
    gap: 10,
  },
  scheduleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 13,
    padding: 10,
    gap: 12,
  },
  schedulePosterWrap: {
    position: 'relative',
  },
  schedulePoster: {
    width: 58,
    height: 82,
    borderRadius: 9,
    backgroundColor: COLORS.surfaceElevated,
  },
  scheduleScoreBadge: {
    position: 'absolute',
    top: 4,
    left: 4,
    backgroundColor: 'rgba(11,11,16,0.86)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  scheduleScoreText: {
    fontSize: 9.5,
    fontWeight: '800',
  },
  scheduleMeta: {
    flex: 1,
    gap: 4,
  },
  scheduleTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 18.5,
  },
  scheduleSub: {
    color: COLORS.textMuted,
    fontSize: 11.5,
    fontWeight: '500',
  },
  scheduleStatusBadge: {
    alignSelf: 'flex-start',
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    marginTop: 2,
  },
  scheduleStatusAired: {
    backgroundColor: 'rgba(34, 197, 94, 0.16)',
  },
  scheduleStatusSoon: {
    backgroundColor: 'rgba(139, 92, 246, 0.2)',
  },
  scheduleStatusText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  scheduleStatusTextAired: {
    color: '#86EFAC',
  },
  scheduleStatusTextSoon: {
    color: '#DDD6FE',
  },
  scheduleRight: {
    alignItems: 'flex-end',
    gap: 5,
  },
  scheduleEpPill: {
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.45)',
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  scheduleEpPillAired: {
    backgroundColor: 'rgba(34, 197, 94, 0.16)',
    borderColor: 'rgba(34, 197, 94, 0.48)',
  },
  scheduleEpText: {
    color: '#DDD6FE',
    fontSize: 11.5,
    fontWeight: '800',
  },
  scheduleEpTextAired: {
    color: '#86EFAC',
  },
  scheduleDateSmall: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
});
