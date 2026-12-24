/* Family tree — live pedigree and fan chart.
   Reads data/tree.json (read-only), polls it every 3 s and re-renders with animation.
   Also polls data/media.json (portraits, document scans, photos) and shows them in the panel
   and, as small portraits, on the chart cards.

   The pedigree uses semantic zoom: below a legible scale ("compact") cards shrink to one
   large name and siblings/spouses collapse into counts; zooming in brings back the full
   cards (dates, places, Hebrew names, portraits) and the relatives. The fan chart shows
   every direct ancestor on one screen. Selecting a person focuses their line. */
(() => {
  'use strict';

  // ------------------------------------------------------------------ config

  const params = new URLSearchParams(location.search);
  const DATA_URL = safeDataUrl(params.get('data')) || 'data/tree.json';
  const MEDIA_URL = 'data/media.json';
  const POLL_MS = 3000;
  const ANIM_MS = 750;
  const FRESH_MS = 4500;
  const REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Card geometry per level of detail. Column width = cardW + colGap.
  const DIM = {
    full: { cardW: 248, cardH: 74, colGap: 80, rowGap: 16, chipW: 232, chipH: 28, chipGap: 5, chipIndent: 16, chipTop: 7 },
    compact: { cardW: 232, cardH: 40, colGap: 48, rowGap: 12, chipW: 0, chipH: 0, chipGap: 0, chipIndent: 0, chipTop: 0 },
  };
  let C = DIM.full;
  const COLW = () => C.cardW + C.colGap;
  const LOD_IN = 0.84;    // compact -> full when zoomed in past this scale
  const LOD_OUT = 0.68;   // full -> compact when zoomed out below this scale
  const K_MIN = 0.12, K_MAX = 2.5;
  const PANEL_W = 430;
  const MAX_ANC_GEN = 40;
  const MAX_DESC_GEN = 8;

  const SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", "Segoe UI", Arial, sans-serif';
  const FONT = {
    name: `600 14.5px ${SANS}`,
    heb: `400 12.5px ${SANS}`,
    years: `400 12px ${SANS}`,
    place: `400 11.5px ${SANS}`,
    badge: `500 11px ${SANS}`,
    cname: `600 20px ${SANS}`,
    cbadge: `500 15px ${SANS}`,
    rel: `600 9px ${SANS}`,
    chipName: `400 12.5px ${SANS}`,
    chipYears: `400 11px ${SANS}`,
    fanName: `600 12px ${SANS}`,
    fanNameS: `600 10.5px ${SANS}`,
    fanYears: `400 10.5px ${SANS}`,
  };
  const CONF = ['confirmed', 'probable', 'possible', 'hypothesis'];
  const LINE_IDS = ['ff', 'fm', 'mf', 'mm'];
  const LINE_FALLBACK = { ff: "Father's father", fm: "Father's mother", mf: "Mother's father", mm: "Mother's mother" };
  const MATCH_RANK = { document: 3, strong: 3, likely: 2, weak: 1 };
  const KNOWN_FIELDS = new Set(['id', 'name', 'hebrew', 'sex', 'birth', 'death', 'father', 'mother',
    'spouse', 'confidence', 'notes', 'events', 'sources', 'evidence', 'relation', 'other_names']);

  function safeDataUrl(v) {
    if (!v) return null;
    return /^[\w\-./]+\.json$/.test(v) && !v.includes('..') && !v.startsWith('/') ? v : null;
  }

  // ------------------------------------------------------------------ dom

  const $ = (id) => document.getElementById(id);
  const svg = $('chart');
  const viewport = $('viewport');
  const linksLayer = $('links');
  const nodesLayer = $('nodes');
  const fanLayer = $('fan');
  const SVGNS = 'http://www.w3.org/2000/svg';
  const isPhone = () => window.innerWidth <= 640;

  function S(tag, attrs, parent) {
    const el = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k in attrs) if (attrs[k] != null) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }
  function H(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = euroDates(v);
        else if (k === 'style') el.setAttribute('style', v);
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'title') el.setAttribute(k, euroDates(v));
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false || kid === '') continue;
      el.appendChild(typeof kid === 'string' ? document.createTextNode(euroDates(kid)) : typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
    }
    return el;
  }

  // ------------------------------------------------------------------ text helpers

  const measureCtx = document.createElement('canvas').getContext('2d');
  function textW(text, font) { measureCtx.font = font; return measureCtx.measureText(text).width; }
  function fit(text, font, maxW) {
    text = String(text || '');
    if (maxW <= 0) return '';
    if (textW(text, font) <= maxW) return text;
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (textW(text.slice(0, mid).trimEnd() + '…', font) <= maxW) lo = mid; else hi = mid - 1;
    }
    return lo ? text.slice(0, lo).trimEnd() + '…' : '';
  }

  const str = (v) => (v == null ? '' : String(v)).trim();

  // European dates for display: day before month, short English month names, 24-hour clock.
  //   1937-02-12 -> "12 Feb 1937", 1937-02 -> "Feb 1937" (only when that is the whole value),
  //   2026-12-24T21:40:00Z -> "24 Dec 2026, 22:40" in the viewer's local time. Other text is left alone.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad2 = (n) => String(n).padStart(2, '0');
  function fmtStamp(t) {
    const d = new Date(t);
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  const ISO_RE = /(?<![\d-])(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\d-])/g;
  function euroDates(v) {
    const s = v == null ? '' : String(v);
    if (!/\d{4}-\d{2}/.test(s)) return s;
    const ym = s.trim().match(/^(\d{4})-(\d{2})(?:\/(\d{2}))?$/);   // 1944-05, 1950-06/07
    if (ym) {
      const ms = [ym[2], ym[3]].filter(Boolean).map(Number);
      return ms.every((m) => m >= 1 && m <= 12) ? `${ms.map((m) => MONTHS[m - 1]).join('/')} ${ym[1]}` : s;
    }
    return s.replace(ISO_RE, (m, y, mo, d, time) => {
      if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return m;
      if (time) { const t = Date.parse(m); if (!isNaN(t)) return fmtStamp(t); }
      return `${+d} ${MONTHS[+mo - 1]} ${y}`;
    });
  }
  const ref = (v) => (v == null || v === '' ? null : String(v));
  function lifeObj(x) {
    if (x && typeof x === 'object') return x;
    if (typeof x === 'string' && x.trim()) return { date: x };
    return {};
  }
  function yearOf(d) { const m = str(d).match(/\d{4}/); return m ? +m[0] : null; }
  function shortDate(d) {
    const s = str(d);
    if (!s) return '';
    const y = yearOf(s);
    if (!y) return s.length <= 10 ? s : '';
    let q = '';
    if (/^(c\.?|ca\.?|circa|abt\.?|about|approx\.?|~)\s*/i.test(s)) q = 'c. ';
    else if (/^(bef\.?|before)\s*/i.test(s)) q = 'bef. ';
    else if (/^(aft\.?|after)\s*/i.test(s)) q = 'aft. ';
    const decade = new RegExp(y + "'?s\\b").test(s) ? 's' : '';
    return q + y + decade;
  }
  function lifespan(p) {
    const b = shortDate(lifeObj(p.birth).date);
    const dead = p.death != null && p.death !== false;
    const d = shortDate(lifeObj(p.death).date);
    if (b && d) return `${b} – ${d}`;
    if (b && dead) return `${b} – ?`;
    if (b) {
      const by = yearOf(b);
      return by && by < new Date().getFullYear() - 105 ? `${b} – ?` : `b. ${b}`;
    }
    if (d) return `d. ${d}`;
    return dead ? 'deceased' : '';
  }
  function shortPlace(pl) { return str(pl).split(',')[0].replace(/\s*\([^)]*\)/g, '').trim(); }
  function placesLine(p) {
    const b = shortPlace(lifeObj(p.birth).place);
    const d = shortPlace(lifeObj(p.death).place);
    if (b && d && b !== d) return `${b} → ${d}`;
    if (b) return b;
    if (d) return `d. ${d}`;
    return '';
  }
  function conf(p) { const c = str(p && p.confidence).toLowerCase(); return CONF.includes(c) ? c : 'possible'; }
  function sexKey(p) {
    const s = str(p && p.sex).toUpperCase();
    return s.startsWith('M') ? 'm' : s.startsWith('F') ? 'f' : 'u';
  }
  function displayName(p) { return str(p && p.name) || 'Unknown'; }

  // Name variants, longest first: "Frida Urbach née Zinger (later Oksenfeld)" ->
  // ["Frida Urbach née Zinger", "Frida Zinger"]. Used to fit names into small spaces.
  const TITLES = /^(rabbi|rav|reb|r\.|dr\.?|mr\.?|mrs\.?)$/i;
  function cleanName(s) {
    return str(s).replace(/\s*\([^)]*\)/g, '').replace(/['"‘’“”]/g, '').replace(/\s*\?\s*/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const variantCache = new Map();
  function nameVariants(p) {
    const raw = displayName(p);
    if (variantCache.has(raw)) return variantCache.get(raw);
    const full = cleanName(raw) || 'Unknown';
    const out = [full];
    const nee = full.match(/^(.*?)\s+(?:née|nee|born)\s+(.+)$/i);
    const toks = (nee ? nee[1] : full).split(' ').filter((t) => !TITLES.test(t));
    const given = toks[0] || '';
    const surname = nee ? nee[2].split(' ')[0] : (toks.length > 1 ? toks[toks.length - 1] : '');
    const short = [given, surname].filter(Boolean).join(' ');
    if (short && short !== full) out.push(short);
    variantCache.set(raw, out);
    return out;
  }
  function fitName(p, font, maxW) {
    const vs = nameVariants(p);
    for (const v of vs) if (textW(v, font) <= maxW) return v;
    return fit(vs[vs.length - 1], font, maxW);
  }
  const shortName = (p) => { const v = nameVariants(p); return v[v.length - 1]; };
  function givenName(p) { return shortName(p).split(' ')[0]; }
  function surnameOf(p) {
    const full = cleanName(displayName(p));
    const nee = full.match(/\s(?:née|nee)\s+(\S+)/i);
    if (nee) return nee[1];
    const toks = full.split(' ');
    return toks[toks.length - 1];
  }

  function strengthOf(p) {
    let s = 0, n = 0;
    for (const e of Array.isArray(p.evidence) ? p.evidence : []) {
      if (!e || typeof e !== 'object') continue;
      n++;
      s = Math.max(s, MATCH_RANK[str(e.match).toLowerCase()] || 0);
    }
    return { s, n };
  }
  const STRENGTH_WORD = ['', 'weak', 'likely', 'strong'];

  function relTime(iso) {
    const t = Date.parse(iso);
    if (isNaN(t)) return euroDates(str(iso));
    const s = (Date.now() - t) / 1000;
    if (s < -120) return fmtStamp(t);
    if (s < 45) return 'just now';
    if (s < 90) return '1 min ago';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 5400) return '1 hour ago';
    if (s < 86400) return `${Math.round(s / 3600)} hours ago`;
    if (s < 172800) return 'yesterday';
    if (s < 7 * 86400) return `${Math.round(s / 86400)} days ago`;
    const d = new Date(t);
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }
  function absTime(iso) { const t = Date.parse(iso); return isNaN(t) ? '' : fmtStamp(t); }

  function genLabelShort(g) {
    if (g === 0) return 'You';
    if (g === 1) return 'Parents';
    if (g === 2) return 'Grandparents';
    if (g === 3) return 'Great-gp.';
    if (g > 3) return `${g - 2}× great-gp.`;
    return g === -1 ? 'Children' : `Desc. ${-g}`;
  }
  function genLabel(g) {
    if (g === 0) return 'You';
    if (g === 1) return 'Parents';
    if (g === 2) return 'Grandparents';
    if (g === 3) return 'Great-grandparents';
    if (g > 3) return `${g - 2}× great-grandparents`;
    if (g === -1) return 'Children';
    if (g === -2) return 'Grandchildren';
    if (g === -3) return 'Great-grandchildren';
    return `${-g - 2}× great-grandchildren`;
  }
  function genLabelFan(g) {
    if (g <= 3) return genLabel(g);
    return `${g - 2}× great`;
  }

  function lineOfKey(key) {
    const s = String(key || '').split(/[.~]/);
    if (s.length >= 3 && (s[1] === 'f' || s[1] === 'm') && (s[2] === 'f' || s[2] === 'm')) return s[1] + s[2];
    return null;
  }

  // ------------------------------------------------------------------ state

  const state = {
    data: null, model: null, chart: null, lastText: null, lines: [],
    sigs: new Map(), fresh: new Map(), justChanged: new Set(), logKeys: new Set(),
    targets: new Map(), dims: new Map(), cur: new Map(), els: new Map(),
    links: [], prevLinks: [], linkEls: new Map(),
    anim: null, raf: 0,
    view: { x: 40, y: 80, k: 1 }, viewAnim: null, userMoved: false, fitAll: false,
    selected: null, selectedKey: null, panelMode: null,
    showRelatives: localStorage.getItem('tree.relatives') !== '0',
    mode: localStorage.getItem('tree.mode') === 'fan' ? 'fan' : 'pedigree',
    lod: 'full',
    online: null, firstLoad: true,
    media: {}, mediaText: null, fanBounds: null,
  };

  // ------------------------------------------------------------------ media

  // A src/link is usable if it is http(s) or a plain relative path inside the site.
  function safeMediaUrl(v) {
    const u = str(v);
    if (!u) return '';
    if (/^https?:\/\//i.test(u)) return u;
    return /^[\w\-./%]+$/.test(u) && !u.includes('..') && !u.startsWith('/') ? u : '';
  }
  const isRemote = (u) => /^https?:\/\//i.test(u);
  function normItem(it) {
    if (!it || typeof it !== 'object') return null;
    const src = safeMediaUrl(it.src), link = safeMediaUrl(it.link), th = safeMediaUrl(it.thumb);
    if (!src && !link) return null;
    return { src, thumb: src ? (th || src) : '', link, caption: str(it.caption), source: str(it.source), credit: str(it.credit),
      match: str(it.evidence_source_contains).toLowerCase() };
  }
  function mediaFor(id) {
    const ppl = state.media && typeof state.media.people === 'object' && state.media.people ? state.media.people : {};
    const e = ppl[id];
    if (!e || typeof e !== 'object') return { portrait: null, images: [] };
    const portrait = normItem(e.portrait);
    const images = (Array.isArray(e.images) ? e.images : []).map(normItem).filter(Boolean);
    return { portrait: portrait && portrait.src ? portrait : null, images };
  }
  function mediaCount(id) { const m = mediaFor(id); return m.images.length + (m.portrait ? 1 : 0); }

  // ------------------------------------------------------------------ model

  function buildModel(data) {
    const people = Array.isArray(data.people) ? data.people.filter((p) => p && typeof p === 'object' && p.id != null) : [];
    const byId = new Map();
    for (const p of people) if (!byId.has(String(p.id))) byId.set(String(p.id), p);
    const has = (id) => id != null && byId.has(id);

    const children = new Map();
    const spouses = new Map();
    const addSp = (a, b) => {
      if (!has(a) || !has(b) || a === b) return;
      if (!spouses.has(a)) spouses.set(a, new Set());
      if (!spouses.has(b)) spouses.set(b, new Set());
      spouses.get(a).add(b); spouses.get(b).add(a);
    };
    for (const [id, p] of byId) {
      const f = ref(p.father), m = ref(p.mother);
      for (const par of [f, m]) {
        if (has(par)) { if (!children.has(par)) children.set(par, []); children.get(par).push(id); }
      }
      if (has(f) && has(m)) addSp(f, m);
      const sp = Array.isArray(p.spouse) ? p.spouse : (p.spouse != null ? [p.spouse] : []);
      for (const s of sp) addSp(id, ref(s));
    }
    const byBirth = (a, b) => {
      const ya = yearOf(lifeObj(byId.get(a).birth).date) ?? 9999;
      const yb = yearOf(lifeObj(byId.get(b).birth).date) ?? 9999;
      return ya - yb || displayName(byId.get(a)).localeCompare(displayName(byId.get(b)));
    };
    for (const list of children.values()) list.sort(byBirth);

    const sources = new Map();
    for (const s of Array.isArray(data.sources) ? data.sources : []) {
      if (s && s.id != null && !sources.has(String(s.id))) sources.set(String(s.id), s);
    }
    return { people, byId, has, children, spouses, sources, byBirth };
  }

  function parentsOf(m, id) {
    const p = m.byId.get(id);
    return { f: m.has(ref(p.father)) ? ref(p.father) : null, mo: m.has(ref(p.mother)) ? ref(p.mother) : null };
  }

  function siblingsOf(m, id) {
    const { f, mo } = parentsOf(m, id);
    const out = new Map();
    for (const par of [f, mo]) {
      if (!par) continue;
      for (const c of m.children.get(par) || []) {
        if (c === id || out.has(c)) continue;
        const cp = parentsOf(m, c);
        const full = (!f || cp.f === f) && (!mo || cp.mo === mo) && !!cp.f === !!f && !!cp.mo === !!mo;
        out.set(c, { id: c, half: !full });
      }
    }
    return [...out.values()].sort((a, b) => m.byBirth(a.id, b.id));
  }
  function spousesOf(m, id) { return [...(m.spouses.get(id) || [])].sort(m.byBirth); }

  function relWord(p, kind, half) {
    const s = sexKey(p);
    if (kind === 'spouse') return s === 'f' ? 'wife' : s === 'm' ? 'husband' : 'spouse';
    const w = s === 'f' ? 'sister' : s === 'm' ? 'brother' : 'sibling';
    return half ? 'half-' + w : w;
  }

  // ------------------------------------------------------------------ chart building

  function buildChart(m, rootId) {
    const root = m.byId.get(rootId) ? rootId : (m.people[0] ? String(m.people[0].id) : null);
    if (!root) return null;
    const nodes = new Map();
    const firstKey = new Map();
    const withChips = state.showRelatives && state.lod === 'full';

    function make(id, key, gen) {
      const n = { key, id, gen, p: m.byId.get(id), parents: [], children: [], chips: [], dup: false, relCount: 0, line: lineOfKey(key) };
      nodes.set(key, n);
      if (firstKey.has(id)) { n.dup = true; return n; }
      firstKey.set(id, key);
      return n;
    }
    function up(n, path) {
      if (n.dup || n.gen >= MAX_ANC_GEN) return;
      const { f, mo } = parentsOf(m, n.id);
      for (const [seg, pid] of [['f', f], ['m', mo]]) {
        if (!pid || path.has(pid)) continue;
        const c = make(pid, n.key + '.' + seg, n.gen + 1);
        n.parents.push(c);
        const np = new Set(path); np.add(pid);
        up(c, np);
      }
    }
    function down(n, path) {
      if (n.dup || -n.gen >= MAX_DESC_GEN) return;
      (m.children.get(n.id) || []).forEach((cid, i) => {
        if (path.has(cid)) return;
        const c = make(cid, n.key + '.c' + i, n.gen - 1);
        n.children.push(c);
        const np = new Set(path); np.add(cid);
        down(c, np);
      });
    }

    const r = make(root, 'r', 0);
    up(r, new Set([root]));
    down(r, new Set([root]));

    // Relatives as chips: spouses not otherwise in the chart, then siblings.
    for (const n of nodes.values()) {
      if (n.dup || n.gen < 0) continue;
      const list = [];
      for (const sid of spousesOf(m, n.id)) {
        if (!firstKey.has(sid)) list.push({ id: sid, rel: relWord(m.byId.get(sid), 'spouse') });
      }
      for (const s of siblingsOf(m, n.id)) {
        if (!firstKey.has(s.id)) list.push({ id: s.id, rel: relWord(m.byId.get(s.id), 'sib', s.half) });
      }
      n.relCount = list.length;
      if (withChips) n.chips = list.map((c) => ({ ...c, key: n.key + '~' + c.id, p: m.byId.get(c.id) }));
    }
    return { root: r, nodes, firstKey };
  }

  function blockH(n) {
    return C.cardH + (n.chips.length ? C.chipTop + n.chips.length * (C.chipH + C.chipGap) - C.chipGap : 0);
  }
  function layoutBand(n, top, dir) {
    const list = n[dir];
    n.x = n.gen * COLW();
    const bh = blockH(n);
    if (!list.length) { n.y = top + C.cardH / 2; return bh; }
    let cur = top;
    for (const c of list) cur += layoutBand(c, cur, dir) + C.rowGap;
    const ph = cur - C.rowGap - top;
    n.y = (list[0].y + list[list.length - 1].y) / 2;
    return Math.max(ph, n.y - C.cardH / 2 + bh - top);
  }
  function shiftTree(n, dy, dir) { n.y += dy; for (const c of n[dir]) shiftTree(c, dy, dir); }

  function layoutChart(ch) {
    const r = ch.root;
    layoutBand(r, 0, 'parents');
    if (r.children.length) {
      let cur = 0;
      for (const c of r.children) cur += layoutBand(c, cur, 'children') + C.rowGap;
      const mid = (r.children[0].y + r.children[r.children.length - 1].y) / 2;
      for (const c of r.children) shiftTree(c, r.y - mid, 'children');
    }
  }

  function chartBounds(ch) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of ch.nodes.values()) {
      x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y - C.cardH / 2);
      x1 = Math.max(x1, n.x + C.cardW); y1 = Math.max(y1, n.y - C.cardH / 2 + blockH(n));
    }
    return isFinite(x0) ? { x0, y0, x1, y1 } : null;
  }

  // Bounds of the pedigree as it would be laid out at a given level of detail.
  function boundsFor(lod) {
    if (!state.model || !state.data) return null;
    const saveL = state.lod, saveC = C;
    state.lod = lod; C = DIM[lod];
    let b = null;
    try {
      const ch = buildChart(state.model, ref(state.data.meta && state.data.meta.root));
      if (ch) { layoutChart(ch); b = chartBounds(ch); }
    } finally { state.lod = saveL; C = saveC; }
    return b;
  }

  // The four grandparent lines, named after each grandparent's (birth) surname.
  function computeLines(ch) {
    const out = [];
    for (const id of LINE_IDS) {
      const key = `r.${id[0]}.${id[1]}`;
      const n = ch.nodes.get(key);
      if (!n) continue;
      out.push({ id, key, node: n, label: surnameOf(n.p) || LINE_FALLBACK[id] });
    }
    return out;
  }
  function lineLabel(id) { const L = state.lines.find((l) => l.id === id); return L ? L.label : ''; }

  // ------------------------------------------------------------------ rendering: nodes

  function portraitSrc(id) { const m = mediaFor(id); return m.portrait ? (m.portrait.thumb || m.portrait.src) : ''; }

  function nodeSig(n) {
    return JSON.stringify([n.p, n.dup, n.relCount, n.chips.length, n.gen === 0, n.line, state.lod, mediaCount(n.id), portraitSrc(n.id)]);
  }
  function chipSig(c) { return JSON.stringify([c.p, c.rel, mediaCount(c.id)]); }

  // A page with a folded corner: "documents & photos attached".
  function drawMediaGlyph(g, x, y, count) {
    const gl = S('g', { class: 'n-media', transform: `translate(${x},${y})` }, g);
    S('path', { d: 'M0.5 0.5h5.5l3 3v8h-8.5z M6 0.5v3h3', class: 'n-media-page' }, gl);
    const t = S('title', null, gl);
    t.textContent = `${count} ${count === 1 ? 'document or photo' : 'documents & photos'}`;
  }
  // Three ascending bars: strength of the best supporting record.
  function drawStrength(g, x, y, s, n) {
    if (!n) return;
    const gl = S('g', { class: 'n-str', transform: `translate(${x},${y})` }, g);
    [[0, 6, 4], [4, 3, 7], [8, 0, 10]].forEach(([bx, by, bh], i) => {
      S('rect', { x: bx, y: by, width: 2.5, height: bh, rx: 0.5, class: i < s ? 'on' : '' }, gl);
    });
    const t = S('title', null, gl);
    t.textContent = `${n} ${n === 1 ? 'record' : 'records'}${s ? ` · best match: ${STRENGTH_WORD[s]}` : ''}`;
  }

  function cardClass(n) {
    return `node card conf-${conf(n.p)} ln-${n.line || (n.gen > 0 ? 'side' : 'none')}${n.gen === 0 ? ' root' : ''}${n.dup ? ' dup' : ''}`;
  }

  function drawCard(g, n) {
    g.textContent = '';
    if (state.lod === 'compact') return drawCompactCard(g, n);
    const p = n.p;
    g.setAttribute('class', cardClass(n));
    const W = C.cardW, Hh = C.cardH;
    S('rect', { class: 'ring', x: -3, y: -3, width: W + 6, height: Hh + 6, rx: 5 }, g);
    S('rect', { class: 'bg', x: 0, y: 0, width: W, height: Hh, rx: 2.5 }, g);
    S('path', { class: 'lbar', d: `M2.5 0H4V${Hh}H2.5A2.5 2.5 0 0 1 0 ${Hh - 2.5}V2.5A2.5 2.5 0 0 1 2.5 0Z` }, g);
    const content = S('g', { class: 'content' }, g);

    let x0 = 16;
    const ps = portraitSrc(n.id);
    if (ps) {
      const d = 48, py = (Hh - d) / 2;
      S('circle', { class: 'n-portrait-ring', cx: 13 + d / 2, cy: py + d / 2, r: d / 2 + 0.5 }, content);
      const img = S('image', { href: ps, x: 13, y: py, width: d, height: d, preserveAspectRatio: 'xMidYMid slice', 'clip-path': 'url(#clip-circle)', class: 'n-portrait' }, content);
      img.addEventListener('error', () => img.remove(), { once: true });
      x0 = 13 + d + 11;
    }
    const right = W - 12;
    const { s, n: nev } = strengthOf(p);
    const mc = mediaCount(n.id);
    let iconsW = 0;
    if (nev) { drawStrength(content, right - 10.5, 13, s, nev); iconsW += 15; }
    if (mc) { drawMediaGlyph(content, right - iconsW - 9.5, 11.5, mc); iconsW += 14; }

    const name = S('text', { class: 'n-name', x: x0, y: 24 }, content);
    name.textContent = fitName(p, FONT.name, right - x0 - iconsW - 4);

    const years = lifespan(p);
    let yw = 0;
    if (years) {
      const t = S('text', { class: 'n-years', x: x0, y: 43 }, content);
      t.textContent = years;
      yw = textW(years, FONT.years) + 12;
    }
    const heb = str(p.hebrew);
    if (heb) {
      const t = S('text', { class: 'n-heb', x: right, y: 43, 'text-anchor': 'end' }, content);
      t.textContent = fit(heb, FONT.heb, right - x0 - yw);
    }
    let badge = '';
    if (n.dup) badge = '↺ repeated';
    else if (!n.chips.length && n.relCount) badge = `+${n.relCount}`;
    let bw = 0;
    if (badge) {
      const b = S('text', { class: 'n-badge', x: right, y: 61, 'text-anchor': 'end' }, content);
      b.textContent = badge;
      bw = textW(badge, FONT.badge) + 8;
      const bt = S('title', null, b);
      bt.textContent = n.dup ? 'Appears more than once in this chart' : `${n.relCount} siblings or spouses (turn on Relatives to show them)`;
    }
    const pl = placesLine(p);
    if (pl) {
      const t = S('text', { class: 'n-place', x: x0, y: 61 }, content);
      t.textContent = fit(pl, FONT.place, right - x0 - bw);
    }
    const title = S('title', null, g);
    title.textContent = displayName(p) + (n.dup ? ' (appears more than once in this chart)' : '');
  }

  // Compact card: one large name, sized to stay legible when the chart is zoomed out.
  function drawCompactCard(g, n) {
    const p = n.p;
    g.setAttribute('class', cardClass(n) + ' compact');
    const W = C.cardW, Hh = C.cardH;
    S('rect', { class: 'ring', x: -4, y: -4, width: W + 8, height: Hh + 8, rx: 6 }, g);
    S('rect', { class: 'bg', x: 0, y: 0, width: W, height: Hh, rx: 3 }, g);
    S('path', { class: 'lbar', d: `M3 0H6V${Hh}H3A3 3 0 0 1 0 ${Hh - 3}V3A3 3 0 0 1 3 0Z` }, g);
    const content = S('g', { class: 'content' }, g);
    const right = W - 10;
    let rw = 0;
    const badge = n.dup ? '↺' : (n.relCount ? `+${n.relCount}` : '');
    if (badge) {
      const b = S('text', { class: 'n-cbadge', x: right, y: 26, 'text-anchor': 'end' }, content);
      b.textContent = badge;
      rw = textW(badge, FONT.cbadge) + 8;
    }
    const { s, n: nev } = strengthOf(p);
    if (s >= 3) { S('circle', { class: 'n-cdot', cx: right - rw - 4, cy: 20, r: 3.2 }, content); rw += 13; }
    const name = S('text', { class: 'n-cname', x: 16, y: 27 }, content);
    name.textContent = fitName(p, FONT.cname, right - 16 - rw);
    const title = S('title', null, g);
    title.textContent = displayName(p) + (lifespan(p) ? ` · ${lifespan(p)}` : '') + (nev ? ` · ${nev} ${nev === 1 ? 'record' : 'records'}` : '');
  }

  function drawChip(g, c) {
    g.textContent = '';
    const p = c.p;
    g.setAttribute('class', `node chip conf-${conf(p)} sex-${sexKey(p)}`);
    const W = C.chipW, Hh = C.chipH;
    S('rect', { class: 'ring', x: -2, y: -2, width: W + 4, height: Hh + 4, rx: 4 }, g);
    S('rect', { class: 'bg', x: 0, y: 0, width: W, height: Hh, rx: 2 }, g);
    const content = S('g', { class: 'content' }, g);
    let x = 10;
    const rel = S('text', { class: 'n-rel', x, y: 18 }, content);
    rel.textContent = c.rel.toUpperCase();
    x += textW(c.rel.toUpperCase(), FONT.rel) + c.rel.length * 0.7 + 8;
    const years = lifespan(p);
    let yw = 0;
    if (years) {
      const t = S('text', { class: 'n-chipyears', x: W - 9, y: 18.5, 'text-anchor': 'end' }, content);
      t.textContent = years;
      yw = textW(years, FONT.chipYears) + 10;
    }
    const mc = mediaCount(c.id);
    if (mc) S('circle', { class: 'n-media-dot', cx: W - 4, cy: 4, r: 1.7 }, content);
    const nm = S('text', { class: 'n-chipname', x, y: 18.5 }, content);
    nm.textContent = fitName(p, FONT.chipName, W - x - 9 - yw);
    const title = S('title', null, g);
    title.textContent = `${displayName(p)} — ${c.rel}`;
  }

  function syncElements(chart) {
    const targets = new Map();
    for (const n of chart.nodes.values()) {
      targets.set(n.key, { x: n.x, y: n.y - C.cardH / 2, w: C.cardW, h: C.cardH, kind: 'card', n });
      n.chips.forEach((c, i) => {
        targets.set(c.key, {
          x: n.x + C.chipIndent,
          y: n.y + C.cardH / 2 + C.chipTop + i * (C.chipH + C.chipGap),
          w: C.chipW, h: C.chipH, kind: 'chip', c, n,
        });
      });
    }
    for (const [key, t] of targets) {
      let el = state.els.get(key);
      if (!el) {
        el = S('g', { tabindex: 0, role: 'button' });
        el.dataset.key = key;
        state.els.set(key, el);
        // cards above chips so a chip never covers a card
        if (t.kind === 'chip') nodesLayer.insertBefore(el, nodesLayer.firstChild); else nodesLayer.appendChild(el);
      }
      el._dying = false;
      const id = t.kind === 'card' ? t.n.id : t.c.id;
      el.dataset.id = id;
      const sig = t.kind === 'card' ? nodeSig(t.n) : chipSig(t.c);
      if (el._sig !== sig) {
        if (t.kind === 'card') drawCard(el, t.n); else drawChip(el, t.c);
        el._sig = sig;
        el.setAttribute('aria-label', displayName(t.kind === 'card' ? t.n.p : t.c.p));
      }
      el.classList.toggle('selected', id === state.selected);
      if (state.justChanged.has(id)) markFresh(el, FRESH_MS);
      state.dims.set(key, { w: t.w, h: t.h });
    }
    for (const [key, el] of state.els) if (!targets.has(key)) el._dying = true;
    return targets;
  }

  function markFresh(el, ms) {
    el.classList.remove('fresh');
    void el.getBoundingClientRect(); // restart CSS animation
    el.classList.add('fresh');
    clearTimeout(el._freshT);
    el._freshT = setTimeout(() => el.classList.remove('fresh'), Math.max(ms, 600));
  }

  // ------------------------------------------------------------------ focus (selected person's line)

  function isPrefixKey(prefix, key) {
    return key === prefix || (key.startsWith(prefix) && key[prefix.length] === '.');
  }
  // In focus: the path from the root to the selected person, everything above them, and their own chips.
  function focusKey() { return state.panelMode === 'person' && state.selectedKey && state.selectedKey !== 'r' ? state.selectedKey : null; }
  function inFocus(key, fk) {
    const t = key.indexOf('~');
    if (t > 0) return key.slice(0, t) === fk;
    return isPrefixKey(key, fk) || isPrefixKey(fk, key);
  }
  function applyFocus() {
    const fk = focusKey();
    svg.classList.toggle('focusing', !!fk);
    for (const [key, el] of state.els) el.classList.toggle('dim', !!fk && !inFocus(key, fk));
    for (const el of fanLayer.querySelectorAll('[data-key]')) {
      const k = el.dataset.key;
      el.classList.toggle('dim', !!fk && !inFocus(k, fk));
      el.classList.toggle('selected', el.dataset.id === state.selected);
    }
    drawLinks();
    renderCrumbs();
    renderLineLegend();
  }

  // ------------------------------------------------------------------ rendering: links

  function chartLinks(chart) {
    const out = [];
    for (const n of chart.nodes.values()) {
      for (const p of n.parents) out.push({ a: n.key, b: p.key, kind: 'anc', c: conf(p.p), ln: p.line || 'side' });
      for (const ch of n.children) out.push({ a: ch.key, b: n.key, kind: 'desc', c: conf(ch.p), ln: 'none' });
      for (const c of n.chips) out.push({ a: n.key, b: c.key, kind: 'chip', c: 'confirmed', ln: 'none' });
    }
    return out;
  }

  function elbow(x1, y1, x2, y2) {
    const dy = y2 - y1;
    if (x2 - x1 < 4) return `M${x1},${y1}L${x2},${y2}`;
    if (Math.abs(dy) < 0.75) return `M${x1},${y1}H${x2}`;
    const xm = x1 + Math.min(C.colGap / 2, (x2 - x1) / 2);
    const r = Math.max(0, Math.min(10, Math.abs(dy) / 2, (x2 - x1) / 2 - 1));
    const s = Math.sign(dy);
    return `M${x1},${y1}H${xm - r}Q${xm},${y1} ${xm},${y1 + s * r}V${y2 - s * r}Q${xm},${y2} ${xm + r},${y2}H${x2}`;
  }

  function drawLinks() {
    const seen = new Set();
    const all = state.anim ? state.links.concat(state.prevLinks) : state.links;
    const fk = focusKey();
    for (const L of all) {
      const id = L.a + '|' + L.b;
      if (seen.has(id)) continue;
      const ca = state.cur.get(L.a), cb = state.cur.get(L.b);
      const da = state.dims.get(L.a), db = state.dims.get(L.b);
      if (!ca || !cb || !da || !db) continue;
      seen.add(id);
      let el = state.linkEls.get(id);
      if (!el) { el = S('path', null, linksLayer); state.linkEls.set(id, el); }
      let d;
      if (L.kind === 'chip') {
        const x0 = ca.x + 9, y0 = ca.y + da.h, xc = cb.x, yc = cb.y + db.h / 2;
        const r = Math.min(5, Math.max(0, yc - y0));
        d = `M${x0},${y0}V${yc - r}Q${x0},${yc} ${x0 + r},${yc}H${xc}`;
      } else {
        d = elbow(ca.x + da.w, ca.y + da.h / 2, cb.x, cb.y + db.h / 2);
      }
      el.setAttribute('d', d);
      const both = fk && inFocus(L.a, fk) && inFocus(L.b, fk);
      const onPath = both && L.kind !== 'chip';
      const cls = `link link-${L.kind} lc-${L.c} ln-${L.ln}${onPath ? ' on-path' : ''}${fk && !both ? ' dim' : ''}`;
      if (el._cls !== cls) { el.setAttribute('class', cls); el._cls = cls; }
      el.style.opacity = Math.min(ca.o, cb.o).toFixed(3);
    }
    for (const [id, el] of state.linkEls) {
      if (!seen.has(id)) { el.remove(); state.linkEls.delete(id); }
    }
  }

  // ------------------------------------------------------------------ animation

  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  function anchorOf(key) {
    const t = key.indexOf('~');
    if (t > 0) return key.slice(0, t);
    const i = key.lastIndexOf('.');
    return i > 0 ? key.slice(0, i) : null;
  }

  function startAnimation(targets) {
    const from = new Map(), to = new Map();
    const keys = [...targets.keys()].sort((a, b) => a.length - b.length);
    for (const k of keys) {
      const t = targets.get(k);
      let c = state.cur.get(k);
      if (!c) {
        const a = anchorOf(k) && state.cur.get(anchorOf(k));
        c = a && !state.firstLoad ? { x: a.x, y: a.y, o: 0 } : { x: t.x, y: t.y + (state.firstLoad ? 6 : 0), o: 0 };
        state.cur.set(k, c);
      }
      from.set(k, { ...c });
      to.set(k, { x: t.x, y: t.y, o: 1 });
    }
    for (const [k, c] of state.cur) {
      if (!targets.has(k)) { from.set(k, { ...c }); to.set(k, { ...c, o: 0 }); }
    }
    const A = state.anim = { from, to, t0: performance.now(), dur: REDUCED ? 0 : ANIM_MS };
    if (!state.raf) state.raf = requestAnimationFrame(frame);
    // Background tabs throttle requestAnimationFrame: make sure the animation still finishes.
    clearTimeout(state.animT);
    state.animT = setTimeout(() => {
      if (state.anim !== A) return;
      if (state.raf) { cancelAnimationFrame(state.raf); state.raf = 0; }
      frame(A.t0 + A.dur + 1);
    }, A.dur + 250);
  }

  function frame(now) {
    state.raf = 0;
    const A = state.anim;
    if (!A) return;
    const t = A.dur ? Math.min(1, (now - A.t0) / A.dur) : 1;
    const e = ease(t);
    for (const [k, f] of A.from) {
      const to = A.to.get(k);
      const c = { x: f.x + (to.x - f.x) * e, y: f.y + (to.y - f.y) * e, o: f.o + (to.o - f.o) * e };
      state.cur.set(k, c);
      const el = state.els.get(k);
      if (el) {
        el.setAttribute('transform', `translate(${c.x.toFixed(2)},${c.y.toFixed(2)})`);
        el.style.opacity = c.o.toFixed(3);
      }
    }
    drawLinks();
    if (t < 1) { state.raf = requestAnimationFrame(frame); return; }
    for (const k of A.from.keys()) {
      if (!state.targets.has(k)) {
        const el = state.els.get(k);
        if (el && el._dying) { el.remove(); state.els.delete(k); }
        state.cur.delete(k);
        state.dims.delete(k);
      }
    }
    state.anim = null;
    state.prevLinks = [];
    drawLinks();
  }

  // ------------------------------------------------------------------ view (pan / zoom)

  function applyView() {
    const v = state.view;
    viewport.setAttribute('transform', `translate(${v.x.toFixed(2)},${v.y.toFixed(2)}) scale(${v.k.toFixed(4)})`);
    updateGenLabels();
  }
  function setView(v) { state.view = v; applyView(); }

  function animateView(to, dur = 560) {
    if (REDUCED) dur = 0;
    const from = { ...state.view };
    const t0 = performance.now();
    const va = state.viewAnim = { cancelled: false };
    const step = (now) => {
      if (va.cancelled) return;
      const t = dur ? Math.min(1, (now - t0) / dur) : 1;
      const e = ease(t);
      setView({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e });
      if (t < 1) requestAnimationFrame(step); else { va.done = true; if (state.viewAnim === va) state.viewAnim = null; }
    };
    requestAnimationFrame(step);
    setTimeout(() => { if (!va.cancelled && !va.done) { va.cancelled = true; setView(to); if (state.viewAnim === va) state.viewAnim = null; } }, dur + 250);
  }
  function stopViewAnim() { if (state.viewAnim) { state.viewAnim.cancelled = true; state.viewAnim = null; } }

  // Visible part of the canvas. The side panel overlays the right edge (on phones it is a
  // bottom sheet); it is subtracted only when enough room is left beside it.
  function stageBox(ignorePanel = false) {
    const r = svg.getBoundingClientRect();
    const panelOpen = !ignorePanel && document.body.classList.contains('panel-open') && !isPhone();
    const pw = panelOpen ? Math.min(PANEL_W, r.width) : 0;
    const w = r.width - pw >= Math.max(360, r.width * 0.45) ? r.width - pw : r.width;
    return { w: Math.max(200, w), h: r.height, left: r.left, top: r.top };
  }

  function contentBounds() {
    if (state.mode === 'fan') return state.fanBounds;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const t of state.targets.values()) {
      x0 = Math.min(x0, t.x); y0 = Math.min(y0, t.y);
      x1 = Math.max(x1, t.x + t.w); y1 = Math.max(y1, t.y + t.h);
    }
    return isFinite(x0) ? { x0, y0, x1, y1 } : null;
  }

  function fitFrame() {
    let box = stageBox();
    if (box.w < 520) box = stageBox(true);
    const narrow = box.w < 700;
    return { box, padX: narrow ? 12 : 36, padTop: state.mode === 'fan' ? (narrow ? 56 : 64) : (narrow ? 70 : 88), padBottom: narrow ? 16 : 50 };
  }
  function fitK(b, F) {
    return Math.min((F.box.w - 2 * F.padX) / Math.max(1, b.x1 - b.x0), (F.box.h - F.padTop - F.padBottom) / Math.max(1, b.y1 - b.y0));
  }
  function viewFor(b, k, F) {
    return {
      k,
      x: F.padX + (F.box.w - 2 * F.padX - (b.x1 - b.x0) * k) / 2 - b.x0 * k,
      y: F.padTop + (F.box.h - F.padTop - F.padBottom - (b.y1 - b.y0) * k) / 2 - b.y0 * k,
    };
  }

  // Pedigree: pick the level of detail that fits. Full cards if they fit at a legible
  // scale; otherwise compact cards, whose names stay readable at small scales.
  function fitPlan() {
    const F = fitFrame();
    if (state.mode === 'fan') {
      const b = state.fanBounds;
      return b ? { lod: state.lod, F, b, k: clamp(fitK(b, F), K_MIN, 1.5) } : null;
    }
    const bf = boundsFor('full');
    if (!bf) return null;
    const kf = fitK(bf, F);
    if (kf >= LOD_OUT) return { lod: 'full', F, b: bf, k: Math.min(kf, 1.1) };
    const bc = boundsFor('compact');
    return { lod: 'compact', F, b: bc, k: Math.min(fitK(bc, F), LOD_IN - 0.02) };
  }

  // Fit the whole tree, at the scale at which every name stays legible: if the
  // whole tree would need smaller type, keep "You" in view and let the rest be panned to.
  function fitView(animate = true, auto = false) {
    const plan = fitPlan();
    if (!plan) return;
    if (state.mode === 'pedigree' && plan.lod !== state.lod) setLod(plan.lod, null);
    const b = state.mode === 'fan' ? plan.b : (contentBounds() || plan.b);
    const F = plan.F;
    // compact names are 20px; at 0.5 they read at 10px. The fan is allowed to go smaller.
    const minK = state.mode === 'fan' ? (auto ? 0.5 : 0.3) : (isPhone() ? 0.45 : 0.5);
    const k = clamp(plan.k, minK, K_MAX);
    const to = viewFor(b, k, F);
    if (plan.k < minK) {
      const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
      if (state.mode === 'pedigree') {
        const rt = state.targets.get('r');
        if (bw * k > F.box.w - 2 * F.padX && rt) to.x = F.padX - Math.min(b.x0, rt.x) * k;
        if (bh * k > F.box.h - F.padTop - F.padBottom && rt) to.y = F.padTop + (F.box.h - F.padTop - F.padBottom) / 2 - (rt.y + rt.h / 2) * k;
      } else if (bh * k > F.box.h - F.padTop - F.padBottom) {
        to.y = F.box.h - F.padBottom - b.y1 * k; // fan: keep the base (You) on screen
      }
    }
    if (animate) animateView(to); else { stopViewAnim(); setView(to); }
    syncRelBtn();
  }

  function lodFor(k) {
    if (state.lod === 'full') return k < LOD_OUT ? 'compact' : 'full';
    return k > LOD_IN ? 'full' : 'compact';
  }

  // Switch level of detail. With an anchor (screen point), the card nearest to it
  // stays put on screen while the rest of the chart re-flows around it.
  function setLod(lod, anchor) {
    if (lod === state.lod || !state.model) return;
    let keep = null, before = null;
    const v = state.view;
    if (anchor) {
      const wx = (anchor.x - v.x) / v.k, wy = (anchor.y - v.y) / v.k;
      let bd = Infinity;
      for (const [key, t] of state.targets) {
        if (t.kind !== 'card') continue;
        const dx = clamp(wx, t.x, t.x + t.w) - wx, dy = clamp(wy, t.y, t.y + t.h) - wy;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; keep = key; }
      }
      if (keep) {
        const t = state.targets.get(keep);
        before = { x: t.x, y: t.y + t.h / 2, w: t.w, fx: clamp((wx - t.x) / t.w, 0, 1) };
      }
    }
    state.lod = lod; C = DIM[lod];
    if (!relayout()) return;
    if (keep && before && state.targets.has(keep)) {
      const t = state.targets.get(keep);
      const dx = (t.x + before.fx * t.w) - (before.x + before.fx * before.w);
      const dy = (t.y + t.h / 2) - before.y;
      for (const c of state.cur.values()) { c.x += dx; c.y += dy; }
      state.view = { k: v.k, x: v.x - dx * v.k, y: v.y - dy * v.k };
    }
    startAnimation(state.targets);
    applyView();
    applyFocus();
    syncRelBtn();
  }

  function centerOn(key) {
    const box = stageBox();
    const bottomSheet = isPhone() && document.body.classList.contains('panel-open');
    const cy = bottomSheet ? box.h * 0.17 : box.h / 2;
    if (state.mode === 'fan') {
      const el = fanLayer.querySelector(`[data-key="${CSS.escape(key)}"]`);
      if (!el) return;
      const bb = el.getBBox();
      const k = state.view.k, v = state.view;
      const sx = v.x + (bb.x + bb.width / 2) * k, sy = v.y + (bb.y + bb.height / 2) * k;
      if (!bottomSheet && sx > 40 && sx < box.w - 40 && sy > 70 && sy < box.h - 40) return; // already in view
      animateView({ k, x: box.w / 2 - (bb.x + bb.width / 2) * k, y: cy - (bb.y + bb.height / 2) * k });
      return;
    }
    const t = state.targets.get(key);
    if (!t) return;
    let k = state.lod === 'full' ? Math.max(state.view.k, 0.75) : Math.max(state.view.k, 0.6);
    k = Math.min(k, (box.w - 24) / t.w);
    animateView({ k, x: box.w / 2 - (t.x + t.w / 2) * k, y: cy - (t.y + t.h / 2) * k });
  }

  function ensureVisible(key) {
    if (state.mode === 'fan') { if (isPhone()) centerOn(key); return; }
    const t = state.targets.get(key);
    if (!t) return;
    const box = stageBox(), v = state.view;
    const bottom = isPhone() && document.body.classList.contains('panel-open') ? box.h * 0.45 : box.h - 60;
    const x0 = v.x + t.x * v.k, x1 = v.x + (t.x + t.w) * v.k;
    const y0 = v.y + t.y * v.k, y1 = v.y + (t.y + t.h) * v.k;
    if (x0 < 12 || x1 > box.w - 12 || y0 < 70 || y1 > bottom) centerOn(key);
  }

  function zoomAt(factor, sx, sy) {
    stopViewAnim();
    const v = state.view;
    const k = clamp(v.k * factor, K_MIN, K_MAX);
    const wx = (sx - v.x) / v.k, wy = (sy - v.y) / v.k;
    setView({ k, x: sx - wx * k, y: sy - wy * k });
    if (state.mode === 'pedigree') {
      const want = lodFor(k);
      if (want !== state.lod) setLod(want, { x: sx, y: sy });
    }
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function updateGenLabels() {
    const box = $('gen-labels');
    const ch = state.chart;
    if (!ch || state.mode !== 'pedigree') { box.textContent = ''; return; }
    const gens = new Set();
    for (const n of ch.nodes.values()) gens.add(n.gen);
    const v = state.view;
    const want = [...gens].sort((a, b) => a - b);
    const existing = new Map([...box.children].map((el) => [+el.dataset.gen, el]));
    const W = svg.clientWidth;
    const col = COLW() * v.k;
    const compact = col < 165;
    for (const g of want) {
      let el = existing.get(g);
      if (!el) { el = H('span', { class: 'gen-label', 'data-gen': g }); box.appendChild(el); }
      existing.delete(g);
      const label = compact ? genLabelShort(g) : genLabel(g);
      if (el.textContent !== label) el.textContent = label;
      el.title = genLabel(g);
      const x = v.x + (g * COLW() + C.cardW / 2) * v.k;
      el.style.left = x.toFixed(1) + 'px';
      el.style.opacity = x < -80 || x > W + 80 || col < 60 ? 0 : 1;
    }
    for (const el of existing.values()) el.remove();
  }

  // pointer handling: one finger / mouse pans, two fingers pinch, a tap selects
  const pointers = new Map();
  let drag = null, pinch = null;

  svg.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    stopViewAnim();
    hideTip();
    svg.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      drag = { x0: e.clientX, y0: e.clientY, v: { ...state.view }, moved: false, target: e.target, touch: e.pointerType !== 'mouse' };
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const r = svg.getBoundingClientRect();
      pinch = {
        d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top,
        v: { ...state.view },
      };
      if (drag) drag.moved = true;
    }
  });
  svg.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) { if (e.pointerType === 'mouse') hoverTip(e); return; }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const r = svg.getBoundingClientRect();
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
      const k = clamp(pinch.v.k * d / pinch.d0, K_MIN, K_MAX);
      const wx = (pinch.cx - pinch.v.x) / pinch.v.k, wy = (pinch.cy - pinch.v.y) / pinch.v.k;
      setView({ k, x: cx - wx * k, y: cy - wy * k });
      state.userMoved = true;
      if (state.mode === 'pedigree') {
        const want = lodFor(k);
        if (want !== state.lod) { setLod(want, { x: cx, y: cy }); pinch.v = { ...state.view }; pinch.d0 = d; pinch.cx = cx; pinch.cy = cy; }
      }
      return;
    }
    if (drag) {
      const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
      if (!drag.moved && Math.hypot(dx, dy) > (drag.touch ? 8 : 4)) { drag.moved = true; svg.classList.add('dragging'); }
      if (drag.moved) {
        setView({ k: drag.v.k, x: drag.v.x + dx, y: drag.v.y + dy });
        state.userMoved = true;
      }
    }
  });
  const endPointer = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0 && drag) {
      svg.classList.remove('dragging');
      if (!drag.moved && e.type === 'pointerup') {
        const el = drag.target && drag.target.closest && drag.target.closest('[data-key]');
        if (el) select(el.dataset.id, { key: el.dataset.key.includes('~') ? null : el.dataset.key });
        else closePanel();
      }
      drag = null;
    } else if (pointers.size === 1) {
      const [p] = [...pointers.values()];
      drag = { x0: p.x, y0: p.y, v: { ...state.view }, moved: true, target: null };
    }
  };
  svg.addEventListener('pointerup', endPointer);
  svg.addEventListener('pointercancel', endPointer);
  svg.addEventListener('pointerleave', () => hideTip());

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    hideTip();
    const r = svg.getBoundingClientRect();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    else if (e.deltaMode === 2) dy *= 400;
    dy = clamp(dy, -120, 120);
    const factor = Math.exp(-dy * (e.ctrlKey ? 0.012 : 0.0022));
    zoomAt(factor, e.clientX - r.left, e.clientY - r.top);
    state.userMoved = true;
  }, { passive: false });

  svg.addEventListener('keydown', (e) => {
    const el = e.target.closest && e.target.closest('[data-key]');
    if (el && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      select(el.dataset.id, { key: el.dataset.key.includes('~') ? null : el.dataset.key });
    }
  });

  // ------------------------------------------------------------------ tooltip

  const tip = $('tip');
  let tipId = null;
  function hideTip() { if (!tip.hidden) tip.hidden = true; tipId = null; }
  function hoverTip(e) {
    const el = e.target.closest && e.target.closest('[data-id]');
    // Full cards already show everything; the tooltip helps on compact cards and the fan.
    const useful = el && (state.mode === 'fan' || state.lod === 'compact');
    if (!useful || !state.model) { hideTip(); return; }
    const id = el.dataset.id, key = el.dataset.key || '';
    const p = state.model.byId.get(id);
    if (!p) { hideTip(); return; }
    if (tipId !== id + key) {
      tipId = id + key;
      tip.textContent = '';
      const rel = key && !key.includes('~') ? relationLabel(key).title : '';
      const { s, n } = strengthOf(p);
      const line = lineOfKey(key);
      put(tip, 
        rel ? H('div', { class: 'tip-k', style: line ? `--lc: var(--l-${line})` : null }, rel + (line ? ` · ${lineLabel(line)} line` : '')) : null,
        H('div', { class: 'tip-n' }, displayName(p)),
        str(p.hebrew) ? H('div', { class: 'tip-h', dir: 'rtl', lang: 'he' }, str(p.hebrew)) : null,
        lifespan(p) ? H('div', { class: 'tip-l' }, lifespan(p)) : null,
        placesLine(p) ? H('div', { class: 'tip-p' }, placesLine(p)) : null,
        H('div', { class: 'tip-m' }, `${conf(p)}${n ? ` · ${n} ${n === 1 ? 'record' : 'records'}, best ${STRENGTH_WORD[s] || 'unrated'}` : ''}`),
      );
      tip.hidden = false;
    }
    const pad = 14, tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + tw > window.innerWidth - 8) x = e.clientX - tw - pad;
    if (y + th > window.innerHeight - 8) y = e.clientY - th - pad;
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // ------------------------------------------------------------------ fan chart

  const FAN_R0 = 62;
  const FAN_W = [0, 64, 64, 74, 128, 124, 112, 104, 96, 88, 84];
  const fanPt = (r, a) => [r * Math.cos(a), -r * Math.sin(a)];
  const f2 = (v) => v.toFixed(2);
  function sectorPath(ri, ro, a0, a1) {
    const [x0, y0] = fanPt(ro, a0), [x1, y1] = fanPt(ro, a1), [x2, y2] = fanPt(ri, a1), [x3, y3] = fanPt(ri, a0);
    return `M${f2(x0)},${f2(y0)}A${ro},${ro} 0 0 1 ${f2(x1)},${f2(y1)}L${f2(x2)},${f2(y2)}A${ri},${ri} 0 0 0 ${f2(x3)},${f2(y3)}Z`;
  }
  function arcPath(r, a0, a1) {
    const [x0, y0] = fanPt(r, a0), [x1, y1] = fanPt(r, a1);
    return `M${f2(x0)},${f2(y0)}A${r},${r} 0 0 1 ${f2(x1)},${f2(y1)}`;
  }
  function fanIdx(key) {
    let i = 0;
    for (const c of key.split('.').slice(1)) i = i * 2 + (c === 'm' ? 1 : 0);
    return i;
  }

  function renderFan() {
    fanLayer.textContent = '';
    const ch = state.chart;
    if (!ch || state.mode !== 'fan') return;
    const cells = [];
    let maxG = 1;
    for (const n of ch.nodes.values()) if (n.gen > 0) { cells.push(n); maxG = Math.max(maxG, n.gen); }
    const R = [FAN_R0];
    for (let g = 1; g <= maxG; g++) R[g] = R[g - 1] + (FAN_W[g] || 80);
    const RM = R[maxG];
    const span = (g) => Math.PI / Math.pow(2, g);
    const defs = S('defs', null, fanLayer);
    const back = S('g', { class: 'fan-back' }, fanLayer);
    const front = S('g', { class: 'fan-cells' }, fanLayer);
    const over = S('g', { class: 'fan-over' }, fanLayer);
    let pid = 0;

    // Rings: faint guides for every generation.
    for (let g = 1; g <= maxG; g++) S('path', { class: 'fan-ring', d: arcPath(R[g], Math.PI, 0) }, back);

    // Unknown ancestors: one dashed region per missing parent, reaching to the outer ring.
    for (const n of ch.nodes.values()) {
      if (n.gen < 0 || n.dup || n.gen >= maxG) continue;
      const have = new Set(n.parents.map((p) => p.key.slice(-1)));
      for (const seg of ['f', 'm']) {
        if (have.has(seg)) continue;
        const g = n.gen + 1, idx = fanIdx(n.key + '.' + seg);
        const a0 = Math.PI - idx * span(g), a1 = a0 - span(g);
        const el = S('path', { class: 'fan-empty', d: sectorPath(R[g - 1], RM, a0, a1) }, back);
        const t = S('title', null, el);
        t.textContent = `${seg === 'f' ? 'Father' : 'Mother'} of ${displayName(n.p)}: not yet found`;
      }
    }

    for (const n of cells) {
      const g = n.gen, idx = fanIdx(n.key), a0 = Math.PI - idx * span(g), a1 = a0 - span(g);
      const ri = R[g - 1], ro = R[g];
      const el = S('g', {
        class: `fan-cell node conf-${conf(n.p)} ln-${n.line || 'side'}${n.dup ? ' dup' : ''}`,
        tabindex: 0, role: 'button', 'data-key': n.key, 'data-id': n.id, 'aria-label': displayName(n.p),
      }, front);
      S('path', { class: 'fc-bg', d: sectorPath(ri, ro, a0, a1) }, el);
      const p = n.p, years = lifespan(p), sp = a0 - a1;
      if (g <= 3) {
        // Tangential labels on arcs.
        const rm = (ri + ro) / 2;
        const rows = g < 3
          ? [{ k: 'name', f: FONT.fanName, r: rm + 8 }, { k: 'years', f: FONT.fanYears, r: rm - 8 }]
          : [{ k: 'given', f: FONT.fanName, r: rm + 16 }, { k: 'surname', f: FONT.fanName, r: rm + 2 }, { k: 'years', f: FONT.fanYears, r: rm - 13 }];
        for (const row of rows) {
          const rb = row.r - 4;
          const len = rb * sp - 12;
          let text = '';
          if (row.k === 'name') text = fitName(p, row.f, len);
          else if (row.k === 'given') text = fit(givenName(p), row.f, len);
          else if (row.k === 'surname') text = fit(surnameOf(p), row.f, len);
          else text = fit(years, row.f, len);
          if (!text) continue;
          const id = `fanp${++pid}`;
          S('path', { id, d: arcPath(rb, a0, a1) }, defs);
          const t = S('text', { class: `fc-${row.k === 'years' ? 'years' : 'name'}` }, el);
          const tp = S('textPath', { href: '#' + id, startOffset: '50%', 'text-anchor': 'middle' }, t);
          tp.textContent = text;
        }
      } else {
        // Radial labels, turned so they never read upside down.
        const am = (a0 + a1) / 2;
        const flip = am > Math.PI / 2;
        const deg = -am * 180 / Math.PI;
        const grp = S('g', { transform: `rotate(${f2(flip ? deg + 180 : deg)})` }, el);
        const arcIn = ri * sp;
        const two = arcIn >= 30 && years;
        const big = arcIn >= 17;
        const nf = big ? FONT.fanName : FONT.fanNameS;
        const maxLen = ro - ri - 16;
        const x = flip ? -(ri + 9) : ri + 9, anchor = flip ? 'end' : 'start';
        const nm = S('text', { class: 'fc-name' + (big ? '' : ' small'), x, y: two ? -2 : 4, 'text-anchor': anchor }, grp);
        nm.textContent = fitName(p, nf, maxLen);
        if (two) {
          const yt = S('text', { class: 'fc-years', x, y: 11, 'text-anchor': anchor }, grp);
          yt.textContent = fit(years, FONT.fanYears, maxLen);
        }
      }
      const tt = S('title', null, el);
      tt.textContent = displayName(p) + (years ? ` · ${years}` : '');
      if (state.justChanged.has(n.id)) el.classList.add('fresh');
    }

    // Root: a half-disc at the base.
    const root = ch.root;
    const rg = S('g', { class: 'fan-root node', tabindex: 0, role: 'button', 'data-key': 'r', 'data-id': root.id, 'aria-label': displayName(root.p) }, front);
    S('path', { class: 'fr-bg', d: `M${-FAN_R0},0A${FAN_R0},${FAN_R0} 0 0 1 ${FAN_R0},0Z` }, rg);
    const rn = S('text', { class: 'fr-name', x: 0, y: -24, 'text-anchor': 'middle' }, rg);
    rn.textContent = fit(givenName(root.p), `600 17px ${SANS}`, FAN_R0 * 1.6);
    const ry = S('text', { class: 'fr-years', x: 0, y: -8, 'text-anchor': 'middle' }, rg);
    ry.textContent = lifespan(root.p);

    // Baseline, generation axis and line names.
    S('line', { class: 'fan-base', x1: -RM - 8, x2: RM + 8, y1: 0.5, y2: 0.5 }, over);
    for (let g = 1; g <= maxG; g++) {
      const xm = (R[g - 1] + R[g]) / 2;
      const row2 = g % 2 === 0;
      for (const sgn of [-1, 1]) {
        S('line', { class: 'fan-tick', x1: sgn * xm, x2: sgn * xm, y1: 4, y2: row2 ? 20 : 8 }, over);
        const t = S('text', { class: 'fan-axis', x: sgn * xm, y: row2 ? 31 : 19, 'text-anchor': 'middle' }, over);
        t.textContent = genLabelFan(g);
      }
    }
    const sideY = 54;
    const fs = S('text', { class: 'fan-side', x: -RM / 2, y: sideY, 'text-anchor': 'middle' }, over);
    fs.textContent = "Father's side";
    const ms = S('text', { class: 'fan-side', x: RM / 2, y: sideY, 'text-anchor': 'middle' }, over);
    ms.textContent = "Mother's side";
    for (const L of state.lines) {
      const idx = LINE_IDS.indexOf(L.id);
      const am = Math.PI - (idx + 0.5) * (Math.PI / 4);
      const [x, y] = fanPt(RM + 14, am);
      const t = S('text', { class: `fan-line ln-${L.id}`, x: f2(x), y: f2(y), 'text-anchor': x < -1 ? 'end' : x > 1 ? 'start' : 'middle' }, over);
      t.textContent = L.label;
    }
    state.fanBounds = { x0: -RM - 80, x1: RM + 80, y0: -RM - 28, y1: sideY + 8 };
    applyFocus();
  }

  // ------------------------------------------------------------------ header, overview, lines, log

  function renderHeader() {
    const d = state.data, meta = (d && d.meta) || {};
    const title = 'The Urbach Family Tree';
    if ($('title').textContent !== title) $('title').textContent = title;
    document.title = title;

    const ch = state.chart;
    const dek = $('dek');
    if (ch) {
      const names = state.lines.map((l) => l.label);
      const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names.join('');
      const text = `The ancestors of ${displayName(ch.root.p)}` +
        (names.length ? `, traced along ${names.length === 4 ? 'four' : names.length} family lines, ${list},` : '') +
        ' through archives, registers, gravestones and the family’s own records.';
      if (dek.textContent !== text) dek.textContent = text;
    }

    const status = str(meta.status) || (d ? '' : 'Connecting…');
    const st = $('status');
    const stText = $('status-text');
    const latest = latestLog();
    const sig = state.online === false ? 'offline' : latest ? latest.key : 'status|' + status;
    if (stText._sig !== sig) {
      const changed = stText._sig != null && !!latest && stText._sig !== 'offline';
      stText._sig = sig;
      stText.textContent = '';
      if (state.online === false) {
        put(stText, H('span', { class: 'st-msg' }, 'Data file unreachable — retrying…'));
        st.title = '';
      } else if (latest) {
        const t = Date.parse(latest.time);
        const has = !isNaN(t);
        const msg = euroDates(firstSentence(str(latest.text)));
        put(stText,
          H('span', { class: 'st-sep', 'aria-hidden': 'true' }, '·'),
          has ? H('span', { class: 'st-long' }, logStamp(t, false)) : null,
          has ? H('span', { class: 'st-short' }, logStamp(t, true)) : null,
          has ? H('span', { class: 'st-dash' }, ' — ') : null,
          H('span', { class: 'st-msg' }, msg));
        st.title = `Latest research-log entry${has ? ', ' + fmtStamp(t) : ''}:\n${euroDates(str(latest.text))}\n\nClick to open the research log.`;
        if (changed) { st.classList.remove('fresh'); void st.offsetWidth; st.classList.add('fresh'); setTimeout(() => st.classList.remove('fresh'), 3600); }
      } else {
        put(stText, H('span', { class: 'st-msg' }, euroDates(status)));
        st.title = euroDates(status);
      }
    }
    const live = state.online !== false && !!d && !/^done/i.test(status);
    st.classList.toggle('live', live);
    st.classList.toggle('offline', state.online === false);
    st.querySelector('.live-word').textContent = state.online === false ? 'Offline' : live ? 'Live' : 'Status';

    // The overall status sentence lives on the "Updated" line now.
    const up = meta.updated;
    const showStatus = latest && status && state.online !== false;
    const upEl = $('updated');
    upEl.textContent = '';
    put(upEl, up ? H('span', { class: 'up-time' }, `Updated ${relTime(up)}`) : null, showStatus ? H('span', { class: 'up-status' }, euroDates(status)) : null);
    $('updated').title = [absTime(up), showStatus ? euroDates(status) : ''].filter(Boolean).join('\n');
  }

  // Most recent research-log entry, by time (the last item when times are missing).
  function logEntries() {
    const d = state.data;
    return (Array.isArray(d && d.log) ? d.log : [])
      .map((e, i) => (typeof e === 'string' ? { text: e, i } : e && typeof e === 'object' ? { ...e, i } : null))
      .filter(Boolean)
      .map((e) => ({ ...e, key: `${e.i}|${e.time}|${e.text}` }));
  }
  function latestLog() {
    let best = null, bt = -Infinity;
    for (const e of logEntries()) {
      const t = Date.parse(e.time);
      const v = isNaN(t) ? -Infinity : t;
      if (!best || v >= bt) { best = e; bt = v; }
    }
    return best;
  }
  function firstSentence(s) {
    const m = s.match(/^.*?[.!?](?=\s+[A-Z0-9“"'(‘]|$)/s);
    return (m ? m[0] : s).replace(/\s+/g, ' ').trim();
  }
  // "25 Dec, 01:12" (local time); short form: "01:12" today, else "25 Dec".
  function logStamp(t, short) {
    const d = new Date(t), now = new Date();
    const today = d.toDateString() === now.toDateString();
    const day = `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? ' ' + d.getFullYear() : ''}`;
    const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return short ? (today ? time : day) : `${day}, ${time}`;
  }

  function chartStats() {
    const ch = state.chart, m = state.model;
    const anc = new Map();
    let lo = 0, hi = 0;
    for (const n of ch.nodes.values()) {
      lo = Math.min(lo, n.gen); hi = Math.max(hi, n.gen);
      if (n.gen > 0 && !anc.has(n.id)) anc.set(n.id, n);
    }
    let earliest = null;
    for (const n of anc.values()) {
      const y = yearOf(lifeObj(n.p.birth).date);
      if (y && (!earliest || y < earliest.y)) earliest = { y, n };
    }
    let records = 0, strong = 0;
    for (const p of m.byId.values()) {
      for (const e of Array.isArray(p.evidence) ? p.evidence : []) {
        if (!e || typeof e !== 'object') continue;
        records++;
        if ((MATCH_RANK[str(e.match).toLowerCase()] || 0) >= 3) strong++;
      }
    }
    return { gens: hi - lo + 1, hi, anc, earliest, records, strong };
  }

  function renderOverview() {
    const ch = state.chart, m = state.model;
    const tiles = $('tiles');
    tiles.textContent = '';
    if (!ch) return;
    const st = chartStats();
    const nPeople = m.byId.size, nSources = m.sources.size;
    const tile = (v, l) => H('div', { class: 'tile' }, H('div', { class: 'v' }, v), H('div', { class: 'l' }, l));
    put(tiles, 
      tile(String(nPeople), `people, ${st.anc.size} of them direct ancestors`),
      tile(String(st.gens), st.hi > 0 ? `generations, back to ${genLabel(st.hi).toLowerCase()}` : 'generations'),
      tile(st.earliest ? String(st.earliest.y) : '—', st.earliest
        ? H('span', null, 'earliest birth, ', H('button', { class: 'linkish', type: 'button', onclick: () => select(st.earliest.n.id, { key: st.earliest.n.key, center: true }) }, shortName(st.earliest.n.p)))
        : 'earliest birth'),
      tile(String(st.records), H('span', null, 'records cited, from ',
        H('button', { class: 'linkish', type: 'button', onclick: () => openSources() }, `${nSources} ${nSources === 1 ? 'source' : 'sources'}`))),
    );
    renderLines(st);
  }

  // How far back each grandparent line goes: one row per line, a square per generation.
  function renderLines(st) {
    const box = $('lines');
    box.textContent = '';
    const ch = state.chart;
    if (!state.lines.length) { put(box, H('p', { class: 'muted' }, 'No grandparents recorded yet.')); return; }
    const gMax = Math.max(6, st.hi + 1);
    for (const L of state.lines) {
      const per = new Map(), ids = new Set();
      let deep = 2, earliest = null;
      for (const n of ch.nodes.values()) {
        if (n.line !== L.id) continue;
        per.set(n.gen, (per.get(n.gen) || 0) + 1);
        ids.add(n.id);
        deep = Math.max(deep, n.gen);
        const y = yearOf(lifeObj(n.p.birth).date);
        if (y && (!earliest || y < earliest.y)) earliest = { y, n };
      }
      const cells = [];
      for (let g = 2; g <= gMax; g++) {
        const slots = Math.pow(2, g - 2), found = per.get(g) || 0;
        const f = found / slots;
        cells.push(H('i', {
          class: found ? 'on' : '', style: `--f:${(0.3 + 0.7 * f).toFixed(2)}`,
          title: `${genLabel(g)}: ${found} of ${slots} found`,
        }));
      }
      put(box, H('button', {
        class: 'line-row', type: 'button', 'data-line': L.id, style: `--lc: var(--l-${L.id})`,
        title: `Focus on the ${L.label} line`, onclick: () => focusLine(L.id),
      },
      H('span', { class: 'lr-head' },
        H('span', { class: 'lr-name' }, L.label),
        H('span', { class: 'lr-val' }, String(deep), H('small', null, ' generations'))),
      H('span', { class: 'lr-cells' }, cells),
      H('span', { class: 'lr-note' }, `${ids.size} ${ids.size === 1 ? 'ancestor' : 'ancestors'}`,
        earliest ? ` · earliest born ${earliest.y}, ${shortName(earliest.n.p)}` : '')));
    }
    renderLineLegend();
  }

  function renderLineLegend() {
    const box = $('line-legend');
    const want = state.lines.map((L) => L.id + L.label).join('|');
    const fk = focusKey() || '';
    if (box._sig !== want) {
      box._sig = want;
      box.textContent = '';
      for (const L of state.lines) {
        put(box, H('button', { class: 'll', type: 'button', 'data-line': L.id, style: `--lc: var(--l-${L.id})`, title: `Focus on the ${L.label} line`, onclick: () => focusLine(L.id) },
          H('i', { 'aria-hidden': 'true' }), H('span', null, L.label)));
      }
    }
    const on = (id) => fk.startsWith(`r.${id[0]}.${id[1]}`);
    for (const b of box.children) b.setAttribute('aria-pressed', String(on(b.dataset.line)));
    for (const b of document.querySelectorAll('.line-row')) b.classList.toggle('active', on(b.dataset.line));
  }

  function focusLine(id) {
    const L = state.lines.find((x) => x.id === id);
    if (!L) return;
    if (state.selectedKey === L.key && state.panelMode === 'person') { closePanel(); return; }
    select(L.node.id, { key: L.key, center: true });
  }

  // Focus trail at the bottom of the chart: You › father › grandfather › …
  function renderCrumbs() {
    const box = $('crumbs');
    const fk = focusKey();
    const ch = state.chart;
    box.textContent = '';
    $('legend').classList.toggle('hidden', !!fk);
    if (!fk || !ch || !ch.nodes.has(fk)) { box.hidden = true; return; }
    const segs = fk.split('.');
    const items = [];
    for (let i = 1; i <= segs.length; i++) {
      const k = segs.slice(0, i).join('.');
      const n = ch.nodes.get(k);
      if (!n) continue;
      if (items.length) items.push(H('span', { class: 'cr-sep', 'aria-hidden': 'true' }, '›'));
      const last = i === segs.length;
      items.push(H('button', {
        class: `cr${last ? ' cur' : ''}`, type: 'button', style: n.line ? `--lc: var(--l-${n.line})` : null,
        title: displayName(n.p), onclick: () => select(n.id, { key: k, center: true }),
      }, k === 'r' ? 'You' : shortName(n.p)));
    }
    const line = lineOfKey(fk);
    put(box, 
      H('span', { class: 'cr-label', style: line ? `--lc: var(--l-${line})` : null }, line ? `${lineLabel(line)} line` : 'Focus'),
      H('span', { class: 'cr-items' }, items),
      H('button', { class: 'cr-clear', type: 'button', title: 'Show everyone (Esc)', onclick: closePanel }, 'Show all'));
    box.hidden = false;
    const its = box.querySelector('.cr-items');
    if (its) its.scrollLeft = its.scrollWidth;
  }

  function renderLog() {
    const d = state.data;
    const entries = (Array.isArray(d && d.log) ? d.log : [])
      .map((e, i) => (typeof e === 'string' ? { text: e, i } : e && typeof e === 'object' ? { ...e, i } : null))
      .filter(Boolean)
      .reverse();
    $('log-count').textContent = entries.length ? `${entries.length}` : '';
    const list = $('log-list');
    list.textContent = '';
    const keys = new Set();
    for (const e of entries) {
      const k = `${e.i}|${e.time}|${e.text}`;
      keys.add(k);
      const li = H('li', { class: !state.firstLoad && !state.logKeys.has(k) ? 'fresh' : null, 'data-key': k },
        e.time ? H('time', { datetime: str(e.time), title: absTime(e.time) }, relTime(e.time)) : null,
        H('p', null, str(e.text)));
      list.appendChild(li);
    }
    if (!entries.length) list.appendChild(H('li', { class: 'muted' }, 'No entries yet.'));
    state.logKeys = keys;
  }

  // Rail: a left column on desktop; on phones a drawer that starts closed.
  const railEl = $('rail');
  if (localStorage.getItem('tree.logOpen') === '0' || isPhone()) railEl.classList.add('collapsed');
  $('log-toggle').setAttribute('aria-expanded', String(!railEl.classList.contains('collapsed')));
  function setRail(open) {
    railEl.classList.toggle('collapsed', !open);
    $('log-toggle').setAttribute('aria-expanded', String(open));
    if (!isPhone()) {
      localStorage.setItem('tree.logOpen', open ? '1' : '0');
      setTimeout(() => { if (!state.userMoved) fitView(true, !state.fitAll); else updateGenLabels(); }, 380);
    }
  }
  function closeRailOnPhone() { if (isPhone() && !railEl.classList.contains('collapsed')) setRail(false); }
  $('log-toggle').addEventListener('click', () => setRail(railEl.classList.contains('collapsed')));

  // The LIVE status in the masthead opens the rail and jumps to the research log.
  function showLog() {
    const opening = railEl.classList.contains('collapsed');
    if (opening) setRail(true);
    // On desktop the rail widens over 0.32 s; scroll once the text has stopped reflowing.
    const wait = opening && !isPhone() && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 360 : 0;
    setTimeout(() => requestAnimationFrame(() => {
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      $('log').scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
      const lt = latestLog();
      const first = (lt && [...$('log-list').children].find((li) => li.dataset.key === lt.key)) || $('log-list').firstElementChild;
      if (first && !first.classList.contains('muted')) {
        if (first !== $('log-list').firstElementChild) first.scrollIntoView({ block: 'nearest' });
        first.classList.remove('flash');
        void first.offsetWidth;
        first.classList.add('flash');
        setTimeout(() => first.classList.remove('flash'), 1600);
      }
    }), wait);
  }
  $('status').addEventListener('click', showLog);

  // ------------------------------------------------------------------ side panel

  function relationLabel(key) {
    const ch = state.chart;
    if (!ch || !key) return { title: '', lineage: '' };
    const segs = key.split('.').slice(1);
    if (!segs.length) return { title: 'You', lineage: '' };
    const n = ch.nodes.get(key);
    if (!n) return { title: '', lineage: '' };
    const sx = sexKey(n.p);
    const g = Math.abs(n.gen);
    const prefix = g === 1 ? '' : g === 2 ? 'grand' : g === 3 ? 'great-grand' : `${g - 2}× great-grand`;
    let title, words = [];
    if (n.gen > 0) {
      const base = sx === 'm' ? 'father' : sx === 'f' ? 'mother' : 'parent';
      title = prefix + base;
      if (g >= 2) title = (segs[0] === 'f' ? 'Paternal ' : 'Maternal ') + title;
      words = segs.map((s) => (s === 'f' ? 'father' : 'mother'));
    } else {
      const base = sx === 'm' ? 'son' : sx === 'f' ? 'daughter' : 'child';
      title = prefix + base;
      let k = 'r';
      for (const s of segs) {
        k += '.' + s;
        const nn = ch.nodes.get(k);
        const x = nn ? sexKey(nn.p) : 'u';
        words.push(x === 'm' ? 'son' : x === 'f' ? 'daughter' : 'child');
      }
    }
    title = title.charAt(0).toUpperCase() + title.slice(1);
    const rootName = displayName(ch.root.p).split(/\s+/)[0];
    const lineage = g >= 2 ? `${rootName}’s ${words.join('’s ')}` : '';
    return { title, lineage };
  }

  function personLink(id, extra) {
    const m = state.model;
    const p = m.byId.get(id);
    if (!p) return H('span', { class: 'muted' }, id);
    const ls = lifespan(p);
    return H('span', null,
      H('button', { class: `plink conf-${conf(p)}`, type: 'button', onclick: () => select(id, { center: true }) }, displayName(p)),
      extra ? H('span', { class: 'plink-years' }, extra) : null,
      ls ? H('span', { class: 'plink-years' }, ls) : null);
  }
  function linkList(items) {
    if (!items.length) return null;
    return H('ul', { class: 'plist' }, items.map((it) => H('li', null, personLink(it.id, it.extra))));
  }

  function vitalDD(o) {
    o = lifeObj(o);
    const parts = [];
    const date = str(o.date), place = str(o.place);
    if (date) parts.push(H('span', { class: 'v-date' }, date));
    if (place) parts.push(H('span', { class: 'v-place' }, place));
    for (const k of Object.keys(o)) {
      if (k === 'date' || k === 'place' || o[k] == null || o[k] === '') continue;
      parts.push(H('span', { class: 'sub' }, `${prettyKey(k)}: ${typeof o[k] === 'object' ? JSON.stringify(o[k]) : o[k]}`));
    }
    return parts.length ? parts : [H('span', { class: 'muted' }, 'unknown')];
  }
  function prettyKey(k) { return String(k).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()); }

  // Element.append() prints null/undefined as text ("null"), so drop empty children first.
  function put(el, ...kids) { el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== '')); }
  function section(title, ...body) {
    const content = body.flat(Infinity).filter(Boolean);
    if (!content.length) return null;
    return H('section', { class: 'p-section' }, H('h3', null, title), ...content);
  }

  function sourceItem(s, fallbackId) {
    if (!s) return H('li', null, H('span', { class: 'muted' }, `Unlisted source “${fallbackId}”`));
    const title = str(s.title) || str(s.id) || 'Untitled source';
    const url = str(s.url);
    const safe = /^https?:\/\//i.test(url);
    const meta = [str(s.type), s.accessed ? `accessed ${str(s.accessed)}` : ''].filter(Boolean).join(' · ');
    const extras = Object.keys(s).filter((k) => !['id', 'title', 'type', 'url', 'accessed'].includes(k) && s[k] != null && s[k] !== '');
    return H('li', null,
      safe ? H('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, title) : H('span', { class: 'src-title' }, title),
      meta ? H('span', { class: 'src-meta' }, meta) : null,
      extras.map((k) => H('span', { class: 'src-extra' }, `${prettyKey(k)}: ${typeof s[k] === 'object' ? JSON.stringify(s[k]) : s[k]}`)));
  }

  // Evidence: [{claim, source, url, data, match, reason}] — each item a record that supports a fact.
  function evidenceFor(p) {
    const ev = Array.isArray(p.evidence) ? p.evidence.filter((e) => e && typeof e === 'object') : [];
    if (!ev.length) return null;
    const media = mediaFor(String(p.id)).images;
    const rank = { strong: 0, document: 0, likely: 1, weak: 2 };
    ev.sort((a, z) => (rank[str(a.match).toLowerCase()] ?? 1) - (rank[str(z.match).toLowerCase()] ?? 1));
    return H('ol', { class: 'evidence' }, ev.map((e) => {
      const url = str(e.url); const safe = /^https?:\/\//i.test(url);
      const src = str(e.source) || 'Record';
      const match = str(e.match).toLowerCase();
      const s = MATCH_RANK[match] || 0;
      return H('li', { class: `ev ev-${match || 'unrated'}` },
        H('div', { class: 'ev-head' },
          safe ? H('a', { class: 'ev-src', href: url, target: '_blank', rel: 'noopener noreferrer' }, src, H('span', { class: 'ext' }, ' ↗')) : H('span', { class: 'ev-src' }, src),
          match ? H('span', { class: `ev-match ev-m-${match}`, title: `Match: ${match}` },
            H('span', { class: 'ev-bars', 'aria-hidden': 'true' }, [0, 1, 2].map((i) => H('i', { class: i < s ? 'on' : '' }))), match) : null),
        str(e.claim) ? H('div', { class: 'ev-claim' }, str(e.claim)) : null,
        str(e.data) ? H('div', { class: 'ev-data' }, str(e.data)) : null,
        str(e.reason) ? H('div', { class: 'ev-reason' }, str(e.reason)) : null,
        evidenceMedia(media, src));
    }));
  }

  // Thumbnails (and link-only scans) whose `evidence_source_contains` occurs in this card's source.
  function evidenceMedia(all, source) {
    const s = source.toLowerCase();
    const items = all.filter((it) => it.match && s.includes(it.match));
    if (!items.length) return null;
    const pics = items.filter((it) => it.src);
    const links = items.filter((it) => !it.src);
    const MAX = 4;
    return H('div', { class: 'ev-media' },
      pics.length ? H('div', { class: 'ev-thumbs' },
        pics.slice(0, MAX).map((it, i) => thumb(it, () => openLightbox(pics, i), 'ev-thumb')),
        pics.length > MAX ? H('button', { class: 'ev-more', type: 'button', title: 'Show all', onclick: () => openLightbox(pics, MAX) }, `+${pics.length - MAX}`) : null) : null,
      links.map((it) => H('a', { class: 'ev-scanlink', href: it.link, target: '_blank', rel: 'noopener noreferrer', title: it.source || '' },
        H('span', { class: 'ev-scan-glyph', 'aria-hidden': 'true' }), it.caption || 'Original record', H('span', { class: 'ext' }, ' ↗'))));
  }

  // A thumbnail button. Uses `thumb` when present; falls back to the full image once, then to a glyph.
  function thumb(it, onclick, cls, useFull) {
    const s = useFull ? it.src : (it.thumb || it.src);
    const img = H('img', { src: s, alt: it.caption || '', loading: 'lazy', decoding: 'async',
      referrerpolicy: isRemote(s) ? 'no-referrer' : null });
    const b = H('button', { class: cls, type: 'button', title: it.caption || '', onclick }, img);
    img.addEventListener('error', () => {
      if (img.getAttribute('src') !== it.src && it.src) {
        if (isRemote(it.src)) img.setAttribute('referrerpolicy', 'no-referrer'); else img.removeAttribute('referrerpolicy');
        img.src = it.src;
        return;
      }
      b.classList.add('broken'); img.remove();
    });
    return b;
  }

  function galleryFor(id) {
    const { images } = mediaFor(id);
    const pics = images.filter((it) => it.src);
    const links = images.filter((it) => !it.src);
    if (!pics.length && !links.length) return null;
    return [
      pics.length ? H('div', { class: 'gallery' },
        pics.map((it, i) => H('figure', { class: 'g-item' },
          thumb(it, () => openLightbox(pics, i), 'g-thumb'),
          it.caption ? H('figcaption', null, it.caption) : null))) : null,
      links.length ? H('ul', { class: 'g-links' }, links.map((it) => H('li', null,
        H('a', { href: it.link, target: '_blank', rel: 'noopener noreferrer' }, it.caption || it.link, H('span', { class: 'ext' }, ' ↗')),
        it.source ? H('span', { class: 'src-meta' }, it.source) : null))) : null,
    ];
  }

  // ------------------------------------------------------------------ lightbox

  const lb = { el: null, items: [], i: 0 };
  function buildLightbox() {
    const img = H('img', { class: 'lb-img', alt: '' });
    const fail = H('div', { class: 'lb-fail' }, 'This image could not be loaded here.');
    const cap = H('div', { class: 'lb-caption' });
    const src = H('div', { class: 'lb-source' });
    const open = H('a', { class: 'lb-open', target: '_blank', rel: 'noopener noreferrer' }, 'Open original ↗');
    const count = H('div', { class: 'lb-count' });
    const prev = H('button', { class: 'lb-nav lb-prev', type: 'button', 'aria-label': 'Previous', onclick: (e) => { e.stopPropagation(); stepLightbox(-1); } }, '‹');
    const next = H('button', { class: 'lb-nav lb-next', type: 'button', 'aria-label': 'Next', onclick: (e) => { e.stopPropagation(); stepLightbox(1); } }, '›');
    const close = H('button', { class: 'lb-close', type: 'button', 'aria-label': 'Close', onclick: (e) => { e.stopPropagation(); closeLightbox(); } }, '×');
    const figure = H('figure', { class: 'lb-figure' }, H('div', { class: 'lb-frame' }, img, fail),
      H('figcaption', { class: 'lb-meta', onclick: (e) => e.stopPropagation() }, cap, src, H('div', { class: 'lb-row' }, count, open)));
    const el = H('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Document viewer', hidden: true },
      figure, prev, next, close);
    el.addEventListener('click', () => { if (Date.now() - (el._swiped || 0) > 400) closeLightbox(); });
    img.addEventListener('error', () => { if (img.getAttribute('src')) el.classList.add('failed'); });
    img.addEventListener('load', () => el.classList.remove('failed'));
    img.addEventListener('click', (e) => e.stopPropagation());
    // touch: swipe sideways to step, swipe down to close
    let t0 = null;
    el.addEventListener('touchstart', (e) => { t0 = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (!t0) return;
      const t = e.changedTouches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y;
      t0 = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) { el._swiped = Date.now(); stepLightbox(dx < 0 ? 1 : -1); }
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4) { el._swiped = Date.now(); closeLightbox(); }
    }, { passive: true });
    document.body.appendChild(el);
    lb.el = el; lb.parts = { img, cap, src, open, count, prev, next, close };
  }
  function showLightboxItem() {
    const it = lb.items[lb.i]; const q = lb.parts;
    lb.el.classList.remove('failed');
    if (isRemote(it.src)) q.img.setAttribute('referrerpolicy', 'no-referrer'); else q.img.removeAttribute('referrerpolicy');
    q.img.src = it.src; q.img.alt = it.caption || '';
    q.cap.textContent = euroDates(it.caption || '');
    q.src.textContent = euroDates(it.source || it.credit || '');
    q.open.href = it.link || it.src;
    q.open.textContent = it.link && it.link !== it.src ? 'Open original record ↗' : 'Open image ↗';
    const many = lb.items.length > 1;
    q.count.textContent = many ? `${lb.i + 1} / ${lb.items.length}` : '';
    q.prev.hidden = q.next.hidden = !many;
  }
  function openLightbox(items, i = 0) {
    if (!items || !items.length) return;
    if (!lb.el) buildLightbox();
    lb.items = items; lb.i = Math.max(0, Math.min(i, items.length - 1));
    lb.last = document.activeElement;
    showLightboxItem();
    lb.el.hidden = false;
    requestAnimationFrame(() => lb.el.classList.add('open'));
    lb.parts.close.focus({ preventScroll: true });
  }
  function closeLightbox() {
    if (!lb.el || lb.el.hidden) return;
    lb.el.classList.remove('open');
    lb.el.hidden = true;
    lb.parts.img.removeAttribute('src');
    if (lb.last && lb.last.focus) lb.last.focus({ preventScroll: true });
  }
  function stepLightbox(d) {
    if (lb.items.length < 2) return;
    lb.i = (lb.i + d + lb.items.length) % lb.items.length;
    showLightboxItem();
  }
  const lightboxOpen = () => !!(lb.el && !lb.el.hidden);

  function timelineFor(p) {
    const items = [];
    const evs = Array.isArray(p.events) ? p.events.filter((e) => e && typeof e === 'object') : [];
    const hasType = (t) => evs.some((e) => str(e.type).toLowerCase() === t);
    const b = lifeObj(p.birth), d = lifeObj(p.death);
    if ((b.date || b.place) && !hasType('birth')) items.push({ date: b.date, place: b.place, type: 'birth', text: '' });
    for (const e of evs) items.push({ ...e });
    if (p.death != null && (d.date || d.place) && !hasType('death')) items.push({ date: d.date, place: d.place, type: 'death', text: '' });
    items.forEach((e, i) => { e._i = i; e._y = yearOf(e.date); });
    items.sort((a, z) => (a._y ?? 1e9) - (z._y ?? 1e9) || a._i - z._i);
    if (!items.length) return null;
    return H('ol', { class: 'timeline' }, items.map((e) => H('li', null,
      H('span', { class: 't-year' }, shortDate(e.date) || '—'),
      H('div', null,
        e.type ? H('span', { class: 't-type' }, str(e.type)) : null,
        str(e.text) ? H('span', { class: 't-text' }, str(e.text)) : null,
        str(e.place) ? H('span', { class: 't-place' }, str(e.place)) : null,
        str(e.date) && str(e.date) !== shortDate(e.date) ? H('span', { class: 't-place' }, str(e.date)) : null))));
  }

  function renderPanel() {
    const body = $('panel-body');
    if (state.panelMode === 'sources') return renderSourcesPanel();
    const m = state.model;
    const id = state.selected;
    const p = m && m.byId.get(id);
    if (!p) { closePanel(); return; }
    const scroll = body.scrollTop;
    body.textContent = '';

    const key = state.selectedKey || (state.chart && state.chart.firstKey.get(id));
    const rel = key ? relationLabel(key) : { title: inChartRelation(id), lineage: '' };
    const line = key ? lineOfKey(key) : null;
    const { f, mo } = parentsOf(m, id);
    const sibs = siblingsOf(m, id).map((s) => ({ id: s.id, extra: s.half ? 'half' : '' }));
    const sps = spousesOf(m, id).map((s) => ({ id: s }));
    const kids = (m.children.get(id) || []).map((c) => ({ id: c }));
    const fresh = (state.fresh.get(id) || 0) > Date.now();
    const { s: strength, n: nev } = strengthOf(p);

    const sources = Array.isArray(p.sources) ? p.sources : [];
    const occ = typeof p.occupation === 'string' || typeof p.occupation === 'number' ? str(p.occupation) : '';
    const unknown = Object.keys(p).filter((k) => !KNOWN_FIELDS.has(k) && !(k === 'occupation' && occ) && p[k] != null && p[k] !== '');

    const media = mediaFor(String(p.id));
    const head = H('div', { class: 'p-head-text' },
      H('div', { class: 'p-kicker', style: line ? `--lc: var(--l-${line})` : null },
        line ? H('span', { class: 'p-line' }, `${lineLabel(line)} line`) : null,
        H('span', null, rel.title || 'Relative')),
      H('h2', { class: 'p-name' }, displayName(p)),
      str(p.hebrew) ? H('div', { class: 'p-heb', dir: 'rtl', lang: 'he' }, str(p.hebrew)) : null,
      lifespan(p) ? H('div', { class: 'p-life' }, lifespan(p)) : null,
      rel.lineage ? H('div', { class: 'p-lineage' }, rel.lineage) : null,
      Array.isArray(p.other_names) && p.other_names.length ? H('div', { class: 'p-aka' }, 'Also known as ' + p.other_names.join(' · ')) : null);
    let portraitEl = null;
    if (media.portrait) {
      const pt = media.portrait;
      const all = [pt].concat(media.images.filter((it) => it.src && it.src !== pt.src));
      portraitEl = H('figure', { class: 'p-portrait' },
        thumb({ ...pt, caption: pt.caption || displayName(p) }, () => openLightbox(all, 0), 'p-portrait-btn', true),
        pt.credit ? H('figcaption', null, pt.credit) : null);
    }
    setSheetTitle(line ? `${lineLabel(line)} line · ${rel.title || 'Relative'}` : rel.title || 'Relative', displayName(p), line);
    put(body, 
      H('div', { class: 'p-head' }, head, portraitEl),
      H('div', { class: 'p-pills' },
        H('span', { class: `pill conf-${conf(p)}` }, H('i', { 'aria-hidden': 'true' }), str(p.confidence) || 'unrated'),
        nev ? H('span', { class: 'pill pill-ev' }, H('span', { class: 'ev-bars', 'aria-hidden': 'true' }, [0, 1, 2].map((i) => H('i', { class: i < strength ? 'on' : '' }))),
          `${nev} ${nev === 1 ? 'record' : 'records'}`) : null,
        fresh ? H('span', { class: 'pill fresh-pill' }, 'Just updated') : null),

      section('Vital records', H('dl', { class: 'p-dl' },
        H('dt', null, 'Born'), H('dd', null, vitalDD(p.birth)),
        H('dt', null, 'Died'), H('dd', null, p.death == null ? H('span', { class: 'muted' }, 'no record of death') : vitalDD(p.death)),
        occ ? [H('dt', null, 'Occupation'), H('dd', null, occ)] : null,
        H('dt', null, 'Sex'), H('dd', null, sexKey(p) === 'm' ? 'Male' : sexKey(p) === 'f' ? 'Female' : (str(p.sex) || H('span', { class: 'muted' }, 'unknown'))),
        H('dt', null, 'Record id'), H('dd', null, H('span', { class: 'muted mono' }, String(p.id))))),

      section('Family', H('dl', { class: 'p-dl' },
        H('dt', null, 'Father'), H('dd', null, f ? personLink(f) : H('span', { class: 'muted' }, ref(p.father) ? `unresolved (${ref(p.father)})` : 'not yet found')),
        H('dt', null, 'Mother'), H('dd', null, mo ? personLink(mo) : H('span', { class: 'muted' }, ref(p.mother) ? `unresolved (${ref(p.mother)})` : 'not yet found')),
        sps.length ? [H('dt', null, sps.length > 1 ? 'Spouses' : 'Spouse'), H('dd', null, linkList(sps))] : null,
        sibs.length ? [H('dt', null, 'Siblings'), H('dd', null, linkList(sibs))] : null,
        kids.length ? [H('dt', null, 'Children'), H('dd', null, linkList(kids))] : null)),

      section('Documents & photos', galleryFor(String(p.id))),
      section('Evidence', evidenceFor(p)),
      section('Timeline', timelineFor(p)),
      section('Notes', str(p.notes) ? H('p', { class: 'p-notes' }, str(p.notes)) : null),
      section('Sources', sources.length ? H('ol', { class: 'sources' }, sources.map((s) =>
        s && typeof s === 'object' ? sourceItem(s) : sourceItem(m.sources.get(String(s)), s))) : null),
      section('Other details', unknown.length ? H('dl', { class: 'p-dl' }, unknown.map((k) => [
        H('dt', null, prettyKey(k)),
        H('dd', null, typeof p[k] === 'object' ? H('pre', { class: 'p-pre' }, JSON.stringify(p[k], null, 2)) : String(p[k])),
      ])) : null),
    );
    if (!sources.length) put(body, H('section', { class: 'p-section' }, H('h3', null, 'Sources'), H('p', { class: 'muted' }, 'No sources cited yet.')));
    body.scrollTop = scroll;
  }

  function inChartRelation(id) {
    // Person not drawn as a main card (e.g. a sibling or spouse).
    const ch = state.chart;
    if (!ch) return '';
    const m = state.model;
    for (const n of ch.nodes.values()) {
      if (n.gen < 0 || n.dup) continue;
      for (const sid of spousesOf(m, n.id)) if (sid === id) return `${cap(relWord(m.byId.get(id), 'spouse'))} of ${shortName(n.p)}`;
      for (const s of siblingsOf(m, n.id)) if (s.id === id) return `${cap(relWord(m.byId.get(id), 'sib', s.half))} of ${shortName(n.p)}`;
    }
    return 'Relative';
  }
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  function renderSourcesPanel() {
    const body = $('panel-body');
    const m = state.model;
    body.textContent = '';
    const list = m ? [...m.sources.values()] : [];
    const usedBy = new Map();
    if (m) for (const p of m.byId.values()) for (const s of Array.isArray(p.sources) ? p.sources : []) {
      const k = String(s && typeof s === 'object' ? s.id : s);
      if (!usedBy.has(k)) usedBy.set(k, []);
      usedBy.get(k).push(String(p.id));
    }
    setSheetTitle('Bibliography', 'Sources', null);
    put(body, 
      H('div', { class: 'p-kicker' }, H('span', null, 'Bibliography')),
      H('h2', { class: 'p-name' }, 'Sources'),
      H('div', { class: 'p-life' }, `${list.length} ${list.length === 1 ? 'source' : 'sources'} consulted`),
      H('section', { class: 'p-section' },
        list.length ? H('ol', { class: 'sources' }, list.map((s) => {
          const li = sourceItem(s);
          const who = usedBy.get(String(s.id)) || [];
          if (who.length) {
            li.appendChild(H('span', { class: 'src-cited' }, `Cited for ${who.length}: `,
              who.flatMap((id, i) => [i ? ', ' : '', H('button', { class: 'plink', type: 'button', onclick: () => select(id, { center: true }) }, shortName(m.byId.get(id)))])));
          }
          return li;
        })) : H('p', { class: 'muted' }, 'No sources yet.')));
  }

  function openPanel() {
    const was = document.body.classList.contains('panel-open');
    if (!was) { $('panel').classList.remove('sheet-full', 'dragging'); $('panel').style.height = ''; }
    document.body.classList.add('panel-open');
    $('panel').setAttribute('aria-hidden', 'false');
    closeRailOnPhone();
    if (!was) setTimeout(updateGenLabels, 400);
  }
  function closePanel() {
    if (!document.body.classList.contains('panel-open') && !state.selected) return;
    document.body.classList.remove('panel-open');
    $('panel').setAttribute('aria-hidden', 'true');
    state.selected = null; state.selectedKey = null; state.panelMode = null;
    for (const el of state.els.values()) el.classList.remove('selected');
    applyFocus();
    history.replaceState(null, '', location.pathname + location.search);
  }

  function select(id, opts = {}) {
    if (!state.model || !state.model.byId.has(id)) return;
    state.panelMode = 'person';
    state.selected = id;
    const key = opts.key || (state.chart && state.chart.firstKey.get(id)) || null;
    state.selectedKey = key;
    for (const el of state.els.values()) el.classList.toggle('selected', el.dataset.id === id);
    applyFocus();
    renderPanel();
    $('panel-body').scrollTop = 0;
    $('panel').classList.remove('scrolled');
    openPanel();
    history.replaceState(null, '', '#person=' + encodeURIComponent(id));
    if (!opts.center && key) setTimeout(() => ensureVisible(key), 60);
    if (opts.center) {
      const target = key || [...state.els.entries()].find(([, el]) => el.dataset.id === id && !el._dying)?.[0];
      if (target) setTimeout(() => centerOn(target), 60);
    }
  }

  function openSources() {
    state.panelMode = 'sources';
    state.selected = null; state.selectedKey = null;
    for (const el of state.els.values()) el.classList.remove('selected');
    applyFocus();
    renderSourcesPanel();
    $('panel-body').scrollTop = 0;
    openPanel();
  }

  $('panel-close').addEventListener('click', closePanel);

  // Compact title pinned in the sheet's head on phones; shown once the big name scrolls away.
  function setSheetTitle(kicker, name, line) {
    $('sheet-kicker').textContent = kicker || '';
    $('sheet-name').textContent = name || '';
    $('sheet-head').style.setProperty('--lc', line ? `var(--l-${line})` : 'var(--ink)');
  }
  $('panel-body').addEventListener('scroll', () => {
    $('panel').classList.toggle('scrolled', $('panel-body').scrollTop > 56);
  }, { passive: true });

  // Bottom sheet on phones. The head (grip + compact title) is pinned; the body scrolls on
  // its own. Drag the head at any time, or the body when it is scrolled to the top, to move
  // the sheet between half and full height, or down to close it.
  (() => {
    const panel = $('panel'), head = $('sheet-head'), body = $('panel-body');
    const SLOP = 6;
    // Snap heights in the same svh units as the CSS, so the address bar can't make it jump.
    const probe = H('div', { 'aria-hidden': 'true', style: 'position:fixed;left:-9px;top:0;width:1px;height:100svh;visibility:hidden;pointer-events:none' });
    document.body.appendChild(probe);
    const snaps = () => {
      const vh = probe.getBoundingClientRect().height || window.innerHeight;
      return { half: Math.round(vh * 0.64), full: Math.round(vh - 56) };
    };
    let drag = null;   // { y0, h0, h, samples, active, source }

    function begin(y, source) {
      drag = { y0: y, h0: panel.getBoundingClientRect().height, h: 0, samples: [[performance.now(), y]], active: false, source };
    }
    function move(y) {
      if (!drag) return false;
      const dy = y - drag.y0;
      if (!drag.active) {
        if (Math.abs(dy) < SLOP) return false;
        drag.active = true;
        panel.classList.add('dragging');
      }
      const { full } = snaps();
      let h = drag.h0 - dy;
      if (h > full) h = full + (h - full) * 0.25;   // rubber band above full height
      drag.h = Math.max(0, h);
      panel.style.height = drag.h + 'px';
      const now = performance.now();
      drag.samples.push([now, y]);
      while (drag.samples.length > 2 && now - drag.samples[0][0] > 100) drag.samples.shift();
      return true;
    }
    function end() {
      const d = drag;
      drag = null;
      if (!d || !d.active) return;
      panel.classList.remove('dragging');
      const [t0, y0] = d.samples[0], [t1, y1] = d.samples[d.samples.length - 1];
      const v = t1 > t0 ? (y1 - y0) / (t1 - t0) : 0;   // px/ms, positive = down
      const { half, full } = snaps();
      const wasFull = d.h0 > (half + full) / 2;
      let to;
      if (v > 0.6) to = wasFull && d.h > half * 0.75 ? 'half' : 'close';
      else if (v < -0.6) to = 'full';
      else if (d.h < half * 0.62) to = 'close';
      else to = Math.abs(d.h - half) <= Math.abs(d.h - full) ? 'half' : 'full';
      if (to === 'close') {
        closePanel();
        setTimeout(() => { if (!document.body.classList.contains('panel-open')) { panel.style.height = ''; panel.classList.remove('sheet-full'); } }, 400);
        return;
      }
      panel.classList.toggle('sheet-full', to === 'full');
      panel.style.height = (to === 'full' ? full : half) + 'px';
      // Hand back to CSS (svh units) once the snap animation has finished.
      setTimeout(() => { if (!drag) panel.style.height = ''; }, 360);
    }

    // Head: pointer events, touch-action none. Capture only once a drag starts, so taps
    // on the close button still click.
    head.addEventListener('pointerdown', (e) => {
      if (!isPhone() || !e.isPrimary || e.button > 0) return;
      begin(e.clientY, 'head');
      drag.pid = e.pointerId;
      // Capture right away (except on buttons, so taps still click) so a fast drag that
      // leaves the head still reaches it; touch input is captured implicitly anyway.
      if (!e.target.closest('button, a')) { try { head.setPointerCapture(e.pointerId); } catch (_) {} }
    });
    head.addEventListener('pointermove', (e) => {
      if (!drag || drag.source !== 'head' || e.pointerId !== drag.pid) return;
      const was = drag.active;
      if (move(e.clientY) && !was) { try { head.setPointerCapture(e.pointerId); } catch (_) {} }
    });
    const headEnd = (e) => { if (drag && drag.source === 'head' && e.pointerId === drag.pid) end(); };
    head.addEventListener('pointerup', headEnd);
    head.addEventListener('pointercancel', headEnd);

    // Body: touch events, so normal scrolling keeps working. A downward pull at the top of
    // the content moves the sheet instead of the (contained) overscroll.
    body.addEventListener('touchstart', (e) => {
      if (!isPhone() || e.touches.length !== 1) { if (drag && drag.source === 'body') { drag = null; panel.classList.remove('dragging'); panel.style.height = ''; } return; }
      begin(e.touches[0].clientY, 'body');
      drag.top = body.scrollTop <= 0;
    }, { passive: true });
    body.addEventListener('touchmove', (e) => {
      if (!drag || drag.source !== 'body') return;
      if (e.touches.length !== 1) { end(); return; }
      const y = e.touches[0].clientY;
      if (!drag.active) {
        const dy = y - drag.y0;
        if (Math.abs(dy) < SLOP) return;
        if (!drag.top || dy < 0 || body.scrollTop > 0) { drag = null; return; }   // ordinary scroll
      }
      if (move(y) && e.cancelable) e.preventDefault();
    }, { passive: false });
    body.addEventListener('touchend', () => { if (drag && drag.source === 'body') end(); }, { passive: true });
    body.addEventListener('touchcancel', () => { if (drag && drag.source === 'body') end(); }, { passive: true });

  })();

  // ------------------------------------------------------------------ main render

  // Rebuild the pedigree from the model at the current level of detail (no animation).
  function relayout() {
    const d = state.data;
    state.chart = buildChart(state.model, ref(d.meta && d.meta.root));
    if (!state.chart) return false;
    layoutChart(state.chart);
    state.lines = computeLines(state.chart);
    state.prevLinks = state.anim ? state.links.concat(state.prevLinks) : state.links;
    state.links = chartLinks(state.chart);
    state.targets = syncElements(state.chart);
    if (state.selected) {
      state.selectedKey = state.chart.nodes.has(state.selectedKey || '') && state.chart.nodes.get(state.selectedKey).id === state.selected
        ? state.selectedKey : (state.chart.firstKey.get(state.selected) || null);
    }
    return true;
  }

  function render() {
    const d = state.data;
    state.model = buildModel(d);
    if (state.firstLoad && state.mode === 'pedigree') {
      // decide the level of detail before the first draw, so cards enter in their final form
      const plan = fitPlan();
      if (plan) { state.lod = plan.lod; C = DIM[plan.lod]; }
    }
    const ok = relayout();
    renderHeader();
    renderLog();
    $('empty').classList.toggle('hidden', ok);
    if (!ok) return;
    startAnimation(state.targets);
    renderOverview();
    if (state.mode === 'fan') renderFan();
    applyFocus();
    updateGenLabels();

    if (state.firstLoad) {
      fitView(false, true);
      const m = location.hash.match(/^#person=(.+)$/);
      if (m) { const id = decodeURIComponent(m[1]); if (state.model.byId.has(id)) select(id); }
    } else if (!state.userMoved) {
      fitView(true, !state.fitAll);
    }
    if (document.body.classList.contains('panel-open')) {
      if (state.panelMode === 'sources') renderSourcesPanel();
      else if (state.selected && state.model.byId.has(state.selected)) renderPanel();
      else closePanel();
    }
    state.firstLoad = false;
  }

  function ingest(data) {
    const now = Date.now();
    const m = Array.isArray(data.people) ? data.people : [];
    const sigs = new Map();
    for (const p of m) if (p && p.id != null) sigs.set(String(p.id), JSON.stringify(p));
    if (!state.firstLoad) {
      for (const [id, s] of sigs) if (state.sigs.get(id) !== s) { state.fresh.set(id, now + FRESH_MS); state.justChanged.add(id); }
    }
    for (const [id, t] of state.fresh) if (t < now) state.fresh.delete(id);
    state.sigs = sigs;
    state.data = data;
    try { render(); } finally { state.justChanged.clear(); }
  }

  async function pollMedia() {
    let text = '';
    try {
      const res = await fetch(`${MEDIA_URL}?_=${Date.now()}`, { cache: 'no-store' });
      text = res.ok ? await res.text() : '';
    } catch (_) { return false; }               // offline: keep what we have
    if (text === state.mediaText) return false;
    let media = null;
    if (!text) media = {};                         // missing file: no media
    else { try { media = JSON.parse(text); } catch (_) { return false; } } // mid-write: keep last good
    if (!media || typeof media !== 'object' || Array.isArray(media)) media = {};
    state.mediaText = text;
    state.media = media;
    return true;
  }

  async function poll() {
    let mediaChanged = false;
    try { mediaChanged = await pollMedia(); } catch (_) { mediaChanged = false; }
    let treeChanged = false;
    try {
      const sep = DATA_URL.includes('?') ? '&' : '?';
      const res = await fetch(`${DATA_URL}${sep}_=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      if (state.online !== true) { state.online = true; if (state.data) renderHeader(); }
      if (text !== state.lastText) {
        let data = null;
        try { data = JSON.parse(text); } catch (_) { data = null; } // mid-write: keep last good render
        if (data && typeof data === 'object' && Array.isArray(data.people)) {
          state.lastText = text;
          treeChanged = true;
          ingest(data);
        }
      }
    } catch (e) {
      if (state.online !== false) { state.online = false; renderHeader(); }
      if (!(e instanceof TypeError) && !/^HTTP/.test(String(e && e.message))) console.error(e);
    } finally {
      if (mediaChanged && !treeChanged && state.data) { try { render(); } catch (e) { console.error(e); } }
      setTimeout(poll, POLL_MS);
    }
  }

  // ------------------------------------------------------------------ controls

  const relBtn = $('relatives');
  function syncRelBtn() {
    relBtn.setAttribute('aria-pressed', String(state.showRelatives));
    relBtn.disabled = state.mode === 'fan';
    relBtn.classList.toggle('latent', state.mode === 'pedigree' && state.lod === 'compact');
    relBtn.title = state.mode === 'fan' ? 'Siblings and spouses appear in the pedigree view'
      : state.lod === 'compact' ? 'Show siblings and spouses (R): they appear when you zoom in' : 'Show siblings and spouses (R)';
  }
  function toggleRelatives() {
    if (state.mode === 'fan') return;
    state.showRelatives = !state.showRelatives;
    localStorage.setItem('tree.relatives', state.showRelatives ? '1' : '0');
    syncRelBtn();
    if (state.data) render();
  }
  relBtn.addEventListener('click', toggleRelatives);

  function setMode(mode) {
    if (mode === state.mode) return;
    state.mode = mode;
    localStorage.setItem('tree.mode', mode);
    document.body.classList.toggle('mode-fan', mode === 'fan');
    $('view-pedigree').setAttribute('aria-pressed', String(mode === 'pedigree'));
    $('view-fan').setAttribute('aria-pressed', String(mode === 'fan'));
    syncRelBtn();
    hideTip();
    if (!state.chart) return;
    if (mode === 'fan') renderFan(); else fanLayer.textContent = '';
    applyFocus();
    updateGenLabels();
    state.userMoved = false; state.fitAll = true;
    fitView(true);
  }
  $('view-pedigree').addEventListener('click', () => setMode('pedigree'));
  $('view-fan').addEventListener('click', () => setMode('fan'));
  document.body.classList.toggle('mode-fan', state.mode === 'fan');
  $('view-pedigree').setAttribute('aria-pressed', String(state.mode === 'pedigree'));
  $('view-fan').setAttribute('aria-pressed', String(state.mode === 'fan'));
  syncRelBtn();

  const doFit = () => { state.userMoved = false; state.fitAll = true; fitView(true); };
  $('fit').addEventListener('click', doFit);
  const zoomBtn = (f) => () => {
    const b = stageBox();
    zoomAt(f, b.w / 2, b.h / 2);
    state.userMoved = true;
  };
  $('zoom-in').addEventListener('click', zoomBtn(1.25));
  $('zoom-out').addEventListener('click', zoomBtn(0.8));

  document.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (lightboxOpen()) {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') stepLightbox(-1);
      else if (e.key === 'ArrowRight') stepLightbox(1);
      else return;
      e.preventDefault();
      return;
    }
    if (e.key === '/') { e.preventDefault(); focusSearch(); }
    else if (e.key === 'Escape') closePanel();
    else if (e.key === 'f' || e.key === 'F') doFit();
    else if (e.key === 'r' || e.key === 'R') toggleRelatives();
    else if (e.key === 'v' || e.key === 'V') setMode(state.mode === 'fan' ? 'pedigree' : 'fan');
    else if (e.key === 'l' || e.key === 'L') $('log-toggle').click();
    else if (e.key === '+' || e.key === '=') zoomBtn(1.25)();
    else if (e.key === '-' || e.key === '_') zoomBtn(0.8)();
  });

  // ------------------------------------------------------------------ search

  // Case- and accent-insensitive search over names, Hebrew names, other names and places.
  const FOLD = { 'ł': 'l', 'Ł': 'l', 'ø': 'o', 'Ø': 'o', 'ß': 'ss', 'đ': 'd', 'Đ': 'd', 'æ': 'ae', 'œ': 'oe', 'ı': 'i' };
  const foldCache = new Map();
  function foldChar(c) {
    let f = foldCache.get(c);
    if (f == null) {
      f = FOLD[c] || c.normalize('NFD').replace(/[\u0300-\u036f\u0591-\u05c7]/g, '').toLowerCase();
      if (/['’‘"“”`]/.test(f)) f = '';
      foldCache.set(c, f);
    }
    return f;
  }
  // Folded text plus, for each folded char, the index of the original char it came from.
  function foldMap(s) {
    let out = '';
    const map = [];
    let i = 0;
    for (const c of String(s)) {
      const f = foldChar(c);
      for (let j = 0; j < f.length; j++) map.push(i);
      out += f;
      i += c.length;
    }
    map.push(i);
    return { s: out, map };
  }
  const fold = (s) => foldMap(s).s;

  const KIND_W = { name: 10, hebrew: 8, aka: 8, place: 3 };
  let searchIdx = null, searchIdxModel = null;
  function searchIndex() {
    const m = state.model;
    if (!m) return [];
    if (searchIdxModel === m) return searchIdx;
    searchIdxModel = m;
    searchIdx = [];
    for (const [id, p] of m.byId) {
      const fields = [];
      const add = (kind, text, label) => { const t = str(text).trim(); if (t) fields.push({ kind, text: t, f: fold(t), label }); };
      add('name', displayName(p));
      add('hebrew', p.hebrew);
      for (const o of Array.isArray(p.other_names) ? p.other_names : []) add('aka', o);
      const seen = new Set();
      const addPlace = (pl, label) => { const t = str(pl).trim(); if (!t || seen.has(label + t)) return; seen.add(label + t); add('place', t, label); };
      addPlace(lifeObj(p.birth).place, 'Born');
      if (p.death != null) addPlace(lifeObj(p.death).place, 'Died');
      for (const e of Array.isArray(p.events) ? p.events : []) if (e && typeof e === 'object') addPlace(e.place, cap(str(e.type) || 'Event'));
      searchIdx.push({ id, p, fields });
    }
    return searchIdx;
  }

  // Short tokens (under 3 letters) count only at the start of a word.
  function scoreField(fd, tok) {
    const w = KIND_W[fd.kind];
    const short = tok.length < 3;
    let best = 0;
    for (let at = fd.f.indexOf(tok); at >= 0; at = fd.f.indexOf(tok, at + 1)) {
      const s = at === 0 ? w * 3 : /[^\p{L}\p{N}]/u.test(fd.f[at - 1]) ? w * 2 : short ? 0 : w;
      if (s > best) best = s;
      if (best === w * 3) break;
    }
    return best;
  }
  // Start searching from 2 characters (1 is enough for Hebrew).
  function searchable(q) {
    const t = fold(q).replace(/[\s,]+/g, '');
    return t.length >= 2 || /[\u0590-\u05ff]/.test(t);
  }

  function runSearch(q) {
    const toks = fold(q).split(/[\s,]+/).filter(Boolean);
    if (!toks.length || !searchable(q)) return [];
    const ch = state.chart;
    const out = [];
    for (const e of searchIndex()) {
      let score = 0, place = null, nameHit = false;
      let ok = true;
      for (const t of toks) {
        let best = 0, bestF = null;
        for (const fd of e.fields) { const s = scoreField(fd, t); if (s > best) { best = s; bestF = fd; } }
        if (!best) { ok = false; break; }
        score += best;
        if (bestF.kind === 'place') { if (!place) place = bestF; } else nameHit = true;
      }
      if (!ok) continue;
      const key = ch ? ch.firstKey.get(e.id) : null;
      if (key) score += 2;
      out.push({ id: e.id, p: e.p, score, key, place: nameHit && !place ? null : place, toks });
    }
    out.sort((a, b) => b.score - a.score
      || (a.key ? a.key.split('.').length : 99) - (b.key ? b.key.split('.').length : 99)
      || displayName(a.p).localeCompare(displayName(b.p)));
    return out.slice(0, 12);
  }

  // Wrap the folded-matching parts of `text` in <mark>.
  function highlight(text, toks) {
    const { s, map } = foldMap(text);
    const hits = [];
    for (const t of toks) {
      let at = s.indexOf(t);
      while (at >= 0) {
        if (t.length >= 3 || at === 0 || /[^\p{L}\p{N}]/u.test(s[at - 1])) hits.push([map[at], map[at + t.length]]);
        at = s.indexOf(t, at + 1);
      }
    }
    if (!hits.length) return [text];
    hits.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const h of hits) { const L = merged[merged.length - 1]; if (L && h[0] <= L[1]) L[1] = Math.max(L[1], h[1]); else merged.push(h.slice()); }
    const parts = [];
    let i = 0;
    for (const [a, b] of merged) {
      if (a > i) parts.push(text.slice(i, a));
      parts.push(H('mark', null, text.slice(a, b)));
      i = b;
    }
    if (i < text.length) parts.push(text.slice(i));
    return parts;
  }

  // Relation and line colour for a person: drawn as a card, or a relative of one.
  function searchRelation(r) {
    if (r.key) return { rel: relationLabel(r.key).title, line: lineOfKey(r.key) };
    const ch = state.chart, m = state.model;
    if (ch) {
      for (const n of ch.nodes.values()) {
        if (n.gen < 0 || n.dup) continue;
        if (spousesOf(m, n.id).includes(r.id) || siblingsOf(m, n.id).some((s) => s.id === r.id)) {
          return { rel: inChartRelation(r.id), line: lineOfKey(n.key) };
        }
      }
    }
    return { rel: 'Relative', line: null };
  }

  const search = {
    root: $('search'), input: $('search-input'), list: $('search-list'), status: $('search-status'),
    openBtn: $('search-open'), results: [], active: -1, timer: 0, q: '',
  };

  function searchExpanded() { return document.body.classList.contains('search-open'); }
  function expandSearch() {
    document.body.classList.add('search-open');
    search.openBtn.setAttribute('aria-expanded', 'true');
    closeRailOnPhone();
    hideTip();
  }
  function collapseSearch() {
    document.body.classList.remove('search-open');
    search.openBtn.setAttribute('aria-expanded', 'false');
  }
  function focusSearch() {
    expandSearch();
    search.input.focus();
    search.input.select();
    if (search.input.value.trim()) updateSearch(true);
  }

  function setActive(i) {
    const opts = search.list.children;
    if (!opts.length) { search.active = -1; search.input.removeAttribute('aria-activedescendant'); return; }
    search.active = (i + opts.length) % opts.length;
    for (let j = 0; j < opts.length; j++) opts[j].setAttribute('aria-selected', String(j === search.active));
    const el = opts[search.active];
    search.input.setAttribute('aria-activedescendant', el.id);
    el.scrollIntoView({ block: 'nearest' });
  }

  function showList(show) {
    search.list.hidden = !show;
    search.input.setAttribute('aria-expanded', String(show));
    if (!show) { search.input.removeAttribute('aria-activedescendant'); search.active = -1; }
    else fitList();
  }
  // Keep the list above an on-screen keyboard.
  function fitList() {
    if (search.list.hidden) return;
    const vv = window.visualViewport;
    const h = vv ? vv.height + vv.offsetTop : window.innerHeight;
    const list = search.list;
    const top = list.getBoundingClientRect().top;
    list.style.maxHeight = Math.max(140, Math.min(h - top - 10, isPhone() ? 9999 : 520)) + 'px';
    if (isPhone()) { list.style.left = list.style.width = ''; return; }
    // Desktop: anchor to the input's left edge, at least as wide as it, and keep it
    // inside the window and clear of an open side panel.
    const box = search.input.getBoundingClientRect();
    const host = $('search-box').getBoundingClientRect();
    const panel = document.body.classList.contains('panel-open') ? $('panel').getBoundingClientRect().left : window.innerWidth;
    const maxR = Math.min(window.innerWidth, panel) - 8;
    const width = Math.min(Math.max(box.width, 360), Math.max(box.width, maxR - 8));
    let left = box.left;
    if (left + width > maxR) left = maxR - width;
    if (left < 8) left = 8;
    list.style.width = width + 'px';
    list.style.left = (left - host.left) + 'px';
  }
  window.addEventListener('resize', fitList);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', fitList);

  function renderResults() {
    const list = search.list;
    list.textContent = '';
    const q = search.input.value.trim();
    if (!q || !searchable(q)) { showList(false); search.status.textContent = ''; return; }
    if (!search.results.length) {
      put(list, H('li', { class: 'sr-empty', role: 'presentation' }, state.model ? `No one matches “${q}”` : 'Loading…'));
      showList(true);
      search.status.textContent = 'No results';
      return;
    }
    search.results.forEach((r, i) => {
      const { rel, line } = searchRelation(r);
      const years = lifespan(r.p);
      const heb = str(r.p.hebrew);
      const hebHit = heb && r.toks.some((t) => fold(heb).includes(t)) && !r.toks.some((t) => fold(displayName(r.p)).includes(t));
      const aka = Array.isArray(r.p.other_names) ? r.p.other_names.find((o) => r.toks.every((t) => fold(o).includes(t))) : null;
      const akaHit = aka && !r.toks.every((t) => fold(displayName(r.p)).includes(t));
      put(list, H('li', {
        class: 'sr-item', role: 'option', id: 'sr-opt-' + i, 'aria-selected': 'false',
        style: `--lc: ${line ? `var(--l-${line})` : 'var(--ink)'}`,
        onmousedown: (e) => e.preventDefault(),
        onclick: () => openResult(i),
        onmousemove: () => { if (search.active !== i) setActive(i); },
      },
        H('i', { class: 'sr-dot', 'aria-hidden': 'true' }),
        H('span', { class: 'sr-main' },
          H('span', { class: 'sr-name' }, highlight(displayName(r.p), r.toks)),
          hebHit ? H('span', { class: 'sr-heb', dir: 'rtl', lang: 'he' }, highlight(heb, r.toks)) : null,
          H('span', { class: 'sr-meta' }, [rel, years].filter(Boolean).join(' · ')),
          akaHit ? H('span', { class: 'sr-place' }, 'Also ', highlight(aka, r.toks)) : null,
          r.place ? H('span', { class: 'sr-place' }, r.place.label + ': ', highlight(r.place.text, r.toks)) : null)));
    });
    showList(true);
    setActive(0);
    const n = search.results.length;
    search.status.textContent = `${n} ${n === 1 ? 'result' : 'results'}`;
  }

  function updateSearch(now) {
    clearTimeout(search.timer);
    const go = () => {
      search.q = search.input.value;
      search.results = runSearch(search.q);
      renderResults();
    };
    if (now) go(); else search.timer = setTimeout(go, 90);
  }

  function openResult(i) {
    const r = search.results[i];
    if (!r) return;
    showList(false);
    search.input.blur();
    if (isPhone()) collapseSearch();
    select(r.id, { center: true });
  }

  search.input.addEventListener('input', () => updateSearch(false));
  search.input.addEventListener('focus', () => { expandSearch(); if (search.input.value.trim()) updateSearch(true); });
  search.input.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement === search.input) return;
      showList(false);
      if (isPhone() && !search.input.value.trim()) collapseSearch();
      if (!isPhone()) collapseSearch();
    }, 120);
  });
  search.input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (search.list.hidden) { updateSearch(true); return; }
      setActive(search.active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(search.timer);
      if (search.q !== search.input.value) { search.q = search.input.value; search.results = runSearch(search.q); renderResults(); }
      openResult(search.active < 0 ? 0 : search.active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!search.list.hidden) showList(false);
      else if (search.input.value) { search.input.value = ''; updateSearch(true); }
      else { search.input.blur(); collapseSearch(); }
    }
  });
  search.openBtn.addEventListener('click', focusSearch);
  $('search-close').addEventListener('click', () => {
    search.input.value = '';
    updateSearch(true);
    search.input.blur();
    collapseSearch();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!search.root.contains(e.target) && !search.list.hidden) showList(false);
  });

  let resizeT = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeT);
    hideTip();
    resizeT = setTimeout(() => { if (!state.userMoved) fitView(false, !state.fitAll); else updateGenLabels(); }, 120);
  });

  // refresh relative timestamps
  setInterval(() => {
    if (!state.data) return;
    renderHeader();
    for (const t of document.querySelectorAll('#log-list time')) t.textContent = relTime(t.getAttribute('datetime'));
  }, 20000);

  applyView();
  poll();
})();
