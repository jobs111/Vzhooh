// chirp.js — the sweep speeds of Undertone's sound link: CHIRP6, CHIRP7, CHIRP8 and CHIRP9.
//
// Every symbol is one sweep across the whole band (18.91–20.41 kHz, 1.5 kHz wide), from the bottom to the top. The
// data is where the sweep starts: it starts some way up and wraps round to the bottom when it reaches the top.
// Why it reaches further than one tone at a time:
//   - every symbol uses every frequency of the band, so a frequency that the room cancels at this spot only dents it;
//   - the receiver adds up the whole sweep, so it reads symbols that are weaker than the noise around them;
//   - each slower speed sweeps twice as long and collects twice the energy.
// Still one frequency at a time at full power, and the phase never jumps: no clicks, no hiss, nothing audible.
//
// Phones move. At 20 kHz a hand moving 20 cm/s shifts every frequency by 12 Hz, and in a sweep a frequency shift
// looks exactly like a different start. So:
//   - only every 4th start is used (2 bits fewer per symbol): a sweep that arrives shifted still lands nearest the
//     start it was sent with;
//   - the receiver follows the shift from symbol to symbol, and predicts where the next one will be;
//   - after every 8 data symbols comes one base sweep (start 0), which shows the shift with no guessing;
//   - nothing in the receiver depends on the phase of the sound or of its echoes, which a moving phone scrambles
//     within a fraction of a second. It works on the strength of the echoes only, which moves slowly.
// The long sweeps (CHIRP8, CHIRP9) still need phones that lie still: a shift that changes during one sweep smears it.
//
// Frame:    8 rising base sweeps: finding the frame and its timing
//           2 falling sweeps: where the frame proper starts, and the frequency shift (clock difference + movement)
//           1 base sweep, then the length in three symbols
//           Reed-Solomon codeword of [payload, CRC-16], Gray coded, a base sweep after every 8 symbols
// Receiver: everything happens at exactly 3000 samples per second (the device's baseband is resampled), so devices at
//   44.1 and 48 kHz agree. One correlation per symbol, by FFT, gives the strength of all possible starts at once.
//   A rising sweep that is shifted in frequency looks late; a falling one looks early. Comparing the two gives the
//   shift and the timing separately.
//   Rooms echo: a copy arriving 3 ms late looks like a different start. The opening sweeps show the echo pattern of
//   this room (how strong, how late); every symbol is compared with that whole pattern, so echoes add to the right
//   answer instead of pointing at a wrong one.
//   A frame that fails is kept for a while: if the same frame comes again and fails again, the two are added up and
//   decoded together, which often works when neither copy does alone.

class Chirp {
  static B = 1500;                 // sweep width, Hz
  static FS = 3000;                // rate of all chirp work (2·B)
  static PRE = 8;                  // rising base sweeps before every frame
  static STEP = 4;                 // only every 4th start carries data
  static PIL = 8;                  // a base sweep after every 8 data symbols
  static DOWN = -1;                // symbol marker: a falling sweep
  static FIRST = 0.2;              // the direct sound: the earliest arrival at least this strong against the loudest one
  static EARLY = 0.5;              // sound this strong (against the loudest arrival) where an earlier value would be: that value was sent
  static CONC = 0.33;              // a frame start: the 12 strongest lags hold at least this share of what stands above the noise
  static TRK = [0.8, 0.05, 0.9, 0.1, 3];   // following the shift: how much of each new measurement goes into position and speed (data symbol, base sweep), and how far to look
  static MAXLEN = 120;             // payload bytes per frame
  static GEARS = { CHIRP6: 6, CHIRP7: 7, CHIRP8: 8, CHIRP9: 9 };
  static T(sf) { return (1 << sf) / Chirp.B; }
  static gray(b) { return b ^ (b >> 1); }
  static ungray(g) { let b = g; for (let s = 1; s < 16; s <<= 1) b ^= b >> s; return b; }
  // the length in three symbols of M values each: any two lengths differ in at least two of them
  static hdr(len, M) { const r = len % M, q = Math.floor(len / M); return [(r + 5) % M, (q * 3 + 9) % M, (r + q * 7 + 2) % M]; }
  static crc16(bytes) { let c = 0xffff; for (const b of bytes) { c ^= b << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; }
  static nData(n, sf) { return Math.ceil(8 * n / (sf - 2)); }
  static nPilots(nd) { return Math.floor((nd - 1) / Chirp.PIL); }
  static symbols(sf, len, cw) {
    const bits = sf - 2, M = 1 << bits, S = Chirp.STEP, out = new Array(Chirp.PRE).fill(0);
    out.push(Chirp.DOWN, Chirp.DOWN, 0, ...Chirp.hdr(len, M).map(h => h * S));
    let acc = 0, nb = 0, nd = 0; const put = v => { if (nd && nd % Chirp.PIL === 0) out.push(0); out.push(Chirp.gray(v) * S); nd++; };
    for (const b of cw) { acc = (acc << 8) | b; nb += 8; while (nb >= bits) { nb -= bits; put((acc >> nb) & (M - 1)); } acc &= (1 << nb) - 1; }
    if (nb) put((acc << (bits - nb)) & (M - 1));
    return out;
  }
  static airtime(sf, len, nsym) { const nd = Chirp.nData(len + 2 + nsym, sf); return (Chirp.PRE + 6 + nd + Chirp.nPilots(nd)) * Chirp.T(sf) + 0.03; }

  // passband waveform at fs: sweeps around fc, faded in and out over 10 ms
  static encode(bytes, sf, fs, fc, volume, nsym) {
    const len = bytes.length; if (len < 1 || len > Chirp.MAXLEN) throw new Error('chirp frame must be 1..' + Chirp.MAXLEN + ' bytes');
    const crc = Chirp.crc16(bytes), msg = new Uint8Array(len + 2); msg.set(bytes); msg[len] = crc >> 8; msg[len + 1] = crc & 255;
    const cw = RS.encode(msg, nsym), sy = Chirp.symbols(sf, len, cw), N = 1 << sf, T = Chirp.T(sf), B = Chirp.B;
    const tail = 0.012, total = Math.ceil((sy.length * T + tail + 0.01) * fs), fade = Math.round(0.01 * fs), endAt = Math.round((sy.length * T + tail) * fs);
    const out = new Float32Array(total); let ph = 0;
    for (let i = 0; i < endAt; i++) {
      const u = (i + 0.5) / fs / T, k = Math.min(sy.length - 1, Math.floor(u)), x = u - k;     // mid-sample: no phase creeps in from one sweep to the next
      const f = sy[k] === Chirp.DOWN ? fc + B / 2 - B * x : fc - B / 2 + B * ((x + sy[k] / N) % 1);
      ph += 2 * Math.PI * f / fs; if (ph > 1e6) ph -= 2 * Math.PI * Math.floor(ph / (2 * Math.PI));
      const env = i < fade ? 0.5 - 0.5 * Math.cos(Math.PI * i / fade) : i > endAt - fade ? 0.5 - 0.5 * Math.cos(Math.PI * (endAt - i) / fade) : 1;
      out[i] = volume * env * Math.sin(ph);
    }
    return out;
  }
}

function chirpFft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = 2 * Math.PI / len * (inverse ? 1 : -1), wr = Math.cos(ang), wi = Math.sin(ang), h = len >> 1;
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
      for (let k = 0; k < h; k++) { const a = i + k, b = a + h, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

class ChirpRx {
  // fb: the rate of the baseband samples pushed in; nsymFor(len): check bytes for a payload of len bytes
  constructor(fb, nsymFor, fc) {
    this.nsymFor = nsymFor; this.fc = fc; this.ratio = fb / Chirp.FS; this.rs = Math.abs(this.ratio - 1) > 1e-6;
    if (this.rs) {     // windowed-sinc interpolator, 16 taps, 256 fractional positions
      this.inRe = new Float32Array(64); this.inIm = new Float32Array(64); this.inN = 0; this.m = 0; this.PH = 256;
      this.tab = new Float32Array(this.PH * 16);
      for (let p = 0; p < this.PH; p++) for (let t = 0; t < 16; t++) { const d = p / this.PH + 7 - t, w = 0.5 + 0.5 * Math.cos(Math.PI * d / 8.5); this.tab[p * 16 + t] = (Math.abs(d) < 1e-9 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d)) * w; }
    }
    this.R = 1 << 16; this.re = new Float32Array(this.R); this.im = new Float32Array(this.R); this.n = 0;   // ~22 s: the opening sweeps are read again once the frequency shift is known
    this.gs = Object.values(Chirp.GEARS).map(sf => this._gear(sf)); this.saved = [];
    this.onFrame = () => {}; this.onStart = () => {}; this.onLost = () => {}; this.other = () => false;
    this.stats = { detected: 0, headerBad: 0, failed: 0, ok: 0, combined: 0 };
  }
  get busy() { return this.gs.some(g => g.state !== 'idle'); }
  get reading() { return this.gs.some(g => g.state === 'run' && g.len); }     // a frame whose length is known is arriving
  // Our sweeps were heard in the last 1.5 s, read or not (a frame whose start was missed is still our sweeps).
  // Noise, a tone, speech or clicks never focus into one sharp peak when de-swept; a sweep of ours does.
  get sweeping() { return this.n - (this.sweepAt ?? -1e9) < 1.5 * Chirp.FS; }
  // the last `secs` seconds of the band as it arrived (3000 samples per second, real and imaginary part in turn)
  snapshot(secs = 20) { const n = Math.min(this.n, this.R - 1, Math.round(secs * Chirp.FS)), out = new Float32Array(2 * n); for (let i = 0; i < n; i++) { const q = (this.n - n + i) & (this.R - 1); out[2 * i] = this.re[q]; out[2 * i + 1] = this.im[q]; } return out; }
  _gear(sf) {
    const N = 1 << sf, L = 2 * N, ur = new Float64Array(L), ui = new Float64Array(L), dr = new Float64Array(L), di = new Float64Array(L);
    for (let i = 0; i < L; i++) { const ph = 2 * Math.PI * (i * i / (8 * N) - i / 4); ur[i] = dr[i] = Math.cos(ph); ui[i] = Math.sin(ph); di[i] = -ui[i]; }
    chirpFft(ur, ui); chirpFft(dr, di); for (let i = 0; i < L; i++) { ui[i] = -ui[i]; di[i] = -di[i]; }     // conj(FFT(rising sweep)), conj(FFT(falling sweep))
    // false-alarm thresholds for the sum of w noise-only windows: L·P(Gamma(w) > x) < 1e-6
    const thr = [0]; for (let w = 1; w <= 4; w++) { let x = 5; for (;; x += 0.25) { let s = 0, t = 1; for (let i = 0; i < w; i++) { s += t; t *= x / (i + 1); } if (L * Math.exp(-x) * s < 1e-6) break; } thr.push(x); }
    return { sf, N, L, M: N / Chirp.STEP, name: 'CHIRP' + sf, ur, ui, dr, di, thr, yr: new Float64Array(L), yi: new Float64Array(L), next: L, state: 'idle', hist: [], syms: [] };
  }
  push(re, im) {
    if (!this.rs) return this._put(re, im);
    const k = this.inN & 63; this.inRe[k] = re; this.inIm[k] = im; this.inN++;
    for (;;) {
      const p = this.m * this.ratio, j = Math.floor(p); if (j + 8 > this.inN - 1) break;
      const ph = Math.min(this.PH - 1, Math.round((p - j) * this.PH)), tb = ph * 16; let ar = 0, ai = 0;
      for (let t = 0; t < 16; t++) { if (j - 7 + t < 0) continue; const q = (j - 7 + t) & 63, w = this.tab[tb + t]; ar += this.inRe[q] * w; ai += this.inIm[q] * w; }
      this.m++; this._put(ar, ai);
    }
  }
  _put(re, im) {
    const i = this.n & (this.R - 1); this.re[i] = re; this.im[i] = im; this.n++;
    for (const g of this.gs) if (this.n >= g.next) this._window(g);
  }
  // spectrum of the window that ends at sample `end`, with a frequency offset df (Hz) taken out
  _spec(g, end, df) {
    const L = g.L, xr = new Float64Array(L), xi = new Float64Array(L), R = this.R; let q = (end - L) & (R - 1);
    if (df) { const w = -2 * Math.PI * df / Chirp.FS, cw = Math.cos(w), sw = Math.sin(w), ph = (w * (end - L)) % (2 * Math.PI); let c = Math.cos(ph), s = Math.sin(ph);
      for (let i = 0; i < L; i++) { const a = this.re[q], b = this.im[q]; xr[i] = a * c - b * s; xi[i] = a * s + b * c; const t = c * cw - s * sw; s = c * sw + s * cw; c = t; q = (q + 1) & (R - 1); } }
    else for (let i = 0; i < L; i++) { xr[i] = this.re[q]; xi[i] = this.im[q]; q = (q + 1) & (R - 1); }
    chirpFft(xr, xi); return { r: xr, i: xi };
  }
  // strength of a sweep (conj spectrum Tr, Ti) in a window (spectrum X) at every lag, in units of the noise level
  _pow(g, X, Tr, Ti) {
    const L = g.L, yr = g.yr, yi = g.yi;
    for (let m = 0; m < L; m++) { yr[m] = X.r[m] * Tr[m] - X.i[m] * Ti[m]; yi[m] = X.r[m] * Ti[m] + X.i[m] * Tr[m]; }
    chirpFft(yr, yi, true);
    const P = new Float32Array(L); for (let k = 0; k < L; k++) P[k] = yr[k] * yr[k] + yi[k] * yi[k];
    const nz = ChirpRx._noise(P); for (let k = 0; k < L; k++) P[k] /= nz;
    return P;
  }
  static _noise(P) { const s = Float32Array.from(P).sort(); return Math.max(1e-30, s[s.length >> 1] / Math.LN2); }
  static _peak(P) { let k = 0; for (let i = 1; i < P.length; i++) if (P[i] > P[k]) k = i; return k; }
  // where between the lags around k the peak really is (-0.5 … 0.5)
  static _frac(P, k) { const L = P.length, a = P[(k - 1 + L) % L], b = P[k], c = P[(k + 1) % L], d = a - 2 * b + c; return d < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / d)) : 0; }
  static _signed(k, L) { return k >= L / 2 ? k - L : k; }
  static _near(P, k) { const L = P.length; return Math.max(P[(k - 1 + L) & (L - 1)], P[k], P[(k + 1) & (L - 1)]); }
  // the echo pattern as a short list of [lag, weight]: the strongest arrivals, weights adding up to 1
  static _taps(pro) {
    const L = pro.length, s = Float32Array.from(pro).sort(), floor = 2 * s[L >> 1], top = s[L - 1] - floor; if (top <= 0) return [[ChirpRx._peak(pro), 1]];
    let t = []; for (let k = 0; k < L; k++) { const v = pro[k] - floor; if (v > 0.1 * top) t.push([k, v]); }
    t.sort((a, b) => b[1] - a[1]); t = t.slice(0, 16); const sum = t.reduce((a, x) => a + x[1], 0); return t.map(([k, v]) => [k, v / sum]);
  }
  // What to look for in every symbol, from the echo pattern of the base sweeps.
  //   first: the direct sound. Echoes arrive later, never earlier, and which arrival is the loudest changes from
  //          moment to moment (two loudspeakers, a desk, a hand), so the loudest is a poor landmark: the direct
  //          sound is the earliest arrival that is strong at all (a fifth of the loudest).
  //   rake:  every strong arrival from the direct sound to 21 ms after it, weights flattened (square roots): a
  //          symbol is judged by all of them together, whichever happens to be loud at that moment.
  // Both as [lag, weight], weights adding up to 1.
  static _pattern(pro) {
    const L = pro.length, s = Float32Array.from(pro).sort(), floor = 2 * s[L >> 1], pk = ChirpRx._peak(pro), top = pro[pk] - floor;
    if (top <= 0) return { at: pk, first: [[pk, 1]], rake: [[pk, 1]] };
    const at = k => pro[k & (L - 1)] - floor, norm = t => { const sum = t.reduce((a, x) => a + x[1], 0); return t.map(([k, v]) => [k, v / sum]); }; let f = pk;
    for (let d = 1; d <= Math.min(64, L / 4); d++) { const k = pk - d, v = at(k); if (v >= Chirp.FIRST * top && v >= at(k - 1) && v >= at(k + 1)) f = k & (L - 1); }
    const first = []; for (let d = -1; d <= 1; d++) { const v = at(f + d); if (v > 0.2 * at(f)) first.push([(f + d) & (L - 1), v]); }
    let rake = []; for (let d = -1; d <= Math.min(64, L / 4); d++) { const v = at(f + d); if (v >= Chirp.FIRST * top) rake.push([(f + d) & (L - 1), Math.sqrt(v)]); }
    rake.sort((a, b) => b[1] - a[1]); rake = rake.slice(0, 12); if (!rake.length) rake = [[f, 1]];
    return { at: f, first: norm(first), rake: norm(rake) };
  }
  // A window that holds one rising base sweep: into the echo pattern. The pattern is kept where the newest sweep
  // has it (a moving phone shifts it from sweep to sweep); `o` is how far it moved since the sweep before.
  _addPro(g, P, end) {
    const L = g.L; let o = 0;
    if (g.pro) { const taps = ChirpRx._taps(g.pro); let best = -1;
      for (let d = -4; d <= 4; d++) { let c = 0; for (const [k, w] of taps) c += w * P[(k + d) & (L - 1)]; if (c > best) { best = c; o = d; } }
      const np = new Float32Array(L); for (let k = 0; k < L; k++) np[k] = 0.7 * g.pro[(k - o) & (L - 1)] + P[k]; g.pro = np; }
    else g.pro = Float32Array.from(P);
    g.base.push({ end, o });
  }
  // strength of the echo pattern in P, moved by s lags
  static _at(P, taps, s) { const L = P.length; let c = 0; for (const [k, w] of taps) c += w * P[(k + s) & (L - 1)]; return c; }
  _window(g) {
    const end = g.next, L = g.L, T = Chirp.T(g.sf);
    g.next += L;
    if (g.state === 'idle') {
      if (this.deaf) { g.hist = []; return; }     // the sound is in the other band (modem.js): what leaks through is not ours
      const P = this._pow(g, this._spec(g, end, 0), g.ur, g.ui);
      { let mx = 0; for (let k = 0; k < L; k++) if (P[k] > mx) mx = P[k]; if (mx > 40) this.sweepAt = this.n; }
      g.hist.push({ P, end }); if (g.hist.length > 4) g.hist.shift();
      const W = g.hist.length, S = new Float32Array(L); for (const h of g.hist) for (let k = 0; k < L; k++) S[k] += h.P[k];
      const kp = ChirpRx._peak(S);
      // base sweeps repeat: at least two windows must show the sweep at the same place (data symbols do not repeat)
      if (S[kp] < g.thr[W] || ChirpRx._near(P, kp) < 3 || g.hist.filter(h => ChirpRx._near(h.P, kp) >= 3).length < 2) return;
      // a sweep of this speed arrives at a few lags (the direct sound and its echoes); a sweep of another speed, or
      // of the other band, smears over hundreds. The 12 strongest lags must hold a third of what stands above the noise.
      { const ex = Float32Array.from(S, v => Math.max(0, v - 2 * W)).sort(); let all = 0, top = 0; for (let k = 0; k < L; k++) { all += ex[k]; if (k >= L - 12) top += ex[k]; } if (top < Chirp.CONC * all) return; }
      // the base sweeps repeat every L samples, so the peak says where one starts: there, every symbol starts
      const r = Math.round(kp + ChirpRx._frac(S, kp));
      g.df = 0; g.shift = 0; g.pro = null; g.base = []; g.dn = []; g.nw = 0;
      // The windows so far that carried base sweeps, moved to start where a sweep starts. The sweeps repeat, so a
      // window can be turned round: what falls off one end is what the next sweep begins with. The last window, moved,
      // is the first one read from now on (unless no move is needed).
      // Only windows whose predecessor carried sweeps too: the first one may have started before the frame did.
      let prevSig = false;
      for (const h of g.hist.slice(0, r ? -1 : undefined)) { const sig = ChirpRx._near(h.P, kp) >= 3;
        if (sig && prevSig) { const A = new Float32Array(L); for (let k = 0; k < L; k++) A[k] = h.P[(k + r) & (L - 1)]; this._addPro(g, A, h.end + r); }
        prevSig = sig; }
      g.state = 'sync'; g.syms = []; g.hist = []; g.next = r ? end + r : end + L; this.stats.detected++;
      this.onStart(g.name);
      return;
    }
    if (g.state === 'sync') {
      const X = this._spec(g, end, 0), Pu = this._pow(g, X, g.ur, g.ui), Pd = this._pow(g, X, g.dr, g.di), ku = ChirpRx._peak(Pu), kd = ChirpRx._peak(Pd);
      g.nw++;
      if (Pd[kd] <= Pu[ku]) { if (Pu[ku] >= 6) this._addPro(g, Pu, end); g.dn = []; }     // still a rising base sweep
      else {
        g.dn.push({ P: Pd, end }); if (g.dn.length > 2) g.dn.shift();
        if (g.dn.length === 2) {
          const S2 = new Float32Array(L); for (let k = 0; k < L; k++) S2[k] = g.dn[0].P[k] + g.dn[1].P[k];
          const k2 = ChirpRx._peak(S2);
          if (S2[k2] >= 18 && ChirpRx._near(g.dn[0].P, k2) >= 3 && ChirpRx._near(g.dn[1].P, k2) >= 3) {
            if (g.base.length < 2) { this.stats.ghost = (this.stats.ghost || 0) + 1; this._idle(g); return; }
            // how fast the pattern was moving over the last base sweeps (lags per symbol)
            let rs = 0, rn = 0; for (let i = Math.max(1, g.base.length - 4); i < g.base.length; i++) if (g.base[i].end - g.base[i - 1].end === L) { rs += g.base[i].o; rn++; }
            const rate = rn ? rs / rn : 0, gap = ((g.dn[0].end + g.dn[1].end) / 2 - g.base[g.base.length - 1].end) / L;
            // Two falling sweeps. A frequency shift moves the echo pattern of rising sweeps one way and that of falling
            // sweeps the other way; a timing error moves both the same way. Compare whole patterns (all echoes), not
            // single peaks: in a room the strongest echo of one can be a different echo from the strongest of the other.
            const clean = A => { const m = ChirpRx._noise(A) * Math.LN2; return A.map(v => Math.max(0, v - 2 * m)); }, U = clean(g.pro), Dn = clean(S2);
            const Mx = Math.min(L / 4, Math.ceil(4 * T * 90) + 8), xc = new Float32Array(2 * Mx + 1);     // up to ±90 Hz: a brisk walk
            for (let d = -Mx; d <= Mx; d++) { let c = 0; for (let k = 0; k < L; k++) if (U[k]) c += U[k] * Dn[(k + d + L) & (L - 1)]; xc[d + Mx] = c; }
            let dm = 0; for (let d = 1; d < xc.length; d++) if (xc[d] > xc[dm]) dm = d;
            const sep = dm - Mx + (dm > 0 && dm < 2 * Mx ? ChirpRx._frac(xc, dm) : 0) - rate * gap, pk = ChirpRx._pattern(g.pro).at, lu = ChirpRx._signed(pk, L) + rate * gap;
            g.df = sep * Chirp.B / (2 * T * Chirp.FS); g.shift = Math.round(lu + g.df * T * Chirp.FS / Chirp.B);
            if (this.debug) this.debug({ gear: g.name, lu, sep, df: g.df, shift: g.shift, rate, bases: g.base.length });
            // the echo pattern again, from the last base sweeps, with the shift taken out and the timing set
            const ends = g.base.slice(-4).map(b => b.end + g.shift); g.pro = null; g.base = [];
            for (const e of ends) if (e <= this.n && this.n - e < this.R - 2 * L) this._addPro(g, this._pow(g, this._spec(g, e, g.df), g.ur, g.ui), e);
            if (!g.pro) { this.stats.headerBad++; this._idle(g); this._lostHeader(g); return; }
            g.pat = ChirpRx._pattern(g.pro); g.next += g.shift;
            // u: where the pattern is now, against where the last base sweep had it; rate: how fast it moves
            g.rate = rate; g.u = rate * ((g.next - g.base[g.base.length - 1].end) / L - 1); g.state = 'run'; g.i = 0; g.hs = []; g.syms = []; g.len = 0;
            return;
          }
        }
      }
      if (g.nw > Chirp.PRE + 3) { this.stats.ghost = (this.stats.ghost || 0) + 1; this._idle(g); }     // no falling sweeps ever came: not a frame (a sweep of another speed, an echo), nothing to report
      return;
    }
    // run: one base sweep, three header symbols, then data with a base sweep after every 8
    const P = this._pow(g, this._spec(g, end, g.df), g.ur, g.ui), taps = g.pat.rake, t1 = g.pat.first, j = g.i - 4, pilot = g.i === 0 || (j >= 0 && j % (Chirp.PIL + 1) === Chirp.PIL);
    g.i++; g.u += g.rate;
    const ou = Math.round(g.u), follow = (pos, a, b) => { const err = pos - g.u; g.u += a * err; g.rate = Math.max(-4, Math.min(4, g.rate + b * err)); };
    const fine = (s, o) => { const a = ChirpRx._at(P, taps, s + o - 1), b = ChirpRx._at(P, taps, s + o), c = ChirpRx._at(P, taps, s + o + 1), d = a - 2 * b + c; return o + (d < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / d)) : 0); };
    if (pilot) {     // a base sweep: where it is shows the shift with no guessing, and how it looks is the echo pattern as it is now
      let bo = 0, bv = -1, no = 0, nv = -1; for (let o = ou - 12; o <= ou + 12; o++) { const v = ChirpRx._at(P, taps, o); if (v > bv) { bv = v; bo = o; } if (Math.abs(o - ou) <= 3 && v > nv) { nv = v; no = o; } }
      if (nv >= 0.7 * bv) { bv = nv; bo = no; }      // a pattern with several arrivals fits loosely in several places: stay unless another place is clearly better
      if (bv >= 6) { follow(fine(0, bo), Chirp.TRK[2], Chirp.TRK[3]);
        const r = Math.round(g.u), np = new Float32Array(L); for (let k = 0; k < L; k++) np[k] = 0.6 * g.pro[k] + P[(k + r) & (L - 1)]; g.pro = np; g.pat = ChirpRx._pattern(np); }
      if (this.debugSym) this.debugSym(g, -1, bv, g.u, g.rate);
    } else {
      const M = g.M, E = new Float32Array(M), F = new Float32Array(M), off = new Int8Array(M), offF = new Int8Array(M), S2 = 2 * Chirp.STEP, W = Chirp.TRK[4];
      for (let m = 0; m < M; m++) { let bv = -1, bo = 0, fv = -1, fo = 0; for (let o = ou - W; o <= ou + W; o++) { const v = ChirpRx._at(P, taps, o - S2 * m), f = ChirpRx._at(P, t1, o - S2 * m); if (v > bv) { bv = v; bo = o; } if (f > fv) { fv = f; fo = o; } } E[m] = bv; off[m] = bo; F[m] = fv; offF[m] = fo; }
      const srt = Float32Array.from(E).sort(), noise = Math.max(1e-30, srt[M >> 1]); let b = 0, fmax = 0; for (let m = 1; m < M; m++) if (E[m] > E[b]) b = m; for (let m = 0; m < M; m++) if (F[m] > fmax) fmax = F[m];
      // An echo arrives later, and later looks like a lower value. Strong sound where a higher value (up to 6 steps,
      // 16 ms) would have its direct sound cannot be an echo of the value chosen: that higher value is the symbol,
      // and the chosen one was its echo, one the pattern did not know yet. Only between phones that are still: when
      // one moves, every echo is shifted by a different amount and wanders by more than a step, direct sound or not.
      if (Math.abs(g.df) < 3 && Math.abs(g.rate) < 0.4) { const fs = Float32Array.from(F).sort(), thr = Math.max(6 * fs[M >> 1], Chirp.EARLY * fmax), top = E[b]; let pick = b; for (let d = 1; d <= Math.min(6, M / 4); d++) { const m = (b + d) % M; if (F[m] >= thr) pick = m; }
        if (pick !== b) { for (let d = 1; d <= Math.min(6, M / 4); d++) E[(pick - d + M) % M] *= 0.25; E[pick] = top; off[pick] = offF[pick]; b = pick; } }
      if (E[b] >= 8 && E[b] >= 3 * noise) follow(fine(-S2 * b, off[b]), Chirp.TRK[0], Chirp.TRK[1]);
      const sym = { E, noise, off };
      if (this.debugSym) this.debugSym(g, b, E[b] / noise, g.u, g.rate);
      if (j < 0) {
        g.hs.push(sym);
        if (g.hs.length === 3) {
          let best = 0, bs = -Infinity, ss = -Infinity;
          for (let len = 1; len <= Chirp.MAXLEN; len++) { const h = Chirp.hdr(len, M); let sc = 0; for (let i = 0; i < 3; i++) sc += g.hs[i].E[h[i]] / g.hs[i].noise;
            if (sc > bs) { ss = bs; bs = sc; best = len; } else if (sc > ss) ss = sc; }
          if (this.debugHdr) this.debugHdr(g, best, bs, ss);
          if (bs < 9 || bs < ss + 2.5) { this.stats.headerBad++; this._idle(g); this._lostHeader(g); return; }
          g.len = best; g.need = Chirp.nData(best + 2 + this.nsymFor(best), g.sf);
        }
      } else g.syms.push(sym);
    }
    // keep the windows on the symbols: the pattern has moved a whole sample
    const k = Math.round(g.u); if (k) { g.next += k; g.u -= k; }
    if (!g.len || g.syms.length < g.need) return;
    const len = g.len, name = g.name, M = g.M, En = g.syms.map(x => { const e = new Float32Array(M); for (let v = 0; v < M; v++) e[v] = x.E[v] / x.noise; return e; });
    const df = g.df; this._idle(g);
    let got = this._decode(g.sf, len, En), combined = false;
    if (!got) {
      const now = this.n / Chirp.FS; this.saved = this.saved.filter(x => now - x.at < 180);
      for (const x of this.saved) if (x.sf === g.sf && x.len === len) { const sum = En.map((e, i) => e.map((v, j) => v + x.En[i][j])); got = this._decode(g.sf, len, sum); if (got) { combined = true; this.saved.splice(this.saved.indexOf(x), 1); break; } }
      if (!got) { this.saved.push({ sf: g.sf, len, En, at: now }); if (this.saved.length > 4) this.saved.shift(); }
    }
    this.lastEnd = this.n;
    if (got) { this.lastOk = this.n; this.stats.ok++; if (combined) this.stats.combined++; got.info.combined = combined; got.info.clockHz = df; this.onFrame(got.bytes, name, got.info); }
    else { this.stats.failed++; this.onLost(name, len); }
  }
  _idle(g) { g.state = 'idle'; g.hist = []; g.syms = []; g.hs = []; g.pro = null; g.pat = null; g.base = []; g.dn = []; g.len = 0; }
  // a frame start that came to nothing; not worth reporting if another speed is busy with the same sound (a sweep of
  // one speed can look like the start of another's: the one that really is its frame reports), or a frame just ended
  _lostHeader(g) { if (this.gs.some(x => x !== g && x.state !== 'idle') || this.other() || this.n - Math.max(this.lastOk || -1e9, this.lastEnd || -1e9) < 2 * Chirp.FS) return; this.onLost(g.name, 0); }
  // En: per data symbol, the strength of every value over the noise
  _decode(sf, len, En) {
    const bits = sf - 2, M = 1 << bits, nsym = this.nsymFor(len), n = len + 2 + nsym, cw = new Uint8Array(n), cf = new Float32Array(n).fill(Infinity);
    let acc = 0, nb = 0, o = 0, snr = 0;
    for (let j = 0; j < En.length; j++) {
      const e = En[j]; let b = 0; for (let v = 1; v < M; v++) if (e[v] > e[b]) b = v;
      let c = -1; for (let v = 0; v < M; v++) if (v !== b && (c < 0 || e[v] > e[c])) c = v;
      const conf = e[b] - e[c], val = Chirp.ungray(b); snr += Math.max(0, e[b] - 1);
      const first = (j * bits) >> 3, last = Math.min(n - 1, ((j + 1) * bits - 1) >> 3);
      for (let y = first; y <= last; y++) if (conf < cf[y]) cf[y] = conf;
      acc = (acc << bits) | val; nb += bits;
      while (nb >= 8 && o < n) { nb -= 8; cw[o++] = (acc >> nb) & 255; }
      acc &= (1 << nb) - 1;
    }
    const order = [...cf.keys()].sort((x, y) => cf[x] - cf[y]);
    for (const e of [0, nsym >> 2, nsym >> 1, (3 * nsym) >> 2, nsym - 2, nsym]) {
      const msg = RS.decode(cw, nsym, order.slice(0, e)); if (!msg) continue;
      const body = msg.subarray(0, len); if (Chirp.crc16(body) !== ((msg[len] << 8) | msg[len + 1])) continue;
      const again = RS.encode(msg.subarray(0, len + 2), nsym); let fixed = 0; for (let i = 0; i < n; i++) if (again[i] !== cw[i]) fixed++;
      return { bytes: Uint8Array.from(body), info: { snr: 10 * Math.log10(snr / En.length + 1e-9), fixed, cap: nsym } };
    }
    return null;
  }
}
if (typeof module !== 'undefined') module.exports = { Chirp, ChirpRx };
