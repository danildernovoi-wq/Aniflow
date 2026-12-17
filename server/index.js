const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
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
  const qualityParam = (parsedUrl.searchParams.get('quality') || '').trim().toLowerCase();

  if (isM3u8 && upRes.ok) {
    const text = await upRes.text();
    res.off('close', onClientClose);
    let sourceLines = text.split(/\r?\n/);

    if (qualityParam === '1080p' && /#EXT-X-STREAM-INF/i.test(text)) {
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
        variants.sort((a, b) => {
          const aIs1080 = a.height >= 1000 ? 1 : 0;
          const bIs1080 = b.height >= 1000 ? 1 : 0;
          if (aIs1080 !== bIs1080) return bIs1080 - aIs1080;
          if (b.height !== a.height) return b.height - a.height;
          return b.bandwidth - a.bandwidth;
        });
        sourceLines = [...headerLines, variants[0].infLine, variants[0].uriLine];
      }
    }

    const rewritten = sourceLines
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
  const translated = await translateLinesNode(lines);
  sendJson(res, 200, { translated });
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
