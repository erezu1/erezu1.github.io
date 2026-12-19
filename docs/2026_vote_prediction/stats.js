/* Information measures computed in the browser (mirrors scripts/infomeasures.py).
   Data model: a "column" is an Int array of category codes (-1 = missing); weights are numbers.
   All information quantities are in bits. */
(function (root) {
  const LN2 = Math.LN2;

  function entropy(p) {
    let s = 0, h = 0;
    for (const x of p) s += x;
    if (s <= 0) return 0;
    for (const x of p) if (x > 0) { const q = x / s; h -= q * Math.log2(q); }
    return h;
  }

  /* weighted joint table of x (R categories) by v (C categories); rows with a missing code or
     not in `idx` are skipped */
  function joint(x, R, v, C, w, idx) {
    const T = new Float64Array(R * C);
    let sw = 0, sw2 = 0;
    const take = i => {
      const a = x[i], b = v[i];
      if (a < 0 || b < 0) return;
      const wi = w ? w[i] : 1;
      T[a * C + b] += wi; sw += wi; sw2 += wi * wi;
    };
    if (idx) for (const i of idx) take(i); else for (let i = 0; i < v.length; i++) take(i);
    return { T, R, C, n: sw, neff: sw2 > 0 ? (sw * sw) / sw2 : 0 };
  }

  /* the same table when each row carries vote counts (Y: n x C, row-major) instead of one vote */
  function jointY(x, R, Y, C, idx) {
    const T = new Float64Array(R * C);
    let n = 0;
    const take = i => {
      const a = x[i];
      if (a < 0) return;
      for (let b = 0; b < C; b++) { const y = Y[i * C + b]; T[a * C + b] += y; n += y; }
    };
    if (idx) for (const i of idx) take(i); else for (let i = 0; i < x.length; i++) take(i);
    return { T, R, C, n, neff: n };
  }

  /* all single-trait measures from a joint table */
  function measures(J, { correct = true } = {}) {
    const { T, R, C, n, neff } = J;
    if (!(n > 0)) return null;
    const px = new Float64Array(R), pv = new Float64Array(C);
    for (let a = 0; a < R; a++) for (let b = 0; b < C; b++) { const t = T[a * C + b] / n; px[a] += t; pv[b] += t; }
    const H = entropy(pv);
    let Hc = 0, acc = 0, giniC = 0, rows = 0;
    for (let a = 0; a < R; a++) {
      if (px[a] <= 0) continue;
      rows++;
      let m = 0, g = 0;
      for (let b = 0; b < C; b++) {
        const t = T[a * C + b] / n;
        if (t > 0) Hc -= t * Math.log2(t / px[a]);
        if (t > m) m = t;
        g += t * t;
      }
      acc += m; giniC += g / px[a];
    }
    let cols = 0, acc0 = 0, gini = 1;
    for (let b = 0; b < C; b++) { if (pv[b] > 0) cols++; if (pv[b] > acc0) acc0 = pv[b]; gini -= pv[b] * pv[b]; }
    const I = H - Hc;
    const bias = correct && neff > 0 ? ((rows - 1) * (cols - 1)) / (2 * neff * LN2) : 0;
    const Ic = I - bias;
    return {
      H, I: Ic, I_raw: I, U: H > 0 ? Ic / H : NaN,
      acc0, acc, lambda: acc0 < 1 ? (acc - acc0) / (1 - acc0) : NaN,
      tau: gini > 0 ? (gini - (1 - giniC)) / gini : NaN,
      n, neff, rows, cols
    };
  }

  /* I(V; X | K): K given as one combined code column (strata). Returns bits gained and the
     fraction of the remaining uncertainty H(V|K) that X removes. */
  function conditional(x, R, v, C, w, k, idx) {
    const strata = new Map();
    const all = idx || Array.from({ length: v.length }, (_, i) => i);
    for (const i of all) {
      if (k[i] < 0 || x[i] < 0 || v[i] < 0) continue;
      let s = strata.get(k[i]);
      if (!s) strata.set(k[i], (s = []));
      s.push(i);
    }
    let N = 0, I = 0, Hk = 0;
    for (const s of strata.values()) {
      const J = joint(x, R, v, C, w, s);
      const m = measures(J);
      if (!m) continue;
      N += J.n; I += J.n * m.I; Hk += J.n * m.H;
    }
    if (!(N > 0)) return null;
    I /= N; Hk /= N;
    return { I, Hleft: Hk, Ufrac: Hk > 0 ? I / Hk : NaN };
  }

  function conditionalY(x, R, Y, C, k, idx) {
    const strata = new Map();
    const all = idx || Array.from({ length: x.length }, (_, i) => i);
    for (const i of all) {
      if (k[i] < 0 || x[i] < 0) continue;
      let s = strata.get(k[i]);
      if (!s) strata.set(k[i], (s = []));
      s.push(i);
    }
    let N = 0, I = 0, Hk = 0;
    for (const s of strata.values()) {
      const J = jointY(x, R, Y, C, s);
      const m = measures(J, { correct: false });
      if (!m) continue;
      N += J.n; I += J.n * m.I; Hk += J.n * m.H;
    }
    if (!(N > 0)) return null;
    I /= N; Hk /= N;
    return { I, Hleft: Hk, Ufrac: Hk > 0 ? I / Hk : NaN };
  }

  /* combine several code columns into one stratum code */
  function combine(cols, sizes, n) {
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      let c = 0;
      for (let j = 0; j < cols.length; j++) {
        const a = cols[j][i];
        if (a < 0) { c = -1; break; }
        c = c * sizes[j] + a;
      }
      out[i] = c;
    }
    return out;
  }

  /* best yes/no question from one trait: the 2-way split of its categories with most information */
  function bestSplit(x, R, v, C, w, idx) {
    if (R < 2 || R > 12) return null;
    let best = null;
    const total = 1 << (R - 1);
    for (let mask = 1; mask < total; mask++) {
      const y = new Int8Array(x.length).fill(-1);
      for (let i = 0; i < x.length; i++) if (x[i] >= 0) y[i] = (mask >> x[i]) & 1;
      const m = measures(joint(y, 2, v, C, w, idx));
      if (m && (!best || m.I > best.I)) best = { mask, I: m.I, U: m.U };
    }
    return best;
  }

  /* deterministic RNG so the same view always shows the same intervals */
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* bootstrap: fn(idx) -> array of numbers; returns {lo, hi, draws} per position (90% interval) */
  function bootstrap(idx, fn, B = 200, seed = 7) {
    const r = rng(seed), n = idx.length, draws = [];
    for (let b = 0; b < B; b++) {
      const s = new Array(n);
      for (let i = 0; i < n; i++) s[i] = idx[Math.floor(r() * n)];
      draws.push(fn(s));
    }
    const k = draws[0].length, out = [];
    for (let j = 0; j < k; j++) {
      const col = draws.map(d => d[j]).filter(Number.isFinite).sort((a, b) => a - b);
      const q = p => col[Math.min(col.length - 1, Math.max(0, Math.round(p * (col.length - 1))))];
      out.push({ lo: q(0.05), hi: q(0.95) });
    }
    /* probability that each position is the largest */
    const first = new Array(k).fill(0);
    for (const d of draws) { let m = -Infinity, a = -1; d.forEach((x, j) => { if (x > m) { m = x; a = j; } }); if (a >= 0) first[a]++; }
    return out.map((o, j) => ({ ...o, pFirst: first[j] / B }));
  }

  root.InfoStats = { entropy, joint, jointY, measures, conditional, conditionalY, combine, bestSplit, bootstrap, rng };
})(typeof window !== "undefined" ? window : globalThis);
