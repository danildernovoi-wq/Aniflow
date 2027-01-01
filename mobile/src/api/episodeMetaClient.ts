import { Platform } from 'react-native';
import { getKnownFillerEpisodes, parseFillerRangesString } from '../data/knownFillers';
import type { AnimeEpisodeMeta, EpisodeMetaEntry } from '../types/anime';

const META_CACHE_TTL_MS = 30 * 60 * 1000;
const episodeMetaCache = new Map<string, { ts: number; data: AnimeEpisodeMeta }>();

const RU_MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

export function formatRussianDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '';
  const m = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (!year || monthIdx < 0 || monthIdx > 11 || !day) return '';
  return `${day} ${RU_MONTHS[monthIdx]} ${year}`;
}

export function getNextNonFillerEpisode(
  currentEp: number,
  totalEps: number,
  fillerSet: Set<number>,
  skipFillers: boolean
): number | null {
  let next = Math.max(1, Math.floor(currentEp) + 1);
  if (!skipFillers || fillerSet.size === 0) {
    return next <= totalEps ? next : null;
  }
  while (next <= totalEps && fillerSet.has(next)) {
    next += 1;
  }
  return next <= totalEps ? next : null;
}

export function resolveResumeEpisodeSkippingFillers(
  startEp: number,
  positionSec: number,
  totalEps: number,
  fillerSet: Set<number>,
  skipFillers: boolean
): number {
  const safeStart = Math.max(1, Math.floor(startEp));
  if (!skipFillers || positionSec >= 5 || fillerSet.size === 0 || !fillerSet.has(safeStart)) {
    return safeStart;
  }
  const skipped = getNextNonFillerEpisode(safeStart, Math.max(totalEps, safeStart), fillerSet, true);
  return skipped ?? safeStart;
}

function getApiBase(serverUrl?: string): string {
  const clean = String(serverUrl || '').trim().replace(/\/+$/, '');
  if (clean && /^https?:\/\//i.test(clean)) return clean;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const host = window.location.hostname || 'localhost';
    return `http://${host}:4000`;
  }
  return '';
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 5000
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

function toIsoDateFromUnixSec(sec: number): string | null {
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const d = new Date(sec * 1000);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysIso(isoDate: string, days: number): string | null {
  const m = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + days);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

function parseFillerRanges(raw: string): number[] {
  return parseFillerRangesString(raw);
}

function slugifyForAfl(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function fetchFillerEpisodesDirect(
  titleEn?: string,
  titleRomaji?: string
): Promise<number[]> {
  const rawTitles = [titleEn || '', titleRomaji || ''].filter(Boolean);
  const slugs: string[] = [];
  const pushSlug = (s: string) => {
    const sl = slugifyForAfl(s);
    if (sl && sl.length >= 2 && !slugs.includes(sl)) slugs.push(sl);
  };
  for (const t of rawTitles) {
    pushSlug(t);
    if (t.includes(':')) pushSlug(t.split(':')[0]);
    const noSeason = t.replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s*season)\b/gi, '').trim();
    if (noSeason && noSeason !== t) pushSlug(noSeason);
  }

  for (const slug of slugs.slice(0, 2)) {
    try {
      const r = await fetchWithTimeout(
        `https://www.animefillerlist.com/shows/${encodeURIComponent(slug)}`,
        { headers: { Accept: 'text/html' } },
        2500
      );
      if (!r.ok) continue;
      const html = await r.text();
      const m = html.match(
        /<div[^>]*class="filler"[^>]*>[\s\S]*?<span[^>]*class="[^"]*\bEpisodes\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i
      );
      if (m && m[1]) {
        const parsed = parseFillerRanges(m[1]);
        if (parsed.length > 0) return parsed;
      }
      if (/class="[^"]*EpisodeList/i.test(html)) {
        return [];
      }
    } catch {
      // Try next slug
    }
  }
  return [];
}

async function translateTitlesBatchDirect(titles: string[]): Promise<string[]> {
  if (!titles.length) return [];
  const out = [...titles];
  const CHUNK = 30;
  const tasks: Array<Promise<void>> = [];

  for (let i = 0; i < titles.length; i += CHUNK) {
    const startIdx = i;
    const slice = titles
      .slice(startIdx, startIdx + CHUNK)
      .map((t) => String(t || '').replace(/\r?\n/g, ' ').trim());
    const joined = slice.join('\n');
    if (!joined.trim()) continue;
    tasks.push(
      (async () => {
        try {
          const r = await fetchWithTimeout(
            `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ru&dt=t&q=${encodeURIComponent(joined)}`,
            { headers: { Accept: 'application/json' } },
            2800
          );
          if (!r.ok) return;
          const j = await r.json();
          const fullText = Array.isArray(j?.[0])
            ? j[0].map((seg: any) => (seg && seg[0] ? String(seg[0]) : '')).join('')
            : '';
          const lines = fullText.split('\n');
          if (lines.length === slice.length) {
            for (let k = 0; k < slice.length; k++) {
              const translated = String(lines[k] || '').trim();
              if (translated) out[startIdx + k] = translated;
            }
          }
        } catch {
          // Keep original English titles on failure
        }
      })()
    );
  }

  await Promise.all(tasks);
  return out;
}

function applyKnownFillers(meta: AnimeEpisodeMeta): AnimeEpisodeMeta {
  const known = getKnownFillerEpisodes(meta.malId);
  if (!known || known.length === 0) return meta;
  const mergedSet = new Set<number>([...(meta.fillerEpisodes || []), ...known]);
  const mergedList = Array.from(mergedSet).sort((a, b) => a - b);
  const episodes = (meta.episodes || []).map((e) => ({
    ...e,
    isFiller: mergedSet.has(e.episode),
  }));
  return {
    ...meta,
    fillerEpisodes: mergedList,
    episodes,
  };
}

export async function fetchAnimeEpisodeMeta(params: {
  malId: string;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
  totalEpisodes?: number;
  serverUrl?: string;
}): Promise<AnimeEpisodeMeta> {
  const cleanMalId = String(params.malId || '').trim();
  const empty: AnimeEpisodeMeta = applyKnownFillers({
    malId: cleanMalId,
    totalPlanned: Math.max(0, Number(params.totalEpisodes || 0)),
    episodes: [],
    fillerEpisodes: [],
  });
  if (!cleanMalId) return empty;

  const cached = episodeMetaCache.get(cleanMalId);
  if (cached && Date.now() - cached.ts < META_CACHE_TTL_MS) {
    return cached.data;
  }

  const apiBase = getApiBase(params.serverUrl);
  if (apiBase) {
    try {
      const qs = new URLSearchParams({
        malId: cleanMalId,
        titleEn: params.titleEn || '',
        titleRomaji: params.titleRomaji || '',
        totalEpisodes: String(Math.max(0, Number(params.totalEpisodes || 0))),
      });
      const r = await fetchWithTimeout(`${apiBase}/api/episode-meta?${qs.toString()}`, {}, 9000);
      if (r.ok) {
        const j = await r.json();
        if (j && Array.isArray(j.episodes)) {
          const data: AnimeEpisodeMeta = applyKnownFillers({
            malId: cleanMalId,
            totalPlanned: Number(j.totalPlanned || params.totalEpisodes || j.episodes.length || 0),
            episodes: j.episodes as EpisodeMetaEntry[],
            fillerEpisodes: Array.isArray(j.fillerEpisodes) ? j.fillerEpisodes : [],
          });
          episodeMetaCache.set(cleanMalId, { ts: Date.now(), data });
          return data;
        }
      }
    } catch {
      if (Platform.OS === 'web') return empty;
    }
  }

  if (Platform.OS === 'web') return empty;

  // Native Android direct parallel pipeline (works in RF without VPN)
  const numericMal = Number(cleanMalId);
  const aniZipPromise = fetchWithTimeout(
    `https://api.ani.zip/mappings?mal_id=${encodeURIComponent(cleanMalId)}`,
    { headers: { Accept: 'application/json' } },
    5000
  )
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  const aniListQuery =
    'query($idMal:Int){Media(idMal:$idMal,type:ANIME){episodes status nextAiringEpisode{episode airingAt} airingSchedule(perPage:50){nodes{episode airingAt}}}}';
  const aniListPromise =
    Number.isInteger(numericMal) && numericMal > 0
      ? fetchWithTimeout(
          'https://graphql.anilist.co',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ query: aniListQuery, variables: { idMal: numericMal } }),
          },
          5000
        )
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
      : Promise.resolve(null);

  const knownFillers = getKnownFillerEpisodes(cleanMalId);
  const fillerPromise =
    knownFillers !== null
      ? Promise.resolve(knownFillers)
      : fetchFillerEpisodesDirect(params.titleEn, params.titleRomaji);

  const [aniZipJson, aniListJson, fillerEpisodes] = await Promise.all([
    aniZipPromise,
    aniListPromise,
    fillerPromise,
  ]);

  const fillerSet = new Set<number>(fillerEpisodes);
  const byEp = new Map<number, EpisodeMetaEntry>();
  let maxAniZipEp = 0;

  const rawEps = aniZipJson?.episodes;
  if (rawEps && typeof rawEps === 'object') {
    for (const [key, val] of Object.entries<any>(rawEps)) {
      if (!/^\d+$/.test(key)) continue;
      const epNum = Number(key);
      if (!Number.isInteger(epNum) || epNum <= 0) continue;
      if (epNum > maxAniZipEp) maxAniZipEp = epNum;
      const tObj = val?.title || {};
      const titleRu = typeof tObj.ru === 'string' ? tObj.ru.trim() : '';
      const titleEn =
        (typeof tObj.en === 'string' && tObj.en.trim()) ||
        (typeof tObj['x-jat'] === 'string' && tObj['x-jat'].trim()) ||
        '';
      const airDate =
        typeof val?.airdate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val.airdate)
          ? val.airdate.slice(0, 10)
          : null;
      byEp.set(epNum, {
        episode: epNum,
        titleRu,
        titleEn,
        airDate,
        isFiller: fillerSet.has(epNum),
      });
    }
  }

  const media = aniListJson?.data?.Media;
  const anilistEpisodes = Number(media?.episodes || 0);
  const scheduleNodes: Array<{ episode: number; airingAt: number }> = Array.isArray(
    media?.airingSchedule?.nodes
  )
    ? media.airingSchedule.nodes
    : [];

  let maxSchedEp = 0;
  let lastSchedDate: string | null = null;
  for (const node of scheduleNodes) {
    const epNum = Number(node?.episode || 0);
    if (!Number.isInteger(epNum) || epNum <= 0) continue;
    if (epNum > maxSchedEp) maxSchedEp = epNum;
    const d = toIsoDateFromUnixSec(Number(node?.airingAt || 0));
    if (d) lastSchedDate = d;
    const prev = byEp.get(epNum);
    if (prev) {
      if (d) prev.airDate = d;
    } else {
      byEp.set(epNum, {
        episode: epNum,
        titleRu: '',
        titleEn: '',
        airDate: d,
        isFiller: fillerSet.has(epNum),
      });
    }
  }

  if (media?.nextAiringEpisode?.episode) {
    const nEp = Number(media.nextAiringEpisode.episode);
    const nDate = toIsoDateFromUnixSec(Number(media.nextAiringEpisode.airingAt || 0));
    if (nEp > 0 && nDate) {
      if (nEp > maxSchedEp) maxSchedEp = nEp;
      lastSchedDate = nDate;
      const prev = byEp.get(nEp);
      if (prev) {
        if (!prev.airDate) prev.airDate = nDate;
      } else {
        byEp.set(nEp, {
          episode: nEp,
          titleRu: '',
          titleEn: '',
          airDate: nDate,
          isFiller: fillerSet.has(nEp),
        });
      }
    }
  }

  const totalPlanned = Math.max(
    Math.max(0, Number(params.totalEpisodes || 0)),
    anilistEpisodes,
    maxAniZipEp,
    maxSchedEp
  );

  // Project weekly release dates for remaining announced episodes of ongoing series
  if (totalPlanned > maxSchedEp && totalPlanned <= 60 && lastSchedDate) {
    const anchorEp = maxSchedEp > 0 ? maxSchedEp : 1;
    for (let epNum = anchorEp + 1; epNum <= totalPlanned; epNum++) {
      const prev = byEp.get(epNum);
      if (prev?.airDate) continue;
      const proj = addDaysIso(lastSchedDate, (epNum - anchorEp) * 7);
      if (prev) {
        prev.airDate = proj;
      } else {
        byEp.set(epNum, {
          episode: epNum,
          titleRu: '',
          titleEn: '',
          airDate: proj,
          isFiller: fillerSet.has(epNum),
        });
      }
    }
  }

  // Ensure filler flags are applied and list is sorted
  let episodes = Array.from(byEp.values())
    .map((e) => ({ ...e, isFiller: fillerSet.has(e.episode) }))
    .sort((a, b) => a.episode - b.episode);

  // RF-proof fallback: if both AniZip and AniList returned nothing, build episode schedule from api.yani.tv
  if (episodes.length === 0) {
    const queries = [params.titleRu, params.titleEn, params.titleRomaji]
      .map((q) => String(q || '').trim())
      .filter((q, i, a) => Boolean(q) && a.indexOf(q) === i);
    for (const q of queries) {
      try {
        const sr = await fetchWithTimeout(
          `https://api.yani.tv/search?q=${encodeURIComponent(q)}`,
          { headers: { Accept: 'application/json', 'X-Application': 'aniflow' } },
          4500
        );
        if (!sr.ok) continue;
        const sj = await sr.json();
        const list: any[] = Array.isArray(sj?.response) ? sj.response : [];
        const matched =
          (numericMal > 0 &&
            list.find((it) => Number(it?.remote_ids?.myanimelist_id) === numericMal)) ||
          list[0];
        const yaniId = matched?.anime_id;
        if (!yaniId) continue;
        const dr = await fetchWithTimeout(
          `https://api.yani.tv/anime/${encodeURIComponent(String(yaniId))}`,
          { headers: { Accept: 'application/json', 'X-Application': 'aniflow' } },
          4500
        );
        if (!dr.ok) continue;
        const dj = await dr.json();
        const epInfo = dj?.response?.episodes || {};
        const count = Math.max(Number(epInfo.count || 0), Number(epInfo.aired || 0), Number(params.totalEpisodes || 0));
        const aired = Number(epInfo.aired || 0);
        const nextDate = toIsoDateFromUnixSec(Number(epInfo.next_date || 0));
        if (count > 0 && count <= 60) {
          const built: EpisodeMetaEntry[] = [];
          for (let epNum = 1; epNum <= count; epNum++) {
            let airDate: string | null = null;
            if (nextDate && aired > 0) {
              airDate = addDaysIso(nextDate, (epNum - (aired + 1)) * 7);
            }
            built.push({
              episode: epNum,
              titleRu: '',
              titleEn: '',
              airDate,
              isFiller: fillerSet.has(epNum),
            });
          }
          episodes = built;
          break;
        }
      } catch {
        // Try next query
      }
    }
  }

  // Batch-translate missing Russian titles (cap first 100 missing to stay fast on huge series)
  const missingIndices: number[] = [];
  const toTranslate: string[] = [];
  episodes.forEach((ep, idx) => {
    if (!ep.titleRu && ep.titleEn && toTranslate.length < 100) {
      missingIndices.push(idx);
      toTranslate.push(ep.titleEn);
    }
  });
  if (toTranslate.length > 0) {
    const translated = await translateTitlesBatchDirect(toTranslate);
    for (let k = 0; k < missingIndices.length; k++) {
      const t = translated[k];
      if (t && t !== toTranslate[k]) {
        episodes[missingIndices[k]].titleRu = t;
      }
    }
  }

  const data: AnimeEpisodeMeta = {
    malId: cleanMalId,
    totalPlanned,
    episodes,
    fillerEpisodes,
  };
  episodeMetaCache.set(cleanMalId, { ts: Date.now(), data });
  return data;
}
