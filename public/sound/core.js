// core.js — identity, signed chains, store, wire format. No audio, no DOM.
// Depends on tweetnacl (global `nacl`).

const RN = (() => {
  const enc = new TextEncoder(), dec = new TextDecoder();

  // ---------- bytes ----------
  const concat = (...arrs) => {
    const n = arrs.reduce((s, a) => s + a.length, 0);
    const out = new Uint8Array(n); let o = 0;
    for (const a of arrs) { out.set(a, o); o += a.length; }
    return out;
  };
  const u32 = n => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const u16 = n => new Uint8Array([(n >>> 8) & 255, n & 255]);
  const rd32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const rd16 = (b, o) => (b[o] << 8) | b[o + 1];
  const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
  const unhex = s => Uint8Array.from(s.match(/../g).map(h => parseInt(h, 16)));
  const b64 = u8 => btoa(Array.from(u8, c => String.fromCharCode(c)).join(''));
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const sha = bytes => nacl.hash(bytes).slice(0, 32);        // SHA-512 truncated to 32 B
  const shortOf = pub => sha(pub).slice(0, 4);               // 4-byte short id
  const ZERO16 = new Uint8Array(16);

  const MAX_BODY = 1000;          // entries are fragmented on the air, so bodies may exceed one frame
  const PREV_LEN = 16, BH_LEN = 16;
  const FRAG_DATA = 40;           // bytes of entry per piece (shorter pieces were tried: the extra frames cost more than they saved)
  const MAX_FRAGS = 32;           // pieces of one entry (a 1000-byte body needs 28)
  const MAX_SPARE = 254;          // highest piece number: pieces count up from 0, spares follow the entry's own pieces
  const STORE_KEY = 'rn.store2';  // format 2: signatures cover a hash of the body, so a body can be removed later

  // ---------- identity ----------
  function loadIdentity() {
    const raw = localStorage.getItem('rn.id');
    if (raw) {
      const j = JSON.parse(raw);
      return { pub: unb64(j.pub), sec: unb64(j.sec) };
    }
    const kp = nacl.sign.keyPair();
    localStorage.setItem('rn.id', JSON.stringify({ pub: b64(kp.publicKey), sec: b64(kp.secretKey) }));
    return { pub: kp.publicKey, sec: kp.secretKey };
  }

  // ---------- entries ----------
  // Entry types
  // 3, 4: notes on objects (object.js) · RETRACT: body = seq numbers (2 B each) of the author's own entries to
  // withdraw · VOUCH: body = public key (32 B) the author vouches for · FLAG: body = [author 4][seq 2] disputed
  const T = { POST: 0, REPLY: 1, PROFILE: 2, OBJ_NOTE: 3, OBJ_VIEW: 4, RETRACT: 5, VOUCH: 6, FLAG: 7 };

  // An entry: { seq, prev, ts, type, ttl, body | null, bh, sig }.
  //   ttl  hours the text should live (0 = keep). After that, phones remove the text.
  //   bh   first 16 bytes of the hash of the body. The signature covers bh, not the body itself, so a phone can
  //        drop the text of an entry (withdrawn, expired) and the chain still verifies. body === null means that.
  const bodyHash = body => sha(body).slice(0, BH_LEN);
  function signedBytes(pub, e) {
    return concat(pub, u32(e.seq), e.prev, u32(e.ts), new Uint8Array([e.type]), u16(e.ttl || 0), e.body ? bodyHash(e.body) : e.bh);
  }
  function entryHash(pub, e) { return sha(concat(signedBytes(pub, e), e.sig)); }

  // How much of an author a phone carries, by how well it knows them. Flooding with new identities fills only the
  // small shared space for unknown authors.
  const TIER = { MUTED: -1, UNKNOWN: 0, VOUCHED: 1, TRUSTED: 2, ME: 3 };
  const LIMIT = { [-1]: 0, 0: 30, 1: 300, 2: 3000, 3: 100000 };   // entries per author
  const MAX_UNKNOWN_AUTHORS = 150;

  // ---------- store ----------
  // chains: Map<shortHex, { pub: Uint8Array|null, entries: Entry[] (dense by seq), pending: Entry[] }>
  class Store {
    constructor() {
      this.generation = localStorage.getItem('rn.reset');
      this.chains = new Map(); this.onChange = () => {}; this.me = null; this.idx = null;
      try { this.trust = JSON.parse(localStorage.getItem('rn.trust') || '{}'); } catch (_) { this.trust = {}; }
      this.load();
      // Another tab of the same browser shares this localStorage. When it writes, fold its entries in.
      if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('storage', ev => {
        if (ev.key === null || (ev.key === STORE_KEY && ev.newValue === null)) { this.chains.clear(); this.idx = null; this.onChange(); return; }   // wiped elsewhere
        if (ev.key === 'rn.trust') { try { this.trust = JSON.parse(ev.newValue || '{}'); } catch (_) {} this.idx = null; this.onChange(); }
        if (ev.key === STORE_KEY && this.merge(ev.newValue)) this.onChange();
      });
    }

    key(short) { return hex(short); }

    chain(short, pub) {
      const k = this.key(short);
      let c = this.chains.get(k);
      if (!c) { c = { short, pub: null, entries: [], pending: [], retracted: new Set() }; this.chains.set(k, c); }
      if (pub && !c.pub) {
        if (!eq(shortOf(pub), short)) throw new Error('pubkey does not match short id');
        c.pub = pub;
      }
      return c;
    }

    // ----- who is who -----
    // trust: this phone's own list, { authorHex: 1 (trusted) | -1 (muted) }. Vouches are entries, so they travel.
    setTrust(short, v) { const k = this.key(short); if (v) this.trust[k] = v; else delete this.trust[k]; localStorage.setItem('rn.trust', JSON.stringify(this.trust)); this.idx = null; this.onChange(); }
    index() {
      if (this.idx) return this.idx;
      const vouched = new Map(), flags = new Map();          // author hex -> Set of voucher hex · 'author:seq' -> Set of flagger hex
      for (const [k, c] of this.chains) for (const e of c.entries) {
        if (!e.body) continue;
        if (e.type === T.VOUCH && e.body.length === 32) { const t = hex(shortOf(e.body)); if (!vouched.has(t)) vouched.set(t, new Set()); vouched.get(t).add(k); }
        if (e.type === T.FLAG && e.body.length >= 6) { const t = hex(e.body.slice(0, 4)) + ':' + rd16(e.body, 4); if (!flags.has(t)) flags.set(t, new Set()); flags.get(t).add(k); }
      }
      return this.idx = { vouched, flags };
    }
    tier(short) {
      const k = this.key(short);
      if (this.me && k === this.key(this.me)) return TIER.ME;
      if (this.trust[k] === -1) return TIER.MUTED;
      if (this.trust[k] === 1) return TIER.TRUSTED;
      const by = this.index().vouched.get(k);
      if (by) for (const v of by) if ((this.me && v === this.key(this.me)) || this.trust[v] === 1) return TIER.VOUCHED;
      return TIER.UNKNOWN;
    }
    vouchers(short) { return [...(this.index().vouched.get(this.key(short)) || [])]; }
    flags(short, seq) { return [...(this.index().flags.get(this.key(short) + ':' + seq) || [])]; }
    // how many entries of this author this phone will hold
    limit(short) {
      const t = this.tier(short);
      if (t === TIER.UNKNOWN && !this.chains.get(this.key(short))?.entries.length) {
        let n = 0; for (const c of this.chains.values()) if (c.entries.length && this.tier(c.short) === TIER.UNKNOWN) n++;
        if (n >= MAX_UNKNOWN_AUTHORS) return 0;
      }
      return LIMIT[t];
    }

    head(short) { const c = this.chains.get(this.key(short)); return c ? c.entries.length : 0; } // next seq
    frontier() {
      // [{short, next}] for every author we hold at least one entry of and pass on
      return [...this.chains.values()].filter(c => c.entries.length && this.tier(c.short) !== TIER.MUTED).map(c => ({ short: c.short, next: c.entries.length }));
    }

    // Try to accept an entry. Returns 'ok' | 'dup' | 'pending' | 'bad' | 'fork' | 'full'
    accept(short, e) {
      const c = this.chain(short);
      if (e.body && e.body.length > MAX_BODY) return 'bad';
      if (e.seq >= this.limit(short)) return 'full';
      if (!c.pub) { if (c.pending.length < 40) c.pending.push(e); return 'pending'; }
      if (e.seq < c.entries.length) {
        const mine = c.entries[e.seq];
        if (!eq(mine.hash, entryHash(c.pub, e))) return 'fork';
        // we hold only the stub and this copy has the text: keep the text, unless it was withdrawn or has expired
        if (!mine.body && e.body && !c.retracted.has(e.seq) && !this.expired(mine)) { mine.body = e.body; this.changed(); return 'ok'; }
        return 'dup';
      }
      if (e.seq > c.entries.length) { if (c.pending.length < 40 && !c.pending.some(p => p.seq === e.seq)) c.pending.push(e); return 'pending'; }
      // seq === next: verify link + signature
      const expectPrev = e.seq === 0 ? ZERO16 : c.entries[e.seq - 1].hash.slice(0, PREV_LEN);
      if (!eq(e.prev, expectPrev)) return 'bad';
      if (!e.body && (!e.bh || e.bh.length !== BH_LEN)) return 'bad';
      if (!nacl.sign.detached.verify(signedBytes(c.pub, e), e.sig, c.pub)) return 'bad';
      e.bh = e.body ? bodyHash(e.body) : e.bh; e.ttl = e.ttl || 0;
      e.hash = entryHash(c.pub, e);
      c.entries.push(e);
      this.apply(c, e);
      this.changed();
      this.drainPending(c);
      return 'ok';
    }
    changed() { this.idx = null; if (!this.loading) { this.save(); this.onChange(); } }
    expired(e, now = Date.now() / 1000) { return !!e.ttl && e.ts + e.ttl * 3600 < now; }
    // effects of an entry on others: a RETRACT removes the text of the author's own earlier entries
    apply(c, e) {
      if (this.expired(e) && e.type !== T.RETRACT) e.body = null;
      if (e.type === T.RETRACT && e.body) for (let i = 0; i + 1 < e.body.length; i += 2) {
        const seq = rd16(e.body, i); c.retracted.add(seq);
        if (seq < e.seq && c.entries[seq]) c.entries[seq].body = null;
      }
      if (c.retracted.has(e.seq)) e.body = null;
    }
    // remove the text of everything whose time is up; true if something changed
    sweep() {
      let n = 0;
      for (const c of this.chains.values()) for (const e of c.entries) if (e.body && e.type !== T.RETRACT && this.expired(e)) { e.body = null; n++; }
      if (n) this.changed();
      return n;
    }
    // why an entry has no text: 'withdrawn' | 'expired' | 'missing' (the phone we got it from did not have the text)
    stub(short, e) { const c = this.chains.get(this.key(short)); return e.body ? null : c && c.retracted.has(e.seq) ? 'withdrawn' : this.expired(e) ? 'expired' : 'missing'; }

    drainPending(c) {
      let progressed = true;
      while (progressed) {
        progressed = false;
        for (let i = 0; i < c.pending.length; i++) {
          const p = c.pending[i];
          if (p.seq === c.entries.length) {
            c.pending.splice(i, 1);
            if (this.accept(c.short, p) === 'ok') progressed = true;
            break;
          }
          if (p.seq < c.entries.length) { c.pending.splice(i, 1); i--; }
        }
      }
    }

    // What gap do we need for this author? (next seq we lack, if pending exists above it)
    gap(short) {
      const c = this.chains.get(this.key(short));
      if (!c) return null;
      if (!c.pub) return { author: true };
      if (c.pending.length) return { from: c.entries.length };
      return null;
    }

    // ttl: hours the text should live, 0 = keep
    append(id, type, body, ttl = 0) {
      const short = shortOf(id.pub);
      this.merge(localStorage.getItem(STORE_KEY));   // another tab may have appended to our own chain: never reuse a seq
      const c = this.chain(short, id.pub);
      const seq = c.entries.length;
      const prev = seq === 0 ? ZERO16 : c.entries[seq - 1].hash.slice(0, PREV_LEN);
      const e = { seq, prev, ts: Math.floor(Date.now() / 1000), type, ttl, body };
      e.sig = nacl.sign.detached(signedBytes(id.pub, e), id.sec);
      const was = this.me; this.me = short;           // our own chain is never limited
      const r = this.accept(short, e); if (was) this.me = was;
      if (r !== 'ok') throw new Error('append failed: ' + r);
      return e;
    }

    allEntries() {
      const out = [];
      for (const c of this.chains.values()) for (const e of c.entries) out.push({ short: c.short, ...e });
      return out.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    }

    nameOf(short) {
      const c = this.chains.get(this.key(short));
      if (!c) return null;
      for (let i = c.entries.length - 1; i >= 0; i--) if (c.entries[i].type === T.PROFILE && c.entries[i].body) return dec.decode(c.entries[i].body).slice(0, 40);
      return null;
    }

    save() {
      // A suspended tab may resume before its storage event arrives.
      if (this.loading || this.generation !== localStorage.getItem('rn.reset')) return;
      this.merge(localStorage.getItem(STORE_KEY));   // keep whatever another tab stored since we last looked
      const j = {};
      for (const [k, c] of this.chains) if (c.pub) j[k] = {
        pub: b64(c.pub),
        entries: c.entries.map(e => ({ seq: e.seq, prev: b64(e.prev), ts: e.ts, type: e.type, ttl: e.ttl || 0, ...(e.body ? { body: b64(e.body) } : { bh: b64(e.bh) }), sig: b64(e.sig) }))
      };
      try { localStorage.setItem(STORE_KEY, JSON.stringify(j)); this.fullErr = null; }
      catch (err) { this.fullErr = 'This device\'s storage is full: new messages are not being saved.'; }
    }
    // Fold a stored snapshot into memory. Chains are append-only and signed, so merging is a union:
    // accept() verifies every new entry and entries we already hold are skipped. Returns how many were added.
    merge(raw) {
      if (!raw) return 0;
      let j; try { j = JSON.parse(raw); } catch (_) { return 0; }
      const was = this.loading; this.loading = true; let added = 0;
      for (const k of Object.keys(j)) {
        try {
          const short = unhex(k), c = this.chain(short, unb64(j[k].pub)), before = c.entries.length;
          for (const e of j[k].entries) if (e.seq >= c.entries.length)
            this.accept(short, { seq: e.seq, prev: unb64(e.prev), ts: e.ts, type: e.type, ttl: e.ttl || 0, body: e.body !== undefined ? unb64(e.body) : null, bh: e.bh ? unb64(e.bh) : undefined, sig: unb64(e.sig) });
          this.drainPending(c);
          added += c.entries.length - before;
        } catch (_) {}
      }
      this.loading = was;
      return added;
    }
    load() { this.merge(localStorage.getItem(STORE_KEY)); }
    wipe() { localStorage.removeItem(STORE_KEY); this.chains.clear(); this.idx = null; this.onChange(); }
  }

  // ---------- wire format ----------
  // Every frame: [MAGIC, TYPE, ...payload]. Fits in one ggwave transmission (≤ 140 bytes).
  const MAGIC = 0x52; // 'R'
  const PACK = 0x4D;  // 'M': several frames in one transmission
  const F = { BEACON: 1, WANT: 2, AUTHOR: 3, ENTRY: 4, WANT_AUTHOR: 5, FRAG: 6, WANT_FRAG: 7, PING: 8, PAIR: 9, BURST: 10, RECEIPT: 11, PARCEL: 12, PARCEL_ACK: 13 };
  // Sealed messages (seal.js) travel with the same frames as entries. Where an entry has its author and number, a
  // sealed message has its 4-byte id and this number in place of the entry number: in BEACON items ("I hold it"),
  // in WANT requests ("send it"), in FRAG and WANT_FRAG.
  const SEAL = 0xFFFE;
  const MAX_FRAME = 140;

  // Serialized entry (without author): seq2 prev16 ts4 type1 ttl2 len2 body sig64.
  // len 0xFFFF = the text has been removed: the 16-byte body hash stands in its place.
  const HDR = 27;
  const entryBytes = e => concat(u16(e.seq), e.prev, u32(e.ts), new Uint8Array([e.type]), u16(e.ttl || 0),
    e.body ? concat(u16(e.body.length), e.body) : concat(u16(0xFFFF), e.bh), e.sig);
  const parseEntryBytes = b => {
    if (b.length < HDR + 64) return null;
    const len = rd16(b, 25), gone = len === 0xFFFF, n = gone ? BH_LEN : len;
    if (b.length !== HDR + n + 64 || (!gone && len > MAX_BODY)) return null;
    const mid = b.slice(HDR, HDR + n);
    return { seq: rd16(b, 0), prev: b.slice(2, 18), ts: rd32(b, 18), type: b[22], ttl: rd16(b, 23), body: gone ? null : mid, bh: gone ? mid : bodyHash(mid), sig: b.slice(HDR + n) };
  };

  // ---------- bundles ----------
  // Many chains in one byte string, for links that carry a lot at once (the screen-to-camera link).
  // Records: [1][public key 32] then, for that author, any number of [2][length 2][entry bytes].
  function bundle(store, pick = () => true) {
    const out = [];
    for (const c of store.chains.values()) {
      if (!c.pub || !c.entries.length || store.tier(c.short) === TIER.MUTED) continue;
      const es = c.entries.filter(e => pick(c, e)); if (!es.length) continue;
      out.push(new Uint8Array([1]), c.pub);
      for (const e of es) { const eb = entryBytes(e); out.push(new Uint8Array([2]), u16(eb.length), eb); }
    }
    return concat(...out);
  }
  // returns { ok, dup, other } counts; entries must come in chain order to be accepted, so send whole chains
  function unbundle(store, bytes) {
    const res = { ok: 0, dup: 0, other: 0 }; let short = null;
    for (let o = 0; o < bytes.length;) {
      if (bytes[o] === 1 && o + 33 <= bytes.length) { const pub = bytes.slice(o + 1, o + 33); short = shortOf(pub); try { store.chain(short, pub); } catch (_) { short = null; } o += 33; }
      else if (bytes[o] === 2 && o + 3 <= bytes.length) { const n = rd16(bytes, o + 1), e = parseEntryBytes(bytes.slice(o + 3, o + 3 + n)); o += 3 + n;
        if (!e || !short) { res.other++; continue; }
        const r = store.accept(short, e); res[r === 'ok' ? 'ok' : r === 'dup' ? 'dup' : 'other']++; }
      else break;
    }
    return res;
  }

  // ---------- spare pieces ----------
  // An entry of k pieces can be sent as more than k: any k of them, whichever arrive, give back the entry. So a
  // lost piece needs no request naming it, and one spare fills a different gap at every phone listening.
  // How: byte j of pieces 0 … k-1 are the values at x = 0 … k-1 of one polynomial of degree < k over GF(256)
  // (one polynomial per byte position); spare piece x (k ≤ x ≤ 254) holds the same polynomials' values at x.
  // Any k values fix such a polynomial (Lagrange), so any k pieces give back the missing ones.
  const GF = (() => {
    const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
    for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
    const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0, div = (a, b) => a ? EXP[LOG[a] + 255 - LOG[b]] : 0;
    // the weights that give the value at t from the values at the points xs
    const weights = (xs, t) => xs.map((xa, a) => { let num = 1, den = 1; for (let b = 0; b < xs.length; b++) if (b !== a) { num = mul(num, t ^ xs[b]); den = mul(den, xa ^ xs[b]); } return div(num, den); });
    const at = (rows, xs, t) => { const w = weights(xs, t), out = new Uint8Array(rows[0].length);
      for (let a = 0; a < rows.length; a++) { const wa = w[a], r = rows[a]; if (wa) for (let j = 0; j < out.length; j++) out[j] ^= mul(wa, r[j]); } return out; };
    return { at };
  })();
  // the entry's k pieces, each padded to FRAG_DATA bytes
  const rowsOf = data => { const k = Math.ceil(data.length / FRAG_DATA), rows = [];
    for (let i = 0; i < k; i++) { const r = new Uint8Array(FRAG_DATA); r.set(data.subarray(i * FRAG_DATA, (i + 1) * FRAG_DATA)); rows.push(r); } return rows; };
  // Put an entry back together from any k of its pieces: parts maps piece number → bytes (a spare's bytes without
  // its length byte), last = how many bytes the entry's last piece holds. null if too few.
  function assemble(parts, k, last) {
    if (parts.size < k || !last) return null;
    const have = [...parts.keys()].sort((a, b) => a - b).slice(0, k), rows = have.map(x => { const r = new Uint8Array(FRAG_DATA); r.set(parts.get(x).subarray(0, FRAG_DATA)); return r; });
    const out = [];
    for (let i = 0; i < k; i++) out.push(parts.has(i) && i < k ? rows[have.indexOf(i)] : GF.at(rows, have, i));
    const all = concat(...out);
    return all.slice(0, (k - 1) * FRAG_DATA + last);
  }

  // ggwave supplies error correction but no independent frame checksum. Keep beacons
  // readable by older phones: their item count lets them ignore the extra four bytes.
  // Once a checked beacon arrives, both sides can use the checked format. The seed
  // varies the tones of repeated requests and keys in case the room cancels a tone.
  // This is scrambling for sound only. Signatures and sealed messages are unchanged.
  const CHECKED = 0xAB; // a flipped bit cannot turn this into MAGIC or PACK
  function crc32(bytes) {
    let c = -1;
    for (const b of bytes) {
      c ^= b;
      for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return ~c >>> 0;
  }
  function scramble(src, seed) {
    let x = 0x9e3779b9 ^ seed;
    return src.map(b => {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      return b ^ (x >>> 8);
    });
  }
  const RUN = 0x1e, RUN_AUTHOR = 0xe1; // Burst tags, distinct from PACK.
  const wire = {
    // A BEACON inside the normal scrambled, CRC-protected envelope is
    // also an offer to receive a C32 burst. Previous checked decoders
    // already understand this envelope. Leave legacy discovery unchanged
    // by default, including range probes and compatibility fallbacks.
    checked(b, seed = crypto.getRandomValues(new Uint8Array(1))[0], offer = false) {
      if (b[0] !== MAGIC) throw new Error('expected a single Undertone frame');
      const body = b[1] === F.BEACON && !offer ? b : concat(Uint8Array.of(CHECKED, seed), scramble(b.subarray(1), seed));
      if (body.length + 4 > MAX_FRAME) throw new Error('checked frame too long');
      return concat(body, u32(crc32(body)));
    },
    // An entry goes on the air as short FRAG frames: [MAGIC, FRAG, author4, seq2, idx, count, data]; count = k,
    // the entry's own pieces are idx 0 … k-1, spares are idx k … 254: [MAGIC, FRAG, author4, seq2, idx, count, last, data]
    // where last = how many bytes piece k-1 holds and data is always FRAG_DATA bytes.
    frags(short, e) { return wire.fragsOf(short, e.seq, entryBytes(e)); },
    spare(short, e, x) { return wire.spareOf(short, e.seq, entryBytes(e), x); },
    // the same for any bytes: a sealed message is sent as fragsOf(id, SEAL, blob)
    fragsOf(short, seq, data) {
      const n = Math.ceil(data.length / FRAG_DATA);
      if (n > MAX_FRAGS) throw new Error('too large to send in pieces');
      const out = [];
      for (let i = 0; i < n; i++)
        out.push(concat(new Uint8Array([MAGIC, F.FRAG]), short, u16(seq), new Uint8Array([i, n]), data.slice(i * FRAG_DATA, (i + 1) * FRAG_DATA)));
      return out;
    },
    spareOf(short, seq, data, x) {
      const rows = rowsOf(data), k = rows.length;
      if (k > MAX_FRAGS || x < k || x > MAX_SPARE) throw new Error('no spare piece ' + x);
      return concat(new Uint8Array([MAGIC, F.FRAG]), short, u16(seq), new Uint8Array([x, k, data.length - (k - 1) * FRAG_DATA]), GF.at(rows, rows.map((_, i) => i), x));
    },
    // Adding a contact (seal.js): first a commitment to this phone's keys, then, once another phone's commitment has
    // been heard, the keys themselves. [MAGIC, PAIR, sender4, 1, commitment16] · [MAGIC, PAIR, sender4, 2, sign32, box32]
    pairCommit(myShort, c) { return concat(new Uint8Array([MAGIC, F.PAIR]), myShort, new Uint8Array([1]), c); },
    pairReveal(myShort, sign, box) { return concat(new Uint8Array([MAGIC, F.PAIR]), myShort, new Uint8Array([2]), sign, box); },
    // Pairing v2. A directed commitment echoes the sender ID of a prior
    // commitment. A directed reveal may also acknowledge the peer's reveal.
    // Neither flag replaces key verification or comparing both check codes.
    // 6 offers consecutive FRAG runs. 7/8 accept them, 9/10 also
    // indicate a clear receive path for the next C64 packet. A reply
    // is acknowledged by the second subtype of each new pair.
    // Subtype 11 offers fixed-size sealed packets. 12/13 are the
    // matching fast key reveals with a very clear return path.
    // On checked ggwave (never C32), 7/8 advertise one complete
    // envelope with a return slot, 9/10 also report a clear incoming path.
    // Older versions send only 4/5 on this transport.
    pairHello(from, c, to, compact=false, sprint=false) {
      return concat(Uint8Array.of(MAGIC,F.PAIR),from,Uint8Array.of(compact ? (sprint ? 11 : 6) : 3),c,to || []);
    },
    pairKeys(from, to, sign, box, answered, compact=false, fast=false, sprint=false) {
      const sub = (compact ? (fast ? (sprint ? 12 : 9) : 7) : 4) + (answered ? 1 : 0);
      return concat(Uint8Array.of(MAGIC,F.PAIR),from,Uint8Array.of(sub),to,sign,box);
    },
    // "I still need `need` pieces of this entry": any will do. Requests may end with one extra byte: the speed
    // (step of Gear.LADDER, mac.js) the asker would like the answer in.
    wantFrag(myShort, short, seq, need, gear) { return concat(new Uint8Array([MAGIC, F.WANT_FRAG]), myShort, short, u16(seq), new Uint8Array([Math.max(1, Math.min(255, need))]), gear === undefined ? [] : [gear]); },
    // Several frames in one transmission, for the fast speeds: [PACK, then for each frame: length 1, frame]
    pack(frames) { return concat(new Uint8Array([PACK]), ...frames.map(f => concat(new Uint8Array([f.length]), f))); },
    unpack(b) {
      if (b.length < 3 || b[0] !== PACK) return null;
      const out = []; for (let o = 1; o < b.length;) { const n = b[o]; if (!n || o + 1 + n > b.length) break; out.push(b.slice(o + 1, o + 1 + n)); o += 1 + n; }
      return out;
    },
    // The physical layer checks the whole burst with CRC32. The address
    // is the requester's rotating session ID. A receipt only confirms a hop.
    burst(to, token, index, count, frames) {
      const out = concat(Uint8Array.of(MAGIC, F.BURST), to, token, Uint8Array.of(index, count), wire.pack(frames));
      if (!wire.readBurst(out)) throw Error('invalid burst');
      return out;
    },
    // One run of consecutive, original FRAGs from the same entry or blob.
    // 12-byte burst header, tag, short4, seq2, first1, total1, length1,
    // optional public author key32, then the unchanged piece data.
    compactSize(frames) {
      if (!Array.isArray(frames) || !frames.length || frames.length > 5) return Infinity;
      let pub, first, next, size = 22;
      for (const bytes of frames) {
        if (!(bytes instanceof Uint8Array) || bytes.length > 10 + FRAG_DATA) return Infinity;
        const f = wire.parsePlain(bytes);
        if (f?.type === 'AUTHOR' && !pub && !first) {
          pub = f.pub; size += 32;
          continue;
        }
        if (f?.type !== 'FRAG' || f.spare) return Infinity;
        if (!first) {
          if (pub && (f.idx !== 0 || f.seq === SEAL || !eq(shortOf(pub),f.short))) return Infinity;
          first = f; next = f.idx;
        }
        if (f.idx !== next++ || f.count !== first.count || f.seq !== first.seq || !eq(f.short,first.short)) return Infinity;
        size += f.data.length;
      }
      return first && size <= 200 ? size : Infinity;
    },
    compactBurst(to, token, index, count, frames) {
      const size = wire.compactSize(frames);
      if (!Number.isFinite(size) || !(to instanceof Uint8Array) || to.length !== 4 || !to.some(Boolean) ||
          !(token instanceof Uint8Array) || token.length !== 4 || !Number.isInteger(count) || count < 1 || count > 4 ||
          !Number.isInteger(index) || index < 0 || index >= count) throw Error('invalid compact burst');
      const author = frames[0][1] === F.AUTHOR, pieces = author ? frames.slice(1) : frames;
      return concat(Uint8Array.of(MAGIC,F.BURST), to, token, Uint8Array.of(index,count,author ? RUN_AUTHOR : RUN),
        pieces[0].subarray(2,10), Uint8Array.of(size - (author ? 54 : 22)), author ? frames[0].subarray(2) : [],
        ...pieces.map(part => part.subarray(10)));
    },
    // S96 has its own physical mode and CRC. The complete sealed envelope
    // supplies its own blob ID and piece boundaries. Only a shared receipt
    // adds a descriptor after to4/token4: 1010 | (count-1):2 | index:2.
    sprintBurst(to, token, frames, index=0, count=1) {
      if (!(to instanceof Uint8Array) || to.length !== 4 || !to.some(Boolean) ||
          !(token instanceof Uint8Array) || token.length !== 4 ||
          !Number.isInteger(count) || count < 1 || count > 4 ||
          !Number.isInteger(index) || index < 0 || index >= count ||
          !Array.isArray(frames) || (frames.length !== 2 && frames.length !== 3))
        throw Error('invalid sprint burst');
      for (const f of frames) {
        if (!(f instanceof Uint8Array) || f.length <= 10 || f.length > 10 + FRAG_DATA)
          throw Error('invalid sprint piece');
      }
      const descriptor = count === 1 ? [] : Uint8Array.of(0xa0 | ((count-1)<<2) | index);
      const out = concat(to,token,descriptor,...frames.map(f=>f.subarray(10)));
      // Reconstruct the canonical originals to reject partial, mixed, reordered
      // or spare pieces and mismatched blob IDs before stripping the headers.
      const packet = wire.readSprint(out);
      if (!packet || packet.index !== index || packet.count !== count || packet.frames.length !== frames.length ||
          !packet.frames.every((f,i)=>eq(f,frames[i]))) throw Error('invalid sprint pieces');
      return out;
    },
    // Only call for a CRC-verified S96 payload. No in-band tag distinguishes
    // these opaque bytes from other formats. Seal still checks and opens them.
    readSprint(b) {
      if (!(b instanceof Uint8Array)) return null;
      let index=0, count=1;
      if (b.length === 85 || b.length === 109) {
        const descriptor = b[8];
        index = descriptor & 3;
        count = ((descriptor >> 2) & 3) + 1;
        if ((descriptor & 0xf0) !== 0xa0 || count < 2 || index >= count) return null;
      } else if (b.length !== 84 && b.length !== 108) return null;
      const to = b.slice(0,4);
      if (!to.some(Boolean)) return null;
      const blob = b.subarray(count === 1 ? 8 : 9), frames = wire.fragsOf(shortOf(blob),SEAL,blob);
      return { type:'BURST', to, token:b.slice(4,8), index, count, frames, compact:true, sprint:true };
    },
    receipt(from, token, mask, speedUp, wide) {
      return concat(Uint8Array.of(MAGIC, F.RECEIPT), from, token, Uint8Array.of(mask | (speedUp ? 128 : 0) | (wide && speedUp ? 64 : 0)));
    },
    readBurst(b) {
      if (b.length < 11 || b.length > 200 || b[0] !== MAGIC) return null;
      const token = b.slice(6, 10);
      if (b[1] === F.RECEIPT && b.length === 11 && (b[10] & 15) && !(b[10] & 48) && (b[10] & 192) !== 64)
        return { type: 'RECEIPT', from: b.slice(2, 6), token, mask: b[10] & 15, speedUp: !!(b[10] & 128), wide: !!(b[10] & 64) };
      const index = b[10], count = b[11];
      if (b[1] !== F.BURST || !(count >= 1 && count <= 4) || index >= count) return null;
      if (b[12] === RUN || b[12] === RUN_AUTHOR) {
        // The physical CRC protects the bytes. Validate the whole descriptor
        // before exposing any piece to ordinary reassembly or receipts.
        const author = b[12] === RUN_AUTHOR, start = author ? 54 : 22;
        if (!(b instanceof Uint8Array) || b.length <= start || b.length !== start + b[21]) return null;
        const to = b.slice(2,6), first = b[19], total = b[20];
        const end = first + Math.ceil(b[21]/FRAG_DATA);
        if (!to.some(Boolean) || total > MAX_FRAGS || end > total || (end < total && b[21] % FRAG_DATA)) return null;
        const frames = [];
        if (author) {
          const pub = b.subarray(22,start);
          if (first !== 0 || rd16(b,17) === SEAL || !eq(shortOf(pub),b.subarray(13,17))) return null;
          frames.push(wire.author(pub));
        }
        for (let pos = start, i = first; i < end; pos += FRAG_DATA, i++) {
          frames.push(concat(Uint8Array.of(MAGIC,F.FRAG), b.subarray(13,19), Uint8Array.of(i,total),
            b.subarray(pos,pos + FRAG_DATA)));
        }
        return { type:'BURST', to, token, index, count, frames, compact:true };
      }
      if (b[12] !== PACK) return null;
      // Parse atomically. A damaged tail cannot acknowledge a valid prefix.
      const frames = [];
      for (let pos = 13; pos < b.length;) {
        const n = b[pos++];
        if (!n || pos + n > b.length) return null;
        const part = b.slice(pos, pos+n), f = wire.parsePlain(part);
        if (!f || !['FRAG', 'AUTHOR'].includes(f.type)) return null;
        frames.push(part); pos += n;
      }
      return frames.length ? { type: 'BURST', to: b.slice(2, 6), token, index, count, frames } : null;
    },
    beacon(myShort, frontier) {
      const items = frontier.slice(0, 22);
      return concat(new Uint8Array([MAGIC, F.BEACON]), myShort, new Uint8Array([items.length]),
        ...items.map(it => concat(it.short, u16(it.next))));
    },
    want(myShort, reqs, gear) { // reqs: [{short, from}]
      return concat(new Uint8Array([MAGIC, F.WANT]), myShort, new Uint8Array([reqs.length]),
        ...reqs.map(r => concat(r.short, u16(r.from))), gear === undefined ? [] : [gear]);
    },
    wantAuthor(myShort, short) { return concat(new Uint8Array([MAGIC, F.WANT_AUTHOR]), myShort, short); },
    author(pub) { return concat(new Uint8Array([MAGIC, F.AUTHOR]), pub); },
    // range test: [MAGIC, PING, author4, number2, filler] at the size of a full piece frame, so it fares as pieces do
    ping(myShort, n, size = 10 + FRAG_DATA) { const b = new Uint8Array(size); b.set([MAGIC, F.PING]); b.set(myShort, 2); b.set(u16(n & 0xffff), 6); for (let i = 8; i < size; i++) b[i] = (i * 151 + n) & 255; return b; },
    // A short sealed envelope is already padded and authenticated. Carry
    // the exact bytes. Address only the rotating peer ID for a link receipt.
    parcel(to,token,blob) {
      if (to.length!==4 || !to.some(Boolean) || token.length!==4 || ![76,100].includes(blob.length))
        throw new Error('Invalid parcel');
      return concat(Uint8Array.of(MAGIC,F.PARCEL),to,token,blob);
    },
    parcelAck(from,token) {
      if (from.length!==4 || !from.some(Boolean) || token.length!==4) throw new Error('Invalid parcel receipt');
      return concat(Uint8Array.of(MAGIC,F.PARCEL_ACK),from,token);
    },
    parse(b) {
      if (b[0] === CHECKED || (b[0] === MAGIC && b[1] === F.BEACON && b.length === 11 + 6 * b[6])) {
        if (b.length < 7 || b.length > MAX_FRAME) return null;
        const body = b.subarray(0, b.length - 4);
        if (crc32(body) !== rd32(b, body.length)) return null;
        const plain = b[0] === CHECKED ? concat(Uint8Array.of(MAGIC), scramble(body.subarray(2), b[1])) : body;
        // Parcels have no legacy unchecked representation.
        if (b[0] === CHECKED && (plain[1] === F.PARCEL || plain[1] === F.PARCEL_ACK)) {
          const address = plain.slice(2,6), token = plain.slice(6,10);
          if (!address.some(Boolean)) return null;
          if (plain[1] === F.PARCEL && [86,110].includes(plain.length))
            return { type:'PARCEL', checked:true, to:address, token, blob:plain.slice(10) };
          if (plain[1] === F.PARCEL_ACK && plain.length===10)
            return { type:'PARCEL_ACK', checked:true, from:address, token };
          return null;
        }
        const f = wire.parsePlain(plain);
        if (f) f.checked = true;
        if (f?.type === 'BEACON' && b[0] === CHECKED) f.c32 = true;
        return f;
      }
      return wire.parsePlain(b);
    },
    parsePlain(b) {
      if (b.length < 2 || b[0] !== MAGIC) return null;
      const t = b[1];
      try {
        if (t === F.BEACON) {
          const from = b.slice(2, 6), n = b[6], items = [];
          if (n > 22 || b.length !== 7 + 6 * n) return null;
          for (let i = 0; i < n; i++) { const o = 7 + i * 6; items.push({ short: b.slice(o, o + 4), next: rd16(b, o + 4) }); }
          return { type: 'BEACON', from, items };
        }
        if (t === F.WANT) {
          const from = b.slice(2, 6), n = b[6], reqs = [];
          if (!n || n > 22 || (b.length !== 7 + 6 * n && b.length !== 8 + 6 * n)) return null;
          for (let i = 0; i < n; i++) { const o = 7 + i * 6; reqs.push({ short: b.slice(o, o + 4), from: rd16(b, o + 4) }); }
          return { type: 'WANT', from, reqs, gear: b.length > 7 + n * 6 ? b[7 + n * 6] : undefined };
        }
        if (t === F.WANT_AUTHOR && b.length === 10) return { type: 'WANT_AUTHOR', from: b.slice(2, 6), short: b.slice(6, 10) };
        if (t === F.FRAG) {
          const idx = b[8], k = b[9];
          if (b.length < 11 || k < 1 || k > MAX_FRAGS || idx > MAX_SPARE) return null;
          const f = { type: 'FRAG', short: b.slice(2, 6), seq: rd16(b, 6), idx, count: k, spare: idx >= k };
          if (f.spare) { f.last = b[10]; f.data = b.slice(11); if (f.data.length !== FRAG_DATA || f.last < 1 || f.last > FRAG_DATA) return null; }
          else { f.data = b.slice(10); if (f.data.length > FRAG_DATA || (idx < k - 1 && f.data.length !== FRAG_DATA)) return null; if (idx === k - 1) f.last = f.data.length; }
          return f;
        }
        if (t === F.WANT_FRAG) return (b.length !== 13 && b.length !== 14) || !b[12] || b[12] > MAX_FRAGS ? null : { type: 'WANT_FRAG', from: b.slice(2, 6), short: b.slice(6, 10), seq: rd16(b, 10), need: b[12], gear: b.length > 13 ? b[13] : undefined };
        if (t === F.AUTHOR && b.length === 34) return { type: 'AUTHOR', pub: b.slice(2, 34) };
        if (t === F.PAIR) { const sub = b[6];
          if (sub === 1 && b.length === 23) return { type: 'PAIR', from: b.slice(2, 6), commit: b.slice(7, 23) };
          if (sub === 2 && b.length === 71) return { type: 'PAIR', from: b.slice(2, 6), sign: b.slice(7, 39), box: b.slice(39, 71) };
          if ((sub === 3 || sub === 6 || sub === 11) && (b.length === 23 || b.length === 27))
            return { type:'PAIR', from:b.slice(2,6), modern:true, ...(sub!==3 ? {compact:true} : {}), ...(sub===11 ? {sprint:true} : {}), commit:b.slice(7,23), to:b.length === 27 ? b.slice(23) : null };
          if (((sub >= 7 && sub <= 10) || sub === 12 || sub === 13) && b.length === 75)
            return { type:'PAIR', from:b.slice(2,6), modern:true, compact:true, fast:sub>=9, ...(sub>=12 ? {sprint:true} : {}), to:b.slice(7,11),
              sign:b.slice(11,43), box:b.slice(43), answered:sub===8 || sub===10 || sub===13 };
          if ((sub === 4 || sub === 5) && b.length === 75)
            return { type:'PAIR', from:b.slice(2,6), modern:true, to:b.slice(7,11), sign:b.slice(11,43), box:b.slice(43), answered:sub === 5 };
          return null; }
        if (t === F.PING) return b.length < 8 ? null : { type: 'PING', from: b.slice(2, 6), n: rd16(b, 6) };
      } catch (_) { return null; }
      return null;
    }
  };

  return { enc, dec, concat, hex, unhex, b64, unb64, eq, sha, shortOf, u16, u32,
           MAX_BODY, MAX_FRAME, FRAG_DATA, SEAL, MAX_FRAGS, MAX_SPARE, assemble, T, F, TIER, LIMIT, STORE_KEY, Store, wire, loadIdentity, signedBytes, entryHash,
           entryBytes, parseEntryBytes, bodyHash, bundle, unbundle };
})();
