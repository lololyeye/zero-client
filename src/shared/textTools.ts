/**
 * Read-only text tools for messages on screen (UnitConverter, DecodeBase64, MessageColors, ToneIndicators).
 * They run in ZERO's isolated preload or in the page; plain text in, plain data out. Nothing here sends anything.
 */

const fmt = (n: number) => {
  const a = Math.abs(n);
  const r = a >= 100 ? Math.round(n) : a >= 10 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
  return String(r).replace(/\.0+$/, '');
};

type Conv = { re: RegExp; to: (v: number) => [number, string] };
const NUM = '(-?\\d+(?:[.,]\\d+)?)';
const unit = (u: string) => new RegExp(`(?<![\\w.,])${NUM}\\s?(?:${u})(?![\\w²³/])`, 'gi');
const CONVERSIONS: Conv[] = [
  { re: unit('km/h|kmh|kph'), to: (v) => [v / 1.609344, 'mph'] },
  { re: unit('mph'), to: (v) => [v * 1.609344, 'km/h'] },
  { re: new RegExp(`(?<![\\w.,])${NUM}\\s?(?:°\\s?C|ºC|celsius)(?!\\w)`, 'gi'), to: (v) => [v * 9 / 5 + 32, '°F'] },
  { re: new RegExp(`(?<![\\w.,])${NUM}\\s?(?:°\\s?F|ºF|fahrenheit)(?!\\w)`, 'gi'), to: (v) => [(v - 32) * 5 / 9, '°C'] },
  { re: unit('km|kilometers?|kilometres?'), to: (v) => [v / 1.609344, 'mi'] },
  { re: unit('mi|miles?'), to: (v) => [v * 1.609344, 'km'] },
  { re: unit('cm|centimeters?|centimetres?'), to: (v) => [v / 2.54, 'in'] },
  { re: unit('mm|millimeters?|millimetres?'), to: (v) => [v / 25.4, 'in'] },
  // "in" and " only right after the number: "5 in the morning" is not a length
  { re: new RegExp(`(?<![\\w.,])${NUM}(?:\\s?inch(?:es)?|in|")(?![\\w²³/])`, 'gi'), to: (v) => [v * 2.54, 'cm'] },
  { re: unit('ft|feet|foot|\''), to: (v) => [v * 0.3048, 'm'] },
  { re: unit('yd|yards?'), to: (v) => [v * 0.9144, 'm'] },
  { re: unit('m|meters?|metres?'), to: (v) => [v / 0.3048, 'ft'] },
  { re: unit('kg|kilos?|kilograms?|kilogrammes?'), to: (v) => [v / 0.45359237, 'lb'] },
  { re: unit('lbs?|pounds?'), to: (v) => [v * 0.45359237, 'kg'] },
  { re: unit('oz|ounces?'), to: (v) => [v * 28.349523, 'g'] },
  { re: unit('g|grams?|grammes?'), to: (v) => [v / 28.349523, 'oz'] },
  { re: unit('ml|millilit(?:er|re)s?'), to: (v) => [v / 29.57353, 'fl oz'] },
  { re: unit('l|lit(?:er|re)s?'), to: (v) => [v / 3.785412, 'gal'] },
  { re: unit('gal|gallons?'), to: (v) => [v * 3.785412, 'L'] },
];

/** Every measure found in a text with its conversion ("5 km → 3.11 mi"), at most 10, in reading order. */
export function convertUnits(text: string): string[] {
  if (typeof text !== 'string' || !text) return [];
  const found: { at: number; end: number; line: string }[] = [];
  for (const c of CONVERSIONS) {
    c.re.lastIndex = 0;
    for (const m of text.slice(0, 4000).matchAll(c.re)) {
      const at = m.index ?? 0; const end = at + m[0].length;
      if (found.some((f) => at < f.end && end > f.at)) continue; // "km/h" is not also "km"
      const v = Number(m[1]!.replace(',', '.'));
      if (!Number.isFinite(v)) continue;
      const [r, u] = c.to(v);
      found.push({ at, end, line: `${m[0].trim()} → ${fmt(r)} ${u}` });
    }
  }
  return found.sort((a, b) => a.at - b.at).slice(0, 10).map((f) => f.line);
}

/** Readable text hidden in base64 words of a message (at most 5). Binary data and plain words are left out. */
export function decodeBase64(text: string): string[] {
  if (typeof text !== 'string') return [];
  const out: string[] = [];
  for (const m of text.slice(0, 8000).matchAll(/(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{8,}={0,2}(?![A-Za-z0-9+/=_-])/g)) {
    const word = m[0];
    if (/^[a-z]+$/i.test(word) || /^\d+$/.test(word)) continue; // a plain word or number, not data
    let b64 = word.replace(/-/g, '+').replace(/_/g, '/');
    if (b64.replace(/=+$/, '').length % 4 === 1) continue;
    b64 = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
    let bytes: Uint8Array;
    try { bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); } catch { continue; }
    let s: string;
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { continue; }
    const printable = s.replace(/[^\P{C}\n\t]/gu, '');
    if (s.length < 4 || printable.length !== s.length || !/[\p{L}\p{N}]/u.test(s)) continue;
    out.push(s.slice(0, 1000));
    if (out.length >= 5) break;
  }
  return out;
}

/** Color codes written in a message (#FF0042, #f04, rgb(…) not included), unique, at most 8. */
export function hexColors(text: string): string[] {
  if (typeof text !== 'string') return [];
  const seen = new Set<string>();
  for (const m of text.slice(0, 4000).matchAll(/(?<![\w&#/])#([0-9a-f]{6}|[0-9a-f]{3})(?![\w-])/gi)) {
    seen.add('#' + m[1]!.toLowerCase());
    if (seen.size >= 8) break;
  }
  return [...seen];
}

/** Tone indicators people write after a sentence ("/j", "/srs"). */
export const TONE_INDICATORS: Record<string, string> = {
  j: 'joking', hj: 'half-joking', s: 'sarcastic', sarc: 'sarcastic', srs: 'serious', nsrs: 'not serious', lh: 'light-hearted',
  g: 'genuine', gen: 'genuine', genq: 'genuine question', pos: 'positive', neg: 'negative', neu: 'neutral', p: 'platonic',
  r: 'romantic', c: 'copypasta', l: 'lyrics', ly: 'lyrics', t: 'teasing', nm: 'not mad', nbr: 'not being rude', lu: 'a little upset',
  nf: 'not forced', nav: 'not a vent', nay: 'not at you', ay: 'at you', nbh: 'nobody here', nsb: 'not subtweeting', ref: 'reference',
  rh: 'rhetorical', rt: 'rhetorical', hyp: 'hyperbole', ex: 'exaggeration', li: 'literal', lit: 'literal', m: 'metaphor', ij: 'inside joke',
  pc: 'positive connotation', nc: 'negative connotation', th: 'threat', cb: 'clickbait', f: 'fake', q: 'quote', ot: 'off topic',
  nsx: 'non-sexual', sx: 'sexual', ui: 'unintentional', npa: 'not passive-aggressive', pa: 'passive-aggressive', imp: 'important',
};
/** The tone indicators of a message, with their meaning ("/j" → "joking"), in order, unique. */
export function toneIndicators(text: string): [string, string][] {
  if (typeof text !== 'string') return [];
  const out = new Map<string, string>();
  for (const m of text.slice(0, 4000).matchAll(/(?<![\w/:.])\/([a-z]{1,5})(?![\w/])/gi)) {
    const k = m[1]!.toLowerCase();
    if (TONE_INDICATORS[k] && !out.has('/' + k)) out.set('/' + k, TONE_INDICATORS[k]!);
  }
  return [...out];
}
