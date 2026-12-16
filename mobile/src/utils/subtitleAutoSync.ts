import type { SubtitleCue } from '../types/anime';

export interface AutoSyncResult {
  cues: SubtitleCue[];
  primaryOffsetSec: number;
  secondHalfOffsetSec: number;
  score: number;
  matchedCount: number;
  applied: boolean;
}

/**
 * Filter cues down to speech-like dialogue lines and suppress ASS typesetting sign stacks.
 */
function filterDialogueCues(cues: SubtitleCue[]): SubtitleCue[] {
  const startBuckets = new Map<number, number>();
  for (let i = 0; i < cues.length; i++) {
    const bucket = Math.round(cues[i].startSec * 20); // 50ms buckets
    startBuckets.set(bucket, (startBuckets.get(bucket) || 0) + 1);
  }

  return cues.filter((c) => {
    const dur = c.endSec - c.startSec;
    if (dur < 0.25 || dur > 14) return false;
    const bucket = Math.round(c.startSec * 20);
    if ((startBuckets.get(bucket) || 0) > 3) return false;
    return true;
  });
}

function findBestOffsetInRange(
  refCues: SubtitleCue[],
  candCues: SubtitleCue[],
  minOff: number,
  maxOff: number,
  step = 0.1
): { offsetSec: number; score: number; matchedCount: number } {
  const binsCount = Math.round((maxOff - minOff) / step) + 1;
  const hist = new Float64Array(binsCount);

  for (let i = 0; i < refCues.length; i++) {
    const r = refCues[i];
    for (let j = 0; j < candCues.length; j++) {
      const c = candCues[j];
      const d = r.startSec - c.startSec;
      if (d < minOff || d > maxOff) continue;
      const endDiff = Math.abs(r.endSec - c.endSec - d);
      if (endDiff > 2.0) continue;

      const weight = 1 / (0.2 + endDiff);
      const bin = Math.round((d - minOff) / step);
      for (let k = -2; k <= 2; k++) {
        const b = bin + k;
        if (b >= 0 && b < binsCount) {
          hist[b] += weight * (1 - Math.abs(k) * 0.25);
        }
      }
    }
  }

  let bestBin = 0;
  let bestVal = 0;
  for (let i = 0; i < binsCount; i++) {
    if (hist[i] > bestVal) {
      bestVal = hist[i];
      bestBin = i;
    }
  }

  if (bestVal <= 0) {
    return { offsetSec: 0, score: 0, matchedCount: 0 };
  }

  // Refine offset via weighted centroid around bestBin ± 3
  let sumW = 0;
  let sumOff = 0;
  for (let k = -3; k <= 3; k++) {
    const b = bestBin + k;
    if (b >= 0 && b < binsCount && hist[b] > 0) {
      const off = minOff + b * step;
      sumW += hist[b];
      sumOff += hist[b] * off;
    }
  }
  const refinedOffset = sumW > 0 ? Math.round((sumOff / sumW) * 20) / 20 : minOff + bestBin * step;

  // Count how many reference cues align within ±0.55s after applying refinedOffset
  let matchedCount = 0;
  let jStart = 0;
  for (let i = 0; i < refCues.length; i++) {
    const targetStart = refCues[i].startSec;
    while (jStart < candCues.length && candCues[jStart].startSec + refinedOffset < targetStart - 0.55) {
      jStart++;
    }
    if (
      jStart < candCues.length &&
      Math.abs(candCues[jStart].startSec + refinedOffset - targetStart) <= 0.55
    ) {
      matchedCount++;
    }
  }

  return {
    offsetSec: Number(refinedOffset.toFixed(2)),
    score: bestVal,
    matchedCount,
  };
}

function shiftCues(
  cues: SubtitleCue[],
  primaryOffsetSec: number,
  splitTimeSec?: number,
  secondHalfOffsetSec?: number
): SubtitleCue[] {
  const useSplit =
    typeof splitTimeSec === 'number' && typeof secondHalfOffsetSec === 'number';
  return cues
    .map((c) => {
      const delta =
        useSplit && c.startSec + primaryOffsetSec >= (splitTimeSec as number)
          ? (secondHalfOffsetSec as number)
          : primaryOffsetSec;
      const startSec = Math.max(0, c.startSec + delta);
      const endSec = Math.max(startSec + 0.2, c.endSec + delta);
      return { ...c, startSec, endSec };
    })
    .sort((a, b) => a.startSec - b.startSec);
}

function countCueMatchesAtOffset(
  refCues: SubtitleCue[],
  candCues: SubtitleCue[],
  offsetSec: number
): boolean[] {
  const matched = new Array<boolean>(refCues.length).fill(false);
  let jStart = 0;
  for (let i = 0; i < refCues.length; i++) {
    const targetStart = refCues[i].startSec;
    while (jStart < candCues.length && candCues[jStart].startSec + offsetSec < targetStart - 0.6) {
      jStart++;
    }
    if (
      jStart < candCues.length &&
      Math.abs(candCues[jStart].startSec + offsetSec - targetStart) <= 0.6
    ) {
      matched[i] = true;
    }
  }
  return matched;
}

function findOptimalSplitTime(
  refDialogue: SubtitleCue[],
  candDialogue: SubtitleCue[],
  off1: number,
  off2: number
): number {
  const m1 = countCueMatchesAtOffset(refDialogue, candDialogue, off1);
  const m2 = countCueMatchesAtOffset(refDialogue, candDialogue, off2);

  let totalRightM2 = 0;
  for (let i = 0; i < m2.length; i++) {
    if (m2[i]) totalRightM2++;
  }

  let leftM1 = 0;
  let rightM2 = totalRightM2;
  let bestScore = rightM2;
  let bestIdx = 0;

  for (let i = 0; i < refDialogue.length; i++) {
    if (m1[i]) leftM1++;
    if (m2[i]) rightM2--;
    const total = leftM1 + rightM2;
    if (total > bestScore) {
      bestScore = total;
      bestIdx = i + 1;
    }
  }

  if (bestIdx <= 0) return refDialogue[0].startSec;
  if (bestIdx >= refDialogue.length) return refDialogue[refDialogue.length - 1].startSec + 1;
  return (refDialogue[bestIdx - 1].startSec + refDialogue[bestIdx].startSec) / 2;
}

/**
 * Automatically align external candidate subtitles (`candCues`) to the video stream's
 * built-in reference track (`refCues`) by cross-correlating speech intervals.
 * Handles both global intro/sponsor offsets and mid-episode commercial break shifts.
 */
export function alignSubtitlesToReference(
  candCues: SubtitleCue[],
  refCues: SubtitleCue[]
): AutoSyncResult {
  if (candCues.length < 15 || refCues.length < 15) {
    return {
      cues: candCues,
      primaryOffsetSec: 0,
      secondHalfOffsetSec: 0,
      score: 0,
      matchedCount: 0,
      applied: false,
    };
  }

  const refDialogue = filterDialogueCues(refCues);
  const candDialogue = filterDialogueCues(candCues);
  if (refDialogue.length < 12 || candDialogue.length < 12) {
    return {
      cues: candCues,
      primaryOffsetSec: 0,
      secondHalfOffsetSec: 0,
      score: 0,
      matchedCount: 0,
      applied: false,
    };
  }

  const globalBest = findBestOffsetInRange(refDialogue, candDialogue, -120, 120, 0.1);
  const minConfidence = Math.min(12, Math.floor(refDialogue.length * 0.12));
  if (globalBest.matchedCount < minConfidence) {
    return {
      cues: candCues,
      primaryOffsetSec: 0,
      secondHalfOffsetSec: 0,
      score: globalBest.score,
      matchedCount: globalBest.matchedCount,
      applied: false,
    };
  }

  // Check if a mid-episode commercial break / eyecatch shifted the second half
  const midIdx = Math.floor(refDialogue.length / 2);
  const refFirst = refDialogue.slice(0, midIdx);
  const refSecond = refDialogue.slice(midIdx);

  const halfMin = globalBest.offsetSec - 25;
  const halfMax = globalBest.offsetSec + 25;
  const firstHalf = findBestOffsetInRange(refFirst, candDialogue, halfMin, halfMax, 0.1);
  const secondHalf = findBestOffsetInRange(refSecond, candDialogue, halfMin, halfMax, 0.1);

  if (
    firstHalf.matchedCount >= 8 &&
    secondHalf.matchedCount >= 8 &&
    Math.abs(firstHalf.offsetSec - secondHalf.offsetSec) >= 0.45
  ) {
    const exactSplitTime = findOptimalSplitTime(
      refDialogue,
      candDialogue,
      firstHalf.offsetSec,
      secondHalf.offsetSec
    );
    return {
      cues: shiftCues(candCues, firstHalf.offsetSec, exactSplitTime, secondHalf.offsetSec),
      primaryOffsetSec: firstHalf.offsetSec,
      secondHalfOffsetSec: secondHalf.offsetSec,
      score: firstHalf.score + secondHalf.score,
      matchedCount: firstHalf.matchedCount + secondHalf.matchedCount,
      applied: true,
    };
  }

  return {
    cues: shiftCues(candCues, globalBest.offsetSec),
    primaryOffsetSec: globalBest.offsetSec,
    secondHalfOffsetSec: globalBest.offsetSec,
    score: globalBest.score,
    matchedCount: globalBest.matchedCount,
    applied: true,
  };
}
