// Receive only. Call start() from a user gesture. Each callback owns its
// 4096-sample mono buffer and can transfer it straight to the song decoder.
class MusicMic {
  constructor(onBlock, onError) {
    this.onBlock = onBlock;
    this.onError = onError;
  }

  get settings() { return this.session?.settings || {}; }

  async start() {
    if (this.session) throw Error('Already listening');
    if (!navigator.mediaDevices?.getUserMedia) throw Error('Open Undertone over HTTPS or localhost to use the microphone.');
    const s = this.session = {};
    const stopped = new Promise((_, reject) => {
      s.cancel = () => reject(new DOMException('Listening stopped', 'AbortError'));
    });
    try {
      await Promise.race([this._open(s), stopped]);
    } catch (e) {
      if (this.session === s) this.stop();
      throw e;
    }
  }

  async _open(s) {
    // Use the device's context clock. Forcing a different context rate can
    // prevent linking a microphone on browsers with separate input clocks.
    const ctx = s.ctx = new (window.AudioContext || window.webkitAudioContext)();
    await ctx.resume();
    if (this.session !== s) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { sampleRate: { ideal: 48000 }, channelCount: 1,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false
    });
    // A permission prompt can resolve after Stop, even during a new session.
    if (this.session !== s) { stream.getTracks().forEach(t => t.stop()); return; }
    s.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState === 'ended') throw Error('Microphone unavailable.');
    const {sampleRate, echoCancellation, noiseSuppression, autoGainControl} = track.getSettings?.() || {};
    s.settings = {sampleRate, echoCancellation, noiseSuppression, autoGainControl};
    const src = s.src = ctx.createMediaStreamSource(stream);
    const rate = ctx.sampleRate;
    const fail = e => {
      if (this.session !== s) return;
      this.stop();
      this.onError(e);
    };
    track.onended = () => fail(Error('Microphone disconnected.'));

    let next, block = new Float32Array(4096), used = 0;
    const feed = samples => {
      for (let i=0; i<samples.length && this.session===s;) {
        const count = Math.min(block.length-used, samples.length-i);
        block.set(samples.subarray(i,i+count), used);
        used += count; i += count;
        if (used === block.length) {
          this.onBlock(block);
          block = new Float32Array(4096); used = 0;
        }
      }
    };
    const append = rate === 48000 ? feed : MusicMic.resample(rate,feed);
    let received = false;
    const receive = (pcm,start) => {
      if (this.session !== s) return;
      try {
        received = true;
        // Pad missing blocks on the input clock before resampling, so a
        // brief dropout doesn't move all the following symbols.
        let gap = start - next;
        // ScriptProcessor reports playback timestamps. Chrome can alternate
        // ±128 frames between perfectly contiguous buffers. Inserting silence
        // for the positive jitter alone progressively desynchronizes the song.
        // Only whole callback blocks can go missing on this path.
        if (!s.node.port) gap = Math.round(gap/pcm.length)*pcm.length;
        next = start + pcm.length;
        if (gap >= rate) throw Error('Audio was interrupted. Try listening again.');
        if (gap > 0) append(new Float32Array(gap));
        if (this.session === s) append(pcm);
      } catch (e) { fail(e); }
    };

    // Keep the graph pulled even on browsers that suspend unconnected
    // nodes. The output is silent, including on the legacy capture path.
    const sink = s.sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);
    const legacy = () => {
      if (this.session !== s) return;
      if (s.node) {
        src.disconnect();
        s.node.port?.close();
        s.node.disconnect();
      }
      const node = s.node = ctx.createScriptProcessor(2048, 1, 1);
      next = undefined;
      node.onaudioprocess = e => receive(e.inputBuffer.getChannelData(0), Math.round(e.playbackTime*rate));
      node.connect(sink);
      src.connect(node);
    };
    const fallback = () => {
      try { legacy(); }
      catch (_) { fail(Error('Microphone processing stopped. Try listening again.')); }
    };
    try {
      await ctx.audioWorklet.addModule('capture.js');
      if (this.session !== s) return;
      const node = s.node = new AudioWorkletNode(ctx, 'capture', {
        channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1]
      });
      node.port.onmessage = e => { if (node===s.node) receive(e.data.buf,e.data.start); };
      node.onprocessorerror = () => { if (node===s.node) fallback(); };
      node.connect(sink);
      src.connect(node);
    } catch (_) { legacy(); }
    if (this.session !== s) return;
    // Detect missing callbacks, not quiet audio. A silent room still
    // delivers complete buffers, and must not cause a mid-song restart.
    s.watch = setInterval(() => {
      if (this.session !== s) return;
      if (received) { received = false; return; }
      if (s.node.port) fallback();
      else fail(Error('No microphone audio. Check the input device and try listening again.'));
    }, 2500);
  }

  // Fractional-delay low-pass filter for hardware running at e.g. 44.1 or
  // 96 kHz. Keep integer timing and filter history across input blocks.
  // Above 48 kHz this prevents high-frequency noise folding into the data.
  static resample(rate, feed) {
    const taps = 32, phases = 256, cutoff = .92*Math.min(1,48000/rate);
    const history = new Float32Array(taps), kernels = new Float32Array(taps*phases);
    for (let p=0;p<phases;p++) {
      let sum=0;
      for (let k=0;k<taps;k++) {
        const d = k-(taps/2-1)-p/phases, z = Math.PI*d*cutoff;
        const window = .5+.5*Math.cos(2*Math.PI*d/taps);
        sum += kernels[p*taps+k] = window*(z ? Math.sin(z)/z : 1);
      }
      for (let k=0;k<taps;k++) kernels[p*taps+k] /= sum;
    }
    let phase=0, pos=0;
    return samples => {
      const out = new Float32Array(Math.floor((phase+samples.length*48000)/rate));
      let used=0;
      for (const sample of samples) {
        pos = (pos-1)&(taps-1);
        history[pos] = sample;
        phase += 48000;
        while (phase>=rate) {
          phase -= rate;
          const off = taps*Math.floor(phase*phases/48000);
          let v=0;
          for (let k=0;k<taps;k++) v += kernels[off+k]*history[(pos+k)&(taps-1)];
          out[used++] = v;
        }
      }
      feed(out);
    };
  }

  stop() {
    const s = this.session;
    if (!s) return;
    this.session = null;
    clearInterval(s.watch);
    s.cancel();
    s.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    s.src?.disconnect();
    if (s.node?.port) s.node.port.close();
    s.node?.disconnect();
    s.sink?.disconnect();
    if (s.ctx && s.ctx.state !== 'closed') return s.ctx.close().catch(() => {});
  }
}
