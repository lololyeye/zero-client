import { describe, expect, it } from 'vitest';
import { FR, FR_PATTERNS } from '../src/renderer/i18n.fr';
import { BUILTINS, CATEGORIES } from '../src/shared/builtins';
import { PLUGIN_MODES, POPULAR_PLUGINS, USEFUL_PLUGINS } from '../src/shared/modes';

const fr = (t: string) => FR[t] ?? FR_PATTERNS.map(([re, fn]) => { const m = re.exec(t); return m ? fn(m) : undefined; }).find((x) => x !== undefined);

describe('French settings', () => {
  it('has no empty translation', () => {
    for (const [k, v] of Object.entries(FR)) expect(v.trim(), k).not.toBe('');
  });
  it('translates every plugin description, category and mode', () => {
    const missing = [...BUILTINS.map((d) => d.description), ...Object.values(CATEGORIES), ...PLUGIN_MODES.flatMap((m) => [m.name, m.description])].filter((t) => !fr(t));
    expect(missing).toEqual([]);
  });
  it('fills in numbers and names', () => {
    expect(fr('All (124)')).toBe('Tous (124)');
    expect(fr('Gamer mode applied (3 plugins changed)')).toBe('Mode Gamer appliqué (3 plugins modifiés)');
    expect(fr('Only Focus')).toBe('Seulement Concentration');
    expect(fr('Partial on Linux')).toBe('Partiel sous Linux');
  });
});

describe('Popular and useful plugins', () => {
  it('only lists real plugins, once', () => {
    const ids = new Set(BUILTINS.map((d) => d.id));
    for (const list of [POPULAR_PLUGINS, USEFUL_PLUGINS]) {
      expect(list.filter((id) => !ids.has(id))).toEqual([]);
      expect(new Set(list).size).toBe(list.length);
    }
    expect(POPULAR_PLUGINS.filter((id) => USEFUL_PLUGINS.includes(id))).toEqual([]);
  });
});
