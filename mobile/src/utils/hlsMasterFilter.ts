import { Platform } from 'react-native';
import { File as ExpoFile, Paths } from 'expo-file-system';

export interface HlsMasterVariant {
  infLine: string;
  url: string;
  width: number;
  height: number;
  bandwidth: number;
}

export interface ParsedHlsMaster {
  baseUrl: string;
  headerLines: string[];
  mediaLines: string[];
  otherLines: string[];
  variants: HlsMasterVariant[];
  heights: number[];
}

export function resolvePlaylistUrl(rawUri: string, baseUrl: string): string {
  const trimmed = String(rawUri || '').trim();
  if (!trimmed) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  const cleanBase = String(baseUrl || '').trim();
  if (!cleanBase) return trimmed;

  const originMatch = cleanBase.match(/^(https?:\/\/[^/?#]+)/i);
  const origin = originMatch ? originMatch[1] : '';
  const protoMatch = cleanBase.match(/^(https?:)/i);
  const proto = protoMatch ? protoMatch[1] : 'https:';

  if (trimmed.startsWith('//')) {
    return `${proto}${trimmed}`;
  }
  if (trimmed.startsWith('/')) {
    return origin ? `${origin}${trimmed}` : trimmed;
  }

  const baseNoQuery = cleanBase.split(/[?#]/)[0];
  const lastSlash = baseNoQuery.lastIndexOf('/');
  const dir = lastSlash >= 0 ? baseNoQuery.slice(0, lastSlash + 1) : `${baseNoQuery}/`;

  try {
    return new URL(trimmed, dir).toString();
  } catch {
    return `${dir}${trimmed}`;
  }
}

export function rewriteUriAttributes(line: string, baseUrl: string): string {
  if (!line || line.indexOf('URI=') === -1) return line;
  return line.replace(/URI="([^"]+)"/g, (_match, rawUri: string) => {
    return `URI="${resolvePlaylistUrl(rawUri, baseUrl)}"`;
  });
}

export function parseHlsMaster(text: string, masterUrl: string): ParsedHlsMaster {
  const rawLines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const headerLines: string[] = [];
  const mediaLines: string[] = [];
  const otherLines: string[] = [];
  const variants: HlsMasterVariant[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];

    if (line.startsWith('#EXTM3U')) {
      headerLines.push(line);
      continue;
    }

    if (
      line.startsWith('#EXT-X-VERSION') ||
      line.startsWith('#EXT-X-INDEPENDENT-SEGMENTS') ||
      line.startsWith('#EXT-X-START')
    ) {
      headerLines.push(line);
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA:')) {
      mediaLines.push(rewriteUriAttributes(line, masterUrl));
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      let urlLine = '';
      for (let j = i + 1; j < rawLines.length; j += 1) {
        if (!rawLines[j].startsWith('#')) {
          urlLine = rawLines[j];
          i = j;
          break;
        }
      }
      if (!urlLine) continue;

      const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
      const bwMatch = line.match(/(?:^|,)BANDWIDTH=(\d+)/i);
      const width = resMatch ? Number(resMatch[1]) : 0;
      const height = resMatch ? Number(resMatch[2]) : 0;
      const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;

      variants.push({
        infLine: line,
        url: resolvePlaylistUrl(urlLine, masterUrl),
        width,
        height,
        bandwidth,
      });
      continue;
    }

    if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
      // Skip I-frame playlists to avoid mismatches with filtered video levels
      continue;
    }

    if (line.startsWith('#EXT-X-SESSION-KEY:') || line.startsWith('#EXT-X-KEY:')) {
      otherLines.push(rewriteUriAttributes(line, masterUrl));
      continue;
    }

    if (line.startsWith('#')) {
      otherLines.push(line);
    }
  }

  const heightSet = new Set<number>();
  for (const v of variants) {
    if (v.height > 0) heightSet.add(v.height);
  }
  const heights = Array.from(heightSet).sort((a, b) => b - a);

  if (headerLines.length === 0) {
    headerLines.push('#EXTM3U');
  }

  return {
    baseUrl: masterUrl,
    headerLines,
    mediaLines,
    otherLines,
    variants,
    heights,
  };
}

export function pickMasterVariant(
  variants: HlsMasterVariant[],
  targetHeight: number
): HlsMasterVariant | null {
  if (!variants.length) return null;

  const exact = variants
    .filter((v) => v.height === targetHeight)
    .sort((a, b) => b.bandwidth - a.bandwidth);
  if (exact.length > 0) return exact[0];

  const leq = variants
    .filter((v) => v.height > 0 && v.height <= targetHeight)
    .sort((a, b) => (b.height !== a.height ? b.height - a.height : b.bandwidth - a.bandwidth));
  if (leq.length > 0) return leq[0];

  const asc = [...variants]
    .filter((v) => v.height > 0)
    .sort((a, b) => (a.height !== b.height ? a.height - b.height : b.bandwidth - a.bandwidth));
  if (asc.length > 0) return asc[0];

  return [...variants].sort((a, b) => b.bandwidth - a.bandwidth)[0];
}

export function buildFilteredMasterPlaylist(
  parsed: ParsedHlsMaster,
  targetHeight: number
): { playlist: string; chosenHeight: number } | null {
  const chosen = pickMasterVariant(parsed.variants, targetHeight);
  if (!chosen) return null;

  // Keep ALL #EXT-X-MEDIA lines intact (preserves every AnimeOn 2.0 audio track/studio)
  const lines = [
    ...parsed.headerLines,
    ...parsed.otherLines,
    ...parsed.mediaLines,
    chosen.infLine,
    chosen.url,
    '',
  ];

  return {
    playlist: lines.join('\n'),
    chosenHeight: chosen.height || targetHeight,
  };
}

export async function writeLocalFilteredMaster(
  cacheKey: string,
  playlist: string
): Promise<string | null> {
  if (Platform.OS === 'web') return null;
  try {
    const safeKey = String(cacheKey || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
    const file = new ExpoFile(Paths.cache, `aniflow_ao_${safeKey}.m3u8`);
    try {
      file.create({ overwrite: true });
    } catch {
      // Ignore if file already exists and write overwrites
    }
    await file.write(playlist);
    return file.uri;
  } catch {
    return null;
  }
}
