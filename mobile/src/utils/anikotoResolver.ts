import AsyncStorage from '@react-native-async-storage/async-storage';
import { AnimeItem } from '../types/anime';

const STORAGE_PREFIX = 'aniflow_anikoto_base_v2_';
export const ANIKOTO_DOMAIN = 'https://anikoto.cz';

export interface AnikotoCandidate {
  baseUrl: string;
  titleEn: string;
  titleJp: string;
  year?: string;
}

/**
 * Извлекает базовый URL тайтла из любой ссылки (например, введённой вручную)
 * 'https://anikoto.cz' -> 'https://anikoto.cz'
 */
export function extractAnikotoBaseUrl(rawUrl: string): string | null {
  const match = rawUrl.trim().match(/(https?:\/\/[^/]+\/watch\/[a-z0-9._-]+)/i);
  return match ? match[1] : null;
}

/**
 * Собирает ссылку на конкретную серию
 */
export function buildAnikotoEpisodeUrl(baseUrl: string, episode: number): string {
  const trimmed = baseUrl.trim();
  const absolute = trimmed.startsWith('/') ? `${ANIKOTO_DOMAIN}${trimmed}` : trimmed;
  const clean = absolute.split('#')[0].split('?')[0].replace(/\/ep-\d+\/?$/i, '').replace(/\/+$/, '');
  return `${clean}/ep-${episode}`;
}

/**
 * Сохраняет найденный или введённый вручную базовый URL для тайтла
 */
export async function saveAnikotoBaseUrl(malId: string, baseUrl: string): Promise<void> {
  try {
    await AsyncStorage.setItem(`${STORAGE_PREFIX}${malId}`, baseUrl);
  } catch {
    // Ignore storage error
  }
}

/**
 * Достаёт сохранённый базовый URL из кеша
 */
export async function getSavedAnikotoBaseUrl(malId: string): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(`${STORAGE_PREFIX}${malId}`);
  } catch {
    return null;
  }
}

/**
 * Строит URL страницы поиска на Anikoto для первого запуска
 */
export function buildAnikotoSearchPageUrl(anime: AnimeItem): string {
  const query = (anime.titleEn || anime.titleRomaji || anime.titleRu || '').trim();
  return `${ANIKOTO_DOMAIN}/filter?keyword=${encodeURIComponent(query)}`;
}

function normalizeTitle(str?: string): string {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Выбирает наиболее точное совпадение среди карточек, найденных на странице поиска
 */
export function pickBestAnikotoCandidate(
  candidates: AnikotoCandidate[],
  anime: AnimeItem
): string | null {
  if (!candidates.length) return null;

  const targets = [
    normalizeTitle(anime.titleEn),
    normalizeTitle(anime.titleRomaji),
  ].filter(Boolean);

  const animeYear = (anime as any).year ? String((anime as any).year) : undefined;

  let bestUrl: string | null = null;
  let bestScore = 0;

  for (const cand of candidates) {
    let score = 0;
    const cEn = normalizeTitle(cand.titleEn);
    const cJp = normalizeTitle(cand.titleJp);

    for (const t of targets) {
      if (cEn === t || cJp === t) {
        score += 100;
      } else if (
        (cEn && (cEn.includes(t) || t.includes(cEn))) ||
        (cJp && (cJp.includes(t) || t.includes(cJp)))
      ) {
        score += 50;
      } else {
        const tWords = t.split(' ').filter((w) => w.length > 2);
        const cWords = (cEn || cJp).split(' ');
        const overlap = tWords.filter((w) => cWords.includes(w)).length;
        if (overlap > 0 && tWords.length > 0) {
          score += Math.round((overlap / tWords.length) * 40);
        }
      }
    }

    if (score > 0 && animeYear && cand.year === animeYear) {
      score += 25;
    }

    if (score > bestScore) {
      bestScore = score;
      bestUrl = cand.baseUrl;
    }
  }

  return bestUrl;
}
