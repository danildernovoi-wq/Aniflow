import type { SubtitleCue, SubtitleFormat } from '../types/anime';

export const BUILTIN_DEMO_RUSSIAN_ASS = `[Script Info]
Title: AniFlow Built-in Demo Russian Subtitles
ScriptType: v4.00+

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.50,0:00:06.50,Default,,0,0,0,,{\\an2}Добро пожаловать в {\\b1}AniFlow{\\b0} — встроенный демо-поток 1080p!
Dialogue: 0,0:00:07.00,0:00:13.50,Default,,0,0,0,,{\\an2}Внизу плеера можно мгновенно переключать озвучку JP / EN\\Nс сохранением текущей секунды видео.
Dialogue: 0,0:00:14.00,0:00:21.50,Default,,0,0,0,,{\\an2}Если русские субтитры отстают или спешат — нажмите «RU Сабы»\\Nи сдвиньте тайминг на -0.5с (раньше) или +0.5с (позже).
Dialogue: 0,0:00:22.00,0:00:34.00,Default,,0,0,0,,{\\an2}Поддерживаются внешние русские субтитры .SRT, .ASS и .VTT\\Nпо ссылке (включая потоки с заголовками), из OpenSubtitles или с телефона.
Dialogue: 0,0:00:35.00,0:01:30.00,Default,,0,0,0,,{\\an2}Демо-режим активен • Подключите свой источник во вкладке «Источники»\\Nили вставьте ссылку на серию кнопкой «Источник».
`;

/**
 * Detect subtitle format from filename or URL (ignoring query/hash parameters).
 * Never blocks extensionless URLs — falls back cleanly to `fallback` ('srt').
 */
export function detectSubtitleFormat(
  nameOrUrl: string | undefined | null,
  fallback: SubtitleFormat = 'srt'
): SubtitleFormat {
  if (!nameOrUrl) return fallback;
  const cleanPath = nameOrUrl.trim().split(/[?#]/)[0].toLowerCase();
  if (cleanPath.endsWith('.ass') || cleanPath.endsWith('.ssa')) {
    return 'ass';
  }
  if (cleanPath.endsWith('.vtt')) {
    return 'vtt';
  }
  if (cleanPath.endsWith('.srt')) {
    return 'srt';
  }
  return fallback;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'");
}

function parseSrtOrVttTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const hours = parseFloat(parts[0]) || 0;
    const mins = parseFloat(parts[1]) || 0;
    const secs = parseFloat(parts[2]) || 0;
    return hours * 3600 + mins * 60 + secs;
  }
  if (parts.length === 2) {
    const mins = parseFloat(parts[0]) || 0;
    const secs = parseFloat(parts[1]) || 0;
    return mins * 60 + secs;
  }
  return 0;
}

function parseAssTimestamp(raw: string): number {
  // Format: H:MM:SS.cc or HH:MM:SS.cc
  const parts = raw.trim().split(':');
  if (parts.length !== 3) return 0;
  const hours = parseFloat(parts[0]) || 0;
  const mins = parseFloat(parts[1]) || 0;
  const secs = parseFloat(parts[2]) || 0;
  return hours * 3600 + mins * 60 + secs;
}

function parseAss(content: string): SubtitleCue[] {
  const lines = content.split(/\r?\n/);
  const cues: SubtitleCue[] = [];
  let inEvents = false;
  let startIdx = 1;
  let endIdx = 2;
  let textIdx = 9;
  let totalFields = 10;
  let nextId = 1;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;

    if (/^\[events\]$/i.test(line)) {
      inEvents = true;
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']') && !/^\[events\]$/i.test(line)) {
      if (inEvents) inEvents = false;
      continue;
    }

    if (/^format\s*:/i.test(line)) {
      const formatSpec = line.replace(/^format\s*:/i, '').trim();
      const cols = formatSpec.split(',').map((c) => c.trim().toLowerCase());
      if (cols.includes('start') && cols.includes('end') && cols.includes('text')) {
        startIdx = cols.indexOf('start');
        endIdx = cols.indexOf('end');
        textIdx = cols.indexOf('text');
        totalFields = cols.length;
      }
      continue;
    }

    if (/^dialogue\s*:/i.test(line)) {
      const payload = line.replace(/^dialogue\s*:\s*/i, '');
      const fields: string[] = [];
      let cursor = 0;
      const splitCount = Math.max(textIdx, totalFields - 1);
      for (let i = 0; i < splitCount; i++) {
        const commaPos = payload.indexOf(',', cursor);
        if (commaPos === -1) break;
        fields.push(payload.slice(cursor, commaPos));
        cursor = commaPos + 1;
      }
      fields.push(payload.slice(cursor));

      if (fields.length <= Math.max(startIdx, endIdx, textIdx)) continue;

      const startSec = parseAssTimestamp(fields[startIdx]);
      const endSec = parseAssTimestamp(fields[endIdx]);
      const rawText = fields[textIdx] || '';

      // Skip vector drawing commands {\p1} or {\an7\p1}...
      if (/\{[^}]*\\p[1-9]\b/i.test(rawText)) continue;

      const cleanText = decodeHtmlEntities(
        rawText
          .replace(/\{[^}]*\}/g, '')
          .replace(/\\N/g, '\n')
          .replace(/\\n/g, '\n')
          .replace(/\\h/g, ' ')
      ).trim();

      if (!cleanText || endSec <= startSec) continue;

      cues.push({
        id: nextId++,
        startSec,
        endSec,
        text: cleanText,
      });
    }
  }

  return cues.sort((a, b) => a.startSec - b.startSec);
}

const TIMING_LINE_RE =
  /^((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})(?:\s+.*)?$/;

function parseSrtOrVtt(content: string): SubtitleCue[] {
  const lines = content
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/^WEBVTT[^\n]*\n?/i, '')
    .split('\n');

  const cues: SubtitleCue[] = [];
  let nextId = 1;

  let activeStart: number | null = null;
  let activeEnd: number | null = null;
  let activeLines: string[] = [];
  let skippingMetadataBlock = false;

  const flushCue = () => {
    if (activeStart === null || activeEnd === null || activeEnd <= activeStart) {
      activeStart = null;
      activeEnd = null;
      activeLines = [];
      return;
    }
    const cleanText = decodeHtmlEntities(
      activeLines
        .join('\n')
        .replace(/<[^>]+>/g, '') // Strip HTML & WebVTT tags (<v>, <c>, <i>, <b>, <00:01.000>)
        .replace(/\{[^}]*\}/g, '') // Strip ASS override tags inside SRT/VTT
    ).trim();

    if (cleanText) {
      cues.push({
        id: nextId++,
        startSec: activeStart,
        endSec: activeEnd,
        text: cleanText,
      });
    }
    activeStart = null;
    activeEnd = null;
    activeLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    if (!trimmed) {
      flushCue();
      skippingMetadataBlock = false;
      continue;
    }

    if (skippingMetadataBlock) {
      continue;
    }

    // Skip WebVTT NOTE / STYLE / REGION non-cue blocks
    if (
      activeStart === null &&
      (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(trimmed) ||
        /^(?:Kind|Language|X-TIMESTAMP-MAP)\s*:/i.test(trimmed))
    ) {
      if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(trimmed)) {
        skippingMetadataBlock = true;
      }
      continue;
    }

    const timingMatch = trimmed.match(TIMING_LINE_RE);
    if (timingMatch) {
      // If previous cue had no blank line separator, flush it cleanly before starting the new cue
      if (activeStart !== null) {
        // Check if the last collected line was actually the next cue's identifier/number
        if (
          activeLines.length > 1 &&
          /^\d+$/.test(activeLines[activeLines.length - 1])
        ) {
          activeLines.pop();
        }
        flushCue();
      }
      activeStart = parseSrtOrVttTimestamp(timingMatch[1]);
      activeEnd = parseSrtOrVttTimestamp(timingMatch[2]);
      activeLines = [];
      continue;
    }

    if (activeStart !== null) {
      activeLines.push(trimmed);
    }
    // If activeStart === null and line is not a timing line, it's an SRT/VTT cue identifier — ignore it
  }

  flushCue();
  return cues.sort((a, b) => a.startSec - b.startSec);
}

export function parseSubtitles(raw: string): SubtitleCue[] {
  if (!raw) return [];
  const clean = raw.replace(/^\uFEFF/, '');
  const looksLikeAss = /\[events\]/i.test(clean) || /^dialogue\s*:/im.test(clean);
  if (looksLikeAss) {
    return parseAss(clean);
  }
  return parseSrtOrVtt(clean);
}

/**
 * Find active subtitle text at currentTimeSec with user timing adjustment offsetSec.
 * - offsetSec < 0 (e.g. -1.5s, "раньше"): subtitles that lagged behind appear 1.5s earlier.
 * - offsetSec > 0 (e.g. +1.5s, "позже"): subtitles that were too early appear 1.5s later.
 */
export function findActiveCues(
  cues: SubtitleCue[],
  currentTimeSec: number,
  offsetSec: number = 0
): string {
  if (!cues.length) return '';
  const lookupTime = currentTimeSec - offsetSec;
  const active: string[] = [];

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.startSec > lookupTime) {
      break;
    }
    if (lookupTime >= cue.startSec && lookupTime <= cue.endSec) {
      if (!active.includes(cue.text)) {
        active.push(cue.text);
      }
    }
  }

  return active.join('\n');
}
