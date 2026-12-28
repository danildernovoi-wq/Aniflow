import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AnimeItem,
  CoverQualityMode,
  EpisodeSource,
  SavedTrack,
  ServerConfig,
  SubtitleTrack,
  UpscaleMode,
  WatchProgress,
} from '../types/anime';
import { ParsedPlaylistEpisode } from '../utils/playlistParser';
import { detectSubtitleFormat } from '../utils/subtitles';

const KEYS = {
  SERVER_CONFIG: '@aniflow/server_config_v1',
  FAVORITES: '@aniflow/favorites_v1',
  WATCH_HISTORY: '@aniflow/watch_history_v1',
  WATCHED_IDS: '@aniflow/watched_ids_v1',
  SAVED_TRACKS: '@aniflow/saved_tracks_v1',
  SEEN_THEME_IDS: '@aniflow/seen_theme_ids_v1',
  USER_RATINGS: '@aniflow/user_ratings_v1',
  PREFERRED_AUDIO: '@aniflow/preferred_audio_v1',
  PREFERRED_RU_STUDIO: '@aniflow/preferred_ru_studio_v1',
  PREFERRED_JP_SOURCE: '@aniflow/preferred_jp_source_v1',
  PREFERRED_SUBS_ENABLED: '@aniflow/preferred_subs_enabled_v1',
  CUSTOM_LINKS: '@aniflow/custom_episode_links_v1',
  COVER_QUALITY_MODE: '@aniflow/cover_quality_mode_v1',
  CUSTOM_COVERS: '@aniflow/custom_covers_v1',
  SUBTITLE_OFFSETS: '@aniflow/subtitle_offsets_v1',
  SEARCH_HISTORY: '@aniflow/search_history_v1',
  CATALOG_CACHE_PREFIX: '@aniflow/catalog_cache_v1_',
};

export const DEFAULT_SERVER_CONFIG: ServerConfig = {
  mode: 'server',
  serverUrl: '',
  apiToken: '',
  openSubtitlesApiKey: '',
  aiTranslateApiKey: '',
  animeonAccessToken: '',
  animeonLoggedIn: false,
  animeonUserLabel: '',
  upscaleMode: 'eco',
  skipFillers: false,
};

export async function loadServerConfig(): Promise<ServerConfig> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.SERVER_CONFIG);
    if (!raw) return DEFAULT_SERVER_CONFIG;
    const parsed = JSON.parse(raw) || {};
    const mode: UpscaleMode =
      parsed.upscaleMode === 'off' || parsed.upscaleMode === 'max' || parsed.upscaleMode === 'eco'
        ? parsed.upscaleMode
        : 'eco';
    return {
      ...DEFAULT_SERVER_CONFIG,
      ...parsed,
      upscaleMode: mode,
      skipFillers: Boolean(parsed.skipFillers),
    };
  } catch {
    return DEFAULT_SERVER_CONFIG;
  }
}

export async function saveServerConfig(config: ServerConfig): Promise<void> {
  const mode: UpscaleMode =
    config.upscaleMode === 'off' || config.upscaleMode === 'max' || config.upscaleMode === 'eco'
      ? config.upscaleMode
      : 'eco';
  const cleaned: ServerConfig = {
    mode: config.mode,
    serverUrl: config.serverUrl.trim().replace(/\/+$/, ''),
    apiToken: config.apiToken.trim(),
    openSubtitlesApiKey: (config.openSubtitlesApiKey || '').trim(),
    aiTranslateApiKey: (config.aiTranslateApiKey || '').trim(),
    animeonAccessToken: (config.animeonAccessToken || '').trim(),
    animeonLoggedIn: Boolean(config.animeonLoggedIn),
    animeonUserLabel: String(config.animeonUserLabel || ''),
    upscaleMode: mode,
    skipFillers: Boolean(config.skipFillers),
  };
  await AsyncStorage.setItem(KEYS.SERVER_CONFIG, JSON.stringify(cleaned));
}

export async function loadCoverQualityMode(): Promise<CoverQualityMode> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.COVER_QUALITY_MODE);
    if (raw === 'anilist_uhd' || raw === 'shikimori_hd' || raw === 'compact') {
      return raw;
    }
    return 'anilist_uhd';
  } catch {
    return 'anilist_uhd';
  }
}

export async function saveCoverQualityMode(mode: CoverQualityMode): Promise<void> {
  await AsyncStorage.setItem(KEYS.COVER_QUALITY_MODE, mode);
}

export async function loadCustomCovers(): Promise<Record<string, string>> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.CUSTOM_COVERS);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

export async function saveCustomCover(
  malId: string,
  coverUrl: string | null
): Promise<Record<string, string>> {
  const all = await loadCustomCovers();
  if (!coverUrl) {
    delete all[malId];
  } else {
    all[malId] = coverUrl;
  }
  await AsyncStorage.setItem(KEYS.CUSTOM_COVERS, JSON.stringify(all));
  return all;
}

export async function loadFavorites(): Promise<AnimeItem[]> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.FAVORITES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveFavorites(items: AnimeItem[]): Promise<void> {
  await AsyncStorage.setItem(KEYS.FAVORITES, JSON.stringify(items));
}

export async function loadWatchHistory(): Promise<Record<string, WatchProgress>> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.WATCH_HISTORY);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

export async function saveWatchProgressEntry(
  entry: WatchProgress
): Promise<Record<string, WatchProgress>> {
  const history = await loadWatchHistory();
  history[entry.malId] = entry;
  await AsyncStorage.setItem(KEYS.WATCH_HISTORY, JSON.stringify(history));
  return history;
}

export async function removeWatchHistoryEntry(
  malId: string
): Promise<Record<string, WatchProgress>> {
  const history = await loadWatchHistory();
  const target = history[malId];
  if (target?.franchiseKey) {
    for (const key of Object.keys(history)) {
      if (history[key]?.franchiseKey === target.franchiseKey) {
        delete history[key];
      }
    }
  } else {
    delete history[malId];
  }
  await AsyncStorage.setItem(KEYS.WATCH_HISTORY, JSON.stringify(history));
  return history;
}

export async function clearWatchHistory(): Promise<Record<string, WatchProgress>> {
  await AsyncStorage.setItem(KEYS.WATCH_HISTORY, JSON.stringify({}));
  return {};
}

export function makeEpisodeKey(malId: string, episode: number): string {
  return `${malId}:${episode}`;
}

export async function loadCustomEpisodeLinks(): Promise<Record<string, EpisodeSource>> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.CUSTOM_LINKS);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

export async function saveCustomEpisodeLink(
  source: EpisodeSource
): Promise<Record<string, EpisodeSource>> {
  const all = await loadCustomEpisodeLinks();
  all[makeEpisodeKey(source.malId, source.episode)] = source;
  await AsyncStorage.setItem(KEYS.CUSTOM_LINKS, JSON.stringify(all));
  return all;
}

export async function saveCustomEpisodeLinksBatch(params: {
  malId: string;
  animeTitle: string;
  episodes: ParsedPlaylistEpisode[];
  targetAudio: 'JP' | 'EN';
}): Promise<Record<string, EpisodeSource>> {
  const all = await loadCustomEpisodeLinks();

  for (const item of params.episodes) {
    const key = makeEpisodeKey(params.malId, item.episode);
    const existing = all[key];
    const prevTracks = existing?.tracks ? { ...existing.tracks } : {};
    const prevSubs: SubtitleTrack[] = Array.isArray(existing?.subtitles)
      ? [...existing.subtitles]
      : [];

    const prevTargetVariant = prevTracks[params.targetAudio]?.[0];
    prevTracks[params.targetAudio] = [
      {
        quality: '1080p',
        url: item.url,
        type: item.streamKind,
        ...(prevTargetVariant?.url === item.url && prevTargetVariant?.headers
          ? { headers: prevTargetVariant.headers }
          : {}),
      },
    ];

    if (item.subtitleUrl) {
      const subFormat = detectSubtitleFormat(item.subtitleUrl);
      const subId = `batch-sub-${item.episode}`;
      const filteredSubs = prevSubs.filter((s) => s.id !== subId);
      filteredSubs.unshift({
        id: subId,
        lang: 'ru',
        label: `Русские (.${subFormat})`,
        format: subFormat,
        url: item.subtitleUrl,
      });
      all[key] = {
        malId: params.malId,
        episode: item.episode,
        title: item.title || `${params.animeTitle} — Серия ${item.episode}`,
        tracks: prevTracks,
        subtitles: filteredSubs,
        headers: existing?.headers,
        sourceLabel:
          item.streamKind === 'youtube'
            ? 'YouTube 1080p'
            : item.streamKind === 'embed'
            ? 'Веб-плеер'
            : 'Плейлист',
      };
    } else {
      all[key] = {
        malId: params.malId,
        episode: item.episode,
        title: item.title || `${params.animeTitle} — Серия ${item.episode}`,
        tracks: prevTracks,
        subtitles: prevSubs,
        headers: existing?.headers,
        sourceLabel:
          item.streamKind === 'youtube'
            ? 'YouTube 1080p'
            : item.streamKind === 'embed'
            ? 'Веб-плеер'
            : 'Плейлист',
      };
    }
  }

  await AsyncStorage.setItem(KEYS.CUSTOM_LINKS, JSON.stringify(all));
  return all;
}

export async function clearCustomSeasonLinks(
  malId: string
): Promise<Record<string, EpisodeSource>> {
  const all = await loadCustomEpisodeLinks();
  const prefix = `${malId}:`;
  for (const key of Object.keys(all)) {
    if (key.startsWith(prefix)) {
      delete all[key];
    }
  }
  await AsyncStorage.setItem(KEYS.CUSTOM_LINKS, JSON.stringify(all));
  return all;
}

export async function loadSubtitleOffsets(): Promise<Record<string, number>> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.SUBTITLE_OFFSETS);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

export async function getSubtitleOffsetForAudio(
  malId: string,
  audioKey: string
): Promise<number | null> {
  const all = await loadSubtitleOffsets();
  const key = `${malId}:${audioKey}`;
  return typeof all[key] === 'number' && Number.isFinite(all[key]) ? all[key] : null;
}

export async function saveSubtitleOffsetForAudio(
  malId: string,
  audioKey: string,
  offsetSec: number
): Promise<void> {
  const all = await loadSubtitleOffsets();
  all[`${malId}:${audioKey}`] = Number(offsetSec.toFixed(1));
  await AsyncStorage.setItem(KEYS.SUBTITLE_OFFSETS, JSON.stringify(all));
}

export async function loadSearchHistory(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.SEARCH_HISTORY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function addSearchHistoryEntry(query: string): Promise<string[]> {
  const clean = query.trim();
  if (clean.length < 2) return loadSearchHistory();
  const existing = await loadSearchHistory();
  const lower = clean.toLowerCase();
  const next = [clean, ...existing.filter((item) => item.toLowerCase() !== lower)].slice(0, 12);
  await AsyncStorage.setItem(KEYS.SEARCH_HISTORY, JSON.stringify(next));
  return next;
}

export async function removeSearchHistoryEntry(query: string): Promise<string[]> {
  const existing = await loadSearchHistory();
  const lower = query.trim().toLowerCase();
  const next = existing.filter((item) => item.toLowerCase() !== lower);
  await AsyncStorage.setItem(KEYS.SEARCH_HISTORY, JSON.stringify(next));
  return next;
}

export async function clearSearchHistory(): Promise<string[]> {
  await AsyncStorage.setItem(KEYS.SEARCH_HISTORY, JSON.stringify([]));
  return [];
}

export async function loadWatchedIds(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.WATCHED_IDS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveWatchedIds(ids: string[]): Promise<void> {
  await AsyncStorage.setItem(KEYS.WATCHED_IDS, JSON.stringify(ids));
}

const memPreferredAudio = new Map<string, string>();
const memPreferredRuStudio = new Map<string, string>();
const memPreferredJpSource = new Map<string, 'anikoto' | 'cvh' | 'animeon'>();
const memPreferredSubsEnabled = new Map<string, boolean>();

export async function getPreferredJpSourceForAnime(
  malId: string
): Promise<'anikoto' | 'cvh' | 'animeon' | null> {
  if (memPreferredJpSource.has(malId)) {
    return memPreferredJpSource.get(malId) || null;
  }
  try {
    const raw = await AsyncStorage.getItem(KEYS.PREFERRED_JP_SOURCE);
    if (!raw) return null;
    const map = JSON.parse(raw) || {};
    const val = map[malId];
    if (val === 'anikoto' || val === 'cvh' || val === 'animeon') {
      memPreferredJpSource.set(malId, val);
      return val;
    }
    return null;
  } catch {
    return null;
  }
}

export async function savePreferredJpSourceForAnime(
  malId: string,
  src: 'anikoto' | 'cvh' | 'animeon'
): Promise<void> {
  memPreferredJpSource.set(malId, src);
  try {
    const raw = await AsyncStorage.getItem(KEYS.PREFERRED_JP_SOURCE);
    const map = raw ? JSON.parse(raw) || {} : {};
    map[malId] = src;
    await AsyncStorage.setItem(KEYS.PREFERRED_JP_SOURCE, JSON.stringify(map));
  } catch {
    // Ignore storage error
  }
}

export async function getPreferredAudioForAnime(malId: string): Promise<string | null> {
  if (memPreferredAudio.has(malId)) {
    return memPreferredAudio.get(malId) || null;
  }
  try {
    const raw = await AsyncStorage.getItem(KEYS.PREFERRED_AUDIO);
    if (!raw) return null;
    const map = JSON.parse(raw) || {};
    const val = typeof map[malId] === 'string' ? map[malId] : null;
    if (val) memPreferredAudio.set(malId, val);
    return val;
  } catch {
    return null;
  }
}

export async function savePreferredAudioForAnime(
  malId: string,
  audioKey: string
): Promise<void> {
  memPreferredAudio.set(malId, audioKey);
  try {
    const raw = await AsyncStorage.getItem(KEYS.PREFERRED_AUDIO);
    const map = raw ? JSON.parse(raw) || {} : {};
    map[malId] = audioKey;
    await AsyncStorage.setItem(KEYS.PREFERRED_AUDIO, JSON.stringify(map));
  } catch {
    // Ignore storage error
  }
}

export async function getPreferredRuStudioForAnime(malId: string): Promise<string | null> {
  if (memPreferredRuStudio.has(malId)) {
    return memPreferredRuStudio.get(malId) || null;
  }
  try {
    const raw = await AsyncStorage.getItem(KEYS.PREFERRED_RU_STUDIO);
    if (!raw) return null;
    const map = JSON.parse(raw) || {};
    const val = typeof map[malId] === 'string' ? map[malId] : null;
    if (val) memPreferredRuStudio.set(malId, val);
    return val;
  } catch {
    return null;
  }
}

export async function savePreferredRuStudioForAnime(
  malId: string,
  studio: string
): Promise<void> {
  memPreferredRuStudio.set(malId, studio);
  try {
    const raw = await AsyncStorage.getItem(KEYS.PREFERRED_RU_STUDIO);
    const map = raw ? JSON.parse(raw) || {} : {};
    map[malId] = studio;
    await AsyncStorage.setItem(KEYS.PREFERRED_RU_STUDIO, JSON.stringify(map));
  } catch {
    // Ignore storage error
  }
}

export async function getPreferredSubtitlesEnabledForAnime(
  malId: string
): Promise<boolean | null> {
  if (memPreferredSubsEnabled.has(malId)) {
    return memPreferredSubsEnabled.get(malId) ?? null;
  }
  try {
    const raw = await AsyncStorage.getItem(KEYS.PREFERRED_SUBS_ENABLED);
    if (!raw) return null;
    const map = JSON.parse(raw) || {};
    const val = typeof map[malId] === 'boolean' ? map[malId] : null;
    if (val !== null) memPreferredSubsEnabled.set(malId, val);
    return val;
  } catch {
    return null;
  }
}

export async function savePreferredSubtitlesEnabledForAnime(
  malId: string,
  enabled: boolean
): Promise<void> {
  memPreferredSubsEnabled.set(malId, Boolean(enabled));
  try {
    const raw = await AsyncStorage.getItem(KEYS.PREFERRED_SUBS_ENABLED);
    const map = raw ? JSON.parse(raw) || {} : {};
    map[malId] = Boolean(enabled);
    await AsyncStorage.setItem(KEYS.PREFERRED_SUBS_ENABLED, JSON.stringify(map));
  } catch {
    // Ignore storage error
  }
}

export async function loadUserRatings(): Promise<Record<string, number>> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.USER_RATINGS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveUserRating(
  malId: string,
  rating: number | null
): Promise<Record<string, number>> {
  const all = await loadUserRatings();
  if (rating === null || !Number.isFinite(rating)) {
    delete all[malId];
  } else {
    all[malId] = Math.min(10, Math.max(1, Math.round(rating)));
  }
  await AsyncStorage.setItem(KEYS.USER_RATINGS, JSON.stringify(all));
  return all;
}

export interface CachedCatalogPage {
  items: AnimeItem[];
  sourceLabel: string;
  updatedAt: number;
}

export async function loadCatalogCache(filterKey: string): Promise<CachedCatalogPage | null> {
  try {
    const raw = await AsyncStorage.getItem(`${KEYS.CATALOG_CACHE_PREFIX}${filterKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
      return {
        items: parsed.items as AnimeItem[],
        sourceLabel: String(parsed.sourceLabel || ''),
        updatedAt: Number(parsed.updatedAt || 0),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCatalogCache(
  filterKey: string,
  items: AnimeItem[],
  sourceLabel: string
): Promise<void> {
  try {
    const payload: CachedCatalogPage = {
      items: items.slice(0, 24),
      sourceLabel,
      updatedAt: Date.now(),
    };
    await AsyncStorage.setItem(
      `${KEYS.CATALOG_CACHE_PREFIX}${filterKey}`,
      JSON.stringify(payload)
    );
  } catch {
    // Non-fatal storage error
  }
}

export async function loadSavedTracks(): Promise<SavedTrack[]> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.SAVED_TRACKS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedTrack[]) : [];
  } catch {
    return [];
  }
}

export async function saveSavedTracks(tracks: SavedTrack[]): Promise<void> {
  await AsyncStorage.setItem(KEYS.SAVED_TRACKS, JSON.stringify(tracks));
}

export async function toggleSavedTrack(track: SavedTrack): Promise<SavedTrack[]> {
  const list = await loadSavedTracks();
  const exists = list.some((t) => t.id === track.id);
  const next = exists ? list.filter((t) => t.id !== track.id) : [track, ...list];
  await saveSavedTracks(next);
  return next;
}

export async function loadSeenThemeIds(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.SEEN_THEME_IDS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function markThemeIdSeen(themeId: string): Promise<string[]> {
  const list = await loadSeenThemeIds();
  if (list.includes(themeId)) return list;
  const next = [themeId, ...list].slice(0, 400);
  await AsyncStorage.setItem(KEYS.SEEN_THEME_IDS, JSON.stringify(next));
  return next;
}
