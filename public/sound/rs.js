// rs.js — Reed-Solomon over GF(2^8), prim poly 0x11d. encode(msg, nsym) / decode(codeword, nsym).
const RS = (() => {
  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
  const div = (a, b) => { if (b === 0) throw new Error('div0'); return a === 0 ? 0 : EXP[(LOG[a] + 255 - LOG[b]) % 255]; };
  const pow = (a, n) => EXP[(LOG[a] * n) % 255];
  const inv = a => EXP[255 - LOG[a]];
  const polyMul = (p, q) => { const r = new Uint8Array(p.length + q.length - 1); for (let i = 0; i < p.length; i++) for (let j = 0; j < q.length; j++) r[i + j] ^= mul(p[i], q[j]); return r; };
  const polyEval = (p, xv) => { let y = p[0]; for (let i = 1; i < p.length; i++) y = mul(y, xv) ^ p[i]; return y; };
  const gen = nsym => { let g = new Uint8Array([1]); for (let i = 0; i < nsym; i++) g = polyMul(g, new Uint8Array([1, pow(2, i)])); return g; };

  function encode(msg, nsym) {
    const g = gen(nsym), out = new Uint8Array(msg.length + nsym); out.set(msg);
    for (let i = 0; i < msg.length; i++) { const c = out[i]; if (c !== 0) for (let j = 1; j < g.length; j++) out[i + j] ^= mul(g[j], c); }
    out.set(msg); return out;
  }

  function syndromes(cw, nsym) { const s = new Uint8Array(nsym + 1); for (let i = 0; i < nsym; i++) s[i + 1] = polyEval(cw, pow(2, i)); return s; }

  // Berlekamp–Massey → error locator
  function errLocator(synd, nsym) {
    let errLoc = new Uint8Array([1]), oldLoc = new Uint8Array([1]);
    for (let i = 0; i < nsym; i++) {
      let delta = synd[i + 1];
      for (let j = 1; j < errLoc.length; j++) delta ^= mul(errLoc[errLoc.length - 1 - j], synd[i + 1 - j]);
      oldLoc = new Uint8Array([...oldLoc, 0]);
      if (delta !== 0) {
        if (oldLoc.length > errLoc.length) {
          let newLoc = oldLoc.map(v => mul(v, delta));
          oldLoc = errLoc.map(v => mul(v, inv(delta)));
          errLoc = newLoc;
        }
        const scaled = oldLoc.map(v => mul(v, delta));
        const n = Math.max(errLoc.length, scaled.length), r = new Uint8Array(n);
        for (let k = 0; k < n; k++) r[n - 1 - k] = (errLoc[errLoc.length - 1 - k] || 0) ^ (scaled[scaled.length - 1 - k] || 0);
        errLoc = r;
      }
    }
    while (errLoc.length && errLoc[0] === 0) errLoc = errLoc.slice(1);
    return errLoc;
  }

  // Errors-and-erasures decoder. `erasures` = array positions the receiver already distrusts.
  // Corrects e unknown errors plus s erasures when 2e + s <= nsym. Returns the message or null.
  // Polynomials here are lowest degree first. Position p of an n-byte codeword has locator X = α^(n-1-p).
  function decode(cw, nsym, erasures = []) {
    const out = Uint8Array.from(cw), n = cw.length, s = erasures.length;
    if (s > nsym) return null;
    const S = new Uint8Array(nsym); let clean = true;
    for (let j = 0; j < nsym; j++) { S[j] = polyEval(out, pow(2, j)); if (S[j]) clean = false; }
    if (clean) return out.slice(0, n - nsym);
    const mulLow = (p, q, max) => { const r = new Uint8Array(Math.min(max, p.length + q.length - 1)); for (let i = 0; i < p.length; i++) if (p[i]) for (let j = 0; j < q.length && i + j < r.length; j++) r[i + j] ^= mul(p[i], q[j]); return r; };
    let gamma = new Uint8Array([1]);                                   // erasure locator Γ(x) = Π (1 - X x)
    for (const p of erasures) gamma = mulLow(gamma, new Uint8Array([1, pow(2, n - 1 - p)]), nsym + 1);
    const T = mulLow(S, gamma, nsym);                                  // modified syndromes
    // Berlekamp–Massey on T[s..nsym-1] → error locator Λ
    const N = nsym - s; let C = [1], B = [1], L = 0, m = 1, bb = 1;
    for (let k = 0; k < N; k++) {
      let d = T[k + s] || 0; for (let i = 1; i <= L; i++) if (C[i]) d ^= mul(C[i], T[k + s - i] || 0);
      if (d === 0) { m++; continue; }
      const coef = div(d, bb), Cn = C.slice(); while (Cn.length < B.length + m) Cn.push(0);
      for (let i = 0; i < B.length; i++) Cn[i + m] ^= mul(coef, B[i]);
      if (2 * L <= k) { B = C; bb = d; L = k + 1 - L; m = 1; } else m++;
      C = Cn;
    }
    if (2 * L > N) return null;
    const psi = mulLow(Uint8Array.from(C), gamma, nsym + 2);           // errata locator Ψ = ΛΓ
    let deg = psi.length - 1; while (deg > 0 && psi[deg] === 0) deg--;
    if (deg !== L + s) return null;
    const evalLow = (p, x) => { let y = 0; for (let i = p.length - 1; i >= 0; i--) y = mul(y, x) ^ p[i]; return y; };
    const pos = []; for (let p = 0; p < n; p++) if (evalLow(psi, inv(pow(2, n - 1 - p))) === 0) pos.push(p);
    if (pos.length !== deg) return null;
    const omega = mulLow(S, psi, nsym);                                // evaluator Ω = SΨ mod x^nsym
    const dpsi = new Uint8Array(Math.max(1, psi.length - 1)); for (let i = 1; i < psi.length; i += 2) dpsi[i - 1] = psi[i];   // formal derivative
    for (const p of pos) {
      const X = pow(2, n - 1 - p), Xi = inv(X), den = evalLow(dpsi, Xi); if (den === 0) return null;
      out[p] ^= mul(X, div(evalLow(omega, Xi), den));
    }
    for (let j = 0; j < nsym; j++) if (polyEval(out, pow(2, j)) !== 0) return null;
    return out.slice(0, n - nsym);
  }

  return { encode, decode };
})();
if (typeof module !== 'undefined') module.exports = RS;
