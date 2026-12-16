const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '0.0.0.0';
const API_TOKEN = (process.env.ANIFLOW_TOKEN || '').trim();

const ROOT_DIR = __dirname;
const MEDIA_DIR = path.join(ROOT_DIR, 'media');
const DEMO_DIR = path.join(ROOT_DIR, 'demo');
const STREAMS_FILE = path.join(ROOT_DIR, 'streams.json');

if (!fs.existsSync(MEDIA_DIR)) {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

const MIME_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.srt': 'text/plain; charset=utf-8',
  '.ass': 'text/plain; charset=utf-8',
  '.ssa': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

function getBaseUrl(req) {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim() : 'http';
  const host = req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function replaceBaseUrlDeep(value, baseUrl) {
  if (typeof value === 'string') {
    return value.replace(/\$\{BASE_URL\}/g, baseUrl);
  }
  if (Array.isArray(value)) {
    return value.map((item) => replaceBaseUrlDeep(item, baseUrl));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = replaceBaseUrlDeep(v, baseUrl);
    }
    return out;
  }
  return value;
}

function loadStreamsConfig(baseUrl) {
  if (!fs.existsSync(STREAMS_FILE)) {
    return { anime: {} };
  }
  try {
    const raw = fs.readFileSync(STREAMS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return replaceBaseUrlDeep(parsed, baseUrl);
  } catch (err) {
    console.error('[AniFlow Server] Failed to parse streams.json:', err.message);
    return { anime: {} };
  }
}

/**
 * Scan server/media/<malId>/ for drop-in episode files:
 * - ep1_jp.mp4, ep1_jp_720p.mp4, ep1.mp4, ep1_jp.m3u8
 * - ep1_en.mp4, ep1_en_720p.mp4, ep1_en.m3u8
 * - ep1_ru.ass, ep1_ru.srt
 */
function scanMediaFolder(baseUrl) {
  const animeMap = {};
  if (!fs.existsSync(MEDIA_DIR)) {
    return animeMap;
  }

  const dirs = fs.readdirSync(MEDIA_DIR, { withFileTypes: true });
  for (const dirEntry of dirs) {
    if (!dirEntry.isDirectory()) continue;
    const malId = dirEntry.name;
    const animeFolder = path.join(MEDIA_DIR, malId);
    const files = fs.readdirSync(animeFolder, { withFileTypes: true });

    const episodes = {};
    for (const fileEntry of files) {
      if (!fileEntry.isFile()) continue;
      const filename = fileEntry.name;
      const match = filename.match(
        /^ep(\d+)(?:_(jp|en|ru))?(?:_(1080p|720p|480p))?\.(mp4|m4v|mkv|webm|m3u8|ass|srt|ssa|vtt)$/i
      );
      if (!match) continue;

      const epNum = String(Number(match[1]));
      const langTag = (match[2] || 'jp').toLowerCase();
      const qualityTag = (match[3] || '1080p').toLowerCase();
      const ext = match[4].toLowerCase();
      const fileUrl = `${baseUrl}/media/${encodeURIComponent(malId)}/${encodeURIComponent(filename)}`;

      if (!episodes[epNum]) {
        episodes[epNum] = {
          title: `Серия ${epNum}`,
          tracks: {},
          subtitles: [],
        };
      }

      if (ext === 'ass' || ext === 'srt' || ext === 'ssa' || ext === 'vtt') {
        const format = ext === 'ass' || ext === 'ssa' ? 'ass' : ext === 'vtt' ? 'vtt' : 'srt';
        episodes[epNum].subtitles.push({
          id: `fs-${epNum}-${filename}`,
          lang: langTag === 'en' ? 'en' : 'ru',
          label: `${langTag === 'en' ? 'English' : 'Русские'} (.${ext})`,
          format,
          url: fileUrl,
        });
      } else {
        const trackKey = langTag === 'en' ? 'EN' : 'JP';
        if (!episodes[epNum].tracks[trackKey]) {
          episodes[epNum].tracks[trackKey] = [];
        }
        episodes[epNum].tracks[trackKey].push({
          quality: qualityTag,
          url: fileUrl,
          type: ext === 'm3u8' ? 'hls' : 'mp4',
        });
      }
    }

    if (Object.keys(episodes).length > 0) {
      animeMap[malId] = {
        title: `Локальный медиа-каталог #${malId}`,
        episodes,
      };
    }
  }

  return animeMap;
}

function buildMergedCatalog(baseUrl) {
  const fromConfig = loadStreamsConfig(baseUrl).anime || {};
  const fromFs = scanMediaFolder(baseUrl);
  const merged = {};

  const allIds = new Set([...Object.keys(fromConfig), ...Object.keys(fromFs)]);
  for (const malId of allIds) {
    const cfgAnime = fromConfig[malId] || { episodes: {} };
    const fsAnime = fromFs[malId] || { episodes: {} };
    const episodes = {};

    const allEps = new Set([
      ...Object.keys(cfgAnime.episodes || {}),
      ...Object.keys(fsAnime.episodes || {}),
    ]);

    for (const epNum of allEps) {
      const cfgEp = (cfgAnime.episodes && cfgAnime.episodes[epNum]) || null;
      const fsEp = (fsAnime.episodes && fsAnime.episodes[epNum]) || null;

      // Filesystem media takes priority when present; fallback to streams.json
      const tracks = {};
      const cfgTracks = (cfgEp && cfgEp.tracks) || {};
      const fsTracks = (fsEp && fsEp.tracks) || {};
      for (const dub of new Set([...Object.keys(cfgTracks), ...Object.keys(fsTracks)])) {
        tracks[dub] = (fsTracks[dub] && fsTracks[dub].length > 0) ? fsTracks[dub] : cfgTracks[dub];
      }

      const subtitles = (fsEp && fsEp.subtitles && fsEp.subtitles.length > 0)
        ? fsEp.subtitles
        : ((cfgEp && cfgEp.subtitles) || []);

      episodes[epNum] = {
        title: (fsEp && fsEp.title) || (cfgEp && cfgEp.title) || `Серия ${epNum}`,
        tracks,
        subtitles,
      };
    }

    merged[malId] = {
      title: fsAnime.title || cfgAnime.title || `Anime #${malId}`,
      episodes,
    };
  }

  return merged;
}

function serveStaticFile(req, res, rootFolder, relativePath) {
  const safeRelative = decodeURIComponent(relativePath).replace(/^\/+/, '');
  const resolvedRoot = path.resolve(rootFolder);
  const fullPath = path.resolve(resolvedRoot, safeRelative);

  if (!fullPath.startsWith(resolvedRoot + path.sep) && fullPath !== resolvedRoot) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const stat = fs.statSync(fullPath);
  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const total = stat.size;
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;

    if (Number.isNaN(start) || start >= total || end >= total || start > end) {
      res.writeHead(416, {
        'Content-Range': `bytes */${total}`,
      });
      res.end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(fullPath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Length': total,
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  fs.createReadStream(fullPath).pipe(res);
}

function isAuthorized(req, parsedUrl) {
  if (!API_TOKEN) return true;
  const authHeader = req.headers.authorization || '';
  if (authHeader === `Bearer ${API_TOKEN}`) return true;
  const queryToken = parsedUrl.searchParams.get('token');
  return queryToken === API_TOKEN;
}

const server = http.createServer((req, res) => {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const baseUrl = getBaseUrl(req);
  const parsedUrl = new URL(req.url || '/', baseUrl);
  const pathname = parsedUrl.pathname;

  if (!isAuthorized(req, parsedUrl)) {
    sendJson(res, 401, { error: 'Unauthorized: invalid or missing API token' });
    return;
  }

  if (pathname === '/api/health') {
    const catalog = buildMergedCatalog(baseUrl);
    const animeIds = Object.keys(catalog).filter((id) => id !== 'demo');
    sendJson(res, 200, {
      status: 'ok',
      service: 'AniFlow Personal Media Server',
      version: '1.0.0',
      animeIds,
      totalAnime: animeIds.length,
    });
    return;
  }

  if (pathname === '/api/manifest') {
    const catalog = buildMergedCatalog(baseUrl);
    sendJson(res, 200, {
      version: '1.0.0',
      anime: catalog,
    });
    return;
  }

  const episodesMatch = pathname.match(/^\/api\/anime\/([^/]+)\/episodes$/);
  if (episodesMatch) {
    const malId = decodeURIComponent(episodesMatch[1]);
    const catalog = buildMergedCatalog(baseUrl);
    const entry = catalog[malId];

    if (!entry) {
      sendJson(res, 404, { error: `Anime ${malId} not found on this server`, malId, episodes: [] });
      return;
    }

    const episodes = Object.keys(entry.episodes)
      .sort((a, b) => Number(a) - Number(b))
      .map((epKey) => {
        const epData = entry.episodes[epKey];
        const tracks = epData.tracks || {};
        const qualities = new Set();
        for (const variants of Object.values(tracks)) {
          for (const v of variants || []) {
            if (v.quality) qualities.add(v.quality);
          }
        }
        return {
          number: Number(epKey),
          title: epData.title || `Серия ${epKey}`,
          audioTracks: Object.keys(tracks),
          qualities: Array.from(qualities),
          hasRuSub: Array.isArray(epData.subtitles) && epData.subtitles.length > 0,
        };
      });

    sendJson(res, 200, { malId, title: entry.title, episodes });
    return;
  }

  const singleEpMatch = pathname.match(/^\/api\/anime\/([^/]+)\/episode\/(\d+)$/);
  if (singleEpMatch) {
    const malId = decodeURIComponent(singleEpMatch[1]);
    const epNum = String(Number(singleEpMatch[2]));
    const catalog = buildMergedCatalog(baseUrl);
    const entry = catalog[malId];

    if (!entry || !entry.episodes[epNum]) {
      sendJson(res, 404, { error: `Episode ${epNum} for anime ${malId} not found` });
      return;
    }

    const epData = entry.episodes[epNum];
    sendJson(res, 200, {
      malId,
      episode: Number(epNum),
      title: epData.title || `Серия ${epNum}`,
      tracks: epData.tracks || {},
      subtitles: epData.subtitles || [],
    });
    return;
  }

  if (pathname.startsWith('/media/')) {
    serveStaticFile(req, res, MEDIA_DIR, pathname.slice('/media/'.length));
    return;
  }

  if (pathname.startsWith('/demo/')) {
    serveStaticFile(req, res, DEMO_DIR, pathname.slice('/demo/'.length));
    return;
  }

  sendJson(res, 200, {
    service: 'AniFlow Personal Media Server',
    endpoints: [
      'GET /api/health',
      'GET /api/manifest',
      'GET /api/anime/:malId/episodes',
      'GET /api/anime/:malId/episode/:ep',
      'GET /media/<malId>/<file>',
      'GET /demo/demo_ru.ass',
      'GET /demo/demo_ru.srt',
    ],
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[AniFlow Server] Running at http://${HOST}:${PORT}`);
  console.log(`[AniFlow Server] Drop anime files in: ${MEDIA_DIR}\\<malId>\\ep1_jp.mp4, ep1_en.mp4, ep1_ru.ass`);
});
