import { describe, expect, it } from 'vitest';
import { chromeUserAgent, resolveChoice, gameSource } from '../src/main/capture';

describe('chromeUserAgent', () => {
  it('is a plain Chrome UA for the running Chromium major, without Electron or app tokens', () => {
    const ua = chromeUserAgent('156.0.8078.100');
    expect(ua).toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
    expect(ua).not.toMatch(/Electron|ZERO/i);
  });
});

describe('resolveChoice', () => {
  const listed = new Map([['screen:0:0', 'Screen 1'], ['window:42:0', 'Game']]);
  it('accepts only listed sources', () => {
    expect(resolveChoice(listed, 'window:42:0', true, true)).toEqual({ id: 'window:42:0', name: 'Game', audio: true });
    expect(resolveChoice(listed, 'window:99:0', true, true)).toBeNull();
    expect(resolveChoice(listed, { id: 'screen:0:0' }, true, true)).toBeNull();
  });
  it('never adds audio the page did not request, and needs a real true', () => {
    expect(resolveChoice(listed, 'screen:0:0', true, false)?.audio).toBe(false);
    expect(resolveChoice(listed, 'screen:0:0', 'yes', true)?.audio).toBe(false);
  });
});

describe('the game being played comes first in the share picker', () => {
  const src = [
    { id: 'screen:0', name: 'Screen 1', kind: 'screen' },
    { id: 'window:1', name: 'Discord', kind: 'window' },
    { id: 'window:2', name: 'Fortnite  ', kind: 'window' },
    { id: 'window:3', name: 'VALORANT  ', kind: 'window' },
    { id: 'window:4', name: 'Minecraft 1.21.4 - Singleplayer', kind: 'window' },
  ];
  it('finds the game window by its title', () => {
    expect(gameSource(src, 'Fortnite')).toBe('window:2');
    expect(gameSource(src, 'VALORANT')).toBe('window:3');
    expect(gameSource(src, 'Minecraft')).toBe('window:4');
  });
  it('never picks a screen, a short or a missing name', () => {
    expect(gameSource([{ id: 'screen:0', name: 'Fortnite', kind: 'screen' }], 'Fortnite')).toBeNull();
    expect(gameSource(src, 'Go')).toBeNull();
    expect(gameSource(src, null)).toBeNull();
    expect(gameSource(src, 'Elden Ring')).toBeNull();
  });
});
