export interface ThumbnailCue {
  startSec: number;
  endSec: number;
  spriteUrl: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function parseVttTimestamp(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    return (Number(parts[0]) || 0) * 3600 + (Number(parts[1]) || 0) * 60 + (Number(parts[2]) || 0);
  }
  if (parts.length === 2) {
    return (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0);
  }
  return Number(clean) || 0;
}

function resolveRelativeSpriteUrl(spritePath: string, baseVttUrl: string): string {
  const trimmed = spritePath.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const cleanBase = baseVttUrl.split(/[?#]/)[0];
  const lastSlash = cleanBase.lastIndexOf('/');
  const dir = lastSlash >= 0 ? cleanBase.slice(0, lastSlash + 1) : '';
  return `${dir}${trimmed.replace(/^\.\//, '')}`;
}

/**
 * Parse a WebVTT storyboard file (`#xywh=x,y,w,h`) into timestamped sprite cues.
 */
export function parseThumbnailVtt(rawVtt: string, baseVttUrl: string): ThumbnailCue[] {
  if (!rawVtt) return [];
  const cues: ThumbnailCue[] = [];
  const lines = rawVtt.replace(/^\uFEFF/, '').split(/\r?\n/);

  let activeStart = -1;
  let activeEnd = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      activeStart = -1;
      activeEnd = -1;
      continue;
    }

    const timeMatch = line.match(
      /^(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}/
    );
    if (timeMatch) {
      const [left, right] = line.split('-->');
      activeStart = parseVttTimestamp(left);
      activeEnd = parseVttTimestamp(right.trim().split(/\s+/)[0]);
      continue;
    }

    if (activeStart >= 0 && line.includes('#xywh=')) {
      const hashIdx = line.indexOf('#xywh=');
      const pathPart = line.slice(0, hashIdx);
      const coords = line
        .slice(hashIdx + 6)
        .split(',')
        .map((n) => Number(n.trim()));
      if (coords.length === 4 && coords.every((n) => Number.isFinite(n))) {
        cues.push({
          startSec: activeStart,
          endSec: activeEnd > activeStart ? activeEnd : activeStart + 5,
          spriteUrl: resolveRelativeSpriteUrl(pathPart, baseVttUrl),
          x: coords[0],
          y: coords[1],
          w: Math.max(1, coords[2]),
          h: Math.max(1, coords[3]),
        });
      }
      activeStart = -1;
      activeEnd = -1;
    }
  }

  return cues;
}

/**
 * Binary-search the storyboard thumbnail cue covering `timeSec`.
 */
export function findThumbnailCue(cues: ThumbnailCue[], timeSec: number): ThumbnailCue | null {
  if (cues.length === 0) return null;
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid];
    if (timeSec < c.startSec) {
      hi = mid - 1;
    } else if (timeSec >= c.endSec) {
      lo = mid + 1;
    } else {
      return c;
    }
  }
  const idx = Math.max(0, Math.min(cues.length - 1, lo));
  return cues[idx] || null;
}
