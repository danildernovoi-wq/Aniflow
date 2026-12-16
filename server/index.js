const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

const ANIKOTO_DOMAIN = 'https://anikoto.cz';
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

function parseAnikotoSearchHtmlNode(html) {
  const candidates = [];
  const regex = /<a\b([^>]*\bclass="[^"]*\bname\b[^"]*\bd-title\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = regex.exec(html)) !== null) {
    const attrs = match[1];
    const titleEn = match[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
    const hrefMatch = attrs.match(/\bhref="([^"]+)"/i);
    if (!hrefMatch) continue;
    let rawHref = hrefMatch[1].trim();
    if (rawHref.startsWith('/')) rawHref = `${ANIKOTO_DOMAIN}${rawHref}`;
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

async function resolveAnikotoTrackNode(linkIds, type, epUrl, serverBaseUrl) {
  for (const linkId of linkIds) {
    try {
      const srvRes = await fetch(`${ANIKOTO_DOMAIN}/ajax/server?get=${encodeURIComponent(linkId)}`, {
        headers: { Referer: epUrl, 'X-Requested-With': 'XMLHttpRequest' },
      });
      if (!srvRes.ok) continue;
      const srvJson = await srvRes.json();
      const embedUrl = srvJson && srvJson.result && srvJson.result.url;
      if (!embedUrl || typeof embedUrl !== 'string') continue;

      const embedOrigin = new URL(embedUrl).origin;
      const embedHtmlRes = await fetch(embedUrl, { headers: { Referer: `${ANIKOTO_DOMAIN}/` } });
      if (!embedHtmlRes.ok) continue;
      const embedHtml = await embedHtmlRes.text();
      const idMatch = embedHtml.match(/id="megaplay-player"[\s\S]{0,400}?data-id="(\d+)"/i) || embedHtml.match(/data-id="(\d+)"/i);
      if (!idMatch) continue;

      const gsRes = await fetch(`${embedOrigin}/stream/getSources?id=${encodeURIComponent(idMatch[1])}`, {
        headers: { Referer: embedUrl, 'X-Requested-With': 'XMLHttpRequest' },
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

  const upHeaders = {
    Referer: referer,
    Origin: refOrigin,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
  };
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

  if (isM3u8 && upRes.ok) {
    const text = await upRes.text();
    res.off('close', onClientClose);
    const rewritten = text
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/gi, (_m, uriVal) => {
            const abs = new URL(uriVal, targetUrl).href;
            return `URI="${buildProxyUrlNode(serverBaseUrl, abs, referer)}"`;
          });
        }
        const abs = new URL(trimmed, targetUrl).href;
        return buildProxyUrlNode(serverBaseUrl, abs, referer);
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
  const titleEn = (parsedUrl.searchParams.get('titleEn') || '').trim();
  const titleRomaji = (parsedUrl.searchParams.get('titleRomaji') || '').trim();
  const titleRu = (parsedUrl.searchParams.get('titleRu') || '').trim();
  const year = (parsedUrl.searchParams.get('year') || '').trim();
  let baseUrl = (parsedUrl.searchParams.get('baseUrl') || '').trim();

  if (!baseUrl && malId && anikotoBaseCache.has(malId)) {
    baseUrl = anikotoBaseCache.get(malId);
  }

  if (!baseUrl) {
    const targets = [normalizeTitleNode(titleEn), normalizeTitleNode(titleRomaji)].filter(Boolean);
    const queries = [titleEn, titleRomaji, titleRu].filter((q, i, a) => q && a.indexOf(q) === i);
    for (const q of queries) {
      const sRes = await fetch(`${ANIKOTO_DOMAIN}/filter?keyword=${encodeURIComponent(q)}`, {
        headers: { Referer: `${ANIKOTO_DOMAIN}/` },
      });
      if (!sRes.ok) continue;
      const html = await sRes.text();
      const candidates = parseAnikotoSearchHtmlNode(html);
      const picked = pickBestCandidateNode(candidates, targets, year);
      if (picked) {
        baseUrl = picked;
        if (malId) anikotoBaseCache.set(malId, baseUrl);
        break;
      }
    }
  }

  if (!baseUrl) {
    sendJson(res, 404, { error: 'Anime not found on Anikoto' });
    return;
  }

  const epUrl = `${baseUrl.replace(/\/ep-\d+\/?$/i, '').replace(/\/+$/, '')}/ep-${episode}`;
  const epRes = await fetch(epUrl, { headers: { Referer: `${ANIKOTO_DOMAIN}/` } });
  if (!epRes.ok) {
    sendJson(res, 502, { error: `Failed to fetch episode page (${epRes.status})` });
    return;
  }
  const epHtml = await epRes.text();
  const dataIdMatch = epHtml.match(/id="watch-main"[\s\S]{0,300}?data-id="(\d+)"/i) || epHtml.match(/watch-wrap[^>]*data-id="(\d+)"/i);
  if (!dataIdMatch) {
    sendJson(res, 404, { error: 'Anikoto watch-main data-id not found' });
    return;
  }

  const listRes = await fetch(`${ANIKOTO_DOMAIN}/ajax/episode/list/${encodeURIComponent(dataIdMatch[1])}?vrf=`, {
    headers: { Referer: epUrl, 'X-Requested-With': 'XMLHttpRequest' },
  });
  const listJson = await listRes.json();
  const listHtml = String((listJson && listJson.result) || '');
  const epAnchorMatch =
    listHtml.match(new RegExp(`<a\\b[^>]*data-num="${episode}"[^>]*>`, 'i')) ||
    listHtml.match(new RegExp(`<a\\b[^>]*data-slug="${episode}"[^>]*>`, 'i'));
  const idsMatch = epAnchorMatch && epAnchorMatch[0].match(/data-ids="([^"]+)"/i);
  if (!idsMatch) {
    sendJson(res, 404, { error: `Episode ${episode} not found on Anikoto` });
    return;
  }

  const srvListRes = await fetch(`${ANIKOTO_DOMAIN}/ajax/server/list?servers=${encodeURIComponent(idsMatch[1])}`, {
    headers: { Referer: epUrl, 'X-Requested-With': 'XMLHttpRequest' },
  });
  const srvListJson = await srvListRes.json();
  const srvListHtml = String((srvListJson && srvListJson.result) || '');

  const [subRes, dubRes] = await Promise.all([
    resolveAnikotoTrackNode(extractLinkIdsNode(srvListHtml, 'sub'), 'sub', epUrl, serverBaseUrl),
    resolveAnikotoTrackNode(extractLinkIdsNode(srvListHtml, 'dub'), 'dub', epUrl, serverBaseUrl),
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
