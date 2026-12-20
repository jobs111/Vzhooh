// jam.js — is a band being jammed, and which band to send in. No audio API, no DOM (modem.js feeds it).
//
// Every band has its own receiver (air.js), which keeps `pw`: the power in that band right now. Once a second this
// takes the 70th percentile of it (a short click does not count; a jammer pulsing on and off half the time does) and
// asks three questions:
//   1. Is the band far louder than it usually is here?  20 times (13 dB) above its quiet level of the last minutes.
//   2. Is the band a large share of everything the microphone hears?  Over 30 %. In an ordinary room almost all sound
//      is below 8 kHz; even plain microphone hiss puts only about 6 % into one of these 1.5 kHz bands.
//   3. Is it simply loud?  As loud as a steady tone at -54 dB of full scale (-44 dB for the audible band, where people
//      talk). A quiet room is 30 dB or more below that above 17 kHz.
// 2 and 3 catch a jammer that was already running when the app started, before there is a quiet level to compare with.
// A second in which a frame of ours is being read, or our sweeps are heard at all (a frame whose start was missed is
// loud and unreadable, and is still not jamming), does not count either way. Sweeps that are never read count so for
// at most 15 s running: no frame is that long, so a jammer that imitates our sweeps is still caught.
// Nothing counts as jamming below -61 dB of full scale (a faint whine from a charger or a screen in a silent room).
// Nor does one in which the neighbouring band (Strong and Quiet are 300 Hz apart) is more than 10 dB louder: that is
// the neighbour's jammer leaking across, which raises this band's noise but leaves its frames readable.
// The band is jammed once 7 of the last 10 seconds were like that, and clear again at 2 of 10.
//
// Which band to send in: the receiving phone knows best (the jammer is near it), so every request carries the band it
// wants (mac.js, core.js); a phone sends in that band. With no request heard, a phone picks for itself: the first
// band in Strong, Quiet, Audible order that is not jammed here (Audible only if allowed), else the least loud one.
class JamWatch {
  constructor(abs = 1e-6) { this.abs = abs; this.run = 0; this.win = []; this.tot = 0; this.t = 0; this.read = false; this.hist = []; this.marks = []; this.jammed = false; this.db = 0; this.share = 0; this.level = -120; this.since = 0; }
  // pw: band power now · tot: microphone power (mean square) of this block · reading: a frame of ours is arriving.
  // Returns true when a second is complete; then call settle().
  // sweep: our sweeps are heard, read or not.
  push(pw, tot, reading, dt, sweep = false) {
    this.win.push(pw); this.tot += tot; this.read = this.read || reading; this.sw = this.sw || sweep; this.t += dt;
    if (this.t < 1) return false;
    const s = this.win.slice().sort((a, b) => a - b), med = s[Math.floor(s.length * 0.7)], tm = this.tot / this.win.length;
    this.sec = { med, tm, reading: this.read, sweep: this.sw }; this.win = []; this.tot = 0; this.t = 0; this.read = false; this.sw = false;
    this.level = 10 * Math.log10(Math.max(med, 1e-14));
    return true;
  }
  // nbLevel: the neighbouring band's level for the same second (dB), or null. Returns true if jammed/clear changed.
  settle(nbLevel = null, now = Date.now()) {
    const { med, tm, sweep } = this.sec; this.run = sweep && !this.sec.reading ? this.run + 1 : 0;
    const reading = this.sec.reading || (sweep && this.run <= 15);
    this.share = tm > 1e-10 ? Math.min(1, 2 * med / tm) : 0;     // a tone of amplitude a: band power a²/4, mean square a²/2
    const base = this.base(), floor = this.abs / 5, loud = base > 0 && med > 20 * base && med > floor, big = (this.share > 0.3 && med > floor) || med > this.abs;
    this.db = base > 0 ? Math.max(0, 10 * Math.log10(med / base)) : 0;
    if (reading) return false;
    const leak = nbLevel !== null && nbLevel - this.level > 10;
    if (leak && (loud || big)) return false;
    const bad = loud || big;
    this.marks.push(bad ? 1 : 0); if (this.marks.length > 10) this.marks.shift();
    if (!bad) { this.hist.push(med); if (this.hist.length > 300) this.hist.shift(); }       // the quiet level never learns from a jammed second
    const n = this.marks.reduce((a, b) => a + b, 0), was = this.jammed;
    if (!this.jammed && n >= 7) { this.jammed = true; this.since = now; }
    else if (this.jammed && n <= 2) this.jammed = false;
    return this.jammed !== was;
  }
  // the band's quiet level here: the 20th percentile of the last five minutes of clear seconds
  base() { if (this.hist.length < 8) return 0; const s = this.hist.slice().sort((a, b) => a - b); return s[Math.floor(s.length * 0.2)]; }
  get state() { return this.jammed ? 'jammed' : this.db > 8 || this.share > 0.15 ? 'noisy' : 'clear'; }
}

const Bands = {
  ORDER: ['LOW', 'HIGH', 'AUD'],
  CODE: { LOW: 1, HIGH: 2, AUD: 3 },          // as carried in requests; 0 = no wish
  NAME: { LOW: 'Strong', HIGH: 'Quiet', AUD: 'Audible' },
  of: code => Bands.ORDER[code - 1] || null,
  // the band this phone would like to be sent to in, from what it hears
  pick(jam, allowAud) {
    const order = Bands.ORDER.filter(b => jam[b] && (b !== 'AUD' || allowAud));
    const clear = order.find(b => !jam[b].jammed); if (clear) return clear;
    return order.reduce((a, b) => (jam[b].db - (b === 'LOW' ? 3 : 0) < jam[a].db - (a === 'LOW' ? 3 : 0) ? b : a), order[0]);
  },
};
if (typeof module !== 'undefined') module.exports = { JamWatch, Bands };
