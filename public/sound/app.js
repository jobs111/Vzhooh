// app.js — the app: message exchange over the modem (mac.js says who talks when and how fast), and the tabs.
(() => {
  const $ = id => document.getElementById(id);
  const { hex, unhex, eq, shortOf, wire, T, TIER, Store, MAX_BODY, enc, dec, concat, u16 } = RN;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ---------- state ----------
  const id = RN.loadIdentity(), myShort = shortOf(id.pub), myHex = hex(myShort);
  const store = new Store(); store.me = myShort;
  const modem = new Modem(), mac = new Mac(), gear = new Gear();
  modem.validateUltrasound = bytes => !!wire.parse(bytes);
  modem.validateCombined = bytes => !!wire.parse(bytes)?.checked;
  const reach = new Reach();
  const reachSetting = () => ringtone() ? 1 : [1,2,4].includes(+$('reach').value) ? +$('reach').value : 0;
  let stacked = 0, longTx = null;
  const priv = new Seal.Private(localStorage, id), blobs = new Seal.Blobs(localStorage);   // private messages (seal.js)
  const SEAL = RN.SEAL;
  const devices = new Map();    // sender id (hex) -> { first, last }: phones heard in this visit
  const txq = [];               // [{ key, bytes, prio, robust, refresh }]
  const peerHas = new Map();    // author hex -> { short, next }: the most any phone said it holds
  let peerGear = { g: -1, at: 0 };          // the speed the other phone last asked us to use
  let peerBand = { b: null, at: 0 };        // the band it asked for (it hears the jamming near it, we may not)
  const peerBlobs = new Map();              // sealed message id (hex) -> { short: id bytes, at }: held by a phone nearby, not by us
  const savedBurst = localStorage.getItem('rn.burst');
  const settings = { burst:['off','32'].includes(savedBurst) ? savedBurst : 'auto', band: localStorage.getItem('rn.band') || 'AUTO', aud: localStorage.getItem('rn.aud') === '1' };
  const ringtone = () => modem.protocol === 'RING';
  const ultrasound = () => modem.protocol === 'ULTRASOUND';
  // Both transports use addressed, checked frames. Only ggwave can request
  // repetitions, faster symbols or a second simultaneous frequency band.
  const packetMode = () => ultrasound() || ringtone();
  const packetBand = () => ringtone() ? 'AUD' : 'LOW';
  const burstSetting = () => ringtone() ? '32' : settings.burst;
  let checkedUntil = 0; // the last ggwave peer advertised frame checksums
  let ultraRx = 0, ultraBad = 0, ultraFast = 0;
  let goodUntil = 0, backoffUntil = 0, fastUntil = 0;
  // On checked ggwave requests only, use the two unused bits of the band
  // field to ask for shorter symbols or a missing author key.
  const QUICK = 0x40, KEY = 0x80;
  let lastBeaconAt = 0, nextBeaconAt = Date.now() + 4000;
  let stats = { tx: 0, rx: 0, bad: 0 }, rxMode = '', lastHeard = 0, lastMode = '', lastBand = 'LOW';
  let activity = 'Not listening yet.', noisy = false;
  const ROOM = window.ROOM = { store, id, priv, blobs, settings, tab: 'feed', listeners: [], privListeners: [] };
  ROOM._test = { txq, gear, reach, get link() { return link; }, air: (b, m, info) => onAir(b, m, info || {}), mode: item => modeFor(item), band: item => bandFor(item), wish: () => wish(), modem };   // lets a test play the other phone without sound

  // In frames this phone is named by a random number that changes every 15 minutes, not by its author key:
  // somebody listening in several places cannot follow one phone by that number.
  let sess = [crypto.getRandomValues(new Uint8Array(4))], sessAt = Date.now();
  const me = () => { if (Date.now() - sessAt > 900000) { sess.unshift(crypto.getRandomValues(new Uint8Array(4))); sess.length = Math.min(sess.length, 3); sessAt = Date.now(); } return sess[0]; };
  const isMe = from => sess.some(s => eq(s, from));

  // ---------- log ----------
  function log(kind, msg) {
    const el = document.createElement('div');
    el.className = 'l ' + kind;
    el.textContent = new Date().toLocaleTimeString() + '  ' + msg;
    $('log').prepend(el);
    while ($('log').children.length > 300) $('log').lastChild.remove();
  }
  const say = text => { activity = text; renderNearby(); };
  const nameOf = short => store.nameOf(short) || hex(short);

  // ---------- sending ----------
  // robust = must get through (requests, repeats). refresh (optional) rebuilds the frame when it goes out, or
  // returns null if it is no longer needed.
  function enqueue(key, bytes, prio = 5, robust = true, refresh = null, group = null) {
    const pending = txq.find(x => x.key === key);
    if (pending) return pending;
    const item = { key, bytes, prio, robust, refresh, group };
    txq.push(item);
    txq.sort((a, b) => a.prio - b.prio);
    renderStatus();
    return item;
  }
  // Speed. A fixed choice is used for everything. Automatic: the other phone says in its requests which step of
  // the ladder arrives well (Gear, mac.js) and everything goes out at that step. With nothing heard from it: data
  // at the first step (CHIRP7, which carries farthest of the speeds that survive a moving phone); requests and
  // beacons at the step we ask for ourselves (how well we hear them says how well they hear us), never faster.
  function modeFor(item) {
    if (ringtone()) return 'RING';
    if (item.mode) return item.mode;            // the range test picks its own
    if (modem.protocol !== 'AUTO') return modem.protocol;
    const now = Date.now(), g = now - peerGear.at < 90000 ? peerGear.g : -1, L = Gear.LADDER;
    if (g >= 0 && g < L.length) return L[g];
    if (Mac.kind(item.key) === 'data') return L[Gear.START];
    return L[Math.min(gear.want(now), Gear.START)];
  }
  // Band. A fixed choice is used for everything. Automatic: the band the other phone asked for in its last request
  // (within 90 s), else the clearest band here (jam.js). The audible band only when this phone's user allows it.
  function bandFor(item = {}) {
    if (ringtone()) return 'AUD';
    if (item.band) return item.band;
    if (ultrasound()) return 'LOW'; // ggwave overlaps Strong. Its own tone frequencies are fixed.
    if (settings.band !== 'AUTO') return settings.band;
    if (peerBand.b && Date.now() - peerBand.at < 90000 && (peerBand.b !== 'AUD' || settings.aud)) return peerBand.b;
    return Bands.pick(modem.jam, settings.aud);
  }
  // what every request asks for: speed step (low 4 bits) and band (high 4 bits)
  function wish(repair = false, missingKey = false, key) {
    const now = Date.now();
    const band = packetMode() ? packetBand() : settings.band === 'AUTO' ? Bands.pick(modem.jam, settings.aud) : settings.band;
    let code = gear.want(now) | (Bands.CODE[band] << 4);
    if (packetMode() && now < checkedUntil) {
      const ask = reachSetting() === 4 ? Reach.FOUR : reachSetting() === 2 ? Reach.DOUBLE : reachSetting() === 1 ? 0 : reach.code(now, key);
      if (ask) code = (code & 0xf0) | ask;
      else if (!repair && now >= backoffUntil) {
        if (ultrasound() && now < goodUntil) code |= QUICK;
        if (readyForBurst(now) && !reach.retry(now, key)) {
          code = (code & 0xf0) | (burstSetting() === 'auto' ? BurstLink.AUTO : BurstLink.BASE);
          // The high bit means compact support on WANT only. Its existing
          // meaning on WANT_FRAG (missing author key) stays unchanged.
          if (ultrasound() && key?.startsWith('WANT:') && !mac.dense(now)) code |= KEY;
        }
      }
      if (missingKey) code |= KEY;
    }
    return code;
  }
  // Only an explicit offer or successful C32 pairing permits a burst. Long range,
  // a busy data band and a weak return path always take precedence.
  const link = new BurstLink();
  let clearUntil = 0, ackDue = false, activeGroup = '', burstStatus = '';
  const burstEnabled = () => packetMode() && burstSetting() !== 'off' && reachSetting() < 2;
  const readyForBurst = now => burstEnabled() && !ggSession(now) && now < checkedUntil && now < clearUntil &&
    now >= backoffUntil && !modem.jam[packetBand()].jammed && reach.want(now) === 1;
  const burstMode = (peer, now) => burstEnabled() && !ggSession(now,peer) && !modem.jam[packetBand()].jammed &&
    (!link.get(peer,now)?.direct || clearTurn(peer,now)) &&
    reach.choose(now, 'FRAG:', reachSetting()) === 1 && link.mode(peer, now, burstSetting());
  // Reserve the first chat turn for the two phones exchanging keys.
  // Keep repairs, explicit actions and new writes eligible throughout.
  let conversation = null, waitingParcel = null;
  const chatting = now => ultrasound() && conversation && now < conversation.until;
  // A successful ggwave reveal after losing C32 is evidence for
  // ggwave only. Avoid renegotiating the failed modem on every old item.
  const ggSession = (now,peer=solePeer()) => ultrasound() && conversation?.packed &&
    now < conversation.packedUntil && conversation.peer===peer;
  function holdInventory(now) {
    if (!conversation || !ultrasound() || now >= conversation.expires) return;
    if (now >= conversation.until && (!conversation.confirmed || conversation.peer!==solePeer())) return;
    // One busy conversation cannot keep all inventory out forever.
    conversation.until = Math.min(now+45000, conversation.expires);
    // On the first idle turn, give an endpoint carrying data priority,
    // then break ties by rotating ID, comfortably outside carrier detection.
    const delay = (blobs.size || store.frontier().length ? 0 : 2600) +
      (hex(me()) > conversation.peer ? 1300 : 0);
    conversation.resume = conversation.until + delay;
  }
  function historical(item) {
    return conversation && Date.now()<conversation.expires && !item.repair && item.prio>=5 && item.key.startsWith('FRAG:') &&
      item.key.includes('#'+SEAL+'/') && conversation.history.has(item.key.slice(5,13));
  }
  function eligible(now) {
    if (!ultrasound() || !conversation || now >= conversation.expires) return txq;
    return txq.filter(item => {
      if (item.key==='BEACON' && !manualBeacon && !waitingWrite) return now>=conversation.resume;
      if (historical(item)) return !chatting(now) && now>=conversation.yieldUntil;
      return true;
    });
  }
  function solePeer() {
    const now = Date.now();
    const peers = [...devices].filter(([,d]) => now - d.last < 90000);
    return peers.length === 1 ? peers[0][0] : null;
  }
  // The fast turn belongs to the current rotating peer ID, never a
  // contact or a message recipient. Do not expose who could open a blob.
  function clearTurn(peer, now) {
    return peer && peer !== '00000000' && ultrasound() && burstEnabled() &&
      !modem.jam.LOW.jammed && now >= backoffUntil && reach.want(now) === 1 &&
      reach.choose(now,'FRAG:',reachSetting()) === 1 && !mac.dense(now) && peer === solePeer();
  }
  // S96 only carries one of the two smallest complete sealed envelopes.
  // Treat missing measurements on an older decoder as insufficient evidence.
  const sprintClear = info => info?.quality >= 0.99 && info?.evm <= 0.070 && info?.toneError <= 0.120;
  function sprintReady(peer, now) {
    const p = link.get(peer,now);
    return p?.compact && now < p.sprintUntil && clearTurn(peer,now) &&
      burstMode(peer,now)==='C64' && !pairBusy();
  }
  function sprintPacket(group, now) {
    if (!group?.compact || !group.key.endsWith('#'+SEAL+'/burst') || !sprintReady(group.peer,now)) return false;
    // Only combine complete messages. A retry may have just the final
    // fragments of a longer message left, with an identical byte count.
    if (!group.owners && group.packets.length!==1) return false;
    return group.packets.every(packet => {
      const frames = packet.map(p=>p.bytes), first = wire.parse(frames[0]);
      return first?.seq===SEAL && first.idx===0 && first.count===frames.length &&
        [98,122].includes(wire.compactSize(frames));
    });
  }
  function offerDirect(peer, at, compact=false, fast=false, sprint=false) {
    const previous = link.get(peer,at);
    if (previous && (!compact || at<previous.cooldown || at<previous.slowUntil)) return;
    link.offer(peer,at,fast ? BurstLink.AUTO : BurstLink.BASE,compact);
    const state = link.get(peer,at);
    state.direct = true;
    if (fast) { state.fast = true; state.fastUntil = at+20000; }
    state.sprintUntil = fast && sprint && !(at<state.sprintBlock) ? at+15000 : 0;
  }
  function giveTurn(item, peer, local=false) {
    const now = Date.now();
    if (!item || !clearTurn(peer,now) || item.turn) return;
    // Reserve only the next reply. Both ordinary carrier sensing and
    // half-duplex microphone recovery still apply before transmission.
    // Simultaneous local sends otherwise start inside the ~150 ms
    // carrier detection window. Opposite endpoints compute opposite
    // ranks from rotating session IDs, without a shared clock.
    const clear = mac.quietFor(now) >= 500 && now-(mac.txAt||0) >= 500;
    const quick = local && clear && (sprintPacket(item.group,now) ||
      (hex(me())<peer && item.group && sprintReady(peer,now)));
    // Both endpoints independently choose different slots. Leave enough
    // time for the second phone to sense a carrier before it starts.
    const delay = quick ? 5 + Math.random()*12 + (hex(me()) > peer ? 200 : 0)
      : local ? (clear ? 130 : 490) + Math.random()*90 + (hex(me()) > peer ? 400 : 0)
      : 490 + Math.random()*210;
    item.turn = { peer, due:now + delay, until:now + 2100 };
    if (item.group && (local || !historical(item))) item.prio = 2.25;
    txq.sort((a,b)=>a.prio-b.prio);
    setTimeout(pump,delay+1);
  }
  function shortTurn(item, now) {
    const slot = item?.turn;
    if (item?.parcel && slot && now < slot.until && canParcel(slot.peer,item.parcel.blob.length,now)) return slot;
    return slot && now < slot.until && clearTurn(slot.peer,now) &&
      (item.group ? burstMode(slot.peer,now) : readyForBurst(now)) ? slot : null;
  }
  // Reuse an established link for a local write. A checked request
  // still negotiates the higher speeds and parallel transmissions.
  function pushNow() {
    const now = Date.now();
    return modem.started && now-lastHeard < 60000 &&
      (!readyForBurst(now) || !!link.get(solePeer(), now));
  }
  function makeGroup(peer, key, author, frags, spare) {
    // Keep the individual frames for parity repairs and legacy fallback.
    // The dense wire format is negotiated per rotating session.
    const packets = [];
    if (ultrasound() && peer !== '00000000' && link.get(peer,Date.now())?.compact) {
      let packet = author ? [author] : [];
      for (const part of frags) {
        if (wire.compactSize([...packet,part].map(x=>x.bytes)) > 200) {
          packets.push(packet);
          packet = [];
        }
        packet.push(part);
      }
      if (packet.length) packets.push(packet);
      if (packets.length && packets.every(p=>wire.compactSize(p.map(x=>x.bytes))<=200))
        return { peer, key:'FRAG:' + key + '/burst', packets, spare, compact:true };
      packets.length = 0;
    }
    let size = 201;
    for (const item of [...(author ? [author] : []), ...frags]) {
      if (size + 1 + item.bytes.length > 200) { packets.push([]); size = 13; }
      packets[packets.length-1].push(item);
      size += 1 + item.bytes.length;
    }
    return { peer, key:'FRAG:' + key + '/burst', packets, spare };
  }
  // A confirmed single-peer link can acknowledge several queued sealed
  // messages with one mask. Retain the owner of each packet through
  // reordering so that a missed packet keeps its own repair generator.
  const activeKeys = new Set();
  async function sendQueued(group) {
    const now = Date.now(), p = link.get(group.peer,now);
    if (reach.choose(now,group.key,reachSetting())>1) return fallback(group);
    if (group.compact && p?.confirmed && p.compact && group.packets.length===1 &&
        group.key.endsWith('#'+SEAL+'/burst') && clearTurn(group.peer,now) && burstMode(group.peer,now)) {
      const owners = new Map([[group.packets[0],group]]);
      while (owners.size < 4) {
        const other = txq[0]?.group;
        if (other && (historical(txq[0]) || reach.choose(now,other.key,reachSetting())>1)) break;
        if (!other?.compact || other.peer !== group.peer || other.packets.length!==1 ||
            !other.key.endsWith('#'+SEAL+'/burst')) break;
        owners.set(other.packets[0],other);
        txq.shift();
      }
      if (owners.size>1) group = {...group,packets:[...owners.keys()],owners};
    }
    if (group.owners) for (const owner of group.owners.values()) activeKeys.add(owner.key);
    try { return await sendWindow(group); }
    finally { activeKeys.clear(); }
  }
  function queueGroup(group) {
    if (group.owners) {
      for (const packet of group.packets) queueGroup(group.owners.get(packet));
      return;
    }
    return enqueue(group.key, null, 5, false, null, group);
  }
  function fallback(group) {
    if (group.owners) {
      for (const packet of group.packets) fallback(group.owners.get(packet));
      return;
    }
    let n = 0;
    for (const item of group.packets.flat()) {
      const author = item.key.startsWith('AUTHOR:');
      enqueue(item.key, item.bytes, author ? 4 : 5, true);
      if (!author) n++;
    }
    fastUntil = 0;
    if (n) group.spare(Math.ceil(n/3));
    burstStatus = ringtone() ? 'Retrying individual pieces in the ringtone' : 'Using ggwave for unconfirmed pieces';
    log('info', burstStatus); say(burstStatus);
  }
  function waitReceipt(id, token, count) {
    return new Promise(resolve => {
      const p = link.pending = { id, token, count, resolve };
      setTimeout(() => {
        if (link.pending === p) { link.pending = null; resolve(null); }
      }, 2250);
    });
  }
  // Only payload frames drive the sender UI. Beacons, keys and relay traffic
  // must never advance an unrelated message.
  function transmit(parts, receipt, seconds, ...args) {
    const sending = modem.send(...args);
    ROOM.progress?.observe(parts, receipt, modem.playback, seconds, sending);
    return sending;
  }
  ROOM.queued = key => txq.some(x => x.parcel?.key === key || x.key.startsWith('FRAG:'+key+'/') ||
    x.key === 'SHARE:'+key.replace('#','@'));
  async function sendWindow(group) {
    const now = Date.now(), id = group.peer;
    let mode = burstMode(id, now);
    if (!mode || (group.compact && !link.get(id,now)?.compact)) return fallback(group);
    const count = Math.min(group.packets.length, link.get(id, now).confirmed ? 4 : 1);
    const token = crypto.getRandomValues(new Uint8Array(4));
    const excellent = mode === 'C64' && link.get(id, now).wide;
    // Good C64 measurements unlock one more step. Two independent
    // packets can share a window, single packets can use 8-PSK.
    if (sprintPacket(group,now)) mode = 'S96';
    else if (excellent && count === 1) mode = 'C96';
    const parallel = mode==='C64' && excellent && count > 1 && !modem.jam.HIGH.jammed;
    const encode = group.compact ? wire.compactBurst : wire.burst;
    const packet = i => mode==='S96'
      ? wire.sprintBurst(unhex(id),token,group.packets[i].map(x=>x.bytes),i,count)
      : encode(unhex(id),token,i,count,group.packets[i].map(x=>x.bytes));
    let reply = null, repeatedLast = false;
    activeGroup = group.key;
    try {
      for (let i = 0; i < count; i++) {
        if (i) {
          // Fixed-size packets are one reserved turn. Leave more than
          // the 64 ms decoder holdoff before the next synchronizer.
          await sleep(mode==='S96' ? 85 : 330);
          if (mode==='S96' && !sprintReady(id,Date.now())) break;
          if (pairBusy()) break;
          if (modem.busy(busyThreshold(), packetBand()) || !burstMode(id, Date.now())) break;
        }
        let second = null;
        if (parallel && i+1 < count && !modem.busyIn('HIGH') && !modem.jam.HIGH.jammed &&
            (!group.owners || packet(i).length <= packet(i+1).length)) {
          // The higher index goes on Strong, ends last and requests the
          // receipt. The shorter packet goes on Quiet at the same instant.
          if (packet(i).length > packet(i+1).length)
            [group.packets[i], group.packets[i+1]] = [group.packets[i+1], group.packets[i]];
          second = packet(i++);
        }
        const bytes = packet(i), seconds = modem.airtime(bytes.length, mode);
        const label = (ringtone() ? 'ringtone' : mode) + (second ? ' dual' : '') + ' · ' + (i+1) + '/' + count;
        burstStatus = 'Sending ' + label;
        log('tx', 'TX ' + label + ' · ' + (bytes.length + (second?.length || 0)) + ' B · ' + seconds.toFixed(2) + ' s');
        lastMode = ringtone() ? 'RING' : mode; lastBand = packetBand(); say(burstStatus);
        const parts = second ? group.packets[i-1].concat(group.packets[i]) : group.packets[i];
        await transmit(parts, true, seconds, bytes, lastMode, lastBand, false, 1, second);
        stats.tx++; mac.done(Date.now(), group.key);
        if (i === count-1) {
          burstStatus = 'Waiting for a ' + mode + ' receipt';
          reply = await waitReceipt(id, hex(token), count);
          // The last index solicits the whole receipt bitmap. If that
          // index or the receipt disappeared, repeat it once with the
          // same token so the receiver can reuse its remaining bits.
          // One C32 retry can also save a long transfer from having to
          // resend every remaining fragment separately. Never accelerate
          // based on a recovered receipt.
          const probe = ((mode==='C64' || mode==='S96') && count>1) || (mode==='C32' && group.packets.length>1);
          if (!reply && group.compact && probe && !pairBusy() &&
              clearTurn(id,Date.now()) && link.get(id,Date.now())?.compact &&
              !modem.busy(busyThreshold(),packetBand()) && !modem.reading) {
            repeatedLast = true;
            log('tx','TX C32 · requesting the missing receipt for '+count+' packets');
            lastMode = 'C32'; lastBand = packetBand();
            const repeat = mode==='S96'
              ? wire.compactBurst(unhex(id),token,i,count,group.packets[i].map(x=>x.bytes)) : bytes;
            await transmit(group.packets[i], true, modem.airtime(repeat.length,'C32'), repeat,'C32',lastBand);
            stats.tx++; mac.done(Date.now(),group.key);
            reply = await waitReceipt(id,hex(token),count);
          }
        }
      }
    } catch (err) { log('err', mode + ' interrupted · ' + err.message); }
    finally { activeGroup = ''; }
    const mask = reply?.mask || 0, complete = mask === (1<<count)-1;
    link.result(id, Date.now(), complete && (!repeatedLast || mode==='C32'),
      !repeatedLast && reply?.speedUp, mode, !repeatedLast && reply?.wide,
      !repeatedLast && reply?.clear);
    ROOM.progress?.receipt(group.packets.slice(0,count), mask);
    group.packets = group.packets.filter((_,i) => i >= count || !(mask & (1<<i)));
    if (!complete) {
      log('info', mode + ' · missing receipt or packet');
      if (mode === 'C32') return fallback(group);
      burstStatus = mode==='S96' ? 'Retrying the encrypted message at the regular speed'
        : 'Retrying unconfirmed pieces at C32';
    } else {
      burstStatus = mode + ' · ' + count + (count === 1 ? ' packet confirmed' : ' packets confirmed');
      log('ok', burstStatus);
    }
    if (group.packets.length) {
      // A matching receipt hands us the next turn. Continue before normal
      // requests compete, after the replying microphone comes back online.
      if (reply && !pairBusy()) {
        activeGroup = group.key;
        await sleep(480);
        activeGroup = '';
        if (!pairBusy() && !modem.busy(busyThreshold(), packetBand())) return sendWindow(group);
      }
      queueGroup(group);
    }
    say(burstStatus);
  }
  // Reserve a short reply slot. The sender mutes its mic for 250 ms
  // after playback. Other phones still follow the longer normal MAC gap.
  async function sendReceipt(f, reply) {
    if (ackDue || pumping || pairBusy() || !modem.started) return;
    ackDue = true;
    try {
      await sleep(480);
      if (pairBusy() || modem.txBusy || modem.busy(busyThreshold(), packetBand()) || !burstEnabled()) return;
      const complete = reply.mask === (1<<reply.count)-1;
      const bytes = wire.receipt(f.to, f.token, reply.mask, complete && reply.fast, complete && reply.wide);
      await modem.send(bytes, ringtone() ? 'RING' : 'C32', packetBand());
      stats.tx++; mac.done(Date.now(), 'RECEIPT');
      // A complete single-burst message needs no continuation slot.
      // A queued reply can follow once the remote microphone recovers.
      // Keep the longer guard for missing pieces and multi-packet runs.
      const last = wire.parse(f.frames[f.frames.length-1]);
      const turn = txq[0]?.turn;
      const replyReady = complete && f.count === 1 && last?.type === 'FRAG' &&
        last.idx+1 === last.count && turn && txq[0].group && clearTurn(turn.peer,Date.now());
      // S96 always carries complete envelopes. A full bitmap means
      // there is no multi-fragment continuation to leave the air free for.
      const finished = f.sprint && complete && clearTurn(solePeer(),Date.now());
      mac.burstPauseUntil = Date.now() + (replyReady || finished ? 600 : 2500);
      if (replyReady) setTimeout(pump,610);
      log('tx', ringtone() ? 'TX ringtone receipt' : 'TX C32 receipt');
    } catch (err) { log('err', 'Receipt missed · ' + err.message); }
    finally { ackDue = false; }
  }
  // One-way neighbourhood delivery for a short, already verified public
  // post. The all-zero recipient reserves a single C32 burst without a
  // receipt. Ordinary sequence checks, author keys and signatures still
  // apply. The fallback remains the existing inventory and repair path.
  let localCandidate = null;
  function tryPendingPost() {
    if (!localCandidate) return;
    const {entry:e, push} = localCandidate;
    if (!mayShare() || Date.now()/1000-e.ts > 40) { localCandidate = null; return; }
    if (!mac.dense(Date.now())) return;
    localCandidate = null;
    if ([...push].some(item=>item.group) || e.seq+1 !== store.head(myShort) || !sharePost(myShort,e,true)) return;
    // Only remove the initial, unsolicited push. Keep any subsequently
    // requested repairs and negotiated transfers in the queue.
    for (let i=txq.length-1;i>=0;i--) if (push.has(txq[i])) txq.splice(i,1);
  }
  const broadcast = new Uint8Array(4), shares = new Map();
  const mayShare = () => ultrasound() && burstEnabled() && !modem.jam.LOW.jammed;
  const shareId = (short,seq) => hex(short)+'@'+seq;
  function sharePost(short, e, local = false, fromCrowd = false) {
    if (!mayShare() || (!fromCrowd && !mac.dense(Date.now())) || !e.body || e.type !== T.POST) return false;
    const chain = store.chains.get(hex(short)), ref = shareId(short,e.seq);
    if (!chain?.pub || chain.entries[e.seq] !== e || store.expired(e) || store.tier(short) === TIER.MUTED) return false;
    const parts = [wire.author(chain.pub),...wire.frags(short,e)];
    if (13 + parts.reduce((n,b)=>n+1+b.length,0) > 200) return false;
    const old = shares.get(ref);
    if (old && Date.now()-old.at < 90000) return false;
    const record = {at:Date.now(),copies:0, sent:0};
    shares.set(ref,record);
    if (shares.size > 100) shares.delete(shares.keys().next().value);
    const key = 'SHARE:'+ref;
    const current = () => shares.get(ref) === record && mayShare() &&
      (local || record.copies < 1) && Date.now()-record.at < 60000 &&
      store.chains.get(hex(short))?.entries[e.seq] === e && e.body && !store.expired(e) && store.tier(short) !== TIER.MUTED;
    const refresh = () => current() ? {key,bytes:wire.burst(broadcast,me(),0,1,parts)} : null;
    const schedule = () => {
      if (!current()) return;
      enqueue(key,null,local ? 1 : 1.8,true,refresh);
      const q = txq.find(x => x.key === key);
      if (q) {
        q.mode = 'C32';
        q.onShared = () => {
          record.sent++;
          if (!record.copies && record.sent === 1)
            setTimeout(()=>{ if (!record.copies) schedule(); }, 11000+Math.random()*10000);
        };
      }
      pump();
    };
    if (local) schedule();
    else setTimeout(schedule,340+Math.random()*2600);
    return true;
  }
  // Two simultaneous decoder callbacks can finish in either order.
  // Keep same-second chat bubbles in the original sequence on clean
  // transfers. Never hold for a missing packet or alter a timestamp.
  const arrivals = new Map();
  function acceptBurst(f, mode, info, oneWay) {
    const first = f.compact && mode==='C64' && f.count>1 && wire.parse(f.frames[0]);
    const accept = () => { for (const part of f.frames) onFrame(part,mode,info,oneWay); };
    if (first?.seq !== SEAL || first.idx !== 0 || first.count !== f.frames.length) return accept();
    const key = hex(f.to)+hex(f.token);
    let batch = arrivals.get(key);
    if (!batch) {
      if (arrivals.size>=16) return accept();
      batch = new Map();
      arrivals.set(key,batch);
      setTimeout(()=>{
        arrivals.delete(key);
        for (const [,fn] of [...batch].sort((a,b)=>a[0]-b[0])) fn();
        renderAll();
      },50);
    }
    batch.set(f.index,accept);
  }
  function receiveBurst(f, mode, info) {
    const now = Date.now();
    mac.heard(now);
    if (f.type === 'RECEIPT') {
      f.clear = sprintClear(info);
      if (mode === 'C32' && link.accept(hex(f.from), hex(f.token), f)) {
        lastHeard = now;
        const device = devices.get(hex(f.from)); if (device) device.last = now;
      }
      return;
    }
    const oneWay = mode === 'C32' && f.count === 1 && eq(f.to,broadcast);
    if (oneWay) {
      const a = wire.parse(f.frames[0]), piece = f.frames[1] && wire.parse(f.frames[1]);
      if (a?.type === 'AUTHOR' && piece?.type === 'FRAG' && eq(shortOf(a.pub),piece.short)) {
        const rec = shares.get(shareId(piece.short,piece.seq));
        const entry = store.chains.get(hex(piece.short))?.entries[piece.seq];
        if (rec && entry?.body) {
          const expected = wire.frags(piece.short,entry);
          if (f.frames.length === expected.length+1 && expected.every((bytes,i)=>eq(bytes,f.frames[i+1]))) rec.copies++;
        }
        if (ultrasound()) mac.observe(now,hex(f.token),'BEACON',[shareId(piece.short,piece.seq+1)]);
      }
    }
    acceptBurst(f,mode,info,oneWay);
    if (!oneWay && isMe(f.to) && burstEnabled()) {
      reach.request = null;
      const healthy = burstSetting() === 'auto' && info?.quality >= (mode === 'C32' ? 0.96 : 0.91);
      // A C32 receipt for C32 data never enabled two bands in older
      // versions. Use that spare indication to accept S96 on a later send.
      // A C64/C96 receipt retains its original meaning.
      const wide = healthy && (mode==='C32' ? ultrasound() && f.count===1 && sprintClear(info)
        : mode==='S96' ? info.quality >= 0.93
        : ((mode==='C64' && info.quality >= 0.98) || (mode==='C96' && info.quality >= 0.93))
          && !modem.jam.HIGH.jammed);
      const reply = link.hear(hex(f.to)+hex(f.token), now, f, healthy, wide);
      if (reply) sendReceipt(f, reply);
    }
    burstStatus = 'Received ' + mode + ' · ' + f.frames.length + ' pieces';
    renderAll();
  }
  const busyThreshold = () => parseFloat($('busy').value);
  let pumping = false, blockedSince = 0;
  async function pump() {
    if (pairBusy() || pumping || ackDue || modem.txBusy || !modem.started || !txq.length) return;
    mac.ultrasound = packetMode();
    let now = Date.now();
    if (modem.busy(busyThreshold(), bandFor())) { mac.heard(now); if (ultrasound()) mac.carrier(now); }
    const queue = eligible(now);
    if (!queue.length) { blockedSince = 0; return; }
    const slot = shortTurn(queue[0],now);
    if (slot && now < slot.due) return;
    let item = mac.pick(now, queue, slot ? 480 : undefined), forced = false;
    if (item?.key === 'BEACON' && now < pair.quietUntil) return;
    if (item?.key === 'BEACON' && ultrasound() && !manualBeacon && !blobs.size &&
        !store.frontier().length && mac.skipBeacon(now,[])) {
      txq.splice(txq.indexOf(item),1); blockedSince = 0; scheduleBeacon(); return;
    }
    if (!item) {
      if (!blockedSince) blockedSince = now;
      // the band never goes quiet (a noisy room): go anyway after 90 s (frames last up to 14 s and come in runs),
      // unless an answer is coming or a frame is arriving right now
      if (now - blockedSince < 90000 || mac.awaiting(now) || modem.reading) return;
      item = queue[0]; forced = true;
    }
    pumping = true;
    try {
      // a short random delay and one more listen, so two phones waiting for the same silence rarely start together;
      // none while we are in the middle of our own run of frames
      if (!slot && !mac.holding(now)) {
        // Simultaneous starts are common. Give a device with messages the first
        // chance to announce them, and listen long enough to detect its marker.
        const startup = packetMode() && !mac.txAt && !lastHeard;
        const empty = startup && item.key === 'BEACON' && !store.frontier().length && !blobs.size;
        const stagger = ultrasound() ? mac.jitter(now,item.key) : 0;
        await sleep((empty ? 1800 : 0) + Math.random() * (startup ? 1500 : 600) + stagger);
      }
      now = Date.now();
      if (pairBusy() || (item.key === 'BEACON' && now < pair.quietUntil)) return;
      if (forced ? modem.reading : modem.busy(busyThreshold(), bandFor(item))) { mac.heard(now); return; }
      if (slot && (shortTurn(item,now) !== slot || modem.receiving || modem.reading)) return;
      if (ackDue || modem.txBusy || !modem.started) return;
      if (forced ? !eligible(now).includes(item) : mac.pick(now, eligible(now), slot ? 480 : undefined) !== item) return;
      const i = txq.indexOf(item); if (i < 0) return;
      txq.splice(i, 1);
      if (item.refresh) { const r = item.refresh(); if (!r) { blockedSince = 0; renderStatus(); return; } item.key = r.key; item.bytes = r.bytes; }
      blockedSince = 0;
      if (item.parcel) return await sendParcel(item);
      if (item.group) return await sendQueued(item.group);
      const mode = modeFor(item), band = bandFor(item);
      const parts = [item];
      let bytes = item.bytes, label = item.key;
      if (item.key.startsWith('FRAG:'+myHex+'#')) localCandidate = null;
      const thin = item.key === 'BEACON' && mac.dense(now) && !reachSetting();
      const copies = mode === 'ULTRASOUND' && !thin ? reach.choose(now, item.key, reachSetting()) : 1;
      if (mode === 'RING' || (mode === 'ULTRASOUND' && (copies > 1 || now < checkedUntil || item.key === 'BEACON'))) {
        const offer = item.key === 'BEACON' && mode === 'ULTRASOUND' && copies === 1 && !ggSession(now) &&
          burstEnabled() && !modem.jam.LOW.jammed && now >= backoffUntil && reach.want(now) === 1 &&
          !mac.dense(now) && (bytes[6] === 0 || now < checkedUntil);
        bytes = wire.checked(bytes,undefined,offer);
      }
      // the many-tone speeds carry up to 200 bytes per transmission: several waiting data frames go out as one
      if (!item.key.startsWith('SHARE:') && modem.isWave(mode) && Mac.kind(item.key) === 'data') {
        const pack = [item.bytes]; let size = 2 + item.bytes.length;
        for (let j = 0; j < txq.length;) { const x = txq[j]; if (!x.group && !x.parcel && !x.key.startsWith('SHARE:') && Mac.kind(x.key) === 'data' && size + 1 + x.bytes.length <= 200) { parts.push(x); pack.push(x.bytes); size += 1 + x.bytes.length; txq.splice(j, 1); } else j++; }
        if (pack.length > 1) { bytes = wire.pack(pack); label += ' +' + (pack.length - 1) + ' more'; }
      }
      renderStatus();
      const fast = mode === 'ULTRASOUND' && copies === 1 && now < checkedUntil && now < fastUntil && !item.robust && item.key.startsWith('FRAG:');
      const seconds = modem.airtime(bytes.length, mode, fast, copies);
      // The inventory was refreshed above. A periodic timer must not
      // duplicate that announcement while it is still playing.
      if (item.key === 'BEACON' && ultrasound()) nextBeaconAt = now+1000*seconds+1500;
      if (copies > 1) longTx = { copies, until:now + 1000*seconds };
      log('tx', 'TX ' + label + ' (' + bytes.length + ' B, ' + mode.toLowerCase() + (fast ? ' fast burst' : copies > 1 ? ' ×' + copies : '') + (band !== 'LOW' ? ', ' + Bands.NAME[band].toLowerCase() + ' band' : '') + ', ~' + seconds.toFixed(1) + 's)');
      lastMode = mode; lastBand = band;
      if (Mac.kind(item.key) === 'data') say('Sending to the phone nearby…');
      await transmit(parts, false, seconds, bytes, mode, band, fast, copies);
      if (item.onShared) item.onShared();
      longTx = null;
      if (mode === 'ULTRASOUND' || mode === 'RING') {
        reach.sent(Date.now(), item.key, copies);
        if (item.key.startsWith('WANT:') && [BurstLink.AUTO,BurstLink.BASE].includes(wire.parse(bytes)?.gear & 15))
          mac.burstPauseUntil = Date.now() + 8700;
      }
      stats.tx++; mac.done(Date.now(), item.key);
      // Leave a turn for a new write on the other device between old pieces.
      // This changes only the gap, never the signal or its repetition count.
      if (mode==='ULTRASOUND' && historical(item)) conversation.yieldUntil = Date.now()+2300;
      if (item.key === 'BEACON') {
        scheduleBeacon();
        // If simultaneous starts masked both new-message beacons, probe
        // once sooner with the normal range escalation. Any received
        // signal or newer schedule cancels this earlier turn.
        const w = waitingWrite, at = Date.now(), scheduled = nextBeaconAt;
        if (w && at < w.until && mode === 'ULTRASOUND' && copies === 1 && !mac.dense(at)) {
          setTimeout(()=>{
            if (waitingWrite !== w || scheduled !== nextBeaconAt || !ultrasound() ||
                Date.now() >= w.until || !burstEnabled() || mac.heardAt >= at ||
                modem.txBusy || modem.reading || pairBusy() || mac.dense(Date.now()) ||
                sends.has(hex(w.short)+'#'+w.seq)) return;
            waitingWrite = null;
            sendBeacon('retry');
          },2800+Math.random()*1800);
        }
      }
      if (item.key.startsWith('WANT_FRAG:')) {
        const p = partials.get(item.key.slice('WANT_FRAG:'.length));
        if (p) p.asked++;
      }
      await sleep(300 + Math.random() * 300);
    } catch (e) { log('err', 'tx failed: ' + e.message); }
    finally { longTx = null; pumping = false; renderStatus(); if (txq.length) setTimeout(pump, 0); }
  }

  // ---------- protocol ----------
  function scheduleBeacon() {
    lastBeaconAt = Date.now();
    const seeking = packetMode() && lastBeaconAt - lastHeard > 60000 && lastBeaconAt - startedAt < 60000;
    nextBeaconAt = lastBeaconAt + (seeking ? 8000 + Math.random() * 6000 : 20000 + Math.random() * 10000);
  }
  let manualBeacon = false;
  function sendBeacon(reason) {
    if (reason === 'manual') manualBeacon = true;
    if (reason === 'periodic' && ultrasound() && Date.now()<conversation?.resume && !manualBeacon && !waitingWrite) {
      nextBeaconAt = conversation.resume; return;
    }
    scheduleBeacon();
    const build = () => {
      const items = beaconItems().filter(it=>it.next!==SEAL || manualBeacon ||
        !chatting(Date.now()) || !conversation.history.has(hex(it.short)));
      const shared = mayShare() && items.length && items.every(it=>{
        const rec = shares.get(shareId(it.short,it.next-1));
        return it.next !== SEAL && rec && (rec.sent || rec.copies) && Date.now()-rec.at < 65000;
      });
      if (ultrasound() && items.length && !manualBeacon && (shared || mac.skipBeacon(Date.now(),items.map(x=>hex(x.short)+'@'+x.next)))) {
        scheduleBeacon();
        return null;
      }
      manualBeacon = false;
      return { key:'BEACON', bytes:wire.beacon(me(),items) };
    };
    // Avoid interrupting a transfer with a periodic beacon that advertises
    // the very entry the other phone is still putting together.
    enqueue('BEACON', null, packetMode() ? 7 : 3, true, build);
    if (reason) log('info', 'beacon (' + reason + ')');
  }

  // Always include our own chain and the two newest sealed messages.
  // Rotate the remaining chains and messages through the space left.
  let blobTurn = 0, chainTurn = 0, startedAt = 0;
  function beaconItems() {
    const all = store.frontier(), ids = blobs.ids(), limit = packetMode() ? 8 : 22;
    const own = all.find(it => eq(it.short, myShort)), ch = own ? [own] : [];
    const others = all.filter(it => it !== own), chainSlots = limit - Math.min(ids.length, packetMode() ? 3 : 6) - ch.length;
    for (let i = 0; i < Math.min(others.length, chainSlots); i++) ch.push(others[(chainTurn + i) % others.length]);
    chainTurn += chainSlots;
    const room = Math.min(6, limit - ch.length), pick = ids.slice(0, 2), rest = ids.slice(2);
    for (let i = 0; i < rest.length && pick.length < room; i++) pick.push(rest[(blobTurn + i) % rest.length]);
    blobTurn += Math.max(1, room - 2);
    return [...ch, ...pick.slice(0, room).map(h => ({ short: unhex(h), next: SEAL }))];
  }

  // one transmission arrived: one frame, or several packed together
  function onAir(bytes, mode, info) {
    if (ringtone() || mode === 'RING') {
      if (!ringtone() || mode !== 'RING' || info?.band !== 'AUD') return;
      const packet = wire.readBurst(bytes);
      if (packet) return receiveBurst(packet, 'C32', info);
      // Ringtone uses single checked frames for control and for repairs.
      // Never treat the sample sound or unframed data as a peer.
      if (!wire.parse(bytes)?.checked) return;
    }
    if (mode === 'S96') {
      if (!ultrasound() || (info?.band && info.band!=='LOW')) return;
      const packet = wire.readSprint(bytes);
      if (packet) return receiveBurst(packet,mode,info);
      stats.bad++; return;
    }
    if (mode === 'C32' || mode === 'C64' || mode === 'C96') {
      const packet = wire.readBurst(bytes);
      if (packet) return receiveBurst(packet, mode, info);
      const f = wire.parse(bytes);
      if (f?.type !== 'PING' && !(mode === 'C32' && f?.type === 'PAIR' && f.checked && ultrasound())) { stats.bad++; return; }
    }
    const parts = wire.unpack(bytes) || [bytes];
    let data = false;
    for (const p of parts) if (onFrame(p, mode, info)) data = true;
    if (data) gear.ok(mode, Date.now());
    renderAll();
  }
  // returns true for a data frame (a piece of an entry or a key)
  function onFrame(bytes, mode, info, oneWay = false) {
    const f = wire.parse(bytes), now = Date.now();
    if (!f) { stats.bad++; mac.heard(now); log('err', 'RX undecodable frame (' + bytes.length + ' B)'); return false; }
    if (f.from && isMe(f.from)) return false;
    if (f.type==='PARCEL_ACK') {
      const w = waitingParcel;
      if (mode==='ULTRASOUND' && ultrasound() && w && hex(f.from)===w.peer && eq(f.token,w.token)) {
        mac.heard(now); lastHeard = now; stats.rx++;
        const d = devices.get(w.peer); if (d) d.last = now;
        waitingParcel = null; w.resolve(true);
      }
      return false;
    }
    if (f.type==='PARCEL' && (mode!=='ULTRASOUND' || !ultrasound() || Seal.Blobs.check(f.blob)!=='ok')) return false;
    if (f.type === 'PAIR' && ((f.modern && !f.checked) || (f.to && (!pair.on || !eq(f.to, pair.id))))) return false;             // our own echo
    if ((mode === 'ULTRASOUND' || mode === 'RING') && f.from) checkedUntil = f.checked ? now + 180000 : 0;
    if (f.type === 'FRAG' || f.type === 'AUTHOR') mac.burstPauseUntil = 0;
    if (f.type === 'PING') { mac.heard(now); lastHeard = now; log('rx', 'RX PING ' + hex(f.from) + ' #' + f.n + ' (range test)'); return false; }
    mac.heard(now); lastHeard = now; stats.rx++;
    if (mode === 'ULTRASOUND' || mode === 'RING') {
      if (mode === 'ULTRASOUND') ultraRx++;
      reach.heard(now, info || {}, f);
      if (info?.combined) stacked++;
      if (info?.fast) ultraFast++;
      clearUntil = f.checked && info?.quality >= 0.55 && !(info.copies > 1 || info.combined || info.timed) ? now + 45000 : 0;
      // Three-block symbols naturally give lower margins than six.
      goodUntil = f.checked && info?.quality >= (info?.fast ? 0.65 : 0.90) ? now + 45000 : 0;
    }
    rxMode = mode ? ' [' + mode.toLowerCase() + (info?.fast ? ' fast burst' : '') + (f.checked ? ', CRC ok' : '') + ']' : '';
    if (info?.copies > 1) {
      const detail = info.combined ? 'combined ' + info.used + ' copies (' + info.method + ')' : 'one copy readable';
      rxMode += ' [×' + info.copies + ', ' + detail + ']';
      log('ok', 'Long range ×' + info.copies + ' · ' + detail + ' · checksum verified');
    }
    if (f.from) { const k = hex(f.from), d = devices.get(k) || { first: now }; d.last = now; devices.set(k, d); if (devices.size > 50) devices.delete(devices.keys().next().value); }
    if (f.gear !== undefined) {
      const modern = (mode === 'ULTRASOUND' || mode === 'RING') && f.checked;
      if (f.type === 'WANT' && f.from) {
        const offer = modern && info?.quality >= 0.4 && !(info.copies > 1) ? f.gear & 15 : 0;
        link.offer(hex(f.from),now,offer,!!(f.gear & KEY) && mode === 'ULTRASOUND');
      }
      f.needKey = modern && f.type === 'WANT_FRAG' && !!(f.gear & KEY);
      fastUntil = modern && f.type === 'WANT' && (f.gear & QUICK) ? now + 90000 : 0;
      f.gear &= 63;
      if (modern && [Reach.DOUBLE, Reach.FOUR, BurstLink.AUTO, BurstLink.BASE].includes(f.gear & 15)) f.gear &= 0x30;
      if (!Bands.of(f.gear >> 4)) f.gear &= 15;
      peerGear = { g: f.gear & 15, at: now }; const b = Bands.of(f.gear >> 4); if (b) peerBand = { b, at: now };
    }

    if (ultrasound()) {
      const keys = f.items ? f.items.map(x=>hex(x.short)+'@'+x.next) :
        f.reqs ? f.reqs.map(x=>hex(x.short)+'@'+x.from) :
        [];
      mac.observe(now, f.from && hex(f.from), f.type, keys);
    }
    if (f.type==='PARCEL') {
      const id = Seal.blobId(f.blob), k = hex(id);
      if (!blobs.has(k)) gotBlob(id,f.blob);
      const saved = blobs.get(k);
      // Confirm the exact ciphertext, never whether it decrypted.
      if (isMe(f.to) && saved && eq(saved,f.blob)) acknowledgeParcel(f);
      return true;
    }
    if (f.type === 'BEACON') {
      // A clean single-copy beacon can offer base bursts for a local
      // write in the reverse direction. A weak or repeated probe cannot.
      if (f.c32 && !pair.on && mode === 'ULTRASOUND' && info?.quality >= 0.8 &&
          readyForBurst(now) && clearTurn(hex(f.from),now)) offerDirect(hex(f.from),now);
      log('rx', 'RX BEACON from ' + hex(f.from) + rxMode + ': ' + f.items.map(i => hex(i.short) + (i.next === SEAL ? ' sealed' : '@' + i.next)).join(' '));
      // Even an older peer puts its newest sealed write first. It may
      // advertise a fresh text instead of pushing it after confirmation.
      let newest = true;
      for (const it of f.items) {
        if (it.next === SEAL) { noteBlob(it.short,newest); newest = false; }
        else notePeer(it.short,it.next);
      }
      const w = wantNow();
      say(w ? 'A phone nearby has messages this one lacks. Asking for them…' : 'A phone is nearby. Nothing new to fetch from it.');
      const request = askWant();
      if (request && mode === 'ULTRASOUND' && readyForBurst(now) && !reach.retry(now,request.key))
        giveTurn(request,hex(f.from));
      if (!w && f.c32 && readyForBurst(now)) tryOfferedWrite(f,now);
      // do they lack anything of ours? tell them what we hold soon
      const theirs = new Map(f.items.map(i => [hex(i.short), i.next]));
      const theyLack = store.frontier().some(it => (theirs.get(hex(it.short)) || 0) < it.next);
      if (theyLack && now - lastBeaconAt > 8000) nextBeaconAt = Math.min(nextBeaconAt, now + 2000 + Math.random() * 3000);
    }
    else if (f.type === 'WANT') {
      const peer = hex(f.from);
      const requested = reach.choose(now,'FRAG:'+hex(f.reqs[0].short)+'#'+f.reqs[0].from+'/',reachSetting());
      const reply = burstMode(peer, now) ? ' · packed bursts requested' : ringtone() ? ' · audible ringtone' : ultrasound() ? (requested > 1 ? ' · requested ×' + requested : fastUntil > now ? ' · fast burst requested' : ' · standard ultrasound') :
        f.gear === undefined ? '' : ' · speed ' + (Gear.LADDER[f.gear & 15] || '?').toLowerCase() + (f.gear >> 4 ? ', ' + Bands.NAME[Bands.of(f.gear >> 4)].toLowerCase() + ' band' : '');
      log('rx', 'RX WANT from ' + hex(f.from) + rxMode + ': ' + f.reqs.map(r => hex(r.short) + (r.from === SEAL ? ' sealed' : '@' + r.from)).join(' ') + reply);
      const before = mode === 'ULTRASOUND' && f.checked && burstMode(peer,now) ? new Set(txq) : null;
      let budget = packetMode() ? 2 : peerGear.g >= Gear.LADDER.length - 1 ? 8 : 3;
      for (const r of f.reqs) {
        if (budget <= 0) break;
        if (r.from === SEAL) { if (blobs.has(hex(r.short))) { sendBlob(r.short, 0, peer); budget--; } continue; }
        const c = store.chains.get(hex(r.short));
        if (!c || !c.pub || store.tier(c.short) === TIER.MUTED) continue;
        if (r.from === 0) enqueue('AUTHOR:' + hex(r.short), wire.author(c.pub), 4, false);
        for (let s = r.from; s < c.entries.length && budget > 0; s++, budget--) sendEntry(r.short, c.entries[s], 0, peer);
      }
      if (before) giveTurn(txq.find(x=>!before.has(x) && x.group?.peer === peer),peer);
    }
    else if (f.type === 'WANT_FRAG' && f.seq === SEAL) {
      if (blobs.has(hex(f.short))) { log('rx', 'RX WANT_FRAG sealed ' + hex(f.short) + ': needs ' + f.need + ' more' + rxMode); sendBlob(f.short, f.need); }
    }
    else if (f.type === 'WANT_FRAG') {
      const c = store.chains.get(hex(f.short));
      if (c && c.pub && f.seq < c.entries.length && store.tier(c.short) !== TIER.MUTED) {
        log('rx', 'RX WANT_FRAG ' + hex(f.short) + '#' + f.seq + ': needs ' + f.need + ' more piece' + (f.need === 1 ? '' : 's') + rxMode);
        if (f.needKey) enqueue('AUTHOR:' + hex(f.short), wire.author(c.pub), 4, true);
        sendEntry(f.short, c.entries[f.seq], f.need);
      }
    }
    else if (f.type === 'FRAG') { onFrag(f, oneWay); return true; }
    else if (f.type === 'WANT_AUTHOR') {
      const c = store.chains.get(hex(f.short));
      if (c && c.pub && store.tier(f.short) !== TIER.MUTED) enqueue('AUTHOR:' + hex(f.short), wire.author(c.pub), 4, false);
    }
    else if (f.type === 'PAIR') { onPair(f, mode, info); return false; }
    else if (f.type === 'AUTHOR') {
      const s = shortOf(f.pub);
      log('rx', 'RX AUTHOR ' + hex(s) + rxMode);
      try { const c = store.chain(s, f.pub); store.drainPending(c); } catch (e) { log('err', e.message); }
      afterInsert(s);
      return true;
    }
    return false;
  }

  // ---------- pieces ----------
  // An entry goes on the air as its k pieces plus spare pieces (core.js): any k that arrive give it back, so a lost
  // piece is made good by the next spare without anyone asking for it. How many spares: enough for the losses the
  // other phones report. A phone that still lacks pieces says how many; it gets that many new spares and some more.
  const sends = new Map();      // author#seq -> { at: last send, x: next spare to send, n: pieces sent }
  let spareRate = 0;            // spares per piece: none until a phone reports losses, then as many as they need
  const sendEntry = (short, e, need = 0, peer = solePeer()) => sendData(short, e.seq, RN.entryBytes(e), need, peer);
  const sendBlob = (id4, need = 0, peer = solePeer()) => { const b = blobs.get(hex(id4)); if (b) sendData(id4, SEAL, b, need, peer); };
  function sendData(short, seq, data, need, peer) {
    const frags = wire.fragsOf(short, seq, data), k = frags.length, key = hex(short) + '#' + seq, now = Date.now();
    if (seq===SEAL && (waitingParcel?.key===key || txq.some(x=>x.parcel?.key===key))) return;
    const old = sends.get(key), s = old && old.k === k ? old : { k, at: 0, x: k, n: 0 }, again = now - s.at < 180000;
    need = Math.min(k, need);
    const prefix = 'FRAG:'+key+'/';
    if (activeGroup === prefix+'burst' || activeKeys.has(prefix+'burst')) return;
    if (packetMode()) {
      const queued = txq.filter(x=>x.key.startsWith(prefix));
      if (queued.length) {
        // A repair can arrive while an older transfer is yielding to chat.
        // Reuse its pieces and honor the new protection request immediately.
        if (need) for (const part of queued) { part.repair = true; part.robust = true; }
        return;
      }
    }
    if (!packetMode() && need && s.n) {      // what they lack tells how many of ours were lost
      const lost = Math.min(0.9, Math.max(0, 1 - Math.max(0, k - need) / s.n));
      spareRate = Math.min(2, Math.max(0, 0.5 * spareRate + 0.5 * (1.3 * lost / (1 - lost) + 0.1)));
    }
    s.at = now; sends.delete(key); sends.set(key, s); if (sends.size > 500) sends.delete(sends.keys().next().value);
    const spare = n => {
      for (let i = 0; i < n; i++) {
        if (s.x > RN.MAX_SPARE) s.x = k;
        const x = s.x++;
        const spareItem = enqueue('FRAG:' + key + '/' + x, wire.spareOf(short, seq, data, x), need || packetMode() ? 5 : 6, need > 0 || again);
        if (need) spareItem.repair = true;
        s.n++;
      }
    };
    if (packetMode()) {
      if (!need && !again && burstMode(peer, now) &&
          reach.choose(now,'FRAG:'+key+'/',reachSetting())===1) {
        const idx = seq === SEAL ? -1 : txq.findIndex(x => x.key === 'AUTHOR:' + hex(short));
        const author = idx < 0 ? null : txq.splice(idx, 1)[0];
        const parts = frags.map((bytes, i) => ({ key:'FRAG:' + key + '/' + i, bytes }));
        queueGroup(makeGroup(peer, key, author, parts, spare));
        return;
      }
      // Any k pieces suffice. Send one spare per three pieces up front.
      // A repair gets fresh parity only, with more margin against further loss.
      if (need) spare(need + Math.ceil(need / 2));
      else {
        frags.forEach((fr, i) => enqueue('FRAG:' + key + '/' + i, fr, 5, again));
        spare(Math.ceil(k / 3));
      }
      return;
    }
    if (!need) { frags.forEach((fr, i) => enqueue('FRAG:' + key + '/' + i, fr, 5, again)); s.n += k; spare(Math.round(k * spareRate)); spareRate *= 0.97; }   // eases back while nobody asks
    else spare(need + Math.ceil(need * spareRate));
  }
  const partials = new Map();   // key author#seq -> { count, parts: Map piece → bytes, tail, last }
  const refused = new Set();
  function onFrag(f, oneWay) {
    const key = hex(f.short) + '#' + f.seq, sealed = f.seq === SEAL;
    if (sealed) { if (blobs.has(hex(f.short))) return; }
    else {
      if (f.seq < store.head(f.short)) return;               // already have this entry
      if (f.seq >= store.limit(f.short)) {                   // muted, or more than this phone carries for an author it does not know
        if (!refused.has(hex(f.short))) { refused.add(hex(f.short)); log('info', 'not storing more from ' + hex(f.short) + ' (limit for this author reached)'); }
        return;
      }
      const ch = store.chains.get(hex(f.short));
      if (ch && ch.pending.some(p => p.seq === f.seq)) return;   // already put together, waiting for the author's key
    }
    let p = partials.get(key);
    if (!p || p.count !== f.count) { if (partials.size >= 40) return; p = { short: f.short, seq: f.seq, count: f.count, parts: new Map(), tail: 0, last: 0, asked: 0 }; partials.set(key, p); }
    if (p.parts.has(f.idx)) return;
    p.last = Date.now(); p.asked = 0;
    p.parts.set(f.idx, f.data); if (f.last) p.tail = f.last;
    if (!sealed) notePeer(f.short, f.seq + 1);
    const have = p.parts.size;
    log('rx', 'RX FRAG ' + (sealed ? 'sealed ' + hex(f.short) : key) + (f.spare ? ' spare piece' : ' piece ' + (f.idx + 1) + ' of ' + f.count) + ' (have ' + Math.min(have, f.count) + ' of ' + f.count + ' needed)' + rxMode);
    say((sealed ? 'Receiving a sealed message: ' : 'Receiving a post from ' + nameOf(f.short) + ': ') + Math.min(have, f.count) + ' of ' + f.count + ' pieces.');
    if (have < f.count) return;
    partials.delete(key);
    if (sealed) return gotBlob(f.short, RN.assemble(p.parts, p.count, p.tail));
    const bytes = RN.assemble(p.parts, p.count, p.tail), e = bytes && RN.parseEntryBytes(bytes);
    if (!e || e.seq !== f.seq) { log('err', 'bad reassembly ' + key); return; }
    const r = store.accept(f.short, e);
    log(r === 'ok' ? 'ok' : (r === 'bad' || r === 'fork') ? 'err' : 'rx',
        'ENTRY ' + key + ' → ' + r + (r === 'ok' ? ' ✓ signature + chain verified' : ''));
    if (r === 'ok') { sharePost(f.short,e,false,oneWay); say('Received a post from ' + nameOf(f.short) + ' ✓'); if (ROOM.tab !== 'feed' && (e.type === T.POST || e.type === T.REPLY)) { unread++; renderTabs(); } }
    afterInsert(f.short);
  }
  // a whole sealed message: keep it to pass on, and read it if it is for us
  function gotBlob(id4, bytes) {
    const k = hex(id4);
    if (!bytes || !eq(Seal.blobId(bytes), id4)) { log('err', 'sealed message ' + k + ' did not match its id'); return; }
    const r = blobs.add(bytes);
    if (r === 'ok' && !peerBlobs.has(k)) holdInventory(Date.now());
    peerBlobs.delete(k);
    log(r === 'ok' ? 'ok' : 'rx', 'SEALED ' + k + ' → ' + (r === 'ok' ? 'carrying it' : r));
    if (r === 'ok') { const m = priv.open(bytes); if (m) onPrivate(m); else say('Carrying a sealed message for someone else.'); }
    askWant();
  }
  function onPrivate(m) {
    if (m.kind === Seal.K.KEY) log('ok', 'new receive key from contact ' + m.from);
    else if (m.kind === Seal.K.INVITE) log('ok', 'invited to a group by ' + m.from);
    else { log('ok', 'PRIVATE message ' + m.id + ' read ✓'); say('A private message arrived ✓'); try { navigator.vibrate && navigator.vibrate([60, 60, 60]); } catch (_) {} }
    privChanged();
  }
  // read whatever sealed messages are stored and not yet opened (after unlocking, or a new contact)
  let scanID = 0;
  function scanBlobs() {
    if (!priv.ready || !blobs.size) return;
    const run = ++scanID, ids = blobs.ids(), state = priv.s;
    let i = 0;
    function batch() {
      if (run !== scanID || !priv.ready || priv.s !== state) return;
      const end = performance.now() + 7;
      do {
        const k = ids[i++], bytes = blobs.get(k);
        if (bytes && !priv.seen(k)) { const m = priv.open(bytes); if (m) onPrivate(m); }
      } while (i < ids.length && performance.now() < end);
      if (i < ids.length) setTimeout(batch, 10);
    }
    setTimeout(batch, 0);
  }
  const privChanged = () => { renderTabs(); for (const f of ROOM.privListeners) try { f(); } catch (e) { console.error(e); } };
  // A newly written message can cross an incoming capability announcement.
  // Retain only its inventory reference, never a contact or plaintext.
  let waitingWrite = null;
  function tryOfferedWrite(f, now) {
    const w = waitingWrite, peer = hex(f.from);
    if (!w || now >= w.until || !clearTurn(peer,now) || !burstMode(peer,now) ||
        activeGroup || pair.on || !f.c32 || txq.some(x=>x.group || x.key.startsWith('FRAG:'))) return;
    const {short,seq} = w;
    waitingWrite = null;
    if (sends.has(hex(short)+'#'+seq) ||
        f.items.some(it=>eq(it.short,short) && (seq===SEAL ? it.next===SEAL : it.next>seq))) return;
    if (seq === SEAL) sendBlob(short,0,peer);
    else {
      const e=store.chains.get(myHex)?.entries[seq];
      if (!e?.body || store.expired(e) || e.type !== T.POST || shares.has(shareId(short,seq))) return;
      enqueue('AUTHOR:'+myHex, wire.author(id.pub),4,false);
      sendEntry(short,e,0,peer);
    }
    const item = txq.find(x=>x.key==='FRAG:'+hex(short)+'#'+seq+'/burst');
    if (item) giveTurn(item,peer);
  }
  function wrote(short,seq) {
    waitingWrite = null;
    const prefix = 'FRAG:'+hex(short)+'#'+seq+'/';
    const item = txq.find(x=>x.key === prefix+'burst');
    if (ultrasound()) {
      for (const part of txq) {
        if (part.key.startsWith(prefix) || (seq!==SEAL && part.key==='AUTHOR:'+hex(short)))
          part.prio = 2.25;
      }
      txq.sort((a,b)=>a.prio-b.prio);
    }
    if (item?.group && clearTurn(item.group.peer, Date.now())) {
      giveTurn(item,item.group.peer,true);
      // No extra announcement is needed ahead of a direct transfer.
      // Normal periodic discovery and the failed-receipt fallback remain.
      return;
    }
    if (chatting(Date.now()) && txq.some(x=>x.key.startsWith(prefix))) {
      setTimeout(pump,0); return;
    }
    if (ultrasound() && burstEnabled() && modem.started && !manualBeacon && !pairBusy() &&
        !mac.dense(Date.now()) && !txq.some(x=>x.group || x.key.startsWith('FRAG:'))) {
      waitingWrite = {short,seq,until:Date.now()+12000};
      if (!txq.some(x=>x.key === 'BEACON')) sendBeacon();
      // A local write needs no extra wait for the half-second UI tick.
      setTimeout(pump,0);
    } else nextBeaconAt = Math.min(nextBeaconAt,Date.now()+1500);
  }
  function canParcel(peer,size,now) {
    return ggSession(now,peer) && [76,100].includes(size) && modem.started &&
      now < checkedUntil && clearTurn(peer,now) && !burstMode(peer,now);
  }
  function fastParcel(now) {
    return conversation.fast && now < conversation.fastUntil && burstSetting()==='auto' &&
      now < goodUntil && now >= backoffUntil;
  }
  async function acknowledgeParcel(f) {
    if (ackDue || pairBusy() || !modem.started || modem.txBusy || reachSetting()>1) return;
    ackDue = true;
    try {
      await sleep(480);
      if (pairBusy() || !modem.started || !ultrasound() || reachSetting()>1 ||
          modem.txBusy || modem.reading || modem.receiving || modem.busy(busyThreshold(),'LOW')) return;
      const bytes = wire.checked(wire.parcelAck(f.to,f.token));
      await modem.send(bytes,'ULTRASOUND','LOW',false,1);
      stats.tx++; mac.done(Date.now(),'PARCEL_ACK');
      mac.burstPauseUntil = Date.now()+500;
      log('tx','TX sealed packet receipt');
    } catch (err) { log('err','Packet receipt missed · '+err.message); }
    finally { ackDue = false; }
  }
  async function sendParcel(item) {
    const {peer,blob,key,id} = item.parcel, now = Date.now();
    const session = conversation;
    if (canParcel(peer,blob.length,now)) {
      const fast = fastParcel(now), token = crypto.getRandomValues(new Uint8Array(4));
      const bytes = wire.checked(wire.parcel(unhex(peer),token,blob));
      const seconds = modem.airtime(bytes.length,'ULTRASOUND',fast,1);
      lastMode = 'ULTRASOUND'; lastBand = 'LOW';
      log('tx','TX sealed packet · ultrasound'+(fast?' fast':'')+' · '+seconds.toFixed(1)+' s');
      say('Sending to the phone nearby…');
      try {
        await transmit([item], true, seconds, bytes,'ULTRASOUND','LOW',fast,1);
        if (!modem.started) return;
        stats.tx++; mac.done(Date.now(),item.key);
        const ok = await new Promise(resolve=>{
          const w = waitingParcel = {key,peer,token,resolve};
          setTimeout(()=>{
            if (waitingParcel===w) { waitingParcel=null; resolve(false); }
          },3600);
        });
        ROOM.progress?.receipt([[item]], ok ? 1 : 0);
        if (ok) {
          log('ok','Nearby device confirmed the sealed packet');
          say('A nearby device received the sealed packet.');
          return;
        }
      } catch (err) { log('err','Packet interrupted · '+err.message); }
      // No reply can mean loss in either direction. Retry the same
      // ciphertext in protected small pieces plus fresh parity.
      session.packed = false;
      fastUntil = 0; backoffUntil = Date.now()+30000;
      log('info','No packet receipt. Retrying with protected pieces.');
    }
    if (!modem.started || !blobs.has(hex(id))) return;
    sendBlob(id,0,null); wrote(id,SEAL);
    for (const part of txq) if (part.key.startsWith('FRAG:'+key+'/')) part.robust=true;
  }
  function putBlob(b) {
    blobs.add(b, true);
    const id=Seal.blobId(b), now=Date.now(), peer=solePeer();
    holdInventory(now);
    if (canParcel(peer,b.length,now) && !pairBusy()) {
      waitingWrite = null;
      const item=enqueue('PARCEL:'+hex(id),null,2.25,true);
      item.parcel={peer,blob:b,id,key:hex(id)+'#'+SEAL};
      giveTurn(item,peer,true);
      return;
    }
    if (pushNow() || (chatting(now) && modem.started)) sendBlob(id);
    wrote(id,SEAL);
  }
  // First-pass data airtime only. Discovery, extra parity and responses
  // vary with the link and are not part of this estimate.
  ROOM.airtimeFor = (size, includeAuthor = false) => {
    const now = Date.now(), peer = solePeer(), mode = burstMode(peer, now);
    if (!includeAuthor && canParcel(peer,size,now))
      return modem.airtime(size+15,'ULTRASOUND',fastParcel(now),1).toFixed(1);
    const author = includeAuthor ? {bytes:wire.author(id.pub)} : null;
    const pieces = wire.fragsOf(myShort, includeAuthor ? 0 : SEAL, new Uint8Array(size));
    let seconds = 0;
    if (mode) {
      if (!includeAuthor && (size===76 || size===100) && sprintReady(peer,now))
        return modem.airtime(size+8,'S96').toFixed(1);
      const group = makeGroup(peer,'',author,pieces.map(bytes=>({bytes})));
      const state = link.get(peer,now);
      const wide = mode === 'C64' && state.wide;
      const length = p => group.compact ? wire.compactSize(p.map(x=>x.bytes)) :
        13 + p.reduce((n,x)=>n+x.bytes.length+1,0);
      const sizes = group.packets.map(length);
      for (let i=0;i<sizes.length;) {
        const count = Math.min(sizes.length-i,i===0 && !state.confirmed ? 1 : 4);
        const end = i+count;
        while (i<end) {
          let n=sizes[i++];
          if (wide && i<end && !modem.jam.HIGH.jammed) n=Math.max(n,sizes[i++]);
          seconds += modem.airtime(n,wide && count===1 ? 'C96' : mode);
        }
      }
    } else if (ringtone()) {
      if (author) seconds += modem.airtime(author.bytes.length + 5, 'RING');
      for (const f of pieces) seconds += modem.airtime(f.length + 5, 'RING');
    } else if (ultrasound()) {
      const copies = reach.choose(now, 'FRAG:', reachSetting());
      const fast = copies === 1 && now < checkedUntil && now < fastUntil;
      if (author) seconds += modem.airtime(author.bytes.length+5, 'ULTRASOUND', false, copies);
      for (const f of pieces) seconds += modem.airtime(f.length+5, 'ULTRASOUND', fast, copies);
    } else {
      if (author) pieces.unshift(author.bytes);
      const gear = modeFor({key:'FRAG:'});
      while (pieces.length) {
        const frames = [pieces.shift()];
        if (modem.isWave(gear)) while (pieces.length && wire.pack([...frames, pieces[0]]).length <= 200) frames.push(pieces.shift());
        seconds += modem.airtime(frames.length === 1 ? frames[0].length : wire.pack(frames).length, gear);
      }
    }
    return seconds.toFixed(1);
  };
  ROOM.sendPrivate = (tid, text, expH) => {
    const b = priv.write(tid, text, expH, !!$('compress').checked);
    ROOM.progress?.track(hex(Seal.blobId(b))+'#'+SEAL, b.length);
    putBlob(b); privChanged(); return b;
  };
  ROOM.createGroup = (name, cids) => { const g = priv.createGroup(name, cids); g.invites.forEach(putBlob); privChanged(); return g.gid; };
  ROOM.unlock = async pass => { const ok = await priv.unlock(pass); if (ok) { rotateKeys(); scanBlobs(); } privChanged(); return ok; };
  function rotateKeys() { const notes = priv.rotate(); if (notes.length) { notes.forEach(putBlob); log('info', 'new receive key; telling ' + notes.length + ' contact' + (notes.length > 1 ? 's' : '')); } }
  priv.onChange = () => {};
  // A duplicate fragment or a queued request is not progress. Count a retry
  // only once it goes on air, and back off when the other phone has left.
  let lastGapAsk = 0;
  function checkPartials() {
    const now = Date.now();
    const quiet = packetMode() ? 3500 : 6000;
    for (const [key, p] of partials) {
      if (now - p.last > 600000 || (p.seq === SEAL ? blobs.has(hex(p.short)) : p.seq < store.head(p.short) || p.seq >= store.limit(p.short)))
        partials.delete(key);
    }
    if (ackDue || activeGroup || now < mac.burstPauseUntil || modem.txBusy || modem.reading || mac.quietFor(now) < quiet || mac.awaiting(now)) return;
    if (now - lastGapAsk > (packetMode() ? 4000 : 20000)) {
      lastGapAsk = now;
      for (const c of store.chains.values()) {
        if (eq(c.short, myShort) || !c.pending.length) continue;
        const g = store.gap(c.short); if (!g) continue;
        if (g.author) askAuthor(c.short); else notePeer(c.short, g.from + 1);
      }
    }
    for (const [key, p] of partials) {
      const retry = p.asked >= 6 ? 45000 : packetMode() ? 9000 : 20000;
      if (now - p.last < quiet || mac.recently(now, 'WANT_FRAG:' + key, retry) ||
          txq.some(x => x.key === 'WANT_FRAG:' + key)) continue;
      const build = () => {
        const q = partials.get(key); if (!q || Date.now() - q.last < quiet) return null;
        const need = q.count - q.parts.size, missingKey = q.seq !== SEAL && !store.chains.get(hex(q.short))?.pub;
        backoffUntil = Date.now() + 60000;
        const id = 'WANT_FRAG:' + key;
        return need > 0 ? { key: id, bytes: wire.wantFrag(me(), q.short, q.seq, need, wish(true, missingKey, id)) } : null;
      };
      const b = build(); if (!b) continue;
      enqueue(b.key, b.bytes, 2, true, build);
      log('info', 'asking for ' + (p.count - p.parts.size) + ' more piece' + (p.count - p.parts.size === 1 ? '' : 's') + ' of ' + (p.seq === SEAL ? 'sealed ' + hex(p.short) : key));
    }
    askWant(); // a partial from a phone that left must not block other authors
  }
  // what any phone said it holds; asking is based on this
  function noteBlob(short,newest) {
    const k = hex(short);
    if (blobs.has(k)) return;
    const prior = peerBlobs.get(k);
    if (prior || peerBlobs.size < 200)
      peerBlobs.set(k,{short,at:Date.now(),fresh:prior ? prior.fresh : newest && chatting(Date.now())});
  }
  function notePeer(short, next) { const k = hex(short), o = peerHas.get(k); if (!o && peerHas.size >= 300) return; if (!o || next > o.next) peerHas.set(k, { short, next }); }
  // one WANT for everything phones nearby hold and we lack and are willing to carry, built when it goes out
  function wantNow() {
    const reqs = [];
    const now = Date.now();
    const single = ultrasound() && conversation && now<conversation.expires;
    for (const [k, x] of peerBlobs) {
      if (blobs.has(k) || now - x.at > 600000) { peerBlobs.delete(k); continue; }
      if (chatting(now) && !x.fresh) continue;
      if (reqs.length < (single ? 1 : 4) && !partials.has(k+'#'+SEAL)) reqs.push({short:x.short,from:SEAL});
    }
    for (const { short, next } of peerHas.values()) {
      const have = store.head(short); if (next <= have || have >= store.limit(short)) continue;
      const k = hex(short), c = store.chains.get(k);
      if (partials.has(k + '#' + have) || c?.pending.some(e => e.seq === have)) continue;
      if (store.tier(short) > TIER.UNKNOWN) reqs.unshift({ short, from: have });  // people we know first
      else reqs.push({ short, from: have });
    }
    if (!reqs.length) return null;
    const fresh = ultrasound() ? reqs.filter(w=>!mac.deferWant(now,hex(w.short)+'@'+w.from)) : reqs;
    if (!fresh.length) return null;
    const r = fresh.slice(0, packetMode() ? 4 : 10);
    const key = 'WANT:' + r.map(w => hex(w.short) + '@' + w.from).join(',');
    return { key, bytes: wire.want(me(), r, wish(false, false, key)) };
  }
  function askWant() {
    if (ultrasound() && (waitingParcel || txq.some(x=>x.parcel || (x.key.startsWith('FRAG:') && !historical(x))))) return;
    if (txq.some(x => x.key.startsWith('WANT:'))) return;   // one queued WANT is enough: it is rebuilt when it goes out
    const build = () => {
      const w = wantNow();
      return w && !mac.recently(Date.now(), w.key, packetMode() ? 9000 : 30000) ? w : null;
    };
    const w = build(); if (w) return enqueue(w.key, w.bytes, 2.5, true, build);
  }
  function askAuthor(short) {
    const key = 'WANT_AUTHOR:' + hex(short);
    if (mac.recently(Date.now(), key, packetMode() ? 9000 : 30000)) return;
    enqueue(key, wire.wantAuthor(me(), short), 2, true, () => store.gap(short)?.author ? { key, bytes: wire.wantAuthor(me(), short) } : null);
  }
  function afterInsert(short) {
    const g = store.gap(short); if (!g) return;
    if (g.author) askAuthor(short); else { notePeer(short, g.from + 1); askWant(); }
  }

  // ---------- adding a contact (seal.js explains why commit first, then reveal) ----------
  // Reserve turns for a short commit/commit/reveal/reveal exchange. A
  // directed commitment says "I heard yours". If that reply is lost, the
  // discovery packet is retried, rather than sending keys a peer cannot use.
  // Commands never enter the ordinary data queue or outlive their attempt.
  const pair = { on:false, peers:new Map(), noticeAt:0, recent:null, error:'', state:'' };
  const pairBusy = () => pair.on && (!!pair.job || !!pair.sending || !pair.complete);
  const pairFast = () => ultrasound() && burstEnabled() && !modem.jam.LOW.jammed;
  const pairWait = () => 490 + Math.random()*210; // sender mutes its mic for 250 ms after a frame
  function planPair(kind, peer, delay, retry = 0) {
    const job = pair.job = { kind, peer, retry, due:Date.now()+delay };
    setTimeout(() => { if (job === pair.job) pairTick(); }, delay + 1);
  }
  function pairTick() {
    if (!pair.on) return;
    const now = Date.now(), job = pair.job;
    if (!priv.ready) return ROOM.pair.stop();
    if (now - pair.at > 300000 && !pair.complete) return endPair('Pairing timed out. Open Add contact on both devices and try again.');
    if (!job || now < job.due || !modem.started || modem.txBusy || pair.sending || pumping || ackDue) return;
    const band = bandFor();
    // Respect real packets even in loud rooms. A high broadband level
    // by itself must not hold a contact invitation for the normal 90 s.
    if (modem.reading || modem.receiving || mac.quietFor(now) < 390 || (now-job.due < 2200 && modem.busy(busyThreshold(),band))) {
      if (modem.reading || modem.receiving) job.clearAfter = now + pairWait();
      pair.state = 'Waiting for a clear moment';
      return;
    }
    if (now >= (job.clearAfter || 0)) pairTransmit(job, band);
  }
  async function pairTransmit(job, band) {
    const { kind, peer:p, retry } = job, reveal = kind === 'R';
    // A first short exchange can use the existing protected Strong-band
    // modem. Retry on ggwave and honour forced range and ringtone settings.
    const classic = p ? !p.modern : retry % 4 === 3;
    const quick = pairFast() && !pair.c32Lost && !classic && retry < 2 && !p?.slow && (p?.[kind] || 0) < 2;
    const mode = ringtone() ? 'RING' : quick ? 'C32' : ultrasound() ? 'ULTRASOUND' : 'CHIRP6';
    const copies = mode === 'ULTRASOUND' ? reachSetting() || Math.max(reach.choose(Date.now(),'PAIR:',0), retry >= 4 ? 2 : 1) : 1;
    const from = pair.id;
    if (reveal && (!p?.commit || !pair.sentCommit)) return planPair('C',p,pairWait());
    let bytes;
    // Two simultaneous invitations can collide before either phone
    // detects a carrier. Keep the offer on one C32 retry. An older
    // invitation always receives a reply in the format it offered.
    // Unanswered invitations revert to regular ggwave after two tries.
    const extended = quick && (!p || !!p.compact);
    const packed = mode==='ULTRASOUND' && !classic && burstEnabled() &&
      (!p || (p.ggCompact ?? p.compact));
    const cleanGG = packed && copies===1 && p?.clearGG && (!p.sign || p.cleanKeysGG) && burstSetting()==='auto';
    const offerSprint = extended && burstSetting()==='auto' && (!p || p.offered);
    const fast = extended && burstSetting()==='auto' && p?.strongHello && (!p.sign || p.strongKeys);
    if (reveal) bytes = classic ? wire.pairReveal(from, id.pub, pair.box)
      : wire.pairKeys(from,p.from,id.pub,pair.box,!!p.sign,extended || packed,fast || cleanGG,
          offerSprint && p.clearHello && (!p.sign || p.clearKeys));
    else bytes = classic ? wire.pairCommit(from, pair.commit)
      : wire.pairHello(from,pair.commit,p?.from,extended || packed,offerSprint);
    bytes = wire.checked(bytes);
    pair.sending = job;
    pair.state = reveal ? 'Sending public keys' : p ? 'Replying to the other device' : 'Sending an invitation';
    const label = 'PAIR:' + kind, seconds = modem.airtime(bytes.length,mode,false,copies);
    log('tx','TX ' + label + ' · ' + mode + (copies > 1 ? ' ×' + copies : '') + ' · ' + seconds.toFixed(1) + ' s');
    lastMode = mode; lastBand = band;
    try {
      await modem.send(bytes,mode,band,false,copies);
      stats.tx++;
      if (!pair.on || pair.job !== job) return;
      pair.errors = 0;
      const now = Date.now();
      mac.txAt = now; mac.redraw();
      if (reveal) p.sentKeys = true;
      else { pair.sentCommit = true; if (classic) pair.sentClassic = true; }
      if (p) {
        p[kind] = (p[kind] || 0) + 1;
        if (!quick) p.slow = true;
      }
      pair.job = null;
      if (p?.sign && p.sentKeys) return finishPair(p);
      pair.state = !p ? 'Listening for the other device' : 'Waiting for public keys';
      // The peer can answer in its own short slot. Jitter avoids two
      // phones continually retrying together after a missed transmission.
      // Legacy devices reserve a longer turn and cannot acknowledge a
      // commitment directly. Do not overwrite the start of their reply.
      const wait = classic && p ? 4310 + Math.random()*1150 : !p ? 1480 + Math.random()*1580 :
        reveal ? 1370 + Math.random()*920 : 2750 + Math.random()*960;
      const again = classic && p ? (reveal ? 'C' : 'R') : kind;
      planPair(again, p, wait, retry+1);
    } catch (e) {
      if (!pair.on || pair.job !== job) return;
      log('err','Pairing interrupted · ' + e.message);
      if (++pair.errors >= 3) return endPair('Could not play the pairing sound. Check the speaker and try again.');
      pair.state = 'Retrying the exchange';
      planPair(kind, p, 800 + Math.random()*500, retry+1);
    } finally {
      if (pair.sending === job) pair.sending = null;
    }
  }
  function finishPair(p) {
    // A user who presses Done immediately must not cancel the return
    // reveal. Do not display the code until that frame has finished.
    pair.job = null;
    if (p.code) return;
    p.code = Seal.checkCode(id.pub, pair.box, p.sign, p.box);
    p.known = store.nameOf(shortOf(p.sign));
    pair.complete = true;
    pair.quietUntil = Date.now()+2900;
    if (ultrasound()) {
      conversation = { peer:hex(p.from), history:new Set(blobs.ids()), until:Date.now()+45000,
        expires:Date.now()+180000, yieldUntil:0 };
      for (const known of peerBlobs.values()) known.fresh=false;
      holdInventory(Date.now());
    }
    log('ok', 'Public keys verified against the commitment. Compare the codes.');
    try { navigator.vibrate && navigator.vibrate(80); } catch (_) {}
    privChanged();
  }
  function onPair(f, mode, info) {
    const quality = info?.quality;
    const now = Date.now(), k = hex(f.from);
    if (!pair.on) {
      // A second tap often comes just after the first invitation. Only
      // cache commitments, never reply or retain keys without a user tap.
      if (f.commit && !f.to && !eq(f.commit, pair.commit || [])) {
        // Hold an idle beacon briefly so a second tap can reply. Do
        // not block data, or extend this grace period on every retry.
        if (now - pair.noticeAt > 15000) pair.quietUntil = now + 9000;
        if (mode === 'C32' || !pair.recent || pair.recent.mode !== 'C32' ||
            now-pair.noticeAt > 6000 || !eq(pair.recent.f.from,f.from) || !eq(pair.recent.f.commit,f.commit))
          pair.recent = { f, mode, info };
        pair.noticeAt = now;
        log('info','A nearby device is adding a contact'); privChanged();
      }
      return;
    }
    if (!priv.ready || eq(f.from, pair.id) || now - pair.at > 300000) return;
    let p = pair.peers.get(k);
    if (f.commit) {
      if (eq(f.commit,pair.commit) || (p && !eq(p.commit,f.commit))) return;
      if (!p) {
        if (pair.complete || pair.peers.size >= 8) return;
        p = { from:f.from, commit:f.commit, modern:!!f.modern };
        pair.peers.set(k,p);
      }
      p.modern ||= !!f.modern;
      if (mode==='ULTRASOUND') {
        p.ggCompact = !!f.compact;
        p.clearGG = f.checked && quality>=0.90 && !(info?.copies>1 || info?.combined || info?.timed);
      }
      if (mode === 'C32') {
        p.shortHeard = true;
        p.compact = !!f.compact;
        p.strongHello = quality >= 0.96;
        p.offered = !!f.sprint;
        p.clearHello = sprintClear(info);
      }
      // A previous short invitation proves the receiver handled it, even
      // if a slower discovery retry arrived just as the person tapped Add.
      if (mode !== 'C32' && (!p.shortHeard || f.to)) p.slow = true;
      // An addressed answer means they have our commitment. A broadcast
      // alone does not. Older peers use the original alternating exchange.
      const ready = p.modern ? f.to && pair.sentCommit : pair.sentClassic;
      log('rx','RX PAIR commitment' + rxMode);
      pair.state = 'Device found. Exchanging keys';
      planPair(ready ? 'R' : 'C',p,pairWait());
    } else {
      if (!p || !pair.sentCommit || p.modern !== !!f.modern || eq(f.sign,id.pub) || eq(f.box,pair.box)) return;
      if (!eq(Seal.commitOf(f.sign,f.box),p.commit)) {
        log('err','Public keys did not match the earlier commitment. Ignored.');
        return;
      }
      if (mode !== 'C32') p.slow = true;
      p.keysAt = now;
      p.packed = mode==='ULTRASOUND' && f.checked && f.modern && f.compact;
      p.cleanKeysGG = p.packed && quality>=0.90 && !(info?.copies>1 || info?.combined || info?.timed);
      p.fastGG = f.fast && p.clearGG && p.cleanKeysGG;
      p.sign = f.sign; p.box = f.box; p.c32KeysAt = mode === 'C32' ? now : 0;
      p.accepted = p.compact && !!f.compact && mode === 'C32';
      p.strongKeys = quality >= 0.96;
      p.clearKeys = sprintClear(info);
      p.sprint = p.offered && f.sprint && p.clearHello && p.clearKeys;
      p.fast = p.accepted && f.fast && p.strongHello && p.strongKeys;
      if (p.sentKeys && (f.answered || !p.modern)) return finishPair(p);
      // A repeated unacknowledged reveal means our reply may have been lost.
      pair.state = 'Finishing the exchange';
      planPair('R',p,pairWait());
    }
    privChanged();
  }
  function endPair(error = '') {
    const sending = pair.sending;
    if (conversation && !conversation.confirmed) {
      conversation = null;
      nextBeaconAt = Math.min(nextBeaconAt,Date.now()+1500);
    }
    pair.on = false; pair.job = pair.sending = null;
    pair.error = error; pair.quietUntil = 0; pair.recent = null; pair.noticeAt = 0;
    pair.peers.clear();
    if (sending) modem.cancelSend();
    privChanged();
  }
  ROOM.pair = {
    get on() { return pair.on; }, get noticeAt() { return pair.noticeAt; },
    get error() { return pair.error; }, get state() { return pair.state; },
    get elapsed() { return pair.on ? (Date.now()-pair.at)/1000 : 0; },
    get step() {
      if (!pair.on) return 0;
      if ([...pair.peers.values()].some(p => p.added)) return 4;
      return pair.complete ? 3 : pair.peers.size ? 2 : 1;
    },
    get mode() { return ringtone() ? 'Ringtone' : ultrasound() ? 'Ultrasound' : 'Chirp'; },
    async start() {
      if (!priv.ready || pair.on) return;
      const box = priv.lasting.pub, attempt = {};
      conversation = null;
      Object.assign(pair, { on:true, c32Lost:false, attempt, id:me(), box, commit:Seal.commitOf(id.pub,box),
        at:Date.now(), sentCommit:false, sentClassic:false, errors:0, error:'', state:'Starting the microphone',
        peers:new Map(), complete:false, job:null, sending:null });
      privChanged();
      if (!modem.started) await start();
      else if (modem.ctx?.state === 'suspended' || modem.ctx?.state === 'interrupted') {
        try { await modem.ctx.resume(); } catch (_) {}
      }
      if (!pair.on || pair.attempt !== attempt) return;
      if (!modem.started) return endPair('Microphone unavailable. Allow microphone access for this page and try again.');
      if (modem.ctx?.state && modem.ctx.state !== 'running')
        return endPair('Audio is paused. Bring this page to the front and try again.');
      if (modem.stream && !modem.stream.getAudioTracks().some(track => track.readyState === 'live'))
        return endPair('The microphone disconnected. Reload this page to reconnect it.');
      pair.state = 'Listening for the other device';
      const recent = pair.recent;
      pair.recent = null;
      if (recent && Date.now()-pair.noticeAt < 12000) onPair(recent.f, recent.mode, recent.info);
      pair.noticeAt = 0;
      if (!pair.job) planPair('C',null,130 + Math.random()*1340);
      privChanged();
    },
    stop() { endPair(); },
    found() { return [...pair.peers.entries()].filter(([, p]) => p.code).map(([k, p]) => ({ k, code:p.code, known:p.known, added:p.added, cid:hex(shortOf(p.sign)) })); },
    listening() { return pair.on && !pair.complete; },
    reject(k) {
      if (pair.on && pair.peers.has(k)) endPair('Codes did not match. No contact was added. Try again with only the two devices nearby.');
    },
    confirm(k, name) {
      const p = pair.peers.get(k);
      if (!pair.on || !priv.ready || !p?.code || !eq(pair.box,priv.lasting.pub)) return null;
      const known = priv.contact(hex(shortOf(p.sign)));
      if (known && known.sign !== RN.b64(p.sign)) { pair.error = 'This contact ID is already in use. The existing contact was kept.'; privChanged(); return null; }
      const cid = priv.addContact(p.sign,p.box,name || known?.name || p.known || '',p.code);
      if (!cid) { pair.error = 'Could not save this contact. Free some browser storage and tap Yes again.'; privChanged(); return null; }
      pair.error = ''; p.added = true;
      const now = Date.now();
      if (ultrasound() && conversation?.peer === k && now-p.keysAt < 60000) {
        Object.assign(conversation,{ confirmed:true, until:now+45000, packed:!!p.packed, packedUntil:p.keysAt+180000,
          fast:!!p.fastGG, fastUntil:p.keysAt+20000 });
        holdInventory(now);
        log('info','Ready for messages · background sync will resume after 45 seconds of inactivity');
      }
      if (p.modern && p.shortHeard && !p.slow && now-p.c32KeysAt < 60000 &&
          clearTurn(k,now) && (p.accepted || !link.get(k,now))) {
        // Confirming the contact can authorize a first C64 trial only
        // on a fresh, mutually clear path. C96 and the second band still
        // require an excellent C64 receipt.
        const fast = p.fast && burstSetting()==='auto' && now-p.c32KeysAt < 20000;
        offerDirect(k,p.c32KeysAt,p.accepted,!!fast,!!p.sprint);
        // The checked C32 reveal also proved support for checked ggwave
        // frames. Protect repairs even before the first ordinary beacon.
        checkedUntil = Math.max(checkedUntil,p.c32KeysAt+180000);
        if (!manualBeacon && !blobs.size && !store.frontier().length) {
          const idle = txq.findIndex(x=>x.key === 'BEACON');
          if (idle >= 0) txq.splice(idle,1);
          scheduleBeacon();
        }
      }
      try { store.chain(shortOf(p.sign),p.sign); } catch (_) {}
      privChanged(); scanBlobs(); return cid;
    },
  };

  // ---------- writing ----------
  // A new entry of our own. If a phone was heard in the last minute it is pushed at once; otherwise the next
  // beacon announces it and whoever lacks it asks.
  function publish(type, body, ttl = 0) {
    const e = store.append(id, type, body, ttl);
    if (type === T.POST || type === T.REPLY) ROOM.progress?.track(myHex+'#'+e.seq, RN.entryBytes(e).length);
    const shared = sharePost(myShort,e,true);
    localCandidate = !shared && modem.started && mayShare() && e.type === T.POST && e.body?.length <= 28
      ? {entry:e, push:new Set()} : null;
    if (!shared && pushNow()) {
      const prior = localCandidate && new Set(txq);
      enqueue('AUTHOR:' + myHex, wire.author(id.pub), 4, false);
      sendEntry(myShort, e);
      if (prior) for (const item of txq) if (!prior.has(item)) localCandidate.push.add(item);
    }
    wrote(myShort,e.seq);
    return e;
  }
  let replyTo = null;           // { short hex, seq } while writing a reply
  function post() {
    const text = $('compose').value.trim(); if (!text) return;
    let body = enc.encode(text);
    if (replyTo) body = concat(unhex(replyTo.short), u16(replyTo.seq), body);
    if (body.length > MAX_BODY) { alert('Too long: ' + body.length + ' bytes, at most ' + MAX_BODY + '.'); return; }
    try { const e = publish(replyTo ? T.REPLY : T.POST, body, +$('ttl').value); log('ok', 'posted #' + e.seq); }
    catch (err) { alert(err.message); return; }
    $('compose').value = ''; replyTo = null; renderCompose();
    if (!modem.started) toast('Saved. Turn on Undertone to share your post.');
  }
  // my entries of a type whose body starts with these bytes and still has its text
  const mine = (type, head) => (store.chains.get(myHex)?.entries || []).filter(e => e.type === type && e.body && e.body.length >= head.length && head.every((v, i) => e.body[i] === v));
  const withdraw = seqs => publish(T.RETRACT, concat(...seqs.map(s => u16(s))));
  function toggleFlag(ref) {
    const [a, s] = ref.split('#'), head = concat(unhex(a), u16(+s)), had = mine(T.FLAG, head);
    if (had.length) withdraw(had.map(e => e.seq)); else publish(T.FLAG, head);
  }
  function toggleVouch(a) {
    const c = store.chains.get(a); if (!c || !c.pub) return;
    const had = mine(T.VOUCH, c.pub);
    if (had.length) withdraw(had.map(e => e.seq)); else publish(T.VOUCH, c.pub);
  }

  // ---------- shared bits of the interface ----------
  const colors = ['#3a5fc9','#147b72','#6451b8','#a65036','#2e70ae','#734fa4','#a14062','#457139'];
  function avColor(k) {
    if (k === myHex) return '#2854e8';
    let h = 0;
    for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) >>> 0;
    return colors[h % colors.length];
  }
  function initials(name) {
    const w = String(name).trim().split(/\s+/).filter(Boolean);
    return (w.length > 1 ? [...w[0]][0] + [...w[1]][0] : [...(w[0] || '?')].slice(0, 2).join('')).toUpperCase();
  }
  const avatar = (k, name, cls = '') => '<span class="av ' + cls + '" style="background:' + avColor(k) + '">' + (name ? esc(initials(name)) : icon('you')) + '</span>';
  const icon = (n, cls = '') => '<svg class="i ' + cls + '" aria-hidden="true"><use href="#i-' + n + '"/></svg>';
  const illustration = n => '<svg class="illustration" aria-hidden="true"><use href="#art-' + n + '"/></svg>';
  let toastId = 0;
  function toast(text) {
    const current = ++toastId, t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    setTimeout(() => {
      if (current === toastId) t.classList.toggle('show', false);
    }, 2600);
  }
  Object.assign(ROOM, { esc, avatar, icon, illustration, toast, ago: ts => ago(ts), go: tab => go(tab), nameOfShort: short => nameOf(short), renderTabs: () => renderTabs() });

  // ---------- feed ----------
  let view = { author: null, known: false }, unread = 0, feedSig = '';
  const expanded = new Set();
  const refOf = (short, seq) => hex(short) + '#' + seq;
  const BADGE = { [TIER.ME]: ['you', 'me'], [TIER.TRUSTED]: ['trusted', 'tr'], [TIER.VOUCHED]: ['vouched', 'vo'], [TIER.UNKNOWN]: ['', ''], [TIER.MUTED]: ['muted', 'mu'] };
  const badge = short => { const b = BADGE[store.tier(short)]; return b[0] ? '<span class="badge ' + b[1] + '">' + b[0] + '</span>' : ''; };
  const ago = ts => { const s = Date.now() / 1000 - ts; return s < 90 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min' : s < 86400 ? Math.round(s / 3600) + ' h' : new Date(ts * 1000).toLocaleDateString(); };
  const left = e => { if (!e.ttl) return ''; const h = (e.ts + e.ttl * 3600 - Date.now() / 1000) / 3600; return ' · gone in ' + (h < 1 ? Math.max(1, Math.round(h * 60)) + ' min' : h < 48 ? Math.round(h) + ' h' : Math.round(h / 24) + ' days'); };
  // text of a post: a first line followed by more is shown as its title; "abcd1234#5" links to that post
  function bodyHtml(text, key) {
    const long = text.length > 500 && !expanded.has(key), shown = long ? text.slice(0, 400) : text, nl = shown.indexOf('\n');
    let h = nl > 0 && nl < 80 ? '<b>' + esc(shown.slice(0, nl)) + '</b>' + esc(shown.slice(nl)) : esc(shown);
    h = h.replace(/\b([0-9a-f]{8})#(\d{1,5})\b/g, '<a role="button" tabindex="0" data-jump="$1#$2">$1#$2</a>');
    return h + (long ? '… <a role="button" tabindex="0" data-more="' + key + '">show all</a>' : '');
  }
  function postHtml(e, kids, depth) {
    const key = refOf(e.short, e.seq), a = hex(e.short), isMine = a === myHex, nm = nameOf(e.short);
    if (!e.body) { const why = store.stub(e.short, e); return '<div class="post gone" id="p-' + key.replace('#', '-') + '">' + esc(nm) + ' · ' + (why === 'withdrawn' ? 'withdrawn by the author' : why === 'expired' ? 'expired' : 'text not on this device') + '</div>'; }
    const text = e.reply ? e.reply.text : dec.decode(e.body), flags = store.flags(e.short, e.seq), iFlag = flags.includes(myHex);
    const orphan = e.reply && !e.parent ? '<div class="tiny faint">in reply to <a role="button" tabindex="0" data-jump="' + e.reply.to + '">' + e.reply.to + '</a></div>' : '';
    const k = kids.get(key) || [];
    return '<div class="post" id="p-' + key.replace('#', '-') + '">' + (depth ? '' : '<a role="button" tabindex="0" data-author="' + a + '">' + avatar(a, nm) + '</a>') + '<div class="main">' +
      '<div class="who">' + (depth ? avatar(a, nm, 'sm') : '') + '<a role="button" tabindex="0" class="n" data-author="' + a + '">' + esc(nm) + '</a>' + badge(e.short) + '<span class="tiny faint">' + ago(e.ts) + left(e) + '</span></div>' + orphan +
      '<div class="body">' + bodyHtml(text, key) + '</div>' +
      (isMine ? '<div class="transfer" id="tx-' + key + '" hidden></div>' : '') +
      (flags.length ? '<div class="tiny warn">Disputed by ' + flags.map(f => esc(nameOf(unhex(f)))).join(', ') + '</div>' : '') +
      '<div class="acts"><a role="button" tabindex="0" data-reply="' + key + '">' + icon('reply','sm') + 'Reply</a><a role="button" tabindex="0" data-flag="' + key + '">' + icon('flag','sm') + (iFlag ? 'Undo dispute' : 'Dispute') + '</a>' +
      (isMine ? '<a role="button" tabindex="0" data-withdraw="' + e.seq + '">' + icon('trash','sm') + 'Withdraw</a>' : '') + '<a role="button" tabindex="0" data-copy="' + key + '">' + icon('link','sm') + 'Link</a></div>' +
      (k.length ? '<div class="kids">' + k.map(x => postHtml(x, kids, depth + 1)).join('') + '</div>' : '') + '</div></div>';
  }
  function renderFeed(force) {
    const sig = store.ver + '|' + JSON.stringify(view) + '|' + [...expanded].join() + '|' + Math.floor(Date.now() / 60000);
    if (!force && sig === feedSig) return; feedSig = sig;
    $('composeAvatar').innerHTML = avatar(myHex, store.nameOf(myShort));
    const all = store.allEntries().filter(e => (e.type === T.POST || e.type === T.REPLY) && store.tier(e.short) !== TIER.MUTED);
    const byRef = new Map(all.map(e => [refOf(e.short, e.seq), e])), kids = new Map(); let tops = [];
    for (const e of all) {
      e.reply = e.type === T.REPLY && e.body && e.body.length >= 6 ? { to: hex(e.body.slice(0, 4)) + '#' + ((e.body[4] << 8) | e.body[5]), text: dec.decode(e.body.slice(6)) } : null;
      e.parent = e.reply && byRef.has(e.reply.to) && !view.author;
      if (e.parent) { if (!kids.has(e.reply.to)) kids.set(e.reply.to, []); kids.get(e.reply.to).push(e); } else tops.push(e);
    }
    if (view.author) tops = tops.filter(e => hex(e.short) === view.author);
    if (view.known) tops = tops.filter(e => store.tier(e.short) >= TIER.VOUCHED);
    tops = tops.filter(e => e.body || kids.has(refOf(e.short, e.seq)) || view.author).reverse().slice(0, 150);
    for (const a of document.querySelectorAll('#feedseg a')) {
      const active = (a.dataset.known === '1') === view.known && !view.author;
      a.classList.toggle('on', active);
      a.setAttribute('aria-pressed', String(active));
    }
    if (view.author) { const s = unhex(view.author), nm = nameOf(s); $('feedhead').innerHTML = '<div class="card"><div class="page">' + avatar(view.author, nm, 'lg') + '<div style="flex:1;min-width:0"><div style="font-weight:700;font-size:18px">' + esc(nm) + ' ' + badge(s) + '</div><code>' + view.author + '</code>' + personActs(view.author) + '</div></div><hr><a role="button" tabindex="0" data-author="">' + icon('back', 'sm') + ' Everything</a></div>'; }
    else $('feedhead').innerHTML = '';
    $('feed').innerHTML = tops.length ? tops.map(e => postHtml(e, kids, 0)).join('') :
      '<div class="empty">' + illustration('posts') + '<strong>' +
      (view.author ? 'No posts from this person' : view.known ? 'No posts from people you know yet' : 'No posts yet') + '</strong>' +
      (view.author ? '' : view.known ? '<div class="small">Posts from people you trust or who have been vouched for will appear here.</div>' :
        '<div class="small"><span class="whenOff">Turn on Undertone to pick up nearby posts, or write the first one now.</span><span class="whenOn">Nearby posts can take a minute or more to arrive. Keep Undertone open while you wait.</span></div>') + '</div>';
    ROOM.progress?.refresh();
  }
  function renderCompose() {
    const n = enc.encode($('compose').value.trim()).length + (replyTo ? 6 : 0);
    $('count').textContent = n ? n + ' / ' + MAX_BODY + (n > MAX_BODY ? ' · too long' : ' · ~' + ROOM.airtimeFor(n+91, true) + ' s audio') : ''; $('count').className = n > MAX_BODY ? 'tiny bad' : 'tiny faint';
    $('replying').style.display = replyTo ? '' : 'none';
    if (replyTo) $('replying').innerHTML = 'Replying to ' + esc(nameOf(unhex(replyTo.short))) + ' · <a role="button" tabindex="0" data-noreply="1">cancel</a>';
    $('postVerb').textContent = replyTo ? 'Reply' : 'Post'; $('post').disabled = !$('compose').value.trim() || n > MAX_BODY;
    const ta = $('compose'); if (ta.offsetParent) { ta.style.height = 'auto'; ta.style.height = Math.min(220, Math.max(56, ta.scrollHeight)) + 'px'; }
  }
  function jump(ref) {
    const el = document.getElementById('p-' + ref.replace('#', '-'));
    if (!el) { view = { author: ref.split('#')[0], known: false }; renderFeed(true); const again = document.getElementById('p-' + ref.replace('#', '-')); if (!again) { toast('That post is not on this device yet.'); return; } again.scrollIntoView({ block: 'center' }); again.classList.add('flash'); return; }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1500);
  }

  // ---------- you ----------
  function personActs(a) {
    if (a === myHex) return '';
    const s = unhex(a), t = store.tier(s), c = store.chains.get(a), vouching = c && c.pub && mine(T.VOUCH, c.pub).length;
    return '<div class="row" style="margin-top:6px">' +
      '<button class="ghost sm" data-trust="' + a + '">' + (store.trust[a] === 1 ? 'Stop trusting' : 'Trust') + '</button>' +
      (c && c.pub ? '<button class="ghost sm" data-vouch="' + a + '">' + (vouching ? 'Stop vouching' : 'Vouch') + '</button>' : '') +
      '<button class="quiet sm" data-mute="' + a + '">' + (t === TIER.MUTED ? 'Unmute' : 'Mute') + '</button></div>';
  }
  function renderPeople() {
    const rows = [...store.chains.values()].filter(c => (c.entries.length || c.pub) && hex(c.short) !== myHex).sort((x, y) => store.tier(y.short) - store.tier(x.short) || y.entries.length - x.entries.length);
    $('numPeople').textContent = rows.length;
    $('people').innerHTML = rows.map(c => {
      const a = hex(c.short), nm = nameOf(c.short), v = store.vouchers(c.short).map(x => esc(nameOf(unhex(x))));
      return '<div class="person"><a role="button" tabindex="0" data-author="' + a + '">' + avatar(a, nm) + '</a><div class="main"><div><a role="button" tabindex="0" data-author="' + a + '" style="color:var(--text);font-weight:650">' + esc(nm) + '</a> ' + badge(c.short) + (priv.ready && priv.contact(a) ? ' <span class="badge lock">contact</span>' : '') + '</div>' +
        '<div class="tiny faint">' + c.entries.length + ' of ' + store.limit(c.short) + ' entries stored' + (c.pub ? '' : ' · key not received yet') + (v.length ? ' · vouched for by ' + v.join(', ') : '') + '</div>' + personActs(a) + '</div></div>';
    }).join('') || '<div class="empty">' + illustration('people') + '<strong>No people yet</strong><div class="small">People appear here when their posts reach this device.</div></div>';
    const myName = store.nameOf(myShort);
    $('myname').textContent = myName || 'Unnamed device';
    $('me').textContent = myHex;
    $('myav').outerHTML = avatar(myHex, myName, 'lg').replace('<span ', '<span id="myav" ');
    const kb = Math.round((localStorage.getItem(RN.STORE_KEY) || '').length / 1024);
    $('usage').innerHTML = kb + ' KB of posts · ' + blobs.size + ' sealed message' + (blobs.size === 1 ? '' : 's') +
      (blobs.size ? ' (' + Math.round(blobs.bytes() / 1024) + ' KB, including relays)' : '') +
      (store.fullErr ? '<span class="bad">' + esc(store.fullErr) + '</span>' : '');
  }

  // ---------- nearby ----------
  const STATE = { off: 'Mic off', tx: 'Sending', rxing: 'Receiving', rx: 'Listening' };
  function renderStatus() {
    $('ringtone').disabled = $('previewRing').disabled = soundBusy();
    const st = !modem.started ? 'off' : modem.txBusy ? 'tx' : modem.receiving ? 'rxing' : 'rx', near = nearCount();
    $('state').className = 'status ' + st; $('statetext').textContent = STATE[st] + (modem.started && near ? ' · ' + near + ' nearby' : '');
    $('orb').className = 'orb ' + (st === 'off' ? '' : st);
    const ready = eligible(Date.now()).length;
    $('q').textContent = ready + (ready<txq.length ? ' · '+(txq.length-ready)+' deferred for background sync' : '');
    $('stats').textContent = 'v23.13 · sent ' + stats.tx + ' · received ' + stats.rx + ' · unreadable ' + stats.bad;
  }
  const nearCount = () => { const now = Date.now(); return [...devices.values()].filter(d => now - d.last < 90000).length; };
  // ---------- checking failed signals ----------
  // When a frame is heard but cannot be read, the last 20 seconds of that band go to the computer that serves this
  // page, which keeps them in its recordings folder: the real sound of this room and these two devices, to run the
  // receiver on again. Only the modem's band is in it, shifted down to a few kHz of baseband: no voices. Off if the
  // server does not take them (the page is hosted elsewhere).
  const bandTag = b => b && b !== 'LOW' ? ' (' + Bands.NAME[b].toLowerCase() + ' band)' : '';
  const staticSite = !!document.documentElement?.hasAttribute?.('data-static');
  let keepAt = 0, keepOff = staticSite;
  async function keep(band, mode, why) {
    const ctx = modem.ctx;
    if (keepOff || !ctx || !band || band === 'AUD' || ringtone() || !$('keep').checked || Date.now() - keepAt < 8000) return;
    const at = keepAt = Date.now();
    let snap;
    try { snap = await modem.snapshot(band, 20); } catch (_) { return; }
    if (!snap || snap.length < 6000 || at !== keepAt || keepOff || restarting || modem.ctx !== ctx ||
        !modem.started || ringtone() || !$('keep').checked) return;
    fetch('rec?dev=' + hex(me()) + '&band=' + band + '&mode=' + mode + '&why=' + why + '&fs=' + ctx.sampleRate, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: snap.buffer })
      .then(r => { if (!r.ok) keepOff = true; else log('info', 'kept the failed signal on the computer for checking'); }).catch(() => { keepOff = true; });
  }
  const RATE = { CHIRP9: '1.5', CHIRP8: '2.5', CHIRP7: '4', CHIRP6: '7', SILENT: '7', FAST: '12', TURBO: '24', W16: '40', W32: '70', W64: '105', ULTRASOUND: '12' };
  const SPEED = { CHIRP9: 'Far', CHIRP8: 'Steady', CHIRP7: 'Room', CHIRP6: 'Quick', FAST: 'Near', SILENT: 'Old silent', TURBO: 'Turbo', W16: 'Wave 16', W32: 'Wave 32', W64: 'Wave 64', ULTRASOUND: 'Ultrasound' };
  const RANGE = { LOW: '17.1–18.6 kHz', HIGH: '18.9–20.4 kHz', AUD: '4.1–5.6 kHz' };
  let finding = false, findMax = -200;
  function renderNearby() {
    const now = Date.now(), near = nearCount();
    $('activity').textContent = modem.started ? activity : $('start').disabled ? 'Starting the microphone…' : 'Microphone off';
    $('nearcount').textContent = !modem.started ? 'Find nearby phones with Undertone open.' : near ? near + ' phone' + (near > 1 ? 's' : '') + ' heard in the last minute and a half' : 'Listening for phones nearby. Move closer for a faster connection.';
    const ps = [...partials.values()], best = ps.sort((a, b) => b.last - a.last)[0];
    $('progbar').style.display = best ? '' : 'none'; if (best) $('progbar').firstChild.style.width = Math.round(100 * Math.min(best.parts.size, best.count) / best.count) + '%';
    const progress = ps.map(p => (p.seq === SEAL ? 'A sealed message' : esc(nameOf(p.short))) + ' · ' +
      Math.min(p.parts.size,p.count)+' of '+p.count+' pieces');
    const ready = eligible(now).length;
    if (ready) progress.push(ready+' frame'+(ready>1?'s':'')+' waiting to go out');
    if (chatting(now) && conversation.confirmed)
      progress.push('New messages first · background sync resumes in '+Math.ceil((conversation.resume-now)/1000)+' s');
    $('progress').innerHTML = progress.join('<br>');
    // bands
    const sendBand = bandFor(), wantBand = Bands.pick(modem.jam, settings.aud);
    $('radioSettings').hidden = ringtone();
    $('busyField').hidden = !ultrasound();
    $('keepField').hidden = staticSite || ringtone();
    $('band').disabled = packetMode();
    $('reachField').style.display = ultrasound() ? '' : 'none';
    $('burstField').style.display = ultrasound() ? '' : 'none';
    $('bursts').disabled = reachSetting() > 1;
    $('burstNote').textContent = reachSetting() > 1 ? 'Long range uses repeated ggwave packets. Select Adaptive or Single copy for bursts.' :
      settings.burst === 'off' ? 'Uses ggwave for every transmission.' :
      settings.burst === '32' ? 'Uses the Strong band. If a burst fails, ggwave carries the missing pieces.' :
      'Clear links can use S96 for short private texts or both bands for larger transfers. Keep both devices still. You may hear a faint hiss.';
    $('band').value = ringtone() ? 'AUD' : ultrasound() ? 'GG' : settings.band;
    const ggOption = $('band').querySelector?.('option[value="GG"]');
    const label = !burstEnabled() ? 'ggwave · 15–19.5 kHz' : settings.burst === '32' ? 'ggwave and Strong' : 'ggwave, Strong and Quiet';
    if (ggOption && ggOption.textContent !== label) ggOption.textContent = label;
    $('aud').disabled = ultrasound(); $('audField').style.display = ultrasound() ? 'none' : '';
    $('bands').innerHTML = (ringtone() ? ['AUD'] : Bands.ORDER).map(b => {
      const j = modem.jam[b], st = !modem.started ? 'off' : b === 'AUD' && !ringtone() && !settings.aud && settings.band !== 'AUD' ? (j.jammed ? 'jammed' : 'off') : j.state;
      const label = { off: b === 'AUD' && modem.started ? 'not used' : 'off', clear: 'Clear', noisy: 'Noisy', jammed: 'Jammed' }[st];
      const w = modem.started ? Math.max(3, Math.min(100, (j.jammed ? 70 : 0) + j.db * 2.5)) : 0, col = j.jammed ? 'var(--red)' : st === 'noisy' ? 'var(--amber)' : 'var(--green)';
      return '<div class="band"><div class="nm">' + Bands.NAME[b] + ' <span class="tiny faint">' + RANGE[b] + '</span></div><div class="row">' + (modem.started && !ultrasound() && b === sendBand ? '<span class="pill here">sending here</span>' : '') + '<span class="pill ' + st + '">' + label + '</span></div>' +
        '<div class="meter"><i style="width:' + w + '%;background:' + col + '"></i></div></div>';
    }).join('');
    const g = modem.protocol === 'AUTO' ? Gear.LADDER[gear.want(now)] : modem.protocol;
    $('speed').textContent = modem.started ? 'Speed ' + (SPEED[g] || g) + ', about ' + RATE[g] + ' bytes per second · ' + (modem.protocol === 'AUTO' ? 'speed' : 'fixed speed') + (settings.band === 'AUTO' ? ' and band chosen automatically' : ', fixed band') + (peerBand.b && now - peerBand.at < 90000 ? ' · the other phone asked for the ' + Bands.NAME[peerBand.b] + ' band' : '') : '';
    if (ultrasound()) {
      const force = reachSetting(), rx = modem.repeat;
      const status = longTx ? 'Sending ×' + longTx.copies + ' · ' + Math.max(1, Math.ceil((longTx.until-now)/1000)) + ' s left' :
        rx ? 'Receiving copy ' + (rx.index+1) + ' of ' + rx.copies :
        force ? (force === 1 ? 'Single copy' : 'Long range ×' + force) : 'Adaptive range';
      const note = force > 1 ? 'Keep both devices still. A full piece takes about ' +
        modem.airtime(55, 'ULTRASOUND', false, force).toFixed(1) + ' s.' :
        force === 1 ? 'Fast bursts on clear links. Repeats off for sending.' :
        'Fast bursts on clear links. Weak links can use up to four copies. Keep both devices still for best range.';
      const speed = burstEnabled() ? settings.burst === 'auto' ? 'C32 / C64 / C96 / S96' : 'C32' : '';
      $('speed').textContent = status + ' · ggwave' + (speed ? ' + ' + speed : '') + '. ' +
        (speed ? (burstStatus || 'Packed data on clear links. Keep both phones still.') : note) +
        (modem.started ? ' Received ' + ultraRx + ' (' + ultraFast + ' fast, ' + stacked + ' recovered by combining). Unreadable ' + ultraBad + '.' : '');
    }
    if (ringtone()) {
      $('speed').textContent = 'Ringtone · audible only. ' + (burstStatus || 'Discovery, messages and replies use the melody.');
    }
    // alerts
    const al = [];
    const jammed = Bands.ORDER.filter(b => modem.started && modem.jam[b].jammed && (b !== 'AUD' || settings.aud));
    if (ringtone()) {
      if (modem.started && modem.jam.AUD.jammed) al.push('<div class="alert">Noise overlaps the ringtone. Bring the devices closer or try a quieter spot.</div>');
    } else if (ultrasound() && jammed.some(b => b !== 'AUD')) {
      al.push('<div class="alert">Noise overlaps the ggwave signal. Try moving the devices closer or away from the noise.</div>');
    } else if (!ultrasound() && jammed.length) {
      const moved = settings.band === 'AUTO' && !jammed.includes(wantBand);
      al.push('<div class="alert red">' + icon('warn', 'sm') + '<div><b>' + jammed.map(b => Bands.NAME[b]).join(' and ') + ' band' + (jammed.length > 1 ? 's are' : ' is') + ' being jammed.</b> ' +
        (moved ? 'Undertone has moved to the ' + Bands.NAME[wantBand] + ' band.' : settings.band !== 'AUTO' ? 'Set Band to Automatic so Undertone can move away from it.' : !settings.aud ? 'Both quiet bands are blocked. Allow the audible band under Settings, or find the source.' : 'Every band is blocked here. Find the source, or carry messages to another room.') +
        ' <a role="button" tabindex="0" data-find="1">Find the source</a></div></div>');
    }
    if (store.fullErr) al.push('<div class="alert">' + icon('warn', 'sm') + '<div>' + esc(store.fullErr) + '</div></div>');
    if (hiddenNote) al.push('<div class="alert">' + icon('warn', 'sm') + '<div>' + esc(hiddenNote) + '</div></div>');
    $('alerts').innerHTML = al.join('');
    renderFinder();
  }
  function renderFinder() {
    $('finder').style.display = finding ? '' : 'none'; $('findbtn').textContent = finding ? 'Stop finding' : 'Find a noise source';
    if (!finding || !modem.started) return;
    const lv = Math.max(...Bands.ORDER.map(b => modem.jam[b].level)); findMax = Math.max(findMax, lv);
    $('finddb').textContent = (lv + 120).toFixed(0); $('findbar').style.width = Math.max(2, Math.min(100, (lv + 110) * 1.4)) + '%';
    $('findmax').textContent = 'Highest so far: ' + (findMax + 120).toFixed(0) + ' (a relative scale: compare readings on this phone only)';
  }
  function renderTabs() {
    for (const b of document.querySelectorAll('nav a')) {
      const selected = b.dataset.tab === ROOM.tab;
      b.classList.toggle('on', selected);
      if (selected) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    for (const p of document.querySelectorAll('main > .tab')) p.style.display = p.id === 'tab-' + ROOM.tab ? '' : 'none';
    $('unread').textContent = unread || ''; $('unread').style.display = unread ? '' : 'none';
    const pu = priv.unreadTotal; $('punread').textContent = pu || ''; $('punread').style.display = pu || (ROOM.pair && ROOM.pair.noticeAt && Date.now() - ROOM.pair.noticeAt < 60000) ? '' : 'none';
    $('neardot').style.display = Date.now() - lastHeard < 30000 ? '' : 'none';
  }
  function go(tab) {
    // Route old bookmarks back to the profile that used to host them.
    if (['people', 'experiments', 'objects', 'codes'].includes(tab)) tab = 'you';
    if (!['feed', 'messages', 'nearby', 'you'].includes(tab)) tab = 'feed';
    setTimeout(() => tab === 'feed' && renderCompose(), 0);
    if (tab !== ROOM.tab) $('toast').classList.toggle('show', false);
    ROOM.tab = tab; if (tab === 'feed') unread = 0;
    if (location.hash !== '#' + tab) history.replaceState(null, '', '#' + tab);
    renderTabs(); renderAll(); window.scrollTo(0, 0);
    for (const f of ROOM.privListeners) try { f(); } catch (e) { console.error(e); }
  }

  function renderAll() { renderStatus(); renderTabs(); if (ROOM.tab === 'feed') renderFeed(); if (ROOM.tab === 'you') renderPeople(); if (ROOM.tab === 'nearby') renderNearby(); }

  // ---------- self test (no audio) ----------
  function selfTest() {
    if (typeof Worker === 'undefined') return;
    try {
      const worker = new Worker('selftest-worker.js');
      worker.onmessage = ({ data }) => log(data.kind, data.msg);
      worker.onerror = () => log('info', 'Offline self-test unavailable');
    } catch (_) { log('info', 'Offline self-test unavailable'); }
  }

  // ---------- start ----------
  let wake = null, hiddenNote = '', tickTimer, sweepTimer;
  async function keepAwake() {
    try {
      if (!navigator.wakeLock || document.visibilityState !== 'visible' || (wake && !wake.released)) return;
      const ctx = modem.ctx, lock = await navigator.wakeLock.request('screen');
      if (modem.started && modem.ctx === ctx) wake = lock;
      else await lock.release();
    } catch (_) {}
  }
  function stopTimers() {
    if (tickTimer != null) clearInterval(tickTimer);
    if (sweepTimer != null) clearInterval(sweepTimer);
    tickTimer = sweepTimer = null;
    wake?.release().catch(() => {}); wake = null;
  }
  function micError(err, forPair) {
    if (restarting) return;
    stopTimers();
    const message = Modem.micHelp?.(err) || 'Could not start audio. Reload the page and try again.';
    log('err', (err.stage ? 'could not start · ' + err.stage : 'audio stopped · ' + err.name) + ' · ' + message);
    document.body.classList.toggle('on', false);
    $('meter').style.width = '0%';
    $('state').hidden = false;
    for (const b of document.querySelectorAll('[data-start],#start')) b.disabled = false;
    $('start').lastChild.textContent = 'Turn on';
    if (pair.on) endPair(message);
    else if (!forPair && $('micProblem')) {
      $('micProblem').hidden = false;
      $('micHelp').textContent = message;
    } else if (!forPair) toast(message);
    renderAll();
  }
  modem.onError = err => micError(err, false);
  // An open page can still have the previous release's cached HTML.
  $('micDismiss')?.addEventListener('click', () => { $('micProblem').hidden = true; });
  let starting;
  function start() {
    if (modem.started) return Promise.resolve();
    if (!starting) starting = startMic(pair.on).finally(() => { starting = null; });
    return starting;
  }
  async function startMic(forPair) {
    try {
      if ($('micProblem')) $('micProblem').hidden = true;
      $('state').hidden = true;
      for (const b of document.querySelectorAll('[data-start],#start')) b.disabled = true;
      $('start').lastChild.textContent = 'Starting…';
      if (ROOM.tab === 'nearby') $('activity').textContent = 'Starting the microphone…';
      await modem.start();
      if (restarting) return;
      modem.onFrame = onAir;
      modem.onStart = () => { mac.heard(Date.now()); renderStatus(); };
      modem.onLost = (mode, n, band, info) => {
        const now = Date.now(); mac.heard(now); stats.bad++;
        if (ultrasound()) mac.missed(now);
        if (pair.on && mode==='C32' && [28,32,80].includes(n)) pair.c32Lost=true;
        if (ringtone()) { clearUntil = goodUntil = 0; backoffUntil = now + 15000; }
        else if (mode === 'ULTRASOUND') { reach.lost(now, info); ultraBad++; clearUntil = goodUntil = 0; backoffUntil = now + 60000; }
        else gear.lost(mode, now);
        log('err', 'RX unreadable: ' + mode.toLowerCase() + (info?.copies > 1 ? ' ×' + info.copies : info?.fast ? ' fast burst' : ' frame') + (n ? ' of ' + n + ' B' : ', header unreadable') + bandTag(band));
        keep(band, mode, n ? 'data' : 'header'); renderStatus();
      };
      modem.onLevel = lv => { $('meter').style.width = Math.min(100, lv * 400) + '%'; };
      modem.onJam = (band, on) => {
        log(on ? 'err' : 'ok', Bands.NAME[band] + ' band ' + (on ? 'JAMMED: loud sound fills it' : 'clear again'));
        if (!ringtone() && on && (band !== 'AUD' || settings.aud)) { toast(Bands.NAME[band] + ' band jammed' + (!ultrasound() && settings.band === 'AUTO' ? ': moving to the ' + Bands.NAME[Bands.pick(modem.jam, settings.aud)] + ' band' : '')); try { navigator.vibrate && navigator.vibrate(200); } catch (_) {} }
        renderNearby(); renderStatus();
      };
      log('ok', 'listening · ' + modem.ctx.sampleRate + ' Hz · capture: ' + (modem.capture === 'worklet' ? 'audio thread' : 'page thread (older browser: blocks can be lost)') +
        ' · decoder: ' + (modem.worker ? 'worker' : 'page thread'));
      $('state').hidden = false;
      document.body.classList.add('on');
      hiddenNote = '';
      say('Listening for other phones.');
      stopTimers();
      keepAwake();
      startedAt = Date.now(); sendBeacon('startup');
      tickTimer = setInterval(() => {
        if (Date.now() >= nextBeaconAt) sendBeacon('periodic');
        checkPartials(); pairTick(); tryPendingPost(); pump(); renderStatus();
        if (ROOM.tab === 'nearby') renderNearby();
      }, 500);
      sweepTimer = setInterval(() => { if (store.sweep()) log('info', 'removed the text of expired posts'); blobs.prune(); rotateKeys(); renderAll(); }, 30000);
    } catch (e) {
      if (modem.started) modem.stop?.();
      return micError(e, forPair);
    }
    renderAll();
  }
  ROOM.start = start;
  ROOM.started = () => modem.started;

  // [Vzhooh] Clean stop, used when the page around this one switches to network mode:
  // frees the microphone and the speaker. Queued messages stay queued. Returns true if sound was on.
  ROOM.stop = () => {
    if (starting) { starting.then(() => ROOM.stop(), () => {}); return true; }
    if (!modem.started) return false;
    if (pair.on) endPair('Paused: sound mode was switched off.');
    stopTimers();
    modem.stop();
    document.body.classList.toggle('on', false);
    $('meter').style.width = '0%';
    $('state').hidden = false;
    for (const b of document.querySelectorAll('[data-start],#start')) b.disabled = false;
    $('start').lastChild.textContent = 'Turn on';
    renderAll();
    return true;
  };
  document.addEventListener('visibilitychange', () => {
    if (!modem.started) return;
    if (document.visibilityState === 'visible') { hiddenNote = ''; keepAwake(); if (modem.ctx.state !== 'running') modem.ctx.resume(); log('info', 'page visible again'); }
    else { hiddenNote = 'While this page was in the background the browser may have stopped the microphone; nothing is exchanged then.'; log('info', 'page hidden: the browser may stop the microphone'); }
    renderAll();
  });

  // ---------- wiring ----------
  $('start').onclick = start;
  $('post').onclick = post;
  $('compose').addEventListener('input', renderCompose);
  $('compose').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) post(); });
  for (const id of ['explain', 'explainTrust']) {
    $(id).onclick = () => {
      const panel = $($(id).getAttribute('aria-controls'));
      panel.hidden = !panel.hidden;
      $(id).setAttribute('aria-expanded', String(!panel.hidden));
    };
  }
  function editName(open) {
    $('nameeditor').hidden = !open;
    $('editname').setAttribute('aria-expanded', String(open));
    $('name').value = open ? store.nameOf(myShort) || '' : '';
    $('setname').disabled = true;
    if (open) { $('name').focus(); $('name').select(); }
    else $('editname').focus();
  }
  $('editname').onclick = () => editName($('nameeditor').hidden);
  $('cancelname').onclick = () => editName(false);
  $('name').oninput = () => {
    const n = $('name').value.trim();
    $('setname').disabled = !n || n === store.nameOf(myShort);
  };
  $('name').onkeydown = ev => {
    if (ev.isComposing) return;
    if (ev.key === 'Enter') { ev.preventDefault(); $('setname').click(); }
    if (ev.key === 'Escape') editName(false);
  };
  $('setname').onclick = () => {
    const n = $('name').value.trim();
    if (!n || n === store.nameOf(myShort)) return;
    try { publish(T.PROFILE, enc.encode(n.slice(0, 40))); }
    catch (err) { toast(err.message); return; }
    editName(false); log('ok', 'name set: ' + n); toast('Name saved');
  };
  $('copyid').onclick = async () => {
    try { await navigator.clipboard.writeText(myHex); toast('Device ID copied'); }
    catch (_) { prompt('Copy your device ID', myHex); }
  };
  document.addEventListener('keydown', ev => {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('[role=button]')) {
      ev.preventDefault(); ev.target.click();
    }
  });
  $('beacon').onclick = () => { if (!modem.started) return start(); sendBeacon('manual'); say('Calling out to phones nearby…'); };
  $('reach').value = localStorage.getItem('rn.reach') || '0';
  $('reach').onchange = () => {
    localStorage.setItem('rn.reach', String(reachSetting())); waitingWrite = null; reach.reset();
    link.reset(); burstStatus = ''; clearUntil = fastUntil = goodUntil = 0;
    const now = Date.now();
    if (modem.started) nextBeaconAt = Math.min(nextBeaconAt, now + 1000);
    log('info', 'ggwave range ' + (reachSetting() ? '×' + reachSetting() : 'adaptive')); renderNearby();
  };
  $('bursts').value = settings.burst;
  $('bursts').onchange = () => {
    waitingWrite = null; settings.burst = $('bursts').value;
    localStorage.setItem('rn.burst', settings.burst);
    link.reset(); burstStatus = '';
    if (modem.started) nextBeaconAt = Math.min(nextBeaconAt, Date.now() + 1000);
    renderNearby();
  };
  $('compress').checked = localStorage.getItem('rn.compress') === '1';
  $('compress').onchange = () => {
    localStorage.setItem('rn.compress', $('compress').checked ? '1' : '0');
    $('mtext')?.oninput?.();
  };
  // Keep the original transport settings when the audible option is off.
  // A switch can only happen between transfers, never during a reply window.
  function soundBusy() { return pair.on || modem.txBusy || modem.reading || pumping || ackDue || !!activeGroup || !!link.pending; }
  $('ringtone').checked = localStorage.getItem('rn.ringtone') === '1';
  function switchRingtone(on) {
    if (pair.on) endPair('Sound mode changed. Check the settings on both devices and try again.');
    pair.recent = null; pair.noticeAt = 0;
    $('ringtone').checked = on;
    modem.protocol = on ? 'RING' : $('protocol').value || 'AUTO';
    // The previous detector can be midway through a preamble. Discard its
    // state before leaving that band idle for the duration of this mode.
    modem._resetInput(true);
    conversation = waitingWrite = null; mac.resetDensity(); reach.reset(); link.reset(); burstStatus = '';
    clearUntil = fastUntil = goodUntil = checkedUntil = backoffUntil = 0;
    peerGear = {g:-1, at:0}; peerBand = {b:null, at:0};
    lastHeard = 0; devices.clear(); mac.burstPauseUntil = 0;
    if (modem.started) { nextBeaconAt = Date.now()+1000; say('Listening for other phones.'); }
    log('info', on ? 'Ringtone mode on · audible only' : 'Ringtone mode off · ' + modem.protocol);
    renderAll();
  }
  $('ringtone').onchange = () => {
    if (soundBusy()) { $('ringtone').checked = ringtone(); return; }
    const on = $('ringtone').checked;
    localStorage.setItem('rn.ringtone', on ? '1' : '0');
    switchRingtone(on);
  };
  $('previewRing').onclick = async () => {
    if (soundBusy()) return;
    const button = $('previewRing');
    button.disabled = true; button.textContent = 'Playing…';
    try { await modem.previewRingtone(); }
    catch (e) { toast('Could not play the sample. ' + e.message); }
    finally { button.textContent = 'Preview'; renderStatus(); }
  };
  $('protocol').value = localStorage.getItem('rn.protocol') || 'ULTRASOUND';
  modem.protocol = $('ringtone').checked ? 'RING' : $('protocol').value || 'AUTO';
  $('protocol').onchange = e => {
    if (ringtone()) return;
    conversation = waitingWrite = null; mac.resetDensity(); reach.reset(); link.reset(); burstStatus = ''; clearUntil = fastUntil = goodUntil = 0; modem.protocol = e.target.value; localStorage.setItem('rn.protocol', modem.protocol);
    log('info', 'speed ' + modem.protocol); renderNearby();
  };
  $('volume').oninput = e => { modem.volume = +e.target.value; };
  $('band').value = settings.band; $('aud').checked = settings.aud;
  $('band').onchange = e => { settings.band = e.target.value; localStorage.setItem('rn.band', settings.band); log('info', 'band: ' + (settings.band === 'AUTO' ? 'automatic' : Bands.NAME[settings.band].toLowerCase())); renderNearby(); };
  $('aud').onchange = e => { settings.aud = e.target.checked; localStorage.setItem('rn.aud', settings.aud ? '1' : '0'); renderNearby(); };
  $('findbtn').onclick = () => { finding = !finding; findMax = -200; if (finding && !modem.started) start(); renderNearby(); };
  // A reload alone leaves time for a pending send or receive to finish.
  // Stop the modem first, even when the reset came from a different tab.
  let restarting = false;
  function stopForReset() {
    if (restarting) return;
    restarting = true;
    stopTimers();
    modem.onFrame = () => {};
    modem.stop?.();
    if (pair.on) endPair();
    if (waitingParcel) waitingParcel.resolve(false);
    conversation = waitingParcel = null;
    scanID++; waitingWrite = link.pending = null; link.reset();
    txq.length = 0; partials.clear(); peerBlobs.clear(); activeKeys.clear();
    blobs.m.clear();
    priv.s = priv.passKey = priv.lockInfo = null;
    priv.locked = true; priv.dh.clear();
  }
  function resetStorage(scope, promptText) {
    if (restarting || !confirm(promptText + '\n\nThis stops transfers and reloads open Undertone tabs on this site. Unsaved drafts will be lost. Copies on other devices stay. This cannot be undone.')) return;
    if (priv.generation !== localStorage.getItem('rn.reset')) { stopForReset(); location.reload(); return; }
    stopForReset();
    const keys = scope === 'all' ? Object.keys(localStorage).filter(k => k.startsWith('rn.') && k !== 'rn.reset')
      : scope === 'posts' ? [RN.STORE_KEY]
      : scope === 'packets' ? ['rn.blobs']
      : scope === 'private' ? ['rn.blobs','rn.priv']
      : ['rn.blobs','rn.priv','rn.id'];
    // Invalidate stale writers, including tabs restored from the back/forward
    // cache. A full store may need the space from the deletion first.
    const generation = hex(crypto.getRandomValues(new Uint8Array(12)));
    try {
      try { localStorage.setItem('rn.reset', generation); }
      catch (e) { if (e.name !== 'QuotaExceededError') throw e; }
      for (const key of keys) localStorage.removeItem(key);
      if (localStorage.getItem('rn.reset') !== generation) localStorage.setItem('rn.reset', generation);
      // Seed the new keys once so reloading tabs share the same identity.
      if (keys.includes('rn.priv')) new Seal.Private(localStorage, RN.loadIdentity());
    } catch (_) { alert('Could not finish resetting Undertone. Check browser storage and try again.'); }
    location.reload();
  }
  $('wipe').onclick = () => resetStorage('posts', 'Delete all saved public posts? Your identity, contacts, private messages and sealed packets stay.');
  $('clearPackets').onclick = () => resetStorage('packets', 'Clear every sealed packet, including relays and messages awaiting delivery? Undelivered messages may be lost. Your contacts and conversation history stay.');
  ROOM.erasePrivate = () => resetStorage('private', 'Erase all private messages, contacts, groups, passcode, messaging keys and sealed packets? Your posting identity and public posts stay.');
  $('newid').onclick = () => resetStorage('identity', 'Create a new identity? This erases your keys, contacts, groups, passcode, private conversations and sealed packets. Saved posts stay, but you lose the ability to withdraw old posts.');
  $('eraseAll').onclick = () => resetStorage('all', 'Erase all Undertone data for this site in this browser? This deletes your identity, posts, contacts, groups, private messages, sealed packets, keys, passcode and settings. You will get a new identity and cannot withdraw old posts.');
  document.addEventListener('click', ev => {
    const t = ev.target.closest('[data-tab],[data-author],[data-jump],[data-more],[data-reply],[data-flag],[data-withdraw],[data-copy],[data-known],[data-noreply],[data-trust],[data-vouch],[data-mute],[data-start],[data-find]'); if (!t) return;
    const d = t.dataset; if (t.tagName === 'A' && t.getAttribute('href')) return; ev.preventDefault();
    if (d.start) return start();
    if (d.find) { finding = true; findMax = -200; go('nearby'); return; }
    if (d.tab) return go(d.tab);
    if (d.author !== undefined) { view = { author: d.author || null, known: false }; go('feed'); return renderFeed(true); }
    if (d.known !== undefined) { view = { author: null, known: d.known === '1' }; return renderFeed(true); }
    if (d.jump) return jump(d.jump);
    if (d.more) { expanded.add(d.more); return renderFeed(true); }
    if (d.reply) { const [a, s] = d.reply.split('#'); replyTo = { short: a, seq: +s }; renderCompose(); $('compose').focus(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    if (d.noreply) { replyTo = null; return renderCompose(); }
    if (d.flag) return toggleFlag(d.flag);
    if (d.withdraw) { if (confirm('Withdraw this post? Phones that receive the withdrawal delete its text. Phones that never meet it keep their copy.')) withdraw([+d.withdraw]); return; }
    if (d.copy) { const r = d.copy; (navigator.clipboard ? navigator.clipboard.writeText(r) : Promise.reject()).then(() => toast('Link copied: ' + r), () => { prompt('Write this in a post to link here:', r); }); return; }
    if (d.trust) return store.setTrust(unhex(d.trust), store.trust[d.trust] === 1 ? 0 : 1);
    if (d.mute) return store.setTrust(unhex(d.mute), store.trust[d.mute] === -1 ? 0 : -1);
    if (d.vouch) return toggleVouch(d.vouch);
  });
  store.ver = 0;
  store.onChange = () => { store.ver++; renderAll(); for (const f of ROOM.listeners) try { f(); } catch (_) {} };
  // Respect an opt-in from another open tab before another frame goes out.
  // Keep drafts and queued pieces in this tab intact.
  function syncRingtone() {
    const on = localStorage.getItem('rn.ringtone') === '1';
    if (on === ringtone()) return;
    modem.cancelSend();
    switchRingtone(on);
  }
  // A music import can update private history while this page is in
  // the back/forward cache. Reopen from storage before accepting edits.
  let pagePrivate;
  window.addEventListener('pagehide', () => { pagePrivate = localStorage.getItem('rn.priv'); });
  window.addEventListener('pageshow', ev => {
    if (ev.persisted && (priv.generation !== localStorage.getItem('rn.reset') || pagePrivate !== localStorage.getItem('rn.priv'))) {
      stopForReset(); location.reload(); return;
    }
    syncRingtone();
  });
  window.addEventListener('storage', ev => {
    if (restarting) return;
    if (priv.generation !== localStorage.getItem('rn.reset') || ev.key === 'rn.id' || ev.key === null ||
        ((ev.key === 'rn.blobs' || ev.key === 'rn.priv') && ev.newValue === null)) {
      stopForReset(); location.reload(); return;
    }
    if (ev.key === 'rn.ringtone') syncRingtone();
    if (ev.key === 'rn.priv' && ev.newValue && priv.refresh()) {
      if (pair.on && (!priv.ready || !eq(pair.box, priv.lasting.pub))) ROOM.pair.stop();
      privChanged();
    }
  });
  window.addEventListener('hashchange', () => go(location.hash.slice(1)));

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  store.sweep();
  if (priv.ready) { rotateKeys(); scanBlobs(); }
  renderCompose(); go(location.hash.slice(1) || 'feed');
  log('info', 'Undertone v23.13 · identity ' + myHex + ' · ' + store.frontier().length + ' chains stored · ' + blobs.size + ' sealed messages carried');
  selfTest();
})();
