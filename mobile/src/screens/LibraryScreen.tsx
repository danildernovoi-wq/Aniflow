import React, { useMemo, useState } from 'react';
import {
  FlatList,
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { resolveAnimePoster } from '../api/catalog';
import { COLORS, formatTime } from '../theme/colors';
import { AnimeItem, CoverQualityMode, WatchProgress } from '../types/anime';

interface LibraryScreenProps {
  favorites: AnimeItem[];
  watchHistory: Record<string, WatchProgress>;
  coverQualityMode: CoverQualityMode;
  customCovers: Record<string, string>;
  onSelectAnime: (anime: AnimeItem) => void;
  onResumeHistory: (item: WatchProgress) => void;
}

export const LibraryScreen: React.FC<LibraryScreenProps> = ({
  favorites,
  watchHistory,
  coverQualityMode,
  customCovers,
  onSelectAnime,
  onResumeHistory,
}) => {
  const [tab, setTab] = useState<'history' | 'favorites'>('history');

  const sortedHistory = useMemo(() => {
    return Object.values(watchHistory).sort((a, b) => b.updatedAt - a.updatedAt);
  }, [watchHistory]);

  return (
    <View style={styles.container}>
      <View style={styles.switchRow}>
        <TouchableOpacity
          style={[styles.switchTab, tab === 'history' && styles.switchTabActive]}
          onPress={() => setTab('history')}
        >
          <Text style={[styles.switchText, tab === 'history' && styles.switchTextActive]}>
            ▶ История ({sortedHistory.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.switchTab, tab === 'favorites' && styles.switchTabActive]}
          onPress={() => setTab('favorites')}
        >
          <Text style={[styles.switchText, tab === 'favorites' && styles.switchTextActive]}>
            ♥ Избранное ({favorites.length})
          </Text>
        </TouchableOpacity>
      </View>

      {tab === 'history' ? (
        <FlatList
          data={sortedHistory}
          keyExtractor={(item) => item.malId}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            const pct =
              item.durationSec > 0
                ? Math.min(100, Math.round((item.positionSec / item.durationSec) * 100))
                : 0;
            const thumbUri = customCovers[item.malId] || item.posterUrl;
            return (
              <TouchableOpacity
                style={styles.rowCard}
                onPress={() => onResumeHistory(item)}
              >
                <Image source={{ uri: thumbUri }} style={styles.thumb} />
                <View style={styles.rowBody}>
                  <Text numberOfLines={2} style={styles.rowTitle}>
                    {item.animeTitle}
                  </Text>
                  <Text style={styles.rowSub}>
                    Серия {item.episode} • {formatTime(item.positionSec)}
                    {item.durationSec > 0 ? ` / ${formatTime(item.durationSec)}` : ''} •{' '}
                    {item.preferredAudio}
                  </Text>
                  {item.subtitleOffsetSec !== 0 && (
                    <Text style={styles.offsetTag}>
                      Сдвиг RU сабов: {item.subtitleOffsetSec > 0 ? '+' : ''}
                      {item.subtitleOffsetSec}с
                    </Text>
                  )}
                  <View style={styles.progressTrack}>
                    <View style={[styles.progressFill, { width: `${pct}%` }]} />
                  </View>
                </View>
                <View style={styles.playPill}>
                  <Text style={styles.playPillText}>▶</Text>
                </View>
              </TouchableOpacity>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>История просмотра пока пуста</Text>
              <Text style={styles.emptySub}>
                Откройте любое аниме в каталоге — приложение запомнит серию, секунду, выбранную озвучку (JP/EN) и сдвиг русских субтитров.
              </Text>
            </View>
          }
        />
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
                    ★ {item.score > 0 ? item.score.toFixed(1) : '—'} •{' '}
                    {item.episodesTotal || item.episodesAired || 1} эп.
                  </Text>
                </View>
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
    padding: 14,
    gap: 10,
  },
  switchTab: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 10,
    borderRadius: 12,
    alignItems: 'center',
  },
  switchTabActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  switchText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  switchTextActive: {
    color: '#FFFFFF',
  },
  listContent: {
    paddingHorizontal: 14,
    paddingBottom: 28,
    gap: 10,
  },
  rowCard: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 10,
    alignItems: 'center',
    gap: 12,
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
    height: 4,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: 2,
    marginTop: 8,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.accent,
  },
  playPill: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1,
    borderColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playPillText: {
    color: '#FFFFFF',
    fontSize: 14,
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
});
