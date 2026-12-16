import {
  EpisodeSource,
  ServerConfig,
  ServerEpisodeSummary,
} from '../types/anime';
import { makeEpisodeKey } from '../storage/appStorage';
import { BUILTIN_DEMO_RUSSIAN_ASS, detectSubtitleFormat } from '../utils/subtitles';

function mapSubtitleTracks(rawSubs: any, idPrefix: string) {
  if (!Array.isArray(rawSubs)) return [];
  return rawSubs.map((s: any, idx: number) => ({
    id: s.id || `${idPrefix}-${idx}`,
    lang: s.lang || 'ru',
    label: s.label || 'Русские субтитры',
    format:
      s.format === 'ass' || s.format === 'vtt' || s.format === 'srt'
        ? s.format
        : detectSubtitleFormat(s.url),
    url: s.url,
    headers: s.headers,
  }));
}

export interface ServerHealthResult {
  ok: boolean;
  message: string;
  animeIds: string[];
}

function buildAuthHeaders(config: ServerConfig): Record<string, string> {
  const headers: Record<string, string> = {};
  if (config.apiToken.trim()) {
    headers.Authorization = `Bearer ${config.apiToken.trim()}`;
  }
  return headers;
}

export function getBuiltinDemoSource(malId: string, episode: number): EpisodeSource {
  return {
    malId,
    episode,
    title: `Серия ${episode} • Демо 1080p`,
    isDemo: true,
    sourceLabel: 'Демо 1080p',
    tracks: {
      JP: [
        {
          quality: '1080p',
          url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
          type: 'mp4',
        },
      ],
      EN: [
        {
          quality: '1080p',
          url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4',
          type: 'mp4',
        },
      ],
    },
    subtitles: [
      {
        id: 'builtin-demo-ru-ass',
        lang: 'ru',
        label: 'Русские (.ass встроенные)',
        format: 'ass',
        rawContent: BUILTIN_DEMO_RUSSIAN_ASS,
      },
    ],
  };
}

export async function checkServerHealth(config: ServerConfig): Promise<ServerHealthResult> {
  const baseUrl = config.serverUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return {
      ok: false,
      message: 'URL сервера не указан. Доступен встроенный демо-плеер и свои ссылки.',
      animeIds: [],
    };
  }

  try {
    if (config.mode === 'manifest') {
      const res = await fetch(baseUrl, { headers: buildAuthHeaders(config) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = await res.json();
      const animeObj = manifest?.anime || {};
      const animeIds = Object.keys(animeObj).filter((k) => k !== 'demo');
      return {
        ok: true,
        message: `Манифест подключён • Тайтлов в базе: ${animeIds.length}`,
        animeIds,
      };
    }

    const res = await fetch(`${baseUrl}/api/health`, {
      headers: buildAuthHeaders(config),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const animeIds = Array.isArray(data?.animeIds) ? data.animeIds.map(String) : [];
    return {
      ok: true,
      message: `Подключено (${data?.service || 'AniFlow Server'}) • Тайтлов: ${animeIds.length}`,
      animeIds,
    };
  } catch (err: any) {
    return {
      ok: false,
      message: `Ошибка подключения: ${err?.message || 'сервер недоступен'}`,
      animeIds: [],
    };
  }
}

export async function fetchServerEpisodes(
  config: ServerConfig,
  malId: string
): Promise<ServerEpisodeSummary[]> {
  const baseUrl = config.serverUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) return [];

  try {
    if (config.mode === 'manifest') {
      const res = await fetch(baseUrl, { headers: buildAuthHeaders(config) });
      if (!res.ok) return [];
      const manifest = await res.json();
      const entry = manifest?.anime?.[malId];
      if (!entry?.episodes) return [];
      return Object.keys(entry.episodes)
        .sort((a, b) => Number(a) - Number(b))
        .map((epKey) => {
          const ep = entry.episodes[epKey];
          const tracks = ep.tracks || {};
          return {
            number: Number(epKey),
            title: ep.title || `Серия ${epKey}`,
            audioTracks: Object.keys(tracks),
            qualities: ['1080p'],
            hasRuSub: Array.isArray(ep.subtitles) && ep.subtitles.length > 0,
          };
        });
    }

    const res = await fetch(`${baseUrl}/api/anime/${encodeURIComponent(malId)}/episodes`, {
      headers: buildAuthHeaders(config),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.episodes) ? data.episodes : [];
  } catch {
    return [];
  }
}

export async function resolveEpisodeSource(
  config: ServerConfig,
  malId: string,
  episode: number,
  customLinks: Record<string, EpisodeSource>
): Promise<EpisodeSource | null> {
  // 1. User's custom saved stream URL for this anime + episode
  const custom = customLinks[makeEpisodeKey(malId, episode)];
  if (custom && Object.keys(custom.tracks || {}).length > 0) {
    return {
      ...custom,
      sourceLabel: custom.sourceLabel || 'Своя ссылка',
    };
  }

  // 2. User's connected server or static JSON manifest
  const baseUrl = config.serverUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) return null;

  try {
    if (config.mode === 'manifest') {
      const res = await fetch(baseUrl, { headers: buildAuthHeaders(config) });
      if (!res.ok) return null;
      const manifest = await res.json();
      const epData = manifest?.anime?.[malId]?.episodes?.[String(episode)];
      if (!epData) return null;
      return {
        malId,
        episode,
        title: epData.title || `Серия ${episode}`,
        tracks: epData.tracks || {},
        headers: epData.headers,
        subtitles: mapSubtitleTracks(epData.subtitles, 'sub'),
        sourceLabel: 'Ваш манифест',
      };
    }

    const res = await fetch(
      `${baseUrl}/api/anime/${encodeURIComponent(malId)}/episode/${episode}`,
      { headers: buildAuthHeaders(config) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.tracks || Object.keys(data.tracks).length === 0) return null;

    return {
      malId,
      episode,
      title: data.title || `Серия ${episode}`,
      tracks: data.tracks,
      headers: data.headers,
      subtitles: mapSubtitleTracks(data.subtitles, 'srv-sub'),
      sourceLabel: 'Ваш сервер',
    };
  } catch {
    return null;
  }
}
