import { AnimeItem } from '../types/anime';
import { AdvancedSearchFilters, fetchAnimeCatalog } from './catalog';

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
  dateKey: string; // YYYY-MM-DD (local time)
  dayShortDate: string; // e.g. "1 янв"
  timeLabel: string; // HH:MM
  dateLabel: string; // DD.MM
}

const MONTHS_SHORT_RU = [
  'янв',
  'фев',
  'мар',
  'апр',
  'май',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
] as const;

export function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDayMonthRu(date: Date): string {
  return `${date.getDate()} ${MONTHS_SHORT_RU[date.getMonth()]}`;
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

let calendarCache: { ts: number; data: ScheduleEntry[]; windowKey: string } | null = null;
const CALENDAR_TTL_MS = 10 * 60 * 1000;

export async function fetchWeeklySchedule(): Promise<ScheduleEntry[]> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const startOfTodayMs = startOfToday.getTime();
  const endOf7DaysMs = startOfTodayMs + 7 * 24 * 60 * 60 * 1000;
  const windowKey = toLocalDateKey(startOfToday);

  if (
    calendarCache &&
    calendarCache.windowKey === windowKey &&
    Date.now() - calendarCache.ts < CALENDAR_TTL_MS
  ) {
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
      const seen = new Set<string>();
      for (const row of list) {
        const a = row?.anime;
        if (!a?.id || !row?.next_episode_at) continue;
        const dt = new Date(row.next_episode_at);
        const ms = dt.getTime();
        if (!Number.isFinite(ms)) continue;
        if (ms < startOfTodayMs || ms >= endOf7DaysMs) continue;

        const kind = String(a.kind || 'tv').toLowerCase();
        if (/cm|pv|music|promotional|special/.test(kind)) continue;
        const score = Number(a.score || 0) || 0;
        const durationSec = Number(row.duration || 0) || 0;
        if (kind === 'ona' && score === 0 && durationSec > 0 && durationSec < 900) continue;

        const epNum = Number(row.next_episode || 0) || 1;
        const dedupeKey = `${a.id}:${epNum}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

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
          score,
          kind,
          year: yMatch ? Number(yMatch[1]) : null,
          episode: epNum,
          airAtMs: ms,
          weekdayIdx: toMonBasedWeekday(dt.getDay()),
          dateKey: toLocalDateKey(dt),
          dayShortDate: formatDayMonthRu(dt),
          timeLabel: formatHHMM(dt),
          dateLabel: formatDDMM(dt),
        });
      }

      if (entries.length > 0) {
        entries.sort((x, y) => {
          if (x.airAtMs !== y.airAtMs) return x.airAtMs - y.airAtMs;
          return y.score - x.score;
        });
        calendarCache = { ts: Date.now(), data: entries, windowKey };
        return entries;
      }
    } catch {}
  }

  // Fallback: AniList airingSchedules (exact local 7-day window, up to 2 pages)
  try {
    const startSec = Math.floor(startOfTodayMs / 1000);
    const endSec = Math.floor(endOf7DaysMs / 1000);
    const query = `
      query($page: Int, $start: Int, $end: Int) {
        Page(page: $page, perPage: 50) {
          pageInfo { hasNextPage }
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
    const entries: ScheduleEntry[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= 2; page++) {
      const res = await fetchWithTimeout(
        ANILIST_GQL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables: { page, start: startSec, end: endSec } }),
        },
        6000
      );
      if (!res.ok) break;
      const json = await res.json();
      const pageData = json?.data?.Page;
      const rows = pageData?.airingSchedules;
      if (!Array.isArray(rows) || rows.length === 0) break;
      for (const r of rows) {
        const m = r?.media;
        if (!m?.idMal || m.isAdult || !r?.airingAt) continue;
        const fmt = String(m.format || 'TV').toUpperCase();
        if (fmt !== 'TV' && fmt !== 'TV_SHORT' && fmt !== 'ONA') continue;
        const dt = new Date(r.airingAt * 1000);
        const ms = dt.getTime();
        if (ms < startOfTodayMs || ms >= endOf7DaysMs) continue;
        const epNum = Number(r.episode || 1);
        const dedupeKey = `${m.idMal}:${epNum}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        entries.push({
          malId: String(m.idMal),
          titleRu: m.title?.english || m.title?.romaji || `Аниме #${m.idMal}`,
          titleEn: m.title?.romaji || m.title?.english || '',
          posterUrl: m.coverImage?.extraLarge || m.coverImage?.large || '',
          score: m.averageScore ? Number((m.averageScore / 10).toFixed(1)) : 0,
          kind: fmt.toLowerCase(),
          year: m.seasonYear || null,
          episode: epNum,
          airAtMs: ms,
          weekdayIdx: toMonBasedWeekday(dt.getDay()),
          dateKey: toLocalDateKey(dt),
          dayShortDate: formatDayMonthRu(dt),
          timeLabel: formatHHMM(dt),
          dateLabel: formatDDMM(dt),
        });
      }
      if (!pageData?.pageInfo?.hasNextPage) break;
    }
    if (entries.length > 0) {
      entries.sort((x, y) => {
        if (x.airAtMs !== y.airAtMs) return x.airAtMs - y.airAtMs;
        return y.score - x.score;
      });
      calendarCache = { ts: Date.now(), data: entries, windowKey };
      return entries;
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

function hasActiveRandomFilters(advanced?: AdvancedSearchFilters | null): boolean {
  if (!advanced) return false;
  return Boolean(
    (advanced.genreIds && advanced.genreIds.length > 0) ||
      advanced.kind ||
      advanced.status ||
      advanced.yearPreset ||
      (advanced.minScore && advanced.minScore > 0) ||
      advanced.order
  );
}

export async function fetchRandomAnimePool(
  advanced?: AdvancedSearchFilters | null
): Promise<AnimeItem[]> {
  if (hasActiveRandomFilters(advanced)) {
    const tryPages = [
      Math.floor(Math.random() * 12) + 1,
      Math.floor(Math.random() * 3) + 1,
      1,
    ];
    for (const p of tryPages) {
      try {
        const res = await fetchAnimeCatalog({
          filter: 'popular',
          page: p,
          limit: 20,
          advanced,
        });
        if (res.length > 0) return res;
      } catch {}
    }
    return [];
  }

  // No strict filters: truly random anime pool (never coupled to active tab!)
  // 1. Primary: Shikimori GraphQL order: random
  const shikiQuery = `
    query {
      animes(limit: 20, order: random, score: 7, kind: "tv,movie") {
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
          body: JSON.stringify({ query: shikiQuery }),
        },
        4500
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
          year: node.airedOn?.year ? Number(node.airedOn.year) : null,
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

  // 2. Fallback 1 (RF-friendly): YummyAnime random offset
  try {
    const offset = Math.floor(Math.random() * 1201);
    const res = await fetchWithTimeout(
      `https://api.yani.tv/anime?limit=20&offset=${offset}&sort=top`,
      { headers: { Accept: 'application/json', 'X-Application': 'aniflow' } },
      4500
    );
    if (res.ok) {
      const json = await res.json();
      const list = Array.isArray(json?.response) ? json.response : [];
      const mapped = list
        .map((item: any): AnimeItem | null => {
          const scoreRaw = Number(
            item?.rating?.shikimori_rating ||
              item?.rating?.myanimelist_rating ||
              item?.rating?.average ||
              0
          );
          if (scoreRaw > 0 && scoreRaw < 6.5) return null;
          const malNum =
            Number(item?.remote_ids?.myanimelist_id) ||
            Number(item?.remote_ids?.shikimori_id) ||
            0;
          const malId = malNum > 0 ? String(malNum) : String(item.anime_id);
          const posterRaw =
            item?.poster?.fullsize ||
            item?.poster?.huge ||
            item?.poster?.big ||
            item?.poster?.medium ||
            '';
          const poster = normalizeUrl(posterRaw, 'https://static.yani.tv');
          const statusAlias = String(item?.anime_status?.alias || 'released').toLowerCase();
          const kindAlias = String(item?.type?.alias || 'tv').toLowerCase();
          const totalEp = Number(item?.episodes?.count || 0);
          const airedEp = Number(item?.episodes?.aired || totalEp || 1);
          return {
            id: String(item.anime_id),
            malId,
            titleRu: item.title || `Аниме #${malId}`,
            titleEn: '',
            titleJp: '',
            titleRomaji: '',
            posterUrl: poster,
            posterShikimoriHd: poster,
            posterCompact: poster,
            score: scoreRaw > 0 ? Number(scoreRaw.toFixed(1)) : 0,
            year: item.year ? Number(item.year) : null,
            kind: kindAlias,
            status: statusAlias === 'ongoing' ? 'ongoing' : 'released',
            episodesTotal: totalEp,
            episodesAired: airedEp,
            descriptionRu: item.description ? String(item.description).trim() : '',
            genres: Array.isArray(item.genres)
              ? item.genres.map((g: any) => g?.title).filter(Boolean)
              : [],
          };
        })
        .filter((x: AnimeItem | null): x is AnimeItem => Boolean(x));
      if (mapped.length > 0) return mapped;
    }
  } catch {}

  // 3. Fallback 2: AniList random page
  try {
    const page = Math.floor(Math.random() * 80) + 1;
    const aniQuery = `
      query($page: Int) {
        Page(page: $page, perPage: 20) {
          media(type: ANIME, averageScore_greater: 68, format_in: [TV, MOVIE], isAdult: false) {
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
        body: JSON.stringify({ query: aniQuery, variables: { page } }),
      },
      5500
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
              year: m.seasonYear || null,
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
