import type { StreamKind } from '../types/anime';

/**
 * Extract 11-character YouTube video ID from any standard YouTube URL:
 * - https://www.youtube.com/watch?v=dQw4w9WgXcQ
 * - https://youtu.be/dQw4w9WgXcQ
 * - https://www.youtube.com/embed/dQw4w9WgXcQ
 * - https://m.youtube.com/shorts/dQw4w9WgXcQ
 */
export function extractYouTubeId(rawUrl: string): string | null {
  const url = rawUrl.trim();
  if (!url) return null;

  const shortMatch = url.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:embed|shorts|live)\/)([A-Za-z0-9_-]{11})/);
  if (shortMatch) return shortMatch[1];

  const watchMatch = url.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  if (watchMatch) return watchMatch[1];

  return null;
}

/**
 * Normalize official web-embed links (Google Drive, Rutube, VK Video, Vimeo) into clean embed player URLs.
 */
export function normalizeEmbedUrl(rawUrl: string): string {
  const url = rawUrl.trim();

  // Google Drive share link -> /preview embed
  const gdriveMatch = url.match(/drive\.google\.com\/file\/d\/([^/?#]+)/i);
  if (gdriveMatch) {
    return `https://drive.google.com/file/d/${gdriveMatch[1]}/preview`;
  }

  // Rutube watch link -> /play/embed/<id>
  const rutubeMatch = url.match(/rutube\.ru\/video\/([a-z0-9]+)\/?/i);
  if (rutubeMatch) {
    return `https://rutube.ru/play/embed/${rutubeMatch[1]}`;
  }

  // Vimeo watch link -> player.vimeo.com/video/<id>
  const vimeoMatch = url.match(/vimeo\.com\/(\d+)/i);
  if (vimeoMatch && !url.includes('player.vimeo.com')) {
    return `https://player.vimeo.com/video/${vimeoMatch[1]}`;
  }

  return url;
}

/**
 * Detect whether a URL is a direct video stream (.mp4 / .m3u8 / local file), YouTube video, or web-embed player.
 */
export function detectStreamKind(rawUrl: string): StreamKind {
  const url = rawUrl.trim();
  const lower = url.toLowerCase();

  if (extractYouTubeId(url)) {
    return 'youtube';
  }

  if (
    lower.startsWith('file://') ||
    lower.startsWith('content://') ||
    lower.startsWith('blob:')
  ) {
    return 'mp4';
  }

  if (/\.m3u8(\?|#|$)/i.test(lower)) {
    return 'hls';
  }

  if (/\.(mp4|m4v|webm|mkv|mov|ogv)(\?|#|$)/i.test(lower)) {
    return 'mp4';
  }

  if (
    lower.includes('/embed/') ||
    lower.includes('video_ext.php') ||
    lower.includes('drive.google.com/file/') ||
    lower.includes('rutube.ru/video/') ||
    lower.includes('rutube.ru/play/embed/') ||
    lower.includes('player.vimeo.com') ||
    lower.includes('vimeo.com/')
  ) {
    return 'embed';
  }

  // Default to mp4/direct for CDN links without extension (unless user explicitly marks embed)
  return 'mp4';
}
