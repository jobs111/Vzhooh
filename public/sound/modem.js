// modem.js — bytes <-> sound. Half-duplex. Two engines behind one interface:
//   air.js   Undertone's own link: the sweep speeds CHIRP6–9 (chirp.js), SILENT, FAST, TURBO and the many-tone gears
//            W16, W32, W64, C32, C64, C96, S96 (see air.js), in two bands:
//              LOW   17.1–18.6 kHz. Phone speakers and microphones are far stronger here, so it reaches further.
//                    Young ears can hear it faintly at full volume.
//              HIGH  18.9–20.4 kHz. Inaudible to people; shorter reach.
//              AUD   4.06–5.56 kHz. Clearly audible: a backup for when both of the others are jammed, off unless
//                    the user allows it. A jammer would then have to be loud enough for everyone to hear and find.
//            A phone sends in the band it chooses (jam.js). Every receiver decodes all bands and all speeds.
//   ggwave   ULTRASOUND_FAST / FASTEST, fixed at 15–19.45 kHz. This spans parts of both Strong and Quiet.
// Usage: const m = new Modem(); await m.start(); m.onFrame = bytes => ...; await m.send(bytes, 'FAST');

// The bundled ggwave decoder only reports complete frames. Its marker tests can miss
// a packet in a room with deep notches, or keep waiting for a lost end marker through
// subsequent packets. Track the ultrasonic symbols independently. This gives
// carrier sense during reception and a second chance at the exact same waveform.
class UltrasoundRx {
  // ggwave uses a 48 kHz clock. The two markers take 16 blocks each. The length
  // (+ two parity bytes) and each three payload/parity bytes take six blocks
  // at FAST, or three at FASTEST. Both use the same markers and parity.
  static parity(n) { return n < 4 ? 2 : Math.max(4, 2 * Math.floor(n / 5)); }
  static blocks(n, fast = false) { return 32 + (fast ? 3 : 6) * (1 + Math.ceil((n + this.parity(n)) / 3)); }
  constructor(fs, start, finish, valid = () => true) {
    this.start = start; this.finish = finish; this.valid = valid;
    this.re = new Float32Array(1024); this.im = new Float32Array(1024);
    this.powers = Array.from({length: 3}, () => new Float32Array(32));
    this.marker = Array.from({length: 4}, () => new Float32Array(64));
    // Only the ultrasonic bins, indexed in blocks relative to the captured marker.
    this.bins = new Float32Array(448 * 192);
    this.step = fs / 48000;
    if (fs !== 48000) {
      this.input = new Float32Array(1040);
      // Short windowed-sinc resampler. Linear interpolation attenuates the top
      // of the band and creates strong image tones at 44.1 kHz.
      this.taps = Array.from({length: 128}, (_, phase) => Float32Array.from({length: 16}, (_, j) => {
        const x = j - 7 - phase / 128, a = Math.PI * x * Math.min(1, 1 / this.step);
        return (a ? Math.sin(a) / a : 1) * (0.5 + 0.5 * Math.cos(Math.PI * x / 8));
      }));
    }
    this.reset();
  }
  reset() {
    this.pos = 0; this.at = 8; this.n = 0; this.first = this.last = this.probeAt = -100; this.hits = 0;
    this.busy = false; this.hold = 0; this.delivered = -100;
    if (this.input) this.input.fill(0);
    for (const p of this.powers) p.fill(0);
    for (const p of this.marker) p.fill(0);
  }
  feed(samples) {
    for (let i = 0; i < samples.length; i += 1024) {
      const chunk = samples.subarray(i, i + 1024);
      if (this.input) {
        const x = this.input; x.set(chunk, 16);
        for (; this.at < chunk.length + 8; this.at += this.step) {
          const k = Math.floor(this.at), h = this.taps[Math.floor((this.at - k) * 128)];
          let v = 0; for (let j = 0; j < 16; j++) v += x[k - 7 + j] * h[j];
          this.re[this.pos++] = v;
          if (this.pos === 1024) this._block();
        }
        this.at -= chunk.length; x.copyWithin(0, chunk.length, chunk.length + 16);
      } else {
        const n = Math.min(1024 - this.pos, chunk.length);
        this.re.set(chunk.subarray(0, n), this.pos); this.pos += n;
        if (this.pos === 1024) this._block();
        if (n < chunk.length) { this.re.set(chunk.subarray(n)); this.pos = chunk.length - n; }
      }
    }
  }
  _block() {
    // Both decoders need the same 48 kHz clock. Present the original
    // samples to ggwave before this buffer is reused for an in-place FFT.
    this.onBlock?.(this.re);
    this.pos = 0; const n = ++this.n;
    if (n < this.hold) return;
    this.im.fill(0); Air._fft(this.re, this.im, false);
    // For a repeat with a verified timing header the copy boundaries are
    // known. A faint or missing ggwave marker need not erase the payload.
    if (this.timed) { this._capture(n-1); return; }
    // The leading marker has 16 alternating tones across 32 bins from 15 kHz.
    // Compare each to its unused neighbour. A single loud tone cannot win.
    const p = this.powers[n % 3];
    for (let i = 0; i < 32; i++) p[i] = this.re[320+i] ** 2 + this.im[320+i] ** 2;
    let wins = 0, losses = 0, score = 0;
    const [a,b,c] = this.powers;
    for (let i = 0; i < 16; i++) {
      const k = 2*i + (i&1), j = k^1, x = a[k]+b[k]+c[k], y = a[j]+b[j]+c[j];
      if (x > 2.3*y) wins++; else if (y > 2.3*x) losses++;
      score += (x-y)/(x+y+1e-10);
    }
    // In stationary rooms a weak marker can be integrated coherently.
    // Keep the shorter power detector above for motion and clock error.
    const m = this.marker[n % 4];
    m.set(this.re.subarray(320,352)); m.set(this.im.subarray(320,352),32);
    const [u,v,w,z] = this.marker;
    let hits = 0, margin = 0;
    for (let i = 0; i < 16; i++) {
      const k = 2*i + (i&1), j = k^1;
      const x = (u[k]+v[k]+w[k]+z[k])**2 + (u[k+32]+v[k+32]+w[k+32]+z[k+32])**2;
      const y = (u[j]+v[j]+w[j]+z[j])**2 + (u[j+32]+v[j+32]+w[j+32]+z[j+32])**2;
      if (x > 3*y) hits++;
      margin += (x-y)/(x+y+1e-10);
    }
    if ((wins >= 9 && score > 5) || (hits >= 10 && margin > 6)) {
      if (this.busy && n - this.first < 19) this.last = n;
      else {
        if (n - this.probeAt > 3) this.hits = 0;
        if (!this.hits) this.probe = n;
        this.probeAt = n;
        if (++this.hits >= 4) {
          // A fresh marker wins over a corrupted length or missing trailer.
          if (this.busy) this._done(null, this.normal || this.quick);
          this.first = this.probe; this.last = n; this.lock = n - this.first;
          this.quick = this.normal = null; this.hold = this.hits = this.endHits = this.silent = 0;
          this.busy = true; this.start();
        }
      }
    }
    if (!this.busy) return;
    const k = n - this.first;
    this._capture(k);
    if (k < 25) return;
    // No speed bit on this wire. Try the short symbol timing at its predicted
    // end, then the long one. The inverse marker distinguishes a lost FASTEST
    // frame from the middle of a FAST frame.
    if (k === 25) {
      this.quick = this._header(true); this.normal = this._header(false);
      if (this.quick && this.normal && this.quick.len !== this.normal.len) {
        if (this.quick.q > this.normal.q) this.normal = null; else this.quick = null;
      }
    }
    if (losses >= 9 && score < -5) {
      if (k - this.tailAt > 3 || !this.endHits) { this.tail = k; this.endHits = 0; }
      this.tailAt = k; this.endHits++;
    }
    // A damaged header must not count as lost if WASM can still recover it
    // at the trailer. The next marker or the longest legal packet bounds the wait.
    if (k > UltrasoundRx.blocks(140)+4 || (this.endHits >= 4 && k - this.tail >= 18)
        || (this.silent >= 24 && (!this.normal || k > this.normal.end))) {
      return this._done(null, this.normal || this.quick);
    }
    if (this.quick && k === this.quick.end) {
      const trailer = this.endHits >= 3 && this.tail <= k-12 && this.tail >= k-19;
      if (!this.normal || trailer || this._shortSymbols(this.quick)) {
        const result = this._decode(this.quick);
        if (result || trailer) return this._done(result, this.quick);
      }
      if (this.normal) this.quick = null;
    }
    if (this.normal && k === this.normal.end) {
      const result = this._decode(this.normal);
      if (result || this.endHits >= 3) this._done(result, this.normal);
    }
  }
  _capture(k) {
    // Align the phase of consecutive repeats before summing. Even 500 ppm
    // of Doppler shift rotates a 17 kHz tone by ~65 degrees per block.
    const bins = this.bins, base = k*192;
    let cr = 1, ci = 0;
    if (k > this.lock) {
      let re = 0, im = 0;
      for (let i = 0; i < 96; i++) {
        const x = this.re[320+i], y = this.im[320+i], a = bins[base-192+i], b = bins[base-96+i];
        re += x*a + y*b; im += x*b - y*a;
      }
      const mag = Math.hypot(re,im);
      if (mag > 1e-12) { cr = re/mag; ci = im/mag; }
    }
    let energy = 0;
    for (let i = 0; i < 96; i++) {
      const x = this.re[320+i], y = this.im[320+i];
      bins[base+i] = cr*x - ci*y; bins[base+96+i] = ci*x + cr*y;
      energy += x*x + y*y;
    }
    this.silent = energy < 1e-12 ? this.silent + 1 : 0;
  }
  // If the end marker was lost, count changes between the two halves of each
  // six-block symbol. A FAST symbol repeats its three bytes in both halves.
  _shortSymbols({h, len}) {
    const pairs = Math.min(5, Math.floor((1 + Math.ceil((len + UltrasoundRx.parity(len))/3))/2));
    const {bytes, confidence} = this._read(h, pairs*6, true);
    let changes = 0;
    for (let j = 0; j < bytes.length; j += 6) for (let i = j; i < j+3; i++) {
      if (bytes[i] !== bytes[i+3] && Math.min(confidence[i], confidence[i+3]) > 0.3) changes++;
    }
    return changes > pairs*1.5;
  }
  _header(fast) {
    // Locate the header from the falling edge of the marker. Try both sides
    // when an echo smears that edge.
    let best = 0, candidate = null;
    for (const d of [0,1,-1,2,-2]) {
      const h = this.last - this.first + d;
      if (h < this.lock || h > 20) continue;
      const {bytes, confidence} = this._read(h, 3, fast);
      const head = RS.decode(bytes, 2);
      if (!head || !head[0] || head[0] > 140) continue;
      const check = RS.encode(head, 2);
      const q = confidence.reduce((s,v,i) => s + (check[i] === bytes[i] ? v : -v), 0);
      if (q > best) {
        best = q; candidate = { fast, h, q, len: head[0], end: h + UltrasoundRx.blocks(head[0],fast) - 16 };
      }
    }
    return candidate;
  }
  _decode({fast, h, len}) {
    const ec = UltrasoundRx.parity(len);
    // If the main window failed, also integrate the symbol shoulders.
    for (const wide of [false,true]) for (const d of [0,1,-1]) {
      const {bytes, confidence} = this._read(h + (fast ? 3 : 6) + d, len + ec, fast, null, wide);
      const result = this._correct(bytes, confidence, ec);
      if (result) return result;
    }
    return null;
  }
  _correct(bytes, confidence, ec) {
    // Silence maps to all zero decisions, itself an RS codeword.
    const margin = confidence.reduce((s,v) => s+v, 0) / bytes.length;
    if (margin < 0.25) return null;
    let data = RS.decode(bytes, ec);
    if (data && !this.valid(data)) data = null;
    if (!data && ec >= 8) {
      // Erase uncertain bytes, leaving parity in reserve for unknown errors.
      const weak = Array.from(bytes.keys()).sort((a,b) => confidence[a]-confidence[b]);
      for (let s = 2; s <= ec - 6 && !data; s += 4) {
        data = RS.decode(bytes, ec, weak.slice(0,s));
        if (data && !this.valid(data)) data = null;
      }
    }
    if (data) {
      const code = RS.encode(data, ec);
      const fixed = code.reduce((n,b,i) => n + (b !== bytes[i]), 0);
      // Keep both tone separation and spare correction capacity for a speed increase.
      return {data, quality: margin * Math.max(0,1 - 2*fixed/ec)};
    }
    return null;
  }
  _done(result, header) {
    this.busy = false; this.hits = 0; this.hold = this.n + 4;
    this.finish(result?.data, header?.len || 0, !!header?.fast, result?.quality || 0);
  }
  // Each byte uses two groups of 16 tones, low nibble first. Integrate across
  // repeats, avoiding the fades and echoes at the symbol boundaries.
  _read(start, size, fast, scores = null, wide = false) {
    const step = fast ? 3 : 6, width = wide ? step : fast ? 2 : 4, offset = (step-width)>>1;
    const bytes = new Uint8Array(size), confidence = new Float32Array(size).fill(1), bins = this.bins;
    for (let i = 0; i < size*2; i++) {
      const base = (start + offset + step*Math.floor(i/6))*192 + (i%6)*16;
      let best = 0, next = 0, value = 0;
      for (let b = 0; b < 16; b++) {
        let r = 0, im = 0, energy = 0;
        for (let j = base+b; j < base+b+width*192; j += 192) {
          const x = bins[j], y = bins[j+96];
          r += x; im += y; energy += x*x + y*y;
        }
        const p = r*r + im*im + energy;
        if (scores) scores[16*i+b] = p;
        if (p > best) { next = best; best = p; value = b; }
        else if (p > next) next = p;
      }
      bytes[i>>1] |= value << (4*(i&1));
      confidence[i>>1] = Math.min(confidence[i>>1], (best-next)/(best+1e-15));
    }
    return {bytes, confidence};
  }
}

// Same ggwave FAST/FASTEST wire format. The receivers measure tone *power*.
// Choose the otherwise arbitrary carrier phases to limit speaker excursion
// and the low difference tones a nonlinear speaker generates from the comb.
class UltrasoundTx {
  // Fixed phases in radians. Minimize mean((|sum exp(i*(k*t+phase))|²-16)²)
  // over one period for each of the two alternating 16-tone markers.
  static phases = [
    [0.901321,5.817661,2.500746,4.988757,6.046592,4.580508,1.788327,3.118530,
     4.162461,0.819655,5.699698,5.153180,6.183207,1.682594,0.804186,0.158428],
    [1.800714,5.668749,0.673454,1.381894,3.882958,5.324646,2.330204,1.463286,
     0.428235,4.234325,5.646347,6.168468,5.635003,0.765697,5.203005,2.066766]
  ];
  static sine = Float64Array.from({length:1024}, (_,i) => Math.sin(2*Math.PI*i/1024));
  // Search one period of the complex envelope (the common carrier cancels).
  // Penalize both large peaks and envelope ripple. Deterministic so repeated
  // copies can still be aligned and added before decoding.
  static select(bins) {
    const sin = this.sine, phase = new Uint16Array(6), best = new Float64Array(6);
    let state = 71, score = Infinity;
    for (let trial = 0; trial < 24; trial++) {
      for (let j = 0; j < 6; j++) {
        state = (Math.imul(state,1664525)+1013904223) >>> 0;
        phase[j] = state >>> 22;
      }
      let peak = 0, ripple = 0;
      for (let i = 0; i < 1024; i += 4) {
        let re = 0, im = 0;
        for (let j = 0; j < 6; j++) {
          const k = phase[j] + bins[j]*i;
          re += sin[(k+256)&1023]; im += sin[k&1023];
        }
        const power = re*re + im*im;
        peak = Math.max(peak,power);
        ripple += (power-6)**2;
      }
      const cost = peak + ripple/256;
      if (cost < score) {
        score = cost;
        for (let j = 0; j < 6; j++) best[j] = phase[j]*2*Math.PI/1024;
      }
    }
    return best;
  }
  static encode(bytes, fs, fast, gain, repeated = false) {
    const step = fast ? 3 : 6, block = 1024*fs/48000;
    const blocks = UltrasoundRx.blocks(bytes.length,fast);
    const wave = new Float32Array(Math.round(blocks*block));
    function symbol(at, width, bins, phases) {
      const start = Math.round(at*block), end = Math.round((at+width)*block);
      const marker = bins.length === 16;
      // Lightly ease the 15–16.5 kHz markers and the lowest data lane.
      // Long-range repetitions retain full amplitude on every carrier.
      // Hold phase across all FFT blocks in this symbol. Synthesize at
      // the device clock directly, including the fractional blocks at 44.1 kHz.
      for (let j = 0; j < bins.length; j++) {
        const w = 2*Math.PI*bins[j]/block, c = 2*Math.cos(w);
        const weight = !repeated && !marker && j === 0 ? 0.84 : 1;
        let a = weight*Math.sin(phases[j]-w), b = weight*Math.sin(phases[j]);
        for (let i = start; i < end; i++) {
          wave[i] += b;
          const next = c*b-a; a = b; b = next;
        }
      }
      const scale = (!repeated && marker ? 0.8 : 1)*gain/bins.length;
      const fade = Math.round((end-start)*0.15);
      for (let i = start; i < end; i++) {
        const d = Math.min(i-start,end-1-i);
        wave[i] *= scale * (d < fade ? 0.5-0.5*Math.cos(Math.PI*d/fade) : 1);
      }
    }
    for (let tail = 0; tail <= 1; tail++) {
      const bins = Array.from({length:16}, (_,i) => 320+2*i+((i&1)^tail));
      symbol(tail ? blocks-16 : 0, 16, bins, this.phases[tail]);
    }
    const head = RS.encode(Uint8Array.of(bytes.length), 2);
    const data = RS.encode(bytes, UltrasoundRx.parity(bytes.length));
    const bins = new Uint16Array(6);
    for (let at = 16, offset = -3; offset < data.length; at += step, offset += 3) {
      for (let i = 0; i < 6; i++) {
        const b = offset < 0 ? head[i>>1] : data[offset+(i>>1)] || 0;
        bins[i] = 320 + 16*i + ((b >> (4*(i&1))) & 15);
      }
      symbol(at, step, bins, this.select(bins));
    }
    return wave;
  }
}

// A preamble announces the length and repeat count once. Each copy is
// independently decodable. When none passes CRC we also try phase-aligned
// addition and the sum of the per-tone evidence (robust to changing phase).
class RepeatRx {
  static GAP = 0.25;
  constructor(fs, { length, copies, at }, valid) {
    this.length = length; this.copies = copies;
    this.fs = fs; this.index = 0;
    this.stride = (UltrasoundRx.blocks(length) * 1024 / 48000 + RepeatRx.GAP) * fs;
    this.first = Math.round(at - 0.08*fs);
    this.samples = new Float32Array(Math.round(this.stride - (RepeatRx.GAP - 0.20)*fs));
    this.valid = bytes => bytes.length === length && valid(bytes);
    this.result = null;
  }
  accept(bytes, info) {
    if (!this.result && this.valid(bytes)) this.result = { bytes, ...info, combined: false, used: 1 };
  }
  // Keep just one window of native samples. Never write it to the disk or network.
  feed(x, at) {
    const start = this.first + Math.round(this.index*this.stride), offset = at - start;
    const i = Math.max(0, -offset), end = Math.min(x.length, this.samples.length - offset);
    if (!this.result && i < end) this.samples.set(x.subarray(i, end), i+offset);
    if (offset + x.length < this.samples.length) return false;
    this.index++;
    if (!this.result) this._tryCopy();
    this.samples.fill(0);
    return this.index >= this.copies;
  }
  _tryCopy() {
    if (!this.rx) {
      this.rx = new UltrasoundRx(this.fs, null, null, this.valid);
      this.rx.timed = true;
      this.combiner = new WaveCombiner(this.fs);
      this.ec = UltrasoundRx.parity(this.length);
      this.size = this.length + this.ec;
      this.evidence = new Float32Array(this.size*32);
    }
    const rx = this.rx, load = x => {
      rx.reset(); rx.lock = 0; rx.feed(x);
      // 80 ms of lead-in, 16 blocks of marker and six length blocks.
      const h = {fast:false, h:20, len:this.length};
      const data = rx._decode(h);
      if (data || !this._suppressTones()) return data;
      return rx._decode(h);
    };
    const single = load(this.samples);
    if (single) return this.accept(single.data, { quality:single.quality, timed:true });
    // Retain evidence from all sixteen possible tones per nibble, including
    // runners-up. Normalize within each group so one loud click can't dominate.
    const scores = new Float32Array(this.evidence.length);
    rx._read(26, this.size, false, scores);
    for (let i = 0; i < scores.length; i += 16) {
      let total = 1e-20;
      for (let j = i; j < i+16; j++) total += scores[j];
      for (let j = i; j < i+16; j++) this.evidence[j] += scores[j]/total;
    }
    const wave = this.combiner.add(this.samples);
    if (this.index === 1) return;
    const coherent = wave && load(wave);
    const decoded = coherent || this._soft();
    if (decoded) this.result = { bytes:decoded.data, quality:decoded.quality, combined:true,
      used:this.index, method:coherent ? 'coherent' : 'soft' };
  }
  // After a failed CRC, measure persistent interference on the actual
  // payload. Each coded tone normally appears in about one symbol in 16.
  // The median over time mostly sees the noise, even for a strong signal.
  // Downweight outliers, retaining the other bins and the original audio.
  _suppressTones() {
    const bins = this.rx.bins, count = Math.ceil(this.size/3)*6;
    const power = new Float32Array(96), values = new Float32Array(count);
    for (let i = 0; i < 96; i++) {
      for (let k = 0, j = 26*192+i; k < count; k++, j += 192)
        values[k] = bins[j]**2 + bins[j+96]**2;
      power[i] = values.sort()[count>>1];
    }
    const floor = Math.max(1e-20, power.slice().sort()[48]);
    let changed = false;
    for (let i = 0; i < 96; i++) {
      if (power[i] < 8*floor) continue;
      const scale = Math.sqrt(floor / power[i]);
      for (let k = 0, j = 25*192+i; k < count+2; k++, j += 192) {
        bins[j] *= scale; bins[j+96] *= scale;
      }
      changed = true;
    }
    return changed;
  }
  _soft() {
    const bytes = new Uint8Array(this.size), confidence = new Float32Array(this.size).fill(1);
    for (let i = 0; i < this.size*2; i++) {
      let best = 0, next = 0, value = 0;
      for (let j = 0; j < 16; j++) {
        const p = this.evidence[16*i+j];
        if (p > best) { next = best; best = p; value = j; }
        else if (p > next) next = p;
      }
      bytes[i>>1] |= value << (4*(i&1));
      confidence[i>>1] = Math.min(confidence[i>>1], (best-next)/(best+1e-15));
    }
    return this.rx._correct(bytes, confidence, this.ec);
  }
}

// The upper voice of this short bell pattern carries a C32 frame, including
// its synchronization sweeps, timing references and error correction. The
// lower notes stay clear of the receiver passband. No ultrasonic layer.
class Ringtone {
  static encode(air, bytes, volume) {
    if (air.F0 !== Modem.BANDS.AUD) throw Error('Ringtone needs the audible band');
    const fs = air.fs, x = air.encode(bytes, 'C32', 1);
    // Each three-symbol beat lasts 170 ms. Key the high, percussive voice
    // gently to the same pulse. Keep a nonzero floor across every symbol.
    const beat = 3 * (Air.WAVE.ta + Air.WAVE.tg);
    const end = x.length/fs;
    const notes = new Float32Array(x.length);
    const header = Air.mode('C32');
    const tonesAt = 2 * air.TC + 8 * (header.ta + header.tg);
    function bell(start, hz, level, decay) {
      const first = Math.round(start*fs), last = Math.min(x.length, first+Math.ceil(1.4*fs));
      const step = 2*Math.PI*hz/fs;
      for (let i = first; i < last; i++) {
        const j = i-first, t = j/fs, p = j*step;
        const attack = 1-Math.exp(-t*290), body = Math.exp(-t/decay);
        const harmonics = 0.29*Math.sin(2.003*p)+0.11*Math.sin(3.01*p);
        const release = Math.min(1,(last-1-i)/(.025*fs));
        notes[i] += level*attack*release*body*(Math.sin(p)+body*harmonics);
      }
    }
    // Original four-beat motif, with a quieter answering phrase for long
    // packets. Its first cadence fits even the shortest control frame.
    const phrase = [659.26, 987.77, 830.61, 739.99, 554.37, 739.99, 830.61, 659.26];
    const rhythm = [0,1,2,4,6,7,8,10];
    for (let bar = 0; bar*12*beat < end; bar++) {
      for (let k = 0; k < rhythm.length; k++) {
        const t = (bar*12+rhythm[k])*beat;
        if (t > end-0.12) break;
        bell(t, phrase[k], [1,.81,.9,.76,.85,.72,.79,.7][k], k%4===3 ? .29 : .19);
        if (k%2 === 0) bell(t, k < 4 ? 329.63 : 277.18, .48, .28);
      }
    }
    let peak = 1e-6;
    for (const v of notes) peak = Math.max(peak,Math.abs(v));
    const gain = 0.69/peak;
    for (let i = 0; i < x.length; i++) {
      const t = i/fs, d = Math.min(1,t/.004,(x.length-1-i)/(.095*fs));
      const env = 0.5-0.5*Math.cos(Math.PI*d);
      // The single-tone introduction sounds louder than the multitone
      // body. Bring the texture in smoothly over the first timing reference.
      const blend = Math.min(1, Math.max(0, (t-tonesAt)/0.018));
      const shimmer = (0.15+0.085*blend)*(1+0.09*Math.cos(2*Math.PI*t/beat));
      x[i] = volume*(gain*env*notes[i] + shimmer*x[i]);
    }
    // Remove synthesis transients outside the audible arrangement. Discard
    // only the symmetric FIR delay to preserve the original C32 slot time.
    const filtered = Air.bandLimit(x, fs, 80, 6100, volume);
    const pad = (filtered.length - x.length)/2;
    return filtered.subarray(pad, pad+x.length);
  }
}

class Modem {
  static micHelp(err) {
    if (globalThis.isSecureContext === false)
      return 'Open Undertone directly over HTTPS or on localhost to use the microphone.';
    const allow = 'Allow the microphone for this site in your browser.' +
      (/Android/i.test(globalThis.navigator?.userAgent || '') ?
        ' On Android, turn on Microphone access and check Settings → Apps → your browser → Permissions → Microphone.' : '');
    switch (err?.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Microphone access blocked. ' + allow + ' If you opened a link inside another app, try your browser directly.';
      case 'NotFoundError':
        return 'No microphone found. Connect a microphone or choose an available input, then try again.';
      case 'NotReadableError':
        return 'The microphone is unavailable. Close other apps or tabs using it and try again.';
      case 'TimeoutError':
        return 'Timed out ' + (err.stage || 'starting audio') + '. ' +
          (err.stage === 'waiting for microphone access' ? allow + ' ' : '') + 'Keep this tab visible and try again.';
      case 'AbortError':
        return 'Audio was interrupted. Keep this tab visible and try again.';
      default:
        return 'Audio unavailable. Open this page directly in a current browser and try again.';
    }
  }
  static AIR = ['CHIRP9', 'CHIRP8', 'CHIRP7', 'CHIRP6', 'SILENT', 'FAST', 'TURBO', 'W16', 'W32', 'W64', 'C32', 'C64', 'C96', 'S96'];
  static BANDS = { LOW: 17062.5, HIGH: 18937.5, AUD: 4062.5 };
  static LOUD = { LOW: 1, HIGH: 1, AUD: 0.35 };     // the audible band is far louder to people (and carries well): less is plenty
  static WAVE = ['W16', 'W32', 'W64', 'C32', 'C64', 'C96', 'S96'];
  constructor() {
    this.onFrame = () => {}; this.onStart = () => {}; this.onLost = () => {};
    this.onLevel = () => {};
    this.validateUltrasound = () => true;  // app can check the wire format and CRC before accepting either decoder
    this.validateCombined = null; // set only with an independent frame checksum
    this.rxClock = 0;
    this.txBusy = false;
    this.level = 0;                   // mic RMS, 0..1
    this.protocol = 'AUTO';           // AUTO | SILENT | FAST | TURBO | ULTRASOUND
    this.volume = 100;                // 0..100, upper limit on playback amplitude
    this.muteUntil = 0;
    this.started = false;
    this.capture = '';                // 'worklet' or 'script', once started
    this.airs = {};                   // one receiver per band
    this.band = 'LOW';                // the band this phone sends in when the caller names none
    const J = typeof JamWatch !== 'undefined' ? JamWatch : require('./jam.js').JamWatch;
    this.jam = {}; for (const b of Object.keys(Modem.BANDS)) this.jam[b] = new J(b === 'AUD' ? 1e-5 : 1e-6);
    this.onJam = () => {};            // (band, jammed) when a band becomes jammed or clear
  }

  // AUTO: the caller says whether a frame must be robust (control frames, repeats) or may be fast (first try of data)
  modeFor(robust) { return this.protocol === 'AUTO' ? 'CHIRP7' : this.protocol; }
  isAir(mode) { return Modem.AIR.includes(mode); }
  isWave(mode) { return Modem.WAVE.includes(mode); }
  _air(band = this.band) {
    // A draft cost estimate may have used a temporary 48 kHz receiver
    // before Web Audio selected the device's native sample rate.
    if (!this.airs[band] || (this.ctx && this.airs[band].fs !== this.ctx.sampleRate)) {
      const a = this.airs[band] = new Air(this.ctx ? this.ctx.sampleRate : 48000, Modem.BANDS[band]);
      a.onFrame = (b, m, info) => {
        const mode = band === 'AUD' && m === 'C32' ? 'RING' : m;
        if (this.protocol !== 'RING' || mode === 'RING') this.onFrame(b, mode, Object.assign(info || {}, { band }));
      };
      // The same ultrasonic tones can look like a bad header to an Air receiver.
      a.onStart = m => { if (!this.ultraBusy || band === 'AUD') this.onStart(m, band); };
      a.onLost = (m, n) => { if (!this.ultraBusy || band === 'AUD') this.onLost(m, n, band); };
    }
    return this.airs[band];
  }
  get ultraBusy() { return this.remote?.ultraBusy ?? !!(this.repeat || this.sync?.busy || this.ultra?.busy); }
  get receiving() { if (this.remote) return this.remote.receiving; return this.ultraBusy || Object.values(this.airs).some(a => a.state !== 'idle' || a.cx.busy); }
  get reading() { if (this.remote) return this.remote.reading; return this.ultraBusy || Object.values(this.airs).some(a => a.cx.reading || (a.state === 'rx' && a.len > 0)); }     // a frame is arriving right now
  // our own echo: for a second after sending, sound in the band is the room ringing, not another phone; frames count as always
  // A jammed band is left out: a jammer that imitates frames must not keep every phone silent.
  get airBusy() { return this.busyIn(this.band); }
  busyIn(band) {
    const bands = this.remote?.bands || this.airs;
    const ring = performance.now() < (this.ringUntil || 0);
    if (this.protocol === 'RING') {
      // Input gating can set the running noise estimate to zero. Tiny
      // residuals after that must not block discovery indefinitely. Always
      // respect a detected packet even below the idle energy threshold.
      const a = bands.AUD;
      return !!a && (a.frameBusy || (!ring && a.busy && a.pw > 1e-8));
    }
    return this.ultraBusy || Object.entries(bands).some(([b, a]) => !this.jam[b].jammed && (a.frameBusy || (!ring && b === band && a.busy)));
  }
  // the last seconds of one band as it arrived, for checking a failed frame (nothing below 15.5 kHz is in it: no voices)
  snapshot(band, seconds) {
    if (!this.worker) return this.airs[band]?.cx.snapshot(seconds) || null;
    const s = this.session;
    if (s.snapshot) return null;
    return new Promise(resolve => {
      const id = s.snapshotID = (s.snapshotID || 0) + 1;
      const timer = setTimeout(() => s.snapshot.finish(null), 2000);
      s.snapshot = { id, finish: samples => { clearTimeout(timer); s.snapshot = null; resolve(samples); } };
      this.worker.postMessage({ type: 'snapshot', band, seconds, id });
    });
  }

  // carrier sense. Our own band: energy or a frame in progress. ULTRASOUND shares the audible range: also wait for a loud room.
  busy(rmsThreshold, band = this.band) { return this.busyIn(band) || (this.protocol === 'ULTRASOUND' && this.level > rmsThreshold); }

  // Permit a real permission prompt, but never hold Turn on indefinitely.
  static START_TIMEOUT_MS = 20000;

  start() {
    if (this.started) return Promise.resolve();
    if (this.session) return this.session.pending;
    const s = this.session = { stage: 'starting audio', generation: 0, queued: 0 };
    const failure = new Promise((_, reject) => { s.reject = reject; });
    s.fail = err => {
      if (this.session !== s) return;
      if (!this.started) return s.reject(err);
      this.stop();
      this.onError?.(err);
    };
    s.timeout = setTimeout(() => s.fail(new DOMException('Microphone startup timed out.', 'TimeoutError')), Modem.START_TIMEOUT_MS);
    s.pending = Promise.race([this._open(s), failure]).then(() => {
      if (this.session !== s) throw new DOMException('Stopped', 'AbortError');
      clearTimeout(s.timeout);
      this.started = true;
    }).catch(err => {
      if (this.session === s) this.stop();
      // DOMException fields can be read-only. Keep the failing step separate.
      throw Object.assign(new Error(err.message || 'Audio startup failed.'), { name: err.name, stage: s.stage });
    });
    return s.pending;
  }

  async _open(s) {
    if (!navigator.mediaDevices?.getUserMedia)
      throw new DOMException('Open over HTTPS or localhost in a browser with microphone support.', 'SecurityError');
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    // Both calls must happen inside the tap. A suspended context must not
    // delay the permission prompt, and permission comes before decoder work.
    await Promise.all([ctx.resume(), this._requestMic(s)]);
    if (this.session !== s) return;
    s.stage = 'preparing the decoder';
    await this._prepareReceiver(s);
    if (this.session !== s) return;
    s.stage = 'waiting for microphone audio';
    await new Promise(resolve => {
      s.firstBlock = () => { s.firstBlock = null; resolve(); };
      this._listen(ctx.createMediaStreamSource(this.stream), s);
    });
  }

  async _requestMic(s) {
    s.stage = 'waiting for microphone access';
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }, video: false
    });
    // The browser prompt can resolve after a timeout, even during a retry.
    if (this.session !== s) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState === 'ended') throw new DOMException('No live microphone.', 'NotReadableError');
    track.onended = () => s.fail(new DOMException('Microphone disconnected.', 'NotReadableError'));
    s.stage = 'starting audio';
  }

  stop() {
    const s = this.session;
    this.session = null;
    this.started = false;
    if (s) {
      clearTimeout(s.timeout);
      clearTimeout(s.fallback);
      s.reject(new DOMException('Stopped', 'AbortError'));
      s.snapshot?.finish(null);
      this._disconnect(s);
    }
    this.cancelSend();
    // Closing an AudioContext can prevent the scheduled "ended" event.
    // Settle the sender now so it can release the queue for the next session.
    this.abortPlayback?.();
    this.worker?.terminate();
    this.worker = this.remote = null;
    this.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    if (this.inst != null && this.inst >= 0) this.gg.free(this.inst);
    // A hung resume() or close() must not hold the UI hostage.
    this.ctx?.close().catch(() => {});
    this.ctx = this.stream = this.inst = this.gg = null;
    this.repeat = this.ultra = this.sync = this.nativeFrame = this.lastPacket = null;
    this.airs = {};
    this.rxClock = this.level = 0;
    this.nextStart = undefined;
    this.capture = '';
  }

  async _initDecoder(s) {
    const gg = await ggwave_factory({ print: () => {}, printErr: () => {} });
    if (s && this.session !== s) return;
    this.gg = gg;
    const p = gg.getDefaultParameters();
    // Both decoders use UltrasoundRx's windowed-sinc conversion.
    p.sampleRateInp = 48000;
    p.sampleRateOut = this.ctx.sampleRate;
    p.soundMarkerThreshold = 4;
    this.inst = gg.init(p);
    if (this.inst < 0) throw Error('Could not start decoder.');
    for (const b of Object.keys(Modem.BANDS)) this._air(b);
  }

  async _prepareReceiver(s) {
    // Keep the local receiver as a compatibility path when worker scripts
    // cannot be loaded. Never run two copies against a live audio stream.
    if (typeof Worker !== 'undefined') {
      try {
        const w = this.worker = new Worker('decoder-worker.js');
        await new Promise((resolve, reject) => {
          let ready = false;
          w.onerror = w.onmessageerror = e => {
            e.preventDefault();
            const err = Error('The audio decoder stopped. Try again.');
            if (ready) s.fail(err); else reject(err);
          };
          w.onmessage = ({ data }) => {
            if (this.session !== s || this.worker !== w) return;
            if (data.type === 'ready') { ready = true; resolve(); }
            else if (data.type === 'failed') reject(Error(data.message));
            else if (data.type === 'snapshot') {
              if (s.snapshot?.id === data.id) s.snapshot.finish(data.samples);
            } else if (data.type === 'block') this._decoded(s, data);
          };
          w.postMessage({ type: 'init', rate: this.ctx.sampleRate, rangeTest: !!this.rangeTest });
        });
        return;
      } catch (_) {
        if (this.session !== s) return;
        this.worker?.terminate();
        this.worker = null;
      }
    }
    await this._initDecoder(s);
  }

  _decoded(s, data) {
    s.queued--;
    if (data.generation !== s.generation) return; // old mode or before local playback
    s.firstBlock?.();
    this.remote = data;
    this.repeat = data.repeat;
    this.level = data.level;
    for (const b of Object.keys(data.jam)) Object.assign(this.jam[b], data.jam[b]);
    this.onLevel(this.level);
    for (const [name, args] of data.events) this[name](...args);
  }

  _disconnect(s) {
    s.source?.disconnect();
    if (s.node) {
      if (s.node.port) { s.node.port.onmessage = null; s.node.port.close(); }
      s.node.onprocessorerror = s.node.onaudioprocess = null;
      s.node.disconnect();
      s.node = null;
    }
    s.sink?.disconnect();
  }

  // Some mobile browsers load the worklet but never call process(). Verify
  // actual blocks (even all-zero ones), then try the legacy input once.
  _listen(src, s) {
    const ctx = this.ctx;
    s.source = src;
    const accept = (samples, start) => {
      if (this.session !== s) return;
      clearTimeout(s.fallback);
      try {
        this._onAudio(samples, start);
        if (!this.worker) s.firstBlock?.();
      } catch (err) { s.fail(err); }
    };
    const legacy = () => {
      if (this.session !== s || this.capture === 'script') return;
      clearTimeout(s.fallback);
      try {
        this._disconnect(s);
        const node = s.node = ctx.createScriptProcessor(1024, 1, 1);
        const sink = s.sink = ctx.createGain();
        sink.gain.value = 0;
        let next;
        node.onaudioprocess = e => {
          const input = e.inputBuffer.getChannelData(0);
          // playbackTime can jitter by a render quantum on Chrome. Only
          // a missing whole callback should cause silence to be inserted.
          const at = Math.round(e.playbackTime * ctx.sampleRate);
          const start = next == null ? at : next + Math.max(0, Math.round((at - next) / input.length)) * input.length;
          next = start + input.length;
          accept(this.worker ? input.slice() : input, start);
        };
        src.connect(node); node.connect(sink); sink.connect(ctx.destination);
        this.capture = 'script';
      } catch (err) { s.fail(err); }
    };
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return legacy();
    s.fallback = setTimeout(legacy, 2500);
    ctx.audioWorklet.addModule('capture.js').then(() => {
      if (this.session !== s || this.capture === 'script') return;
      const node = s.node = new AudioWorkletNode(ctx, 'capture', { numberOfInputs: 1, numberOfOutputs: 0 });
      node.port.onmessage = e => accept(e.data.buf, e.data.start);
      node.onprocessorerror = legacy;
      src.connect(node);
      this.capture = 'worklet';
    }).catch(legacy);
  }

  _resetInput(bands = false) {
    if (this.worker) {
      this.session.generation++;
      this.remote = null;
      this.worker.postMessage({ type: 'reset', bands });
    }
    if (bands) {
      this.airs = {};
      if (this.ctx && !this.worker) for (const b of Object.keys(Modem.BANDS)) this._air(b);
    }
    this.ultra?.reset(); this.sync?.reset(); this.repeat = this.nativeFrame = this.lastPacket = null;
    this.rxClock = 0;
  }
  _packet(frame, info) {
    if (this.repeat) return this.repeat.accept(frame, info);
    // A phone that joins after the training sequence can still read a copy.
    // Collapse exact repeats at the advertised cadence even in that case.
    if (this.validateCombined?.(frame)) {
      const prev = this.lastPacket, at = this.rxClock/this.ctx.sampleRate;
      const period = this.airtime(frame.length, 'ULTRASOUND') + RepeatRx.GAP;
      if (prev && prev.bytes.length === frame.length && at-prev.at <= 3*period+0.20) {
        const delta = at-prev.at, cycles = Math.round(delta/period);
        if (Math.abs(delta-cycles*period) <= 0.20 && frame.every((v,i) => prev.bytes[i] === v)) return;
      }
      this.lastPacket = { bytes:frame.slice(), at };
    }
    this.onFrame(frame, 'ULTRASOUND', info);
  }
  _native(f32) {
    const u = this.ultra;
    const res = this.gg.decode(this.inst, new Int8Array(f32.buffer, f32.byteOffset, f32.byteLength));
    // A late copy can arrive during the end marker. Even the shortest possible
    // separate FASTEST transmission takes 38 blocks, so this cannot swallow a repeat.
    if (res && res.length && u.n - u.delivered > 22) {
      const frame = new Uint8Array(res);  // copy out of wasm memory
      if (this.validateUltrasound(frame)) {
        if (u.busy) this.nativeFrame = frame;
        else { u.delivered = u.n; this._packet(frame, { fast: false, quality: 0 }); }
      }
    }
  }
  _receive(f32) {
    this.rxClock += f32.length;
    if (this.protocol === 'RING') {
      this._air('AUD').feed(f32);
      this._bands(f32.length / this.ctx.sampleRate, this.level * this.level);
      return;
    }
    if (this.validateCombined && typeof LongSync !== 'undefined' && typeof WaveCombiner !== 'undefined') {
      if (!this.sync) this.sync = new LongSync(this.ctx.sampleRate, header => {
        if (header.length < 1 || header.length > 140 || ![2,4].includes(header.copies)) return;
        this.repeat = new RepeatRx(this.ctx.sampleRate, header, b => this.validateCombined(b));
        this.onStart('ULTRASOUND', undefined, header);
      });
      this.sync.feed(f32);
    }
    if (!this.ultra) {
      this.ultra = new UltrasoundRx(this.ctx.sampleRate, () => {
        this.nativeFrame = null;
        if (!this.repeat) this.onStart('ULTRASOUND');
      }, (data, len, fast, quality) => {
        // The two decoders may finish in either order. Prefer the soft decoder
        // when both lock, and give the native decoder a chance on a lost header.
        const frame = data || this.nativeFrame;
        if (frame) {
          this.ultra.delivered = this.ultra.n;
          this._packet(frame, { fast, quality, recovered: !!data && !this.nativeFrame });
        } else if (!this.repeat) this.onLost('ULTRASOUND', len, undefined, { fast });
      }, data => this.validateUltrasound(data));
      this.ultra.onBlock = samples => this._native(samples);
    }
    const u = this.ultra;
    u.feed(f32);
    const group = this.repeat;
    if (group && group.feed(f32, this.sync.n - f32.length)) {
      this.repeat = null;
      u.reset(); u.delivered = 0; this.nativeFrame = null;
      const copies = group.copies;
      if (group.result) {
        const { bytes, ...info } = group.result;
        this._packet(bytes, { ...info, copies, fast:false });
      } else this.onLost('ULTRASOUND', group.length, undefined, { copies });
    }
    for (const a of Object.values(this.airs)) a.feed(f32);
    this._bands(f32.length / this.ctx.sampleRate, this.level * this.level);
  }

  // start = position of the block's first sample on the audio clock. If blocks went missing in between (a busy
  // page, an audio glitch), put silence in their place: the frame being received keeps its timing and loses only
  // the symbols in the gap, which the error correction can replace.
  _onAudio(f32, start) {
    if (this.worker) {
      if (this.txBusy || performance.now() < this.muteUntil) return;
      const s = this.session;
      // Bound outstanding work on overloaded phones. Frame timestamps let
      // the receiver detect dropped samples instead of splicing them.
      if (s.queued >= 48) {
        if (performance.now() - s.lastDispatch > 4000) s.fail(Error('The audio decoder stopped responding.'));
        return;
      }
      s.queued++;
      s.lastDispatch = performance.now();
      this.worker.postMessage({ type: 'block', samples: f32, start, protocol: this.protocol,
        generation: s.generation }, [f32.buffer]);
      return;
    }
    if (start !== undefined) {
      const gap = this.nextStart === undefined ? 0 : start - this.nextStart;
      this.nextStart = start + f32.length;
      if (gap > 0 && !this.txBusy && performance.now() >= this.muteUntil) {
        this.gaps = (this.gaps || 0) + 1;
        if (gap >= this.ctx.sampleRate) this._resetInput();
        else {
          this.level = 0;
          for (let n = gap; n > 0; n -= 1024) this._receive(new Float32Array(Math.min(n, 1024)));
        }
      }
    }
    let s = 0; for (let i = 0; i < f32.length; i++) s += f32[i] * f32[i];
    this.level = Math.sqrt(s / f32.length);
    this.onLevel(this.level);
    if (this.txBusy || performance.now() < this.muteUntil) return;
    this._receive(f32);
  }

  // after every block: the leak rule and the jamming watch
  _bands(dt, tot) {
    const A = this.airs;
    // A strong signal in the Strong band leaks faintly into the Quiet receiver and back (the bands are 300 Hz apart)
    // and looks like faint frames there. The band that is 20 dB quieter than its neighbour is hearing the leak: it
    // stands down. Not when the loud neighbour is jammed: noise is not frames, and the other band must keep working.
    if (A.LOW && A.HIGH) { A.LOW.deaf = A.HIGH.pw > 100 * A.LOW.pw && !this.jam.HIGH.jammed; A.HIGH.deaf = A.LOW.pw > 100 * A.HIGH.pw && !this.jam.LOW.jammed; }
    const done = Object.entries(A).filter(([b, a]) => {
      const reading = (b !== 'AUD' && this.ultraBusy) || a.cx.reading || (a.state === 'rx' && a.len > 0);
      return this.jam[b].push(a.pw, tot, reading, dt, a.cx.sweeping);
    }).map(([b]) => b);
    const nb = { LOW: 'HIGH', HIGH: 'LOW' };
    for (const b of done) if (this.jam[b].settle(nb[b] && done.includes(nb[b]) ? this.jam[nb[b]].level : null)) this.onJam(b, this.jam[b].jammed);
  }

  protocolId(fast = false) {
    return fast ? this.gg.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FASTEST : this.gg.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST;
  }

  // seconds a payload of n bytes takes on air
  airtime(n, mode = this.modeFor(true), fast = false, copies = 1) {
    if (mode === 'RING') return this._air('AUD').airtime(n, 'C32');
    if (this.isAir(mode)) return this._air().airtime(n, mode);
    const seconds = UltrasoundRx.blocks(n, copies === 1 && fast) * 1024 / 48000;
    if (copies === 1) return seconds;
    const fs = this.ctx?.sampleRate || 48000;
    return LongSync.samples(fs)/fs + copies*seconds + (copies-1)*RepeatRx.GAP;
  }

  _waveform(bytes, mode, band = this.band, fast = false, copies = 1) {
    // Fail closed on a stale scheduler task or a request to change bands.
    if (this.protocol === 'RING' && mode !== 'RING') throw Error('Ringtone mode only');
    if (mode === 'RING') {
      if (copies !== 1 || fast) throw Error('Unsupported ringtone speed');
      return Ringtone.encode(this._air('AUD'), bytes, this.volume/100);
    }
    if (mode === 'S96' && (band !== 'LOW' || copies !== 1 || fast || ![84,85,108,109].includes(bytes.length)))
      throw Error('invalid short burst');
    if (this.isAir(mode)) return this._air(band).encode(bytes, mode, this.volume / 100 * (Modem.LOUD[band] || 1));
    if (!bytes.length || bytes.length > 140) throw new Error('ggwave frame must be 1..140 bytes');
    if (![1,2,4].includes(copies)) throw new Error('unsupported repeat count');
    const fs = this.ctx?.sampleRate || 48000;
    const single = UltrasoundTx.encode(bytes, fs, copies === 1 && fast, this.volume/100, copies > 1);
    if (copies === 1) return single;
    // Encode once, including carrier phases. Schedule the whole group as one
    // AudioBuffer so page timers and rendering cannot move the repeat boundaries.
    const header = LongSync.encode(fs, bytes.length, copies, this.volume/100);
    const size = Math.round(UltrasoundRx.blocks(bytes.length)*1024*fs/48000);
    const stride = size + Math.round(RepeatRx.GAP*fs);
    const wave = new Float32Array(header.length + (copies-1)*stride + size);
    wave.set(header);
    for (let i = 0; i < copies; i++) wave.set(single.subarray(0,size),header.length + i*stride);
    return wave;
  }

  // Play a short sample with no Undertone address, keys or user content.
  // A temporary audio context keeps preview independent of mic permission.
  async previewRingtone() {
    if (this.txBusy || this.reading) throw Error('Wait for the current signal to finish.');
    this.txBusy = true;
    let ctx;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      await ctx.resume();
      const demo = new TextEncoder().encode('Undertone ringtone preview');
      const pcm = Ringtone.encode(new Air(ctx.sampleRate, Modem.BANDS.AUD), demo, this.volume/100);
      const node = ctx.createBufferSource();
      node.buffer = ctx.createBuffer(1, pcm.length, ctx.sampleRate);
      node.buffer.getChannelData(0).set(pcm);
      node.connect(ctx.destination);
      await new Promise(resolve => { node.onended = resolve; node.start(); });
    } finally {
      this.muteUntil = performance.now()+250;
      this.txBusy = false;
      if (ctx) await ctx.close();
    }
  }

  // A four-copy range measurement takes about 18 s. Honour Stop immediately.
  cancelSend() {
    if (this.playing) {
      if (this.playback) this.playback.cancelled = true;
      this.playing.stop();
    }
  }
  // Two independent C64 frames, same audio clock and one output buffer.
  // The longer (or only) packet always occupies Strong. Share the original
  // peak limit equally, so enabling a second band cannot raise that limit.
  _dual(bytes, second) {
    const main = this._waveform(bytes, 'C64', 'LOW');
    const high = this._waveform(second, 'C64', 'HIGH');
    if (high.length > main.length) throw Error('second burst exceeds main window');
    for (let i = 0; i < main.length; i++) main[i] = 0.5 * (main[i] + (high[i] || 0));
    return main;
  }
  async send(bytes, mode = this.modeFor(true), band = this.band, fast = false, copies = 1, second = null) {
    if (!this.started) throw new Error('modem not started');
    if (this.txBusy) throw new Error('already sending');
    this.txBusy = true;
    try {
      this._resetInput();
      if (second && (mode !== 'C64' || band !== 'LOW' || copies !== 1)) throw Error('invalid dual burst');
      const f32 = second ? this._dual(bytes, second) : this._waveform(bytes, mode, band, fast, copies);
      const buf = this.ctx.createBuffer(1, f32.length, this.ctx.sampleRate);
      buf.getChannelData(0).set(f32);
      const node = this.ctx.createBufferSource();
      node.buffer = buf; node.connect(this.ctx.destination);
      this.playing = node;
      // Use the audio clock so paused playback cannot advance a progress bar.
      this.playback = { context: this.ctx, start: this.ctx.currentTime, duration: buf.duration, cancelled: false };
      await new Promise((resolve, reject) => {
        this.abortPlayback = () => reject(new DOMException('Audio stopped', 'AbortError'));
        node.onended = resolve;
        node.start();
      });
    } finally {
      this.abortPlayback = null;
      this.playing = this.playback = null;
      this.muteUntil = performance.now() + 250;   // let the room echo die before decoding again
      this.ringUntil = performance.now() + 1200;
      this.txBusy = false;
    }
  }

  // Offline loopback: encode then decode in memory (no speaker/mic). Used by the self-test.
  loopback(bytes, mode = this.modeFor(true), band = this.band, fast = false) {
    if (mode === 'RING') {
      const air = new Air(48000, Modem.BANDS.AUD);
      let found = null;
      air.onFrame = (data, m) => { if (m === 'C32') found = data; };
      air.feed(new Float32Array(12000));
      air.feed(Ringtone.encode(air, bytes, 1));
      air.feed(new Float32Array(24000));
      return found;
    }
    if (this.isAir(mode)) return new Air(48000, Modem.BANDS[band]).loopback(bytes, mode);
    const f32 = UltrasoundTx.encode(bytes, this.ctx?.sampleRate || 48000, fast, 0.1);
    const chunk = 1024; let out = null, native = null;
    const padded = new Float32Array(f32.length + chunk * 12); padded.set(f32, 4 * chunk);
    const backup = new UltrasoundRx(this.ctx?.sampleRate || 48000, () => {}, data => { if (data) out = data; });
    backup.onBlock = part => {
      const r = this.gg.decode(this.inst, new Int8Array(part.buffer, part.byteOffset, part.byteLength));
      if (r && r.length) native = new Uint8Array(r);
    };
    backup.feed(padded);
    return out || native;
  }
}
