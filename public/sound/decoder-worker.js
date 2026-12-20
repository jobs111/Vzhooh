// Keep the existing demodulators, packet checks and receive clock together.
// No identity, private keys, storage or networking are needed to decode audio.
importScripts('lib/ggwave.js', 'rs.js', 'chirp.js', 'air.js', 'jam.js',
              'longsync.js', 'combine.js', 'modem.js');

const rx = new Modem();
const events = [];
for (const name of ['onFrame', 'onStart', 'onLost', 'onJam']) {
  rx[name] = (...args) => events.push([name, args]);
}

async function init({ rate, rangeTest }) {
  rx.ctx = { sampleRate: rate };
  if (rangeTest) {
    importScripts('range.js');
    rx.validateUltrasound = rx.validateCombined = RangeTest.validUltrasound;
  } else {
    importScripts('core.js');
    rx.validateUltrasound = bytes => !!RN.wire.parse(bytes);
    rx.validateCombined = bytes => !!RN.wire.parse(bytes)?.checked;
  }
  await rx._initDecoder();
  postMessage({ type: 'ready' });
}

// Send only the state needed for carrier sensing, the range meter and the UI.
// Apply it on the page before dispatching callbacks that might schedule a reply.
function block({ samples, start, protocol, generation }) {
  rx.protocol = protocol;
  rx._onAudio(samples, start);
  const bands = {}, jam = {};
  for (const [name, air] of Object.entries(rx.airs)) {
    bands[name] = { busy: air.busy, frameBusy: air.frameBusy, pw: air.pw };
    const { jammed, level, db, share, since } = rx.jam[name];
    jam[name] = { jammed, level, db, share, since };
  }
  const repeat = rx.repeat && { index: rx.repeat.index, copies: rx.repeat.copies };
  postMessage({ type: 'block', generation, events, bands, jam, repeat, level: rx.level,
    receiving: rx.receiving, reading: rx.reading, ultraBusy: rx.ultraBusy });
  events.length = 0;
}

onmessage = ({ data }) => {
  switch (data.type) {
    case 'init':
      init(data).catch(err => postMessage({ type: 'failed', message: err.message }));
      break;
    case 'block':
      block(data);
      break;
    case 'reset':
      rx._resetInput(data.bands);
      rx.nextStart = undefined; // intentional TX silence, not a missing microphone block
      break;
    case 'snapshot': {
      const samples = rx.snapshot(data.band, data.seconds);
      postMessage({ type: 'snapshot', id: data.id, samples }, samples ? [samples.buffer] : []);
      break;
    }
  }
};
