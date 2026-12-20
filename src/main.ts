import './style.css';
import { app } from './app';
import { lang, setLang, t } from './i18n';
import { canKeep, keepSound, soundBusy } from './modes';
import { initUi, route, toast } from './ui';
import { h } from './util';

const root = document.getElementById('app')!;
let started = false;

async function start() {
  if (started) return;
  started = true;
  await app.init();
  initUi();
  await route();
  if (canKeep()) {
    // Updates: check often and switch to the new version by itself — but only at a calm moment: the app is in the
    // background or on the main screen, with no call, transfer, sound-mode transmission or half-typed text.
    const had = !!navigator.serviceWorker.controller;
    let pending = false;
    const apply = () => {
      if (!pending) return;
      if ([...app.rooms.values()].some(r => r.call.st !== 'idle' || r.xfer.busy) || soundBusy()) return;
      const typing = [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input[type=text], input[type=password]')].some(e => e.value.trim());
      const calm = !document.querySelector('.sheet, .qrfull, .rec:not([hidden])');
      if (calm && (document.hidden ? !typing || !location.hash.slice(1) : !location.hash.slice(1) && !typing)) location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !pending) { pending = true; toast(t('update'), 5000); setTimeout(apply, 1500); } });
    setInterval(apply, 5000);
    document.addEventListener('visibilitychange', apply);
    const reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => null);
    // Sound mode is saved too (a few seconds later, so the app itself loads first) and kept up to date.
    const check = () => { void reg?.update().catch(() => {}); void keepSound(); };
    void reg?.update().catch(() => {});
    setTimeout(() => void keepSound(), 3000);
    setInterval(check, 15 * 60e3);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    addEventListener('online', () => void keepSound());
  }
}
function otherTab() {
  app.wire.stop();
  root.replaceChildren(h('div.lock', h('p', t('otherTab')), h('button.primary', { onclick: () => void hold(true).then(() => location.reload()) }, t('useHere'))));
}
/** Only one tab may run the app (two tabs would both answer the same handshakes). */
function hold(steal: boolean): Promise<boolean> {
  return new Promise(res => {
    navigator.locks.request('vz-main', steal ? { steal: true } : { ifAvailable: true }, lock => {
      if (!lock) { res(false); return; }
      res(true);
      return new Promise(() => {});
    }).catch(() => otherTab());
  });
}
setLang(lang);
(async () => {
  if (navigator.locks && !(await hold(false))) { otherTab(); return; }
  await start();
})().catch(e => { console.error(e); root.textContent = 'Error: ' + e; });
// debugging/test handle: only when explicitly enabled on this device
if (import.meta.env.DEV || localStorage.getItem('vz.debug') === 'true') (window as any).__vz = app;
