// air.js — Undertone's own acoustic link. Replaces the first silent modem (kept in tests/old-quiet.js for comparison).
//
// Band: 32 tones, 46.875 Hz apart, 18.94–20.39 kHz. Everything is defined in Hz and seconds, never in samples,
// so devices running at 44.1 and 48 kHz agree.
//
// Frame:   up-chirp + down-chirp (64 ms each)  → exact timing, and the strength of every tone in this room
//          header: length byte + check byte, sent twice
//          Reed-Solomon codeword of [payload, CRC-16] or interleaved convolutional code with CRC-32 for C32/C64/C96
// The order of the two chirps gives the mode family. The header identifies the exact WAVE mode.
//
// Symbol:  a guard (the echo of the previous symbol dies away, nothing is measured) + the measured part.
//   SILENT  one tone at a time out of the 16 lowest (18.94–19.64 kHz, where small speakers are still strong),
//           8 ms guard + 42.7 ms measured, 4 bits per symbol. One tone at a time = full power on that tone and
//           no audible mixing products in the speaker.
//   FAST    the same, with symbols half as long (6 ms + 21.3 ms). Still one tone, still silent; 3 dB less
//           energy per symbol and less tolerance for echo.
//   TURBO   FAST with a second tone from the upper 16 at the same time: 8 bits per symbol, each tone at half
//           amplitude. Needs a speaker that still works above 19.7 kHz, and may be faintly audible.
//   W16, W32, W64 ("wave", three gears)   many tones at once, each carrying 2 bits in how its phase moves from
//           one symbol to the next. 16 tones in the low half of the band, 32 filling the low half, or 64 filling
//           the whole band (23.4 Hz apart). Symbols are long (42.7 ms measured after a 14 ms guard) so that room
//           echoes fall into the guard. Header as in FAST, then four known symbols, then data. The known symbols
//           tell the receiver, for every tone, how it arrives and how much of the previous symbol still rings.
//           W64 carries about 12 times what FAST does, but every tone gets only a small share of the speaker's
//           power, so the gears need a strong, clean signal: close range. Many tones at once can also produce a
//           faint hiss in small speakers at high volume.
//   C32, C64, C96   full-band coherent QPSK or 8-PSK. Every eighth tone is a phase reference. A rate-1/2 convolutional
//           code spreads bits over time and frequency. Each packet carries its own CRC-32.
//   S96     short 8-PSK frames for very clean links. Two upper-bin header tones select a fixed length,
//           followed by two references and seven or eight data symbols. Puncturing trades parity for time.
//
// Receiver: the microphone signal is shifted down to 0 Hz and reduced to ~3000 complex samples per second;
//   all work happens there (about a fiftieth of the arithmetic of the first modem).
//   Each tone decision is weighted by how strong that tone was in the chirps. Decisions with a small margin
//   are handed to the decoder as "unsure" (erasures), which costs half as much parity as an unknown error.
//   The checksum inside the codeword is checked before delivery.

const ChirpLib = typeof Chirp !== 'undefined' ? { Chirp, ChirpRx } : require('./chirp.js');   // the chirp gears (chirp.js)

class Air {
  static LOW = [...Array(16).keys()];
  static HIGH = Air.LOW.map(v => v + 16);
  static MODES = [
    { name: 'SILENT', pre: 'UD', ta: 2048 / 48000, tg: 0.008, amp: 1, slots: [Air.LOW] },
    { name: 'FAST', pre: 'DU', ta: 1024 / 48000, tg: 0.006, amp: 1, slots: [Air.LOW] },
    { name: 'TURBO', pre: 'UU', ta: 1024 / 48000, tg: 0.006, amp: 0.5, slots: [Air.LOW, Air.HIGH] },
    // wave gears: the fields below describe the header, which is sent like FAST. wave = number of tones, code = the gear's mark in the header
    { name: 'W16', pre: 'DD', ta: 1024 / 48000, tg: 0.006, amp: 1, slots: [Air.LOW], wave: 16, code: 0x35 },
    { name: 'W32', pre: 'DD', ta: 1024 / 48000, tg: 0.006, amp: 1, slots: [Air.LOW], wave: 32, code: 0x6A },
    { name: 'W64', pre: 'DD', ta: 1024 / 48000, tg: 0.006, amp: 1, slots: [Air.LOW], wave: 64, code: 0xC7 },
    // Coherent gives the bit width per data tone. The marks differ in both nibbles and at least three bits.
    { name: 'C32', pre: 'DD', ta: 1024 / 48000, tg: 0.006, amp: 1, slots: [Air.LOW], wave: 32, code: 0xBE, coherent: 2 },
    { name: 'C64', pre: 'DD', ta: 1024 / 48000, tg: 0.006, amp: 1, slots: [Air.LOW], wave: 64, code: 0xD9, coherent: 2 },
    { name: 'C96', pre: 'DD', ta: 1024 / 48000, tg: 0.006, amp: 1, slots: [Air.LOW], wave: 64, code: 0xF3, coherent: 3 },
  ];
  static WAVE = { ta: 2048 / 48000, tg: 0.014, tw: 0.003, refs: 4 };   // measured part, guard (its first tw seconds are the fade between symbols)
  // S96 shares the DD synchronizer. It has its own two-tone header,
  // separate from the ordinary eight-symbol mode and length detector.
  static SPRINT = {
    name:'S96', pre:'DD', ta:1024/48000, tg:0.006, amp:1, slots:[Air.HIGH],
    wave:64, code:0x80, coherent:3, sprint:true, header:2,
    // One symbol lasts exactly 2352 samples at 44.1 kHz and 2560 at 48 kHz.
    // This avoids a phase jump from rounding every symbol start.
    format:{...Air.WAVE, refs:2, tg:512/48000}
  };
  // The header bins are distinct across all frame types. An extra
  // byte in a grouped packet takes a little more of the parity budget.
  static sprint = [
    {len:84, mark:0x39, symbols:7}, {len:85, mark:0x5b, symbols:7},
    {len:108, mark:0xa4, symbols:8}, {len:109, mark:0xc7, symbols:8}
  ];
  static sprintFrame(len) {
    const f = Air.sprint.find(x => x.len === len);
    if (!f) throw new Error('S96 needs 84, 85, 108 or 109 bytes');
    return f;
  }
  static mode(name) { return name === 'S96' ? Air.SPRINT : Air.MODES.find(m => m.name === name) || Air.MODES[0]; }
  static chirp(name) { return ChirpLib.Chirp.GEARS[name] || 0; }       // spreading of a chirp gear, 0 for the others

  // f0: the bottom of the 1.5 kHz band. 18937.5 Hz is the quiet band (18.9–20.4 kHz), 17062.5 Hz the strong one (see modem.js)
  constructor(sampleRate, f0 = 18937.5) {
    const fs = this.fs = sampleRate;
    this.DF = 46.875; this.F0 = f0; this.NT = 32; this.FC = this.F0 + (this.NT - 1) / 2 * this.DF;
    this.TC = 0.064; this.BW = 1700;                                         // chirp length (s) and sweep width (Hz)
    this.onFrame = () => {}; this.onStart = () => {}; this.onLost = () => {};   // onFrame(bytes, mode) · onStart(mode) · onLost(mode, length or 0)
    // down-conversion: mix with FC, low-pass, keep every D-th sample. The low-pass passes ±800 Hz (the band is
    // ±750) and is 50 dB down from ±1200 Hz: the other band, 1.9 kHz away, must not come through. A strong signal
    // there would otherwise fold into this band and look like faint frames of our own.
    this.D = Math.round(fs / 3000); this.fb = fs / this.D;
    const L = this.firLen = 24 * this.D + 1, fc = 1000 / fs; this.fir = new Float32Array(L);
    let sum = 0; for (let i = 0; i < L; i++) { const x = i - (L - 1) / 2, sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x); this.fir[i] = sinc * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (L - 1))); sum += this.fir[i]; }
    for (let i = 0; i < L; i++) this.fir[i] /= sum;
    this.mixN = 1; while (this.mixN < L) this.mixN <<= 1;
    this.mixRe = new Float32Array(this.mixN); this.mixIm = new Float32Array(this.mixN); this.mixPos = 0; this.decim = 0;
    this.oscC = 1; this.oscS = 0; this.rotC = Math.cos(2 * Math.PI * this.FC / fs); this.rotS = Math.sin(2 * Math.PI * this.FC / fs); this.inCount = 0;
    // baseband ring
    this.R = 8192; this.bRe = new Float32Array(this.R); this.bIm = new Float32Array(this.R); this.n = 0;
    // chirp templates at the baseband rate
    this.LC = Math.round(this.TC * this.fb);
    // Subtract the exact power added one chirp ago. Rounding it to Float32 here accumulates
    // enough error after a loud transmission to make quiet background noise look like frames.
    this.bPw = new Float64Array(this.LC);
    this.upRe = new Float32Array(this.LC); this.upIm = new Float32Array(this.LC);
    for (let i = 0; i < this.LC; i++) { const t = i / this.fb, ph = 2 * Math.PI * (-this.BW / 2 * t + this.BW / (2 * this.TC) * t * t); this.upRe[i] = Math.cos(ph); this.upIm[i] = Math.sin(ph); }
    // per mode: tone tables over the measured part of a symbol
    this.tab = Air.MODES.map(m => { const NA = Math.round(m.ta * this.fb), tRe = [], tIm = [];
      for (let k = 0; k < this.NT; k++) { const w = 2 * Math.PI * (this.F0 + k * this.DF - this.FC) / this.fb, re = new Float32Array(NA), im = new Float32Array(NA);
        for (let i = 0; i < NA; i++) { re[i] = Math.cos(w * i); im[i] = -Math.sin(w * i); } tRe.push(re); tIm.push(im); }
      return { NA, GS: Math.round(m.tg * this.fb), TS: m.ta + m.tg, tRe, tIm }; });
    // chirp spectrum at each tone (to turn "what arrived" into "how strong is this tone here")
    this.cUp = this._toneDft(this.upRe, this.upIm, 0, this.LC, 1); this.cDn = this._toneDft(this.upRe, this.upIm, 0, this.LC, -1);
    this.corrUp = new Float32Array(this.R); this.corrDn = new Float32Array(this.R); this.eRun = 0;
    this.pw = 0; this.nf = 1e-9; this.state = 'idle'; this.cand = null; this.holdoff = 0;
    this.stats = { detected: 0, headerBad: 0, failed: 0, ok: 0 };
    // chirp gears: their own receiver, fed with the same baseband samples
    this.cx = new ChirpLib.ChirpRx(this.fb, len => this.nsymFor(len), this.FC);
    this.cx.onFrame = (b, m, info) => this.onFrame(b, m, info); this.cx.onStart = m => this.onStart(m); this.cx.onLost = (m, n) => this.onLost(m, n);
    this.cx.other = () => this.state !== 'idle';      // a tone frame is being read: a sweep start seen now is part of it
  }

  // ---------- numbers ----------
  // check bytes for a payload of len bytes. Wave frames get more: their tones differ a lot in quality, and a tone
  // that sits in a dip of the room's response is wrong in every symbol.
  nsymFor(len, wave = false) { return Math.max(8, Math.min(2 * Math.ceil((wave ? 0.26 : 0.16) * (len + 2)), 253 - len)); }
  frameBytes(len) { return 4 + len + 2 + this.nsymFor(len); }
  airtime(len, modeName) {
    const sf = Air.chirp(modeName); if (sf) return ChirpLib.Chirp.airtime(sf, len, this.nsymFor(len));
    const m = Air.mode(modeName);
    // Account for the final fade and all 1022 FIR tail samples in coherent burst scheduling.
    if (m.coherent) return (this._waveLength(m, len) + 1022) / this.fs;
    if (m.wave) return 2 * this.TC + 8 * (m.ta + m.tg) + (Air.WAVE.refs + this._waveSyms(len, m.wave)) * (Air.WAVE.ta + Air.WAVE.tg) + 0.02;
    return 2 * this.TC + Math.ceil(this.frameBytes(len) * 2 / m.slots.length) * (m.ta + m.tg) + 0.02;
  }
  _waveLength(m, len) {
    const fs = this.fs, w = m.format || Air.WAVE;
    const symbols = w.refs + (m.sprint ? Air.sprintFrame(len).symbols : this._waveSyms(len, m.wave, m.coherent));
    return Math.round(2 * this.TC * fs) + Math.round((m.header || 8) * (m.ta + m.tg) * fs) +
      Math.round(symbols * (w.ta + w.tg) * fs) + Math.round(0.01 * fs);
  }
  _waveSyms(len, M, coherent = false) {
    if (coherent) return CoherentPSK.symbols(len, M, coherent);
    return Math.ceil((len + 2 + this.nsymFor(len, true)) * 8 / (2 * M));
  }
  // the tones of a gear, as steps of 23.4375 Hz above F0: 16 → every other one of the low 32
  _waveTones(M, coherent = false) {
    const spacing = M === 16 || (coherent && M === 32) ? 2 : 1;
    return Array.from({ length: M }, (_, c) => spacing * c);
  }
  get busy() { return this.state !== 'idle' || this.pw > 8 * this.nf || this.cx.busy; }     // frame in progress, or energy in our band
  get frameBusy() { return this.state !== 'idle' || this.cx.busy; }                          // frame in progress only
  // the other band is far louder: what this receiver sees is its leak, not a frame (set by modem.js)
  set deaf(v) { this._deaf = v; this.cx.deaf = v; } get deaf() { return this._deaf; }

  static crc8(b) { let c = b ^ 0x5a; for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 255 : (c << 1) & 255; return c; }
  static crc16(bytes) { let c = 0xffff; for (const b of bytes) { c ^= b << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; }

  // ---------- transmit ----------
  _frame(bytes, code = 0, coherentTones = 0, bitsPerTone = 2) {
    if (coherentTones) return CoherentPSK.frame(bytes, code, coherentTones, bitsPerTone);
    const crc = Air.crc16(bytes), msg = new Uint8Array(bytes.length + 2); msg.set(bytes); msg[bytes.length] = crc >> 8; msg[bytes.length + 1] = crc & 255;
    const cw = RS.encode(msg, this.nsymFor(bytes.length, !!code)), h = Air.crc8(bytes.length) ^ code, out = new Uint8Array(4 + cw.length);
    out.set([bytes.length, h, bytes.length ^ 255, h ^ 255]); out.set(cw, 4); return out;   // second header copy inverted: it lands on other tones
  }
  // Everything the speaker plays goes through a band-pass filter (18.6–20.8 kHz): the changes of tone and the
  // starts and ends of frames otherwise spill a little sound down to where people hear (the spill was 46 dB under
  // the signal at 17 kHz for the chirp speeds; after the filter it is under 90 dB).
  encode(bytes, modeName = 'SILENT', volume = 0.5) { return Air.bandLimit(this._encode(bytes, modeName, volume), this.fs, this.F0 - 330, this.F0 + this.NT * this.DF + 380, volume); }
  static _bp = new Map();
  static bandLimit(x, fs, lo, hi, peak) {
    const N = 1023, key = fs + ':' + lo + ':' + hi; let H = Air._bp.get(key);
    const NF = 4096, L = NF - N + 1;
    if (!H) {   // Kaiser-windowed (β 9, about 90 dB down) band-pass, as its spectrum for fast convolution
      const I0 = v => { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (v / 2 / k) ** 2; s += t; } return s; };
      const re = new Float64Array(NF), im = new Float64Array(NF), fm = (lo + hi) / 2 / fs, bw = (hi - lo) / 2 / fs, M = (N - 1) / 2;
      for (let n = 0; n < N; n++) { const t = n - M, sinc = t === 0 ? 2 * bw : Math.sin(2 * Math.PI * bw * t) / (Math.PI * t), w = I0(9 * Math.sqrt(1 - (t / M) ** 2)) / I0(9);
        re[n] = 2 * sinc * w * Math.cos(2 * Math.PI * fm * t); }
      Air._fft(re, im, false); H = { re, im }; Air._bp.set(key, H);
    }
    const out = new Float32Array(x.length + N - 1), br = new Float64Array(NF), bi = new Float64Array(NF);
    for (let o = 0; o < x.length; o += L) {
      br.fill(0); bi.fill(0); for (let i = 0; i < L && o + i < x.length; i++) br[i] = x[o + i];
      Air._fft(br, bi, false);
      for (let k = 0; k < NF; k++) { const r = br[k] * H.re[k] - bi[k] * H.im[k]; bi[k] = br[k] * H.im[k] + bi[k] * H.re[k]; br[k] = r; }
      Air._fft(br, bi, true);
      for (let i = 0; i < NF && o + i < out.length; i++) out[o + i] += br[i] / NF;
    }
    let m = 0; for (let i = 0; i < out.length; i++) m = Math.max(m, Math.abs(out[i]));
    if (m > peak && m > 0) { const g = peak / m; for (let i = 0; i < out.length; i++) out[i] *= g; }   // never louder than asked
    return out;
  }
  static _fft(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) { const a = 2 * Math.PI / len * (inverse ? 1 : -1), wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
      for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < h; k++) { const p = i + k, q = p + h, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } }
  }
  _encode(bytes, modeName, volume) {
    const sf = Air.chirp(modeName); if (sf) return ChirpLib.Chirp.encode(bytes, sf, this.fs, this.FC, volume, this.nsymFor(bytes.length));
    if (bytes.length < 1 || bytes.length > 200) throw new Error('frame must be 1..200 bytes');
    const m = Air.mode(modeName), sprint = m.sprint && Air.sprintFrame(bytes.length);
    const fr = sprint ? CoherentPSK.frame(bytes,m.code,m.wave,m.coherent,sprint) :
      this._frame(bytes,m.code || 0,m.coherent ? m.wave : 0,m.coherent);
    const fs = this.fs, nSlots = m.slots.length, TS = m.ta + m.tg;
    const nSym = m.wave ? (m.header || 8) : Math.ceil(fr.length * 2 / nSlots), pre = Math.round(2 * this.TC * fs), hdrEnd = pre + Math.round(nSym * TS * fs);
    const WV = m.format || Air.WAVE, nWave = m.wave ? WV.refs + (sprint ? sprint.symbols : this._waveSyms(bytes.length, m.wave, m.coherent)) : 0;
    const total = m.wave ? this._waveLength(m, bytes.length) : hdrEnd + Math.round(0.01 * fs);
    const out = new Float32Array(total), nib = i => i < fr.length * 2 ? (i & 1 ? fr[i >> 1] & 15 : fr[i >> 1] >> 4) : 0;
    const ph = [0, 0], amp = [0, 0], tgt = [1, 0], f = [0, 0], slew = 1 / (0.002 * fs), edge = Math.round(0.003 * fs), half = Math.round(this.TC * fs);
    let sym = -1, nextAt = pre;
    for (let i = 0; i < total; i++) {
      if (i < pre) {
        const first = i < half, t = (first ? i : i - half) / fs, up = m.pre[first ? 0 : 1] === 'U';
        f[0] = this.FC + (up ? 1 : -1) * (-this.BW / 2 + this.BW * t / this.TC);
        // Two down-chirps meet at a hard reset. Round that step over ±1 ms
        // to reduce ringing that a nonlinear speaker can turn into a click.
        // Center on the gap between samples so the phase corrections cancel.
        if (m.coherent) {
          const u = (i + 0.5 - half) / (0.001 * fs);
          if (Math.abs(u) < 1) f[0] += this.BW * (0.5 * Math.sin(Math.PI * u / 2) + (first ? 0.5 : -0.5));
        }
      }
      else if (i >= nextAt && sym < nSym - 1) { sym++; nextAt = pre + Math.round((sym + 1) * TS * fs); const sl = m.slots;
        for (let j = 0; j < nSlots; j++) { f[j] = this.F0 + sl[j][nib(sym * nSlots + j)] * this.DF; tgt[j] = m.amp; } }
      else if (i >= nextAt) { tgt[0] = tgt[1] = 0; }
      let v = 0;
      for (let j = 0; j < 2; j++) { amp[j] += Math.max(-slew, Math.min(slew, tgt[j] - amp[j])); if (amp[j] > 0) { ph[j] += 2 * Math.PI * f[j] / fs; if (ph[j] > 6.283185307179586) ph[j] -= 6.283185307179586; v += amp[j] * Math.sin(ph[j]); } }
      const env = i < edge ? 0.5 - 0.5 * Math.cos(Math.PI * i / edge) : 1;
      out[i] = (m.coherent ? 0.65 : 1) * volume * env * v;
      if (m.wave && i > hdrEnd + Math.round(0.004 * fs)) break;                 // the header's last tone has faded out
    }
    if (m.wave) this._waveTx(out, hdrEnd, fr.subarray(4), m.wave, nWave, volume, m.coherent, WV);
    return out;
  }
  // the many-tone part of a wave frame, added into out from sample `at`
  _waveTx(out, at, cw, M, nWave, volume, coherent = false, WV = Air.WAVE) {
    const fs = this.fs, TSW = WV.ta + WV.tg, tones = this._waveTones(M, coherent), nTw = Math.round(WV.tw * fs), N = Math.round(TSW * fs) + nTw;
    const bit = i => i < cw.length * 8 ? (cw[i >> 3] >> (7 - (i & 7))) & 1 : 0;
    const phase = tones.map((_, c) => Math.PI * c * c / M), buf = new Float32Array(N);      // start phases chosen so the first symbol has no tall peaks
    for (let n = 0; n < nWave; n++) {
      // A common inversion after two references. S96 starts data on
      // that inversion. Other modes hold two more reference symbols.
      if (n === 2) for (let c = 0; c < M; c++) phase[c] += Math.PI;
      if (n >= WV.refs) for (let c = 0; c < M; c++) {
        const pos = (n - WV.refs) * M + c;
        if (coherent) phase[c] += cw[pos] * (2 * Math.PI / (1 << coherent));
        else {
          const hi = bit(pos * 2), lo = bit(pos * 2 + 1);
          phase[c] += (hi ? (lo ? 2 : 3) : (lo ? 1 : 0)) * Math.PI / 2;
        }
      }
      buf.fill(0);
      for (let c = 0; c < M; c++) {
        // tone phase is defined at the start of the measured part, so the guard is the same wave begun earlier
        const w = 2 * Math.PI * (this.F0 + tones[c] * this.DF / 2) / fs, p0 = phase[c] - w * WV.tg * fs, rc = Math.cos(w), rs = Math.sin(w);
        let cr = Math.cos(p0), ci = Math.sin(p0);
        for (let i = 0; i < N; i++) { buf[i] += cr; const t = cr * rc - ci * rs; ci = cr * rs + ci * rc; cr = t; }
      }
      // each symbol is as loud as the speaker's range allows: the data is in the phases, so loudness may differ from symbol to symbol
      let peak = 1e-9; for (let i = 0; i < N; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; }
      const g = 0.95 * volume / peak, start = at + Math.round(n * TSW * fs);
      for (let i = 0; i < N && start + i < out.length; i++) {
        const win = i < nTw ? 0.5 - 0.5 * Math.cos(Math.PI * i / nTw) : i >= N - nTw ? 0.5 + 0.5 * Math.cos(Math.PI * (i - (N - nTw)) / nTw) : 1;
        out[start + i] += g * win * buf[i];
      }
    }
  }

  // ---------- receive ----------
  feed(f32) {
    const D = this.D, N = this.mixN, mask = N - 1, L = this.firLen, fir = this.fir, mr = this.mixRe, mi = this.mixIm;
    for (let i = 0; i < f32.length; i++) {
      const x = f32[i]; mr[this.mixPos] = x * this.oscC; mi[this.mixPos] = -x * this.oscS; this.mixPos = (this.mixPos + 1) & mask;
      const c = this.oscC * this.rotC - this.oscS * this.rotS; this.oscS = this.oscC * this.rotS + this.oscS * this.rotC; this.oscC = c;
      if ((++this.inCount & 1023) === 0) { const g = 1 / Math.hypot(this.oscC, this.oscS); this.oscC *= g; this.oscS *= g; }
      if (++this.decim === D) {
        this.decim = 0; let re = 0, im = 0, p = (this.mixPos - L + N) & mask;
        for (let k = 0; k < L; k++) { re += fir[k] * mr[p]; im += fir[k] * mi[p]; p = (p + 1) & mask; }
        this._sample(re, im);
      }
    }
  }
  _toneDft(re, im, start, len, conj) {     // |Σ x[i]·e^(-jw_k i)| for every tone; conj=-1 uses the mirrored (down) chirp
    const out = new Float32Array(this.NT), R = re.length;
    for (let k = 0; k < this.NT; k++) { const w = 2 * Math.PI * (this.F0 + k * this.DF - this.FC) / this.fb; let ar = 0, ai = 0;
      for (let i = 0; i < len; i++) { const xr = re[(start + i) % R], xi = conj * im[(start + i) % R], c = Math.cos(w * i), s = -Math.sin(w * i); ar += xr * c - xi * s; ai += xr * s + xi * c; }
      out[k] = Math.hypot(ar, ai); }
    return out;
  }
  _sample(re, im) {
    this.cx.push(re, im); if (this.cx.busy) this.cxSeen = this.n;       // a sweep frame is being looked at
    const R = this.R, n = this.n, i = n % R, LC = this.LC, p = re * re + im * im;
    const slot = n % LC;
    this.eRun += p - this.bPw[slot]; this.bPw[slot] = p;
    this.bRe[i] = re; this.bIm[i] = im; this.n = n + 1;
    this.pw += 0.02 * (p - this.pw);
    if (this.state === 'idle') {
      // A gated microphone can return exact zeros. Keep the startup floor
      // for carrier sense: zero cannot grow by multiplication and would
      // make even a packet's vanishing power tail block the next reply.
      this.nf = Math.max(1e-12, n < 600 || this.pw < this.nf ? this.pw : this.nf * 1.0003);
      this._detect(n);
    }
    else if (n + 1 >= this.nextEnd) this._symbol();
  }
  _detect(n) {
    const R = this.R, LC = this.LC, i = n % R;
    if (n < 2 * LC + 64 || n < this.holdoff) { this.corrUp[i] = this.corrDn[i] = 0; return; }
    let ur = 0, ui = 0, dr = 0, di = 0, q = (n - LC + 1) % R;
    for (let k = 0; k < LC; k++) { const xr = this.bRe[q], xi = this.bIm[q], cr = this.upRe[k], ci = this.upIm[k];
      ur += xr * cr + xi * ci; ui += xi * cr - xr * ci;          // x · conj(up)
      dr += xr * cr - xi * ci; di += xi * cr + xr * ci;          // x · conj(down), down = conj(up)
      if (++q === R) q = 0; }
    const den = LC * Math.max(this.eRun, 1e-12);
    this.corrUp[i] = (ur * ur + ui * ui) / den; this.corrDn[i] = (dr * dr + di * di) / den;
    // a frame = two chirps one chirp length apart; their directions name the mode. Both must be there.
    const prev = (n - LC) % R; let s = 0, mode = 0;
    for (let k = 0; k < Air.MODES.length; k++) { const pre = Air.MODES[k].pre, v = Math.min((pre[0] === 'U' ? this.corrUp : this.corrDn)[prev], (pre[1] === 'U' ? this.corrUp : this.corrDn)[i]); if (v > s) { s = v; mode = k; } }
    if (!this.cand) { if (s > 0.06 && !this._deaf) this.cand = { at: n, peak: s, peakN: n, mode, hist: [[n, s, mode]] }; return; }
    const c = this.cand; c.hist.push([n, s, mode]); if (s > c.peak) { c.peak = s; c.peakN = n; c.mode = mode; }
    // Wait one chirp after a clear candidate. Near the noise threshold, a false pair
    // can end just as the real preamble starts. Keep both chirps in contention
    // until a clearer peak appears. The baseband ring retains the whole header.
    const lookahead = c.peak < 0.09 ? 2 * LC : LC;
    if (n < c.at + lookahead + Math.round(0.012 * this.fb) || n - c.peakN < Math.round(0.012 * this.fb)) return;
    // The scores before the peak trace how the sound arrives. Start at the first strong arrival (the direct sound),
    // not at a louder reflection after it: echoes that come later fall into the guard, anything earlier would not.
    let first = c.peakN; const back = Math.round(0.025 * this.fb);
    for (const [hn, hs, hm] of c.hist) if (hm === c.mode && hn >= c.peakN - back && hs >= 0.35 * c.peak) { first = hn; break; }
    this.cand = null;
    // Normalizing by power can make quiet background noise resemble a
    // first chirp just as a much louder signal arrives. Stay available
    // for the real start if that first chirp was over 30 dB weaker.
    let energy = 0;
    for (let k = first - 2*LC + 1; k <= first - LC; k++)
      energy += this.bRe[k%R]**2 + this.bIm[k%R]**2;
    if (this.eRun > 1000*energy) return;
    this._begin(first + 1, c.mode);
  }
  _begin(dataStart, modeIdx) {
    const m = this.mode = Air.MODES[modeIdx], tb = this.mt = this.tab[modeIdx], LC = this.LC, R = this.R; this.stats.detected++;
    // strength of every tone, from both chirps
    const a = this._toneDft(this.bRe, this.bIm, (dataStart - 2 * LC + R * 4) % R, LC, 1), b = this._toneDft(this.bRe, this.bIm, (dataStart - LC + R * 4) % R, LC, 1);
    const c1 = m.pre[0] === 'U' ? this.cUp : this.cDn, c2 = m.pre[1] === 'U' ? this.cUp : this.cDn;
    this.g = new Float32Array(this.NT); for (let k = 0; k < this.NT; k++) this.g[k] = (a[k] / c1[k] + b[k] / c2[k]) / 2 * m.amp * tb.NA;
    this.state = 'rx'; this.dataStart = dataStart; this.sym = 0; this.mags = []; this.need = 0; this.len = 0; this.onStart(m.name);
    this.nextEnd = dataStart + Math.round(tb.TS * this.fb);
  }
  _symbol() {
    if (this.wv) return this._waveSymbol();
    const R = this.R, tb = this.mt, start = this.dataStart + Math.round(this.sym * tb.TS * this.fb) + tb.GS, mag = new Float32Array(this.NT), sl = this.mode.slots;
    // Ordinary DD headers only use the lower sixteen bins. Look for
    // two distinct, dominant upper bins before changing the frame timing.
    const checkSprint = this.mode.wave && this.sym < 2;
    for (const slot of checkSprint ? [Air.LOW,Air.HIGH] : sl) for (const k of slot) { const tr = tb.tRe[k], ti = tb.tIm[k]; let ar = 0, ai = 0, q = start % R;
      for (let i = 0; i < tb.NA; i++) { const xr = this.bRe[q], xi = this.bIm[q]; ar += xr * tr[i] - xi * ti[i]; ai += xr * ti[i] + xi * tr[i]; if (++q === R) q = 0; }
      mag[k] = Math.hypot(ar, ai); }
    this.mags.push(mag); this.sym++; this.nextEnd = this.dataStart + Math.round((this.sym + 1) * tb.TS * this.fb);
    const nS = sl.length, slotsIn = this.sym * nS;
    if (checkSprint && slotsIn === 2) {
      const strong = (m,k,ratio=1.6,floor=0.18) => {
        let other = 0;
        for (let j=0;j<m.length;j++) if (j!==k) other = Math.max(other,m[j]);
        return m[k] > ratio*other && m[k] > floor*this.g[k];
      };
      // A deep frequency notch can make the second tone comparable to
      // residual echo. Allow this only when the first tone is unambiguous.
      const marker = Air.sprint.find(({mark}) => {
        const a = 16+(mark>>4), b = 16+(mark&15);
        return strong(this.mags[0],a) && (strong(this.mags[1],b) ||
          (strong(this.mags[0],a,8,0.5) && strong(this.mags[1],b,0.85,0.30)));
      });
      if (marker) {
        this.len = marker.len;
        return this._startWave(Air.SPRINT);
      }
    }
    if (!this.need && slotsIn >= 8) {
      // header: [len, check] and the same inverted (so it lands on other tones). Add up the evidence of both copies
      // per nibble, then fall back to each copy alone. Likelihood of a tone given its strength here: g(2|Y| - g).
      const H = []; for (let j = 0; j < 8; j++) { const slot = sl[j % nS], m = this.mags[(j / nS) | 0]; H.push(slot.map(k => this.g[k] * (2 * m[k] - this.g[k]))); }
      const pick = f => [0, 1, 2, 3].map(j => { let bv = 0, bm = -Infinity; for (let v = 0; v < 16; v++) { const x = f(j, v); if (x > bm) { bm = x; bv = v; } } return bv; });
      const tries = [pick((j, v) => H[j][v] + H[j + 4][15 - v]), pick((j, v) => H[j][v]), pick((j, v) => H[j + 4][15 - v])];
      let len = 0, gear = null;
      for (const t of tries) { const l = (t[0] << 4) | t[1], c = (t[2] << 4) | t[3]; if (l < 1 || l > 200) continue;
        if (!this.mode.wave) { if (Air.crc8(l) === c) { len = l; break; } }
        else { gear = Air.MODES.find(g => g.wave && (Air.crc8(l) ^ g.code) === c); if (gear) { len = l; break; } } }
      if (!len) { this.stats.headerBad++; const name = this.mode.wave ? 'WAVE' : this.mode.name; this._end(); return this._ghost() ? undefined : this.onLost(name, 0); }   // a sweep frame can look like a start
      this.len = len; this.need = 2 * this.frameBytes(len);
      if (gear) return this._startWave(gear);
    }
    if (this.need && slotsIn >= this.need) { const got = this._decode(), name = this.mode.name, n = this.len; this._end(); if (got) { this.stats.ok++; this.cx.lastOk = this.cx.n; this.onFrame(got, name); } else { this.stats.failed++; if (!this._ghost()) this.onLost(name, n); } }
  }
  _startWave(gear) {
    const w = gear.format || Air.WAVE, M = gear.wave, key = 'tones' + gear.name;
    if (!this[key]) {
      const NA = Math.round(w.ta * this.fb), tRe = [], tIm = [], ws = [];
      for (const c of this._waveTones(M, gear.coherent)) {
        const omega = 2*Math.PI*(this.F0 + c*this.DF/2 - this.FC)/this.fb;
        const re = new Float32Array(NA), im = new Float32Array(NA);
        for (let i=0;i<NA;i++) { re[i] = Math.cos(omega*i); im[i] = -Math.sin(omega*i); }
        tRe.push(re); tIm.push(im); ws.push(omega);
      }
      this[key] = { M, NA, TS:w.ta+w.tg, guard:w.tg, tRe, tIm, ws };
    }
    this.mode = gear; this.wv = this[key];
    this.wStart = this.dataStart + Math.round((gear.header || 8) * this.mt.TS * this.fb);
    this.wSym = 0;
    this.wN = w.refs + (gear.sprint ? Air.sprintFrame(this.len).symbols : this._waveSyms(this.len,M,gear.coherent));
    this.zr = []; this.zi = [];
    this.nextEnd = this.wStart + Math.round(this.wv.TS * this.fb);
  }
  // Last chance for a moving device on C32. The evenly spaced tones repeat
  // every 1/46.875 s, inverted by the half-bin offset of our complex mixer.
  // Estimate Doppler within a symbol, then use that symbol's four pilots to
  // fit a common phase and delay. No previous channel estimate is required.
  _recoverMovingC32(info) {
    const w = this.wv, R = this.R, refs = Air.WAVE.refs, half = this.fb / this.DF;
    const soft = new Float32Array((this.wN-refs)*56);
    const a = new Float64Array(32), mag = new Float64Array(32);
    const re = new Float64Array(w.NA), im = new Float64Array(w.NA);
    let pos = 0;
    for (let s=refs;s<this.wN;s++) {
      const exact = this.wStart+(s*w.TS+w.guard)*this.fb, start = Math.round(exact);
      const h = Math.floor(half), f = half-h;
      let u=0, v=0;
      for (let j=0;j+h+1<w.NA;j++) {
        const q = (start+j)%R, b=(q+h)%R, c=(b+1)%R;
        const ar = this.bRe[q], ai = this.bIm[q];
        const br = (1-f)*this.bRe[b] + f*this.bRe[c], bi = (1-f)*this.bIm[b] + f*this.bIm[c];
        u -= ar*br+ai*bi; v -= ar*bi-ai*br;
      }
      const shift = Math.atan2(v,u)/half;
      for (let j=0;j<w.NA;j++) {
        const q=(start+j)%R, c=Math.cos(shift*j), d=Math.sin(shift*j);
        re[j] = this.bRe[q]*c+this.bIm[q]*d;
        im[j] = this.bIm[q]*c-this.bRe[q]*d;
      }
      let total=0, pilots=0;
      for (let k=0;k<32;k++) {
        const tr=w.tRe[k], ti=w.tIm[k];
        let x=0,y=0;
        for (let j=0;j<w.NA;j++) {
          x += re[j]*tr[j]-im[j]*ti[j]; y += re[j]*ti[j]+im[j]*tr[j];
        }
        a[k] = Math.atan2(y,x)-Math.PI*k*k/32-w.ws[k]*(start-exact);
        mag[k] = Math.hypot(x,y);
        total += mag[k];
        if (CoherentPSK.pilot(k)) pilots += mag[k];
      }
      let best=-Infinity, slope=0, phase=0;
      // Pilot spacing makes delays alias every eight baseband samples.
      // Search one period and slightly prefer delays near the sync peak.
      for (let j=-32;j<=32;j++) {
        const b=Math.PI*j/256;
        let x=0,y=0;
        for (let k=3;k<32;k+=8) {
          const angle=a[k]-b*k;
          x+=mag[k]*Math.cos(angle); y+=mag[k]*Math.sin(angle);
        }
        const score=Math.hypot(x,y)-0.3*pilots*Math.abs(b);
        if (score>best) { best=score; slope=b; phase=Math.atan2(y,x); }
      }
      for (let k=0;k<32;k++) if (!CoherentPSK.pilot(k)) {
        const angle=a[k]-phase-slope*k, weight=Math.min(1.25,32*mag[k]/(total+1e-20));
        const x=weight*Math.cos(angle), y=weight*Math.sin(angle);
        soft[pos++]=x+y; soft[pos++]=x-y;
      }
    }
    // Keep the ordinary mode, length and CRC-32 checks. A rescued packet
    // supplies no evidence that the next packet can use a faster mode.
    const packet=CoherentPSK.viterbi(soft,this.len,this.mode.code,info);
    if (packet) { info.recovered=true; info.evm=Infinity; info.toneError=Infinity; info.quality=0; }
    return packet;
  }
  _waveSymbol() {
    // The measured part starts at a point in time that is rarely a whole sample (at 44.1 kHz a symbol is 166.6
    // samples). Measuring from the nearest sample turns every tone by a known angle; turn it back.
    const wv = this.wv, R = this.R, exact = this.wStart + (this.wSym * wv.TS + wv.guard) * this.fb, start = Math.round(exact), late = start - exact, zr = new Float32Array(wv.M), zi = new Float32Array(wv.M);
    for (let c = 0; c < wv.M; c++) { const tr = wv.tRe[c], ti = wv.tIm[c]; let ar = 0, ai = 0, q = ((start % R) + R) % R;
      for (let i = 0; i < wv.NA; i++) { const xr = this.bRe[q], xi = this.bIm[q]; ar += xr * tr[i] - xi * ti[i]; ai += xr * ti[i] + xi * tr[i]; if (++q === R) q = 0; }
      // also: the sender starts every symbol's tones at the same phase, while this receiver's mixer keeps running
      // at FC, which turns each symbol by a fixed, known amount against the one before
      const ang = 2 * Math.PI * ((this.FC * wv.TS * this.wSym) % 1) - wv.ws[c] * late, cr = Math.cos(ang), ci = Math.sin(ang); zr[c] = ar * cr - ai * ci; zi[c] = ar * ci + ai * cr; }
    this.zr.push(zr); this.zi.push(zi); this.wSym++; this.nextEnd = this.wStart + Math.round((this.wSym + 1) * wv.TS * this.fb);
    if (this.wSym < this.wN) return;
    const name = this.mode.name, n = this.len, info = this.mode.coherent ? {} : undefined;
    let got = info ? CoherentPSK.decode(this.zr, this.zi, this.mode, n, info) : this._decodeWave();
    // Only retry when every sample of the C32 body is still in the ring.
    if (!got && name === 'C32' && this.n - this.wStart <= this.R) got = this._recoverMovingC32(info);
    this._end();
    if (got) { this.stats.ok++; this.cx.lastOk = this.cx.n; this.onFrame(got, name, info); } else { this.stats.failed++; if (!this._ghost()) this.onLost(name, n); }
  }
  // Per tone, what arrives in symbol n is modelled as  e^(j·psi_n) · (h·x[n] + l·x[n-1]):
  //   h    how the tone arrives (strength and phase),
  //   l    how much of the previous symbol is still ringing in the room when this one is measured,
  //   psi  a turn common to all tones, growing by theta per symbol (the two devices' clocks differ a little).
  // The four known symbols r, r, -r, -r give theta, h and l:  z1 = e^(j·theta)(h+l)r,  z2 = e^(2j·theta)(l-h)r,
  // z3 = -e^(2j·theta)·z1. After that each symbol is decided with the echo of the previous decision taken off,
  // and h, l and the common turn are kept up to date from the decisions. Then everything is estimated again from
  // the whole frame and decided once more. Data is in the turn between consecutive symbols (2 bits per tone).
  _decodeWave() {
    const NR = Air.WAVE.refs, M = this.wv.M, len = this.len, nsym = this.nsymFor(len, true), n = len + 2 + nsym, zr = this.zr, zi = this.zi, N = this.wN, q = Math.SQRT1_2;
    let sr = 0, si = 0; for (let c = 0; c < M; c++) { sr -= zr[3][c] * zr[1][c] + zi[3][c] * zi[1][c]; si -= zi[3][c] * zr[1][c] - zr[3][c] * zi[1][c]; }
    const theta0 = Math.atan2(si, sr) / 2;
    const rr = new Float32Array(M), ri = new Float32Array(M); for (let c = 0; c < M; c++) { rr[c] = Math.cos(Math.PI * c * c / M); ri[c] = Math.sin(Math.PI * c * c / M); }
    // h and l from the known symbols
    let hr = new Float32Array(M), hi = new Float32Array(M), lr = new Float32Array(M), li = new Float32Array(M);
    const c1 = Math.cos(theta0), s1 = Math.sin(theta0), c2 = Math.cos(2 * theta0), s2 = Math.sin(2 * theta0);
    for (let c = 0; c < M; c++) {
      const ar = zr[1][c] * c1 + zi[1][c] * s1, ai = zi[1][c] * c1 - zr[1][c] * s1, br = zr[2][c] * c2 + zi[2][c] * s2, bi = zi[2][c] * c2 - zr[2][c] * s2;   // A·r = (h+l)r, B·r = (l-h)r
      const Hr = (ar - br) / 2, Hi = (ai - bi) / 2, Lr = (ar + br) / 2, Li = (ai + bi) / 2;
      hr[c] = Hr * rr[c] + Hi * ri[c]; hi[c] = Hi * rr[c] - Hr * ri[c]; lr[c] = Lr * rr[c] + Li * ri[c]; li[c] = Li * rr[c] - Lr * ri[c];
    }
    const xr = Array.from({ length: N }, () => new Float32Array(M)), xi = Array.from({ length: N }, () => new Float32Array(M));   // decided symbols
    const wr = Array.from({ length: N }, () => new Float32Array(M)), wi = Array.from({ length: N }, () => new Float32Array(M));   // received, common turn removed
    for (let s = 0; s < NR; s++) for (let c = 0; c < M; c++) { const sg = s < 2 ? 1 : -1; xr[s][c] = sg * rr[c]; xi[s][c] = sg * ri[c]; }
    for (let round = 0; round < 3; round++) {
      const cw = new Uint8Array(n), cf = new Float32Array(n).fill(Infinity), mu = round ? 0 : 0.12;
      let psi = (NR - 1) * theta0, theta = theta0;
      for (let s = NR; s < N; s++) {
        psi += theta; const cp = Math.cos(psi), sp = Math.sin(psi); let er = 0, ei = 0;
        for (let c = 0; c < M; c++) {
          const ur = zr[s][c] * cp + zi[s][c] * sp, ui = zi[s][c] * cp - zr[s][c] * sp; wr[s][c] = ur; wi[s][c] = ui;
          const pr0 = xr[s - 1][c], pi0 = xi[s - 1][c];
          const yr = ur - (lr[c] * pr0 - li[c] * pi0), yi = ui - (lr[c] * pi0 + li[c] * pr0);                  // echo of the previous symbol taken off
          const vr = yr * hr[c] + yi * hi[c], vi = yi * hr[c] - yr * hi[c];                                    // · conj(h)
          const dr = vr * pr0 + vi * pi0, di = vi * pr0 - vr * pi0;                                            // turn since the previous symbol
          const ar = (dr - di) * q, ai = (dr + di) * q, lo = ar < 0 ? 1 : 0, hb = ai < 0 ? 1 : 0, p = hb ? (lo ? 2 : 3) : (lo ? 1 : 0);
          const jr = [1, 0, -1, 0][p], ji = [0, 1, 0, -1][p]; xr[s][c] = pr0 * jr - pi0 * ji; xi[s][c] = pr0 * ji + pi0 * jr;
          er += vr * xr[s][c] + vi * xi[s][c]; ei += vi * xr[s][c] - vr * xi[s][c];
          const i = ((s - NR) * M + c) * 2;
          for (const [bi, b, m] of [[i, hb, Math.abs(ai)], [i + 1, lo, Math.abs(ar)]]) { const by = bi >> 3; if (by >= n) continue; if (b) cw[by] |= 1 << (7 - (bi & 7)); if (m < cf[by]) cf[by] = m; }
        }
        const err = Math.atan2(ei, er); psi += 0.5 * err; theta += 0.08 * err;                                  // common turn, tracked
        if (mu) for (let c = 0; c < M; c++) {       // keep h and l up to date from this symbol's decisions
          const ce = Math.cos(0.5 * err), se = Math.sin(0.5 * err), ur = wr[s][c] * ce + wi[s][c] * se, ui = wi[s][c] * ce - wr[s][c] * se;
          const a_r = xr[s][c], a_i = xi[s][c], b_r = xr[s - 1][c], b_i = xi[s - 1][c];
          const fr = ur - (hr[c] * a_r - hi[c] * a_i) - (lr[c] * b_r - li[c] * b_i), fi = ui - (hr[c] * a_i + hi[c] * a_r) - (lr[c] * b_i + li[c] * b_r);
          hr[c] += mu * (fr * a_r + fi * a_i); hi[c] += mu * (fi * a_r - fr * a_i); lr[c] += mu * (fr * b_r + fi * b_i); li[c] += mu * (fi * b_r - fr * b_i);
        }
      }
      const order = [...cf.keys()].sort((x, y) => cf[x] - cf[y]);
      for (const e of [0, nsym >> 2, nsym >> 1, (3 * nsym) >> 2, nsym - 2, nsym]) {
        const msg = RS.decode(cw, nsym, order.slice(0, e)); if (!msg) continue;
        const body = msg.subarray(0, len); if (Air.crc16(body) === ((msg[len] << 8) | msg[len + 1])) return Uint8Array.from(body);
      }
      if (N - NR < 6) break;
      // h and l again, by least squares over the whole frame with the decisions just made
      for (let c = 0; c < M; c++) {
        let saa = 0, sbb = 0, abr = 0, abi = 0, zar = 0, zai = 0, zbr = 0, zbi = 0;
        for (let s = NR; s < N; s++) { const a_r = xr[s][c], a_i = xi[s][c], b_r = xr[s - 1][c], b_i = xi[s - 1][c], ur = wr[s][c], ui = wi[s][c];
          saa++; sbb++; abr += b_r * a_r + b_i * a_i; abi += b_i * a_r - b_r * a_i;                              // Σ b·conj(a)
          zar += ur * a_r + ui * a_i; zai += ui * a_r - ur * a_i; zbr += ur * b_r + ui * b_i; zbi += ui * b_r - ur * b_i; }
        // [saa, ab; conj(ab), sbb] · [h; l] = [za; zb]
        const det = saa * sbb - (abr * abr + abi * abi); if (det < 0.2 * saa * sbb) continue;
        hr[c] = (sbb * zar - (abr * zbr - abi * zbi)) / det; hi[c] = (sbb * zai - (abr * zbi + abi * zbr)) / det;
        lr[c] = (saa * zbr - (abr * zar + abi * zai)) / det; li[c] = (saa * zbi - (abr * zai - abi * zar)) / det;
      }
    }
    return null;
  }
  // All symbols are in. Decide every tone, then use the decisions to measure the room better (how strong each tone
  // really is; how much of each tone is still ringing one symbol later), decide again, and so on. After each round
  // try the Reed-Solomon decoder, distrusting more and more of the weakest bytes.
  _decode() {
    const sl = this.mode.slots, nS = sl.length, NT = this.NT, len = this.len, nsym = this.nsymFor(len), n = len + 2 + nsym, nSlots = this.need;
    const hc = Air.crc8(len), known = [len >> 4, len & 15, hc >> 4, hc & 15, 15 - (len >> 4), 15 - (len & 15), 15 - (hc >> 4), 15 - (hc & 15)];   // the header is now known: free reference symbols
    const g = Float32Array.from(this.g), lam = new Float32Array(NT), vals = new Uint8Array(nSlots), conf = new Float32Array(nSlots);
    for (let round = 0; round < 4; round++) {
      for (let j = 0; j < nSlots; j++) {
        const slot = sl[j % nS], m = this.mags[(j / nS) | 0], pk = j >= nS ? slot[vals[j - nS]] : -1, pm = pk >= 0 ? this.mags[((j / nS) | 0) - 1][pk] : 0;
        let best = 0, m1 = -Infinity, m2 = -Infinity;
        for (let v = 0; v < 16; v++) { const k = slot[v]; let a = m[k]; if (k === pk) a = Math.sqrt(Math.max(0, a * a - (lam[k] * pm) ** 2));   // take off what is still ringing
          const mt = g[k] * (2 * a - g[k]); if (mt > m1) { m2 = m1; m1 = mt; best = v; } else if (mt > m2) m2 = mt; }
        if (j < 8) { vals[j] = known[j]; conf[j] = Infinity; } else { vals[j] = best; conf[j] = m1 - m2; }
      }
      const cw = new Uint8Array(n), cf = new Float32Array(n);
      for (let i = 0; i < n; i++) { cw[i] = (vals[8 + 2 * i] << 4) | vals[9 + 2 * i]; cf[i] = Math.min(conf[8 + 2 * i], conf[9 + 2 * i]); }
      const order = [...cf.keys()].sort((x, y) => cf[x] - cf[y]);
      for (const e of [0, nsym >> 2, nsym >> 1, (3 * nsym) >> 2, nsym - 2, nsym]) {
        const msg = RS.decode(cw, nsym, order.slice(0, e)); if (!msg) continue;
        const body = msg.subarray(0, len); if (Air.crc16(body) === ((msg[len] << 8) | msg[len + 1])) return Uint8Array.from(body);
      }
      // learn from the more confident half of the decisions
      const sorted = Float32Array.from(conf.subarray(8)).sort(), med = sorted[sorted.length >> 1], gs = Array.from({ length: NT }, () => []), ls = Array.from({ length: NT }, () => []);
      for (let j = 0; j < nSlots; j++) { if (conf[j] < med) continue; const slot = sl[j % nS], si = (j / nS) | 0, k = slot[vals[j]]; gs[k].push(this.mags[si][k]);
        if (j >= nS && conf[j - nS] >= med) { const pk = slot[vals[j - nS]]; if (pk !== k) { const pm = this.mags[si - 1][pk]; if (pm > 0) ls[pk].push(Math.min(1.5, this.mags[si][pk] / pm)); } } }
      const medOf = a => a.sort((x, y) => x - y)[a.length >> 1], all = ls.flat(), lamAll = all.length ? medOf(all) : 0;
      for (let k = 0; k < NT; k++) { if (gs[k].length >= 2) g[k] = 0.5 * g[k] + 0.5 * medOf(gs[k]); lam[k] = ls[k].length >= 2 ? medOf(ls[k]) : lamAll; }
    }
    return null;
  }
  // the sweep receiver was busy within the last second: what looked like a tone frame was most likely its sound
  _ghost() { return this.n - (this.cxSeen ?? -1e9) < this.fb; }
  _end() { this.state = 'idle'; this.cand = null; this.wv = null; this.holdoff = this.n + this.LC; }

  // encode and decode in memory (no speaker, no microphone); used by the self-test
  loopback(bytes, modeName = 'SILENT', noise = 0) {
    const wf = this.encode(bytes, modeName, 0.5), rx = new Air(this.fs, this.F0), pad = Math.round(0.3 * this.fs), y = new Float32Array(wf.length + 2 * pad);
    for (let i = 0; i < y.length; i++) y[i] = (i >= pad && i < pad + wf.length ? wf[i - pad] : 0) + (noise ? (Math.random() * 2 - 1) * noise : 1e-5 * (Math.random() - 0.5));
    let got = null; rx.onFrame = f => { got = f; };
    for (let o = 0; o < y.length; o += 1024) rx.feed(y.subarray(o, Math.min(o + 1024, y.length)));
    return got;
  }
}

// C32, C64 and C96 share the same chirps, four reference symbols and baseband DFT as WAVE.
// Encode bits with a rate-1/2 K=7 convolutional code, interleave, and transmit as absolute
// Gray-coded PSK symbols. Every eighth carrier stays at its last reference phase.
class CoherentPSK {
  static pilot(k) { return (k & 7) === 3; }
  static steps(len) { return (len + 4) * 8 + 6; } // append CRC32 and six zero bits terminating the trellis
  static symbols(len, M, width) { return Math.ceil(2 * this.steps(len) / ((M - M / 8) * width)); }
  static checksum(bytes, code) {
    let crc = 0xffffffff;
    for (let i = -2; i < bytes.length; i++) {
      crc ^= i === -2 ? code : i === -1 ? bytes.length : bytes[i];
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return ~crc >>> 0;
  }
  // Deterministic Fisher-Yates permutation across the entire packet. The receiver
  // can reconstruct the order from the mode and payload length alone.
  static permutation(n) {
    let state = 131 * n + 27;
    const p = Uint16Array.from({ length:n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      const j = Math.floor((state / 4294967296) * (i + 1));
      [p[i], p[j]] = [p[j], p[i]];
    }
    return p;
  }
  static signTable(mask) {
    return Int8Array.from({ length:128 }, (_, i) => {
      let x = i & mask;
      x ^= x >> 4; x ^= x >> 2; x ^= x >> 1;
      return 1 - 2 * (x & 1);
    });
  }
  static a = CoherentPSK.signTable(0o171);
  static b = CoherentPSK.signTable(0o133);

  // Puncture only the second output of the mother code, distributing
  // omitted bits over the whole terminated trellis. The retained bits
  // are still interleaved. A missing observation has neutral likelihood.
  static order(capacity, len, sprint) {
    const p = this.permutation(capacity);
    if (!sprint) return p;
    const steps = this.steps(len), omitted = 2*steps-capacity;
    const order = new Int16Array(2*steps);
    let next=0, phase=0;
    for (let t=0;t<steps;t++) {
      order[2*t] = p[next++];
      phase += omitted;
      if (phase >= steps) { order[2*t+1] = -1; phase -= steps; }
      else order[2*t+1] = p[next++];
    }
    return order;
  }
  // Also used by the music encoder. This step only protects the bytes.
  static codedBits(bytes, code, capacity, sprint=false) {
    const len = bytes.length, data = new Uint8Array(len + 4);
    data.set(bytes);
    new DataView(data.buffer).setUint32(len, this.checksum(bytes, code));
    const bits = new Uint8Array(capacity), order = this.order(capacity,len,sprint);
    let state = 0;
    for (let t = 0; t < this.steps(len); t++) {
      const bit = t < data.length * 8 ? (data[t >> 3] >> (7 - (t & 7))) & 1 : 0;
      state = ((state << 1) | bit) & 127;
      bits[order[2*t]] = this.a[state] < 0;
      if (order[2*t+1] >= 0) bits[order[2*t+1]] = this.b[state] < 0;
    }
    return bits;
  }

  static frame(bytes, code, M, width, sprint=null) {
    const len = bytes.length, count = sprint ? sprint.symbols : this.symbols(len, M, width);
    const bits = this.codedBits(bytes, code, count * M * 7 * width / 8, sprint);
    const h = Air.crc8(len) ^ code, out = new Uint8Array(4 + count * M);
    out.set([sprint ? sprint.mark : len, h, len ^ 255, h ^ 255]);
    // Convert absolute phases to the increments the existing WAVE oscillator takes.
    const phase = new Uint8Array(M), gray = width === 3 ? [0, 1, 3, 2, 7, 6, 4, 5] : [0, 1, 3, 2];
    let pos = 0;
    for (let k = 0; k < count * M; k++) {
      const bin = k % M;
      if (this.pilot(bin)) continue;
      let label = 0;
      for (let bit = 0; bit < width; bit++) label = 2 * label + bits[pos++];
      const sym = gray[label];
      out[4 + k] = (sym - phase[bin]) & (gray.length - 1);
      phase[bin] = sym;
    }
    return out;
  }

  static viterbi(soft, len, code, info, sprint=false) {
    const p = this.order(soft.length,len,sprint), steps = this.steps(len);
    const trace = new Uint8Array(64 * steps);
    let best = new Float64Array(64).fill(-Infinity), next = new Float64Array(64);
    best[0] = 0;
    for (let t = 0; t < steps; t++) {
      const u = soft[p[2*t]], v = p[2*t+1] < 0 ? 0 : soft[p[2*t+1]];
      for (let k = 0; k < 64; k++) {
        // Both polynomials include the oldest bit, so the two possible
        // predecessors of k emit opposite signs on both coded bits.
        const score = this.a[k] * u + this.b[k] * v;
        const lo = best[k >> 1] + score, hi = best[32 + (k >> 1)] - score;
        next[k] = Math.max(lo, hi);
        trace[t * 64 + k] = (k >> 1) + (hi > lo ? 32 : 0);
      }
      [best, next] = [next, best];
    }
    const data = new Uint8Array(len + 4);
    let state = 0, errors = 0;
    for (let t = steps - 1; t >= 0; t--) {
      if (t < steps - 6) data[t >> 3] |= (state & 1) << (7 - (t & 7));
      const prev = trace[t * 64 + state], x = (prev << 1) | (state & 1);
      if (this.a[x] * soft[p[2*t]] <= 0) errors++;
      if (p[2*t+1] >= 0 && this.b[x] * soft[p[2*t+1]] <= 0) errors++;
      state = prev;
    }
    const bytes = data.subarray(0, len);
    if (this.checksum(bytes, code) !== new DataView(data.buffer).getUint32(len)) return null;
    // Agreement with the recovered codeword before correction. Zero means
    // chance-level hard decisions, one means no corrected bit errors.
    info.quality = Math.max(0, 1 - errors / (sprint ? soft.length/2 : steps));
    return bytes.slice();
  }

  static decode(r, i, mode, len, info) {
    const M = mode.wave, refs = (mode.format || Air.WAVE).refs, width = mode.coherent;
    const soft = new Float32Array((r.length - refs) * M * 7 * width / 8);
    const hr = new Float64Array(M), hi = new Float64Array(M);
    // Correlate adjacent reference symbols (r, r, -r, -r) to estimate phase
    // drift, then rotate each observation to the last reference before averaging.
    let re = 0, im = 0;
    for (let s = 1; s < refs; s++) for (let k = 0; k < M; k++) {
      const sign = s === 2 ? -1 : 1;
      re += sign * (r[s][k] * r[s-1][k] + i[s][k] * i[s-1][k]);
      im += sign * (i[s][k] * r[s-1][k] - r[s][k] * i[s-1][k]);
    }
    let step = Math.atan2(im, re), phase = 0;
    for (let s = 0; s < refs; s++) {
      const angle = step * (s - refs + 1), sign = (s < 2 ? -1 : 1) / refs;
      const c = sign * Math.cos(angle), d = sign * Math.sin(angle);
      for (let k = 0; k < M; k++) {
        hr[k] += r[s][k] * c + i[s][k] * d;
        hi[k] += i[s][k] * c - r[s][k] * d;
      }
    }
    // Estimate reference scatter without changing the normal quality score.
    // The residual after fitting one complex gain per tone equals the total
    // energy minus refs*|h|². Normalise by total gain and by carrier, so deep
    // notches cannot hide behind an unusually loud tone.
    if (mode.name === 'C32') {
      let total=0, mean=0, relative=0;
      for(let k=0;k<M;k++) {
        let e=0;
        for(let s=0;s<refs;s++) e+=r[s][k]**2+i[s][k]**2;
        const h=hr[k]**2+hi[k]**2, residual=Math.max(0,e-refs*h);
        total+=residual; mean+=h;
        relative+=e>0 ? residual/e : 1;
      }
      info.evm = mean>0 ? Math.sqrt(total/((refs-1)*mean)) : Infinity;
      info.toneError = Math.sqrt(refs*relative/((refs-1)*M));
    }
    const X = new Float64Array(M), Y = new Float64Array(M), w = new Float64Array(M);
    const spacing = 2 * Math.PI / (1 << width);
    const nearest = (x, y) => Math.round(Math.atan2(y, x) / spacing) * spacing;
    const cs = Math.cos(Math.PI / 8), sn = Math.sin(Math.PI / 8);
    let pos = 0;
    for (let s = refs; s < r.length; s++) {
      let sr = 0, si = 0;
      for (let k = 0; k < M; k++) {
        X[k] = r[s][k] * hr[k] + i[s][k] * hi[k];
        Y[k] = i[s][k] * hr[k] - r[s][k] * hi[k];
        w[k] = Math.hypot(X[k], Y[k]);
        if (this.pilot(k)) { sr += X[k]; si += Y[k]; }
      }
      // Use pilots plus the predicted step. Refine with all carriers but cap
      // their influence so an unusually loud tone cannot dominate the estimate.
      const limit = w.slice().sort()[Math.floor(M * 0.8)] + 1e-16, expect = phase + step;
      let angle = Math.atan2(si + 2 * limit * Math.sin(expect), sr + 2 * limit * Math.cos(expect));
      for (let pass = 0; pass < 3; pass++) {
        const c = Math.cos(angle), d = Math.sin(angle);
        sr = 0; si = 0;
        for (let k = 0; k < M; k++) {
          const x = X[k] * c + Y[k] * d, y = Y[k] * c - X[k] * d;
          const weight = Math.min(1, limit / (w[k] + 1e-16));
          const turn = this.pilot(k) ? 0 : nearest(x, y);
          sr += weight * (x * Math.cos(turn) + y * Math.sin(turn));
          si += weight * (y * Math.cos(turn) - x * Math.sin(turn));
        }
        angle += Math.atan2(si, sr);
      }
      step += 0.12 * Math.sin(angle - expect);
      phase = angle;
      const c = Math.cos(angle), d = Math.sin(angle);
      for (let k = 0; k < M; k++) {
        const x = X[k] * c + Y[k] * d, y = Y[k] * c - X[k] * d;
        if (!this.pilot(k)) {
          // Signed distances to Gray-coded decision boundaries. Preserve the
          // small margins on faded tones so the Viterbi decoder trusts them less.
          const weight = 1 / Math.max(limit, w[k]);
          if (width === 3) {
            // Rotate 8-PSK by half a sector. The top two Gray bits are
            // half-planes and the low bit selects the nearer axis.
            const u = x * cs - y * sn, v = x * sn + y * cs;
            soft[pos++] = v * weight;
            soft[pos++] = u * weight;
            soft[pos++] = (Math.abs(u) - Math.abs(v)) * Math.SQRT1_2 * weight;
          } else {
            soft[pos++] = (x + y) * weight;
            soft[pos++] = (x - y) * weight;
          }
        }
        const turn = this.pilot(k) ? 0 : nearest(x, y);
        const gain = 0.13, cc = gain * Math.cos(turn + angle), dd = gain * Math.sin(turn + angle);
        hr[k] = (1 - gain) * hr[k] + r[s][k] * cc + i[s][k] * dd;
        hi[k] = (1 - gain) * hi[k] + i[s][k] * cc - r[s][k] * dd;
      }
    }
    return this.viterbi(soft, len, mode.code, info, mode.sprint);
  }
}
if (typeof module !== 'undefined') { module.exports = Air; module.exports.CoherentPSK = CoherentPSK; }
