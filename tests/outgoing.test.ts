import { describe, expect, it } from 'vitest';
import { applyRules, cleanUrl, clearUrls, parseRules, sendTimestamps, transformOutgoing, unindent } from '../src/shared/outgoing';
import { appLink, emojiMarkdown, imageSearchUrl, isTracking, replaceSearch } from '../src/shared/links';

describe('ClearURLs', () => {
  it('removes tracking parameters and keeps the rest', () => {
    expect(cleanUrl('https://example.com/a?utm_source=x&id=5&fbclid=abc')).toBe('https://example.com/a?id=5');
    expect(cleanUrl('https://youtu.be/dQw4w9WgXcQ?si=abcdef')).toBe('https://youtu.be/dQw4w9WgXcQ');
    expect(cleanUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42&si=x')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42');
    expect(cleanUrl('https://open.spotify.com/track/123?si=abc')).toBe('https://open.spotify.com/track/123');
    expect(cleanUrl('https://x.com/user/status/1?s=20&t=abc')).toBe('https://x.com/user/status/1');
    expect(cleanUrl('https://www.amazon.fr/dp/B000/ref=sr_1_1?keywords=x&qid=1')).toBe('https://www.amazon.fr/dp/B000');
  });
  it('leaves site parameters alone on other sites, and non links untouched', () => {
    expect(cleanUrl('https://example.com/?s=search&t=1')).toBe('https://example.com/?s=search&t=1');
    expect(cleanUrl('not a url')).toBe('not a url');
  });
  it('cleans links inside text, keeps punctuation and code', () => {
    expect(clearUrls('look https://a.com/?utm_medium=x, ok')).toBe('look https://a.com/, ok');
    expect(clearUrls('`https://a.com/?utm_medium=x`')).toBe('`https://a.com/?utm_medium=x`');
  });
});

describe('TextReplace', () => {
  it('replaces plain text and regular expressions, skips bad rules', () => {
    const rules = parseRules(['brb => be right back', '/(\\d+)e/ => $1€', 'broken', '/[/ => x']);
    expect(rules).toHaveLength(2);
    expect(applyRules('brb, 5e', rules)).toBe('be right back, 5€');
    expect(applyRules('```brb```', rules)).toBe('```brb```');
  });
});

describe('SendTimestamps', () => {
  const now = new Date(2026, 10, 29, 12, 0);
  const unix = (d: Date) => Math.floor(d.getTime() / 1000);
  it('turns times into Discord timestamps', () => {
    expect(sendTimestamps('at <t:15:30>', now)).toBe(`at <t:${unix(new Date(2026, 10, 29, 15, 30))}:t>`);
    expect(sendTimestamps('<t:3pm|R>', now)).toBe(`<t:${unix(new Date(2026, 10, 29, 15, 0))}:R>`);
    expect(sendTimestamps('<t:18h>', now)).toBe(`<t:${unix(new Date(2026, 10, 29, 18, 0))}:t>`);
    expect(sendTimestamps('<t:tomorrow 9:00>', now)).toBe(`<t:${unix(new Date(2026, 10, 30, 9, 0))}:f>`);
    expect(sendTimestamps('<t:2026-12-24 18:00>', now)).toBe(`<t:${unix(new Date(2026, 11, 24, 18, 0))}:f>`);
    expect(sendTimestamps('<t:+2h>', now)).toBe(`<t:${unix(now) + 7200}:R>`);
  });
  it('leaves Discord timestamps and nonsense alone', () => {
    expect(sendTimestamps('<t:1700000000:R>', now)).toBe('<t:1700000000:R>');
    expect(sendTimestamps('<t:hello>', now)).toBe('<t:hello>');
    expect(sendTimestamps('<t:25:00>', now)).toBe('<t:25:00>');
    expect(sendTimestamps('<t:15>', now)).toBe('<t:15>');
  });
});

describe('Unindent and the whole chain', () => {
  it('removes shared indentation in code blocks only', () => {
    expect(unindent('```js\n    a();\n      b();\n```')).toBe('```js\na();\n  b();\n```');
    expect(unindent('    not code')).toBe('    not code');
  });
  it('runs only the plugins that are on and never empties a message', () => {
    expect(transformOutgoing('https://a.com/?utm_source=1', {})).toBe('https://a.com/?utm_source=1');
    expect(transformOutgoing('https://a.com/?utm_source=1', { clearUrls: true })).toBe('https://a.com/');
    expect(transformOutgoing('x', { textReplace: ['x => '] })).toBe('x');
  });
});

describe('links', () => {
  it('OpenInApp', () => {
    expect(appLink('https://open.spotify.com/track/abc123?si=1', { spotify: true })).toBe('spotify:track:abc123');
    expect(appLink('https://open.spotify.com/intl-fr/album/xyz', { spotify: true })).toBe('spotify:album:xyz');
    expect(appLink('https://open.spotify.com/track/abc', { steam: true })).toBeNull();
    expect(appLink('https://store.steampowered.com/app/10/', { steam: true })).toBe('steam://openurl/https://store.steampowered.com/app/10/');
    expect(appLink('https://tidal.com/browse/track/42', { tidal: true })).toBe('tidal://track/42');
    expect(appLink('http://open.spotify.com/track/a', { spotify: true })).toBeNull();
  });
  it('ReplaceGoogleSearch', () => {
    expect(replaceSearch('https://www.google.com/search?q=hello%20world', 'duckduckgo')).toBe('https://duckduckgo.com/?q=hello%20world');
    expect(replaceSearch('https://www.google.com/maps?q=x', 'duckduckgo')).toBeNull();
    expect(replaceSearch('https://evil.com/search?q=x', 'brave')).toBeNull();
  });
  it('ReverseImageSearch and CopyEmojiMarkdown', () => {
    expect(imageSearchUrl('https://cdn.discordapp.com/a.png', 'tineye')).toBe('https://www.tineye.com/search?url=https%3A%2F%2Fcdn.discordapp.com%2Fa.png');
    expect(imageSearchUrl('file:///c:/x.png', 'google')).toBeNull();
    expect(emojiMarkdown('https://cdn.discordapp.com/emojis/1026533070955872337.webp?size=48', ':blobcatcozy:')).toBe('<:blobcatcozy:1026533070955872337>');
    expect(emojiMarkdown('https://cdn.discordapp.com/emojis/1026533070955872337.gif', ':party:')).toBe('<a:party:1026533070955872337>');
    expect(emojiMarkdown('https://cdn.discordapp.com/emojis/1026533070955872337.webp?animated=true', 'dance')).toBe('<a:dance:1026533070955872337>');
    expect(emojiMarkdown('https://example.com/emojis/1026533070955872337.png', ':x:')).toBeNull();
  });
  it('NoTrack blocks analytics only', () => {
    expect(isTracking('https://discord.com/api/v9/science')).toBe(true);
    expect(isTracking('https://discord.com/api/v10/metrics/v2')).toBe(true);
    expect(isTracking('https://o64374.ingest.sentry.io/api/1/envelope/')).toBe(true);
    expect(isTracking('https://discord.com/api/v9/channels/1/messages')).toBe(false);
    expect(isTracking('https://discord.com/api/v9/sciencefair')).toBe(false);
  });
});

describe('PinDMs data', async () => {
  const { sanitizeData, isDataPlugin } = await import('../src/shared/pluginData');
  it('keeps only channel IDs, without duplicates, at most 50', () => {
    expect(isDataPlugin('pinDms')).toBe(true);
    expect(sanitizeData('pinDms', { ids: ['123456789012345678', 'x', '123456789012345678', 5, '98765432109876543'] })).toEqual({ ids: ['123456789012345678', '98765432109876543'] });
    expect(sanitizeData('pinDms', { ids: Array.from({ length: 80 }, (_, i) => '1000000000000000' + String(i).padStart(3, '0')) }).ids).toHaveLength(50);
    expect(sanitizeData('pinDms', null)).toEqual({ ids: [] });
  });
});
