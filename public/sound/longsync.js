// A short control preamble for a run of identical ggwave copies. Neither the
// sample clock nor the start of the run is assumed known. Two fixed sweeps
// establish timing. The positions of the next four give the packet length
// and copy count, including parity. Payloads still need their own checksum.
class LongSync {
  static samples(fs) { return Math.round(fs * 0.70); }

  // A line over GF(17), evaluated at four different points (including infinity).
  // Any two positions determine the line. The last two have fixed offsets so
  // even a repeating train of evenly spaced pulses is not a valid header.
  static positions(i) {
    const x = i % 17, y = Math.floor(i / 17);
    return [x, y, (x + y + 5) % 17, (x + 2*y + 11) % 17];
  }

  // 72 ms, 15.2–18.8 kHz. Smooth edges avoid clicks. Build the quadrature
  // reference too so the matched detector is independent of carrier phase.
  static sweep(fs, re, im) {
    const n = Math.round(fs * 0.072);
    for (let i = 0; i < n; i++) {
      const t = i / fs, phase = 2*Math.PI*(15200*t + 25000*t*t);
      const fade = Math.min(1, Math.min(i, n-1-i) / (0.006*fs));
      const env = 0.5 - 0.5*Math.cos(Math.PI*fade);
      re[i] = env*Math.cos(phase);
      if (im) im[i] = env*Math.sin(phase);
    }
  }
  static encode(fs, length, copies, gain = 1) {
    if (!Number.isInteger(length) || length < 1 || length > 140 || (copies !== 2 && copies !== 4))
      throw Error('long range needs 1..140 bytes and 2 or 4 copies');
    const p = LongSync.positions((length-1)*2 + (copies === 4 ? 1 : 0));
    const times = [0, 0.076, ...p.map((d, j) => 0.156 + 0.1*j + 0.0015*d)];
    const x = new Float32Array(LongSync.samples(fs)), chirp = new Float32Array(Math.round(fs * 0.072));
    LongSync.sweep(fs, chirp);
    for (let i = 0; i < chirp.length; i++) chirp[i] *= 0.45 * Math.max(0, Math.min(1, gain));
    for (const at of times) x.set(chirp, Math.round(fs*at));
    return x;
  }

  constructor(fs, found) {
    this.fs = fs; this.found = found;
    this.fft = (typeof Air !== 'undefined' ? Air : require('./air.js'))._fft;
    const n = this.size = 2 ** Math.ceil(Math.log2(fs*0.08));
    this.hop = Math.min(1024, n - Math.round(0.072*fs));
    this.block = new Float32Array(n);
    this.re = new Float64Array(n); this.im = new Float64Array(n);
    this.sr = new Float64Array(n); this.si = new Float64Array(n);
    LongSync.sweep(fs, this.sr, this.si); this.fft(this.sr, this.si, false);
    this.floor = new Float32Array(Math.ceil(this.hop/4));
    this.power = new Float32Array(Math.ceil(fs*0.7));
    this.reset();
  }
  reset() {
    this.n = 0; this.used = 0; this.recent = 0; this.pending = []; this.skip = 0;
    this.power.fill(0);
  }
  get busy() { return this.pending.length > 0; }
  feed(x) {
    for (let i = 0; i < x.length;) {
      const take = Math.min(this.size - this.used, x.length - i);
      this.block.set(x.subarray(i, i+take), this.used);
      i += take; this.n += take; this.used += take;
      if (this.used === this.size) {
        this._scan(this.n - this.size);
        this.block.copyWithin(0, this.hop); this.used -= this.hop;
      }
    }
  }
  // Overlap-save correlation: only the first hop lags use a complete sweep.
  _scan(from) {
    const {re, im, sr, si, fs, power, floor, hop} = this;
    re.set(this.block); im.fill(0); this.fft(re, im, false);
    for (let i = 0; i < re.length; i++) {
      const r = re[i], v = im[i];
      re[i] = r*sr[i] + v*si[i]; im[i] = v*sr[i] - r*si[i];
    }
    this.fft(re, im, true);
    let peak = 0;
    for (let i = 0; i < hop; i++) {
      re[i] = re[i]**2 + im[i]**2;
      peak = Math.max(peak, re[i]);
      if (!(i%4)) floor[i/4] = re[i];
    }
    // For random noise, matched-filter energy is exponentially distributed.
    this.recent = Math.max(this.recent * Math.exp(-hop / (0.060*fs)), peak);
    const noise = Math.max(1e-10, this.recent / 100, floor.sort()[floor.length >> 1] / Math.LN2);
    const pilot = Math.round(0.076*fs), r = Math.round(fs*0.00010);
    for (let i = 0; i < hop; i++) {
      const t = from+i, v = power[t % power.length] = re[i] / noise;
      if (t < this.skip + pilot || v < 5) continue;
      const prev = this.pending[this.pending.length-1];
      if (prev !== undefined && t-pilot < prev + Math.round(fs*0.020)) continue;
      const first = this._peak(t-pilot, r);
      if (!this._focused(t-pilot, first)) continue;
      if (first >= 5 && first + v >= 23 && first >= 0.20*v && v >= 0.20*first) {
        this.pending.push(t-pilot);
      }
    }
    // Keep more than one possible start: a spurious match 76 ms early
    // must not mask the real pair. Candidates are at least 20 ms apart.
    if (this.busy && from + hop > this.pending[0] + 0.502*fs) {
      this.anchor = this.pending.shift();
      const hit = this._header();
      if (hit) {
        this.skip = hit.at; this.pending.length = 0;
        this.found(hit);
      }
    }
  }
  // A matched 3.6 kHz sweep collapses to a sharp peak about 0.3 ms
  // wide. Other chirp rates can give a high, broad plateau instead.
  _focused(t, v) {
    // Check for a dip on each side. A reflection may raise one sample.
    const p = this.power, n = p.length, d = Math.round(this.fs*0.00015);
    const left = t < 3*d ? 0 : Math.min(p[(t-2*d)%n], p[(t-3*d)%n]);
    const right = Math.min(p[(t+2*d)%n], p[(t+3*d)%n]);
    return Math.max(left,right) < 0.60*v;
  }
  _peak(t, r) {
    const p = this.power, n = p.length;
    let v = 0;
    for (let i = Math.max(0, t-r); i <= t+r; i++) v = Math.max(v, p[i%n]);
    return v;
  }

  _header() {
    const {fs, power, anchor} = this, pilot = Math.round(0.076*fs);
    const score = new Float32Array(280), times = new Float64Array(280), top = new Float32Array(280);
    const q = new Float32Array(68);
    // Each arrival votes for codewords with three or more consistent
    // pulse positions. The strongest matching path supplies the timing.
    for (let t = Math.max(0,anchor - Math.round(0.020*fs)); t <= anchor + 0.020*fs; t++) {
      const a = power[t % power.length];
      if (a < 4 || a < this._peak(t, 5) || !this._focused(t,a)) continue;
      const b = this._peak(t+pilot, Math.round(fs*0.00010));
      if (b < 4 || a+b < 14 || Math.min(a,b) < 0.20*Math.max(a,b)) continue;
      for (let j = 0; j < q.length; j++) {
        const delay = 0.156 + Math.floor(j/17)*0.1 + (j%17)*0.0015;
        q[j] = Math.min(100, this._peak(t + Math.round(fs*delay), Math.round(fs*0.00016)));
      }
      for (let i = 0; i < score.length; i++) {
        const p = LongSync.positions(i);
        let v = Math.min(40, a+b), hits = 0;
        for (let j = 0; j < 4; j++) {
          const h = q[j*17+p[j]]; v += h;
          if (h > 5) hits++;
        }
        if (hits >= 3) {
          score[i] += v;
          if (top[i] < v) { top[i] = v; times[i] = t; }
        }
      }
    }
    let best = 0, second = 0, id = 0;
    for (let i = 0; i < score.length; i++) {
      if (score[i] > best) { second = best; best = score[i]; id = i; }
      else second = Math.max(second, score[i]);
    }
    if (best < 50 || best - second < 5) return null;
    return { length: (id >> 1)+1, copies: id%2 ? 4 : 2, at: times[id] + LongSync.samples(fs) };
  }
}
if (typeof module !== 'undefined') module.exports = LongSync;
