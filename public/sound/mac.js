// Who may talk when. The sound link is half-duplex: a phone that is sending hears nothing, and two phones sending
// at once usually destroy both frames. Rules:
//  1. Whoever is talking keeps the air. Between its own frames a sender pauses well under a second; everyone else
//     waits for quiet for 1.5–3 s (0.95–1.6 s for ggwave), with random delay to keep simultaneous starts rare.
//  2. After asking for something, stay quiet: no new requests and no beacons while the answer is coming, that is
//     until 7 s pass with nothing heard (3.5 s for ggwave, 2 minutes at most). Data may still go out.
//  3. The app throttles repeats of each request using recently().
// "Heard" means anything from another phone: a decoded frame, a frame that started but could not be decoded, or
// a carrier in the band.
class Mac {
  constructor(rand = Math.random) { this.rand = rand; this.heardAt = -1e9; this.askedAt = -1e9; this.sent = new Map(); this.redraw(); }
  // ggwave's marker is detectable in about 0.1 s. Wait longer than a
  // sender's inter-frame pause (0.3–0.6 s), then compete for the next turn.
  get gap() { return this.ultrasound ? 950 + this.draw * 650 : 1500 + this.draw * 1500; }
  redraw() { this.draw = this.rand(); }
  static kind(key) { return key.startsWith('WANT') ? 'request' : key === 'BEACON' ? 'beacon' : 'data'; }
  heard(now) { this.heardAt = now; }
  quietFor(now) { return now - this.heardAt; }
  // waiting for the answer to our last request
  awaiting(now) { return now - this.askedAt < 120000 && now - Math.max(this.heardAt, this.askedAt) < (this.ultrasound ? 3500 : 7000); }
  // the next item of a priority-ordered queue that may go now, or null
  pick(now, queue, replyGap) {
    if (now < this.burstPauseUntil) return null;
    const next = queue[0]?.key;
    const gap = replyGap ?? (next?.startsWith('SHARE:') ? 440+300*this.draw : this.gap);
    if (now - this.heardAt < gap) return null;
    const wait = this.awaiting(now);
    return queue.find(x => !wait || Mac.kind(x.key) === 'data') || null;
  }
  // call when a frame has finished going out
  done(now, key) {
    this.redraw(); this.txAt = now;
    if (Mac.kind(key) === 'request') this.askedAt = now;
    this.sent.delete(key); this.sent.set(key, now);
    if (this.sent.size > 1024) this.sent.delete(this.sent.keys().next().value);
  }
  // we sent last and nobody has spoken since: our run of frames continues without the random delay
  holding(now) { return now - (this.txAt || -1e9) < 1500 && this.heardAt < this.txAt; }
  recently(now, key, ms = 30000) { return now - (this.sent.has(key) ? this.sent.get(key) : -1e9) < ms; }
  // Optional local contention control. No packet format changes or global
  // node count. All observations expire, including after a mode switch.
  resetDensity() {
    this.traffic = { peers:new Map(), inventory:new Map(), wants:new Map(),
      misses:[], busy:[], lastBusy:-Infinity, neighborhoodUntil:-Infinity, pressureUntil:-Infinity, lastRx:-Infinity,
      firstIdle:null };
  }
  _traffic() { if (!this.traffic) this.resetDensity(); return this.traffic; }
  _remember(map, key, value, cap = 128) {
    map.delete(key); map.set(key, value);
    if (map.size > cap) map.delete(map.keys().next().value);
  }
  // Coalesce detections from adjacent decoders and timer callbacks.
  // Hidden senders can saturate the channel before any ID decodes.
  missed(now) {
    const d = this._traffic(), m = d.misses;
    if (m.length && now-m[m.length-1] < 400) return;
    m.push(now); if (m.length > 3) m.shift();
    if (m.length === 3 && now-m[0] < 12000) {
      d.pressureUntil = now+22000;
      if (d.peers.size >= 2 && now-d.lastRx < 10000) d.neighborhoodUntil = now+90000;
    }
  }
  carrier(now) {
    const d = this._traffic(), b = d.busy;
    if (now-d.lastBusy < 430) return;
    d.lastBusy = now;
    b.push(now); if (b.length > 12) b.shift();
    // Repeatedly busy for 6 of 9 seconds, and still no useful packet.
    if (b.length === 12 && now-b[0] < 9000 && now-d.lastRx > 7000) d.pressureUntil = now+18000;
  }
  observe(now, sender, type, keys = []) {
    if (type === 'PAIR' || type === 'PING') return;
    const d = this._traffic();
    d.lastRx = now;
    if (sender) {
      this._pressure(now);
      this._remember(d.peers, sender, now, 32);
      if (d.peers.size >= 3) d.neighborhoodUntil = now+90000;
    }
    for (const key of keys) {
      if (type === 'BEACON' && sender) {
        const old = d.inventory.get(key);
        const second = !old ? -Infinity : old.sender === sender ? old.second : old.at;
        this._remember(d.inventory,key,{sender,at:now,second});
      } else if (type === 'WANT') {
        // A stream of identical requests cannot defer this device forever.
        if (now - (d.wants.get(key) ?? -Infinity) >= 15000) this._remember(d.wants,key,now);
      }
    }
  }
  _pressure(now) {
    const d = this._traffic();
    for (const [k, at] of d.peers) {
      if (now-at < 45000) break;
      d.peers.delete(k);
    }
    if (now < d.pressureUntil) return Math.max(6,d.peers.size);
    if (now < d.neighborhoodUntil) return Math.max(3,d.peers.size);
    return d.peers.size >= 3 ? d.peers.size : 0;
  }
  dense(now) { return this._pressure(now) > 0; }
  // Extra milliseconds before a fresh contention attempt only. Existing
  // send runs and receipt/handshake slots have their own timing.
  jitter(now, key) {
    if (key.startsWith('SHARE:')) return this.rand()*650;
    if (key.startsWith('PAIR:') || key === 'RECEIPT') return 0;
    const load = Math.min(12,this._pressure(now));
    if (!load) return 0;
    const width = key === 'BEACON' ? 2000+load*450 :
      Mac.kind(key) === 'request' ? 900+load*260 : 220+load*90;
    return this.rand()*width;
  }
  // Called for automatic announcements only. An announcement with even
  // one new item always goes out. To thin duplicate relays we require two
  // distinct recent senders of every exact (id, sequence) pair.
  skipBeacon(now, keys) {
    const d = this._traffic();
    if (!this.dense(now)) { d.firstIdle = null; return false; }
    if (keys.length) {
      d.firstIdle = null;
      return keys.every(key => now-(d.inventory.get(key)?.second ?? -Infinity) < 26000);
    }
    // Keep periodic discovery possible even after repeated long collisions.
    if (d.firstIdle == null) d.firstIdle = now;
    if (now-d.firstIdle >= (now < d.neighborhoodUntil ? 125000 + this.draw*36000 : 70000)) { d.firstIdle = null; return false; }
    const skip = now-d.lastRx < 45000 || this.rand() < 0.95;
    if (!skip) d.firstIdle = null;
    return skip;
  }
  deferWant(now, key) {
    const at = this.traffic?.wants.get(key);
    return at != null && now-at < 8500 && this.dense(now);
  }
}

// Which speed to use. The receiver decides, because only the receiver knows how well frames arrive: every request
// it sends carries the step of the ladder it would like the answer in.
//   up    after `need` data frames in a row arrived at the current step, try the next one
//   down  if the first frame of a new step is lost, go straight back and wait twice as long before trying again;
//         otherwise when 3 of the last 6 frames at this step were lost
//   idle  after a minute without data, start again from CHIRP7
// Only speeds that survive a phone in a moving hand and play one tone at a time. The long sweeps (CHIRP8, CHIRP9)
// reach a little further but only between phones that lie still, and the many-tone ones (TURBO, W16 …) can make a
// cheap speaker hiss: those stay in the menu.
class Gear {
  static LADDER = ['CHIRP7', 'CHIRP6', 'FAST'];
  static START = 0;
  constructor() { this.reset(); this.at = -1e9; }
  reset() { this.g = Gear.START; this.run = 0; this.need = 3; this.trying = false; this.hist = []; }
  want(now) { if (now - this.at > 60000) this.reset(); return this.g; }
  ok(mode, now) {
    this.want(now); this.at = now;
    const i = Gear.LADDER.indexOf(mode); if (i < 0) return;
    if (i > this.g) { this.g = i; this.run = 0; this.hist = []; this.trying = false; }   // the sender chose a faster one itself and it arrived
    if (i < this.g) return;                                                               // sent before our request was heard
    this.trying = false; this.hist.push(1); if (this.hist.length > 6) this.hist.shift();
    if (++this.run >= this.need && this.g < Gear.LADDER.length - 1) { this.g++; this.run = 0; this.hist = []; this.trying = true; }
  }
  lost(mode, now) {
    this.want(now); this.at = now;
    const i = Gear.LADDER.indexOf(mode);
    if (i !== this.g || this.g === 0) return;
    this.run = 0;
    if (this.trying) { this.g--; this.need = Math.min(this.need * 2, 24); this.trying = false; this.hist = []; return; }
    this.hist.push(0); if (this.hist.length > 6) this.hist.shift();
    if (this.hist.filter(x => !x).length >= 3) { this.g--; this.need = Math.min(this.need * 2, 24); this.hist = []; }
  }
}
// Choose the ggwave repeat count independently in each direction. The
// receiver names its preference in the low nibble of a checked request.
// Legacy requests use ladder steps 0..2. Two new codes are outside that range.
class Reach {
  static DOUBLE = 13;
  static FOUR = 14;
  constructor() { this.reset(); }
  reset() {
    this.rx = this.tx = 1;
    this.targets = new Map();
    this.rxUntil = this.txUntil = 0;
    this.probes = this.losses = 0;
    this.request = null;
    this.clean = 0;
  }
  want(now) { return now < this.rxUntil ? this.rx : 1; }
  retry(now, key) { return this.request?.key === key && !!key && now - this.request.at < 90000; }
  reply(now, key) {
    // A good beacon in one direction says little about a long answer.
    // If a request is still outstanding, protect the answer as well.
    const previous = this.retry(now, key) ? this.request.reply : 0;
    return Math.max(this.want(now), Math.min(4, 2*previous));
  }
  code(now, key) {
    const copies = this.reply(now, key);
    return copies === 4 ? Reach.FOUR : copies === 2 ? Reach.DOUBLE : 0;
  }
  heard(now, info, frame) {
    const copies = info.copies || 1;
    this.probes = 0;
    if (frame.type === 'FRAG' || (frame.type === 'AUTHOR' && this.request?.key.startsWith('WANT_AUTHOR:'))) this.request = null;
    if (now >= this.rxUntil) { this.rx = 1; this.clean = this.losses = 0; }
    if (info.combined) {
      this.rx = info.used > 2 ? 4 : 2;
      this.clean = this.losses = 0;
    } else if (info.timed) {
      // The long header found the payload when the normal marker did not.
      this.rx = Math.max(2, this.rx);
      this.clean = this.losses = 0;
    } else if (info.quality >= 0.55) {
      // One excellent frame is enough to leave the long mode. For marginal
      // successes require two in a row before halving the redundancy.
      if (info.quality >= 0.90) this.rx = 1;
      else if (++this.clean >= 2) { this.rx = Math.max(1, this.rx/2); this.clean = 0; }
      this.losses = 0;
    } else if (info.quality !== undefined && info.quality < 0.24 && !info.fast) {
      this.clean = 0;
      this.rx = Math.max(this.rx, 2);
    }
    this.rxUntil = now + 120000;
    if (frame.checked && frame.gear !== undefined) {
      const code = frame.gear & 15;
      const n = code === Reach.FOUR ? 4 : code === Reach.DOUBLE ? 2 : 1;
      // A repeated pull for old mail is not a request to send all future
      // traffic four times. Keep its protection on those entries and keys.
      const targets = frame.reqs || (frame.short && [{short:frame.short,from:frame.seq}]);
      if (targets?.length) {
        for (const r of targets) {
          const id = Array.from(r.short,x=>x.toString(16).padStart(2,'0')).join('');
          const key = id+'#'+r.from;
          this.targets.delete(key);
          if (n > 1) this.targets.set(key,{n,until:now+180000});
          if (this.targets.size > 128) this.targets.delete(this.targets.keys().next().value);
        }
        // Keep evidence of a genuinely weak link, independently of requests.
        this.tx = this.want(now);
        this.txUntil = now + 30000;
      } else {
        this.tx = n;
        this.txUntil = now + 180000;
      }
    } else if (frame.type==='PAIR' && info.quality>=0.90 && !info.combined && !info.timed) {
      this.tx = 1; this.txUntil = now + 30000;
    } else if (copies > 1 && now >= this.txUntil) {
      // No explicit report yet. Answer a long probe with a robust request.
      this.tx = copies; this.txUntil = now + 30000;
    }
  }
  lost(now, info = {}) {
    if (now >= this.rxUntil) { this.losses = 0; this.rx = 1; }
    this.clean = 0;
    if (!info.fast && (++this.losses >= 2 || info.copies > 1)) {
      this.rx = info.copies >= 2 || this.rx >= 2 ? 4 : 2;
      this.losses = 0;
    }
    this.rxUntil = now + 120000;
  }
  choose(now, key, manual) {
    if (manual) return manual;
    const tx = now < this.txUntil ? this.tx : 1;
    if (key.startsWith('FRAG:') || key.startsWith('AUTHOR:')) {
      const id = key.startsWith('FRAG:') ? key.slice(5).split('/')[0] : key.slice(7)+'#0';
      const target = this.targets.get(id);
      if (target && now < target.until) return Math.max(tx,target.n);
    }
    if (key === 'BEACON') {
      // Discovery must work even when neither phone can decode a single frame.
      return Math.max(tx, [1,2,4,1][this.probes % 4]);
    }
    if (Mac.kind(key) === 'request' && this.retry(now, key))
      return Math.max(tx, Math.min(4, 2*this.request.copies));
    return tx;
  }
  sent(now, key, copies) {
    if (key === 'BEACON') this.probes++;
    if (Mac.kind(key) === 'request') this.request = { key, at:now, copies, reply:this.reply(now, key) };
  }
}
// Burst permission follows checked offers or confirmed C32 pairing. Older senders
// ignore the new low-nibble codes. State is per rotating session ID.
class BurstLink {
  static AUTO = 11;
  static BASE = 12;
  static TTL = 90000;
  constructor() { this.peers = new Map(); this.receiving = new Map(); this.pending = null; }
  reset() { this.peers.clear(); this.receiving.clear(); }
  offer(id, now, code, compact=false) {
    if (code !== BurstLink.AUTO && code !== BurstLink.BASE) { this.peers.delete(id); return; }
    const link = this.get(id, now) || { id, confirmed:false, fast:false, cooldown:0 };
    link.direct = false;
    link.compact = !!compact;
    link.sprintUntil = 0;
    link.auto = code === BurstLink.AUTO;
    link.until = now + BurstLink.TTL;
    this.peers.delete(id); this.peers.set(id, link);
    if (this.peers.size > 32) this.peers.delete(this.peers.keys().next().value);
  }
  get(id, now) {
    const p = this.peers.get(id);
    return p && now < p.until ? p : null;
  }
  mode(id, now, setting) {
    const p = this.get(id, now);
    if (!p || now < p.cooldown || setting === 'off') return null;
    return p.fast && p.auto && setting === 'auto' && now < p.fastUntil ? 'C64' : 'C32';
  }
  result(id, now, success, speedUp, mode, wide, clear=false) {
    const p = this.get(id, now);
    if (!p) return;
    // A missed S96 packet costs one extra attempt. Retain the ordinary
    // C64 -> C32 -> individual-fragment recovery chain, and suppress S96.
    if (mode==='S96' && !success) {
      p.sprintUntil = 0;
      p.sprintBlock = now+45000;
      p.wide = false;
      return;
    }
    p.confirmed = success;
    if (!success && mode !== 'C32') p.slowUntil = now + 45000;
    // A speed approval is useful only on a recent path. A missed
    // high-rate packet still forces the existing 45 s step-down.
    if (p.direct && success && speedUp) p.auto = true;
    p.fast = success && speedUp && !(now < p.slowUntil);
    p.fastUntil = p.fast ? now + 20000 : 0;
    p.wide = p.fast && wide && (mode==='C64' || mode==='C96');
    const short = mode==='C32' || mode==='S96';
    if (p.fast && short && wide && clear && !(now < p.sprintBlock)) {
      p.compact = true;
      p.sprintUntil = now+15000;
    } else if (!success || short || !p.fast || !wide) p.sprintUntil = 0;
    p.cooldown = !success && mode === 'C32' ? now + 60000 : 0;
    p.until = now + BurstLink.TTL;
  }
  // Last frame requests a bitmap. A missing final frame is covered
  // by the sender's timeout. Bound both time and storage per receiver.
  hear(key, now, f, healthy, wide) {
    for (const [k, v] of this.receiving) if (now > v.until) this.receiving.delete(k);
    const group = this.receiving.get(key) || { mask:0, count:f.count, fast:true, wide:true };
    if (group.count !== f.count) return null;
    group.mask |= 1 << f.index;
    group.fast = group.fast && healthy;
    group.wide = group.wide && wide;
    group.until = now + 25000;
    this.receiving.set(key, group);
    if (this.receiving.size > 32) this.receiving.delete(this.receiving.keys().next().value);
    if (f.index !== f.count-1) return null;
    // Both receive filters finish in the same callback for equal-length
    // parallel frames. Let the reply slot collect the other band's bit.
    return group;
  }
  accept(id, token, f) {
    const p = this.pending;
    if (!p || p.id !== id || p.token !== token || (f.mask >> p.count)) return false;
    this.pending = null;
    p.resolve(f); return true;
  }
}
if (typeof module !== 'undefined') { module.exports = Mac; module.exports.Gear = Gear; module.exports.Reach = Reach; module.exports.BurstLink = BurstLink; }
