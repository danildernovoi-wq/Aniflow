import { Platform } from 'react-native';
import { Directory, File as ExpoFile, Paths } from 'expo-file-system';

const OPENSUBTITLES_API_BASE = 'https://api.opensubtitles.com/api/v1';

export interface OpenSubtitleSearchResult {
  id: string;
  fileId: number;
  fileName: string;
  release: string;
  language: string;
  downloadCount: number;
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

/**
 * Search Russian subtitles via the official OpenSubtitles.com REST API v1.
 * Requires a free user API key from https://www.opensubtitles.com/consumers
 */
export async function searchOpenSubtitles(params: {
  apiKey: string;
  query: string;
  episode: number;
  language?: string;
}): Promise<OpenSubtitleSearchResult[]> {
  const key = params.apiKey.trim();
  if (!key) {
    throw new Error(
      'Укажите бесплатный API-ключ OpenSubtitles.com во вкладке «Источники».'
    );
  }

  const cleanQuery = params.query.trim();
  if (!cleanQuery) {
    return [];
  }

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
    if (res.status === 401 || res.status === 403) {
      throw new Error('Неверный API-ключ OpenSubtitles (401/403). Проверьте ключ во вкладке «Источники».');
    }
    throw new Error(`OpenSubtitles API вернул HTTP ${res.status}`);
  }

  const json = await res.json();
  const list = Array.isArray(json?.data) ? json.data : [];

  const results: OpenSubtitleSearchResult[] = [];
  for (const entry of list) {
    const attrs = entry?.attributes;
    const firstFile = Array.isArray(attrs?.files) ? attrs.files[0] : null;
    if (!firstFile?.file_id) continue;

    results.push({
      id: String(entry.id || firstFile.file_id),
      fileId: Number(firstFile.file_id),
      fileName: String(firstFile.file_name || `sub_${firstFile.file_id}.srt`),
      release: String(attrs.release || firstFile.file_name || 'Русские субтитры'),
      language: String(attrs.language || lang),
      downloadCount: Number(attrs.download_count || 0),
    });
  }

  return results;
}

/**
 * Download a subtitle file by fileId from OpenSubtitles REST API v1
 * and cache it in the device's local cache directory (Paths.cache/subtitles).
 */
export async function downloadOpenSubtitleFile(params: {
  apiKey: string;
  fileId: number;
  fileName?: string;
}): Promise<DownloadedSubtitleFile> {
  const key = params.apiKey.trim();
  if (!key) {
    throw new Error('Не указан API-ключ OpenSubtitles.');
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
            rawContent: cachedText,
            cachedUri: cachedFile.uri,
          };
        }
      }
    } catch {
      // Fallback to fresh download if cache check fails
    }
  }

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
  const downloadLink = dlJson?.link;
  if (!downloadLink || typeof downloadLink !== 'string') {
    throw new Error('OpenSubtitles не вернул ссылку на файл (возможно, исчерпан дневной лимит).');
  }

  const fileRes = await fetch(downloadLink);
  if (!fileRes.ok) {
    throw new Error(`Ошибка загрузки файла субтитров (HTTP ${fileRes.status})`);
  }
  const rawContent = await fileRes.text();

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
    fileName: dlJson?.file_name || safeName,
    rawContent,
    cachedUri,
  };
}
