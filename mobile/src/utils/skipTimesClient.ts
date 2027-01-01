import { Platform } from 'react-native';
import {
  getSharedYaniId,
  getSharedYaniVideos,
  setSharedYaniId,
} from './ruVoiceResolver';

export type SkipIntervalType = 'recap' | 'op' | 'ed';

export interface SkipInterval {
  type: SkipIntervalType;
  startTime: number;
  endTime: number;
  label: string;
}

export interface FetchSkipTimesParams {
  malId: string;
  episode: number;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
  serverUrl?: string;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
const skipTimesCache = new Map<string, { ts: number; intervals: SkipInterval[] }>();
const yaniSkipIdCache = new Map<string, string>();
const yaniVideosCache = new Map<string, { ts: number; videos: any[] }>();

interface RawAniSkipResult {
  skipType?: string;
  interval?: {
    startTime?: number;
    endTime?: number;
  };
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

function isValidAniSkipItem(
  item: RawAniSkipResult | null | undefined
): item is { skipType: string; interval: { startTime: number; endTime: number } } {
  if (!item || typeof item.skipType !== 'string' || !item.interval) return false;
  const s = Number(item.interval.startTime);
  const e = Number(item.interval.endTime);
  return Number.isFinite(s) && Number.isFinite(e) && s >= 0 && e - s >= 5;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

interface SkipPair {
  time: number;
  length: number;
}

function pickBestYaniPair(
  pairs: SkipPair[],
  kind: 'op' | 'ed'
): { pair: SkipPair | null; unreliable: boolean } {
  if (!pairs.length) return { pair: null, unreliable: false };
  const isStdLen = (p: SkipPair) => p.length >= 60 && p.length <= 125;
  const stdPairs = pairs.filter(isStdLen);

  // If >= 35% of opening entries span >130s (e.g. Black Clover recap+OP lumped as 0..224s),
  // prefer AniSkip's clean separated recap + OP when available.
  const longCount = pairs.filter((p) => p.length > 130).length;
  if (kind === 'op' && pairs.length >= 4 && longCount / pairs.length >= 0.35) {
    return { pair: null, unreliable: true };
  }

  const pool = stdPairs.length > 0 ? stdPairs : pairs;
  let bestCluster: SkipPair[] = [];
  for (const anchor of pool) {
    const cluster = pool.filter(
      (p) => Math.abs(p.time - anchor.time) <= 12 && Math.abs(p.length - anchor.length) <= 12
    );
    if (cluster.length > bestCluster.length) {
      bestCluster = cluster;
    }
  }
  const chosen = bestCluster.length > 0 ? bestCluster : pool;
  return {
    pair: {
      time: Math.round(median(chosen.map((p) => p.time))),
      length: Math.round(median(chosen.map((p) => p.length))),
    },
    unreliable: false,
  };
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs = 4500,
  extraHeaders?: Record<string, string>
): Promise<any | null> {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', ...(extraHeaders || {}) },
      ...(ac ? { signal: ac.signal } : {}),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchYaniSkipIntervals(params: {
  malId: string;
  episode: number;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
}): Promise<{
  op: SkipInterval | null;
  ed: SkipInterval | null;
  hasYaniSkips: boolean;
  yaniSaysNoOp: boolean;
}> {
  const empty = { op: null, ed: null, hasYaniSkips: false, yaniSaysNoOp: false };
  const numericMalId = Number(params.malId);
  if (!Number.isFinite(numericMalId) || numericMalId <= 0) return empty;

  // Instant zero-network path when ruVoiceResolver already fetched YummyAnime videos!
  const sharedVideos = getSharedYaniVideos(params.malId);
  let videos: any[] = sharedVideos || [];

  if (!videos.length) {
    let yaniId =
      getSharedYaniId(params.malId) || yaniSkipIdCache.get(params.malId) || '';
    if (!yaniId) {
      const queries = [params.titleRu, params.titleEn, params.titleRomaji]
        .map((q) => String(q || '').trim())
        .filter((q, idx, arr) => Boolean(q) && arr.indexOf(q) === idx)
        .slice(0, 2);

      for (const q of queries) {
        const sJson = await fetchJsonWithTimeout(
          `https://api.yani.tv/search?q=${encodeURIComponent(q)}`,
          3500,
          { 'X-Application': 'aniflow' }
        );
        const list = Array.isArray(sJson?.response) ? sJson.response : [];
        const exact = list.find(
          (it: any) => Number(it?.remote_ids?.myanimelist_id) === numericMalId
        );
        if (exact?.anime_id) {
          yaniId = String(exact.anime_id);
          yaniSkipIdCache.set(params.malId, yaniId);
          setSharedYaniId(params.malId, yaniId);
          break;
        }
      }
    }
    if (!yaniId) return empty;

    const cachedVids = yaniVideosCache.get(yaniId);
    if (cachedVids && Date.now() - cachedVids.ts < CACHE_TTL_MS) {
      videos = cachedVids.videos;
    } else {
      const vJson = await fetchJsonWithTimeout(
        `https://api.yani.tv/anime/${encodeURIComponent(yaniId)}/videos`,
        4500,
        { 'X-Application': 'aniflow' }
      );
      if (Array.isArray(vJson?.response)) {
        videos = vJson.response;
        yaniVideosCache.set(yaniId, { ts: Date.now(), videos });
      }
    }
  }
  if (!videos.length) return empty;

  const epVids = videos.filter(
    (v) => v && Number(v.number) === params.episode && v.skips && typeof v.skips === 'object'
  );
  if (!epVids.length) return empty;

  const opPairs: SkipPair[] = [];
  const edPairs: SkipPair[] = [];

  for (const v of epVids) {
    const oTime = Number(v.skips?.opening?.time);
    const oLen = Number(v.skips?.opening?.length);
    if (
      v.skips?.opening &&
      v.skips.opening.time != null &&
      Number.isFinite(oTime) &&
      Number.isFinite(oLen) &&
      oTime >= 0 &&
      oLen >= 15
    ) {
      opPairs.push({ time: oTime, length: oLen });
    }

    const eTime = Number(v.skips?.ending?.time);
    const eLen = Number(v.skips?.ending?.length);
    if (
      v.skips?.ending &&
      v.skips.ending.time != null &&
      Number.isFinite(eTime) &&
      Number.isFinite(eLen) &&
      eTime >= 300 &&
      eLen >= 15
    ) {
      edPairs.push({ time: eTime, length: eLen });
    }
  }

  const bestOp = pickBestYaniPair(opPairs, 'op');
  let cleanEdPairs = edPairs;
  if (edPairs.length >= 2) {
    const maxEdEnd = Math.max(...edPairs.map((p) => p.time + p.length));
    if (maxEdEnd >= 1300) {
      const filtered = edPairs.filter((p) => p.time + p.length >= maxEdEnd - 60);
      if (filtered.length > 0) cleanEdPairs = filtered;
    }
  }
  const bestEd = pickBestYaniPair(cleanEdPairs, 'ed');

  const op: SkipInterval | null = bestOp.pair
    ? {
        type: 'op',
        startTime: bestOp.pair.time,
        endTime: bestOp.pair.time + bestOp.pair.length,
        label: 'Пропустить опенинг',
      }
    : null;

  const ed: SkipInterval | null = bestEd.pair
    ? {
        type: 'ed',
        startTime: bestEd.pair.time,
        endTime: bestEd.pair.time + bestEd.pair.length,
        label: 'Пропустить эндинг',
      }
    : null;

  return {
    op,
    ed,
    hasYaniSkips: true,
    // Suppress AniSkip OP ONLY when Yani explicitly has zero openings across all streams (not when Yani was unreliable/combined).
    yaniSaysNoOp: opPairs.length === 0,
  };
}

async function fetchAniSkipRaw(
  malId: string,
  episode: number
): Promise<{ recaps: SkipInterval[]; ops: SkipInterval[]; eds: SkipInterval[] }> {
  const empty = { recaps: [], ops: [], eds: [] };
  const url =
    `https://api.aniskip.com/v2/skip-times/${encodeURIComponent(malId)}/${episode}` +
    `?types=op&types=ed&types=recap&types=mixed-op&types=mixed-ed&episodeLength=0`;
  const json = await fetchJsonWithTimeout(url, 5000);
  if (!json?.found || !Array.isArray(json?.results)) return empty;

  const valid = (json.results as RawAniSkipResult[]).filter(isValidAniSkipItem);
  const recaps: SkipInterval[] = valid
    .filter((r) => r.skipType === 'recap')
    .map((r) => ({
      type: 'recap',
      startTime: r.interval.startTime,
      endTime: r.interval.endTime,
      label: 'Пропустить повтор',
    }));

  const opsExact = valid.filter((r) => r.skipType === 'op');
  const opsSource = opsExact.length > 0 ? opsExact : valid.filter((r) => r.skipType === 'mixed-op');
  const ops: SkipInterval[] = opsSource.map((r) => ({
    type: 'op',
    startTime: r.interval.startTime,
    endTime: r.interval.endTime,
    label: 'Пропустить опенинг',
  }));

  const edsExact = valid.filter((r) => r.skipType === 'ed');
  const edsSource =
    edsExact.length > 0
      ? edsExact
      : valid.filter((r) => r.skipType === 'mixed-ed' && r.interval.startTime >= 300);
  const eds: SkipInterval[] = edsSource.map((r) => ({
    type: 'ed',
    startTime: r.interval.startTime,
    endTime: r.interval.endTime,
    label: 'Пропустить эндинг',
  }));

  return { recaps, ops, eds };
}

export async function fetchSkipTimes(params: FetchSkipTimesParams): Promise<SkipInterval[]> {
  const cleanId = String(params.malId || '').trim();
  const ep = Math.max(1, Math.floor(Number(params.episode || 0)));
  if (!cleanId || !ep) return [];

  const cacheKey = `${cleanId}:${ep}`;
  const cached = skipTimesCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.intervals;
  }

  const apiBase = getApiBase(params.serverUrl);
  if (apiBase) {
    const qs = new URLSearchParams({
      malId: cleanId,
      episode: String(ep),
      titleRu: params.titleRu || '',
      titleEn: params.titleEn || '',
      titleRomaji: params.titleRomaji || '',
    });
    const json = await fetchJsonWithTimeout(`${apiBase}/api/skip-times?${qs.toString()}`, 7000);
    if (Array.isArray(json?.intervals)) {
      skipTimesCache.set(cacheKey, { ts: Date.now(), intervals: json.intervals });
      return json.intervals as SkipInterval[];
    }
    if (Platform.OS === 'web') return [];
  }

  if (Platform.OS === 'web') return [];

  const [yaniRes, aniRes] = await Promise.all([
    fetchYaniSkipIntervals({
      malId: cleanId,
      episode: ep,
      titleRu: params.titleRu,
      titleEn: params.titleEn,
      titleRomaji: params.titleRomaji,
    }),
    fetchAniSkipRaw(cleanId, ep),
  ]);

  const combined: SkipInterval[] = [...aniRes.recaps];
  if (yaniRes.op) {
    combined.push(yaniRes.op);
  } else if (!yaniRes.yaniSaysNoOp && aniRes.ops.length > 0) {
    combined.push(...aniRes.ops);
  }

  if (yaniRes.ed) {
    combined.push(yaniRes.ed);
  } else if (aniRes.eds.length > 0) {
    combined.push(...aniRes.eds);
  }

  // Fallback intro recap for long-running shonen episodes (ep >= 2) where AniSkip lacks a recap
  // entry, but the opening starts unusually late (2:45..7:00 — typical recap before OP).
  const hasIntroRecap = combined.some((it) => it.type === 'recap' && it.startTime <= 60);
  const firstOp = combined.find((it) => it.type === 'op');
  if (!hasIntroRecap && ep >= 2 && firstOp && firstOp.startTime >= 165 && firstOp.startTime <= 420) {
    combined.push({
      type: 'recap',
      startTime: 0,
      endTime: Math.max(30, firstOp.startTime - 1),
      label: 'Пропустить повтор',
    });
  }

  const sorted = combined.sort((a, b) => a.startTime - b.startTime);
  skipTimesCache.set(cacheKey, { ts: Date.now(), intervals: sorted });
  return sorted;
}
