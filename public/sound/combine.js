// combine.js — coherent reception of one preamble-delimited burst.
// add() takes equal windows of the SAME waveform (including the guard margins)
// at the local AudioContext rate. A new frame must start with reset(). Only
// the complex envelope of the ultrasound band is retained between calls.
class WaveCombiner {
  constructor(fs) {
    this.step = Math.max(1, Math.floor(fs / 8600));
    this.rate = fs / this.step; // ~9 kHz complex baseband for the 4.5 kHz payload
    this.w = 2 * Math.PI * 17250 / fs;
    // Mix down and low-pass together, evaluating only at decimated positions.
    // A centred symmetric window keeps the original frame timing.
    const half = this.step * 6, cut = 2 * Math.PI * 3400 / fs;
    this.cos = new Float64Array(half + 1);
    this.sin = new Float64Array(half + 1);
    for (let j = 0; j <= half; j++) {
      const a = Math.PI * j / half;
      const win = 0.42 + 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
      const h = 2 * win * (j ? Math.sin(cut*j) / j : cut) / Math.PI;
      this.cos[j] = h * Math.cos(this.w*j);
      this.sin[j] = -h * Math.sin(this.w*j);
    }
    this.up = Array.from({length: this.step}, (_, i) => this._weights(i / this.step));
    this.reset();
  }
  reset() {
    this.count = this.used = 0;
    this.ref = null;
  }
  // Eight-tap windowed sinc on the slowly varying envelope. Direct linear
  // interpolation at the carrier frequency would attenuate near-Nyquist tones.
  _weights(f) {
    return Float64Array.from({length: 8}, (_, j) => {
      const a = Math.PI * (j - 3 - f);
      return a ? Math.sin(a)/a * (0.5 + 0.5 * Math.cos(a/4)) : 1;
    });
  }
  _envelope(x) {
    const n = Math.ceil(x.length / this.step), r = new Float32Array(n), i = new Float32Array(n);
    const { step, cos, sin } = this, h = cos.length - 1;
    const cw = Math.cos(-this.w*step), sw = Math.sin(-this.w*step);
    let c = 1, s = 0;
    for (let k = 0, p = 0; p+h < x.length; k++, p += step) {
      if (p >= h) {
        let a = x[p] * cos[0], b = 0;
        for (let j = 1; j <= h; j++) {
          const u = x[p+j], v = x[p-j];
          a += (u+v) * cos[j]; b += (u-v) * sin[j];
        }
        r[k] = c*a - s*b; i[k] = s*a + c*b;
      }
      const t = c*cw - s*sw; s = s*cw + c*sw; c = t;
    }
    // Equalize gain changes between copies. Limit the influence of brief,
    // loud interference (for example, a click right next to the phone).
    const block = 192, levels = [];
    for (let k = 0; k < n; k += block) {
      const end = Math.min(n, k+block);
      let p = 0;
      for (let j = k; j < end; j++) p += r[j]*r[j] + i[j]*i[j];
      levels.push(Math.sqrt(p / (end-k)));
    }
    const rms = levels.slice().sort((a,b) => a-b)[levels.length >> 1];
    if (!(rms > 1e-12)) return null;
    for (let k = 0; k < n; k += block) {
      const g = 1 / Math.max(rms, levels[k/block]/2), end = Math.min(k+block, n);
      for (let j = k; j < end; j++) { r[j] *= g; i[j] *= g; }
    }
    return {r, i};
  }
  _align(x) {
    const {r, i} = this.ref, a = x.r, b = x.i, n = r.length;
    // The preamble supplies the schedule. Search a little beyond ±200 ppm
    // of relative clock drift, increasing with elapsed time since that lock.
    const span = 2 + Math.ceil((n + this.rate*0.6) * 0.00025 * (this.count-1));
    const score = new Float64Array(2*span+1);
    // Bound work on longer packets by subsampling the correlation search.
    // A local phase estimate spans about 160 ms, just over one FAST symbol.
    const stride = Math.max(1, Math.floor(n / 12000)), block = 1536;
    let best = -1, lag = 0;
    for (let d = -span; d <= span; d++) {
      // Sum local correlation power as well as the coherent correlation.
      // A phase change partway through the packet need not hide its delay.
      let re = 0, im = 0, power = 0;
      for (let k = span; k < n-span; k += block) {
        const end = Math.min(k+block, n-span);
        let u = 0, v = 0;
        for (let j = k; j < end; j += stride) {
          const y = a[j+d], z = b[j+d];
          u += r[j]*y + i[j]*z; v += i[j]*y - r[j]*z;
        }
        re += u; im += v; power += u*u + v*v;
      }
      const q = score[d+span] = power + (re*re + im*im)*block/n;
      if (q > best) { best = q; lag = d; }
    }
    // Sub-sample time shift from the interpolated correlation peak.
    const p = lag+span, l = score[p-1], h = score[p+1];
    const frac = p > 0 && p < 2*span && best > l && best > h ? (h-l)/(2*(2*best-l-h)) : 0;
    const start = Math.floor(lag+frac), taps = this._weights(lag+frac-start);
    const u = new Float32Array(n), v = new Float32Array(n);
    const left = span+4, right = n-span-4;
    let re = 0, im = 0, px = 0, pr = 0;
    for (let k = left; k < right; k++) {
      let m = 0, t = 0;
      for (let j = 0; j < 8; j++) {
        const s = k+start+j-3; m += a[s]*taps[j]; t += b[s]*taps[j];
      }
      u[k] = m; v[k] = t;
      re += r[k]*m + i[k]*t; im += i[k]*m - r[k]*t;
      px += m*m+t*t; pr += r[k]*r[k]+i[k]*i[k];
    }
    // Rotate the residual carrier phase (even one sample is ~130 degrees).
    // Bias each local rotation toward the mean when the whole packet is
    // coherent. Otherwise admit only blocks with strong local agreement.
    const mag = Math.hypot(re,im), corr = mag / Math.sqrt(px*pr + 1e-30);
    let joined = 0;
    for (let k = left; k < right; k += block) {
      const end = Math.min(k+block,right);
      let cr = 0, ci = 0;
      for (let j = k; j < end; j++) {
        cr += r[j]*u[j] + i[j]*v[j]; ci += i[j]*u[j] - r[j]*v[j];
      }
      const local = Math.hypot(cr,ci);
      if (corr < 0.045 && local < 0.09*(end-k)*Math.sqrt(this.used)) continue;
      if (corr > 0.045) {
        const weight = 2*(end-k)/n;
        cr += re*weight; ci += im*weight;
      }
      const norm = Math.hypot(cr,ci) || 1;
      cr /= norm; ci /= norm;
      for (let j = k; j < end; j++) {
        r[j] += cr*u[j] - ci*v[j]; i[j] += ci*u[j] + cr*v[j];
      }
      joined += end-k;
    }
    return joined > 0;
  }
  _synth(length) {
    const y = new Float32Array(length);
    if (!this.ref) return y;
    const {r, i} = this.ref, {step, up} = this;
    // Fixed internal analysis level, independent of input level and copy count.
    const gain = 0.025 / this.used, cw = Math.cos(this.w), sw = Math.sin(this.w);
    let c = Math.cos(3*step*this.w), s = Math.sin(3*step*this.w);
    for (let k = 3, p = 3*step; k+4 < r.length; k++) {
      for (let q = 0; q < step; q++, p++) {
        const taps = up[q];
        let a = 0, b = 0;
        for (let j = 0; j < 8; j++) {
          a += r[k+j-3]*taps[j]; b += i[k+j-3]*taps[j];
        }
        y[p] = (a*c-b*s)*gain;
        const t = c*cw - s*sw; s = s*cw + c*sw; c = t;
      }
    }
    return y;
  }
  add(samples) {
    const x = this._envelope(samples);
    this.count++;
    if (x) {
      if (!this.ref) { this.ref = x; this.used = 1; }
      else if (this._align(x)) this.used++;
      else if (this.used === 1) this.ref = x; // e.g. the first slot was empty
    }
    return this._synth(samples.length);
  }
}
if (typeof module !== 'undefined') module.exports = WaveCombiner;
