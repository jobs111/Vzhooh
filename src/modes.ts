// Two ways to talk: "Network" (the messenger) and "Sound" (Undertone: encrypted messages through the air,
// no internet needed — https://github.com/sparkyniner/undertone, MIT, copied into public/sound/).
// The mode bar sits on top of the main screen; the two panes slide under it.
// Sound mode works while its tab is open: leaving it frees the microphone and the speaker (so its signals never
// mix with a call or a voice message), and coming back turns it on again.
// Sound mode is saved on the device on the first visit, even if its tab is never opened (keepSound), so it opens
// without internet later; a newer version replaces the old one by itself.
import { app } from './app';
import { lang, Lang, setLang, t } from './i18n';
import { h } from './util';

const shell = document.getElementById('shell')!;
const bar = document.getElementById('modebar')!;
const panes = document.getElementById('panes')!;
const appEl = document.getElementById('app')!;
const SOUND_URL = './sound/index.html';
const SOUND_SW = './sound/sw.js';
const soundScope = () => new URL('./sound/', location.href).href;

interface SoundApi { pause(): boolean; resume(force?: boolean): Promise<boolean>; state(): { ready: boolean; on: boolean; queued: number; resume: boolean } }
let pane: HTMLElement | null = null;
let frame: HTMLIFrameElement | null = null;
let loaded = false;
let loading: Promise<void> | null = null;
let pushed = false;          // the sound screen was opened with a history entry of its own (Back returns to network mode)
let navs = 0;                // page changes inside the sound frame since it was opened (they add history entries too)
let wantBar = false;
let stale = false;           // a newer sound mode was saved while the frame still shows the old one
let selfReload = false;      // the frame is being reloaded by Vzhooh (not a page change made by the person)
let carryOn = false;         // sound was on before such a reload: turn it on again
let retry = 0;               // timer that tries the reload again while the person is busy
export let soundOn = false;
let notify: (text: string) => void = () => {};
let relang: () => void = () => {};

const api = (): SoundApi | undefined => {
  try { return (frame?.contentWindow as any)?.VZ_SOUND; } catch { return undefined; }
};
/** Sound mode is on screen or still has something to send: never reload the page then. */
export const soundBusy = () => soundOn || (api()?.state().queued || 0) > 0;

function drawBar() {
  const net = h('button.mseg#mode-net', { role: 'tab', type: 'button', onclick: () => switchMode(false) },
    h('span.mic', '🌐'), h('span', t('modeNet')), h('span.mbadge', { hidden: true }));
  const snd = h('button.mseg#mode-snd', { role: 'tab', type: 'button', onclick: () => switchMode(true) },
    h('span.mic', '🔊'), h('span', t('modeSound')));
  const lb = (l: Lang, label: string) => h('button.lseg#lang-' + l, { type: 'button', 'aria-pressed': String(lang === l), onclick: () => changeLang(l) }, label);
  bar.replaceChildren(h('div.seg2', { role: 'tablist', 'aria-label': t('modeLabel') }, h('span.thumb', { 'aria-hidden': 'true' }), net, snd),
    h('div.langsw', { role: 'group', 'aria-label': t('lang') }, lb('ru', 'RU'), lb('en', 'EN')));
  sync();
}
/** Language for the whole app: the network screens and sound mode (Undertone follows it live). */
function changeLang(l: Lang) {
  if (l === lang) return;
  setLang(l);
  drawBar();
  try { (frame?.contentWindow as any)?.VZ_LANG?.set(l); } catch { /* ignore */ }
  if (pane && !frame && pane.querySelector('.sndmsg')) offline();     // the "no connection" note, in the new language
  pane?.querySelector('.sndmsg .spin + p')?.replaceChildren(t('sndLoading'));
  if (frame) frame.title = t('modeSound');
  if (!soundOn) relang();      // in sound mode the network screen is drawn again when the user comes back
}
function sync() {
  bar.hidden = !(wantBar || soundOn);
  shell.classList.toggle('mb', !bar.hidden);
  shell.classList.toggle('snd', soundOn);
  bar.querySelector('#mode-net')?.setAttribute('aria-selected', String(!soundOn));
  bar.querySelector('#mode-snd')?.setAttribute('aria-selected', String(soundOn));
  appEl.inert = soundOn;
  if (pane) pane.inert = !soundOn;
  const unread = app.visibleRooms.reduce((a, r) => a + r.rec.unread, 0);
  const badge = bar.querySelector<HTMLElement>('.mbadge');
  if (badge) { badge.hidden = !(soundOn && unread); badge.textContent = String(unread); }
}
/** Called by every screen: only the main screen shows the mode bar (sub-screens keep their full height). */
export function setModebar(visible: boolean) { wantBar = visible; sync(); }

/** The mode bar was tapped. */
export function switchMode(sound: boolean) {
  if (sound === soundOn) return;
  if (sound) { pushed = true; location.hash = 'sound'; return; }          // the router calls showSound()
  // "Back" returns to the screen we came from — unless pages were opened inside sound mode: then Back would only
  // step back inside it, so the network screen is opened directly instead.
  if (pushed && !navs && location.hash === '#sound') history.back();
  else { history.replaceState(null, '', location.pathname + location.search); window.dispatchEvent(new HashChangeEvent('hashchange')); }
}

async function soundCached(): Promise<boolean> {
  try { return (await caches.keys()).some(k => k.startsWith('undertone:' + soundScope())); } catch { return false; }
}

// ---------- saved for use without internet ----------
/** Service workers work here: the live site (https); tests switch them on explicitly on their local server. */
export const canKeep = () => 'serviceWorker' in navigator &&
  (location.protocol === 'https:' || (isSecureContext && localStorage.getItem('vz.sw') === 'true'));
const soundReg = async () => (await navigator.serviceWorker.getRegistrations()).find(r => r.scope === soundScope());
/** Save sound mode on the device ahead of time — its own service worker (Undertone's) caches all its files — so it
 *  opens without internet even if its tab was never opened. Later calls look for a newer version. */
export async function keepSound(): Promise<void> {
  if (!canKeep() || !navigator.onLine) return;
  try {
    const reg = await soundReg();
    if (!reg) await navigator.serviceWorker.register(SOUND_SW, { scope: './sound/' });
    else await reg.update();
  } catch { /* no connection or blocked: tried again later */ }
}
/** For the settings screen: is the app saved for use without internet? */
export async function offlineState(): Promise<'ready' | 'saving' | 'none' | 'off'> {
  if (!canKeep()) return 'off';
  try {
    const [main, snd] = await Promise.all([navigator.serviceWorker.getRegistration(), soundReg()]);
    if (main?.active && snd?.active && await soundCached()) return 'ready';
    return main || snd ? 'saving' : navigator.onLine ? 'saving' : 'none';
  } catch { return 'off'; }
}
/** The frame's service worker was replaced by a newer one: the page in the frame is outdated from now on. */
function watchFrame(f: HTMLIFrameElement) {
  try {
    const sw = f.contentWindow?.navigator.serviceWorker;
    if (!sw) return;
    let had = !!sw.controller;       // the first worker taking over a page loaded from the network is not an update
    sw.addEventListener('controllerchange', () => { if (had && f === frame) { stale = true; refresh(); } had = true; });
  } catch { /* ignore */ }
}
/** The frame shows sound mode's main page (not Music messages or the range test, which have no bridge). */
function onMain(): boolean {
  try { return /\/sound\/(index\.html)?$/.test(frame!.contentWindow!.location.pathname); } catch { return true; }
}
function typing(): boolean {
  try {
    return [...frame!.contentDocument!.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input[type=text], input[type=password], input:not([type])')]
      .some(e => e.value.trim() !== '');
  } catch { return false; }
}
/** Load the newer version into the frame — only when nobody would notice: nothing unsent or half-typed, the
 *  microphone not in use on screen (when the person leaves sound mode, it is paused first and turned on again later),
 *  and not over one of the extra pages while it is on screen (they may be listening or encoding a song). */
function refresh() {
  if (!stale || !frame) { clearInterval(retry); retry = 0; return; }
  if (selfReload) return;
  const s = api()?.state();
  if ((s && s.queued > 0) || typing() || (soundOn && (s?.on || !onMain()))) { retry ||= window.setInterval(refresh, 5000); return; }
  stale = false;
  clearInterval(retry); retry = 0;
  carryOn = carryOn || !!s?.resume;
  reloadFrame();
}
function reloadFrame() {
  selfReload = true;
  try { frame!.contentWindow!.location.replace(new URL(SOUND_URL, location.href).href); } catch { selfReload = false; }
}
/** Sound mode is on screen: turn it on again if it was on before. */
function wake() {
  if (selfReload) return;                // the reloaded page does it when it is ready
  void api()?.resume(carryOn);
  carryOn = false;
}
function ensurePane() {
  if (pane) return;
  pane = h('div.sndpane#sound');
  panes.append(pane);
  sync();
}
/** Sound mode has never been opened and there is no internet: say so, with a retry button. */
function offline() {
  pane!.replaceChildren(h('div.sndmsg', h('p', '📡'), h('p', t('sndOffline')),
    h('button.primary', { onclick: () => { pane!.replaceChildren(); void load(); } }, t('retry2'))));
}
function load(): Promise<void> {
  return loading ||= doLoad().finally(() => { loading = null; });
}
async function doLoad() {
  ensurePane();
  if (frame) return;
  if (!navigator.onLine && !(await soundCached())) { offline(); return; }
  const wait = h('div.sndmsg', h('div.spin', { 'aria-hidden': 'true' }), h('p', t('sndLoading')));
  const f = frame = h('iframe.sndframe', {
    src: SOUND_URL, title: t('modeSound'), allow: 'microphone; autoplay; clipboard-write; screen-wake-lock',
  }) as HTMLIFrameElement;
  f.addEventListener('load', () => {
    if (loaded && !selfReload) navs++;
    selfReload = false;
    stale = false;               // a page loaded just now comes from the version saved last
    loaded = true;
    wait.remove();
    watchFrame(f);
    if (soundOn) wake();
  });
  pane!.replaceChildren(wait, f);
}

/** Router: show sound mode (the network screen underneath stays as it was). */
export function showSound() {
  if (soundOn) return;
  soundOn = true;
  navs = 0;
  sync();
  if (!frame) void load();
  else if (loaded) { if (stale) refresh(); wake(); }
}
/** Router: leave sound mode — pause it, so the microphone and the speaker are free. */
export function hideSound() {
  if (!soundOn) return;
  soundOn = false;
  pushed = pushed && location.hash === '#sound';
  sync();
  // Undertone's extra pages (Music messages, Measure the range) use the microphone too and have no bridge:
  // leaving sound mode from one of them returns the frame to the main page, which releases everything.
  if (frame && !onMain()) { stale = false; reloadFrame(); return; }
  const a = api();
  if (a && a.pause()) {
    const q = a.state().queued;
    notify(q ? t('sndPausedQ', q) : t('sndPaused'));
  }
  refresh();             // an outdated page is replaced now, while nobody is looking at it
}

export function initModes(toast: (text: string) => void, redraw: () => void) {
  notify = text => toast(text);
  relang = redraw;
  drawBar();
  app.on('rooms', sync);
  app.on('notify', sync);
}
