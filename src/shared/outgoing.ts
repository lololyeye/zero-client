/**
 * Text tools applied to a message the user sends (or edits), just before Discord sends it. They run in ZERO's
 * isolated preload: the page hands over the text, gets the new text back, nothing else crosses. Each one is
 * plain text in, plain text out, and leaves code blocks alone where it would change code.
 */

/** Query parameters that only exist to track who clicked a link. */
const TRACKING = new Set([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'ttclid', 'twclid', 'li_fat_id', 'mc_cid', 'mc_eid',
  'igshid', 'igsh', '_hsenc', '_hsmi', 'mkt_tok', 'vero_id', 'vero_conv', 'oly_anon_id', 'oly_enc_id', 'rb_clickid', 's_cid',
  '__s', 'ref_src', 'ref_url', 'trk', 'trkCampaign', 'sc_cid', 'wt_mc', 'scm', 'spm', 'algo_pvid', 'algo_exp_id', 'aff_platform',
  'aff_trace_key', 'terminal_id', 'share_id', 'sharer_id', 'share_source', 'share_medium', 'share_plat', 'share_session_id',
  'share_tag', 'unique_k', 'tt_from', 'u_code', 'sender_device', 'sender_web_id', 'is_from_webapp', 'is_copy_url',
]);
/** Parameters that track only on some sites (elsewhere they can mean something). */
const SITE_TRACKING: [RegExp, string[]][] = [
  [/(^|\.)(youtube\.com|youtu\.be|music\.youtube\.com)$/, ['si', 'feature', 'pp']],
  [/(^|\.)spotify\.com$/, ['si', 'context', 'nd', 'dlsi']],
  [/(^|\.)(twitter\.com|x\.com)$/, ['s', 't']],
  [/(^|\.)instagram\.com$/, ['utm_source', 'img_index']],
  [/(^|\.)tiktok\.com$/, ['_r', '_t', 'checksum', 'sec_user_id', 'social_sharing', 'timestamp', 'user_id', 'refer', 'enter_from']],
  [/(^|\.)(amazon\.[a-z.]+|amzn\.[a-z]+)$/, ['tag', 'ref', 'ref_', 'pd_rd_r', 'pd_rd_w', 'pd_rd_wg', 'pd_rd_i', 'pf_rd_p', 'pf_rd_r', 'pf_rd_s', 'pf_rd_t', 'pf_rd_i', 'pf_rd_m', 'content-id', 'psc', 'th', 'linkCode', 'linkId', 'camp', 'creative', 'creativeASIN', 'smid', 'sprefix', 'crid', 'dib', 'dib_tag', 'qid', 'sr', 'keywords']],
  [/(^|\.)reddit\.com$/, ['share_id', 'utm_name', 'rdt']],
  [/(^|\.)aliexpress\.[a-z.]+$/, ['pdp_npi', 'pdp_ext_f', 'gatewayAdapt', '_randl_shipto', 'sourceType', 'curPageLogUid']],
];

/** One link without its tracking parameters (and Amazon's "/ref=..." path part). Anything not a valid URL is returned as is. */
export function cleanUrl(link: string): string {
  let u: URL;
  try { u = new URL(link); } catch { return link; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return link;
  const host = u.hostname.toLowerCase();
  const site = SITE_TRACKING.filter(([re]) => re.test(host)).flatMap(([, keys]) => keys);
  let changed = false;
  // a copy of the keys: parameters are deleted while going through them
  for (const key of Array.from(u.searchParams.keys())) {
    if (key.toLowerCase().startsWith('utm_') || TRACKING.has(key) || site.includes(key)) { u.searchParams.delete(key); changed = true; }
  }
  if (/(^|\.)amazon\.[a-z.]+$/.test(host) && /\/ref=[^/]*$/.test(u.pathname)) { u.pathname = u.pathname.replace(/\/ref=[^/]*$/, ''); changed = true; }
  if (!changed) return link;
  let out = u.toString();
  if (!u.search && out.endsWith('?')) out = out.slice(0, -1);
  return out;
}

/** Splits text into code (```blocks``` and `inline`) and the rest, so code is never rewritten. */
function outsideCode(text: string, fn: (part: string) => string): string {
  return text.split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, i) => (i % 2 ? part : fn(part))).join('');
}

export function clearUrls(text: string): string {
  return outsideCode(text, (part) => part.replace(/https?:\/\/[^\s<>"')\]]+/g, (m) => {
    const tail = /[.,!?;:]+$/.exec(m)?.[0] ?? '';
    const core = tail ? m.slice(0, -tail.length) : m;
    return cleanUrl(core) + tail;
  }));
}

/**
 * TextReplace rules, one per line: "find => replace". "/pattern/flags => replace" is a regular expression
 * ($1... for groups). A rule that cannot be read is skipped.
 */
export interface ReplaceRule { find: string | RegExp; to: string }
export function parseRules(lines: string[]): ReplaceRule[] {
  const out: ReplaceRule[] = [];
  for (const line of lines) {
    const i = line.indexOf('=>');
    if (i < 1) continue;
    const find = line.slice(0, i).trim(); const to = line.slice(i + 2).trim();
    if (!find) continue;
    const re = /^\/(.+)\/([gimsuy]*)$/.exec(find);
    if (re) {
      if (re[1]!.length > 200) continue;
      try { out.push({ find: new RegExp(re[1]!, re[2]!.includes('g') ? re[2]! : re[2]! + 'g'), to }); } catch { /* invalid pattern: skipped */ }
    } else out.push({ find, to });
  }
  return out;
}
export function applyRules(text: string, rules: ReplaceRule[]): string {
  if (!rules.length) return text;
  return outsideCode(text, (part) => {
    for (const r of rules) part = typeof r.find === 'string' ? part.split(r.find).join(r.to) : part.replace(r.find, r.to);
    return part;
  });
}

/**
 * SendTimestamps: <t:15:30>, <t:2026-12-24 18:00>, <t:tomorrow 9:00>, <t:+2h>, <t:+45m>, <t:+3d>, optionally with a
 * Discord style after a bar: <t:15:30|R>. They become Discord timestamps (<t:unix:style>), which every reader sees
 * in their own time zone. Discord's own numeric form (<t:1700000000:R>) is left as it is.
 */
const STYLES = new Set(['t', 'T', 'd', 'D', 'f', 'F', 'R']);
export function sendTimestamps(text: string, now: Date = new Date()): string {
  return outsideCode(text, (part) => part.replace(/<t:([^>|]{1,40})(?:\|([tTdDfFR]))?>/g, (m, body: string, style?: string) => {
    const b = body.trim();
    if (/^-?\d+(:[tTdDfFR])?$/.test(b)) return m;
    let at: Date | null = null; let def = 't';
    const rel = /^\+(\d{1,4})\s*(m|min|h|d|w)$/i.exec(b);
    // 15:30, 15h30, 15h, 3pm, 3:30 pm (a bare number is not a time)
    const clock = (s: string): [number, number] | null => {
      const c = /^(\d{1,2})(?:([:h])(\d{2})?)?\s*(am|pm)?$/i.exec(s.trim());
      if (!c || (!c[2] && !c[4]) || (c[2] === ':' && !c[3])) return null;
      let hh = Number(c[1]); const mm = c[3] ? Number(c[3]) : 0;
      const ap = c[4]?.toLowerCase();
      if (ap && (hh < 1 || hh > 12)) return null;
      if (ap === 'pm' && hh < 12) hh += 12;
      if (ap === 'am' && hh === 12) hh = 0;
      return hh < 24 && mm < 60 ? [hh, mm] : null;
    };
    if (rel) {
      const n = Number(rel[1]); const unit = rel[2]!.toLowerCase();
      const ms = unit.startsWith('m') ? 60e3 : unit === 'h' ? 3600e3 : unit === 'd' ? 86400e3 : 604800e3;
      at = new Date(now.getTime() + n * ms); def = 'R';
    } else {
      const date = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](.+))?$/.exec(b);
      const day = /^(today|tomorrow)(?:\s+(.+))?$/i.exec(b);
      if (date) {
        const t = date[4] ? clock(date[4]) : [0, 0];
        if (t) { at = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]), t[0], t[1]); def = date[4] ? 'f' : 'D'; }
      } else if (day) {
        const t = day[2] ? clock(day[2]) : [now.getHours(), now.getMinutes()];
        if (t) { at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (day[1]!.toLowerCase() === 'tomorrow' ? 1 : 0), t[0], t[1]); def = 'f'; }
      } else {
        const t = clock(b);
        if (t) at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), t[0], t[1]);
      }
    }
    if (!at || Number.isNaN(at.getTime())) return m;
    return `<t:${Math.floor(at.getTime() / 1000)}:${style && STYLES.has(style) ? style : def}>`;
  }));
}

/** Unindent: removes the indentation every line of a ```code block``` shares (pasted from an editor). */
export function unindent(text: string): string {
  return text.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (m, lang: string, code: string) => {
    const lines = code.split('\n');
    const widths = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
    const cut = widths.length ? Math.min(...widths) : 0;
    if (!cut) return m;
    return '```' + lang + '\n' + lines.map((l) => l.slice(Math.min(cut, /^[ \t]*/.exec(l)![0].length))).join('\n') + '```';
  });
}

/**
 * WriteUpperCase: the first letter of each sentence becomes a capital. Links, mentions, emojis, commands and code
 * are left alone, and so is a word that already has a capital or a digit inside (iPhone, x86).
 */
export function writeUpperCase(text: string): string {
  return outsideCode(text, (part) => part.replace(/(^|[.!?]\s+|\n\s*)([a-zà-öø-ÿ][^\s.!?]*)/g, (m, lead: string, word: string, at: number) => {
    // the whole token (up to the next space) decides: www.site.com, a:b and mentions stay as typed
    const token = /^\S*/.exec(part.slice(at + lead.length))![0];
    if (/^(https?:|www\.)/i.test(token) || /[A-Z0-9]/.test(word.slice(1)) || /[:/@]/.test(token)) return m;
    return lead + word[0]!.toUpperCase() + word.slice(1);
  }));
}

/** NormalizeMessageLinks: links to Discord messages from Canary or PTB point to the normal app. */
export function normalizeMessageLinks(text: string): string {
  return outsideCode(text, (part) => part.replace(/https:\/\/(?:canary\.|ptb\.)(discord(?:app)?\.com\/channels\/)/g, 'https://$1'));
}

/** Everything the enabled text plugins do to one outgoing message, in a fixed order. */
export function transformOutgoing(text: string, on: { clearUrls?: boolean; textReplace?: string[]; sendTimestamps?: boolean; unindent?: boolean; writeUpperCase?: boolean; normalizeMessageLinks?: boolean }, now?: Date): string {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  if (on.textReplace?.length) out = applyRules(out, parseRules(on.textReplace));
  if (on.sendTimestamps) out = sendTimestamps(out, now);
  if (on.clearUrls) out = clearUrls(out);
  if (on.normalizeMessageLinks) out = normalizeMessageLinks(out);
  if (on.writeUpperCase && !/^[/!.?$]/.test(out)) out = writeUpperCase(out);
  if (on.unindent) out = unindent(out);
  return out.trim() ? out : text;
}
