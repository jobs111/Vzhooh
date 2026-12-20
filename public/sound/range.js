// Undertone range test (range.html): one device sends numbered signals through its speaker, the other counts how many
// arrive at each distance. Nothing here goes over the network: a signal is a short modem frame, the same kind the
// app sends, and the count is kept on the device that listens.
//
// A signal: [0xD7 0x3A][run 2][number 2][part start 2][distance 2, in 0.1 m][period 1, in 0.25 s][filler]
//   run        a random number for one press of "Start sending"
//   number     0, 1, 2 … within the run
//   part start the number of the first signal sent with the present settings (distance, speed, size, band): the
//              listener knows exactly which missed numbers belong to which settings
//   distance   what the sender's own distance field says (0: not set there)
//   period     seconds from one signal's start to the next, so the listener can count the ones it never heard
(function (root) {
  const M0 = 0xD7, M1 = 0x3A, PACKED = 146, GAP = 1200;
  const coherent = mode => mode === 'C32' || mode === 'C64' || mode === 'C96' || mode === 'RING';
  // Match one 100-byte envelope packed into three pieces (34 bytes of framing
  // and a 12-byte addressed burst header).
  // The test substitutes its own counters and deterministic bytes. Millisecond
  // cadence keeps short tests accurate. A finite run advertises its count in
  // every frame so the receiver can include missed signals at either end.
  const frame = ({ run, n, seg, dm = 0, period = 0, size = 12, limit = 0 }) => {
    const b = new Uint8Array(Math.max(11, size));
    b.set([M0, M1, run >> 8 & 255, run & 255, n >> 8 & 255, n & 255, seg >> 8 & 255, seg & 255, dm >> 8 & 255, dm & 255, Math.max(1, Math.min(255, Math.round(period * 4)))]);
    if (size === PACKED) {
      const ms = Math.min(65535, Math.max(500, Math.round(period * 1000)));
      b[11] = ms >> 8; b[12] = ms & 255; b[13] = limit;
      let x = (run << 16 | n) ^ 0x7ab2c801;
      for (let i = 14; i < b.length; i++) {
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
        b[i] = x & 255;
      }
    } else for (let i = 11; i < b.length; i++) b[i] = (i * 151 + n * 31) & 255;
    return b;
  };
  const validUltrasound = b => b.length >= 13 && b[0] === M0 && (b[1] >= 0x3B && b[1] <= 0x3E) &&
    Air.crc16(b.subarray(0, -2)) === (b[b.length - 2] << 8 | b[b.length - 1]);
  function parse(b) {
    if (!b || b.length < 11 || b[0] !== M0 || b[1] !== M1) return null;
    const p = { run: b[2] << 8 | b[3], n: b[4] << 8 | b[5], seg: b[6] << 8 | b[7], dm: b[8] << 8 | b[9], period: b[10] / 4, size: b.length };
    if (p.size === PACKED) {
      p.period = (b[11] << 8 | b[12]) / 1000; p.limit = b[13];
      if (p.period < 0.5 || p.seg > p.n || (p.limit && (p.limit !== 10 || p.n >= p.limit))) return null;
      const expected = frame(p);
      if (b.some((v, i) => i >= 14 && v !== expected[i])) return null;
    }
    return p;
  }
  function useful(r) {
    if (r.size === PACKED && coherent(r.mode)) return 100;
    return r.size === (r.band === 'GG' ? 55 : 50) ? 40 : 0;
  }
  function rate(r) {
    // Continuous runs include the regular pause after each signal. A finite
    // set stops at the end of its final waveform, so it has one less pause.
    const elapsed = r.period * r.sent - (r.complete ? GAP : 0);
    return elapsed > 0 && useful(r) ? (1000 * useful(r) * r.got / elapsed).toFixed(1) : null;
  }

  // The listener's count. Times in ms. A "row" is one distance with one set of sender settings.
  class Tracker {
    static QUIET = 180000;          // with nothing heard for this long, stop counting missed signals: the sender may have stopped
    constructor(rows) { this.rows = rows || []; this.cur = null; this.src = null; this.own = 0; this.since = 0; }
    // the number of the last signal the sender should have finished by now
    est(now) {
      const s = this.src; if (!s) return -1;
      const estimate = s.n + Math.max(0, Math.floor(Math.min(now - s.at, Tracker.QUIET) / s.period - 0.3));
      return s.limit ? Math.min(s.limit - 1, estimate) : estimate;
    }
    _close(now, end) {
      const c = this.cur; this.cur = null; if (!c) return -1;
      c.end = Math.max(end === undefined ? this.est(now) : end, c.last);
      if (c.end >= c.start || c.got) this.rows.push(Tracker.row(c, c.end));
      return c.end;
    }
    _open(now, start, dm, s) { this.cur = { dm, mode: s.mode, band: s.band, size: s.size, period: s.period, limit: s.limit, seg: s.seg, start, last: start - 1, got: 0, combined: 0, snr: 0, sn: 0, bad: 0, seen: [], at: now }; }
    static row(c, end) {
      return { dm: c.dm, mode: c.mode, band: c.band, size: c.size, period: c.period, complete: !!c.limit && end >= c.limit - 1,
        got: c.got, combined: c.combined, sent: Math.max(end - c.start + 1, c.got), bad: c.bad, snr: c.sn ? c.snr / c.sn : null, at: c.at };
    }
    // this device began to listen (turned on, came back to the page, stopped sending)
    listening(now) { this.since = now; }
    // this device stopped listening: the open row ends here, and the sender is forgotten
    pause(now) { this._close(now); this.src = null; }
    // the distance field of this device changed (0: cleared)
    setOwn(dm, now) {
      if (dm === this.own) return; this.own = dm; this.since = now;
      if (!this.cur) return;
      const s = this.src, e = this._close(now);
      if (s.limit && e >= s.limit - 1) { this.src = null; return; }
      this._open(now, e + 1, dm || s.dm, s);
    }
    // a signal arrived
    ping(p, mode, band, info, now) {
      let s = this.src;
      if (s && s.run === p.run && (p.n === s.n || (s.limit && p.n < s.n))) return;
      const period = Math.max(500, p.period * 1000), dm = this.own || p.dm;
      // the sender started again, (p.n + 1) signals ago: the old row ends where the old run stopped
      if (s && (s.run !== p.run || p.n < s.n)) { this._close(now, s.limit ? s.limit - 1 : this.est(now - (p.n + 1) * period)); this.src = s = null; }
      const c = this.cur;
      const next = { run: p.run, n: p.n, at: now, period, limit: p.limit, seg: p.seg, dm: p.dm, mode, band, size: p.size };
      if (!(c && c.seg === p.seg && c.dm === dm && c.mode === mode && c.band === band)) {
        let start;
        // the sender changed its settings at number p.seg: the open row ends just before it
        if (c) start = Math.max(p.seg, this._close(now, p.seg > c.start ? p.seg - 1 : Math.min(this.est(now), p.n - 1)) + 1);
        // first contact: count the signals sent since this device began to listen, not the ones before
        else start = p.limit ? p.seg : Math.max(p.seg, p.n - Math.max(0, Math.floor((now - this.since) / period - 0.75)));
        this._open(now, Math.min(start, p.n), dm, next);
      }
      this.src = next;
      const g = this.cur; g.got++; g.last = p.n; g.seen.push(p.n); if (g.seen.length > 60) g.seen.shift();
      g.period += (period - g.period) / g.got;
      if (info?.combined) g.combined++;
      if (info && info.snr !== undefined) { g.snr += info.snr; g.sn++; }
    }
    // a signal was heard but could not be read
    lost() { if (this.cur && !this.cur.saved) this.cur.bad++; }
    // what to show now: the live row, the last 20 signals (true: arrived), whether the sender has gone quiet
    view(now) {
      const c = this.cur; if (!c) return { live: null, dots: [], quiet: false, last: 0 };
      const end = Math.max(this.est(now), c.last), got = new Set(c.seen), dots = [];
      for (let n = Math.max(c.start, end - 19); n <= end; n++) dots.push(got.has(n));
      const live = Tracker.row(c, end);
      return { live, dots, done: live.complete, quiet: !live.complete && now - this.src.at >= Tracker.QUIET, last: now - this.src.at };
    }
    all(now) { const v = this.view(now); return v.live ? this.rows.concat([v.live]) : this.rows.slice(); }
    clear() { this.rows = []; this.cur = null; this.src = null; }
  }

  const SPEEDS = { RING: 'Ringtone', CHIRP7: 'Room', CHIRP6: 'Quick', FAST: 'Near', CHIRP8: 'Steady', CHIRP9: 'Far', SILENT: 'Silent', TURBO: 'Turbo', C32: 'Coherent 32', C64: 'Coherent 64', C96: 'Coherent 96', ULTRASOUND: 'ggwave', BURST: 'ggwave fast', DOUBLE: 'ggwave ×2', FOUR: 'ggwave ×4' };
  const metres = dm => dm ? (dm % 10 ? (dm / 10).toFixed(1) : String(dm / 10)) + ' m' : 'not set';
  const text = rows => ['distance  speed   sound   size  received  signal  useful B/s (including pauses)'].concat(rows.map(r =>
    metres(r.dm).padEnd(9) + ' ' + (SPEEDS[r.mode] || r.mode).padEnd(7) + ' ' + (r.band === 'AUD' ? 'audible' : r.band === 'GG' ? 'fixed ' : r.band === 'HIGH' ? 'quiet ' : 'strong') + '  ' + String(r.size).padStart(2) + ' B  ' +
    (r.got + '/' + r.sent).padEnd(7) + ' ' + String(Math.round(100 * r.got / Math.max(1, r.sent))).padStart(3) + '%  ' + (r.snr === null ? '-' : r.snr.toFixed(0) + ' dB') + (rate(r) ? '  ' + rate(r) + ' B/s' : '') + (r.combined ? ' · ' + r.combined + ' by combining' : '') + (r.bad ? '  (' + r.bad + ' heard but unreadable)' : ''))).join('\n');

  const API = { frame, parse, validUltrasound, Tracker, SPEEDS, metres, text, rate };
  root.RangeTest = API;
  if (typeof module !== 'undefined') module.exports = API;
  if (typeof document === 'undefined') return;

  // ---------------------------------------------------------------- the page
  const $ = id => document.getElementById(id), modem = new Modem(), KEY = 'rn.range';
  modem.rangeTest = true;
  let saved = []; try { saved = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) {}
  const tr = new Tracker(saved), ref = new Air(48000);
  let sending = false, run = 0, n = 0, seg = 0, part = '', period = 0, lastStart = 0, sentCount = 0, flash = 0, lock = null;
  const dev = (() => { let d = localStorage.getItem('rn.rangeDev'); if (!d) { d = Array.from(crypto.getRandomValues(new Uint8Array(4)), x => x.toString(16).padStart(2, '0')).join(''); localStorage.setItem('rn.rangeDev', d); } return d; })();
  const dmNow = () => { const v = parseFloat($('dist').value); return v > 0 ? Math.min(65535, Math.round(v * 10)) : 0; };
  const ringOnly = () => localStorage.getItem('rn.ringtone') === '1';
  const modeNow = () => ringOnly() ? 'RING' : $('speed').value;
  const burst = () => modeNow() === 'BURST';
  const copiesNow = () => modeNow() === 'FOUR' ? 4 : modeNow() === 'DOUBLE' ? 2 : 1;
  const ultrasound = () => burst() || copiesNow() > 1 || modeNow() === 'ULTRASOUND';
  const sizeNow = () => coherent(modeNow()) ? PACKED : +$('size').value + (ultrasound() ? 5 : 0);
  const airtime = () => modeNow() === 'RING' ? modem.airtime(PACKED, 'RING') :
    ultrasound() ? modem.airtime(sizeNow(), 'ULTRASOUND', burst(), copiesNow()) : ref.airtime(sizeNow(), modeNow());
  if (localStorage.getItem('rn.protocol') === 'ULTRASOUND') {
    const savedRange = localStorage.getItem('rn.reach');
    $('speed').value = savedRange === '4' ? 'FOUR' : savedRange === '2' ? 'DOUBLE' : 'ULTRASOUND';
    $('size').value = '50';
  }
  let lastBand = $('band').value, lastSize = $('size').value, limit = 0;
  const log = t => { const d = document.createElement('div'); d.textContent = new Date().toLocaleTimeString() + '  ' + t; $('log').prepend(d); while ($('log').children.length > 200) $('log').lastChild.remove(); };
  function save() {
    const v = tr.view(Date.now());
    const rows = v.done ? tr.rows.concat(v.live) : tr.rows;
    try { localStorage.setItem(KEY, JSON.stringify(rows.slice(-200))); } catch (e) {}
    if (v.done) tr.cur.saved = true;
  }

  function speedNote() {
    const packed = coherent(modeNow()), ring = modeNow() === 'RING';
    if (ringOnly()) $('speed').value = 'RING';
    $('ringnote').hidden = !ringOnly();
    $('keep').disabled = ring;
    if (!$('band').disabled && $('band').value !== 'GG') lastBand = $('band').value;
    if (!$('size').disabled && +$('size').value !== PACKED) lastSize = $('size').value;
    $('band').value = ring ? 'AUD' : packed ? 'LOW' : ultrasound() ? 'GG' : lastBand;
    $('band').disabled = ultrasound() || packed;
    $('size').value = packed ? String(PACKED) : lastSize;
    $('size').disabled = packed;
    $('batch').hidden = !packed;
    const t = airtime();
    const duration = Math.round(10 * t + 9 * GAP / 1000);
    $('speednote').textContent = packed ?
      (ring ? 'Everyone nearby can hear the ringtone. ' : '') + '100 useful bytes in ' + t.toFixed(2) + ' s of sound. Allow about ' + duration + ' s for 10 signals with pauses. Keep both devices still.' :
      'One signal takes ' + t.toFixed(1) + ' s, so 10 signals take about ' + duration + ' s. ' + (copiesNow() > 1 ? 'Stay still. Each set of ' + copiesNow() + ' copies counts once.' : 'Stay at each distance for at least 10 signals.');
  }
  async function wake() {
    try {
      if (!modem.started || !navigator.wakeLock || lock) return;
      const ctx = modem.ctx, next = await navigator.wakeLock.request('screen');
      if (!modem.started || ctx !== modem.ctx) return await next.release();
      lock = next;
      lock.onrelease = () => { if (lock === next) lock = null; };
    } catch (_) {}
  }

  let micIssue = '';
  modem.onError = err => {
    if (sending) stopSending();
    tr.pause(Date.now()); save();
    lock?.release().catch(() => {}); lock = null;
    document.body.classList.remove('on');
    $('on').disabled = false; $('on').textContent = 'Turn on';
    micIssue = Modem.micHelp(err);
    log(micIssue); render();
  };

  async function start() {
    if (modem.started) return true;
    micIssue = '';
    $('on').disabled = true; $('on').textContent = 'Starting…';
    render();
    try { await modem.start(); } catch (e) { modem.onError(e); return false; }
    tr.listening(Date.now()); wake();
    $('on').textContent = 'On'; document.body.classList.add('on');
    log('listening · ' + modem.ctx.sampleRate + ' Hz · decoder: ' + (modem.worker ? 'worker' : 'page thread'));
    render();
    return true;
  }

  // sender
  let generation = 0;
  async function loop(token) {
    while (sending && generation === token) {
      const key = [dmNow(), modeNow(), sizeNow(), $('band').value].join('|');
      if (key !== part) { part = key; seg = n; period = 0; }
      modem.band = modeNow() === 'RING' ? 'AUD' : ultrasound() ? 'LOW' : $('band').value;
      const size = sizeNow(), mode = modeNow(), air = airtime(), t0 = performance.now();
      if (lastStart && seg !== n) period = (t0 - lastStart) / 1000;
      lastStart = t0;
      const b = frame({ run, n, seg, dm: dmNow(), period: period || air + GAP / 1000, size, limit });
      // A distinct tag records the speed even when only the native decoder
      // found this frame. Include a checksum so wrong numbers cannot skew counts.
      if (ultrasound()) {
        b[1] = mode === 'FOUR' ? 0x3E : mode === 'DOUBLE' ? 0x3D : burst() ? 0x3C : 0x3B;
        const crc = Air.crc16(b.subarray(0, -2));
        b[size - 2] = crc >> 8; b[size - 1] = crc & 255;
      }
      $('txnow').textContent = 'Sending signal ' + (n + 1) + (limit ? ' of ' + limit : '') + ' · ' + SPEEDS[mode] + ' · ' + metres(dmNow());
      try { await modem.send(b, ultrasound() ? 'ULTRASOUND' : mode, modem.band, burst(), copiesNow()); } catch (e) { log('could not send: ' + (e && e.message || e)); sending = false; break; }
      if (token !== generation) return;
      n = (n + 1) & 0xffff; sentCount++;
      $('txnow').textContent = 'Sent ' + sentCount + (sentCount === 1 ? ' signal' : ' signals') + ' · ' + SPEEDS[mode] + ' · ' + metres(dmNow());
      if (limit && sentCount >= limit) {
        sending = false; tr.listening(Date.now());
        log('finished ' + sentCount + ' signals · ' + SPEEDS[mode]); break;
      }
      await new Promise(r => setTimeout(r, GAP));
    }
    render();
  }
  function stopSending() {
    sending = false; generation++; limit = 0;
    modem.cancelSend(); tr.listening(Date.now()); render();
  }
  $('send').onclick = async () => {
    if (sending) return stopSending();
    if (modem.txBusy || (!modem.started && $('on').disabled)) return;
    if (!await start() || sending) return;
    tr.pause(Date.now()); save();
    limit = coherent(modeNow()) && $('ten').checked ? 10 : 0;
    sending = true; run = crypto.getRandomValues(new Uint16Array(1))[0]; n = 0; seg = 0; part = ''; lastStart = 0; sentCount = 0;
    log('sending started'); render(); loop(++generation);
  };

  // listener
  let keepAt = 0, keepOff = !!document.documentElement?.hasAttribute?.('data-static');
  if (keepOff) $('keepField').hidden = true;
  async function keep(band, mode, why) {
    const ctx = modem.ctx;
    if (keepOff || !ctx || !band || band === 'AUD' || mode === 'RING' || modeNow() === 'RING' || !$('keep').checked || Date.now() - keepAt < 8000) return;
    const at = keepAt = Date.now();
    let snap;
    try { snap = await modem.snapshot(band, 20); } catch (_) { return; }
    if (!snap || snap.length < 6000 || at !== keepAt || keepOff || modem.ctx !== ctx ||
        !modem.started || modeNow() === 'RING' || !$('keep').checked) return;
    fetch('rec?dev=' + dev + '&band=' + band + '&mode=' + mode + '&why=range' + why + '&fs=' + ctx.sampleRate, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: snap.buffer })
      .then(r => { if (!r.ok) keepOff = true; }).catch(() => { keepOff = true; });
  }
  modem.validateUltrasound = validUltrasound;
  modem.validateCombined = modem.validateUltrasound;
  modem.onFrame = (bytes, mode, info) => {
    if (ringOnly() && mode !== 'RING') return;
    if (mode === 'ULTRASOUND') {
      if (!modem.validateUltrasound(bytes)) return;
      mode = ['ULTRASOUND', 'BURST', 'DOUBLE', 'FOUR'][bytes[1] - 0x3B];
      bytes = bytes.slice(); bytes[1] = M1;
      info = { ...info, band: 'GG' };
    }
    const p = parse(bytes); if (!p || coherent(mode) !== (p.size === PACKED)) return;
    tr.ping(p, mode, info && info.band || 'LOW', info, Date.now());
    flash = Date.now(); if (navigator.vibrate) navigator.vibrate(40);
    log('signal ' + (p.n + 1) + ' arrived · ' + (SPEEDS[mode] || mode) + (info?.combined ? ' · recovered by combining ' + info.used + ' copies' : '') + (info && info.snr !== undefined ? ' · ' + info.snr.toFixed(0) + ' dB · ' + info.fixed + ' of ' + info.cap + ' errors fixed' : ''));
    save(); render();
  };
  modem.onLost = (mode, len, band) => { if (sending || (ringOnly() && band !== 'AUD')) return; tr.lost(); log('heard a signal but could not read it (' + (SPEEDS[mode] || mode) + ')'); keep(band, mode, len ? 'data' : 'header'); render(); };

  $('dist').oninput = () => { tr.setOwn(dmNow(), Date.now()); save(); render(); };
  const step = d => { const v = Math.max(0, (parseFloat($('dist').value) || 0) + d); $('dist').value = v ? String(v) : ''; $('dist').oninput(); };
  $('minus').onclick = () => step(-1); $('plus').onclick = () => step(1);
  $('on').onclick = start;
  for (const id of ['speed', 'size', 'ten']) $(id).onchange = () => { speedNote(); render(); };
  $('copy').onclick = async () => { const t = 'Undertone range test, heard by this device\n' + text(tr.all(Date.now())); try { await navigator.clipboard.writeText(t); $('copy').textContent = 'Copied'; } catch (e) { $('out').value = t; $('out').hidden = false; $('out').select(); } setTimeout(() => { $('copy').textContent = 'Copy results'; }, 1500); };
  $('clear').onclick = () => { if (!tr.rows.length && !tr.cur) return; if (!confirm('Clear all results on this device?')) return; tr.clear(); tr.listening(Date.now()); save(); render(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (modem.started) log('page hidden: the browser may stop the microphone'); tr.pause(Date.now()); save(); } else { wake(); tr.listening(Date.now()); } render(); });

  const pct = r => Math.round(100 * r.got / Math.max(1, r.sent));
  const grade = p => p >= 90 ? 'ok' : p >= 50 ? 'mid' : 'bad';
  function render() {
    const now = Date.now(), v = tr.view(now);
    $('send').textContent = sending ? 'Stop sending' : coherent(modeNow()) && $('ten').checked ? 'Send 10 signals' : 'Start sending';
    $('send').classList.toggle('stop', sending);
    $('ten').disabled = sending;
    $('speed').disabled = ringOnly() || (sending && !!limit);
    for (const id of ['dist', 'minus', 'plus']) $(id).disabled = sending && !!limit;
    $('txnow').hidden = !sending && !(limit && limit === sentCount); $('rx').hidden = sending;
    document.body.classList.toggle('sending', sending);
    $('state').className = micIssue ? 'warn' : '';
    const status = micIssue || (!modem.started ? ($('on').disabled ? 'Allow microphone access when prompted.' : 'Off') :
      sending ? 'Sending. This device cannot listen while it sends.' : modem.repeat ? 'Receiving copy ' + (modem.repeat.index + 1) + ' of ' + modem.repeat.copies : modem.receiving ? 'A signal is arriving…' : 'Listening');
    if ($('state').textContent !== status) $('state').textContent = status;
    $('pulse').classList.toggle('hit', now - flash < 700);
    if (!sending) {
      $('rate').textContent = '';
      if (!v.live) { $('big').textContent = '–'; $('big').className = 'big'; $('sub').textContent = modem.started ? 'Waiting for the first signal from the other device.' : 'Turn on, then start sending on the other device.'; $('dots').innerHTML = ''; }
      else {
        const r = v.live, p = pct(r);
        $('big').textContent = p + '%'; $('big').className = 'big ' + grade(p);
        $('sub').textContent = r.got + ' of ' + r.sent + ' signals arrived' + (r.dm ? ' at ' + metres(r.dm) : '') + (tr.own ? '' : r.dm ? ' (distance set on the other device)' : '') + ' · ' + (SPEEDS[r.mode] || r.mode) +
          (r.combined ? ' · ' + r.combined + ' recovered by combining' : '') + (r.snr !== null ? ' · signal ' + r.snr.toFixed(0) + ' dB' : '') + (r.bad ? ' · ' + r.bad + ' heard but unreadable' : '') +
          (v.done ? ' · set complete' : v.quiet ? ' · nothing heard for 3 minutes: is the other device still sending?' : v.last > 20000 ? ' · last one ' + Math.round(v.last / 1000) + ' s ago' : '');
        if (rate(r)) $('rate').textContent = useful(r) * r.got + ' B delivered · ≈ ' + rate(r) + ' B/s including pauses';
        if (v.done && !tr.cur.saved) save();
        $('dots').innerHTML = v.dots.map(g => '<i class="' + (g ? 'g' : 'm') + '"></i>').join('');
      }
    }
    const rows = tr.all(now);
    $('rows').innerHTML = rows.length ? rows.map((r, i) => {
      const p = pct(r), live = v.live && !v.done && i === rows.length - 1;
      return '<tr' + (live ? ' class="live"' : '') + '><td>' + metres(r.dm) + '</td><td>' +
        (SPEEDS[r.mode] || 'Unknown') + (r.band === 'HIGH' ? ' · quiet' : '') + (r.size === PACKED ? ' · packed' : r.size > 20 ? ' · full' : '') +
        '</td><td>' + r.got + ' of ' + r.sent + (r.combined ? ' · ' + r.combined + ' combined' : '') +
        '</td><td class="' + grade(p) + '">' + p + '%</td><td>' + (rate(r) || '–') + '</td><td>' +
        (r.snr === null ? '–' : r.snr.toFixed(0) + ' dB') + '</td></tr>';
    }).join('') : '<tr><td colspan="6" class="dim">No results yet.</td></tr>';
  }
  // Nearby may change this preference in another tab or while this page is cached.
  function syncRingtone() {
    if (ringOnly() && sending && $('speed').value !== 'RING') stopSending();
    const protocol = ringOnly() ? 'RING' : 'AUTO';
    if (protocol !== modem.protocol) {
      modem.protocol = protocol;
      if (modem.started) modem._resetInput(true);
    }
    speedNote(); render();
  }
  window.addEventListener('storage', e => { if (e.key === 'rn.ringtone' || !e.key) syncRingtone(); });
  window.addEventListener('pageshow', syncRingtone);
  syncRingtone(); setInterval(render, 500);
  window.__range = { tr, modem, render };
})(typeof window !== 'undefined' ? window : globalThis);
