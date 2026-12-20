// Vzhooh bridge — not part of Undertone. Copied into public/sound/ by scripts/sound-vendor.mjs.
// Lets the Vzhooh page around this one pause sound mode (free the microphone and the speaker)
// when the user switches to network mode, and resume it when they come back.
// Queued messages stay queued while paused and go out after resuming.
(function () {
  'use strict';
  if (window.parent === window) return;           // opened on its own: nothing to bridge
  let resumeWanted = false;
  const room = () => window.ROOM;
  window.VZ_SOUND = {
    /** Stop listening and sending. Returns true when sound was on (it will be turned back on by resume). */
    pause() {
      const R = room();
      if (!R || typeof R.stop !== 'function') return false;
      if (R.stop()) resumeWanted = true;
      return resumeWanted;
    },
    /** Turn sound back on if pause() turned it off (or, with force, because it was on before Vzhooh reloaded this
     *  page with a newer version). Resolves to true when the microphone is listening again. */
    resume(force) {
      const R = room();
      if (!R || !(resumeWanted || force)) return Promise.resolve(false);
      resumeWanted = false;
      return Promise.resolve(R.start()).then(() => !!R.started(), () => false);
    },
    /** queued counts only what carries a post or a message: presence beacons, key announcements and requests
     *  (items Undertone rebuilds by itself whenever they are due) are not the person's messages. */
    state() {
      const R = room(), q = R && R._test && R._test.txq;
      const queued = q ? q.filter(x => x && !x.refresh && !/^(BEACON|AUTHOR:)/.test(x.key)).length : 0;
      return { ready: !!R, on: !!(R && R.started && R.started()), queued, resume: resumeWanted };
    },
  };
  // Undertone sets #feed in the address while the page is still loading, and the browser then jumps to that
  // anchor, hiding the top of the feed. Undertone itself wants the top (its tab switch scrolls to 0), so undo the
  // jump once after loading — only if the person has not scrolled or tapped yet.
  let touched = false;
  for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) addEventListener(ev, () => { touched = true; }, { once: true, passive: true, capture: true });
  addEventListener('load', () => setTimeout(() => { if (!touched && window.ROOM && ROOM.tab === 'feed' && scrollY > 0) scrollTo(0, 0); }, 60), { once: true });
  try { window.parent.postMessage({ vzSound: 'ready' }, location.origin); } catch (_) { /* ignore */ }
})();
