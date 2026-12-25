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

// Windows-1251 mapping table for bytes 0x80..0xFF (works identically on Hermes Android & Web).
const CP1251_HIGH: readonly number[] = [
  0x0402, 0x0403, 0x201a, 0x0453, 0x201e, 0x2026, 0x2020, 0x2021,
  0x20ac, 0x2030, 0x0409, 0x2039, 0x040a, 0x040c, 0x040b, 0x040f,
  0x0452, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x0098, 0x2122, 0x0459, 0x203a, 0x045a, 0x045c, 0x045b, 0x045f,
  0x00a0, 0x040e, 0x045e, 0x0408, 0x00a4, 0x0490, 0x00a6, 0x00a7,
  0x0401, 0x00a9, 0x0404, 0x00ab, 0x00ac, 0x00ad, 0x00ae, 0x0407,
  0x00b0, 0x00b1, 0x0406, 0x0456, 0x0491, 0x00b5, 0x00b6, 0x00b7,
  0x0451, 0x2116, 0x0454, 0x00bb, 0x0458, 0x0405, 0x0455, 0x0457,
  0x0410, 0x0411, 0x0412, 0x0413, 0x0414, 0x0415, 0x0416, 0x0417,
  0x0418, 0x0419, 0x041a, 0x041b, 0x041c, 0x041d, 0x041e, 0x041f,
  0x0420, 0x0421, 0x0422, 0x0423, 0x0424, 0x0425, 0x0426, 0x0427,
  0x0428, 0x0429, 0x042a, 0x042b, 0x042c, 0x042d, 0x042e, 0x042f,
  0x0430, 0x0431, 0x0432, 0x0433, 0x0434, 0x0435, 0x0436, 0x0437,
  0x0438, 0x0439, 0x043a, 0x043b, 0x043c, 0x043d, 0x043e, 0x043f,
  0x0440, 0x0441, 0x0442, 0x0443, 0x0444, 0x0445, 0x0446, 0x0447,
  0x0448, 0x0449, 0x044a, 0x044b, 0x044c, 0x044d, 0x044e, 0x044f,
];

function decodeCp1251Bytes(bytes: Uint8Array): string {
  const CHUNK = 4096;
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, bytes.length);
    const codes = new Array<number>(end - i);
    for (let j = i; j < end; j++) {
      const b = bytes[j];
      codes[j - i] = b < 0x80 ? b : CP1251_HIGH[b - 0x80];
    }
    out += String.fromCharCode(...codes);
  }
  return out;
}

function tryDecodeUtf8Strict(bytes: Uint8Array): string | null {
  let out = '';
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0) {
      if (i + 1 >= len) return null;
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if (cp < 0x80) return null;
      out += String.fromCharCode(cp);
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0) {
      if (i + 2 >= len) return null;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return null;
      out += String.fromCharCode(cp);
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0) {
      if (i + 3 >= len) return null;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
      const cp =
        ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) return null;
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
      i += 4;
    } else {
      return null;
    }
  }
  return out;
}

function decodeUtf16Bytes(bytes: Uint8Array, littleEndian: boolean): string {
  const start = 2;
  let out = '';
  for (let i = start; i + 1 < bytes.length; i += 2) {
    const code = littleEndian
      ? bytes[i] | (bytes[i + 1] << 8)
      : (bytes[i] << 8) | bytes[i + 1];
    out += String.fromCharCode(code);
  }
  return out;
}

function countCyrillic(str: string): number {
  let c = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if ((code >= 0x0410 && code <= 0x044f) || code === 0x0401 || code === 0x0451) {
      c += 1;
    }
  }
  return c;
}

/**
 * Repair Russian subtitle mojibake commonly returned by OpenSubtitles/SubDL:
 * 1) CP1251 bytes misdecoded as Latin-1 ("Ïðåæäå âñåãî ìû - ó÷¸íûå")
 * 2) UTF-8 bytes misdecoded as Latin-1 ("ÐŸÑ€Ð¸Ð²ÐµÑ‚")
 */
export function repairCyrillicMojibake(input: string): string {
  if (!input) return '';
  const text = input.replace(/^\uFEFF/, '');
  const origCyr = countCyrillic(text);

  // Case 2: UTF-8 Cyrillic pairs misdecoded as Latin-1 (e.g. ÐŸÑ€Ð¸Ð²ÐµÑ‚)
  const utf8PairHits = (text.match(/[\u00D0\u00D1][\u0080-\u00BF]/g) || []).length;
  if (utf8PairHits >= 4 && utf8PairHits * 2 > origCyr) {
    const bytes = new Uint8Array(text.length);
    let allByteSafe = true;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code > 0xff) {
        allByteSafe = false;
        break;
      }
      bytes[i] = code;
    }
    if (allByteSafe) {
      const decoded = tryDecodeUtf8Strict(bytes);
      if (decoded && countCyrillic(decoded) > origCyr + utf8PairHits / 2) {
        return decoded.replace(/^\uFEFF/, '');
      }
    }
  }

  // Case 1: Windows-1251 bytes misdecoded as Latin-1 (e.g. Ïðåæäå âñåãî ìû - ó÷¸íûå)
  let extLatinHits = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x00c0 && code <= 0x00ff) || code === 0x00a8 || code === 0x00b8) {
      extLatinHits += 1;
    }
  }

  if (extLatinHits >= 6 && extLatinHits > origCyr * 2) {
    const outChars = new Array<number>(text.length);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0x0080 && code <= 0x00ff) {
        outChars[i] = CP1251_HIGH[code - 0x80];
      } else {
        outChars[i] = code;
      }
    }
    let repaired = '';
    const CHUNK = 4096;
    for (let i = 0; i < outChars.length; i += CHUNK) {
      repaired += String.fromCharCode(...outChars.slice(i, i + CHUNK));
    }
    if (countCyrillic(repaired) >= extLatinHits * 0.8 && countCyrillic(repaired) > origCyr + 4) {
      return repaired;
    }
  }

  return text;
}

/**
 * Decode raw subtitle file bytes cleanly (UTF-8 / UTF-16 BOM / raw Windows-1251).
 */
export function decodeSubtitleBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return '';
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const utf8 = tryDecodeUtf8Strict(bytes.subarray(3));
    return repairCyrillicMojibake(utf8 ?? decodeCp1251Bytes(bytes.subarray(3)));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return repairCyrillicMojibake(decodeUtf16Bytes(bytes, true));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return repairCyrillicMojibake(decodeUtf16Bytes(bytes, false));
  }
  const utf8 = tryDecodeUtf8Strict(bytes);
  if (utf8 !== null) {
    return repairCyrillicMojibake(utf8);
  }
  return decodeCp1251Bytes(bytes);
}

export function parseSubtitles(raw: string): SubtitleCue[] {
  if (!raw) return [];
  const clean = repairCyrillicMojibake(raw.replace(/^\uFEFF/, ''));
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
