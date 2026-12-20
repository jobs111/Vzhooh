// Two ways to talk: "Network" (the messenger) and "Sound" (Undertone: encrypted messages through the air,
// no internet needed — https://github.com/sparkyniner/undertone, MIT, copied into public/sound/).
// The mode bar sits on top of the main screen; the two panes slide under it.
// Sound mode works while its tab is open: leaving it frees the microphone and the speaker (so its signals never
// mix with a call or a voice message), and coming back turns it on again.
import { app } from './app';
import { t } from './i18n';
import { h } from './util';

const shell = document.getElementById('shell')!;
const bar = document.getElementById('modebar')!;
const panes = document.getElementById('panes')!;
const appEl = document.getElementById('app')!;
const SOUND_URL = './sound/index.html';

interface SoundApi { pause(): boolean; resume(): Promise<boolean>; state(): { ready: boolean; on: boolean; queued: number; resume: boolean } }
let pane: HTMLElement | null = null;
let frame: HTMLIFrameElement | null = null;
let loaded = false;
let loading: Promise<void> | null = null;
let pushed = false;          // the sound screen was opened with a history entry of its own (Back returns to network mode)
let navs = 0;                // page changes inside the sound frame since it was opened (they add history entries too)
let wantBar = false;
export let soundOn = false;
let notify: (text: string) => void = () => {};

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
  bar.replaceChildren(h('div.seg2', { role: 'tablist', 'aria-label': t('modeLabel') }, h('span.thumb', { 'aria-hidden': 'true' }), net, snd));
  sync();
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
  try {
    const scope = new URL('./sound/', location.href).href;
    return (await caches.keys()).some(k => k.startsWith('undertone:' + scope));
  } catch { return false; }
}
function ensurePane() {
  if (pane) return;
  pane = h('div.sndpane#sound');
  panes.append(pane);
  sync();
}
function load(): Promise<void> {
  return loading ||= doLoad().finally(() => { loading = null; });
}
async function doLoad() {
  ensurePane();
  if (frame) return;
  if (!navigator.onLine && !(await soundCached())) {
    pane!.replaceChildren(h('div.sndmsg', h('p', '📡'), h('p', t('sndOffline')),
      h('button.primary', { onclick: () => { pane!.replaceChildren(); void load(); } }, t('retry2'))));
    return;
  }
  const wait = h('div.sndmsg', h('div.spin', { 'aria-hidden': 'true' }), h('p', t('sndLoading')));
  const f = frame = h('iframe.sndframe', {
    src: SOUND_URL, title: t('modeSound'), allow: 'microphone; autoplay; clipboard-write; screen-wake-lock',
  }) as HTMLIFrameElement;
  f.addEventListener('load', () => {
    if (loaded) navs++;
    loaded = true;
    wait.remove();
    if (soundOn) void api()?.resume();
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
  else if (loaded) void api()?.resume();
}
/** Router: leave sound mode — pause it, so the microphone and the speaker are free. */
export function hideSound() {
  if (!soundOn) return;
  soundOn = false;
  pushed = pushed && location.hash === '#sound';
  sync();
  // Undertone's extra pages (Music messages, Measure the range) use the microphone too and have no bridge:
  // leaving sound mode from one of them returns the frame to the main page, which releases everything.
  try {
    const w = frame?.contentWindow;
    if (w && !/\/sound\/(index\.html)?$/.test(w.location.pathname)) { w.location.replace(new URL(SOUND_URL, location.href).href); return; }
  } catch { /* ignore */ }
  const a = api();
  if (a && a.pause()) {
    const q = a.state().queued;
    notify(q ? t('sndPausedQ', q) : t('sndPaused'));
  }
}

export function initModes(toast: (text: string) => void) {
  notify = text => toast(text);
  drawBar();
  app.on('rooms', sync);
  app.on('notify', sync);
}
