interface Look { style: 'card' | 'pills' | 'minimal'; bg: string; light: boolean; speak: string; opacity: number; channel: boolean }
interface Data { channel: string; users: { name: string; speaking: boolean; mute: boolean; deaf: boolean; me: boolean }[]; size: string; look?: Look; moving?: boolean; lang?: 'en' | 'fr' }
declare global { interface Window { overlay: { onData(cb: (d: Data) => void): void; done(): void } } }

const list = document.getElementById('list')!;
const head = document.getElementById('head')!;
const title = document.getElementById('title')!;
const done = document.getElementById('done') as HTMLButtonElement;
done.addEventListener('click', () => window.overlay.done());

/** The few words the overlay itself shows, in Discord's language. */
const FR: Record<string, string> = {
  Done: 'Terminé', muted: 'micro coupé', deafened: 'casque coupé', 'Drag me': 'Glissez-moi',
  You: 'Vous', 'A friend': 'Un ami', 'Someone muted': 'Quelqu’un en sourdine',
};
let fr = false;
const t = (s: string) => (fr ? FR[s] ?? s : s);

/** #rrggbb + opacity → rgba(); the colors were checked in the main process. */
const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

window.overlay.onData((d) => {
  const look: Look = d.look ?? { style: 'card', bg: '#111214', light: false, speak: '#23a55a', opacity: 0.72, channel: true };
  fr = d.lang === 'fr';
  done.textContent = t('Done');
  const b = document.body;
  b.className = [d.size === 'small' || d.size === 'large' ? d.size : '', 'style-' + look.style, look.light ? 'light' : '', d.moving ? 'moving' : ''].filter(Boolean).join(' ');
  // CSSOM custom properties (allowed by the page's CSP, unlike inline style attributes)
  b.style.setProperty('--bg', rgba(look.bg, look.opacity));
  b.style.setProperty('--speak', look.speak);
  b.style.setProperty('--speak-ring', rgba(look.speak, 0.35));
  title.textContent = d.moving ? t(d.channel) : d.channel;
  head.hidden = !look.channel;
  done.hidden = !d.moving;
  list.replaceChildren(...d.users.map((u) => {
    const li = document.createElement('li');
    li.className = (u.speaking ? 'speaking ' : '') + (u.me ? 'me' : '');
    const dot = document.createElement('span'); dot.className = 'dot';
    const name = document.createElement('span'); name.className = 'name'; name.textContent = d.moving ? t(u.name) : u.name;
    li.append(dot, name);
    if (u.deaf || u.mute) { const f = document.createElement('span'); f.className = 'flag'; f.textContent = t(u.deaf ? 'deafened' : 'muted'); li.append(f); }
    return li;
  }));
});
export {};
