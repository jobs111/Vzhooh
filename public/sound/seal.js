// seal.js — private messages: contacts added in person, sealed messages that other phones carry without being able
// to read them, groups, key rotation and an optional passcode. No audio, no DOM. Depends on nacl and RN (core.js).
//
// On the air a sealed message is   [expires 4][R 32][box]
//   expires  hour (since 1970) after which phones drop it. The only thing in the clear.
//   R        one-to-one: the public half of a key pair made for this message alone. Group: 32 random bytes.
//            The two look alike, so a listener cannot tell a group message from a private one.
//   box      XSalsa20-Poly1305 (nacl.secretbox) with nonce = first 24 bytes of sha(expires | R) and key
//              one-to-one  sha(DH(e, B) | DH(A, B) | R | B)
//                          e = the message's own key, A = the sender's lasting key, B = the receive key the
//                          recipient last gave the sender. Only the recipient can make this key, and only together
//                          with the A of a contact it has met: the message is hidden and its sender proven at once,
//                          with nothing on the air that says who either of them is.
//              group       sha(group key | R)
// Inside, padded with zeros to one of a few fixed sizes, so the length gives little away:
//   [kind 1][time 4][len 2][content]                         MSG text · KEY a new receive key · INVITE a group
//   [kind 1][time 4][author 4][sig 64][len 2][content]       GMSG group text, signed with the author's posting key
//                                                            (a group key alone would let members pose as each other)
// CMSG and CGMSG use the same layout, with compressed content. Only compress the text of ONE message.
// No history, keys, names or signatures in the compressor. The group signature still covers the original bytes.
// A phone tries every key it holds on every sealed message that reaches it. That costs one key agreement per own
// key plus a hash and a check per contact: hundreds of contacts and messages take well under a second.
//
// Receive keys change every week. A contact learns the new one in a sealed KEY message; the old secret is kept five
// more weeks for messages still on their way, then deleted. A message whose receive key has been deleted cannot be
// read by anyone, even with this phone in hand. A sender whose newest receive key for a contact is more than three
// weeks old writes to the contact's lasting key instead, which is never deleted: a contact who missed the KEY messages
// still gets through (without that protection). The lasting key A never changes (contacts know you by it).
//
// Adding a contact (two phones side by side, over sound): each phone first sends a commitment (a hash) of its two
// public keys, and only after hearing another phone's commitment sends the keys themselves. Both screens then show a
// 6-digit check code made from both phones' keys; the two people compare them. Someone in the room who swapped in
// keys of their own would have had to commit to them before seeing the real ones, so the codes would differ except
// by a one-in-a-million chance.
const Seal = (() => {
  const R = typeof RN !== 'undefined' ? RN : global.RN;
  const { concat, sha, hex, unhex, b64, unb64, eq, u16, u32, enc, dec, shortOf } = R;
  const rd32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const rd16 = (b, o) => (b[o] << 8) | b[o + 1];
  const K = { MSG: 1, KEY: 2, INVITE: 3, GMSG: 4, CMSG: 5, CGMSG: 6 };
  const SIZES = [24, 48, 96, 192, 384, 768, 1024];
  const MAX_INNER = 1024, HEAD = 36, MAC = 16, MAX_BLOB = HEAD + MAC + MAX_INNER;
  const MAX_TEXT = MAX_INNER - 7, MAX_GTEXT = MAX_INNER - 75;
  const DAY = 86400, ROTATE = 7 * DAY, KEEP_OLD = 35 * DAY, TRUST_RECV = 21 * DAY;
  const MAX_HOURS = 31 * 24;                       // phones refuse to carry a message meant to live longer
  const ITER = 310000;                             // passcode stretching (PBKDF2-SHA256)
  const now = () => Math.floor(Date.now() / 1000);
  const hourNow = () => Math.floor(Date.now() / 3600000);

  const pad = inner => { const n = SIZES.find(s => s >= inner.length); if (!n) throw new Error('message too long'); const out = new Uint8Array(n); out.set(inner); return out; };
  const nonceOf = (exp4, r) => sha(concat(exp4, r)).slice(0, 24);
  const blobId = b => sha(b).slice(0, 4);
  const expOf = b => rd32(b, 0);
  // what the air would carry for a message of n content bytes (one-to-one or group)
  const sizeFor = (n, group = false) => { const inner = n + (group ? 75 : 7), s = SIZES.find(x => x >= inner); return s ? HEAD + MAC + s : 0; };

  // Static prefix codes plus LZ77 for repeated UTF-8 byte sequences. Bits are MSB first.
  // 10 bits of original length, then 4-bit tokens. 0..11 are frequent letters, 12..13
  // take 3 extra bits to select the next 16, 14 quotes a byte, 15 copies earlier output.
  // The final partial byte is zero-filled. Never change this alphabet for kinds 5 and 6.
  const alphabet = ' etaoinshrdlucmfwypvbgkjqxz.';
  function packText(bytes, group, compress) {
    const before = sizeFor(bytes.length, group);
    if (compress !== true || !before || before === sizeFor(0, group)) return bytes;
    const buf = new Uint8Array(2 * bytes.length + 2);
    let pos = 0;
    function put(x, width) {
      for (let b = width - 1; b >= 0; b--, pos++) buf[pos >> 3] |= ((x >> b) & 1) << (7 - (pos & 7));
    }
    put(bytes.length, 10);
    for (let i = 0; i < bytes.length;) {
      // At most 1017 input bytes. Keep the longest match, including overlapping copies.
      let best = 0, distance = 0;
      for (let j = i - 1; j >= 0 && i + best < bytes.length; j--) {
        if (bytes[j + best] !== bytes[i + best]) continue;
        let n = 0;
        while (i + n < bytes.length && bytes[j + n] === bytes[i + n]) n++;
        if (n > best) { best = n; distance = i - j; }
      }
      if (best >= 6) {
        put(15, 4); put(distance, 10); put(best, 10); i += best;
      } else {
        const byte = bytes[i++], k = alphabet.indexOf(String.fromCharCode(byte));
        if (k < 0) { put(14, 4); put(byte, 8); }
        else if (k < 12) put(k, 4);
        else put(96 + k - 12, 7);
      }
    }
    const length = Math.ceil(pos / 8);
    return length < bytes.length && sizeFor(length, group) < before ? buf.slice(0, length) : bytes;
  }
  function unpackText(bytes, group) {
    let pos = 0;
    function read(width) {
      let x = 0;
      for (let b = 0; b < width; b++, pos++) x = 2 * x + ((bytes[pos >> 3] >> (7 - (pos & 7))) & 1);
      return x;
    }
    if (bytes.length < 2) return null;
    const length = read(10), bits = bytes.length * 8;
    if (length > (group ? MAX_GTEXT : MAX_TEXT) || sizeFor(bytes.length, group) >= sizeFor(length, group)) return null;
    const out = new Uint8Array(length);
    for (let i = 0; i < length;) {
      if (pos + 4 > bits) return null;
      const token = read(4);
      if (token < 12) out[i++] = alphabet.charCodeAt(token);
      else if (token < 14) {
        if (pos + 3 > bits) return null;
        out[i++] = alphabet.charCodeAt(12 + (token - 12) * 8 + read(3));
      } else if (token === 14) {
        if (pos + 8 > bits) return null;
        out[i++] = read(8);
      } else {
        if (pos + 20 > bits) return null;
        const distance = read(10), n = read(10);
        if (!distance || distance > i || n < 6 || i + n > length) return null;
        for (let end = i + n; i < end; i++) out[i] = out[i - distance];
      }
    }
    if (bits - pos >= 8 || read(bits - pos) !== 0) return null;
    return out;
  }
  const sizeForText = (text, group = false, compress = false) => sizeFor(packText(enc.encode(text), group, compress).length, group);

  function sealTo(inner, fromSec, toPub, expH) {
    const e = nacl.box.keyPair(), exp = u32(expH);
    const key = sha(concat(nacl.scalarMult(e.secretKey, toPub), nacl.scalarMult(fromSec, toPub), e.publicKey, toPub));
    return concat(exp, e.publicKey, nacl.secretbox(pad(inner), nonceOf(exp, e.publicKey), key));
  }
  function sealGroup(inner, gkey, expH) {
    const r = nacl.randomBytes(32), exp = u32(expH);
    return concat(exp, r, nacl.secretbox(pad(inner), nonceOf(exp, r), sha(concat(gkey, r))));
  }
  const packedUTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  function parseInner(p, inGroup = false, song = false) {
    if (p.length < 7) return null;
    const ts = rd32(p, 1), group = p[0] === K.GMSG || p[0] === K.CGMSG, start = group ? 75 : 7;
    if (group !== inGroup || p.length < start) return null;
    const len = rd16(p, start - 2);
    if (start + len > p.length) return null;
    if (song && (!len || p.subarray(start + len).some(b => b !== 0))) return null;
    const m = { kind: p[0], ts, content: p.slice(start, start + len) };
    if (group) { m.author = p.slice(5, 9); m.sig = p.slice(9, 73); }
    const compressed = m.kind === K.CMSG || m.kind === K.CGMSG;
    if (compressed) {
      m.content = unpackText(m.content, group);
      if (!m.content) return null;
      m.kind = group ? K.GMSG : K.MSG;
    }
    if (song && m.kind !== K.MSG && m.kind !== K.GMSG) return null;
    if (song || compressed) {
      try { m.text = packedUTF8.decode(m.content); } catch (_) { return null; }
      if (song && !m.text.trim()) return null;
    }
    return m;
  }
  const gsigBytes = (gid, ts, content) => concat(enc.encode('rn-group'), gid, u32(ts), content);

  // ---------- adding a contact ----------
  const commitOf = (sign, box) => sha(concat(enc.encode('rn-commit'), sign, box)).slice(0, 16);
  function checkCode(aSign, aBox, bSign, bBox) {
    const a = concat(aSign, aBox), b = concat(bSign, bBox), [x, y] = hex(a) < hex(b) ? [a, b] : [b, a];
    const n = rd32(sha(concat(enc.encode('rn-check'), x, y)), 0) % 1000000, s = String(n).padStart(6, '0');
    return s.slice(0, 3) + ' ' + s.slice(3);
  }

  // ---------- passcode ----------
  async function stretch(pass, salt, iter) {
    const c = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto : require('crypto').webcrypto;
    const k = await c.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await c.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, k, 256));
  }

  // ---------- this phone's private side ----------
  // State (kept in storage under 'rn.priv', encrypted with the passcode if one is set):
  //   keys      [{ pub, sec, made }]: keys[0] is the lasting key A (also the first receive key); the last one is the
  //             current receive key
  //   contacts  { id: { sign, box, recv, name, added, code } }, id = the hex short id of their posting key, as in the feed
  //   groups    { gid hex: { name, key, members: [posting key b64], made, by } }
  //   threads   { 'c:' + contact id | 'g:' + gid: [{ id, dir 'in'|'out', ts, text, author, ok, song? }] }
  //   unread    { thread: count } · opened: ids of sealed messages already read here
  class Private {
    constructor(storage, ident) {
      this.ls = storage || localStorage; this.ident = ident; this.s = null; this.locked = false; this.passKey = null; this.lockInfo = null;
      this.generation = this.ls.getItem('rn.reset');
      this.dh = new Map(); this.onChange = () => {};
      const raw = this.ls.getItem('rn.priv'); let j = null; try { j = raw && JSON.parse(raw); } catch (_) {}
      if (j && j.lock) { this.locked = true; this.lockInfo = j.lock; }
      else if (j && j.plain) this.s = j.plain;
      else { this.s = Private.fresh(); this.save(); }
    }
    static fresh() { const k = nacl.box.keyPair(); return { v: 1, keys: [{ pub: b64(k.publicKey), sec: b64(k.secretKey), made: now() }], contacts: {}, groups: {}, threads: {}, unread: {}, opened: [] }; }
    get hasPass() { return !!this.lockInfo; }
    get ready() { return !!this.s && !this.locked; }
    save() {
      if (!this.s) return;
      // A reset in another tab must win over a delayed unlock, song import
      // or key rotation, even before this tab processes the storage event.
      if (this.generation !== this.ls.getItem('rn.reset')) {
        this.fullErr = 'Storage was reset in another tab. Reload to continue.';
        return;
      }
      let v;
      if (this.passKey) { const nonce = nacl.randomBytes(24); v = { lock: { salt: this.lockInfo.salt, iter: this.lockInfo.iter, nonce: b64(nonce), ct: b64(nacl.secretbox(enc.encode(JSON.stringify(this.s)), nonce, this.passKey)) } }; this.lockInfo = v.lock; }
      else v = { plain: this.s };
      try { this.ls.setItem('rn.priv', JSON.stringify(v)); this.fullErr = null; } catch (_) { this.fullErr = 'Storage is full: private messages are not being saved.'; }
    }
    changed() { this.save(); this.onChange(); }
    async setPass(pass) {
      if (!this.ready) throw new Error('unlock first');
      const state = this.s, salt = nacl.randomBytes(16), key = await stretch(pass, salt, ITER);
      if (state !== this.s || this.generation !== this.ls.getItem('rn.reset')) throw new Error('Messages changed. Try again.');
      this.passKey = key; this.lockInfo = { salt: b64(salt), iter: ITER }; this.save(); this.onChange();
    }
    removePass() { if (!this.ready) return; this.passKey = null; this.lockInfo = null; this.save(); this.onChange(); }
    async unlock(pass) {
      if (!this.locked) return true;
      const L = this.lockInfo, key = await stretch(pass, unb64(L.salt), L.iter), pt = nacl.secretbox.open(unb64(L.ct), unb64(L.nonce), key);
      if (!pt || L !== this.lockInfo || this.generation !== this.ls.getItem('rn.reset')) return false;
      this.s = JSON.parse(dec.decode(pt)); this.passKey = key; this.locked = false; this.dh.clear(); this.onChange(); return true;
    }
    lock() { if (!this.hasPass || this.locked) return; this.save(); this.s = null; this.passKey = null; this.locked = true; this.dh.clear(); this.onChange(); }
    // Reset the private keyring and conversations. The app also discards
    // carried packets, in-flight transfers and state in other tabs.
    reset() { this.s = Private.fresh(); this.passKey = null; this.lockInfo = null; this.locked = false; this.dh.clear(); this.save(); this.onChange(); }

    // A song can be imported in another tab while this page is open.
    // Keep the existing instance and listeners. Never reuse a passcode
    // session if the encryption key changed in the other tab.
    refresh() {
      const raw = this.ls.getItem('rn.priv');
      if (!raw) return false;
      const j = JSON.parse(raw);
      if (j.lock) {
        const pt = this.passKey && nacl.secretbox.open(unb64(j.lock.ct), unb64(j.lock.nonce), this.passKey);
        this.s = pt ? JSON.parse(dec.decode(pt)) : null;
        this.locked = !pt; this.lockInfo = j.lock;
        if (!pt) this.passKey = null;
      } else if (j.plain) {
        this.s = j.plain; this.locked = false; this.lockInfo = null; this.passKey = null;
      } else return false;
      this.dh.clear();
      return true;
    }

    // ----- keys -----
    get lasting() { return { pub: unb64(this.s.keys[0].pub), sec: unb64(this.s.keys[0].sec) }; }
    get receive() { const k = this.s.keys[this.s.keys.length - 1]; return { pub: unb64(k.pub), sec: unb64(k.sec), made: k.made }; }
    // A new receive key once a week. Returns the KEY messages for every contact (to be sent), or [].
    rotate(force = false, expH = 14 * 24) {
      if (!this.ready) return [];
      const t = now(), ks = this.s.keys, count = ks.length;
      // forget receive keys replaced more than five weeks ago (never the lasting key)
      for (let i = ks.length - 2; i >= 1; i--) if (ks[i + 1].made + KEEP_OLD < t) { ks.splice(i, 1); this.dh.clear(); }
      if (!force && (t - ks[ks.length - 1].made < ROTATE || !Object.keys(this.s.contacts).length)) {
        // Don't overwrite messages imported by another tab on a no-op timer.
        if (ks.length !== count) this.save();
        return [];
      }
      const k = nacl.box.keyPair(); ks.push({ pub: b64(k.publicKey), sec: b64(k.secretKey), made: t }); this.dh.clear();
      const out = Object.keys(this.s.contacts).map(cid => this._seal(cid, K.KEY, k.publicKey, expH));
      this.changed(); return out;
    }

    // ----- contacts -----
    addContact(sign, box, name, code) {
      const cid = hex(shortOf(sign)), old = this.s.contacts[cid];
      const same = old && old.sign === b64(sign) && old.box === b64(box);
      const previousLock = this.lockInfo;
      this.s.contacts[cid] = { sign: b64(sign), box: b64(box), recv: same ? old.recv : b64(box),
        recvAt: same ? old.recvAt : undefined, name: name || (old && old.name) || '', added: now(), code };
      // A failed quota write must never leave a contact that disappears on reload.
      this.save();
      if (this.fullErr) {
        if (old) this.s.contacts[cid] = old; else delete this.s.contacts[cid];
        this.lockInfo = previousLock;
        return null;
      }
      this.dh.clear(); this.onChange(); return cid;
    }
    contact(cid) { return this.s.contacts[cid]; }
    rename(tid, name) { const [k, id] = [tid.slice(0, 1), tid.slice(2)]; if (k === 'c' && this.s.contacts[id]) this.s.contacts[id].name = name.slice(0, 40); if (k === 'g' && this.s.groups[id]) this.s.groups[id].name = name.slice(0, 40); this.changed(); }
    removeContact(cid) { delete this.s.contacts[cid]; this.dh.clear(); this.changed(); }
    leaveGroup(gid) { delete this.s.groups[gid]; this.changed(); }

    // ----- writing -----
    _seal(cid, kind, content, expH) {
      const c = this.s.contacts[cid]; if (!c) throw new Error('no such contact');
      const inner = concat(new Uint8Array([kind]), u32(now()), u16(content.length), content);
      const to = c.recvAt && now() - c.recvAt < TRUST_RECV ? c.recv : c.box;      // see the top of the file
      return sealTo(inner, this.lasting.sec, unb64(to), hourNow() + expH);
    }
    _sealText(tid, text, expH, compress) {
      const original = enc.encode(text), group = !tid.startsWith('c:'), ts = now();
      if (original.length > (group ? MAX_GTEXT : MAX_TEXT)) throw new Error('too long');
      const content = packText(original, group, compress), packed = content !== original;
      let blob;
      if (!group) blob = this._seal(tid.slice(2), packed ? K.CMSG : K.MSG, content, expH);
      else {
        const gid = tid.slice(2), g = this.s.groups[gid]; if (!g) throw new Error('no such group');
        const sig = nacl.sign.detached(gsigBytes(unhex(gid), ts, original), this.ident.sec);
        const inner = concat(new Uint8Array([packed ? K.CGMSG : K.GMSG]), u32(ts), shortOf(this.ident.pub), sig, u16(content.length), content);
        blob = sealGroup(inner, unb64(g.key), hourNow() + expH);
      }
      return { blob, id: hex(blobId(blob)), ts };
    }
    _recordText(tid, text, { id, ts }, song = false) {
      this._opened(id);
      const message = { id, dir: 'out', ts, text, author: hex(shortOf(this.ident.pub)), ok: true };
      if (song) message.song = true;
      this._add(tid, message, false);
      this.changed();
    }
    // A text to a contact or a group. Return the sealed message to put on the air.
    write(tid, text, expH = 7 * 24, compress = false) {
      const draft = this._sealText(tid, text, expH, compress);
      this._recordText(tid, text, draft);
      return draft.blob;
    }
    // Encoding may take time or fail. Only record the message after the caller
    // has verified the audio. A worker can take ownership of the returned copy.
    prepareSong(tid, text, expH = 7 * 24, compress = false) {
      if (!this.ready) throw new Error('Unlock Messages first.');
      if (typeof text !== 'string' || !text.trim()) throw new Error('Enter a message.');
      if (!Number.isInteger(expH) || expH < 1 || expH > MAX_HOURS) throw new Error('Invalid message lifetime.');
      // A private loopback works before the first pairing. Use this
      // device's keys and leave its contacts and conversation history alone.
      if (tid === 'self') {
        const original = enc.encode(text);
        if (original.length > MAX_TEXT) throw Error('Message too long.');
        const body = packText(original, false, compress);
        const kind = body === original ? K.MSG : K.CMSG;
        const inner = concat(new Uint8Array([kind]), u32(now()), u16(body.length), body);
        const blob = sealTo(inner, this.lasting.sec, this.receive.pub, hourNow()+expH);
        const session = new WeakSet([this.s]);
        return { blob, commit: () => {
          if (!this.ready || !session.has(this.s)) throw Error('Unlock again to continue.');
          return hex(blobId(blob));
        } };
      }
      if (!/^(c:[0-9a-f]{8}|g:[0-9a-f]{32})$/.test(tid)) throw new Error('Choose a contact or group.');
      const target = () => (tid.startsWith('c:') ? this.s.contacts : this.s.groups)[tid.slice(2)];
      const draft = this._sealText(tid, text, expH, compress);
      // Do not hold the unlocked state or a group key alive across a lock.
      const current = new WeakSet([this.s, target()]), author = b64(this.ident.pub);
      let committed = false;
      return { blob: draft.blob.slice(), commit: () => {
        if (committed) return draft.id;
        if (!this.ready || !current.has(this.s) || !current.has(target()) || author !== b64(this.ident.pub))
          throw new Error('Messages or the recipient changed. Encode again.');
        if (Blobs.check(draft.blob) !== 'ok') throw new Error('Message expired. Encode again.');
        committed = true;
        this._recordText(tid, text, draft, true);
        return draft.id;
      } };
    }
    // a new group with these contacts: returns the invitations (one sealed message per member)
    createGroup(name, cids, expH = 14 * 24) {
      const gid = nacl.randomBytes(16), key = nacl.randomBytes(32), members = [this.ident.pub, ...cids.map(c => unb64(this.s.contacts[c].sign))];
      this.s.groups[hex(gid)] = { name: name.slice(0, 40), key: b64(key), members: members.map(b64), made: now(), by: hex(shortOf(this.ident.pub)) };
      const nm = enc.encode(name.slice(0, 40)), content = concat(gid, key, new Uint8Array([nm.length]), nm, new Uint8Array([members.length]), ...members);
      const out = cids.map(c => this._seal(c, K.INVITE, content, expH));
      this.threads('g:' + hex(gid)); this.changed(); return { gid: hex(gid), invites: out };
    }

    // ----- reading -----
    _opened(id) { const o = this.s.opened; if (!o.includes(id)) { o.push(id); if (o.length > 3000) o.splice(0, o.length - 3000); } }
    seen(id) { return this.ready && this.s.opened.includes(id); }
    _dh(sec, secHex, pubB64) { const k = secHex + pubB64; let v = this.dh.get(k); if (!v) { v = nacl.scalarMult(sec, unb64(pubB64)); this.dh.set(k, v); } return v; }
    // Try every key on a sealed message. Returns what happened, or null if it is not for this phone.
    open(blob) { return this._open(blob, false); }
    // A song is a private text import. It cannot rotate keys, add groups, or
    // enter the relay queue. Reject invalid group signatures before recording.
    openSong(blob) {
      if (!(blob instanceof Uint8Array) || !SIZES.includes(blob.length - HEAD - MAC) || Blobs.check(blob) !== 'ok') return null;
      return this._open(blob, true);
    }
    _open(blob, song) {
      if (!this.ready || blob.length < HEAD + MAC + SIZES[0] || blob.length > MAX_BLOB) return null;
      const id = hex(blobId(blob)); if (this.s.opened.includes(id)) return null;
      const exp4 = blob.subarray(0, 4), r = blob.subarray(4, HEAD), ct = blob.subarray(HEAD), nonce = nonceOf(exp4, r);
      let got = null;
      for (const k of this.s.keys) {
        const sec = unb64(k.sec), pub = unb64(k.pub), dh1 = nacl.scalarMult(sec, r);
        if (song) {
          const shared = nacl.scalarMult(sec, this.lasting.pub);
          const pt = nacl.secretbox.open(ct, nonce, sha(concat(dh1, shared, r, pub)));
          if (pt) {
            const m = parseInner(pt, false, true);
            return m ? { id, kind:m.kind, self:true, text:m.text } : null;
          }
        }
        for (const [cid, c] of Object.entries(this.s.contacts)) {
          const shared = song ? nacl.scalarMult(sec, unb64(c.box)) : this._dh(sec, k.sec, c.box);
          const pt = nacl.secretbox.open(ct, nonce, sha(concat(dh1, shared, r, pub)));
          if (pt) { got = { from: cid, inner: parseInner(pt, false, song) }; break; }
        }
        if (got) break;
      }
      if (!got) for (const [gid, g] of Object.entries(this.s.groups)) {
        const pt = nacl.secretbox.open(ct, nonce, sha(concat(unb64(g.key), r)));
        if (pt) { got = { group: gid, inner: parseInner(pt, true, song) }; break; }
      }
      if (!got || !got.inner) return null;
      const m = got.inner, res = { id, kind: m.kind, from: got.from, group: got.group };
      const source = song ? { song: true } : {};
      if (got.from) {
        const c = this.s.contacts[got.from];
        if (m.kind === K.MSG) { res.text = m.text ?? dec.decode(m.content); this._add('c:' + got.from, { id, dir: 'in', ts: m.ts, text: res.text, author: got.from, ok: true, ...source }); }
        else if (m.kind === K.KEY && m.content.length === 32) { if (!c.recvAt || m.ts > c.recvAt) { c.recv = b64(m.content); c.recvAt = m.ts; } }
        else if (m.kind === K.INVITE) res.gid = this._invite(got.from, m.content);
      } else if (m.kind === K.GMSG) {
        const g = this.s.groups[got.group], a = hex(m.author), member = g.members.map(unb64).find(p => hex(shortOf(p)) === a);
        const ok = !!member && nacl.sign.detached.verify(gsigBytes(unhex(got.group), m.ts, m.content), m.sig, member);
        if (song && (!ok || a === hex(shortOf(this.ident.pub)))) return null;
        res.text = m.text ?? dec.decode(m.content); res.author = a; res.ok = ok;
        if (a !== hex(shortOf(this.ident.pub))) this._add('g:' + got.group, { id, dir: 'in', ts: m.ts, text: res.text, author: a, ok, ...source });
      }
      this._opened(id);
      this.changed(); return res;
    }
    _invite(from, b) {
      if (b.length < 50) return null;
      const gid = b.slice(0, 16), key = b.slice(16, 48), nl = b[48], name = dec.decode(b.slice(49, 49 + nl)), n = b[49 + nl], members = [];
      for (let i = 0; i < n; i++) { const o = 50 + nl + i * 32; if (o + 32 > b.length) return null; members.push(b.slice(o, o + 32)); }
      if (!members.some(p => eq(p, this.ident.pub))) return null;
      const g = hex(gid); if (!this.s.groups[g]) this.s.groups[g] = { name, key: b64(key), members: members.map(b64), made: now(), by: from };
      this.threads('g:' + g); return g;
    }
    threads(tid) { if (tid && !this.s.threads[tid]) this.s.threads[tid] = []; return this.s.threads; }
    _add(tid, m, unread = true) {
      const t = this.threads(tid)[tid]; if (t.some(x => x.id === m.id)) return;
      t.push(m); t.sort((a, b) => a.ts - b.ts); if (t.length > 2000) t.splice(0, t.length - 2000);
      if (unread) this.s.unread[tid] = (this.s.unread[tid] || 0) + 1;
    }
    markRead(tid) { if (this.s.unread[tid]) { delete this.s.unread[tid]; this.changed(); } }
    get unreadTotal() { return this.ready ? Object.values(this.s.unread).reduce((a, b) => a + b, 0) : 0; }
    // every conversation, newest first: [{ tid, name, last, unread, group }]
    list() {
      const out = [];
      for (const [cid, c] of Object.entries(this.s.contacts)) out.push({ tid: 'c:' + cid, name: c.name || cid, group: false });
      for (const [gid, g] of Object.entries(this.s.groups)) out.push({ tid: 'g:' + gid, name: g.name || 'Group', group: true, n: g.members.length });
      for (const x of out) { const t = this.s.threads[x.tid] || []; x.last = t[t.length - 1] || null; x.unread = this.s.unread[x.tid] || 0; }
      return out.sort((a, b) => (b.last ? b.last.ts : 0) - (a.last ? a.last.ts : 0) || a.name.localeCompare(b.name));
    }
  }

  // ---------- sealed messages this phone carries for others ----------
  // Readable or not, every phone keeps the sealed messages it meets until they expire and passes them on, so a
  // message reaches its recipient through strangers' phones. Nothing in a stored one says whose it is.
  class Blobs {
    constructor(storage) {
      this.ls = storage || localStorage; this.m = new Map();
      this.generation = this.ls.getItem('rn.reset');
      try { const j = JSON.parse(this.ls.getItem('rn.blobs') || '{}'); for (const [k, v] of Object.entries(j)) this.m.set(k, { b: unb64(v[0]), got: v[1], mine: !!v[2] }); } catch (_) {}
      this.prune(false);
    }
    static check(b) { if (b.length < HEAD + MAC + SIZES[0] || b.length > MAX_BLOB) return 'bad'; const e = expOf(b), h = hourNow(); if (e <= h) return 'expired'; if (e > h + MAX_HOURS) return 'bad'; return 'ok'; }
    has(id) { return this.m.has(id); }
    get(id) { const x = this.m.get(id); return x ? x.b : null; }
    add(b, mine = false) {
      if (this.generation !== this.ls.getItem('rn.reset')) return 'stale';
      const c = Blobs.check(b); if (c !== 'ok') return c;
      const id = hex(blobId(b)); if (this.m.has(id)) return 'dup';
      this.m.set(id, { b, got: Date.now(), mine }); this.prune(false); this.save(); return 'ok';
    }
    // newest first
    ids() { return [...this.m.entries()].sort((a, b) => b[1].got - a[1].got).map(e => e[0]); }
    get size() { return this.m.size; }
    bytes() { let n = 0; for (const x of this.m.values()) n += x.b.length; return n; }
    prune(save = true) {
      const before = this.m.size;
      const h = hourNow(); for (const [k, x] of this.m) if (expOf(x.b) <= h) this.m.delete(k);
      // full: let go of what others sent, oldest first (a flood of junk pushes out other junk, not your own)
      const order = [...this.m.entries()].filter(e => !e[1].mine).sort((a, b) => a[1].got - b[1].got);
      while ((this.m.size > 500 || this.bytes() > 400000) && order.length) this.m.delete(order.shift()[0]);
      if (save && before !== this.m.size) this.save();
    }
    save() {
      if (this.generation !== this.ls.getItem('rn.reset')) return;
      const j = {};
      for (const [k, x] of this.m) j[k] = [b64(x.b), x.got, x.mine ? 1 : 0];
      try { this.ls.setItem('rn.blobs', JSON.stringify(j)); } catch (_) {}
    }
  }

  return { K, Private, Blobs, blobId, expOf, sizeFor, sizeForText, commitOf, checkCode, MAX_TEXT, MAX_GTEXT, MAX_BLOB, SIZES };
})();
if (typeof module !== 'undefined') module.exports = Seal;
