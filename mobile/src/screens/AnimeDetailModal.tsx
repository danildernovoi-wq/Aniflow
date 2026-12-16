import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import {
  fetchCoverOptionsForAnime,
  resolveAnimePoster,
} from '../api/catalog';
import { fetchServerEpisodes } from '../api/sourceClient';
import { makeEpisodeKey } from '../storage/appStorage';
import { COLORS, formatTime } from '../theme/colors';
import {
  AnimeItem,
  CoverOption,
  CoverQualityMode,
  EpisodeSource,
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
  serverConfig: ServerConfig;
  savedProgress?: WatchProgress;
  customLinks: Record<string, EpisodeSource>;
  coverQualityMode: CoverQualityMode;
  customCovers: Record<string, string>;
  onClose: () => void;
  onToggleFavorite: (anime: AnimeItem) => void;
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
  serverConfig,
  savedProgress,
  customLinks,
  coverQualityMode,
  customCovers,
  onClose,
  onToggleFavorite,
  onPlayEpisode,
  onSelectCustomCover,
  onBatchImportSeason,
  onClearSeasonLinks,
}) => {
  const [serverEpisodes, setServerEpisodes] = useState<Record<number, ServerEpisodeSummary>>({});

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
      anime.episodesAired > 0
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
    return Math.min(1000, Math.max(1, baseCount, maxServerEp, maxCustomEpisodeNum));
  }, [anime, serverEpisodes, maxCustomEpisodeNum]);

  const episodeNumbers = useMemo(() => {
    return Array.from({ length: totalEpisodes }, (_, i) => i + 1);
  }, [totalEpisodes]);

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

  if (!visible || !anime) return null;

  const activePosterUrl = resolveAnimePoster(anime, coverQualityMode, customCovers);
  const hasCustomCover = Boolean(customCovers[anime.malId]);

  const statusRu =
    anime.status === 'ongoing'
      ? 'Онгоинг'
      : anime.status === 'anons'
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
            <Text style={styles.closeBtnText}>← Каталог</Text>
          </TouchableOpacity>

          <Text numberOfLines={1} style={styles.headerTitle}>
            MAL #{anime.malId}
          </Text>

          <TouchableOpacity
            style={[styles.favBtn, isFavorite && styles.favBtnActive]}
            onPress={() => onToggleFavorite(anime)}
          >
            <Text style={styles.favBtnText}>
              {isFavorite ? '♥ В избранном' : '♡ В избранное'}
            </Text>
          </TouchableOpacity>
        </View>

        <ScrollView contentContainerStyle={styles.scrollContent}>
          {/* Optional Wide HD Banner */}
          {anime.bannerUrl ? (
            <View style={styles.bannerBox}>
              <Image
                source={{ uri: anime.bannerUrl }}
                style={styles.bannerImage}
                resizeMode="cover"
              />
            </View>
          ) : null}

          {/* Hero Card */}
          <View style={styles.heroRow}>
            <View style={styles.posterCol}>
              <Image
                source={{ uri: activePosterUrl }}
                style={styles.poster}
                resizeMode="cover"
              />
              <TouchableOpacity
                style={styles.changeCoverBtn}
                onPress={() => setShowCoverPicker((v) => !v)}
              >
                <Text style={styles.changeCoverBtnText}>
                  🖼 {showCoverPicker ? 'Скрыть обложки' : 'Выбрать обложку HD'}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.heroMeta}>
              <Text style={styles.titleRu}>{anime.titleRu}</Text>
              {anime.titleEn ? <Text style={styles.titleSub}>{anime.titleEn}</Text> : null}
              {anime.titleJp ? <Text style={styles.titleJp}>{anime.titleJp}</Text> : null}

              <View style={styles.badgesRow}>
                {anime.score > 0 && (
                  <View style={styles.scorePill}>
                    <Text style={styles.scorePillText}>★ {anime.score.toFixed(1)}</Text>
                  </View>
                )}
                <View style={styles.metaPill}>
                  <Text style={styles.metaPillText}>{statusRu}</Text>
                </View>
                {anime.year && (
                  <View style={styles.metaPill}>
                    <Text style={styles.metaPillText}>{anime.year}</Text>
                  </View>
                )}
                <View style={styles.metaPill}>
                  <Text style={styles.metaPillText}>{totalEpisodes} эп.</Text>
                </View>
              </View>

              {anime.genres.length > 0 && (
                <Text style={styles.genresText}>{anime.genres.slice(0, 5).join(' • ')}</Text>
              )}
            </View>
          </View>

          {/* HD Cover Art Picker Panel */}
          {showCoverPicker && (
            <View style={styles.sectionCard}>
              <View style={styles.episodesHeader}>
                <Text style={styles.sectionTitle}>Выбор HD-обложки для этого аниме</Text>
                {hasCustomCover && (
                  <TouchableOpacity onPress={() => onSelectCustomCover(anime.malId, null)}>
                    <Text style={styles.resetLink}>Сбросить</Text>
                  </TouchableOpacity>
                )}
              </View>

              {loadingCovers ? (
                <View style={styles.coverLoadingBox}>
                  <ActivityIndicator size="small" color={COLORS.accent} />
                  <Text style={styles.episodesHint}>
                    Загружаем варианты Ultra HD (AniList, Shikimori, Kitsu)...
                  </Text>
                </View>
              ) : (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.coverOptionsRow}
                >
                  {coverOptions.map((opt) => {
                    const selected = activePosterUrl === opt.url;
                    return (
                      <TouchableOpacity
                        key={opt.id}
                        style={[
                          styles.coverOptionCard,
                          selected && styles.coverOptionCardActive,
                        ]}
                        onPress={() => onSelectCustomCover(anime.malId, opt.url)}
                      >
                        <Image
                          source={{ uri: opt.url }}
                          style={styles.coverOptionImg}
                          resizeMode="cover"
                        />
                        <View style={styles.coverBadgePill}>
                          <Text style={styles.coverBadgeText}>{opt.badge}</Text>
                        </View>
                        <Text numberOfLines={1} style={styles.coverOptionLabel}>
                          {opt.label}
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
                  placeholder="Или вставьте URL своей HD-обложки..."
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
                  <Text style={styles.inlineActionText}>📂</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* Primary Play / Resume CTA */}
          <TouchableOpacity
            style={styles.resumeBtn}
            onPress={() =>
              onPlayEpisode(anime, savedProgress ? savedProgress.episode : 1, totalEpisodes)
            }
          >
            <Text style={styles.resumeBtnText}>
              {savedProgress
                ? `▶ Продолжить: Серия ${savedProgress.episode} (${formatTime(
                    savedProgress.positionSec
                  )}) • ${savedProgress.preferredAudio}`
                : '▶ Смотреть с 1 серии (встроенный плеер без рекламы)'}
            </Text>
          </TouchableOpacity>

          {/* Description */}
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>Описание</Text>
            <Text style={styles.descriptionText}>{anime.descriptionRu}</Text>
          </View>

          {/* Episodes & Serverless Batch Season Importer */}
          <View style={styles.sectionCard}>
            <View style={styles.episodesHeaderWrap}>
              <View>
                <Text style={styles.sectionTitle}>Серии ({totalEpisodes})</Text>
                <Text style={styles.episodesHint}>
                  Без сервера: .mp4 / .m3u8 / YouTube + русские сабы .ass/.srt
                </Text>
              </View>

              <TouchableOpacity
                style={styles.batchImportToggleBtn}
                onPress={() => setShowBatchImporter((v) => !v)}
              >
                <Text style={styles.batchImportToggleText}>
                  📥 {showBatchImporter ? 'Скрыть импорт' : 'Импорт сезона'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Batch Importer Panel */}
            {showBatchImporter && (
              <View style={styles.importerBox}>
                <Text style={styles.importerTitle}>
                  Пакетное добавление серий без сервера
                </Text>
                <Text style={styles.importerHint}>
                  Загрузите весь сезон сразу (.m3u плейлист, список ссылок YouTube / .mp4 / .m3u8 по одной на строку или авто-шаблон по номеру серии). Сначала можно загрузить JP, а затем EN — дорожки объединятся!
                </Text>

                {/* Target Audio Selector */}
                <View style={styles.importerRow}>
                  <TouchableOpacity
                    style={[
                      styles.smallModeBtn,
                      importAudio === 'JP' && styles.smallModeBtnActive,
                    ]}
                    onPress={() => setImportAudio('JP')}
                  >
                    <Text style={styles.smallModeBtnText}>🇯🇵 В дорожку JP</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.smallModeBtn,
                      importAudio === 'EN' && styles.smallModeBtnActive,
                    ]}
                    onPress={() => setImportAudio('EN')}
                  >
                    <Text style={styles.smallModeBtnText}>🇬🇧 В дорожку EN</Text>
                  </TouchableOpacity>
                </View>

                {/* Import Mode Selector */}
                <View style={styles.importerRow}>
                  <TouchableOpacity
                    style={[
                      styles.smallModeBtn,
                      importMode === 'list' && styles.smallModeBtnActive,
                    ]}
                    onPress={() => setImportMode('list')}
                  >
                    <Text style={styles.smallModeBtnText}>📋 Список / .M3U / YouTube</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.smallModeBtn,
                      importMode === 'template' && styles.smallModeBtnActive,
                    ]}
                    onPress={() => setImportMode('template')}
                  >
                    <Text style={styles.smallModeBtnText}>⚙ Шаблон {'{ep}'} / {'{ep02}'}</Text>
                  </TouchableOpacity>
                </View>

                {importMode === 'list' ? (
                  <>
                    <View style={styles.importerRow}>
                      <TouchableOpacity
                        style={styles.pickM3uBtn}
                        onPress={handlePickPlaylistFile}
                      >
                        <Text style={styles.pickM3uBtnText}>
                          📂 Выбрать файл .m3u / .txt с телефона
                        </Text>
                      </TouchableOpacity>
                      <View style={styles.startEpBox}>
                        <Text style={styles.startEpLabel}>С серии:</Text>
                        <TextInput
                          value={startEpInput}
                          onChangeText={setStartEpInput}
                          keyboardType="numeric"
                          style={styles.startEpInput}
                        />
                      </View>
                    </View>

                    <TextInput
                      value={playlistText}
                      onChangeText={setPlaylistText}
                      multiline
                      placeholder={
                        'Вставьте ссылки (по одной на строку или #EXTM3U):\nhttps://youtu.be/xxxx\nhttps://.../ep2.mp4\nhttps://.../ep3.m3u8'
                      }
                      placeholderTextColor={COLORS.textMuted}
                      style={styles.multilineInput}
                      autoCapitalize="none"
                    />
                  </>
                ) : (
                  <>
                    <TextInput
                      value={templateVideoUrl}
                      onChangeText={setTemplateVideoUrl}
                      placeholder="Видео шаблон: https://.../Ep_{ep02}_1080p.mp4"
                      placeholderTextColor={COLORS.textMuted}
                      style={[styles.inlineInput, { marginBottom: 8 }]}
                      autoCapitalize="none"
                    />
                    <TextInput
                      value={templateSubUrl}
                      onChangeText={setTemplateSubUrl}
                      placeholder="RU Сабы шаблон (необязательно): https://.../Ep_{ep02}_ru.ass"
                      placeholderTextColor={COLORS.textMuted}
                      style={[styles.inlineInput, { marginBottom: 8 }]}
                      autoCapitalize="none"
                    />
                    <View style={styles.importerRow}>
                      <View style={styles.startEpBox}>
                        <Text style={styles.startEpLabel}>С серии:</Text>
                        <TextInput
                          value={templateFromEp}
                          onChangeText={setTemplateFromEp}
                          keyboardType="numeric"
                          style={styles.startEpInput}
                        />
                      </View>
                      <View style={styles.startEpBox}>
                        <Text style={styles.startEpLabel}>По серию:</Text>
                        <TextInput
                          value={templateToEp}
                          onChangeText={setTemplateToEp}
                          keyboardType="numeric"
                          style={styles.startEpInput}
                        />
                      </View>
                    </View>
                  </>
                )}

                <Text style={styles.previewCountText}>
                  Распознано серий к импорту: {previewParsedList.length}
                </Text>

                {importStatusMsg ? (
                  <Text style={styles.importStatusText}>{importStatusMsg}</Text>
                ) : null}

                <View style={styles.importerActionsRow}>
                  <TouchableOpacity
                    style={styles.applyBatchBtn}
                    onPress={handleRunBatchImport}
                  >
                    <Text style={styles.applyBatchBtnText}>
                      Сохранить в сезон ({previewParsedList.length} эп.)
                    </Text>
                  </TouchableOpacity>

                  {customEpisodeCountForAnime > 0 && (
                    <TouchableOpacity
                      style={styles.clearSeasonBtn}
                      onPress={() => {
                        onClearSeasonLinks(anime.malId);
                        setImportStatusMsg('Ссылки этого сезона очищены.');
                      }}
                    >
                      <Text style={styles.clearSeasonBtnText}>
                        Очистить ({customEpisodeCountForAnime})
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            )}

            {/* Episode Grid */}
            <View style={styles.episodeGrid}>
              {episodeNumbers.map((epNum) => {
                const srvEp = serverEpisodes[epNum];
                const customEp = customLinks[makeEpisodeKey(anime.malId, epNum)];
                const hasCustom = Boolean(customEp);
                const isLastWatched = savedProgress?.episode === epNum;
                const customAudioLabel = customEp
                  ? Object.keys(customEp.tracks || {}).join('/')
                  : '';

                return (
                  <TouchableOpacity
                    key={epNum}
                    style={[
                      styles.epButton,
                      (srvEp || hasCustom) && styles.epButtonReady,
                      isLastWatched && styles.epButtonWatched,
                    ]}
                    onPress={() => onPlayEpisode(anime, epNum, totalEpisodes)}
                  >
                    <Text style={styles.epNumText}>{epNum}</Text>
                    {srvEp ? (
                      <Text style={styles.epTagServer}>
                        {srvEp.audioTracks.join('/')}
                        {srvEp.hasRuSub ? ' • RU' : ''}
                      </Text>
                    ) : hasCustom ? (
                      <Text style={styles.epTagCustom}>
                        {customEp.sourceLabel === 'YouTube 1080p' ||
                        customEp.sourceLabel === 'YouTube'
                          ? `YT • ${customAudioLabel}`
                          : `${customAudioLabel || 'Ссылка'}`}
                      </Text>
                    ) : isLastWatched ? (
                      <Text style={styles.epTagWatched}>Просмотр</Text>
                    ) : null}
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        </ScrollView>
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
    paddingTop: Platform.OS === 'ios' ? 48 : 16,
    paddingBottom: 12,
    paddingHorizontal: 14,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  closeBtn: {
    backgroundColor: COLORS.surfaceElevated,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  closeBtnText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  headerTitle: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '700',
  },
  favBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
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
    paddingBottom: 36,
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
});
