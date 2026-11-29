import { BrowserWindow, screen } from 'electron';

/**
 * VoiceOverlay: a small always-on-top window listing who is in the call. It never takes focus or clicks (except while
 * the user moves it), loads only ZERO's own page, and gets plain data (names, flags, fixed style words, checked colors).
 */
export interface VoiceUser { name: string; speaking: boolean; mute: boolean; deaf: boolean; me: boolean }
export interface VoiceView { channel: string; users: VoiceUser[] }
export interface OverlaySettings { corner: string; show: string; size: string; pos?: string; style?: string; bg?: string; opacity?: string; speak?: string; channel?: boolean }
type Rect = { x: number; y: number; width: number; height: number };

// oxlint-disable-next-line no-control-regex
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '');

/** The page's JSON → a checked view; null when not in a call. */
export function parseVoice(detail: unknown): VoiceView | null {
  if (typeof detail !== 'string' || !detail || detail.length > 8000) return null;
  let r: any; try { r = JSON.parse(detail); } catch { return null; }
  if (!r || !Array.isArray(r.users)) return null;
  const users = r.users.slice(0, 25).map((u: any) => ({ name: clean(u?.name, 32) || 'Someone', speaking: u?.speaking === true, mute: u?.mute === true, deaf: u?.deaf === true, me: u?.me === true }));
  return { channel: clean(r.channel, 60) || 'Voice', users };
}

/** "x,y" saved after moving the overlay → screen point, or null. */
export function parsePos(v: unknown): { x: number; y: number } | null {
  const m = typeof v === 'string' ? /^(-?\d{1,6}),(-?\d{1,6})$/.exec(v.trim()) : null;
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

const HEX = /^#[0-9a-f]{6}$/i;
const BG = { dark: '#111214', black: '#000000', light: '#f2f3f5' } as const;
const SPEAK = { green: '#23a55a', blue: '#3b82f6', purple: '#a855f7', gold: '#f0b232', white: '#ffffff' } as const;
export interface OverlayLook { style: 'card' | 'pills' | 'minimal'; bg: string; light: boolean; speak: string; opacity: number; channel: boolean }
/** What the overlay page draws with: only fixed words and checked colors reach it. */
export function overlayLook(s: OverlaySettings, theme: { background?: string; accent?: string } = {}): OverlayLook {
  const pick = <T extends string>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);
  const bgKey = pick(s.bg, ['dark', 'black', 'theme', 'light'] as const, 'dark');
  const bg = bgKey === 'theme' ? (HEX.test(theme.background ?? '') ? theme.background! : BG.dark) : BG[bgKey];
  const speakKey = pick(s.speak, ['green', 'theme', 'blue', 'purple', 'gold', 'white'] as const, 'green');
  const speak = speakKey === 'theme' ? (HEX.test(theme.accent ?? '') ? theme.accent! : SPEAK.green) : SPEAK[speakKey];
  const opacity = Number(pick(s.opacity, ['100', '85', '70', '50', '30'] as const, '70')) / 100;
  return { style: pick(s.style, ['card', 'pills', 'minimal'] as const, 'card'), bg, light: bgKey === 'light', speak, opacity, channel: s.channel !== false };
}

export const ROW = { small: 22, normal: 28, large: 36 } as const;
const WIDTH = { small: 190, normal: 240, large: 300 } as const;

/** Where the overlay goes. A moved overlay keeps its spot, pulled back inside `area` (the screen it is on). */
export function overlayBounds(area: Rect, s: OverlaySettings, rows: number, head = true) {
  const size = (s.size in ROW ? s.size : 'normal') as keyof typeof ROW;
  const width = WIDTH[size]; const height = ROW[size] * (rows + (head ? 1 : 0)) + 16 + (s.style === 'pills' ? rows * 4 : 0);
  const m = 12;
  const p = s.corner === 'custom' ? parsePos(s.pos) : null;
  if (p) {
    return {
      // pulled back inside the screen; on a screen smaller than the overlay, its top-left corner wins
      x: Math.round(Math.max(area.x, Math.min(p.x, area.x + area.width - width))),
      y: Math.round(Math.max(area.y, Math.min(p.y, area.y + area.height - height))),
      width, height,
    };
  }
  const x = s.corner === 'tr' || s.corner === 'br' ? area.x + area.width - width - m : area.x + m;
  const y = s.corner === 'bl' || s.corner === 'br' ? area.y + area.height - height - m : area.y + m;
  return { x: Math.round(x), y: Math.round(y), width, height };
}

/** Shown while moving, so the overlay can be placed outside a call too. */
const SAMPLE: VoiceView = { channel: 'Drag me', users: [
  { name: 'You', speaking: true, mute: false, deaf: false, me: true },
  { name: 'A friend', speaking: false, mute: false, deaf: false, me: false },
  { name: 'Someone muted', speaking: false, mute: true, deaf: false, me: false },
] };

export function createVoiceOverlay(opts: {
  preload: string; page: string; settings: () => OverlaySettings | null;
  theme: () => { background?: string; accent?: string };
  lang: () => 'en' | 'fr';
  /** the overlay was moved: save its top-left corner ("x,y") */
  savePos: (pos: string) => void;
}) {
  let win: BrowserWindow | null = null;
  let ready: Promise<void> | null = null;
  let view: VoiceView | null = null;
  let moving = false;
  let moveTimer: NodeJS.Timeout | undefined;

  function ensure(): BrowserWindow {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      width: 240, height: 100, show: false, frame: false, transparent: true, resizable: false, movable: true, minimizable: false,
      maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true, title: 'ZERO voice overlay',
      webPreferences: { preload: opts.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
    });
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.on('closed', () => { win = null; ready = null; moving = false; clearTimeout(moveTimer); });
    ready = win.loadFile(opts.page).catch(() => undefined);
    return win;
  }

  function render(): void {
    const s = opts.settings();
    const shown = moving ? SAMPLE : view;
    const users = shown && s ? (s.show === 'speaking' && !moving ? shown.users.filter((u) => u.speaking) : shown.users) : [];
    if (!s || !shown || !users.length) { if (win && !win.isDestroyed() && win.isVisible()) win.hide(); return; }
    const look = overlayLook(s, opts.theme());
    const head = look.channel || moving;
    const w = ensure();
    if (moving) {
      // keep it where the user dragged it, only the size follows the settings
      const b = w.isVisible() ? w.getBounds() : null;
      const p = s.corner === 'custom' ? parsePos(s.pos) : null;
      const area = (p ? screen.getDisplayNearestPoint(p) : screen.getPrimaryDisplay()).workArea;
      const start = overlayBounds(area, s, users.length, head);
      w.setBounds(b ? { ...start, x: b.x, y: b.y } : start);
    } else {
      // the screen the overlay was moved to, else the main one
      const p = s.corner === 'custom' ? parsePos(s.pos) : null;
      const area = (p ? screen.getDisplayNearestPoint(p) : screen.getPrimaryDisplay()).workArea;
      w.setBounds(overlayBounds(area, s, users.length, head));
    }
    void ready?.then(() => {
      if (!win || win.isDestroyed()) return;
      win.webContents.send('overlay:data', { channel: shown.channel, users, size: s.size, look: { ...look, channel: head }, moving, lang: opts.lang() });
      if (!win.isVisible()) win.showInactive();
    });
  }

  function stopMoving(save: boolean): void {
    if (!moving) return;
    moving = false; clearTimeout(moveTimer);
    if (win && !win.isDestroyed()) {
      win.setIgnoreMouseEvents(true); win.setFocusable(false);
      if (save) { const b = win.getBounds(); opts.savePos(`${b.x},${b.y}`); } // savePos refreshes the overlay
      else render();
    } else render();
  }

  return {
    update(detail: unknown) { view = parseVoice(detail); render(); },
    /** settings changed or the plugin was turned off */
    refresh() { if (!opts.settings()) stopMoving(false); render(); },
    get moving() { return moving; },
    /** Show the overlay with sample names so it can be dragged; "Done" in it saves the spot. Ends by itself after 2 minutes. */
    startMoving() {
      if (!opts.settings()) return;
      moving = true;
      render();
      const w = win; if (!w || w.isDestroyed()) return;
      w.setIgnoreMouseEvents(false); w.setFocusable(true);
      clearTimeout(moveTimer); moveTimer = setTimeout(() => stopMoving(true), 120_000);
    },
    /** From the overlay page. Only the overlay's own page can end the move. */
    done(sender: Electron.WebContents) { if (win && !win.isDestroyed() && sender === win.webContents) stopMoving(true); },
    destroy() { view = null; moving = false; clearTimeout(moveTimer); if (win && !win.isDestroyed()) win.destroy(); win = null; },
  };
}
