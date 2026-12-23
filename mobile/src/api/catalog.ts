import {
  AnimeItem,
  CatalogFilter,
  CoverOption,
  CoverQualityMode,
} from '../types/anime';

const SHIKIMORI_GQL = 'https://shikimori.io/api/graphql';
const ANILIST_GQL = 'https://graphql.anilist.co';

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

function normalizePosterUrl(url?: string | null): string {
  if (!url) return '';
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('/')) return `https://shikimori.io${url}`;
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

interface AniListCoverEntry {
  extraLarge?: string;
  large?: string;
  bannerImage?: string;
}

async function fetchAniListCoversByMalIds(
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
    const res = await fetch(ANILIST_GQL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { ids: numericIds } }),
    });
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

function mapShikimoriNode(item: any): AnimeItem {
  const malId = String(item.malId || item.id);
  const episodesTotal = Number(item.episodes || 0);
  const episodesAired = Number(item.episodesAired || episodesTotal || 1);

  const shikiOriginal = normalizePosterUrl(item.poster?.originalUrl);
  const shiki2x = normalizePosterUrl(item.poster?.main2xUrl);
  const shikiMain = normalizePosterUrl(item.poster?.mainUrl);

  const hdPoster =
    shikiOriginal ||
    shiki2x ||
    shikiMain ||
    'https://shikimori.io/assets/globals/missing_original.jpg';

  const screenshots: string[] = Array.isArray(item.screenshots)
    ? item.screenshots
        .slice(0, 6)
        .map((s: any) => normalizePosterUrl(s.originalUrl || s.x332Url))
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
    descriptionRu: cleanBbCode(item.description),
    genres: Array.isArray(item.genres)
      ? item.genres.map((g: any) => g.russian || g.name).filter(Boolean)
      : [],
  };
}

async function fetchFromShikimori({
  page,
  limit = 20,
  search = '',
  filter = 'popular',
  advanced = null,
}: FetchCatalogParams): Promise<AnimeItem[]> {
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

  const res = await fetch(SHIKIMORI_GQL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    throw new Error(`Shikimori HTTP ${res.status}`);
  }

  const json = await res.json();
  const list = json?.data?.animes;
  if (!Array.isArray(list)) {
    throw new Error('Unexpected Shikimori GraphQL payload');
  }

  const mapped = list.map(mapShikimoriNode);

  // Enrich with AniList Ultra HD covers & banners in a single fast batch query
  const aniCovers = await fetchAniListCoversByMalIds(mapped.map((a) => a.malId));
  return mapped.map((anime) => {
    const ani = aniCovers[anime.malId];
    if (!ani) return anime;
    return {
      ...anime,
      posterAnilistUhd: ani.extraLarge,
      posterUrl: ani.extraLarge || anime.posterShikimoriHd || anime.posterUrl,
      bannerUrl: ani.bannerImage || anime.screenshots?.[0],
    };
  });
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

  const res = await fetch(ANILIST_GQL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });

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
  try {
    return await fetchFromShikimori(params);
  } catch (err) {
    console.warn('[Catalog] Shikimori unavailable, falling back to AniList:', err);
    return await fetchFromAniListFallback(params);
  }
}

export async function fetchAnimeByMalId(malId: string): Promise<AnimeItem | null> {
  try {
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
          airedOn { year }
          description
          genres { name russian }
          poster { originalUrl main2xUrl mainUrl }
          screenshots { originalUrl x332Url }
        }
      }
    `;
    const res = await fetch(SHIKIMORI_GQL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { ids: malId } }),
    });
    if (res.ok) {
      const json = await res.json();
      const item = json?.data?.animes?.[0];
      if (item) {
        const mapped = mapShikimoriNode(item);
        const ani = await fetchAniListCoversByMalIds([mapped.malId]);
        const cover = ani[mapped.malId];
        return cover
          ? {
              ...mapped,
              posterAnilistUhd: cover.extraLarge,
              posterUrl: cover.extraLarge || mapped.posterUrl,
              bannerUrl: cover.bannerImage || mapped.bannerUrl,
            }
          : mapped;
      }
    }
  } catch {
    // Ignore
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
