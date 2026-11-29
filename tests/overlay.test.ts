import { describe, expect, it } from 'vitest';
import { overlayBounds, overlayLook, parsePos } from '../src/main/voiceOverlay';
import { BUILTINS, sanitizeBuiltin } from '../src/shared/builtins';

const screen = { x: 0, y: 0, width: 1920, height: 1040 };
const base = { corner: 'tl', show: 'all', size: 'normal' };

describe('VoiceOverlay placement', () => {
  it('reads a moved position', () => {
    expect(parsePos('300,-20')).toEqual({ x: 300, y: -20 });
    for (const bad of ['', 'x,y', '1;2', '1,2,3', '9999999,1', 42, null]) expect(parsePos(bad)).toBeNull();
  });
  it('keeps a moved overlay where it was dropped, inside the screen', () => {
    expect(overlayBounds(screen, { ...base, corner: 'custom', pos: '700,400' }, 3)).toMatchObject({ x: 700, y: 400 });
    const off = overlayBounds(screen, { ...base, corner: 'custom', pos: '5000,-300' }, 3);
    expect(off.x).toBe(1920 - off.width); expect(off.y).toBe(0);
    // a second screen on the left
    expect(overlayBounds({ x: -1280, y: 0, width: 1280, height: 1000 }, { ...base, corner: 'custom', pos: '-1000,500' }, 2)).toMatchObject({ x: -1000, y: 500 });
  });
  it('never goes above or left of a screen smaller than itself', () => {
    expect(overlayBounds({ x: 0, y: 0, width: 100, height: 50 }, { ...base, corner: 'custom', pos: '640,333' }, 3)).toMatchObject({ x: 0, y: 0 });
  });
  it('falls back to the top left corner when nothing was saved', () => {
    expect(overlayBounds(screen, { ...base, corner: 'custom', pos: '' }, 2)).toMatchObject({ x: 12, y: 12 });
  });
  it('is shorter without the channel name', () => {
    expect(overlayBounds(screen, base, 3, false).height).toBeLessThan(overlayBounds(screen, base, 3, true).height);
  });
});

describe('VoiceOverlay look', () => {
  it('only lets fixed words and checked colors through', () => {
    expect(overlayLook({ ...base, style: 'pills', bg: 'black', opacity: '50', speak: 'gold', channel: false }))
      .toEqual({ style: 'pills', bg: '#000000', light: false, speak: '#f0b232', opacity: 0.5, channel: false });
    const bad = overlayLook({ ...base, style: '</style>', bg: 'url(x)', opacity: '1000', speak: 'red;x' });
    expect(bad).toEqual({ style: 'card', bg: '#111214', light: false, speak: '#23a55a', opacity: 0.7, channel: true });
  });
  it('uses the theme colors when asked, and ignores bad ones', () => {
    expect(overlayLook({ ...base, bg: 'theme', speak: 'theme' }, { background: '#102030', accent: '#7c8cff' })).toMatchObject({ bg: '#102030', speak: '#7c8cff' });
    expect(overlayLook({ ...base, bg: 'theme', speak: 'theme' }, { background: 'red', accent: 'var(--x)' })).toMatchObject({ bg: '#111214', speak: '#23a55a' });
  });
  it('keeps the saved position through the settings check', () => {
    const def = BUILTINS.find((d) => d.id === 'voiceOverlay')!;
    const s = sanitizeBuiltin(def, { enabled: true, settings: { corner: 'custom', pos: '120,80', style: 'minimal' } }).settings;
    expect(s).toMatchObject({ corner: 'custom', pos: '120,80', style: 'minimal', bg: 'dark', channel: true });
  });
});
