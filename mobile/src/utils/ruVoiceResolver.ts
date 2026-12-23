import { Platform } from 'react-native';
import type { RuVoiceOption, VideoStreamVariant } from '../types/anime';

const yaniIdCache = new Map<string, string>();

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
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : null;
  try {
    const res = await fetch(`https://shikimori.one/api/animes/${encodeURIComponent(key)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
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
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function classifyAndScoreRuStudio(
  rawDubbing: string,
  ctx?: RuStudioClassifyContext
): {
  studio: string;
  isDub: boolean;
  priorityScore: number;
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
  const isAlwaysDubStudio =
    /flarrow|crunchyroll|реанимедиа|reanimedia|мосфильм|невафильм|пифагор|red\s*head\s*sound|\brhs\b|force\s*media|дубляжная|\bdeep\b|рудуб|rudub|кириллица|искусство\s*дубляжа|св-дубль|арк-тв/i.test(
      raw
    );
  const isAmberDub = /\bamber\b|амбер/i.test(raw) && Boolean(ctx?.isOfficialRuLicense);
  const isDub = isExplicitDub || (!isKnownVoiceover && (isAlwaysDubStudio || isAmberDub));

  let score = 100;
  if (isDub) {
    if (isExplicitDub) score = 1200;
    else if (/flarrow|реанимедиа|reanimedia/i.test(raw)) score = 1150;
    else if (/crunchyroll/i.test(raw)) score = 1130;
    else if (/red\s*head\s*sound|\brhs\b|мосфильм|невафильм|пифагор/i.test(raw)) score = 1110;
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

  return { studio, isDub, priorityScore: score };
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
      if (c.startsWith(q + ' ') || q.startsWith(c + ' ')) {
        bestTextScore = Math.max(bestTextScore, 65);
        continue;
      }
      if (qWords.length > 0) {
        const cWords = new Set(c.split(' ').filter((w) => w.length >= 2));
        let hits = 0;
        for (const w of qWords) {
          if (cWords.has(w)) hits += 1;
        }
        const ratio = hits / qWords.length;
        if (hits === qWords.length) {
          bestTextScore = Math.max(bestTextScore, 75);
        } else if (ratio >= 0.75 && qWords.length >= 2) {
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
  episode: number;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
  year?: number | null;
}): Promise<RuVoiceOption[]> {
  const queries = [params.titleRu, params.titleEn, params.titleRomaji]
    .map((q) => (q || '').trim())
    .filter((q, i, a) => Boolean(q) && a.indexOf(q) === i);

  for (const q of queries) {
    try {
      const sRes = await fetch(
        `https://api.anilibria.app/api/v1/app/search/releases?query=${encodeURIComponent(q)}`,
        { headers: { Accept: 'application/json' } }
      );
      if (!sRes.ok) continue;
      const list = await sRes.json();
      if (!Array.isArray(list) || list.length === 0) continue;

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
      const dRes = await fetch(
        `https://api.anilibria.app/api/v1/anime/releases/${encodeURIComponent(String(relId))}`,
        { headers: { Accept: 'application/json' } }
      );
      if (!dRes.ok) continue;
      const detail = await dRes.json();
      const episodes = Array.isArray(detail?.episodes) ? detail.episodes : [];
      const ep = episodes.find((e: any) => Number(e?.ordinal) === params.episode);
      if (!ep) continue;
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
      if (directVariants.length > 0) {
        const cls = classifyAndScoreRuStudio('Озвучка AniLibria');
        return [
          {
            id: `anilibria-${relId}-${params.episode}`,
            studio: cls.studio,
            rawDubbing: 'Озвучка AniLibria',
            player: directVariants.some((v) => v.height === 1080)
              ? 'AniLibria 1080p HLS'
              : 'AniLibria HLS',
            embedUrl: `direct:${directVariants[0].url}`,
            directVariants,
            isDub: false,
            priorityScore: cls.priorityScore,
          },
        ];
      }
    } catch {
      // Ignore fallback errors
    }
  }
  return [];
}

/**
 * Fetch Russian voiceover & dubbing studio options (excluding subtitles completely),
 * merging AniLibria 1080p HLS + AnimeOn + YummyAnime Kodik, sorted with full dubbing studios first.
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
          return json.options as RuVoiceOption[];
        }
      }
    } catch {
      if (Platform.OS === 'web') return [];
    }
  }

  if (Platform.OS === 'web') return [];

  // Native direct parallel lookup: AniLibria 1080p + AnimeOn + YummyAnime + RU license check
  const fetchYaniNative = async (): Promise<
    Array<{ id: string; rawDubbing: string; player: string; embedUrl: string }>
  > => {
    let yaniId = params.malId ? yaniIdCache.get(params.malId) || '' : '';
    if (!yaniId) {
      const queries = [params.titleRu, params.titleEn, params.titleRomaji]
        .map((q) => (q || '').trim())
        .filter((q, i, a) => Boolean(q) && a.indexOf(q) === i);

      for (const q of queries) {
        try {
          const sRes = await fetch(`https://api.yani.tv/search?q=${encodeURIComponent(q)}`, {
            headers: { Accept: 'application/json' },
          });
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
    if (!yaniId) return [];
    try {
      const vRes = await fetch(`https://api.yani.tv/anime/${encodeURIComponent(yaniId)}/videos`, {
        headers: { Accept: 'application/json' },
      });
      if (!vRes.ok) return [];
      const vJson = await vRes.json();
      const videos = Array.isArray(vJson?.response) ? vJson.response : [];
      const out: Array<{ id: string; rawDubbing: string; player: string; embedUrl: string }> = [];
      for (const v of videos) {
        if (!v || String(v.number) !== String(params.episode)) continue;
        const playerName = String(v.data?.player || '');
        const rawDub = String(v.data?.dubbing || '').trim();
        if (!/kodik/i.test(playerName)) continue;
        if (!rawDub || /субтитр|\bsub\b|\bsubs\b/i.test(rawDub)) continue;
        if (typeof v.iframe_url !== 'string' || !v.iframe_url) continue;
        out.push({
          id: `kodik-${v.video_id || rawDub.toLowerCase().replace(/\s+/g, '-')}`,
          rawDubbing: rawDub,
          player: playerName,
          embedUrl: v.iframe_url.startsWith('//') ? `https:${v.iframe_url}` : v.iframe_url,
        });
      }
      return out;
    } catch {
      return [];
    }
  };

  const fetchAnimeOnNative = async (): Promise<
    Array<{ cleanName: string; player: string; embedUrl: string }>
  > => {
    if (!params.malId) return [];
    try {
      const res = await fetch(
        `https://animeon.cc/api/anime/${encodeURIComponent(params.malId)}`,
        { headers: { Accept: 'application/json' } }
      );
      if (!res.ok) return [];
      const info = await res.json();
      if (!info?.translations || typeof info.translations !== 'object') return [];
      const out: Array<{ cleanName: string; player: string; embedUrl: string }> = [];
      for (const [trName, trData] of Object.entries<any>(info.translations)) {
        if (/subtitle|субтитр|\bsub\b|\bsubs\b/i.test(trName)) continue;
        const epLink = trData?.episodes?.[String(params.episode)]?.link;
        if (typeof epLink !== 'string' || !epLink) continue;
        const cleanName = trName.replace(/_TV$/i, '').trim();
        out.push({
          cleanName,
          player: info.has_self_hosted ? 'AnimeOn / Kodik' : 'Kodik',
          embedUrl: epLink.startsWith('//') ? `https:${epLink}` : epLink,
        });
      }
      return out;
    } catch {
      return [];
    }
  };

  const [alOpts, aoRaw, yaniRaw, isOfficialRuLicense] = await Promise.all([
    fetchAnilibriaEpisodeOption({
      episode: params.episode,
      titleRu: params.titleRu,
      titleEn: params.titleEn,
      titleRomaji: params.titleRomaji,
      year: params.year,
    }),
    fetchAnimeOnNative(),
    fetchYaniNative(),
    fetchIsOfficialRuLicense(params.malId),
  ]);

  const classifyCtx: RuStudioClassifyContext = { isOfficialRuLicense };
  const aoOpts: RuVoiceOption[] = aoRaw.map((item) => {
    const cls = classifyAndScoreRuStudio(item.cleanName, classifyCtx);
    return {
      id: `ao-${params.malId}-${item.cleanName.toLowerCase().replace(/\s+/g, '-')}-${params.episode}`,
      studio: cls.studio,
      rawDubbing: item.cleanName,
      player: item.player,
      embedUrl: item.embedUrl,
      isDub: cls.isDub,
      priorityScore: cls.priorityScore,
    };
  });
  const yaniOpts: RuVoiceOption[] = yaniRaw.map((item) => {
    const cls = classifyAndScoreRuStudio(item.rawDubbing, classifyCtx);
    return {
      id: item.id,
      studio: cls.studio,
      rawDubbing: item.rawDubbing,
      player: item.player,
      embedUrl: item.embedUrl,
      isDub: cls.isDub,
      priorityScore: cls.priorityScore,
    };
  });

  const byStudio = new Map<string, RuVoiceOption>();
  const upsert = (opt: RuVoiceOption) => {
    const k = opt.studio.toLowerCase().replace(/\s+/g, '');
    const existing = byStudio.get(k);
    if (!existing) {
      byStudio.set(k, opt);
      return;
    }
    if (
      Array.isArray(opt.directVariants) &&
      opt.directVariants.length > 0 &&
      !(Array.isArray(existing.directVariants) && existing.directVariants.length > 0)
    ) {
      byStudio.set(k, opt);
    }
  };

  for (const opt of alOpts) upsert(opt);
  for (const opt of aoOpts) upsert(opt);
  for (const opt of yaniOpts) upsert(opt);

  return Array.from(byStudio.values()).sort((a, b) => {
    if (a.isDub !== b.isDub) return a.isDub ? -1 : 1;
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return a.studio.localeCompare(b.studio, 'ru');
  });
}

/**
 * Resolve a selected RuVoiceOption into ALL real available HLS quality variants
 * (e.g. [1080p, 720p, 480p] for AniLibria or [720p, 480p, 360p] for Kodik).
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
          link: option.embedUrl,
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

  try {
    const embedUrl = option.embedUrl.startsWith('//') ? `https:${option.embedUrl}` : option.embedUrl;
    const htmlRes = await fetch(embedUrl, {
      headers: {
        Referer: 'https://old.yummyani.me/',
        'User-Agent': ua,
      },
    });
    if (!htmlRes.ok) return [];
    const html = await htmlRes.text();

    const upMatch = html.match(/urlParams\s*=\s*'([^']+)'/);
    const typeMatch = html.match(/vInfo\.type\s*=\s*'([^']+)'/);
    const hashMatch = html.match(/vInfo\.hash\s*=\s*'([^']+)'/);
    const idMatch = html.match(/vInfo\.id\s*=\s*'([^']+)'/);
    if (!upMatch || !typeMatch || !hashMatch || !idMatch) return [];

    const up = JSON.parse(upMatch[1]);
    const originMatch = embedUrl.match(/^(https?:\/\/[^/]+)/i);
    const embedOrigin = originMatch ? originMatch[1] : 'https://kodikplayer.com';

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

    const ftorRes = await fetch(`${embedOrigin}/ftor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Referer: embedUrl,
        Origin: embedOrigin,
        'User-Agent': ua,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: body.toString(),
    });
    if (!ftorRes.ok) return [];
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
    return variants;
  } catch {
    return [];
  }
}

export async function resolveRuVoiceStreamUrl(
  option: RuVoiceOption,
  serverUrl?: string
): Promise<{ url: string; quality: string } | null> {
  const variants = await resolveRuVoiceStreamVariants(option, { serverUrl });
  if (!variants.length) return null;
  return { url: variants[0].url, quality: variants[0].quality };
}
