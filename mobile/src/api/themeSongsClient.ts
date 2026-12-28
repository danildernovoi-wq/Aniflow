import { Linking, Platform } from 'react-native';

export async function openSpotifyTrack(
  spotifyUrl: string | undefined,
  artist: string,
  title: string
): Promise<void> {
  const query = `${artist} ${title}`.trim();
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
  const query = `${artist} ${title}`.trim();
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
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let m: RegExpExecArray | null;
    let idx = 0;
    while ((m = rowRe.exec(blockHtml)) !== null) {
      const row = m[1];
      const titleM = row.match(/class="theme-song-title"[^>]*>([\s\S]*?)<\/span>/i);
      if (!titleM) continue;
      idx += 1;
      let title = decodeEntities(titleM[1].replace(/<[^>]+>/g, ''));
      title = title.replace(/^[""«»]+|[""«»]+$/g, '').trim();
      if (!title) continue;

      const artistM = row.match(/class="theme-song-artist"[^>]*>([\s\S]*?)<\/span>/i);
      let artist = artistM
        ? decodeEntities(artistM[1].replace(/<[^>]+>/g, '')).replace(/^by\s+/i, '').trim()
        : '';
      // Remove trailing (ep ...) from artist if MAL leaked it there
      artist = artist.replace(/\s*\(eps?[^)]*\)\s*$/i, '').trim();

      const epM = row.match(/class="theme-song-episode"[^>]*>([\s\S]*?)<\/span>/i);
      const epRanges = epM ? parseEpRanges(epM[1].replace(/<[^>]+>/g, '')) : [];

      const spotifyM = row.match(/value="(https:\/\/open\.spotify\.com\/track\/[^"]+)"/i);
      const spotifyUrl = spotifyM ? spotifyM[1] : undefined;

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

  const opStart = html.indexOf('class="theme-songs js-theme-songs opnening"');
  const edStart = html.indexOf('class="theme-songs js-theme-songs ending"');
  const opBlock =
    opStart >= 0
      ? html.slice(opStart, edStart > opStart ? edStart : opStart + 25000)
      : '';
  const edBlock = edStart >= 0 ? html.slice(edStart, edStart + 25000) : '';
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
  if (cached && Date.now() - cached.ts < THEME_TTL_MS) {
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
        themeCache.set(cleanId, { ts: Date.now(), items });
        return items;
      }
    } catch {
      if (Platform.OS === 'web') return [];
    }
  }

  if (Platform.OS === 'web') return [];

  try {
    const r = await fetchWithTimeout(
      `https://myanimelist.net/anime/${encodeURIComponent(cleanId)}`,
      { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36' } },
      8000
    );
    if (!r.ok) return [];
    const html = await r.text();
    const items = parseMalThemesHtml(html, cleanId);
    themeCache.set(cleanId, { ts: Date.now(), items });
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

function normMatchText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9а-яё]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function checkYandexMusicTrack(
  title: string,
  artist: string,
  serverUrl?: string
): Promise<{ found: boolean; url: string | null }> {
  const cleanTitle = String(title || '').replace(/\([^)]*\)/g, '').trim();
  const cleanArtist = String(artist || '').trim();
  const key = `${cleanArtist.toLowerCase()}|${cleanTitle.toLowerCase()}`;
  const cached = ymCache.get(key);
  if (cached && Date.now() - cached.ts < YM_TTL_MS) {
    return { found: cached.found, url: cached.url };
  }

  const apiBase = getApiBase(serverUrl);
  if (apiBase) {
    try {
      const qs = new URLSearchParams({ title: cleanTitle, artist: cleanArtist });
      const r = await fetchWithTimeout(`${apiBase}/api/music/yandex-check?${qs.toString()}`, {}, 6000);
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

  try {
    const q = encodeURIComponent(`${cleanArtist} ${cleanTitle}`.trim());
    const r = await fetchWithTimeout(
      `https://api.music.yandex.net/search?text=${q}&type=track&page=0`,
      { headers: { 'User-Agent': 'Yandex-Music-API', Accept: 'application/json' } },
      6000
    );
    if (!r.ok) return { found: false, url: null };
    const j = await r.json();
    const hits: any[] = Array.isArray(j?.result?.tracks?.results)
      ? j.result.tracks.results
      : [];
    const nt = normMatchText(cleanTitle);
    const na = normMatchText(cleanArtist);
    const match = hits.find((h) => {
      const ht = normMatchText(h?.title || '');
      const titleOk = ht && nt && (ht.includes(nt) || nt.includes(ht));
      if (!titleOk) return false;
      if (!na) return true;
      const artists: string[] = Array.isArray(h?.artists)
        ? h.artists.map((a: any) => normMatchText(a?.name || ''))
        : [];
      return artists.some((ha) => ha && (ha.includes(na) || na.includes(ha)));
    });
    const albumId = match?.albums?.[0]?.id;
    const trackId = match?.id;
    const res =
      match && trackId
        ? {
            found: true,
            url: albumId
              ? `https://music.yandex.ru/album/${albumId}/track/${trackId}`
              : `https://music.yandex.ru/search?text=${q}`,
          }
        : { found: false, url: null };
    ymCache.set(key, { ts: Date.now(), ...res });
    return res;
  } catch {
    return { found: false, url: null };
  }
}

export async function fetchTrackCoverArt(
  title: string,
  artist: string
): Promise<string> {
  const cleanTitle = String(title || '').replace(/\([^)]*\)/g, '').trim();
  const cleanArtist = String(artist || '').trim();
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
