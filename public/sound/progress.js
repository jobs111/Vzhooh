// Session-only feedback for writes initiated in this tab. Never infer a
// recipient or delivery from the queue, a local playback or a relay receipt.
(() => {
  const transfers = new Map();
  const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const bar = '<div class="meterLabel"><span></span><span></span></div>' +
    '<div class="meterRail" role="progressbar" aria-valuemin="0"><i></i></div>';

  function pair(node, step, elapsed) {
    const names = ['Find device', 'Exchange keys', 'Compare codes', 'Contact saved'];
    if (!node.firstChild) node.innerHTML = bar;
    const label = 'Step ' + step + ' of 4 · ' + names[step-1];
    const title = node.firstChild, rail = node.lastChild;
    put(title.firstChild, label);
    put(title.lastChild, step < 3 ? clock(elapsed) : step === 3 ? 'Your turn' : 'Done');
    if (node.dataset.step === String(step)) return;
    node.dataset.step = step;
    node.classList.toggle('finished', step === 4);
    rail.setAttribute('aria-label', 'Pairing');
    rail.setAttribute('aria-valuemax', '4');
    rail.setAttribute('aria-valuenow', step);
    rail.setAttribute('aria-valuetext', label);
    rail.firstChild.style.width = step * 25 + '%';
  }

  let timer;
  function track(key, size) {
    // The same ciphertext can be sent whole, then as fragments on a retry.
    // Only distinct pieces count, including any parity used as replacements.
    if (transfers.size >= 64) {
      const oldest = transfers.keys().next().value;
      const node = document.getElementById('tx-' + oldest);
      if (node) node.hidden = true;
      transfers.delete(oldest);
    }
    transfers.set(key, { key, total: Math.ceil(size / RN.FRAG_DATA), since: Date.now(),
      sent: new Set(), confirmed: new Set(), phase: 'waiting', active: null });
    refresh();
  }

  function owners(parts) {
    const result = new Map();
    for (const part of parts) {
      let key, index;
      if (part.parcel) key = part.parcel.key;
      else if (part.key.startsWith('SHARE:')) key = part.key.slice(6).replace('@','#');
      else if (part.key.startsWith('FRAG:')) {
        const [id, piece] = part.key.slice(5).split('/');
        key = id; index = Number(piece);
      }
      const t = transfers.get(key);
      if (!t || t.finished) continue;
      if (!result.has(t)) result.set(t, new Set());
      const pieces = result.get(t);
      if (index !== undefined) pieces.add(index);
      else for (let n = 0; n < t.total; n++) pieces.add(n);
    }
    return result;
  }

  function finish(t, confirmed) {
    t.phase = confirmed ? 'Nearby device confirmed' : 'Sent by sound';
    t.finished = Date.now();
  }

  function observe(parts, receipt, audio, seconds, sending) {
    const items = owners(parts);
    if (!items.size) return;
    const start = performance.now();
    for (const [t, pieces] of items) {
      t.active = { audio, start, seconds, pieces };
      t.phase = 'sending';
    }
    refresh();
    function ended(success) {
      for (const [t, pieces] of items) {
        t.active = null;
        if (!success || audio?.cancelled) { t.phase = 'interrupted'; continue; }
        if (receipt) { t.phase = 'receipt'; continue; }
        for (const i of pieces) t.sent.add(i);
        if (t.sent.size >= t.total) finish(t, false);
        else t.phase = 'waiting';
      }
      refresh();
    }
    // Observe the original playback promise without delaying the reply slot.
    sending.then(() => ended(true), () => ended(false));
  }

  function receipt(packets, mask) {
    // Each bit belongs to a packet, even when the two bands carried
    // different messages in parallel. Missing bits stay eligible for retry.
    packets.forEach((packet, bit) => {
      for (const [t, pieces] of owners(packet)) {
        if (!(mask & (1 << bit))) { t.phase = 'retry'; continue; }
        for (const i of pieces) { t.confirmed.add(i); t.sent.add(i); }
        if (t.confirmed.size >= t.total) finish(t, true);
        else if (t.phase !== 'retry') t.phase = 'waiting';
      }
    });
    refresh();
  }

  function paint(node, t, now) {
    if (!node.firstChild) node.innerHTML = bar;
    node.hidden = false;
    const label = node.firstChild, rail = node.lastChild;
    const elapsed = Math.max(0, (now - t.since) / 1000);
    let text, detail = clock(elapsed), percent = null;
    if (t.finished) {
      text = t.phase;
      percent = 100;
    } else if (!ROOM.started()) {
      text = 'Turn on to send'; detail = '';
    } else if (t.active) {
      const {audio, start, seconds, pieces} = t.active;
      const fraction = audio ? (audio.context.currentTime - audio.start) / audio.duration :
        (performance.now() - start) / (1000 * seconds);
      const count = [...pieces].filter(i => !t.sent.has(i)).length;
      const progress = (t.sent.size + count * Math.max(0, Math.min(1, fraction))) / t.total;
      percent = Math.min(99, Math.floor(100 * progress));
      text = ['suspended','interrupted'].includes(audio?.context.state) ? 'Audio paused' : 'Sending';
      detail = percent + '%';
    } else if (t.phase === 'receipt') text = 'Waiting for receipt';
    else if (t.phase === 'interrupted') text = 'Send interrupted';
    else if (t.phase === 'retry') text = 'Retrying';
    else if (ROOM.queued(t.key)) text = t.sent.size ? t.sent.size + ' of ' + t.total + ' parts sent' : 'Queued';
    else text = 'Waiting for a device';

    put(label.firstChild, text);
    put(label.lastChild, t.finished ? '100%' : detail);
    node.classList.toggle('finished', !!t.finished);
    node.classList.toggle('waiting', percent === null && ROOM.started());
    rail.hidden = !t.finished && !ROOM.started();
    rail.setAttribute('aria-label', text);
    if (percent === null) rail.removeAttribute('aria-valuenow');
    else rail.setAttribute('aria-valuenow', percent);
    rail.firstChild.style.width = percent === null ? '' : percent + '%';
  }

  function refresh() {
    clearTimeout(timer);
    const now = Date.now();
    let delay = 0;
    for (const [key, t] of transfers) {
      const node = document.getElementById('tx-' + key);
      if (t.finished && now - t.finished >= 6000) {
        if (node) node.hidden = true;
        transfers.delete(key);
        continue;
      }
      if (!node) continue;
      paint(node, t, now);
      if (t.active) delay = 100;
      else if (!delay) delay = 1000;
    }
    if (delay) timer = setTimeout(refresh, delay);
  }
  ROOM.progress = { pair, track, observe, receipt, refresh };
})();
