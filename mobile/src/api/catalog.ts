import {
  AnimeItem,
  CatalogFilter,
  CoverOption,
  CoverQualityMode,
} from '../types/anime';
import { getSharedYaniId, setSharedYaniId } from '../utils/ruVoiceResolver';

const SHIKIMORI_HOSTS = ['https://shikimori.io', 'https://shikimori.one'] as const;
const YUMMY_API = 'https://api.yani.tv';
const ANILIST_GQL = 'https://graphql.anilist.co';

type CatalogSourceKey = 'shikimori_io' | 'shikimori_one' | 'yummy' | 'anilist';
let activeCatalogSource: CatalogSourceKey | null = null;
let activeShikiHost: string = SHIKIMORI_HOSTS[0];

export function getActiveCatalogSourceLabel(): string {
  if (activeCatalogSource === 'shikimori_io') return 'Shikimori (shikimori.io)';
  if (activeCatalogSource === 'shikimori_one') return 'Shikimori (shikimori.one)';
  if (activeCatalogSource === 'yummy') return 'YummyAnime (api.yani.tv)';
  if (activeCatalogSource === 'anilist') return 'AniList (graphql.anilist.co)';
  return '';
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 5000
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

export function cleanBbCode(input: string | null | undefined): string {
  if (!input) return 'Описание пока не добавлено.';
  return input
    .replace(
      /\[(?:character|anime|manga|person|club|url)=[^\]]*\]([\s\S]*?)\[\/(?:character|anime|manga|person|club|url)\]/gi,
      '$1'
    )
    .replace(/\[\/?[a-z0-9_=-]+\]/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizePosterUrl(url?: string | null, baseHost: string = activeShikiHost): string {
  if (!url) return '';
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('/')) return `${baseHost}${url}`;
  return url;
}

export function resolveAnimePoster(
  anime: AnimeItem,
  mode: CoverQualityMode,
  customCovers: Record<string, string>
): string {
  const override = customCovers[anime.malId];
  if (override) return override;

  if (mode === 'anilist_uhd') {
    return (
      anime.posterAnilistUhd ||
      anime.posterShikimoriHd ||
      anime.posterUrl ||
      anime.posterCompact ||
      'https://shikimori.io/assets/globals/missing_original.jpg'
    );
  }

  if (mode === 'shikimori_hd') {
    return (
      anime.posterShikimoriHd ||
      anime.posterAnilistUhd ||
      anime.posterUrl ||
      anime.posterCompact ||
      'https://shikimori.io/assets/globals/missing_original.jpg'
    );
  }

  return (
    anime.posterCompact ||
    anime.posterShikimoriHd ||
    anime.posterUrl ||
    'https://shikimori.io/assets/globals/missing_original.jpg'
  );
}

export interface AniListCoverEntry {
  extraLarge?: string;
  large?: string;
  bannerImage?: string;
  titleEn?: string;
  titleRomaji?: string;
  titleJp?: string;
}

export async function fetchAniListCoversByMalIds(
  malIds: string[]
): Promise<Record<string, AniListCoverEntry>> {
  const numericIds = malIds
    .map((id) => Number(id))
    .filter((n) => Number.isInteger(n) && n > 0);
  if (numericIds.length === 0) return {};

  const query = `
    query($ids: [Int]) {
      Page(perPage: 50) {
        media(idMal_in: $ids, type: ANIME) {
          idMal
          title {
            english
            romaji
            native
          }
          bannerImage
          coverImage {
            extraLarge
            large
          }
        }
      }
    }
  `;

  try {
    const res = await fetchWithTimeout(
      ANILIST_GQL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { ids: numericIds } }),
      },
      5000
    );
    if (!res.ok) return {};
    const json = await res.json();
    const mediaList = json?.data?.Page?.media;
    if (!Array.isArray(mediaList)) return {};

    const out: Record<string, AniListCoverEntry> = {};
    for (const m of mediaList) {
      if (!m?.idMal) continue;
      out[String(m.idMal)] = {
        extraLarge: m.coverImage?.extraLarge || m.coverImage?.large || undefined,
        large: m.coverImage?.large || undefined,
        bannerImage: m.bannerImage || undefined,
        titleEn: m.title?.english || m.title?.romaji || undefined,
        titleRomaji: m.title?.romaji || undefined,
        titleJp: m.title?.native || undefined,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export interface AdvancedSearchFilters {
  order?: 'popularity' | 'ranked' | 'aired_on';
  kind?: '' | 'tv' | 'movie' | 'ova' | 'ona' | 'special';
  status?: '' | 'ongoing' | 'released';
  genreIds?: number[];
  yearPreset?: '' | '2024_2026' | '2020_2023' | '2015_2019' | '2010_2014' | '1980_2009';
  minScore?: number;
  hasRuDub?: boolean;
  hasEnDub?: boolean;
}

export const SHIKIMORI_GENRES: Array<{ id: number; label: string }> = [
  { id: 1, label: 'Экшен' },
  { id: 2, label: 'Приключения' },
  { id: 4, label: 'Комедия' },
  { id: 8, label: 'Драма' },
  { id: 10, label: 'Фэнтези' },
  { id: 22, label: 'Романтика' },
  { id: 24, label: 'Фантастика' },
  { id: 41, label: 'Триллер' },
  { id: 7, label: 'Детектив' },
  { id: 36, label: 'Повседневность' },
  { id: 40, label: 'Психологическое' },
  { id: 30, label: 'Спорт' },
  { id: 14, label: 'Ужасы' },
  { id: 23, label: 'Школа' },
  { id: 27, label: 'Сёнен' },
  { id: 42, label: 'Сейнен' },
  { id: 62, label: 'Исэкай' },
];

interface FetchCatalogParams {
  page: number;
  limit?: number;
  search?: string;
  filter?: CatalogFilter;
  advanced?: AdvancedSearchFilters | null;
}

function mapShikimoriNode(item: any, baseHost: string = activeShikiHost): AnimeItem {
  const malId = String(item.malId || item.id);
  const episodesTotal = Number(item.episodes || 0);
  const episodesAired = Number(item.episodesAired || episodesTotal || 1);

  const shikiOriginal = normalizePosterUrl(item.poster?.originalUrl, baseHost);
  const shiki2x = normalizePosterUrl(item.poster?.main2xUrl, baseHost);
  const shikiMain = normalizePosterUrl(item.poster?.mainUrl, baseHost);

  const hdPoster =
    shikiOriginal ||
    shiki2x ||
    shikiMain ||
    `${baseHost}/assets/globals/missing_original.jpg`;

  const screenshots: string[] = Array.isArray(item.screenshots)
    ? item.screenshots
        .slice(0, 6)
        .map((s: any) => normalizePosterUrl(s.originalUrl || s.x332Url, baseHost))
        .filter(Boolean)
    : [];

  return {
    id: String(item.id),
    malId,
    titleRu: item.russian || item.english || item.name || `Аниме #${malId}`,
    titleEn: item.english || item.name || '',
    titleJp: item.japanese || '',
    titleRomaji: item.name || '',
    posterUrl: hdPoster,
    posterShikimoriHd: shikiOriginal || shiki2x || hdPoster,
    posterCompact: shiki2x || shikiMain || hdPoster,
    screenshots,
    score: Number(item.score || 0),
    year: item.airedOn?.year ? Number(item.airedOn.year) : null,
    kind: item.kind || 'tv',
    status: item.status || 'released',
    episodesTotal,
    episodesAired,
    durationMin: Number(item.duration) > 0 ? Number(item.duration) : null,
    descriptionRu: cleanBbCode(item.description),
    genres: Array.isArray(item.genres)
      ? item.genres.map((g: any) => g.russian || g.name).filter(Boolean)
      : [],
  };
}

async function fetchFromShikimori(
  {
    page,
    limit = 20,
    search = '',
    filter = 'popular',
    advanced = null,
  }: FetchCatalogParams,
  baseHost: string
): Promise<AnimeItem[]> {
  let order = advanced?.order || 'popularity';
  let status: string | undefined = advanced?.status || undefined;
  let kind: string | undefined = advanced?.kind || undefined;

  if (!advanced) {
    if (filter === 'ongoing') {
      order = 'popularity';
      status = 'ongoing';
    } else if (filter === 'top') {
      order = 'ranked';
    } else if (filter === 'movie') {
      order = 'popularity';
      kind = 'movie';
    }
  }

  const query = `
    query($page: PositiveInt, $limit: PositiveInt, $order: OrderEnum, $search: String, $status: AnimeStatusString, $kind: AnimeKindString, $genre: String, $season: SeasonString, $score: Int) {
      animes(page: $page, limit: $limit, order: $order, search: $search, status: $status, kind: $kind, genre: $genre, season: $season, score: $score, censored: false) {
        id
        malId
        name
        russian
        english
        japanese
        score
        kind
        status
        episodes
        episodesAired
        duration
        airedOn {
          year
        }
        description
        genres {
          name
          russian
        }
        poster {
          originalUrl
          main2xUrl
          mainUrl
        }
        screenshots {
          originalUrl
          x332Url
        }
      }
    }
  `;

  const variables: Record<string, unknown> = {
    page,
    limit,
    order,
  };
  if (search.trim()) variables.search = search.trim();
  if (status) variables.status = status;
  if (kind) variables.kind = kind;
  if (advanced?.genreIds && advanced.genreIds.length > 0) {
    variables.genre = advanced.genreIds.join(',');
  }
  if (advanced?.yearPreset) {
    variables.season = advanced.yearPreset;
  }
  if (advanced?.minScore && advanced.minScore > 0) {
    variables.score = Math.floor(advanced.minScore);
  }

  const res = await fetchWithTimeout(
    `${baseHost}/api/graphql`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    },
    5000
  );

  if (!res.ok) {
    throw new Error(`Shikimori (${baseHost}) HTTP ${res.status}`);
  }

  const json = await res.json();
  const list = json?.data?.animes;
  if (!Array.isArray(list)) {
    throw new Error('Unexpected Shikimori GraphQL payload');
  }

  const mapped = list.map((node: any) => mapShikimoriNode(node, baseHost));
  return mapped;
}

const SHIKI_TO_YUMMY_GENRE: Record<number, number> = {
  1: 63,   // Экшен
  2: 32,   // Приключения
  4: 16,   // Комедия
  7: 14,   // Детектив
  8: 15,   // Драма
  10: 42,  // Фэнтези
  14: 36,  // Ужасы
  22: 33,  // Романтика
  23: 95,  // Школа
  24: 37,  // Фантастика
  27: 8,   // Сёнен
  30: 91,  // Спорт
  36: 86,  // Повседневность
  40: 98,  // Психологическое
  41: 35,  // Триллер
  42: 10,  // Сейнен
  62: 106, // Исэкай
};

async function fetchFromYummyAnime({
  page,
  limit = 20,
  search = '',
  filter = 'popular',
  advanced = null,
}: FetchCatalogParams): Promise<AnimeItem[]> {
  const offset = Math.max(0, (page - 1) * limit);
  const q = search.trim();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Application': 'aniflow',
  };

  let url = '';
  if (q) {
    url = `${YUMMY_API}/search?q=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}`;
  } else {
    const sortKey =
      advanced?.order === 'ranked' || (!advanced && filter === 'top')
        ? 'top'
        : 'top';
    const statusKey = advanced?.status || (!advanced && filter === 'ongoing' ? 'ongoing' : '');
    const kindKey = advanced?.kind || (!advanced && filter === 'movie' ? 'movie' : '');
    const qs: string[] = [`limit=${limit}`, `offset=${offset}`, `sort=${sortKey}`];
    if (statusKey) qs.push(`status=${encodeURIComponent(statusKey)}`);
    if (kindKey) qs.push(`types=${encodeURIComponent(kindKey)}`);
    if (advanced?.yearPreset) {
      const [fromY, toY] = advanced.yearPreset.split('_');
      if (fromY && /^\d{4}$/.test(fromY)) qs.push(`from_year=${fromY}`);
      if (toY && /^\d{4}$/.test(toY)) qs.push(`to_year=${toY}`);
    }
    if (advanced?.genreIds && advanced.genreIds.length > 0) {
      const yGenres = advanced.genreIds
        .map((id) => SHIKI_TO_YUMMY_GENRE[id])
        .filter((n): n is number => Boolean(n));
      if (yGenres.length > 0) qs.push(`genres=${yGenres.join(',')}`);
    }
    url = `${YUMMY_API}/anime?${qs.join('&')}`;
  }

  const res = await fetchWithTimeout(url, { headers }, 5500);
  if (!res.ok) {
    throw new Error(`YummyAnime HTTP ${res.status}`);
  }
  const json = await res.json();
  const list = Array.isArray(json?.response) ? json.response : null;
  if (!list) {
    throw new Error('Unexpected YummyAnime payload');
  }

  const mapped: AnimeItem[] = list.map((item: any): AnimeItem => {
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
    const poster = normalizePosterUrl(posterRaw, 'https://static.yani.tv');
    const scoreRaw = Number(item?.rating?.shikimori_rating || item?.rating?.myanimelist_rating || item?.rating?.average || 0);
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
      descriptionRu: item.description ? String(item.description).trim() : 'Описание пока не добавлено.',
      genres: Array.isArray(item.genres)
        ? item.genres.map((g: any) => g?.title).filter(Boolean)
        : [],
    };
  });

  return mapped;
}

async function fetchFromAniListFallback({
  page,
  limit = 20,
  search = '',
  filter = 'popular',
}: FetchCatalogParams): Promise<AnimeItem[]> {
  let sort = ['POPULARITY_DESC'];
  let status: string | undefined;
  let format: string | undefined;

  if (filter === 'ongoing') {
    status = 'RELEASING';
  } else if (filter === 'top') {
    sort = ['SCORE_DESC'];
  } else if (filter === 'movie') {
    format = 'MOVIE';
  }

  const query = `
    query($page: Int, $perPage: Int, $search: String, $sort: [MediaSort], $status: MediaStatus, $format: MediaFormat) {
      Page(page: $page, perPage: $perPage) {
        media(type: ANIME, search: $search, sort: $sort, status: $status, format: $format, isAdult: false) {
          id
          idMal
          title {
            romaji
            english
            native
          }
          bannerImage
          coverImage {
            extraLarge
            large
          }
          averageScore
          seasonYear
          format
          status
          episodes
          nextAiringEpisode {
            episode
          }
          description(asHtml: false)
          genres
        }
      }
    }
  `;

  const variables: Record<string, unknown> = {
    page,
    perPage: limit,
    sort,
  };
  if (search.trim()) variables.search = search.trim();
  if (status) variables.status = status;
  if (format) variables.format = format;

  const res = await fetchWithTimeout(
    ANILIST_GQL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    },
    6000
  );

  if (!res.ok) {
    throw new Error(`AniList HTTP ${res.status}`);
  }

  const json = await res.json();
  const list = json?.data?.Page?.media;
  if (!Array.isArray(list)) {
    throw new Error('Unexpected AniList GraphQL payload');
  }

  return list.map((item: any): AnimeItem => {
    const malId = String(item.idMal || item.id);
    const total = Number(item.episodes || 0);
    const aired = item.nextAiringEpisode?.episode
      ? Math.max(1, Number(item.nextAiringEpisode.episode) - 1)
      : total || 1;
    const rawDesc = String(item.description || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .trim();

    const uhd = item.coverImage?.extraLarge || item.coverImage?.large || '';

    return {
      id: String(item.id),
      malId,
      titleRu: item.title?.english || item.title?.romaji || `Anime #${malId}`,
      titleEn: item.title?.english || item.title?.romaji || '',
      titleJp: item.title?.native || '',
      titleRomaji: item.title?.romaji || '',
      posterUrl: uhd,
      posterAnilistUhd: uhd,
      posterShikimoriHd: uhd,
      posterCompact: item.coverImage?.large || uhd,
      bannerUrl: item.bannerImage || undefined,
      score: item.averageScore ? Number((item.averageScore / 10).toFixed(1)) : 0,
      year: item.seasonYear ? Number(item.seasonYear) : null,
      kind: (item.format || 'TV').toLowerCase(),
      status: item.status === 'RELEASING' ? 'ongoing' : 'released',
      episodesTotal: total,
      episodesAired: aired,
      descriptionRu: rawDesc || 'Описание отсутствует.',
      genres: Array.isArray(item.genres) ? item.genres : [],
    };
  });
}

export async function fetchAnimeCatalog(params: FetchCatalogParams): Promise<AnimeItem[]> {
  const order: CatalogSourceKey[] = [
    'shikimori_io',
    'yummy',
    'anilist',
  ];
  // Put last working source first so subsequent pages/searches don't wait on blocked domains in RU
  if (activeCatalogSource) {
    const idx = order.indexOf(activeCatalogSource);
    if (idx > 0) {
      order.splice(idx, 1);
      order.unshift(activeCatalogSource);
    }
  }

  let lastErr: unknown = null;
  for (const source of order) {
    try {
      if (source === 'shikimori_io') {
        const items = await fetchFromShikimori(params, SHIKIMORI_HOSTS[0]);
        activeCatalogSource = 'shikimori_io';
        activeShikiHost = SHIKIMORI_HOSTS[0];
        return items;
      }
      if (source === 'shikimori_one') {
        const items = await fetchFromShikimori(params, SHIKIMORI_HOSTS[1]);
        activeCatalogSource = 'shikimori_one';
        activeShikiHost = SHIKIMORI_HOSTS[1];
        return items;
      }
      if (source === 'yummy') {
        const items = await fetchFromYummyAnime(params);
        activeCatalogSource = 'yummy';
        return items;
      }
      const items = await fetchFromAniListFallback(params);
      activeCatalogSource = 'anilist';
      return items;
    } catch (err) {
      lastErr = err;
      console.warn(`[Catalog] ${source} unavailable, trying next fallback:`, err);
    }
  }
  throw lastErr || new Error('Не удалось загрузить каталог ни из одного источника.');
}

export async function fetchAnimeByMalId(malId: string): Promise<AnimeItem | null> {
  const query = `
    query($ids: String) {
      animes(ids: $ids, limit: 1, censored: false) {
        id
        malId
        name
        russian
        english
        japanese
        score
        kind
        status
        episodes
        episodesAired
        duration
        airedOn { year }
        description
        genres { name russian }
        poster { originalUrl main2xUrl mainUrl }
        screenshots { originalUrl x332Url }
      }
    }
  `;

  // When Shikimori is known unreachable/slow (RF fallback active), try only activeShikiHost with a tight 2s cap instead of stalling 9s across 2 hosts!
  const shikiSlowOrBlocked =
    activeCatalogSource === 'yummy' || activeCatalogSource === 'anilist';
  const hosts = shikiSlowOrBlocked
    ? [activeShikiHost]
    : activeShikiHost === SHIKIMORI_HOSTS[1]
    ? [SHIKIMORI_HOSTS[1], SHIKIMORI_HOSTS[0]]
    : [SHIKIMORI_HOSTS[0], SHIKIMORI_HOSTS[1]];
  const shikiTimeoutMs = shikiSlowOrBlocked ? 2000 : 3500;

  for (const host of hosts) {
    try {
      const res = await fetchWithTimeout(
        `${host}/api/graphql`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables: { ids: malId } }),
        },
        shikiTimeoutMs
      );
      if (res.ok) {
        const json = await res.json();
        const item = json?.data?.animes?.[0];
        if (item) {
          activeShikiHost = host;
          const mapped = mapShikimoriNode(item, host);
          const ani = await Promise.race([
            fetchAniListCoversByMalIds([mapped.malId]),
            new Promise<Record<string, AniListCoverEntry>>((resolve) =>
              setTimeout(() => resolve({}), 2200)
            ),
          ]);
          const cover = ani[mapped.malId];
          return cover
            ? {
                ...mapped,
                titleEn: mapped.titleEn || cover.titleEn || '',
                titleRomaji: mapped.titleRomaji || cover.titleRomaji || '',
                titleJp: mapped.titleJp || cover.titleJp || '',
                posterAnilistUhd: cover.extraLarge,
                posterUrl: cover.extraLarge || mapped.posterUrl,
                bannerUrl: cover.bannerImage || mapped.bannerUrl,
              }
            : mapped;
        }
      }
    } catch {
      // Try next host
    }
  }

  // Fallback to AniList by idMal when Shikimori is blocked (e.g. in Russia without VPN)
  const numericId = Number(malId);
  if (Number.isInteger(numericId) && numericId > 0) {
    try {
      const aniQuery = `
        query($idMal: Int) {
          Media(idMal: $idMal, type: ANIME) {
            id
            idMal
            title { romaji english native }
            bannerImage
            coverImage { extraLarge large }
            averageScore
            seasonYear
            format
            status
            episodes
            nextAiringEpisode { episode }
            description(asHtml: false)
            genres
          }
        }
      `;
      const res = await fetchWithTimeout(
        ANILIST_GQL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: aniQuery, variables: { idMal: numericId } }),
        },
        5000
      );
      if (res.ok) {
        const json = await res.json();
        const item = json?.data?.Media;
        if (item) {
          const total = Number(item.episodes || 0);
          const aired = item.nextAiringEpisode?.episode
            ? Math.max(1, Number(item.nextAiringEpisode.episode) - 1)
            : total || 1;
          const rawDesc = String(item.description || '')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<[^>]+>/g, '')
            .trim();
          const uhd = item.coverImage?.extraLarge || item.coverImage?.large || '';
          const GENRE_RU_MAP: Record<string, string> = {
            Action: 'Экшен',
            Adventure: 'Приключения',
            Comedy: 'Комедия',
            Drama: 'Драма',
            Ecchi: 'Этти',
            Fantasy: 'Фэнтези',
            Horror: 'Ужасы',
            'Mahou Shoujo': 'Махо-сёдзё',
            Mecha: 'Меха',
            Music: 'Музыка',
            Mystery: 'Тайна',
            Psychological: 'Психологическое',
            Romance: 'Романтика',
            'Sci-Fi': 'Фантастика',
            'Slice of Life': 'Повседневность',
            Sports: 'Спорт',
            Supernatural: 'Сверхъестественное',
            Thriller: 'Триллер',
          };
          const mappedGenres = Array.isArray(item.genres)
            ? item.genres.map((g: string) => GENRE_RU_MAP[g] || g)
            : [];
          return {
            id: String(item.id),
            malId: String(item.idMal || malId),
            titleRu: item.title?.english || item.title?.romaji || `Anime #${malId}`,
            titleEn: item.title?.english || item.title?.romaji || '',
            titleJp: item.title?.native || '',
            titleRomaji: item.title?.romaji || '',
            posterUrl: uhd,
            posterAnilistUhd: uhd,
            posterShikimoriHd: uhd,
            posterCompact: item.coverImage?.large || uhd,
            bannerUrl: item.bannerImage || undefined,
            score: item.averageScore ? Number((item.averageScore / 10).toFixed(1)) : 0,
            year: item.seasonYear ? Number(item.seasonYear) : null,
            kind: (item.format || 'TV').toLowerCase(),
            status: item.status === 'RELEASING' ? 'ongoing' : 'released',
            episodesTotal: total,
            episodesAired: aired,
            descriptionRu: rawDesc || 'Описание отсутствует.',
            genres: mappedGenres,
          };
        }
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

/**
 * Fetch multiple high-resolution alternative covers for the user to choose from:
 * AniList ExtraLarge Key Visual, Shikimori Original HD, Kitsu Original Ultra-HD,
 * AniList Wide Banner, and HD Anime Frames.
 */
export async function fetchCoverOptionsForAnime(anime: AnimeItem): Promise<CoverOption[]> {
  const options: CoverOption[] = [];
  const seenUrls = new Set<string>();

  const pushUnique = (id: string, label: string, badge: string, url?: string) => {
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    options.push({ id, label, badge, url });
  };

  pushUnique('anilist-uhd', 'AniList Key Visual', 'Ultra HD', anime.posterAnilistUhd);
  pushUnique('shiki-hd', 'Shikimori Оригинал', 'Full HD', anime.posterShikimoriHd);

  // If AniList cover wasn't loaded yet, try fetching it now
  if (!anime.posterAnilistUhd) {
    const ani = await fetchAniListCoversByMalIds([anime.malId]);
    const entry = ani[anime.malId];
    if (entry?.extraLarge) {
      pushUnique('anilist-uhd-live', 'AniList Key Visual', 'Ultra HD', entry.extraLarge);
    }
    if (entry?.bannerImage) {
      pushUnique('anilist-banner-live', 'AniList Арт-баннер', 'Wide HD', entry.bannerImage);
    }
  }

  // Fetch Kitsu Original Ultra-HD alternative poster(s)
  const searchQuery = anime.titleEn || anime.titleRomaji || anime.titleRu;
  if (searchQuery) {
    try {
      const kitsuRes = await fetch(
        `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(
          searchQuery
        )}&page[limit]=2`
      );
      if (kitsuRes.ok) {
        const kitsuJson = await kitsuRes.json();
        const items = Array.isArray(kitsuJson?.data) ? kitsuJson.data : [];
        items.forEach((kItem: any, idx: number) => {
          const poster = kItem?.attributes?.posterImage;
          const orig = poster?.original || poster?.large;
          pushUnique(
            `kitsu-orig-${idx}`,
            idx === 0 ? 'Kitsu Альтернативный постер' : `Kitsu Вариант ${idx + 1}`,
            'Ultra HD',
            orig
          );
        });
      }
    } catch {
      // Kitsu is optional
    }
  }

  pushUnique('shiki-compact', 'Shikimori Retina 2x', '2x WebP', anime.posterCompact);
  pushUnique('anilist-banner', 'Широкий арт-баннер', 'Banner HD', anime.bannerUrl);

  (anime.screenshots || []).slice(0, 4).forEach((shotUrl, idx) => {
    pushUnique(`shot-${idx}`, `Кадр из аниме #${idx + 1}`, '1080p Кадр', shotUrl);
  });

  return options;
}

export interface ExternalRatings {
  kpRating: number | null;
  imdbRating: number | null;
}

const externalRatingsCache = new Map<string, { ts: number; data: ExternalRatings }>();
const RATINGS_CACHE_TTL_MS = 30 * 60 * 1000;

export async function fetchExternalRatings(params: {
  malId: string;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
}): Promise<ExternalRatings> {
  const empty: ExternalRatings = { kpRating: null, imdbRating: null };
  const key = String(params.malId || '').trim();
  const numMal = Number(key);
  if (!key) return empty;

  const cached = externalRatingsCache.get(key);
  if (cached && Date.now() - cached.ts < RATINGS_CACHE_TTL_MS) {
    return cached.data;
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Application': 'aniflow',
  };

  let resolvedYaniId = getSharedYaniId(key);
  if (!resolvedYaniId) {
    const queries = [params.titleRu, params.titleEn, params.titleRomaji]
      .map((q) => String(q || '').trim())
      .filter((q, i, a) => Boolean(q) && a.indexOf(q) === i)
      .slice(0, 2);

    for (const q of queries) {
      try {
        const sRes = await fetchWithTimeout(
          `${YUMMY_API}/search?q=${encodeURIComponent(q)}`,
          { headers },
          3500
        );
        if (!sRes.ok) continue;
        const sJson = await sRes.json();
        const list = Array.isArray(sJson?.response) ? sJson.response : [];
        if (!list.length) continue;
        const matched =
          (numMal > 0 &&
            list.find((it: any) => Number(it?.remote_ids?.myanimelist_id) === numMal)) ||
          list[0];
        if (matched?.anime_id) {
          resolvedYaniId = String(matched.anime_id);
          setSharedYaniId(key, resolvedYaniId);
          break;
        }
      } catch {
        // Try next query
      }
    }
  }

  if (resolvedYaniId) {
    try {
      const dRes = await fetchWithTimeout(
        `${YUMMY_API}/anime/${encodeURIComponent(resolvedYaniId)}`,
        { headers },
        3500
      );
      if (dRes.ok) {
        const dJson = await dRes.json();
        const r = dJson?.response?.rating || {};
        const kp = Number(r.kp_rating);
        const imdb = Number(r.imdb_rating);
        const data: ExternalRatings = {
          kpRating: Number.isFinite(kp) && kp > 0 ? Number(kp.toFixed(1)) : null,
          imdbRating: Number.isFinite(imdb) && imdb > 0 ? Number(imdb.toFixed(1)) : null,
        };
        externalRatingsCache.set(key, { ts: Date.now(), data });
        return data;
      }
    } catch {
      // Fall through to empty
    }
  }
  return empty;
}
