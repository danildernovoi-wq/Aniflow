import React, { useEffect, useMemo, useState } from 'react';
import {
  openSpotifyTrack,
  openYandexMusicTrack,
} from '../api/themeSongsClient';
import {
  FlatList,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { resolveAnimePoster } from '../api/catalog';
import { COLORS, formatTime, getRatingColor } from '../theme/colors';
import { dedupeWatchHistoryByFranchise } from '../utils/franchiseSeasons';
import { AnimeItem, CoverQualityMode, SavedTrack, WatchProgress } from '../types/anime';

interface LibraryScreenProps {
  favorites: AnimeItem[];
  watchedIds: Set<string>;
  watchHistory: Record<string, WatchProgress>;
  userRatings: Record<string, number>;
  savedTracks?: SavedTrack[];
  onToggleSavedTrack?: (track: SavedTrack) => void;
  onOpenTrackAnime?: (malId: string) => void;
  coverQualityMode: CoverQualityMode;
  customCovers: Record<string, string>;
  onSelectAnime: (anime: AnimeItem) => void;
  onOpenHistoryDetail: (item: WatchProgress) => void;
  onResumeHistory: (item: WatchProgress) => void;
  onRemoveHistoryEntry: (malId: string) => void;
  onRemoveFavorite: (anime: AnimeItem) => void;
  onToggleWatched: (malId: string) => void;
  onRateAnime: (malId: string, rating: number | null, itemMeta?: WatchProgress) => void;
}

const MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

function formatHistoryDate(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const dateStr = `${d.getDate()} ${MONTHS_RU[d.getMonth()]}`;

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const itemDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((today - itemDay) / 86400000);

  if (diffDays === 0) return `Сегодня, ${dateStr} • ${timeStr}`;
  if (diffDays === 1) return `Вчера, ${dateStr} • ${timeStr}`;
  return `${dateStr} ${d.getFullYear()} • ${timeStr}`;
}

export const LibraryScreen: React.FC<LibraryScreenProps> = ({
  favorites,
  watchedIds,
  watchHistory,
  userRatings,
  savedTracks = [],
  onToggleSavedTrack,
  onOpenTrackAnime,
  coverQualityMode,
  customCovers,
  onSelectAnime,
  onOpenHistoryDetail,
  onResumeHistory,
  onRemoveHistoryEntry,
  onRemoveFavorite,
  onToggleWatched,
  onRateAnime,
}) => {
  const [tab, setTab] = useState<'history' | 'favorites' | 'watched' | 'music'>('history');
  const [ratingFilter, setRatingFilter] = useState<'all' | 'unrated' | number>('all');
  const [editingRatingMalId, setEditingRatingMalId] = useState<string | null>(null);

  const activeHistory = useMemo(() => {
    const active = Object.values(watchHistory).filter(
      (item) => !watchedIds.has(item.malId)
    );
    return dedupeWatchHistoryByFranchise(active);
  }, [watchHistory, watchedIds]);

  const watchedHistory = useMemo(() => {
    const watched = Object.values(watchHistory).filter((item) =>
      watchedIds.has(item.malId)
    );
    return dedupeWatchHistoryByFranchise(watched);
  }, [watchHistory, watchedIds]);

  const ratingTabs = useMemo(() => {
    const counts = new Map<number, number>();
    let unratedCount = 0;
    for (const item of watchedHistory) {
      const r = userRatings[item.malId];
      if (r && r >= 1 && r <= 10) {
        counts.set(r, (counts.get(r) || 0) + 1);
      } else {
        unratedCount += 1;
      }
    }
    const tabs: Array<{ key: 'all' | 'unrated' | number; label: string }> = [
      { key: 'all', label: `Все (${watchedHistory.length})` },
    ];
    for (let score = 10; score >= 1; score -= 1) {
      const cnt = counts.get(score) || 0;
      if (cnt > 0) {
        tabs.push({ key: score, label: `★ ${score} (${cnt})` });
      }
    }
    if (unratedCount > 0) {
      tabs.push({ key: 'unrated', label: `Без оценки (${unratedCount})` });
    }
    return tabs;
  }, [watchedHistory, userRatings]);

  useEffect(() => {
    if (ratingFilter === 'all') return;
    const stillExists = ratingTabs.some((t) => t.key === ratingFilter);
    if (!stillExists) {
      setRatingFilter('all');
    }
  }, [ratingTabs, ratingFilter]);

  const filteredWatchedHistory = useMemo(() => {
    if (ratingFilter === 'all') return watchedHistory;
    if (ratingFilter === 'unrated') {
      return watchedHistory.filter((item) => !userRatings[item.malId]);
    }
    return watchedHistory.filter((item) => userRatings[item.malId] === ratingFilter);
  }, [watchedHistory, ratingFilter, userRatings]);

  const renderProgressRow = (item: WatchProgress, isWatchedTab: boolean) => {
    const pct =
      item.durationSec > 0
        ? Math.min(100, Math.round((item.positionSec / item.durationSec) * 100))
        : 0;
    const thumbUri = customCovers[item.malId] || item.posterUrl;
    const myRating = userRatings[item.malId];
    const isEditingRating = isWatchedTab && editingRatingMalId === item.malId;

    const displayTitle = item.franchiseTitle || item.animeTitle;
    const seasonPrefix =
      item.seasonNumber && item.seasonNumber > 0 ? `${item.seasonNumber} сезон • ` : '';

    return (
      <View style={styles.rowCardWrap}>
        <TouchableOpacity style={styles.rowCard} onPress={() => onOpenHistoryDetail(item)}>
          <Image source={{ uri: thumbUri }} style={styles.thumb} />
          <View style={styles.rowBody}>
            <Text style={styles.historyDateText}>{formatHistoryDate(item.updatedAt)}</Text>
            <Text numberOfLines={2} style={styles.rowTitle}>
              {displayTitle}
            </Text>
            <Text style={styles.rowSub}>
              {item.positionSec <= 0 && item.durationSec <= 0
                ? `${seasonPrefix}Серия ${item.episode} • 00:00 • ${item.preferredAudio}`
                : `${seasonPrefix}Серия ${item.episode} • ${formatTime(item.positionSec)}${
                    item.durationSec > 0 ? ` / ${formatTime(item.durationSec)}` : ''
                  } • ${item.preferredAudio}`}
            </Text>
            {item.subtitleOffsetSec !== 0 && (
              <Text style={styles.offsetTag}>
                Сдвиг RU сабов: {item.subtitleOffsetSec > 0 ? '+' : ''}
                {item.subtitleOffsetSec}с
              </Text>
            )}
            {isWatchedTab && (
              <View style={styles.watchedRatingRow}>
                <TouchableOpacity
                  style={[
                    styles.ratingBadgeBtn,
                    myRating ? styles.ratingBadgeBtnRated : styles.ratingBadgeBtnEmpty,
                  ]}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    setEditingRatingMalId((prev) =>
                      prev === item.malId ? null : item.malId
                    );
                  }}
                >
                  <Text
                    style={[
                      styles.ratingBadgeText,
                      Boolean(myRating) && styles.ratingBadgeTextRated,
                    ]}
                  >
                    {myRating ? `★ ${myRating}/10` : '☆ Оценить'}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${pct}%` }]} />
            </View>
          </View>
          <View style={styles.cardActions}>
            <TouchableOpacity
              style={styles.playPill}
              onPress={(e) => {
                e.stopPropagation?.();
                onResumeHistory(item);
              }}
            >
              <Text style={styles.playPillText}>▶</Text>
            </TouchableOpacity>
            <View style={styles.cardSubActions}>
              <TouchableOpacity
                style={[styles.watchedToggleBtn, isWatchedTab && styles.watchedToggleBtnActive]}
                onPress={(e) => {
                  e.stopPropagation?.();
                  onToggleWatched(item.malId);
                }}
              >
                <Text style={styles.watchedToggleText}>{isWatchedTab ? '✓' : '○'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.deleteBtn}
                onPress={(e) => {
                  e.stopPropagation?.();
                  onRemoveHistoryEntry(item.malId);
                }}
              >
                <Text style={styles.deleteBtnText}>✕</Text>
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>

        {isEditingRating && (
          <View style={styles.inlineRatingBar}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => {
              const active = myRating === val;
              return (
                <TouchableOpacity
                  key={val}
                  style={[
                    styles.inlineRatingNumBtn,
                    active && styles.inlineRatingNumBtnActive,
                  ]}
                  onPress={() => {
                    onRateAnime(item.malId, active ? null : val, item);
                    setEditingRatingMalId(null);
                  }}
                >
                  <Text
                    style={[
                      styles.inlineRatingNumText,
                      active && styles.inlineRatingNumTextActive,
                    ]}
                  >
                    {val}
                  </Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity
              style={styles.inlineRatingClearBtn}
              onPress={() => {
                onRateAnime(item.malId, null, item);
                setEditingRatingMalId(null);
              }}
            >
              <Text style={styles.inlineRatingClearText}>✕</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.switchRow}>
        <TouchableOpacity
          style={[styles.switchTab, tab === 'history' && styles.switchTabActive]}
          onPress={() => setTab('history')}
        >
          <Text style={[styles.switchText, tab === 'history' && styles.switchTextActive]}>
            История <Text style={styles.switchCount}>{activeHistory.length}</Text>
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.switchTab, tab === 'favorites' && styles.switchTabActive]}
          onPress={() => setTab('favorites')}
        >
          <Text style={[styles.switchText, tab === 'favorites' && styles.switchTextActive]}>
            Избранное <Text style={styles.switchCount}>{favorites.length}</Text>
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.switchTab, tab === 'watched' && styles.switchTabActive]}
          onPress={() => setTab('watched')}
        >
          <Text style={[styles.switchText, tab === 'watched' && styles.switchTextActive]}>
            Просмотрено <Text style={styles.switchCount}>{watchedHistory.length}</Text>
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.switchTab, tab === 'music' && styles.switchTabActive]}
          onPress={() => setTab('music')}
        >
          <Text style={[styles.switchText, tab === 'music' && styles.switchTextActive]}>
            Музыка <Text style={styles.switchCount}>{savedTracks.length}</Text>
          </Text>
        </TouchableOpacity>
      </View>

      {tab === 'music' ? (
        <FlatList
          data={savedTracks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            const thumb = item.coverUrl || customCovers[item.animeMalId] || '';
            const spotifyLink =
              item.spotifyUrl ||
              `https://open.spotify.com/search/${encodeURIComponent(
                `${item.artist} ${item.title}`.trim()
              )}`;
            return (
              <View style={styles.trackRowCard}>
                {thumb ? (
                  <Image source={{ uri: thumb }} style={styles.trackThumb} />
                ) : (
                  <View style={[styles.trackThumb, styles.trackThumbPlaceholder]}>
                    <Text style={styles.trackThumbNote}>♪</Text>
                  </View>
                )}
                <View style={styles.trackBody}>
                  <View style={styles.trackTitleRow}>
                    <View style={styles.trackTypeBadge}>
                      <Text style={styles.trackTypeText}>
                        {item.type.toUpperCase()}
                      </Text>
                    </View>
                    <Text numberOfLines={1} style={styles.trackTitle}>
                      {item.title}
                    </Text>
                  </View>
                  {item.artist ? (
                    <Text numberOfLines={1} style={styles.trackArtist}>
                      {item.artist}
                    </Text>
                  ) : null}
                  <TouchableOpacity
                    onPress={() => onOpenTrackAnime?.(item.animeMalId)}
                    hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                  >
                    <Text numberOfLines={1} style={styles.trackSource}>
                      из «{item.animeTitle}» • Серия {item.episode}
                    </Text>
                  </TouchableOpacity>
                  <View style={styles.trackActionsRow}>
                    {item.yandexUrl === null ? (
                      <View style={styles.trackMiniBtnDisabled}>
                        <Text style={styles.trackMiniBtnDisabledText}>Нет в ЯМ</Text>
                      </View>
                    ) : (
                      <TouchableOpacity
                        style={styles.trackMiniBtn}
                        onPress={() => {
                          openYandexMusicTrack(item.yandexUrl, item.artist, item.title);
                        }}
                      >
                        <Text style={styles.trackMiniBtnText}>Яндекс Музыка</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      style={[styles.trackMiniBtn, styles.trackSpotifyBtn]}
                      onPress={() => {
                        openSpotifyTrack(item.spotifyUrl, item.artist, item.title);
                      }}
                    >
                      <Text style={styles.trackMiniBtnText}>Spotify</Text>
                    </TouchableOpacity>
                  </View>
                </View>
                <TouchableOpacity
                  style={styles.deleteBtn}
                  onPress={() => onToggleSavedTrack?.(item)}
                >
                  <Text style={styles.deleteBtnText}>✕</Text>
                </TouchableOpacity>
              </View>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>Закладки музыки пока пусты</Text>
              <Text style={styles.emptySub}>
                Во время опенинга или эндинга в плеере нажмите на карточку «Сейчас играет» и сохраните понравившийся трек сюда.
              </Text>
            </View>
          }
        />
      ) : tab === 'history' ? (
        <FlatList
          data={activeHistory}
          keyExtractor={(item) => item.malId}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => renderProgressRow(item, false)}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>История просмотра пока пуста</Text>
              <Text style={styles.emptySub}>
                Откройте любое аниме в каталоге — приложение запомнит серию, секунду, выбранную озвучку (JP/EN) и сдвиг русских субтитров.
              </Text>
            </View>
          }
        />
      ) : tab === 'watched' ? (
        <View style={styles.watchedWrap}>
          {watchedHistory.length > 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.ratingTabsScroll}
              contentContainerStyle={styles.ratingTabsContent}
            >
              {ratingTabs.map((rt) => {
                const active = ratingFilter === rt.key;
                return (
                  <TouchableOpacity
                    key={String(rt.key)}
                    style={[
                      styles.ratingFilterChip,
                      active && styles.ratingFilterChipActive,
                    ]}
                    onPress={() => setRatingFilter(rt.key)}
                  >
                    <Text
                      style={[
                        styles.ratingFilterText,
                        active && styles.ratingFilterTextActive,
                      ]}
                    >
                      {rt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
          <FlatList
            data={filteredWatchedHistory}
            keyExtractor={(item) => item.malId}
            contentContainerStyle={styles.listContent}
            renderItem={({ item }) => renderProgressRow(item, true)}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>
                  {watchedHistory.length === 0
                    ? 'Список «Просмотрено» пуст'
                    : 'Нет аниме с выбранной оценкой'}
                </Text>
                <Text style={styles.emptySub}>
                  {watchedHistory.length === 0
                    ? 'Нажмите «✓ Просмотрено» на карточке аниме или в истории — тайтл перенесётся сюда с сохранением серии, даты и времени.'
                    : 'Выберите другую вкладку оценки выше или оцените любой тайтл кнопкой «☆ Оценить».'}
                </Text>
              </View>
            }
          />
        </View>
      ) : (
        <FlatList
          data={favorites}
          keyExtractor={(item) => item.malId}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            const thumbUri = resolveAnimePoster(item, coverQualityMode, customCovers);
            return (
              <TouchableOpacity style={styles.rowCard} onPress={() => onSelectAnime(item)}>
                <Image source={{ uri: thumbUri }} style={styles.thumb} />
                <View style={styles.rowBody}>
                  <Text numberOfLines={2} style={styles.rowTitle}>
                    {item.titleRu}
                  </Text>
                  {item.titleEn ? (
                    <Text numberOfLines={1} style={styles.rowSub}>
                      {item.titleEn}
                    </Text>
                  ) : null}
                  <Text style={styles.favMeta}>
                    <Text style={{ color: getRatingColor(item.score), fontWeight: '700' }}>
                      ★ {item.score > 0 ? item.score.toFixed(1) : '—'}
                    </Text>{' '}
                    • {item.episodesTotal || item.episodesAired || 1} эп.
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.deleteBtn}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    onRemoveFavorite(item);
                  }}
                >
                  <Text style={styles.deleteBtnText}>✕</Text>
                </TouchableOpacity>
              </TouchableOpacity>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>В избранном пока нет тайтлов</Text>
              <Text style={styles.emptySub}>
                Нажмите «♡ В избранное» на карточке любого аниме, чтобы сохранить его здесь.
              </Text>
            </View>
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
  switchRow: {
    flexDirection: 'row',
    paddingHorizontal: 18,
    gap: 24,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    marginBottom: 8,
  },
  switchTab: {
    paddingVertical: 13,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  switchTabActive: {
    borderBottomColor: COLORS.accent,
  },
  switchText: {
    color: COLORS.textSecondary,
    fontSize: 14,
    fontWeight: '500',
  },
  switchTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  switchCount: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  listContent: {
    paddingHorizontal: 18,
    paddingBottom: 28,
  },
  rowCardWrap: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  rowCard: {
    flexDirection: 'row',
    paddingVertical: 12,
    alignItems: 'center',
    gap: 14,
  },
  watchedWrap: {
    flex: 1,
  },
  ratingTabsScroll: {
    flexGrow: 0,
    marginBottom: 8,
  },
  ratingTabsContent: {
    paddingHorizontal: 14,
    gap: 8,
    paddingBottom: 2,
  },
  ratingFilterChip: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 6,
  },
  ratingFilterChipActive: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  ratingFilterText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  ratingFilterTextActive: {
    color: '#FFFFFF',
  },
  watchedRatingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 6,
  },
  ratingBadgeBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  ratingBadgeBtnEmpty: {
    backgroundColor: COLORS.surfaceElevated,
    borderColor: COLORS.border,
  },
  ratingBadgeBtnRated: {
    backgroundColor: 'rgba(139, 92, 246, 0.2)',
    borderColor: COLORS.accent,
  },
  ratingBadgeText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  ratingBadgeTextRated: {
    color: '#FBBF24',
    fontWeight: '800',
  },
  inlineRatingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: COLORS.bg,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  inlineRatingNumBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 7,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineRatingNumBtnActive: {
    backgroundColor: COLORS.accent,
    borderColor: '#C4B5FD',
  },
  inlineRatingNumText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  inlineRatingNumTextActive: {
    color: '#FFFFFF',
    fontWeight: '900',
  },
  inlineRatingClearBtn: {
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 7,
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineRatingClearText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '800',
  },
  thumb: {
    width: 62,
    height: 88,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceElevated,
  },
  rowBody: {
    flex: 1,
  },
  rowTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  rowSub: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 4,
  },
  offsetTag: {
    color: COLORS.success,
    fontSize: 11,
    marginTop: 3,
    fontWeight: '600',
  },
  favMeta: {
    color: '#FBBF24',
    fontSize: 12,
    marginTop: 6,
    fontWeight: '700',
  },
  progressTrack: {
    height: 2,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: 1,
    marginTop: 8,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.accent,
  },
  playPill: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playPillText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  historyDateText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '500',
    marginBottom: 3,
  },
  cardActions: {
    alignItems: 'center',
    gap: 8,
  },
  cardSubActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  deleteBtn: {
    width: 30,
    height: 30,
    borderRadius: 6,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteBtnText: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  watchedToggleBtn: {
    width: 30,
    height: 30,
    borderRadius: 6,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  watchedToggleBtnActive: {
    backgroundColor: COLORS.successSoft,
    borderColor: COLORS.success,
  },
  watchedToggleText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  emptyBox: {
    padding: 36,
    alignItems: 'center',
  },
  emptyTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 8,
    textAlign: 'center',
  },
  emptySub: {
    color: COLORS.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  trackRowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 12,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 10,
  },
  trackThumb: {
    width: 56,
    height: 56,
    borderRadius: 8,
    backgroundColor: COLORS.bg,
  },
  trackThumbPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  trackThumbNote: {
    color: COLORS.accent,
    fontSize: 22,
    fontWeight: '700',
  },
  trackBody: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  trackTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  trackTypeBadge: {
    backgroundColor: 'rgba(139, 92, 246, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.55)',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  trackTypeText: {
    color: '#DDD6FE',
    fontSize: 9.5,
    fontWeight: '800',
  },
  trackTitle: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  trackArtist: {
    color: COLORS.textSecondary,
    fontSize: 12.5,
  },
  trackSource: {
    color: '#C4B5FD',
    fontSize: 11.5,
    fontWeight: '600',
  },
  trackActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
  trackMiniBtn: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  trackSpotifyBtn: {
    borderColor: 'rgba(34, 197, 94, 0.45)',
  },
  trackMiniBtnText: {
    color: COLORS.textPrimary,
    fontSize: 11,
    fontWeight: '600',
  },
  trackMiniBtnDisabled: {
    backgroundColor: 'rgba(239, 68, 68, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  trackMiniBtnDisabledText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '600',
  },
});
