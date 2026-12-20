// music.js — A sealed Undertone message in the changing spectrum of an existing recording.
// Only changes the gain of existing components. No synthesizer, modem playback,
// auxiliary audio track, metadata or reference copy of the song at the receiver.
const Song = (() => {
  const fs = 48000, N = 2048, pair = 2*N, columns = 12, repeats = 9, bands = columns*repeats;
  const first = 12, width = 3, stop = first + width*bands; // 281 through 7852 Hz
  const header = 16, code = 0x91, stride = 256, phases = pair/stride;
  const lengths = [76, 100, 148, 244, 436, 820, 1076]; // Seal.SIZES + 52
  const rows = len => Math.ceil(((len+4)*8+6)*2/columns);
  const samples = len => (header + rows(len) + 2)*pair;
  const seconds = len => samples(len)/fs;
  const fft = () => typeof Air !== 'undefined' ? Air : require('./air.js');
  const fec = () => typeof CoherentPSK !== 'undefined' ? CoherentPSK : fft().CoherentPSK;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
  const win = Float64Array.from({length:N}, (_,k) =>
    Math.sin(Math.PI/2*Math.min(1, k/180, (N-1-k)/180))**2);
  // The new low bands complement the original grid. Give a bass-heavy
  // recording a gentle high shelf only where there is little midrange.
  const lift = (k,weak) => (k<columns ? .25 : 1) * weak * .55;
  const flip = k => Math.floor(k/columns)%2 ? 1 : -1;

  // Each allowed ciphertext size has a different synchronization pattern.
  // It is written with exactly the same spectral changes as the message.
  function pattern(len) {
    let x = 0x8df1027b ^ Math.imul(len, 0x9e3779b9);
    return Int8Array.from({length:header*columns}, () => {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      return x < 0 ? -1 : 1;
    });
  }
  // v23.4 parity A, parity B, v23.3, then 1/4, 1/2 or 3/4 of B for
  // tracks that only have space for one full message plus some repair.
  const starts = [0x2000,0x4000,0,0x6000,0x8000,0xa000].flatMap(salt =>
    lengths.map(len => pattern(len+salt)));
  const bodyRows = (len,kind) => kind<3 ? rows(len) : Math.floor(rows(len)*(kind-2)/4);
  const packetSamples = (len,kind) => (header+bodyRows(len,kind)+2)*pair;

  // Each copy is a complete rate-1/2 turbo code. Subsequent copies alternate
  // which parity symbols they carry and put them in different time/frequency
  // slots. The two component trellises end in state zero. Six tail symbols
  // per trellis fit in the space previously used to terminate the old code.
  const turboCode = 0x92;
  const feedback = s => (s ^ (s>>2)) & 1;
  const advance = (s,b) => ((s<<1) & 7) | (b ^ feedback(s));
  const parity = (s,b) => (b ^ s ^ (s>>1)) & 1;
  const nextState = Uint8Array.from({length:16}, (_,i) => advance(i>>1,i&1));
  const paritySign = Int8Array.from({length:16}, (_,i) => 1-2*parity(i>>1,i&1));
  const maps = new Map();
  function layout(len) {
    if (maps.has(len)) return maps.get(len);
    const n=(len+4)*8, count=rows(len)*columns;
    let seed = 0x52cdeb11 ^ n;
    function shuffle(size,step) {
      const p = Uint16Array.from({length:size},(_,i)=>i);
      for (let i=size-1;i>=step;i--) {
        seed ^= seed<<13; seed ^= seed>>>17; seed ^= seed<<5;
        const j = i - step*Math.floor((seed>>>0)/4294967296*(Math.floor(i/step)+1));
        const x=p[i]; p[i]=p[j]; p[j]=x;
      }
      return p;
    }
    // Keep even and odd positions separate in the internal interleaver.
    const map = {n, order:shuffle(n,2), slots:[shuffle(count,1),shuffle(count,1)]};
    // Short tails prioritize the parity missing from the first packet.
    const extra=shuffle(n,1), repeated=shuffle(n,1), partial=new Uint16Array(count);
    for (let i=0;i<n;i++) {
      partial[2*i]=n+repeated[i]; partial[2*i+1]=extra[i];
    }
    for (let i=2*n;i<count;i++) partial[i]=i;
    map.slots.push(partial);
    maps.set(len,map);
    return map;
  }
  function coded(bytes,version) {
    const len=bytes.length, {n,order,slots}=layout(len), slot=slots[version];
    const frame=new Uint8Array(len+4); frame.set(bytes);
    new DataView(frame.buffer).setUint32(len,fec().checksum(bytes,turboCode));
    const bits = new Uint8Array(slot.length);
    const bit = i => (frame[i>>3] >> (7-(i&7))) & 1;
    let a=0, b=0;
    for (let i=0;i<n;i++) {
      const x=bit(i), y=bit(order[i]);
      bits[slot[2*i]]=x;
      bits[slot[2*i+1]]= (i&1)===Math.min(1,version) ? parity(a,x) : parity(b,y);
      a=advance(a,x); b=advance(b,y);
    }
    for (let i=n*2;i<n*2+12;i+=4) {
      const x=feedback(a), y=feedback(b);
      bits[slot[i]]=x; bits[slot[i+1]]=parity(a,x);
      bits[slot[i+2]]=y; bits[slot[i+3]]=parity(b,y);
      a=advance(a,x); b=advance(b,y);
    }
    return bits;
  }
  function evidence(soft,len,version) {
    const {n,slots}=layout(len), slot=slots[version];
    const out=new Float32Array(3*n+12);
    for (let i=0;i<n;i++) {
      out[i]=soft[slot[2*i]];
      out[((i&1)===Math.min(1,version) ? n : 2*n)+i]=soft[slot[2*i+1]];
    }
    for (let i=0;i<12;i++) out[3*n+i]=soft[slot[2*n+i]];
    return out;
  }
  // Max-log MAP. The forward and backward passes compare both possible
  // input bits at each time. Only the new evidence is passed to the other
  // decoder so the same direct observation is never counted twice.
  function decodeTurbo(signal,len,iterations=7) {
    const {n,order}=layout(len), total=n+3, bytes=new Uint8Array(len+4);
    const alpha=new Float32Array((total+1)*8), beta=new Float32Array(8), prev=new Float32Array(8);
    const prior=new Float32Array(total), check=new Float32Array(total);
    const message=new Float32Array(n), other=new Float32Array(n);
    alpha.fill(-1e8,1,8);
    function pass(which) {
      const base=which?2*n:n;
      for (let i=0;i<n;i++) {
        prior[i]=which ? signal[order[i]]+other[order[i]] : signal[i]+message[i];
        check[i]=signal[base+i];
      }
      for (let i=0;i<3;i++) {
        const t=3*n+4*i+2*which;
        prior[n+i]=signal[t]; check[n+i]=signal[t+1];
      }
      for (let i=0,k=0;i<total;i++,k+=8) {
        const u=prior[i], p=check[i];
        // States s and s+4 share their successors with opposite input
        // and parity. Each pair has exactly two incoming branches.
        for (let s=0;s<4;s++) {
          const h=alpha[k+s], j=alpha[k+s+4], a=u+paritySign[2*s]*p;
          alpha[k+8+nextState[2*s]]=Math.max(h+a,j-a);
          alpha[k+8+nextState[2*s+1]]=Math.max(h-a,j+a);
        }
      }
      beta.fill(-1e8); beta[0]=0;
      for (let i=total-1;i>=0;i--) {
        const u=prior[i], p=check[i], k=i*8;
        let zero=-Infinity, one=-Infinity;
        for (let s=0;s<8;s++) {
          const a=u+paritySign[2*s]*p;
          const x=beta[nextState[2*s]]+a, y=beta[nextState[2*s+1]]-a;
          zero=Math.max(zero,alpha[k+s]+x); one=Math.max(one,alpha[k+s]+y);
          prev[s]=Math.max(x,y);
        }
        beta.set(prev);
        if (i>=n) continue;
        const index=which?order[i]:i;
        const delta=(zero-one)*.5;
        if (delta<0) bytes[index>>3]|=1<<(7-(index&7));
        (which?message:other)[index]=.72*clamp(delta-u,-4,4);
      }
    }
    const view=new DataView(bytes.buffer), data=bytes.subarray(0,len);
    for (let t=0;t<iterations;t++) {
      bytes.fill(0); pass(0);
      if (fec().checksum(data,turboCode)===view.getUint32(len)) return data.slice();
      bytes.fill(0); pass(1);
      if (fec().checksum(data,turboCode)===view.getUint32(len)) return data.slice();
    }
    return null;
  }

  class Spectrum {
    constructor() {
      this.r = new Float64Array(N); this.i = new Float64Array(N);
      this.power = new Float64Array(bands);
    }
    measure(x, at) {
      const {r,i,power} = this;
      let sum = 0;
      for (let k=0;k<N;k++) { r[k] = x[at+k]*win[k]; sum += r[k]*r[k]; }
      this.total = sum*N/2;
      i.fill(0); fft()._fft(r, i, false);
      power.fill(0);
      for (let k=first;k<stop;k++) power[Math.floor((k-first)/width)] += r[k]*r[k]+i[k]*i[k];
      return power;
    }
    apply(x, at, change, sign, weak) {
      const {r,i} = this;
      // Only invert the correction, leaving the original transients and bass in place.
      for (const a of [r,i]) {
        a.fill(0,0,first); a.fill(0,stop,N-stop+1); a.fill(0,N-first+1);
        for (let k=first;k<stop;k++) {
          const band = Math.floor((k-first)/width);
          const g = sign*change[band] + lift(band,weak);
          a[k] *= g; a[N-k] *= g;
        }
      }
      fft()._fft(r, i, true);
      for (let k=0;k<N;k++) x[at+k] += r[k]*win[k]/N;
    }
  }
  // Compare two moments at the same frequency so a stationary speaker or room
  // response largely cancels. Remove common volume changes and limit the vote
  // of any one note. Nine separated bands contribute to each bit.
  function compare(a,b,diff,votes,light,strong,skip=0) {
    const used = bands-skip;
    let mean = 0, sum = 0, inverse = 0;
    for (let k=skip;k<bands;k++) {
      sum += a[k]+b[k];
      if (light) inverse += 1/(a[k]+b[k]+1e-10);
      mean += diff[k] = .5*Math.log((a[k]+1e-10)/(b[k]+1e-10));
    }
    // Two fallback readings discount bands near the local noise floor.
    // The harmonic mean gives loud instruments little influence on that
    // estimate. Keep an equal-weight reading for sparse or clean recordings.
    votes.fill(0);
    if (light) { light.fill(0); strong.fill(0); }
    for (let k=skip;k<bands;k++) {
      diff[k] -= mean/used;
      const vote = flip(k)*clamp(diff[k],-.75,.75)/(used/columns), col = k%columns;
      votes[col] += vote;
      if (light) {
        const relative = (a[k]+b[k])*inverse/used;
        light[col] += vote*clamp((relative-.5)/2,0,1);
        strong[col] += vote*clamp((relative-.85)/3,0,1);
      }
    }
    return sum;
  }
  function embed(channels, mono, start, bytes, kind) {
    const len = bytes.length, version = kind<3 ? kind : 2;
    const bits = coded(bytes,version), sync = starts[kind*lengths.length+lengths.indexOf(len)];
    const a = new Spectrum(), b = new Spectrum(), change = new Float64Array(bands);
    const diff = new Float64Array(bands), votes = new Float64Array(columns);
    for (let j=0;j<header+bodyRows(len,kind);j++) {
      const at = start + j*pair;
      const p = a.measure(mono,at), q = b.measure(mono,at+N);
      const energy = compare(p,q,diff,votes);
      if (energy < 1e-6) continue;
      const total = a.total+b.total;
      const ratio = energy/(total+1e-10);
      const cap = Math.min(2.85*energy,1.55*total)/bands;
      const weak = clamp((.25-ratio)/.22,0,1);
      const strength = 0.37+0.21*weak + (j<header ? .06 : 0);
      for (let k=0;k<bands;k++) {
        const c = k%columns;
        const bit = j<header ? sync[j*columns+c] : 1-2*bits[(j-header)*columns+c];
        const direction = bit*flip(k);
        // Respect loud harmonics. If the natural movement already conveys
        // this bit, it needs less correction, sometimes none at all.
        const limit = Math.min(1, Math.sqrt(cap/(p[k]+q[k]+1e-9)));
        const depth = strength - .4*bit*votes[c] - .18*clamp(direction*diff[k],-1.5,1.5);
        change[k] = (1+lift(k,weak)) * limit * direction * Math.tanh(clamp(depth,0,0.72));
      }
      for (const x of channels) {
        if (x !== mono) { a.measure(x,at); b.measure(x,at+N); }
        a.apply(x,at,change,1,weak); b.apply(x,at+N,change,-1,weak);
      }
    }
  }

  // A single FFT stream serves both song formats. Keep only soft decisions
  // once an analysis window has passed, including during live listening.
  class Reader {
    constructor(onSync = () => {}, onMiss = () => {}) {
      this.onSync = onSync; this.onMiss = onMiss;
      this.buffer = new Float32Array(N); this.used = 0; this.tick = 0;
      this.bin = new Spectrum(); this.diff = new Float64Array(bands);
      this.recent = Array.from({length:phases/2+1}, () => new Float64Array(bands));
      this.size = (rows(lengths[lengths.length-1])+header+5)*phases;
      this.votes = Array.from({length:6}, () => new Float32Array(this.size*columns));
      this.candidates = []; this.previous = this.votes.map(() => new Map());
      this.scores = new Float64Array(starts.length);
    }
    push(chunk) {
      for (let i=0;i<chunk.length;) {
        const n = Math.min(N-this.used,chunk.length-i);
        this.buffer.set(chunk.subarray(i,i+n),this.used); i+=n; this.used+=n;
        if (this.used<N) break;
        const t = this.tick++, bank = this.recent;
        const q = bank[t%bank.length]; q.set(this.bin.measure(this.buffer,0));
        this.buffer.copyWithin(0,stride); this.used-=stride;
        if (t<phases/2) continue;
        const time = t-phases/2, p = bank[time%bank.length];
        compare(p,q,this.diff,this.row(time,0),this.row(time,1),this.row(time,2));
        // v23.3 started at 1125 Hz. Exclude the new low bands
        // from both the decisions and the noise/volume estimates for it.
        compare(p,q,this.diff,this.row(time,3),this.row(time,4),this.row(time,5),columns);
        if (time < phases*(header-1)) continue;
        this.search(time,1,0,2*lengths.length);
        this.search(time,4,2*lengths.length,3*lengths.length);
        if (this.previous[1].size) this.search(time,1,3*lengths.length,starts.length);
        for (let j=this.candidates.length-1;j>=0;j--) {
          const c = this.candidates[j];
          if (time < c.end + phases/2) continue;
          this.candidates.splice(j,1);
          const bank = c.legacy ? 3 : 0;
          for (const mode of [1,0,2]) {
            const got = this.tryRead(c,bank+mode);
            if (got) return got;
          }
          this.onMiss({copies:this.previous[bank].get(c.len).length, seconds:samples(c.len)/fs});
        }
      }
      return null;
    }
    row(t,reading) {
      const index = t%this.size*columns;
      return this.votes[reading].subarray(index,index+columns);
    }
    search(time,reading,firstPattern,stopPattern) {
      const t = time - phases*(header-1);
      const scores = this.scores; scores.fill(0);
      let energy = 0;
      for (let k=0;k<header;k++) {
        const v = this.row(t+k*phases,reading);
        for (let j=0;j<columns;j++) {
          const x = v[j]; energy+=x*x;
          for (let p=firstPattern;p<stopPattern;p++) scores[p] += x*starts[p][k*columns+j];
        }
      }
      if (energy < .1) return;
      const norm = Math.sqrt(energy*header*columns);
      for (let k=firstPattern;k<stopPattern;k++) {
        const score=scores[k]/norm;
        if (score < .39) continue;
        const len=lengths[k%lengths.length], kind=Math.floor(k/lengths.length);
        if (kind>=3 && !this.previous[1].has(len)) continue;
        const count=bodyRows(len,kind), end=time+count*phases;
        const version=kind>=3 ? 2 : kind;
        const old=this.candidates.find(c=>Math.abs(t-c.t)<phases);
        const candidate={t,len,count,score,end,version,legacy:kind===2};
        if (old) {
          if (score>old.score) Object.assign(old,candidate);
        } else if (this.candidates.length<8) {
          this.candidates.push(candidate);
          this.onSync({seconds:count*pair/fs, at:t*stride/fs,repair:kind>=3});
        }
      }
    }
    tryRead({t,len,count,legacy,version},reading) {
      // Untransmitted symbols carry zero likelihood, never guessed bits.
      const base=t+header*phases, soft=new Float32Array(rows(len)*columns);
      const decode = a => legacy ? fec().viterbi(a,len,code,{}) : decodeTurbo(a,len);
      // Try the nominal clock, then allow for differences between device
      // oscillators. Keep the nominal observations for soft combining.
      const repair=count<rows(len);
      const span = repair ? 0 : Math.max(1, Math.ceil(count*phases*.00016));
      let normal;
      for (let h=0;h<=2*span;h++) {
        const drift = (h%2 ? -1 : 1)*Math.ceil(h/2);
        for (let r=0;r<count;r++) {
          const pos=base+r*phases+drift*r/count, index=Math.floor(pos), w=pos-index;
          const a=this.row(index,reading), b=this.row(index+1,reading);
          for (let k=0;k<columns;k++) soft[r*columns+k]=(1-w)*a[k]+w*b[k];
        }
        const signal=legacy ? soft : evidence(soft,len,version);
        const got=repair ? null : decode(signal);
        if (got) return got;
        if (!h) normal=signal.slice();
      }
      // The receiver can start at either parity pattern. Accumulate evidence
      // in code order, not playback order. An unrelated song cannot pass the
      // message authentication check. Always try each copy independently.
      const prior=this.previous[reading].get(len) || [];
      this.previous[reading].set(len,[normal,...prior].slice(0,6));
      const sum=normal.slice();
      for (const last of prior) {
        for (let i=0;i<sum.length;i++) sum[i]+=last[i];
        const got=decode(sum);
        if (got) return got;
      }
      return null;
    }
  }
  function monoOf(channels) {
    if (channels.length===1) return channels[0];
    const [l,r] = channels, out = new Float32Array(l.length);
    for (let i=0;i<l.length;i++) out[i]=(l[i]+r[i])*.5;
    return out;
  }
  // Pick an active part near the beginning, skipping a quiet intro when possible.
  function chooseStart(mono, length) {
    // Spend spare time on a clean start without accidentally losing a full
    // second copy. A completely silent intro is the exception: if necessary
    // move the first copy to where the instruments actually come in.
    let intro=0;
    while (intro+length+pair<=mono.length) {
      let energy=0;
      for (let j=intro;j<intro+pair;j++) energy+=mono[j]*mono[j];
      if (energy>pair*1e-8) break;
      intro+=pair;
    }
    const spare = mono.length-intro-length, scan = Math.min(spare%length, 15*fs);
    const band = new Spectrum(), count = Math.floor(scan/pair)+header;
    let best=0, high=-Infinity;
    const values = [];
    for (let i=0;i<count;i++) {
      const p = band.measure(mono,intro+(1+i)*pair);
      let v=0;
      for (const power of p) v+=Math.log(1+power);
      values.push(v/bands);
      if (i<header-1) continue;
      const at = i-header+1;
      let quality = -at*.008;
      for (let j=at;j<=i;j++) quality+=Math.min(2,values[j])/header;
      if (quality>high) { high=quality; best=at; }
    }
    return intro+(1+best)*pair;
  }
  // In-place on the worker's own copy. Preserve both stereo channels and
  // all of the recording outside the selected message intervals.
  function encode(channels,bytes) {
    if (!lengths.includes(bytes.length)) throw Error('Unsupported message size.');
    const mono = monoOf(channels), length = samples(bytes.length);
    if (mono.length<length) throw Error('Choose a longer song or shorten the message.');
    const start = chooseStart(mono,length);
    // Fill every complete interval, so a listener joining a long track
    // after the first three copies still has a chance to lock on.
    const copies = Math.floor((mono.length-start+pair)/length);
    for (let c=0;c<copies;c++) embed(channels,mono,start+c*length,bytes,c%2);
    let repair=0;
    if (copies===1) {
      // Spend the end of a short song on extra parity. The transmitted
      // subset is spread throughout the message by the second permutation.
      const at=start+length;
      for (let kind=5;kind>=3;kind--) {
        const n=packetSamples(bytes.length,kind);
        if (at+n-pair>mono.length) continue;
        embed(channels,mono,at,bytes,kind);
        repair=n/fs;
        break;
      }
    }
    return {start:start/fs,duration:length/fs,copies,repair};
  }
  return {fs, lengths, seconds, Reader, encode, monoOf};
})();
if (typeof module !== 'undefined') module.exports = Song;
