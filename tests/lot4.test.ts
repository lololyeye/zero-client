import { describe, expect, it } from 'vitest';
import { BUILTINS, BUILTIN_IDS, sanitizeBuiltins } from '../src/shared/builtins';
import { applyPluginSet, modePlugins, PLUGIN_MODES } from '../src/shared/modes';
import { convertUnits, decodeBase64, hexColors, toneIndicators } from '../src/shared/textTools';
import { normalizeMessageLinks, transformOutgoing, writeUpperCase } from '../src/shared/outgoing';

describe('plugin modes', () => {
  it('only name plugins that exist, once each, with unique mode ids', () => {
    expect(new Set(PLUGIN_MODES.map((m) => m.id)).size).toBe(PLUGIN_MODES.length);
    for (const m of PLUGIN_MODES) {
      expect(m.plugins.filter((id) => !BUILTIN_IDS.has(id)), m.id).toEqual([]);
      expect(new Set(m.plugins).size, m.id).toBe(m.plugins.length);
      expect(m.plugins.length).toBeGreaterThanOrEqual(5);
    }
  });
  it('leave out plugins a system cannot run', () => {
    const fun = { ...PLUGIN_MODES[0]!, plugins: ['noMiddleClickPaste', 'clearUrls', 'nope'] };
    expect(modePlugins(fun, 'win32')).toEqual(['clearUrls']);
    expect(modePlugins(fun, 'linux')).toEqual(['noMiddleClickPaste', 'clearUrls']);
  });
  it('add turns a set on and keeps the rest, only turns the rest off, settings stay', () => {
    const all = sanitizeBuiltins({ oneko: { enabled: true, settings: { speed: '16' } }, clearUrls: { enabled: false } });
    const added = applyPluginSet(all, ['clearUrls', 'noTrack', 'unknown', 5], 'add', 'win32');
    expect(added.clearUrls!.enabled && added.noTrack!.enabled && added.oneko!.enabled).toBe(true);
    expect(added.oneko!.settings.speed).toBe('16');
    expect(added.callTimer).toBe(all.callTimer); // untouched entries are the same objects
    const only = applyPluginSet(all, ['clearUrls'], 'only', 'win32');
    expect(Object.entries(only).filter(([, s]) => s.enabled).map(([id]) => id)).toEqual(['clearUrls']);
    expect(only.oneko!.settings.speed).toBe('16');
    expect(Object.values(applyPluginSet(all, ['noMiddleClickPaste'], 'only', 'win32')).some((s) => s.enabled)).toBe(false);
    expect(applyPluginSet(all, 'junk', 'add', 'win32')).toEqual(all);
  });
  it('every new plugin is reachable from at least one mode or has a clear reason', () => {
    const inModes = new Set(PLUGIN_MODES.flatMap((m) => m.plugins));
    const third = ['writeUpperCase', 'messageColors', 'toneIndicators', 'unitConverter', 'decodeBase64', 'pinIcon', 'copyUserMention', 'declutter', 'hideChatButtons', 'snowfall', 'keyboardSounds', 'keywordNotify', 'friendNotifications', 'recentDmSwitcher', 'fullVcPfp', 'noRoleHeaders', 'betterNsfwTag', 'normalizeMessageLinks'];
    expect(third.filter((id) => !inModes.has(id) && id !== 'writeUpperCase')).toEqual([]);
    expect(BUILTINS.filter((d) => third.includes(d.id))).toHaveLength(third.length);
  });
});

describe('UnitConverter', () => {
  it('converts common measures both ways, in reading order', () => {
    expect(convertUnits('it is 5 km away and 20°C')).toEqual(['5 km → 3.11 mi', '20°C → 68 °F']);
    expect(convertUnits('drove at 100 km/h')).toEqual(['100 km/h → 62.1 mph']);
    expect(convertUnits('6ft tall, 180 lbs')).toEqual(['6ft → 1.83 m', '180 lbs → 81.6 kg']);
    expect(convertUnits('2,5 kg')).toEqual(['2,5 kg → 5.51 lb']);
    expect(convertUnits('12in screen')).toEqual(['12in → 30.5 cm']);
  });
  it('does not read normal words as units', () => {
    expect(convertUnits('see you at 5 in the morning')).toEqual([]);
    expect(convertUnits('I am 5 mins late, room 12a, v2.5m')).toEqual([]);
    expect(convertUnits('')).toEqual([]);
  });
});

describe('DecodeBase64, MessageColors, ToneIndicators', () => {
  it('decodes readable base64 only', () => {
    expect(decodeBase64('secret: aGVsbG8gd29ybGQ= ok')).toEqual(['hello world']);
    expect(decodeBase64('url-safe: aGk_aGk-aGk')).toEqual(['hi?hi>hi']);
    expect(decodeBase64('just some normalwords and 1234567890')).toEqual([]);
    expect(decodeBase64('binary: /////w==')).toEqual([]);
  });
  it('finds color codes, not channel names or anchors', () => {
    expect(hexColors('use #FF0042 or #abc, not #general and not a.com/#fff')).toEqual(['#ff0042', '#abc']);
  });
  it('explains tone indicators, not paths', () => {
    expect(toneIndicators('that was great /j /srs /J and/or a.com/s /zz')).toEqual([['/j', 'joking'], ['/srs', 'serious']]);
  });
});

describe('WriteUpperCase and NormalizeMessageLinks', () => {
  it('capitalizes sentences, not links, mentions or brand names', () => {
    expect(writeUpperCase('hello there. how are you? fine')).toBe('Hello there. How are you? Fine');
    expect(writeUpperCase('iphone is ok. https://a.com is a link')).toBe('Iphone is ok. https://a.com is a link');
    expect(writeUpperCase('iPhone rocks')).toBe('iPhone rocks');
    expect(writeUpperCase('`code here` text')).toBe('`code here` text');
    expect(writeUpperCase('éte. àla')).toBe('Éte. Àla');
    expect(writeUpperCase('ok.done')).toBe('Ok.done');
    expect(writeUpperCase('www.site.com now. a:b')).toBe('www.site.com now. a:b');
  });
  it('leaves commands alone in the chain', () => {
    expect(transformOutgoing('/giphy cat', { writeUpperCase: true })).toBe('/giphy cat');
    expect(transformOutgoing('hey', { writeUpperCase: true })).toBe('Hey');
  });
  it('normalizes canary and ptb message links', () => {
    expect(normalizeMessageLinks('see https://canary.discord.com/channels/1/2/3 and https://ptb.discordapp.com/channels/@me/4'))
      .toBe('see https://discord.com/channels/1/2/3 and https://discordapp.com/channels/@me/4');
    expect(normalizeMessageLinks('https://canary.discord.com/download')).toBe('https://canary.discord.com/download');
  });
});
