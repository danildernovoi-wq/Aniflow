import type { StreamKind } from '../types/anime';
import { detectStreamKind, normalizeEmbedUrl } from './streamUrl';

export interface ParsedPlaylistEpisode {
  episode: number;
  title?: string;
  url: string;
  streamKind: StreamKind;
  subtitleUrl?: string;
}

/**
 * Check if an .m3u8 content is actually a single-episode HLS stream (not a multi-episode playlist).
 */
export function isSingleHlsStreamManifest(content: string): boolean {
  return /#EXT-X-(?:TARGETDURATION|STREAM-INF|MEDIA-SEQUENCE|MAP)/i.test(content);
}

/**
 * Try extracting explicit episode number from an EXTINF title or line prefix, e.g.:
 * - "1: https://..."
 * - "Серия 12 - https://..."
 * - "Episode 05"
 */
function extractEpisodeNumberFromLabel(label: string): number | null {
  const clean = label.trim();
  const explicit =
    clean.match(/(?:серия|эпизод|ep|episode|#)\s*0*(\d{1,4})\b/i) ||
    clean.match(/^0*(\d{1,4})\s*[:.)\-]/);
  if (explicit) {
    const n = Number(explicit[1]);
    if (Number.isFinite(n) && n >= 1 && n <= 5000) return n;
  }
  return null;
}

/**
 * Parse a multi-episode .M3U playlist OR a plain newline-separated list of URLs
 * (supports .mp4, .m3u8, YouTube links, Google Drive, Rutube, etc.).
 */
export function parseSeasonPlaylist(
  rawText: string,
  startEpisode: number = 1
): ParsedPlaylistEpisode[] {
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  // Guard against pasting the inside of a single HLS .m3u8 stream
  if (isSingleHlsStreamManifest(cleaned)) {
    return [];
  }

  const lines = cleaned.split(/\r?\n/);
  const results: ParsedPlaylistEpisode[] = [];
  let pendingTitle: string | undefined;
  let pendingEpFromExtInf: number | null = null;
  let nextAutoEp = Math.max(1, Math.floor(startEpisode) || 1);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.toUpperCase().startsWith('#EXTM3U')) {
      continue;
    }

    if (line.toUpperCase().startsWith('#EXTINF:')) {
      const commaIdx = line.indexOf(',');
      const titlePart = commaIdx !== -1 ? line.slice(commaIdx + 1).trim() : '';
      pendingTitle = titlePart || undefined;
      pendingEpFromExtInf = titlePart ? extractEpisodeNumberFromLabel(titlePart) : null;
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    // Support lines like "1 https://..." or "01: https://..." or "Серия 3 - https://..." or bare "https://..."
    const urlMatch = line.match(/(https?:\/\/\S+|file:\/\/\S+)/i);
    if (!urlMatch) continue;

    const rawUrl = urlMatch[1].trim();
    const prefix = line.slice(0, urlMatch.index || 0).trim();
    const epFromPrefix = prefix ? extractEpisodeNumberFromLabel(prefix) : null;

    const epNum = epFromPrefix ?? pendingEpFromExtInf ?? nextAutoEp;
    nextAutoEp = epNum + 1;

    const kind = detectStreamKind(rawUrl);
    const finalUrl = kind === 'embed' ? normalizeEmbedUrl(rawUrl) : rawUrl;

    results.push({
      episode: epNum,
      title: pendingTitle || `Серия ${epNum}`,
      url: finalUrl,
      streamKind: kind,
    });

    pendingTitle = undefined;
    pendingEpFromExtInf = null;
  }

  // Deduplicate by episode number (later entry wins) and sort ascending
  const byEp = new Map<number, ParsedPlaylistEpisode>();
  for (const item of results) {
    byEp.set(item.episode, item);
  }
  return Array.from(byEp.values()).sort((a, b) => a.episode - b.episode);
}

/**
 * Expand a URL template with placeholders {ep}, {ep02}, {ep03} across [fromEp..toEp]:
 * Example:
 *   videoTemplate: "https://archive.org/download/title/Ep_{ep02}_1080p.mp4"
 *   subtitleTemplate: "https://archive.org/download/title/Ep_{ep02}_ru.ass"
 */
export function generateEpisodesFromTemplate(params: {
  videoTemplate: string;
  subtitleTemplate?: string;
  fromEpisode: number;
  toEpisode: number;
}): ParsedPlaylistEpisode[] {
  const tpl = params.videoTemplate.trim();
  if (!tpl) return [];

  const start = Math.max(1, Math.floor(params.fromEpisode) || 1);
  const end = Math.min(2000, Math.max(start, Math.floor(params.toEpisode) || start));
  const subTpl = (params.subtitleTemplate || '').trim();

  const applyPlaceholders = (pattern: string, ep: number): string => {
    return pattern
      .replace(/\{ep03\}/gi, String(ep).padStart(3, '0'))
      .replace(/\{ep02\}/gi, String(ep).padStart(2, '0'))
      .replace(/\{ep\}/gi, String(ep));
  };

  const out: ParsedPlaylistEpisode[] = [];
  for (let ep = start; ep <= end; ep++) {
    const rawUrl = applyPlaceholders(tpl, ep);
    const kind = detectStreamKind(rawUrl);
    const finalUrl = kind === 'embed' ? normalizeEmbedUrl(rawUrl) : rawUrl;
    out.push({
      episode: ep,
      title: `Серия ${ep}`,
      url: finalUrl,
      streamKind: kind,
      subtitleUrl: subTpl ? applyPlaceholders(subTpl, ep) : undefined,
    });
  }
  return out;
}
