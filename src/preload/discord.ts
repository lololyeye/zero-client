import { contextBridge, ipcRenderer } from 'electron';
import { createThemeController, type ApplyPayload } from './controller';
import { createLauncher } from './launcher';
import { zeroRuntime } from './runtime';
import { passkeyOnClick } from './passkey';
import { zeroMediaStats } from './mediastats';
import { customActivity, type SettingValue } from '../shared/builtins';
import { isDataPlugin, MAX_DOC_CHARS } from '../shared/pluginData';
import { transformOutgoing } from '../shared/outgoing';
import { convertUnits, decodeBase64, hexColors, toneIndicators } from '../shared/textTools';

interface BuiltinsPayload { plugins: Record<string, Record<string, SettingValue>>; game: { id: string; name: string; start: number } | null; data?: Record<string, unknown> }

/**
 * Preload for the Discord window. Runs in an isolated world: it shares the DOM with Discord but exposes nothing
 * to Discord's JavaScript (no contextBridge), and it never reads page content, storage, cookies or tokens.
 * It receives stylesheet updates from ZERO's main process, manages its own <style> element, and adds the
 * ZERO button to the user panel.
 */
// Screen share with sound: ask Chromium to leave this page's own audio (the voice call) out of the captured
// system audio, so viewers don't hear the call echoed through the stream. This is the only thing ZERO runs in
// Discord's page world: it adds one standard constraint to getDisplayMedia and exposes nothing.
try {
  contextBridge.executeInMainWorld({
    func: () => {
      const proto = MediaDevices.prototype;
      const original = proto.getDisplayMedia;
      if (typeof original !== 'function') return;
      Object.defineProperty(proto, 'getDisplayMedia', {
        configurable: true, writable: true,
        value: function getDisplayMedia(this: MediaDevices, constraints?: DisplayMediaStreamOptions) {
          const c: any = constraints && typeof constraints === 'object' ? { ...constraints } : {};
          if (c.audio) { c.audio = { ...(typeof c.audio === 'object' ? c.audio : {}), restrictOwnAudio: true }; c.systemAudio ??= 'include'; }
          return original.call(this, c);
        },
      });
    },
  });
} catch { /* older runtime: sharing still works, without the echo filter */ }

// Sign-in: no passkey / security key window popping up by itself (see passkey.ts). The main process passes the
// setting as a start argument, so it is in place before Discord's own scripts run.
if (process.argv.includes('--zero-passkey=click')) {
  try { contextBridge.executeInMainWorld({ func: passkeyOnClick }); } catch { /* the prompt behaves as before */ }
}

// Built-in plugins (Settings > Plugins). The runtime gets only the enabled plugins as a JSON string event and can
// only ask for a reload; see runtime.ts. Nothing runs while every plugin is off.
try { contextBridge.executeInMainWorld({ func: zeroRuntime }); } catch { /* plugins unavailable on this runtime */ }
let rpcStart = 0;
let enabled: Record<string, Record<string, SettingValue>> = {};
function sendBuiltins(p: BuiltinsPayload | undefined): void {
  if (!p) return;
  enabled = p.plugins ?? {};
  const plugins: Record<string, Record<string, unknown>> = { ...p.plugins };
  if (plugins.customRpc) {
    rpcStart ||= Date.now();
    plugins.customRpc = { activity: customActivity(p.plugins.customRpc!, rpcStart) };
  } else rpcStart = 0;
  document.dispatchEvent(new CustomEvent('zero:cfg', { detail: JSON.stringify({ plugins, game: p.game, data: p.data ?? {} }) }));
}
document.addEventListener('zero:crash', () => ipcRenderer.send('zero:crash'));
// Plugin data (MessageReminder, SmartBookmarks, QuickNotes, SmartText, VoiceAnalytics, MicStudio, MessageStatistics):
// ZERO's main process accepts it only for those plugins while they are on, and validates it against their schema. The detail is one string
// (objects do not cross from the page world): the plugin id, a newline, then the JSON.
document.addEventListener('zero:data-save', (e) => {
  const d = (e as CustomEvent).detail;
  if (typeof d !== 'string' || d.length > MAX_DOC_CHARS + 40) return;
  const nl = d.indexOf('\n');
  const id = d.slice(0, nl);
  if (nl < 1 || !isDataPlugin(id)) return;
  ipcRenderer.send('zero:data', id, d.slice(nl + 1));
});
document.addEventListener('zero:focus', () => ipcRenderer.send('zero:focus'));

// The few requests some plugins hand to ZERO. Each one is a short string, checked here and again in main.
const SIDE_PATH = /^\/channels\/(@me|\d{15,22})\/\d{15,22}$/;
const pageEvent = (type: string, detail: string) => document.dispatchEvent(new CustomEvent(type, { detail }));
// DownloadManager: the page sees file names, sizes and states (never where a file is); it can ask for one action.
document.addEventListener('zero:dl-act', (e) => {
  const d = (e as CustomEvent).detail;
  if (typeof d !== 'string' || d.length > 80) return;
  const [action = '', id = ''] = d.split('\n');
  if (['list', 'folder', 'clear', 'open', 'show', 'remove', 'cancel'].includes(action) && /^[\w-]{0,40}$/.test(id)) ipcRenderer.send('zero:dl', action, id);
});
ipcRenderer.on('zero:downloads', (_e, list: unknown) => pageEvent('zero:dl', JSON.stringify(Array.isArray(list) ? list : [])));
// InlineTranslator: the text of the one message the user picked, at most 500 characters.
document.addEventListener('zero:translate', (e) => {
  const d = (e as CustomEvent).detail;
  if (typeof d !== 'string' || d.length > 4000) return;
  let r: any; try { r = JSON.parse(d); } catch { return; }
  const seq = r?.seq;
  if (typeof seq !== 'number' || typeof r.text !== 'string' || typeof r.to !== 'string') return;
  const reply = (x: object) => pageEvent('zero:translated', JSON.stringify({ seq, ...x }));
  ipcRenderer.invoke('zero:translate', r.text.slice(0, 500), r.to).then((out) => reply(out && typeof out === 'object' ? out : { error: 'Translation failed.' }), () => reply({ error: 'Translation failed.' }));
});
// VoiceOverlay: who is in the call (names and talking/muted flags), drawn by ZERO's overlay window.
document.addEventListener('zero:voice', (e) => {
  const d = (e as CustomEvent).detail;
  if (typeof d === 'string' && d.length <= 8000) ipcRenderer.send('zero:voice', d);
});
// MultiPanel: open a channel path in the side panel, close it (''), or ask what is open ('?').
document.addEventListener('zero:side', (e) => {
  const d = (e as CustomEvent).detail;
  if (typeof d === 'string' && (d === '' || d === '?' || SIDE_PATH.test(d))) ipcRenderer.send('zero:side', d);
});
ipcRenderer.on('zero:side-state', (_e, path: unknown) => pageEvent('zero:side-state', typeof path === 'string' && SIDE_PATH.test(path) ? path : ''));

// Voice / stream diagnostics (Settings > Performance, only while that page is open). See mediastats.ts.
try { contextBridge.executeInMainWorld({ func: zeroMediaStats }); } catch { /* diagnostics unavailable */ }
ipcRenderer.on('zero:rtc-req', (_e, id: number) => {
  let done = false;
  const reply = (detail: string) => { if (done) return; done = true; document.removeEventListener('zero:rtc', onRtc); ipcRenderer.send('zero:rtc', id, detail.slice(0, 64_000)); };
  const onRtc = (e: Event) => reply(String((e as CustomEvent).detail ?? ''));
  document.addEventListener('zero:rtc', onRtc);
  setTimeout(() => reply('{"connections":0,"streams":[]}'), 2000);
  document.dispatchEvent(new CustomEvent('zero:rtc-req'));
});
ipcRenderer.on('zero:builtins', (_e, p: BuiltinsPayload) => sendBuiltins(p));

// ClearURLs, TextReplace, SendTimestamps, Unindent: the page hands over the text of a message being sent, gets the
// new text back in the same tick (events are synchronous). Text in, text out: see shared/outgoing.ts.
document.addEventListener('zero:presend', (e) => {
  const d = (e as CustomEvent).detail;
  if (typeof d !== 'string' || d.length > 8000) return;
  const out = transformOutgoing(d, {
    clearUrls: !!enabled.clearUrls, sendTimestamps: !!enabled.sendTimestamps, unindent: !!enabled.unindent,
    writeUpperCase: !!enabled.writeUpperCase, normalizeMessageLinks: !!enabled.normalizeMessageLinks,
    textReplace: enabled.textReplace && Array.isArray(enabled.textReplace.rules) ? enabled.textReplace.rules as string[] : undefined,
  });
  document.dispatchEvent(new CustomEvent('zero:presend-out', { detail: out.slice(0, 8000) }));
});
// UnitConverter, DecodeBase64, MessageColors, ToneIndicators: the page hands over the text of one message on screen and gets plain lines back.
// Read-only: nothing is sent or stored (shared/textTools.ts).
document.addEventListener('zero:text-tool', (e) => {
  let q: { tool?: unknown; text?: unknown };
  try { q = JSON.parse(String((e as CustomEvent).detail)); } catch { return; }
  if (typeof q?.text !== 'string' || q.text.length > 8000) return;
  const out = q.tool === 'units' && enabled.unitConverter ? convertUnits(q.text)
    : q.tool === 'base64' && enabled.decodeBase64 ? decodeBase64(q.text)
      : q.tool === 'colors' && enabled.messageColors ? hexColors(q.text)
        : q.tool === 'tones' && enabled.toneIndicators ? toneIndicators(q.text) : [];
  document.dispatchEvent(new CustomEvent('zero:text-tool-out', { detail: JSON.stringify(out) }));
});
// NoF1: F1 opens Discord's help site in the browser; NoMiddleClickPaste (Linux): no paste of the selection on middle click.
window.addEventListener('keydown', (e) => { if (e.key === 'F1' && enabled.noF1) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
const middle = (e: MouseEvent) => {
  if (e.button !== 1 || !enabled.noMiddleClickPaste) return;
  const t = e.target as Element | null;
  if (t?.closest?.('[contenteditable="true"], textarea, input')) { e.preventDefault(); e.stopImmediatePropagation(); }
};
window.addEventListener('mouseup', middle, true);
window.addEventListener('auxclick', middle, true);
// In a call or a stream (yes/no only): ZERO stops throttling Discord meanwhile, so a hidden window never freezes it.
document.addEventListener('zero:media', (e) => ipcRenderer.send('zero:media', (e as CustomEvent).detail === '1'));

// ZERO's logo on Discord's home button (top of the server list), for every theme.
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" fill="#15171c"/><path d="M84 52h88c22.1 0 40 17.9 40 40v58c0 22.1-17.9 40-40 40h-52l-34.6 25.4c-3.3 2.4-7.9 0-7.9-4.1V188.6C62.4 184.2 44 169.4 44 150V92c0-22.1 17.9-40 40-40z" fill="#7c8cff"/><path d="M92 86h74v15.5l-50.5 50H166V168H90v-15.5l50.5-50H92z" fill="#15171c"/></svg>';
function addBrand(): void {
  if (document.getElementById('zero-brand')) return;
  const st = document.createElement('style');
  st.id = 'zero-brand';
  const home = '[data-list-item-id="guildsnav___home"]';
  const box = `${home}[class*="childWrapper_"],${home} [class*="childWrapper_"]`;
  st.textContent = `${box}{background:#15171c url("data:image/svg+xml,${encodeURIComponent(LOGO)}") center/cover no-repeat!important}`
    + `${home}[class*="childWrapper_"] svg,${home} [class*="childWrapper_"] svg{visibility:hidden!important}`;
  (document.head ?? document.documentElement).appendChild(st);
}
if (document.documentElement) addBrand(); else document.addEventListener('DOMContentLoaded', addBrand, { once: true });

const controller = createThemeController(document);
const launcher = createLauncher(document, {
  open: () => ipcRenderer.send('zero:openSettings'),
  hintDone: () => ipcRenderer.send('zero:hintDone'),
});

ipcRenderer.on('zero:apply', (_e, p: ApplyPayload) => controller.apply(p));
ipcRenderer.on('zero:route', (_e, route: string) => controller.setRoute(route));
ipcRenderer.on('zero:hint', (_e, show: boolean) => launcher.setHint(show));

window.addEventListener('focus', () => controller.setFocused(true));
window.addEventListener('blur', () => controller.setFocused(false));

// Initial state on every (re)load of the document: the theme is restored before Discord finishes rendering.
ipcRenderer.invoke('zero:init').then((p: (ApplyPayload & { route: string; hint: boolean; builtins?: BuiltinsPayload }) | null) => {
  if (!p) return;
  controller.setRoute(p.route);
  controller.apply(p);
  launcher.setHint(p.hint);
  sendBuiltins(p.builtins);
}).catch(() => { /* main process unavailable: Discord keeps its default look */ });

// Discord's language (the <html lang> it sets from your account), so ZERO's settings can follow it. Only the language code is sent.
{
  let sent = '';
  const report = () => { const l = document.documentElement?.lang ?? ''; if (l && l !== sent) { sent = l; ipcRenderer.send('zero:locale', l); } };
  const watch = () => { report(); new MutationObserver(report).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] }); };
  if (document.documentElement) watch(); else document.addEventListener('DOMContentLoaded', watch, { once: true });
}
