import { Platform } from 'react-native';
import type { RuVoiceOption, VideoStreamVariant } from '../types/anime';

const yaniIdCache = new Map<string, string>();
const ruVoiceListCache = new Map<string, { ts: number; options: RuVoiceOption[] }>();
const ruVoiceInFlight = new Map<string, Promise<RuVoiceOption[]>>();
const RU_VOICE_CACHE_TTL_MS = 15 * 60 * 1000;
const RU_VOICE_EMPTY_TTL_MS = 90 * 1000;
const SOURCE_META_CACHE_TTL_MS = 10 * 60 * 1000;
const anilibriaReleaseCache = new Map<string, { ts: number; detail: any | null }>();
const animeonInfoCache = new Map<string, { ts: number; info: any | null }>();
const yaniVideosCache = new Map<string, { ts: number; videos: any[]; hasFullDub: boolean }>();

export function getSharedYaniId(malId: string): string {
  return yaniIdCache.get(String(malId || '').trim()) || '';
}

export function setSharedYaniId(malId: string, yaniId: string): void {
  const k = String(malId || '').trim();
  const v = String(yaniId || '').trim();
  if (k && v) yaniIdCache.set(k, v);
}

export function getSharedYaniVideos(malId: string): any[] | null {
  const k = String(malId || '').trim();
  if (!k) return null;
  const cached = yaniVideosCache.get(k);
  if (cached && Date.now() - cached.ts < SOURCE_META_CACHE_TTL_MS) {
    return cached.videos;
  }
  return null;
}

export function getCachedRuVoiceOptions(
  malId: string,
  episode: number
): RuVoiceOption[] | null {
  const key = `${String(malId || '').trim()}:${Math.max(1, episode || 1)}`;
  const cached = ruVoiceListCache.get(key);
  if (!cached) return null;
  const ttl = cached.options.length > 0 ? RU_VOICE_CACHE_TTL_MS : RU_VOICE_EMPTY_TTL_MS;
  if (Date.now() - cached.ts < ttl) {
    return cached.options;
  }
  return null;
}
const ANILIBRIA_BASES = [
  'https://aniliberty.top/api/v1',
  'https://anilibria.top/api/v1',
  'https://api.anilibria.app/api/v1',
] as const;
let activeAnilibriaBase: string = ANILIBRIA_BASES[0];

function getOrderedAnilibriaBases(): string[] {
  return [
    activeAnilibriaBase,
    ...ANILIBRIA_BASES.filter((b) => b !== activeAnilibriaBase),
  ];
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 4500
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

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64Utf8(b64Input: string): string {
  const clean = b64Input.replace(/[^A-Za-z0-9+/=]/g, '');
  const bytes: number[] = [];
  let i = 0;
  while (i < clean.length) {
    const e1 = B64_CHARS.indexOf(clean[i++]);
    const e2 = B64_CHARS.indexOf(clean[i++]);
    const c3 = clean[i++];
    const c4 = clean[i++];
    const e3 = c3 === '=' || c3 === undefined ? -1 : B64_CHARS.indexOf(c3);
    const e4 = c4 === '=' || c4 === undefined ? -1 : B64_CHARS.indexOf(c4);
    if (e1 < 0 || e2 < 0) break;
    bytes.push((e1 << 2) | (e2 >> 4));
    if (e3 >= 0) bytes.push(((e2 & 15) << 4) | (e3 >> 2));
    if (e4 >= 0) bytes.push(((e3 & 3) << 6) | e4);
  }
  try {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
    }
  } catch {
    // Fallback below
  }
  let out = '';
  for (let j = 0; j < bytes.length; j++) {
    out += String.fromCharCode(bytes[j]);
  }
  try {
    return decodeURIComponent(escape(out));
  } catch {
    return out;
  }
}

export function decodeKodikSrc(enc: string): string {
  const raw = String(enc || '').trim();
  if (!raw) return '';
  if (/^(https?:)?\/\//i.test(raw) && raw.includes('.m3u8')) {
    return raw.startsWith('//') ? `https:${raw}` : raw;
  }
  const tryShift = (shift: number): string => {
    const rot = raw.replace(/[a-zA-Z]/g, (c) => {
      const base = c <= 'Z' ? 65 : 97;
      return String.fromCharCode(((c.charCodeAt(0) - base + shift) % 26) + base);
    });
    const pad = rot + '='.repeat((4 - (rot.length % 4)) % 4);
    return decodeBase64Utf8(pad);
  };

  const first = tryShift(18);
  if (first.includes('//') && (first.includes('.m3u8') || first.includes('kodik') || first.includes('cdn'))) {
    return first.startsWith('//') ? `https:${first}` : first;
  }

  for (let shift = 1; shift < 26; shift++) {
    if (shift === 18) continue;
    const dec = tryShift(shift);
    if (dec.includes('//') && (dec.includes('.m3u8') || dec.includes('kodik') || dec.includes('cdn'))) {
      return dec.startsWith('//') ? `https:${dec}` : dec;
    }
  }
  return '';
}

export interface RuStudioClassifyContext {
  isOfficialRuLicense?: boolean;
  cvhVoiceType?: string;
  yaniHasFullDub?: boolean;
}

const yaniFullDubCache = new Map<string, boolean>();

async function fetchYaniHasFullDubNative(malId: string, yaniId: string): Promise<boolean> {
  const key = String(malId || yaniId || '').trim();
  if (!key || !yaniId) return false;
  if (yaniFullDubCache.has(key)) {
    return yaniFullDubCache.get(key) === true;
  }
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : null;
  try {
    const r = await fetch(`https://api.yani.tv/anime/${encodeURIComponent(String(yaniId))}`, {
      headers: { Accept: 'application/json', 'X-Application': 'aniflow' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!r.ok) {
      yaniFullDubCache.set(key, false);
      return false;
    }
    const j = await r.json();
    const trs: any[] = Array.isArray(j?.response?.translates) ? j.response.translates : [];
    const hasFullDub = trs.some(
      (t) =>
        Number(t?.value) === 1 ||
        t?.href === 'dubbing' ||
        /полное\s+дублир/i.test(String(t?.title || ''))
    );
    yaniFullDubCache.set(key, hasFullDub);
    return hasFullDub;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function normalizeStudioKey(rawStudio: string): string {
  const k = String(rawStudio || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/^(?:озвучка|дубляж)\s+/i, '')
    .replace(/_tv$/i, '')
    .replace(/[^a-zа-я0-9]+/gi, '');
  if (!k) return '';
  if (k === 'studioband' || k === 'студийнаябанда') return 'studioband';
  if (k === 'anilibria' || k === 'anilibriatv' || k === 'анилибрия' || k === 'aniliberty') return 'anilibria';
  if (k === 'amber' || k === 'амбер') return 'amber';
  if (k === 'anidub' || k === 'anidubonline') return 'anidub';
  if (k === 'shiza' || k === 'shizaproject') return 'shiza';
  if (k === 'dreamcast') return 'dreamcast';
  if (k === 'jam' || k === 'jamclub') return 'jam';
  if (k === 'тодубляжная' || k === 'дубляжная') return 'dublyazhnaya';
  if (k === 'freedub' || k === 'freedubstudio') return 'freedub';
  return k;
}

const officialRuLicenseCache = new Map<string, boolean>();
const OFFICIAL_RU_LICENSOR_RE =
  /кинопоиск|kinopoisk|\bdeep\b|вольга|экспонента|пионер|capella|истари|каро|русский\s*репортаж|reanimedia|реанимедиа/i;

export async function fetchIsOfficialRuLicense(malId: string): Promise<boolean> {
  const key = String(malId || '').trim();
  if (!key) return false;
  if (officialRuLicenseCache.has(key)) {
    return officialRuLicenseCache.get(key) === true;
  }
  try {
    const res = await fetchWithTimeout(
      `https://shikimori.io/api/animes/${encodeURIComponent(key)}`,
      { headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' } },
      1800
    );
    if (!res.ok) {
      officialRuLicenseCache.set(key, false);
      return false;
    }
    const data = await res.json();
    const licensors: string[] = Array.isArray(data?.licensors)
      ? data.licensors.map((x: any) => String(x || ''))
      : [];
    const matched = licensors.some((l) => OFFICIAL_RU_LICENSOR_RE.test(l));
    officialRuLicenseCache.set(key, matched);
    return matched;
  } catch {
    return false;
  }
}

const UNCENSORED_TAG_RE = /без\s*цензур|uncensored|\bbd\b|blu-?ray/i;
const CENSORED_TAG_RE = /цензур|censored|\btv\b.*ценз/i;
const OFFICIAL_DUB_PARTNER_RE =
  /\bdeep\b|wakanim|crunchyroll|дубляжная|force\s*media|flarrow|реанимедиа|reanimedia|red\s*head\s*sound|\brhs\b|пифагор|мосфильм|невафильм|кинопоиск|амедиатека/i;
const HYBRID_CONNECTOR_RE = /(?:\s*(?:&|\+|\/)\s*|\s+(?:x|х|и|feat\.?|with)\s+)/i;

export function classifyAndScoreRuStudio(
  rawDubbing: string,
  ctx?: RuStudioClassifyContext
): {
  studio: string;
  isDub: boolean;
  isUncensoredDub: boolean;
  priorityScore: number;
  cvhVoiceTypeKnown?: boolean;
} {
  const raw = String(rawDubbing || '').trim();
  const studio = raw
    .replace(/^(?:Озвучка|Дубляж)\s+/i, '')
    .trim() || raw || 'RU Озвучка';

  const isExplicitDub =
    /(?:^|[\s([\-–])(?:полный\s+)?дубляж(?:$|[\s)\]\-–,.])|дублированн|полное\s+дублирование/i.test(
      raw
    );
  const isKnownVoiceover =
    /amazing\s*dubbing|anilibria|анилибрия|anidub|dream\s*cast|shiza|anistar|animevost|animedia|onwave|anibaza|anifilm|anirise|anilot|anifame|aniplague|kansai|youkai|dubclub|tvshows|\b2x2\b|\bjam\b|winmedia|hdrezka|bebradub|fumodub|freedub|kriodub|2d-dub|nomi\s*dub|бубняж|комната\s*диди|кладбище\s*топовых/i.test(
      raw
    );
  const isHybridOfficialDub =
    OFFICIAL_DUB_PARTNER_RE.test(raw) && HYBRID_CONNECTOR_RE.test(raw) && isKnownVoiceover;
  const isAlwaysDubStudio =
    /flarrow|crunchyroll|реанимедиа|reanimedia|мосфильм|невафильм|пифагор|red\s*head\s*sound|\brhs\b|force\s*media|дубляжная|\bdeep\b|рудуб|rudub|кириллица|искусство\s*дубляжа|св-дубль|арк-тв/i.test(
      raw
    );
  const isStudioBandDub =
    /studioband|studio\s*band|студийная\s*банда/i.test(raw) && Boolean(ctx?.yaniHasFullDub);
  const isAmberDub =
    /\bamber\b|амбер/i.test(raw) && Boolean(ctx?.yaniHasFullDub || ctx?.isOfficialRuLicense);
  const cvhType = String(ctx?.cvhVoiceType || '').trim();
  let isDub: boolean;
  let cvhVoiceTypeKnown = false;
  if (/дубляж/i.test(cvhType)) {
    isDub = true;
    cvhVoiceTypeKnown = true;
  } else if (/многоголос|закадр|одноголос|двухголос|любительск/i.test(cvhType)) {
    isDub = isExplicitDub || isHybridOfficialDub;
    cvhVoiceTypeKnown = true;
  } else {
    isDub =
      isExplicitDub ||
      isHybridOfficialDub ||
      (!isKnownVoiceover && (isAlwaysDubStudio || isStudioBandDub || isAmberDub));
  }

  const isUncensoredDub = Boolean(isDub && (isHybridOfficialDub || UNCENSORED_TAG_RE.test(raw)));

  let score = 100;
  if (isDub) {
    if (isExplicitDub) score = 1200;
    else if (/studioband|studio\s*band|студийная\s*банда/i.test(raw)) score = 1180;
    else if (/flarrow|реанимедиа|reanimedia/i.test(raw)) score = 1150;
    else if (/crunchyroll/i.test(raw)) score = 1130;
    else if (/red\s*head\s*sound|\brhs\b|мосфильм|невафильм|пифагор/i.test(raw)) score = 1110;
    else if (isHybridOfficialDub) score = 1105;
    else if (/\bamber\b|амбер/i.test(raw)) score = 1095;
    else if (/дубляжная|force\s*media|\bdeep\b/i.test(raw)) score = 1080;
    else score = 1020;
  } else {
    const multiVoiceRanking: [RegExp, number][] = [
      [/studioband|studio\s*band|студийная\s*банда/i, 880],
      [/\bamber\b|амбер/i, 860],
      [/anilibria|анилибрия/i, 850],
      [/dream\s*cast/i, 820],
      [/\bjam\b/i, 790],
      [/tvshows/i, 760],
      [/anidub/i, 700],
      [/shiza/i, 670],
      [/onwave/i, 640],
      [/animedia/i, 610],
      [/anibaza/i, 580],
      [/animevost/i, 550],
      [/anistar/i, 520],
      [/youkai/i, 500],
      [/amazing\s*dubbing/i, 490],
      [/dubclub/i, 480],
    ];
    for (const [re, s] of multiVoiceRanking) {
      if (re.test(raw)) {
        score = s;
        break;
      }
    }
  }

  if (UNCENSORED_TAG_RE.test(raw)) score += 35;
  else if (CENSORED_TAG_RE.test(raw)) score -= 35;

  return { studio, isDub, isUncensoredDub, priorityScore: score, cvhVoiceTypeKnown };
}

function getApiBase(serverUrl?: string): string {
  const raw = (serverUrl || '').trim().replace(/\/+$/, '');
  return Platform.OS === 'web' ? raw || 'http://localhost:4000' : raw;
}

function normalizeMatchTitle(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreAnilibriaCandidate(
  item: any,
  queries: string[],
  targetYear?: number | null
): number {
  const candidates = [
    item?.name?.main,
    item?.name?.english,
    item?.alias,
  ]
    .filter(Boolean)
    .map((s: string) => normalizeMatchTitle(String(s)));

  if (!candidates.length) return -1;

  let bestTextScore = 0;
  for (const qRaw of queries) {
    const q = normalizeMatchTitle(qRaw);
    if (!q) continue;
    const qWords = q.split(' ').filter((w) => w.length >= 2);
    for (const c of candidates) {
      if (c === q) {
        bestTextScore = Math.max(bestTextScore, 100);
        continue;
      }
      const cWordsArr = c.split(' ').filter((w) => w.length >= 2);
      if (c.startsWith(q + ' ') && qWords.length >= 2) {
        bestTextScore = Math.max(bestTextScore, 65);
        continue;
      }
      if (q.startsWith(c + ' ') && cWordsArr.length >= 2) {
        bestTextScore = Math.max(bestTextScore, 65);
        continue;
      }
      if (qWords.length >= 2) {
        const cWords = new Set(cWordsArr);
        let hits = 0;
        for (const w of qWords) {
          if (cWords.has(w)) hits += 1;
        }
        const ratio = hits / qWords.length;
        if (hits === qWords.length) {
          bestTextScore = Math.max(bestTextScore, 75);
        } else if (ratio >= 0.75) {
          bestTextScore = Math.max(bestTextScore, 50);
        }
      }
    }
  }

  if (bestTextScore < 50) return -1;

  let score = bestTextScore;
  if (targetYear && Number(item?.year) === Number(targetYear)) {
    score += 40;
  } else if (targetYear && Number(item?.year) > 0 && Math.abs(Number(item.year) - Number(targetYear)) <= 1) {
    score += 10;
  }
  return score;
}

async function fetchAnilibriaEpisodeOption(params: {
  malId?: string;
  episode: number;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
  year?: number | null;
}): Promise<RuVoiceOption[]> {
  const buildResultFromDetail = (detail: any): RuVoiceOption[] => {
    if (!detail) return [];
    const relId = detail.id;
    const episodes = Array.isArray(detail?.episodes) ? detail.episodes : [];
    const alEpCount = episodes.length;
    const ep = episodes.find((e: any) => Number(e?.ordinal) === params.episode);
    if (!ep) return [];
    const directVariants: VideoStreamVariant[] = [];
    if (ep.hls_1080) {
      directVariants.push({ quality: '1080p', height: 1080, url: ep.hls_1080, type: 'hls' });
    }
    if (ep.hls_720) {
      directVariants.push({ quality: '720p', height: 720, url: ep.hls_720, type: 'hls' });
    }
    if (ep.hls_480) {
      directVariants.push({ quality: '480p', height: 480, url: ep.hls_480, type: 'hls' });
    }
    if (directVariants.length === 0) return [];
    const cls = classifyAndScoreRuStudio('Озвучка AniLibria');
    const has1080 = directVariants.some((v) => (v.height || 0) >= 1080);
    return [
      {
        id: `anilibria-${relId}-${params.episode}`,
        studio: cls.studio,
        rawDubbing: 'Озвучка AniLibria',
        player: has1080 ? 'AniLibria 1080p HLS' : 'AniLibria HLS',
        embedUrl: `direct:${directVariants[0].url}`,
        directVariants,
        maxHeight: Math.max(...directVariants.map((v) => v.height || 0)),
        isDub: false,
        priorityScore: cls.priorityScore,
        ...(alEpCount > 0 ? { episodeCount: alEpCount } : {}),
      },
    ];
  };

  const queries = [params.titleRu, params.titleEn, params.titleRomaji]
    .map((q) => (q || '').trim())
    .filter((q, i, a) => Boolean(q) && a.indexOf(q) === i)
    .slice(0, 2);
  const relCacheKey =
    String(params.malId || '').trim() || normalizeMatchTitle(queries[0] || '');

  if (relCacheKey) {
    const cachedRel = anilibriaReleaseCache.get(relCacheKey);
    if (cachedRel && Date.now() - cachedRel.ts < SOURCE_META_CACHE_TTL_MS) {
      return buildResultFromDetail(cachedRel.detail);
    }
  }

  const bases = getOrderedAnilibriaBases();
  let anySearchResponded = false;

  for (const q of queries) {
    let searchBase: string | null = null;
    let list: any[] | null = null;
    for (const base of bases) {
      try {
        const sRes = await fetchWithTimeout(
          `${base}/app/search/releases?query=${encodeURIComponent(q)}`,
          { headers: { Accept: 'application/json' } },
          3200
        );
        if (!sRes.ok) {
          if (sRes.status >= 500) continue;
          break;
        }
        const parsed = await sRes.json();
        if (Array.isArray(parsed)) {
          anySearchResponded = true;
          searchBase = base;
          activeAnilibriaBase = base;
          list = parsed;
          break;
        }
      } catch {
        // Try next AniLibria mirror (e.g. aniliberty.top in RF)
      }
    }
    if (!searchBase || !Array.isArray(list) || list.length === 0) continue;

    try {
      let bestItem: any = null;
      let bestScore = -1;
      for (const item of list) {
        const sc = scoreAnilibriaCandidate(item, queries, params.year);
        if (sc > bestScore) {
          bestScore = sc;
          bestItem = item;
        }
      }
      const relId = bestItem?.id;
      if (!relId) continue;
      let detail: any = null;
      for (const base of [searchBase, ...bases.filter((b) => b !== searchBase)]) {
        try {
          const dRes = await fetchWithTimeout(
            `${base}/anime/releases/${encodeURIComponent(String(relId))}`,
            { headers: { Accept: 'application/json' } },
            3200
          );
          if (!dRes.ok) {
            if (dRes.status >= 500) continue;
            break;
          }
          detail = await dRes.json();
          activeAnilibriaBase = base;
          break;
        } catch {
          // Try next mirror
        }
      }
      if (!detail) continue;
      if (relCacheKey) {
        anilibriaReleaseCache.set(relCacheKey, { ts: Date.now(), detail });
      }
      const built = buildResultFromDetail(detail);
      if (built.length > 0) return built;
      return [];
    } catch {
      // Ignore fallback errors
    }
  }
  if (relCacheKey && anySearchResponded) {
    anilibriaReleaseCache.set(relCacheKey, { ts: Date.now(), detail: null });
  }
  return [];
}

const cvhPlaylistCache = new Map<string, { ts: number; items: any[] }>();
const CVH_CACHE_TTL_MS = 10 * 60 * 1000;

async function fetchCvhPlaylistNative(malId: string): Promise<any[]> {
  const key = String(malId || '').trim();
  if (!key) return [];
  const cached = cvhPlaylistCache.get(key);
  if (cached && Date.now() - cached.ts < CVH_CACHE_TTL_MS) {
    return cached.items;
  }
  try {
    const res = await fetchWithTimeout(
      `https://plapi.cdnvideohub.com/api/v1/player/sv/playlist?pub=1124&aggr=mali&id=${encodeURIComponent(key)}`,
      {
        headers: {
          Accept: 'application/json',
          Origin: 'https://anime-bit.ru',
          Referer: 'https://anime-bit.ru/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        },
      },
      4000
    );
    if (!res.ok || res.status === 204) {
      cvhPlaylistCache.set(key, { ts: Date.now(), items: [] });
      return [];
    }
    const text = await res.text();
    if (!text) {
      cvhPlaylistCache.set(key, { ts: Date.now(), items: [] });
      return [];
    }
    const data = JSON.parse(text);
    const items = Array.isArray(data?.items) ? data.items : [];
    cvhPlaylistCache.set(key, { ts: Date.now(), items });
    return items;
  } catch {
    return [];
  }
}

function buildCvhOriginalJpOptionNative(
  malId: string,
  episode: number,
  items: any[]
): RuVoiceOption | null {
  if (!Array.isArray(items) || !items.length) return null;
  const candidates = items.filter(
    (it) =>
      it &&
      (Number(it.episode) === episode ||
        (episode === 1 && (it.episode == null || Number(it.episode) === 0))) &&
      it.vkId &&
      /субтитр|оригинал|япон/i.test(`${it.voiceType || ''} ${it.voiceStudio || ''}`)
  );
  if (!candidates.length) return null;
  const score = (it: any) => {
    const s = String(it.voiceStudio || '').trim().toLowerCase();
    let sc = 0;
    if (Number(it.season || 1) === 1) sc += 50;
    if (!s || /оригинал|япон|jap/.test(s)) sc += 30;
    else if (/subvost/.test(s)) sc += 20;
    else if (/medusasub/.test(s)) sc += 15;
    return sc;
  };
  const chosen = [...candidates].sort((a, b) => score(b) - score(a))[0];
  if (!chosen?.vkId) return null;
  return {
    id: `cvh-jp-${malId}-${chosen.vkId}`,
    studio: 'Японский оригинал',
    rawDubbing: 'Японский оригинал',
    player: 'CVH 1080p',
    embedUrl: `cvh:${chosen.vkId}`,
    isDub: false,
    isOriginalJp: true,
    jpSourceKind: 'cvh',
    priorityScore: 9999,
    maxHeight: 1080,
  };
}

function buildCvhEpisodeOptionsNative(
  malId: string,
  episode: number,
  items: any[],
  classifyCtx: RuStudioClassifyContext
): Array<RuVoiceOption & { _cvhVoiceTypeKnown?: boolean }> {
  if (!Array.isArray(items) || !items.length) return [];
  const epMatches = items.filter(
    (it) =>
      it &&
      (Number(it.episode) === episode ||
        (episode === 1 && (it.episode == null || Number(it.episode) === 0))) &&
      it.vkId &&
      !/субтитр/i.test(String(it.voiceType || ''))
  );
  if (!epMatches.length) return [];
  const season1 = epMatches.filter((it) => Number(it.season || 1) === 1);
  const chosen = season1.length > 0 ? season1 : epMatches;
  const targetSeason = Number(chosen[0]?.season || 1);
  const epSetsByStudio = new Map<string, Set<number>>();
  for (const it of items) {
    if (!it || !it.vkId || /субтитр/i.test(String(it.voiceType || ''))) continue;
    if (Number(it.season || 1) !== targetSeason) continue;
    const epNum = Number(it.episode) || (it.episode == null ? 1 : 0);
    if (epNum <= 0) continue;
    const vt = String(it.voiceType || '').trim();
    const rawStudio =
      String(it.voiceStudio || '').trim() ||
      (vt && !/неизвест/i.test(vt) ? `Озвучка (${vt})` : 'Озвучка CVH');
    const sk = rawStudio.toLowerCase();
    let set = epSetsByStudio.get(sk);
    if (!set) {
      set = new Set<number>();
      epSetsByStudio.set(sk, set);
    }
    set.add(epNum);
  }

  return chosen.map((it) => {
    const vt = String(it.voiceType || '').trim();
    const rawStudio =
      String(it.voiceStudio || '').trim() ||
      (vt && !/неизвест/i.test(vt) ? `Озвучка (${vt})` : 'Озвучка CVH');
    const cls = classifyAndScoreRuStudio(rawStudio, {
      ...classifyCtx,
      cvhVoiceType: vt,
    });
    const cnt = epSetsByStudio.get(rawStudio.toLowerCase())?.size || 0;
    return {
      id: `cvh-${malId}-${it.vkId}`,
      studio: cls.studio,
      rawDubbing: rawStudio,
      player: 'CVH 1080p',
      embedUrl: `cvh:${it.vkId}`,
      isDub: cls.isDub,
      isUncensoredDub: cls.isUncensoredDub,
      priorityScore: cls.priorityScore,
      maxHeight: 1080,
      ...(cnt > 0 ? { episodeCount: cnt } : {}),
      _cvhVoiceTypeKnown: cls.cvhVoiceTypeKnown,
    };
  });
}

async function resolveCvhStreamVariantsNative(vkId: string): Promise<VideoStreamVariant[]> {
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';
  try {
    const vr = await fetchWithTimeout(
      `https://plapi.cdnvideohub.com/api/v1/player/sv/video/${encodeURIComponent(String(vkId))}`,
      {
        headers: {
          Accept: 'application/json',
          Origin: 'https://anime-bit.ru',
          Referer: 'https://anime-bit.ru/',
          'User-Agent': ua,
        },
      },
      6000
    );
    if (!vr.ok) return [];
    const vj = await vr.json();
    const sources = vj?.sources || {};
    const hlsUrl = typeof sources.hlsUrl === 'string' ? sources.hlsUrl.trim() : '';

    if (hlsUrl) {
      try {
        // Do NOT send Referer/Origin to vkuser.net!
        const mr = await fetchWithTimeout(hlsUrl, { headers: { 'User-Agent': ua } }, 6000);
        if (mr.ok) {
          const masterTxt = await mr.text();
          const lines = masterTxt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          const byHeight = new Map<number, { height: number; bandwidth: number; url: string }>();
          for (let i = 0; i < lines.length; i++) {
            if (/^#EXT-X-STREAM-INF:/i.test(lines[i])) {
              const rm = lines[i].match(/RESOLUTION=\s*\d+x(\d+)/i);
              const bm = lines[i].match(/BANDWIDTH=\s*(\d+)/i);
              let uriLine = '';
              for (let j = i + 1; j < lines.length; j++) {
                if (!lines[j].startsWith('#')) {
                  uriLine = lines[j];
                  i = j;
                  break;
                }
              }
              if (rm && uriLine) {
                const height = Number(rm[1]);
                const bandwidth = bm ? Number(bm[1]) : 0;
                const absUrl = new URL(uriLine, hlsUrl).href;
                const prev = byHeight.get(height);
                if (!prev || bandwidth > prev.bandwidth) {
                  byHeight.set(height, { height, bandwidth, url: absUrl });
                }
              }
            }
          }
          if (byHeight.size > 0) {
            return Array.from(byHeight.values())
              .sort((a, b) => b.height - a.height)
              .map((v) => ({
                quality: `${v.height}p`,
                height: v.height,
                url: v.url,
                type: 'hls',
                // okcdn.ru/vkuser.net validates srcAg/CHROME against User-Agent (no Referer/Origin!)
                headers: { 'User-Agent': ua },
              }));
          }
        }
      } catch {
        // Fall through to MP4 fallback below
      }
    }

    const mp4Candidates: Array<[string, number]> = [
      ['mpegFullHdUrl', 1080],
      ['mpegHighUrl', 720],
      ['mpegMediumUrl', 480],
      ['mpegLowUrl', 360],
    ];
    const mp4Variants: VideoStreamVariant[] = [];
    for (const [key, height] of mp4Candidates) {
      const u = typeof sources[key] === 'string' ? sources[key].trim() : '';
      if (u && /^https?:\/\//i.test(u)) {
        mp4Variants.push({
          quality: `${height}p`,
          height,
          url: u,
          type: 'mp4',
          // okcdn.ru/vkuser.net validates srcAg/CHROME against User-Agent (no Referer/Origin!)
          headers: { 'User-Agent': ua },
        });
      }
    }
    return mp4Variants;
  } catch {
    return [];
  }
}

/**
 * Fetch Russian voiceover & dubbing studio options (excluding subtitles completely),
 * merging AniLibria 1080p HLS + CVH 1080p + AnimeOn + YummyAnime Kodik, sorted with full dubbing studios first.
 */
export async function fetchRuVoiceOptions(params: {
  malId: string;
  episode: number;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
  year?: number | null;
  serverUrl?: string;
}): Promise<RuVoiceOption[]> {
  const cleanMalId = String(params.malId || '').trim();
  const cleanEp = Math.max(1, params.episode || 1);
  const cacheKey = cleanMalId ? `${cleanMalId}:${cleanEp}` : '';

  if (cacheKey) {
    const cached = getCachedRuVoiceOptions(cleanMalId, cleanEp);
    if (cached) return cached;
    const inflight = ruVoiceInFlight.get(cacheKey);
    if (inflight) return inflight;
  }

  const run = (async (): Promise<RuVoiceOption[]> => {
    const apiBase = getApiBase(params.serverUrl);
    if (apiBase) {
      try {
        const qs = new URLSearchParams({
          malId: params.malId || '',
          episode: String(params.episode),
          titleRu: params.titleRu || '',
          titleEn: params.titleEn || '',
          titleRomaji: params.titleRomaji || '',
          year: params.year ? String(params.year) : '',
        });
        const res = await fetch(`${apiBase}/api/ru-voice/list?${qs.toString()}`);
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json?.options)) {
            const opts = json.options as RuVoiceOption[];
            if (cacheKey) ruVoiceListCache.set(cacheKey, { ts: Date.now(), options: opts });
            return opts;
          }
        }
      } catch {
        if (Platform.OS === 'web') return [];
      }
    }

    if (Platform.OS === 'web') return [];
    const opts = await fetchRuVoiceOptionsNativeImpl(params);
    if (cacheKey) ruVoiceListCache.set(cacheKey, { ts: Date.now(), options: opts });
    return opts;
  })();

  if (cacheKey) {
    ruVoiceInFlight.set(cacheKey, run);
    run.finally(() => {
      if (ruVoiceInFlight.get(cacheKey) === run) {
        ruVoiceInFlight.delete(cacheKey);
      }
    });
  }
  return run;
}

async function fetchRuVoiceOptionsNativeImpl(params: {
  malId: string;
  episode: number;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
  year?: number | null;
  serverUrl?: string;
}): Promise<RuVoiceOption[]> {

  // Native direct parallel lookup: AniLibria 1080p/720p + CVH 1080p + AnimeOn (Kodik + self-hosted meta) + YummyAnime (Kodik + fullDub) + RU license check
  const fetchYaniNative = async (): Promise<{
    items: Array<{ id: string; rawDubbing: string; player: string; embedUrl: string; episodeCount?: number }>;
    hasFullDub: boolean;
    bestSub?: { rawDubbing: string; embedUrl: string; score: number };
  }> => {
    const parseYaniVideos = (videos: any[], hasFullDub: boolean) => {
      const epSetsByDub = new Map<string, Set<string>>();
      for (const v of videos) {
        if (!v) continue;
        const playerName = String(v.data?.player || '');
        const rawDub = String(v.data?.dubbing || '').trim();
        if (!/kodik/i.test(playerName)) continue;
        if (!rawDub || /субтитр|\bsub\b|\bsubs\b/i.test(rawDub)) continue;
        const num = String(v.number || '').trim();
        if (!num) continue;
        const dk = rawDub.toLowerCase();
        let set = epSetsByDub.get(dk);
        if (!set) {
          set = new Set<string>();
          epSetsByDub.set(dk, set);
        }
        set.add(num);
      }
      const out: Array<{ id: string; rawDubbing: string; player: string; embedUrl: string; episodeCount?: number }> = [];
      let bestSub: { rawDubbing: string; embedUrl: string; score: number } | undefined;
      for (const v of videos) {
        if (!v || String(v.number) !== String(params.episode)) continue;
        const playerName = String(v.data?.player || '');
        const rawDub = String(v.data?.dubbing || '').trim();
        if (!/kodik/i.test(playerName)) continue;
        if (typeof v.iframe_url !== 'string' || !v.iframe_url) continue;
        const normUrl = v.iframe_url.startsWith('//') ? `https:${v.iframe_url}` : v.iframe_url;
        if (/субтитр|\bsub\b|\bsubs\b/i.test(rawDub)) {
          const sc = /crunchyroll/i.test(rawDub) ? 2 : 1;
          if (!bestSub || sc > bestSub.score) {
            bestSub = { rawDubbing: rawDub, embedUrl: normUrl, score: sc };
          }
          continue;
        }
        if (!rawDub) continue;
        const cnt = epSetsByDub.get(rawDub.toLowerCase())?.size || 0;
        out.push({
          id: `kodik-${v.video_id || rawDub.toLowerCase().replace(/\s+/g, '-')}`,
          rawDubbing: rawDub,
          player: playerName,
          embedUrl: normUrl,
          ...(cnt > 0 ? { episodeCount: cnt } : {}),
        });
      }
      return { items: out, hasFullDub, bestSub };
    };

    if (params.malId) {
      const cachedVideos = yaniVideosCache.get(params.malId);
      if (cachedVideos && Date.now() - cachedVideos.ts < SOURCE_META_CACHE_TTL_MS) {
        return parseYaniVideos(cachedVideos.videos, cachedVideos.hasFullDub);
      }
    }

    let yaniId = params.malId ? yaniIdCache.get(params.malId) || '' : '';
    if (!yaniId) {
      const queries = [params.titleRu, params.titleEn, params.titleRomaji]
        .map((q) => (q || '').trim())
        .filter((q, i, a) => Boolean(q) && a.indexOf(q) === i)
        .slice(0, 2);

      for (const q of queries) {
        try {
          const sRes = await fetchWithTimeout(
            `https://api.yani.tv/search?q=${encodeURIComponent(q)}`,
            { headers: { Accept: 'application/json', 'X-Application': 'aniflow' } },
            3500
          );
          if (!sRes.ok) continue;
          const sJson = await sRes.json();
          const list = Array.isArray(sJson?.response) ? sJson.response : [];
          if (!list.length) continue;
          const matched =
            (params.malId &&
              list.find((it: any) => String(it?.remote_ids?.myanimelist_id || '') === params.malId)) ||
            list[0];
          if (matched?.anime_id) {
            yaniId = String(matched.anime_id);
            if (params.malId) yaniIdCache.set(params.malId, yaniId);
            break;
          }
        } catch {}
      }
    }
    if (!yaniId) return { items: [], hasFullDub: false };
    try {
      const [vRes, hasFullDub] = await Promise.all([
        fetchWithTimeout(
          `https://api.yani.tv/anime/${encodeURIComponent(yaniId)}/videos`,
          { headers: { Accept: 'application/json', 'X-Application': 'aniflow' } },
          4000
        ),
        fetchYaniHasFullDubNative(params.malId, yaniId),
      ]);
      if (!vRes.ok) return { items: [], hasFullDub };
      const vJson = await vRes.json();
      const videos = Array.isArray(vJson?.response) ? vJson.response : [];
      if (params.malId) {
        yaniVideosCache.set(params.malId, { ts: Date.now(), videos, hasFullDub });
      }
      return parseYaniVideos(videos, hasFullDub);
    } catch {
      return { items: [], hasFullDub: false };
    }
  };

  const fetchAnimeOnNative = async (): Promise<{
    kodikItems: Array<{ cleanName: string; player: string; embedUrl: string; episodeCount?: number }>;
    aoAnimeId: string;
    aoPageUrl: string;
    aoSelfHostedMap: Map<string, string>;
    aoJpTrackName: string;
    bestKodikSub?: { rawDubbing: string; embedUrl: string; score: number };
  }> => {
    const empty = {
      kodikItems: [],
      aoAnimeId: '',
      aoPageUrl: '',
      aoSelfHostedMap: new Map<string, string>(),
      aoJpTrackName: '',
      bestKodikSub: undefined as { rawDubbing: string; embedUrl: string; score: number } | undefined,
    };
    if (!params.malId) return empty;

    const parseAoInfo = (info: any) => {
      if (!info) return empty;
      const aoAnimeId = typeof info?.id === 'string' ? info.id.trim() : '';
      const kodikItems: Array<{ cleanName: string; player: string; embedUrl: string; episodeCount?: number }> = [];
      let bestKodikSub: { rawDubbing: string; embedUrl: string; score: number } | undefined;
      if (info?.translations && typeof info.translations === 'object') {
        for (const [trName, trData] of Object.entries<any>(info.translations)) {
          const epLink = trData?.episodes?.[String(params.episode)]?.link;
          if (typeof epLink !== 'string' || !epLink) continue;
          const normLink = epLink.startsWith('//') ? `https:${epLink}` : epLink;
          if (/subtitle|субтитр|\bsub\b|\bsubs\b/i.test(trName)) {
            const sc = /crunchyroll/i.test(trName) ? 2 : 1;
            if (!bestKodikSub || sc > bestKodikSub.score) {
              bestKodikSub = { rawDubbing: trName, embedUrl: normLink, score: sc };
            }
            continue;
          }
          const epCnt =
            trData?.episodes && typeof trData.episodes === 'object'
              ? Object.keys(trData.episodes).length
              : 0;
          const cleanName = trName.replace(/_TV$/i, '').trim();
          kodikItems.push({
            cleanName,
            player: 'Kodik',
            embedUrl: normLink,
            ...(epCnt > 0 ? { episodeCount: epCnt } : {}),
          });
        }
      }

      let aoPageUrl = '';
      let aoJpTrackName = '';
      const aoSelfHostedMap = new Map<string, string>();
      const hasAoSelfHosted =
        Boolean(info?.has_self_hosted) && info?.self_hosted?.available !== false;
      if (hasAoSelfHosted) {
        const rawUrl = typeof info?.anime_url === 'string' ? info.anime_url.trim() : '';
        if (rawUrl) {
          if (/^https?:\/\//i.test(rawUrl)) aoPageUrl = rawUrl;
          else if (rawUrl.startsWith('/')) aoPageUrl = `https://animeon.cc${rawUrl}`;
          else aoPageUrl = `https://animeon.cc/anime/${rawUrl}`;
        }
        const shEps: string[] = Array.isArray(info?.self_hosted?.episodes)
          ? info.self_hosted.episodes.map((e: any) => String(e))
          : [];
        const epSupported = shEps.length === 0 || shEps.includes(String(params.episode));
        if (epSupported && aoPageUrl) {
          const trs = info?.self_hosted?.translations?.[String(params.episode)];
          if (Array.isArray(trs)) {
            for (const rawName of trs) {
              if (typeof rawName !== 'string') continue;
              const clean = rawName.trim();
              if (!clean) continue;
              if (/^(?:jap|jp|jpn|japanese|оригинал|orig)$/i.test(clean)) {
                if (!aoJpTrackName) aoJpTrackName = clean;
                continue;
              }
              if (/^(?:eng|en|english|английский)$/i.test(clean)) {
                continue;
              }
              if (/subtitle|субтитр|\bsub\b|\bsubs\b/i.test(clean)) continue;
              const k = normalizeStudioKey(clean);
              if (k && !aoSelfHostedMap.has(k)) {
                aoSelfHostedMap.set(k, clean);
              }
            }
          }
        }
      }

      return { kodikItems, aoAnimeId, aoPageUrl, aoSelfHostedMap, aoJpTrackName, bestKodikSub };
    };

    const cachedInfo = animeonInfoCache.get(params.malId);
    if (cachedInfo && Date.now() - cachedInfo.ts < SOURCE_META_CACHE_TTL_MS) {
      return parseAoInfo(cachedInfo.info);
    }

    let res: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetchWithTimeout(
          `https://animeon.cc/api/anime/${encodeURIComponent(params.malId)}`,
          {
            headers: {
              Accept: 'application/json',
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
            },
          },
          attempt === 0 ? 4000 : 3500
        );
        if (r.ok || (r.status >= 400 && r.status < 500)) {
          res = r;
          break;
        }
      } catch {
        // Retry once for transient RF/VPN latency spikes
      }
    }
    try {
      if (!res || !res.ok) {
        if (res && res.status >= 400 && res.status < 500) {
          animeonInfoCache.set(params.malId, { ts: Date.now(), info: null });
        }
        return empty;
      }
      const info = await res.json();
      animeonInfoCache.set(params.malId, { ts: Date.now(), info });
      return parseAoInfo(info);
    } catch {
      return empty;
    }
  };

  const [alOpts, cvhItems, aoData, yaniData, isOfficialRuLicense] = await Promise.all([
    fetchAnilibriaEpisodeOption({
      malId: params.malId,
      episode: params.episode,
      titleRu: params.titleRu,
      titleEn: params.titleEn,
      titleRomaji: params.titleRomaji,
      year: params.year,
    }),
    fetchCvhPlaylistNative(params.malId),
    fetchAnimeOnNative(),
    fetchYaniNative(),
    fetchIsOfficialRuLicense(params.malId),
  ]);

  const classifyCtx: RuStudioClassifyContext = {
    isOfficialRuLicense,
    yaniHasFullDub: Boolean(yaniData?.hasFullDub),
  };
  const cvhOpts = buildCvhEpisodeOptionsNative(params.malId, params.episode, cvhItems, classifyCtx);
  const aoOpts: RuVoiceOption[] = aoData.kodikItems.map((item) => {
    const cls = classifyAndScoreRuStudio(item.cleanName, classifyCtx);
    return {
      id: `ao-${params.malId}-${item.cleanName.toLowerCase().replace(/\s+/g, '-')}-${params.episode}`,
      studio: cls.studio,
      rawDubbing: item.cleanName,
      player: item.player,
      embedUrl: item.embedUrl,
      isDub: cls.isDub,
      isUncensoredDub: cls.isUncensoredDub,
      priorityScore: cls.priorityScore,
      ...(item.episodeCount ? { episodeCount: item.episodeCount } : {}),
    };
  });
  const yaniOpts: RuVoiceOption[] = (yaniData?.items || []).map((item) => {
    const cls = classifyAndScoreRuStudio(item.rawDubbing, classifyCtx);
    return {
      id: item.id,
      studio: cls.studio,
      rawDubbing: item.rawDubbing,
      player: item.player,
      embedUrl: item.embedUrl,
      isDub: cls.isDub,
      isUncensoredDub: cls.isUncensoredDub,
      priorityScore: cls.priorityScore,
      ...(item.episodeCount ? { episodeCount: item.episodeCount } : {}),
    };
  });

  type TaggedOption = RuVoiceOption & { _cvhVoiceTypeKnown?: boolean };
  const getRank = (opt: TaggedOption): number => {
    if (Array.isArray(opt.directVariants) && opt.directVariants.some((v) => (v.height || 0) >= 1080)) {
      return 3;
    }
    if (typeof opt.embedUrl === 'string' && opt.embedUrl.startsWith('cvh:')) {
      return 2;
    }
    return 1;
  };

  const byStudio = new Map<string, TaggedOption>();
  const upsert = (opt: TaggedOption) => {
    const k = normalizeStudioKey(opt.studio);
    if (!k) return;
    const existing = byStudio.get(k);
    if (!existing) {
      byStudio.set(k, { ...opt });
      return;
    }
    const existingRank = getRank(existing);
    const nextRank = getRank(opt);
    const existingKodikFallback =
      existing.fallbackEmbedUrl ||
      (typeof existing.embedUrl === 'string' && /^https?:\/\//i.test(existing.embedUrl)
        ? existing.embedUrl
        : undefined);
    const nextKodikFallback =
      opt.fallbackEmbedUrl ||
      (typeof opt.embedUrl === 'string' && /^https?:\/\//i.test(opt.embedUrl)
        ? opt.embedUrl
        : undefined);

    const existingUncensored = UNCENSORED_TAG_RE.test(existing.rawDubbing || '');
    const nextUncensored = UNCENSORED_TAG_RE.test(opt.rawDubbing || '');
    const pickNext =
      nextRank > existingRank ||
      (nextRank === existingRank && nextUncensored && !existingUncensored);
    const winner: TaggedOption = pickNext ? { ...opt } : { ...existing };
    const loser: TaggedOption = pickNext ? existing : opt;

    if (!winner.fallbackEmbedUrl && winner.embedUrl.startsWith('cvh:')) {
      const fb = loser === existing ? existingKodikFallback : nextKodikFallback;
      if (fb) winner.fallbackEmbedUrl = fb;
    }

    if (loser._cvhVoiceTypeKnown && !winner._cvhVoiceTypeKnown) {
      winner.isDub = loser.isDub;
      winner.isUncensoredDub = loser.isUncensoredDub;
      winner.priorityScore = loser.priorityScore;
      winner._cvhVoiceTypeKnown = true;
    }

    const mergedEpCount = Math.max(winner.episodeCount || 0, loser.episodeCount || 0);
    if (mergedEpCount > 0) winner.episodeCount = mergedEpCount;

    byStudio.set(k, winner);
  };

  for (const opt of alOpts) upsert(opt);
  for (const opt of cvhOpts) upsert(opt);
  for (const opt of aoOpts) upsert(opt);
  for (const opt of yaniOpts) upsert(opt);

  // Attach AnimeOn 2.0 1080p metadata to studios without confirmed 1080p from AniLibria (rank 3).
  // For CVH (rank 2), PlayerModal checks the resolved height first and only upgrades if CVH is < 1080p.
  if (aoData.aoPageUrl && aoData.aoSelfHostedMap.size > 0) {
    for (const [k, trackName] of aoData.aoSelfHostedMap.entries()) {
      const existing = byStudio.get(k);
      if (existing) {
        if (getRank(existing) < 3) {
          existing.aoTrackName = trackName;
          existing.aoPageUrl = aoData.aoPageUrl;
          if (aoData.aoAnimeId) existing.aoAnimeId = aoData.aoAnimeId;
          existing.maxHeight = Math.max(existing.maxHeight || 0, 1080);
        }
      } else {
        const cls = classifyAndScoreRuStudio(trackName, classifyCtx);
        byStudio.set(k, {
          id: `ao2-${params.malId}-${k}-${params.episode}`,
          studio: cls.studio,
          rawDubbing: trackName,
          player: 'AnimeOn 2.0 (1080p)',
          embedUrl: '',
          isDub: cls.isDub,
          isUncensoredDub: cls.isUncensoredDub,
          priorityScore: cls.priorityScore,
          maxHeight: 1080,
          aoTrackName: trackName,
          aoPageUrl: aoData.aoPageUrl,
          ...(aoData.aoAnimeId ? { aoAnimeId: aoData.aoAnimeId } : {}),
        });
      }
    }
  }

  const sorted = Array.from(byStudio.values())
    .map(({ _cvhVoiceTypeKnown, ...rest }) => rest)
    .sort((a, b) => {
      if (a.isDub !== b.isDub) return a.isDub ? -1 : 1;
      if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
      return a.studio.localeCompare(b.studio, 'ru');
    });

  const jpCvhOpt = buildCvhOriginalJpOptionNative(params.malId, params.episode, cvhItems);
  if (jpCvhOpt) sorted.push(jpCvhOpt);
  if (aoData.aoJpTrackName && aoData.aoPageUrl) {
    sorted.push({
      id: `ao2-jp-${params.malId}-${params.episode}`,
      studio: 'Японский оригинал',
      rawDubbing: aoData.aoJpTrackName,
      player: 'AnimeOn 2.0 (1080p)',
      embedUrl: '',
      isDub: false,
      isOriginalJp: true,
      jpSourceKind: 'animeon',
      priorityScore: 9998,
      maxHeight: 1080,
      aoTrackName: aoData.aoJpTrackName,
      aoPageUrl: aoData.aoPageUrl,
      ...(aoData.aoAnimeId ? { aoAnimeId: aoData.aoAnimeId } : {}),
    });
  }
  const bestKodikSub =
    !aoData.bestKodikSub
      ? yaniData?.bestSub
      : !yaniData?.bestSub
        ? aoData.bestKodikSub
        : aoData.bestKodikSub.score >= yaniData.bestSub.score
          ? aoData.bestKodikSub
          : yaniData.bestSub;
  if (bestKodikSub?.embedUrl) {
    sorted.push({
      id: `kodik-jp-sub-${params.malId}-${params.episode}`,
      studio: /crunchyroll/i.test(bestKodikSub.rawDubbing)
        ? 'Японский оригинал (RU сабы Crunchyroll)'
        : 'Японский оригинал (RU сабы)',
      rawDubbing: bestKodikSub.rawDubbing,
      player: 'Kodik HLS',
      embedUrl: bestKodikSub.embedUrl,
      isDub: false,
      isOriginalJp: true,
      jpSourceKind: 'kodik_sub',
      priorityScore: 9997,
      maxHeight: 720,
    });
  }

  return sorted;
}

/**
 * Resolve a selected RuVoiceOption into ALL real available HLS quality variants
 * (e.g. [1080p, 720p, 480p] for AniLibria/CVH or [720p, 480p, 360p] for Kodik).
 */
export async function resolveRuVoiceStreamVariants(
  option: RuVoiceOption,
  opts?: {
    serverUrl?: string;
    malId?: string;
    episode?: number;
    animeonToken?: string;
  }
): Promise<VideoStreamVariant[]> {
  if (!option) return [];
  if (Array.isArray(option.directVariants) && option.directVariants.length > 0) {
    return [...option.directVariants].sort((a, b) => (b.height || 0) - (a.height || 0));
  }
  if (!option.embedUrl) return [];
  if (option.embedUrl.startsWith('direct:')) {
    const directUrl = option.embedUrl.slice('direct:'.length);
    const h = /1080/i.test(directUrl) ? 1080 : /480/i.test(directUrl) ? 480 : 720;
    return [{ url: directUrl, quality: `${h}p`, height: h, type: 'hls' }];
  }

  const apiBase = getApiBase(opts?.serverUrl);
  if (apiBase) {
    try {
      const qs = new URLSearchParams({ embedUrl: option.embedUrl });
      if (option.fallbackEmbedUrl) qs.set('fallbackEmbedUrl', option.fallbackEmbedUrl);
      if (opts?.malId) qs.set('malId', opts.malId);
      if (opts?.episode) qs.set('episode', String(opts.episode));
      if (option.rawDubbing) qs.set('translation', option.rawDubbing);
      if (opts?.animeonToken) qs.set('animeonToken', opts.animeonToken);

      const res = await fetch(`${apiBase}/api/ru-voice/stream?${qs.toString()}`);
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json?.variants) && json.variants.length > 0) {
          return (json.variants as VideoStreamVariant[]).sort(
            (a, b) => (b.height || 0) - (a.height || 0)
          );
        }
        if (json?.url && typeof json.url === 'string') {
          const h = parseInt(String(json.quality || '720'), 10) || 720;
          return [{ url: json.url, quality: `${h}p`, height: h, type: 'hls' }];
        }
      }
    } catch {
      if (Platform.OS === 'web') return [];
    }
  }

  if (Platform.OS === 'web') return [];

  let targetEmbedUrl = option.embedUrl;
  if (targetEmbedUrl.startsWith('cvh:')) {
    const vkId = targetEmbedUrl.slice('cvh:'.length).trim();
    const cvhVariants = await resolveCvhStreamVariantsNative(vkId);
    if (cvhVariants.length > 0) {
      return cvhVariants;
    }
    if (option.fallbackEmbedUrl) {
      targetEmbedUrl = option.fallbackEmbedUrl;
    } else {
      return [];
    }
  }

  // Native direct Kodik /ftor resolution (with optional authorized AnimeOn 2.0 check)
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36';

  if (opts?.animeonToken && opts?.malId && opts?.episode && option.rawDubbing) {
    try {
      const aoRes = await fetch('https://animeon.cc/api/stream/resolve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opts.animeonToken}`,
          Origin: 'https://animeon.cc',
          Referer: `https://animeon.cc/anime/${encodeURIComponent(opts.malId)}`,
          'User-Agent': ua,
        },
        body: JSON.stringify({
          link: targetEmbedUrl,
          fresh: false,
          anime_id: opts.malId,
          episode: opts.episode,
          translation: option.rawDubbing,
        }),
      });
      if (aoRes.ok) {
        const aoJson = await aoRes.json();
        const rawUrl = aoJson?.hls_url || aoJson?.file_url || '';
        if (rawUrl && typeof rawUrl === 'string') {
          const h = parseInt(String(aoJson?.quality || '1080'), 10) || 1080;
          return [{ url: rawUrl, quality: `${h}p`, height: h, type: 'hls' }];
        }
      }
    } catch {}
  }

  const primaryVariants = await resolveKodikEmbedNative(targetEmbedUrl, ua);
  if (primaryVariants.length > 0) {
    return primaryVariants;
  }
  if (option.fallbackEmbedUrl && option.fallbackEmbedUrl !== targetEmbedUrl) {
    return resolveKodikEmbedNative(option.fallbackEmbedUrl, ua);
  }
  return [];
}

async function resolveKodikEmbedNative(
  rawEmbedUrl: string,
  ua: string
): Promise<VideoStreamVariant[]> {
  if (!rawEmbedUrl || !rawEmbedUrl.trim()) return [];
  const embedUrl = rawEmbedUrl.startsWith('//') ? `https:${rawEmbedUrl}` : rawEmbedUrl.trim();

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const htmlRes = await fetchWithTimeout(
        embedUrl,
        {
          headers: {
            Referer: 'https://old.yummyani.me/',
            'User-Agent': ua,
          },
        },
        8000
      );
      if (!htmlRes.ok) {
        if (htmlRes.status >= 500 && attempt === 0) continue;
        return [];
      }
      const html = await htmlRes.text();

      const upMatch = html.match(/urlParams\s*=\s*'([^']+)'/);
      const typeMatch = html.match(/(?:vInfo|videoInfo)\.type\s*=\s*'([^']+)'/);
      const hashMatch = html.match(/(?:vInfo|videoInfo)\.hash\s*=\s*'([^']+)'/);
      const idMatch = html.match(/(?:vInfo|videoInfo)\.id\s*=\s*'([^']+)'/);
      if (!upMatch || !typeMatch || !hashMatch || !idMatch) return [];

      const up = JSON.parse(upMatch[1]);
      const finalUrl = (htmlRes as any).url || embedUrl;
      let embedOrigin = '';
      try {
        embedOrigin = new URL(finalUrl).origin;
      } catch {
        const originMatch = finalUrl.match(/^(https?:\/\/[^/]+)/i);
        embedOrigin = originMatch ? originMatch[1] : '';
      }
      if (!embedOrigin && up?.pd && typeof up.pd === 'string') {
        embedOrigin = `https://${up.pd}`;
      }
      if (!embedOrigin) {
        embedOrigin = 'https://kodikplayer.com';
      }

      let refVal = String(up.ref || '');
      try {
        refVal = decodeURIComponent(refVal);
      } catch {}

      const body = new URLSearchParams({
        d: String(up.d || ''),
        d_sign: String(up.d_sign || ''),
        pd: String(up.pd || ''),
        pd_sign: String(up.pd_sign || ''),
        ref: refVal,
        ref_sign: String(up.ref_sign || ''),
        bad_user: 'false',
        cdn_is_working: 'true',
        type: typeMatch[1],
        hash: hashMatch[1],
        id: idMatch[1],
        info: '{}',
      });

      const ftorRes = await fetchWithTimeout(
        `${embedOrigin}/ftor`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            Referer: finalUrl,
            Origin: embedOrigin,
            'User-Agent': ua,
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: body.toString(),
        },
        8000
      );
      if (!ftorRes.ok) {
        if (ftorRes.status >= 500 && attempt === 0) continue;
        return [];
      }
      const ftor = await ftorRes.json();
      const links = ftor?.links || {};
      const variants: VideoStreamVariant[] = [];
      for (const qKey of ['1080', '720', '480', '360', '240', '144']) {
        const enc = links?.[qKey]?.[0]?.src;
        if (typeof enc === 'string' && enc.trim()) {
          const decoded = decodeKodikSrc(enc.trim());
          if (decoded) {
            variants.push({
              url: decoded,
              quality: `${qKey}p`,
              height: Number(qKey),
              type: 'hls',
            });
          }
        }
      }
      if (variants.length > 0) return variants;
    } catch {
      if (attempt === 0) continue;
    }
  }
  return [];
}

export async function resolveRuVoiceStreamUrl(
  option: RuVoiceOption,
  serverUrl?: string
): Promise<{ url: string; quality: string } | null> {
  const variants = await resolveRuVoiceStreamVariants(option, { serverUrl });
  if (!variants.length) return null;
  return { url: variants[0].url, quality: variants[0].quality };
}

export interface CensorshipProbeResult {
  uncutDurationSec: number;
  durationsByOptionId: Record<string, number>;
  uncutDubOptionId: string | null;
}

const censorshipProbeCache = new Map<string, { ts: number; result: CensorshipProbeResult }>();
const censorshipProbeInFlight = new Map<string, Promise<CensorshipProbeResult>>();
const CENSORSHIP_PROBE_TTL_MS = 15 * 60 * 1000;
const hlsDurCacheNative = new Map<string, { ts: number; dur: number }>();

async function fetchHlsDurationSecNative(
  m3u8Url: string,
  headers?: Record<string, string>
): Promise<number> {
  if (!m3u8Url || !/^https?:\/\//i.test(m3u8Url)) return 0;
  const cached = hlsDurCacheNative.get(m3u8Url);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) return cached.dur;
  try {
    const reqInit: RequestInit = headers && Object.keys(headers).length > 0 ? { headers } : {};
    const r = await fetchWithTimeout(m3u8Url, reqInit, 4500);
    if (!r.ok) return 0;
    let txt = await r.text();
    if (txt.includes('#EXT-X-STREAM-INF')) {
      const subLine = txt
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => Boolean(l) && !l.startsWith('#'));
      if (!subLine) return 0;
      const subUrl = new URL(subLine, m3u8Url).href;
      const r2 = await fetchWithTimeout(subUrl, reqInit, 4500);
      if (!r2.ok) return 0;
      txt = await r2.text();
    }
    let total = 0;
    const re = /#EXTINF:([\d.]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      const v = parseFloat(m[1]);
      if (Number.isFinite(v) && v > 0) total += v;
    }
    const rounded = Math.round(total);
    if (rounded > 0) {
      hlsDurCacheNative.set(m3u8Url, { ts: Date.now(), dur: rounded });
    }
    return rounded;
  } catch {
    return 0;
  }
}

export async function probeEpisodeCensorship(params: {
  malId: string;
  episode: number;
  options: RuVoiceOption[];
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
  year?: number | null;
  serverUrl?: string;
}): Promise<CensorshipProbeResult> {
  const empty: CensorshipProbeResult = {
    uncutDurationSec: 0,
    durationsByOptionId: {},
    uncutDubOptionId: null,
  };
  const cleanMalId = String(params.malId || '').trim();
  const cleanEp = Math.max(1, params.episode || 1);
  if (!cleanMalId) return empty;
  const cacheKey = `${cleanMalId}:${cleanEp}`;
  const cached = censorshipProbeCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CENSORSHIP_PROBE_TTL_MS) {
    return cached.result;
  }
  const inflight = censorshipProbeInFlight.get(cacheKey);
  if (inflight) return inflight;

  const run = (async (): Promise<CensorshipProbeResult> => {
    const apiBase = getApiBase(params.serverUrl);
    if (apiBase) {
      try {
        const qs = new URLSearchParams({
          malId: cleanMalId,
          episode: String(cleanEp),
          titleRu: params.titleRu || '',
          titleEn: params.titleEn || '',
          titleRomaji: params.titleRomaji || '',
          year: params.year ? String(params.year) : '',
        });
        const res = await fetchWithTimeout(`${apiBase}/api/ru-voice/censorship-check?${qs.toString()}`, {}, 12000);
        if (res.ok) {
          const j = await res.json();
          const result: CensorshipProbeResult = {
            uncutDurationSec: Number(j?.uncutDurationSec || 0),
            durationsByOptionId:
              j?.durationsByOptionId && typeof j.durationsByOptionId === 'object'
                ? j.durationsByOptionId
                : {},
            uncutDubOptionId: typeof j?.uncutDubOptionId === 'string' ? j.uncutDubOptionId : null,
          };
          if (result.uncutDurationSec > 0 || Object.keys(result.durationsByOptionId).length > 0) {
            censorshipProbeCache.set(cacheKey, { ts: Date.now(), result });
          }
          return result;
        }
      } catch {
        if (Platform.OS === 'web') return empty;
      }
    }

    if (Platform.OS === 'web') return empty;

    const opts = Array.isArray(params.options) ? params.options : [];
    const hasPlayableDirect = (o: RuVoiceOption) =>
      Boolean(o.embedUrl) || (Array.isArray(o.directVariants) && o.directVariants.length > 0);
    const refOpts: RuVoiceOption[] = [];
    const jpRef =
      opts.find((o) => o.isOriginalJp && o.jpSourceKind === 'kodik_sub' && hasPlayableDirect(o)) ||
      opts.find((o) => o.isOriginalJp && o.jpSourceKind === 'cvh' && hasPlayableDirect(o));
    if (jpRef) refOpts.push(jpRef);
    const fanRef = opts.find(
      (o) =>
        !o.isOriginalJp &&
        !o.isDub &&
        hasPlayableDirect(o) &&
        !/anilibria|анилибрия|aniliberty/i.test(`${o.studio} ${o.rawDubbing}`) &&
        /dream\s*cast|anidub|\bjam\b|animevost|animaunt|fumodub/i.test(`${o.studio} ${o.rawDubbing}`)
    );
    if (fanRef && !refOpts.some((x) => x.id === fanRef.id)) refOpts.push(fanRef);

    const dubOpts = opts.filter((o) => !o.isOriginalJp && o.isDub && hasPlayableDirect(o)).slice(0, 4);
    const targets: RuVoiceOption[] = [];
    for (const o of [...refOpts, ...dubOpts]) {
      if (!targets.some((x) => x.id === o.id)) targets.push(o);
    }
    const capped = targets.slice(0, 4);
    const durationsByOptionId: Record<string, number> = {};
    await Promise.all(
      capped.map(async (opt) => {
        try {
          const vars = await resolveRuVoiceStreamVariants(opt, {
            serverUrl: params.serverUrl,
            malId: cleanMalId,
            episode: cleanEp,
          });
          const pick = vars.find((v) => v.type !== 'mp4' && /\.m3u8/i.test(v.url)) || vars[0];
          if (!pick?.url) return;
          const d = await fetchHlsDurationSecNative(pick.url, pick.headers);
          if (d > 60) durationsByOptionId[opt.id] = d;
        } catch {}
      })
    );

    const jpDur = jpRef ? (durationsByOptionId[jpRef.id] || 0) : 0;
    const fanDur = fanRef ? (durationsByOptionId[fanRef.id] || 0) : 0;
    const uncutDurationSec = jpDur > 300 ? jpDur : (fanDur > 300 ? fanDur : 0);

    let uncutDubOptionId: string | null = null;
    if (uncutDurationSec >= 600) {
      const sortedDubs = [...dubOpts].sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));
      const fullDub = sortedDubs.find((o) => {
        const d = durationsByOptionId[o.id] || 0;
        return d >= uncutDurationSec - 5;
      });
      if (fullDub) uncutDubOptionId = fullDub.id;
    }

    const result: CensorshipProbeResult = { uncutDurationSec, durationsByOptionId, uncutDubOptionId };
    if (uncutDurationSec > 0 || Object.keys(durationsByOptionId).length > 0) {
      censorshipProbeCache.set(cacheKey, { ts: Date.now(), result });
    }
    return result;
  })();

  censorshipProbeInFlight.set(cacheKey, run);
  run.finally(() => {
    if (censorshipProbeInFlight.get(cacheKey) === run) {
      censorshipProbeInFlight.delete(cacheKey);
    }
  });
  return run;
}
