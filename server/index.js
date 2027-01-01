const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { Readable } = require('stream');

const ANIKOTO_DOMAINS = ['https://anikoto.cz', 'https://anikoto.tv'];
let activeAnikotoDomain = ANIKOTO_DOMAINS[0];
const ANIKOTO_DOMAIN = ANIKOTO_DOMAINS[0];
const ANILIBRIA_BASES = [
  'https://aniliberty.top/api/v1',
  'https://anilibria.top/api/v1',
  'https://api.anilibria.app/api/v1',
];
let activeAnilibriaBase = ANILIBRIA_BASES[0];
const aniListTitleCacheNode = new Map();
const MEGA_ENC_KEY = 'i?LMTAx0Q6,:}50U';
const MEGA_ENC_IV = "W0;27ToaUpl_P%'c";
const MEGA_CDN_SECRET = 'MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s';
const anikotoBaseCache = new Map();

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
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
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

function decryptMegaPlayEncNode(encB64Url) {
  const key = Buffer.alloc(32);
  Buffer.from(MEGA_ENC_KEY, 'utf8').copy(key);
  const iv = Buffer.alloc(16);
  Buffer.from(MEGA_ENC_IV, 'utf8').copy(iv);
  const b64 = String(encB64Url).replace(/-/g, '+').replace(/_/g, '/');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  const plain = Buffer.concat([decipher.update(Buffer.from(b64, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

function b64UrlNode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function buildMegaPlaySignedUrlNode(rawUrl, audioType, ttlSec = 7200) {
  let url = rawUrl;
  if (/\/master\.m3u8(?:\?|$)/i.test(url) && !/[?&]t=/.test(url)) {
    url += (url.includes('?') ? '&' : '?') + `t=${encodeURIComponent(audioType)}`;
  }
  if (/[?&]token=/.test(url)) return url;
  const m = url.match(/\/([a-f0-9]{32})\/([a-f0-9]{32})\//i);
  if (!m) return url;
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `${exp}|${m[1].toLowerCase()}/${m[2].toLowerCase()}`;
  const sig = crypto.createHmac('sha256', MEGA_CDN_SECRET).update(payload).digest();
  const token = `${b64UrlNode(Buffer.from(payload, 'utf8'))}.${b64UrlNode(sig)}`;
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

function normalizeTitleNode(str) {
  if (!str) return '';
  return String(str).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function getOrderedAnikotoDomainsNode() {
  return [
    activeAnikotoDomain,
    ...ANIKOTO_DOMAINS.filter((d) => d !== activeAnikotoDomain),
  ];
}

function getOrderedAnilibriaBasesNode() {
  return [
    activeAnilibriaBase,
    ...ANILIBRIA_BASES.filter((b) => b !== activeAnilibriaBase),
  ];
}

function looksLikeSlugOnlyNode(str) {
  const s = String(str || '').trim();
  return Boolean(s && s.includes('-') && /^[a-z0-9-]+$/i.test(s));
}

function buildAnikotoSearchQueriesNode(rawList) {
  const out = [];
  const push = (val) => {
    const clean = String(val || '').trim();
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

async function fetchAniListTitlesByMalIdNode(malId) {
  const key = String(malId || '').trim();
  const num = Number(key);
  if (!Number.isInteger(num) || num <= 0) return null;
  if (aniListTitleCacheNode.has(key)) {
    return aniListTitleCacheNode.get(key);
  }
  try {
    const query = 'query($idMal: Int) { Media(idMal: $idMal, type: ANIME) { title { english romaji } } }';
    const r = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { idMal: num } }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) {
      aniListTitleCacheNode.set(key, null);
      return null;
    }
    const j = await r.json();
    const t = j?.data?.Media?.title;
    const out = t
      ? {
          english: typeof t.english === 'string' ? t.english.trim() : '',
          romaji: typeof t.romaji === 'string' ? t.romaji.trim() : '',
        }
      : null;
    aniListTitleCacheNode.set(key, out);
    return out;
  } catch {
    return null;
  }
}

function parseAnikotoSearchHtmlNode(html, domain = activeAnikotoDomain) {
  const candidates = [];
  const regex = /<a\b([^>]*\bclass="[^"]*\bname\b[^"]*\bd-title\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = regex.exec(html)) !== null) {
    const attrs = match[1];
    const titleEn = match[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
    const hrefMatch = attrs.match(/\bhref="([^"]+)"/i);
    if (!hrefMatch) continue;
    let rawHref = hrefMatch[1].trim();
    if (rawHref.startsWith('/')) rawHref = `${domain}${rawHref}`;
    const baseMatch = rawHref.match(/(https?:\/\/[^/]+\/watch\/[a-z0-9._-]+)/i);
    if (!baseMatch) continue;
    const jpMatch = attrs.match(/\bdata-jp="([^"]*)"/i);
    const titleJp = jpMatch ? jpMatch[1].replace(/&amp;/g, '&').trim() : '';
    const tail = html.slice(match.index, Math.min(html.length, match.index + 500));
    const ym = tail.match(/\b(19\d{2}|20\d{2})\b/);
    candidates.push({ baseUrl: baseMatch[1], titleEn, titleJp, year: ym ? ym[1] : undefined });
  }
  return candidates;
}

function pickBestCandidateNode(candidates, targets, year) {
  let bestUrl = null;
  let bestScore = 0;
  for (const cand of candidates) {
    let score = 0;
    const cEn = normalizeTitleNode(cand.titleEn);
    const cJp = normalizeTitleNode(cand.titleJp);
    for (const t of targets) {
      if (cEn === t || cJp === t) score += 100;
      else if ((cEn && (cEn.includes(t) || t.includes(cEn))) || (cJp && (cJp.includes(t) || t.includes(cJp)))) score += 50;
      else {
        const tWords = t.split(' ').filter((w) => w.length > 2);
        const cWords = (cEn || cJp).split(' ');
        const overlap = tWords.filter((w) => cWords.includes(w)).length;
        if (overlap > 0 && tWords.length > 0) score += Math.round((overlap / tWords.length) * 40);
      }
    }
    if (score > 0 && year && cand.year === String(year)) score += 25;
    if (score > bestScore) {
      bestScore = score;
      bestUrl = cand.baseUrl;
    }
  }
  return bestUrl;
}

function extractLinkIdsNode(html, type) {
  const sec = html.match(new RegExp(`<div[^>]*class="[^"]*\\btype\\b[^"]*"[^>]*data-type="${type}"[^>]*>([\\s\\S]*?)<\\/div>`, 'i'));
  if (!sec) return [];
  const ids = [];
  const re = /data-link-id="([^"]+)"/gi;
  let m;
  while ((m = re.exec(sec[1])) !== null) {
    if (m[1]) ids.push(m[1]);
  }
  return ids;
}

function buildProxyUrlNode(serverBaseUrl, targetUrl, referer) {
  return `${serverBaseUrl}/api/proxy?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}`;
}

async function resolveAnikotoTrackNode(linkIds, type, epUrl, serverBaseUrl, originDomain = activeAnikotoDomain) {
  for (const linkId of linkIds) {
    try {
      const srvRes = await fetch(`${originDomain}/ajax/server?get=${encodeURIComponent(linkId)}`, {
        headers: { Referer: epUrl, 'X-Requested-With': 'XMLHttpRequest' },
        signal: AbortSignal.timeout(7000),
      });
      if (!srvRes.ok) continue;
      const srvJson = await srvRes.json();
      const embedUrl = srvJson && srvJson.result && srvJson.result.url;
      if (!embedUrl || typeof embedUrl !== 'string') continue;

      const embedOrigin = new URL(embedUrl).origin;
      const embedHtmlRes = await fetch(embedUrl, {
        headers: { Referer: `${originDomain}/` },
        signal: AbortSignal.timeout(7000),
      });
      if (!embedHtmlRes.ok) continue;
      const embedHtml = await embedHtmlRes.text();
      const idMatch = embedHtml.match(/id="megaplay-player"[\s\S]{0,400}?data-id="(\d+)"/i) || embedHtml.match(/data-id="(\d+)"/i);
      if (!idMatch) continue;

      const gsRes = await fetch(`${embedOrigin}/stream/getSources?id=${encodeURIComponent(idMatch[1])}`, {
        headers: { Referer: embedUrl, 'X-Requested-With': 'XMLHttpRequest' },
        signal: AbortSignal.timeout(7000),
      });
      if (!gsRes.ok) continue;
      const gs = await gsRes.json();

      let rawFileUrl = null;
      if (typeof gs.enc === 'string' && gs.enc.trim()) {
        rawFileUrl = decryptMegaPlayEncNode(gs.enc.trim()).file;
      } else if (Array.isArray(gs.sources) && gs.sources[0] && gs.sources[0].file) {
        rawFileUrl = gs.sources[0].file;
      }
      if (!rawFileUrl) continue;

      const signedUrl = buildMegaPlaySignedUrlNode(rawFileUrl, type, 7200);
      const ref = `${embedOrigin}/`;
      const ruSubs = [];
      let thumbnailsVttUrl;
      let referenceVttUrl;
      let fallbackRefVttUrl;
      for (let i = 0; i < (Array.isArray(gs.tracks) ? gs.tracks.length : 0); i++) {
        const t = gs.tracks[i];
        if (!t || typeof t.file !== 'string') continue;
        if (t.kind === 'thumbnails') {
          if (!thumbnailsVttUrl) thumbnailsVttUrl = buildProxyUrlNode(serverBaseUrl, t.file, ref);
          continue;
        }
        const desc = `${t.label || ''} ${t.file}`;
        if (!fallbackRefVttUrl) fallbackRefVttUrl = t.file;
        if (/eng|english/i.test(desc) || t.default) {
          if (!referenceVttUrl) referenceVttUrl = t.file;
        }
        if (!/(\b|[_-])ru(\b|[_-])|rus|russian/i.test(desc)) continue;
        ruSubs.push({
          id: `anikoto-ru-${type}-${i}`,
          lang: 'ru',
          label: 'Русские (Anikoto)',
          format: 'vtt',
          url: buildProxyUrlNode(serverBaseUrl, t.file, ref),
          isStreamNative: true,
        });
      }

      const chosenRef = referenceVttUrl || fallbackRefVttUrl;
      return {
        variant: {
          quality: '1080p',
          url: buildProxyUrlNode(serverBaseUrl, signedUrl, ref),
          type: 'hls',
        },
        ruSubs,
        thumbnailsVttUrl,
        referenceVttUrl: chosenRef ? buildProxyUrlNode(serverBaseUrl, chosenRef, ref) : undefined,
      };
    } catch {
      // Try next mirror
    }
  }
  return null;
}

async function handleProxyRequest(req, res, parsedUrl, serverBaseUrl) {
  const targetUrl = parsedUrl.searchParams.get('url') || '';
  const referer = parsedUrl.searchParams.get('referer') || `${ANIKOTO_DOMAIN}/`;
  if (!/^https?:\/\//i.test(targetUrl)) {
    sendJson(res, 400, { error: 'Invalid proxy url' });
    return;
  }

  let refOrigin = ANIKOTO_DOMAIN;
  try {
    refOrigin = new URL(referer).origin;
  } catch {}
  let targetHost = '';
  try {
    targetHost = new URL(targetUrl).hostname;
  } catch {}
  const isAnimeOnCloud = /(?:^|\.)animeon\.cloud$/i.test(targetHost);
  const noRef =
    !isAnimeOnCloud &&
    (referer === 'none' || /(?:^|\.)(?:vkuser\.net|okcdn\.ru)$/i.test(targetHost));

  const upHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
  };
  if (isAnimeOnCloud) {
    upHeaders.Referer = 'https://animeon.cc/';
    upHeaders.Origin = 'https://animeon.cc';
  } else if (!noRef) {
    upHeaders.Referer = referer;
    upHeaders.Origin = refOrigin;
  }
  if (req.headers.range) {
    upHeaders.Range = req.headers.range;
  }

  const ac = new AbortController();
  const onClientClose = () => {
    if (!res.writableEnded) {
      ac.abort();
    }
  };
  res.on('close', onClientClose);

  let upRes;
  try {
    upRes = await fetch(targetUrl, { headers: upHeaders, signal: ac.signal });
  } catch (err) {
    res.off('close', onClientClose);
    if (err && err.name === 'AbortError') return;
    throw err;
  }

  const contentType = upRes.headers.get('content-type') || '';
  const isM3u8 = /\.m3u8(\?|$)/i.test(targetUrl) || /mpegurl/i.test(contentType);
  const qualityParam = (parsedUrl.searchParams.get('quality') || '').trim().toLowerCase();

  if (isM3u8 && upRes.ok) {
    const text = await upRes.text();
    res.off('close', onClientClose);
    let sourceLines = text.split(/\r?\n/);

    const qualityNum = parseInt(qualityParam.replace(/[^0-9]/g, ''), 10) || 0;
    if (qualityNum > 0 && /#EXT-X-STREAM-INF/i.test(text)) {
      const headerLines = [];
      const variants = [];
      for (let i = 0; i < sourceLines.length; i++) {
        const line = sourceLines[i].trim();
        if (/^#EXT-X-STREAM-INF:/i.test(line)) {
          let uriLine = '';
          let j = i + 1;
          while (j < sourceLines.length) {
            const nextTrim = sourceLines[j].trim();
            if (nextTrim && !nextTrim.startsWith('#')) {
              uriLine = nextTrim;
              break;
            }
            j++;
          }
          if (uriLine) {
            const resMatch = line.match(/RESOLUTION=\s*\d+x(\d+)/i);
            const bwMatch = line.match(/BANDWIDTH=\s*(\d+)/i);
            variants.push({
              infLine: sourceLines[i],
              uriLine,
              height: resMatch ? Number(resMatch[1]) : 0,
              bandwidth: bwMatch ? Number(bwMatch[1]) : 0,
            });
            i = j;
            continue;
          }
        }
        if (variants.length === 0) {
          headerLines.push(sourceLines[i]);
        }
      }
      if (variants.length > 1) {
        const exact = variants.filter((v) => v.height === qualityNum);
        const leq = variants
          .filter((v) => v.height > 0 && v.height <= qualityNum)
          .sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
        const chosen =
          exact[0] ||
          leq[0] ||
          [...variants].sort((a, b) => a.height - b.height || b.bandwidth - a.bandwidth)[0];
        if (chosen) {
          sourceLines = [...headerLines, chosen.infLine, chosen.uriLine];
        }
      }
    }

    const proxyRef = noRef ? 'none' : referer;
    const rewritten = sourceLines
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/gi, (_m, uriVal) => {
            const abs = new URL(uriVal, targetUrl).href;
            return `URI="${buildProxyUrlNode(serverBaseUrl, abs, proxyRef)}"`;
          });
        }
        const abs = new URL(trimmed, targetUrl).href;
        return buildProxyUrlNode(serverBaseUrl, abs, proxyRef);
      })
      .join('\n');

    if (!res.writableEnded) {
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Content-Length': Buffer.byteLength(rewritten, 'utf8'),
        'Cache-Control': 'no-cache',
      });
      res.end(rewritten);
    }
    return;
  }

  const isVtt = /\.vtt(\?|$)/i.test(targetUrl);
  if (isVtt && upRes.ok) {
    const vttText = await upRes.text();
    res.off('close', onClientClose);
    const rewrittenVtt = vttText.includes('#xywh=')
      ? vttText
          .split(/\r?\n/)
          .map((line) => {
            const m = line.match(/^([^#\r\n]+)(#xywh=\d+,\d+,\d+,\d+.*)$/i);
            if (!m) return line;
            const absImg = new URL(m[1].trim(), targetUrl).href;
            return `${buildProxyUrlNode(serverBaseUrl, absImg, referer)}${m[2]}`;
          })
          .join('\n')
      : vttText;

    if (!res.writableEnded) {
      res.writeHead(200, {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Content-Length': Buffer.byteLength(rewrittenVtt, 'utf8'),
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(rewrittenVtt);
    }
    return;
  }

  const outHeaders = {};
  if (isVtt) {
    outHeaders['Content-Type'] = 'text/vtt; charset=utf-8';
  } else if (contentType) {
    outHeaders['Content-Type'] = contentType;
  }
  if (/\.(webp|jpg|jpeg|png)(\?|$)/i.test(targetUrl) && !/seg-/i.test(targetUrl)) {
    outHeaders['Cache-Control'] = 'public, max-age=3600';
  }
  const contentLength = upRes.headers.get('content-length');
  if (contentLength) outHeaders['Content-Length'] = contentLength;
  const contentRange = upRes.headers.get('content-range');
  if (contentRange) outHeaders['Content-Range'] = contentRange;
  const acceptRanges = upRes.headers.get('accept-ranges');
  if (acceptRanges) outHeaders['Accept-Ranges'] = acceptRanges;

  res.writeHead(upRes.status, outHeaders);
  if (upRes.body) {
    const upStream = Readable.fromWeb(upRes.body);
    upStream.on('error', () => {
      res.off('close', onClientClose);
      if (!res.writableEnded) {
        try { res.end(); } catch {}
      }
    });
    res.on('error', () => {
      res.off('close', onClientClose);
      try { upStream.destroy(); } catch {}
    });
    upStream.on('end', () => {
      res.off('close', onClientClose);
    });
    upStream.pipe(res);
  } else {
    res.off('close', onClientClose);
    res.end();
  }
}

async function handleAnikotoResolve(res, parsedUrl, serverBaseUrl) {
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  const episode = Math.max(1, Number(parsedUrl.searchParams.get('episode') || 1));
  let titleEn = (parsedUrl.searchParams.get('titleEn') || '').trim();
  let titleRomaji = (parsedUrl.searchParams.get('titleRomaji') || '').trim();
  const titleRu = (parsedUrl.searchParams.get('titleRu') || '').trim();
  const year = (parsedUrl.searchParams.get('year') || '').trim();
  let baseUrl = (parsedUrl.searchParams.get('baseUrl') || '').trim();

  if (!baseUrl && malId && anikotoBaseCache.has(malId)) {
    baseUrl = anikotoBaseCache.get(malId);
  }

  let aniTitles = null;
  if (!baseUrl && malId && (!titleEn || !titleRomaji || (looksLikeSlugOnlyNode(titleRomaji) && !titleEn))) {
    aniTitles = await fetchAniListTitlesByMalIdNode(malId);
    if (aniTitles) {
      if (!titleEn && aniTitles.english) titleEn = aniTitles.english;
      if ((!titleRomaji || looksLikeSlugOnlyNode(titleRomaji)) && aniTitles.romaji) {
        titleRomaji = aniTitles.romaji;
      }
    }
  }

  if (!baseUrl) {
    const targets = [
      normalizeTitleNode(titleEn),
      normalizeTitleNode(titleRomaji),
      normalizeTitleNode(aniTitles && aniTitles.english),
      normalizeTitleNode(aniTitles && aniTitles.romaji),
    ].filter((t, i, a) => Boolean(t) && a.indexOf(t) === i);
    const primaryQueries = buildAnikotoSearchQueriesNode([
      titleEn,
      titleRomaji,
      aniTitles && aniTitles.english,
      aniTitles && aniTitles.romaji,
    ]);
    const ruQueries = buildAnikotoSearchQueriesNode([titleRu]).filter(
      (q) => !primaryQueries.includes(q)
    );
    const queries = [...primaryQueries, ...ruQueries];

    const domains = getOrderedAnikotoDomainsNode();
    for (const domain of domains) {
      let domainHadReachableResponse = false;
      for (const q of queries) {
        try {
          const sRes = await fetch(`${domain}/filter?keyword=${encodeURIComponent(q)}`, {
            headers: { Referer: `${domain}/` },
            signal: AbortSignal.timeout(7000),
          });
          if (!sRes.ok) continue;
          domainHadReachableResponse = true;
          const html = await sRes.text();
          const candidates = parseAnikotoSearchHtmlNode(html, domain);
          const picked = pickBestCandidateNode(candidates, targets, year);
          if (picked) {
            baseUrl = picked;
            activeAnikotoDomain = domain;
            if (malId) anikotoBaseCache.set(malId, baseUrl);
            break;
          }
        } catch {
          // Try next query or mirror
        }
      }
      if (baseUrl) break;
      if (!domainHadReachableResponse) continue;
    }
  }

  if (!baseUrl) {
    sendJson(res, 404, { error: 'Anime not found on Anikoto' });
    return;
  }

  const cleanBase = baseUrl.replace(/\/ep-\d+\/?$/i, '').replace(/\/+$/, '');
  const basePath = cleanBase.replace(/^https?:\/\/[^/]+/i, '');
  let baseOrigin = activeAnikotoDomain;
  try {
    baseOrigin = new URL(cleanBase).origin;
  } catch {}
  const tryOrigins = [
    baseOrigin,
    ...getOrderedAnikotoDomainsNode().filter((d) => d !== baseOrigin),
  ];

  let epOrigin = baseOrigin;
  let epUrl = '';
  let epHtml = '';
  let lastEpStatus = 0;

  for (const origin of tryOrigins) {
    const candidateBase = `${origin}${basePath}`;
    const candidateUrls =
      episode === 1
        ? [`${candidateBase}/ep-1`, candidateBase]
        : [`${candidateBase}/ep-${episode}`];
    let hit = false;
    for (const u of candidateUrls) {
      try {
        const epRes = await fetch(u, {
          headers: { Referer: `${origin}/` },
          signal: AbortSignal.timeout(7000),
        });
        lastEpStatus = epRes.status;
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

  if (!epHtml) {
    sendJson(res, 502, { error: `Failed to fetch episode page (${lastEpStatus || 'network'})` });
    return;
  }
  const dataIdMatch = epHtml.match(/id="watch-main"[\s\S]{0,300}?data-id="(\d+)"/i) || epHtml.match(/watch-wrap[^>]*data-id="(\d+)"/i);
  if (!dataIdMatch) {
    sendJson(res, 404, { error: 'Anikoto watch-main data-id not found' });
    return;
  }

  const listRes = await fetch(`${epOrigin}/ajax/episode/list/${encodeURIComponent(dataIdMatch[1])}?vrf=`, {
    headers: { Referer: epUrl, 'X-Requested-With': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(7000),
  });
  const listJson = await listRes.json();
  const listHtml = String((listJson && listJson.result) || '');
  let epAnchorMatch =
    listHtml.match(new RegExp(`<a\\b[^>]*data-num="${episode}"[^>]*>`, 'i')) ||
    listHtml.match(new RegExp(`<a\\b[^>]*data-slug="${episode}"[^>]*>`, 'i'));
  if (!epAnchorMatch && episode === 1) {
    epAnchorMatch =
      listHtml.match(/<a\b[^>]*data-num="(?:full|movie|0)"[^>]*>/i) ||
      listHtml.match(/<a\b[^>]*data-ids="[^"]+"[^>]*>/i);
  }
  const idsMatch = epAnchorMatch && epAnchorMatch[0].match(/data-ids="([^"]+)"/i);
  if (!idsMatch) {
    sendJson(res, 404, { error: `Episode ${episode} not found on Anikoto` });
    return;
  }

  const srvListRes = await fetch(`${epOrigin}/ajax/server/list?servers=${encodeURIComponent(idsMatch[1])}`, {
    headers: { Referer: epUrl, 'X-Requested-With': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(7000),
  });
  const srvListJson = await srvListRes.json();
  const srvListHtml = String((srvListJson && srvListJson.result) || '');

  const [subRes, dubRes] = await Promise.all([
    resolveAnikotoTrackNode(extractLinkIdsNode(srvListHtml, 'sub'), 'sub', epUrl, serverBaseUrl, epOrigin),
    resolveAnikotoTrackNode(extractLinkIdsNode(srvListHtml, 'dub'), 'dub', epUrl, serverBaseUrl, epOrigin),
  ]);

  const tracks = {};
  if (subRes) tracks.JP = [subRes.variant];
  if (dubRes) tracks.EN = [dubRes.variant];
  if (Object.keys(tracks).length === 0) {
    sendJson(res, 502, { error: 'Could not extract MegaPlay stream URLs' });
    return;
  }

  const subtitles = [...(subRes ? subRes.ruSubs : []), ...(dubRes ? dubRes.ruSubs : [])].filter(
    (s, idx, arr) => arr.findIndex((x) => x.url === s.url) === idx
  );

  const referenceVttUrlByAudio = {};
  if (subRes && subRes.referenceVttUrl) referenceVttUrlByAudio.JP = subRes.referenceVttUrl;
  if (dubRes && dubRes.referenceVttUrl) referenceVttUrlByAudio.EN = dubRes.referenceVttUrl;

  sendJson(res, 200, {
    malId: malId || 'anikoto',
    episode,
    title: `${titleRu || titleEn || 'Anime'} — Серия ${episode}`,
    tracks,
    subtitles,
    thumbnailsVttUrl:
      (subRes && subRes.thumbnailsVttUrl) || (dubRes && dubRes.thumbnailsVttUrl) || undefined,
    referenceVttUrl:
      (subRes && subRes.referenceVttUrl) || (dubRes && dubRes.referenceVttUrl) || undefined,
    referenceVttUrlByAudio,
    sourceLabel: 'Anikoto Direct',
  });
}

function decodeSubtitleBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return '';
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.slice(3).toString('utf8');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    try {
      return new TextDecoder('windows-1251').decode(buf).replace(/^\uFEFF/, '');
    } catch {
      return buf.toString('utf8').replace(/^\uFEFF/, '');
    }
  }
}

function encodeWin1251Form(str) {
  const bytes = [];
  for (const ch of String(str || '')) {
    const code = ch.charCodeAt(0);
    if (code >= 0x0410 && code <= 0x042f) {
      bytes.push(code - 0x0410 + 0xc0);
    } else if (code >= 0x0430 && code <= 0x044f) {
      bytes.push(code - 0x0430 + 0xe0);
    } else if (code === 0x0401) {
      bytes.push(0xa8);
    } else if (code === 0x0451) {
      bytes.push(0xb8);
    } else if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2d ||
      code === 0x5f ||
      code === 0x2e
    ) {
      bytes.push(code);
    } else if (code === 0x20) {
      bytes.push(0x2b);
      continue;
    } else {
      const utf = Buffer.from(ch, 'utf8');
      for (const b of utf) bytes.push(b);
    }
  }
  return bytes
    .map((b) => {
      if (b === 0x2b) return '+';
      if (
        (b >= 0x30 && b <= 0x39) ||
        (b >= 0x41 && b <= 0x5a) ||
        (b >= 0x61 && b <= 0x7a) ||
        b === 0x2d ||
        b === 0x5f ||
        b === 0x2e
      ) {
        return String.fromCharCode(b);
      }
      return '%' + b.toString(16).toUpperCase().padStart(2, '0');
    })
    .join('');
}

function extractSubtitleFromZipBuffer(buf, episode) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return null;
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65558);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return null;

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset >= buf.length) return null;

  const entries = [];
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries && ptr + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const rawName = buf.slice(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!/\.(ass|ssa|srt|vtt)$/i.test(rawName)) continue;
    if (method !== 0 && method !== 8) continue;
    entries.push({ name: rawName, method, compSize, localHeaderOffset });
  }

  if (entries.length === 0) return null;

  const epNum = Math.max(1, Number(episode || 1));
  const epRegex = new RegExp(`(?:^|[^0-9])0?${epNum}(?:[^0-9]|$)`);
  const scoreZipEntry = (name) => {
    let s = 0;
    if (epRegex.test(name)) s += 100;
    if (/\.(ass|ssa)$/i.test(name)) s += 20;
    if (/\bsigns?\b|\bsongs?\b|надписи/i.test(name)) s -= 80;
    if (/\bru|rus/i.test(name)) s += 15;
    return s;
  };
  entries.sort((a, b) => scoreZipEntry(b.name) - scoreZipEntry(a.name));

  for (const chosen of entries) {
    try {
      const lh = chosen.localHeaderOffset;
      if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) continue;
      const lNameLen = buf.readUInt16LE(lh + 26);
      const lExtraLen = buf.readUInt16LE(lh + 28);
      const dataStart = lh + 30 + lNameLen + lExtraLen;
      const dataEnd = Math.min(buf.length, dataStart + chosen.compSize);
      const compressed = buf.slice(dataStart, dataEnd);
      const rawBuf = chosen.method === 0 ? compressed : zlib.inflateRawSync(compressed);
      return { fileName: path.basename(chosen.name), content: decodeSubtitleBuffer(rawBuf) };
    } catch {
      // Try next entry
    }
  }
  return null;
}

function buildSubtitleDownloadProxyUrl(serverBaseUrl, targetUrl, episode, referer) {
  let out = `${serverBaseUrl}/api/subtitles/download?url=${encodeURIComponent(targetUrl)}&episode=${encodeURIComponent(String(episode || 1))}`;
  if (referer) out += `&referer=${encodeURIComponent(referer)}`;
  return out;
}

function detectFormatHintNode(nameOrUrl) {
  const clean = String(nameOrUrl || '').split(/[?#]/)[0].toLowerCase();
  if (clean.endsWith('.ass') || clean.endsWith('.ssa')) return 'ass';
  if (clean.endsWith('.vtt')) return 'vtt';
  return 'srt';
}

async function searchSubdlNode({ imdbId, season, episode, titleEn, titleRomaji, subdlApiKey, serverBaseUrl }) {
  try {
    const qs = new URLSearchParams({
      languages: 'RU',
      episode_number: String(episode),
      season_number: String(season || 1),
    });
    if (subdlApiKey) qs.set('api_key', subdlApiKey);
    if (imdbId) qs.set('imdb_id', imdbId.startsWith('tt') ? imdbId : `tt${imdbId}`);
    else if (titleEn || titleRomaji) qs.set('film_name', titleEn || titleRomaji);
    else return [];

    const res = await fetch(`https://api.subdl.com/api/v1/subtitles?${qs.toString()}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const json = await res.json();
    const list = Array.isArray(json?.subtitles) ? json.subtitles : [];
    return list
      .filter((s) => s && typeof s.url === 'string' && s.url)
      .slice(0, 6)
      .map((s, idx) => {
        const dlUrl = s.url.startsWith('http') ? s.url : `https://dl.subdl.com${s.url.startsWith('/') ? '' : '/'}${s.url}`;
        const fileName = String(s.release_name || s.name || `subdl_ep${episode}_${idx}.zip`);
        return {
          id: `subdl-${idx}-${Date.now()}`,
          fileId: 800000 + idx,
          fileName,
          release: String(s.release_name || s.name || `SubDL (эп. ${episode})`).trim(),
          language: 'ru',
          downloadCount: 0,
          directDownloadUrl: buildSubtitleDownloadProxyUrl(serverBaseUrl, dlUrl, episode),
          formatHint: detectFormatHintNode(fileName),
          provider: 'subdl',
        };
      });
  } catch {
    return [];
  }
}

async function searchAnimetoshoNode({ episode, titleEn, titleRomaji, serverBaseUrl }) {
  const epPad = String(episode).padStart(2, '0');
  const queries = [titleEn, titleRomaji]
    .map((t) => (t || '').trim())
    .filter((t, i, a) => Boolean(t) && a.indexOf(t) === i)
    .map((t) => `${t} ${epPad}`);

  const results = [];
  for (const q of queries) {
    try {
      const feedRes = await fetch(`https://feed.animetosho.org/json?q=${encodeURIComponent(q)}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' },
        signal: AbortSignal.timeout(7000),
      });
      if (!feedRes.ok) continue;
      const items = await feedRes.json();
      if (!Array.isArray(items) || items.length === 0) continue;

      const sorted = items
        .filter((it) => it && (it.link || it.id))
        .sort((a, b) => {
          const scoreItem = (x) => {
            const t = String(x.title || '');
            let sc = 0;
            if (/rus|russian|\bru\b|multi/i.test(t)) sc += 50;
            if (/subsplease|erai-raws|varyg/i.test(t)) sc += 20;
            return sc;
          };
          return scoreItem(b) - scoreItem(a);
        })
        .slice(0, 4);

      for (let i = 0; i < sorted.length; i++) {
        const entry = sorted[i];
        const viewUrl = entry.link || `https://animetosho.org/view/${entry.id}`;
        try {
          const pageRes = await fetch(viewUrl, {
            headers: { 'User-Agent': 'AniFlow/1.0' },
            signal: AbortSignal.timeout(6000),
          });
          if (!pageRes.ok) continue;
          const html = await pageRes.text();
          const attachRe = /href="(https?:\/\/storage\.animetosho\.org\/attach\/[^"]+)"[^>]*>([^<]*)</gi;
          let m;
          const subLinks = [];
          while ((m = attachRe.exec(html)) !== null) {
            const href = m[1];
            const label = m[2] || '';
            if (/\.(ass|ssa|srt|vtt)(\.xz)?$/i.test(href) || /\.(ass|ssa|srt|vtt)$/i.test(label)) {
              if (/\.xz$/i.test(href)) continue;
              subLinks.push({ href, label });
            }
          }
          subLinks.sort((a, b) => {
            const s = (x) => (/rus|ru\b/i.test(x.label) ? 100 : /\.ass/i.test(x.label) ? 20 : 0);
            return s(b) - s(a);
          });
          if (subLinks.length > 0) {
            const best = subLinks[0];
            const fileName = best.label.trim() || `animetosho_ep${episode}.ass`;
            results.push({
              id: `animetosho-${entry.id || i}`,
              fileId: Number(entry.id || 850000 + i),
              fileName,
              release: `${String(entry.title || fileName).slice(0, 56)}`,
              language: /rus|ru\b/i.test(best.label) ? 'ru' : 'multi',
              downloadCount: 0,
              directDownloadUrl: buildSubtitleDownloadProxyUrl(serverBaseUrl, best.href, episode, viewUrl),
              formatHint: detectFormatHintNode(fileName),
              provider: 'animetosho',
            });
          }
        } catch {
          // Ignore single entry fetch error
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

async function searchFansubsNode({ episode, titleRu, titleEn, titleRomaji, serverBaseUrl }) {
  const queries = [titleRu, titleEn, titleRomaji]
    .map((t) => (t || '').trim())
    .filter((t, i, a) => Boolean(t) && a.indexOf(t) === i);

  for (const q of queries) {
    try {
      const body = `query=${encodeWin1251Form(q)}`;
      const searchRes = await fetch('http://www.fansubs.ru/search.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: 'http://www.fansubs.ru/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36',
        },
        body,
        signal: AbortSignal.timeout(7000),
      });
      if (!searchRes.ok) continue;
      const buf = Buffer.from(await searchRes.arrayBuffer());
      const html = new TextDecoder('windows-1251').decode(buf);

      const baseMatches = [];
      const baseRe = /href="?(base\.php\?id=(\d+))"[^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = baseRe.exec(html)) !== null) {
        const titleText = m[3].replace(/<[^>]+>/g, '').trim();
        if (!baseMatches.some((x) => x.id === m[2])) {
          baseMatches.push({ id: m[2], url: `http://www.fansubs.ru/${m[1]}`, title: titleText });
        }
      }
      if (baseMatches.length === 0) continue;

      const results = [];
      for (const entry of baseMatches.slice(0, 3)) {
        try {
          const pageRes = await fetch(entry.url, {
            headers: { Referer: 'http://www.fansubs.ru/search.php' },
            signal: AbortSignal.timeout(7000),
          });
          if (!pageRes.ok) continue;
          const pBuf = Buffer.from(await pageRes.arrayBuffer());
          const pHtml = new TextDecoder('windows-1251').decode(pBuf);

          const dlRe = /href="?(base\.php\?au=\d+|[^"'\s>]*\.(?:zip|ass|srt|ssa))"?/gi;
          let dm;
          while ((dm = dlRe.exec(pHtml)) !== null) {
            const rawHref = dm[1];
            if (/\.rar$/i.test(rawHref)) continue;
            const absUrl = rawHref.startsWith('http')
              ? rawHref
              : `http://www.fansubs.ru/${rawHref.replace(/^\/+/, '')}`;
            const idx = results.length;
            results.push({
              id: `fansubs-${entry.id}-${idx}`,
              fileId: 880000 + Number(entry.id || idx),
              fileName: `fansubs_${entry.id}_ep${episode}.zip`,
              release: entry.title ? `${entry.title} (Fansubs.ru)` : `Fansubs.ru #${entry.id}`,
              language: 'ru',
              downloadCount: 0,
              directDownloadUrl: buildSubtitleDownloadProxyUrl(
                serverBaseUrl,
                absUrl,
                episode,
                entry.url
              ),
              formatHint: detectFormatHintNode(rawHref),
              provider: 'fansubs',
            });
            if (results.length >= 5) break;
          }
        } catch {
          // Ignore single fansubs page error
        }
        if (results.length >= 5) break;
      }
      if (results.length > 0) return results;
    } catch {
      // Try next query
    }
  }
  return [];
}

async function handleSubtitleSearch(res, parsedUrl, serverBaseUrl) {
  const provider = (parsedUrl.searchParams.get('provider') || '').trim().toLowerCase();
  const imdbId = (parsedUrl.searchParams.get('imdbId') || '').trim();
  const season = Number(parsedUrl.searchParams.get('season') || 1) || 1;
  const episode = Math.max(1, Number(parsedUrl.searchParams.get('episode') || 1));
  const titleEn = (parsedUrl.searchParams.get('titleEn') || '').trim();
  const titleRomaji = (parsedUrl.searchParams.get('titleRomaji') || '').trim();
  const titleRu = (parsedUrl.searchParams.get('titleRu') || '').trim();
  const subdlApiKey = (parsedUrl.searchParams.get('subdlApiKey') || '').trim();

  let results = [];
  if (provider === 'subdl') {
    results = await searchSubdlNode({
      imdbId,
      season,
      episode,
      titleEn,
      titleRomaji,
      subdlApiKey,
      serverBaseUrl,
    });
  } else if (provider === 'animetosho') {
    results = await searchAnimetoshoNode({
      episode,
      titleEn,
      titleRomaji,
      serverBaseUrl,
    });
  } else if (provider === 'fansubs') {
    results = await searchFansubsNode({
      episode,
      titleRu,
      titleEn,
      titleRomaji,
      serverBaseUrl,
    });
  }
  sendJson(res, 200, { results });
}

async function handleSubtitleDownload(res, parsedUrl) {
  const targetUrl = (parsedUrl.searchParams.get('url') || '').trim();
  const referer = (parsedUrl.searchParams.get('referer') || '').trim();
  const episode = Math.max(1, Number(parsedUrl.searchParams.get('episode') || 1));
  if (!/^https?:\/\//i.test(targetUrl)) {
    sendJson(res, 400, { error: 'Invalid subtitle download url' });
    return;
  }

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36',
  };
  if (referer) headers.Referer = referer;

  const upRes = await fetch(targetUrl, { headers, signal: AbortSignal.timeout(12000) });
  if (!upRes.ok) {
    sendJson(res, 502, { error: `Subtitle upstream HTTP ${upRes.status}` });
    return;
  }

  const buf = Buffer.from(await upRes.arrayBuffer());
  const disp = upRes.headers.get('content-disposition') || '';
  const ctype = upRes.headers.get('content-type') || '';
  let text = '';

  const isZip =
    (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) ||
    /\.zip(\?|$)/i.test(targetUrl) ||
    /\.zip/i.test(disp) ||
    /zip/i.test(ctype);

  const isGzip =
    (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) ||
    /\.gz(\?|$)/i.test(targetUrl);

  if (isZip) {
    const extracted = extractSubtitleFromZipBuffer(buf, episode);
    if (!extracted || !extracted.content) {
      sendJson(res, 404, { error: 'No subtitle file (.ass/.srt/.vtt) found inside ZIP archive' });
      return;
    }
    text = extracted.content;
  } else if (isGzip) {
    text = decodeSubtitleBuffer(zlib.gunzipSync(buf));
  } else {
    text = decodeSubtitleBuffer(buf);
  }

  const outBuf = Buffer.from(text, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': outBuf.length,
    'Cache-Control': 'public, max-age=3600',
  });
  res.end(outBuf);
}

async function translateLinesNode(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const q = lines.join('\n');
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ru&dt=t&q=' +
    encodeURIComponent(q);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`Translate HTTP ${res.status}`);
  const data = await res.json();
  const joined = Array.isArray(data && data[0])
    ? data[0].map((seg) => String((seg && seg[0]) || '')).join('')
    : '';
  const out = joined.split('\n').map((s) => s.trim());
  if (out.length === lines.length) return out;
  if (lines.length === 1) return [joined.trim() || lines[0]];
  const mid = Math.ceil(lines.length / 2);
  const [left, right] = await Promise.all([
    translateLinesNode(lines.slice(0, mid)),
    translateLinesNode(lines.slice(mid)),
  ]);
  return [...left, ...right];
}

async function translateLinesWithLlmNode(lines, context, aiApiKey) {
  const key = String(aiApiKey || process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || '').trim();
  if (!key) return null;

  const systemPrompt =
    'Ты литературный переводчик аниме-субтитров на живой русский язык. Учитывай пол персонажей по контексту (правильные окончания глаголов и прилагательных: -л/-ла, рад/рада), естественные местоимения (ты/вы) и разговорную речь без кальки с английского. Верни СТРОГО JSON массив строк точно такой же длины, без markdown-блоков и без лишнего текста.';
  const ctxParts = [];
  if (context && context.animeTitle) ctxParts.push(`Аниме: ${context.animeTitle}`);
  if (context && context.descriptionRu) ctxParts.push(`Описание (для пола героев): ${String(context.descriptionRu).slice(0, 350)}`);
  const userPrompt = `${ctxParts.length ? ctxParts.join('\n') + '\n' : ''}Переведи JSON массив из ${lines.length} реплик:\n${JSON.stringify(lines)}`;

  const parseJsonArray = (rawText) => {
    const cleaned = String(rawText || '')
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    if (start === -1 || end === -1) return null;
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    if (Array.isArray(arr) && arr.length === lines.length) {
      return arr.map((s) => String(s || '').trim());
    }
    return null;
  };

  try {
    if (key.startsWith('AIza')) {
      const gRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { temperature: 0.25, responseMimeType: 'application/json' },
          }),
          signal: AbortSignal.timeout(15000),
        }
      );
      if (!gRes.ok) return null;
      const gJson = await gRes.json();
      const text = gJson?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      return parseJsonArray(text);
    }

    if (key.startsWith('gsk_')) {
      const grRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          temperature: 0.25,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!grRes.ok) return null;
      const grJson = await grRes.json();
      const text = grJson?.choices?.[0]?.message?.content || '';
      return parseJsonArray(text);
    }
  } catch {
    return null;
  }
  return null;
}

async function handleSubtitleTranslate(req, res) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const rawBody = Buffer.concat(chunks).toString('utf8');
  let payload = {};
  try {
    payload = JSON.parse(rawBody || '{}');
  } catch {
    sendJson(res, 400, { error: 'Invalid JSON body' });
    return;
  }
  const lines = Array.isArray(payload.lines) ? payload.lines.map((x) => String(x || '')) : [];
  if (lines.length === 0) {
    sendJson(res, 200, { translated: [] });
    return;
  }
  const context = payload.context && typeof payload.context === 'object' ? payload.context : null;
  const aiApiKey = payload.aiApiKey || (context && context.aiApiKey) || '';
  const llmOut = await translateLinesWithLlmNode(lines, context, aiApiKey);
  if (llmOut) {
    sendJson(res, 200, { translated: llmOut, engine: 'llm' });
    return;
  }
  const translated = await translateLinesNode(lines);
  sendJson(res, 200, { translated, engine: 'nmt' });
}

const yaniIdCacheNode = new Map();

const officialRuLicenseCacheNode = new Map();
const OFFICIAL_RU_LICENSOR_RE_NODE =
  /кинопоиск|kinopoisk|\bdeep\b|вольга|экспонента|пионер|capella|истари|каро|русский\s*репортаж|reanimedia|реанимедиа/i;

async function fetchIsOfficialRuLicenseNode(malId) {
  const key = String(malId || '').trim();
  if (!key) return false;
  if (officialRuLicenseCacheNode.has(key)) {
    return officialRuLicenseCacheNode.get(key) === true;
  }
  try {
    const res = await fetch(`https://shikimori.io/api/animes/${encodeURIComponent(key)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      officialRuLicenseCacheNode.set(key, false);
      return false;
    }
    const data = await res.json();
    const licensors = Array.isArray(data?.licensors)
      ? data.licensors.map((x) => String(x || ''))
      : [];
    const matched = licensors.some((l) => OFFICIAL_RU_LICENSOR_RE_NODE.test(l));
    officialRuLicenseCacheNode.set(key, matched);
    return matched;
  } catch {
    return false;
  }
}

function normalizeStudioKeyNode(rawStudio) {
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

const UNCENSORED_TAG_RE_NODE = /без\s*цензур|uncensored|\bbd\b|blu-?ray/i;
const CENSORED_TAG_RE_NODE = /цензур|censored|\btv\b.*ценз/i;
const OFFICIAL_DUB_PARTNER_RE_NODE =
  /\bdeep\b|wakanim|crunchyroll|дубляжная|force\s*media|flarrow|реанимедиа|reanimedia|red\s*head\s*sound|\brhs\b|пифагор|мосфильм|невафильм|кинопоиск|амедиатека/i;
const HYBRID_CONNECTOR_RE_NODE = /(?:\s*(?:&|\+|\/)\s*|\s+(?:x|х|и|feat\.?|with)\s+)/i;

function classifyAndScoreRuStudioNode(rawDubbing, ctx) {
  const raw = String(rawDubbing || '').trim();
  const studio = raw.replace(/^(?:Озвучка|Дубляж)\s+/i, '').trim() || raw || 'RU Озвучка';
  const isExplicitDub =
    /(?:^|[\s([\-–])(?:полный\s+)?дубляж(?:$|[\s)\]\-–,.])|дублированн|полное\s+дублирование/i.test(
      raw
    );
  const isKnownVoiceover =
    /amazing\s*dubbing|anilibria|анилибрия|anidub|dream\s*cast|shiza|anistar|animevost|animedia|onwave|anibaza|anifilm|anirise|anilot|anifame|aniplague|kansai|youkai|dubclub|tvshows|\b2x2\b|\bjam\b|winmedia|hdrezka|bebradub|fumodub|freedub|kriodub|2d-dub|nomi\s*dub|бубняж|комната\s*диди|кладбище\s*топовых/i.test(
      raw
    );
  const isHybridOfficialDub =
    OFFICIAL_DUB_PARTNER_RE_NODE.test(raw) && HYBRID_CONNECTOR_RE_NODE.test(raw) && isKnownVoiceover;
  const isAlwaysDubStudio =
    /flarrow|crunchyroll|реанимедиа|reanimedia|мосфильм|невафильм|пифагор|red\s*head\s*sound|\brhs\b|force\s*media|дубляжная|\bdeep\b|рудуб|rudub|кириллица|искусство\s*дубляжа|св-дубль|арк-тв/i.test(
      raw
    );
  const isStudioBandDub =
    /studioband|studio\s*band|студийная\s*банда/i.test(raw) && Boolean(ctx?.yaniHasFullDub);
  const isAmberDub =
    /\bamber\b|амбер/i.test(raw) && Boolean(ctx?.yaniHasFullDub || ctx?.isOfficialRuLicense);
  const cvhType = String(ctx?.cvhVoiceType || '').trim();
  let isDub;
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

  const isUncensoredDub = Boolean(isDub && (isHybridOfficialDub || UNCENSORED_TAG_RE_NODE.test(raw)));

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
    const multiVoiceRanking = [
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
  if (UNCENSORED_TAG_RE_NODE.test(raw)) score += 35;
  else if (CENSORED_TAG_RE_NODE.test(raw)) score -= 35;
  return { studio, isDub, isUncensoredDub, priorityScore: score, cvhVoiceTypeKnown };
}

function decodeKodikSrcNode(enc) {
  const raw = String(enc || '').trim();
  if (!raw) return '';
  if (/^(https?:)?\/\//i.test(raw) && raw.includes('.m3u8')) {
    return raw.startsWith('//') ? `https:${raw}` : raw;
  }
  const tryShift = (shift) => {
    const rot = raw.replace(/[a-zA-Z]/g, (c) => {
      const base = c <= 'Z' ? 65 : 97;
      return String.fromCharCode(((c.charCodeAt(0) - base + shift) % 26) + base);
    });
    const pad = rot + '='.repeat((4 - (rot.length % 4)) % 4);
    return Buffer.from(pad, 'base64').toString('utf8');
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

const animeOnCacheNode = new Map();
const ANIMEON_CACHE_TTL_MS = 10 * 60 * 1000;

async function fetchAnimeOnInfoNode(malId) {
  const key = String(malId || '').trim();
  if (!key) return null;
  const cached = animeOnCacheNode.get(key);
  if (cached && Date.now() - cached.ts < ANIMEON_CACHE_TTL_MS) {
    return cached.data;
  }
  try {
    const res = await fetch(`https://animeon.cc/api/anime/${encodeURIComponent(key)}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    animeOnCacheNode.set(key, { ts: Date.now(), data });
    return data;
  } catch {
    return null;
  }
}

function computeSequelChainSet(rawLinks, startMalId) {
  if (!Array.isArray(rawLinks) || rawLinks.length === 0 || !startMalId) {
    return null;
  }
  const adj = new Map();
  const addEdge = (a, b) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push(b);
  };
  for (const l of rawLinks) {
    const rel = String(l?.relation || '').toLowerCase();
    if (rel !== 'sequel' && rel !== 'prequel') continue;
    if (l.source_id === undefined || l.source_id === null || l.target_id === undefined || l.target_id === null) {
      continue;
    }
    const s = String(l.source_id);
    const t = String(l.target_id);
    addEdge(s, t);
    addEdge(t, s);
  }
  const root = String(startMalId);
  const visited = new Set([root]);
  const queue = [root];
  while (queue.length > 0) {
    const cur = queue.shift();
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

function normalizeFranchiseNodesNode(rawNodes, rawLinks, startMalId) {
  if (!Array.isArray(rawNodes)) return [];
  const sequelSet = computeSequelChainSet(rawLinks, startMalId);
  const seen = new Set();
  const out = [];
  for (const n of rawNodes) {
    if (!n || n.id === undefined || n.id === null) continue;
    const id = String(n.id);
    if (seen.has(id)) continue;
    seen.add(id);

    let posterUrl = '';
    if (typeof n.poster_url === 'string' && n.poster_url) {
      posterUrl = n.poster_url.startsWith('/') ? `https://animeon.cc${n.poster_url}` : n.poster_url;
    } else if (typeof n.image_url === 'string' && n.image_url) {
      posterUrl = n.image_url.startsWith('//') ? `https:${n.image_url}` : n.image_url;
    }
    out.push({
      malId: id,
      titleRu: String(n.name || n.title || `Anime #${id}`).trim(),
      posterUrl,
      year: n.year ? Number(n.year) : null,
      kind: String(n.kind || 'TV Сериал'),
      score: Number(n.score || 0),
      episodesTotal: Number(n.episodes_total || n.episodes_aired || 0),
      status: String(n.status || 'released'),
      dateTs: Number(n.date || 0),
      ...(sequelSet !== null ? { inSequelChain: sequelSet.has(id) } : {}),
    });
  }
  return out.sort((a, b) => {
    const ya = a.year || 9999;
    const yb = b.year || 9999;
    if (ya !== yb) return ya - yb;
    return (a.dateTs || 0) - (b.dateTs || 0);
  });
}

async function handleAnimeOnInfo(res, parsedUrl) {
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  const episode = Math.max(1, Number(parsedUrl.searchParams.get('episode') || 1));
  if (!malId) {
    sendJson(res, 200, { franchiseNodes: [], hasSelfHosted: false, animeUrl: '', subEmbeds: [] });
    return;
  }

  const info = await fetchAnimeOnInfoNode(malId);
  let franchiseNodes = normalizeFranchiseNodesNode(
    info?.franchise?.nodes || [],
    info?.franchise?.links || [],
    malId
  );

  if (franchiseNodes.length === 0) {
    try {
      const shRes = await fetch(
        `https://shikimori.io/api/animes/${encodeURIComponent(malId)}/franchise`,
        {
          headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' },
          signal: AbortSignal.timeout(7000),
        }
      );
      if (shRes.ok) {
        const sh = await shRes.json();
        franchiseNodes = normalizeFranchiseNodesNode(
          sh?.nodes || [],
          sh?.links || [],
          malId
        );
      }
    } catch {
      // Ignore Shikimori fallback error
    }
  }

  const subEmbeds = [];
  if (info?.translations && typeof info.translations === 'object') {
    for (const [trName, trData] of Object.entries(info.translations)) {
      if (!/subtitle|субтитр|\bsub\b/i.test(trName)) continue;
      const epLink = trData?.episodes?.[String(episode)]?.link;
      if (typeof epLink === 'string' && epLink) {
        subEmbeds.push({
          id: `animeon-sub-${trName.replace(/\s+/g, '-')}-${episode}`,
          player: 'AnimeOn / Kodik',
          dubbing: trName.replace(/_Subtitles$/i, ' (Sub)'),
          embedUrl: epLink.startsWith('//') ? `https:${epLink}` : epLink,
        });
      }
    }
  }
  if (
    info?.alloha_iframe &&
    Array.isArray(info?.alloha_translations) &&
    info.alloha_translations.some((t) => /субтитр/i.test(String(t)))
  ) {
    subEmbeds.push({
      id: `animeon-alloha-sub-${malId}`,
      player: 'AnimeOn / Alloha',
      dubbing: 'Субтитры (Alloha)',
      embedUrl: info.alloha_iframe,
    });
  }

  sendJson(res, 200, {
    franchiseNodes,
    hasSelfHosted: Boolean(info?.has_self_hosted),
    animeUrl: info?.anime_url || '',
    subEmbeds,
  });
}

function normalizeMatchTitleNode(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreAnilibriaCandidateNode(item, queries, targetYear) {
  const candidates = [item?.name?.main, item?.name?.english, item?.alias]
    .filter(Boolean)
    .map((s) => normalizeMatchTitleNode(String(s)));
  if (!candidates.length) return -1;

  let bestTextScore = 0;
  for (const qRaw of queries) {
    const q = normalizeMatchTitleNode(qRaw);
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

const anilibriaReleaseCacheNode = new Map();
const ANILIBRIA_CACHE_TTL_MS = 10 * 60 * 1000;

async function fetchAnilibriaEpisodeOptionNode({ malId, episode, titleRu, titleEn, titleRomaji, year }) {
  const buildFromDetail = (detail) => {
    if (!detail) return [];
    const relId = detail.id;
    const episodes = Array.isArray(detail?.episodes) ? detail.episodes : [];
    const ep = episodes.find((e) => Number(e?.ordinal) === episode);
    if (!ep) return [];
    const alEpCount = episodes.length;
    const directVariants = [];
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
    const cls = classifyAndScoreRuStudioNode('Озвучка AniLibria');
    const has1080 = directVariants.some((v) => v.height >= 1080);
    return [
      {
        id: `anilibria-${relId}-${episode}`,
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

  const queries = [titleRu, titleEn, titleRomaji]
    .map((q) => String(q || '').trim())
    .filter((q, i, a) => Boolean(q) && a.indexOf(q) === i)
    .slice(0, 2);
  const relCacheKey = String(malId || '').trim() || normalizeMatchTitleNode(queries[0] || '');
  if (relCacheKey) {
    const cachedRel = anilibriaReleaseCacheNode.get(relCacheKey);
    if (cachedRel && Date.now() - cachedRel.ts < ANILIBRIA_CACHE_TTL_MS) {
      return buildFromDetail(cachedRel.detail);
    }
  }

  const bases = getOrderedAnilibriaBasesNode();
  let anySearchResponded = false;
  for (const q of queries) {
    let searchBase = null;
    let list = null;
    for (const base of bases) {
      try {
        const sRes = await fetch(
          `${base}/app/search/releases?query=${encodeURIComponent(q)}`,
          { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2800) }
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
    if (!searchBase || !Array.isArray(list) || !list.length) continue;

    try {
      let bestItem = null;
      let bestScore = -1;
      for (const item of list) {
        const sc = scoreAnilibriaCandidateNode(item, queries, year);
        if (sc > bestScore) {
          bestScore = sc;
          bestItem = item;
        }
      }
      const relId = bestItem?.id;
      if (!relId) continue;
      let detail = null;
      for (const base of [searchBase, ...bases.filter((b) => b !== searchBase)]) {
        try {
          const dRes = await fetch(
            `${base}/anime/releases/${encodeURIComponent(String(relId))}`,
            { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2800) }
          );
          if (!dRes.ok) {
            if (dRes.status >= 500) continue;
            break;
          }
          detail = await dRes.json();
          activeAnilibriaBase = base;
          break;
        } catch {
          // Try next AniLibria mirror
        }
      }
      if (!detail) continue;
      if (relCacheKey) {
        anilibriaReleaseCacheNode.set(relCacheKey, { ts: Date.now(), detail });
      }
      return buildFromDetail(detail);
    } catch {
      // Ignore fallback error
    }
  }
  if (relCacheKey && anySearchResponded) {
    anilibriaReleaseCacheNode.set(relCacheKey, { ts: Date.now(), detail: null });
  }
  return [];
}

const cvhPlaylistCacheNode = new Map();
const CVH_CACHE_TTL_MS = 10 * 60 * 1000;

async function fetchCvhPlaylistNode(malId) {
  const key = String(malId || '').trim();
  if (!key) return [];
  const cached = cvhPlaylistCacheNode.get(key);
  if (cached && Date.now() - cached.ts < CVH_CACHE_TTL_MS) {
    return cached.items;
  }
  try {
    const res = await fetch(
      `https://plapi.cdnvideohub.com/api/v1/player/sv/playlist?pub=1124&aggr=mali&id=${encodeURIComponent(key)}`,
      {
        headers: {
          Accept: 'application/json',
          Origin: 'https://anime-bit.ru',
          Referer: 'https://anime-bit.ru/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!res.ok || res.status === 204) {
      cvhPlaylistCacheNode.set(key, { ts: Date.now(), items: [] });
      return [];
    }
    const text = await res.text();
    if (!text) {
      cvhPlaylistCacheNode.set(key, { ts: Date.now(), items: [] });
      return [];
    }
    const data = JSON.parse(text);
    const items = Array.isArray(data?.items) ? data.items : [];
    cvhPlaylistCacheNode.set(key, { ts: Date.now(), items });
    return items;
  } catch {
    return [];
  }
}

function buildCvhOriginalJpOptionNode(malId, episode, items) {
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
  const score = (it) => {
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

function buildCvhEpisodeOptionsNode(malId, episode, items, classifyCtx) {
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
  const epSetsByStudio = new Map();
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
    if (!epSetsByStudio.has(sk)) epSetsByStudio.set(sk, new Set());
    epSetsByStudio.get(sk).add(epNum);
  }

  return chosen.map((it) => {
    const vt = String(it.voiceType || '').trim();
    const rawStudio =
      String(it.voiceStudio || '').trim() ||
      (vt && !/неизвест/i.test(vt) ? `Озвучка (${vt})` : 'Озвучка CVH');
    const cls = classifyAndScoreRuStudioNode(rawStudio, {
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

async function resolveCvhStreamVariantsNode(vkId, serverBaseUrl) {
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';
  try {
    const vr = await fetch(
      `https://plapi.cdnvideohub.com/api/v1/player/sv/video/${encodeURIComponent(String(vkId))}`,
      {
        headers: {
          Accept: 'application/json',
          Origin: 'https://anime-bit.ru',
          Referer: 'https://anime-bit.ru/',
          'User-Agent': ua,
        },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!vr.ok) return [];
    const vj = await vr.json();
    const sources = vj?.sources || {};
    const hlsUrl = typeof sources.hlsUrl === 'string' ? sources.hlsUrl.trim() : '';

    if (hlsUrl) {
      try {
        const mr = await fetch(hlsUrl, {
          headers: { 'User-Agent': ua },
          signal: AbortSignal.timeout(8000),
        });
        if (mr.ok) {
          const masterTxt = await mr.text();
          const lines = masterTxt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          const byHeight = new Map();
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
                url: `${buildProxyUrlNode(serverBaseUrl, v.url, 'none')}&hls=1`,
                type: 'hls',
              }));
          }
        }
      } catch {
        // Fall through to MP4 fallback below
      }
    }

    const mp4Candidates = [
      ['mpegFullHdUrl', 1080],
      ['mpegHighUrl', 720],
      ['mpegMediumUrl', 480],
      ['mpegLowUrl', 360],
    ];
    const mp4Variants = [];
    for (const [key, height] of mp4Candidates) {
      const u = typeof sources[key] === 'string' ? sources[key].trim() : '';
      if (u && /^https?:\/\//i.test(u)) {
        mp4Variants.push({
          quality: `${height}p`,
          height,
          url: buildProxyUrlNode(serverBaseUrl, u, 'none'),
          type: 'mp4',
        });
      }
    }
    return mp4Variants;
  } catch {
    return [];
  }
}

const yaniFullDubCacheNode = new Map();

async function fetchYaniHasFullDubNode(malId, yaniId) {
  const key = String(malId || yaniId || '').trim();
  if (!key || !yaniId) return false;
  if (yaniFullDubCacheNode.has(key)) {
    return yaniFullDubCacheNode.get(key) === true;
  }
  try {
    const r = await fetch(`https://api.yani.tv/anime/${encodeURIComponent(String(yaniId))}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' },
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) {
      yaniFullDubCacheNode.set(key, false);
      return false;
    }
    const j = await r.json();
    const trs = Array.isArray(j?.response?.translates) ? j.response.translates : [];
    const hasFullDub = trs.some(
      (t) =>
        Number(t?.value) === 1 ||
        t?.href === 'dubbing' ||
        /полное\s+дублир/i.test(String(t?.title || ''))
    );
    yaniFullDubCacheNode.set(key, hasFullDub);
    return hasFullDub;
  } catch {
    return false;
  }
}

const skipTimesCacheNode = new Map();
const yaniSkipIdCacheNode = new Map();
const yaniSkipVideosCacheNode = new Map();
const SKIP_TIMES_TTL_MS = 15 * 60 * 1000;

function medianNode(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function pickBestYaniPairNode(pairs, kind) {
  if (!pairs.length) return { pair: null, unreliable: false };
  const stdPairs = pairs.filter((p) => p.length >= 60 && p.length <= 125);
  const longCount = pairs.filter((p) => p.length > 130).length;
  if (kind === 'op' && pairs.length >= 4 && longCount / pairs.length >= 0.35) {
    return { pair: null, unreliable: true };
  }
  const pool = stdPairs.length > 0 ? stdPairs : pairs;
  let bestCluster = [];
  for (const anchor of pool) {
    const cluster = pool.filter(
      (p) => Math.abs(p.time - anchor.time) <= 12 && Math.abs(p.length - anchor.length) <= 12
    );
    if (cluster.length > bestCluster.length) bestCluster = cluster;
  }
  const chosen = bestCluster.length > 0 ? bestCluster : pool;
  return {
    pair: {
      time: Math.round(medianNode(chosen.map((p) => p.time))),
      length: Math.round(medianNode(chosen.map((p) => p.length))),
    },
    unreliable: false,
  };
}

async function fetchYaniSkipIntervalsNode({ malId, episode, titleRu, titleEn, titleRomaji }) {
  const empty = { op: null, ed: null, hasYaniSkips: false, yaniSaysNoOp: false };
  const numericMalId = Number(malId);
  if (!Number.isFinite(numericMalId) || numericMalId <= 0) return empty;

  let yaniId = yaniSkipIdCacheNode.get(malId) || '';
  if (!yaniId) {
    const queries = [titleEn, titleRu, titleRomaji]
      .map((q) => String(q || '').trim())
      .filter((q, idx, arr) => Boolean(q) && arr.indexOf(q) === idx);
    for (const q of queries) {
      try {
        const sr = await fetch(`https://api.yani.tv/search?q=${encodeURIComponent(q)}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        });
        if (!sr.ok) continue;
        const sj = await sr.json();
        const list = Array.isArray(sj?.response) ? sj.response : [];
        const exact = list.find((it) => Number(it?.remote_ids?.myanimelist_id) === numericMalId);
        if (exact?.anime_id) {
          yaniId = String(exact.anime_id);
          yaniSkipIdCacheNode.set(malId, yaniId);
          break;
        }
      } catch {}
    }
  }
  if (!yaniId) return empty;

  let videos = [];
  const cached = yaniSkipVideosCacheNode.get(yaniId);
  if (cached && Date.now() - cached.ts < SKIP_TIMES_TTL_MS) {
    videos = cached.videos;
  } else {
    try {
      const vr = await fetch(`https://api.yani.tv/anime/${encodeURIComponent(yaniId)}/videos`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      });
      if (vr.ok) {
        const vj = await vr.json();
        if (Array.isArray(vj?.response)) {
          videos = vj.response;
          yaniSkipVideosCacheNode.set(yaniId, { ts: Date.now(), videos });
        }
      }
    } catch {}
  }
  if (!videos.length) return empty;

  const epVids = videos.filter((v) => v && Number(v.number) === episode && v.skips && typeof v.skips === 'object');
  if (!epVids.length) return empty;

  const opPairs = [];
  const edPairs = [];
  for (const v of epVids) {
    const oTime = Number(v.skips?.opening?.time);
    const oLen = Number(v.skips?.opening?.length);
    if (v.skips?.opening && v.skips.opening.time != null && Number.isFinite(oTime) && Number.isFinite(oLen) && oTime >= 0 && oLen >= 15) {
      opPairs.push({ time: oTime, length: oLen });
    }
    const eTime = Number(v.skips?.ending?.time);
    const eLen = Number(v.skips?.ending?.length);
    if (v.skips?.ending && v.skips.ending.time != null && Number.isFinite(eTime) && Number.isFinite(eLen) && eTime >= 300 && eLen >= 15) {
      edPairs.push({ time: eTime, length: eLen });
    }
  }

  const bestOp = pickBestYaniPairNode(opPairs, 'op');
  let cleanEdPairs = edPairs;
  if (edPairs.length >= 2) {
    const maxEdEnd = Math.max(...edPairs.map((p) => p.time + p.length));
    if (maxEdEnd >= 1300) {
      const filtered = edPairs.filter((p) => p.time + p.length >= maxEdEnd - 60);
      if (filtered.length > 0) cleanEdPairs = filtered;
    }
  }
  const bestEd = pickBestYaniPairNode(cleanEdPairs, 'ed');
  const op = bestOp.pair
    ? { type: 'op', startTime: bestOp.pair.time, endTime: bestOp.pair.time + bestOp.pair.length, label: 'Пропустить опенинг' }
    : null;
  const ed = bestEd.pair
    ? { type: 'ed', startTime: bestEd.pair.time, endTime: bestEd.pair.time + bestEd.pair.length, label: 'Пропустить эндинг' }
    : null;

  return { op, ed, hasYaniSkips: true, yaniSaysNoOp: opPairs.length === 0 };
}

async function fetchAniSkipRawNode(malId, episode) {
  const empty = { recaps: [], ops: [], eds: [] };
  try {
    const url =
      `https://api.aniskip.com/v2/skip-times/${encodeURIComponent(malId)}/${episode}` +
      `?types=op&types=ed&types=recap&types=mixed-op&types=mixed-ed&episodeLength=0`;
    const r = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return empty;
    const j = await r.json();
    if (!j?.found || !Array.isArray(j?.results)) return empty;
    const valid = j.results.filter((it) => {
      if (!it || typeof it.skipType !== 'string' || !it.interval) return false;
      const s = Number(it.interval.startTime);
      const e = Number(it.interval.endTime);
      return Number.isFinite(s) && Number.isFinite(e) && s >= 0 && e - s >= 5;
    });
    const recaps = valid
      .filter((x) => x.skipType === 'recap')
      .map((x) => ({ type: 'recap', startTime: x.interval.startTime, endTime: x.interval.endTime, label: 'Пропустить повтор' }));
    const opsExact = valid.filter((x) => x.skipType === 'op');
    const ops = (opsExact.length ? opsExact : valid.filter((x) => x.skipType === 'mixed-op')).map((x) => ({
      type: 'op',
      startTime: x.interval.startTime,
      endTime: x.interval.endTime,
      label: 'Пропустить опенинг',
    }));
    const edsExact = valid.filter((x) => x.skipType === 'ed');
    const eds = (
      edsExact.length
        ? edsExact
        : valid.filter((x) => x.skipType === 'mixed-ed' && Number(x.interval.startTime) >= 300)
    ).map((x) => ({
      type: 'ed',
      startTime: x.interval.startTime,
      endTime: x.interval.endTime,
      label: 'Пропустить эндинг',
    }));
    return { recaps, ops, eds };
  } catch {
    return empty;
  }
}

async function handleSkipTimes(res, parsedUrl) {
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  const episode = Math.max(1, Math.floor(Number(parsedUrl.searchParams.get('episode') || 0)));
  const titleRu = (parsedUrl.searchParams.get('titleRu') || '').trim();
  const titleEn = (parsedUrl.searchParams.get('titleEn') || '').trim();
  const titleRomaji = (parsedUrl.searchParams.get('titleRomaji') || '').trim();

  if (!malId || !episode) {
    sendJson(res, 200, { intervals: [] });
    return;
  }
  const cacheKey = `${malId}:${episode}`;
  const cached = skipTimesCacheNode.get(cacheKey);
  if (cached && Date.now() - cached.ts < SKIP_TIMES_TTL_MS) {
    sendJson(res, 200, { intervals: cached.intervals });
    return;
  }

  const [yaniRes, aniRes] = await Promise.all([
    fetchYaniSkipIntervalsNode({ malId, episode, titleRu, titleEn, titleRomaji }),
    fetchAniSkipRawNode(malId, episode),
  ]);

  const combined = [...aniRes.recaps];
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

  // Fallback intro recap for episodes >= 2 when AniSkip lacks a recap but OP starts late (2:45..7:00)
  const hasIntroRecap = combined.some((it) => it.type === 'recap' && it.startTime <= 60);
  const firstOp = combined.find((it) => it.type === 'op');
  if (!hasIntroRecap && episode >= 2 && firstOp && firstOp.startTime >= 165 && firstOp.startTime <= 420) {
    combined.push({
      type: 'recap',
      startTime: 0,
      endTime: Math.max(30, firstOp.startTime - 1),
      label: 'Пропустить повтор',
    });
  }

  combined.sort((a, b) => a.startTime - b.startTime);
  skipTimesCacheNode.set(cacheKey, { ts: Date.now(), intervals: combined });
  sendJson(res, 200, { intervals: combined });
}

const ruVoiceOptionsCacheNode = new Map();
const RU_VOICE_LIST_CACHE_TTL_MS = 10 * 60 * 1000;
const hlsDurationCacheNode = new Map();
const HLS_DUR_CACHE_TTL_MS = 30 * 60 * 1000;

async function buildRuVoiceOptionsNode({ malId, episode, titleRu, titleEn, titleRomaji, year }) {
  const cleanMalId = String(malId || '').trim();
  const cleanEp = Math.max(1, Number(episode || 1));
  const cacheKey = cleanMalId ? `${cleanMalId}:${cleanEp}` : '';
  if (cacheKey) {
    const cached = ruVoiceOptionsCacheNode.get(cacheKey);
    if (cached && Date.now() - cached.ts < RU_VOICE_LIST_CACHE_TTL_MS) {
      return cached.options;
    }
  }

  const fetchYaniKodik = async () => {
    let yaniId =
      cleanMalId && yaniIdCacheNode.has(cleanMalId)
        ? yaniIdCacheNode.get(cleanMalId)
        : cleanMalId && yaniSkipIdCacheNode.has(cleanMalId)
          ? yaniSkipIdCacheNode.get(cleanMalId)
          : '';
    if (!yaniId) {
      const queries = [titleRu, titleEn, titleRomaji].filter((q, i, a) => q && a.indexOf(q) === i).slice(0, 2);
      for (const q of queries) {
        try {
          const sRes = await fetch(`https://api.yani.tv/search?q=${encodeURIComponent(q)}`, {
            headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0', 'X-Application': 'aniflow' },
            signal: AbortSignal.timeout(4500),
          });
          if (!sRes.ok) continue;
          const sJson = await sRes.json();
          const list = Array.isArray(sJson?.response) ? sJson.response : [];
          if (!list.length) continue;
          const matched =
            (cleanMalId && list.find((it) => String(it?.remote_ids?.myanimelist_id || '') === cleanMalId)) ||
            list[0];
          if (matched?.anime_id) {
            yaniId = String(matched.anime_id);
            if (cleanMalId) {
              yaniIdCacheNode.set(cleanMalId, yaniId);
              yaniSkipIdCacheNode.set(cleanMalId, yaniId);
            }
            break;
          }
        } catch {}
      }
    }
    if (!yaniId) return { items: [], hasFullDub: false, bestSub: null };
    try {
      const cachedVideos = yaniSkipVideosCacheNode.get(yaniId);
      let videos = null;
      let hasFullDub = false;
      if (cachedVideos && Date.now() - cachedVideos.ts < RU_VOICE_LIST_CACHE_TTL_MS) {
        videos = cachedVideos.videos;
        hasFullDub = await fetchYaniHasFullDubNode(cleanMalId, yaniId);
      } else {
        const [vRes, fd] = await Promise.all([
          fetch(`https://api.yani.tv/anime/${encodeURIComponent(yaniId)}/videos`, {
            headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0', 'X-Application': 'aniflow' },
            signal: AbortSignal.timeout(5500),
          }),
          fetchYaniHasFullDubNode(cleanMalId, yaniId),
        ]);
        hasFullDub = fd;
        if (!vRes.ok) return { items: [], hasFullDub, bestSub: null };
        const vJson = await vRes.json();
        videos = Array.isArray(vJson?.response) ? vJson.response : [];
        if (videos.length > 0) {
          yaniSkipVideosCacheNode.set(yaniId, { ts: Date.now(), videos });
        }
      }
      const epSetsByDub = new Map();
      for (const v of videos) {
        if (!v) continue;
        const playerName = String(v.data?.player || '');
        const rawDub = String(v.data?.dubbing || '').trim();
        if (!/kodik/i.test(playerName)) continue;
        if (!rawDub || /субтитр|\bsub\b|\bsubs\b/i.test(rawDub)) continue;
        const num = String(v.number || '').trim();
        if (!num) continue;
        const dk = rawDub.toLowerCase();
        if (!epSetsByDub.has(dk)) epSetsByDub.set(dk, new Set());
        epSetsByDub.get(dk).add(num);
      }
      const out = [];
      let bestSub = null;
      for (const v of videos) {
        if (!v || String(v.number) !== String(cleanEp)) continue;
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
    } catch {
      return { items: [], hasFullDub: false, bestSub: null };
    }
  };

  // Run AniLibria (1080p/720p), CVH (1080p), AnimeOn (Kodik links + self-hosted meta), YummyAnime (Kodik + fullDub flag), and RU license check in parallel!
  const [alOpts, cvhItems, aoInfo, yaniData, isOfficialRuLicense] = await Promise.all([
    fetchAnilibriaEpisodeOptionNode({ malId: cleanMalId, episode: cleanEp, titleRu, titleEn, titleRomaji, year }),
    fetchCvhPlaylistNode(cleanMalId),
    fetchAnimeOnInfoNode(cleanMalId),
    fetchYaniKodik(),
    fetchIsOfficialRuLicenseNode(cleanMalId),
  ]);

  const classifyCtx = { isOfficialRuLicense, yaniHasFullDub: Boolean(yaniData?.hasFullDub) };
  const cvhOpts = buildCvhEpisodeOptionsNode(cleanMalId, cleanEp, cvhItems, classifyCtx);

  const yaniOpts = (yaniData?.items || []).map((item) => {
    const cls = classifyAndScoreRuStudioNode(item.rawDubbing, classifyCtx);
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

  // Extract AnimeOn 2.0 self-hosted tracks for this episode (fallback 1080p ONLY when AniLibria 1080p & CVH 1080p are absent!)
  let aoPageUrl = '';
  const aoAnimeId = typeof aoInfo?.id === 'string' ? aoInfo.id.trim() : '';
  let aoJpTrackName = '';
  const aoSelfHostedMap = new Map();
  const hasAoSelfHosted =
    Boolean(aoInfo?.has_self_hosted) && aoInfo?.self_hosted?.available !== false;
  if (hasAoSelfHosted) {
    const rawUrl = typeof aoInfo?.anime_url === 'string' ? aoInfo.anime_url.trim() : '';
    if (rawUrl) {
      if (/^https?:\/\//i.test(rawUrl)) aoPageUrl = rawUrl;
      else if (rawUrl.startsWith('/')) aoPageUrl = `https://animeon.cc${rawUrl}`;
      else aoPageUrl = `https://animeon.cc/anime/${rawUrl}`;
    }
    const shEps = Array.isArray(aoInfo?.self_hosted?.episodes)
      ? aoInfo.self_hosted.episodes.map((e) => String(e))
      : [];
    const epSupported = shEps.length === 0 || shEps.includes(String(cleanEp));
    if (epSupported && aoPageUrl) {
      const trs = aoInfo?.self_hosted?.translations?.[String(cleanEp)];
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
          const k = normalizeStudioKeyNode(clean);
          if (k && !aoSelfHostedMap.has(k)) {
            aoSelfHostedMap.set(k, clean);
          }
        }
      }
    }
  }

  const getRank = (opt) => {
    if (Array.isArray(opt.directVariants) && opt.directVariants.some((v) => (v.height || 0) >= 1080)) {
      return 3;
    }
    if (typeof opt.embedUrl === 'string' && opt.embedUrl.startsWith('cvh:')) {
      return 2;
    }
    return 1;
  };

  const byStudio = new Map();
  const upsert = (opt) => {
    const k = normalizeStudioKeyNode(opt.studio);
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

    const existingUncensored = UNCENSORED_TAG_RE_NODE.test(existing.rawDubbing || '');
    const nextUncensored = UNCENSORED_TAG_RE_NODE.test(opt.rawDubbing || '');
    const pickNext =
      nextRank > existingRank ||
      (nextRank === existingRank && nextUncensored && !existingUncensored);
    let winner = pickNext ? { ...opt } : { ...existing };
    const loser = pickNext ? existing : opt;

    if (!winner.fallbackEmbedUrl && (existingKodikFallback || nextKodikFallback)) {
      const fb = winner.embedUrl.startsWith('cvh:')
        ? loser === existing
          ? existingKodikFallback
          : nextKodikFallback
        : undefined;
      if (fb) winner.fallbackEmbedUrl = fb;
    }

    // Preserve definitive CVH voiceType classification (e.g. Studio Band Дубляж vs Многоголосый)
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

  let aoBestSub = null;
  if (aoInfo?.translations && typeof aoInfo.translations === 'object') {
    for (const [trName, trData] of Object.entries(aoInfo.translations)) {
      const epLink = trData?.episodes?.[String(cleanEp)]?.link;
      if (typeof epLink !== 'string' || !epLink) continue;
      const normLink = epLink.startsWith('//') ? `https:${epLink}` : epLink;
      if (/subtitle|субтитр|\bsub\b|\bsubs\b/i.test(trName)) {
        const sc = /crunchyroll/i.test(trName) ? 2 : 1;
        if (!aoBestSub || sc > aoBestSub.score) {
          aoBestSub = { rawDubbing: trName, embedUrl: normLink, score: sc };
        }
        continue;
      }
      const aoTrEpCount =
        trData?.episodes && typeof trData.episodes === 'object'
          ? Object.keys(trData.episodes).length
          : 0;
      const cleanName = trName.replace(/_TV$/i, '').trim();
      const cls = classifyAndScoreRuStudioNode(cleanName, classifyCtx);
      upsert({
        id: `ao-${cleanMalId}-${cleanName.toLowerCase().replace(/\s+/g, '-')}-${cleanEp}`,
        studio: cls.studio,
        rawDubbing: cleanName,
        player: 'Kodik',
        embedUrl: normLink,
        isDub: cls.isDub,
        isUncensoredDub: cls.isUncensoredDub,
        priorityScore: cls.priorityScore,
        ...(aoTrEpCount > 0 ? { episodeCount: aoTrEpCount } : {}),
      });
    }
  }

  for (const opt of yaniOpts) upsert(opt);

  // Attach AnimeOn 2.0 1080p metadata to studios without confirmed 1080p from AniLibria (rank 3),
  // AND include AnimeOn-only self-hosted studios (matching mobile ruVoiceResolver.ts).
  if (aoPageUrl && aoSelfHostedMap.size > 0) {
    for (const [k, trackName] of aoSelfHostedMap.entries()) {
      const existing = byStudio.get(k);
      if (existing) {
        if (getRank(existing) < 3) {
          existing.aoTrackName = trackName;
          existing.aoPageUrl = aoPageUrl;
          if (aoAnimeId) existing.aoAnimeId = aoAnimeId;
          existing.maxHeight = Math.max(existing.maxHeight || 0, 1080);
        }
      } else {
        const cls = classifyAndScoreRuStudioNode(trackName, classifyCtx);
        byStudio.set(k, {
          id: `ao2-${cleanMalId}-${k}-${cleanEp}`,
          studio: cls.studio,
          rawDubbing: trackName,
          player: 'AnimeOn 2.0 (1080p)',
          embedUrl: '',
          isDub: cls.isDub,
          isUncensoredDub: cls.isUncensoredDub,
          priorityScore: cls.priorityScore,
          maxHeight: 1080,
          aoTrackName: trackName,
          aoPageUrl,
          ...(aoAnimeId ? { aoAnimeId } : {}),
        });
      }
    }
  }

  const options = Array.from(byStudio.values())
    .filter(
      (opt) =>
        Boolean(opt.embedUrl) ||
        Boolean(opt.aoTrackName && opt.aoPageUrl) ||
        (Array.isArray(opt.directVariants) && opt.directVariants.length > 0)
    )
    .map(({ _cvhVoiceTypeKnown, ...rest }) => rest)
    .sort((a, b) => {
      if (a.isDub !== b.isDub) return a.isDub ? -1 : 1;
      if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
      return a.studio.localeCompare(b.studio, 'ru');
    });

  const jpCvhOpt = buildCvhOriginalJpOptionNode(cleanMalId, cleanEp, cvhItems);
  if (jpCvhOpt) options.push(jpCvhOpt);
  if (aoJpTrackName && aoPageUrl) {
    options.push({
      id: `ao2-jp-${cleanMalId}-${cleanEp}`,
      studio: 'Японский оригинал',
      rawDubbing: aoJpTrackName,
      player: 'AnimeOn 2.0 (1080p)',
      embedUrl: '',
      isDub: false,
      isOriginalJp: true,
      jpSourceKind: 'animeon',
      priorityScore: 9998,
      maxHeight: 1080,
      aoTrackName: aoJpTrackName,
      aoPageUrl,
      ...(aoAnimeId ? { aoAnimeId } : {}),
    });
  }
  const bestKodikSub = !aoBestSub
    ? yaniData?.bestSub
    : !yaniData?.bestSub
      ? aoBestSub
      : aoBestSub.score >= yaniData.bestSub.score
        ? aoBestSub
        : yaniData.bestSub;
  if (bestKodikSub?.embedUrl) {
    options.push({
      id: `kodik-jp-sub-${cleanMalId}-${cleanEp}`,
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

  if (cacheKey && options.length > 0) {
    ruVoiceOptionsCacheNode.set(cacheKey, { ts: Date.now(), options });
  }
  return options;
}

async function handleRuVoiceList(res, parsedUrl) {
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  const episode = Math.max(1, Number(parsedUrl.searchParams.get('episode') || 1));
  const titleRu = (parsedUrl.searchParams.get('titleRu') || '').trim();
  const titleEn = (parsedUrl.searchParams.get('titleEn') || '').trim();
  const titleRomaji = (parsedUrl.searchParams.get('titleRomaji') || '').trim();
  const yearParam = Number(parsedUrl.searchParams.get('year') || 0);
  const year = yearParam > 1900 ? yearParam : null;

  const options = await buildRuVoiceOptionsNode({ malId, episode, titleRu, titleEn, titleRomaji, year });
  sendJson(res, 200, { options });
}

const episodeMetaCacheNode = new Map();
const EPISODE_META_TTL_MS = 30 * 60 * 1000;

function toIsoDateFromUnixSecNode(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const d = new Date(sec * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function addDaysIsoNode(isoDate, days) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function parseFillerRangesNode(raw) {
  const clean = String(raw || '').replace(/<[^>]+>/g, '').trim();
  if (!clean) return [];
  const out = new Set();
  for (const part of clean.split(',')) {
    const p = part.trim();
    const rm = p.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (rm) {
      const a = Number(rm[1]);
      const b = Number(rm[2]);
      if (a > 0 && b >= a && b - a <= 500) {
        for (let i = a; i <= b; i++) out.add(i);
      }
      continue;
    }
    const n = Number(p);
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return Array.from(out).sort((a, b) => a - b);
}

function slugifyForAflNode(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function fetchFillerEpisodesNode(titleEn, titleRomaji) {
  const rawTitles = [titleEn || '', titleRomaji || ''].filter(Boolean);
  const slugs = [];
  const pushSlug = (s) => {
    const sl = slugifyForAflNode(s);
    if (sl && sl.length >= 2 && !slugs.includes(sl)) slugs.push(sl);
  };
  for (const t of rawTitles) {
    pushSlug(t);
    if (t.includes(':')) pushSlug(t.split(':')[0]);
    const noSeason = t.replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s*season)\b/gi, '').trim();
    if (noSeason && noSeason !== t) pushSlug(noSeason);
  }
  for (const slug of slugs.slice(0, 3)) {
    try {
      const r = await fetch(`https://www.animefillerlist.com/shows/${encodeURIComponent(slug)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0' },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) continue;
      const html = await r.text();
      const m = html.match(
        /<div[^>]*class="filler"[^>]*>[\s\S]*?<span[^>]*class="[^"]*\bEpisodes\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i
      );
      if (m && m[1]) {
        const parsed = parseFillerRangesNode(m[1]);
        if (parsed.length > 0) return parsed;
      }
      if (/class="[^"]*EpisodeList/i.test(html)) return [];
    } catch {}
  }
  return [];
}

async function translateTitlesBatchNode(titles) {
  if (!titles.length) return [];
  const out = [...titles];
  const CHUNK = 30;
  const tasks = [];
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
          const r = await fetch(
            `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ru&dt=t&q=${encodeURIComponent(joined)}`,
            { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2800) }
          );
          if (!r.ok) return;
          const j = await r.json();
          const fullText = Array.isArray(j?.[0])
            ? j[0].map((seg) => (seg && seg[0] ? String(seg[0]) : '')).join('')
            : '';
          const lines = fullText.split('\n');
          if (lines.length === slice.length) {
            for (let k = 0; k < slice.length; k++) {
              const translated = String(lines[k] || '').trim();
              if (translated) out[startIdx + k] = translated;
            }
          }
        } catch {}
      })()
    );
  }
  await Promise.all(tasks);
  return out;
}

async function handleEpisodeMeta(res, parsedUrl) {
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  const titleEn = (parsedUrl.searchParams.get('titleEn') || '').trim();
  const titleRomaji = (parsedUrl.searchParams.get('titleRomaji') || '').trim();
  const totalEpisodesParam = Math.max(0, Number(parsedUrl.searchParams.get('totalEpisodes') || 0));
  if (!malId) {
    sendJson(res, 200, { malId: '', totalPlanned: 0, episodes: [], fillerEpisodes: [] });
    return;
  }
  const cached = episodeMetaCacheNode.get(malId);
  if (cached && Date.now() - cached.ts < EPISODE_META_TTL_MS) {
    sendJson(res, 200, cached.data);
    return;
  }

  const numericMal = Number(malId);
  const aniZipPromise = fetch(`https://api.ani.zip/mappings?mal_id=${encodeURIComponent(malId)}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(5000),
  })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  const aniListQuery =
    'query($idMal:Int){Media(idMal:$idMal,type:ANIME){episodes status nextAiringEpisode{episode airingAt} airingSchedule(perPage:50){nodes{episode airingAt}}}}';
  const aniListPromise =
    Number.isInteger(numericMal) && numericMal > 0
      ? fetch('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: aniListQuery, variables: { idMal: numericMal } }),
          signal: AbortSignal.timeout(5000),
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
      : Promise.resolve(null);

  const fillerPromise = fetchFillerEpisodesNode(titleEn, titleRomaji);

  const [aniZipJson, aniListJson, fillerEpisodes] = await Promise.all([
    aniZipPromise,
    aniListPromise,
    fillerPromise,
  ]);

  const fillerSet = new Set(fillerEpisodes);
  const byEp = new Map();
  let maxAniZipEp = 0;

  const rawEps = aniZipJson?.episodes;
  if (rawEps && typeof rawEps === 'object') {
    for (const [key, val] of Object.entries(rawEps)) {
      if (!/^\d+$/.test(key)) continue;
      const epNum = Number(key);
      if (!Number.isInteger(epNum) || epNum <= 0) continue;
      if (epNum > maxAniZipEp) maxAniZipEp = epNum;
      const tObj = val?.title || {};
      const titleRu = typeof tObj.ru === 'string' ? tObj.ru.trim() : '';
      const epTitleEn =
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
        titleEn: epTitleEn,
        airDate,
        isFiller: fillerSet.has(epNum),
      });
    }
  }

  const media = aniListJson?.data?.Media;
  const anilistEpisodes = Number(media?.episodes || 0);
  const scheduleNodes = Array.isArray(media?.airingSchedule?.nodes)
    ? media.airingSchedule.nodes
    : [];

  let maxSchedEp = 0;
  let lastSchedDate = null;
  for (const node of scheduleNodes) {
    const epNum = Number(node?.episode || 0);
    if (!Number.isInteger(epNum) || epNum <= 0) continue;
    if (epNum > maxSchedEp) maxSchedEp = epNum;
    const d = toIsoDateFromUnixSecNode(Number(node?.airingAt || 0));
    if (d) lastSchedDate = d;
    const prev = byEp.get(epNum);
    if (prev) {
      if (d) prev.airDate = d;
    } else {
      byEp.set(epNum, { episode: epNum, titleRu: '', titleEn: '', airDate: d, isFiller: fillerSet.has(epNum) });
    }
  }

  if (media?.nextAiringEpisode?.episode) {
    const nEp = Number(media.nextAiringEpisode.episode);
    const nDate = toIsoDateFromUnixSecNode(Number(media.nextAiringEpisode.airingAt || 0));
    if (nEp > 0 && nDate) {
      if (nEp > maxSchedEp) maxSchedEp = nEp;
      lastSchedDate = nDate;
      const prev = byEp.get(nEp);
      if (prev) {
        if (!prev.airDate) prev.airDate = nDate;
      } else {
        byEp.set(nEp, { episode: nEp, titleRu: '', titleEn: '', airDate: nDate, isFiller: fillerSet.has(nEp) });
      }
    }
  }

  const totalPlanned = Math.max(totalEpisodesParam, anilistEpisodes, maxAniZipEp, maxSchedEp);

  if (totalPlanned > maxSchedEp && totalPlanned <= 60 && lastSchedDate) {
    const anchorEp = maxSchedEp > 0 ? maxSchedEp : 1;
    for (let epNum = anchorEp + 1; epNum <= totalPlanned; epNum++) {
      const prev = byEp.get(epNum);
      if (prev?.airDate) continue;
      const proj = addDaysIsoNode(lastSchedDate, (epNum - anchorEp) * 7);
      if (prev) prev.airDate = proj;
      else byEp.set(epNum, { episode: epNum, titleRu: '', titleEn: '', airDate: proj, isFiller: fillerSet.has(epNum) });
    }
  }

  const episodes = Array.from(byEp.values())
    .map((e) => ({ ...e, isFiller: fillerSet.has(e.episode) }))
    .sort((a, b) => a.episode - b.episode);

  const missingIndices = [];
  const toTranslate = [];
  episodes.forEach((ep, idx) => {
    if (!ep.titleRu && ep.titleEn && toTranslate.length < 100) {
      missingIndices.push(idx);
      toTranslate.push(ep.titleEn);
    }
  });
  if (toTranslate.length > 0) {
    const translated = await translateTitlesBatchNode(toTranslate);
    for (let k = 0; k < missingIndices.length; k++) {
      const t = translated[k];
      if (t && t !== toTranslate[k]) {
        episodes[missingIndices[k]].titleRu = t;
      }
    }
  }

  const data = { malId, totalPlanned, episodes, fillerEpisodes };
  episodeMetaCacheNode.set(malId, { ts: Date.now(), data });
  sendJson(res, 200, data);
}

async function resolveKodikEmbedVariantsNode(rawEmbedUrl) {
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  let embedUrl = String(rawEmbedUrl || '').trim();
  if (!embedUrl) return { error: 'Missing embedUrl', status: 400, variants: [] };
  if (embedUrl.startsWith('//')) embedUrl = `https:${embedUrl}`;
  if (!/^https?:\/\//i.test(embedUrl)) {
    return { error: 'Invalid embedUrl', status: 400, variants: [] };
  }

  const htmlRes = await fetch(embedUrl, {
    headers: { Referer: 'https://old.yummyani.me/', 'User-Agent': ua },
    redirect: 'follow',
    signal: AbortSignal.timeout(8000),
  });
  if (!htmlRes.ok) {
    return { error: `Kodik embed HTTP ${htmlRes.status}`, status: 502, variants: [] };
  }
  const finalUrl = htmlRes.url || embedUrl;
  const html = await htmlRes.text();
  const upMatch = html.match(/urlParams\s*=\s*'([^']+)'/);
  const typeMatch = html.match(/(?:vInfo|videoInfo)\.type\s*=\s*['"]([^'"]+)['"]/);
  const hashMatch = html.match(/(?:vInfo|videoInfo)\.hash\s*=\s*['"]([^'"]+)['"]/);
  const idMatch = html.match(/(?:vInfo|videoInfo)\.id\s*=\s*['"]([^'"]+)['"]/);
  if (!upMatch || !typeMatch || !hashMatch || !idMatch) {
    return { error: 'Kodik player metadata not found', status: 404, variants: [] };
  }

  const up = JSON.parse(upMatch[1]);
  let embedOrigin = 'https://kodikplayer.com';
  try {
    embedOrigin = new URL(finalUrl).origin;
  } catch {}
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

  const postToEndpoint = async (endpoint) => {
    const ftorRes = await fetch(`${embedOrigin}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Referer: finalUrl,
        Origin: embedOrigin,
        'User-Agent': ua,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!ftorRes.ok) return { ok: false, status: ftorRes.status, ftor: null };
    const txt = await ftorRes.text();
    if (!txt || txt.trim().charAt(0) !== '{') return { ok: false, status: ftorRes.status, ftor: null };
    return { ok: true, status: ftorRes.status, ftor: JSON.parse(txt) };
  };

  let resObj = await postToEndpoint('/ftor');
  if (!resObj.ok) {
    try {
      const scriptMatch = html.match(/src=["']([^"']*app\.player[^"']*\.js[^"']*)["']/i);
      if (scriptMatch) {
        const sUrl = new URL(scriptMatch[1], finalUrl).href;
        const sTxt = await (await fetch(sUrl, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(5000) })).text();
        const epMatch = sTxt.match(/type:\s*["']POST["']\s*,\s*url:\s*atob\(["']([^"']+)["']\)/);
        if (epMatch) {
          const dynEp = Buffer.from(epMatch[1], 'base64').toString('utf8');
          if (dynEp && dynEp.startsWith('/') && dynEp !== '/ftor') {
            resObj = await postToEndpoint(dynEp);
          }
        }
      }
    } catch {}
  }

  if (!resObj.ok || !resObj.ftor) {
    return { error: `Kodik /ftor HTTP ${resObj.status || 502}`, status: 502, variants: [] };
  }
  const links = resObj.ftor?.links || {};
  const variants = [];
  for (const qKey of ['1080', '720', '480', '360', '240', '144']) {
    const enc = links?.[qKey]?.[0]?.src;
    if (typeof enc === 'string' && enc.trim()) {
      const decoded = decodeKodikSrcNode(enc.trim());
      if (decoded) {
        variants.push({
          quality: `${qKey}p`,
          height: Number(qKey),
          url: decoded,
          type: 'hls',
        });
      }
    }
  }
  if (variants.length > 0) {
    return { error: null, status: 200, variants };
  }
  return { error: 'No playable HLS stream found in Kodik response', status: 404, variants: [] };
}

async function fetchHlsDurationSecNode(m3u8Url) {
  if (!m3u8Url || !/^https?:\/\//i.test(m3u8Url)) return 0;
  const cached = hlsDurationCacheNode.get(m3u8Url);
  if (cached && Date.now() - cached.ts < HLS_DUR_CACHE_TTL_MS) return cached.dur;
  try {
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
    const r = await fetch(m3u8Url, {
      headers: { 'User-Agent': ua },
      signal: AbortSignal.timeout(4500),
    });
    if (!r.ok) return 0;
    let txt = await r.text();
    if (txt.includes('#EXT-X-STREAM-INF')) {
      const subLine = txt
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => Boolean(l) && !l.startsWith('#'));
      if (!subLine) return 0;
      const subUrl = new URL(subLine, m3u8Url).href;
      const r2 = await fetch(subUrl, {
        headers: { 'User-Agent': ua },
        signal: AbortSignal.timeout(4500),
      });
      if (!r2.ok) return 0;
      txt = await r2.text();
    }
    let total = 0;
    const re = /#EXTINF:([\d.]+)/g;
    let m;
    while ((m = re.exec(txt)) !== null) {
      const v = parseFloat(m[1]);
      if (Number.isFinite(v) && v > 0) total += v;
    }
    const rounded = Math.round(total);
    if (rounded > 0) {
      hlsDurationCacheNode.set(m3u8Url, { ts: Date.now(), dur: rounded });
    }
    return rounded;
  } catch {
    return 0;
  }
}

async function handleRuVoiceCensorshipCheck(res, parsedUrl, serverBaseUrl) {
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  const episode = Math.max(1, Number(parsedUrl.searchParams.get('episode') || 1));
  const titleRu = (parsedUrl.searchParams.get('titleRu') || '').trim();
  const titleEn = (parsedUrl.searchParams.get('titleEn') || '').trim();
  const titleRomaji = (parsedUrl.searchParams.get('titleRomaji') || '').trim();
  const yearParam = Number(parsedUrl.searchParams.get('year') || 0);
  const year = yearParam > 1900 ? yearParam : null;

  if (!malId) {
    sendJson(res, 200, { uncutDurationSec: 0, durationsByOptionId: {}, uncutDubOptionId: null });
    return;
  }

  const options = await buildRuVoiceOptionsNode({ malId, episode, titleRu, titleEn, titleRomaji, year });
  const hasPlayableDirect = (o) =>
    Boolean(o.embedUrl) || (Array.isArray(o.directVariants) && o.directVariants.length > 0);

  const refOpts = [];
  const jpRef =
    options.find((o) => o.isOriginalJp && o.jpSourceKind === 'kodik_sub' && hasPlayableDirect(o)) ||
    options.find((o) => o.isOriginalJp && o.jpSourceKind === 'cvh' && hasPlayableDirect(o));
  if (jpRef) refOpts.push(jpRef);

  const fanRef = options.find(
    (o) =>
      !o.isOriginalJp &&
      !o.isDub &&
      hasPlayableDirect(o) &&
      !/anilibria|анилибрия|aniliberty/i.test(`${o.studio} ${o.rawDubbing}`) &&
      /dream\s*cast|anidub|\bjam\b|animevost|animaunt|fumodub/i.test(`${o.studio} ${o.rawDubbing}`)
  );
  if (fanRef && !refOpts.some((x) => x.id === fanRef.id)) refOpts.push(fanRef);

  const dubOpts = options
    .filter((o) => !o.isOriginalJp && o.isDub && hasPlayableDirect(o))
    .slice(0, 4);

  const targets = [];
  for (const o of [...refOpts, ...dubOpts]) {
    if (!targets.some((x) => x.id === o.id)) targets.push(o);
  }
  const capped = targets.slice(0, 6);

  const measureOption = async (opt) => {
    try {
      const emb = String(opt.embedUrl || '').trim();
      if (emb && hlsDurationCacheNode.has(`opt:${emb}`)) {
        const c = hlsDurationCacheNode.get(`opt:${emb}`);
        if (Date.now() - c.ts < HLS_DUR_CACHE_TTL_MS) return c.dur;
      }
      let m3u8Url = '';
      if (Array.isArray(opt.directVariants) && opt.directVariants.length > 0) {
        m3u8Url = opt.directVariants[0].url;
      } else if (emb.startsWith('direct:')) {
        m3u8Url = emb.slice('direct:'.length);
      } else if (emb.startsWith('cvh:')) {
        const vkId = emb.slice('cvh:'.length).trim();
        const cvhVars = await resolveCvhStreamVariantsNode(vkId, serverBaseUrl);
        const raw = cvhVars.find((v) => v.type === 'hls');
        if (raw?.url) {
          try {
            const pu = new URL(raw.url);
            const orig = pu.searchParams.get('url');
            m3u8Url = orig || raw.url;
          } catch {
            m3u8Url = raw.url;
          }
        }
      } else if (/^(?:https?:)?\/\//i.test(emb)) {
        const kodik = await resolveKodikEmbedVariantsNode(emb);
        const pick = kodik.variants[kodik.variants.length - 1] || kodik.variants[0];
        if (pick?.url) m3u8Url = pick.url;
      }
      if (!m3u8Url) return 0;
      const dur = await fetchHlsDurationSecNode(m3u8Url);
      if (dur > 60 && emb) {
        hlsDurationCacheNode.set(`opt:${emb}`, { ts: Date.now(), dur });
      }
      return dur;
    } catch {
      return 0;
    }
  };

  const durationsByOptionId = {};
  await Promise.all(
    capped.map(async (opt) => {
      const d = await measureOption(opt);
      if (d > 60) durationsByOptionId[opt.id] = d;
    })
  );

  const jpDur = jpRef ? (durationsByOptionId[jpRef.id] || 0) : 0;
  const fanDur = fanRef ? (durationsByOptionId[fanRef.id] || 0) : 0;
  const uncutDurationSec = jpDur > 300 ? jpDur : (fanDur > 300 ? fanDur : 0);

  let uncutDubOptionId = null;
  if (uncutDurationSec >= 600) {
    const sortedDubs = [...dubOpts].sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));
    const fullDub = sortedDubs.find((o) => {
      const d = durationsByOptionId[o.id] || 0;
      return d >= uncutDurationSec - 5;
    });
    if (fullDub) uncutDubOptionId = fullDub.id;
  }

  sendJson(res, 200, { uncutDurationSec, durationsByOptionId, uncutDubOptionId });
}

async function handleRuVoiceStream(res, parsedUrl, serverBaseUrl) {
  let embedUrl = (parsedUrl.searchParams.get('embedUrl') || '').trim();
  const fallbackEmbedUrl = (parsedUrl.searchParams.get('fallbackEmbedUrl') || '').trim();
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  const episode = Number(parsedUrl.searchParams.get('episode') || 0);
  const translation = (parsedUrl.searchParams.get('translation') || '').trim();
  const animeonToken = (parsedUrl.searchParams.get('animeonToken') || '').trim();

  if (!embedUrl) {
    sendJson(res, 400, { error: 'Missing embedUrl' });
    return;
  }
  if (embedUrl.startsWith('cvh:')) {
    const vkId = embedUrl.slice('cvh:'.length).trim();
    const cvhVariants = await resolveCvhStreamVariantsNode(vkId, serverBaseUrl);
    if (cvhVariants.length > 0) {
      sendJson(res, 200, {
        url: cvhVariants[0].url,
        quality: cvhVariants[0].quality,
        variants: cvhVariants,
      });
      return;
    }
    if (fallbackEmbedUrl) {
      embedUrl = fallbackEmbedUrl;
    } else {
      sendJson(res, 404, { error: 'CVH stream unavailable' });
      return;
    }
  }
  if (embedUrl.startsWith('direct:')) {
    const directUrl = embedUrl.slice('direct:'.length);
    const height = /1080/i.test(directUrl) ? 1080 : /480/i.test(directUrl) ? 480 : 720;
    const quality = `${height}p`;
    sendJson(res, 200, {
      url: directUrl,
      quality,
      variants: [{ quality, height, url: directUrl, type: 'hls' }],
    });
    return;
  }
  if (embedUrl.startsWith('//')) embedUrl = `https:${embedUrl}`;
  if (!/^https?:\/\//i.test(embedUrl)) {
    sendJson(res, 400, { error: 'Invalid embedUrl' });
    return;
  }

  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36';

  // Optional authorized AnimeOn 2.0 1080p resolver (only if user provided their own account token)
  if (animeonToken && malId && episode > 0 && translation) {
    try {
      const aoRes = await fetch('https://animeon.cc/api/stream/resolve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${animeonToken}`,
          Origin: 'https://animeon.cc',
          Referer: `https://animeon.cc/anime/${encodeURIComponent(malId)}`,
          'User-Agent': ua,
        },
        body: JSON.stringify({
          link: embedUrl,
          fresh: false,
          anime_id: malId,
          episode,
          translation,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (aoRes.ok) {
        const aoJson = await aoRes.json();
        const rawUrl = aoJson?.hls_url || aoJson?.file_url || '';
        if (rawUrl && typeof rawUrl === 'string') {
          const qNum = parseInt(String(aoJson?.quality || '1080'), 10) || 1080;
          const variants = [];
          if (Array.isArray(aoJson?.available_qualities) && aoJson.available_qualities.length > 0 && aoJson?.hls_url) {
            variants.push({ quality: `${qNum}p`, height: qNum, url: aoJson.hls_url, type: 'hls' });
          } else {
            variants.push({ quality: `${qNum}p`, height: qNum, url: rawUrl, type: 'hls' });
          }
          sendJson(res, 200, {
            url: variants[0].url,
            quality: variants[0].quality,
            variants,
          });
          return;
        }
      }
    } catch {
      // Fall back cleanly to Kodik /ftor
    }
  }

  const kodikRes = await resolveKodikEmbedVariantsNode(embedUrl);
  if (kodikRes.variants.length > 0) {
    sendJson(res, 200, {
      url: kodikRes.variants[0].url,
      quality: kodikRes.variants[0].quality,
      variants: kodikRes.variants,
    });
    return;
  }
  sendJson(res, kodikRes.status || 404, { error: kodikRes.error || 'No playable HLS stream found in Kodik response' });
}

async function handleYummyAnimeResolve(res, parsedUrl) {
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  const episode = Math.max(1, Number(parsedUrl.searchParams.get('episode') || 1));
  const titleRu = (parsedUrl.searchParams.get('titleRu') || '').trim();
  const titleEn = (parsedUrl.searchParams.get('titleEn') || '').trim();
  const titleRomaji = (parsedUrl.searchParams.get('titleRomaji') || '').trim();

  const queries = [titleRu, titleEn, titleRomaji].filter((q, i, a) => q && a.indexOf(q) === i);
  let matchedAnime = null;

  for (const q of queries) {
    try {
      const sRes = await fetch(`https://api.yani.tv/search?q=${encodeURIComponent(q)}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' },
        signal: AbortSignal.timeout(7000),
      });
      if (!sRes.ok) continue;
      const sJson = await sRes.json();
      const list = Array.isArray(sJson?.response) ? sJson.response : [];
      if (list.length === 0) continue;

      if (malId) {
        const byMal = list.find(
          (item) => String(item?.remote_ids?.myanimelist_id || '') === malId
        );
        if (byMal) {
          matchedAnime = byMal;
          break;
        }
      }
      if (!matchedAnime) {
        matchedAnime = list[0];
        break;
      }
    } catch {
      // Try next query
    }
  }

  if (!matchedAnime?.anime_id) {
    sendJson(res, 200, { players: [] });
    return;
  }

  try {
    const vRes = await fetch(
      `https://api.yani.tv/anime/${encodeURIComponent(String(matchedAnime.anime_id))}/videos`,
      {
        headers: { Accept: 'application/json', 'User-Agent': 'AniFlow/1.0' },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!vRes.ok) {
      sendJson(res, 200, { players: [] });
      return;
    }
    const vJson = await vRes.json();
    const videos = Array.isArray(vJson?.response) ? vJson.response : [];
    const subVideos = videos
      .filter(
        (v) =>
          v &&
          String(v.number) === String(episode) &&
          typeof v.iframe_url === 'string' &&
          v.iframe_url &&
          /субтитр|\bsub\b/i.test(String(v.data?.dubbing || ''))
      )
      .sort((a, b) => {
        const scoreP = (x) => {
          const p = String(x.data?.player || '').toLowerCase();
          if (p.includes('kodik')) return 30;
          if (p.includes('cvh')) return 20;
          if (p.includes('alloha')) return 10;
          return 5;
        };
        return scoreP(b) - scoreP(a);
      })
      .map((v) => ({
        id: String(v.video_id || Math.random()),
        player: String(v.data?.player || 'Плеер'),
        dubbing: String(v.data?.dubbing || 'Субтитры'),
        embedUrl: v.iframe_url.startsWith('//') ? `https:${v.iframe_url}` : v.iframe_url,
      }));

    sendJson(res, 200, {
      animeTitle: matchedAnime.title || titleRu || titleEn,
      players: subVideos,
    });
  } catch {
    sendJson(res, 200, { players: [] });
  }
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const baseUrl = getBaseUrl(req);
  const parsedUrl = new URL(req.url || '/', baseUrl);
  const pathname = parsedUrl.pathname;

  if (pathname === '/api/proxy') {
    try {
      await handleProxyRequest(req, res, parsedUrl, baseUrl);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 502, { error: err.message || 'Proxy error' });
    }
    return;
  }

  if (pathname === '/api/anikoto/resolve') {
    try {
      await handleAnikotoResolve(res, parsedUrl, baseUrl);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 502, { error: err.message || 'Anikoto resolve error' });
    }
    return;
  }

  if (pathname === '/api/subtitles/search') {
    try {
      await handleSubtitleSearch(res, parsedUrl, baseUrl);
    } catch {
      if (!res.headersSent) sendJson(res, 200, { results: [] });
    }
    return;
  }

  if (pathname === '/api/subtitles/download') {
    try {
      await handleSubtitleDownload(res, parsedUrl);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 502, { error: err.message || 'Subtitle download error' });
    }
    return;
  }

  if (pathname === '/api/subtitles/translate' && req.method === 'POST') {
    try {
      await handleSubtitleTranslate(req, res);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 502, { error: err.message || 'Translate error' });
    }
    return;
  }

  if (pathname === '/api/yummyanime/resolve') {
    try {
      await handleYummyAnimeResolve(res, parsedUrl);
    } catch {
      if (!res.headersSent) sendJson(res, 200, { players: [] });
    }
    return;
  }

  if (pathname === '/api/animeon/info') {
    try {
      await handleAnimeOnInfo(res, parsedUrl);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 200, { franchiseNodes: [], hasSelfHosted: false, animeUrl: '', subEmbeds: [] });
      }
    }
    return;
  }

  if (pathname === '/api/ru-voice/list') {
    try {
      await handleRuVoiceList(res, parsedUrl);
    } catch {
      if (!res.headersSent) sendJson(res, 200, { options: [] });
    }
    return;
  }

  if (pathname === '/api/ru-voice/censorship-check') {
    try {
      await handleRuVoiceCensorshipCheck(res, parsedUrl, baseUrl);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 200, { uncutDurationSec: 0, durationsByOptionId: {}, uncutDubOptionId: null });
      }
    }
    return;
  }

const animeThemesCacheNode = new Map();
const ymTrackCacheNode = new Map();

function decodeHtmlEntitiesNode(raw) {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function parseMalEpRangesNode(raw) {
  const m = String(raw || '').match(/eps?\s*([0-9,\s\-–]+)/i);
  if (!m) return [];
  const out = [];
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

async function handleAnimeThemes(res, parsedUrl) {
  const malId = (parsedUrl.searchParams.get('malId') || '').trim();
  if (!/^\d+$/.test(malId)) {
    sendJson(res, 200, { items: [] });
    return;
  }
  const cached = animeThemesCacheNode.get(malId);
  if (cached && cached.items.length > 0 && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
    sendJson(res, 200, { items: cached.items });
    return;
  }
  const r = await fetch(`https://myanimelist.net/anime/${encodeURIComponent(malId)}`, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) {
    sendJson(res, 200, { items: [] });
    return;
  }
  const html = await r.text();
  const parseBlock = (blockHtml, type) => {
    const out = [];
    const seen = new Set();
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let m;
    let idx = 0;
    while ((m = rowRe.exec(blockHtml)) !== null) {
      const row = m[1];
      if (row.includes('oped-popup-button')) continue;

      let title = '';
      let artist = '';
      let spotifyUrl = '';

      const titleM = row.match(/class="theme-song-title"[^>]*>([\s\S]*?)<\/span>/i);
      if (titleM) {
        title = decodeHtmlEntitiesNode(titleM[1].replace(/<[^>]+>/g, ''));
      }

      const artistM = row.match(/class="theme-song-artist"[^>]*>([\s\S]*?)<\/span>/i);
      if (!title && artistM && artistM.index !== undefined) {
        const spanStart = row.lastIndexOf('<span', artistM.index);
        const beforeArtist = row.slice(0, spanStart >= 0 ? spanStart : artistM.index);
        const cleanedBefore = beforeArtist
          .replace(/<span[^>]*class="theme-song-index"[^>]*>[\s\S]*?<\/span>/gi, ' ')
          .replace(/<[^>]+>/g, ' ');
        const textBefore = decodeHtmlEntitiesNode(cleanedBefore)
          .replace(/^\s*\d+\s*:\s*/, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (textBefore) title = textBefore;
      }

      if (artistM) {
        artist = decodeHtmlEntitiesNode(artistM[1].replace(/<[^>]+>/g, ''))
          .replace(/^by\s+/i, '')
          .replace(/\s*\(eps?[^)]*\)\s*$/i, '')
          .trim();
      }

      if (!title) {
        const popupM = row.match(
          /openMusicLinkPopup\(\s*'[^']*'\s*,\s*'((?:\\'|[^'])*)'\s*,\s*'((?:\\'|[^'])*)'(?:\s*,\s*'([^']*)')?\s*\)/i
        );
        if (popupM) {
          title = decodeHtmlEntitiesNode(popupM[1].replace(/\\'/g, "'"));
          if (!artist) artist = decodeHtmlEntitiesNode(popupM[2].replace(/\\'/g, "'"));
          if (popupM[3]) spotifyUrl = `https://open.spotify.com/track/${popupM[3]}`;
        }
      }

      title = title.replace(/^[""«»]+|[""«»]+$/g, '').trim();
      if (!title) continue;

      const epM = row.match(/class="theme-song-episode"[^>]*>([\s\S]*?)<\/span>/i);
      const epRanges = epM
        ? parseMalEpRangesNode(epM[1].replace(/<[^>]+>/g, ''))
        : parseMalEpRangesNode(row.replace(/<[^>]+>/g, ' '));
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
        ...(spotifyUrl ? { spotifyUrl } : {}),
      });
    }
    return out;
  };
  const opStart = html.indexOf('js-theme-songs opnening');
  const edStart = html.indexOf('js-theme-songs ending');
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
  const items = [
    ...(opBlock ? parseBlock(opBlock, 'op') : []),
    ...(edBlock ? parseBlock(edBlock, 'ed') : []),
  ];
  if (items.length > 0) {
    animeThemesCacheNode.set(malId, { ts: Date.now(), items });
  }
  sendJson(res, 200, { items });
}

const CJK_MUSIC_RE_NODE = /[\u3040-\u30ff\u3400-\u9fff]/;
const TITLE_META_PAREN_RE_NODE = /^(?:tv\s*size|short\s*ver|full\s*ver|acoustic|instrumental|off\s*vocal|ver\.?|version|feat\.?|ft\.?|ep\b|eps\b|remix|live|movie\s*ver|op\b|ed\b)/i;
const BAD_COVER_RE_NODE = /\b(?:karaoke|instrumental|off\s*vocal|8[\s-]*bit|chiptune|lullaby|music\s*box|piano\s*(?:cover|ver|version)|guitar\s*cover|violin\s*cover|acoustic\s*cover|cover\s*version|nightcore|slowed|speed\s*up|sped\s*up|reverb|tribute|ringtone|lofi|lo-fi|phonk|eurobeat|a\s*cappella|acapella|mashup|rus\s*cover|eng\s*cover|russian|opening\s*theme|ending\s*theme|anime\s*themes?|utattemita|cover\s*collection|geek\s*music|miura\s*jam|sati\s*akura|coded\s*channel|fonzi\s*m|animenz|ru's\s*piano|leeshaw|synthesia|shinitai|rachel\s*gardner|jackie-o|radiotapok|halcyonmusic|theishter|ama\s*lee|amalee|leeandlie|selphius|studio\s*yuraki|natewantstobattle|jonathan\s*young|pellek|raon|will\s*stetson|caleb\s*hyles|richaad|shania\s*yan)\b|(?:\b|[\s([\-–])(?:cover|кавер|перепевка|на\s*русском|акустика|пианино|караоке|минус|оркестр)(?:\b|[\s)\]\-–,.])/i;

function normMusicMatchNode(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-z0-9а-я\u3040-\u30ff\u3400-\u9fff]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTitleVariantsNode(rawTitle) {
  const src = String(rawTitle || '').trim();
  const inners = [];
  const parenRe = /\(([^)]+)\)/g;
  let m;
  while ((m = parenRe.exec(src)) !== null) {
    const inner = m[1].trim();
    if (!inner || TITLE_META_PAREN_RE_NODE.test(inner)) continue;
    inners.push(inner);
  }
  const outer = src.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const outerIsCjk = CJK_MUSIC_RE_NODE.test(outer) && !/[a-z]/i.test(outer);
  const cjkInner = inners.find((s) => CJK_MUSIC_RE_NODE.test(s)) || '';
  const latinInner = inners.find((s) => /[a-z]/i.test(s) && !TITLE_META_PAREN_RE_NODE.test(s)) || '';

  const latin = outerIsCjk ? (latinInner || outer) : (outer || latinInner);
  const jp = outerIsCjk ? outer : cjkInner;

  const variants = [];
  const push = (s) => {
    const norm = normMusicMatchNode(s);
    if (norm && !variants.includes(norm)) variants.push(norm);
  };
  push(outer);
  for (const inn of inners) push(inn);
  push(latin);
  push(jp);

  return { latin: latin.trim(), jp: jp.trim(), variants };
}

function extractArtistVariantsNode(rawArtist) {
  const src = String(rawArtist || '').replace(/^by\s+/i, '').trim();
  const cvMatches = [];
  const cvRe = /\(\s*(?:CV|cv|CV\.|Vo\.?|Voice)\s*[:：]\s*([^)]+)\)/gi;
  let m;
  while ((m = cvRe.exec(src)) !== null) {
    if (m[1] && m[1].trim()) cvMatches.push(m[1].trim());
  }
  const isCharacterCv = cvMatches.length > 0;

  const otherInners = [];
  const parenRe = /\(([^)]+)\)/g;
  while ((m = parenRe.exec(src)) !== null) {
    const inn = m[1].trim();
    if (!inn || /^(?:CV|Vo\.?|Voice)\s*[:：]/i.test(inn)) continue;
    otherInners.push(inn);
  }

  const baseNoParens = src.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const splitArtists = (s) =>
    s
      .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\s+x\s+|×)\s*/i)
      .map((p) => p.trim())
      .filter(Boolean);

  const cvParts = cvMatches.flatMap(splitArtists);
  const baseParts = splitArtists(baseNoParens);
  const innerParts = otherInners.flatMap(splitArtists);
  const primaryArtist = (cvParts[0] || baseParts[0] || baseNoParens || src).trim();

  const variants = [];
  const push = (s) => {
    const norm = normMusicMatchNode(s);
    if (norm && norm.length >= 2 && !variants.includes(norm)) variants.push(norm);
  };
  for (const p of cvParts) push(p);
  for (const p of baseParts) push(p);
  for (const p of innerParts) push(p);

  return { primaryArtist, isCharacterCv, variants };
}

function isBadCoverHitNode(hitTitle, hitVersion, hitArtists, hitAlbumTitle) {
  return BAD_COVER_RE_NODE.test(`${hitTitle} ${hitVersion} ${hitArtists.join(' ')} ${hitAlbumTitle}`);
}

function matchYmTitleVariantsNode(hitTitleRaw, ourVariants) {
  const hitTv = extractTitleVariantsNode(hitTitleRaw);
  let partialOk = false;
  for (const ov of ourVariants) {
    if (!ov) continue;
    const minSub = CJK_MUSIC_RE_NODE.test(ov) ? 2 : 3;
    for (const hv of hitTv.variants) {
      if (!hv) continue;
      if (hv === ov) return { ok: true, exact: true };
      if (ov.length >= minSub && hv.includes(ov)) partialOk = true;
      else if (hv.length >= minSub && ov.includes(hv)) partialOk = true;
    }
  }
  return { ok: partialOk, exact: false };
}

function matchYmArtistVariantsNode(hitArtistsRaw, ourVariants) {
  if (ourVariants.length === 0) return { ok: true, exact: false };
  const hitNorms = hitArtistsRaw.flatMap((a) => extractArtistVariantsNode(a).variants);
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

const ANIME_THEME_TITLE_NOISE_RE_NODE = /\b(?:opening|ending|theme|season|ost|anime)\b/i;
const ALT_VERSION_RE_NODE = /\b(?:tv\s*size|live|first\s*take|acoustic|remix|short|movie\s*ver)\b/i;

function scoreYmCandidateNode(hit, idx, tv, av, allowDifferentArtist) {
  const hitTitle = String(hit?.title || '');
  const hitVersion = String(hit?.version || '');
  const hitAlbum = String(hit?.albums?.[0]?.title || '');
  const hitArtists = Array.isArray(hit?.artists) ? hit.artists.map((a) => String(a?.name || '')) : [];
  const durationMs = Number(hit?.durationMs || 0);

  if (!hit?.id || !hitTitle) return -1;
  if (durationMs > 0 && durationMs < 60000) return -1;
  if (isBadCoverHitNode(hitTitle, hitVersion, hitArtists, hitAlbum)) return -1;

  const tm = matchYmTitleVariantsNode(hitTitle, tv.variants);
  if (!tm.ok) return -1;

  const am = matchYmArtistVariantsNode(hitArtists, av.variants);
  if (!am.ok && !allowDifferentArtist) return -1;
  if (!am.ok && allowDifferentArtist && !tm.exact) return -1;

  let score = 0;
  if (am.ok) score += am.exact ? 1200 : 900;
  if (tm.exact) score += 300;
  if (ANIME_THEME_TITLE_NOISE_RE_NODE.test(hitTitle) && !tv.variants.some((v) => ANIME_THEME_TITLE_NOISE_RE_NODE.test(v))) {
    score -= 250;
  }
  if (!hitVersion.trim()) score += 150;
  else if (ALT_VERSION_RE_NODE.test(hitVersion)) score -= 40;
  if (durationMs >= 150000) score += 80;
  score += Math.max(0, 20 - idx);
  return score;
}

async function handleYandexMusicCheck(res, parsedUrl) {
  const rawTitle = (parsedUrl.searchParams.get('title') || '').trim();
  const rawArtist = (parsedUrl.searchParams.get('artist') || '').trim();
  if (!rawTitle) {
    sendJson(res, 200, { found: false, url: null });
    return;
  }
  const tv = extractTitleVariantsNode(rawTitle);
  const av = extractArtistVariantsNode(rawArtist);
  const key = `${normMusicMatchNode(rawArtist)}|${normMusicMatchNode(rawTitle)}`;
  const cached = ymTrackCacheNode.get(key);
  if (cached) {
    const ttl = cached.found ? 12 * 60 * 60 * 1000 : 5 * 60 * 1000;
    if (Date.now() - cached.ts < ttl) {
      sendJson(res, 200, { found: cached.found, url: cached.url });
      return;
    }
  }

  const queries = [];
  const pushQ = (text, allowTitleOnly) => {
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
    if (qObj.allowTitleOnly && anyHitsSeen && !av.isCharacterCv) {
      break;
    }
    try {
      const qEnc = encodeURIComponent(qObj.text);
      const r = await fetch(`https://api.music.yandex.net/search?text=${qEnc}&type=track&page=0`, {
        headers: { 'User-Agent': 'Yandex-Music-API', Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) continue;
      const bodyTxt = await r.text();
      if (!bodyTxt || bodyTxt.trim().charAt(0) !== '{') continue;
      const j = JSON.parse(bodyTxt);
      const hits = Array.isArray(j?.result?.tracks?.results) ? j.result.tracks.results : [];
      if (hits.length > 0) anyHitsSeen = true;

      let bestHit = null;
      let bestScore = 0;
      const allowOtherArtist = Boolean(qObj.allowTitleOnly && av.isCharacterCv);
      for (let hIdx = 0; hIdx < hits.length; hIdx++) {
        const sc = scoreYmCandidateNode(hits[hIdx], hIdx, tv, av, allowOtherArtist);
        if (sc > bestScore) {
          bestScore = sc;
          bestHit = hits[hIdx];
        }
      }

      if (bestHit && bestHit.id) {
        const albumId = bestHit?.albums?.[0]?.id;
        const payload = {
          found: true,
          url: albumId
            ? `https://music.yandex.ru/album/${albumId}/track/${bestHit.id}`
            : `https://music.yandex.ru/search?text=${qEnc}`,
        };
        ymTrackCacheNode.set(key, { ts: Date.now(), ...payload });
        sendJson(res, 200, payload);
        return;
      }
    } catch {}
  }

  const payload = { found: false, url: null };
  ymTrackCacheNode.set(key, { ts: Date.now(), ...payload });
  sendJson(res, 200, payload);
}

  if (pathname === '/api/skip-times') {
    try {
      await handleSkipTimes(res, parsedUrl);
    } catch {
      if (!res.headersSent) sendJson(res, 200, { intervals: [] });
    }
    return;
  }

  if (pathname === '/api/anime-themes') {
    try {
      await handleAnimeThemes(res, parsedUrl);
    } catch {
      if (!res.headersSent) sendJson(res, 200, { items: [] });
    }
    return;
  }

  if (pathname === '/api/music/yandex-check') {
    try {
      await handleYandexMusicCheck(res, parsedUrl);
    } catch {
      if (!res.headersSent) sendJson(res, 200, { found: false, url: null });
    }
    return;
  }

  if (pathname === '/api/episode-meta') {
    try {
      await handleEpisodeMeta(res, parsedUrl);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 200, { malId: '', totalPlanned: 0, episodes: [], fillerEpisodes: [] });
      }
    }
    return;
  }

  if (pathname === '/api/ru-voice/stream') {
    try {
      await handleRuVoiceStream(res, parsedUrl, baseUrl);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 502, { error: err.message || 'RU voice resolve error' });
    }
    return;
  }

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
