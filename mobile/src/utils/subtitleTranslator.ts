import { Platform } from 'react-native';
import type { SubtitleCue } from '../types/anime';

export interface SubtitleTranslateContext {
  animeTitle?: string;
  descriptionRu?: string;
  aiApiKey?: string;
}

const FORMAL_MARKERS_RE =
  /-сама\b|сэнсэ|сенсе|господин|госпожа|ваше\s+величество|ваше\s+высочество|\bсэр\b|учител|профессор|директор|начальник|командир|капитан/i;

const FEMALE_NAME_HINTS_RE =
  /девушк|девочк|сестр|мам|подруг|принцесс|героин|тян\b|она\b|её\b|ей\b/i;

function extractFemaleNamesFromDescription(desc?: string): Set<string> {
  const names = new Set<string>();
  if (!desc) return names;
  const re = /\b([А-ЯЁ][а-яё]{2,14})\s+(?:—|-)?\s*(?:девушк|девочк|учениц|принцесс|волшебниц|подруг|сестр|школьниц|героин)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(desc)) !== null) {
    if (m[1]) names.add(m[1].toLowerCase());
  }
  return names;
}

function preprocessCueForTranslation(raw: string): {
  text: string;
  hasStutter: boolean;
  speakerPrefix: string;
} {
  let s = String(raw || '').replace(/\s*\n+\s*/g, ' ').trim();
  // Remove pure SDH sound-effect brackets like [sighs] / (groans) when text remains
  const withoutSdh = s.replace(/^\s*[\[(][^\]\)]{1,28}[\])]\s*/g, '').replace(/\s*[\[(][^\]\)]{1,28}[\])]\s*$/g, '').trim();
  if (withoutSdh) s = withoutSdh;

  let speakerPrefix = '';
  const spMatch = s.match(/^([A-Z][a-z]{1,18})\s*:\s*(.+)$/);
  if (spMatch) {
    speakerPrefix = spMatch[1];
    s = spMatch[2].trim();
  }

  // Detect leading English stutter like "W-What", "I-I", "B-But", "S-Stop"
  let hasStutter = false;
  const stMatch = s.match(/^([A-Za-z])-\1([a-zA-Z']*)\b/);
  if (stMatch) {
    hasStutter = true;
    s = s.replace(/^([A-Za-z])-\1/, '$1');
  }

  // Normalize Japanese honorifics so NMT keeps them cleaner
  s = s
    .replace(/-san\b/gi, '-сан')
    .replace(/-kun\b/gi, '-кун')
    .replace(/-chan\b/gi, '-тян')
    .replace(/-senpai\b/gi, '-сэмпай')
    .replace(/-sama\b/gi, '-сама')
    .replace(/-sensei\b/gi, '-сэнсэй');

  return { text: s || ' ', hasStutter, speakerPrefix };
}

function naturalizeRussianAnimeLine(
  translated: string,
  meta: { hasStutter: boolean; speakerIsFemale: boolean }
): string {
  let s = String(translated || '').trim();
  if (!s) return s;

  const isFormal = FORMAL_MARKERS_RE.test(s);

  // Fix wooden English idioms
  s = s
    .replace(/^Я вижу([.!…]*)$/i, 'Понятно$1')
    .replace(/\bМой плохой\b/gi, 'Мой косяк')
    .replace(/\bМоя вина\b/gi, 'Моя вина')
    .replace(/\bЧто за чертовщина\b/gi, 'Какого чёрта')
    .replace(/\bЧёрт возьми\b/gi, 'Блин')
    .replace(/^Ни за что([!?.]*)$/i, 'Не может быть$1')
    .replace(/\bХорошая работа\b/gi, 'Отличная работа')
    .replace(/\bЯ ценю это\b/gi, 'Спасибо тебе')
    .replace(/\bЯ получил это\b/gi, 'Я справлюсь');

  // Convert stiff formal "Вы" calques to natural peer "ты" when no formal marker exists
  if (!isFormal) {
    const replacements: [RegExp, string][] = [
      [/\bвы\s+в\s+порядке\b/gi, 'ты в порядке'],
      [/\bвы\s+уверены\b/gi, 'ты уверен'],
      [/\bчто\s+вы\s+делаете\b/gi, 'что ты делаешь'],
      [/\bчто\s+вы\s+говорите\b/gi, 'что ты говоришь'],
      [/\bо\s+ч[её]м\s+вы\b/gi, 'о чём ты'],
      [/\bкто\s+вы\b/gi, 'кто ты'],
      [/\bкуда\s+вы\b/gi, 'куда ты'],
      [/\bпочему\s+вы\b/gi, 'почему ты'],
      [/\bвы\s+знаете\b/gi, 'ты знаешь'],
      [/\bвы\s+думаете\b/gi, 'ты думаешь'],
      [/\bвы\s+хотите\b/gi, 'ты хочешь'],
      [/\bвы\s+можете\b/gi, 'ты можешь'],
      [/\bвы\s+видите\b/gi, 'ты видишь'],
      [/\bвы\s+слышите\b/gi, 'ты слышишь'],
      [/\bвы\s+шутите\b/gi, 'ты шутишь'],
      [/\bвы\s+идиот\b/gi, 'ты идиот'],
      [/\bвы\s+дурак\b/gi, 'ты дурак'],
      [/\bзаткнитесь\b/gi, 'заткнись'],
      [/\bпослушайте\b/gi, 'послушай'],
      [/\bпосмотрите\b/gi, 'посмотри'],
      [/\bсмотрите\b/gi, 'смотри'],
      [/\bподождите(?=[!,.\s]|$)/gi, 'подожди'],
      [/\bпрекратите\b/gi, 'прекрати'],
      [/\bперестаньте\b/gi, 'перестань'],
      [/\bотпустите\b/gi, 'отпусти'],
      [/\bуходите\b/gi, 'уходи'],
      [/\bне\s+смотрите\b/gi, 'не смотри'],
      [/\bне\s+говорите\b/gi, 'не говори'],
      [/\bне\s+делайте\b/gi, 'не делай'],
      [/\bне\s+двигайтесь\b/gi, 'не двигайся'],
      [/\bне\s+уходите\b/gi, 'не уходи'],
      [/\bне\s+прикасайтесь\b/gi, 'не трогай'],
      [/\bпомогите\s+мне\b/gi, 'помоги мне'],
      [/\bвы\s+слышите\s+меня\b/gi, 'ты меня слышишь'],
      [/\bты\s+только\s+что\s+покраснел\b/gi, 'ты только что покраснел'],
    ];
    for (const [re, rep] of replacements) {
      s = s.replace(re, (match) => {
        if (match[0] === match[0].toUpperCase() && match[0] !== match[0].toLowerCase()) {
          return rep.charAt(0).toUpperCase() + rep.slice(1);
        }
        return rep;
      });
    }
  }

  // Apply 1st-person feminine verb/adjective endings when context strongly indicates a female speaker
  if (meta.speakerIsFemale) {
    s = s
      .replace(/\b([Яя])\s+был\s+готов\b/g, '$1 была готова')
      .replace(/\b([Яя])\s+был\s+уверен\b/g, '$1 была уверена')
      .replace(/\b([Яя])\s+был\b/g, '$1 была')
      .replace(/\b([Яя])\s+рад\b/g, '$1 рада')
      .replace(/\b([Яя])\s+сам\b/g, '$1 сама')
      .replace(/\b([Яя])\s+готов\b/g, '$1 готова')
      .replace(/\b([Яя])\s+уверен\b/g, '$1 уверена')
      .replace(/\b([Яя])\s+сказал\b/g, '$1 сказала')
      .replace(/\b([Яя])\s+подумал\b/g, '$1 подумала')
      .replace(/\b([Яя])\s+думал\b/g, '$1 думала')
      .replace(/\b([Яя])\s+хотел\b/g, '$1 хотела')
      .replace(/\b([Яя])\s+знал\b/g, '$1 знала')
      .replace(/\b([Яя])\s+понял\b/g, '$1 поняла')
      .replace(/\b([Яя])\s+увидел\b/g, '$1 увидела')
      .replace(/\b([Яя])\s+сделал\b/g, '$1 сделала')
      .replace(/\b([Яя])\s+приш[её]л\b/g, '$1 пришла')
      .replace(/\b([Яя])\s+уш[её]л\b/g, '$1 ушла')
      .replace(/\b([Яя])\s+пош[её]л\b/g, '$1 пошла')
      .replace(/\b([Яя])\s+решил\b/g, '$1 решила')
      .replace(/\b([Яя])\s+забыл\b/g, '$1 забыла')
      .replace(/\b([Яя])\s+потерял\b/g, '$1 потеряла')
      .replace(/\b([Яя])\s+ждал\b/g, '$1 ждала')
      .replace(/\b([Яя])\s+говорил\b/g, '$1 говорила');
  }

  // Restore stutter if the original English line stuttered (e.g. "W-What" -> "Ч-что")
  if (meta.hasStutter) {
    const firstWordMatch = s.match(/^([А-Яа-яЁё])([а-яё]*)/);
    if (firstWordMatch && !/^[А-Яа-яЁё]-[а-яё]/i.test(s)) {
      const ch = firstWordMatch[1];
      s = `${ch}-${ch.toLowerCase()}${s.slice(1)}`;
    }
  }

  return s;
}

function splitTranslatedSentenceProportionally(fullText: string, weights: number[]): string[] {
  const count = weights.length;
  if (count <= 1) return [fullText.trim()];
  const words = fullText.trim().split(/\s+/).filter(Boolean);
  if (words.length <= count) {
    const res = new Array<string>(count).fill('');
    for (let i = 0; i < words.length; i++) res[i] = words[i];
    return res;
  }

  const totalWeight = weights.reduce((a, b) => a + Math.max(1, b), 0);
  const totalChars = words.reduce((a, w) => a + w.length + 1, 0);
  const out: string[] = [];
  let cursor = 0;

  for (let i = 0; i < count; i++) {
    if (i === count - 1) {
      out.push(words.slice(cursor).join(' '));
      break;
    }
    const targetChars = (totalChars * Math.max(1, weights[i])) / totalWeight;
    const minRemaining = count - i - 1;
    let end = cursor;
    let acc = 0;
    let bestEnd = cursor + 1;
    let bestDiff = Infinity;

    while (end < words.length - minRemaining) {
      acc += words[end].length + 1;
      end++;
      const hasCommaBonus = /[,;—–-]$/.test(words[end - 1]) ? -8 : 0;
      const diff = Math.abs(acc - targetChars) + hasCommaBonus;
      if (diff <= bestDiff) {
        bestDiff = diff;
        bestEnd = end;
      }
      if (acc > targetChars + 18) break;
    }
    out.push(words.slice(cursor, bestEnd).join(' '));
    cursor = bestEnd;
  }
  return out;
}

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

async function translateBatchLlmDirect(
  lines: string[],
  context?: SubtitleTranslateContext
): Promise<string[] | null> {
  const key = (context?.aiApiKey || '').trim();
  if (!key) return null;

  const systemPrompt =
    'Ты литературный переводчик аниме-субтитров на живой русский язык. Учитывай пол персонажей по контексту, естественные местоимения (ты/вы) и разговорную речь. Верни строго JSON массив строк точно той же длины без markdown.';
  const ctxParts: string[] = [];
  if (context?.animeTitle) ctxParts.push(`Аниме: ${context.animeTitle}`);
  if (context?.descriptionRu) ctxParts.push(`Описание: ${context.descriptionRu.slice(0, 350)}`);
  const userPrompt = `${ctxParts.length ? ctxParts.join('\n') + '\n' : ''}Переведи JSON массив из ${lines.length} реплик:\n${JSON.stringify(lines)}`;

  const parseArr = (raw: string): string[] | null => {
    const clean = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const s = clean.indexOf('[');
    const e = clean.lastIndexOf(']');
    if (s === -1 || e === -1) return null;
    const arr = JSON.parse(clean.slice(s, e + 1));
    return Array.isArray(arr) && arr.length === lines.length
      ? arr.map((x) => String(x || '').trim())
      : null;
  };

  try {
    if (key.startsWith('AIza')) {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { temperature: 0.25, responseMimeType: 'application/json' },
          }),
        }
      );
      if (!r.ok) return null;
      const json = await r.json();
      return parseArr(json?.candidates?.[0]?.content?.parts?.[0]?.text || '');
    }
    if (key.startsWith('gsk_')) {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          temperature: 0.25,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!r.ok) return null;
      const json = await r.json();
      return parseArr(json?.choices?.[0]?.message?.content || '');
    }
  } catch {
    return null;
  }
  return null;
}

async function translateBatch(
  lines: string[],
  apiBase: string,
  context?: SubtitleTranslateContext
): Promise<string[]> {
  if (lines.length === 0) return [];
  if (apiBase) {
    try {
      const res = await fetch(`${apiBase}/api/subtitles/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines,
          aiApiKey: context?.aiApiKey || '',
          context: {
            animeTitle: context?.animeTitle || '',
            descriptionRu: context?.descriptionRu || '',
          },
        }),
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
  if (context?.aiApiKey && Platform.OS !== 'web') {
    const llm = await translateBatchLlmDirect(lines, context);
    if (llm) return llm;
  }
  return translateBatchDirect(lines);
}

interface StitchedGroup {
  cueIndices: number[];
  weights: number[];
  mergedText: string;
  hasStutter: boolean;
  speakerIsFemale: boolean;
}

/**
 * Translate English reference subtitle cues to natural Russian 1:1 preserving exact timings.
 * - Uses Gemini/Groq LLM literary translation when an optional key is provided.
 * - Otherwise uses sentence-stitching + Russian anime dialogue naturalization (peer ты/вы,
 *   stutter restoration, idiom fixes, and female speaker verb agreement hints).
 */
export async function translateCuesEnToRu(
  cues: SubtitleCue[],
  serverUrl?: string,
  onPartial?: (partialCues: SubtitleCue[]) => void,
  context?: SubtitleTranslateContext
): Promise<SubtitleCue[]> {
  if (!cues.length) return [];

  const rawServer = (serverUrl || '').trim().replace(/\/+$/, '');
  const apiBase = Platform.OS === 'web' ? rawServer || 'http://localhost:4000' : rawServer;
  const useLlm = Boolean((context?.aiApiKey || '').trim());

  const femaleNames = extractFemaleNamesFromDescription(context?.descriptionRu);
  const preprocessed = cues.map((c) => preprocessCueForTranslation(c.text));

  // If using LLM, send clean individual cues in batches of 45 so LLM sees full dialogue context.
  if (useLlm) {
    const translatedAll = new Array<string>(cues.length);
    const chunks: { start: number; lines: string[] }[] = [];
    for (let i = 0; i < cues.length; ) {
      const count = chunks.length === 0 ? 30 : 45;
      const lines = cues.slice(i, i + count).map((c) => c.text.replace(/\s*\n+\s*/g, ' ').trim());
      chunks.push({ start: i, lines });
      i += count;
    }

    const first = chunks[0];
    const firstOut = await translateBatch(first.lines, apiBase, context);
    for (let i = 0; i < firstOut.length; i++) {
      translatedAll[first.start + i] = firstOut[i] || cues[first.start + i].text;
    }
    const buildRes = (limit: number) =>
      cues.slice(0, limit).map((c, idx) => ({ ...c, text: translatedAll[idx] || c.text }));

    if (onPartial && chunks.length > 1) {
      onPartial(buildRes(first.start + first.lines.length));
    }

    let cursor = 1;
    const worker = async () => {
      while (cursor < chunks.length) {
        const ch = chunks[cursor++];
        try {
          const out = await translateBatch(ch.lines, apiBase, context);
          for (let i = 0; i < out.length; i++) {
            translatedAll[ch.start + i] = out[i] || cues[ch.start + i].text;
          }
        } catch {
          for (let i = 0; i < ch.lines.length; i++) {
            translatedAll[ch.start + i] = cues[ch.start + i].text;
          }
        }
      }
    };
    await Promise.all([worker(), worker()]);
    return buildRes(cues.length);
  }

  // Keyless enhanced pipeline: stitch incomplete continuation cues (up to 3 cues max)
  const groups: StitchedGroup[] = [];
  let gi = 0;
  while (gi < cues.length) {
    const startPrep = preprocessed[gi];
    const indices = [gi];
    const weights = [Math.max(1, startPrep.text.length)];
    let merged = startPrep.text;
    let speakerFemale = false;

    if (startPrep.speakerPrefix) {
      const spLower = startPrep.speakerPrefix.toLowerCase();
      if (femaleNames.has(spLower)) speakerFemale = true;
    }
    const prevRaw = gi > 0 ? cues[gi - 1].text : '';
    const curRaw = cues[gi].text;
    if (
      !speakerFemale &&
      (/\b-chan\b|\b-тян\b|\bgirl\b|\bsister\b|\bmom\b|\bmother\b/i.test(prevRaw) ||
        FEMALE_NAME_HINTS_RE.test(prevRaw)) &&
      !/\bhe\b|\bhim\b|\bboy\b|\bbrother\b/i.test(curRaw)
    ) {
      // Weak hint only if speaker explicitly refers to female in self-description
      if (/\b(i'm a girl|my boyfriend|as a woman|like a girl)\b/i.test(curRaw)) {
        speakerFemale = true;
      }
    }

    while (indices.length < 3 && gi + 1 < cues.length) {
      const lastCue = cues[gi];
      const nextCue = cues[gi + 1];
      const gap = nextCue.startSec - lastCue.endSec;
      const endsSentence = /[.!?…:]$/.test(merged.trim());
      if (endsSentence || gap >= 1.5 || preprocessed[gi + 1].speakerPrefix) break;
      gi++;
      indices.push(gi);
      weights.push(Math.max(1, preprocessed[gi].text.length));
      merged = `${merged} ${preprocessed[gi].text}`.replace(/\s+/g, ' ').trim();
    }

    groups.push({
      cueIndices: indices,
      weights,
      mergedText: merged,
      hasStutter: startPrep.hasStutter,
      speakerIsFemale: speakerFemale,
    });
    gi++;
  }

  const translatedAll = new Array<string>(cues.length);
  const chunks: StitchedGroup[][] = [];
  let idx = 0;
  while (idx < groups.length) {
    const batch: StitchedGroup[] = [];
    let charCount = 0;
    const maxCount = chunks.length === 0 ? 25 : 35;
    while (idx < groups.length && batch.length < maxCount) {
      const g = groups[idx];
      if (batch.length > 0 && charCount + g.mergedText.length > 2600) break;
      batch.push(g);
      charCount += g.mergedText.length + 1;
      idx++;
    }
    chunks.push(batch);
  }

  const applyBatchOutput = (batch: StitchedGroup[], outLines: string[]) => {
    for (let i = 0; i < batch.length; i++) {
      const g = batch[i];
      const rawOut = outLines[i] || g.mergedText;
      const naturalized = naturalizeRussianAnimeLine(rawOut, {
        hasStutter: g.hasStutter,
        speakerIsFemale: g.speakerIsFemale,
      });
      const parts = splitTranslatedSentenceProportionally(naturalized, g.weights);
      for (let j = 0; j < g.cueIndices.length; j++) {
        const ci = g.cueIndices[j];
        translatedAll[ci] = parts[j] || cues[ci].text;
      }
    }
  };

  const firstBatch = chunks[0];
  const firstOut = await translateBatch(
    firstBatch.map((g) => g.mergedText),
    apiBase,
    context
  );
  applyBatchOutput(firstBatch, firstOut);

  const buildResult = (limitIdx: number): SubtitleCue[] =>
    cues.slice(0, limitIdx).map((c, i) => ({
      ...c,
      text: translatedAll[i] || c.text,
    }));

  const firstLastCue = firstBatch[firstBatch.length - 1];
  const firstLimit = firstLastCue
    ? firstLastCue.cueIndices[firstLastCue.cueIndices.length - 1] + 1
    : cues.length;

  if (onPartial && chunks.length > 1) {
    onPartial(buildResult(firstLimit));
  }

  const rest = chunks.slice(1);
  let cursor = 0;
  const worker = async () => {
    while (cursor < rest.length) {
      const batch = rest[cursor++];
      try {
        const out = await translateBatch(
          batch.map((g) => g.mergedText),
          apiBase,
          context
        );
        applyBatchOutput(batch, out);
      } catch {
        for (const g of batch) {
          for (const ci of g.cueIndices) {
            translatedAll[ci] = cues[ci].text;
          }
        }
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  return buildResult(cues.length);
}
