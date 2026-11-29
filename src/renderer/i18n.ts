/**
 * Settings language: the same as Discord's (French when Discord is in French, English otherwise).
 * The UI is written in English; when French is on, every text node and the title / placeholder / aria-label
 * attributes are swapped through the dictionary below as they reach the page (a MutationObserver), so dialogs,
 * toasts and pages rebuilt later are covered too. Anything without a translation simply stays in English.
 */
import { FR, FR_PATTERNS } from './i18n.fr';

export type Lang = 'en' | 'fr';
let lang: Lang = 'en';
let observer: MutationObserver | null = null;
let englishTitle = '';
const ATTRS = ['title', 'placeholder', 'aria-label'];
/** The English each translated text node / attribute had, to switch back without rebuilding the page. */
const original = new WeakMap<Node, string>();
const originalAttrs = new WeakMap<Element, Record<string, string>>();

/** One string in the current language (English when no translation exists). */
export function tr(text: string): string {
  if (lang !== 'fr' || !text) return text;
  const key = text.trim();
  if (!key) return text;
  let out = FR[key];
  if (out === undefined) {
    for (const [re, fn] of FR_PATTERNS) {
      const m = re.exec(key);
      if (m) { out = fn(m); break; }
    }
  }
  if (out === undefined) return text;
  const lead = /^\s*/.exec(text)![0]; const tail = /\s*$/.exec(text)![0];
  return lead + out + tail;
}

function setAttr(el: Element, name: string, from: string, to: string): void {
  const o = originalAttrs.get(el) ?? {}; o[name] = from; originalAttrs.set(el, o);
  el.setAttribute(name, to);
}

function restore(node: Node): void {
  const o = original.get(node);
  if (o !== undefined) { node.nodeValue = o; original.delete(node); }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element; const a = originalAttrs.get(el);
    if (a) { for (const [k, v] of Object.entries(a)) el.setAttribute(k, v); originalAttrs.delete(el); }
  }
  node.childNodes.forEach(restore);
}

function translateNode(node: Node): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const p = node.parentElement;
    if (!p || p.closest('textarea, script, style, [data-no-tr]')) return;
    const v = node.nodeValue ?? '';
    const t = tr(v);
    if (t !== v) { original.set(node, v); node.nodeValue = t; }
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  if (el.closest('[data-no-tr]')) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v) { const t = tr(v); if (t !== v) setAttr(el, a, v, t); }
  }
  for (const child of Array.from(el.childNodes)) translateNode(child);
}

export function setLang(next: Lang): void {
  if (next === lang) return;
  lang = next;
  document.documentElement.lang = next;
  observer?.disconnect(); observer = null;
  if (lang === 'en') { restore(document.body); document.title = englishTitle; return; }
  englishTitle = document.title;
  translateNode(document.body);
  document.title = tr(document.title);
  observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'childList') r.addedNodes.forEach(translateNode);
      else if (r.type === 'characterData') translateNode(r.target);
      else if (r.type === 'attributes' && r.target.nodeType === Node.ELEMENT_NODE) {
        const el = r.target as Element; const v = el.getAttribute(r.attributeName!);
        if (v) { const t = tr(v); if (t !== v) setAttr(el, r.attributeName!, v, t); }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

export const currentLang = () => lang;
