// Offline modem loopbacks. Never read a device identity or request audio here.
importScripts('lib/ggwave.js', 'rs.js', 'core.js', 'jam.js', 'chirp.js', 'air.js', 'modem.js');

(async () => {
  const { wire, eq, enc } = RN;
  const myShort = Uint8Array.of(1, 2, 3, 4);
  const log = (kind, msg) => self.postMessage({ kind, msg });
  try {
    const gg = await ggwave_factory({ print: () => {}, printErr: () => {} });
    const m = new Modem(); m.gg = gg;
    const p = gg.getDefaultParameters(); p.sampleRateInp = 48000; p.sampleRateOut = 48000; p.soundMarkerThreshold = 4;
    m.inst = gg.init(p);
    const frame = wire.beacon(myShort, [{ short: myShort, next: 7 }]);
    const fake = { seq: 0, prev: new Uint8Array(16), ts: 1, type: 0, ttl: 0, body: enc.encode('x'.repeat(60)), sig: new Uint8Array(64) };
    const frag = wire.frags(myShort, fake)[0];
    for (const fast of [false, true]) {
      const checked = wire.checked(frag, 37);
      const ok = eq(m.loopback(checked, 'ULTRASOUND', 'LOW', fast) || new Uint8Array(), checked);
      log(ok ? 'ok' : 'err', 'self-test ggwave ' + (fast ? 'fast burst' : 'standard') + (ok ? ' passed' : ' FAILED'));
    }
    gg.free(m.inst);
    const trial = wire.burst(myShort, myShort, 0, 1, wire.frags(myShort, fake).slice(0, 3));
    for (const mode of ['RING', 'C32', 'C64', 'C96']) {
      const ok = eq(m.loopback(trial, mode, 'LOW') || new Uint8Array(), trial);
      log(ok ? 'ok' : 'err', 'self-test ' + mode + (ok ? ' passed' : ' FAILED'));
    }
    const short = trial.slice(0,84);
    const decoded = m.loopback(short,'S96','LOW');
    const ok = decoded && eq(decoded,short);
    log(ok ? 'ok' : 'err', 'self-test S96 ' + (ok ? 'passed' : 'FAILED'));
    for (const proto of ['CHIRP7', 'CHIRP6', 'FAST']) for (const band of Bands.ORDER) {
      const ok = eq(m.loopback(frame, proto, band) || new Uint8Array(), frame) && eq(m.loopback(frag, proto, band) || new Uint8Array(), frag);
      log(ok ? 'ok' : 'err', 'self-test ' + proto + ' in the ' + Bands.NAME[band].toLowerCase() + ' band: ' + (ok ? 'passed' : 'FAILED'));
    }
  } catch (e) {
    log('err', 'self-test error: ' + e.message);
  } finally {
    self.close();
  }
})();
