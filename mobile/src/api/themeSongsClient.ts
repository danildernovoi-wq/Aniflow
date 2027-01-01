import { Linking, Platform } from 'react-native';

const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff]/;
const TITLE_META_PAREN_RE = /^(?:tv\s*size|short\s*ver|full\s*ver|acoustic|instrumental|off\s*vocal|ver\.?|version|feat\.?|ft\.?|ep\b|eps\b|remix|live|movie\s*ver|op\b|ed\b)/i;
const BAD_COVER_RE = /\b(?:karaoke|instrumental|off\s*vocal|8[\s-]*bit|chiptune|lullaby|music\s*box|piano\s*(?:cover|ver|version)|guitar\s*cover|violin\s*cover|acoustic\s*cover|cover\s*version|nightcore|slowed|speed\s*up|sped\s*up|reverb|tribute|ringtone|lofi|lo-fi|phonk|eurobeat|a\s*cappella|acapella|mashup|rus\s*cover|eng\s*cover|russian|opening\s*theme|ending\s*theme|anime\s*themes?|utattemita|cover\s*collection|geek\s*music|miura\s*jam|sati\s*akura|coded\s*channel|fonzi\s*m|animenz|ru's\s*piano|leeshaw|synthesia|shinitai|rachel\s*gardner|jackie-o|radiotapok|halcyonmusic|theishter|ama\s*lee|amalee|leeandlie|selphius|studio\s*yuraki|natewantstobattle|jonathan\s*young|pellek|raon|will\s*stetson|caleb\s*hyles|richaad|shania\s*yan)\b|(?:\b|[\s([\-–])(?:cover|кавер|перепевка|на\s*русском|акустика|пианино|караоке|минус|оркестр)(?:\b|[\s)\]\-–,.])/i;

function normMusicToken(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-z0-9а-я\u3040-\u30ff\u3400-\u9fff]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ParsedTitleVariants {
  latin: string;
  jp: string;
  variants: string[];
}

export function extractTitleVariants(rawTitle: string): ParsedTitleVariants {
  const src = String(rawTitle || '').trim();
  const inners: string[] = [];
  const parenRe = /\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = parenRe.exec(src)) !== null) {
    const inner = m[1].trim();
    if (!inner || TITLE_META_PAREN_RE.test(inner)) continue;
    inners.push(inner);
  }
  const outer = src.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const outerIsCjk = CJK_RE.test(outer) && !/[a-z]/i.test(outer);
  const cjkInner = inners.find((s) => CJK_RE.test(s)) || '';
  const latinInner = inners.find((s) => /[a-z]/i.test(s) && !TITLE_META_PAREN_RE.test(s)) || '';

  const latin = outerIsCjk ? (latinInner || outer) : (outer || latinInner);
  const jp = outerIsCjk ? outer : cjkInner;

  const variants: string[] = [];
  const push = (s: string) => {
    const norm = normMusicToken(s);
    if (norm && !variants.includes(norm)) variants.push(norm);
  };
  push(outer);
  for (const inn of inners) push(inn);
  push(latin);
  push(jp);

  return { latin: latin.trim(), jp: jp.trim(), variants };
}

export interface ParsedArtistVariants {
  primaryArtist: string;
  isCharacterCv: boolean;
  variants: string[];
}

export function extractArtistVariants(rawArtist: string): ParsedArtistVariants {
  const src = String(rawArtist || '').replace(/^by\s+/i, '').trim();
  const cvMatches: string[] = [];
  const cvRe = /\(\s*(?:CV|cv|CV\.|Vo\.?|Voice)\s*[:：]\s*([^)]+)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = cvRe.exec(src)) !== null) {
    if (m[1]?.trim()) cvMatches.push(m[1].trim());
  }
  const isCharacterCv = cvMatches.length > 0;

  const otherInners: string[] = [];
  const parenRe = /\(([^)]+)\)/g;
  while ((m = parenRe.exec(src)) !== null) {
    const inn = m[1].trim();
    if (!inn) continue;
    if (/^(?:CV|Vo\.?|Voice)\s*[:：]/i.test(inn)) continue;
    otherInners.push(inn);
  }

  const baseNoParens = src.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const splitArtists = (s: string): string[] =>
    s
      .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\s+x\s+|×)\s*/i)
      .map((p) => p.trim())
      .filter(Boolean);

  const cvParts = cvMatches.flatMap(splitArtists);
  const baseParts = splitArtists(baseNoParens);
  const innerParts = otherInners.flatMap(splitArtists);

  const primaryArtist = (cvParts[0] || baseParts[0] || baseNoParens || src).trim();

  const variants: string[] = [];
  const push = (s: string) => {
    const norm = normMusicToken(s);
    if (norm && norm.length >= 2 && !variants.includes(norm)) variants.push(norm);
  };
  for (const p of cvParts) push(p);
  for (const p of baseParts) push(p);
  for (const p of innerParts) push(p);

  return { primaryArtist, isCharacterCv, variants };
}

function isBadCoverHit(
  hitTitle: string,
  hitVersion: string,
  hitArtists: string[],
  hitAlbumTitle: string
): boolean {
  const joined = `${hitTitle} ${hitVersion} ${hitArtists.join(' ')} ${hitAlbumTitle}`;
  return BAD_COVER_RE.test(joined);
}

function buildCleanSearchQuery(artist: string, title: string): string {
  const tv = extractTitleVariants(title);
  const av = extractArtistVariants(artist);
  const bestTitle = tv.latin || tv.jp || title.trim();
  return `${av.primaryArtist} ${bestTitle}`.replace(/\s+/g, ' ').trim();
}

export async function openSpotifyTrack(
  spotifyUrl: string | undefined,
  artist: string,
  title: string
): Promise<void> {
  const query = buildCleanSearchQuery(artist, title);
  const webFallback =
    spotifyUrl || `https://open.spotify.com/search/${encodeURIComponent(query)}`;

  if (Platform.OS !== 'web') {
    const trackMatch = spotifyUrl?.match(/\/track\/([A-Za-z0-9]+)/);
    const appUri = trackMatch
      ? `spotify:track:${trackMatch[1]}`
      : `spotify:search:${encodeURIComponent(query)}`;
    try {
      await Linking.openURL(appUri);
      return;
    } catch {
      // Fallback to web URL if Spotify app is not installed
    }
  }
  Linking.openURL(webFallback).catch(() => {});
}

export async function openYandexMusicTrack(
  yandexUrl: string | null | undefined,
  artist: string,
  title: string
): Promise<void> {
  const query = buildCleanSearchQuery(artist, title);
  const webFallback =
    yandexUrl || `https://music.yandex.ru/search?text=${encodeURIComponent(query)}`;

  if (Platform.OS !== 'web') {
    const trackMatch = yandexUrl?.match(/\/album\/(\d+)\/track\/(\d+)/);
    const appUri = trackMatch
      ? `yandexmusic://album/${trackMatch[1]}/track/${trackMatch[2]}`
      : `yandexmusic://search?text=${encodeURIComponent(query)}`;
    try {
      await Linking.openURL(appUri);
      return;
    } catch {
      // Fallback to web URL if Yandex Music app is not installed
    }
  }
  Linking.openURL(webFallback).catch(() => {});
}

export interface AnimeThemeSong {
  id: string;
  type: 'op' | 'ed';
  index: number;
  title: string;
  artist: string;
  epRanges: Array<[number, number]>;
  spotifyUrl?: string;
  coverUrl?: string;
}

const themeCache = new Map<string, { ts: number; items: AnimeThemeSong[] }>();
const ymCache = new Map<string, { ts: number; found: boolean; url: string | null }>();
const coverCache = new Map<string, string>();
const THEME_TTL_MS = 24 * 60 * 60 * 1000;
const YM_TTL_MS = 12 * 60 * 60 * 1000;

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
  timeoutMs = 7000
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

function decodeEntities(raw: string): string {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function parseEpRanges(raw: string): Array<[number, number]> {
  const m = String(raw || '').match(/eps?\s*([0-9,\s\-–]+)/i);
  if (!m) return [];
  const out: Array<[number, number]> = [];
  for (const part of m[1].split(',')) {
    const p = part.trim();
    const rm = p.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (rm) {
      const a = Number(rm[1]);
      const b = Number(rm[2]);
      if (a > 0 && b >= a) out.push([a, b]);
      continue;
    }
    const single = Number(p);
    if (Number.isInteger(single) && single > 0) out.push([single, single]);
  }
  return out;
}

function parseMalThemesHtml(html: string, malId: string): AnimeThemeSong[] {
  const parseBlock = (blockHtml: string, type: 'op' | 'ed'): AnimeThemeSong[] => {
    const out: AnimeThemeSong[] = [];
    const seen = new Set<string>();
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let m: RegExpExecArray | null;
    let idx = 0;

    while ((m = rowRe.exec(blockHtml)) !== null) {
      const row = m[1];
      if (row.includes('oped-popup-button')) continue;

      let title = '';
      let artist = '';
      let spotifyUrl: string | undefined;

      // Format 1: Desktop MAL with <span class="theme-song-title">
      const titleM = row.match(/class="theme-song-title"[^>]*>([\s\S]*?)<\/span>/i);
      if (titleM) {
        title = decodeEntities(titleM[1].replace(/<[^>]+>/g, ''));
      }

      // Format 2: Desktop MAL plain text between index/td and <span class="theme-song-artist"> (e.g. Frieren, One Piece)
      const artistM = row.match(/class="theme-song-artist"[^>]*>([\s\S]*?)<\/span>/i);
      if (!title && artistM && artistM.index !== undefined) {
        const spanStart = row.lastIndexOf('<span', artistM.index);
        const beforeArtist = row.slice(0, spanStart >= 0 ? spanStart : artistM.index);
        const cleanedBefore = beforeArtist
          .replace(/<span[^>]*class="theme-song-index"[^>]*>[\s\S]*?<\/span>/gi, ' ')
          .replace(/<[^>]+>/g, ' ');
        const textBefore = decodeEntities(cleanedBefore)
          .replace(/^\s*\d+\s*:\s*/, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (textBefore) {
          title = textBefore;
        }
      }

      if (artistM) {
        artist = decodeEntities(artistM[1].replace(/<[^>]+>/g, ''))
          .replace(/^by\s+/i, '')
          .replace(/\s*\(eps?[^)]*\)\s*$/i, '')
          .trim();
      }

      // Format 3: Mobile MAL HTML with openMusicLinkPopup('id', 'Title', 'Artist', 'spotifyId')
      if (!title) {
        const popupM = row.match(
          /openMusicLinkPopup\(\s*'[^']*'\s*,\s*'((?:\\'|[^'])*)'\s*,\s*'((?:\\'|[^'])*)'(?:\s*,\s*'([^']*)')?\s*\)/i
        );
        if (popupM) {
          title = decodeEntities(popupM[1].replace(/\\'/g, "'"));
          if (!artist) artist = decodeEntities(popupM[2].replace(/\\'/g, "'"));
          if (popupM[3]) {
            spotifyUrl = `https://open.spotify.com/track/${popupM[3]}`;
          }
        }
      }

      // Format 4: Fallback plain "Title" by Artist inside td (mobile rows without popup)
      if (!title) {
        const plainText = decodeEntities(
          row
            .replace(/<audio[\s\S]*?<\/audio>/gi, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<input[^>]*>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
        )
          .replace(/\s+/g, ' ')
          .trim();
        const quotedM = plainText.match(/"([^"]{2,140})"\s*by\s+([^(\n]{1,100})/i);
        if (quotedM) {
          title = quotedM[1].trim();
          if (!artist) artist = quotedM[2].replace(/\s*\(eps?.*$/i, '').trim();
        }
      }

      title = title.replace(/^[""«»]+|[""«»]+$/g, '').trim();
      if (!title) continue;

      const epM = row.match(/class="theme-song-episode"[^>]*>([\s\S]*?)<\/span>/i);
      const epRanges = epM
        ? parseEpRanges(epM[1].replace(/<[^>]+>/g, ''))
        : parseEpRanges(row.replace(/<[^>]+>/g, ' '));

      if (!spotifyUrl) {
        const spotifyM = row.match(/value="(https:\/\/open\.spotify\.com\/track\/[^"]+)"/i);
        if (spotifyM) spotifyUrl = spotifyM[1];
      }

      const dedupeKey = `${title.toLowerCase()}|${artist.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      idx += 1;
      out.push({
        id: `${malId}:${type}:${idx}:${title.toLowerCase().replace(/[^a-z0-9а-я]+/gi, '-')}`,
        type,
        index: idx,
        title,
        artist,
        epRanges,
        spotifyUrl,
      });
    }
    return out;
  };

  // Desktop markers (note MAL's real typo "opnening")
  const opStart = html.indexOf('js-theme-songs opnening');
  const edStart = html.indexOf('js-theme-songs ending');

  if (opStart >= 0 || edStart >= 0) {
    const opBlock =
      opStart >= 0
        ? html.slice(opStart, edStart > opStart ? edStart : opStart + 120000)
        : '';
    let edEnd = edStart >= 0 ? edStart + 120000 : 0;
    if (edStart >= 0) {
      const nextH2 = html.indexOf('<h2', edStart + 20);
      if (nextH2 > edStart && nextH2 < edEnd) edEnd = nextH2;
    }
    const edBlock = edStart >= 0 ? html.slice(edStart, edEnd) : '';
    const ops = opBlock ? parseBlock(opBlock, 'op') : [];
    const eds = edBlock ? parseBlock(edBlock, 'ed') : [];
    return [...ops, ...eds];
  }

  // Mobile MAL HTML markers fallback (no js-theme-songs opnening class)
  const mobOpMatch = html.search(/>\s*Opening Themes?\s*</i);
  const mobEdMatch = html.search(/>\s*Ending Themes?\s*</i);
  const opBlock =
    mobOpMatch >= 0
      ? html.slice(mobOpMatch, mobEdMatch > mobOpMatch ? mobEdMatch : mobOpMatch + 120000)
      : '';
  let mobEdEnd = mobEdMatch >= 0 ? mobEdMatch + 120000 : 0;
  if (mobEdMatch >= 0) {
    const nextSec = html.indexOf('<h2', mobEdMatch + 20);
    if (nextSec > mobEdMatch && nextSec < mobEdEnd) mobEdEnd = nextSec;
  }
  const edBlock = mobEdMatch >= 0 ? html.slice(mobEdMatch, mobEdEnd) : '';
  const ops = opBlock ? parseBlock(opBlock, 'op') : [];
  const eds = edBlock ? parseBlock(edBlock, 'ed') : [];
  return [...ops, ...eds];
}

export async function fetchAnimeThemeSongs(
  malId: string,
  serverUrl?: string
): Promise<AnimeThemeSong[]> {
  const cleanId = String(malId || '').trim();
  if (!cleanId || !/^\d+$/.test(cleanId)) return [];

  const cached = themeCache.get(cleanId);
  if (cached && cached.items.length > 0 && Date.now() - cached.ts < THEME_TTL_MS) {
    return cached.items;
  }

  const apiBase = getApiBase(serverUrl);
  if (apiBase) {
    try {
      const r = await fetchWithTimeout(
        `${apiBase}/api/anime-themes?malId=${encodeURIComponent(cleanId)}`,
        {},
        7000
      );
      if (r.ok) {
        const j = await r.json();
        const items = Array.isArray(j?.items) ? (j.items as AnimeThemeSong[]) : [];
        if (items.length > 0) {
          themeCache.set(cleanId, { ts: Date.now(), items });
          return items;
        }
      }
    } catch {
      if (Platform.OS === 'web') return [];
    }
  }

  if (Platform.OS === 'web') return [];

  try {
    const r = await fetchWithTimeout(
      `https://myanimelist.net/anime/${encodeURIComponent(cleanId)}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      9000
    );
    if (!r.ok) return [];
    const html = await r.text();
    const items = parseMalThemesHtml(html, cleanId);
    if (items.length > 0) {
      themeCache.set(cleanId, { ts: Date.now(), items });
    }
    return items;
  } catch {
    return [];
  }
}

export function pickThemeSongForEpisode(
  themes: AnimeThemeSong[],
  type: 'op' | 'ed',
  episode: number
): AnimeThemeSong | null {
  const list = themes.filter((t) => t.type === type);
  if (list.length === 0) return null;
  if (list.length === 1) return list[0];
  const exact = list.find((t) =>
    t.epRanges.some(([a, b]) => episode >= a && episode <= b)
  );
  if (exact) return exact;
  return list[0];
}

function matchYmTitleVariants(hitTitleRaw: string, ourVariants: string[]): { ok: boolean; exact: boolean } {
  const hitTv = extractTitleVariants(hitTitleRaw);
  let partialOk = false;
  for (const ov of ourVariants) {
    if (!ov) continue;
    const isCjk = CJK_RE.test(ov);
    const minSub = isCjk ? 2 : 3;
    for (const hv of hitTv.variants) {
      if (!hv) continue;
      if (hv === ov) return { ok: true, exact: true };
      if (ov.length >= minSub && hv.includes(ov)) partialOk = true;
      else if (hv.length >= minSub && ov.includes(hv)) partialOk = true;
    }
  }
  return { ok: partialOk, exact: false };
}

function matchYmArtistVariants(
  hitArtistsRaw: string[],
  ourVariants: string[]
): { ok: boolean; exact: boolean } {
  if (ourVariants.length === 0) return { ok: true, exact: false };
  const hitNorms = hitArtistsRaw.flatMap((a) => extractArtistVariants(a).variants);
  let partial = false;
  for (const oa of ourVariants) {
    if (!oa) continue;
    for (const ha of hitNorms) {
      if (!ha) continue;
      if (ha === oa) return { ok: true, exact: true };
      if (oa.length >= 3 && ha.includes(oa)) partial = true;
      else if (ha.length >= 3 && oa.includes(ha)) partial = true;
    }
  }
  return { ok: partial, exact: false };
}

const ANIME_THEME_TITLE_NOISE_RE = /\b(?:opening|ending|theme|season|ost|anime)\b/i;
const ALT_VERSION_RE = /\b(?:tv\s*size|live|first\s*take|acoustic|remix|short|movie\s*ver)\b/i;

function scoreYmCandidate(
  hit: any,
  idx: number,
  tv: ParsedTitleVariants,
  av: ParsedArtistVariants,
  allowDifferentArtist: boolean
): number {
  const hitTitle = String(hit?.title || '');
  const hitVersion = String(hit?.version || '');
  const hitAlbum = String(hit?.albums?.[0]?.title || '');
  const hitArtists: string[] = Array.isArray(hit?.artists)
    ? hit.artists.map((a: any) => String(a?.name || ''))
    : [];
  const durationMs = Number(hit?.durationMs || 0);

  if (!hit?.id || !hitTitle) return -1;
  if (durationMs > 0 && durationMs < 60000) return -1;
  if (isBadCoverHit(hitTitle, hitVersion, hitArtists, hitAlbum)) return -1;

  const tm = matchYmTitleVariants(hitTitle, tv.variants);
  if (!tm.ok) return -1;

  const am = matchYmArtistVariants(hitArtists, av.variants);
  if (!am.ok && !allowDifferentArtist) return -1;
  if (!am.ok && allowDifferentArtist && !tm.exact) return -1;

  let score = 0;
  if (am.ok) score += am.exact ? 1200 : 900;
  if (tm.exact) score += 300;
  if (ANIME_THEME_TITLE_NOISE_RE.test(hitTitle) && !tv.variants.some((v) => ANIME_THEME_TITLE_NOISE_RE.test(v))) {
    score -= 250;
  }
  if (!hitVersion.trim()) score += 150;
  else if (ALT_VERSION_RE.test(hitVersion)) score -= 40;
  if (durationMs >= 150000) score += 80;
  score += Math.max(0, 20 - idx);
  return score;
}

const YM_NEG_TTL_MS = 5 * 60 * 1000;

export async function checkYandexMusicTrack(
  title: string,
  artist: string,
  serverUrl?: string
): Promise<{ found: boolean; url: string | null }> {
  const rawTitle = String(title || '').trim();
  const rawArtist = String(artist || '').trim();
  if (!rawTitle) return { found: false, url: null };

  const tv = extractTitleVariants(rawTitle);
  const av = extractArtistVariants(rawArtist);
  const key = `${normMusicToken(rawArtist)}|${normMusicToken(rawTitle)}`;
  const cached = ymCache.get(key);
  if (cached) {
    const ttl = cached.found ? YM_TTL_MS : YM_NEG_TTL_MS;
    if (Date.now() - cached.ts < ttl) {
      return { found: cached.found, url: cached.url };
    }
  }

  const apiBase = getApiBase(serverUrl);
  if (apiBase) {
    try {
      // Send FULL raw title & artist so server also gets JP parens and (CV: ...) info!
      const qs = new URLSearchParams({ title: rawTitle, artist: rawArtist });
      const r = await fetchWithTimeout(`${apiBase}/api/music/yandex-check?${qs.toString()}`, {}, 7500);
      if (r.ok) {
        const j = await r.json();
        const res = {
          found: Boolean(j?.found),
          url: typeof j?.url === 'string' && j.url ? j.url : null,
        };
        ymCache.set(key, { ts: Date.now(), ...res });
        return res;
      }
    } catch {
      if (Platform.OS === 'web') return { found: false, url: null };
    }
  }

  if (Platform.OS === 'web') return { found: false, url: null };

  const queries: Array<{ text: string; allowTitleOnly: boolean }> = [];
  const pushQ = (text: string, allowTitleOnly: boolean) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (!queries.some((q) => q.text.toLowerCase() === clean.toLowerCase())) {
      queries.push({ text: clean, allowTitleOnly });
    }
  };
  if (tv.latin) pushQ(`${av.primaryArtist} ${tv.latin}`, false);
  if (tv.jp && tv.jp !== tv.latin) pushQ(`${av.primaryArtist} ${tv.jp}`, false);
  if (tv.latin) pushQ(tv.latin, true);
  else if (tv.jp) pushQ(tv.jp, true);

  let anyHitsSeen = false;
  for (let i = 0; i < Math.min(queries.length, 3); i++) {
    const qObj = queries[i];
    // Skip title-only fallback if earlier artist+title queries already had results AND this isn't a CV character credit
    if (qObj.allowTitleOnly && anyHitsSeen && !av.isCharacterCv) {
      break;
    }
    try {
      const qEnc = encodeURIComponent(qObj.text);
      const r = await fetchWithTimeout(
        `https://api.music.yandex.net/search?text=${qEnc}&type=track&page=0`,
        { headers: { 'User-Agent': 'Yandex-Music-API', Accept: 'application/json' } },
        5000
      );
      if (!r.ok) continue;
      const bodyTxt = await r.text();
      if (!bodyTxt || bodyTxt.trim().charAt(0) !== '{') continue;
      const j = JSON.parse(bodyTxt);
      const hits: any[] = Array.isArray(j?.result?.tracks?.results)
        ? j.result.tracks.results
        : [];
      if (hits.length > 0) anyHitsSeen = true;

      let bestHit: any = null;
      let bestScore = 0;
      const allowOtherArtist = Boolean(qObj.allowTitleOnly && av.isCharacterCv);
      for (let hIdx = 0; hIdx < hits.length; hIdx++) {
        const sc = scoreYmCandidate(hits[hIdx], hIdx, tv, av, allowOtherArtist);
        if (sc > bestScore) {
          bestScore = sc;
          bestHit = hits[hIdx];
        }
      }

      if (bestHit && bestHit.id) {
        const albumId = bestHit?.albums?.[0]?.id;
        const res = {
          found: true,
          url: albumId
            ? `https://music.yandex.ru/album/${albumId}/track/${bestHit.id}`
            : `https://music.yandex.ru/search?text=${qEnc}`,
        };
        ymCache.set(key, { ts: Date.now(), ...res });
        return res;
      }
    } catch {
      // Try next query variant
    }
  }

  const miss = { found: false, url: null };
  ymCache.set(key, { ts: Date.now(), ...miss });
  return miss;
}

export async function fetchTrackCoverArt(
  title: string,
  artist: string
): Promise<string> {
  const tv = extractTitleVariants(title);
  const av = extractArtistVariants(artist);
  const cleanTitle = tv.latin || tv.jp || String(title || '').trim();
  const cleanArtist = av.primaryArtist;
  const key = `${cleanArtist}|${cleanTitle}`.toLowerCase();
  if (coverCache.has(key)) return coverCache.get(key) || '';
  try {
    const q = encodeURIComponent(`${cleanTitle} ${cleanArtist}`.trim());
    const r = await fetchWithTimeout(
      `https://itunes.apple.com/search?term=${q}&entity=song&limit=1`,
      {},
      4500
    );
    if (!r.ok) return '';
    const j = await r.json();
    const raw = String(j?.results?.[0]?.artworkUrl100 || '');
    const hi = raw ? raw.replace('100x100bb', '300x300bb') : '';
    if (hi) coverCache.set(key, hi);
    return hi;
  } catch {
    return '';
  }
}
