import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AnimeItem,
  CoverQualityMode,
  EpisodeSource,
  ServerConfig,
  SubtitleTrack,
  WatchProgress,
} from '../types/anime';
import { ParsedPlaylistEpisode } from '../utils/playlistParser';
import { detectSubtitleFormat } from '../utils/subtitles';

const KEYS = {
  SERVER_CONFIG: '@aniflow/server_config_v1',
  FAVORITES: '@aniflow/favorites_v1',
  WATCH_HISTORY: '@aniflow/watch_history_v1',
  CUSTOM_LINKS: '@aniflow/custom_episode_links_v1',
  COVER_QUALITY_MODE: '@aniflow/cover_quality_mode_v1',
  CUSTOM_COVERS: '@aniflow/custom_covers_v1',
};

export const DEFAULT_SERVER_CONFIG: ServerConfig = {
  mode: 'server',
  serverUrl: '',
  apiToken: '',
  openSubtitlesApiKey: '',
};

export async function loadServerConfig(): Promise<ServerConfig> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.SERVER_CONFIG);
    if (!raw) return DEFAULT_SERVER_CONFIG;
    return { ...DEFAULT_SERVER_CONFIG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SERVER_CONFIG;
  }
}

export async function saveServerConfig(config: ServerConfig): Promise<void> {
  const cleaned: ServerConfig = {
    mode: config.mode,
    serverUrl: config.serverUrl.trim().replace(/\/+$/, ''),
    apiToken: config.apiToken.trim(),
    openSubtitlesApiKey: (config.openSubtitlesApiKey || '').trim(),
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
