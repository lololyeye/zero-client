/**
 * ZERO's built-in plugin runtime. It runs in Discord's page world (it has to read Discord's own data: presences,
 * messages, voice state) and is serialized as one self-contained function: it must not reference anything outside
 * its own body. It has no access to ZERO's IPC, files or settings storage: it only receives the list of enabled
 * plugins (and the detected game, and the saved data of the plugins that keep some) as a JSON string event from
 * ZERO's isolated preload. It can only ask for a page reload, bring the window to the front, or hand back its own
 * plugin data (validated and size-capped by ZERO), and hand ZERO the few requests its plugins need (a translation, a
 * download action, the side panel, the voice overlay list), each checked again by ZERO. It never reads tokens,
 * cookies or credentials. While no plugin is enabled it does nothing at all.
 */
export function zeroRuntime(): void {
  const W = window as any;
  type Settings = Record<string, any>;
  type Plugin = { start(s: Settings): void; stop(): void };

  // ------------------------------------------------------------------ Discord internals (looked up lazily)
  let req: any = null;
  const stores = new Map<string, any>();
  let storesComplete = false;
  let D: any = null;
  const hooks = new Set<(a: any) => any>();

  function wreq(): any {
    if (req) return req;
    const arr = W.webpackChunkdiscord_app;
    if (!Array.isArray(arr)) return null;
    const found: any[] = [];
    try { arr.push([[Symbol('zero')], {}, (r: any) => { found.push(r); }]); } catch { return null; }
    req = found.filter((r) => r && r.c).sort((a, b) => Object.keys(b.c).length - Object.keys(a.c).length)[0] ?? null;
    return req;
  }
  function eachExport(fn: (v: any, key: string) => boolean | void): void {
    const r = wreq();
    if (!r) return;
    for (const id in r.c) {
      const e = r.c[id]?.exports;
      if (!e || (typeof e !== 'object' && typeof e !== 'function')) continue;
      let keys: string[];
      try { keys = Object.keys(e); } catch { continue; }
      for (const k of keys) {
        let v: any;
        try { v = e[k]; } catch { continue; }
        if (v && fn(v, k)) return;
      }
    }
  }
  function store(name: string): any {
    if (!stores.has(name) && !storesComplete) {
      eachExport((v) => {
        if (typeof v === 'object' && typeof v.getName === 'function' && v._dispatchToken) {
          try { const n = v.getName(); if (!stores.has(n)) stores.set(n, v); } catch { /* not a store */ }
        }
      });
      if (stores.size > 200) storesComplete = true;
    }
    return stores.get(name) ?? null;
  }
  function byKey(key: string): any {
    let out: any = null;
    eachExport((v, k) => { if (k === key && typeof v === 'function') { out = v; return true; } });
    return out;
  }
  /** exports of an already-loaded module whose source contains every string */
  function bySource(...parts: string[]): { exports: any; source: string } | null {
    const r = wreq();
    if (!r) return null;
    for (const id in r.m) {
      if (!r.c[id]) continue;
      let s: string;
      try { s = String(r.m[id]); } catch { continue; }
      if (parts.every((p) => s.includes(p))) return { exports: r.c[id].exports, source: s };
    }
    return null;
  }
  const esc = (s: string) => s.replace(/[$]/g, '\\$');
  /** Discord's own accessor for a user setting (getSetting/updateSetting), as used by its settings pages */
  function setting(group: string, key: string): any {
    const m = bySource(`("${group}","${key}"`);
    if (!m) return null;
    const v = new RegExp(`([\\w$]+)=\\(0,[\\w$]+\\.[\\w$]+\\)\\("${group}","${key}"`).exec(m.source)?.[1];
    if (!v) return null;
    // export maps look like {KEY:()=>var} or {KEY:var}; take the first match that really is a setting accessor
    const re = new RegExp(`([\\w$]+):(?:\\(\\)=>)?${esc(v)}(?=[,}])`, 'g');
    for (let m2 = re.exec(m.source); m2; m2 = re.exec(m.source)) {
      const acc = m.exports[m2[1]!];
      if (acc && typeof acc.getSetting === 'function' && typeof acc.updateSetting === 'function') return acc;
    }
    return null;
  }
  function dispatcher(): any {
    if (D) return D;
    // The real Flux dispatcher is the one every store is registered with. (Several modules export look-alike
    // wrappers; events from Discord's servers never pass through those.)
    const d = (store('UserStore') ?? store('MessageStore'))?._dispatcher;
    if (!d || typeof d.dispatch !== 'function' || typeof d.subscribe !== 'function' || typeof d.addInterceptor !== 'function') return null;
    D = d;
    // Discord's own interceptor hook: runs before any store sees an action; returning true swallows it.
    // Hooks may adjust the action in place, or return null to swallow it.
    D.addInterceptor((action: any) => {
      if (!hooks.size || !action || typeof action.type !== 'string') return false;
      for (const h of hooks) {
        let out: any = action;
        try { out = h(action); } catch { /* a plugin error never blocks Discord */ }
        if (out === null) return true;
      }
      return false;
    });
    return D;
  }
  function on(type: string, fn: (a: any) => void): () => void {
    const d = dispatcher();
    if (!d) return () => {};
    const safe = (a: any) => { try { fn(a); } catch { /* ignore */ } };
    d.subscribe(type, safe);
    return () => { try { d.unsubscribe(type, safe); } catch { /* ignore */ } };
  }
  const me = (): string | null => store('UserStore')?.getCurrentUser?.()?.id ?? null;
  function setActivity(socketId: string, activity: any): void {
    try { dispatcher()?.dispatch({ type: 'LOCAL_ACTIVITY_UPDATE', socketId, pid: 0, activity }); } catch { /* ignore */ }
  }
  const h = (tag: string, cls: string, text?: string): HTMLElement => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  // ------------------------------------------------------------------ shared DOM pass (throttled)
  const domTasks = new Set<() => void>();
  let observer: MutationObserver | null = null;
  let pending = 0;
  // While the window is hidden (minimized, or covered by a fullscreen game) nobody sees the DOM: the pass waits
  // and runs once when it is shown again.
  let deferred = false;
  function runDom(): void {
    pending = 0;
    if (document.hidden) { deferred = true; return; }
    for (const t of domTasks) { try { t(); } catch { /* ignore */ } }
  }
  function schedule(): void { if (!pending && !deferred) pending = window.setTimeout(runDom, 250); }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !deferred) return;
    deferred = false; schedule();
  });
  // Changes inside ZERO's own elements (the call timer ticking every second...) must not re-run every DOM task.
  const OWN = '.zero-calltimer,.zero-pi,.zero-edit,.zero-menu,.zero-gat,.zero-ui,.zero-hubbtn,.zero-splitbtn,[class*="zero-"]';
  const own = (n: Node): boolean => !!(n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest(OWN);
  function onMutations(records: MutationRecord[]): void {
    for (const r of records) if (!own(r.target)) { schedule(); return; }
  }
  function addDom(task: () => void): void {
    domTasks.add(task);
    if (!observer) {
      observer = new MutationObserver(onMutations);
      observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
    }
    schedule();
  }
  function removeDom(task: () => void): void {
    domTasks.delete(task);
    if (!domTasks.size && observer) { observer.disconnect(); observer = null; }
  }

  let styleEl: HTMLStyleElement | null = null;
  const css = new Map<string, string>();
  function setCss(id: string, text: string | null): void {
    if (text) css.set(id, text); else css.delete(id);
    if (!styleEl) { styleEl = document.createElement('style'); styleEl.id = 'zero-plugins'; }
    styleEl.textContent = [...css.values()].join('\n');
    if (css.size && !styleEl.isConnected) (document.head ?? document.documentElement).appendChild(styleEl);
    if (!css.size) styleEl.remove();
  }

  // ------------------------------------------------------------------ plugins
  let game: { id: string; name: string; start: number } | null = null;
  const gameListeners = new Set<() => void>();

  const plugins: Record<string, Plugin> = {};

  // CallTimer
  {
    let timer = 0; let ch: string | null = null; let since = 0; let fmt = 'stopwatch';
    const pad = (n: number) => String(n).padStart(2, '0');
    const text = (ms: number) => {
      const s = Math.floor(ms / 1000), hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
      return fmt === 'human' ? (hh ? `${hh}h ${mm}m ${ss}s` : mm ? `${mm}m ${ss}s` : `${ss}s`) : `${hh ? pad(hh) + ':' : ''}${pad(mm)}:${pad(ss)}`;
    };
    const tick = () => {
      const id = store('SelectedChannelStore')?.getVoiceChannelId?.() ?? null;
      if (id !== ch) { ch = id; since = Date.now(); }
      if (document.hidden) return; // nothing to show; the next visible tick catches up
      let el = document.querySelector<HTMLElement>('.zero-calltimer');
      const status = document.querySelector('[class*="rtcConnectionStatus_"]');
      if (!ch || !status) { el?.remove(); return; }
      if (!el) {
        let host: Element | null = status;
        for (let i = 0; i < 5 && host && !host.querySelector('a[href^="/channels/"]'); i++) host = host.parentElement;
        el = h('div', 'zero-calltimer');
        (host ?? status.parentElement)?.appendChild(el);
      }
      const t = text(Date.now() - since);
      if (el.textContent !== t) el.textContent = t;
    };
    plugins.callTimer = {
      start(s) {
        fmt = s.format;
        setCss('callTimer', '.zero-calltimer{font-size:12px;line-height:16px;color:var(--text-muted,#949ba4);font-variant-numeric:tabular-nums;margin-top:2px}');
        tick(); timer = window.setInterval(tick, 1000);
        document.addEventListener('visibilitychange', tick);
      },
      stop() { clearInterval(timer); document.removeEventListener('visibilitychange', tick); ch = null; document.querySelector('.zero-calltimer')?.remove(); setCss('callTimer', null); },
    };
  }

  // PlatformIndicators
  {
    let s: Settings = {}; let off: (() => void) | null = null;
    const COLORS: Record<string, string> = { online: '#23a55a', idle: '#f0b232', dnd: '#f23f43' };
    const PATHS: Record<string, string> = {
      desktop: 'M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-6v2h3v2H7v-2h3v-2H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 2v8h14V6H5Z',
      mobile: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 3v13h8V5H8Zm3 14v1h2v-1h-2Z',
      web: 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm-1.9 2.2A8 8 0 0 0 4.1 11H8c.1-2.5.8-4.9 2.1-6.8ZM13.9 4.2c1.3 1.9 2 4.3 2.1 6.8h3.9a8 8 0 0 0-6-6.8ZM14 11c-.1-2.4-.8-4.6-2-6.3-1.2 1.7-1.9 3.9-2 6.3h4Zm-4 2c.1 2.4.8 4.6 2 6.3 1.2-1.7 1.9-3.9 2-6.3h-4Zm-5.9 0a8 8 0 0 0 6 6.8C8.8 17.9 8.1 15.5 8 13H4.1Zm11.9 0c-.1 2.5-.8 4.9-2.1 6.8a8 8 0 0 0 6-6.8H16Z',
      embedded: 'M7 7h10a5 5 0 0 1 0 10c-1.5 0-2.4-.8-3.2-1.6L13 14.6h-2l-.8.8C9.4 16.2 8.5 17 7 17A5 5 0 0 1 7 7Zm0 3v1.5H5.5v1H7V14h1v-1.5h1.5v-1H8V10H7Zm8.5.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z',
    };
    const NAMES: Record<string, string> = { desktop: 'Desktop', mobile: 'Mobile', web: 'Web', embedded: 'Console' };
    const statusOf = (uid: string): Record<string, string> => {
      const P = store('PresenceStore');
      return (P?.getClientStatus?.(uid) ?? P?.getState?.()?.clientStatuses?.[uid] ?? {}) as Record<string, string>;
    };
    function indicator(host: Element, uid: string | null, cls: string): void {
      let el = host.querySelector<HTMLElement>(':scope > .zero-pi');
      const cs = uid ? statusOf(uid) : {};
      const entries = Object.entries(cs).filter(([p, v]) => PATHS[p] && COLORS[v]);
      const sig = uid + JSON.stringify(entries);
      if (!entries.length) { el?.remove(); return; }
      if (el && el.dataset.sig === sig) return;
      if (!el) { el = h('span', 'zero-pi ' + cls); host.appendChild(el); }
      el.dataset.sig = sig;
      el.replaceChildren(...entries.map(([p, v]) => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '14'); svg.setAttribute('height', '14');
        const t = document.createElementNS('http://www.w3.org/2000/svg', 'title'); t.textContent = `${NAMES[p]}: ${v === 'dnd' ? 'Do Not Disturb' : v[0]!.toUpperCase() + v.slice(1)}`;
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', PATHS[p]!); path.setAttribute('fill', COLORS[v]!);
        svg.append(t, path);
        return svg;
      }));
    }
    function fiberUser(el: Element): string | null {
      const k = Object.keys(el).find((x) => x.startsWith('__reactFiber$'));
      let f = k ? (el as any)[k] : null;
      for (let i = 0; i < 30 && f; i++, f = f.return) {
        const p = f.memoizedProps;
        const u = p?.user ?? p?.member?.user;
        if (typeof u?.id === 'string') return u.id;
        if (typeof p?.userId === 'string') return p.userId;
      }
      return null;
    }
    const pass = () => {
      if (s.messages) {
        const M = store('MessageStore');
        for (const name of document.querySelectorAll('[id^="message-username-"]')) {
          const li = name.closest('li[id^="chat-messages-"]');
          const m = li && /^chat-messages-(\d+)-(\d+)$/.exec(li.id);
          const uid = m ? M?.getMessage?.(m[1], m[2])?.author?.id ?? null : null;
          indicator(name.parentElement ?? name, uid, 'zero-pi-msg');
        }
      }
      if (s.memberList) {
        for (const row of document.querySelectorAll('[class*="member_"] [class*="nameAndDecorators_"]')) indicator(row, fiberUser(row), 'zero-pi-member');
      }
      if (s.dms) {
        const C = store('ChannelStore');
        for (const a of document.querySelectorAll('a[href^="/channels/@me/"]')) {
          const ch = C?.getChannel?.(a.getAttribute('href')!.split('/')[3]);
          const name = a.querySelector('[class*="nameAndDecorators_"]') ?? a.querySelector('[class*="name_"]');
          if (!name) continue;
          indicator(name, ch?.type === 1 ? ch.recipients?.[0] ?? ch.getRecipientId?.() ?? null : null, 'zero-pi-dm');
        }
      }
    };
    plugins.platformIndicators = {
      start(next) {
        s = next;
        setCss('platformIndicators', '.zero-pi{display:inline-flex;gap:2px;align-items:center;vertical-align:middle;margin-left:4px;flex:none}.zero-pi svg{display:block}.zero-pi-msg{margin-right:4px}');
        addDom(pass);
        off = on('PRESENCE_UPDATES', schedule);
      },
      stop() { removeDom(pass); off?.(); off = null; document.querySelectorAll('.zero-pi').forEach((e) => e.remove()); setCss('platformIndicators', null); },
    };
  }

  // MessageLogger (memory only): deleted messages stay on screen with a red background; right click to clear them
  {
    let s: Settings = {};
    const deleted = new Map<string, { channelId: string; guildId?: string }>();
    const edits = new Map<string, string[]>();
    const bypass = new Set<string>();
    let menu: HTMLElement | null = null;
    const trim = () => {
      while (deleted.size > 2000) deleted.delete(deleted.keys().next().value!);
      while (edits.size > 2000) edits.delete(edits.keys().next().value!);
    };
    const ignored = (msg: any) => !msg || (s.ignoreSelf && msg.author?.id === me()) || (s.ignoreBots && msg.author?.bot);
    const hook = (a: any) => {
      const M = store('MessageStore');
      if (a.type === 'MESSAGE_DELETE') {
        if (bypass.delete(a.id)) return a; // "Remove logged message": let Discord really remove it
        const msg = M?.getMessage?.(a.channelId, a.id);
        if (ignored(msg)) return a;
        deleted.set(a.id, { channelId: a.channelId, guildId: a.guildId }); trim(); schedule();
        return null;
      }
      if (a.type === 'MESSAGE_DELETE_BULK' && Array.isArray(a.ids)) {
        const keep = a.ids.filter((id: string) => bypass.delete(id) || ignored(M?.getMessage?.(a.channelId, id)));
        for (const id of a.ids) if (!keep.includes(id)) deleted.set(id, { channelId: a.channelId, guildId: a.guildId });
        trim(); schedule();
        if (!keep.length) return null;
        a.ids = keep;
        return a;
      }
      if (a.type === 'MESSAGE_UPDATE' && s.logEdits && a.message && typeof a.message.content === 'string') {
        const old = M?.getMessage?.(a.message.channel_id, a.message.id);
        if (!ignored(old) && typeof old.content === 'string' && old.content !== a.message.content) {
          const list = edits.get(a.message.id) ?? [];
          list.push(old.content); edits.set(a.message.id, list.slice(-10)); trim(); schedule();
        }
      }
      return a;
    };
    /** Really removes logged messages from the chat, as Discord would have done */
    function purge(ids: string[]): void {
      const d = dispatcher();
      for (const id of ids) {
        const info = deleted.get(id);
        deleted.delete(id);
        edits.delete(id);
        if (!info || !d) continue;
        bypass.add(id);
        try { d.dispatch({ type: 'MESSAGE_DELETE', id, channelId: info.channelId, guildId: info.guildId }); } catch { bypass.delete(id); }
      }
      schedule();
    }
    const idsIn = (channelId: string | null) => (channelId ? [...deleted].filter(([, v]) => v.channelId === channelId).map(([id]) => id) : []);
    const pass = () => {
      if (!deleted.size && !edits.size) return;
      for (const li of document.querySelectorAll<HTMLElement>('li[id^="chat-messages-"]')) {
        const mid = li.id.split('-').pop()!;
        if (deleted.has(mid)) { if (!li.hasAttribute('data-zero-deleted')) li.setAttribute('data-zero-deleted', ''); }
        else if (li.hasAttribute('data-zero-deleted')) li.removeAttribute('data-zero-deleted');
        const list = edits.get(mid);
        const content = li.querySelector(`#message-content-${mid}`);
        let box = li.querySelector<HTMLElement>('.zero-edits');
        if (!list || !content) { box?.remove(); continue; }
        if (box && box.dataset.n === String(list.length) && box.nextElementSibling === content) continue;
        box?.remove();
        box = h('div', 'zero-edits');
        box.dataset.n = String(list.length);
        for (const t of list) box.append(h('div', 'zero-edit', t || ' '));
        content.before(box);
      }
    };

    // right-click menu
    const closeMenu = () => {
      if (!menu) return;
      menu.remove(); menu = null;
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('resize', closeMenu);
      document.removeEventListener('wheel', closeMenu, true);
    };
    const outside = (e: MouseEvent) => { if (!menu?.contains(e.target as Node)) closeMenu(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } };
    function openMenu(x: number, y: number, items: { label: string; run: () => void }[]): void {
      closeMenu();
      const m = h('div', 'zero-menu');
      menu = m;
      m.setAttribute('role', 'menu');
      m.append(h('div', 'zero-menu-head', 'MessageLogger'));
      for (const it of items) {
        const b = h('button', 'zero-menu-item', it.label) as HTMLButtonElement;
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.addEventListener('click', () => { closeMenu(); it.run(); });
        m.append(b);
      }
      document.body.append(m);
      const r = m.getBoundingClientRect();
      m.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
      m.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
      document.addEventListener('mousedown', outside, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', closeMenu);
      window.addEventListener('resize', closeMenu);
      document.addEventListener('wheel', closeMenu, true);
    }
    const onContext = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest || t.closest('.zero-menu')) return;
      const li = t.closest('li[id^="chat-messages-"]');
      const here = store('SelectedChannelStore')?.getChannelId?.() ?? null;
      if (li?.hasAttribute('data-zero-deleted')) {
        const mid = li.id.split('-').pop()!;
        const all = idsIn(deleted.get(mid)?.channelId ?? here);
        e.preventDefault(); e.stopPropagation();
        openMenu(e.clientX, e.clientY, [
          { label: 'Remove logged message', run: () => purge([mid]) },
          ...(all.length > 1 ? [{ label: `Remove all logged deleted messages (${all.length})`, run: () => purge(all) }] : []),
        ]);
        return;
      }
      if (li || t.closest('form, [class*="channelTextArea_"], [role="menu"], a, img, video')) return;
      if (!t.closest('[data-list-id="chat-messages"], [class*="messagesWrapper_"], [class*="chatContent_"]')) return;
      const all = idsIn(here);
      if (!all.length) return;
      e.preventDefault(); e.stopPropagation();
      openMenu(e.clientX, e.clientY, [{ label: `Remove all logged deleted messages (${all.length})`, run: () => purge(all) }]);
    };

    plugins.messageLogger = {
      start(next) {
        s = next;
        dispatcher(); hooks.add(hook); addDom(pass);
        document.addEventListener('contextmenu', onContext, true);
        setCss('messageLogger', [
          'li[data-zero-deleted]>div{background:rgba(242,63,67,.13)!important;box-shadow:inset 3px 0 0 #f23f43}',
          'li[data-zero-deleted]>div:hover{background:rgba(242,63,67,.19)!important}',
          'li[data-zero-deleted] [id^="message-content-"]::after{content:"deleted";display:inline-block;margin-left:6px;padding:0 5px;border-radius:4px;background:#f23f43;color:#fff;font-size:10px;font-weight:700;line-height:15px;text-transform:uppercase;vertical-align:1px}',
          '.zero-edit{font-size:.92em;color:var(--text-muted,#949ba4);white-space:pre-wrap;word-break:break-word}',
          '.zero-edit::after{content:" (edited)";font-size:11px;opacity:.7}',
          '.zero-menu{position:fixed;z-index:100000;min-width:230px;padding:6px 8px;border-radius:8px;background:var(--background-floating,#111214);box-shadow:0 8px 24px rgba(0,0,0,.35),0 0 0 1px rgba(255,255,255,.06);font-family:var(--font-primary,"gg sans","Segoe UI",sans-serif)}',
          '.zero-menu-head{padding:4px 8px 6px;font-size:11px;font-weight:700;letter-spacing:.02em;text-transform:uppercase;color:var(--text-muted,#949ba4)}',
          '.zero-menu-item{display:block;width:100%;margin:2px 0;padding:8px;border:0;border-radius:4px;background:none;color:#f23f43;font-family:inherit;font-size:14px;font-weight:500;line-height:18px;text-align:left;cursor:pointer}',
          '.zero-menu-item:hover,.zero-menu-item:focus-visible{background:#da373c;color:#fff;outline:none}',
        ].join(''));
      },
      stop() {
        hooks.delete(hook); removeDom(pass); closeMenu();
        document.removeEventListener('contextmenu', onContext, true);
        purge([...deleted.keys()]); // turning the logger off removes the messages it kept
        edits.clear();
        document.querySelectorAll('.zero-edits').forEach((e) => e.remove());
        document.querySelectorAll('[data-zero-deleted]').forEach((e) => e.removeAttribute('data-zero-deleted'));
        setCss('messageLogger', null);
      },
    };
  }

  // AccountPanelServerProfile
  {
    let open: any = null;
    const onMenu = (e: MouseEvent) => {
      const t = e.target as Element | null;
      const panels = t?.closest?.('section[class*="panels_"]');
      if (!panels || !t!.closest('[class*="avatar_"],[class*="nameTag_"]') || t!.closest('[class*="rtcConnectionStatus_"]')) return;
      const uid = me();
      open ??= byKey('openUserProfileModal');
      if (!uid || !open) return;
      e.preventDefault(); e.stopPropagation();
      const guildId = store('SelectedGuildStore')?.getGuildId?.() ?? undefined;
      try { open({ userId: uid, guildId: guildId ?? undefined }); } catch { /* ignore */ }
    };
    plugins.accountPanelServerProfile = {
      start() { document.addEventListener('contextmenu', onMenu, true); },
      stop() { document.removeEventListener('contextmenu', onMenu, true); },
    };
  }

  // GameActivityToggle: Discord's own "Share your detected activities" setting, as a button by mic/deafen
  {
    let acc: any = null;
    const ICON = 'M7 7h10a5 5 0 0 1 0 10c-1.5 0-2.4-.8-3.2-1.6L13 14.6h-2l-.8.8C9.4 16.2 8.5 17 7 17A5 5 0 0 1 7 7Zm0 3v1.5H5.5v1H7V14h1v-1.5h1.5v-1H8V10H7Zm8.5.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z';
    const get = () => { acc ??= setting('status', 'showCurrentGame'); return acc; };
    const pass = () => {
      const a = get();
      if (!a) return;
      const panels = document.querySelector('section[class*="panels_"]');
      const account = panels && [...panels.children].find((c) => c.querySelector('[class*="nameTag_"]'));
      const mic = account?.querySelector('button');
      const row = mic?.closest('[class*="buttons_"]') ?? mic?.parentElement?.parentElement;
      if (!row) return;
      let b = row.querySelector<HTMLButtonElement>(':scope > .zero-gat');
      const onState = a.getSetting() !== false;
      if (!b) {
        b = document.createElement('button');
        b.className = 'zero-gat';
        b.type = 'button';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '20'); svg.setAttribute('height', '20');
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICON); p.setAttribute('fill', 'currentColor');
        const slash = document.createElementNS('http://www.w3.org/2000/svg', 'path'); slash.setAttribute('d', 'M3.7 2.3 21.7 20.3 20.3 21.7 2.3 3.7Z'); slash.setAttribute('class', 'zero-gat-slash');
        svg.append(p, slash); b.append(svg);
        b.addEventListener('click', () => { const x = get(); if (x) { x.updateSetting(x.getSetting() === false); window.setTimeout(pass, 50); } });
        row.prepend(b);
      }
      b.classList.toggle('off', !onState);
      b.title = onState ? 'Hide game activity' : 'Show game activity';
      b.setAttribute('aria-label', b.title);
    };
    plugins.gameActivityToggle = {
      start() {
        setCss('gameActivityToggle', '.zero-gat{width:32px;height:32px;display:inline-grid;place-items:center;border:0;border-radius:8px;background:transparent;color:var(--interactive-normal,#b5bac1);cursor:pointer;flex:none}.zero-gat:hover{background:var(--background-modifier-hover,rgba(255,255,255,.06));color:var(--interactive-hover,#dbdee1)}.zero-gat .zero-gat-slash{fill:#f23f43;display:none}.zero-gat.off{color:#f23f43}.zero-gat.off .zero-gat-slash{display:block}');
        addDom(pass);
      },
      stop() { removeDom(pass); document.querySelectorAll('.zero-gat').forEach((e) => e.remove()); setCss('gameActivityToggle', null); },
    };
  }

  // CrashHandler: Discord's "something went wrong" screen → ask ZERO to reload the page (rate limited by ZERO)
  {
    let sent = false;
    const pass = () => {
      if (sent || !document.querySelector('[class*="errorPage_"]')) return;
      sent = true;
      document.dispatchEvent(new CustomEvent('zero:crash'));
    };
    plugins.crashHandler = { start() { addDom(pass); }, stop() { removeDom(pass); } };
  }

  // CustomRPC: the activity object is built and validated by ZERO's preload
  {
    let offConn: (() => void) | null = null; let current: any = null;
    const push = () => setActivity('zero-custom-rpc', current);
    plugins.customRpc = {
      start(s) { current = s.activity ?? null; push(); offConn = on('CONNECTION_OPEN', () => window.setTimeout(push, 1000)); },
      stop() { offConn?.(); offConn = null; current = null; push(); },
    };
  }

  // GameDetection: games found by ZERO (main process) shown like the desktop app's detected games
  {
    let offConn: (() => void) | null = null;
    const push = () => setActivity('zero-game', game ? { application_id: game.id, name: game.name, type: 0, timestamps: { start: game.start } } : null);
    plugins.gameDetection = {
      start() { push(); gameListeners.add(push); offConn = on('CONNECTION_OPEN', () => window.setTimeout(push, 1000)); },
      stop() { gameListeners.delete(push); offConn?.(); offConn = null; setActivity('zero-game', null); },
    };
  }

  // AutoDNDWhilePlaying: uses Discord's own status setting, like picking a status by hand
  {
    let target = 'dnd'; let applied: string | null = null; let previous: string | null = null;
    let statusAcc: any = null; let setStatus: any = null;
    const current = () => { statusAcc ??= setting('status', 'status'); return statusAcc?.getSetting?.() ?? null; };
    const set = (next: string) => {
      setStatus ??= (() => { const m = bySource('nextStatus', 'USER_STATUS_UPDATED'); return m && Object.values(m.exports).find((v) => typeof v === 'function'); })();
      if (typeof setStatus === 'function') { try { setStatus({ nextStatus: next }); } catch { /* ignore */ } }
    };
    const react = () => {
      if (game && !applied) {
        const now = current();
        if (now === 'online') { previous = now; applied = target; set(target); }
      } else if (!game && applied) {
        if (current() === applied && previous) set(previous);
        applied = null; previous = null;
      }
    };
    plugins.autoDndWhilePlaying = {
      start(s) { target = s.status; gameListeners.add(react); react(); },
      stop() { gameListeners.delete(react); if (applied && current() === applied && previous) set(previous); applied = null; previous = null; },
    };
  }

  // IgnoreActivities is applied by ZERO's game detection (ignored games are never reported); nothing runs here.
  plugins.ignoreActivities = { start() {}, stop() {} };

  // ================================================================== shared by the "daily" plugins
  // (MessageReminder, SmartBookmarks, QuickNotes, SmartText, PrivacyMode)

  // ---- saved data: comes with the config event, goes back through ZERO's preload (validated by ZERO, size capped)
  const pdata: Record<string, any> = {};
  const saveTimers: Record<string, number> = {};
  function saveData(id: string): void {
    clearTimeout(saveTimers[id]);
    saveTimers[id] = window.setTimeout(() => {
      try { document.dispatchEvent(new CustomEvent('zero:data-save', { detail: id + '\n' + JSON.stringify(pdata[id]) })); } catch { /* ignore */ }
    }, 500);
  }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: (Node | string | null | false | undefined)[]): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k in e && k !== 'list') (e as any)[k] = v;
      else e.setAttribute(k, String(v));
    }
    for (const c of kids) if (c !== null && c !== undefined && c !== false) e.append(c);
    return e;
  };
  const when = (t: number): string => {
    const d = new Date(t); const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const tm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (sameDay) return tm;
    const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
    if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow ' + tm;
    return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }) + ' ' + tm;
  };

  // ---- reading a message (only what the user picked: author name, text, attachments, links)
  function readMessage(channelId: string, messageId: string): any | null {
    const msg = store('MessageStore')?.getMessage?.(channelId, messageId);
    if (!msg) return null;
    const ch = store('ChannelStore')?.getChannel?.(channelId);
    const a = msg.author ?? {};
    const atts: any[] = [];
    for (const x of msg.attachments ?? []) {
      const t = String(x.content_type ?? '');
      atts.push({ name: x.filename ?? 'file', url: x.url ?? x.proxy_url, kind: t.startsWith('image/') ? 'image' : t.startsWith('video/') ? 'video' : 'file' });
    }
    for (const e of msg.embeds ?? []) {
      const img = e.image?.url ?? e.thumbnail?.url;
      if (img && /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//.test(e.image?.proxyURL ?? e.thumbnail?.proxyURL ?? '')) atts.push({ name: e.title ?? 'image', url: e.image?.proxyURL ?? e.thumbnail?.proxyURL, kind: 'image' });
      else if (img && /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//.test(img)) atts.push({ name: e.title ?? 'image', url: img, kind: 'image' });
    }
    let content = String(msg.content ?? '');
    if (!content.trim()) content = (msg.embeds ?? []).map((e: any) => [e.rawTitle ?? e.title, e.rawDescription ?? e.description].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
    const links = [...new Set((content.match(/https?:\/\/[^\s<>"')\]]+/g) ?? []))].slice(0, 10);
    const ts = msg.timestamp ? new Date(msg.timestamp).getTime() : 0;
    return {
      channelId, messageId, guildId: ch?.guild_id ?? null,
      author: a.globalName ?? a.global_name ?? a.username ?? 'Unknown', authorId: a.id ?? null,
      content: content.slice(0, 4000), at: Number.isFinite(ts) ? ts : 0, attachments: atts.slice(0, 10), links,
    };
  }
  function placeName(r: { guildId: string | null; channelId: string }): string {
    const ch = store('ChannelStore')?.getChannel?.(r.channelId);
    if (!ch) return 'Unknown channel';
    if (ch.type === 1) { const u = store('UserStore')?.getUser?.(ch.recipients?.[0] ?? ch.getRecipientId?.()); return '@' + (u?.globalName ?? u?.username ?? 'DM'); }
    const g = r.guildId ? store('GuildStore')?.getGuild?.(r.guildId) : null;
    return (g ? g.name + ' › ' : '') + (ch.name ? (ch.type === 3 ? ch.name : '#' + ch.name) : 'Group DM');
  }
  let router: any = undefined;
  function jump(r: { guildId: string | null; channelId: string; messageId: string }): void {
    const path = `/channels/${r.guildId ?? '@me'}/${r.channelId}/${r.messageId}`;
    if (router === undefined) {
      router = null;
      eachExport((v) => { if (typeof v === 'function' && v.length >= 1) { try { if (String(v).includes('transitionTo - Transitioning to')) { router = v; return true; } } catch { /* ignore */ } } return false; });
    }
    try { if (router) { router(path); return; } } catch { /* fall back below */ }
    history.pushState(history.state, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }

  // ---- toasts (bottom right)
  let toastBox: HTMLElement | null = null;
  function toast(text: string, actions: { label: string; run: () => void }[] = [], ms = 6000): void {
    if (!toastBox || !toastBox.isConnected) { toastBox = el('div', { class: 'zero-ui zero-toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastBox); }
    const t = el('div', { class: 'zero-toast' }, el('span', { text }));
    const close = () => { t.remove(); if (toastBox && !toastBox.children.length) { toastBox.remove(); toastBox = null; } };
    for (const a of actions) t.append(el('button', { type: 'button', class: 'zero-btn small', text: a.label, onclick: () => { close(); a.run(); } }));
    t.append(el('button', { type: 'button', class: 'zero-x', 'aria-label': 'Dismiss', text: '×', onclick: close }));
    toastBox.append(t);
    if (ms) window.setTimeout(close, ms);
  }

  // ---- small popup near the pointer (Escape or a click outside closes it)
  let popupEl: HTMLElement | null = null; let popupOff: (() => void) | null = null;
  function closePopup(): void { popupOff?.(); popupOff = null; popupEl?.remove(); popupEl = null; }
  function popup(x: number, y: number, title: string, body: HTMLElement): HTMLElement {
    closePopup();
    const p = el('div', { class: 'zero-ui zero-pop', role: 'dialog', 'aria-label': title }, el('div', { class: 'zero-pop-head', text: title }), body);
    document.body.append(p);
    const r = p.getBoundingClientRect();
    p.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
    p.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
    const outside = (e: MouseEvent) => { if (!p.contains(e.target as Node)) closePopup(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopup(); } };
    window.setTimeout(() => document.addEventListener('mousedown', outside, true));
    document.addEventListener('keydown', key, true);
    popupOff = () => { document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', key, true); };
    popupEl = p;
    (p.querySelector('input,button,textarea') as HTMLElement | null)?.focus();
    return p;
  }

  // ---- items in Discord's own message right-click menu
  type MenuItem = { label: string; run: (ref: { channelId: string; messageId: string }, x: number, y: number) => void };
  const menuItems = new Map<string, MenuItem[]>();
  let menuWatch = 0;
  function onMessageMenu(e: MouseEvent): void {
    if (!menuItems.size) return;
    const t = e.target as Element | null;
    const li = t?.closest?.('li[id^="chat-messages-"]');
    const m = li && /^chat-messages-(\d+)-(\d+)$/.exec(li.id);
    if (!m || li!.hasAttribute('data-zero-deleted')) return;
    const ref = { channelId: m[1]!, messageId: m[2]! };
    const x = e.clientX, y = e.clientY;
    cancelAnimationFrame(menuWatch);
    let tries = 0;
    const look = () => {
      const menu = document.querySelector<HTMLElement>('[role="menu"]');
      if (!menu || menu.querySelector('.zero-mi')) { if (++tries < 30) menuWatch = requestAnimationFrame(look); return; }
      const sample = menu.querySelector<HTMLElement>('[role="menuitem"]');
      const scroller = sample?.closest('[role="group"]')?.parentElement ?? menu;
      const sep = menu.querySelector('[class*="separator_"]');
      const group = el('div', { role: 'group', class: 'zero-mgroup' });
      for (const items of menuItems.values()) for (const it of items) {
        const b = el('div', { role: 'menuitem', tabindex: '-1', class: (sample?.className ?? '').replace(/\bfocused_\S*/g, '') + ' zero-mi' },
          el('div', { class: sample?.querySelector('[class*="label_"]')?.className ?? '', text: it.label }));
        b.addEventListener('click', (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
          window.setTimeout(() => it.run(ref, x, y), 30);
        });
        group.append(b);
      }
      if (sep) scroller.append(sep.cloneNode(true) as HTMLElement);
      scroller.append(group);
    };
    menuWatch = requestAnimationFrame(look);
  }
  function addMenu(id: string, items: MenuItem[]): void {
    if (!menuItems.size) document.addEventListener('contextmenu', onMessageMenu, true);
    menuItems.set(id, items);
  }
  function removeMenu(id: string): void {
    menuItems.delete(id);
    if (!menuItems.size) document.removeEventListener('contextmenu', onMessageMenu, true);
  }

  // ---- the ZERO panel (Ctrl+Shift+L or the button in the channel header): one tab per plugin
  type Tab = { label: string; render: (host: HTMLElement) => void; leave?: () => void };
  const tabs = new Map<string, Tab>();
  let hub: HTMLElement | null = null; let hubTab = ''; let shownTab = '';
  /** the tab on screen is going away (switch, close, plugin off): its live updates and mic test stop */
  const leaveTab = () => { const t = tabs.get(shownTab); shownTab = ''; try { t?.leave?.(); } catch { /* ignore */ } };
  const TAB_ORDER = ['zeroDashboard', 'messageReminder', 'smartBookmarks', 'quickNotes', 'smartText', 'clipboardManager', 'messageStats', 'downloadManager', 'connectionDoctor', 'voiceAnalytics', 'micStudio', 'serverInfo'];
  const HUB_CSS = [
    '.zero-ui{font-family:var(--font-primary,"gg sans","Segoe UI",sans-serif);color:var(--text-normal,#dbdee1);font-size:14px;line-height:1.35}',
    '.zero-ui input,.zero-ui textarea,.zero-ui select{font:inherit;color:inherit;background:var(--input-background,#1e1f22);border:1px solid var(--border-subtle,rgba(255,255,255,.08));border-radius:6px;padding:7px 9px;outline:none;min-width:0}',
    '.zero-ui input:focus,.zero-ui textarea:focus,.zero-ui select:focus{border-color:var(--brand-500,#5865f2)}',
    '.zero-btn{font:inherit;font-weight:500;border:0;border-radius:6px;padding:6px 11px;background:var(--button-secondary-background,#4e5058);color:#fff;cursor:pointer;white-space:nowrap}',
    '.zero-btn:hover{filter:brightness(1.12)}.zero-btn.primary{background:var(--brand-500,#5865f2)}.zero-btn.danger{background:#da373c}.zero-btn.ghost{background:transparent;color:var(--interactive-normal,#b5bac1)}.zero-btn.ghost:hover{background:var(--background-modifier-hover,rgba(255,255,255,.06));color:var(--interactive-hover,#dbdee1)}',
    '.zero-btn.small{padding:3px 8px;font-size:13px}.zero-btn[aria-pressed="true"]{background:var(--brand-500,#5865f2);color:#fff}',
    '.zero-x{border:0;background:none;color:var(--interactive-normal,#b5bac1);font-size:18px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:4px}.zero-x:hover{color:var(--interactive-hover,#fff);background:var(--background-modifier-hover,rgba(255,255,255,.06))}',
    'html[data-zero-hub] .zero-toasts{right:432px}',
    '.zero-toasts{position:fixed;right:16px;bottom:16px;z-index:100002;display:flex;flex-direction:column;gap:8px;max-width:380px}',
    '.zero-toast{display:flex;align-items:center;gap:8px;padding:10px 10px 10px 14px;border-radius:8px;background:var(--background-floating,#111214);box-shadow:0 8px 24px rgba(0,0,0,.4),0 0 0 1px rgba(255,255,255,.06)}.zero-toast>span{flex:1;min-width:0;overflow-wrap:anywhere}',
    '.zero-pop{position:fixed;z-index:100001;width:300px;padding:12px;border-radius:8px;background:var(--background-floating,#111214);box-shadow:0 8px 24px rgba(0,0,0,.4),0 0 0 1px rgba(255,255,255,.06);display:flex;flex-direction:column;gap:8px}',
    '.zero-pop-head{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.02em;color:var(--text-muted,#949ba4)}',
    '.zero-chips{display:flex;flex-wrap:wrap;gap:6px}.zero-row{display:flex;gap:6px;align-items:center}.zero-row>input:not([type=checkbox]),.zero-row>select{flex:1}',
    '.zero-muted{color:var(--text-muted,#949ba4);font-size:12px}',
    '.zero-mi:hover{background:var(--menu-item-default-hover-bg,var(--brand-560,#4752c4))!important;color:#fff!important}',
    '.zero-hub{position:fixed;z-index:100000;top:56px;right:16px;bottom:16px;width:400px;max-width:calc(100vw - 32px);display:flex;flex-direction:column;border-radius:10px;background:var(--background-floating,#111214);box-shadow:0 12px 32px rgba(0,0,0,.45),0 0 0 1px rgba(255,255,255,.06);overflow:hidden}',
    '.zero-hub-head{display:flex;align-items:center;gap:4px;padding:8px 8px 0 12px}.zero-hub-head b{margin-right:auto;font-size:15px}',
    '.zero-tabs{display:flex;flex-wrap:wrap;gap:2px;padding:8px 8px 0;border-bottom:1px solid var(--border-subtle,rgba(255,255,255,.08))}',
    '.zero-tab{border:0;background:none;color:var(--interactive-normal,#b5bac1);font:inherit;font-weight:500;padding:6px 10px;border-radius:6px 6px 0 0;cursor:pointer;border-bottom:2px solid transparent}.zero-tab:hover{color:var(--interactive-hover,#dbdee1)}.zero-tab[aria-selected="true"]{color:var(--interactive-active,#fff);border-bottom-color:var(--brand-500,#5865f2)}',
    '.zero-hub-body{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px}',
    '.zero-card{padding:10px;border-radius:8px;background:var(--background-secondary,#2b2d31);display:flex;flex-direction:column;gap:6px}',
    '.zero-card-head{display:flex;gap:6px;align-items:baseline;font-size:12px;color:var(--text-muted,#949ba4)}.zero-card-head b{color:var(--header-primary,#f2f3f5);font-size:14px}.zero-card-head .zero-sp{margin-left:auto}',
    '.zero-text{white-space:pre-wrap;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden}',
    '.zero-actions{display:flex;gap:6px;flex-wrap:wrap}',
    '.zero-thumbs{display:flex;gap:6px;flex-wrap:wrap}.zero-thumbs img{width:64px;height:64px;object-fit:cover;border-radius:6px;background:#0003}',
    '.zero-tag{display:inline-block;padding:1px 7px;border-radius:10px;background:var(--background-modifier-accent,rgba(255,255,255,.08));font-size:12px}',
    '.zero-empty{color:var(--text-muted,#949ba4);text-align:center;padding:24px 8px}',
    '.zero-hubbtn,.zero-splitbtn{width:24px;height:24px;margin:0 8px;display:inline-grid;place-items:center;border:0;padding:0;background:none;color:var(--interactive-normal,#b5bac1);cursor:pointer;flex:none}.zero-hubbtn:hover,.zero-hubbtn[aria-pressed="true"],.zero-splitbtn:hover,.zero-splitbtn[aria-pressed="true"]{color:var(--interactive-hover,#dbdee1)}',
  ].join('');
  function renderHub(): void {
    if (!hub) return;
    if (!tabs.has(hubTab)) hubTab = TAB_ORDER.find((k) => tabs.has(k)) ?? '';
    const bar = hub.querySelector('.zero-tabs')!;
    bar.replaceChildren(...[...tabs].sort((a, b) => TAB_ORDER.indexOf(a[0]) - TAB_ORDER.indexOf(b[0])).map(([id, t]) => el('button', { type: 'button', role: 'tab', class: 'zero-tab', 'aria-selected': String(id === hubTab), text: t.label, onclick: () => { hubTab = id; renderHub(); } })));
    const body = hub.querySelector<HTMLElement>('.zero-hub-body')!;
    leaveTab();
    body.replaceChildren();
    shownTab = hubTab;
    try { tabs.get(hubTab)?.render(body); } catch { body.append(el('div', { class: 'zero-empty', text: 'Something went wrong in this tab.' })); }
  }
  function openHub(tab?: string): void {
    if (!tabs.size) return;
    if (tab && tabs.has(tab)) hubTab = tab;
    if (!hub) {
      hub = el('div', { class: 'zero-ui zero-hub', role: 'dialog', 'aria-label': 'ZERO panel' },
        el('div', { class: 'zero-hub-head' }, el('b', { text: 'ZERO' }), el('span', { class: 'zero-muted', text: 'Ctrl+Shift+L' }), el('button', { type: 'button', class: 'zero-x', 'aria-label': 'Close', text: '×', onclick: () => closeHub() })),
        el('div', { class: 'zero-tabs', role: 'tablist' }),
        el('div', { class: 'zero-hub-body' }));
      // Keys typed in the panel stay in the panel (Discord would otherwise move them to its message box).
      for (const t of ['keydown', 'keypress', 'keyup']) hub.addEventListener(t, (e) => { const k = e as KeyboardEvent; if (k.key === 'Escape') { if (t === 'keydown') closeHub(); } e.stopPropagation(); });
      document.body.append(hub);
      document.documentElement.setAttribute('data-zero-hub', '');
    }
    renderHub();
    syncHubButtons();
  }
  function closeHub(): void { leaveTab(); hub?.remove(); hub = null; document.documentElement.removeAttribute('data-zero-hub'); syncHubButtons(); }
  const refreshHub = (id: string) => { if (hub && hubTab === id) renderHub(); };
  const HUB_ICON = 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 2v14h4V5H5Zm6 0v14h8V5h-8Zm2 2h4v2h-4V7Zm0 4h4v2h-4v-2Z';
  function syncHubButtons(): void { for (const b of document.querySelectorAll('.zero-hubbtn')) b.setAttribute('aria-pressed', String(!!hub)); }
  const hubButtonPass = () => {
    const bar = document.querySelector('section[class*="title_"] [class*="toolbar_"]');
    if (!bar || bar.querySelector(':scope > .zero-hubbtn')) return;
    const b = el('button', { type: 'button', class: 'zero-hubbtn', title: 'ZERO panel (Ctrl+Shift+L)', 'aria-label': 'ZERO panel', onclick: () => (hub ? closeHub() : openHub()) });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '22'); svg.setAttribute('height', '22');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', HUB_ICON); p.setAttribute('fill', 'currentColor'); svg.append(p); b.append(svg);
    const search = bar.querySelector(':scope > [class*="search_"]');
    if (search) search.before(b); else bar.append(b);
    bar.querySelector(':scope > .zero-splitbtn')?.after(b);
    syncHubButtons();
  };
  const hubKey = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyL') { e.preventDefault(); e.stopPropagation(); if (hub) closeHub(); else openHub(); }
  };
  function addTab(id: string, tab: Tab): void {
    if (!tabs.size) { setCss('zeroHub', HUB_CSS); addDom(hubButtonPass); document.addEventListener('keydown', hubKey, true); }
    tabs.set(id, tab);
    if (hub) renderHub();
  }
  function removeTab(id: string): void {
    if (shownTab === id) leaveTab();
    tabs.delete(id);
    if (tabs.size) { if (hub) renderHub(); return; }
    closeHub(); closePopup(); removeDom(hubButtonPass); document.removeEventListener('keydown', hubKey, true);
    document.querySelectorAll('.zero-hubbtn').forEach((e) => e.remove());
    if (!menuItems.size && !document.querySelector('.zero-splitbtn')) setCss('zeroHub', null);
  }
  const ensureUiCss = () => setCss('zeroHub', HUB_CSS);
  function messageCard(r: any, extra: Node[], actions: Node[]): HTMLElement {
    return el('div', { class: 'zero-card' },
      el('div', { class: 'zero-card-head' }, el('b', { text: r.author }), el('span', { text: placeName(r) }), el('span', { class: 'zero-sp', text: r.at ? when(r.at) : '' })),
      r.content ? el('div', { class: 'zero-text', text: r.content }) : null,
      ...extra,
      el('div', { class: 'zero-actions' }, ...actions));
  }

  // ================================================================== MessageReminder
  {
    let timer = 0;
    const D = () => (pdata.messageReminder ??= { reminders: [] }) as { reminders: any[] };
    const at9 = (d: Date) => { d.setHours(9, 0, 0, 0); return d.getTime(); };
    // same presets as shared/pluginData.ts reminderDue (this function cannot import it)
    const due = (p: string): number | null => {
      const m = /^(\d{1,4})(m|h|d)$/.exec(p); const now = new Date();
      if (m) return now.getTime() + Number(m[1]) * (m[2] === 'm' ? 60_000 : m[2] === 'h' ? 3_600_000 : 86_400_000);
      if (p === 'tomorrow') { const d = new Date(now); d.setDate(d.getDate() + 1); return at9(d); }
      if (p === 'monday') { const d = new Date(now); d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7)); return at9(d); }
      return null;
    };
    const PRESETS: [string, string][] = [['10m', 'In 10 minutes'], ['1h', 'In 1 hour'], ['3h', 'In 3 hours'], ['tomorrow', 'Tomorrow 9:00'], ['monday', 'Monday 9:00'], ['7d', 'In a week']];
    function add(ref: any, at: number, note: string): void {
      D().reminders.push({ ...ref, id: newId(), due: at, note: note.slice(0, 300), created: Date.now(), done: false });
      saveData('messageReminder'); refreshHub('messageReminder');
      toast('Reminder set for ' + when(at) + '.');
    }
    function ask(ref: { channelId: string; messageId: string }, x: number, y: number): void {
      const msg = readMessage(ref.channelId, ref.messageId);
      if (!msg) { toast('This message is not loaded any more.'); return; }
      const note = el('input', { type: 'text', placeholder: 'Note (optional)', maxLength: 300 });
      const custom = el('input', { type: 'datetime-local' });
      const d = new Date(Date.now() + 3_600_000); d.setSeconds(0, 0);
      custom.value = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      const body = el('div', { class: 'zero-ui', style: 'display:flex;flex-direction:column;gap:8px' },
        el('div', { class: 'zero-chips' }, ...PRESETS.map(([p, label]) => el('button', { type: 'button', class: 'zero-btn small', text: label, onclick: () => { closePopup(); add(msg, due(p)!, note.value.trim()); } }))),
        el('div', { class: 'zero-row' }, custom, el('button', { type: 'button', class: 'zero-btn small primary', text: 'Set', onclick: () => {
          const t = new Date(custom.value).getTime();
          if (!Number.isFinite(t) || t < Date.now() + 30_000) { toast('Pick a time in the future.'); return; }
          closePopup(); add(msg, t, note.value.trim());
        } })),
        note);
      popup(x, y, 'Remind me', body);
      note.focus();
    }
    function fire(r: any, late: boolean): void {
      r.done = true; saveData('messageReminder'); refreshHub('messageReminder');
      const text = (r.note ? r.note + ' · ' : '') + r.author + ': ' + (r.content || '(attachment)').slice(0, 140);
      const go = () => { document.dispatchEvent(new CustomEvent('zero:focus')); jump(r); };
      try {
        if ((window as any).Notification?.permission === 'granted') {
          const n = new Notification(late ? 'Reminder (while ZERO was closed)' : 'Reminder', { body: text, tag: 'zero-rem-' + r.id, silent: false });
          n.onclick = () => { go(); n.close(); };
        }
      } catch { /* the in-app toast below is enough */ }
      toast('⏰ ' + text, [
        { label: 'Go to message', run: go },
        { label: 'Snooze 10 min', run: () => { r.done = false; r.due = Date.now() + 600_000; saveData('messageReminder'); refreshHub('messageReminder'); } },
      ], 0);
    }
    let started = 0;
    const check = () => {
      const now = Date.now();
      for (const r of D().reminders) if (!r.done && r.due <= now) fire(r, r.due < started - 60_000);
    };
    const render = (host: HTMLElement) => {
      const list = D().reminders;
      const pending = list.filter((r) => !r.done).sort((a, b) => a.due - b.due);
      const done = list.filter((r) => r.done).sort((a, b) => b.due - a.due).slice(0, 20);
      host.append(el('div', { class: 'zero-muted', text: 'Right-click a message › Remind me. Reminders ring while ZERO is running; one that was due while ZERO was closed rings at the next start.' }));
      if (!pending.length) host.append(el('div', { class: 'zero-empty', text: 'No upcoming reminders.' }));
      for (const r of pending) host.append(messageCard(r, [el('div', {}, el('span', { class: 'zero-tag', text: '⏰ ' + when(r.due) }), r.note ? el('span', { text: '  ' + r.note }) : null)], [
        el('button', { type: 'button', class: 'zero-btn small', text: 'Go to message', onclick: () => jump(r) }),
        el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Delete', onclick: () => { D().reminders = D().reminders.filter((x) => x.id !== r.id); saveData('messageReminder'); renderHub(); } }),
      ]));
      if (done.length) {
        host.append(el('div', { class: 'zero-row' }, el('span', { class: 'zero-muted', style: 'flex:1', text: 'Done' }),
          el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Clear', onclick: () => { D().reminders = D().reminders.filter((x) => !x.done); saveData('messageReminder'); renderHub(); } })));
        for (const r of done) host.append(messageCard(r, [el('span', { class: 'zero-muted', text: 'Rang ' + when(r.due) + (r.note ? ' · ' + r.note : '') })], [el('button', { type: 'button', class: 'zero-btn small', text: 'Go to message', onclick: () => jump(r) })]));
      }
    };
    plugins.messageReminder = {
      start() {
        started = Date.now();
        ensureUiCss();
        addMenu('messageReminder', [{ label: 'Remind me…', run: ask }]);
        addTab('messageReminder', { label: 'Reminders', render });
        window.setTimeout(check, 4000);
        timer = window.setInterval(check, 15_000);
      },
      stop() { clearInterval(timer); removeMenu('messageReminder'); removeTab('messageReminder'); },
    };
  }

  // ================================================================== SmartBookmarks
  {
    const D = () => (pdata.smartBookmarks ??= { collections: ['Saved'], items: [] }) as { collections: string[]; items: any[] };
    let last = 'Saved'; let filter = ''; let query = '';
    function save(ref: { channelId: string; messageId: string }, collection: string): void {
      const msg = readMessage(ref.channelId, ref.messageId);
      if (!msg) { toast('This message is not loaded any more.'); return; }
      const d = D();
      if (!d.collections.includes(collection)) d.collections.push(collection);
      const existing = d.items.find((b) => b.messageId === msg.messageId);
      if (existing) Object.assign(existing, msg, { id: existing.id, saved: existing.saved, collection });
      else d.items.unshift({ ...msg, id: newId(), collection, saved: Date.now() });
      last = collection;
      saveData('smartBookmarks'); refreshHub('smartBookmarks');
      toast(collection === 'Saved' && !existing ? 'Message saved.' : (existing ? 'Moved to ' : 'Saved to ') + collection + '.', [{ label: 'Open', run: () => openHub('smartBookmarks') }]);
    }
    function ask(ref: { channelId: string; messageId: string }, x: number, y: number): void {
      const d = D();
      const name = el('input', { type: 'text', placeholder: 'New collection', maxLength: 40 });
      const create = () => { const n = name.value.trim().replace(/\s+/g, ' ').slice(0, 40); if (!n) return; closePopup(); save(ref, n); };
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); create(); } });
      const body = el('div', { class: 'zero-ui', style: 'display:flex;flex-direction:column;gap:8px' },
        el('div', { class: 'zero-chips' }, ...d.collections.map((c) => el('button', { type: 'button', class: 'zero-btn small' + (c === last ? ' primary' : ''), text: c, onclick: () => { closePopup(); save(ref, c); } }))),
        el('div', { class: 'zero-row' }, name, el('button', { type: 'button', class: 'zero-btn small', text: 'Create', onclick: create })));
      popup(x, y, 'Save message to', body);
      (body.querySelector('.primary') as HTMLElement | null)?.focus();
    }
    const matches = (b: any, q: string) => !q || [b.content, b.author, b.collection, placeName(b), ...b.links, ...b.attachments.map((a: any) => a.name)].some((s) => String(s).toLowerCase().includes(q));
    const render = (host: HTMLElement) => {
      const d = D();
      if (filter && !d.collections.includes(filter)) filter = '';
      const search = el('input', { type: 'search', placeholder: 'Search saved messages', value: query });
      const list = el('div', { style: 'display:flex;flex-direction:column;gap:10px' });
      const draw = () => {
        const q = query.toLowerCase();
        const items = d.items.filter((b) => (!filter || b.collection === filter) && matches(b, q));
        list.replaceChildren();
        if (!items.length) list.append(el('div', { class: 'zero-empty', text: d.items.length ? 'Nothing matches.' : 'Nothing saved yet. Right-click a message › Save message.' }));
        for (const b of items.slice(0, 200)) {
          const move = el('select', { 'aria-label': 'Collection' }, ...d.collections.map((c) => el('option', { value: c, text: c, selected: c === b.collection })));
          move.addEventListener('change', () => { b.collection = move.value; saveData('smartBookmarks'); draw(); });
          const thumbs = b.attachments.filter((a: any) => a.kind === 'image').slice(0, 4).map((a: any) => { const i = el('img', { src: a.url, alt: a.name, loading: 'lazy', referrerPolicy: 'no-referrer' }); i.addEventListener('error', () => i.remove()); return i; });
          const files = b.attachments.filter((a: any) => a.kind !== 'image').map((a: any) => el('span', { class: 'zero-tag', text: (a.kind === 'video' ? '🎞 ' : '📎 ') + a.name }));
          const links = b.links.map((l: string) => el('span', { class: 'zero-tag', title: l, text: '🔗 ' + l.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40) }));
          list.append(messageCard(b, [
            thumbs.length ? el('div', { class: 'zero-thumbs' }, ...thumbs) : null,
            files.length || links.length ? el('div', { class: 'zero-chips' }, ...files, ...links) : null,
          ].filter(Boolean) as Node[], [
            el('button', { type: 'button', class: 'zero-btn small', text: 'Go to message', onclick: () => jump(b) }),
            b.content ? el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Copy text', onclick: () => { void navigator.clipboard.writeText(b.content).then(() => toast('Copied.'), () => toast('Could not copy.')); } }) : null,
            move,
            el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Remove', onclick: () => { d.items = d.items.filter((x) => x.id !== b.id); saveData('smartBookmarks'); draw(); } }),
          ].filter(Boolean) as Node[]));
        }
      };
      search.addEventListener('input', () => { query = search.value; draw(); });
      const chips = el('div', { class: 'zero-chips' },
        el('button', { type: 'button', class: 'zero-btn small', 'aria-pressed': String(!filter), text: `All (${d.items.length})`, onclick: () => { filter = ''; renderHub(); } }),
        ...d.collections.map((c) => el('button', { type: 'button', class: 'zero-btn small', 'aria-pressed': String(filter === c), text: `${c} (${d.items.filter((b) => b.collection === c).length})`, onclick: () => { filter = c; renderHub(); } })));
      host.append(search, chips);
      if (filter && filter !== 'Saved') {
        host.append(el('div', { class: 'zero-row' },
          el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Rename collection', onclick: () => {
            const n = (prompt('New name for ' + filter, filter) ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
            if (!n || n === filter || d.collections.includes(n)) return;
            d.collections = d.collections.map((c) => (c === filter ? n : c));
            for (const b of d.items) if (b.collection === filter) b.collection = n;
            filter = n; saveData('smartBookmarks'); renderHub();
          } }),
          el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Delete collection', onclick: () => {
            for (const b of d.items) if (b.collection === filter) b.collection = 'Saved';
            d.collections = d.collections.filter((c) => c !== filter); filter = ''; saveData('smartBookmarks'); renderHub();
            toast('Collection deleted. Its messages moved to Saved.');
          } })));
      }
      host.append(list);
      draw();
      if (query) search.focus();
    };
    plugins.smartBookmarks = {
      start() {
        ensureUiCss();
        addMenu('smartBookmarks', [{ label: 'Save message…', run: ask }]);
        addTab('smartBookmarks', { label: 'Saved', render });
      },
      stop() { removeMenu('smartBookmarks'); removeTab('smartBookmarks'); },
    };
  }

  // ================================================================== QuickNotes
  {
    const D = () => (pdata.quickNotes ??= { notes: [] }) as { notes: any[] };
    let editing: string | null = null; let query = '';
    const title = (n: any) => (String(n.text).split('\n').find((l: string) => l.trim()) ?? '').trim().slice(0, 80) || 'Empty note';
    const render = (host: HTMLElement) => {
      const d = D();
      const cur = editing ? d.notes.find((n) => n.id === editing) : null;
      if (cur) {
        const ta = el('textarea', { value: cur.text, placeholder: 'Write anything: a list, a link, a snippet…', maxLength: 20000, style: 'flex:1;min-height:260px;resize:none' });
        const status = el('span', { class: 'zero-muted', text: 'Saved automatically' });
        ta.addEventListener('input', () => { cur.text = ta.value; cur.updated = Date.now(); saveData('quickNotes'); });
        host.append(
          el('div', { class: 'zero-row' },
            el('button', { type: 'button', class: 'zero-btn small ghost', text: '‹ All notes', onclick: () => { editing = null; if (!cur.text.trim()) d.notes = d.notes.filter((n) => n.id !== cur.id); saveData('quickNotes'); renderHub(); } }),
            el('span', { style: 'flex:1' }),
            el('button', { type: 'button', class: 'zero-btn small', 'aria-pressed': String(cur.pinned), text: cur.pinned ? 'Pinned' : 'Pin', onclick: () => { cur.pinned = !cur.pinned; saveData('quickNotes'); renderHub(); } }),
            el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Copy', onclick: () => { void navigator.clipboard.writeText(cur.text).then(() => toast('Copied.'), () => toast('Could not copy.')); } }),
            el('button', { type: 'button', class: 'zero-btn small danger', text: 'Delete', onclick: () => { d.notes = d.notes.filter((n) => n.id !== cur.id); editing = null; saveData('quickNotes'); renderHub(); } })),
          ta, status);
        ta.focus();
        return;
      }
      editing = null;
      const search = el('input', { type: 'search', placeholder: 'Search notes', value: query });
      const list = el('div', { style: 'display:flex;flex-direction:column;gap:8px' });
      const draw = () => {
        const q = query.toLowerCase();
        const notes = d.notes.filter((n) => !q || n.text.toLowerCase().includes(q)).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
        list.replaceChildren();
        if (!notes.length) list.append(el('div', { class: 'zero-empty', text: d.notes.length ? 'Nothing matches.' : 'No notes yet.' }));
        for (const n of notes) {
          const body = String(n.text).split('\n').filter((l: string) => l.trim()).slice(1).join('\n');
          const card = el('div', { class: 'zero-card', role: 'button', tabindex: '0', style: 'cursor:pointer' },
            el('div', { class: 'zero-card-head' }, el('b', { text: (n.pinned ? '📌 ' : '') + title(n) }), el('span', { class: 'zero-sp', text: when(n.updated) })),
            body ? el('div', { class: 'zero-text', style: '-webkit-line-clamp:3', text: body }) : null);
          const open = () => { editing = n.id; renderHub(); };
          card.addEventListener('click', open);
          card.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
          list.append(card);
        }
      };
      search.addEventListener('input', () => { query = search.value; draw(); });
      host.append(el('div', { class: 'zero-row' }, search, el('button', { type: 'button', class: 'zero-btn small primary', text: 'New note', onclick: () => {
        if (d.notes.length >= 200) { toast('200 notes is the limit. Delete a few first.'); return; }
        const n = { id: newId(), text: '', pinned: false, updated: Date.now() }; d.notes.unshift(n); editing = n.id; renderHub();
      } })), list);
      draw();
      if (query) search.focus();
    };
    plugins.quickNotes = {
      start() { ensureUiCss(); addTab('quickNotes', { label: 'Notes', render }); },
      stop() { editing = null; removeTab('quickNotes'); },
    };
  }

  // ================================================================== SmartText
  {
    const D = () => (pdata.smartText ??= { snippets: [] }) as { snippets: any[] };
    let editing: string | null = null; let picker: HTMLElement | null = null;
    const composer = (): HTMLElement | null => {
      const a = document.activeElement as HTMLElement | null;
      if (a?.matches?.('[role="textbox"][contenteditable="true"]')) return a;
      return document.querySelector<HTMLElement>('main [role="textbox"][contenteditable="true"], [class*="channelTextArea_"] [role="textbox"][contenteditable="true"]');
    };
    function vars(): Record<string, string> {
      const U = store('UserStore'); const meU = U?.getCurrentUser?.();
      const chId = store('SelectedChannelStore')?.getChannelId?.();
      const ch = chId ? store('ChannelStore')?.getChannel?.(chId) : null;
      const g = ch?.guild_id ? store('GuildStore')?.getGuild?.(ch.guild_id) : null;
      // {user}: the other person in a DM, otherwise the author of the message you are replying to
      const reply = chId ? store('PendingReplyStore')?.getPendingReply?.(chId)?.message?.author : null;
      const other = ch?.type === 1 ? U?.getUser?.(ch.recipients?.[0] ?? ch.getRecipientId?.()) : reply ?? null;
      const now = new Date();
      return {
        me: meU?.globalName ?? meU?.username ?? '',
        user: other ? other.globalName ?? other.username ?? '' : '',
        channel: ch?.name ?? '', server: g?.name ?? '',
        date: now.toLocaleDateString(), time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
    }
    // same rule as shared/pluginData.ts expandSnippet (this function cannot import it)
    const expand = (text: string, v: Record<string, string>) => text.replace(/\{(\w{1,20})\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(v, k.toLowerCase()) ? v[k.toLowerCase()]! : m));
    function insert(s: any, box: HTMLElement | null): void {
      const target = box ?? composer();
      if (!target) { toast('Click in a message box first.'); return; }
      target.focus();
      const text = expand(s.text, vars());
      // Discord's editor takes pasted text (newlines included) like typed text. Nothing is sent: you press Enter.
      const dt = new DataTransfer(); dt.setData('text/plain', text);
      const ok = target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      if (ok) document.execCommand('insertText', false, text); // the editor did not take the paste event
      s.uses = (s.uses ?? 0) + 1; saveData('smartText');
    }
    const sorted = () => [...D().snippets].sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.uses - a.uses || a.name.localeCompare(b.name));
    function closePicker(): void { picker?.remove(); picker = null; }
    function openPicker(box: HTMLElement | null): void {
      closePicker();
      const all = sorted();
      if (!all.length) { toast('No snippets yet.', [{ label: 'Create one', run: () => openHub('smartText') }]); return; }
      const r = (box ?? document.body).getBoundingClientRect();
      const q = el('input', { type: 'text', placeholder: 'Type to filter, Enter to insert', 'aria-label': 'Filter snippets' });
      const list = el('div', { role: 'listbox', style: 'display:flex;flex-direction:column;gap:2px;max-height:260px;overflow:auto' });
      let sel = 0; let shown: any[] = [];
      const draw = () => {
        const f = q.value.trim().toLowerCase();
        shown = all.filter((s) => !f || s.name.includes(f) || s.category.toLowerCase().includes(f) || s.text.toLowerCase().includes(f));
        sel = Math.min(sel, Math.max(0, shown.length - 1));
        list.replaceChildren(...shown.map((s, i) => {
          const row = el('div', { role: 'option', 'aria-selected': String(i === sel), class: 'zero-card', style: 'padding:6px 8px;cursor:pointer;gap:2px' + (i === sel ? ';outline:2px solid var(--brand-500,#5865f2)' : '') },
            el('div', { class: 'zero-card-head' }, el('b', { text: (s.favorite ? '★ ' : '') + ';' + s.name }), s.category ? el('span', { class: 'zero-tag', text: s.category }) : null),
            el('div', { class: 'zero-text', style: '-webkit-line-clamp:2;font-size:13px', text: s.text }));
          row.addEventListener('mousedown', (e) => { e.preventDefault(); closePicker(); insert(s, box); });
          return row;
        }));
        if (!shown.length) list.append(el('div', { class: 'zero-muted', text: 'No snippet matches.' }));
      };
      q.addEventListener('input', () => { sel = 0; draw(); });
      q.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); draw(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); draw(); }
        else if (e.key === 'Enter') { e.preventDefault(); const s = shown[sel]; closePicker(); if (s) insert(s, box); else box?.focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); closePicker(); box?.focus(); }
      });
      q.addEventListener('blur', () => window.setTimeout(() => { if (picker && !picker.contains(document.activeElement)) closePicker(); }, 100));
      picker = el('div', { class: 'zero-ui zero-pop', role: 'dialog', 'aria-label': 'Snippets', style: 'width:360px' }, el('div', { class: 'zero-pop-head', text: 'SmartText' }), q, list);
      document.body.append(picker);
      const ph = picker.getBoundingClientRect().height;
      picker.style.left = Math.max(8, Math.min(r.left, innerWidth - 368)) + 'px';
      picker.style.top = Math.max(8, r.top - ph - 8) + 'px';
      draw(); q.focus();
    }
    /** Discord's editor object for a message box (found on the React component that renders it). */
    function editorOf(box: Element): any {
      const k = Object.keys(box).find((x) => x.startsWith('__reactFiber$'));
      let f = k ? (box as any)[k] : null;
      for (let i = 0; i < 20 && f; i++, f = f.return) { const e = f.memoizedProps?.editor; if (e && typeof e.deleteBackward === 'function') return e; }
      return null;
    }
    // ";;" in a message box opens the picker; Ctrl+Shift+Space too.
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.matches?.('[role="textbox"][contenteditable="true"]')) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'Space') { e.preventDefault(); e.stopPropagation(); openPicker(t); return; }
      if (e.key !== ';' || e.ctrlKey || e.altKey || e.metaKey) return;
      const s = getSelection();
      if (!s || !s.isCollapsed || !s.anchorNode) return;
      const before = s.anchorNode.nodeType === 3 ? String(s.anchorNode.textContent).slice(0, s.anchorOffset) : '';
      if (!before.endsWith(';')) return;
      e.preventDefault(); e.stopPropagation();
      // Remove the first ";" through Discord's editor itself (a plain DOM edit would be undone by it).
      const ed = editorOf(t);
      if (ed) { try { ed.deleteBackward('character'); } catch { document.execCommand('delete'); } } else document.execCommand('delete');
      openPicker(t);
    };
    const render = (host: HTMLElement) => {
      const d = D();
      const cur = editing === 'new' ? { id: newId(), name: '', category: '', text: '', favorite: false, uses: 0, fresh: true } : d.snippets.find((s) => s.id === editing);
      if (cur) {
        const name = el('input', { type: 'text', value: cur.name, placeholder: 'name (letters, digits, - and _)', maxLength: 32 });
        const cat = el('input', { type: 'text', value: cur.category, placeholder: 'Category (optional)', maxLength: 40, list: 'zero-st-cats' } as any);
        const cats = el('datalist', { id: 'zero-st-cats' }, ...[...new Set(d.snippets.map((s) => s.category).filter(Boolean))].map((c) => el('option', { value: c })));
        const text = el('textarea', { value: cur.text, maxLength: 4000, placeholder: 'Text to insert. Variables: {me} {user} {channel} {server} {date} {time}', style: 'min-height:160px;resize:vertical' });
        const fav = el('input', { type: 'checkbox', checked: cur.favorite, id: 'zero-st-fav' });
        const saveIt = () => {
          const n = name.value.trim().toLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 32);
          if (!n) { toast('Give the snippet a name.'); name.focus(); return; }
          if (d.snippets.some((s) => s.name === n && s.id !== cur.id)) { toast('Another snippet already uses ;' + n + '.'); return; }
          if (!text.value.trim()) { toast('The snippet is empty.'); text.focus(); return; }
          const next = { id: cur.id, name: n, category: cat.value.trim().slice(0, 40), text: text.value.slice(0, 4000), favorite: fav.checked, uses: cur.uses ?? 0 };
          if ((cur as any).fresh) { if (d.snippets.length >= 300) { toast('300 snippets is the limit.'); return; } d.snippets.push(next); }
          else Object.assign(cur, next);
          editing = null; saveData('smartText'); renderHub();
        };
        host.append(
          el('div', { class: 'zero-row' }, el('button', { type: 'button', class: 'zero-btn small ghost', text: '‹ All snippets', onclick: () => { editing = null; renderHub(); } })),
          name, cat, cats, text,
          el('label', { class: 'zero-row', style: 'gap:8px' }, fav, el('span', { text: 'Favorite (shown first)' })),
          el('div', { class: 'zero-actions' },
            el('button', { type: 'button', class: 'zero-btn primary', text: 'Save', onclick: saveIt }),
            (cur as any).fresh ? null : el('button', { type: 'button', class: 'zero-btn danger', text: 'Delete', onclick: () => { d.snippets = d.snippets.filter((s) => s.id !== cur.id); editing = null; saveData('smartText'); renderHub(); } })));
        name.focus();
        return;
      }
      editing = null;
      host.append(
        el('div', { class: 'zero-muted', text: 'In a message box, type ;; (or Ctrl+Shift+Space) to pick a snippet. It is inserted, never sent: you still press Enter.' }),
        el('div', { class: 'zero-row' }, el('span', { style: 'flex:1' }), el('button', { type: 'button', class: 'zero-btn small primary', text: 'New snippet', onclick: () => { editing = 'new'; renderHub(); } })));
      const all = sorted();
      if (!all.length) host.append(el('div', { class: 'zero-empty', text: 'No snippets yet.' }));
      const groups = new Map<string, any[]>();
      for (const s of all) { const k = s.favorite ? '★ Favorites' : s.category || 'Other'; groups.set(k, [...(groups.get(k) ?? []), s]); }
      for (const [g, items] of groups) {
        host.append(el('div', { class: 'zero-muted', style: 'font-weight:700;text-transform:uppercase', text: g }));
        for (const s of items) {
          const card = el('div', { class: 'zero-card' },
            el('div', { class: 'zero-card-head' }, el('b', { text: ';' + s.name }), s.category && s.favorite ? el('span', { class: 'zero-tag', text: s.category }) : null, el('span', { class: 'zero-sp', text: s.uses ? s.uses + ' uses' : '' })),
            el('div', { class: 'zero-text', style: '-webkit-line-clamp:3', text: s.text }),
            el('div', { class: 'zero-actions' },
              el('button', { type: 'button', class: 'zero-btn small', text: 'Insert', onclick: () => { closeHub(); insert(s, null); } }),
              el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Edit', onclick: () => { editing = s.id; renderHub(); } }),
              el('button', { type: 'button', class: 'zero-btn small ghost', text: s.favorite ? '★ Unfavorite' : '☆ Favorite', onclick: () => { s.favorite = !s.favorite; saveData('smartText'); renderHub(); } })));
          host.append(card);
        }
      }
    };
    plugins.smartText = {
      start() { ensureUiCss(); addTab('smartText', { label: 'Snippets', render }); document.addEventListener('keydown', onKey, true); },
      stop() { editing = null; closePicker(); document.removeEventListener('keydown', onKey, true); removeTab('smartText'); },
    };
  }

  // ================================================================== PrivacyMode
  {
    let s: Settings = {}; let on = false; let badge: HTMLElement | null = null; let watch = 0; let auto = false;
    function css(): string {
      const blur = 'filter:blur(7px)!important;';
      const sel: string[] = [];
      if (s.names) sel.push('[class*="username_"]', '[class*="nameAndDecorators_"]', '[class*="nameTag_"]', '[class*="repliedMessage_"] [class*="username_"]', '[class*="typing_"]', '[class*="userTag_"]', '[class*="headerText_"] [class*="userTagUsername_"]', '[class*="mention"]', 'a[href^="/channels/@me/"] [class*="name_"]', '[class*="voiceUser_"] [class*="username_"]');
      if (s.avatars) sel.push('img[src*="/avatars/"]', 'img[src*="/guild-avatars/"]', 'img[src*="/embed/avatars/"]', '[class*="avatar_"] img', '[class*="avatarDecoration_"]');
      if (s.messages) sel.push('[id^="message-content-"]', '[class*="repliedTextPreview_"]', '[class*="embedWrapper_"]', '[class*="messageAttachment_"]', '[class*="imageWrapper_"]', '[class*="visualMediaItemContainer_"]', '[class*="threadMessageAccessory_"]');
      if (s.previews) sel.push('[class*="subText_"]', '[class*="activity_"]', '[class*="interactiveSelected_"] [class*="subtext_"]', '[class*="notice_"]');
      const root = 'html[data-zero-privacy] ';
      const reveal = s.hover ? sel.map((x) => root + x + ':hover').join(',') + '{filter:none!important}' : '';
      return (sel.length ? sel.map((x) => root + x).join(',') + '{' + blur + 'transition:filter .1s}' : '') + reveal
        + '.zero-privacy{position:fixed;z-index:100003;top:4px;left:50%;transform:translateX(-50%);padding:3px 10px;border-radius:12px;background:#da373c;color:#fff;font:600 12px var(--font-primary,"gg sans","Segoe UI",sans-serif);cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.4)}';
    }
    function set(next: boolean, why: 'key' | 'stream'): void {
      if (next === on) return;
      on = next; auto = next && why === 'stream';
      document.documentElement.toggleAttribute('data-zero-privacy', on);
      badge?.remove(); badge = null;
      if (on) {
        badge = el('div', { class: 'zero-ui zero-privacy', role: 'status', title: 'Click or press Ctrl+Shift+H to turn off', text: '● Privacy mode' + (auto ? ' (sharing your screen)' : '') + ' · Ctrl+Shift+H' });
        badge.addEventListener('click', () => set(false, 'key'));
        document.body.append(badge);
      }
    }
    // While privacy mode is on, desktop notifications show no name and no text.
    const anonymize = (n: { title: string; opts: any }): boolean => {
      if (on && s.notifications) { n.title = 'Discord'; n.opts = { ...n.opts, body: 'New notification', icon: undefined, image: undefined }; }
      return true;
    };
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyH') { e.preventDefault(); e.stopPropagation(); set(!on, 'key'); }
    };
    const streamCheck = () => {
      const streaming = !!store('ApplicationStreamingStore')?.getCurrentUserActiveStream?.();
      if (streaming && !on) set(true, 'stream');
      else if (!streaming && on && auto) set(false, 'stream');
    };
    plugins.privacyMode = {
      start(next) {
        s = next;
        setCss('privacyMode', css());
        document.addEventListener('keydown', key, true);
        if (s.notifications) notifyHook('privacyMode', anonymize);
        if (s.autoStream) { streamCheck(); watch = window.setInterval(streamCheck, 2000); }
      },
      stop() {
        clearInterval(watch);
        document.removeEventListener('keydown', key, true);
        notifyHook('privacyMode', null);
        set(false, 'key'); setCss('privacyMode', null);
      },
    };
  }

  // ================================================================== voice & stream plugins
  // (ConnectionDoctor, VoiceAnalytics, MicStudio, SmartAudioFocus). They read Discord's own call stores; nothing
  // is recorded except numbers (VoiceAnalytics' call summaries, MicStudio's saved settings).

  const RTC = () => store('RTCConnectionStore');
  /** "rotterdam1234.discord.media" → "rotterdam". A Discord server region, never anyone's address. */
  const region = (host: unknown): string | null => {
    const m = /^([a-z]+(?:-[a-z]+)*)\d*\./i.exec(String(host ?? ''));
    return m ? m[1]!.toLowerCase().slice(0, 40) : null;
  };
  const voiceChannel = (): string | null => store('SelectedChannelStore')?.getVoiceChannelId?.() ?? null;
  /** Page-world media statistics (see mediastats.ts): jitter and concealment of received voice. */
  function mediaStats(): Promise<any[]> {
    return new Promise((resolve) => {
      let done = false;
      const fin = (v: any[]) => { if (done) return; done = true; document.removeEventListener('zero:rtc', on); resolve(v); };
      const on = (e: Event) => { try { fin(JSON.parse(String((e as CustomEvent).detail)).streams ?? []); } catch { fin([]); } };
      document.addEventListener('zero:rtc', on);
      window.setTimeout(() => fin([]), 1500);
      document.dispatchEvent(new CustomEvent('zero:rtc-req'));
    });
  }
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const fmtDur = (ms: number) => { const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`; };
  const STATE_NAMES: Record<string, string> = {
    RTC_CONNECTED: 'Connected', RTC_CONNECTING: 'Connecting', RTC_DISCONNECTED: 'Connection lost', DISCONNECTED: 'Not connected',
    AWAITING_ENDPOINT: 'Waiting for a voice server', AUTHENTICATING: 'Signing in to the voice server', ICE_CHECKING: 'Finding a network route',
    DTLS_CONNECTING: 'Securing the connection', NO_ROUTE: 'No network route (firewall or VPN?)',
  };

  // ================================================================== ConnectionDoctor
  {
    const events: { at: number; text: string }[] = [];
    const log = (text: string) => { events.unshift({ at: Date.now(), text }); events.length = Math.min(events.length, 40); refreshHub('connectionDoctor'); };
    let offs: (() => void)[] = []; let live = 0; let lastHost = '';
    const onState = (a: any) => {
      if (a.streamKey || (a.context && a.context !== 'default')) return; // stream connections are not your voice
      const r = region(a.hostname);
      if (r && a.hostname !== lastHost && lastHost) log('Voice server changed to ' + r);
      if (a.hostname) lastHost = a.hostname;
      log((STATE_NAMES[a.state] ?? a.state) + (r && a.state === 'RTC_CONNECTED' ? ' (' + r + ')' : ''));
    };
    const onNet = () => log(navigator.onLine ? 'Network back online' : 'Network offline (Windows reports no connection)');
    function advice(ping: number | null, loss: number | null, jitter: number | null, conceal: number | null, state: string): string[] {
      const out: string[] = [];
      if (!navigator.onLine) out.push('Windows reports no network. Check the cable or Wi-Fi.');
      if (state === 'NO_ROUTE') out.push('No route to the voice server: a firewall, VPN or proxy is blocking UDP. Try without the VPN, or allow ZERO in the firewall.');
      if (ping !== null && ping > 250) out.push('Very high ping. If the voice server is far away, ask the server owner to set a closer region (channel settings › Region override).');
      else if (ping !== null && ping > 120) out.push('High ping. Wi-Fi, a VPN or downloads running at the same time are the usual causes.');
      if (loss !== null && loss > 3) out.push('Your voice is losing packets on the way out. Wi-Fi interference or a busy upload (stream, cloud backup) are the usual causes. A cable usually fixes it.');
      if (jitter !== null && jitter > 40) out.push('Unsteady connection (jitter). This sounds like robotic or choppy voice; Wi-Fi is the usual cause.');
      if (conceal !== null && conceal > 3) out.push('Part of the voice you receive had to be patched up. The problem is between you and the server, or on the speaker\'s side.');
      if (events.filter((e) => e.text === 'Connection lost' && Date.now() - e.at < 600_000).length >= 2) out.push('The call dropped several times in 10 minutes. Restarting the router, or trying a cable, usually helps.');
      return out;
    }
    const render = (host: HTMLElement) => {
      const body = el('div', { style: 'display:flex;flex-direction:column;gap:10px' });
      host.append(body);
      const draw = async () => {
        const R = RTC(); const inCall = !!voiceChannel();
        const state = String(R?.getState?.() ?? 'DISCONNECTED');
        const pings: number[] = (R?.getPings?.() ?? []).map((p: any) => Number(p?.value ?? p)).filter((n: number) => Number.isFinite(n)).slice(-30);
        const ping = inCall ? (R?.getLastPing?.() ?? null) : null;
        const avgPing = inCall ? (R?.getAveragePing?.() ?? null) : null;
        const lossRaw = inCall ? R?.getOutboundLossRate?.() : null;
        const loss = typeof lossRaw === 'number' && Number.isFinite(lossRaw) ? Math.round(lossRaw * 10) / 10 : null;
        const stats = inCall ? await mediaStats() : [];
        const rx = stats.filter((s) => s.kind === 'audio' && s.dir === 'recv');
        const jitter = rx.length ? Math.max(...rx.map((s) => s.jitterMs ?? 0)) : null;
        const conceal = rx.length ? Math.max(...rx.map((s) => s.concealedPct ?? 0)) : null;
        if (!body.isConnected) return;
        const row = (k: string, v: string, warn = false) => el('div', { class: 'zero-row', style: 'justify-content:space-between' }, el('span', { class: 'zero-muted', text: k }), el('b', { text: v, style: warn ? 'color:#f0b232' : '' }));
        const bars = el('div', { style: 'display:flex;align-items:flex-end;gap:2px;height:40px', 'aria-label': 'Recent pings' },
          ...pings.map((p) => el('div', { title: p + ' ms', style: `flex:1;min-width:3px;border-radius:2px;height:${Math.max(3, Math.min(40, p / 6))}px;background:${p > 250 ? '#f23f43' : p > 120 ? '#f0b232' : '#23a55a'}` })));
        const tips = advice(ping, loss, jitter, conceal, state);
        body.replaceChildren(
          el('div', { class: 'zero-card' },
            row('Network', navigator.onLine ? 'Online' : 'Offline', !navigator.onLine),
            row('Voice', inCall ? (STATE_NAMES[state] ?? state) : 'Not in a call', inCall && state !== 'RTC_CONNECTED'),
            inCall ? row('Voice server', region(R?.getHostname?.()) ?? '–') : null,
            inCall ? row('Ping', ping !== null ? `${ping} ms (average ${avgPing ?? '–'} ms)` : '–', (ping ?? 0) > 120) : null,
            inCall ? row('Outgoing packet loss', loss !== null ? loss + ' %' : '–', (loss ?? 0) > 3) : null,
            inCall && jitter !== null ? row('Jitter (received voice)', jitter + ' ms', jitter > 40) : null,
            inCall && conceal !== null ? row('Received voice patched up', conceal + ' %', conceal > 3) : null,
            inCall && R?.getQuality ? row('Discord\'s rating', String(R.getQuality())) : null,
            inCall && pings.length > 1 ? bars : null),
          inCall || tips.length ? el('div', { class: 'zero-card' }, el('b', { text: tips.length ? 'Advice' : 'Looks good' }), ...(tips.length ? tips.map((t) => el('div', { text: '• ' + t })) : [el('div', { class: 'zero-muted', text: 'Nothing unusual right now.' })])) : '',
          el('div', { class: 'zero-muted', text: 'This session' }),
          ...(events.length ? events.slice(0, 15).map((e) => el('div', { class: 'zero-row' }, el('span', { class: 'zero-muted', style: 'width:52px;flex:none', text: new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }), el('span', { text: e.text })))
            : [el('div', { class: 'zero-muted', text: 'No connection changes since ZERO started.' })]),
          el('div', { class: 'zero-actions' }, el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Copy report', onclick: () => {
            const lines = ['ZERO ConnectionDoctor ' + new Date().toISOString(), 'Network: ' + (navigator.onLine ? 'online' : 'offline'), 'Voice: ' + (inCall ? state : 'not in a call'),
              ...(inCall ? ['Server region: ' + (region(R?.getHostname?.()) ?? '-'), `Ping: ${ping ?? '-'} ms (avg ${avgPing ?? '-'})`, 'Outgoing loss: ' + (loss ?? '-') + ' %', 'Jitter: ' + (jitter ?? '-') + ' ms', 'Concealed: ' + (conceal ?? '-') + ' %'] : []),
              ...tips.map((t) => 'Advice: ' + t), ...events.slice(0, 15).map((e) => new Date(e.at).toLocaleTimeString() + ' ' + e.text)];
            void navigator.clipboard.writeText(lines.join('\n')).then(() => toast('Report copied (no addresses or names in it).'), () => toast('Could not copy.'));
          } })));
      };
      void draw();
      live = window.setInterval(() => { if (!document.hidden) void draw(); }, 2000);
    };
    plugins.connectionDoctor = {
      start() {
        ensureUiCss();
        offs = [on('RTC_CONNECTION_STATE', onState)];
        window.addEventListener('online', onNet); window.addEventListener('offline', onNet);
        addTab('connectionDoctor', { label: 'Connection', render, leave: () => { clearInterval(live); live = 0; } });
      },
      stop() { offs.forEach((f) => f()); offs = []; clearInterval(live); window.removeEventListener('online', onNet); window.removeEventListener('offline', onNet); removeTab('connectionDoctor'); },
    };
  }

  // ================================================================== VoiceAnalytics
  {
    const D = () => (pdata.voiceAnalytics ??= { calls: [] }) as { calls: any[] };
    let cur: { start: number; channelId: string; place: string; pings: number[]; losses: number[]; servers: string[]; disconnects: number; reconnects: number; wasLost: boolean } | null = null;
    let offs: (() => void)[] = []; let poll = 0;
    const placeOf = (channelId: string) => {
      const ch = store('ChannelStore')?.getChannel?.(channelId);
      if (!ch) return 'Call';
      if (ch.type === 1 || ch.type === 3) return 'Private call';
      const g = ch.guild_id ? store('GuildStore')?.getGuild?.(ch.guild_id) : null;
      return (g ? g.name + ' › ' : '') + (ch.name ?? 'Voice');
    };
    function begin(channelId: string): void {
      cur = { start: Date.now(), channelId, place: placeOf(channelId), pings: [], losses: [], servers: [], disconnects: 0, reconnects: 0, wasLost: false };
      clearInterval(poll); poll = window.setInterval(sample, 10_000);
    }
    function sample(): void {
      if (!cur) return;
      const R = RTC();
      const p = R?.getLastPing?.(); if (typeof p === 'number' && p > 0 && p < 100_000) cur.pings.push(p);
      const l = R?.getOutboundLossRate?.(); if (typeof l === 'number' && Number.isFinite(l)) cur.losses.push(l);
      const r = region(R?.getHostname?.()); if (r && cur.servers[cur.servers.length - 1] !== r) cur.servers.push(r);
      if (cur.pings.length > 720) { cur.pings = cur.pings.slice(-720); cur.losses = cur.losses.slice(-720); }
    }
    function end(): void {
      clearInterval(poll); poll = 0;
      sample();
      const c = cur; cur = null;
      if (!c || Date.now() - c.start < 15_000) return; // a misclick, not a call
      const pa = avg(c.pings), la = avg(c.losses);
      D().calls.unshift({
        id: newId(), start: c.start, end: Date.now(), place: c.place,
        pingAvg: pa === null ? null : Math.round(pa), pingMax: c.pings.length ? Math.max(...c.pings) : null,
        lossAvg: la === null ? null : Math.round(la * 100) / 100, lossMax: c.losses.length ? Math.round(Math.max(...c.losses) * 100) / 100 : null,
        servers: c.servers.slice(0, 10), disconnects: c.disconnects, reconnects: c.reconnects,
      });
      D().calls = D().calls.slice(0, 200);
      saveData('voiceAnalytics'); refreshHub('voiceAnalytics');
    }
    const onSelect = (a: any) => {
      const next = a.channelId ?? null;
      if (cur && cur.channelId !== next) end();
      if (next && !cur) begin(next);
    };
    const onState = (a: any) => {
      if (!cur || a.streamKey || (a.context && a.context !== 'default')) return;
      if (a.state === 'RTC_DISCONNECTED') { cur.disconnects++; cur.wasLost = true; }
      if (a.state === 'RTC_CONNECTED' && cur.wasLost) { cur.reconnects++; cur.wasLost = false; }
      if (a.state === 'RTC_CONNECTED') sample();
    };
    const render = (host: HTMLElement) => {
      const calls = D().calls;
      const week = calls.filter((c) => Date.now() - c.start < 7 * 86_400_000);
      const total = week.reduce((a, c) => a + (c.end - c.start), 0);
      host.append(
        el('div', { class: 'zero-muted', text: 'Numbers only, kept on this PC: duration, ping, packet loss, voice server, drops. Never audio, never who was there.' }),
        el('div', { class: 'zero-card' },
          el('div', { class: 'zero-row', style: 'justify-content:space-between' }, el('span', { class: 'zero-muted', text: 'Last 7 days' }), el('b', { text: `${week.length} call${week.length === 1 ? '' : 's'} · ${fmtDur(total)}` })),
          cur ? el('div', { class: 'zero-row', style: 'justify-content:space-between' }, el('span', { class: 'zero-muted', text: 'Now' }), el('b', { text: cur.place + ' · ' + fmtDur(Date.now() - cur.start) })) : null));
      if (!calls.length) host.append(el('div', { class: 'zero-empty', text: 'No finished calls yet. A call shows up here when you leave it.' }));
      for (const c of calls.slice(0, 50)) {
        const warn = (c.lossAvg ?? 0) > 3 || (c.pingAvg ?? 0) > 150 || c.disconnects > 0;
        host.append(el('div', { class: 'zero-card' },
          el('div', { class: 'zero-card-head' }, el('b', { text: c.place }), el('span', { class: 'zero-sp', text: when(c.start) })),
          el('div', { class: 'zero-chips' },
            el('span', { class: 'zero-tag', text: '⏱ ' + fmtDur(c.end - c.start) }),
            c.pingAvg !== null ? el('span', { class: 'zero-tag', text: `ping ${c.pingAvg} ms (max ${c.pingMax})` }) : null,
            c.lossAvg !== null ? el('span', { class: 'zero-tag', text: `loss ${c.lossAvg} %` }) : null,
            c.servers.length ? el('span', { class: 'zero-tag', text: (c.servers.length > 1 ? 'servers ' : 'server ') + c.servers.join(' → ') }) : null,
            c.disconnects ? el('span', { class: 'zero-tag', style: 'color:#f0b232', text: `${c.disconnects} drop${c.disconnects > 1 ? 's' : ''}, ${c.reconnects} reconnected` }) : null),
          warn ? el('div', { class: 'zero-muted', text: 'This call had connection trouble. The Connection tab explains the usual causes.' }) : null));
      }
      if (calls.length) host.append(el('div', { class: 'zero-actions' }, el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Clear history', onclick: () => { D().calls = []; saveData('voiceAnalytics'); renderHub(); } })));
    };
    plugins.voiceAnalytics = {
      start() {
        ensureUiCss();
        offs = [on('VOICE_CHANNEL_SELECT', onSelect), on('RTC_CONNECTION_STATE', onState)];
        const ch = voiceChannel(); if (ch) begin(ch);
        addTab('voiceAnalytics', { label: 'Calls', render });
      },
      stop() { end(); offs.forEach((f) => f()); offs = []; removeTab('voiceAnalytics'); },
    };
  }

  // ================================================================== MicStudio
  {
    const D = () => (pdata.micStudio ??= { profiles: [] }) as { profiles: any[] };
    let test: { stream: MediaStream; ctx: AudioContext; an: AnalyserNode; mon: GainNode; raf: number; rms: number[]; clips: number; samples: number; started: number } | null = null;
    let actions: any = undefined;
    const ME = () => store('MediaEngineStore');
    const audioActions = () => {
      // Several exports are proxies that answer any property name: check that the method really is Discord's.
      if (actions === undefined) { actions = null; eachExport((v) => { try { if (typeof v?.setNoiseSuppression === 'function' && String(v.setNoiseSuppression).includes('AUDIO_SET_NOISE_SUPPRESSION') && String(v.setInputVolume).includes('AUDIO_SET_INPUT_VOLUME')) { actions = v; return true; } } catch { /* not it */ } return false; }); }
      return actions;
    };
    const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -120);
    function stopTest(): void {
      if (!test) return;
      cancelAnimationFrame(test.raf);
      test.stream.getTracks().forEach((t) => t.stop()); // releases the microphone
      void test.ctx.close();
      test = null;
    }
    const current = () => {
      const M = ME(); const opts = M?.getModeOptions?.() ?? {};
      const devs = M?.getInputDevices?.() ?? {};
      const id = M?.getInputDeviceId?.() ?? 'default';
      return {
        inputDeviceId: id, inputDeviceName: devs[id]?.name ?? '', inputVolume: M?.getInputVolume?.() ?? 100,
        mode: M?.getMode?.() === 'PUSH_TO_TALK' ? 'PUSH_TO_TALK' : 'VOICE_ACTIVITY', threshold: opts.threshold ?? -60, autoThreshold: opts.autoThreshold !== false,
        echoCancellation: !!M?.getEchoCancellation?.(), noiseSuppression: !!M?.getNoiseSuppression?.(), automaticGainControl: !!M?.getAutomaticGainControl?.(), noiseCancellation: !!M?.getNoiseCancellation?.(),
      };
    };
    /** Applies a profile with Discord's own voice-setting actions, the ones its Voice & Video page calls. */
    function applyProfile(p: any): void {
      const A = audioActions(); const M = ME();
      if (!A || !M) { toast('Discord\'s voice settings are not available right now.'); return; }
      const devs = M.getInputDevices?.() ?? {};
      const missing = p.inputDeviceId !== 'default' && !devs[p.inputDeviceId];
      try {
        if (!missing && p.inputDeviceId !== M.getInputDeviceId()) A.setInputDevice(p.inputDeviceId);
        A.setInputVolume?.(p.inputVolume);
        A.setMode?.(p.mode, { threshold: p.threshold, autoThreshold: p.autoThreshold });
        if (M.getEchoCancellation() !== p.echoCancellation) A.setEchoCancellation?.(p.echoCancellation);
        if (M.getNoiseSuppression() !== p.noiseSuppression) A.setNoiseSuppression?.(p.noiseSuppression);
        if (M.getAutomaticGainControl() !== p.automaticGainControl) A.setAutomaticGainControl?.(p.automaticGainControl);
        if (M.getNoiseCancellation() !== p.noiseCancellation) A.setNoiseCancellation?.(p.noiseCancellation);
      } catch { toast('Some settings could not be applied.'); return; }
      toast('Profile "' + p.name + '" applied.' + (missing ? ' Its microphone (' + (p.inputDeviceName || 'saved device') + ') is not plugged in, so the device was left as it is.' : ''));
      refreshHub('micStudio');
    }
    function diagnose(t: NonNullable<typeof test>, cfg: ReturnType<typeof current>): string[] {
      const out: string[] = [];
      if (Date.now() - t.started < 4000) return ['Measuring… say a few words at your normal volume.'];
      const sorted = [...t.rms].sort((a, b) => a - b);
      const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? -120;
      const floor = q(0.1), speech = q(0.95);
      if (speech < -75) return ['No sound at all from this microphone. It may be muted in Windows (Sound settings › Input), used by another app in exclusive mode, or not the one you are talking into.'];
      if (t.samples && t.clips / t.samples > 0.002) out.push('Your voice is clipping (too loud, it will crackle). Lower the input volume or the microphone gain in Windows.');
      if (speech < -40) out.push('Your voice is quiet. Move closer to the microphone, or raise the input volume.');
      if (floor > -50) out.push('A lot of background noise (' + Math.round(floor) + ' dB). Noise suppression (Krisp) helps; a fan, PC case or open window are common sources.');
      if (cfg.mode === 'VOICE_ACTIVITY' && !cfg.autoThreshold) {
        if (cfg.threshold < floor + 3) out.push('Your voice-activity sensitivity (' + cfg.threshold + ' dB) is at or below the background noise: Discord will send noise. Raise it above ' + Math.round(floor + 6) + ' dB, or use automatic sensitivity.');
        else if (cfg.threshold > speech - 6) out.push('Your voice-activity sensitivity (' + cfg.threshold + ' dB) is close to your speaking level: words will get cut. Lower it below ' + Math.round(speech - 10) + ' dB.');
      }
      if (!out.length) out.push('Sounds good: background ' + Math.round(floor) + ' dB, voice ' + Math.round(speech) + ' dB, no clipping.');
      return out;
    }
    async function startTest(deviceId: string, proc: { ec: boolean; ns: boolean; agc: boolean }, monitor: boolean, onFrame: (level: number, peak: number) => void): Promise<string | null> {
      stopTest();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined, echoCancellation: proc.ec, noiseSuppression: proc.ns, autoGainControl: proc.agc } });
        const ctx = new AudioContext();
        const src = ctx.createMediaStreamSource(stream);
        const an = ctx.createAnalyser(); an.fftSize = 2048;
        const mon = ctx.createGain(); mon.gain.value = monitor ? 1 : 0;
        src.connect(an); src.connect(mon); mon.connect(ctx.destination);
        const buf = new Float32Array(an.fftSize);
        test = { stream, ctx, an, mon, raf: 0, rms: [], clips: 0, samples: 0, started: Date.now() };
        let last = 0;
        const frame = (now: number) => {
          if (!test) return;
          test.raf = requestAnimationFrame(frame);
          if (now - last < 50) return; last = now;
          an.getFloatTimeDomainData(buf);
          let sum = 0, peak = 0;
          for (const v of buf) { sum += v * v; const a = Math.abs(v); if (a > peak) peak = a; if (a >= 0.99) test.clips++; }
          test.samples += buf.length;
          const level = db(Math.sqrt(sum / buf.length));
          test.rms.push(level); if (test.rms.length > 200) test.rms.shift();
          onFrame(level, db(peak));
        };
        test.raf = requestAnimationFrame(frame);
        return null;
      } catch (e: any) {
        return e?.name === 'NotAllowedError' ? 'Microphone access was refused.' : e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError' ? 'This microphone is not available (unplugged?).' : 'Could not open the microphone.';
      }
    }
    const render = (host: HTMLElement) => {
      const cfg = current();
      const devs = Object.values(ME()?.getInputDevices?.() ?? {}) as any[];
      const dev = el('select', { 'aria-label': 'Microphone' }, ...(devs.length ? devs : [{ id: 'default', name: 'Default' }]).map((d) => el('option', { value: d.id, text: d.name, selected: d.id === cfg.inputDeviceId })));
      const box = (label: string, on: boolean) => { const i = el('input', { type: 'checkbox', checked: on }); return { i, l: el('label', { class: 'zero-row', style: 'gap:6px' }, i, el('span', { text: label })) }; };
      const ec = box('Echo cancellation', cfg.echoCancellation), ns = box('Noise suppression', cfg.noiseSuppression), agc = box('Auto gain', cfg.automaticGainControl), mon = box('Hear myself (use headphones)', false);
      const meter = el('div', { style: 'height:14px;border-radius:7px;background:var(--background-tertiary,#1e1f22);overflow:hidden;position:relative' });
      const fill = el('div', { style: 'height:100%;width:0;background:#23a55a;transition:width .05s linear' });
      const mark = cfg.mode === 'VOICE_ACTIVITY' && !cfg.autoThreshold ? el('div', { title: 'Your voice-activity sensitivity', style: `position:absolute;top:0;bottom:0;width:2px;background:#fff;left:${Math.max(0, Math.min(100, (cfg.threshold + 100)))}%` }) : null;
      meter.append(fill); if (mark) meter.append(mark);
      const readout = el('div', { class: 'zero-muted', text: 'Not testing.' });
      const tips = el('div', { style: 'display:flex;flex-direction:column;gap:4px' });
      const btn = el('button', { type: 'button', class: 'zero-btn primary', text: test ? 'Stop test' : 'Start test' });
      let tick = 0;
      btn.addEventListener('click', async () => {
        if (test) { stopTest(); clearInterval(tick); btn.textContent = 'Start test'; readout.textContent = 'Not testing.'; fill.style.width = '0'; return; }
        btn.textContent = 'Opening…';
        const err = await startTest(dev.value, { ec: ec.i.checked, ns: ns.i.checked, agc: agc.i.checked }, mon.i.checked, (level, peak) => {
          fill.style.width = Math.max(0, Math.min(100, level + 100)) + '%';
          fill.style.background = peak > -1 ? '#f23f43' : level > -20 ? '#f0b232' : '#23a55a';
          readout.textContent = `Level ${Math.round(level)} dB · peak ${Math.round(peak)} dB`;
        });
        if (err) { btn.textContent = 'Start test'; toast(err); return; }
        btn.textContent = 'Stop test';
        clearInterval(tick);
        tick = window.setInterval(() => { if (!test || !tips.isConnected) { clearInterval(tick); return; } tips.replaceChildren(...diagnose(test, current()).map((t) => el('div', { text: '• ' + t }))); }, 1000);
      });
      mon.i.addEventListener('change', () => { if (test) test.mon.gain.value = mon.i.checked ? 1 : 0; });
      const notice = ME()?.getNoInputDetectedNotice?.() ? el('div', { class: 'zero-card', style: 'color:#f0b232', text: 'Discord reports that it hears nothing from your microphone in calls.' }) : null;
      host.append(
        el('div', { class: 'zero-muted', text: 'A local test: the sound never leaves your PC and is not recorded. The checkboxes only change this test, not Discord.' }),
        notice ?? '',
        el('div', { class: 'zero-card' }, dev, el('div', { class: 'zero-chips' }, ec.l, ns.l, agc.l), mon.l, meter, readout, el('div', { class: 'zero-actions' }, btn), tips));
      // profiles of Discord's own voice settings
      const name = el('input', { type: 'text', placeholder: 'Profile name (e.g. Gaming, Late night)', maxLength: 40 });
      const save = () => {
        const n = name.value.trim().slice(0, 40); if (!n) { name.focus(); return; }
        const d = D(); if (d.profiles.length >= 20 && !d.profiles.some((p) => p.name === n)) { toast('20 profiles is the limit.'); return; }
        d.profiles = [...d.profiles.filter((p) => p.name !== n), { id: newId(), name: n, ...current() }];
        saveData('micStudio'); toast('Saved "' + n + '".'); renderHub();
      };
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
      const c = current();
      host.append(
        el('div', { class: 'zero-muted', style: 'font-weight:700;text-transform:uppercase', text: 'Voice profiles' }),
        el('div', { class: 'zero-muted', text: `Discord now: ${c.inputDeviceName || 'default mic'}, volume ${Math.round(c.inputVolume)}%, ${c.mode === 'PUSH_TO_TALK' ? 'push to talk' : c.autoThreshold ? 'voice activity (auto)' : 'voice activity ' + c.threshold + ' dB'}, echo ${c.echoCancellation ? 'on' : 'off'}, noise suppression ${c.noiseSuppression ? 'on' : 'off'}, Krisp ${c.noiseCancellation ? 'on' : 'off'}, auto gain ${c.automaticGainControl ? 'on' : 'off'}.` }),
        el('div', { class: 'zero-row' }, name, el('button', { type: 'button', class: 'zero-btn small', text: 'Save current', onclick: save })));
      for (const p of D().profiles) host.append(el('div', { class: 'zero-card' },
        el('div', { class: 'zero-card-head' }, el('b', { text: p.name }), el('span', { class: 'zero-sp', text: p.inputDeviceName || 'default mic' })),
        el('div', { class: 'zero-muted', text: `volume ${Math.round(p.inputVolume)}% · ${p.mode === 'PUSH_TO_TALK' ? 'push to talk' : p.autoThreshold ? 'voice activity (auto)' : 'voice activity ' + p.threshold + ' dB'} · Krisp ${p.noiseCancellation ? 'on' : 'off'}` }),
        el('div', { class: 'zero-actions' },
          el('button', { type: 'button', class: 'zero-btn small primary', text: 'Apply', onclick: () => applyProfile(p) }),
          el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Delete', onclick: () => { D().profiles = D().profiles.filter((x) => x.id !== p.id); saveData('micStudio'); renderHub(); } }))));
    };
    plugins.micStudio = {
      start() { ensureUiCss(); addTab('micStudio', { label: 'Mic', render, leave: stopTest }); },
      stop() { stopTest(); removeTab('micStudio'); },
    };
  }

  // ---- Discord's own sounds (messages, joins, mute...): one wrapper around HTMLMediaElement.play, shared by
  // SmartAudioFocus, NotificationVolume and OnePingPerDM. Installed only while one of them is on. Voices and streams
  // are not played this way and are never touched.
  const origPlay = HTMLMediaElement.prototype.play;
  let names: Map<string, string> | null = null;
  /** Discord's sound files: "/assets/<hash>.mp3" → sound name, from its own sound list. */
  function soundNames(): Map<string, string> {
    if (names?.size) return names;
    names = new Map();
    const r = wreq(); const mod = bySource('"./message1.mp3":', '"./user_join.mp3":');
    const map = mod ? /var \w+=(\{[^}]*\})/.exec(mod.source)?.[1] : null;
    if (!r || !map) return names;
    try {
      for (const [file, id] of Object.entries(JSON.parse(map) as Record<string, string>)) {
        try { const url = r(id); const u = typeof url === 'string' ? url : url?.default; if (typeof u === 'string') names.set(u, file.replace(/^\.\//, '').replace(/\.mp3$/, '')); } catch { /* skip */ }
      }
    } catch { /* unknown format: nothing is changed */ }
    return names;
  }
  /** a hook returns 'mute', a volume factor (0..1), or nothing */
  type SoundHook = (name: string) => 'mute' | number | void;
  const soundHooks = new Map<string, SoundHook>();
  let secretRing = false;
  // Discord may reuse an audio element: the volume it set is remembered, so factors never pile up.
  const baseVolume = new WeakMap<HTMLMediaElement, { base: number; set: number }>();
  function zeroPlay(this: HTMLMediaElement): Promise<void> {
    try {
      const src = this.currentSrc || this.src;
      const n = src && src.includes('/assets/') ? soundNames().get(new URL(src, location.href).pathname) : undefined;
      if (n === 'call_ringing' && secretRing) { // SecretRingToneEnabler: the same ringing, its secret version
        for (const [url, name] of soundNames()) if (name === 'call_ringing_beat') { this.src = url; break; }
      }
      if (n && !/ringing|calling/.test(n)) { // never touch an incoming call
        let factor = 1;
        for (const h of soundHooks.values()) {
          let r: 'mute' | number | void;
          try { r = h(n); } catch { continue; }
          if (r === 'mute') return Promise.resolve();
          if (typeof r === 'number' && Number.isFinite(r)) factor *= Math.max(0, Math.min(1, r));
        }
        const known = baseVolume.get(this);
        const base = known && Math.abs(this.volume - known.set) < 1e-6 ? known.base : this.volume;
        const v = Math.max(0, Math.min(1, base * factor));
        this.volume = v;
        baseVolume.set(this, { base, set: this.volume });
      }
    } catch { /* never block a sound because of ZERO */ }
    return origPlay.call(this);
  }
  function soundHook(id: string, fn: SoundHook | null): void {
    if (fn) soundHooks.set(id, fn); else soundHooks.delete(id);
    if (soundHooks.size) HTMLMediaElement.prototype.play = zeroPlay;
    else if (HTMLMediaElement.prototype.play === zeroPlay) HTMLMediaElement.prototype.play = origPlay;
  }

  // ================================================================== SmartAudioFocus
  {
    let s: Settings = {};
    const category = (n: string): string | null => {
      if (/^mention\d$/.test(n)) return 'mentions';
      if (/(^|_)message\d$/.test(n)) return 'messages';
      if (/(user_join|user_leave|user_moved|activity_user_join|activity_user_left)$/.test(n)) return 'voice';
      if (n.startsWith('stream_')) return 'streams';
      if (/(mute|unmute|deafen|undeafen|defean|undefean|ptt_start|ptt_stop)$/.test(n)) return 'self';
      return null;
    };
    const active = (): boolean => {
      const streaming = !!store('ApplicationStreamingStore')?.getCurrentUserActiveStream?.();
      if (s.when === 'stream') return streaming;
      if (s.when === 'game') return !!game || streaming;
      return !!voiceChannel() || streaming;
    };
    const hook: SoundHook = (n) => {
      const cat = category(n);
      const rule = cat ? s[cat] : null;
      if (!rule || rule === 'normal' || !active()) return;
      return rule === 'mute' ? 'mute' : (Number(s.level) || 25) / 100;
    };
    plugins.smartAudioFocus = {
      start(next) { s = next; soundHook('smartAudioFocus', hook); },
      stop() { soundHook('smartAudioFocus', null); },
    };
  }

  // ---- desktop notifications: one wrapper, shared by NotificationProfiles (may hold one back) and PrivacyMode
  // (may hide its text). Installed only while one of them is on.
  const NativeNotification: any = W.Notification;
  type NotifyHook = (n: { title: string; opts: any }) => boolean; // false: the popup is held back
  const notifyHooks = new Map<string, NotifyHook>();
  const NOTIFY_ORDER = ['notificationProfiles', 'privacyMode'];
  function ZeroNotification(this: any, title: string, opts?: any): any {
    const n = { title: String(title ?? ''), opts: opts && typeof opts === 'object' ? { ...opts } : {} };
    for (const id of NOTIFY_ORDER) {
      const fn = notifyHooks.get(id);
      let keep = true;
      try { keep = !fn || fn(n) !== false; } catch { /* a plugin error never loses a notification */ }
      if (!keep) return { close() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false, onclick: null, onclose: null, onerror: null, onshow: null };
    }
    return new NativeNotification(n.title, n.opts);
  }
  function notifyHook(id: string, fn: NotifyHook | null): void {
    if (fn) notifyHooks.set(id, fn); else notifyHooks.delete(id);
    if (!NativeNotification) return;
    if (notifyHooks.size && W.Notification !== ZeroNotification) {
      Object.setPrototypeOf(ZeroNotification, NativeNotification); (ZeroNotification as any).prototype = NativeNotification.prototype;
      W.Notification = ZeroNotification;
    } else if (!notifyHooks.size && W.Notification === ZeroNotification) W.Notification = NativeNotification;
  }

  // ================================================================== chat, tools and overlay plugins
  // (ChatFilters, MessageStatistics, DownloadManager, ClipboardManager, InlineTranslator, NotificationProfiles,
  // VoiceOverlay, MultiPanel, ZERO Dashboard)

  /** Puts text in the message box like a paste. Nothing is sent: the user still presses Enter. */
  function insertIntoComposer(text: string): boolean {
    const a = document.activeElement as HTMLElement | null;
    const target = a?.matches?.('[role="textbox"][contenteditable="true"]') ? a
      : document.querySelector<HTMLElement>('main [role="textbox"][contenteditable="true"], [class*="channelTextArea_"] [role="textbox"][contenteditable="true"]');
    if (!target) { toast('Click in a message box first.'); return false; }
    target.focus();
    const dt = new DataTransfer(); dt.setData('text/plain', text);
    const ok = target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    if (ok) document.execCommand('insertText', false, text);
    return true;
  }
  const sectionTitle = (text: string) => el('div', { class: 'zero-muted', style: 'font-weight:700;text-transform:uppercase', text });
  const fmtBytes = (b: number) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : b + ' B');

  // ================================================================== ChatFilters
  {
    let s: Settings = {}; let words: string[] = []; let people = new Set<string>(); let sig = '';
    const opened = new Set<string>(); // folded messages the user clicked open
    const seen = new WeakMap<Element, string>();
    function matches(msg: any, guildId: string | null): boolean {
      const a = msg.author ?? {};
      const mine = me();
      if (a.id && a.id === mine) return false;
      if (s.keepMentions && mine && (msg.mentions ?? []).some((u: any) => (u?.id ?? u) === mine)) return false;
      if (s.bots && a.bot) return true;
      if (people.size) {
        const nick = guildId && a.id ? store('GuildMemberStore')?.getNick?.(guildId, a.id) : null;
        if ([a.id, a.username, a.globalName ?? a.global_name, nick].some((x) => x && people.has(String(x).toLowerCase()))) return true;
      }
      if (words.length) {
        const text = (String(msg.content ?? '') + '\n' + (msg.embeds ?? []).map((e: any) => [e.rawTitle ?? e.title, e.rawDescription ?? e.description].filter(Boolean).join(' ')).join('\n')).toLowerCase();
        if (words.some((w) => text.includes(w))) return true;
      }
      return false;
    }
    const pass = () => {
      const M = store('MessageStore'); const C = store('ChannelStore');
      for (const li of document.querySelectorAll<HTMLElement>('li[id^="chat-messages-"]')) {
        const m = /^chat-messages-(\d+)-(\d+)$/.exec(li.id);
        if (!m) continue;
        const msg = M?.getMessage?.(m[1], m[2]);
        const key = li.id + sig + (msg ? `${msg.editedTimestamp ?? ''}|${String(msg.content ?? '').length}` : '-') + (opened.has(m[2]!) ? '+' : '');
        if (seen.get(li) === key) continue;
        seen.set(li, key);
        const hit = !!msg && !opened.has(m[2]!) && matches(msg, C?.getChannel?.(m[1])?.guild_id ?? null);
        if (hit) li.setAttribute('data-zero-filter', String(s.mode)); else li.removeAttribute('data-zero-filter');
      }
    };
    const open = (e: MouseEvent) => {
      const li = (e.target as Element | null)?.closest?.('li[data-zero-filter="collapse"]');
      const m = li && /^chat-messages-\d+-(\d+)$/.exec(li.id);
      if (!m) return;
      e.preventDefault(); e.stopPropagation();
      opened.add(m[1]!); li!.removeAttribute('data-zero-filter');
    };
    plugins.chatFilters = {
      start(next) {
        s = next; sig = JSON.stringify(next);
        words = (s.words ?? []).map((w: string) => w.trim().toLowerCase()).filter(Boolean);
        people = new Set((s.people ?? []).map((w: string) => w.trim().replace(/^@/, '').toLowerCase()).filter(Boolean));
        setCss('chatFilters', 'li[data-zero-filter="hide"]{display:none!important}'
          + 'li[data-zero-filter="dim"]{opacity:.3;transition:opacity .15s}li[data-zero-filter="dim"]:hover{opacity:1}'
          + 'li[data-zero-filter="collapse"]>*{display:none!important}'
          + 'li[data-zero-filter="collapse"]::before{content:"Filtered message · click to show";display:block;width:max-content;margin:2px 16px 2px 72px;padding:2px 8px;border-radius:4px;font-size:12px;color:var(--text-muted,#949ba4);background:var(--background-modifier-hover,rgba(255,255,255,.05));cursor:pointer}');
        addDom(pass);
        document.addEventListener('click', open, true);
      },
      stop() {
        removeDom(pass); document.removeEventListener('click', open, true); opened.clear();
        for (const li of document.querySelectorAll('li[data-zero-filter]')) { li.removeAttribute('data-zero-filter'); seen.delete(li); }
        setCss('chatFilters', null);
      },
    };
  }

  // ================================================================== MessageStatistics
  {
    const D = () => (pdata.messageStats ??= { since: 0, days: [], channels: [] }) as { since: number; days: any[]; channels: any[] };
    let off: (() => void) | null = null;
    const dayKey = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    function dayOf(key: string): any {
      const d = D();
      let x = d.days.find((y) => y.day === key);
      if (!x) {
        x = { day: key, sent: 0, dms: 0, mentions: 0 };
        d.days.unshift(x); d.days.sort((a, b) => b.day.localeCompare(a.day));
        if (d.days.length > 120) d.days.length = 120;
      }
      return x;
    }
    const onMessage = (a: any) => {
      const m = a?.message;
      if (!m || a.optimistic || !m.author) return;
      const mine = me();
      if (!mine) return;
      const chId = String(a.channelId ?? m.channel_id ?? '');
      const today = dayOf(dayKey(new Date()));
      if (m.author.id === mine) {
        today.sent++;
        if (/^\d{15,22}$/.test(chId)) {
          const d = D();
          let c = d.channels.find((x) => x.id === chId);
          if (!c) { c = { id: chId, count: 0 }; d.channels.push(c); }
          c.count++;
          d.channels.sort((x, y) => y.count - x.count);
          if (d.channels.length > 100) d.channels.length = 100;
        }
      } else {
        const ch = store('ChannelStore')?.getChannel?.(chId);
        if (ch && (ch.type === 1 || ch.type === 3)) today.dms++;
        else if ((m.mentions ?? []).some((u: any) => (u?.id ?? u) === mine)) today.mentions++;
        else return;
      }
      saveData('messageStats');
      refreshHub('messageStats');
      refreshHub('zeroDashboard');
    };
    const total = (n: number, k: 'sent' | 'dms' | 'mentions') => {
      const from = new Date(); from.setDate(from.getDate() - n + 1);
      const min = dayKey(from);
      return D().days.filter((x) => x.day >= min).reduce((a, x) => a + x[k], 0);
    };
    const render = (host: HTMLElement) => {
      const d = D();
      const t = dayOf(dayKey(new Date()));
      const stat = (label: string, v: number) => el('div', { class: 'zero-card', style: 'flex:1;align-items:center;gap:2px' }, el('b', { style: 'font-size:20px', text: String(v) }), el('span', { class: 'zero-muted', text: label }));
      host.append(
        sectionTitle('Today'),
        el('div', { class: 'zero-row' }, stat('sent', t.sent), stat('DMs received', t.dms), stat('mentions', t.mentions)),
        el('div', { class: 'zero-muted', text: `Last 7 days: ${total(7, 'sent')} sent, ${total(7, 'dms')} DMs, ${total(7, 'mentions')} mentions. Last 30 days: ${total(30, 'sent')} sent.` }));
      // the last 14 days of sent messages
      const days: { key: string; v: number; label: string }[] = [];
      for (let i = 13; i >= 0; i--) {
        const x = new Date(); x.setDate(x.getDate() - i);
        const k = dayKey(x);
        days.push({ key: k, v: d.days.find((y) => y.day === k)?.sent ?? 0, label: x.toLocaleDateString([], { weekday: 'short', day: 'numeric' }) });
      }
      const max = Math.max(1, ...days.map((x) => x.v));
      host.append(sectionTitle('Messages sent, last 14 days'),
        el('div', { class: 'zero-card', style: 'flex-direction:row;align-items:flex-end;gap:3px;height:110px', role: 'img', 'aria-label': 'Messages sent per day' },
          ...days.map((x) => el('div', { title: `${x.label}: ${x.v}`, style: `flex:1;min-width:0;height:${Math.max(2, Math.round((x.v / max) * 90))}px;border-radius:3px 3px 0 0;background:${x.key === t.day ? 'var(--brand-500,#5865f2)' : 'var(--background-modifier-accent,rgba(255,255,255,.18))'}` }))));
      const C = store('ChannelStore');
      const top = d.channels.slice(0, 5);
      host.append(sectionTitle('Where you write most'));
      if (!top.length) host.append(el('div', { class: 'zero-empty', style: 'padding:8px', text: 'Nothing counted yet.' }));
      for (const c of top) host.append(el('div', { class: 'zero-row' }, el('span', { style: 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', text: placeName({ guildId: C?.getChannel?.(c.id)?.guild_id ?? null, channelId: c.id }) }), el('b', { text: String(c.count) })));
      host.append(el('div', { class: 'zero-row' },
        el('span', { class: 'zero-muted', style: 'flex:1', text: d.since ? 'Counting since ' + new Date(d.since).toLocaleDateString() + '. Numbers only, never message text.' : '' }),
        el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Reset', onclick: () => { pdata.messageStats = { since: Date.now(), days: [], channels: [] }; saveData('messageStats'); renderHub(); } })));
    };
    plugins.messageStats = {
      start() {
        if (!D().since) { D().since = Date.now(); saveData('messageStats'); }
        off = on('MESSAGE_CREATE', onMessage);
        ensureUiCss(); addTab('messageStats', { label: 'Stats', render });
      },
      stop() { off?.(); off = null; removeTab('messageStats'); },
    };
  }

  // ================================================================== DownloadManager (the files are handled by ZERO itself)
  {
    let items: any[] = [];
    const ask = (action: string, id = '') => document.dispatchEvent(new CustomEvent('zero:dl-act', { detail: action + '\n' + id }));
    const onList = (e: Event) => {
      try { const v = JSON.parse(String((e as CustomEvent).detail)); items = Array.isArray(v) ? v : []; } catch { items = []; }
      refreshHub('downloadManager');
    };
    const STATE: Record<string, string> = { done: 'Done', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted', progressing: 'Downloading', missing: 'File moved or deleted' };
    const render = (host: HTMLElement) => {
      host.append(el('div', { class: 'zero-row' },
        el('span', { class: 'zero-muted', style: 'flex:1', text: items.length ? items.length + ' file' + (items.length > 1 ? 's' : '') : '' }),
        el('button', { type: 'button', class: 'zero-btn small', text: 'Open folder', onclick: () => ask('folder') }),
        items.length ? el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Clear list', onclick: () => ask('clear') }) : null));
      if (!items.length) { host.append(el('div', { class: 'zero-empty', text: 'Files you download from Discord show up here.' })); return; }
      for (const d of items) {
        const pct = d.state === 'progressing' && d.bytes ? Math.floor((d.received / d.bytes) * 100) : null;
        host.append(el('div', { class: 'zero-card' },
          el('div', { class: 'zero-card-head' }, el('b', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0', text: String(d.name) }), el('span', { class: 'zero-sp', text: when(Number(d.at)) })),
          el('div', { class: 'zero-muted', text: (STATE[d.state] ?? d.state) + (pct !== null ? ' ' + pct + '%' : '') + (d.bytes ? ' · ' + fmtBytes(Number(d.bytes)) : '') }),
          pct !== null ? el('div', { style: 'height:4px;border-radius:2px;background:rgba(255,255,255,.08)' }, el('div', { style: `height:100%;width:${pct}%;border-radius:2px;background:var(--brand-500,#5865f2)` })) : null,
          el('div', { class: 'zero-actions' },
            d.state === 'progressing' ? el('button', { type: 'button', class: 'zero-btn small danger', text: 'Cancel', onclick: () => ask('cancel', d.id) }) : null,
            d.state === 'done' && d.canOpen ? el('button', { type: 'button', class: 'zero-btn small primary', text: 'Open', onclick: () => ask('open', d.id) }) : null,
            d.state === 'done' ? el('button', { type: 'button', class: 'zero-btn small', text: 'Show in folder', onclick: () => ask('show', d.id) }) : null,
            d.state !== 'progressing' ? el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Remove from list', onclick: () => ask('remove', d.id) }) : null)));
      }
    };
    plugins.downloadManager = {
      start() { document.addEventListener('zero:dl', onList); ensureUiCss(); addTab('downloadManager', { label: 'Downloads', render }); ask('list'); },
      stop() { document.removeEventListener('zero:dl', onList); items = []; removeTab('downloadManager'); },
    };
  }

  // ================================================================== ClipboardManager (memory only)
  {
    let s: Settings = {}; let items: { text: string; at: number }[] = [];
    const ClipProto: any = W.Clipboard?.prototype;
    const origWriteText = ClipProto?.writeText;
    function remember(t: unknown): void {
      if (typeof t !== 'string' || !t.trim()) return;
      const text = t.slice(0, 5000);
      items = [{ text, at: Date.now() }, ...items.filter((x) => x.text !== text)].slice(0, Number(s.max) || 30);
      refreshHub('clipboardManager');
    }
    const onCopy = () => {
      const a = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
      if (a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|search|url)$/i.test(a.type))) && a.selectionStart !== null && a.selectionEnd !== null && a.selectionEnd > a.selectionStart) {
        remember(a.value.slice(a.selectionStart, a.selectionEnd)); return;
      }
      remember(String(getSelection() ?? ''));
    };
    function writeText(this: any, t: string): Promise<void> {
      try { remember(t); } catch { /* ignore */ }
      return origWriteText.call(this, t);
    }
    const copyAgain = (t: string) => {
      const p = origWriteText ? origWriteText.call(navigator.clipboard, t) : Promise.reject(new Error('no clipboard'));
      p.then(() => toast('Copied.', [], 2000), () => toast('Could not copy.'));
    };
    const render = (host: HTMLElement) => {
      host.append(el('div', { class: 'zero-row' },
        el('span', { class: 'zero-muted', style: 'flex:1', text: 'What you copied in ZERO, newest first. Kept in memory only.' }),
        items.length ? el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Clear', onclick: () => { items = []; renderHub(); } }) : null));
      if (!items.length) { host.append(el('div', { class: 'zero-empty', text: 'Nothing copied yet.' })); return; }
      for (const it of items) host.append(el('div', { class: 'zero-card' },
        el('div', { class: 'zero-card-head' }, el('span', { text: it.text.length + ' characters' }), el('span', { class: 'zero-sp', text: when(it.at) })),
        el('div', { class: 'zero-text', style: '-webkit-line-clamp:3', text: it.text }),
        el('div', { class: 'zero-actions' },
          el('button', { type: 'button', class: 'zero-btn small primary', text: 'Copy', onclick: () => copyAgain(it.text) }),
          el('button', { type: 'button', class: 'zero-btn small', text: 'Insert', onclick: () => { closeHub(); insertIntoComposer(it.text); } }),
          el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Delete', onclick: () => { items = items.filter((x) => x !== it); renderHub(); } }))));
    };
    plugins.clipboardManager = {
      start(next) {
        s = next;
        document.addEventListener('copy', onCopy, true);
        if (s.menus && ClipProto && typeof origWriteText === 'function') ClipProto.writeText = writeText;
        ensureUiCss(); addTab('clipboardManager', { label: 'Clipboard', render });
      },
      stop() {
        document.removeEventListener('copy', onCopy, true);
        if (ClipProto && ClipProto.writeText === writeText) ClipProto.writeText = origWriteText;
        items = []; removeTab('clipboardManager');
      },
    };
  }

  // ================================================================== InlineTranslator (ZERO sends the text, see main/translate.ts)
  {
    let s: Settings = {}; let seq = 0;
    const results = new Map<string, any>(); // message id -> 'busy' | { text, from } | { error }
    const waiting = new Map<number, string>();
    const LANG: Record<string, string> = { en: 'English', fr: 'French', es: 'Spanish', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', pl: 'Polish', tr: 'Turkish', ru: 'Russian', uk: 'Ukrainian', ar: 'Arabic', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', 'zh-cn': 'Chinese' };
    const langName = (c: string) => LANG[c.toLowerCase()] ?? LANG[c.toLowerCase().split('-')[0]!] ?? c.toUpperCase();
    function paintTranslations(): void {
      for (const [mid, r] of results) {
        const content = document.getElementById('message-content-' + mid);
        if (!content) continue;
        const sig = typeof r === 'string' ? r : JSON.stringify(r);
        let box = content.parentElement?.querySelector<HTMLElement>(':scope > .zero-tr') ?? null;
        if (box && box.dataset.sig === sig) continue;
        if (!box) { box = el('div', { class: 'zero-ui zero-tr' }); content.after(box); }
        box.dataset.sig = sig;
        const close = el('button', { type: 'button', class: 'zero-x', 'aria-label': 'Hide translation', text: '×', onclick: (e: Event) => { e.stopPropagation(); results.delete(mid); box!.remove(); } });
        if (r === 'busy') box.replaceChildren(el('span', { class: 'zero-muted', text: 'Translating…' }));
        else if (r.error) box.replaceChildren(el('div', { class: 'zero-tr-head' }, el('span', { text: r.error }), close));
        else box.replaceChildren(el('div', { class: 'zero-tr-head' }, el('span', { text: 'Translated from ' + langName(r.from || '?') + ' · MyMemory' }), close), el('div', { text: r.text }));
      }
    }
    const onResult = (e: Event) => {
      let r: any; try { r = JSON.parse(String((e as CustomEvent).detail)); } catch { return; }
      const mid = waiting.get(r?.seq);
      if (!mid) return;
      waiting.delete(r.seq);
      results.set(mid, r.error ? { error: String(r.error).slice(0, 200) } : { text: String(r.text ?? '').slice(0, 2000), from: String(r.from ?? '').slice(0, 10) });
      paintTranslations();
    };
    function translate(ref: { channelId: string; messageId: string }): void {
      const msg = store('MessageStore')?.getMessage?.(ref.channelId, ref.messageId);
      // Markdown marks (headings, bold, quotes, spoilers) are left out: only the words are translated.
      const text = String(msg?.content ?? '').replace(/^[ \t]{0,3}(?:#{1,3}|-#|>{1,3})[ \t]+/gm, '').replace(/\*\*|__|~~|\|\|/g, '').trim();
      if (!text) { toast('This message has no text to translate.'); return; }
      if (results.get(ref.messageId) === 'busy') return;
      const id = ++seq;
      waiting.set(id, ref.messageId);
      results.set(ref.messageId, 'busy');
      paintTranslations();
      document.dispatchEvent(new CustomEvent('zero:translate', { detail: JSON.stringify({ seq: id, text: text.slice(0, 500), to: s.to }) }));
      window.setTimeout(() => { if (waiting.delete(id)) { results.set(ref.messageId, { error: 'The translation service did not answer.' }); paintTranslations(); } }, 15_000);
      if (text.length > 500) toast('Only the first 500 characters are translated.');
    }
    plugins.inlineTranslator = {
      start(next) {
        s = next;
        ensureUiCss();
        setCss('inlineTranslator', '.zero-tr{margin:4px 0 2px;padding:6px 10px;border-left:3px solid var(--brand-500,#5865f2);border-radius:4px;background:var(--background-modifier-hover,rgba(255,255,255,.04));white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}.zero-tr-head{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-muted,#949ba4)}.zero-tr-head span{flex:1}');
        document.addEventListener('zero:translated', onResult);
        addMenu('inlineTranslator', [{ label: 'Translate', run: (ref) => translate(ref) }]);
        addDom(paintTranslations);
      },
      stop() {
        removeMenu('inlineTranslator'); removeDom(paintTranslations);
        document.removeEventListener('zero:translated', onResult);
        results.clear(); waiting.clear();
        document.querySelectorAll('.zero-tr').forEach((x) => x.remove());
        setCss('inlineTranslator', null);
        if (!tabs.size && !menuItems.size) setCss('zeroHub', null);
      },
    };
  }

  // ================================================================== NotificationProfiles
  {
    let s: Settings = {}; let held = 0; let heldWhy = ''; let watch = 0;
    function reason(): string | null {
      const h = new Date().getHours(); const f = Number(s.from), t = Number(s.to);
      if (s.quiet && f !== t && (f < t ? h >= f && h < t : h >= f || h < t)) return 'quiet hours';
      if (s.streaming && store('ApplicationStreamingStore')?.getCurrentUserActiveStream?.()) return 'you were streaming';
      if (s.gaming && game) return 'you were playing ' + game.name;
      if (s.calls && voiceChannel()) return 'you were in a call';
      return null;
    }
    const hold = (n: { title: string; opts: any }): boolean => {
      if (String(n.opts?.tag ?? '').startsWith('zero-')) return true; // ZERO's own reminders always ring
      const why = reason();
      if (!why) return true;
      const title = n.title.toLowerCase();
      if ((s.allow ?? []).some((a: string) => a.trim() && title.includes(a.trim().toLowerCase()))) return true;
      // Server messages are titled "Name (#channel, Server)"; direct and group messages are not.
      if (s.dms && !/\(#[^)]*\)\s*$/.test(n.title)) return true;
      held++; heldWhy = why;
      return false;
    };
    const check = () => {
      if (!held || reason()) return;
      toast(`${held} notification${held > 1 ? 's were' : ' was'} held back while ${heldWhy}.`, [], 10_000);
      held = 0;
    };
    plugins.notificationProfiles = {
      start(next) { s = next; held = 0; notifyHook('notificationProfiles', hold); watch = window.setInterval(check, 30_000); },
      stop() { clearInterval(watch); notifyHook('notificationProfiles', null); held = 0; },
    };
  }

  // ================================================================== VoiceOverlay (ZERO draws the window, see main/voiceOverlay.ts)
  {
    let offs: (() => void)[] = []; let timer = 0; let poll = 0; let last = '';
    function snapshot(): string {
      const ch = voiceChannel();
      if (!ch) return '';
      const VS = store('VoiceStateStore'); const SP = store('SpeakingStore'); const U = store('UserStore'); const GM = store('GuildMemberStore');
      const channel = store('ChannelStore')?.getChannel?.(ch);
      const states = VS?.getVoiceStatesForChannel?.(ch) ?? {};
      const mine = me();
      const users = (Object.values(states) as any[]).slice(0, 25).map((v) => {
        const uid = String(v?.userId ?? v?.user_id ?? '');
        const u = U?.getUser?.(uid);
        const name = (channel?.guild_id ? GM?.getNick?.(channel.guild_id, uid) : null) ?? u?.globalName ?? u?.username ?? 'Someone';
        const speaking = uid === mine && typeof SP?.isCurrentUserSpeaking === 'function' ? !!SP.isCurrentUserSpeaking() : !!SP?.isSpeaking?.(uid);
        return { name: String(name).slice(0, 32), speaking, mute: !!(v?.selfMute || v?.mute), deaf: !!(v?.selfDeaf || v?.deaf), me: uid === mine };
      });
      return JSON.stringify({ channel: String(channel?.name ?? 'Voice').slice(0, 60), users });
    }
    const send = () => {
      timer = 0;
      const snap = snapshot();
      if (snap === last) return;
      last = snap;
      document.dispatchEvent(new CustomEvent('zero:voice', { detail: snap }));
    };
    const soon = () => { if (!timer) timer = window.setTimeout(send, 120); };
    plugins.voiceOverlay = {
      start() {
        last = '-';
        offs = ['SPEAKING', 'VOICE_STATE_UPDATES', 'VOICE_CHANNEL_SELECT', 'RTC_CONNECTION_STATE'].map((t) => on(t, soon));
        poll = window.setInterval(soon, 2000);
        send();
      },
      stop() {
        for (const f of offs) f();
        offs = []; clearInterval(poll); clearTimeout(timer); timer = 0;
        last = ''; document.dispatchEvent(new CustomEvent('zero:voice', { detail: '' }));
      },
    };
  }

  // ================================================================== MultiPanel (the side panel is a second Discord page, opened by ZERO)
  {
    let open = '';
    const ICON = 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v12h9V6H4Zm11 0v12h5V6h-5Z';
    const sync = () => {
      for (const b of document.querySelectorAll<HTMLElement>('.zero-splitbtn')) {
        b.setAttribute('aria-pressed', String(!!open));
        b.title = open ? 'Close the side panel' : 'Open this channel in a side panel';
      }
    };
    const toggle = () => {
      if (open) { document.dispatchEvent(new CustomEvent('zero:side', { detail: '' })); return; }
      const path = location.pathname;
      if (!/^\/channels\/(@me|\d{15,22})\/\d{15,22}$/.test(path)) { toast('Open a channel or a conversation first.'); return; }
      document.dispatchEvent(new CustomEvent('zero:side', { detail: path }));
    };
    const onState = (e: Event) => { open = String((e as CustomEvent).detail ?? ''); sync(); };
    const pass = () => {
      const bar = document.querySelector('section[class*="title_"] [class*="toolbar_"]');
      if (!bar || bar.querySelector(':scope > .zero-splitbtn')) return;
      const b = el('button', { type: 'button', class: 'zero-splitbtn', 'aria-label': 'Side panel', onclick: toggle });
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '22'); svg.setAttribute('height', '22');
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICON); p.setAttribute('fill', 'currentColor'); svg.append(p); b.append(svg);
      const anchor = bar.querySelector(':scope > .zero-hubbtn') ?? bar.querySelector(':scope > [class*="search_"]');
      if (anchor) anchor.before(b); else bar.append(b);
      sync();
    };
    plugins.multiPanel = {
      start() { ensureUiCss(); document.addEventListener('zero:side-state', onState); addDom(pass); document.dispatchEvent(new CustomEvent('zero:side', { detail: '?' })); },
      stop() {
        removeDom(pass); document.removeEventListener('zero:side-state', onState);
        document.querySelectorAll('.zero-splitbtn').forEach((x) => x.remove());
        if (open) document.dispatchEvent(new CustomEvent('zero:side', { detail: '' }));
        open = '';
        if (!tabs.size && !menuItems.size) setCss('zeroHub', null);
      },
    };
  }

  // ================================================================== ZERO Dashboard
  {
    const render = (host: HTMLElement) => {
      const h = new Date().getHours();
      const meU = store('UserStore')?.getCurrentUser?.();
      host.append(el('div', { style: 'font-size:18px;font-weight:700', text: (h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening') + (meU ? ', ' + (meU.globalName ?? meU.username) : '') }));
      let shown = 0;
      const block = (id: string, title: string, body: (Node | null)[], more: string) => {
        if (!tabs.has(id)) return;
        shown++;
        host.append(el('div', { class: 'zero-row' }, el('span', { style: 'flex:1' }, sectionTitle(title)), el('button', { type: 'button', class: 'zero-btn small ghost', text: more, onclick: () => openHub(id) })));
        const items = body.filter(Boolean) as Node[];
        host.append(...(items.length ? items : [el('div', { class: 'zero-muted', text: 'Nothing here yet.' })]));
      };
      if (tabs.has('messageStats')) {
        const k = new Date(); const key = `${k.getFullYear()}-${String(k.getMonth() + 1).padStart(2, '0')}-${String(k.getDate()).padStart(2, '0')}`;
        const t = pdata.messageStats?.days?.find((x: any) => x.day === key) ?? { sent: 0, dms: 0, mentions: 0 };
        block('messageStats', 'Today', [el('div', { class: 'zero-muted', text: `${t.sent} sent · ${t.dms} DMs · ${t.mentions} mentions` })], 'Stats');
      }
      const rem = ((pdata.messageReminder?.reminders ?? []) as any[]).filter((r) => !r.done).sort((a, b) => a.due - b.due).slice(0, 3);
      block('messageReminder', 'Next reminders', rem.map((r) => el('div', { class: 'zero-card', style: 'cursor:pointer', onclick: () => { closeHub(); jump(r); } },
        el('div', { class: 'zero-card-head' }, el('b', { text: when(r.due) }), el('span', { text: placeName(r) })),
        el('div', { class: 'zero-text', style: '-webkit-line-clamp:2', text: r.note || r.content || '(no text)' }))), 'All');
      const bm = ((pdata.smartBookmarks?.items ?? []) as any[]).slice().sort((a, b) => b.saved - a.saved).slice(0, 3);
      block('smartBookmarks', 'Recently saved', bm.map((b) => el('div', { class: 'zero-card', style: 'cursor:pointer', onclick: () => { closeHub(); jump(b); } },
        el('div', { class: 'zero-card-head' }, el('b', { text: b.author }), el('span', { text: b.collection })),
        el('div', { class: 'zero-text', style: '-webkit-line-clamp:2', text: b.content || '(attachment)' }))), 'All');
      const notes = ((pdata.quickNotes?.notes ?? []) as any[]).slice().sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated).slice(0, 2);
      block('quickNotes', 'Notes', notes.map((n) => el('div', { class: 'zero-card' }, el('div', { class: 'zero-text', style: '-webkit-line-clamp:3', text: (n.pinned ? '📌 ' : '') + (n.text || '(empty)') }))), 'All');
      const call = ((pdata.voiceAnalytics?.calls ?? []) as any[]).slice().sort((a, b) => b.end - a.end)[0];
      block('voiceAnalytics', 'Last call', [call ? el('div', { class: 'zero-muted', text: `${call.place || 'Call'} · ${when(call.start)} · ${fmtDur(call.end - call.start)}${call.pingAvg !== null ? ' · ping ' + call.pingAvg + ' ms' : ''}${call.disconnects ? ' · ' + call.disconnects + ' drop(s)' : ''}` }) : null], 'History');
      if (!shown) host.append(el('div', { class: 'zero-empty', text: 'Turn on MessageReminder, SmartBookmarks, QuickNotes, VoiceAnalytics or MessageStatistics in ZERO Settings › Plugins to fill this page.' }));
      const others = [...tabs].filter(([id]) => id !== 'zeroDashboard');
      if (others.length) host.append(sectionTitle('Open'), el('div', { class: 'zero-chips' }, ...others.map(([id, t]) => el('button', { type: 'button', class: 'zero-btn small', text: t.label, onclick: () => openHub(id) }))));
    };
    plugins.zeroDashboard = {
      start() { ensureUiCss(); addTab('zeroDashboard', { label: 'Home', render }); },
      stop() { removeTab('zeroDashboard'); },
    };
  }

  // ================================================================== ideas from Vencord's catalog, rebuilt for ZERO
  // Same rules as above: Discord's own stores and actions, only what the user does or sees, never tokens.

  const ownProp = (o: any, k: string) => { try { return !!o && typeof o.__zeroNoSuchKey === 'undefined' && Object.prototype.hasOwnProperty.call(o, k) && typeof o[k] === 'function'; } catch { return false; } };
  /** Discord's message actions (send, edit, delete, start editing, jump): one plain object, looked up once. */
  let MA: any = null;
  function messageActions(): any {
    if (MA) return MA;
    eachExport((v) => {
      if (typeof v === 'object' && ownProp(v, 'sendMessage') && ownProp(v, 'editMessage') && ownProp(v, 'deleteMessage') && ownProp(v, 'startEditMessage')) { MA = v; return true; }
      return false;
    });
    return MA;
  }
  function navigate(path: string): void {
    if (router === undefined) {
      router = null;
      eachExport((v) => { if (typeof v === 'function' && v.length >= 1) { try { if (String(v).includes('transitionTo - Transitioning to')) { router = v; return true; } } catch { /* ignore */ } } return false; });
    }
    try { if (router) { router(path); return; } } catch { /* fall back below */ }
    history.pushState(history.state, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }
  const fiberFind = (node: Element | null, pick: (p: any) => any, depth = 30): any => {
    if (!node) return null;
    const k = Object.keys(node).find((x) => x.startsWith('__reactFiber$'));
    let f = k ? (node as any)[k] : null;
    for (let i = 0; i < depth && f; i++, f = f.return) { try { const v = pick(f.memoizedProps); if (v !== null && v !== undefined) return v; } catch { /* ignore */ } }
    return null;
  };
  const userIdOf = (node: Element): string | null => fiberFind(node, (p) => (typeof p?.user?.id === 'string' ? p.user.id : typeof p?.member?.user?.id === 'string' ? p.member.user.id : typeof p?.userId === 'string' ? p.userId : null));
  const liRef = (li: Element | null): { channelId: string; messageId: string } | null => {
    const m = li ? /^chat-messages-(\d+)-(\d+)$/.exec(li.id) : null;
    return m ? { channelId: m[1]!, messageId: m[2]! } : null;
  };
  const messageAt = (li: Element | null): any => { const r = liRef(li); return r ? store('MessageStore')?.getMessage?.(r.channelId, r.messageId) ?? null : null; };
  const selectedChannelId = (): string | null => store('SelectedChannelStore')?.getChannelId?.() ?? null;
  const guildOf = (channelId: string | null): string | null => (channelId ? store('ChannelStore')?.getChannel?.(channelId)?.guild_id ?? null : null);
  const nameOf = (u: any, guildId: string | null): string => (guildId ? store('GuildMemberStore')?.getNick?.(guildId, u?.id) : null) ?? u?.globalName ?? u?.global_name ?? u?.username ?? 'Someone';
  const svgOf = (d: string, size = 16, title?: string): SVGSVGElement => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', String(size)); svg.setAttribute('height', String(size)); svg.setAttribute('aria-hidden', 'true');
    if (title) { const t = document.createElementNS('http://www.w3.org/2000/svg', 'title'); t.textContent = title; svg.append(t); }
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); p.setAttribute('fill', 'currentColor'); svg.append(p);
    return svg;
  };
  const releaseUi = () => { if (!tabs.size && !menuItems.size && !document.querySelector('.zero-splitbtn')) setCss('zeroHub', null); };
  const copy = (text: string, done = 'Copied.') => { void navigator.clipboard.writeText(text).then(() => toast(done), () => toast('Could not copy.')); };
  const reply = (channelId: string, message: any, shouldMention = true) => {
    const ch = store('ChannelStore')?.getChannel?.(channelId);
    if (!ch || !message) return;
    dispatcher()?.dispatch({ type: 'CREATE_PENDING_REPLY', channel: ch, message, shouldMention, showMentionToggle: ch.guild_id != null });
  };
  const chatBars = () => document.querySelectorAll<HTMLElement>('[class*="channelTextArea_"] [class*="buttons_"]');
  const headerBar = () => document.querySelector('section[class*="title_"] [class*="toolbar_"]');
  const BTN_CSS = '.zero-cbtn{width:32px;height:32px;display:inline-grid;place-items:center;border:0;padding:0;margin:0 2px;background:none;color:var(--interactive-normal,#b5bac1);cursor:pointer;border-radius:4px;flex:none}.zero-cbtn:hover{color:var(--interactive-hover,#dbdee1)}.zero-cbtn[aria-pressed="true"]{color:var(--brand-500,#5865f2)}'
    + '.zero-hbtn{width:24px;height:24px;margin:0 8px;display:inline-grid;place-items:center;border:0;padding:0;background:none;color:var(--interactive-normal,#b5bac1);cursor:pointer;flex:none}.zero-hbtn:hover{color:var(--interactive-hover,#dbdee1)}';

  // ---- outgoing text (ClearURLs, TextReplace, SendTimestamps, Unindent, SilentMessageToggle)
  // Discord's own send / edit actions are wrapped while one of these plugins is on. The text goes to ZERO's preload
  // and comes back rewritten in the same tick (shared/outgoing.ts); nothing else is read or changed.
  const presendUsers = new Set<string>();
  let silentArmed = false;
  let afterSilent = () => {};
  let sendOrig: any = null; let editOrig: any = null;
  function presend(content: string): string {
    let out = content;
    const take = (e: Event) => { const d = (e as CustomEvent).detail; if (typeof d === 'string') out = d; };
    document.addEventListener('zero:presend-out', take);
    try { document.dispatchEvent(new CustomEvent('zero:presend', { detail: content })); } finally { document.removeEventListener('zero:presend-out', take); }
    return out;
  }
  const textUsers = () => [...presendUsers].some((id) => id !== 'silentMessageToggle' && id !== 'spotifyShareCommands');
  let spotifyShare = (t: string): string => t;
  function usePresend(id: string, on: boolean): void {
    const A = messageActions();
    if (!A) throw new Error('Discord message actions not found');
    if (on) presendUsers.add(id); else presendUsers.delete(id);
    if (presendUsers.size && !sendOrig) {
      sendOrig = A.sendMessage; editOrig = A.editMessage;
      A.sendMessage = function zeroSend(this: any, channelId: string, message: any, ...rest: any[]) {
        try {
          if (message && typeof message.content === 'string' && message.content.length <= 8000) {
            if (presendUsers.has('spotifyShareCommands')) message.content = spotifyShare(message.content);
            if (textUsers()) message.content = presend(message.content);
            if (silentArmed && message.content.trim() && !/^@silent\s/.test(message.content)) { message.content = '@silent ' + message.content; afterSilent(); }
          }
        } catch { /* the message is sent as typed */ }
        return sendOrig.call(this, channelId, message, ...rest);
      };
      A.editMessage = function zeroEdit(this: any, channelId: string, messageId: string, message: any, ...rest: any[]) {
        try { if (textUsers() && message && typeof message.content === 'string' && message.content.length <= 8000) message.content = presend(message.content); } catch { /* sent as typed */ }
        return editOrig.call(this, channelId, messageId, message, ...rest);
      };
    } else if (!presendUsers.size && sendOrig) {
      A.sendMessage = sendOrig; A.editMessage = editOrig; sendOrig = editOrig = null;
    }
  }
  for (const id of ['clearUrls', 'textReplace', 'sendTimestamps', 'unindent', 'writeUpperCase', 'normalizeMessageLinks']) plugins[id] = { start() { usePresend(id, true); }, stop() { usePresend(id, false); } };

  // SilentMessageToggle: a bell in the chat bar; the next message goes out as "@silent" (Discord's own feature)
  {
    let s: Settings = {};
    const BELL = 'M12 2a7 7 0 0 0-7 7v4.6L3.3 16.3A1 1 0 0 0 4 18h16a1 1 0 0 0 .7-1.7L19 13.6V9a7 7 0 0 0-7-7Zm0 20a3 3 0 0 0 2.8-2H9.2A3 3 0 0 0 12 22Z';
    const BELL_OFF = 'M3.3 2.3a1 1 0 0 0-1.4 1.4l18 18a1 1 0 0 0 1.4-1.4l-2.1-2.1A1 1 0 0 0 20 16.3L19 15.3V9a7 7 0 0 0-11.3-5.5ZM5 9.7V13.6l-1.7 2.7A1 1 0 0 0 4 18h11.2L5 7.8a7 7 0 0 0 0 1.9ZM9.2 20a3 3 0 0 0 5.6 0H9.2Z';
    const paint = (b: Element) => { b.setAttribute('aria-pressed', String(silentArmed)); b.setAttribute('title', silentArmed ? 'Silent message: ON (no notification for others)' : 'Silent message: off'); b.replaceChildren(svgOf(silentArmed ? BELL_OFF : BELL, 20)); };
    const sync = () => document.querySelectorAll('.zero-silent').forEach(paint);
    const pass = () => {
      for (const bar of chatBars()) {
        if (bar.querySelector(':scope > .zero-silent')) continue;
        const b = el('button', { type: 'button', class: 'zero-cbtn zero-silent', 'aria-label': 'Silent message', onclick: () => { silentArmed = !silentArmed; sync(); } });
        paint(b); bar.prepend(b);
      }
    };
    plugins.silentMessageToggle = {
      start(next) { s = next; usePresend('silentMessageToggle', true); afterSilent = () => { if (!s.persist) { silentArmed = false; window.setTimeout(sync); } }; setCss('zeroBtns', BTN_CSS); addDom(pass); },
      stop() { usePresend('silentMessageToggle', false); silentArmed = false; afterSilent = () => {}; removeDom(pass); document.querySelectorAll('.zero-silent').forEach((x) => x.remove()); },
    };
  }

  // CharacterCounter
  {
    let s: Settings = {};
    const limit = () => (store('UserStore')?.getCurrentUser?.()?.premiumType === 2 ? 4000 : 2000);
    const update = () => {
      for (const area of document.querySelectorAll<HTMLElement>('[class*="channelTextArea_"]')) {
        const box = area.querySelector<HTMLElement>('[role="textbox"]');
        let c = area.querySelector<HTMLElement>(':scope > .zero-cc');
        const n = box ? (box.innerText ?? '').replace(/[﻿​]/g, '').replace(/\n$/, '').length : 0;
        const max = limit();
        if (!box || !n || (!s.always && n < max * 0.75)) { c?.remove(); continue; }
        if (!c) { c = h('div', 'zero-cc'); area.append(c); }
        const t = `${n}/${max}`;
        if (c.textContent !== t) c.textContent = t;
        c.classList.toggle('zero-cc-over', n > max);
      }
    };
    const onInput = (e: Event) => { if ((e.target as Element)?.closest?.('[class*="channelTextArea_"]')) window.requestAnimationFrame(update); };
    plugins.characterCounter = {
      start(next) {
        s = next;
        setCss('characterCounter', '[class*="channelTextArea_"]{position:relative}.zero-cc{position:absolute;right:14px;bottom:-17px;font-size:11px;line-height:14px;color:var(--text-muted,#949ba4);pointer-events:none;font-variant-numeric:tabular-nums;z-index:1}.zero-cc-over{color:var(--text-danger,#f23f43);font-weight:700}');
        document.addEventListener('input', onInput, true); document.addEventListener('keyup', onInput, true); addDom(update);
      },
      stop() { document.removeEventListener('input', onInput, true); document.removeEventListener('keyup', onInput, true); removeDom(update); document.querySelectorAll('.zero-cc').forEach((x) => x.remove()); setCss('characterCounter', null); },
    };
  }

  // NoReplyMention
  {
    let s: Settings = {}; let listed = new Set<string>();
    const hook = (a: any) => {
      if (a.type !== 'CREATE_PENDING_REPLY' || !a.message) return a;
      const u = a.message.author ?? {};
      const inList = [u.id, u.username, u.globalName, u.global_name].some((x) => typeof x === 'string' && listed.has(x.toLowerCase()));
      a.shouldMention = s.invert ? !inList : inList;
      return a;
    };
    plugins.noReplyMention = {
      start(next) { s = next; listed = new Set((s.except ?? []).map((x: string) => x.trim().replace(/^@/, '').toLowerCase())); dispatcher(); hooks.add(hook); },
      stop() { hooks.delete(hook); },
    };
  }

  // QuickReply: Ctrl+↑/↓ reply, Ctrl+Shift+↑/↓ edit, from the message box
  {
    let s: Settings = {}; let idx = 0; let lastChannel = ''; const offs: (() => void)[] = [];
    const listOf = (channelId: string): any[] => {
      const m = store('MessageStore')?.getMessages?.(channelId);
      const arr: any[] = m?._array ?? (typeof m?.toArray === 'function' ? m.toArray() : []);
      return arr.filter((x) => x && (x.type === 0 || x.type === 19) && !x.deleted);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      const t = e.target as Element | null;
      if (!t?.closest?.('[class*="channelTextArea_"] [role="textbox"]')) return;
      const channelId = selectedChannelId();
      if (!channelId) return;
      if (channelId !== lastChannel) { lastChannel = channelId; idx = 0; }
      const mine = me();
      const list = listOf(channelId).filter((x) => (e.shiftKey ? x.author?.id === mine : true)).reverse(); // newest first
      if (!list.length) return;
      e.preventDefault(); e.stopPropagation();
      idx = Math.max(0, Math.min(list.length, idx + (e.key === 'ArrowUp' ? 1 : -1)));
      if (!idx) { dispatcher()?.dispatch({ type: 'DELETE_PENDING_REPLY', channelId }); return; }
      const msg = list[idx - 1];
      if (e.shiftKey) { try { messageActions()?.startEditMessage(channelId, msg.id, msg.content); } catch { /* ignore */ } } else reply(channelId, msg, s.ping !== 'no');
    };
    plugins.quickReply = {
      start(next) {
        s = next; document.addEventListener('keydown', onKey, true);
        offs.push(on('CHANNEL_SELECT', () => { idx = 0; }), on('DELETE_PENDING_REPLY', () => { idx = 0; }), on('MESSAGE_CREATE', (a) => { if (a.message?.author?.id === me()) idx = 0; }));
      },
      stop() { document.removeEventListener('keydown', onKey, true); offs.splice(0).forEach((f) => f()); },
    };
  }

  // MessageClickActions
  {
    let s: Settings = {}; let backspace = false;
    const skip = (t: Element) => !!t.closest('a,button,img,video,audio,input,textarea,[role="button"],[contenteditable="true"],[class*="embed"],[class*="reactions"],[class*="buttons_"]');
    const onDbl = (e: MouseEvent) => {
      if (!s.reply) return;
      const t = e.target as Element | null;
      const li = t?.closest?.('li[id^="chat-messages-"]');
      if (!li || li.hasAttribute('data-zero-deleted') || skip(t!)) return;
      const r = liRef(li); const msg = messageAt(li);
      if (!r || !msg) return;
      window.getSelection()?.removeAllRanges();
      if (msg.author?.id === me()) { try { messageActions()?.startEditMessage(r.channelId, r.messageId, msg.content); } catch { /* ignore */ } } else reply(r.channelId, msg);
    };
    const onClick = (e: MouseEvent) => {
      if (!s.delete || !backspace) return;
      const li = (e.target as Element | null)?.closest?.('li[id^="chat-messages-"]');
      const r = liRef(li ?? null); const msg = messageAt(li ?? null);
      if (!r || !msg || msg.author?.id !== me()) return;
      e.preventDefault(); e.stopPropagation();
      try { messageActions()?.deleteMessage(r.channelId, r.messageId); } catch { /* ignore */ }
    };
    const down = (e: KeyboardEvent) => { if (e.key === 'Backspace') backspace = true; };
    const up = (e: KeyboardEvent) => { if (e.key === 'Backspace') backspace = false; };
    const blur = () => { backspace = false; };
    plugins.messageClickActions = {
      start(next) { s = next; document.addEventListener('dblclick', onDbl); document.addEventListener('click', onClick, true); document.addEventListener('keydown', down, true); document.addEventListener('keyup', up, true); window.addEventListener('blur', blur); },
      stop() { document.removeEventListener('dblclick', onDbl); document.removeEventListener('click', onClick, true); document.removeEventListener('keydown', down, true); document.removeEventListener('keyup', up, true); window.removeEventListener('blur', blur); },
    };
  }

  // ViewRaw, QuickMention, HideMedia: entries in the message right-click menu
  {
    const safeJson = (msg: any) => JSON.stringify({
      id: msg.id, channel_id: msg.channel_id, type: msg.type, content: msg.content, timestamp: msg.timestamp, edited_timestamp: msg.editedTimestamp ?? msg.edited_timestamp ?? null,
      author: msg.author ? { id: msg.author.id, username: msg.author.username, global_name: msg.author.globalName ?? msg.author.global_name ?? null, bot: !!msg.author.bot } : null,
      attachments: (msg.attachments ?? []).map((a: any) => ({ filename: a.filename, size: a.size, content_type: a.content_type, url: a.url })),
      embeds: (msg.embeds ?? []).map((x: any) => ({ type: x.type, url: x.url, title: x.rawTitle ?? x.title, description: x.rawDescription ?? x.description })),
      mentions: (msg.mentions ?? []).map((m: any) => (typeof m === 'string' ? m : m?.id)), mention_roles: msg.mentionRoles ?? msg.mention_roles ?? [],
      message_reference: msg.messageReference ?? msg.message_reference ?? null, flags: msg.flags, pinned: !!msg.pinned, tts: !!msg.tts,
    }, null, 2);
    plugins.viewRaw = {
      start() {
        ensureUiCss();
        addMenu('viewRaw', [{ label: 'View raw', run: (ref, x, y) => {
          const msg = store('MessageStore')?.getMessage?.(ref.channelId, ref.messageId);
          if (!msg) { toast('This message is no longer loaded.'); return; }
          const json = safeJson(msg);
          const ta = el('textarea', { readOnly: true, rows: 10, style: 'width:100%;resize:vertical;font-family:var(--font-code,monospace);font-size:12px' }) as HTMLTextAreaElement;
          ta.value = msg.content || '(no text)';
          let showing = 'content';
          const p = popup(x, y, 'Raw message', el('div', { style: 'display:flex;flex-direction:column;gap:8px' }, ta, el('div', { class: 'zero-actions' },
            el('button', { type: 'button', class: 'zero-btn small primary', text: 'Copy text', onclick: () => copy(msg.content ?? '') }),
            el('button', { type: 'button', class: 'zero-btn small', text: 'Copy data (JSON)', onclick: () => copy(json) }),
            el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Show data', onclick: (ev: MouseEvent) => { showing = showing === 'content' ? 'json' : 'content'; ta.value = showing === 'json' ? json : msg.content || '(no text)'; (ev.currentTarget as HTMLElement).textContent = showing === 'json' ? 'Show text' : 'Show data'; } }))));
          p.style.width = '460px';
        } }]);
      },
      stop() { removeMenu('viewRaw'); releaseUi(); },
    };
    plugins.quickMention = {
      start() {
        ensureUiCss();
        addMenu('quickMention', [{ label: 'Mention', run: (ref) => {
          const id = store('MessageStore')?.getMessage?.(ref.channelId, ref.messageId)?.author?.id;
          if (id) insertIntoComposer(`<@${id}> `);
        } }]);
      },
      stop() { removeMenu('quickMention'); releaseUi(); },
    };
    const hidden = new Set<string>();
    const paint = () => setCss('hideMedia', hidden.size ? [...hidden].map((id) => `#chat-messages-${id} [id^="message-accessories-"]{display:none!important}#chat-messages-${id} [id^="message-content-"]::after{content:" · media hidden";color:var(--text-muted,#949ba4);font-size:12px}`).join('') : null);
    plugins.hideMedia = {
      start() {
        ensureUiCss();
        addMenu('hideMedia', [{ label: 'Hide / show media', run: (ref) => {
          const k = `${ref.channelId}-${ref.messageId}`;
          if (hidden.has(k)) hidden.delete(k); else hidden.add(k);
          while (hidden.size > 500) hidden.delete(hidden.values().next().value!);
          paint();
        } }]);
      },
      stop() { removeMenu('hideMedia'); hidden.clear(); paint(); releaseUi(); },
    };
  }

  // RevealAllSpoilers
  {
    const SPOILER = '[class*="spoiler"][class*="hidden"]';
    const onClick = (e: MouseEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.isTrusted) return;
      const t = e.target as Element | null;
      if (!t?.closest?.('[class*="spoiler"]')) return;
      const scope = e.shiftKey ? document.querySelector('main') ?? document : t.closest('li[id^="chat-messages-"]') ?? document;
      window.setTimeout(() => { for (const s of scope.querySelectorAll<HTMLElement>(SPOILER)) s.click(); });
    };
    plugins.revealAllSpoilers = { start() { document.addEventListener('click', onClick, true); }, stop() { document.removeEventListener('click', onClick, true); } };
  }

  // ReplyTimestamp
  {
    const fmt = (t: number) => {
      const d = new Date(t); const today = new Date();
      return d.toDateString() === today.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
    };
    const pass = () => {
      for (const ctx of document.querySelectorAll<HTMLElement>('[id^="message-reply-context-"]')) {
        if (ctx.querySelector(':scope > .zero-rts')) continue;
        const msg = messageAt(ctx.closest('li[id^="chat-messages-"]'));
        const ref = msg?.messageReference;
        if (!ref?.message_id) continue;
        const M = store('MessageStore');
        const target = M?.getMessage?.(ref.channel_id ?? msg.channel_id, ref.message_id) ?? store('ReferencedMessageStore')?.getMessageByReference?.(ref)?.message;
        const ts = target?.timestamp ? new Date(target.timestamp).getTime() : 0;
        if (!ts) continue;
        const t = h('time', 'zero-rts', fmt(ts));
        t.setAttribute('datetime', new Date(ts).toISOString()); t.title = new Date(ts).toLocaleString();
        ctx.append(t);
      }
    };
    plugins.replyTimestamp = {
      start() { setCss('replyTimestamp', '.zero-rts{margin-left:6px;font-size:11px;color:var(--text-muted,#949ba4);flex:none}'); addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll('.zero-rts').forEach((x) => x.remove()); setCss('replyTimestamp', null); },
    };
  }

  // NoBlockedMessages: messages of blocked (and ignored) people never reach the chat
  {
    let s: Settings = {};
    const blocked = (id: unknown) => {
      if (typeof id !== 'string') return false;
      const R = store('RelationshipStore');
      try { return !!(R?.isBlocked?.(id) || (s.ignored && R?.isIgnored?.(id))); } catch { return false; }
    };
    const hook = (a: any) => {
      if (a.type === 'MESSAGE_CREATE' && blocked(a.message?.author?.id)) return null;
      if ((a.type === 'LOAD_MESSAGES_SUCCESS' || a.type === 'LOAD_MESSAGES_AROUND_SUCCESS') && Array.isArray(a.messages)) a.messages = a.messages.filter((m: any) => !blocked(m?.author?.id));
      return a;
    };
    const pass = () => {
      for (const li of document.querySelectorAll<HTMLElement>('li[id^="chat-messages-"]')) {
        const b = blocked(messageAt(li)?.author?.id);
        if (b !== li.hasAttribute('data-zero-blocked')) li.toggleAttribute('data-zero-blocked', b);
      }
    };
    plugins.noBlockedMessages = {
      start(next) { s = next; dispatcher(); hooks.add(hook); setCss('noBlockedMessages', 'li[data-zero-blocked]{display:none!important}'); addDom(pass); },
      stop() { hooks.delete(hook); removeDom(pass); document.querySelectorAll('[data-zero-blocked]').forEach((x) => x.removeAttribute('data-zero-blocked')); setCss('noBlockedMessages', null); },
    };
  }

  // NoMaskedUrlPaste: a link pasted over selected text replaces it, like a normal paste
  {
    const onPaste = (e: ClipboardEvent) => {
      if (!e.isTrusted || !e.clipboardData || e.clipboardData.files.length) return;
      const box = (e.target as Element | null)?.closest?.('[role="textbox"][contenteditable="true"]');
      const sel = window.getSelection();
      const text = e.clipboardData.getData('text/plain').trim();
      if (!box || !sel || sel.isCollapsed || !/^https?:\/\/\S+$/.test(text)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      document.execCommand('insertText', false, text);
    };
    plugins.noMaskedUrlPaste = { start() { document.addEventListener('paste', onPaste, true); }, stop() { document.removeEventListener('paste', onPaste, true); } };
  }

  // CopyFileContents
  {
    const TEXT = /\.(txt|md|log|json|jsonc|ya?ml|toml|ini|cfg|conf|csv|tsv|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|kts|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|ps1|bat|cmd|lua|sql|swift|dart|r|diff|patch|env\.example|gradle|properties)$/i;
    const COPY = 'M8 3h9a2 2 0 0 1 2 2v12h-2V5H8V3Zm-3 4h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm0 2v11h9V9H5Z';
    const pass = () => {
      for (const a of document.querySelectorAll<HTMLAnchorElement>('[id^="message-accessories-"] a[href^="https://cdn.discordapp.com/attachments/"]')) {
        let path = '';
        try { path = new URL(a.href).pathname; } catch { continue; }
        if (!TEXT.test(path) || a.parentElement?.querySelector(':scope > .zero-cfc')) continue;
        const b = el('button', { type: 'button', class: 'zero-cfc', title: 'Copy file contents', 'aria-label': 'Copy file contents', onclick: async (e: MouseEvent) => {
          e.preventDefault(); e.stopPropagation();
          try {
            const r = await fetch(a.href);
            const len = Number(r.headers.get('content-length') || 0);
            if (!r.ok || len > 1048576) throw new Error(len > 1048576 ? 'big' : 'http');
            const text = await r.text();
            if (text.length > 1048576) throw new Error('big');
            copy(text, 'File contents copied.');
          } catch (err) { toast(String((err as Error)?.message) === 'big' ? 'This file is over 1 MB.' : 'Could not read this file.'); }
        } });
        b.append(svgOf(COPY, 16));
        a.after(b);
      }
    };
    plugins.copyFileContents = {
      start() { ensureUiCss(); setCss('copyFileContents', '.zero-cfc{display:inline-grid;place-items:center;width:24px;height:24px;margin-left:4px;border:0;border-radius:4px;background:none;color:var(--interactive-normal,#b5bac1);cursor:pointer;vertical-align:middle}.zero-cfc:hover{color:var(--interactive-hover,#dbdee1);background:var(--background-modifier-hover,rgba(255,255,255,.06))}'); addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll('.zero-cfc').forEach((x) => x.remove()); setCss('copyFileContents', null); releaseUi(); },
    };
  }

  // SilentTyping: Discord's "start typing" action does nothing while this is on
  {
    let T: any = null; let orig: any = null;
    plugins.silentTyping = {
      start() {
        if (!T) eachExport((v) => { if (typeof v === 'object' && ownProp(v, 'startTyping') && ownProp(v, 'stopTyping')) { T = v; return true; } return false; });
        if (!T) throw new Error('typing actions not found');
        orig = T.startTyping;
        T.startTyping = function zeroNoTyping() { return Promise.resolve(); };
      },
      stop() { if (T && orig) T.startTyping = orig; orig = null; },
    };
  }

  // JumpToTop
  {
    const UP = 'M12 4 5 11l1.4 1.4L11 7.8V20h2V7.8l4.6 4.6L19 11l-7-7Zm-7-2h14v2H5V2Z';
    const pass = () => {
      const bar = headerBar();
      if (!bar || bar.querySelector(':scope > .zero-jtt')) return;
      const b = el('button', { type: 'button', class: 'zero-hbtn zero-jtt', title: 'Jump to the first message', 'aria-label': 'Jump to the first message', onclick: () => {
        const channelId = selectedChannelId();
        if (channelId) try { messageActions()?.jumpToMessage({ channelId, messageId: '1', flash: false, jumpType: 'INSTANT' }); } catch { toast('Could not jump.'); }
      } });
      b.append(svgOf(UP, 22));
      bar.prepend(b);
    };
    plugins.jumpToTop = {
      start() { if (!messageActions()) throw new Error('message actions not found'); setCss('zeroBtns', BTN_CSS); addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll('.zero-jtt').forEach((x) => x.remove()); },
    };
  }

  // TypingIndicator: dots next to channels and DMs where someone types
  {
    let s: Settings = {}; let off: (() => void)[] = []; let timer = 0; let shown = false;
    const typers = (channelId: string): string[] => {
      const T = store('TypingStore'); const R = store('RelationshipStore');
      const users = Object.keys(T?.getTypingUsers?.(channelId) ?? {});
      return users.filter((u) => u !== me() && !R?.isBlocked?.(u));
    };
    const mark = (host: Element | null, channelId: string) => {
      if (!host) return;
      let dot = host.querySelector<HTMLElement>(':scope > .zero-typing');
      const ids = typers(channelId);
      if (ids.length && !s.muted) {
        const ch = store('ChannelStore')?.getChannel?.(channelId);
        if (ch?.guild_id && store('UserGuildSettingsStore')?.isChannelMuted?.(ch.guild_id, channelId)) ids.length = 0;
      }
      if (!ids.length) { dot?.remove(); return; }
      shown = true;
      const guild = guildOf(channelId);
      const names = ids.slice(0, 3).map((id) => nameOf(store('UserStore')?.getUser?.(id), guild));
      const title = names.join(', ') + (ids.length > 3 ? ` and ${ids.length - 3} more` : '') + (ids.length > 1 ? ' are typing…' : ' is typing…');
      if (!dot) { dot = h('span', 'zero-typing'); dot.append(h('i', ''), h('i', ''), h('i', '')); host.append(dot); }
      if (dot.title !== title) dot.title = title;
    };
    const pass = () => {
      shown = false;
      for (const item of document.querySelectorAll('[data-list-item-id^="channels___"]')) {
        const id = item.getAttribute('data-list-item-id')!.slice('channels___'.length);
        if (/^\d{15,22}$/.test(id)) mark(item.querySelector('[class*="name_"]')?.parentElement ?? item, id);
      }
      if (s.dms) for (const a of document.querySelectorAll('a[href^="/channels/@me/"]')) {
        const id = a.getAttribute('href')!.split('/')[3] ?? '';
        if (/^\d{15,22}$/.test(id)) mark(a.querySelector('[class*="nameAndDecorators_"]') ?? a.querySelector('[class*="name_"]'), id);
      }
    };
    plugins.typingIndicator = {
      start(next) {
        s = next;
        setCss('typingIndicator', '.zero-typing{display:inline-flex;gap:2px;align-items:center;margin-left:6px;flex:none;vertical-align:middle}.zero-typing i{width:4px;height:4px;border-radius:50%;background:var(--interactive-normal,#b5bac1);animation:zero-typing 1.2s infinite ease-in-out}.zero-typing i:nth-child(2){animation-delay:.15s}.zero-typing i:nth-child(3){animation-delay:.3s}@keyframes zero-typing{0%,60%,100%{opacity:.35;transform:none}30%{opacity:1;transform:translateY(-2px)}}@media (prefers-reduced-motion:reduce){.zero-typing i{animation:none}}');
        addDom(pass);
        off = [on('TYPING_START', schedule), on('TYPING_STOP', schedule), on('MESSAGE_CREATE', schedule)];
        timer = window.setInterval(() => { if (shown) schedule(); }, 3000);
      },
      stop() { removeDom(pass); off.forEach((f) => f()); off = []; clearInterval(timer); document.querySelectorAll('.zero-typing').forEach((x) => x.remove()); setCss('typingIndicator', null); },
    };
  }

  // ShowMeYourName: drawn with CSS from data attributes, so Discord's own name (and its click) stays as it is
  {
    let s: Settings = {};
    const pass = () => {
      for (const wrap of document.querySelectorAll('[id^="message-username-"]')) {
        const nameEl = wrap.querySelector<HTMLElement>('[class*="username_"]');
        if (!nameEl) continue;
        const msg = messageAt(wrap.closest('li[id^="chat-messages-"]'));
        const u = msg?.author;
        const shownName = u ? nameOf(u, guildOf(msg.channel_id)) : '';
        const differs = !!u && !u.bot && typeof u.username === 'string' && shownName.toLowerCase() !== u.username.toLowerCase();
        if (!differs) { if (nameEl.hasAttribute('data-zero-smyn')) { nameEl.removeAttribute('data-zero-smyn'); nameEl.removeAttribute('data-zero-name'); nameEl.removeAttribute('data-zero-nick'); } continue; }
        if (nameEl.getAttribute('data-zero-name') !== u.username) nameEl.setAttribute('data-zero-name', u.username);
        if (nameEl.getAttribute('data-zero-nick') !== shownName) nameEl.setAttribute('data-zero-nick', shownName);
        if (nameEl.getAttribute('data-zero-smyn') !== s.mode) nameEl.setAttribute('data-zero-smyn', s.mode);
      }
    };
    plugins.showMeYourName = {
      start(next) {
        s = next;
        setCss('showMeYourName', '[data-zero-smyn="nick-user"]::after{content:" (" attr(data-zero-name) ")";opacity:.6;font-weight:500}'
          + '[data-zero-smyn="user-nick"],[data-zero-smyn="user"]{font-size:0!important}'
          + '[data-zero-smyn="user-nick"]::before{content:attr(data-zero-name);font-size:1rem}[data-zero-smyn="user-nick"]::after{content:" (" attr(data-zero-nick) ")";font-size:1rem;opacity:.6;font-weight:500}'
          + '[data-zero-smyn="user"]::before{content:attr(data-zero-name);font-size:1rem}');
        addDom(pass);
      },
      stop() { removeDom(pass); document.querySelectorAll('[data-zero-smyn]').forEach((x) => { x.removeAttribute('data-zero-smyn'); x.removeAttribute('data-zero-name'); x.removeAttribute('data-zero-nick'); }); setCss('showMeYourName', null); },
    };
  }

  // IrcColors
  {
    let s: Settings = {};
    const hue = (id: string) => { let x = 0; for (let i = 0; i < id.length; i++) x = (x * 31 + id.charCodeAt(i)) >>> 0; return x % 360; };
    const pass = () => {
      for (const nameEl of document.querySelectorAll<HTMLElement>('[id^="message-username-"] [class*="username_"]')) {
        if (nameEl.hasAttribute('data-zero-irc')) continue;
        if (!s.all && nameEl.style.color) continue; // keeps role colors
        const id = messageAt(nameEl.closest('li[id^="chat-messages-"]'))?.author?.id;
        if (!id) continue;
        nameEl.setAttribute('data-zero-irc', '');
        nameEl.style.setProperty('--zero-irc', `hsl(${hue(id)} 70% 68%)`);
      }
    };
    plugins.ircColors = {
      start(next) { s = next; setCss('ircColors', '[data-zero-irc]{color:var(--zero-irc)!important}'); addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll<HTMLElement>('[data-zero-irc]').forEach((x) => { x.removeAttribute('data-zero-irc'); x.style.removeProperty('--zero-irc'); }); setCss('ircColors', null); },
    };
  }

  // CSS-only tweaks
  plugins.fixCodeblockGap = { start() { setCss('fixCodeblockGap', '[class*="markup_"] pre+br,[class*="markup_"] pre~br:first-of-type{display:none}'); }, stop() { setCss('fixCodeblockGap', null); } };
  plugins.noTypingAnimation = { start() { setCss('noTypingAnimation', '[class*="typing_"] *,[class*="typingDots_"] *,[class*="dots_"] circle{animation:none!important}'); }, stop() { setCss('noTypingAnimation', null); } };

  // VcNarrator: who joins, leaves or moves in your voice channel, read out by the system's speech voices
  {
    let s: Settings = {};
    const say = (text: string) => {
      try {
        const u = new SpeechSynthesisUtterance(text);
        u.rate = Number(s.rate) || 1.1;
        window.speechSynthesis.speak(u);
      } catch { /* no speech voices */ }
    };
    const hook = (a: any) => {
      if (a.type !== 'VOICE_STATE_UPDATES' || !Array.isArray(a.voiceStates)) return a;
      const mine = voiceChannel(); const myId = me(); const VS = store('VoiceStateStore');
      for (const vs of a.voiceStates) {
        const uid = vs?.userId; if (typeof uid !== 'string') continue;
        const before = VS?.getVoiceStateForUser?.(uid) ?? null; // still the old state: this runs before Discord's stores
        const was = before?.channelId ?? null; const now = vs.channelId ?? null;
        if (uid === myId) {
          if (!s.self || !before || was !== now) continue;
          if (!!before.selfDeaf !== !!vs.selfDeaf) say(vs.selfDeaf ? 'Deafened' : 'Undeafened');
          else if (!!before.selfMute !== !!vs.selfMute) say(vs.selfMute ? 'Muted' : 'Unmuted');
          continue;
        }
        if (!mine || was === now || (was !== mine && now !== mine)) continue;
        const u = store('UserStore')?.getUser?.(uid);
        const who = s.names === 'user' ? u?.username ?? 'Someone' : nameOf(u, vs.guildId ?? guildOf(mine));
        if (now === mine) { if (was && s.moves) say(`${who} moved in`); else if (s.joins) say(`${who} joined`); }
        else if (now && s.moves) say(`${who} moved to ${store('ChannelStore')?.getChannel?.(now)?.name ?? 'another channel'}`);
        else if (s.joins) say(`${who} left`);
      }
      return a;
    };
    plugins.vcNarrator = {
      start(next) { s = next; if (!('speechSynthesis' in window)) throw new Error('no speech'); dispatcher(); hooks.add(hook); },
      stop() { hooks.delete(hook); try { window.speechSynthesis.cancel(); } catch { /* ignore */ } },
    };
  }

  // VoiceChatDoubleClick: one click on a voice channel does nothing, a double click joins
  {
    const onClick = (e: MouseEvent) => {
      if (e.detail !== 1 || e.button !== 0) return;
      const t = e.target as Element | null;
      const item = t?.closest?.('[data-list-item-id^="channels___"]');
      if (!item) return;
      const inner = t!.closest('button,[role="button"]');
      if (inner && inner !== item && item.contains(inner)) return; // the small icons (invite, settings) keep working
      const ch = store('ChannelStore')?.getChannel?.(item.getAttribute('data-list-item-id')!.slice('channels___'.length));
      if (ch?.type !== 2 && ch?.type !== 13) return;
      e.preventDefault(); e.stopPropagation();
    };
    plugins.voiceChatDoubleClick = { start() { document.addEventListener('click', onClick, true); }, stop() { document.removeEventListener('click', onClick, true); } };
  }

  // UserVoiceShow
  {
    let s: Settings = {}; let off: (() => void) | null = null;
    const SPEAKER = 'M11.4 3.2A1 1 0 0 1 13 4v16a1 1 0 0 1-1.6.8L6.7 17H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2.7l4.7-3.8ZM15.5 8.4a1 1 0 0 1 1.4.1 5.5 5.5 0 0 1 0 7 1 1 0 1 1-1.5-1.3 3.5 3.5 0 0 0 0-4.4 1 1 0 0 1 .1-1.4Z';
    const mark = (host: Element | null, uid: string | null) => {
      if (!host) return;
      let icon = host.querySelector<HTMLElement>(':scope > .zero-uvs');
      const vs = uid ? store('VoiceStateStore')?.getVoiceStateForUser?.(uid) : null;
      const ch = vs?.channelId ? store('ChannelStore')?.getChannel?.(vs.channelId) : null;
      if (!ch) { icon?.remove(); return; }
      const g = ch.guild_id ? store('GuildStore')?.getGuild?.(ch.guild_id) : null;
      const title = `In voice: ${ch.name ? '🔊 ' + ch.name : 'a call'}${g ? ' (' + g.name + ')' : ''}`;
      if (icon && icon.dataset.ch === ch.id) return;
      icon?.remove();
      icon = el('span', { class: 'zero-uvs', title, role: 'button', tabindex: '0', onclick: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); navigate(`/channels/${ch.guild_id ?? '@me'}/${ch.id}`); } });
      icon.dataset.ch = ch.id; icon.append(svgOf(SPEAKER, 14));
      host.append(icon);
    };
    const pass = () => {
      if (s.memberList) for (const row of document.querySelectorAll('[class*="member_"] [class*="nameAndDecorators_"]')) mark(row, userIdOf(row));
      if (s.dms) {
        const C = store('ChannelStore');
        for (const a of document.querySelectorAll('a[href^="/channels/@me/"]')) {
          const ch = C?.getChannel?.(a.getAttribute('href')!.split('/')[3]);
          if (ch?.type === 1) mark(a.querySelector('[class*="nameAndDecorators_"]') ?? a.querySelector('[class*="name_"]'), ch.recipients?.[0] ?? ch.getRecipientId?.() ?? null);
        }
      }
      if (s.messages) for (const name of document.querySelectorAll('[id^="message-username-"]')) mark(name.parentElement, messageAt(name.closest('li[id^="chat-messages-"]'))?.author?.id ?? null);
    };
    plugins.userVoiceShow = {
      start(next) {
        s = next;
        setCss('userVoiceShow', '.zero-uvs{display:inline-grid;place-items:center;margin-left:4px;color:var(--interactive-normal,#b5bac1);cursor:pointer;vertical-align:middle;flex:none}.zero-uvs:hover{color:var(--interactive-hover,#dbdee1)}');
        addDom(pass); off = on('VOICE_STATE_UPDATES', schedule);
      },
      stop() { removeDom(pass); off?.(); off = null; document.querySelectorAll('.zero-uvs').forEach((x) => x.remove()); setCss('userVoiceShow', null); },
    };
  }

  // StreamerModeOnStream
  {
    let offs: (() => void)[] = []; let turnedOn = false;
    const mine = (a: any) => typeof a.streamKey === 'string' && a.streamKey.endsWith(':' + me());
    const set = (value: boolean) => dispatcher()?.dispatch({ type: 'STREAMER_MODE_UPDATE', key: 'enabled', value });
    plugins.streamerModeOnStream = {
      start() {
        offs = [
          on('STREAM_CREATE', (a) => { if (mine(a) && !store('StreamerModeStore')?.enabled) { set(true); turnedOn = true; } }),
          on('STREAM_DELETE', (a) => { if (mine(a) && turnedOn) { set(false); turnedOn = false; } }),
        ];
      },
      stop() { offs.forEach((f) => f()); offs = []; turnedOn = false; },
    };
  }

  // NotificationVolume and OnePingPerDM (Discord's own sounds, see soundHook)
  {
    let vol = 0.5;
    plugins.notificationVolume = {
      start(next) { vol = (Number(next.volume) || 50) / 100; soundHook('notificationVolume', () => vol); },
      stop() { soundHook('notificationVolume', null); },
    };
    let s: Settings = {}; let muteAt = 0;
    const hook = (a: any) => {
      if (a.type !== 'MESSAGE_CREATE' || a.optimistic) return a;
      const id = a.channelId ?? a.message?.channel_id;
      const ch = id ? store('ChannelStore')?.getChannel?.(id) : null;
      if (!ch || !(ch.type === 1 || (s.groups && ch.type === 3)) || a.message?.author?.id === me()) return a;
      const R = store('ReadStateStore');
      // still unread from an earlier message (this runs before Discord counts the new one): no second ping
      if (R?.hasUnread?.(id) || (R?.getMentionCount?.(id) ?? 0) > 0) muteAt = Date.now();
      return a;
    };
    plugins.onePingPerDm = {
      start(next) {
        s = next; dispatcher(); hooks.add(hook);
        soundHook('onePingPerDm', (n) => { if (/^message\d$/.test(n) && muteAt && Date.now() - muteAt < 2000) { muteAt = 0; return 'mute'; } });
      },
      stop() { hooks.delete(hook); soundHook('onePingPerDm', null); },
    };
  }

  // CustomIdle: Discord says "idle" after 10 minutes; this one waits longer, or never
  {
    let s: Settings = {}; let timer = 0;
    const hook = (a: any) => {
      if (a.type !== 'IDLE' || a.zero) return a;
      clearTimeout(timer);
      if (!a.idle || s.minutes === '10') return a;
      if (s.minutes === 'never') return null;
      const wait = Math.max(0, (Number(s.minutes) - 10) * 60000);
      timer = window.setTimeout(() => dispatcher()?.dispatch({ ...a, zero: true }), wait);
      return null;
    };
    plugins.customIdle = { start(next) { s = next; dispatcher(); hooks.add(hook); }, stop() { hooks.delete(hook); clearTimeout(timer); } };
  }

  // ColorSighted: every status drawn as a plain dot (the colors stay)
  {
    const RE = /^url\(#svg-mask-status-(idle|dnd|offline|streaming)\)$/;
    const pass = () => {
      for (const n of document.querySelectorAll('[mask^="url(#svg-mask-status-"]')) {
        const m = n.getAttribute('mask') ?? '';
        if (RE.test(m)) { n.setAttribute('data-zero-mask', m); n.setAttribute('mask', 'url(#svg-mask-status-online)'); }
      }
    };
    plugins.colorSighted = {
      start() { addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll('[data-zero-mask]').forEach((n) => { n.setAttribute('mask', n.getAttribute('data-zero-mask')!); n.removeAttribute('data-zero-mask'); }); },
    };
  }

  // BlurNSFW
  {
    let off: (() => void) | null = null;
    const sync = () => {
      const ch = store('ChannelStore')?.getChannel?.(selectedChannelId());
      let nsfw = false;
      try { nsfw = !!(ch && (ch.nsfw || ch.isNSFW?.())); } catch { /* not nsfw */ }
      if (nsfw !== document.documentElement.hasAttribute('data-zero-nsfw')) document.documentElement.toggleAttribute('data-zero-nsfw', nsfw);
    };
    plugins.blurNsfw = {
      start(s) {
        const b = Number(s.amount) || 24;
        setCss('blurNsfw', `html[data-zero-nsfw] [id^="message-accessories-"] :is(img,video,canvas){filter:blur(${b}px);transition:filter .2s}html[data-zero-nsfw] [id^="message-accessories-"] :is([class*="imageWrapper_"],[class*="wrapper_"],[class*="mosaicItem"]):hover :is(img,video,canvas),html[data-zero-nsfw] [id^="message-accessories-"] :is(img,video):hover{filter:none}`);
        addDom(sync); off = on('CHANNEL_SELECT', () => window.setTimeout(sync));
      },
      stop() { removeDom(sync); off?.(); off = null; document.documentElement.removeAttribute('data-zero-nsfw'); setCss('blurNsfw', null); },
    };
  }

  // ImageFilename
  {
    const pass = () => {
      for (const img of document.querySelectorAll<HTMLImageElement>('[id^="message-accessories-"] img:not([title]):not([class*="emoji"])')) {
        const src = img.closest('a')?.href || img.currentSrc || img.src;
        let name = '';
        try { name = decodeURIComponent(new URL(src).pathname.split('/').pop() ?? ''); } catch { continue; }
        if (name && name.length < 200) img.title = name;
      }
    };
    plugins.imageFilename = { start() { addDom(pass); }, stop() { removeDom(pass); } };
  }

  // AlwaysAnimate: animated avatars, icons and banners ("a_" pictures) always ask for the animated version
  {
    const pass = () => {
      for (const img of document.querySelectorAll<HTMLImageElement>('img[src*="/a_"]')) {
        let u: URL;
        try { u = new URL(img.src); } catch { continue; }
        if (!/^(cdn\.discordapp\.com|media\.discordapp\.net)$/.test(u.hostname) || !/^\/(avatars|icons|banners|guilds\/\d+\/users\/\d+\/avatars)\//.test(u.pathname)) continue;
        if (u.searchParams.get('animated') === 'true' || u.pathname.endsWith('.gif')) continue;
        u.searchParams.set('animated', 'true');
        img.src = u.toString();
      }
    };
    plugins.alwaysAnimate = { start() { addDom(pass); }, stop() { removeDom(pass); } };
  }

  // ThemeAttributes
  {
    const set = (n: Element, k: string, v: string | null) => { if (v === null) { if (n.hasAttribute(k)) n.removeAttribute(k); } else if (n.getAttribute(k) !== v) n.setAttribute(k, v); };
    const pass = () => {
      const mine = me();
      for (const li of document.querySelectorAll('li[id^="chat-messages-"]')) {
        const a = messageAt(li)?.author;
        set(li, 'data-author-id', a?.id ?? null); set(li, 'data-author-username', a?.username ?? null);
        set(li, 'data-is-self', a ? String(a.id === mine) : null); set(li, 'data-is-bot', a ? String(!!a.bot) : null);
      }
      for (const row of document.querySelectorAll('[class*="member_"][class*="container_"], div[class*="member_"]')) set(row, 'data-user-id', userIdOf(row));
      for (const a of document.querySelectorAll('a[href^="/channels/@me/"]')) {
        const ch = store('ChannelStore')?.getChannel?.(a.getAttribute('href')!.split('/')[3]);
        set(a, 'data-user-id', ch?.type === 1 ? ch.recipients?.[0] ?? null : null);
      }
    };
    plugins.themeAttributes = {
      start() { addDom(pass); },
      stop() { removeDom(pass); for (const k of ['data-author-id', 'data-author-username', 'data-is-self', 'data-is-bot', 'data-user-id']) document.querySelectorAll(`[${k}]`).forEach((n) => n.removeAttribute(k)); },
    };
  }

  // MemberCount
  {
    let s: Settings = {};
    const fmt = (n: number) => n.toLocaleString();
    const pass = () => {
      const wrap = document.querySelector('[class*="membersWrap_"]');
      const guildId = store('SelectedGuildStore')?.getGuildId?.() ?? null;
      let box = document.querySelector<HTMLElement>('.zero-mc');
      if (!wrap || !guildId) { box?.remove(); return; }
      const total = store('GuildMemberCountStore')?.getMemberCount?.(guildId) ?? null;
      let online: number | null = store('GuildMemberCountStore')?.getOnlineCount?.(guildId) ?? null;
      if (online === null) {
        const groups = store('ChannelMemberStore')?.getProps?.(guildId, selectedChannelId())?.groups;
        if (Array.isArray(groups)) online = groups.filter((g: any) => g.id !== 'offline').reduce((n: number, g: any) => n + (Number(g.count) || 0), 0);
      }
      const voice = s.voice ? Object.keys(store('VoiceStateStore')?.getVoiceStates?.(guildId) ?? {}).length : 0;
      if (total === null && online === null) { box?.remove(); return; }
      const parts: [string, string][] = [];
      if (online !== null) parts.push(['zero-mc-on', `${fmt(online)} online`]);
      if (total !== null) parts.push(['zero-mc-all', `${fmt(total)} members`]);
      if (voice) parts.push(['zero-mc-vc', `${fmt(voice)} in voice`]);
      const sig = JSON.stringify(parts);
      if (box && box.dataset.sig === sig && box.parentElement === wrap) return;
      box?.remove();
      box = h('div', 'zero-mc'); box.dataset.sig = sig;
      for (const [cls, t] of parts) box.append(h('span', cls, t));
      wrap.prepend(box);
    };
    plugins.memberCount = {
      start(next) {
        s = next;
        setCss('memberCount', '.zero-mc{display:flex;flex-wrap:wrap;gap:4px 12px;padding:12px 16px 4px;font-size:12px;font-weight:600;color:var(--channels-default,#949ba4)}.zero-mc span::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:0}.zero-mc-on::before{background:#23a55a}.zero-mc-all::before{background:#80848e}.zero-mc-vc::before{background:var(--brand-500,#5865f2)}');
        addDom(pass);
      },
      stop() { removeDom(pass); document.querySelectorAll('.zero-mc').forEach((x) => x.remove()); setCss('memberCount', null); },
    };
  }

  // ServerListIndicators
  {
    let s: Settings = {}; let off: (() => void)[] = [];
    const pass = () => {
      const home = document.querySelector('[data-list-item-id="guildsnav___home"]');
      const item = home?.closest('[class*="listItem_"]') ?? null;
      let box = document.querySelector<HTMLElement>('.zero-sli');
      if (!item) { box?.remove(); return; }
      const lines: string[] = [];
      if (s.show !== 'servers') {
        const P = store('PresenceStore'); const ids: string[] = store('RelationshipStore')?.getFriendIDs?.() ?? [];
        lines.push(`${ids.filter((id) => (P?.getStatus?.(id) ?? 'offline') !== 'offline').length} online`);
      }
      if (s.show !== 'friends') {
        const G = store('GuildStore');
        const n = G?.getGuildCount?.() ?? Object.keys(G?.getGuilds?.() ?? {}).length;
        lines.push(`${n} servers`);
      }
      const t = lines.join('\n');
      if (box && box.textContent === t && box.previousElementSibling === item) return;
      box?.remove();
      box = h('div', 'zero-sli', t);
      item.after(box);
    };
    plugins.serverListIndicators = {
      start(next) {
        s = next;
        setCss('serverListIndicators', '.zero-sli{white-space:pre-line;text-align:center;font-size:10px;line-height:13px;font-weight:600;color:var(--text-muted,#949ba4);padding:2px 0 6px;width:72px}');
        addDom(pass); off = [on('PRESENCE_UPDATES', schedule), on('RELATIONSHIP_ADD', schedule), on('RELATIONSHIP_REMOVE', schedule), on('GUILD_CREATE', schedule), on('GUILD_DELETE', schedule)];
      },
      stop() { removeDom(pass); off.forEach((f) => f()); off = []; document.querySelectorAll('.zero-sli').forEach((x) => x.remove()); setCss('serverListIndicators', null); },
    };
  }

  // ImageZoom: a magnifier over pictures in Discord's media viewer
  {
    let s: Settings = {}; let lens: HTMLElement | null = null; let zoom = 2; let size = 220; let held = false; let cur: HTMLImageElement | null = null;
    const target = (t: EventTarget | null): HTMLImageElement | null => {
      const img = t instanceof HTMLImageElement ? t : null;
      if (!img || !img.closest('[role="dialog"],[class*="layer_"] [class*="modal"]') || img.closest('li[id^="chat-messages-"]')) return null;
      const r = img.getBoundingClientRect();
      return r.width >= 120 && r.height >= 120 && /^https:\/\/(cdn|media)\.discordapp\.(com|net)\//.test(img.currentSrc || img.src) ? img : null;
    };
    const full = (src: string) => { try { const u = new URL(src); u.searchParams.delete('width'); u.searchParams.delete('height'); return u.toString(); } catch { return src; } };
    const hide = () => { lens?.remove(); lens = null; cur = null; };
    const draw = (e: MouseEvent, img: HTMLImageElement) => {
      const r = img.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (x < 0 || y < 0 || x > r.width || y > r.height) { hide(); return; }
      if (!lens || cur !== img) { lens?.remove(); lens = h('div', 'zero-lens'); lens.style.backgroundImage = `url("${full(img.currentSrc || img.src).replace(/"/g, '%22')}")`; document.body.append(lens); cur = img; }
      lens.style.width = lens.style.height = size + 'px';
      lens.style.borderRadius = s.square ? '8px' : '50%';
      lens.style.left = e.clientX - size / 2 + 'px'; lens.style.top = e.clientY - size / 2 + 'px';
      lens.style.backgroundSize = `${r.width * zoom}px ${r.height * zoom}px`;
      lens.style.backgroundPosition = `${-(x * zoom - size / 2)}px ${-(y * zoom - size / 2)}px`;
    };
    const onMove = (e: MouseEvent) => { const img = target(e.target); if (!img || (s.hold && !held)) { if (lens) hide(); return; } draw(e, img); };
    const onWheel = (e: WheelEvent) => {
      const img = target(e.target); if (!img || !lens) return;
      e.preventDefault(); e.stopPropagation();
      if (e.shiftKey) size = Math.max(80, Math.min(600, size * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      else zoom = Math.max(1.2, Math.min(12, zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
      draw(e, img);
    };
    const onDown = (e: MouseEvent) => { if (e.button === 0 && target(e.target)) { held = true; if (s.hold) { e.preventDefault(); onMove(e); } } };
    const onUp = () => { held = false; if (s.hold) hide(); };
    plugins.imageZoom = {
      start(next) {
        s = next; zoom = Number(s.zoom) || 2;
        setCss('imageZoom', '.zero-lens{position:fixed;z-index:100003;pointer-events:none;background-repeat:no-repeat;background-color:#000;box-shadow:0 0 0 2px rgba(255,255,255,.85),0 8px 24px rgba(0,0,0,.5)}');
        document.addEventListener('mousemove', onMove, true); document.addEventListener('wheel', onWheel, { capture: true, passive: false });
        document.addEventListener('mousedown', onDown, true); document.addEventListener('mouseup', onUp, true); window.addEventListener('blur', hide);
      },
      stop() {
        document.removeEventListener('mousemove', onMove, true); document.removeEventListener('wheel', onWheel, true);
        document.removeEventListener('mousedown', onDown, true); document.removeEventListener('mouseup', onUp, true); window.removeEventListener('blur', hide);
        hide(); setCss('imageZoom', null);
      },
    };
  }

  // PictureInPicture
  {
    const PIP = 'M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm1 2v10h16V7H4Zm8 4h7v5h-7v-5Z';
    const pass = () => {
      if (!(document as any).pictureInPictureEnabled) return;
      for (const v of document.querySelectorAll<HTMLVideoElement>('[id^="message-accessories-"] video')) {
        const box = v.parentElement;
        if (!box || box.querySelector(':scope > .zero-pip')) continue;
        if (getComputedStyle(box).position === 'static') box.style.position = 'relative';
        const b = el('button', { type: 'button', class: 'zero-pip', title: 'Picture in picture', 'aria-label': 'Picture in picture', onclick: (e: MouseEvent) => {
          e.preventDefault(); e.stopPropagation();
          const doc = document as any;
          (doc.pictureInPictureElement === v ? doc.exitPictureInPicture() : (v as any).requestPictureInPicture()).catch(() => toast('Picture in picture is not available for this video.'));
        } });
        b.append(svgOf(PIP, 18));
        box.append(b);
      }
    };
    plugins.pictureInPicture = {
      start() { ensureUiCss(); setCss('pictureInPicture', '.zero-pip{position:absolute;top:8px;left:8px;z-index:2;width:30px;height:30px;display:grid;place-items:center;border:0;border-radius:6px;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;opacity:0;transition:opacity .15s}:hover>.zero-pip,.zero-pip:focus-visible{opacity:1}'); addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll('.zero-pip').forEach((x) => x.remove()); setCss('pictureInPicture', null); releaseUi(); },
    };
  }

  // ServerInfo: a tab of the ZERO panel about the server you are in
  {
    let off: (() => void) | null = null;
    const created = (id: string) => new Date(Math.floor(Number(id) / 4194304) + 1420070400000);
    const render = (host: HTMLElement) => {
      const gid = store('SelectedGuildStore')?.getGuildId?.() ?? null;
      const g = gid ? store('GuildStore')?.getGuild?.(gid) : null;
      if (!g) { host.append(el('div', { class: 'zero-empty', text: 'Open a server to see its info.' })); return; }
      const owner = g.ownerId ? store('UserStore')?.getUser?.(g.ownerId) : null;
      const chans = store('GuildChannelStore')?.getChannels?.(gid);
      const text = (chans?.SELECTABLE ?? []).length; const voice = (chans?.VOCAL ?? []).length;
      const roles = store('GuildRoleStore')?.getSortedRoles?.(gid)?.length ?? Object.keys(store('GuildStore')?.getRoles?.(gid) ?? g.roles ?? {}).length;
      const emojis = store('EmojiStore')?.getGuildEmoji?.(gid)?.length ?? null;
      const joined = store('GuildMemberStore')?.getMember?.(gid, me())?.joinedAt;
      const rows: [string, string][] = [
        ['Owner', owner ? `${owner.globalName ?? owner.username} (@${owner.username})` : g.ownerId ?? '?'],
        ['Created', created(g.id).toLocaleString()],
        ['You joined', joined ? new Date(joined).toLocaleString() : '?'],
        ['Members', String(store('GuildMemberCountStore')?.getMemberCount?.(gid) ?? '?')],
        ['Channels', `${text} text · ${voice} voice`],
        ['Roles', String(roles || '?')],
        ['Emojis', emojis === null ? '?' : String(emojis)],
        ['Boosts', `${g.premiumSubscriberCount ?? 0} (level ${g.premiumTier ?? 0})`],
        ['Verification level', ['None', 'Low', 'Medium', 'High', 'Highest'][g.verificationLevel] ?? String(g.verificationLevel ?? '?')],
        ['Language', g.preferredLocale ?? '?'],
        ['Vanity link', g.vanityURLCode ? 'discord.gg/' + g.vanityURLCode : '—'],
      ];
      const icon = g.icon ? el('img', { src: `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.${String(g.icon).startsWith('a_') ? 'gif' : 'png'}?size=128`, alt: '', style: 'width:64px;height:64px;border-radius:16px' }) : null;
      host.append(
        el('div', { class: 'zero-row', style: 'gap:12px' }, icon, el('div', {}, el('div', { style: 'font-size:18px;font-weight:700', text: g.name }), el('div', { class: 'zero-muted', text: g.description ?? '' }))),
        el('div', { class: 'zero-card' }, ...rows.map(([k, v]) => el('div', { class: 'zero-row', style: 'justify-content:space-between;gap:12px' }, el('span', { class: 'zero-muted', text: k }), el('span', { style: 'text-align:right;overflow-wrap:anywhere', text: v })))),
        el('div', { class: 'zero-actions' },
          el('button', { type: 'button', class: 'zero-btn small', text: 'Copy server ID', onclick: () => copy(g.id) }),
          g.icon ? el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Open icon', onclick: () => window.open(`https://cdn.discordapp.com/icons/${g.id}/${g.icon}.${String(g.icon).startsWith('a_') ? 'gif' : 'png'}?size=4096`, '_blank') }) : null),
        ...((g.features?.size ?? g.features?.length) ? [el('div', { class: 'zero-muted', text: 'Features: ' + [...(g.features as Iterable<string>)].map((f) => f.toLowerCase().replace(/_/g, ' ')).join(', ') })] : []));
    };
    plugins.serverInfo = {
      start() { ensureUiCss(); addTab('serverInfo', { label: 'Server', render }); off = on('CHANNEL_SELECT', () => window.setTimeout(() => refreshHub('serverInfo'))); },
      stop() { off?.(); off = null; removeTab('serverInfo'); },
    };
  }

  // ================================================================== second batch

  // ---- entries in Discord's own user right-click menu (names, avatars, member list, DMs)
  type UserItem = { label: string; run: (uid: string, guildId: string | null, x: number, y: number) => void; when?: (uid: string, guildId: string | null) => boolean };
  const userItems = new Map<string, UserItem[]>();
  let userWatch = 0;
  const userAt = (t: Element | null): string | null => fiberFind(t, (p) => (typeof p?.user?.id === 'string' ? p.user.id : typeof p?.userId === 'string' && /^\d{15,22}$/.test(p.userId) ? p.userId : null), 40);
  function onUserMenu(e: MouseEvent): void {
    const uid = userAt(e.target as Element | null);
    if (!uid) return;
    const guildId = store('SelectedGuildStore')?.getGuildId?.() ?? null;
    const x = e.clientX, y = e.clientY;
    cancelAnimationFrame(userWatch);
    let tries = 0;
    const look = () => {
      const menu = document.querySelector<HTMLElement>('[role="menu"]');
      if (!menu || menu.querySelector('.zero-umi') || !/user/i.test(menu.id)) { if (++tries < 30) userWatch = requestAnimationFrame(look); return; }
      const sample = menu.querySelector<HTMLElement>('[role="menuitem"]');
      const scroller = sample?.closest('[role="group"]')?.parentElement ?? menu;
      const group = el('div', { role: 'group', class: 'zero-mgroup' });
      for (const items of userItems.values()) for (const it of items) {
        if (it.when && !it.when(uid, guildId)) continue;
        const b = el('div', { role: 'menuitem', tabindex: '-1', class: (sample?.className ?? '').replace(/\bfocused_\S*/g, '') + ' zero-mi zero-umi' },
          el('div', { class: sample?.querySelector('[class*="label_"]')?.className ?? '', text: it.label }));
        b.addEventListener('click', (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
          window.setTimeout(() => it.run(uid, guildId, x, y), 30);
        });
        group.append(b);
      }
      if (!group.children.length) return;
      const sep = menu.querySelector('[class*="separator_"]');
      if (sep) scroller.append(sep.cloneNode(true) as HTMLElement);
      scroller.append(group);
    };
    userWatch = requestAnimationFrame(look);
  }
  function addUserMenu(id: string, items: UserItem[]): void {
    ensureUiCss();
    if (!userItems.size) document.addEventListener('contextmenu', onUserMenu, true);
    userItems.set(id, items);
  }
  function removeUserMenu(id: string): void {
    userItems.delete(id);
    if (!userItems.size) document.removeEventListener('contextmenu', onUserMenu, true);
    releaseUi();
  }
  const userOf = (uid: string): any => store('UserStore')?.getUser?.(uid) ?? null;
  const memberOf = (gid: string | null, uid: string): any => (gid ? store('GuildMemberStore')?.getMember?.(gid, uid) ?? null : null);
  const snowflakeTime = (id: string) => Math.floor(Number(id) / 4194304) + 1420070400000;
  const avatarUrl = (u: any, size = 4096): string => {
    if (u?.avatar) return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.${String(u.avatar).startsWith('a_') ? 'gif' : 'png'}?size=${size}`;
    return `https://cdn.discordapp.com/embed/avatars/${Math.floor(Number(u?.id ?? 0) / 4194304) % 6}.png`;
  };
  const listPopup = (x: number, y: number, title: string, rows: Node[], empty: string) => {
    const body = el('div', { style: 'display:flex;flex-direction:column;gap:6px;max-height:340px;overflow:auto' }, ...(rows.length ? rows : [el('div', { class: 'zero-muted', text: empty })]));
    popup(x, y, title, body);
  };

  // ViewIcons: a full-size viewer inside Discord
  {
    let box: HTMLElement | null = null;
    const close = () => { box?.remove(); box = null; document.removeEventListener('keydown', key, true); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    const view = (url: string, title: string) => {
      close();
      const img = el('img', { src: url, alt: title, style: 'max-width:90vw;max-height:80vh;border-radius:8px;box-shadow:0 12px 40px rgba(0,0,0,.6);object-fit:contain' });
      box = el('div', { class: 'zero-ui zero-viewer', role: 'dialog', 'aria-label': title, onclick: (e: MouseEvent) => { if (e.target === box) close(); } },
        img, el('div', { class: 'zero-actions', style: 'justify-content:center' },
          el('b', { text: title, style: 'align-self:center;margin-right:8px' }),
          el('button', { type: 'button', class: 'zero-btn small primary', text: 'Save', onclick: () => { window.open(url, '_blank'); } }),
          el('button', { type: 'button', class: 'zero-btn small', text: 'Copy link', onclick: () => copy(url) }),
          el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Close', onclick: close })));
      document.body.append(box);
      document.addEventListener('keydown', key, true);
    };
    plugins.viewIcons = {
      start() {
        setCss('viewIcons', '.zero-viewer{position:fixed;inset:0;z-index:100004;background:rgba(0,0,0,.78);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px}');
        addUserMenu('viewIcons', [
          { label: 'View avatar', run: (uid) => { const u = userOf(uid); view(avatarUrl(u), (u?.globalName ?? u?.username ?? 'User') + ' · avatar'); } },
          { label: 'View server avatar', when: (uid, g) => !!memberOf(g, uid)?.avatar, run: (uid, g) => { const m = memberOf(g, uid); view(`https://cdn.discordapp.com/guilds/${g}/users/${uid}/avatars/${m.avatar}.${String(m.avatar).startsWith('a_') ? 'gif' : 'png'}?size=4096`, 'Server avatar'); } },
          { label: 'View banner', when: (uid) => !!(userOf(uid)?.banner ?? store('UserProfileStore')?.getUserProfile?.(uid)?.banner), run: (uid) => { const b = userOf(uid)?.banner ?? store('UserProfileStore')?.getUserProfile?.(uid)?.banner; view(`https://cdn.discordapp.com/banners/${uid}/${b}.${String(b).startsWith('a_') ? 'gif' : 'png'}?size=4096`, 'Banner'); } },
        ]);
      },
      stop() { removeUserMenu('viewIcons'); close(); setCss('viewIcons', null); },
    };
  }

  plugins.copyUserUrls = {
    start() { addUserMenu('copyUserUrls', [{ label: 'Copy user URL', run: (uid) => copy(`https://discord.com/users/${uid}`, 'User URL copied.') }]); },
    stop() { removeUserMenu('copyUserUrls'); },
  };

  // MutualGroupDMs
  plugins.mutualGroupDms = {
    start() {
      addUserMenu('mutualGroupDms', [{ label: 'Mutual group DMs', when: (uid) => uid !== me(), run: (uid, _g, x, y) => {
        const C = store('ChannelStore');
        const all: any[] = Object.values(C?.getMutablePrivateChannels?.() ?? C?.getPrivateChannels?.() ?? {});
        const groups = all.filter((c) => c?.type === 3 && (c.recipients ?? c.rawRecipients?.map((r: any) => r.id) ?? []).includes(uid));
        listPopup(x, y, 'Mutual group DMs', groups.map((c) => {
          const names = (c.recipients ?? []).map((id: string) => userOf(id)).filter(Boolean).map((u: any) => u.globalName ?? u.username);
          return el('button', { type: 'button', class: 'zero-btn small ghost', style: 'text-align:left;white-space:normal', text: c.name || names.join(', ') || 'Group DM', onclick: () => { closePopup(); navigate(`/channels/@me/${c.id}`); } });
        }), 'No group chat in common.');
      } }]);
    },
    stop() { removeUserMenu('mutualGroupDms'); },
  };

  // ShowConnections
  {
    const LINKS: Record<string, (c: any) => string | null> = {
      github: (c) => `https://github.com/${encodeURIComponent(c.name)}`, twitch: (c) => `https://twitch.tv/${encodeURIComponent(c.name)}`,
      youtube: (c) => `https://youtube.com/channel/${encodeURIComponent(c.id)}`, reddit: (c) => `https://reddit.com/u/${encodeURIComponent(c.name)}`,
      steam: (c) => `https://steamcommunity.com/profiles/${encodeURIComponent(c.id)}`, twitter: (c) => `https://x.com/${encodeURIComponent(c.name)}`,
      spotify: (c) => `https://open.spotify.com/user/${encodeURIComponent(c.id)}`, tiktok: (c) => `https://tiktok.com/@${encodeURIComponent(c.name)}`,
      instagram: (c) => `https://instagram.com/${encodeURIComponent(c.name)}`, bluesky: (c) => `https://bsky.app/profile/${encodeURIComponent(c.name)}`,
      mastodon: (c) => (/^@?[\w.]+@[\w.-]+$/.test(c.name) ? `https://${c.name.split('@').pop()}/@${c.name.replace(/^@/, '').split('@')[0]}` : null),
      domain: (c) => `https://${encodeURIComponent(c.name)}`, ebay: (c) => `https://ebay.com/usr/${encodeURIComponent(c.name)}`,
      paypal: () => null, xbox: () => null, playstation: () => null, battlenet: () => null, riotgames: () => null, leagueoflegends: () => null, epicgames: () => null, roblox: (c) => `https://www.roblox.com/users/${encodeURIComponent(c.id)}/profile`,
    };
    plugins.showConnections = {
      start() {
        addUserMenu('showConnections', [{ label: 'Connections', run: (uid, _g, x, y) => {
          const p = store('UserProfileStore')?.getUserProfile?.(uid);
          const list: any[] = p?.connectedAccounts ?? [];
          if (!p) { toast('Open their profile once (click their name), then try again.'); return; }
          listPopup(x, y, 'Connections', list.map((c) => {
            const href = LINKS[c.type]?.(c) ?? null;
            const label = `${c.type[0]!.toUpperCase() + c.type.slice(1)}: ${c.name}${c.verified ? ' ✓' : ''}`;
            return href ? el('button', { type: 'button', class: 'zero-btn small ghost', style: 'text-align:left', text: label, onclick: () => window.open(href, '_blank') })
              : el('div', { class: 'zero-row', style: 'justify-content:space-between' }, el('span', { text: label }), el('button', { type: 'button', class: 'zero-btn small ghost', text: 'Copy', onclick: () => copy(c.name) }));
          }), 'No connected accounts shown on their profile.');
        } }]);
      },
      stop() { removeUserMenu('showConnections'); },
    };
  }

  // PermissionsViewer
  {
    const NAMES = ['Create invite', 'Kick members', 'Ban members', 'Administrator', 'Manage channels', 'Manage server', 'Add reactions', 'View audit log', 'Priority speaker', 'Video', 'View channels', 'Send messages', 'Send TTS messages', 'Manage messages', 'Embed links', 'Attach files', 'Read message history', 'Mention @everyone and roles', 'Use external emojis', 'View server insights', 'Connect', 'Speak', 'Mute members', 'Deafen members', 'Move members', 'Use voice activity', 'Change nickname', 'Manage nicknames', 'Manage roles', 'Manage webhooks', 'Manage expressions', 'Use application commands', 'Request to speak', 'Manage events', 'Manage threads', 'Create public threads', 'Create private threads', 'Use external stickers', 'Send messages in threads', 'Use activities', 'Timeout members', 'View monetization analytics', 'Use soundboard', 'Create expressions', 'Create events', 'Use external sounds', 'Send voice messages', '', '', 'Create polls', 'Use external apps'];
    const DANGER = new Set([1, 2, 3, 4, 5, 13, 27, 28, 29, 40]);
    const rolesOf = (gid: string): Record<string, any> => {
      const R = store('GuildRoleStore');
      const r = R?.getRolesSnapshot?.(gid) ?? R?.getRoles?.(gid) ?? store('GuildStore')?.getRoles?.(gid) ?? store('GuildStore')?.getGuild?.(gid)?.roles ?? {};
      return Array.isArray(r) ? Object.fromEntries(r.map((x: any) => [x.id, x])) : r;
    };
    const bits = (v: unknown): bigint => { try { return BigInt(String(v ?? 0)); } catch { return BigInt(0); } };
    plugins.permissionsViewer = {
      start() {
        addUserMenu('permissionsViewer', [{ label: 'Permissions', when: (_u, g) => !!g, run: (uid, gid, x, y) => {
          if (!gid) return;
          const guild = store('GuildStore')?.getGuild?.(gid);
          const roles = rolesOf(gid);
          const member = memberOf(gid, uid);
          const mine = [roles[gid], ...(member?.roles ?? []).map((id: string) => roles[id])].filter(Boolean).sort((a: any, b: any) => (b.position ?? 0) - (a.position ?? 0));
          let total = BigInt(0);
          for (const r of mine) total |= bits(r.permissions);
          const owner = guild?.ownerId === uid;
          const admin = owner || (total & (BigInt(1) << BigInt(3))) !== BigInt(0);
          const allowed = NAMES.map((n, i) => [n, i] as const).filter(([n, i]) => n && (admin || (total & (BigInt(1) << BigInt(i))) !== BigInt(0)));
          const body = el('div', { style: 'display:flex;flex-direction:column;gap:8px;max-height:380px;overflow:auto' },
            owner ? el('div', { class: 'zero-tag', text: '👑 Server owner: every permission' }) : admin ? el('div', { class: 'zero-tag', text: 'Administrator: every permission' }) : null,
            sectionTitle(`Roles (${mine.length})`),
            el('div', { class: 'zero-chips' }, ...mine.map((r: any) => el('span', { class: 'zero-tag', style: r.colorString ? `border-left:3px solid ${r.colorString}` : '', text: r.id === gid ? '@everyone' : r.name }))),
            sectionTitle(`Allowed (${allowed.length})`),
            el('div', { style: 'display:flex;flex-direction:column;gap:2px' }, ...allowed.map(([n, i]) => el('div', { style: DANGER.has(i) ? 'color:var(--text-danger,#f23f43)' : '', text: '✓ ' + n }))));
          const p = popup(x, y, (userOf(uid)?.globalName ?? userOf(uid)?.username ?? 'Member') + ' · permissions', body);
          p.style.width = '340px';
        } }]);
      },
      stop() { removeUserMenu('permissionsViewer'); },
    };
  }

  // ---- marks next to names in chat (pronouns, timeout, owner crown): one shared pass
  {
    type Mark = (u: any, guildId: string | null, li: Element) => { cls: string; text?: string; title: string; svg?: string } | null;
    const marks = new Map<string, Mark>();
    let timer = 0;
    const pass = () => {
      for (const wrap of document.querySelectorAll('[id^="message-username-"]')) {
        const li = wrap.closest('li[id^="chat-messages-"]');
        const msg = messageAt(li);
        const u = msg?.author;
        const g = guildOf(msg?.channel_id ?? null);
        const host = wrap.parentElement;
        if (!host || !u || !li) continue;
        for (const [id, fn] of marks) {
          let m: ReturnType<Mark> = null;
          try { m = fn(u, g, li); } catch { m = null; }
          let node = host.querySelector<HTMLElement>(`:scope > .zero-mark-${id}`);
          if (!m) { node?.remove(); continue; }
          const sig = (m.text ?? '') + '|' + m.title;
          if (node && node.dataset.sig === sig) continue;
          node?.remove();
          node = h('span', `zero-mark zero-mark-${id} ${m.cls}`, m.text);
          node.dataset.sig = sig; node.title = m.title;
          if (m.svg) node.prepend(svgOf(m.svg, 14));
          wrap.after(node);
        }
      }
    };
    const CSS = '.zero-mark{display:inline-flex;align-items:center;gap:2px;margin-left:6px;font-size:12px;font-weight:500;color:var(--text-muted,#949ba4);vertical-align:baseline}.zero-mark-timeout{color:var(--text-danger,#f23f43)}.zero-mark-crown{color:#f0b232}';
    const setMark = (id: string, fn: Mark | null) => {
      if (fn) marks.set(id, fn); else marks.delete(id);
      if (fn && marks.size === 1) { setCss('zeroMarks', CSS); addDom(pass); timer = window.setInterval(schedule, 30000); }
      if (!marks.size) { removeDom(pass); clearInterval(timer); setCss('zeroMarks', null); }
      if (!fn) document.querySelectorAll(`.zero-mark-${id}`).forEach((x) => x.remove());
      schedule();
    };
    plugins.userMessagesPronouns = {
      start() {
        setMark('pron', (u, g) => {
          const P = store('UserProfileStore');
          const p = (g ? P?.getGuildMemberProfile?.(u.id, g)?.pronouns : '') || P?.getUserProfile?.(u.id)?.pronouns || '';
          return p ? { cls: '', text: '• ' + String(p).slice(0, 40), title: 'Pronouns' } : null;
        });
      },
      stop() { setMark('pron', null); },
    };
    const left = (t: number) => { const m = Math.ceil((t - Date.now()) / 60000); return m >= 1440 ? `${Math.round(m / 1440)}d` : m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}` : `${m}m`; };
    plugins.showTimeoutDuration = {
      start() {
        setMark('timeout', (u, g) => {
          const until = memberOf(g, u.id)?.communicationDisabledUntil;
          const t = until ? new Date(until).getTime() : 0;
          return t > Date.now() ? { cls: '', text: '⏱ ' + left(t), title: 'Timed out until ' + new Date(t).toLocaleString() } : null;
        });
      },
      stop() { setMark('timeout', null); },
    };
    const CROWN = 'M5 16 3 6l5.5 4L12 4l3.5 6L21 6l-2 10H5Zm0 2h14v2H5v-2Z';
    plugins.forceOwnerCrown = {
      start() {
        setMark('crown', (u, g) => (g && store('GuildStore')?.getGuild?.(g)?.ownerId === u.id ? { cls: '', title: 'Server owner', svg: CROWN } : null));
      },
      stop() { setMark('crown', null); },
    };
  }

  // RoleColorEverywhere and MentionAvatars: user mentions in messages, voice channel members
  {
    let rc: Settings | null = null; let av = false;
    const colorOf = (g: string | null, uid: string): string | null => memberOf(g, uid)?.colorString ?? null;
    const pass = () => {
      const g = store('SelectedGuildStore')?.getGuildId?.() ?? null;
      for (const m of document.querySelectorAll<HTMLElement>('[id^="message-content-"] [class*="mention"], [id^="message-accessories-"] [class*="mention"]')) {
        if (m.dataset.zeroUid === undefined) m.dataset.zeroUid = fiberFind(m, (p) => (typeof p?.userId === 'string' ? p.userId : typeof p?.user?.id === 'string' ? p.user.id : null), 6) ?? '';
        const uid = m.dataset.zeroUid;
        if (!uid) continue;
        if (rc?.mentions) { const c = colorOf(g, uid); if (c && m.style.getPropertyValue('--zero-rc') !== c) { m.style.setProperty('--zero-rc', c); m.setAttribute('data-zero-rc', ''); } }
        if (av && !m.querySelector(':scope > .zero-mav')) { const u = userOf(uid); if (u) m.prepend(el('img', { class: 'zero-mav', src: avatarUrl(u, 32), alt: '' })); }
      }
      if (rc?.voice && g) for (const row of document.querySelectorAll<HTMLElement>('[class*="voiceUser_"]')) {
        const name = row.querySelector<HTMLElement>('[class*="usernameFont_"],[class*="username_"]');
        const uid = name ? userIdOf(row) : null;
        const c = uid ? colorOf(g, uid) : null;
        if (name && c && name.style.getPropertyValue('--zero-rc') !== c) { name.style.setProperty('--zero-rc', c); name.setAttribute('data-zero-rcv', ''); }
      }
    };
    const css = () => setCss('roleMentions', (rc ? '[data-zero-rc]{color:var(--zero-rc)!important;background:color-mix(in srgb,var(--zero-rc) 18%,transparent)!important}[data-zero-rcv]{color:var(--zero-rc)!important}' : '')
      + (av ? '.zero-mav{width:16px;height:16px;border-radius:50%;vertical-align:-3px;margin-right:3px}' : '') || null);
    const sync = () => { css(); if (rc || av) addDom(pass); else removeDom(pass); };
    plugins.roleColorEverywhere = {
      start(next) { rc = next; sync(); },
      stop() { rc = null; sync(); document.querySelectorAll<HTMLElement>('[data-zero-rc],[data-zero-rcv]').forEach((x) => { x.removeAttribute('data-zero-rc'); x.removeAttribute('data-zero-rcv'); x.style.removeProperty('--zero-rc'); }); },
    };
    plugins.mentionAvatars = {
      start() { av = true; sync(); },
      stop() { av = false; sync(); document.querySelectorAll('.zero-mav').forEach((x) => x.remove()); },
    };
  }

  // MessageLatency: time between the sender's app making the message (its nonce) and Discord receiving it
  {
    let s: Settings = {}; const late = new Map<string, number>();
    const hook = (a: any) => {
      if (a.type !== 'MESSAGE_CREATE' || a.optimistic) return a;
      const m = a.message;
      if (!m || typeof m.nonce !== 'string' || !/^\d{17,20}$/.test(m.nonce) || typeof m.id !== 'string') return a;
      const d = snowflakeTime(m.id) - snowflakeTime(m.nonce);
      if (d >= (Number(s.seconds) || 2) * 1000 && d < 3600e3) { late.set(m.id, d); while (late.size > 500) late.delete(late.keys().next().value!); schedule(); }
      return a;
    };
    const pass = () => {
      if (!late.size) return;
      for (const li of document.querySelectorAll('li[id^="chat-messages-"]')) {
        const r = liRef(li); const d = r ? late.get(r.messageId) : undefined;
        if (d === undefined || li.querySelector('.zero-lat')) continue;
        const ts = li.querySelector('time[id^="message-timestamp-"]');
        if (!ts) continue;
        const b = h('span', 'zero-lat' + (d >= 10000 ? ' zero-lat-bad' : ''), `⚠ ${(d / 1000).toFixed(1)} s`);
        b.title = `This message took ${(d / 1000).toFixed(1)} seconds to reach Discord (slow connection or the sender's device).`;
        ts.parentElement?.after(b);
      }
    };
    plugins.messageLatency = {
      start(next) { s = next; dispatcher(); hooks.add(hook); setCss('messageLatency', '.zero-lat{margin-left:6px;font-size:11px;font-weight:600;color:#f0b232}.zero-lat-bad{color:var(--text-danger,#f23f43)}'); addDom(pass); },
      stop() { hooks.delete(hook); removeDom(pass); late.clear(); document.querySelectorAll('.zero-lat').forEach((x) => x.remove()); setCss('messageLatency', null); },
    };
  }

  // MessageLinkEmbeds
  {
    const LINK = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/(@me|\d{15,22})\/(\d{15,22})\/(\d{15,22})\/?$/;
    const pass = () => {
      for (const content of document.querySelectorAll<HTMLElement>('[id^="message-content-"]')) {
        const li = content.closest('li[id^="chat-messages-"]');
        if (!li || li.querySelector(':scope .zero-mle')) continue;
        const seen = new Set<string>();
        let n = 0;
        for (const a of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
          const m = LINK.exec(a.href);
          if (!m || seen.has(a.href) || n >= 2) continue;
          seen.add(a.href); n++;
          const [, gid, cid, mid] = m as unknown as [string, string, string, string];
          const target = store('MessageStore')?.getMessage?.(cid, mid);
          const open = () => jump({ guildId: gid === '@me' ? null : gid, channelId: cid, messageId: mid });
          let card: HTMLElement;
          if (target) {
            const u = target.author ?? {};
            const img = (target.attachments ?? []).find((x: any) => String(x.content_type ?? '').startsWith('image/'));
            card = el('div', { class: 'zero-ui zero-mle', role: 'button', tabindex: '0', onclick: open },
              el('div', { class: 'zero-card-head' }, el('img', { src: avatarUrl(u, 32), alt: '', style: 'width:16px;height:16px;border-radius:50%' }), el('b', { text: nameOf(u, gid === '@me' ? null : gid) }), el('span', { text: placeName({ guildId: gid === '@me' ? null : gid, channelId: cid }) }), el('span', { class: 'zero-sp', text: target.timestamp ? when(new Date(target.timestamp).getTime()) : '' })),
              target.content ? el('div', { class: 'zero-text', style: '-webkit-line-clamp:4', text: target.content }) : null,
              img ? el('img', { src: img.proxy_url ?? img.url, alt: '', style: 'max-width:240px;max-height:160px;border-radius:6px;object-fit:cover' }) : null);
          } else {
            card = el('div', { class: 'zero-ui zero-mle' }, el('div', { class: 'zero-row' }, el('span', { class: 'zero-muted', style: 'flex:1', text: 'Linked message in ' + placeName({ guildId: gid === '@me' ? null : gid, channelId: cid }) }), el('button', { type: 'button', class: 'zero-btn small', text: 'Open', onclick: open })));
          }
          content.after(card);
        }
      }
    };
    plugins.messageLinkEmbeds = {
      start() { ensureUiCss(); setCss('messageLinkEmbeds', '.zero-mle{margin:4px 0;max-width:520px;padding:8px 10px;border-left:4px solid var(--brand-500,#5865f2);border-radius:4px;background:var(--background-secondary,#2b2d31);display:flex;flex-direction:column;gap:4px;cursor:pointer}.zero-mle .zero-card-head{align-items:center}'); addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll('.zero-mle').forEach((x) => x.remove()); setCss('messageLinkEmbeds', null); releaseUi(); },
    };
  }

  // iLoveSpam: Discord's "likely spammer" flag is cleared on incoming messages, so they show normally
  {
    const SPAMMER = 1 << 20;
    const clean = (m: any) => { const a = m?.author; if (!a) return; for (const k of ['public_flags', 'flags', 'publicFlags']) if (typeof a[k] === 'number' && a[k] & SPAMMER) a[k] &= ~SPAMMER; };
    const hook = (a: any) => {
      if (a.type === 'MESSAGE_CREATE' || a.type === 'MESSAGE_UPDATE') clean(a.message);
      else if ((a.type === 'LOAD_MESSAGES_SUCCESS' || a.type === 'LOAD_MESSAGES_AROUND_SUCCESS') && Array.isArray(a.messages)) a.messages.forEach(clean);
      return a;
    };
    plugins.iLoveSpam = { start() { dispatcher(); hooks.add(hook); }, stop() { hooks.delete(hook); } };
  }

  // PinDMs: pinned direct messages in their own section above the DM list
  {
    const D = (): { ids: string[] } => (pdata.pinDms ??= { ids: [] });
    const PIN = 'M16 3a1 1 0 0 1 .7 1.7L15 6.4v4.2l2.7 2.7a1 1 0 0 1-.7 1.7H13v5l-1 2-1-2v-5H7a1 1 0 0 1-.7-1.7L9 10.6V6.4L7.3 4.7A1 1 0 0 1 8 3h8Z';
    const toggle = (id: string) => {
      const d = D();
      d.ids = d.ids.includes(id) ? d.ids.filter((x) => x !== id) : [...d.ids, id].slice(0, 50);
      saveData('pinDms'); schedule();
    };
    const label = (ch: any): { name: string; icon: string } => {
      if (ch.type === 1) { const u = userOf(ch.recipients?.[0] ?? ch.getRecipientId?.()); return { name: u?.globalName ?? u?.username ?? 'Direct message', icon: avatarUrl(u, 64) }; }
      const names = (ch.recipients ?? []).map((id: string) => userOf(id)).filter(Boolean).map((u: any) => u.globalName ?? u.username);
      return { name: ch.name || names.join(', ') || 'Group DM', icon: ch.icon ? `https://cdn.discordapp.com/channel-icons/${ch.id}/${ch.icon}.png?size=64` : 'https://cdn.discordapp.com/embed/avatars/0.png' };
    };
    const pass = () => {
      // a pin button on each DM row
      for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href^="/channels/@me/"]')) {
        const id = a.getAttribute('href')!.split('/')[3] ?? '';
        if (!/^\d{15,22}$/.test(id) || a.closest('.zero-pins')) continue;
        const row = a.parentElement;
        if (!row || row.querySelector(':scope > .zero-pinbtn')) continue;
        if (getComputedStyle(row).position === 'static') row.style.position = 'relative';
        const b = el('button', { type: 'button', class: 'zero-pinbtn', title: 'Pin / unpin this DM', 'aria-label': 'Pin DM', onclick: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); toggle(id); } });
        b.append(svgOf(PIN, 14)); row.append(b);
      }
      // the pinned section
      const first = document.querySelector('a[href^="/channels/@me/"]:not(.zero-pins a)');
      const header = document.querySelector('[class*="privateChannelsHeaderContainer_"]');
      const anchor = header ?? first?.closest('li') ?? null;
      let box = document.querySelector<HTMLElement>('.zero-pins');
      const C = store('ChannelStore');
      const chans = D().ids.map((id) => C?.getChannel?.(id)).filter((c: any) => c && (c.type === 1 || c.type === 3));
      if (!anchor || !chans.length) { box?.remove(); return; }
      const current = selectedChannelId();
      const sig = chans.map((c: any) => c.id).join(',') + '|' + current;
      if (box && box.dataset.sig === sig && box.nextElementSibling === anchor) return;
      box?.remove();
      box = el('div', { class: 'zero-ui zero-pins' }, el('div', { class: 'zero-pins-head', text: 'Pinned' }),
        ...chans.map((c: any) => { const l = label(c); return el('a', { href: `/channels/@me/${c.id}`, class: 'zero-pin' + (c.id === current ? ' zero-pin-on' : ''), onclick: (e: MouseEvent) => { e.preventDefault(); navigate(`/channels/@me/${c.id}`); } },
          el('img', { src: l.icon, alt: '' }), el('span', { text: l.name }),
          el('button', { type: 'button', class: 'zero-x', title: 'Unpin', 'aria-label': 'Unpin', text: '×', onclick: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); toggle(c.id); } })); }));
      box.dataset.sig = sig;
      anchor.before(box);
    };
    plugins.pinDms = {
      start() {
        ensureUiCss();
        setCss('pinDms', '.zero-pins{padding:4px 0 8px;margin:0 8px}.zero-pins-head{font-size:12px;font-weight:600;text-transform:uppercase;color:var(--channels-default,#949ba4);padding:8px 8px 4px}'
          + '.zero-pin{display:flex;align-items:center;gap:10px;padding:5px 8px;border-radius:4px;color:var(--channels-default,#949ba4);text-decoration:none!important}.zero-pin:hover{background:var(--background-modifier-hover,rgba(255,255,255,.06));color:var(--interactive-hover,#dbdee1)}.zero-pin-on{background:var(--background-modifier-selected,rgba(255,255,255,.1));color:var(--interactive-active,#fff)}'
          + '.zero-pin img{width:32px;height:32px;border-radius:50%;flex:none}.zero-pin span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.zero-pin .zero-x{opacity:0}.zero-pin:hover .zero-x{opacity:1}'
          + '.zero-pinbtn{position:absolute;right:30px;top:50%;transform:translateY(-50%);width:20px;height:20px;display:none;place-items:center;border:0;border-radius:4px;background:none;color:var(--interactive-normal,#b5bac1);cursor:pointer;z-index:1}:hover>.zero-pinbtn{display:grid}.zero-pinbtn:hover{color:var(--interactive-hover,#dbdee1)}');
        addDom(pass);
      },
      stop() { removeDom(pass); document.querySelectorAll('.zero-pins,.zero-pinbtn').forEach((x) => x.remove()); setCss('pinDms', null); releaseUi(); },
    };
  }

  // SpotifyShareCommands: "/track", "/album" or "/artist" sent alone becomes the link of what you are listening to
  plugins.spotifyShareCommands = {
    start() {
      usePresend('spotifyShareCommands', true);
      spotifyShare = (text) => {
        const m = /^\s*\/(track|album|artist)\s*$/i.exec(text);
        if (!m) return text;
        const acts: any[] = store('PresenceStore')?.getActivities?.(me()) ?? store('LocalActivityStore')?.getActivities?.() ?? [];
        const sp = acts.find((a) => a?.name === 'Spotify' || String(a?.party?.id ?? '').startsWith('spotify:'));
        const kind = m[1]!.toLowerCase();
        const id = kind === 'track' ? sp?.sync_id : kind === 'album' ? sp?.metadata?.album_id : sp?.metadata?.artist_ids?.[0];
        if (!id) { window.setTimeout(() => toast('Nothing playing on Spotify right now (or Spotify is not linked to Discord).')); return text; }
        return `https://open.spotify.com/${kind}/${id}`;
      };
    },
    stop() { usePresend('spotifyShareCommands', false); spotifyShare = (t) => t; },
  };

  // RelationshipNotifier: a friend, a group chat or a server that removes you (not what you remove yourself)
  {
    let s: Settings = {}; const self = new Map<string, number>(); let wrapped: { obj: any; key: string; orig: any }[] = []; let retry = 0;
    const mark = (id: unknown) => { if (typeof id === 'string') self.set(id, Date.now()); };
    const mine = (id: string) => { const t = self.get(id); return !!t && Date.now() - t < 30000; };
    const WRAP: [string[], string, (args: any[]) => unknown][] = [
      [['removeFriend', 'removeRelationship'], 'removeFriend', (a) => a[0]], [['removeRelationship', 'blockUser'], 'removeRelationship', (a) => a[0]],
      [['removeRelationship', 'blockUser'], 'blockUser', (a) => a[0]], [['openPrivateChannel', 'closePrivateChannel'], 'closePrivateChannel', (a) => a[0]],
      [['leaveGuild'], 'leaveGuild', (a) => a[0]], [['deleteGuild'], 'deleteGuild', (a) => a[0]],
    ];
    const wrapAll = () => {
      eachExport((v) => {
        if (typeof v !== 'object') return false;
        for (const [need, key, idOf] of WRAP) {
          if (!need.every((k) => ownProp(v, k)) || wrapped.some((w) => w.obj === v && w.key === key)) continue;
          const orig = v[key];
          v[key] = function zeroMarked(this: any, ...args: any[]) { try { mark(idOf(args)); } catch { /* ignore */ } return orig.apply(this, args); };
          wrapped.push({ obj: v, key, orig });
        }
        return false;
      });
    };
    const tell = (text: string) => {
      toast(text, [], 12000);
      if (s.desktop) try { new Notification('ZERO', { body: text, silent: false }); } catch { /* no notification */ }
    };
    const hook = (a: any) => {
      try {
        if (a.type === 'RELATIONSHIP_REMOVE' && s.friends) {
          const id = a.relationship?.id;
          if (id && !mine(id) && store('RelationshipStore')?.getRelationshipType?.(id) === 1) { const u = userOf(id); tell(`${u?.globalName ?? u?.username ?? 'Someone'} is no longer your friend.`); }
        } else if (a.type === 'GUILD_DELETE' && s.servers) {
          const id = a.guild?.id;
          if (id && !a.guild.unavailable && !mine(id)) { const g = store('GuildStore')?.getGuild?.(id); if (g) tell(`You are no longer in the server "${g.name}".`); }
        } else if (a.type === 'CHANNEL_DELETE' && s.groups) {
          const c = a.channel;
          if (c?.type === 3 && !mine(c.id)) { const ch = store('ChannelStore')?.getChannel?.(c.id); tell(`You were removed from the group "${ch?.name || 'Group DM'}".`); }
        }
      } catch { /* never block Discord */ }
      return a;
    };
    plugins.relationshipNotifier = {
      start(next) {
        s = next; wrapAll(); dispatcher(); hooks.add(hook);
        let n = 0; retry = window.setInterval(() => { wrapAll(); if (++n >= 10) clearInterval(retry); }, 30000); // actions loaded later (leave server...)
      },
      stop() { hooks.delete(hook); clearInterval(retry); for (const w of wrapped) if (w.obj[w.key]?.name === 'zeroMarked') w.obj[w.key] = w.orig; wrapped = []; },
    };
  }

  // ReadAllNotificationsButton: Discord's own bulk "mark as read"
  {
    let s: Settings = {};
    const readAll = () => {
      const R = store('ReadStateStore'); const GC = store('GuildChannelStore'); const G = store('GuildStore');
      const channels: { channelId: string; messageId: string; readStateType: number }[] = [];
      const add = (id: string) => { if (id && R?.hasUnread?.(id)) { const m = R.lastMessageId?.(id); if (m) channels.push({ channelId: id, messageId: m, readStateType: 0 }); } };
      for (const gid of Object.keys(G?.getGuilds?.() ?? {})) {
        const c = GC?.getChannels?.(gid) ?? {};
        for (const list of [c.SELECTABLE, c.VOCAL]) for (const x of list ?? []) add(x?.channel?.id);
        const threads = store('ActiveJoinedThreadsStore')?.getActiveJoinedThreadsForGuild?.(gid) ?? {};
        for (const byParent of Object.values(threads) as any[]) for (const t of Object.values(byParent ?? {}) as any[]) add(t?.channel?.id ?? t?.id);
      }
      if (s.dms) for (const ch of Object.values(store('ChannelStore')?.getMutablePrivateChannels?.() ?? {}) as any[]) add(ch?.id);
      if (!channels.length) { toast('Nothing to mark as read.'); return; }
      dispatcher()?.dispatch({ type: 'BULK_ACK', context: 'APP', channels });
      toast(`Marked ${channels.length} channel${channels.length > 1 ? 's' : ''} as read.`);
    };
    const pass = () => {
      const home = document.querySelector('[data-list-item-id="guildsnav___home"]');
      const item = home?.closest('[class*="listItem_"]');
      if (!item || item.parentElement?.querySelector(':scope > .zero-readall')) return;
      const b = el('button', { type: 'button', class: 'zero-readall', title: 'Mark every server as read', text: 'Read all', onclick: readAll });
      (item.parentElement?.querySelector(':scope > .zero-sli') ?? item).after(b);
    };
    plugins.readAllNotificationsButton = {
      start(next) { s = next; ensureUiCss(); setCss('readAll', '.zero-readall{display:block;margin:2px auto 8px;width:56px;padding:4px 0;border:0;border-radius:8px;background:var(--background-secondary,#2b2d31);color:var(--interactive-normal,#b5bac1);font:600 11px/1.2 var(--font-primary,sans-serif);cursor:pointer}.zero-readall:hover{background:var(--brand-500,#5865f2);color:#fff}'); addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll('.zero-readall').forEach((x) => x.remove()); setCss('readAll', null); releaseUi(); },
    };
  }

  // SecretRingToneEnabler (see zeroPlay)
  plugins.secretRingToneEnabler = {
    start() { secretRing = true; soundHook('secretRingToneEnabler', () => {}); },
    stop() { secretRing = false; soundHook('secretRingToneEnabler', null); },
  };

  // BetterUploadButton: a click opens the file picker; a right click opens Discord's menu
  {
    const btnOf = (t: EventTarget | null) => (t as Element | null)?.closest?.('[class*="channelTextArea_"] [class*="attachButton"], [class*="channelTextArea_"] [class*="attachWrapper"] button') as HTMLElement | null;
    const onClick = (e: MouseEvent) => {
      if (!e.isTrusted || e.button !== 0) return;
      const b = btnOf(e.target); if (!b) return;
      const input = b.closest('[class*="channelTextArea_"]')?.parentElement?.querySelector<HTMLInputElement>('input[type="file"]') ?? document.querySelector<HTMLInputElement>('input.file-input[type="file"], input[type="file"][multiple]');
      if (!input) return;
      e.preventDefault(); e.stopPropagation();
      input.click();
    };
    const onMenu = (e: MouseEvent) => { const b = btnOf(e.target); if (!b) return; e.preventDefault(); e.stopPropagation(); b.click(); };
    plugins.betterUploadButton = {
      start() { document.addEventListener('click', onClick, true); document.addEventListener('contextmenu', onMenu, true); },
      stop() { document.removeEventListener('click', onClick, true); document.removeEventListener('contextmenu', onMenu, true); },
    };
  }

  // AnonymiseFileNames: files picked with the upload button get a neutral name before Discord reads them
  {
    let s: Settings = {};
    const rename = (f: File, i: number): string => {
      const ext = /\.[A-Za-z0-9]{1,8}$/.exec(f.name)?.[0]?.toLowerCase() ?? '';
      const d = new Date(); const p = (n: number) => String(n).padStart(2, '0');
      const base = s.style === 'timestamp' ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}${i ? '_' + (i + 1) : ''}`
        : s.style === 'image' ? (f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : 'file') + (i ? '_' + (i + 1) : '')
          : Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
      return base + ext;
    };
    const onChange = (e: Event) => {
      const input = e.target as HTMLInputElement | null;
      if (!input || input.type !== 'file' || !input.files?.length || input.closest('.zero-ui') || input.dataset.zeroAnon === '1') return;
      try {
        const dt = new DataTransfer();
        Array.from(input.files).forEach((f, i) => dt.items.add(new File([f], rename(f, i), { type: f.type, lastModified: f.lastModified })));
        input.files = dt.files;
      } catch { /* the original names are kept */ }
    };
    plugins.anonymiseFileNames = {
      start(next) { s = next; document.addEventListener('change', onChange, true); },
      stop() { document.removeEventListener('change', onChange, true); },
    };
  }

  // FixImagesQuality: pictures in chat load at their original resolution (still shown at the same size)
  {
    const pass = () => {
      for (const img of document.querySelectorAll<HTMLImageElement>('[id^="message-accessories-"] img[src*="media.discordapp.net/attachments/"]:not([data-zero-fiq])')) {
        let u: URL;
        try { u = new URL(img.src); } catch { continue; }
        img.setAttribute('data-zero-fiq', '');
        if (!u.searchParams.has('width') && !u.searchParams.has('height')) continue;
        u.searchParams.delete('width'); u.searchParams.delete('height');
        if (!u.searchParams.has('format') || u.searchParams.get('format') === 'webp') u.searchParams.set('quality', 'lossless');
        img.src = u.toString();
      }
    };
    plugins.fixImagesQuality = { start() { addDom(pass); }, stop() { removeDom(pass); } };
  }

  // oneko: a cat runs after the pointer and naps when it stops
  {
    let cat: HTMLElement | null = null; let raf = 0; let tx = 100, ty = 100, x = 32, y = 32, still = 0, speed = 10;
    const move = (e: MouseEvent) => { tx = e.clientX; ty = e.clientY; };
    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (!cat || document.hidden) return;
      const dx = tx - x - 16, dy = ty - y - 28; const dist = Math.hypot(dx, dy);
      if (dist > 40) {
        x += (dx / dist) * Math.min(speed, dist); y += (dy / dist) * Math.min(speed, dist); still = 0;
        cat.dataset.state = 'run'; cat.style.setProperty('--flip', dx < 0 ? '1' : '-1');
      } else if (++still > 240) cat.dataset.state = 'sleep'; else cat.dataset.state = 'sit';
      cat.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
    };
    plugins.oneko = {
      start(s) {
        speed = Number(s.speed) || 10;
        setCss('oneko', '.zero-neko{position:fixed;left:0;top:0;z-index:100005;pointer-events:none;font-size:26px;line-height:1;will-change:transform}.zero-neko::before{content:"🐈";display:inline-block;transform:scaleX(var(--flip,1))}.zero-neko[data-state="run"]::before{animation:zero-neko .25s steps(2) infinite}.zero-neko[data-state="sleep"]::after{content:"💤";position:absolute;font-size:14px;left:22px;top:-10px;animation:zero-zz 2s ease-in-out infinite}@keyframes zero-neko{50%{translate:0 -2px}}@keyframes zero-zz{50%{opacity:.4;translate:2px -4px}}@media (prefers-reduced-motion:reduce){.zero-neko::before,.zero-neko::after{animation:none!important}}');
        cat = h('div', 'zero-neko'); cat.setAttribute('aria-hidden', 'true'); document.body.append(cat);
        document.addEventListener('mousemove', move, { passive: true }); raf = requestAnimationFrame(frame);
      },
      stop() { cancelAnimationFrame(raf); document.removeEventListener('mousemove', move); cat?.remove(); cat = null; setCss('oneko', null); },
    };
  }

  // ================================================================== third batch (ideas from Equicord and BetterDiscord)

  /** Read-only text tools computed in ZERO's preload (shared/textTools.ts): text in, plain lines out, same tick. */
  function textTool(tool: 'units' | 'base64' | 'colors' | 'tones', text: string): any[] {
    let out: any[] = [];
    if (typeof text !== 'string' || !text || text.length > 8000) return out;
    const take = (e: Event) => { try { const v = JSON.parse(String((e as CustomEvent).detail)); if (Array.isArray(v)) out = v; } catch { /* ignore */ } };
    document.addEventListener('zero:text-tool-out', take);
    try { document.dispatchEvent(new CustomEvent('zero:text-tool', { detail: JSON.stringify({ tool, text }) })); } finally { document.removeEventListener('zero:text-tool-out', take); }
    return out;
  }

  // ---- small notes under a message (color codes, tone indicators, unit conversions): one shared pass
  type Note = (text: string) => Node | null;
  const notes = new Map<string, Note>();
  let setNote: (id: string, fn: Note | null) => void = () => {};
  {
    const seen = new WeakMap<Element, string>();
    const pass = () => {
      const keys = [...notes.keys()].join(',');
      for (const c of document.querySelectorAll<HTMLElement>('li[id^="chat-messages-"] [id^="message-content-"]')) {
        const li = c.closest('li[id^="chat-messages-"]');
        const text: string = messageAt(li)?.content ?? '';
        const sig = keys + '|' + text;
        const box = c.nextElementSibling?.classList.contains('zero-notes') ? c.nextElementSibling as HTMLElement : null;
        if (seen.get(c) === sig && (box || !c.dataset.zeroNotes)) continue;
        seen.set(c, sig);
        box?.remove(); delete c.dataset.zeroNotes;
        if (!text) continue;
        const parts: Node[] = [];
        for (const fn of notes.values()) { try { const n = fn(text); if (n) parts.push(n); } catch { /* skip this note */ } }
        if (!parts.length) continue;
        c.dataset.zeroNotes = '1';
        c.after(el('div', { class: 'zero-notes' }, ...parts));
      }
    };
    const CSS = '.zero-notes{display:flex;flex-wrap:wrap;gap:4px 6px;margin:3px 0 1px;font-size:12px;color:var(--text-muted,#949ba4)}'
      + '.zero-note{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:10px;background:var(--background-modifier-accent,rgba(255,255,255,.07));border:0;font:inherit;color:inherit;cursor:default}'
      + 'button.zero-note{cursor:pointer}button.zero-note:hover{color:var(--interactive-hover,#dbdee1)}.zero-note b{color:var(--text-normal,#dbdee1);font-weight:600}'
      + '.zero-swatch{width:11px;height:11px;border-radius:3px;box-shadow:0 0 0 1px rgba(255,255,255,.25)}';
    setNote = (id: string, fn: Note | null) => {
      if (fn) notes.set(id, fn); else notes.delete(id);
      if (fn && notes.size === 1) { setCss('zeroNotes', CSS); addDom(pass); }
      if (!notes.size) { removeDom(pass); setCss('zeroNotes', null); document.querySelectorAll('.zero-notes').forEach((x) => x.remove()); document.querySelectorAll<HTMLElement>('[data-zero-notes]').forEach((x) => delete x.dataset.zeroNotes); }
      else document.querySelectorAll<HTMLElement>('[data-zero-notes]').forEach((x) => { if (x.nextElementSibling?.classList.contains('zero-notes')) x.nextElementSibling.remove(); delete x.dataset.zeroNotes; });
      schedule();
    };
  }

  // MessageColors: color codes written in a message get a swatch (click to copy)
  plugins.messageColors = {
    start() {
      setNote('colors', (text) => {
        if (!text.includes('#')) return null;
        const list = textTool('colors', text) as string[];
        if (!list.length) return null;
        return el('span', { class: 'zero-chips' }, ...list.map((c) => {
          const sw = h('span', 'zero-swatch'); sw.style.background = c;
          return el('button', { type: 'button', class: 'zero-note', title: 'Copy ' + c, onclick: () => copy(c, c + ' copied.') }, sw, el('span', { text: c }));
        }));
      });
    },
    stop() { setNote('colors', null); },
  };

  // ToneIndicators: "/j", "/srs"... explained under the message
  plugins.toneIndicators = {
    start() {
      setNote('tones', (text) => {
        if (!text.includes('/')) return null;
        const list = textTool('tones', text) as [string, string][];
        return list.length ? el('span', { class: 'zero-chips' }, ...list.map(([k, v]) => el('span', { class: 'zero-note', title: 'Tone indicator' }, el('b', { text: k }), el('span', { text: v })))) : null;
      });
    },
    stop() { setNote('tones', null); },
  };

  // UnitConverter: metric <-> imperial, under the message and from its menu
  {
    const show = (r: { channelId: string; messageId: string }, x: number, y: number) => {
      const text = store('MessageStore')?.getMessage?.(r.channelId, r.messageId)?.content ?? '';
      const list = textTool('units', text) as string[];
      listPopup(x, y, 'Unit conversions', list.map((l) => el('div', { text: l })), 'No measure found in this message.');
    };
    plugins.unitConverter = {
      start(s) {
        ensureUiCss();
        addMenu('unitConverter', [{ label: 'Convert units', run: show }]);
        if (s.inline !== false) setNote('units', (text) => {
          if (!/\d/.test(text)) return null;
          const list = textTool('units', text) as string[];
          return list.length ? el('span', { class: 'zero-chips' }, ...list.map((l) => el('span', { class: 'zero-note', text: l, title: 'UnitConverter' }))) : null;
        });
      },
      stop() { removeMenu('unitConverter'); setNote('units', null); releaseUi(); },
    };
  }

  // DecodeBase64: readable text hidden in base64, from the message menu
  plugins.decodeBase64 = {
    start() {
      ensureUiCss();
      addMenu('decodeBase64', [{ label: 'Decode base64', run: (r, x, y) => {
        const text = store('MessageStore')?.getMessage?.(r.channelId, r.messageId)?.content ?? '';
        const list = textTool('base64', text) as string[];
        if (!list.length) { toast('No readable base64 in this message.'); return; }
        listPopup(x, y, 'Decoded base64', list.map((t) => el('div', { class: 'zero-card' },
          el('div', { class: 'zero-text', text: t }),
          el('div', { class: 'zero-actions' }, el('button', { type: 'button', class: 'zero-btn small', text: 'Copy', onclick: () => copy(t) }))),
        ), '');
      } }]);
    },
    stop() { removeMenu('decodeBase64'); releaseUi(); },
  };

  // PinIcon: pinned messages get a pin after their text and a yellow edge
  {
    const pass = () => {
      for (const li of document.querySelectorAll<HTMLElement>('li[id^="chat-messages-"]')) {
        const pinned = messageAt(li)?.pinned === true;
        if (pinned !== li.hasAttribute('data-zero-pinned')) li.toggleAttribute('data-zero-pinned', pinned);
      }
    };
    plugins.pinIcon = {
      start() {
        setCss('pinIcon', 'li[data-zero-pinned]>div{box-shadow:inset 2px 0 0 #f0b232}li[data-zero-pinned] [id^="message-content-"]::after{content:"📌";margin-left:4px;font-size:12px;opacity:.85}');
        addDom(pass);
      },
      stop() { removeDom(pass); setCss('pinIcon', null); document.querySelectorAll('[data-zero-pinned]').forEach((x) => x.removeAttribute('data-zero-pinned')); },
    };
  }

  // CopyUserMention
  plugins.copyUserMention = {
    start() { addUserMenu('copyUserMention', [{ label: 'Copy mention', run: (uid) => copy(`<@${uid}>`, 'Mention copied.') }]); },
    stop() { removeUserMenu('copyUserMention'); },
  };

  // HideMessages: hide a message on your screen until ZERO restarts (nothing is deleted)
  {
    const hidden = new Set<string>();
    const css = () => setCss('hideMessages', hidden.size ? [...hidden].map((k) => `#chat-messages-${k}`).join(',') + '{display:none!important}' : null);
    plugins.hideMessages = {
      start() {
        ensureUiCss();
        addMenu('hideMessages', [{ label: 'Hide message', run: (r) => {
          const k = `${r.channelId}-${r.messageId}`;
          hidden.add(k); css();
          toast('Message hidden on your screen until ZERO restarts.', [
            { label: 'Undo', run: () => { hidden.delete(k); css(); } },
            { label: `Show all (${hidden.size})`, run: () => { hidden.clear(); css(); } },
          ]);
        } }]);
      },
      stop() { removeMenu('hideMessages'); hidden.clear(); css(); releaseUi(); },
    };
  }

  // CompleteTimestamps: your own time format in chat (the original text stays for screen readers)
  {
    let s: Settings = {};
    const p2 = (n: number) => String(n).padStart(2, '0');
    const fmt = (d: Date, header: boolean): string => {
      const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
      const hms = `${hm}:${p2(d.getSeconds())}`;
      const ymd = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
      switch (s.format) {
        case 'seconds': return hms;
        case 'iso': return header ? `${ymd} ${hm}` : hm;
        case 'full': return header ? d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : hms;
        default: return hm;
      }
    };
    const pass = () => {
      for (const t of document.querySelectorAll<HTMLElement>('li[id^="chat-messages-"] time[datetime]')) {
        const d = new Date(t.getAttribute('datetime') ?? '');
        if (Number.isNaN(d.getTime())) continue;
        const v = fmt(d, !!t.closest('[class*="header_"]'));
        if (t.getAttribute('data-zero-time') !== v) t.setAttribute('data-zero-time', v);
      }
    };
    plugins.completeTimestamps = {
      start(next) {
        s = next;
        setCss('completeTimestamps', 'time[data-zero-time]{font-size:0!important;letter-spacing:0!important}time[data-zero-time]::after{content:attr(data-zero-time);font-size:.75rem}[class*="header_"] time[data-zero-time]::after{font-size:.75rem}');
        addDom(pass);
      },
      stop() { removeDom(pass); setCss('completeTimestamps', null); document.querySelectorAll('[data-zero-time]').forEach((x) => x.removeAttribute('data-zero-time')); },
    };
  }

  // FullVCPFP, NoRoleHeaders: style only
  plugins.fullVcPfp = {
    start() {
      setCss('fullVcPfp', '[class*="videoGrid_"] [class*="tile_"] [class*="avatarWrapper_"],[class*="videoGrid_"] [class*="tile_"] [class*="avatarContainer_"]{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;margin:0!important;border-radius:inherit!important;transform:none!important}'
        + '[class*="videoGrid_"] [class*="tile_"] [class*="avatarWrapper_"] img,[class*="videoGrid_"] [class*="tile_"] [class*="avatarContainer_"] img,[class*="videoGrid_"] [class*="tile_"] [class*="avatarWrapper_"] [class*="avatar_"],[class*="videoGrid_"] [class*="tile_"] [class*="avatarContainer_"] [class*="avatar_"]{width:100%!important;height:100%!important;border-radius:0!important;object-fit:cover!important}');
    },
    stop() { setCss('fullVcPfp', null); },
  };
  plugins.noRoleHeaders = {
    start() { setCss('noRoleHeaders', '[class*="members_"] [class*="membersGroup_"]:not(:first-child){display:none!important}[class*="members_"] [class*="membersGroup_"]:first-child{visibility:hidden;height:12px!important;min-height:0!important;padding:0!important}'); },
    stop() { setCss('noRoleHeaders', null); },
  };

  // Declutter: no shop, Nitro, quests or discovery buttons
  plugins.declutter = {
    start(s) {
      const rules: string[] = [];
      if (s.shop !== false) rules.push('a[href="/store"]', 'a[href="/shop"]', 'a[href^="/shop?"]', '[data-list-item-id$="___nitro"]', '[data-list-item-id$="___shop"]');
      if (s.quests !== false) rules.push('a[href="/quest-home"]', 'a[href^="/discovery/quests"]', '[data-list-item-id$="___quests"]', '[data-list-item-id$="___quest-home"]');
      if (s.discovery) rules.push('[data-list-item-id="guildsnav___guild-discover-button"]', '[data-list-item-id="guildsnav___create-join-button"]');
      if (s.activeNow) rules.push('[class*="nowPlayingColumn_"]');
      const items = rules.map((r) => (r.startsWith('a[') ? `li:has(> * > ${r}),li:has(> ${r}),${r}` : `[class*="listItem_"]:has(${r}),${r}`));
      setCss('declutter', items.length ? items.join(',') + '{display:none!important}' : null);
    },
    stop() { setCss('declutter', null); },
  };

  // HideChatButtons: pick which buttons the message box shows
  {
    let s: Settings = {};
    const ALL = ['gift', 'gif', 'sticker', 'emoji', 'apps'];
    const LABEL: [RegExp, string][] = [[/gift|cadeau|geschenk|regalo/i, 'gift'], [/\bgif\b/i, 'gif'], [/sticker|autocollant/i, 'sticker'], [/emoji/i, 'emoji'], [/\bapps?\b|applications?|activit/i, 'apps']];
    const kindOf = (b: HTMLElement): string => {
      const k = Object.keys(b).find((x) => x.startsWith('__reactFiber$'));
      let f = k ? (b as any)[k] : null;
      for (let i = 0; i < 6 && f; i++, f = f.return) {
        const fk = typeof f.key === 'string' ? f.key.toLowerCase() : '';
        if (fk) for (const a of ALL) if (fk.includes(a === 'apps' ? 'app' : a)) return a;
      }
      const label = b.querySelector('[aria-label]')?.getAttribute('aria-label') ?? b.getAttribute('aria-label') ?? '';
      for (const [re, a] of LABEL) if (re.test(label)) return a;
      return '';
    };
    const pass = () => {
      for (const bar of chatBars()) for (const b of Array.from(bar.children) as HTMLElement[]) {
        if (b.classList.contains('zero-cbtn') || b.hasAttribute('data-zero-cb')) continue;
        b.setAttribute('data-zero-cb', kindOf(b) || 'other');
      }
    };
    plugins.hideChatButtons = {
      start(next) {
        s = next;
        const hide = ALL.filter((a) => s[a] === true);
        setCss('hideChatButtons', hide.length ? hide.map((a) => `[data-zero-cb="${a}"]`).join(',') + '{display:none!important}' : null);
        addDom(pass);
      },
      stop() { removeDom(pass); setCss('hideChatButtons', null); document.querySelectorAll('[data-zero-cb]').forEach((x) => x.removeAttribute('data-zero-cb')); },
    };
  }

  // Snowfall: light snow over Discord, paused when the window is hidden
  {
    let cv: HTMLCanvasElement | null = null; let raf = 0; let flakes: { x: number; y: number; r: number; v: number; d: number }[] = [];
    const size = () => { if (cv) { cv.width = innerWidth; cv.height = innerHeight; } };
    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (!cv || document.hidden) return;
      const g = cv.getContext('2d'); if (!g) return;
      g.clearRect(0, 0, cv.width, cv.height);
      g.fillStyle = 'rgba(255,255,255,.8)';
      const t = performance.now() / 1000;
      for (const f of flakes) {
        f.y += f.v; f.x += Math.sin(t + f.d) * 0.4;
        if (f.y > cv.height + 5) { f.y = -5; f.x = Math.random() * cv.width; }
        g.beginPath(); g.arc(f.x, f.y, f.r, 0, 6.283); g.fill();
      }
    };
    plugins.snowfall = {
      start(s) {
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const n = s.amount === 'light' ? 40 : s.amount === 'blizzard' ? 220 : 100;
        cv = el('canvas', { class: 'zero-snow', 'aria-hidden': 'true', style: 'position:fixed;inset:0;z-index:100003;pointer-events:none' }) as HTMLCanvasElement;
        document.body.append(cv); size(); addEventListener('resize', size);
        flakes = Array.from({ length: n }, () => ({ x: Math.random() * innerWidth, y: Math.random() * innerHeight, r: 1 + Math.random() * 2.2, v: 0.4 + Math.random() * 1.1, d: Math.random() * 6 }));
        raf = requestAnimationFrame(frame);
      },
      stop() { cancelAnimationFrame(raf); removeEventListener('resize', size); cv?.remove(); cv = null; flakes = []; },
    };
  }

  // BetterNsfwTag: an NSFW tag on age-restricted channels in the channel list
  {
    const pass = () => {
      const C = store('ChannelStore');
      for (const a of document.querySelectorAll<HTMLElement>('[data-list-item-id^="channels___"]')) {
        const id = a.getAttribute('data-list-item-id')!.slice(11);
        const nsfw = /^\d{15,22}$/.test(id) && C?.getChannel?.(id)?.nsfw === true;
        const tag = a.querySelector(':scope .zero-nsfw');
        if (nsfw && !tag) (a.querySelector('[class*="name_"]') ?? a).append(h('span', 'zero-nsfw', 'NSFW'));
        else if (!nsfw && tag) tag.remove();
      }
    };
    plugins.betterNsfwTag = {
      start() { setCss('betterNsfwTag', '.zero-nsfw{display:inline-block;margin-left:6px;padding:0 5px;border-radius:4px;background:#da373c;color:#fff;font-size:10px;font-weight:700;line-height:15px;vertical-align:1px;letter-spacing:.02em}'); addDom(pass); },
      stop() { removeDom(pass); setCss('betterNsfwTag', null); document.querySelectorAll('.zero-nsfw').forEach((x) => x.remove()); },
    };
  }

  // FontLoader: any font installed on this computer for Discord's text and code
  {
    const clean = (v: unknown) => (typeof v === 'string' && /^[\p{L}\p{N} ._-]{1,60}$/u.test(v.trim()) ? v.trim() : '');
    plugins.fontLoader = {
      start(s) {
        const text = clean(s.font); const code = clean(s.code);
        const rules: string[] = [];
        if (text) rules.push(`--font-primary:"${text}",var(--zero-font-fallback,"gg sans","Segoe UI",sans-serif)!important;--font-display:"${text}","gg sans","Segoe UI",sans-serif!important;--font-headline:"${text}","gg sans",sans-serif!important`);
        if (code) rules.push(`--font-code:"${code}",Consolas,"Andale Mono WT","Andale Mono",monospace!important`);
        setCss('fontLoader', rules.length ? `:root,.theme-dark,.theme-light,.theme-midnight,.theme-darker{${rules.join(';')}}` + (code ? `code,pre,[class*="codeBlock"],.hljs{font-family:"${code}",Consolas,monospace!important}` : '') : null);
      },
      stop() { setCss('fontLoader', null); },
    };
  }

  // ServerCounter / OnlineFriendCount: under the home button in the server list
  {
    let s: Settings = {}; let offs: (() => void)[] = []; let timer = 0;
    const counts = () => {
      const R = store('RelationshipStore'); const P = store('PresenceStore');
      const friends: string[] = R?.getFriendIDs?.() ?? [];
      const online = friends.filter((id) => { const st = P?.getStatus?.(id); return st && st !== 'offline' && st !== 'invisible'; }).length;
      const servers = store('GuildStore')?.getGuildCount?.() ?? Object.keys(store('GuildStore')?.getGuilds?.() ?? {}).length;
      return { online, friends: friends.length, servers };
    };
    const pass = () => {
      const home = document.querySelector('[data-list-item-id="guildsnav___home"]');
      const item = home?.closest('[class*="listItem_"]');
      if (!item?.parentElement) return;
      let box = item.parentElement.querySelector<HTMLElement>(':scope > .zero-counts');
      if (!box) { box = h('div', 'zero-counts'); item.after(box); }
      const c = counts();
      const lines: [string, string, () => void][] = [];
      if (s.friends !== false) lines.push([`${c.online} online`, `${c.online} of your ${c.friends} friends are online`, () => navigate('/channels/@me')]);
      if (s.servers !== false) lines.push([`${c.servers} servers`, `You are in ${c.servers} servers`, () => {}]);
      const sig = lines.map((l) => l[0]).join('|');
      if (box.dataset.sig === sig) return;
      box.dataset.sig = sig;
      box.replaceChildren(...lines.map(([t, title, run]) => el('button', { type: 'button', class: 'zero-count', title, text: t, onclick: run })));
    };
    plugins.serverCounter = {
      start(next) {
        s = next;
        setCss('serverCounter', '.zero-counts{display:flex;flex-direction:column;align-items:center;gap:2px;margin:2px 0 6px}.zero-count{border:0;background:none;padding:0;color:var(--text-muted,#949ba4);font:600 10px/1.3 var(--font-primary,sans-serif);text-transform:uppercase;letter-spacing:.02em;cursor:pointer;white-space:nowrap}.zero-count:hover{color:var(--interactive-hover,#dbdee1)}');
        addDom(pass);
        offs = ['PRESENCE_UPDATES', 'RELATIONSHIP_ADD', 'RELATIONSHIP_REMOVE', 'GUILD_CREATE', 'GUILD_DELETE'].map((t) => on(t, schedule));
        timer = window.setInterval(schedule, 60000);
      },
      stop() { removeDom(pass); offs.forEach((f) => f()); offs = []; clearInterval(timer); setCss('serverCounter', null); document.querySelectorAll('.zero-counts').forEach((x) => x.remove()); },
    };
  }

  // MediaPlaybackSpeed: videos, voice messages and audio in chat play at the speed you pick
  {
    let rate = 1;
    const pass = () => {
      for (const m of document.querySelectorAll<HTMLMediaElement>('[id^="message-accessories-"] video:not([data-zero-rate]), [id^="message-accessories-"] audio:not([data-zero-rate])')) {
        m.setAttribute('data-zero-rate', '');
        m.defaultPlaybackRate = rate; m.playbackRate = rate;
      }
    };
    plugins.mediaPlaybackSpeed = {
      start(s) { rate = Math.max(0.25, Math.min(3, Number(s.speed) || 1)); addDom(pass); },
      stop() { removeDom(pass); document.querySelectorAll<HTMLMediaElement>('[data-zero-rate]').forEach((m) => { m.removeAttribute('data-zero-rate'); m.defaultPlaybackRate = 1; m.playbackRate = 1; }); },
    };
  }

  // KeyboardSounds: a soft click when you type in Discord (made on the fly, no sound files)
  {
    let ctx: AudioContext | null = null; let s: Settings = {};
    const click = (big: boolean) => {
      try {
        ctx ??= new AudioContext();
        if (ctx.state === 'suspended') void ctx.resume();
        const t = ctx.currentTime; const len = big ? 0.06 : 0.035;
        const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * len), ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, s.style === 'typewriter' ? 2 : 4);
        const src = ctx.createBufferSource(); src.buffer = buf;
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass'; f.frequency.value = (s.style === 'typewriter' ? 2600 : s.style === 'mechanical' ? 1800 : 1200) * (big ? 0.7 : 1) * (0.92 + Math.random() * 0.16); f.Q.value = s.style === 'soft' ? 0.8 : 1.6;
        const g = ctx.createGain(); g.gain.value = (Number(s.volume) || 40) / 100 * (big ? 0.9 : 0.6);
        src.connect(f).connect(g).connect(ctx.destination); src.start(t);
      } catch { /* no sound */ }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !e.isTrusted) return;
      const t = e.target as Element | null;
      if (!t?.closest?.('[contenteditable="true"], textarea, input[type="text"], input[type="search"], input:not([type])')) return;
      if (e.key.length !== 1 && !['Backspace', 'Enter', 'Delete'].includes(e.key)) return;
      click(e.key === 'Enter' || e.key === ' ' || e.key === 'Backspace');
    };
    plugins.keyboardSounds = {
      start(next) { s = next; document.addEventListener('keydown', onKey, true); },
      stop() { document.removeEventListener('keydown', onKey, true); void ctx?.close(); ctx = null; },
    };
  }

  // KeywordNotify: a toast when a message contains one of your words, wherever it is posted
  {
    let rules: RegExp[] = []; let s: Settings = {}; let off: (() => void) | null = null;
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const build = (list: unknown): RegExp[] => (Array.isArray(list) ? list : []).flatMap((raw) => {
      const v = String(raw).trim(); if (!v) return [];
      const re = /^\/(.{1,200})\/([imsu]*)$/.exec(v);
      try { return [re ? new RegExp(re[1]!, re[2]!.includes('i') ? re[2]! : re[2]! + 'i') : new RegExp(`(^|[^\\p{L}\\p{N}])${esc(v)}($|[^\\p{L}\\p{N}])`, 'iu')]; } catch { return []; }
    });
    const onMessage = (a: any) => {
      const m = a.message;
      if (!m || a.optimistic || !rules.length || typeof m.content !== 'string' || !m.author || m.author.id === me() || (m.author.bot && !s.bots)) return;
      if (store('RelationshipStore')?.isBlocked?.(m.author.id)) return;
      if (m.channel_id === selectedChannelId() && document.hasFocus()) return;
      if (!rules.some((r) => r.test(m.content))) return;
      const ch = store('ChannelStore')?.getChannel?.(m.channel_id);
      const g = ch?.guild_id ? store('GuildStore')?.getGuild?.(ch.guild_id) : null;
      const where = g ? `${g.name} › #${ch.name}` : ch?.name || 'a DM';
      const text = `${nameOf(m.author, ch?.guild_id ?? null)} in ${where}: ${m.content.slice(0, 120)}`;
      toast(text, [{ label: 'Jump', run: () => jump({ channelId: m.channel_id, messageId: m.id, guildId: ch?.guild_id ?? null }) }], 12000);
      if (s.desktop) try { new Notification('ZERO · keyword', { body: text, silent: true }); } catch { /* none */ }
    };
    plugins.keywordNotify = {
      start(next) { s = next; rules = build(s.keywords); ensureUiCss(); off = on('MESSAGE_CREATE', onMessage); },
      stop() { off?.(); off = null; rules = []; },
    };
  }

  // FriendNotifications: a toast when a friend comes online (or goes offline)
  {
    let s: Settings = {}; let off: (() => void) | null = null; let since = 0;
    const last = new Map<string, string>();
    const watched = (uid: string): boolean => {
      const list = (Array.isArray(s.only) ? s.only : []).map((x: string) => String(x).trim().toLowerCase()).filter(Boolean);
      if (!list.length) return true;
      const u = userOf(uid);
      return list.includes(uid) || list.includes(String(u?.username ?? '').toLowerCase()) || list.includes(String(u?.globalName ?? '').toLowerCase());
    };
    const onPresence = (a: any) => {
      const R = store('RelationshipStore');
      for (const up of a.updates ?? []) {
        const uid = up?.user?.id; const st = String(up?.status ?? '');
        if (!uid || !st || R?.getRelationshipType?.(uid) !== 1) continue;
        const was = last.get(uid) ?? (store('PresenceStore')?.getStatus?.(uid) ?? 'offline');
        last.set(uid, st);
        if (Date.now() - since < 30000 || !watched(uid)) continue; // the first wave after starting is not news
        const name = nameOf(userOf(uid), null);
        let text = '';
        if (was === 'offline' && st !== 'offline' && s.online !== false) text = `${name} is now online.`;
        else if (was !== 'offline' && st === 'offline' && s.offline) text = `${name} went offline.`;
        if (!text) continue;
        toast(text, st !== 'offline' ? [{ label: 'Message', run: () => { const dm = store('ChannelStore')?.getDMFromUserId?.(uid); if (dm) navigate(`/channels/@me/${dm}`); else navigate('/channels/@me'); } }] : [], 8000);
        if (s.desktop) try { new Notification('ZERO', { body: text, silent: true }); } catch { /* none */ }
      }
    };
    plugins.friendNotifications = {
      start(next) { s = next; since = Date.now(); last.clear(); ensureUiCss(); off = on('PRESENCE_UPDATES', onPresence); },
      stop() { off?.(); off = null; last.clear(); },
    };
  }

  // RecentDMSwitcher: Ctrl+Tab goes to the DM you used before (Ctrl+Shift+Tab the other way)
  {
    let s: Settings = {}; let off: (() => void) | null = null;
    let recent: string[] = []; let snap: string[] | null = null; let idx = 0;
    const pathOf = (id: string) => { const g = guildOf(id); return `/channels/${g ?? '@me'}/${id}`; };
    const onSelect = (a: any) => {
      const id = a.channelId;
      if (snap || typeof id !== 'string' || !/^\d{15,22}$/.test(id)) return;
      if (!s.channels && a.guildId) return;
      recent = [id, ...recent.filter((x) => x !== id)].slice(0, 20);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault(); e.stopPropagation();
      if (!snap) { const cur = selectedChannelId(); snap = cur && recent[0] === cur ? recent.slice() : [cur ?? '', ...recent].filter(Boolean); idx = 0; }
      if (snap.length < 2) { toast('Open another DM first: ZERO remembers the ones you visit.'); return; }
      idx = (idx + (e.shiftKey ? -1 : 1) + snap.length) % snap.length;
      navigate(pathOf(snap[idx]!));
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key !== 'Control' || !snap) return;
      const id = snap[idx]; snap = null;
      if (id) recent = [id, ...recent.filter((x) => x !== id)];
    };
    plugins.recentDmSwitcher = {
      start(next) {
        s = next; ensureUiCss();
        const cur = selectedChannelId(); if (cur && (s.channels || !guildOf(cur))) recent = [cur];
        off = on('CHANNEL_SELECT', onSelect);
        document.addEventListener('keydown', onKey, true); document.addEventListener('keyup', onUp, true);
      },
      stop() { off?.(); off = null; document.removeEventListener('keydown', onKey, true); document.removeEventListener('keyup', onUp, true); recent = []; snap = null; },
    };
  }

  // ------------------------------------------------------------------ lifecycle
  const running = new Map<string, string>(); // id -> settings json
  let wanted: Record<string, Settings> = {};
  let readyTimer = 0;

  function apply(): void {
    for (const [id, sig] of running) {
      if (!wanted[id] || JSON.stringify(wanted[id]) !== sig) {
        try { plugins[id]?.stop(); } catch { /* ignore */ }
        running.delete(id);
      }
    }
    for (const [id, s] of Object.entries(wanted)) {
      if (running.has(id) || !plugins[id]) continue;
      try { plugins[id].start(s); running.set(id, JSON.stringify(s)); } catch { /* broken plugin stays off */ }
    }
  }
  function whenReady(): void {
    clearTimeout(readyTimer);
    if (!Object.keys(wanted).length && !running.size) return;
    const ok = wreq() && store('UserStore')?.getCurrentUser?.() && dispatcher();
    if (ok) { apply(); return; }
    readyTimer = window.setTimeout(whenReady, 1000);
  }

  document.addEventListener('zero:cfg', (e) => {
    let data: any;
    try { data = JSON.parse(String((e as CustomEvent).detail)); } catch { return; }
    if (!data || typeof data !== 'object') return;
    wanted = data.plugins && typeof data.plugins === 'object' ? data.plugins : {};
    // Saved data (reminders, notes...) is taken only for a plugin that is not running: a running plugin's own
    // copy is the newer one.
    if (data.data && typeof data.data === 'object') for (const [k, v] of Object.entries(data.data)) if (!running.has(k) && v && typeof v === 'object') pdata[k] = v;
    const g = data.game;
    const nextGame = g && typeof g.id === 'string' && typeof g.name === 'string' ? { id: g.id, name: g.name, start: Number(g.start) || Date.now() } : null;
    const changed = JSON.stringify(nextGame) !== JSON.stringify(game);
    game = nextGame;
    whenReady();
    if (changed) for (const fn of gameListeners) { try { fn(); } catch { /* ignore */ } }
  });
}
