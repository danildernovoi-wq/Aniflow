import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AnimeItem,
  EpisodeSource,
  SubtitleTrack,
  VideoStreamVariant,
} from '../types/anime';
import { buildMegaPlaySignedUrl, decryptMegaPlayEnc } from './megaCrypto';

const STORAGE_PREFIX = 'aniflow_anikoto_base_v2_';
export const ANIKOTO_DOMAINS = ['https://anikoto.cz', 'https://anikoto.tv'] as const;
let activeAnikotoDomain: string = ANIKOTO_DOMAINS[0];
export const ANIKOTO_DOMAIN = ANIKOTO_DOMAINS[0];
const aniListTitleCache = new Map<string, { english: string; romaji: string } | null>();

function getOrderedAnikotoDomains(): string[] {
  return [
    activeAnikotoDomain,
    ...ANIKOTO_DOMAINS.filter((d) => d !== activeAnikotoDomain),
  ];
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 6000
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

function looksLikeSlugOnly(str?: string): boolean {
  const s = String(str || '').trim();
  return Boolean(s && s.includes('-') && /^[a-z0-9-]+$/i.test(s));
}

function buildAnikotoSearchQueries(rawList: Array<string | undefined>): string[] {
  const out: string[] = [];
  const push = (val: string) => {
    const clean = val.trim();
    if (clean && !out.includes(clean)) out.push(clean);
  };
  for (const raw of rawList) {
    const s = String(raw || '').trim();
    if (!s) continue;
    push(s);
    const cleaned = s
      .replace(/^\[([^\]]+)\]\s*/, '$1 ')
      .replace(/\s*\((?:tv|movie|ova|ona|special)\)\s*$/i, '')
      .replace(/\.+$/, '')
      .trim();
    if (cleaned && cleaned !== s) push(cleaned);
    if (cleaned.includes(':')) {
      const base = cleaned.split(':')[0].trim();
      if (base.length >= 4) push(base);
    }
  }
  return out;
}

async function fetchAniListTitlesByMalId(
  malId: string
): Promise<{ english: string; romaji: string } | null> {
  const key = String(malId || '').trim();
  const num = Number(key);
  if (!Number.isInteger(num) || num <= 0) return null;
  if (aniListTitleCache.has(key)) {
    return aniListTitleCache.get(key) || null;
  }
  try {
    const query =
      'query($idMal: Int) { Media(idMal: $idMal, type: ANIME) { title { english romaji } } }';
    const res = await fetchWithTimeout(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { idMal: num } }),
      },
      4000
    );
    if (!res.ok) {
      aniListTitleCache.set(key, null);
      return null;
    }
    const json = await res.json();
    const t = json?.data?.Media?.title;
    const out = t
      ? {
          english: typeof t.english === 'string' ? t.english.trim() : '',
          romaji: typeof t.romaji === 'string' ? t.romaji.trim() : '',
        }
      : null;
    aniListTitleCache.set(key, out);
    return out;
  } catch {
    return null;
  }
}

export interface AnikotoCandidate {
  baseUrl: string;
  titleEn: string;
  titleJp: string;
  year?: string;
}

/**
 * Извлекает базовый URL тайтла из любой ссылки (например, введённой вручную)
 * 'https://anikoto.cz' -> 'https://anikoto.cz'
 */
export function extractAnikotoBaseUrl(rawUrl: string): string | null {
  const match = rawUrl.trim().match(/(https?:\/\/[^/]+\/watch\/[a-z0-9._-]+)/i);
  return match ? match[1] : null;
}

/**
 * Собирает ссылку на конкретную серию
 */
export function buildAnikotoEpisodeUrl(baseUrl: string, episode: number): string {
  const trimmed = baseUrl.trim();
  const absolute = trimmed.startsWith('/') ? `${activeAnikotoDomain}${trimmed}` : trimmed;
  const clean = absolute.split('#')[0].split('?')[0].replace(/\/ep-\d+\/?$/i, '').replace(/\/+$/, '');
  return `${clean}/ep-${episode}`;
}

/**
 * Сохраняет найденный или введённый вручную базовый URL для тайтла
 */
export async function saveAnikotoBaseUrl(malId: string, baseUrl: string): Promise<void> {
  try {
    await AsyncStorage.setItem(`${STORAGE_PREFIX}${malId}`, baseUrl);
  } catch {
    // Ignore storage error
  }
}

/**
 * Достаёт сохранённый базовый URL из кеша
 */
export async function getSavedAnikotoBaseUrl(malId: string): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(`${STORAGE_PREFIX}${malId}`);
  } catch {
    return null;
  }
}

/**
 * Строит URL страницы поиска на Anikoto для первого запуска
 */
export function buildAnikotoSearchPageUrl(anime: AnimeItem): string {
  const query = (anime.titleEn || anime.titleRomaji || anime.titleRu || '').trim();
  return `${activeAnikotoDomain}/filter?keyword=${encodeURIComponent(query)}`;
}

function normalizeTitle(str?: string): string {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Выбирает наиболее точное совпадение среди карточек, найденных на странице поиска
 */
export function pickBestAnikotoCandidate(
  candidates: AnikotoCandidate[],
  anime: AnimeItem
): string | null {
  if (!candidates.length) return null;

  const targets = [
    normalizeTitle(anime.titleEn),
    normalizeTitle(anime.titleRomaji),
  ].filter(Boolean);

  const animeYear = (anime as any).year ? String((anime as any).year) : undefined;

  let bestUrl: string | null = null;
  let bestScore = 0;

  for (const cand of candidates) {
    let score = 0;
    const cEn = normalizeTitle(cand.titleEn);
    const cJp = normalizeTitle(cand.titleJp);

    for (const t of targets) {
      if (cEn === t || cJp === t) {
        score += 100;
      } else if (
        (cEn && (cEn.includes(t) || t.includes(cEn))) ||
        (cJp && (cJp.includes(t) || t.includes(cJp)))
      ) {
        score += 50;
      } else {
        const tWords = t.split(' ').filter((w) => w.length > 2);
        const cWords = (cEn || cJp).split(' ');
        const overlap = tWords.filter((w) => cWords.includes(w)).length;
        if (overlap > 0 && tWords.length > 0) {
          score += Math.round((overlap / tWords.length) * 40);
        }
      }
    }

    if (score > 0 && animeYear && cand.year === animeYear) {
      score += 25;
    }

    if (score > bestScore) {
      bestScore = score;
      bestUrl = cand.baseUrl;
    }
  }

  return bestUrl;
}

function decodeBasicHtml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractOrigin(url: string): string {
  const m = url.match(/^(https?:\/\/[^/]+)/i);
  return m ? m[1] : ANIKOTO_DOMAIN;
}

function parseAnikotoSearchHtml(
  html: string,
  domain: string = activeAnikotoDomain
): AnikotoCandidate[] {
  const candidates: AnikotoCandidate[] = [];
  const regex =
    /<a\b([^>]*\bclass="[^"]*\bname\b[^"]*\bd-title\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const attrs = match[1];
    const titleEn = decodeBasicHtml(match[2].replace(/<[^>]+>/g, '').trim());
    const hrefMatch = attrs.match(/\bhref="([^"]+)"/i);
    if (!hrefMatch) continue;
    let rawHref = hrefMatch[1].trim();
    if (rawHref.startsWith('/')) {
      rawHref = `${domain}${rawHref}`;
    }
    const baseUrl = extractAnikotoBaseUrl(rawHref);
    if (!baseUrl) continue;

    const jpMatch = attrs.match(/\bdata-jp="([^"]*)"/i);
    const titleJp = jpMatch ? decodeBasicHtml(jpMatch[1].trim()) : '';

    // Check surrounding snippet for a 4-digit year
    const tail = html.slice(match.index, Math.min(html.length, match.index + 500));
    const ym = tail.match(/\b(19\d{2}|20\d{2})\b/);
    candidates.push({
      baseUrl,
      titleEn,
      titleJp,
      year: ym ? ym[1] : undefined,
    });
  }
  return candidates;
}

/**
 * Pure-HTTP search on Anikoto without opening a WebView.
 */
export async function resolveAnikotoSearchDirect(
  anime: AnimeItem
): Promise<string | null> {
  let enriched: AnimeItem = anime;
  if (
    anime.malId &&
    (!anime.titleEn ||
      !anime.titleRomaji ||
      (looksLikeSlugOnly(anime.titleRomaji) && !anime.titleEn))
  ) {
    const ani = await fetchAniListTitlesByMalId(anime.malId);
    if (ani) {
      enriched = {
        ...anime,
        titleEn: anime.titleEn || ani.english,
        titleRomaji:
          !anime.titleRomaji || looksLikeSlugOnly(anime.titleRomaji)
            ? ani.romaji || anime.titleRomaji
            : anime.titleRomaji,
      };
    }
  }

  const primaryQueries = buildAnikotoSearchQueries([
    enriched.titleEn,
    enriched.titleRomaji,
  ]);
  const ruQueries = buildAnikotoSearchQueries([enriched.titleRu]).filter(
    (q) => !primaryQueries.includes(q)
  );
  const queries = [...primaryQueries, ...ruQueries];

  for (const domain of getOrderedAnikotoDomains()) {
    for (const query of queries) {
      try {
        const searchUrl = `${domain}/filter?keyword=${encodeURIComponent(query)}`;
        const res = await fetchWithTimeout(
          searchUrl,
          { headers: { Referer: `${domain}/` } },
          6000
        );
        if (!res.ok) continue;
        const html = await res.text();
        const candidates = parseAnikotoSearchHtml(html, domain);
        const bestBase = pickBestAnikotoCandidate(candidates, enriched);
        if (bestBase) {
          activeAnikotoDomain = domain;
          await saveAnikotoBaseUrl(anime.malId, bestBase);
          return bestBase;
        }
      } catch {
        // Try next query variant or mirror
      }
    }
  }
  return null;
}

function extractServerLinkIds(serverListHtml: string, type: 'sub' | 'dub'): string[] {
  const sectionRegex = new RegExp(
    `<div[^>]*class="[^"]*\\btype\\b[^"]*"[^>]*data-type="${type}"[^>]*>([\\s\\S]*?)<\\/div>`,
    'i'
  );
  const secMatch = serverListHtml.match(sectionRegex);
  if (!secMatch) return [];

  const linkIds: string[] = [];
  const liRegex = /data-link-id="([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = liRegex.exec(secMatch[1])) !== null) {
    if (m[1]) linkIds.push(m[1]);
  }
  return linkIds;
}

async function resolveTrackType(
  linkIds: string[],
  type: 'sub' | 'dub',
  epPageUrl: string,
  originDomain: string = activeAnikotoDomain
): Promise<{
  variant: VideoStreamVariant;
  ruSubs: SubtitleTrack[];
  thumbnailsVttUrl?: string;
  referenceVttUrl?: string;
} | null> {
  for (const linkId of linkIds) {
    try {
      const srvRes = await fetchWithTimeout(
        `${originDomain}/ajax/server?get=${encodeURIComponent(linkId)}`,
        {
          headers: {
            Referer: epPageUrl,
            'X-Requested-With': 'XMLHttpRequest',
          },
        },
        6000
      );
      if (!srvRes.ok) continue;
      const srvJson = await srvRes.json();
      const embedUrl: string | undefined = srvJson?.result?.url;
      if (!embedUrl || typeof embedUrl !== 'string') continue;

      const embedOrigin = extractOrigin(embedUrl);
      const embedHtmlRes = await fetchWithTimeout(
        embedUrl,
        { headers: { Referer: `${originDomain}/` } },
        6000
      );
      if (!embedHtmlRes.ok) continue;
      const embedHtml = await embedHtmlRes.text();

      const idMatch =
        embedHtml.match(/id="megaplay-player"[\s\S]{0,400}?data-id="(\d+)"/i) ||
        embedHtml.match(/data-id="(\d+)"/i);
      if (!idMatch) continue;
      const megaDataId = idMatch[1];

      const gsRes = await fetchWithTimeout(
        `${embedOrigin}/stream/getSources?id=${encodeURIComponent(megaDataId)}`,
        {
          headers: {
            Referer: embedUrl,
            'X-Requested-With': 'XMLHttpRequest',
          },
        },
        6000
      );
      if (!gsRes.ok) continue;
      const gs = await gsRes.json();

      let rawFileUrl: string | null = null;
      if (typeof gs?.enc === 'string' && gs.enc.trim()) {
        const decrypted = decryptMegaPlayEnc(gs.enc.trim());
        rawFileUrl = decrypted.file;
      } else if (Array.isArray(gs?.sources) && typeof gs.sources[0]?.file === 'string') {
        rawFileUrl = gs.sources[0].file;
      }
      if (!rawFileUrl) continue;

      const signedUrl = buildMegaPlaySignedUrl(rawFileUrl, type, 7200);
      const streamHeaders: Record<string, string> = {
        Referer: `${embedOrigin}/`,
        Origin: embedOrigin,
      };

      const ruSubs: SubtitleTrack[] = [];
      let thumbnailsVttUrl: string | undefined;
      let referenceVttUrl: string | undefined;
      let fallbackRefVttUrl: string | undefined;
      const tracks = Array.isArray(gs?.tracks) ? gs.tracks : [];
      tracks.forEach((t: any, idx: number) => {
        if (!t || typeof t.file !== 'string') return;
        if (t.kind === 'thumbnails') {
          if (!thumbnailsVttUrl) thumbnailsVttUrl = t.file;
          return;
        }
        const desc = `${t.label || ''} ${t.file}`;
        if (!fallbackRefVttUrl) fallbackRefVttUrl = t.file;
        if (/eng|english/i.test(desc) || t.default) {
          if (!referenceVttUrl) referenceVttUrl = t.file;
        }
        if (!/(\b|[_-])ru(\b|[_-])|rus|russian/i.test(desc)) return;
        ruSubs.push({
          id: `anikoto-ru-${type}-${idx}`,
          lang: 'ru',
          label: 'Русские (Anikoto)',
          format: 'vtt',
          url: t.file,
          headers: streamHeaders,
          isStreamNative: true,
        });
      });

      return {
        variant: {
          quality: '1080p',
          url: signedUrl,
          type: 'hls',
          headers: streamHeaders,
        },
        ruSubs,
        thumbnailsVttUrl,
        referenceVttUrl: referenceVttUrl || fallbackRefVttUrl,
      };
    } catch {
      // Try next mirror server
    }
  }
  return null;
}

/**
 * Pure-HTTP resolver for Anikoto -> MegaPlay HLS (JP sub + EN dub) and Russian VTT tracks.
 */
export async function resolveAnikotoEpisodeDirect(
  anime: AnimeItem,
  episode: number,
  explicitBaseUrl?: string | null
): Promise<EpisodeSource | null> {
  try {
    const baseUrl =
      explicitBaseUrl ||
      (await getSavedAnikotoBaseUrl(anime.malId)) ||
      (await resolveAnikotoSearchDirect(anime));
    if (!baseUrl) return null;

    const cleanBase = baseUrl
      .trim()
      .split('#')[0]
      .split('?')[0]
      .replace(/\/ep-\d+\/?$/i, '')
      .replace(/\/+$/, '');
    const basePath = cleanBase.replace(/^https?:\/\/[^/]+/i, '');
    const baseOrigin = extractOrigin(cleanBase);
    const tryOrigins = [
      baseOrigin,
      ...getOrderedAnikotoDomains().filter((d) => d !== baseOrigin),
    ];

    let epOrigin = baseOrigin;
    let epUrl = '';
    let epHtml = '';
    for (const origin of tryOrigins) {
      const candidateBase = `${origin}${basePath}`;
      const candidateUrls =
        episode === 1 ? [`${candidateBase}/ep-1`, candidateBase] : [`${candidateBase}/ep-${episode}`];
      let hit = false;
      for (const u of candidateUrls) {
        try {
          const epRes = await fetchWithTimeout(u, { headers: { Referer: `${origin}/` } }, 6000);
          if (!epRes.ok) continue;
          const html = await epRes.text();
          if (html && (/id="watch-main"/i.test(html) || /watch-wrap[^>]*data-id=/i.test(html))) {
            epOrigin = origin;
            epUrl = u;
            epHtml = html;
            activeAnikotoDomain = origin;
            hit = true;
            break;
          }
        } catch {
          // Try next candidate URL / mirror
        }
      }
      if (hit) break;
    }
    if (!epHtml) return null;

    const dataIdMatch =
      epHtml.match(/id="watch-main"[\s\S]{0,300}?data-id="(\d+)"/i) ||
      epHtml.match(/watch-wrap[^>]*data-id="(\d+)"/i);
    if (!dataIdMatch) return null;
    const animeDataId = dataIdMatch[1];

    const listRes = await fetchWithTimeout(
      `${epOrigin}/ajax/episode/list/${encodeURIComponent(animeDataId)}?vrf=`,
      {
        headers: {
          Referer: epUrl,
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
      6000
    );
    if (!listRes.ok) return null;
    const listJson = await listRes.json();
    const listHtml = typeof listJson?.result === 'string' ? listJson.result : '';
    if (!listHtml) return null;

    const epNumStr = String(episode);
    let epAnchorMatch =
      listHtml.match(new RegExp(`<a\\b[^>]*data-num="${epNumStr}"[^>]*>`, 'i')) ||
      listHtml.match(new RegExp(`<a\\b[^>]*data-slug="${epNumStr}"[^>]*>`, 'i'));
    if (!epAnchorMatch && episode === 1) {
      epAnchorMatch =
        listHtml.match(/<a\b[^>]*data-num="(?:full|movie|0)"[^>]*>/i) ||
        listHtml.match(/<a\b[^>]*data-ids="[^"]+"[^>]*>/i);
    }
    if (!epAnchorMatch) return null;

    const idsMatch = epAnchorMatch[0].match(/data-ids="([^"]+)"/i);
    if (!idsMatch) return null;
    const serverIds = idsMatch[1];

    const srvListRes = await fetchWithTimeout(
      `${epOrigin}/ajax/server/list?servers=${encodeURIComponent(serverIds)}`,
      {
        headers: {
          Referer: epUrl,
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
      6000
    );
    if (!srvListRes.ok) return null;
    const srvListJson = await srvListRes.json();
    const srvListHtml = typeof srvListJson?.result === 'string' ? srvListJson.result : '';
    if (!srvListHtml) return null;

    const subLinkIds = extractServerLinkIds(srvListHtml, 'sub');
    const dubLinkIds = extractServerLinkIds(srvListHtml, 'dub');

    const [subResolved, dubResolved] = await Promise.all([
      resolveTrackType(subLinkIds, 'sub', epUrl, epOrigin),
      resolveTrackType(dubLinkIds, 'dub', epUrl, epOrigin),
    ]);

    const tracks: EpisodeSource['tracks'] = {};
    if (subResolved) {
      tracks.JP = [subResolved.variant];
    }
    if (dubResolved) {
      tracks.EN = [dubResolved.variant];
    }
    if (Object.keys(tracks).length === 0) return null;

    const allSubs = [
      ...(subResolved?.ruSubs || []),
      ...(dubResolved?.ruSubs || []),
    ].filter((s, idx, arr) => arr.findIndex((x) => x.url === s.url) === idx);

    const referenceVttUrlByAudio: Record<string, string> = {};
    if (subResolved?.referenceVttUrl) referenceVttUrlByAudio.JP = subResolved.referenceVttUrl;
    if (dubResolved?.referenceVttUrl) referenceVttUrlByAudio.EN = dubResolved.referenceVttUrl;

    return {
      malId: anime.malId,
      episode,
      title: `${anime.titleRu} — Серия ${episode}`,
      tracks,
      subtitles: allSubs,
      thumbnailsVttUrl: subResolved?.thumbnailsVttUrl || dubResolved?.thumbnailsVttUrl,
      referenceVttUrl: subResolved?.referenceVttUrl || dubResolved?.referenceVttUrl,
      referenceVttUrlByAudio,
      headers: subResolved?.variant.headers || dubResolved?.variant.headers,
      sourceLabel: 'Anikoto Direct',
    };
  } catch {
    return null;
  }
}
