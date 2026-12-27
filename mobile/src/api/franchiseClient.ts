import { Platform } from 'react-native';
import type { FranchiseNode } from '../types/anime';

const franchiseCache = new Map<string, { ts: number; nodes: FranchiseNode[] }>();
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface AnimeOnMeta {
  pageUrl: string | null;
  hasSelfHosted: boolean;
  selfHostedEpisodes: string[];
  selfHostedTranslations: Record<string, string[]>;
}

const metaCache = new Map<string, { ts: number; meta: AnimeOnMeta }>();
const META_CACHE_TTL_MS = 30 * 60 * 1000;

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

export async function fetchAnimeOnMeta(malId: string): Promise<AnimeOnMeta> {
  const empty: AnimeOnMeta = {
    pageUrl: null,
    hasSelfHosted: false,
    selfHostedEpisodes: [],
    selfHostedTranslations: {},
  };
  const cleanId = String(malId || '').trim();
  if (!cleanId) return empty;

  const cached = metaCache.get(cleanId);
  if (cached && Date.now() - cached.ts < META_CACHE_TTL_MS) {
    return cached.meta;
  }

  try {
    const res = await fetchWithTimeout(
      `https://animeon.cc/api/anime/${encodeURIComponent(cleanId)}`,
      { headers: { Accept: 'application/json' } },
      5000
    );
    if (!res.ok) {
      metaCache.set(cleanId, { ts: Date.now(), meta: empty });
      return empty;
    }
    const data = await res.json();
    const raw = typeof data?.anime_url === 'string' ? data.anime_url.trim() : '';
    let pageUrl: string | null = null;
    if (raw) {
      if (/^https?:\/\//i.test(raw)) {
        pageUrl = raw;
      } else if (raw.startsWith('/')) {
        pageUrl = `https://animeon.cc${raw}`;
      } else {
        pageUrl = `https://animeon.cc/anime/${raw}`;
      }
    }
    const hasSelfHosted =
      Boolean(data?.has_self_hosted) && data?.self_hosted?.available !== false;
    const selfHostedEpisodes = Array.isArray(data?.self_hosted?.episodes)
      ? data.self_hosted.episodes.map((e: any) => String(e))
      : [];
    const selfHostedTranslations: Record<string, string[]> = {};
    const rawTrMap = data?.self_hosted?.translations;
    if (rawTrMap && typeof rawTrMap === 'object' && !Array.isArray(rawTrMap)) {
      for (const [epKey, list] of Object.entries(rawTrMap)) {
        if (Array.isArray(list)) {
          selfHostedTranslations[String(epKey)] = list
            .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
            .map((item) => item.trim());
        }
      }
    }
    const meta: AnimeOnMeta = {
      pageUrl,
      hasSelfHosted,
      selfHostedEpisodes,
      selfHostedTranslations,
    };
    metaCache.set(cleanId, { ts: Date.now(), meta });
    return meta;
  } catch {
    return empty;
  }
}

export async function fetchAnimeOnPageUrl(malId: string): Promise<string | null> {
  const meta = await fetchAnimeOnMeta(malId);
  return meta.pageUrl;
}

function computeSequelChainSet(rawLinks: any[], startMalId?: string): Set<string> | null {
  if (!Array.isArray(rawLinks) || rawLinks.length === 0 || !startMalId) {
    return null;
  }
  const adj = new Map<string, string[]>();
  const addEdge = (a: string, b: string) => {
    let list = adj.get(a);
    if (!list) {
      list = [];
      adj.set(a, list);
    }
    list.push(b);
  };
  for (const l of rawLinks) {
    const rel = String(l?.relation || '').toLowerCase();
    if (rel !== 'sequel' && rel !== 'prequel') continue;
    if (
      l.source_id === undefined ||
      l.source_id === null ||
      l.target_id === undefined ||
      l.target_id === null
    ) {
      continue;
    }
    const s = String(l.source_id);
    const t = String(l.target_id);
    addEdge(s, t);
    addEdge(t, s);
  }
  const root = String(startMalId);
  const visited = new Set<string>([root]);
  const queue: string[] = [root];
  while (queue.length > 0) {
    const cur = queue.shift() as string;
    const neighbors = adj.get(cur) || [];
    for (const next of neighbors) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

function normalizeFranchiseNodes(
  rawNodes: any[],
  rawLinks?: any[],
  startMalId?: string
): FranchiseNode[] {
  if (!Array.isArray(rawNodes)) return [];
  const sequelSet = computeSequelChainSet(rawLinks || [], startMalId);
  const seen = new Set<string>();
  const out: FranchiseNode[] = [];

  for (const n of rawNodes) {
    if (!n || n.id === undefined || n.id === null) continue;
    const malId = String(n.id);
    if (seen.has(malId)) continue;
    seen.add(malId);

    let posterUrl = '';
    if (typeof n.poster_url === 'string' && n.poster_url) {
      posterUrl = n.poster_url.startsWith('/')
        ? `https://animeon.cc${n.poster_url}`
        : n.poster_url;
    } else if (typeof n.image_url === 'string' && n.image_url) {
      posterUrl = n.image_url.startsWith('//') ? `https:${n.image_url}` : n.image_url;
    }

    out.push({
      malId,
      titleRu: String(n.name || n.title || `Anime #${malId}`).trim(),
      posterUrl,
      year: n.year ? Number(n.year) : null,
      kind: String(n.kind || 'TV Сериал'),
      score: Number(n.score || 0),
      episodesTotal: Number(n.episodes_total || n.episodes_aired || 0),
      status: String(n.status || 'released'),
      dateTs: Number(n.date || 0),
      ...(sequelSet !== null ? { inSequelChain: sequelSet.has(malId) } : {}),
    });
  }

  return out.sort((a, b) => {
    const ya = a.year || 9999;
    const yb = b.year || 9999;
    if (ya !== yb) return ya - yb;
    return (a.dateTs || 0) - (b.dateTs || 0);
  });
}

export async function fetchAnimeFranchise(
  malId: string,
  serverUrl?: string
): Promise<FranchiseNode[]> {
  const cleanId = String(malId || '').trim();
  if (!cleanId) return [];

  const cached = franchiseCache.get(cleanId);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.nodes;
  }

  const rawServer = (serverUrl || '').trim().replace(/\/+$/, '');
  const apiBase = Platform.OS === 'web' ? rawServer || 'http://localhost:4000' : rawServer;

  if (apiBase) {
    try {
      const res = await fetch(
        `${apiBase}/api/animeon/info?malId=${encodeURIComponent(cleanId)}`
      );
      if (res.ok) {
        const json = await res.json();
        const nodes = Array.isArray(json?.franchiseNodes) ? json.franchiseNodes : [];
        if (nodes.length > 0) {
          franchiseCache.set(cleanId, { ts: Date.now(), nodes });
          return nodes;
        }
      }
    } catch {
      // Fall back to direct sources below on native
    }
  }

  if (Platform.OS === 'web') {
    return [];
  }

  // Native direct: run animeon.cc, shikimori.io, and graphql.anilist.co IN PARALLEL (no 10s sequential stall in RF!)
  const fetchAoFranchise = async (): Promise<FranchiseNode[]> => {
    try {
      const aoRes = await fetchWithTimeout(
        `https://animeon.cc/api/anime/${encodeURIComponent(cleanId)}`,
        { headers: { Accept: 'application/json' } },
        3500
      );
      if (!aoRes.ok) return [];
      const ao = await aoRes.json();
      return normalizeFranchiseNodes(
        ao?.franchise?.nodes || [],
        ao?.franchise?.links || [],
        cleanId
      );
    } catch {
      return [];
    }
  };

  const fetchShikiFranchise = async (): Promise<FranchiseNode[]> => {
    try {
      const shRes = await fetchWithTimeout(
        `https://shikimori.io/api/animes/${encodeURIComponent(cleanId)}/franchise`,
        { headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' } },
        3500
      );
      if (!shRes.ok) return [];
      const sh = await shRes.json();
      return normalizeFranchiseNodes(sh?.nodes || [], sh?.links || [], cleanId);
    } catch {
      return [];
    }
  };

  const fetchAniListFranchise = async (): Promise<FranchiseNode[]> => {
    const numericId = Number(cleanId);
    if (!Number.isInteger(numericId) || numericId <= 0) return [];
    try {
      const query =
        'query($idMal:Int){Media(idMal:$idMal,type:ANIME){idMal format seasonYear status episodes averageScore title{romaji english} coverImage{large} relations{edges{relationType node{idMal type format seasonYear status episodes averageScore title{romaji english} coverImage{large}}}}}}';
      const aniRes = await fetchWithTimeout(
        'https://graphql.anilist.co',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query, variables: { idMal: numericId } }),
        },
        4500
      );
      if (!aniRes.ok) return [];
      const aj = await aniRes.json();
      const media = aj?.data?.Media;
      if (!media) return [];
      const mapKind = (fmt?: string) => {
        const f = String(fmt || '').toUpperCase();
        if (f === 'MOVIE') return 'Фильм';
        if (f === 'OVA') return 'OVA';
        if (f === 'ONA') return 'ONA';
        if (f === 'SPECIAL') return 'Спешл';
        return 'TV Сериал';
      };
      const seen = new Set<string>();
      const out: FranchiseNode[] = [];
      const pushAniNode = (n: any, inSequelChain: boolean) => {
        if (!n?.idMal) return;
        const idStr = String(n.idMal);
        if (seen.has(idStr)) return;
        seen.add(idStr);
        out.push({
          malId: idStr,
          titleRu: String(n.title?.english || n.title?.romaji || `Anime #${idStr}`).trim(),
          posterUrl: String(n.coverImage?.large || ''),
          year: n.seasonYear ? Number(n.seasonYear) : null,
          kind: mapKind(n.format),
          score: n.averageScore ? Number((Number(n.averageScore) / 10).toFixed(1)) : 0,
          episodesTotal: Number(n.episodes || 0),
          status: n.status === 'RELEASING' ? 'ongoing' : 'released',
          dateTs: 0,
          inSequelChain,
        });
      };
      pushAniNode(media, true);
      const edges: any[] = Array.isArray(media.relations?.edges) ? media.relations.edges : [];
      for (const edge of edges) {
        const n = edge?.node;
        if (!n || String(n.type || '').toUpperCase() !== 'ANIME') continue;
        const rel = String(edge?.relationType || '').toUpperCase();
        pushAniNode(n, rel === 'SEQUEL' || rel === 'PREQUEL');
      }
      out.sort((a, b) => (a.year || 9999) - (b.year || 9999));
      return out;
    } catch {
      return [];
    }
  };

  const [aoNodes, shikiNodes, aniNodes] = await Promise.all([
    fetchAoFranchise(),
    fetchShikiFranchise(),
    fetchAniListFranchise(),
  ]);

  const winner =
    aoNodes.length > 0 ? aoNodes : shikiNodes.length > 0 ? shikiNodes : aniNodes;
  if (winner.length > 0) {
    franchiseCache.set(cleanId, { ts: Date.now(), nodes: winner });
    return winner;
  }

  return [];
}
