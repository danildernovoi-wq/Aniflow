import { AnimeItem } from '../types/anime';

export type SeasonKey = 'winter' | 'spring' | 'summer' | 'fall';

export interface ScheduleEntry {
  malId: string;
  titleRu: string;
  titleEn: string;
  posterUrl: string;
  score: number;
  kind: string;
  year: number | null;
  episode: number;
  airAtMs: number;
  weekdayIdx: number; // 0 = Mon, 1 = Tue, ..., 6 = Sun
  timeLabel: string; // HH:MM
  dateLabel: string; // DD.MM
}

const SHIKI_HOSTS = ['https://shikimori.io', 'https://shikimori.one'] as const;
const ANILIST_GQL = 'https://graphql.anilist.co';

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 5500
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeUrl(url?: string | null, baseHost = 'https://shikimori.io'): string {
  if (!url) return '';
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('/')) return `${baseHost}${url}`;
  return url;
}

function toMonBasedWeekday(jsDay: number): number {
  return (jsDay + 6) % 7;
}

function formatHHMM(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function formatDDMM(date: Date): string {
  const d = String(date.getDate()).padStart(2, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${d}.${m}`;
}

function mapShikiRestAnime(raw: any, baseHost: string): AnimeItem {
  const malId = String(raw?.id || raw?.malId || '');
  const img = raw?.image || {};
  const poster = normalizeUrl(img.original || img.preview || img.x96, baseHost);
  const compact = normalizeUrl(img.preview || img.original || img.x96, baseHost);
  const airedOn = raw?.aired_on ? String(raw.aired_on) : '';
  const yearMatch = airedOn.match(/^(\d{4})/);
  return {
    id: malId,
    malId,
    titleRu: raw?.russian || raw?.name || `Аниме #${malId}`,
    titleEn: raw?.name || '',
    titleJp: '',
    titleRomaji: raw?.name || '',
    posterUrl: poster,
    posterShikimoriHd: poster,
    posterCompact: compact,
    score: Number(raw?.score || 0) || 0,
    year: yearMatch ? Number(yearMatch[1]) : null,
    kind: String(raw?.kind || 'tv').toLowerCase(),
    status: String(raw?.status || 'released').toLowerCase(),
    episodesTotal: Number(raw?.episodes || 0) || 0,
    episodesAired: Number(raw?.episodes_aired || 0) || 0,
    descriptionRu: '',
    genres: [],
  };
}

let calendarCache: { ts: number; data: ScheduleEntry[] } | null = null;
const CALENDAR_TTL_MS = 10 * 60 * 1000;

export async function fetchWeeklySchedule(): Promise<ScheduleEntry[]> {
  if (calendarCache && Date.now() - calendarCache.ts < CALENDAR_TTL_MS) {
    return calendarCache.data;
  }

  for (const host of SHIKI_HOSTS) {
    try {
      const res = await fetchWithTimeout(
        `${host}/api/calendar`,
        { headers: { Accept: 'application/json' } },
        5000
      );
      if (!res.ok) continue;
      const list = await res.json();
      if (!Array.isArray(list) || !list.length) continue;

      const entries: ScheduleEntry[] = [];
      for (const row of list) {
        const a = row?.anime;
        if (!a?.id || !row?.next_episode_at) continue;
        const dt = new Date(row.next_episode_at);
        const ms = dt.getTime();
        if (!Number.isFinite(ms)) continue;
        const poster = normalizeUrl(
          a.image?.original || a.image?.preview || a.image?.x96,
          host
        );
        const airedOn = a?.aired_on ? String(a.aired_on) : '';
        const yMatch = airedOn.match(/^(\d{4})/);
        entries.push({
          malId: String(a.id),
          titleRu: a.russian || a.name || `Аниме #${a.id}`,
          titleEn: a.name || '',
          posterUrl: poster,
          score: Number(a.score || 0) || 0,
          kind: String(a.kind || 'tv').toLowerCase(),
          year: yMatch ? Number(yMatch[1]) : null,
          episode: Number(row.next_episode || 0) || 1,
          airAtMs: ms,
          weekdayIdx: toMonBasedWeekday(dt.getDay()),
          timeLabel: formatHHMM(dt),
          dateLabel: formatDDMM(dt),
        });
      }

      if (entries.length > 0) {
        entries.sort((x, y) => x.airAtMs - y.airAtMs);
        calendarCache = { ts: Date.now(), data: entries };
        return entries;
      }
    } catch {}
  }

  // Fallback: AniList airingSchedules (next 7 days)
  try {
    const nowSec = Math.floor(Date.now() / 1000) - 12 * 3600;
    const endSec = nowSec + 7 * 24 * 3600;
    const query = `
      query($start: Int, $end: Int) {
        Page(page: 1, perPage: 50) {
          airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: [TIME]) {
            episode
            airingAt
            media {
              idMal
              title { english romaji }
              coverImage { large extraLarge }
              averageScore
              format
              seasonYear
              isAdult
            }
          }
        }
      }
    `;
    const res = await fetchWithTimeout(
      ANILIST_GQL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { start: nowSec, end: endSec } }),
      },
      6000
    );
    if (res.ok) {
      const json = await res.json();
      const rows = json?.data?.Page?.airingSchedules;
      if (Array.isArray(rows) && rows.length > 0) {
        const entries: ScheduleEntry[] = [];
        for (const r of rows) {
          const m = r?.media;
          if (!m?.idMal || m.isAdult || !r?.airingAt) continue;
          const dt = new Date(r.airingAt * 1000);
          entries.push({
            malId: String(m.idMal),
            titleRu: m.title?.english || m.title?.romaji || `Аниме #${m.idMal}`,
            titleEn: m.title?.romaji || m.title?.english || '',
            posterUrl: m.coverImage?.extraLarge || m.coverImage?.large || '',
            score: m.averageScore ? Number((m.averageScore / 10).toFixed(1)) : 0,
            kind: String(m.format || 'tv').toLowerCase(),
            year: m.seasonYear || null,
            episode: Number(r.episode || 1),
            airAtMs: dt.getTime(),
            weekdayIdx: toMonBasedWeekday(dt.getDay()),
            timeLabel: formatHHMM(dt),
            dateLabel: formatDDMM(dt),
          });
        }
        if (entries.length > 0) {
          calendarCache = { ts: Date.now(), data: entries };
          return entries;
        }
      }
    }
  } catch {}

  return [];
}

const similarCache = new Map<string, { ts: number; data: AnimeItem[] }>();
const SIMILAR_TTL_MS = 30 * 60 * 1000;

export async function fetchSimilarAnime(malId: string, limit = 14): Promise<AnimeItem[]> {
  const key = String(malId || '').trim();
  if (!key || key.startsWith('yani:')) return [];
  const cached = similarCache.get(key);
  if (cached && Date.now() - cached.ts < SIMILAR_TTL_MS) {
    return cached.data;
  }

  for (const host of SHIKI_HOSTS) {
    try {
      const res = await fetchWithTimeout(
        `${host}/api/animes/${encodeURIComponent(key)}/similar`,
        { headers: { Accept: 'application/json' } },
        5000
      );
      if (!res.ok) continue;
      const list = await res.json();
      if (!Array.isArray(list) || !list.length) continue;
      const items = list
        .filter((x: any) => x?.id)
        .slice(0, limit)
        .map((x: any) => mapShikiRestAnime(x, host));
      if (items.length > 0) {
        similarCache.set(key, { ts: Date.now(), data: items });
        return items;
      }
    } catch {}
  }

  // Fallback: AniList recommendations
  try {
    const numId = Number(key);
    if (!Number.isInteger(numId) || numId <= 0) return [];
    const query = `
      query($malId: Int) {
        Media(idMal: $malId, type: ANIME) {
          recommendations(perPage: 14, sort: [RATING_DESC]) {
            nodes {
              mediaRecommendation {
                idMal
                title { english romaji native }
                coverImage { extraLarge large }
                averageScore
                seasonYear
                format
                status
                episodes
              }
            }
          }
        }
      }
    `;
    const res = await fetchWithTimeout(
      ANILIST_GQL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { malId: numId } }),
      },
      6000
    );
    if (res.ok) {
      const json = await res.json();
      const nodes = json?.data?.Media?.recommendations?.nodes;
      if (Array.isArray(nodes)) {
        const items: AnimeItem[] = [];
        for (const n of nodes) {
          const m = n?.mediaRecommendation;
          if (!m?.idMal) continue;
          const poster = m.coverImage?.extraLarge || m.coverImage?.large || '';
          items.push({
            id: String(m.idMal),
            malId: String(m.idMal),
            titleRu: m.title?.english || m.title?.romaji || `Аниме #${m.idMal}`,
            titleEn: m.title?.english || m.title?.romaji || '',
            titleJp: m.title?.native || '',
            titleRomaji: m.title?.romaji || '',
            posterUrl: poster,
            posterAnilistUhd: poster,
            posterShikimoriHd: m.coverImage?.large || poster,
            posterCompact: m.coverImage?.large || poster,
            score: m.averageScore ? Number((m.averageScore / 10).toFixed(1)) : 0,
            year: m.seasonYear || null,
            kind: String(m.format || 'tv').toLowerCase(),
            status: String(m.status || 'released').toLowerCase(),
            episodesTotal: Number(m.episodes || 0) || 0,
            episodesAired: Number(m.episodes || 0) || 0,
            descriptionRu: '',
            genres: [],
          });
        }
        if (items.length > 0) {
          similarCache.set(key, { ts: Date.now(), data: items });
          return items;
        }
      }
    }
  } catch {}

  return [];
}

export async function fetchSeasonalAnime(params: {
  season: SeasonKey;
  year: number;
  page?: number;
  limit?: number;
}): Promise<AnimeItem[]> {
  const { season, year, page = 1, limit = 24 } = params;
  const seasonStr = `${season}_${year}`;

  const query = `
    query($page: Int, $limit: Int, $season: String) {
      animes(page: $page, limit: $limit, order: popularity, season: $season) {
        id
        malId
        name
        russian
        score
        kind
        status
        episodes
        episodesAired
        airedOn { year }
        poster { originalUrl main2xUrl mainUrl }
      }
    }
  `;

  for (const host of SHIKI_HOSTS) {
    try {
      const res = await fetchWithTimeout(
        `${host}/api/graphql`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables: { page, limit, season: seasonStr } }),
        },
        5500
      );
      if (!res.ok) continue;
      const json = await res.json();
      const list = json?.data?.animes;
      if (!Array.isArray(list) || !list.length) continue;

      return list.map((node: any): AnimeItem => {
        const malId = String(node.malId || node.id);
        const orig = normalizeUrl(node.poster?.originalUrl, host);
        const main2x = normalizeUrl(node.poster?.main2xUrl, host);
        const main1x = normalizeUrl(node.poster?.mainUrl, host);
        return {
          id: malId,
          malId,
          titleRu: node.russian || node.name || `Аниме #${malId}`,
          titleEn: node.name || '',
          titleJp: '',
          titleRomaji: node.name || '',
          posterUrl: orig || main2x || main1x,
          posterShikimoriHd: orig || main2x || main1x,
          posterCompact: main2x || main1x || orig,
          score: Number(node.score || 0) || 0,
          year: Number(node.airedOn?.year || year) || year,
          kind: String(node.kind || 'tv').toLowerCase(),
          status: String(node.status || 'released').toLowerCase(),
          episodesTotal: Number(node.episodes || 0) || 0,
          episodesAired: Number(node.episodesAired || 0) || 0,
          descriptionRu: '',
          genres: [],
        };
      });
    } catch {}
  }

  // Fallback: AniList seasonal query
  try {
    const aniSeason = season.toUpperCase();
    const aniQuery = `
      query($page: Int, $perPage: Int, $season: MediaSeason, $year: Int) {
        Page(page: $page, perPage: $perPage) {
          media(type: ANIME, season: $season, seasonYear: $year, sort: [POPULARITY_DESC], isAdult: false) {
            idMal
            title { english romaji native }
            coverImage { extraLarge large }
            averageScore
            seasonYear
            format
            status
            episodes
          }
        }
      }
    `;
    const res = await fetchWithTimeout(
      ANILIST_GQL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: aniQuery,
          variables: { page, perPage: limit, season: aniSeason, year },
        }),
      },
      6000
    );
    if (res.ok) {
      const json = await res.json();
      const list = json?.data?.Page?.media;
      if (Array.isArray(list) && list.length > 0) {
        return list
          .filter((m: any) => m?.idMal)
          .map((m: any): AnimeItem => {
            const poster = m.coverImage?.extraLarge || m.coverImage?.large || '';
            return {
              id: String(m.idMal),
              malId: String(m.idMal),
              titleRu: m.title?.english || m.title?.romaji || `Аниме #${m.idMal}`,
              titleEn: m.title?.english || m.title?.romaji || '',
              titleJp: m.title?.native || '',
              titleRomaji: m.title?.romaji || '',
              posterUrl: poster,
              posterAnilistUhd: poster,
              posterShikimoriHd: m.coverImage?.large || poster,
              posterCompact: m.coverImage?.large || poster,
              score: m.averageScore ? Number((m.averageScore / 10).toFixed(1)) : 0,
              year: m.seasonYear || year,
              kind: String(m.format || 'tv').toLowerCase(),
              status: String(m.status || 'released').toLowerCase(),
              episodesTotal: Number(m.episodes || 0) || 0,
              episodesAired: Number(m.episodes || 0) || 0,
              descriptionRu: '',
              genres: [],
            };
          });
      }
    }
  } catch {}

  return [];
}
