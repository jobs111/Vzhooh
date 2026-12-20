// capture.js — runs on the audio thread and hands the microphone samples to the page in blocks of 1024.
// The audio thread is never held up by the page (drawing, decoding), so no samples are lost; with the older
// ScriptProcessor a busy page drops blocks, and one dropped block ruins the frame being received.
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; this.start = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    // each block goes out with the position of its first sample on the audio clock, so the page can see a gap
    if (ch) for (let i = 0; i < ch.length; i++) { if (this.n === 0) this.start = currentFrame + i; this.buf[this.n++] = ch[i]; if (this.n === 1024) { this.port.postMessage({ buf: this.buf.slice(), start: this.start }); this.n = 0; } }
    return true;
  }
}
registerProcessor('capture', Capture);
