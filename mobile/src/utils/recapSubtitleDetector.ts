import type { SubtitleCue } from '../types/anime';
import type { SkipInterval } from './skipTimesClient';

function normalizeCueWords(raw: string): string[] {
  const cleaned = String(raw || '')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/♪/g, ' ')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 12) return [];
  const words = cleaned.split(' ').filter((w) => w.length >= 2);
  if (words.length < 3) return [];
  return words;
}

function wordDiceSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) {
    if (b.has(w)) inter += 1;
  }
  return (2 * inter) / (a.size + b.size);
}

interface MatchedPair {
  currIdx: number;
  prevIdx: number;
  startSec: number;
  endSec: number;
}

export function detectRepeatedSubtitleIntervals(
  currCues: SubtitleCue[],
  prevCues: SubtitleCue[],
  options?: {
    minMatchedCues?: number;
    minDurationSec?: number;
    minSimilarity?: number;
    maxGapCues?: number;
    maxResults?: number;
  }
): SkipInterval[] {
  if (!Array.isArray(currCues) || !Array.isArray(prevCues)) return [];
  if (currCues.length < 15 || prevCues.length < 15) return [];

  const minMatchedCues = options?.minMatchedCues ?? 4;
  const minDurationSec = options?.minDurationSec ?? 25;
  const minSimilarity = options?.minSimilarity ?? 0.72;
  const maxGapCues = options?.maxGapCues ?? 8;
  const maxResults = options?.maxResults ?? 5;

  // Build normalized word sets & inverted index for previous episode
  const prevSets: Array<Set<string> | null> = prevCues.map((c) => {
    const words = normalizeCueWords(c.text);
    return words.length >= 3 ? new Set(words) : null;
  });

  const inverted = new Map<string, number[]>();
  for (let p = 0; p < prevSets.length; p++) {
    const set = prevSets[p];
    if (!set) continue;
    for (const w of set) {
      if (w.length < 4) continue;
      let list = inverted.get(w);
      if (!list) {
        list = [];
        inverted.set(w, list);
      }
      if (list.length < 25) list.push(p);
    }
  }

  // Find candidate matching pairs (currIdx -> best prevIdx)
  const pairs: MatchedPair[] = [];
  for (let c = 0; c < currCues.length; c++) {
    const words = normalizeCueWords(currCues[c].text);
    if (words.length < 3) continue;
    const cSet = new Set(words);

    const candidateCounts = new Map<number, number>();
    for (const w of cSet) {
      if (w.length < 4) continue;
      const postings = inverted.get(w);
      if (!postings) continue;
      for (const pIdx of postings) {
        candidateCounts.set(pIdx, (candidateCounts.get(pIdx) || 0) + 1);
      }
    }

    let bestPrev = -1;
    let bestScore = minSimilarity;
    for (const [pIdx, hits] of candidateCounts.entries()) {
      if (hits < 2) continue;
      const pSet = prevSets[pIdx];
      if (!pSet) continue;
      const sim = wordDiceSimilarity(cSet, pSet);
      if (sim >= bestScore) {
        bestScore = sim;
        bestPrev = pIdx;
      }
    }

    if (bestPrev >= 0) {
      pairs.push({
        currIdx: c,
        prevIdx: bestPrev,
        startSec: currCues[c].startSec,
        endSec: currCues[c].endSec,
      });
    }
  }

  if (pairs.length < minMatchedCues) return [];

  // Chain monotonic runs where both currIdx and prevIdx advance within maxGapCues
  const runs: MatchedPair[][] = [];
  for (const pair of pairs) {
    let attached = false;
    for (let r = runs.length - 1; r >= 0; r--) {
      const run = runs[r];
      const last = run[run.length - 1];
      const dc = pair.currIdx - last.currIdx;
      const dp = pair.prevIdx - last.prevIdx;
      if (dc >= 1 && dc <= maxGapCues && dp >= 0 && dp <= maxGapCues) {
        run.push(pair);
        attached = true;
        break;
      }
    }
    if (!attached) runs.push([pair]);
  }

  const rawIntervals: SkipInterval[] = [];
  for (const run of runs) {
    if (run.length < minMatchedCues) continue;
    const startTime = Math.max(0, run[0].startSec);
    const endTime = run[run.length - 1].endSec;
    if (endTime - startTime < minDurationSec) continue;
    rawIntervals.push({
      type: 'recap',
      startTime,
      endTime,
      label: 'Пропустить повтор',
    });
  }

  if (rawIntervals.length === 0) return [];

  // Sort & merge overlapping / nearby blocks (<= 12s gap)
  rawIntervals.sort((a, b) => a.startTime - b.startTime);
  const merged: SkipInterval[] = [rawIntervals[0]];
  for (let i = 1; i < rawIntervals.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = rawIntervals[i];
    if (cur.startTime <= prev.endTime + 12) {
      prev.endTime = Math.max(prev.endTime, cur.endTime);
    } else {
      merged.push(cur);
    }
  }
  return merged.slice(0, maxResults);
}

export function mergeSkipIntervals(
  base: SkipInterval[],
  detectedRecaps: SkipInterval[]
): SkipInterval[] {
  if (!detectedRecaps.length) return base;
  const out = [...base];
  for (const rec of detectedRecaps) {
    const overlapsExisting = out.some(
      (b) => rec.startTime < b.endTime - 5 && rec.endTime > b.startTime + 5
    );
    if (!overlapsExisting) {
      out.push(rec);
    }
  }
  return out.sort((a, b) => a.startTime - b.startTime);
}
