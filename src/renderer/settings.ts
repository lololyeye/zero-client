import {
  BG_AREAS, compileThemeCss, isTransparent, lintCustomCss, PRESET_IDS,
  type Anchors, type BackgroundLayer, type BgArea, type Theme,
} from '../shared/theme';
import { type Config, type LayoutProfile, type PerfOptions, type PerfProfile } from '../shared/config';
import { PERMISSIONS, type PluginInfo } from '../shared/plugin';
import { BUILTINS, CATEGORIES, supportOn, type BuiltinDef, type SettingValue } from '../shared/builtins';
import { modePlugins, PLUGIN_MODES, POPULAR_PLUGINS, USEFUL_PLUGINS, type PluginMode } from '../shared/modes';
import { setLang, tr } from './i18n';
import { contrastIssues, fixContrast, generatePalette, type PaletteMode } from '../shared/themeStudio';
import type { Channel } from '../shared/ipc';
import type { MediaStream, PerfSnapshot } from '../main/perf';
import type { CompatReport } from '../main/inject';
import type { UpdateState } from '../main/updates';

interface AppState {
  config: Config; plugins: PluginInfo[]; notes: string[]; compat: CompatReport | null; startupMs: number | null;
  safeMode: boolean; version: string; electron: string; chrome: string; pluginsDir: string; perf: PerfOptions; missingImages: string[];
  update: UpdateState | null;
  platform: 'win32' | 'linux';
  lang: 'en' | 'fr';
  workspaces: { id: string; name: string; themeId: string; layoutId: string; profile: string; plugins: number }[];
}
declare global { interface Window { zero: { invoke(c: Channel, ...a: unknown[]): Promise<{ ok: boolean; data?: any; error?: string }>; onState(cb: (s: AppState) => void): () => void; onUpdate(cb: (s: UpdateState) => void): () => void } } }

let state: AppState;
/** Working copy of the ACTIVE theme. Every edit is sent to main, which validates, applies to Discord and persists. */
let draft: Theme;
let current = 'themes';
let shown: string | null = null;
let perfTimer: number | undefined;
let previewRoute: 'guild' | 'dm' = 'guild';
let bgArea: BgArea = 'chat';
const perfHistory: number[] = [];
const scrollPos = new Map<string, number>();
const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;
const scroller = () => $('#scroller');

async function call(ch: Channel, ...args: unknown[]) {
  const r = await window.zero.invoke(ch, ...args);
  if (!r.ok) { toast(r.error ?? 'Something went wrong', true); throw new Error(r.error); }
  return r.data;
}
let toastTimer: number | undefined;
function toast(msg: string, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.className = err ? 'err' : ''), 2800);
}

type Child = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && k !== 'list') (el as any)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c) el.append(c);
  return el;
}

const ICONS: Record<string, string> = {
  themes: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><circle cx="17" cy="17" r="4"/>',
  colors: '<path d="M12 3s6 6.2 6 11a6 6 0 0 1-12 0c0-4.8 6-11 6-11Z"/>',
  appearance: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  backgrounds: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  layout: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16M9 10h12"/>',
  performance: '<path d="M13 3 5 14h6l-1 7 8-11h-6l1-7Z"/>',
  general: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  plugins: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  shortcuts: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8"/>',
  backups: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  advanced: '<path d="M12 3 5 6v5c0 4.4 3 8.4 7 10 4-1.6 7-5.6 7-10V6l-7-3Z"/>',
  about: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  linux: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4M7 9l3 2-3 2M12 13h4"/>',
  workspaces: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7M17.5 14v7"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
};
function icon(name: string, size = 18): Element {
  const t = document.createElement('template');
  t.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
  return t.content.firstElementChild!;
}

// ---- controls ----
const row = (title: string, desc: string, ctl: Child) =>
  h('div', { class: 'row' }, h('div', { class: 'txt' }, h('div', { class: 't' }, title), desc ? h('div', { class: 'd' }, desc) : null), ctl ? h('div', { class: 'c' }, ctl) : null);
const rows = (...r: Child[]) => h('div', { class: 'rows' }, ...r);
const btn = (label: Child, onclick: () => unknown, cls = '', extra: Record<string, any> = {}) => h('button', { class: 'btn ' + cls, onclick, ...extra }, label);
const toggle = (on: boolean, fn: (v: boolean) => void, label?: string) => {
  const i = h('input', { type: 'checkbox', checked: on, 'aria-label': label, onchange: () => fn(i.checked) });
  return h('label', { class: 'switch' }, i, h('i'));
};
function range(v: number, min: number, max: number, step: number, fn: (v: number) => void, fmt: (v: number) => string = String) {
  const out = h('span', { class: 'val' }, fmt(v));
  const i = h('input', { type: 'range', min, max, step, value: v });
  const paint = () => { i.style.setProperty('--p', `${((+i.value - min) / (max - min)) * 100}%`); i.setAttribute('aria-valuetext', fmt(+i.value)); };
  i.addEventListener('input', () => { out.textContent = fmt(+i.value); paint(); fn(+i.value); });
  paint();
  return h('span', { class: 'range' }, i, out);
}
function knob(label: string, v: number, min: number, max: number, step: number, fn: (v: number) => void, fmt: (v: number) => string = String) {
  const val = h('span', {}, fmt(v));
  return h('div', { class: 'knob' }, h('div', { class: 'kl' }, label, val), range(v, min, max, step, (x) => { val.textContent = fmt(x); fn(x); }, fmt));
}
const knobWith = (label: string, ctl: Node) => h('div', { class: 'knob' }, h('div', { class: 'kl' }, label), ctl);
function select<T extends string>(value: T, options: [T, string][], fn: (v: T) => void) {
  const s = h('select', { class: 'select', onchange: () => fn(s.value as T) }, ...options.map(([v, n]) => h('option', { value: v, selected: value === v }, n)));
  return s;
}
function seg<T extends string>(value: T, opts: [T, string, Child?][], fn: (v: T) => void, wide = false) {
  const wrap = h('div', { class: 'seg' + (wide ? ' wide' : ''), role: 'group' });
  for (const [v, label, extra] of opts) {
    const b = h('button', { 'aria-pressed': String(v === value), onclick: () => {
      Array.from(wrap.children).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      fn(v);
    } }, extra, label);
    wrap.append(b);
  }
  return wrap;
}
const toHex = (c: string) => {
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{8}$/i.test(c)) return c.slice(0, 7);
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + [...c.slice(1)].map((x) => x + x).join('');
  const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  return m ? '#' + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('') : '#000000';
};
function colorInput(v: string, fn: (v: string) => void, label: string, showHex = true) {
  const code = h('code', {}, toHex(v));
  const i = h('input', { type: 'color', value: toHex(v), 'aria-label': label, oninput: () => { code.textContent = i.value; fn(i.value); } });
  return h('label', { class: 'color' }, i, showHex ? code : null);
}
const keys = (...k: string[]) => h('span', { class: 'keys' }, ...k.flatMap((x, n) => (n ? ['+', h('kbd', {}, x)] : [h('kbd', {}, x)])));

// ---- in-page dialogs (window.prompt is not available in Electron) ----
function modal<T>(build: (close: (v: T | null) => void) => { body: Child[]; foot: Child[]; focus?: HTMLElement }, wide = false): Promise<T | null> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: wide ? 'wide' : '' });
    let done = false;
    const close = (v: T | null) => { if (done) return; done = true; dlg.close(); dlg.remove(); resolve(v); };
    const { body, foot, focus } = build(close);
    dlg.append(h('div', { class: 'dlg-body' }, ...body), h('div', { class: 'dlg-foot' }, ...foot));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
    dlg.addEventListener('mousedown', (e) => { if (e.target === dlg) close(null); });
    document.body.append(dlg);
    dlg.showModal();
    focus?.focus();
  });
}
function askText(title: string, label: string, initial = '', ok = 'Save') {
  return modal<string>((close) => {
    const input = h('input', { class: 'text full', value: initial, spellcheck: false, maxLength: 60, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && input.value.trim()) close(input.value.trim()); } });
    queueMicrotask(() => input.select());
    return { body: [h('h3', {}, title), h('label', {}, label), input], foot: [btn('Cancel', () => close(null), 'ghost'), btn(ok, () => input.value.trim() && close(input.value.trim()), 'primary')], focus: input };
  });
}
function askConfirm(title: string, text: string, ok: string, danger = false) {
  return modal<boolean>((close) => {
    const yes = btn(ok, () => close(true), danger ? 'danger' : 'primary');
    return { body: [h('h3', {}, title), h('p', {}, text)], foot: [btn('Cancel', () => close(null), 'ghost'), yes], focus: yes };
  }).then((v) => v === true);
}

// ---------------------------------------------------------------------------------------------
// Live editing: one path. Edit draft -> preview (same compiler as Discord) -> main validates, applies, persists.
// The page is never rebuilt for the user's own edits: only the preview repaints (once per frame).
// ---------------------------------------------------------------------------------------------
let sendTimer: number | undefined;
let sending = 0;
let inflight: Promise<unknown> = Promise.resolve();
function edit(fn: () => void) {
  fn();
  schedulePreview();
  setSaved(true);
  window.clearTimeout(sendTimer);
  sendTimer = window.setTimeout(() => {
    sendTimer = undefined;
    sending++;
    const snapshot = structuredClone(draft);
    inflight = inflight.then(async () => {
      try {
        const r = await window.zero.invoke('theme:update', snapshot);
        if (!r.ok) {
          toast(`Not applied: ${r.error}`, true);
          draft = structuredClone(state.config.themes[state.config.activeThemeId]!); // back to last good theme
          renderSoon();
          return;
        }
        state.config.themes[r.data.id] = { ...snapshot, id: r.data.id, name: r.data.name };
        state.config.activeThemeId = r.data.id;
        if (r.data.forked) {
          draft.id = r.data.id; draft.name = r.data.name;
          toast(`Presets stay untouched, so your changes are saved as “${r.data.name}”.`);
          updateFoot();
          if (current === 'themes') renderSoon();
        }
      } finally {
        sending--;
        if (!sending && sendTimer === undefined) setSaved(false);
      }
    });
  }, 70);
}
let savedTimer: number | undefined;
function setSaved(busy: boolean) {
  const s = document.querySelector('.saved');
  if (!s) return;
  window.clearTimeout(savedTimer);
  s.className = 'saved on' + (busy ? ' busy' : '');
  s.textContent = busy ? 'Saving…' : 'Saved';
  if (!busy) savedTimer = window.setTimeout(() => s.classList.remove('on'), 1600);
}

const PREVIEW_ANCHORS: Anchors = {
  themeScopes: '.pv', areas: { global: '.pv', sidebar: '.pv-sidebar', chat: '.pv[data-route="guild"] .pv-page', dm: '.pv[data-route="dm"] .pv-page', settings: '.pv-none' },
  tints: { global: [['> *', 'background']], sidebar: [['> .pv-rail', 'sidebar'], ['> .pv-channels', 'channelList']], chat: [['> .pv-pagein', 'surface1']], dm: [['> .pv-pagein', 'surface1']], settings: [] },
  channelList: '.pv-channels', serverRail: '.pv-rail', userPanel: '.pv-panel', channelTextArea: '.pv-input', message: '.pv-msg', groupStart: '.pv-group',
  messageContent: '.pv-content', username: '.pv-user', menus: '.pv-menu', serverIcons: '.pv-icon', scope: '.pv ',
};

function previewMarkup() {
  const msg = (user: string, text: Child, group = false) => h('div', { class: 'pv-msg' + (group ? ' pv-group' : '') }, h('span', { class: 'pv-av' }), h('div', {}, h('span', { class: 'pv-user' }, user), h('div', { class: 'pv-content' }, text)));
  return h('div', { class: 'pv', 'data-route': previewRoute, role: 'img', 'aria-label': 'Live preview of the theme' },
    h('div', { class: 'pv-sidebar' },
      h('nav', { class: 'pv-rail' }, h('div', { class: 'pv-icon pv-icon-active' }), h('div', { class: 'pv-icon' }), h('div', { class: 'pv-icon' })),
      h('div', { class: 'pv-channels' },
        h('div', { class: 'pv-ch-title' }, previewRoute === 'dm' ? 'Direct Messages' : 'ZERO Lounge'),
        h('div', { class: 'pv-ch' }, '# general'), h('div', { class: 'pv-ch pv-ch-sel' }, '# design'), h('div', { class: 'pv-ch' }, '# releases'),
        h('div', { class: 'pv-panel' }, h('span', { class: 'pv-av' }), 'you'))),
    h('div', { class: 'pv-page' }, h('div', { class: 'pv-pagein' },
      h('div', { class: 'pv-head' }, previewRoute === 'dm' ? '@ friend' : '# design'),
      h('div', { class: 'pv-msgs' },
        msg('Mara', 'The new background really works.', true),
        h('div', { class: 'pv-msg pv-hover' }, h('span', { class: 'pv-av', style: 'visibility:hidden' }), h('div', { class: 'pv-content' }, 'Hover state looks like this.')),
        msg('you', h('span', {}, 'Ping ', h('span', { class: 'pv-mention' }, '@Mara'), ', see ', h('span', { class: 'pv-link' }, 'the changelog')), true)),
      h('div', { class: 'pv-input' }, previewRoute === 'dm' ? 'Message @friend' : 'Message #design'),
      h('div', { class: 'pv-menu' }, h('div', {}, 'Mark as read'), h('div', { class: 'pv-btn' }, 'Join')))));
}

/** Preview uses compileThemeCss with preview anchors: the exact same variables and rules as Discord. */
function paintPreview() {
  if (!document.querySelector('.pv')) return;
  let style = document.getElementById('pv-style') as HTMLStyleElement | null;
  if (!style) { style = h('style', { id: 'pv-style' }); document.head.append(style); }
  style.textContent = compileThemeCss(draft, { anchors: PREVIEW_ANCHORS, flags: state.perf, includeCustomCss: false, assetUrl: (id) => `zero-asset://bg/${id}`, missingImages: new Set(state.missingImages) });
}
let pvFrame = 0;
function schedulePreview() { if (!pvFrame) pvFrame = requestAnimationFrame(() => { pvFrame = 0; paintPreview(); }); }
function previewBlock() {
  const host = h('div', {}, previewMarkup());
  return h('div', { class: 'pv-wrap' }, host, h('div', { class: 'pv-bar' },
    h('span', { class: 'muted small' }, 'Live preview'),
    seg(previewRoute, [['guild', 'Server'], ['dm', 'Direct messages']], (v) => { previewRoute = v; host.replaceChildren(previewMarkup()); })));
}

// ---- sections ----
interface Section { id: string; title: string; group: string; terms: string; render: () => HTMLElement; visible?: () => boolean }
const sections: Section[] = [];
const sect = (id: string, title: string, group: string, terms: string, render: () => HTMLElement, visible?: () => boolean) => sections.push({ id, title, group, terms, render, visible });
const pluginOn = (id: string) => !state.safeMode && state.config.builtins[id]?.enabled === true;

function notices(): Child {
  const msgs = [...(state.safeMode ? ['Safe Mode is on: Discord is shown without any customization.'] : []), ...state.notes.filter((n) => /Safe Mode|unreadable|Restored|migrated|safe-mode/.test(n) && !(state.safeMode && n.startsWith("Safe Mode")))];
  if (!msgs.length) return null;
  return h('div', {}, ...msgs.map((m, i) => h('div', { class: 'notice' }, h('span', { class: 'grow' }, m),
    state.safeMode && i === 0 ? btn('Turn off', () => call('recovery:safeMode', false), 'sm') : null)));
}
function page(title: string, lede: string, ...kids: Child[]) {
  return h('section', { class: 'page' }, notices(), h('div', { class: 'pagehead' }, h('h1', {}, title), h('span', { class: 'saved', 'aria-live': 'polite' })), lede ? h('p', { class: 'lede' }, lede) : null, ...kids);
}

// ---- Themes ----
function themeCard(t: Theme, on: boolean) {
  const c = t.colors;
  const line = (bg: string, w: string) => h('span', { class: 'm-line', style: { background: bg, width: w } });
  return h('button', { class: 'tcard', 'aria-pressed': String(on), title: t.name, onclick: () => { if (!on) void select_(t.id); } },
    h('div', { class: 'tmini' },
      h('span', { style: { background: c.sidebar } }),
      h('span', { style: { background: c.channelList } }),
      h('span', { class: 'm-chat', style: { background: c.surface1 } }, line(c.text, '72%'), line(c.textMuted, '48%'), line(c.accent, '30%'), h('span', { class: 'm-in', style: { background: c.input } }))),
    h('div', { class: 'tname' }, t.name),
    h('div', { class: 'tkind' }, PRESET_IDS.has(t.id) ? 'Preset' : 'Custom'),
    h('span', { class: 'check' }, icon('check', 13)));
}

sect('themes', 'Themes', 'Appearance', 'preset import export duplicate rename delete midnight graphite obsidian frost amoled aurora minimal custom css', () => {
  const cfg = state.config;
  const lintOut = h('div');
  const showLint = (css: string) => lintOut.replaceChildren(...lintCustomCss(css).map((i) => h('div', { class: 'issue ' + i.level }, (i.level === 'error' ? 'Blocked (not applied): ' : 'Warning: ') + i.message)));
  const css = h('textarea', { class: 'code', value: draft.customCss, spellcheck: false, placeholder: '/* Applied after the theme. @import and remote url() are blocked. */', oninput: () => { showLint(css.value); edit(() => (draft.customCss = css.value)); } });
  showLint(draft.customCss);
  const isPreset = PRESET_IDS.has(draft.id);
  return page('Themes', 'Pick a look, then fine-tune it in Colors and Appearance. Presets are never overwritten: your first change makes your own copy.',
    h('div', { class: 'tgrid' }, ...Object.values(cfg.themes).map((t) => themeCard(t, t.id === cfg.activeThemeId))),
    h('div', { class: 'actions' },
      btn('Duplicate', () => call('theme:duplicate', cfg.activeThemeId).then(() => toast('Theme duplicated'))),
      btn('Rename', async () => { const n = await askText('Rename theme', 'Theme name', draft.name); if (n) await call('theme:rename', draft.id, n).then(() => toast('Renamed')); }, '', { disabled: isPreset, title: isPreset ? 'Presets cannot be renamed. Duplicate it first.' : '' }),
      btn('Export', () => call('theme:export', draft.id).then((ok) => ok && toast('Theme exported'))),
      btn('Import', () => call('theme:import').then((n) => n && toast(`Imported “${n}”`))),
      btn('Delete', async () => { if (await askConfirm('Delete theme', `“${draft.name}” will be removed. Automatic backups keep your last 8 snapshots.`, 'Delete theme', true)) await call('theme:delete', draft.id).then(() => toast('Theme deleted')); }, 'ghost danger', { disabled: isPreset })),
    h('h2', {}, 'Custom CSS'),
    h('p', { class: 'muted small', style: 'margin:0 0 10px' }, 'Discord renames its classes in updates, so selectors can break. If something looks wrong, Ctrl + Shift + Z turns every customization off.'),
    css, lintOut);
});

async function select_(id: string) {
  window.clearTimeout(sendTimer); sendTimer = undefined;
  await inflight;
  await call('theme:select', id);
}

// ---- Colors ----
const COLOR_HELP: Record<keyof Theme['colors'], [string, string]> = {
  background: ['App frame', 'Window frame and title bar area.'],
  sidebar: ['Server list', 'The vertical rail of server icons.'],
  channelList: ['Channel & DM list', 'Channel list, DM list and member list.'],
  userPanel: ['User panel', 'Your avatar and status, bottom left.'],
  surface1: ['Chat background', 'Main chat, DMs and home.'],
  surface2: ['Cards', 'Embeds and other raised surfaces.'],
  popup: ['Menus & popouts', 'Context menus, profile popouts, tooltips.'],
  modal: ['Modals', 'Dialogs and their footers.'],
  input: ['Inputs', 'Message box and text fields.'],
  text: ['Text', 'Normal and strong text, active items.'],
  textMuted: ['Muted text', 'Channel names, placeholders, icons.'],
  border: ['Borders', 'Dividers and outlines.'],
  hover: ['Hover', 'Hovered rows and messages.'],
  accent: ['Accent', 'Links, mentions, focus and highlights.'],
  button: ['Buttons', 'Primary buttons.'],
  scrollbar: ['Scrollbars', 'Scrollbar thumbs.'],
  bubble: ['Message bubbles', 'Card behind each message.'],
};

/** A folded block for the options most people never need: the page stays short. */
const moreOpen = new Set<string>();
const more = (title: string, ...kids: Child[]) => {
  const d = h('details', { class: 'more', open: moreOpen.has(title) }, h('summary', {}, title), h('div', { class: 'more-body' }, ...kids));
  d.addEventListener('toggle', () => { if (d.open) moreOpen.add(title); else moreOpen.delete(title); });
  return d;
};
const colorTile = (k: keyof Theme['colors']) => h('div', { class: 'ctile' },
  colorInput(draft.colors[k], (v) => edit(() => { draft.colors[k] = v; }), COLOR_HELP[k][0], false),
  h('div', { class: 'txt' }, h('div', { class: 't' }, COLOR_HELP[k][0]), h('div', { class: 'd', title: COLOR_HELP[k][1] }, COLOR_HELP[k][1])));
const MAIN_COLORS: (keyof Theme['colors'])[] = ['accent', 'surface1', 'channelList', 'text'];

/** One click palettes: the whole theme from one color (the same generator as ThemeStudio). */
let quickMode: PaletteMode = 'dark';
const QUICK_COLORS = ['#5865f2', '#3ba55c', '#eb459e', '#f0b232', '#ed4245', '#00a8fc', '#9b59b6', '#1abc9c'];
function quickPalette(): HTMLElement {
  const apply = (c: string) => { edit(() => { draft.colors = generatePalette(c, c, quickMode, draft.colors); }); render(); toast('Palette generated'); };
  return h('div', {},
    h('div', { class: 'actions', style: 'margin:0 0 10px' }, seg(quickMode, [['dark', 'Dark'], ['dim', 'Dim'], ['amoled', 'AMOLED'], ['light', 'Light']], (v) => { quickMode = v; })),
    h('div', { class: 'swatches' }, ...QUICK_COLORS.map((c) => h('button', { class: 'swatch', style: { background: c }, title: c, 'aria-label': `Palette from ${c}`, onclick: () => apply(c) })),
      h('label', { class: 'swatch pick', title: 'Your own color' }, '+', h('input', { type: 'color', value: draft.colors.accent, onchange: (e: Event) => apply((e.target as HTMLInputElement).value), 'aria-label': 'Your own color' }))));
}

sect('colors', 'Colors', 'Appearance', 'color palette accent text sidebar chat background button border hover scrollbar input modal menu', () => {
  const colorKeys = (Object.keys(COLOR_HELP) as (keyof Theme['colors'])[]).filter((k) => k !== 'bubble' && !MAIN_COLORS.includes(k));
  return page('Colors', 'Pick one color and ZERO builds the whole theme around it, or change the main colors one by one.',
    previewBlock(),
    h('h2', {}, 'In one click'),
    quickPalette(),
    h('h2', {}, 'Main colors'),
    h('div', { class: 'colors' }, ...MAIN_COLORS.map(colorTile)),
    more('Every other color', h('div', { class: 'colors' }, ...colorKeys.map(colorTile))),
    themeStudio());
});

/** ThemeStudio (plugin): a palette from two colors, and a readability check of the active theme. */
let studio: { base: string; accent: string; mode: PaletteMode } | null = null;
function themeStudio(): Child {
  if (!pluginOn('themeStudio')) return null;
  studio ??= { base: draft.colors.accent, accent: draft.colors.accent, mode: 'dark' };
  const st = studio;
  const issues = contrastIssues(draft.colors);
  return h('div', {},
    h('h2', {}, 'ThemeStudio'),
    rows(
      row('Base color', 'Gives every surface a light tint of its hue.', colorInput(st.base, (v) => { st.base = v; }, 'Base color')),
      row('Accent', 'Links, mentions, focus and buttons.', colorInput(st.accent, (v) => { st.accent = v; }, 'Accent color')),
      row('Style', '', seg(st.mode, [['dark', 'Dark'], ['dim', 'Dim'], ['amoled', 'AMOLED'], ['light', 'Light']], (v) => { st.mode = v; })),
      row('Generate', 'Replaces every color of the active theme. A preset is copied first, as with any edit.', btn('Generate palette', () => { edit(() => { draft.colors = generatePalette(st.base, st.accent, st.mode, draft.colors); }); render(); toast('Palette generated'); }, 'primary sm'))),
    h('h3', { class: 'sub' }, 'Readability'),
    issues.length
      ? h('div', {}, ...issues.map((i) => h('div', { class: 'issue warning' }, `${i.label}: ${i.ratio}:1, needs ${i.min}:1`)),
        h('div', { class: 'actions' }, btn('Fix readability', () => { edit(() => { draft.colors = fixContrast(draft.colors); }); render(); toast('Text colors adjusted'); }, 'sm')))
      : h('p', { class: 'muted small' }, 'Every text color is readable on its background (WCAG AA contrast).'));
}

// ---- Appearance ----
sect('appearance', 'Appearance', 'Appearance', 'quick accent typography font size weight radius corners shadow blur glass animations spacing bubbles icons', () => {
  const t = draft;
  return page('Appearance', 'The few settings that change the most. Everything else is folded below.',
    rows(
      row('Text size', 'Size of messages in chat.', range(t.type.fontSize, 11, 24, 1, (v) => edit(() => (t.type.fontSize = v)), (v) => v + 'px')),
      row('Rounded corners', 'Inputs, cards, menus and modals.', range(t.shape.radius, 0, 24, 1, (v) => edit(() => (t.shape.radius = v)), (v) => v + 'px')),
      row('Message bubbles', 'Draw each message on its own rounded card.', toggle(!isTransparent(t.colors.bubble), (on) => edit(() => { t.colors.bubble = on ? t.colors.surface2 : 'rgba(0,0,0,0)'; }), 'Message bubbles')),
      row('Glass menus', 'See-through, frosted menus and popouts.', toggle(t.effects.glass, (v) => edit(() => (t.effects.glass = v)), 'Glass menus')),
      row('Animations', 'Turn off to make every transition in Discord instant.', toggle(t.effects.animations, (v) => edit(() => (t.effects.animations = v)), 'Animations'))),
    more('More options',
      rows(
        row('Server icon shape', '0% is square, 50% is a circle.', range(t.shape.serverIconRadius, 0, 50, 1, (v) => edit(() => (t.shape.serverIconRadius = v)), (v) => v + '%')),
        row('Message spacing', 'Space between messages and groups.', range(t.shape.spacing, 0.5, 2, 0.05, (v) => edit(() => (t.shape.spacing = v)), (v) => v.toFixed(2) + '×')),
        row('Font', `Any font installed on ${OS_NAME[osOf()]}. Separate fallbacks with commas.`, h('input', { class: 'text', value: t.type.fontFamily, spellcheck: false, onchange: (e: Event) => edit(() => (t.type.fontFamily = (e.target as HTMLInputElement).value)) })),
        row('Message weight', '', range(t.type.fontWeight, 300, 700, 100, (v) => edit(() => (t.type.fontWeight = v)))),
        row('Names & headings weight', '', range(t.type.headingWeight, 400, 900, 100, (v) => edit(() => (t.type.headingWeight = v)))),
        row('Shadows', 'Under menus, popouts and modals.', range(t.effects.shadow, 0, 1, 0.05, (v) => edit(() => (t.effects.shadow = v)), (v) => Math.round(v * 100) + '%')),
        row('Menu blur', state.perf.blur ? 'Frosted menus and popouts. Uses the GPU.' : 'Your performance profile turns blur off.', range(t.effects.blur, 0, 40, 1, (v) => edit(() => (t.effects.blur = v)), (v) => (v ? v + 'px' : 'Off'))))),
    previewBlock());
});

// ---- Backgrounds ----
const AREA_INFO: Record<BgArea, [string, string, string]> = {
  global: ['Window', 'Whole window', 'Behind everything. Every surface becomes see-through.'],
  sidebar: ['Sidebar', 'Server & channel list', 'Behind the server rail, channel list and user panel.'],
  chat: ['Server chat', 'Server chat', 'Behind messages in server channels.'],
  dm: ['DMs', 'Direct messages', 'Behind conversations and the friends page.'],
  settings: ['Settings', 'Discord settings', 'Behind Discord’s own settings pages.'],
};

let library: { id: string; bytes: number }[] | null = null;
const DEFAULT_GRADIENT = { angle: 140, from: '#1c2740', to: '#2a1840' };

sect('backgrounds', 'Backgrounds', 'Appearance', 'image wallpaper gradient blur opacity overlay brightness contrast position cover repeat scale transition chat sidebar dm direct messages settings global surface transparency', () => {
  const editor = h('div', {}, areaEditor(bgArea));
  const isSet = (a: BgArea) => draft.backgrounds.some((l) => l.area === a && l.enabled);
  const root = page('Backgrounds', '1. Choose where. 2. Import an image or pick a gradient. Tip: “Whole window” covers everything at once, calls included.',
    !state.perf.backgrounds ? h('div', { class: 'notice' }, h('span', { class: 'grow' }, 'Your performance profile hides backgrounds in Discord.'), btn('Open Performance', () => go('performance'), 'sm')) : null,
    state.missingImages.length ? h('div', { class: 'notice err' }, `${state.missingImages.length} image(s) used by your themes are missing on disk. Those areas only show their overlay.`) : null,
    seg(bgArea, BG_AREAS.map((a): [BgArea, string, Child] => [a, AREA_INFO[a][1], isSet(a) ? h('span', { class: 'pip' }) : null]), (v) => { bgArea = v; editor.replaceChildren(areaEditor(v)); }, true),
    editor,
    rows(row('See-through panels', 'How much of the image shows through Discord’s panels.',
      range(1 - draft.effects.transparency, 0, 0.8, 0.01, (v) => edit(() => (draft.effects.transparency = Math.round((1 - v) * 100) / 100)), (v) => Math.round(v * 100) + '%'))),
    previewBlock());
  if (library === null) void call('bg:list').then((l) => { library = l; if (editor.isConnected) editor.replaceChildren(areaEditor(bgArea)); });
  return root;
});

function newLayer(area: BgArea, kind: 'image' | 'gradient', imageId?: string): BackgroundLayer {
  return {
    id: `bg-${area}`, area, kind, imageId, gradient: kind === 'gradient' ? { ...DEFAULT_GRADIENT } : undefined,
    size: 'cover', scale: 100, repeat: 'no-repeat', posX: 50, posY: 50, opacity: 1, blur: 0, brightness: 1, contrast: 1,
    overlay: '#000000', overlayOpacity: 0.25, transitionMs: 250, enabled: true,
  };
}

function setLayer(area: BgArea, layer: BackgroundLayer | null) {
  edit(() => {
    draft.backgrounds = draft.backgrounds.filter((l) => l.area !== area);
    if (layer) draft.backgrounds.push(layer);
  });
  render();
}

async function importInto(area: BgArea) {
  const img = await call('bg:import');
  if (!img) return;
  library = null;
  const prev = draft.backgrounds.find((l) => l.area === area);
  setLayer(area, prev ? { ...prev, kind: 'image', imageId: img.id, gradient: undefined, enabled: true } : newLayer(area, 'image', img.id));
  toast(`Image ready: ${img.width}×${img.height}, ${Math.round(img.bytes / 1024)} KB`);
}

function pickFromLibrary(area: BgArea) {
  void modal<string>((close) => ({
    body: [h('h3', {}, 'Your images'), h('p', {}, 'Images you imported before. Pick one for this area.'),
      h('div', { class: 'lib-grid' }, ...(library ?? []).map((i) => h('button', { class: 'lib-item', title: `${Math.round(i.bytes / 1024)} KB`, 'aria-label': `Image, ${Math.round(i.bytes / 1024)} KB`, style: { backgroundImage: `url("zero-asset://bg/${i.id}")` }, onclick: () => close(i.id) })))],
    foot: [btn('Cancel', () => close(null), 'ghost')],
  }), true).then((id) => {
    if (!id) return;
    const prev = draft.backgrounds.find((l) => l.area === area);
    setLayer(area, prev ? { ...prev, kind: 'image', imageId: id, gradient: undefined, enabled: true } : newLayer(area, 'image', id));
  });
}

function areaEditor(area: BgArea) {
  const l = draft.backgrounds.find((x) => x.area === area);
  const [, title, desc] = AREA_INFO[area];
  const gradientCss = (g: NonNullable<BackgroundLayer['gradient']>) => `linear-gradient(${g.angle}deg, ${g.from}, ${g.to})`;
  const thumb = h('div', { class: 'bg-thumb', style: l ? { backgroundImage: l.kind === 'image' ? `url("zero-asset://bg/${l.imageId}")` : gradientCss(l.gradient ?? DEFAULT_GRADIENT) } : {} }, l ? null : 'No background');
  const missing = l?.kind === 'image' && l.imageId && state.missingImages.includes(l.imageId);
  const head = h('div', { class: 'bg-head' }, thumb,
    h('div', { class: 'bg-meta' },
      h('div', { class: 't' }, title, l ? toggle(l.enabled, (v) => edit(() => { l.enabled = v; }), `${title} background`) : null),
      h('div', { class: 'd' }, desc),
      missing ? h('div', { class: 'issue error', style: 'margin:0 0 10px' }, 'This image is missing on disk. Import it again or pick another.') : null,
      h('div', { class: 'actions' },
        btn(h('span', { style: 'display:contents' }, icon('upload', 16), l?.kind === 'image' ? 'Replace image' : 'Import image'), () => importInto(area), 'primary sm'),
        library && library.length ? btn(`Your images (${library.length})`, () => pickFromLibrary(area), 'sm') : null,
        l?.kind !== 'gradient' ? btn('Gradient', () => setLayer(area, l ? { ...l, kind: 'gradient', imageId: undefined, gradient: l.gradient ?? { ...DEFAULT_GRADIENT } } : newLayer(area, 'gradient')), 'sm') : null,
        l ? btn('Remove', () => setLayer(area, null), 'ghost danger sm') : null)));
  if (!l) return head;
  const u = (fn: () => void) => edit(fn);
  const pct = (v: number) => Math.round(v * 100) + '%';
  const g = l.gradient;
  const repaintThumb = () => { if (l.kind === 'gradient' && l.gradient) thumb.style.backgroundImage = gradientCss(l.gradient); };
  return h('div', {}, head,
    h('div', { class: 'knobs' },
      l.kind === 'gradient' && g ? knobWith('From', colorInput(g.from, (v) => { u(() => (g.from = v)); repaintThumb(); }, 'Gradient start')) : null,
      l.kind === 'gradient' && g ? knobWith('To', colorInput(g.to, (v) => { u(() => (g.to = v)); repaintThumb(); }, 'Gradient end')) : null,
      l.kind === 'gradient' && g ? knob('Angle', g.angle, 0, 360, 1, (v) => { u(() => (g.angle = v)); repaintThumb(); }, (v) => v + '°') : null,
      knob('Darken', l.overlayOpacity, 0, 1, 0.01, (v) => u(() => (l.overlayOpacity = v)), pct),
      knob(state.perf.blur ? 'Blur' : 'Blur (off in this profile)', l.blur, 0, 40, 1, (v) => u(() => (l.blur = v)), (v) => (v ? v + 'px' : 'Off'))),
    more('More adjustments',
      h('div', { class: 'knobs' },
        l.kind === 'image' ? knobWith('Size', select(l.size, [['cover', 'Fill (crop)'], ['contain', 'Fit inside'], ['stretch', 'Stretch'], ['auto', 'Original size'], ['scale', 'Custom scale']], (v) => { u(() => (l.size = v)); render(); })) : null,
        l.kind === 'image' ? knobWith('Repeat', select(l.repeat, [['no-repeat', 'No repeat'], ['repeat', 'Tile'], ['repeat-x', 'Tile horizontally'], ['repeat-y', 'Tile vertically']], (v) => u(() => (l.repeat = v)))) : null,
        l.kind === 'image' && l.size === 'scale' ? knob('Scale', l.scale, 25, 400, 5, (v) => u(() => (l.scale = v)), (v) => v + '%') : null,
        l.kind === 'image' ? knob('Horizontal position', l.posX, 0, 100, 1, (v) => u(() => (l.posX = v)), (v) => v + '%') : null,
        l.kind === 'image' ? knob('Vertical position', l.posY, 0, 100, 1, (v) => u(() => (l.posY = v)), (v) => v + '%') : null,
        knob('Opacity', l.opacity, 0, 1, 0.01, (v) => u(() => (l.opacity = v)), pct),
        knob('Brightness', l.brightness, 0, 2, 0.05, (v) => u(() => (l.brightness = v)), pct),
        knob('Contrast', l.contrast, 0, 2, 0.05, (v) => u(() => (l.contrast = v)), pct),
        knobWith('Darken with', colorInput(l.overlay, (v) => u(() => (l.overlay = v)), `${title} overlay color`)),
        knob('Fade when switching', l.transitionMs, 0, 2000, 50, (v) => u(() => (l.transitionMs = v)), (v) => (v ? v + ' ms' : 'Instant')))));
}

// ---- Layout ----
let layoutTimer: number | undefined;
sect('layout', 'Layout', 'Appearance', 'density compact comfortable width sidebar channel list chat avatar timestamp profile daily gaming focus minimal', () => {
  const cfg = state.config;
  const l = cfg.layouts[cfg.activeLayoutId]!;
  const save = (p: Partial<LayoutProfile>) => {
    Object.assign(l, p);
    window.clearTimeout(layoutTimer);
    layoutTimer = window.setTimeout(() => void call('layout:save', { ...l }), 60);
  };
  const newProfile = async () => {
    const n = await askText('New layout profile', 'Profile name', '', 'Create');
    if (!n) return;
    await call('layout:save', { ...l, id: n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'profile', name: n });
    state = await call('state:get'); render();
  };
  const del = async () => { if (await askConfirm('Delete layout profile', `“${l.name}” will be removed.`, 'Delete', true)) await call('layout:delete', l.id); };
  return page('Layout', 'How much fits on screen and how chat looks.',
    rows(
      row('Message density', 'Compact fits more messages on screen.', seg(l.density, [['comfortable', 'Comfortable'], ['compact', 'Compact']], (v) => save({ density: v }))),
      row('Avatar shape', '', seg(l.avatarShape, [['circle', 'Circle'], ['rounded', 'Rounded'], ['square', 'Square']], (v) => save({ avatarShape: v }))),
      row('Timestamps', 'Hide them for a cleaner chat.', toggle(l.timestampFormat !== 'hidden', (v) => save({ timestampFormat: v ? 'default' : 'hidden' }), 'Show timestamps'))),
    more('Widths',
      rows(
        row('Server list width', 'Width of the server icon rail.', range(l.sidebarWidth, 0, 120, 4, (v) => save({ sidebarWidth: v }), (v) => (v ? v + 'px' : 'Default'))),
        row('Channel list width', '', range(l.channelListWidth, 0, 420, 10, (v) => save({ channelListWidth: v }), (v) => (v ? v + 'px' : 'Default'))),
        row('Chat max width', 'Shorter lines are easier to read.', range(l.chatMaxWidth, 0, 1400, 20, (v) => save({ chatMaxWidth: v }), (v) => (v ? v + 'px' : 'Full'))))),
    more(`Layout profiles (${l.name})`,
      h('p', { class: 'muted small', style: 'margin:0 0 10px' }, 'Keep several layouts and switch between them. Changes are saved to the selected profile.'),
      h('div', { class: 'actions' },
        seg(l.id, Object.values(cfg.layouts).map((p): [string, string] => [p.id, p.name]), (id) => void call('layout:select', id)),
        btn('New profile', newProfile, 'sm'),
        btn('Delete', del, 'ghost danger sm'))));
});

// ---- Performance ----
const PERF_INFO: Record<keyof PerfOptions, [string, string]> = {
  backgrounds: ['Background images', 'Your theme’s background images. Each one costs memory (about 15 MB decoded at 2560 px) and GPU work when scrolling.'],
  blur: ['Blur effects', 'Menu blur, glass and background blur. The most GPU-hungry effect: it is redrawn whenever what is behind it moves.'],
  animations: ['Animations', 'ZERO’s and Discord’s transitions. Off makes them instant.'],
  pauseWhenUnfocused: ['Pause when unfocused', 'Freezes CSS animations while you are in another app (a game on your other screen). Discord already stops GIFs and animated avatars by itself. Off by itself during calls and streams.'],
  spellcheck: ['Spellcheck', 'Underlines spelling mistakes while you type. Small cost, only while typing.'],
  backgroundThrottle: ['Throttle when hidden', 'Lets Chromium slow Discord while it is minimized or covered by a fullscreen game. Turned off by itself while you are in a call or watching or sharing a stream, so a stream never freezes.'],
};
const PROFILE_NAMES: Record<PerfProfile, string> = { balanced: 'Balanced', performance: 'Performance', lowResource: 'Low Resource', custom: 'Custom' };

sect('performance', 'Performance', 'Client', 'ram cpu gpu memory startup profile low resource performance balanced custom throttle diagnostics voice stream encoder nvenc fps leak', () => {
  const cfg = state.config;
  const stat = (id: string, label: string) => h('div', {}, h('b', { id }, '–'), h('span', {}, label));
  const prof = (p: PerfProfile, desc: string) => h('button', { class: 'prof', 'aria-pressed': String(cfg.performance.profile === p), onclick: () => call('perf:set', { profile: p }) }, h('b', {}, PROFILE_NAMES[p]), h('span', {}, desc));
  const opts = state.perf;
  const custom = cfg.performance.profile === 'custom';
  const root = page('Performance', 'Live numbers from this app. Detailed sampling only runs while this page is open.',
    h('div', { class: 'stats' }, stat('s-ram', 'Memory'), stat('s-cpu', 'CPU'), stat('s-start', 'Startup'), stat('s-prof', 'Profile')),
    h('div', { class: 'chart' }, h('canvas', { class: 'spark', id: 'spark', 'aria-label': 'Memory over time' }), h('div', { class: 'muted small', id: 's-grow' }, 'Collecting samples…')),
    h('div', { class: 'procs', id: 's-procs' }),
    h('div', { id: 's-recs', class: 'recs' }),
    h('h2', {}, 'Profile'),
    h('p', { class: 'muted small' }, 'Changes apply instantly, without reloading Discord: a call or stream in progress is never cut. No profile turns off hardware acceleration, which streaming needs.'),
    h('div', { class: 'profiles four' },
      prof('balanced', 'Everything your theme asks for.'),
      prof('performance', 'Same look, without blur and transitions. For gaming while ZERO stays open.'),
      prof('lowResource', 'Also drops background images and spellcheck. For low-end PCs, or gaming and streaming on one GPU.'),
      prof('custom', 'Choose each option yourself.')),
    h('h2', {}, 'Options'),
    rows(...(Object.keys(PERF_INFO) as (keyof PerfOptions)[]).map((k) => row(PERF_INFO[k][0], PERF_INFO[k][1],
      custom ? toggle(cfg.performance.custom[k], (v) => call('perf:set', { custom: { [k]: v } }), PERF_INFO[k][0])
        : h('span', { class: 'pill ' + (opts[k] ? 'ok' : ''), title: 'Switch to Custom to change it' }, opts[k] ? 'On' : 'Off')))),
    h('h2', {}, 'Voice and stream'),
    h('p', { class: 'muted small' }, 'Read from Discord’s own call connections: codec, encoder, frame rate, dropouts. Never addresses, names or content.'),
    h('div', { id: 's-media', class: 'media' }, h('div', { class: 'muted small' }, 'Not in a call.')),
    h('h2', {}, 'Details'),
    h('div', { class: 'muted small', id: 's-gpu' }), h('div', { class: 'muted small', id: 's-feat', style: 'margin-top:4px' }),
    h('div', { class: 'muted small', id: 's-loop', style: 'margin-top:4px' }), h('div', { class: 'muted small', id: 's-mod', style: 'margin-top:4px' }), h('ul', { class: 'plain', id: 's-bg' }));
  queueMicrotask(startPerf);
  return root;
});

const fmtStream = (m: MediaStream): string => {
  const what = m.kind === 'video' ? (m.dir === 'send' ? 'Your stream / camera' : 'Watching') : (m.dir === 'send' ? 'Your microphone' : 'Voice received');
  const bits: string[] = [];
  if (m.codec) bits.push(m.codec);
  if (m.kind === 'video') {
    if (m.width && m.height) bits.push(m.width + '×' + m.height);
    if (m.fps != null) bits.push(Math.round(m.fps) + ' fps');
    if (m.hw != null) bits.push(m.hw ? 'hardware' : 'CPU (software)');
    if (m.impl) bits.push(m.impl);
    if (m.limit && m.limit !== 'none') bits.push('limited by ' + m.limit);
    if (m.freezes) bits.push(m.freezes + ' freezes');
  } else if (m.dir === 'recv') {
    if (m.concealedPct != null) bits.push(m.concealedPct + '% concealed');
    if (m.jitterMs != null) bits.push('jitter ' + m.jitterMs + ' ms');
  }
  if (m.kbps != null) bits.push(m.kbps + ' kbps');
  return what + ': ' + bits.join(' · ');
};

function drawSpark(points: number[]) {
  const c = document.getElementById('spark') as HTMLCanvasElement | null; if (!c || points.length < 2) return;
  const dpr = window.devicePixelRatio || 1, w = c.clientWidth, hh = c.clientHeight;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hh * dpr); }
  const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh);
  const max = Math.max(...points) * 1.05, min = Math.min(...points) * 0.95;
  const pts = points.map((v, i) => [(i / (points.length - 1)) * w, hh - 2 - ((v - min) / Math.max(1, max - min)) * (hh - 4)] as const);
  g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.strokeStyle = '#8e9bff'; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
  const last = pts[pts.length - 1]!;
  g.lineTo(last[0], hh); g.lineTo(0, hh); g.closePath();
  const fill = g.createLinearGradient(0, 0, 0, hh); fill.addColorStop(0, 'rgba(91,107,240,.28)'); fill.addColorStop(1, 'rgba(91,107,240,0)');
  g.fillStyle = fill; g.fill();
}

async function samplePerf() {
  const r = await window.zero.invoke('perf:snapshot'); if (!r.ok) return;
  const s = r.data as PerfSnapshot;
  const set = (id: string, v: string) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  set('s-ram', s.ramMb.toFixed(0) + ' MB'); set('s-cpu', s.cpuPercent.toFixed(1) + '%');
  set('s-start', s.startupMs ? s.startupMs + ' ms' : 'n/a'); set('s-prof', PROFILE_NAMES[s.profile]);
  set('s-gpu', 'GPU: ' + s.gpu + (s.hardwareAcceleration ? '' : ' (hardware acceleration off)'));
  const feat = Object.entries(s.gpuFeatures).map(([k, v]) => k.replace(/_/g, ' ') + ': ' + v.replace(/_/g, ' ')).join(' · ');
  set('s-feat', feat ? 'Chromium: ' + feat : '');
  set('s-loop', s.eventLoop ? 'ZERO main process: ' + (s.eventLoop.max < 50 ? 'no stalls' : 'stalls up to ' + Math.round(s.eventLoop.max) + ' ms') + ' (timer lateness ' + s.eventLoop.p50 + ' ms typical, ' + s.eventLoop.p99 + ' ms worst 1%)' : 'ZERO main process: measuring…');
  set('s-mod', 'Active modules: ' + s.activeModules.join(', '));
  const bg = document.getElementById('s-bg'); if (bg) bg.replaceChildren(...s.background.map((b) => h('li', {}, b)));
  const pr = document.getElementById('s-procs');
  if (pr) pr.replaceChildren(...s.processes.sort((a, b) => b.ramMb - a.ramMb).map((p) => h('span', { class: 'pill', title: p.cpu + '% CPU' }, p.type + ' · ' + p.ramMb.toFixed(0) + ' MB')));
  const recs = document.getElementById('s-recs');
  if (recs) recs.replaceChildren(...s.recommendations.map((x) => h('div', { class: 'rec ' + x.level }, x.text)));
  const media = document.getElementById('s-media');
  if (media) {
    const list = s.media?.streams ?? [];
    media.replaceChildren(...(list.length ? list.map((m) => h('div', { class: 'small' }, fmtStream(m))) : [h('div', { class: 'muted small' }, 'Not in a call.')]));
  }
  perfHistory.push(s.ramMb); if (perfHistory.length > 60) perfHistory.shift();
  // Long view (one point per minute since start) once there are a few minutes of it.
  const long = s.session.ramMb.length >= 5;
  drawSpark(long ? [...s.session.ramMb, s.ramMb] : perfHistory);
  const g = s.session.growthMbPerHour;
  if (long) set('s-grow', 'Memory since start (' + Math.round(s.session.minutes / 6) / 10 + ' h). ' + (g === null ? 'Trend after 40 minutes.' : g > 30 ? 'Rising by about ' + Math.round(g) + ' MB per hour.' : 'Stable (' + (g >= 0 ? '+' : '') + Math.round(g) + ' MB/h).'));
  else set('s-grow', 'Memory over the last two minutes. The long-term trend appears after a few minutes.');
}
function startPerf() { stopPerf(); void samplePerf(); perfTimer = window.setInterval(() => { if (!document.hidden) void samplePerf(); }, 2000); }
function stopPerf() { if (perfTimer) { window.clearInterval(perfTimer); perfTimer = undefined; } }

// ---- General ----
sect('general', 'General', 'Client', 'tray minimize startup hardware acceleration branch canary ptb reload updates', () => {
  const g = state.config.general;
  const set = (p: Partial<Config['general']>) => call('general:set', p);
  return page('General', `How ZERO starts and behaves on ${OS_NAME[osOf()]}.`,
    rows(
      row('Minimize to tray', 'Closing the window keeps ZERO running in the tray. Applies after restart.', toggle(g.minimizeToTray, (v) => set({ minimizeToTray: v }), 'Minimize to tray')),
      row('Start minimized', 'Open without showing the window.', toggle(g.startMinimized, (v) => set({ startMinimized: v }), 'Start minimized')),
      row('Hardware acceleration', 'Uses the GPU for rendering, video and screen share. Turn off only if you see glitches. Applies after restart.', toggle(g.hardwareAcceleration, (v) => set({ hardwareAcceleration: v }), 'Hardware acceleration')),
      row('Discord version', 'Which Discord web release to load. Applies after restart.', seg(g.discordBranch, [['stable', 'Stable'], ['ptb', 'PTB'], ['canary', 'Canary']], (v) => void set({ discordBranch: v }))),
      row('Passkey only when I click', 'Discord’s sign-in page asks for a passkey or a security key as soon as it opens. With this on, it waits until you click the passkey button. Signing in with your password and two-factor code is unchanged. Applies after restart.', toggle(g.passkeyOnClick, (v) => set({ passkeyOnClick: v }), 'Passkey only when I click')),
      row('Check for updates', 'Asks GitHub whether a newer ZERO exists. Nothing about you is sent.', toggle(g.checkUpdates, (v) => set({ checkUpdates: v }), 'Check for updates')),
      g.checkUpdates ? row('Check again while open', 'Besides the check at startup.', seg(String(g.updateIntervalHours), [['0', 'Never'], ['1', 'Every hour'], ['6', 'Every 6 h'], ['24', 'Daily']], (v) => void set({ updateIntervalHours: Number(v) as Config['general']['updateIntervalHours'] }))) : null,
      row('Reload Discord', 'Reloads the Discord page. You stay signed in.', btn('Reload', () => call('discord:reload'), 'sm'))));
});

// ---- Plugins ----
let plugQuery = '';
let plugCat = 'popular';
const PICKS: Record<string, string[]> = { popular: POPULAR_PLUGINS, useful: USEFUL_PLUGINS };
sect('plugins', 'Plugins', 'Client', 'extension addon permission enable disable builtin message logger platform call timer rpc game activity dnd crash', () => {
  const ps = state.plugins;
  const grid = h('div', { class: 'bp-grid' });
  const paintGrid = () => {
    const q = plugQuery.trim().toLowerCase();
    const pick = PICKS[plugCat];
    const list = BUILTINS.filter((d) => (plugCat === 'all' || (pick ? pick.includes(d.id) : plugCat === 'on' ? state.config.builtins[d.id]?.enabled === true : d.category === plugCat))
      && (!q || `${d.name} ${d.description} ${d.note ?? ''} ${CATEGORIES[d.category]} ${tr(d.description)} ${tr(CATEGORIES[d.category])}`.toLowerCase().includes(q))).sort((a, b) => pick ? pick.indexOf(a.id) - pick.indexOf(b.id) : a.name.localeCompare(b.name));
    grid.replaceChildren(...(list.length ? list.map((d) => builtinCard(d)) : [h('div', { class: 'empty' }, 'No plugin matches.')]));
  };
  const hint = h('p', { class: 'muted small bp-hint' });
  const plugHint = () => hint;
  const paintHint = () => { hint.textContent = plugCat === 'popular' ? 'The plugins most people turn on first.' : plugCat === 'useful' ? 'Handy tools you will be glad to have once you need them.' : ''; hint.hidden = !hint.textContent; };
  const paint = paintGrid;
  paintGrid();
  paintHint();
  const onCount = BUILTINS.filter((d) => state.config.builtins[d.id]?.enabled).length;
  const find = h('input', { class: 'text', type: 'search', placeholder: 'Search plugins', value: plugQuery, spellcheck: false, 'aria-label': 'Search plugins', oninput: () => { plugQuery = find.value; paintGrid(); } });
  return page('Plugins', 'Built-in plugins ship with ZERO and stay idle while off, so they cost nothing until you turn them on.',
    h('h2', { class: 'bp-title' }, 'Modes'),
    h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, 'Pick how you use Discord and ZERO turns on the plugins that fit. Your other plugins and every setting stay as they are.'),
    modesRow(),
    h('h2', { class: 'bp-title' }, 'Plugins'),
    h('div', { class: 'bp-tools' }, find,
      seg(plugCat, [['popular', '🔥 Popular'], ['useful', '⭐ Useful'], ['all', `All (${BUILTINS.length})`], ['on', `On (${onCount})`], ...(Object.entries(CATEGORIES) as [string, string][])], (v) => { plugCat = v; paint(); paintHint(); })),
    plugHint(),
    grid,
    h('h2', { class: 'bp-title' }, 'Style add-ons'),
    h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, 'Add-ons from your plugins folder. They run no scripts and can never access your account.'),
    h('div', { class: 'actions' },
      btn('Open plugins folder', () => call('plugins:openFolder'), 'sm'),
      btn('Reload add-ons', () => call('plugins:reload').then(() => toast('Add-ons reloaded')), 'ghost sm')),
    ps.length ? h('div', {}, ...ps.map((p) => {
      const m = p.manifest;
      const badge = { enabled: ['ok', 'Enabled'], disabled: ['', 'Disabled'], error: ['err', 'Error'], incompatible: ['err', 'Incompatible'], 'needs-permission': ['warn', 'Needs permission'] }[p.status];
      const canToggle = p.status !== 'error' && p.status !== 'incompatible';
      return h('div', { class: 'card' },
        h('div', { class: 'plug-head' }, h('b', {}, m.name), h('span', { class: 'pill' }, 'v' + m.version), h('span', { class: 'pill ' + badge[0] }, badge[1]),
          h('span', { class: 'muted small' }, 'by ' + m.author), h('span', { style: 'margin-left:auto' }), canToggle ? toggle(state.config.plugins.enabled[m.id] === true, (v) => call('plugins:setEnabled', m.id, v), `Enable ${m.name}`) : null),
        h('p', { class: 'plug-desc' }, m.description),
        p.error && h('div', { class: 'issue error' }, p.error),
        m.permissions.length ? h('div', { class: 'muted small', style: 'margin-top:8px' }, 'Asks for: ' + m.permissions.map((x) => PERMISSIONS[x]).join('; ')) : null,
        canToggle && p.missingPermissions.length ? h('div', { class: 'actions' }, btn('Allow requested permissions', () => call('plugins:grant', m.id, m.permissions), 'primary sm')) : null);
    })) : h('div', { class: 'empty' }, 'No add-ons. Put a folder with a plugin.json in the plugins folder, then press Reload add-ons.'));
});

// ---- Plugin modes: one click turns on a ready-made set of plugins (shared/modes.ts)
/** Which plugins were on before the last mode was applied, for Undo (kept until the settings window closes). */
let modeUndo: { name: string; ids: string[] } | null = null;
const enabledIds = () => BUILTINS.filter((d) => state.config.builtins[d.id]?.enabled === true).map((d) => d.id);
async function applyMode(m: PluginMode, how: 'add' | 'only') {
  const ids = modePlugins(m, osOf());
  if (how === 'only' && !(await askConfirm(`Only ${m.name}`, `Turns on the ${ids.length} plugins of ${m.name} and turns every other plugin off. Their settings are kept, and you can undo it.`, 'Apply', true))) return;
  const before = enabledIds();
  const n = await call('builtins:apply', ids, how) as number;
  if (!n) { toast(`${m.name}: everything was already on`); return; }
  modeUndo = { name: m.name, ids: before };
  toast(`${m.name} mode applied (${n} plugin${n > 1 ? 's' : ''} changed)`);
}
function modesRow() {
  const os = osOf();
  const cards = PLUGIN_MODES.map((m) => {
    const ids = modePlugins(m, os);
    const on = ids.filter((id) => state.config.builtins[id]?.enabled === true).length;
    const names = ids.map((id) => BUILTINS.find((d) => d.id === id)?.name ?? id).sort((a, b) => a.localeCompare(b));
    return h('div', { class: 'mode-card' + (on === ids.length ? ' full' : '') },
      h('div', { class: 'mode-head' }, h('span', { class: 'mode-icon', 'aria-hidden': 'true' }, m.icon), h('b', {}, m.name),
        h('span', { class: 'pill' + (on === ids.length ? ' ok' : ''), title: `${on} of ${ids.length} plugins on` }, `${on}/${ids.length}`)),
      h('p', { class: 'mode-desc' }, m.description),
      h('details', { class: 'mode-list' }, h('summary', {}, 'What it turns on'), h('p', { class: 'muted small' }, names.join(' · '))),
      h('div', { class: 'actions' },
        btn(on === ids.length ? 'All on' : 'Turn on', () => applyMode(m, 'add'), 'primary sm', { disabled: on === ids.length }),
        btn('Only these', () => applyMode(m, 'only'), 'ghost sm', { title: 'Also turns every other plugin off' })));
  });
  const undo = modeUndo && h('div', { class: 'mode-undo' }, h('span', { class: 'muted small' }, `${modeUndo.name} mode applied.`),
    btn('Undo', async () => { const u = modeUndo; if (!u) return; modeUndo = null; await call('builtins:apply', u.ids, 'only'); toast('Plugins restored'); }, 'sm'));
  return h('div', {}, h('div', { class: 'mode-grid' }, ...cards), undo || null);
}

const OS_NAME = { win32: 'Windows', linux: 'Linux' } as const;
const SUPPORT_LABEL = { partial: 'Partial', unsupported: 'Unavailable', 'needs-deps': 'Needs packages' } as const;
const osOf = () => state.platform ?? 'win32';
function builtinCard(d: BuiltinDef) {
  const st = state.config.builtins[d.id] ?? { enabled: false, settings: {} };
  const sup = supportOn(d.id, osOf());
  const off = sup.level === 'unsupported';
  const gear = d.settings.length || d.note || sup.reason
    ? h('button', { class: 'bp-gear', title: `${d.name} settings`, 'aria-label': `${d.name} settings`, onclick: () => void builtinSettings(d) }, icon('gear', 20))
    : null;
  const badge = sup.level !== 'supported'
    ? h('span', { class: 'pill ' + (off ? 'err' : 'warn'), title: sup.reason ?? '', style: 'margin-left:8px' }, `${SUPPORT_LABEL[sup.level]} on ${OS_NAME[osOf()]}`)
    : null;
  const sw = off
    ? toggle(false, () => toast(sup.reason ?? `Not available on ${OS_NAME[osOf()]}`), `${d.name} is unavailable`)
    : toggle(st.enabled, (v) => call('builtins:set', d.id, { enabled: v }).then(() => toast(`${d.name} ${v ? 'enabled' : 'disabled'}`)), `Enable ${d.name}`);
  // Discord's web app sees no running games: these plugins only have something to work with once GameDetection is on.
  const needsGames = NEEDS_GAMES.has(d.id) && st.enabled && !state.config.builtins.gameDetection?.enabled;
  return h('div', { class: 'bp-card' + (st.enabled && !off ? ' on' : '') },
    h('div', { class: 'bp-head' }, h('b', {}, d.name, POPULAR_PLUGINS.includes(d.id) ? h('span', { class: 'bp-hot', title: 'Popular: one of the plugins people use most' }, '🔥') : null, badge), gear, sw),
    h('p', { class: 'bp-desc', title: d.description }, d.description),
    needsGames ? h('div', { class: 'bp-needs' }, h('span', {}, 'No game will show up: Discord’s web app cannot see your games. GameDetection finds them.'),
      h('button', { class: 'btn sm primary', onclick: () => call('builtins:set', 'gameDetection', { enabled: true }).then(() => toast('GameDetection enabled')) }, 'Turn on GameDetection')) : null);
}
const NEEDS_GAMES = new Set(['gameActivityToggle', 'autoDndWhilePlaying', 'ignoreActivities']);

function builtinSettings(d: BuiltinDef) {
  const cur = { ...state.config.builtins[d.id]?.settings } as Record<string, SettingValue>;
  return modal<Record<string, SettingValue>>((close) => {
    const fields = d.settings.filter((f) => !(f.type === 'text' && f.hidden)).map((f) => {
      let ctl: HTMLElement;
      if (f.type === 'bool') ctl = toggle(cur[f.key] === true, (v) => { cur[f.key] = v; }, f.label);
      else if (f.type === 'select') ctl = select(String(cur[f.key] ?? f.default), f.options.map((o) => [o.value, o.label] as [string, string]), (v) => { cur[f.key] = v; });
      else if (f.type === 'list') {
        const ta = h('textarea', { class: 'text full', rows: 5, spellcheck: false, placeholder: f.placeholder ?? '', oninput: () => { cur[f.key] = ta.value.split(/\r?\n/); } });
        ta.value = ((cur[f.key] as string[] | undefined) ?? []).join('\n');
        ctl = ta;
      } else {
        const i = h('input', { class: 'text full', value: String(cur[f.key] ?? ''), maxLength: f.max, placeholder: f.placeholder ?? '', spellcheck: false, oninput: () => { cur[f.key] = i.value; } });
        ctl = i;
      }
      return f.type === 'bool' ? h('div', { class: 'bp-field row-inline' }, h('span', {}, f.label), ctl) : h('div', { class: 'bp-field' }, h('label', {}, f.label), ctl);
    });
    return {
      body: [h('h3', {}, d.name), h('p', { class: 'muted' }, d.description), d.note ? h('p', { class: 'muted small' }, d.note) : null,
        supportOn(d.id, osOf()).reason ? h('p', { class: 'muted small' }, `On ${OS_NAME[osOf()]}: ${supportOn(d.id, osOf()).reason}`) : null,
        d.id === 'voiceOverlay' ? overlayMover(d, cur, () => close(null)) : null, ...fields],
      foot: d.settings.length ? [btn('Cancel', () => close(null), 'ghost'), btn('Save', () => close(cur), 'primary')] : [btn('Close', () => close(null), 'primary')],
    };
  }).then((v) => { if (v) return call('builtins:set', d.id, { settings: v }).then(() => toast(`${d.name} saved`)); });
}

/** VoiceOverlay: save the form, then show the overlay with sample names to drag it anywhere ("Done" in it saves the spot). */
function overlayMover(d: BuiltinDef, cur: Record<string, SettingValue>, close: () => void) {
  const on = state.config.builtins[d.id]?.enabled === true;
  return h('div', { class: 'bp-field row-inline' },
    h('span', {}, on ? 'Drag the overlay anywhere on your screens, then click Done on it.' : 'Turn VoiceOverlay on to move it.'),
    on ? btn('Move the overlay', async () => {
      await call('builtins:set', d.id, { settings: cur });
      close();
      await call('overlay:move');
      toast('Drag the overlay, then click Done on it');
    }, 'primary sm') : null);
}

// ---- Workspaces (WorkspaceProfiles plugin) ----
sect('workspaces', 'Workspaces', 'Client', 'workspace profile gaming work switch tray', () => {
  const ws = state.workspaces ?? [];
  const name = h('input', { class: 'text', placeholder: 'Name, e.g. Gaming', maxLength: 40, spellcheck: false, 'aria-label': 'Workspace name' });
  const save = () => { const n = name.value.trim(); if (!n) { name.focus(); return; } void call('workspaces:save', n).then((x) => toast(`Saved “${x}”`)); };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const themeName = (id: string) => state.config.themes[id]?.name ?? 'missing theme';
  const layoutName = (id: string) => state.config.layouts[id]?.name ?? 'missing layout';
  return page('Workspaces', 'A workspace keeps your theme, layout, performance profile and which plugins are on, with their settings. Switch here or from the tray icon.',
    rows(row('Save the current setup', 'Saving under a name that exists updates that workspace.', h('span', { style: 'display:flex;gap:8px' }, name, btn('Save', save, 'primary sm')))),
    h('h2', {}, 'Saved workspaces'),
    ws.length
      ? rows(...ws.map((w) => row(w.name, `${themeName(w.themeId)} · ${layoutName(w.layoutId)} · ${w.profile} · ${w.plugins} plugin${w.plugins === 1 ? '' : 's'} on`,
        h('span', { style: 'display:flex;gap:8px' },
          btn('Switch', () => call('workspaces:apply', w.id).then((n) => toast(`Switched to “${n}”`)), 'primary sm'),
          btn('Delete', async () => { if (await askConfirm('Delete workspace', `“${w.name}” will be removed. Your current settings stay as they are.`, 'Delete', true)) await call('workspaces:delete', w.id); }, 'ghost danger sm')))))
      : h('div', { class: 'empty' }, 'No workspace yet. Set things up the way you like, then save them here.'));
}, () => pluginOn('workspaceProfiles'));

// ---- Linux (shown on Linux only) ----
interface LinuxCheck { id: string; label: string; level: 'ok' | 'warn' | 'error' | 'info'; text: string }
let linuxCache: { system: [string, string][]; checks: LinuxCheck[] } | null = null;
sect('linux', 'Linux', 'Client', 'linux system diagnostics wayland x11 pipewire pulseaudio gpu driver portal report distribution', () => {
  const body = h('div', {}, h('div', { class: 'empty' }, 'Reading your system…'));
  const pill = { ok: ['ok', 'OK'], warn: ['warn', 'Check'], error: ['err', 'Problem'], info: ['', 'Info'] } as const;
  const paint = (i: NonNullable<typeof linuxCache>) => body.replaceChildren(
    h('h2', {}, 'System'),
    rows(...i.system.map(([k, v]) => row(k, v, null))),
    h('h2', {}, 'Diagnostics'),
    rows(...i.checks.map((c) => row(c.label, c.text, h('span', { class: 'pill ' + pill[c.level][0] }, pill[c.level][1])))),
    h('div', { class: 'actions', style: 'margin-top:14px' },
      btn('Refresh', async () => { linuxCache = await call('linux:info'); if (linuxCache) paint(linuxCache); }, 'ghost sm'),
      btn('Export report', async () => { const f = await call('linux:export'); if (f) toast(`Saved ${f}`); }, 'primary sm')),
    h('p', { class: 'muted small', style: 'margin-top:10px' }, 'The report lists your system and these checks only. It contains no account data, messages, cookies or tokens.'));
  if (linuxCache) paint(linuxCache);
  void call('linux:info').then((i) => { if (i) { linuxCache = i; paint(i); } }).catch(() => body.replaceChildren(h('div', { class: 'empty' }, 'Could not read the system information.')));
  return page('Linux', 'How ZERO runs on your system: display server, sound, graphics, screen sharing and updates.', body);
}, () => state.platform === 'linux');

// ---- Shortcuts ----
sect('shortcuts', 'Shortcuts', 'Client', 'hotkey keybind keys keyboard escape', () => page('Shortcuts', 'These work while the Discord window is focused.',
  rows(
    row('Open or close ZERO settings', 'Or click the ZERO button next to your settings gear, bottom left.', keys('Ctrl', ',')),
    row('Close this page', '', keys('Esc')),
    row('Search settings', '', keys('Ctrl', 'F')),
    row('Safe Mode', 'Turns every customization off at once if something looks broken. Press again to restore.', keys('Ctrl', 'Shift', 'Z'))),
  h('p', { class: 'muted small', style: 'margin-top:16px' }, 'Discord’s own shortcuts are in Discord’s Keybinds settings.')));

// ---- Backups ----
sect('profiles', 'Backups', 'Recovery', 'backup restore configuration snapshot', () => {
  const list = h('div', { class: 'rows' }, h('div', { class: 'muted small' }, 'Loading…'));
  const label = (n: string) => n.replace('.json', '').replace(/T(\d\d)-(\d\d)-(\d\d).*?-/, ' $1:$2:$3 · ');
  void call('backups:list').then((b: string[]) => list.replaceChildren(...(b.length
    ? b.map((n) => row(label(n), 'All settings at that moment.', btn('Restore', async () => { if (await askConfirm('Restore backup', 'Your current settings are backed up first, so you can come back to them.', 'Restore')) await call('backups:restore', n).then(() => toast('Backup restored')); }, 'sm')))
    : [h('div', { class: 'empty' }, 'No backups yet. ZERO takes one at most every 10 minutes while you edit, and before every update of the settings format.')])));
  return page('Backups', 'Automatic snapshots of all your settings.', list);
});

// ---- Advanced ----
sect('advanced', 'Advanced', 'Recovery', 'safe mode recovery compatibility diagnostics logs crash reset', () => {
  const c = state.compat;
  return page('Advanced', 'Recovery tools and diagnostics.',
    rows(
      row('Safe Mode', 'Removes all themes, backgrounds, layouts and plugins from Discord right away. ZERO also turns it on after repeated failed starts.', toggle(state.safeMode, (v) => call('recovery:safeMode', v), 'Safe Mode')),
      row('Log file', 'Errors and diagnostics. Tokens, cookies and user paths are redacted.', btn('Open', () => call('logs:open'), 'sm'))),
    h('h2', {}, 'Theme check'),
    h('p', { class: 'muted small', style: 'margin:0 0 12px' }, 'Checks that ZERO’s styles reach Discord. It only looks at which interface parts exist and which colors apply, never at messages.'),
    c ? h('div', { class: 'card' },
      h('div', { class: 'plug-head' }, h('span', { class: 'pill ' + (c.verdict === 'ok' ? 'ok' : c.verdict === 'degraded' ? 'warn' : 'err') }, c.verdict), h('span', { class: 'muted small' }, new Date(c.checkedAt).toLocaleTimeString())),
      h('p', { class: 'plug-desc', style: 'color:var(--text-2)' }, c.summary),
      c.style ? h('div', { class: 'muted small' }, `ZERO stylesheet: ${c.style.present ? `present (${(c.style.bytes / 1024).toFixed(1)} KB, ${c.style.count} element)` : 'absent'} · overrides Discord: ${c.winning === null ? 'n/a' : c.winning ? 'yes' : 'NO'} · route: ${c.route ?? 'n/a'}`) : null,
      h('ul', { class: 'plain' },
        ...c.selectors.map((s) => h('li', {}, `${s.name}: ${s.matches ? 'found' : 'not found'}`)),
        ...c.variables.filter((v) => !v.present).map((v) => h('li', {}, `variable ${v.name}: missing`))))
      : h('div', { class: 'empty' }, 'Not run yet.'),
    h('div', { class: 'actions' }, btn('Run check', () => call('compat:check').then(() => toast('Check complete')), 'primary sm')));
});

// ---- About ----
sect('about', 'About', '', 'version electron license update', () => {
  const u = state.update;
  return page('About', '',
    h('div', { class: 'hero' },
      h('div', { class: 'logo' }, document.querySelector('.brand svg')!.cloneNode(true)),
      h('div', {}, h('b', {}, 'ZERO'), h('span', {}, `Version ${state.version}`))),
    rows(
      updateCard(u),
      row('Electron / Chromium', `${state.electron} / ${state.chrome}`, null),
      row('Plugins folder', state.pluginsDir, null)),
    h('p', { class: 'muted small', style: 'margin-top:16px' }, 'ZERO loads Discord’s official web app. It never reads, stores or sends your login token or password, and it does not automate your account. Not affiliated with Discord Inc.'));
});

/** Settings > About update row. Progress events patch it in place (see boot), the page is not rebuilt. */
function updateCard(u: UpdateState | null): HTMLElement {
  const mb = (b: number) => (b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB');
  const p = u?.progress;
  const working = u && (u.phase === 'downloading' || u.phase === 'verifying' || u.phase === 'installing');
  const text = !u || u.phase === 'idle' ? 'Not checked yet.'
    : u.phase === 'unsupported' ? 'In-app updates work in the installed app (not in a development run).'
      : u.phase === 'checking' ? 'Checking for updates…'
        : u.phase === 'latest' ? `You're up to date (${u.current}).${u.checkedAt ? ' Checked at ' + new Date(u.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '.' : ''}`
          : u.phase === 'handoff' ? `The verified .${u.via} package is open in your system's installer. Restart ZERO once it is installed.`
          : u.phase === 'available' ? (u.kind === 'manual' ? `Version ${u.latest} is available. This install cannot replace itself: get it from the download page.` : u.kind === 'quick' ? `Version ${u.latest} is available: a quick update${u.size ? ` of ${mb(u.size)}` : ''}. Nothing is reinstalled, ZERO restarts on it in a few seconds.` : `Version ${u.latest} is available. It updates the Chromium engine too, so the installer runs silently and ZERO opens again by itself.`)
            : u.phase === 'downloading' ? (u.notice ?? `Downloading ${u.latest}: ${Math.floor(p?.percent ?? 0)}%${p?.total ? ` · ${mb(p.transferred)} of ${mb(p.total)}` : ''}`)
              : u.phase === 'verifying' ? 'Verifying files…'
                : u.phase === 'installing' ? (u.kind === 'quick' ? 'Restarting on the new version…' : 'Installing. ZERO will open again in a moment.')
                  : (u.error ?? 'The update failed.');
  const ctl = !u || u.phase === 'unsupported' ? null
    : u.phase === 'available' ? h('span', { style: 'display:flex;gap:8px' }, btn('Check again', () => call('update:check'), 'ghost sm'), btn('Update now', () => call('update:open'), 'primary sm'))
      : u.phase === 'error' ? btn('Retry', () => call(u.latest ? 'update:open' : 'update:check'), 'primary sm')
        : working ? btn('Show', () => call('update:open'), 'ghost sm')
          : btn('Check now', () => call('update:check'), 'sm', { disabled: u.phase === 'checking' });
  const pct = u?.phase === 'downloading' ? (p?.percent ?? 0) : 100;
  return h('div', { class: 'row', id: 'upd-card' },
    h('div', { class: 'txt' },
      h('div', { class: 't' }, 'Updates', u?.phase === 'latest' ? h('span', { class: 'pill ok', style: 'margin-left:8px' }, 'Up to date') : u?.phase === 'available' ? h('span', { class: 'pill warn', style: 'margin-left:8px' }, 'New version') : null),
      h('div', { class: 'd' + (u?.phase === 'error' ? ' err-text' : '') }, text),
      working ? h('div', { class: 'upd-bar' }, h('i', { style: { width: pct + '%' } })) : null),
    ctl ? h('div', { class: 'c' }, ctl) : null);
}

// ---- shell ----
const match = (s: Section, q: string) => !q || (s.title + ' ' + s.group + ' ' + s.terms + ' ' + tr(s.title) + ' ' + tr(s.group)).toLowerCase().includes(q);

function buildNav() {
  const nav = $('#nav'); nav.replaceChildren(h('span', { id: 'nav-ind', 'aria-hidden': 'true' }));
  nav.classList.add('has-ind');
  let group: string | null = null;
  for (const s of sections) {
    if (s.group !== group) {
      group = s.group;
      nav.append(group ? h('div', { class: 'nav-head', 'data-group': group }, group) : h('div', { class: 'nav-sep', 'data-group': '' }));
    }
    nav.append(h('button', { class: 'nav-item', 'data-id': s.id, onclick: () => go(s.id) }, icon(s.id === 'profiles' ? 'backups' : s.id), s.title));
  }
  nav.append(h('div', { class: 'nav-empty', hidden: true }, 'No results'));
}

function filterNav(): Section[] {
  const q = ($('#search') as HTMLInputElement).value.trim().toLowerCase();
  const visible = sections.filter((s) => (s.visible?.() ?? true) && match(s, q));
  document.querySelectorAll<HTMLElement>('#nav .nav-item').forEach((el) => { el.hidden = !visible.some((s) => s.id === el.dataset.id); });
  document.querySelectorAll<HTMLElement>('#nav [data-group]').forEach((el) => { el.hidden = !!q || !visible.some((s) => s.group === el.dataset.group); });
  $('#nav .nav-empty').hidden = visible.length > 0;
  return visible;
}

function markNav() {
  document.querySelectorAll<HTMLElement>('#nav .nav-item').forEach((el) => el.setAttribute('aria-current', String(el.dataset.id === current)));
  moveIndicator();
}

/** The selection slides from one menu item to the next instead of jumping. The first placement is instant. */
let indPlaced = false;
function moveIndicator() {
  const ind = document.getElementById('nav-ind');
  const el = document.querySelector<HTMLElement>(`#nav .nav-item[data-id="${current}"]`);
  if (!ind) return;
  if (!el || el.hidden) { ind.classList.remove('on'); return; }
  ind.classList.toggle('instant', !indPlaced);
  ind.style.transform = `translateY(${el.offsetTop}px)`;
  ind.style.height = `${el.offsetHeight}px`;
  ind.classList.add('on');
  if (!indPlaced) { indPlaced = true; requestAnimationFrame(() => ind.classList.remove('instant')); }
}

function updateFoot() {
  const t = state.config.themes[state.config.activeThemeId];
  $('#sidefoot').replaceChildren(h('b', {}, `ZERO ${state.version}`), h('br'), `${t?.name ?? ''} · ${state.config.performance.profile}`);
}

function go(id: string) {
  if (id === current && shown === id) return;
  scrollPos.set(current, scroller().scrollTop);
  current = id;
  render(true);
}

/** Rebuilds the current page only (the sidebar is built once). `animate` is for page switches, never for state updates. */
function render(animate = false) {
  stopPerf();
  renderPending = false;
  const visible = filterNav();
  const main = $('#content');
  if (!visible.length) {
    const q = ($('#search') as HTMLInputElement).value.trim();
    main.replaceChildren(h('section', { class: 'page enter' }, h('div', { class: 'empty' }, `Nothing matches “${q}”.`)));
    shown = null; moveIndicator();
    return;
  }
  if (!visible.some((s) => s.id === current)) current = visible[0]!.id;
  markNav(); updateFoot();
  const sec = sections.find((s) => s.id === current)!;
  const top = animate ? (scrollPos.get(current) ?? 0) : scroller().scrollTop;
  const el = sec.render();
  if (animate) el.classList.add('enter');
  main.replaceChildren(el);
  scroller().scrollTop = top;
  shown = current;
  paintPreview();
}

// State pushed by main can arrive mid-gesture. Rebuilding the page then would steal focus or cut a drag,
// so the rebuild waits until the pointer is up and no text field / slider / color picker is focused.
let renderPending = false;
let pointerDown = false;
let flushTimer: number | undefined;
function renderSoon() { renderPending = true; flushSoon(); }
function flushSoon() {
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    if (!renderPending) return;
    const a = document.activeElement;
    if (pointerDown || a?.matches('input:not([type=checkbox]),select,textarea') || document.querySelector('dialog[open]')) return;
    render();
  }, 180);
}
window.addEventListener('pointerdown', () => { pointerDown = true; }, true);
window.addEventListener('pointerup', () => { pointerDown = false; if (renderPending) flushSoon(); }, true);
document.addEventListener('focusout', () => { if (renderPending) flushSoon(); });

/** Everything in the state except theme bodies: a change here means the page must be rebuilt. */
const signature = (s: AppState) => JSON.stringify({ ...s, config: { ...s.config, themes: Object.values(s.config.themes).map((t) => [t.id, t.name]) } });

let closing = false;
function closeLayer() {
  if (closing) return;
  closing = true;
  stopPerf();
  $('#layer').classList.add('closing');
  window.setTimeout(() => void window.zero.invoke('settings:close'), 130);
}

async function boot() {
  state = (await call('state:get')) as AppState;
  setLang(state.lang);
  draft = structuredClone(state.config.themes[state.config.activeThemeId]!);
  window.zero.onState((s) => {
    const before = signature(state);
    const busy = sendTimer !== undefined || sending > 0; // our own edit is on its way: the draft is newer than s
    state = s;
    setLang(s.lang);
    let changed = signature(s) !== before;
    if (!busy) {
      const t = s.config.themes[s.config.activeThemeId];
      if (t && (t.id !== draft.id || JSON.stringify(t) !== JSON.stringify(draft))) { draft = structuredClone(t); changed = true; }
    }
    if (changed) renderSoon();
  });
  window.zero.onUpdate((u) => {
    state.update = u;
    const card = document.getElementById('upd-card');
    if (card) card.replaceWith(updateCard(u));
  });
  const search = $('#search') as HTMLInputElement;
  search.addEventListener('input', () => {
    const v = filterNav();
    const target = v.some((s) => s.id === current) ? current : v[0]?.id;
    if (!target) { render(); return; }
    if (target !== shown) { scrollPos.set(current, scroller().scrollTop); current = target; render(true); }
  });
  $('#close').addEventListener('click', closeLayer);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); search.focus(); search.select(); return; }
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (document.activeElement === search && search.value) { search.value = ''; search.dispatchEvent(new Event('input')); return; }
    e.preventDefault();
    closeLayer();
  });
  buildNav();
  render(true);
  // Glass: a blurred snapshot of the Discord window behind the panels (taken by ZERO when settings opened).
  void window.zero.invoke('settings:backdrop').then((r) => {
    if (!r.ok || typeof r.data !== 'string' || !r.data.startsWith('data:image/jpeg;base64,')) return;
    document.documentElement.style.setProperty('--backdrop', `url("${r.data}")`);
    document.documentElement.classList.add('has-backdrop');
  });
}
void boot();
