import { Platform } from 'react-native';
import { Directory, File as ExpoFile, Paths } from 'expo-file-system';
import { decodeSubtitleBuffer, repairCyrillicMojibake } from '../utils/subtitles';

const OPENSUBTITLES_API_BASE = 'https://api.opensubtitles.com/api/v1';
const OPENSUBTITLES_REST_ORG = 'https://rest.opensubtitles.org/search';
const ARM_API_BASE = 'https://arm.haglund.dev/api/v2/ids';

export type SubtitleProvider = 'opensubtitles' | 'subdl' | 'animetosho' | 'fansubs';

export interface OpenSubtitleSearchResult {
  id: string;
  fileId: number;
  fileName: string;
  release: string;
  language: string;
  downloadCount: number;
  directDownloadUrl?: string;
  formatHint?: 'srt' | 'ass' | 'vtt';
  provider?: SubtitleProvider;
}

export interface DownloadedSubtitleFile {
  fileName: string;
  rawContent: string;
  cachedUri?: string;
}

function buildOpenSubtitlesHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Api-Key': apiKey.trim(),
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  // OpenSubtitles REST API docs recommend identifying the client app; browsers forbid setting User-Agent
  if (Platform.OS !== 'web') {
    headers['User-Agent'] = 'AniFlow v1.0.0';
  } else {
    headers['X-User-Agent'] = 'AniFlow v1.0.0';
  }
  return headers;
}

function scoreWebSyncRelease(entry: any): number {
  const fileName = String(entry?.SubFileName || '');
  const releaseName = String(entry?.MovieReleaseName || '');
  const subFormat = String(entry?.SubFormat || '');
  const text = `${releaseName} ${fileName}`;

  let score = 0;
  if (/web-?dl|webrip|crunchyroll|\bcr\b|subsplease|erai|amzn|\bnf\b|b-global|multiple subtitles/i.test(text)) {
    score += 60;
  }
  if (/bdrip|blu-?ray|\bbd\b|dvdrip|tvrip|raws?\b/i.test(text)) {
    score -= 50;
  }
  if (/\.(ass|ssa)$/i.test(fileName) || /^(ass|ssa)$/i.test(subFormat)) {
    score += 20;
  }
  if (/\bsigns?\b|\bsongs?\b|\bforced\b|надписи/i.test(text)) {
    score -= 120;
  }
  const dlCount = Number(entry?.SubDownloadsCnt || 0);
  if (dlCount > 0) {
    score += Math.min(15, Math.log10(dlCount + 1) * 5);
  }
  return score;
}

async function fetchRestOpenSubtitlesOrg(path: string): Promise<any[]> {
  try {
    const res = await fetch(`${OPENSUBTITLES_REST_ORG}${path}`, {
      headers: { 'X-User-Agent': 'VLSub 0.10.2' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function resolveArmMetadata(malId?: string): Promise<{
  imdbNum: string;
  season: number;
  isMovie: boolean;
}> {
  let imdbNum = '';
  let season = 1;
  let isMovie = false;

  if (malId) {
    try {
      const armRes = await fetch(
        `${ARM_API_BASE}?source=myanimelist&id=${encodeURIComponent(malId)}`
      );
      if (armRes.ok) {
        const arm = await armRes.json();
        imdbNum = String(arm?.imdb || '').replace(/^tt/i, '');
        season = Number(arm?.['themoviedb-season'] || arm?.['thetvdb-season'] || 1) || 1;
        isMovie = String(arm?.media || '').toLowerCase() === 'movie';
      }
    } catch {
      // Fallback to query search below
    }
  }

  return { imdbNum, season, isMovie };
}

/**
 * Key-free Russian subtitle search using MAL -> IMDb/Season mapping (arm.haglund.dev)
 * and public OpenSubtitles REST (.org), ranked for 1:1 WEB-DL sync.
 */
export async function searchFreeRussianSubtitles(params: {
  malId?: string;
  query: string;
  episode: number;
  armMeta?: { imdbNum: string; season: number; isMovie: boolean };
}): Promise<OpenSubtitleSearchResult[]> {
  const { imdbNum, season, isMovie } =
    params.armMeta || (await resolveArmMetadata(params.malId));

  let rawEntries: any[] = [];
  if (imdbNum && !isMovie) {
    rawEntries = await fetchRestOpenSubtitlesOrg(
      `/episode-${encodeURIComponent(String(params.episode))}/imdbid-${encodeURIComponent(imdbNum)}/season-${encodeURIComponent(String(season))}/sublanguageid-rus`
    );
  }
  if (rawEntries.length === 0 && imdbNum && (isMovie || params.episode === 1)) {
    rawEntries = await fetchRestOpenSubtitlesOrg(
      `/imdbid-${encodeURIComponent(imdbNum)}/sublanguageid-rus`
    );
  }
  const cleanQuery = params.query.trim().toLowerCase();
  if (rawEntries.length === 0 && cleanQuery) {
    rawEntries = await fetchRestOpenSubtitlesOrg(
      `/episode-${encodeURIComponent(String(params.episode))}/query-${encodeURIComponent(cleanQuery)}/season-1/sublanguageid-rus`
    );
  }

  const valid = rawEntries
    .filter((entry) => entry && typeof entry.SubDownloadLink === 'string' && entry.SubDownloadLink)
    .sort((a, b) => scoreWebSyncRelease(b) - scoreWebSyncRelease(a));

  return valid.map((entry, idx) => {
    const fileName = String(entry.SubFileName || `sub_${idx}.srt`);
    const subFormat = String(entry.SubFormat || '').toLowerCase();
    const formatHint: 'srt' | 'ass' | 'vtt' =
      /\.(ass|ssa)$/i.test(fileName) || subFormat === 'ass' || subFormat === 'ssa'
        ? 'ass'
        : /\.vtt$/i.test(fileName) || subFormat === 'vtt'
          ? 'vtt'
          : 'srt';
    const fileIdNum = Number(entry.IDSubtitleFile || entry.IDSubtitle || 900000 + idx);
    return {
      id: `osorg-${fileIdNum}`,
      fileId: fileIdNum,
      fileName,
      release: String(entry.MovieReleaseName || fileName || 'Русские субтитры').trim(),
      language: 'ru',
      downloadCount: Number(entry.SubDownloadsCnt || 0),
      directDownloadUrl: String(entry.SubDownloadLink).replace(/\.gz$/i, ''),
      formatHint,
      provider: 'opensubtitles',
    };
  });
}

/**
 * Search Russian subtitles (key-free ARM + OpenSubtitles.org primary,
 * optional OpenSubtitles.com REST API v1 supplement if user provided Api-Key).
 */
export async function searchOpenSubtitles(params: {
  apiKey?: string;
  malId?: string;
  query: string;
  episode: number;
  language?: string;
  armMeta?: { imdbNum: string; season: number; isMovie: boolean };
}): Promise<OpenSubtitleSearchResult[]> {
  const freeResults = await searchFreeRussianSubtitles({
    malId: params.malId,
    query: params.query,
    episode: params.episode,
    armMeta: params.armMeta,
  });

  const key = (params.apiKey || '').trim();
  if (!key) {
    return freeResults;
  }

  const cleanQuery = params.query.trim();
  if (!cleanQuery) {
    return freeResults;
  }

  try {
    const lang = (params.language || 'ru').toLowerCase();
    const url =
      `${OPENSUBTITLES_API_BASE}/subtitles` +
      `?query=${encodeURIComponent(cleanQuery)}` +
      `&episode_number=${encodeURIComponent(String(params.episode))}` +
      `&languages=${encodeURIComponent(lang)}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: buildOpenSubtitlesHeaders(key),
    });

    if (!res.ok) {
      return freeResults;
    }

    const json = await res.json();
    const list = Array.isArray(json?.data) ? json.data : [];

    const apiResults: OpenSubtitleSearchResult[] = [];
    for (const entry of list) {
      const attrs = entry?.attributes;
      const firstFile = Array.isArray(attrs?.files) ? attrs.files[0] : null;
      if (!firstFile?.file_id) continue;

      apiResults.push({
        id: String(entry.id || firstFile.file_id),
        fileId: Number(firstFile.file_id),
        fileName: String(firstFile.file_name || `sub_${firstFile.file_id}.srt`),
        release: String(attrs.release || firstFile.file_name || 'Русские субтитры'),
        language: String(attrs.language || lang),
        downloadCount: Number(attrs.download_count || 0),
        provider: 'opensubtitles',
      });
    }

    const seenNames = new Set(freeResults.map((r) => r.fileName.toLowerCase()));
    const merged = [...freeResults];
    for (const item of apiResults) {
      if (!seenNames.has(item.fileName.toLowerCase())) {
        merged.push(item);
      }
    }
    return merged;
  } catch {
    return freeResults;
  }
}

async function queryServerSubtitleProvider(
  apiBase: string,
  provider: 'subdl' | 'animetosho' | 'fansubs',
  params: {
    imdbId?: string;
    season?: number;
    episode: number;
    titleEn?: string;
    titleRomaji?: string;
    titleRu?: string;
  }
): Promise<OpenSubtitleSearchResult[]> {
  try {
    const qs = new URLSearchParams({
      provider,
      episode: String(params.episode),
      season: String(params.season || 1),
      imdbId: params.imdbId || '',
      titleEn: params.titleEn || '',
      titleRomaji: params.titleRomaji || '',
      titleRu: params.titleRu || '',
    });
    const res = await fetch(`${apiBase}/api/subtitles/search?${qs.toString()}`);
    if (!res.ok) return [];
    const json = await res.json();
    const list = Array.isArray(json?.results) ? json.results : [];
    return list.map((item: any) => ({ ...item, provider }));
  } catch {
    return [];
  }
}

async function searchAnimetoshoDirectNative(params: {
  episode: number;
  titleEn?: string;
  titleRomaji?: string;
}): Promise<OpenSubtitleSearchResult[]> {
  const epPad = String(params.episode).padStart(2, '0');
  const queries = [params.titleEn, params.titleRomaji]
    .map((t) => (t || '').trim())
    .filter((t, i, a) => Boolean(t) && a.indexOf(t) === i)
    .map((t) => `${t} ${epPad}`);

  const results: OpenSubtitleSearchResult[] = [];
  for (const q of queries) {
    try {
      const feedRes = await fetch(`https://feed.animetosho.org/json?q=${encodeURIComponent(q)}`);
      if (!feedRes.ok) continue;
      const items = await feedRes.json();
      if (!Array.isArray(items) || items.length === 0) continue;

      for (const entry of items.slice(0, 4)) {
        const viewUrl = entry?.link || (entry?.id ? `https://animetosho.org/view/${entry.id}` : '');
        if (!viewUrl) continue;
        try {
          const pageRes = await fetch(viewUrl);
          if (!pageRes.ok) continue;
          const html = await pageRes.text();
          const attachRe =
            /href="(https?:\/\/storage\.animetosho\.org\/attach\/[^"]+)"[^>]*>([^<]*)</gi;
          let m: RegExpExecArray | null;
          const subLinks: { href: string; label: string }[] = [];
          while ((m = attachRe.exec(html)) !== null) {
            if (/\.(ass|ssa|srt|vtt)$/i.test(m[1]) || /\.(ass|ssa|srt|vtt)$/i.test(m[2])) {
              if (!/\.xz$/i.test(m[1])) subLinks.push({ href: m[1], label: m[2] || '' });
            }
          }
          subLinks.sort((a, b) => (/rus|ru\b/i.test(b.label) ? 1 : 0) - (/rus|ru\b/i.test(a.label) ? 1 : 0));
          if (subLinks.length > 0) {
            const best = subLinks[0];
            const fileName = best.label.trim() || `animetosho_ep${params.episode}.ass`;
            results.push({
              id: `animetosho-${entry.id || results.length}`,
              fileId: Number(entry.id || 850000 + results.length),
              fileName,
              release: String(entry.title || fileName).slice(0, 56),
              language: /rus|ru\b/i.test(best.label) ? 'ru' : 'multi',
              downloadCount: 0,
              directDownloadUrl: best.href,
              formatHint: /\.ass|\.ssa/i.test(fileName) ? 'ass' : /\.vtt/i.test(fileName) ? 'vtt' : 'srt',
              provider: 'animetosho',
            });
          }
        } catch {
          // Ignore single entry error
        }
        if (results.length >= 4) break;
      }
      if (results.length > 0) break;
    } catch {
      // Try next query
    }
  }
  return results;
}

/**
 * Waterfall subtitle search strictly in order, stopping at the first non-empty provider:
 * OpenSubtitles -> SubDL -> Animetosho -> Fansubs.ru
 */
export async function searchSubtitlesWaterfall(params: {
  apiKey?: string;
  malId?: string;
  query: string;
  titleEn?: string;
  titleRomaji?: string;
  titleRu?: string;
  episode: number;
  serverUrl?: string;
  language?: string;
}): Promise<{ provider: SubtitleProvider | null; results: OpenSubtitleSearchResult[] }> {
  const armMeta = await resolveArmMetadata(params.malId);

  const osResults = await searchOpenSubtitles({
    apiKey: params.apiKey,
    malId: params.malId,
    query: params.query,
    episode: params.episode,
    language: params.language,
    armMeta,
  });
  if (osResults.length > 0) {
    return { provider: 'opensubtitles', results: osResults };
  }

  const rawServer = (params.serverUrl || '').trim().replace(/\/+$/, '');
  const apiBase = Platform.OS === 'web' ? rawServer || 'http://localhost:4000' : rawServer;

  if (apiBase) {
    const subdlResults = await queryServerSubtitleProvider(apiBase, 'subdl', {
      imdbId: armMeta.imdbNum,
      season: armMeta.season,
      episode: params.episode,
      titleEn: params.titleEn || params.query,
      titleRomaji: params.titleRomaji,
      titleRu: params.titleRu,
    });
    if (subdlResults.length > 0) {
      return { provider: 'subdl', results: subdlResults };
    }
  }

  const animetoshoResults = apiBase
    ? await queryServerSubtitleProvider(apiBase, 'animetosho', {
        episode: params.episode,
        titleEn: params.titleEn || params.query,
        titleRomaji: params.titleRomaji,
        titleRu: params.titleRu,
      })
    : await searchAnimetoshoDirectNative({
        episode: params.episode,
        titleEn: params.titleEn || params.query,
        titleRomaji: params.titleRomaji,
      });

  if (animetoshoResults.length > 0) {
    return { provider: 'animetosho', results: animetoshoResults };
  }

  if (apiBase) {
    const fansubsResults = await queryServerSubtitleProvider(apiBase, 'fansubs', {
      episode: params.episode,
      titleEn: params.titleEn || params.query,
      titleRomaji: params.titleRomaji,
      titleRu: params.titleRu,
    });
    if (fansubsResults.length > 0) {
      return { provider: 'fansubs', results: fansubsResults };
    }
  }

  return { provider: null, results: [] };
}

export interface YummySubPlayerOption {
  id: string;
  player: string;
  dubbing: string;
  embedUrl: string;
}

export async function resolveYummyAnimeSubPlayers(params: {
  malId?: string;
  episode: number;
  titleRu?: string;
  titleEn?: string;
  titleRomaji?: string;
  serverUrl?: string;
}): Promise<YummySubPlayerOption[]> {
  const rawServer = (params.serverUrl || '').trim().replace(/\/+$/, '');
  const apiBase = Platform.OS === 'web' ? rawServer || 'http://localhost:4000' : rawServer;
  const collected: YummySubPlayerOption[] = [];
  const seenUrls = new Set<string>();

  const pushUnique = (opt: YummySubPlayerOption) => {
    if (!opt?.embedUrl || seenUrls.has(opt.embedUrl)) return;
    seenUrls.add(opt.embedUrl);
    collected.push(opt);
  };

  if (apiBase) {
    const [aoRes, ymRes] = await Promise.allSettled([
      params.malId
        ? fetch(
            `${apiBase}/api/animeon/info?malId=${encodeURIComponent(params.malId)}&episode=${encodeURIComponent(String(params.episode))}`
          ).then((r) => (r.ok ? r.json() : null))
        : Promise.resolve(null),
      fetch(
        `${apiBase}/api/yummyanime/resolve?${new URLSearchParams({
          malId: params.malId || '',
          episode: String(params.episode),
          titleRu: params.titleRu || '',
          titleEn: params.titleEn || '',
          titleRomaji: params.titleRomaji || '',
        }).toString()}`
      ).then((r) => (r.ok ? r.json() : null)),
    ]);
    if (aoRes.status === 'fulfilled' && Array.isArray(aoRes.value?.subEmbeds)) {
      aoRes.value.subEmbeds.forEach(pushUnique);
    }
    if (ymRes.status === 'fulfilled' && Array.isArray(ymRes.value?.players)) {
      ymRes.value.players.forEach(pushUnique);
    }
    if (collected.length > 0) return collected;
  }

  if (Platform.OS === 'web') return collected;

  // Native direct AnimeOn backup subtitle embeds
  if (params.malId) {
    try {
      const aoRes = await fetch(
        `https://animeon.cc/api/anime/${encodeURIComponent(params.malId)}`,
        { headers: { Accept: 'application/json' } }
      );
      if (aoRes.ok) {
        const info = await aoRes.json();
        if (info?.translations && typeof info.translations === 'object') {
          for (const [trName, trData] of Object.entries<any>(info.translations)) {
            if (!/subtitle|субтитр|\bsub\b/i.test(trName)) continue;
            const epLink = trData?.episodes?.[String(params.episode)]?.link;
            if (typeof epLink === 'string' && epLink) {
              pushUnique({
                id: `animeon-sub-${trName.replace(/\s+/g, '-')}-${params.episode}`,
                player: 'AnimeOn / Kodik',
                dubbing: trName.replace(/_Subtitles$/i, ' (Sub)'),
                embedUrl: epLink.startsWith('//') ? `https:${epLink}` : epLink,
              });
            }
          }
        }
      }
    } catch {
      // Fall through to YummyAnime
    }
  }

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
      if (!matched?.anime_id) continue;

      const vRes = await fetch(
        `https://api.yani.tv/anime/${encodeURIComponent(String(matched.anime_id))}/videos`,
        { headers: { Accept: 'application/json' } }
      );
      if (!vRes.ok) continue;
      const vJson = await vRes.json();
      const videos = Array.isArray(vJson?.response) ? vJson.response : [];
      return videos
        .filter(
          (v: any) =>
            v &&
            String(v.number) === String(params.episode) &&
            typeof v.iframe_url === 'string' &&
            v.iframe_url &&
            /субтитр|\bsub\b/i.test(String(v.data?.dubbing || ''))
        )
        .map((v: any) => ({
          id: String(v.video_id || Math.random()),
          player: String(v.data?.player || 'Плеер'),
          dubbing: String(v.data?.dubbing || 'Субтитры'),
          embedUrl: v.iframe_url.startsWith('//') ? `https:${v.iframe_url}` : v.iframe_url,
        }));
    } catch {
      // Try next query
    }
  }
  return [];
}

/**
 * Download a subtitle file by fileId from OpenSubtitles REST API v1
 * and cache it in the device's local cache directory (Paths.cache/subtitles).
 */
export async function downloadOpenSubtitleFile(params: {
  apiKey?: string;
  fileId: number;
  fileName?: string;
  directDownloadUrl?: string;
}): Promise<DownloadedSubtitleFile> {
  const key = (params.apiKey || '').trim();
  const directUrl = (params.directDownloadUrl || '').trim();
  if (!directUrl && !key) {
    throw new Error('Не указан URL или API-ключ OpenSubtitles.');
  }

  const safeName = (params.fileName || `opensub_${params.fileId}.srt`).replace(
    /[^a-zA-Z0-9._-]/g,
    '_'
  );
  const cacheFilename = `${params.fileId}_${safeName}`;

  // Check local device cache first on native Android/iOS
  if (Platform.OS !== 'web') {
    try {
      const subDir = new Directory(Paths.cache, 'subtitles');
      if (!subDir.exists) {
        subDir.create({ idempotent: true });
      }
      const cachedFile = new ExpoFile(subDir, cacheFilename);
      if (cachedFile.exists && cachedFile.size > 0) {
        const cachedText = await cachedFile.text();
        if (cachedText.trim()) {
          return {
            fileName: safeName,
            rawContent: repairCyrillicMojibake(cachedText.replace(/^\uFEFF/, '')),
            cachedUri: cachedFile.uri,
          };
        }
      }
    } catch {
      // Fallback to fresh download if cache check fails
    }
  }

  let downloadLink = directUrl;
  let resolvedFileName = safeName;

  if (!downloadLink) {
    // Request temporary download link via official POST /api/v1/download
    const dlRes = await fetch(`${OPENSUBTITLES_API_BASE}/download`, {
      method: 'POST',
      headers: buildOpenSubtitlesHeaders(key),
      body: JSON.stringify({ file_id: params.fileId }),
    });

    if (!dlRes.ok) {
      throw new Error(`Не удалось получить ссылку скачивания OpenSubtitles (HTTP ${dlRes.status})`);
    }

    const dlJson = await dlRes.json();
    downloadLink = dlJson?.link;
    if (dlJson?.file_name) {
      resolvedFileName = dlJson.file_name;
    }
    if (!downloadLink || typeof downloadLink !== 'string') {
      throw new Error('OpenSubtitles не вернул ссылку на файл (возможно, исчерпан дневной лимит).');
    }
  }

  const fileRes = await fetch(downloadLink);
  if (!fileRes.ok) {
    throw new Error(`Ошибка загрузки файла субтитров (HTTP ${fileRes.status})`);
  }
  let rawContent = '';
  try {
    const buf = await fileRes.arrayBuffer();
    rawContent = decodeSubtitleBuffer(buf);
  } catch {
    rawContent = repairCyrillicMojibake((await fileRes.text()).replace(/^\uFEFF/, ''));
  }

  // Save into device cache directory on Android/iOS
  let cachedUri: string | undefined;
  if (Platform.OS !== 'web') {
    try {
      const subDir = new Directory(Paths.cache, 'subtitles');
      if (!subDir.exists) {
        subDir.create({ idempotent: true });
      }
      const cachedFile = new ExpoFile(subDir, cacheFilename);
      await cachedFile.write(rawContent);
      cachedUri = cachedFile.uri;
    } catch {
      // Non-fatal if cache write fails
    }
  }

  return {
    fileName: resolvedFileName,
    rawContent,
    cachedUri,
  };
}
