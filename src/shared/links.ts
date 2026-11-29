/**
 * Links ZERO hands to the system (ZERO's main process), for the plugins that change where a link goes:
 * OpenInApp, ReplaceGoogleSearch, ReverseImageSearch, CopyEmojiMarkdown, NoTrack. Pure functions: URL in, URL out.
 */

export type AppKind = 'spotify' | 'steam' | 'tidal' | 'epic' | 'apple';

/** OpenInApp: the app link for a web link, or null when it stays in the browser. */
export function appLink(link: string, apps: Partial<Record<AppKind, boolean>>): string | null {
  let u: URL;
  try { u = new URL(link); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  if (apps.spotify && host === 'open.spotify.com') {
    const m = /^\/(?:intl-[a-z-]+\/)?(track|album|artist|playlist|show|episode|user)\/([A-Za-z0-9]+)/.exec(u.pathname);
    if (m) return `spotify:${m[1]}:${m[2]}`;
  }
  if (apps.steam && /^(store\.steampowered\.com|steamcommunity\.com|help\.steampowered\.com)$/.test(host)) return `steam://openurl/${u.toString()}`;
  if (apps.tidal && /^(www\.|listen\.)?tidal\.com$/.test(host)) {
    const m = /^\/(?:browse\/)?(track|album|artist|playlist|video|mix)\/([\w-]+)/.exec(u.pathname);
    if (m) return `tidal://${m[1]}/${m[2]}`;
  }
  if (apps.epic && host === 'store.epicgames.com') return `com.epicgames.launcher://store${u.pathname.replace(/^\/[a-z]{2}(-[A-Z]{2})?(?=\/)/, '')}`;
  if (apps.apple && host === 'music.apple.com') return `itmss://${host}${u.pathname}${u.search}`;
  return null;
}

export const SEARCH_ENGINES: Record<string, string> = {
  duckduckgo: 'https://duckduckgo.com/?q=',
  brave: 'https://search.brave.com/search?q=',
  bing: 'https://www.bing.com/search?q=',
  startpage: 'https://www.startpage.com/do/search?query=',
  ecosia: 'https://www.ecosia.org/search?q=',
  qwant: 'https://www.qwant.com/?q=',
  kagi: 'https://kagi.com/search?q=',
  yandex: 'https://yandex.com/search/?text=',
};

/** ReplaceGoogleSearch: Discord's "Search with Google" link sent to another engine (null: not a Google search). */
export function replaceSearch(link: string, engine: string): string | null {
  const base = SEARCH_ENGINES[engine];
  if (!base) return null;
  let u: URL;
  try { u = new URL(link); } catch { return null; }
  if (!/^(www\.)?google\.[a-z.]+$/.test(u.hostname) || u.pathname !== '/search') return null;
  const q = u.searchParams.get('q');
  return q ? base + encodeURIComponent(q) : null;
}

export const IMAGE_ENGINES: Record<string, { label: string; url: string }> = {
  google: { label: 'Google Lens', url: 'https://lens.google.com/uploadbyurl?url=' },
  bing: { label: 'Bing', url: 'https://www.bing.com/images/search?view=detailv2&iss=sbi&q=imgurl:' },
  yandex: { label: 'Yandex', url: 'https://yandex.com/images/search?rpt=imageview&url=' },
  tineye: { label: 'TinEye', url: 'https://www.tineye.com/search?url=' },
  saucenao: { label: 'SauceNAO', url: 'https://saucenao.com/search.php?url=' },
  iqdb: { label: 'IQDB', url: 'https://iqdb.org/?url=' },
};
/** ReverseImageSearch: the search page for one public image link (https only). */
export function imageSearchUrl(image: string, engine: string): string | null {
  const e = IMAGE_ENGINES[engine];
  if (!e || !/^https:\/\//i.test(image)) return null;
  return e.url + encodeURIComponent(image);
}

/** CopyEmojiMarkdown: <:name:id> (or <a:name:id>) from a custom emoji picture and its alt text (":name:"). */
export function emojiMarkdown(src: string, alt: string): string | null {
  const m = /^https:\/\/(?:cdn|media)\.discordapp\.(?:com|net)\/emojis\/(\d{15,22})\.(png|webp|gif|avif)(\?.*)?$/i.exec(src);
  const name = /^:?([\w~-]{2,32}):?$/.exec(alt.trim())?.[1];
  if (!m || !name) return null;
  const animated = m[2]!.toLowerCase() === 'gif' || /[?&]animated=true/.test(m[3] ?? '');
  return `<${animated ? 'a' : ''}:${name.replace(/~\d+$/, '')}:${m[1]}>`;
}

/** NoTrack: Discord's analytics, metrics and crash reports (Sentry). Only these are blocked. */
export const TRACKING_URLS = [
  'https://discord.com/api/v*/science', 'https://discord.com/api/v*/science*', 'https://discord.com/api/v*/metrics*',
  'https://*.discord.com/api/v*/science*', 'https://*.discord.com/api/v*/metrics*',
  'https://discord.com/error-reporting-proxy/*', 'https://*.sentry.io/*', 'https://sentry.io/*',
];
export function isTracking(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (host === 'sentry.io' || host.endsWith('.sentry.io')) return true;
  if (host !== 'discord.com' && !host.endsWith('.discord.com')) return false;
  return /^\/api\/v\d+\/(science|metrics)(\/|$)/.test(u.pathname) || u.pathname.startsWith('/error-reporting-proxy/');
}
