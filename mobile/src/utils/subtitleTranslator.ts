import { Platform } from 'react-native';
import type { SubtitleCue } from '../types/anime';

async function translateBatchDirect(lines: string[]): Promise<string[]> {
  if (lines.length === 0) return [];
  const q = lines.join('\n');
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ru&dt=t&q=' +
    encodeURIComponent(q);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Translate HTTP ${res.status}`);
  const data = await res.json();
  const joined = Array.isArray(data?.[0])
    ? data[0].map((seg: any) => String(seg?.[0] || '')).join('')
    : '';
  const out = joined.split('\n').map((s: string) => s.trim());
  if (out.length === lines.length) {
    return out;
  }
  if (lines.length === 1) {
    return [joined.trim() || lines[0]];
  }
  const mid = Math.ceil(lines.length / 2);
  const [left, right] = await Promise.all([
    translateBatchDirect(lines.slice(0, mid)),
    translateBatchDirect(lines.slice(mid)),
  ]);
  return [...left, ...right];
}

async function translateBatch(lines: string[], apiBase: string): Promise<string[]> {
  if (lines.length === 0) return [];
  if (apiBase) {
    try {
      const res = await fetch(`${apiBase}/api/subtitles/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines }),
      });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json?.translated) && json.translated.length === lines.length) {
          return json.translated;
        }
      }
    } catch {
      if (Platform.OS === 'web') throw new Error('Server translate failed');
    }
  }
  return translateBatchDirect(lines);
}

/**
 * Translate English reference subtitle cues to Russian 1:1 preserving exact timings.
 * Translates the first 30 cues immediately for instant playback, then the rest in parallel.
 */
export async function translateCuesEnToRu(
  cues: SubtitleCue[],
  serverUrl?: string,
  onPartial?: (partialCues: SubtitleCue[]) => void
): Promise<SubtitleCue[]> {
  if (!cues.length) return [];

  const rawServer = (serverUrl || '').trim().replace(/\/+$/, '');
  const apiBase = Platform.OS === 'web' ? rawServer || 'http://localhost:4000' : rawServer;

  const cleanLines = cues.map((c) => c.text.replace(/\s*\n+\s*/g, ' ').trim());
  const translatedAll = new Array<string>(cues.length);

  // Build chunks up to 30 lines or ~2800 chars
  const chunks: { start: number; lines: string[] }[] = [];
  let idx = 0;
  while (idx < cleanLines.length) {
    const batch: string[] = [];
    const start = idx;
    let charCount = 0;
    const maxCount = chunks.length === 0 ? 30 : 35;
    while (idx < cleanLines.length && batch.length < maxCount) {
      const line = cleanLines[idx] || ' ';
      if (batch.length > 0 && charCount + line.length > 2600) break;
      batch.push(line);
      charCount += line.length + 1;
      idx++;
    }
    chunks.push({ start, lines: batch });
  }

  // Translate first chunk immediately so user sees Russian subs right away
  const first = chunks[0];
  const firstOut = await translateBatch(first.lines, apiBase);
  for (let i = 0; i < firstOut.length; i++) {
    translatedAll[first.start + i] = firstOut[i] || cues[first.start + i].text;
  }

  const buildResult = (limitIdx: number): SubtitleCue[] =>
    cues.slice(0, limitIdx).map((c, i) => ({
      ...c,
      text: translatedAll[i] || c.text,
    }));

  if (onPartial && chunks.length > 1) {
    onPartial(buildResult(first.start + first.lines.length));
  }

  // Translate remaining chunks with concurrency = 3
  const rest = chunks.slice(1);
  let cursor = 0;
  const worker = async () => {
    while (cursor < rest.length) {
      const chunk = rest[cursor++];
      try {
        const out = await translateBatch(chunk.lines, apiBase);
        for (let i = 0; i < out.length; i++) {
          translatedAll[chunk.start + i] = out[i] || cues[chunk.start + i].text;
        }
      } catch {
        for (let i = 0; i < chunk.lines.length; i++) {
          translatedAll[chunk.start + i] = cues[chunk.start + i].text;
        }
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  return buildResult(cues.length);
}
