/* Family tree — live full tree, a person's tree (an hourglass chart, or a fan) and map.
   Reads data/tree.json (read-only), polls it every 3 s and re-renders with animation.
   Also polls data/media.json (portraits, document scans, photos) and shows them in the panel
   and, as small portraits, on the chart cards.

   The toolbar has Tree, Map and Highlights. Tree is the full tree (#view=full: everyone,
   no root). A person's tree (#view=tree&root=…, opened from their card's "Open tree") is an
   hourglass chart centred on them: their ancestors on one side, and below them their
   brothers and sisters, spouses (as chips), children and all descendants. Its Chart / Fan
   switch, by the "Tree of …" chip, shows the same person's direct ancestors as a fan instead
   (#view=tree&root=…&style=fan; the mode 'fan' internally; old #view=fan links still work).
   The card views use semantic zoom: below a legible scale ("compact") cards shrink to one
   large name and spouses/siblings collapse into counts; zooming in brings back the full
   cards (dates, places, Hebrew names, portraits) and the relatives. Selecting a person
   focuses their line. */
(() => {
  'use strict';

  // ------------------------------------------------------------------ config

  const params = new URLSearchParams(location.search);
  const DATA_URL = safeDataUrl(params.get('data')) || 'data/tree.json';
  const MEDIA_URL = 'data/media.json';
  const HL_URL = 'data/highlights.json';
  const PROF_URL = 'data/professions.json';
  const NAMES_URL = 'data/names.json';
  const JOURNEYS_URL = 'data/journeys.json';
  const RECORDS_URL = 'data/records.json';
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
  // the toolbar (and, in the card views, the generation labels) float over the canvas top
  // (plus the "Tree of …" chip under it when the tree is drawn from someone other than the default root)
  const isCards = () => state.mode === 'tree' || state.mode === 'full';
  const topInset = () => (isCards() ? 90 : 62) + rootChipH();
  const PANEL_W = 430;
  const MAX_ANC_GEN = 40;
  // Generations hidden from the site for now, numbered as the full tree numbers them (oldest = 1).
  // Hidden people are left out of the model: no tree, fan, map, search or counts; their data in
  // tree.json is unchanged. Set to [] to show them again.
  const HIDE_GENERATIONS = [9];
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
    'spouse', 'confidence', 'notes', 'events', 'sources', 'evidence', 'relation', 'other_names', 'claims']);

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
  // full tree at overview zoom: a labelled block per family cluster (over the cards)
  const clusterLayer = S('g', { id: 'clusters' }, viewport);
  const isPhone = () => window.innerWidth <= 640;
  // the app restores its own scroll offsets (Highlights scrolls the page on phones)
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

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

  // Evidence status of one fact: `birth.status`, `death.status`, `events[i].status` (each with a
  // one-sentence `status_why`), and `person.claims.{father,mother,spouse,identity}` =
  // {status, why, evidence: [indexes into person.evidence]}. Any of it may be missing.
  const STATUS = {
    documented: 'Record',
    corroborated: 'Record',
    probable: 'Probable',
    possible: 'Possible',
    reported: 'Family account',
    disputed: 'Disputed',
    rejected: 'Ruled out',
  };
  function statusOf(v) { const s = str(v).toLowerCase().trim(); return Object.prototype.hasOwnProperty.call(STATUS, s) ? s : null; }
  function claimOf(p, rel) {
    const cs = p && p.claims && typeof p.claims === 'object' ? p.claims : null;
    const c = cs && cs[rel];
    return c && typeof c === 'object' && statusOf(c.status) ? c : null;
  }
  // The claim that `p` and spouse `sid` were married: `claims.spouse` when `p.spouse` names
  // them (or it is keyed by spouse id), else the same claim on the spouse's own record.
  function spouseClaimOf(p, sid, m) {
    const names = (q, id) => { const v = q && q.spouse; return (Array.isArray(v) ? v : [v]).some((x) => ref(x) === id); };
    const pick = (q, id) => {
      const c = q && q.claims && typeof q.claims === 'object' ? q.claims.spouse : null;
      if (!c || typeof c !== 'object') return null;
      if (statusOf(c.status)) return names(q, id) ? { c, owner: q } : null;
      const k = c[id];
      return k && typeof k === 'object' && statusOf(k.status) ? { c: k, owner: q } : null;
    };
    return pick(p, sid) || pick(m && m.byId.get(sid), String(p && p.id)) || null;
  }
  const CONF_RANK = { confirmed: 0, probable: 1, possible: 2, hypothesis: 3 };
  const weakerConf = (a, b) => (CONF_RANK[b] > CONF_RANK[a] ? b : a);
  const isPossible = (c) => !!c && statusOf(c.status) === 'possible';
  // Tree cards: someone whose identity is only "possible" gets the dashed outline.
  function treeConf(p) { const c = conf(p); return isPossible(claimOf(p, 'identity')) ? weakerConf(c, 'possible') : c; }
  // Child–parent connectors: dashed when the child's claim to that parent is only "possible".
  function linkConf(child, parentId, base) {
    if (!child || parentId == null) return base;
    parentId = String(parentId);
    const rel = ref(child.father) === parentId ? 'father' : ref(child.mother) === parentId ? 'mother' : null;
    return rel && isPossible(claimOf(child, rel)) ? weakerConf(base, 'possible') : base;
  }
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
    if (g === 0) return 'Root';
    if (g === 1) return 'Parents';
    if (g === 2) return 'Grandparents';
    if (g === 3) return 'Great-gp.';
    if (g > 3) return `${g - 2}× great-gp.`;
    return g === -1 ? 'Children' : `Desc. ${-g}`;
  }
  function genLabel(g) {
    if (g === 0) return 'Root';
    if (g === 1) return 'Parents';
    if (g === 2) return 'Grandparents';
    if (g === 3) return 'Great-grandparents';
    if (g > 3) return `${g - 2}× great-grandparents`;
    if (g === -1) return 'Children';
    if (g === -2) return 'Grandchildren';
    if (g === -3) return 'Great-grandchildren';
    return `${-g - 2}× great-grandchildren`;
  }
  // Column header for a generation of the current chart: relative to its root, never "You"
  // unless the root is the default one.
  function genText(g, short) {
    const ch = state.chart;
    if (ch && ch.full) return short ? `Gen. ${g + 1}` : `Generation ${g + 1}`;
    if (g === 0 && ch && ch.root) return (ch.group || []).length > 1 ? `${givenName(ch.root.p)} & siblings` : givenName(ch.root.p);
    return short ? genLabelShort(g) : genLabel(g);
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
    // whose tree is drawn (#root=…); null: the default root (meta.root). home: that root's pedigree
    root: parseHash().root, home: null, chartSig: null,
    showRelatives: localStorage.getItem('tree.relatives') !== '0',
    // the address decides the view (#view=fan&person=…); a bare address keeps the last tree view
    mode: initialMode(),
    lod: 'full',
    online: null, firstLoad: true,
    media: {}, mediaText: null, fanBounds: null,
    places: null, placesText: null, pIdx: null, placeSel: null, journey: null,
    highlights: null, hlText: null, hl: false,
    // the Highlights page's tab ('records' or 'professions') and data/professions.json
    hlTab: 'records', prof: null, profText: null,
    // the Names and Journeys tabs: data/names.json and data/journeys.json
    names: null, namesText: null, journeys: null, journeysText: null,
    records: null, recordsText: null, recordSel: null,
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
      match: str(it.evidence_source_contains).toLowerCase(), record: str(it.record) };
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

  // ------------------------------------------------------------------ records (data/records.json)
  // The record registry (research/build_records.py): one entry per real document, shared by every
  // card that cites it: {id, title, kind, date, place, repository, reference, url, permalink,
  // search_hint, other_links, transcript: [{text, people, via, pages}], images: [{src, thumb, link,
  // caption, people, page}], people: [{id, role}], collection}. A card's evidence item names its
  // record (`record`) and adds only what the record shows about that person (claim, match, reason,
  // status). Everything about the document itself is read from here.
  function recordsModel(doc) {
    const byId = new Map(), byUrl = new Map();
    const list = doc && Array.isArray(doc.records) ? doc.records.filter((r) => r && typeof r === 'object' && r.id) : [];
    for (const r of list) {
      r.id = String(r.id); r.title = str(r.title) || r.id;
      byId.set(r.id, r);
      for (const u of [r.url, ...(Array.isArray(r.other_links) ? r.other_links : [])]) { const k = str(u).trim(); if (k && !byUrl.has(k)) byUrl.set(k, r); }
    }
    const cols = new Map();
    for (const c of doc && Array.isArray(doc.collections) ? doc.collections : []) if (c && c.id) cols.set(String(c.id), c);
    return { list, byId, byUrl, cols };
  }
  function recordById(id) { return (id != null && state.records && state.records.byId.get(String(id))) || null; }
  const recYear = (r) => { const y = yearOf(str(r.date)); return y == null ? 9999 : y; };
  // The record behind one of a person's evidence items.
  function recOfEv(p, i) {
    const e = Array.isArray(p && p.evidence) ? p.evidence[i] : null;
    return e && typeof e === 'object' ? recordById(e.record) : null;
  }
  // A person's records, each once, with the evidence items citing it: strongest match first, then by date.
  function personRecords(p) {
    const by = new Map();
    (Array.isArray(p && p.evidence) ? p.evidence : []).forEach((e, i) => {
      if (!e || typeof e !== 'object') return;
      const r = recordById(e.record);
      if (!r) return;
      if (!by.has(r.id)) by.set(r.id, { rec: r, evs: [] });
      by.get(r.id).evs.push({ e, i });
    });
    // Pages of Testimony this person filed for others: their records too
    const pid = p ? String(p.id) : '';
    for (const r of state.records ? state.records.list : []) {
      if (r.submitter && str(r.submitter.id) === pid) { if (by.has(r.id)) by.get(r.id).filed = true; else by.set(r.id, { rec: r, evs: [], filed: true }); }
    }
    const list = [...by.values()];
    for (const x of list) x.s = Math.max(0, ...x.evs.map(({ e }) => MATCH_RANK[str(e.match).toLowerCase()] || 0));
    list.sort((a, b) => b.s - a.s || recYear(a.rec) - recYear(b.rec) || a.rec.title.localeCompare(b.rec.title));
    return list;
  }
  // The records behind a fact's evidence indexes (into p.evidence), in order, each once.
  function recordsOf(p, idxs) {
    const out = [];
    for (const i of Array.isArray(idxs) ? idxs : Number.isInteger(idxs) ? [idxs] : []) {
      const r = Number.isInteger(i) ? recOfEv(p, i) : null;
      if (r && !out.includes(r)) out.push(r);
    }
    return out;
  }
  // The record's title as a card shows it: the Shorashim project with the pages that tell of this person.
  function recTitle(r, pid) {
    if (r.kind === 'Shorashim' && pid) {
      const part = (Array.isArray(r.transcript) ? r.transcript : []).find((t) => Array.isArray(t.people) && t.people.includes(pid) && Array.isArray(t.pages) && t.pages.length);
      if (part) return `${r.title}, ${part.pages.length > 1 ? 'pp.' : 'p.'} ${part.pages.join(', ')}`;
    }
    return r.title;
  }
  const REC_KIND = { birth: 'Birth record', marriage: 'Marriage record', death: 'Death record', census: 'Census or residents list',
    'register index': 'Register index', newspaper: 'Newspaper', gravestone: 'Gravestone', testimony: 'Testimony', wartime: 'Wartime list or card', 'archive file': 'Archive file',
    directory: 'Directory', book: 'Book', photo: 'Photograph', document: 'Document', 'family account': 'Family account', Shorashim: 'Family document',
    register: 'Register', 'population register': 'Population register', 'passenger list': 'Passenger list' };
  const recKindLabel = (r) => REC_KIND[str(r.kind)] || 'Record';

  // ------------------------------------------------------------------ model

  // The model of the people shown: everyone, minus the generations in HIDE_GENERATIONS. The full
  // model stays in `m.all` (the default root's pedigree, which names the four family lines, is
  // built from it) and the hidden ids in `m.hidden`.
  function buildModel(data) {
    const all = buildModelRaw(data);
    if (!HIDE_GENERATIONS.length) return all;
    const gens = fullGenerations(all);
    const hidden = new Set([...gens].filter(([, g]) => HIDE_GENERATIONS.includes(g + 1)).map(([id]) => id));
    if (!hidden.size) return all;
    const m = buildModelRaw({ ...data, people: all.people.filter((p) => !hidden.has(String(p.id))) });
    m.all = all;
    m.hidden = hidden;
    return m;
  }
  // A hidden person's stand-in (a direct link to their card opens their parent's): the nearest
  // shown parent, else themselves.
  function visibleId(id) {
    const m = state.model;
    if (!m || !m.hidden || !m.hidden.has(String(id))) return id;
    let cur = String(id);
    for (let i = 0; i < 6 && m.hidden.has(cur); i++) {
      const { f, mo } = parentsOf(m.all, cur);
      cur = f || mo;
      if (!cur) return id;
    }
    return cur;
  }
  function buildModelRaw(data) {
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
      // children who died at birth or in infancy ("quiet") always come last among siblings
      const qa = byId.get(a).quiet ? 1 : 0, qb = byId.get(b).quiet ? 1 : 0;
      if (qa !== qb) return qa - qb;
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

  // ------------------------------------------------------------------ roots
  // The default root (meta.root, "You") and the person the tree is drawn from now. Any person
  // can become the root (#root=…): Tree then shows their ancestors, siblings and
  // descendants, and the fan their ancestors. Relationship words follow the root.

  function homeId() { return ref(state.data && state.data.meta && state.data.meta.root); }
  function normRoot(id) {
    const m = state.model;
    id = id == null ? null : String(id);
    return id && m && m.byId.has(id) && id !== homeId() ? id : null;
  }
  function rootId() {
    const m = state.model;
    if (!m) return null;
    if (state.root && m.byId.has(state.root)) return state.root;
    if (m.byId.has(homeId())) return homeId();
    const v = homeHidden() ? visibleId(homeId()) : null;   // the default root is hidden: their parent
    return v && m.byId.has(v) ? v : (m.people[0] ? String(m.people[0].id) : null);
  }
  const homeHidden = () => !!(state.model && state.model.hidden && state.model.hidden.has(homeId()));
  const rerooted = () => !!normRoot(state.root) || homeHidden();
  // The line (ff, fm, mf, mm) a person belongs to in the default root's pedigree, or null.
  function homeLine(id) {
    const k = state.home && state.home.firstKey.get(id);
    return k ? lineOfKey(k) : null;
  }
  // Whose tree to show someone outside the default one in: the child (on their line) of their
  // nearest ancestor who is in it, so a cousin is shown among an aunt's or uncle's
  // descendants; a spouse, through the person they married. Falls back to the person.
  function familyFocusFor(id) {
    const m = state.model, home = state.home;
    if (!m || !home) return id;
    const climb = (start) => {
      let frontier = [start];
      const seen = new Set([start]);
      for (let d = 0; d < MAX_ANC_GEN && frontier.length; d++) {
        const next = [];
        for (const x of frontier) {
          const { f, mo } = parentsOf(m, x);
          for (const par of [f, mo]) {
            if (!par || seen.has(par)) continue;
            if (home.firstKey.has(par)) return x;
            seen.add(par); next.push(par);
          }
        }
        frontier = next;
      }
      return null;
    };
    const own = climb(id);
    if (own) return own;
    for (const s of spousesOf(m, id)) {
      if (home.firstKey.has(s)) return s;
      const via = climb(s);
      if (via) return via;
    }
    return id;
  }

  // ------------------------------------------------------------------ chart building

  function buildChart(m, rootId) {
    const root = m.byId.get(rootId) ? rootId : (m.people[0] ? String(m.people[0].id) : null);
    if (!root) return null;
    const nodes = new Map();
    const firstKey = new Map();
    const withChips = state.showRelatives && state.lod === 'full';

    function make(id, key, gen) {
      const n = { key, id, gen, p: m.byId.get(id), parents: [], children: [], chips: [], dup: false, relCount: 0, line: lineOfKey(key), isRoot: key === 'r' };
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
    // The root's brothers and sisters: cards in the root's column, each with their own
    // descendants, and joined to the parent(s) they share with the root.
    const pf = r.parents.find((x) => x.key === 'r.f'), pm = r.parents.find((x) => x.key === 'r.m');
    const sibs = [];
    siblingsOf(m, root).forEach((s, i) => {
      if (firstKey.has(s.id)) return;
      const n = make(s.id, 'r.s' + i, 0);
      n.half = s.half;
      const sp = parentsOf(m, s.id);
      n.sibOf = [pf && sp.f === pf.id ? pf.key : null, pm && sp.mo === pm.id ? pm.key : null].filter(Boolean);
      sibs.push(n);
      down(n, new Set([root, s.id]));
    });
    const group = [r, ...sibs].sort((a, b) => m.byBirth(a.id, b.id));

    // Relatives as chips: spouses not otherwise in the chart, then siblings (of ancestors).
    for (const n of nodes.values()) {
      if (n.dup) continue;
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
    // Same orientation as the full tree: the oldest generation on the left, descendants to
    // the right (an ancestor of generation g sits g columns left of the root).
    return { root: r, nodes, firstKey, anchor: 'r', group, xOfGen: (g) => -g * COLW() };
  }

  // Full tree: everyone, with no root, as equal cards. One column per generation (oldest on
  // the left), worked out from parent links and pulled so that spouses share a generation and
  // parents sit just before their children. Couples are stacked together and joined by a short
  // line; each couple's children are grouped beside them.
  // Each person's generation in the full tree (0 = the oldest): from parent links, with spouses
  // sharing a generation and parents just before their children; people with no links go to the
  // generation whose births are closest to theirs.
  function fullGenerations(m) {
    const ids = [...m.byId.keys()];
    const g = new Map(ids.map((id) => [id, 0]));
    const par = (id) => { const { f, mo } = parentsOf(m, id); return [f, mo].filter(Boolean); };
    const linked = (id) => par(id).length || (m.children.get(id) || []).length || spousesOf(m, id).length;
    for (let it = 0; it < 200; it++) {
      let changed = false;
      const bump = (id, v) => { if (v > g.get(id)) { g.set(id, v); changed = true; } };
      for (const id of ids) {
        for (const p of par(id)) bump(id, g.get(p) + 1);
        for (const sp of spousesOf(m, id)) bump(id, g.get(sp));
        const kids = m.children.get(id) || [];
        if (kids.length) bump(id, Math.min(...kids.map((c) => g.get(c))) - 1);
      }
      if (!changed) break;
    }
    // people with no links: the generation whose births are closest to theirs
    const yrs = new Map();
    for (const id of ids) {
      const y = yearOf(lifeObj(m.byId.get(id).birth).date);
      if (y && linked(id)) { if (!yrs.has(g.get(id))) yrs.set(g.get(id), []); yrs.get(g.get(id)).push(y); }
    }
    const med = [...yrs].map(([gen, ys]) => [gen, ys.sort((a, b) => a - b)[ys.length >> 1]]);
    for (const id of ids) {
      if (linked(id)) continue;
      const y = yearOf(lifeObj(m.byId.get(id).birth).date);
      if (y && med.length) g.set(id, med.reduce((b, x) => (Math.abs(x[1] - y) < Math.abs(b[1] - y) ? x : b))[0]);
    }
    const g0 = Math.min(...g.values());
    for (const id of ids) g.set(id, g.get(id) - g0);
    return g;
  }
  function buildFullChart(m) {
    const ids = [...m.byId.keys()];
    const g = fullGenerations(m);
    const par = (id) => { const { f, mo } = parentsOf(m, id); return [f, mo].filter(Boolean); };
    const linked = (id) => par(id).length || (m.children.get(id) || []).length || spousesOf(m, id).length;

    const keyOf = (id) => 'n:' + String(id).replace(/[.~]/g, '_');
    const nodes = new Map(), firstKey = new Map();
    for (const id of ids) {
      const n = { key: keyOf(id), id, gen: g.get(id), p: m.byId.get(id), parents: [], children: [], chips: [], dup: false, relCount: 0, line: homeLine(id), isRoot: false, x: 0, y: 0 };
      nodes.set(n.key, n); firstKey.set(id, n.key);
    }
    // family units, depth-first from the earliest people, so descendants stay together
    const placed = new Set(), roots = [], links = [], linkedPairs = new Set();
    function unit(id) {
      if (placed.has(id)) return null;
      placed.add(id);
      const u = { members: [id], kids: [], gen: g.get(id) };
      for (const sp of spousesOf(m, id)) if (!placed.has(sp) && g.get(sp) === u.gen) { placed.add(sp); u.members.push(sp); }
      const kids = [];
      for (const mem of u.members) for (const c of m.children.get(mem) || []) if (!kids.includes(c)) kids.push(c);
      kids.sort(m.byBirth);
      for (const c of kids) {
        const cu = unit(c);
        if (!cu) continue;
        u.kids.push(cu);
        const ps = u.members.filter((x) => par(c).includes(x));
        if (!ps.length) continue;
        const mid = ps[1] && Math.abs(u.members.indexOf(ps[1]) - u.members.indexOf(ps[0])) === 1 ? keyOf(ps[1]) : null;
        links.push({ a: keyOf(ps[0]), b: keyOf(c), kind: 'desc', mid, c: ps.reduce((k, x) => linkConf(m.byId.get(c), x, k), conf(m.byId.get(c))), ln: homeLine(c) || 'none' });
        for (const x of ps) linkedPairs.add(x + '|' + c);
      }
      for (let i = 1; i < u.members.length; i++) links.push({ a: keyOf(u.members[i - 1]), b: keyOf(u.members[i]), kind: 'couple', c: 'confirmed', ln: 'none' });
      return u;
    }
    const order = ids.filter((id) => !par(id).length)
      .sort((a, b) => (!linked(a) - !linked(b)) || g.get(a) - g.get(b) || m.byBirth(a, b));
    for (const id of order) { const u = unit(id); if (u) roots.push(u); }
    for (const id of ids) { const u = unit(id); if (u) roots.push(u); }
    // parent links not drawn within a unit (a child who sits with their spouse's family)
    for (const id of ids) for (const p of par(id)) {
      if (!linkedPairs.has(p + '|' + id)) links.push({ a: keyOf(p), b: keyOf(id), kind: 'desc', far: true, c: linkConf(m.byId.get(id), p, conf(m.byId.get(id))), ln: 'none' });
    }
    return { root: null, nodes, firstKey, full: true, anchor: null, units: roots, fullLinks: links, gens: Math.max(...g.values()) + 1, xOfGen: (gen) => gen * COLW() };
  }
  // Full tree layout. Each family unit's subtree is packed tightly: its children's subtrees
  // are stacked as close as their outlines allow, generation by generation (so short
  // branches tuck in beside long ones), and the couple is centred beside its children.
  // Each top-level subtree is a cluster (a family band); the bands are stacked with a wider
  // gap, so at overview zoom each reads as one block with its own label. Little clusters
  // (a person or two with no family drawn) share one band at the end.
  function layoutFull(ch) {
    const GAP = C.rowGap, SIB = C.rowGap, FAM = Math.round(C.rowGap * 3.5);
    const step = C.cardH + GAP;
    const shiftFor = (acc, s, gap) => {
      let off = -Infinity;
      for (const [g, e] of s.cont) { const a = acc.get(g); if (a) off = Math.max(off, a.hi + gap - e.lo); }
      return off;
    };
    const merge = (acc, s, off) => {
      for (const [g, e] of s.cont) {
        const a = acc.get(g);
        if (a) { a.lo = Math.min(a.lo, e.lo + off); a.hi = Math.max(a.hi, e.hi + off); }
        else acc.set(g, { lo: e.lo + off, hi: e.hi + off });
      }
    };
    function lay(u) {
      const cont = new Map(), items = [], centers = [];
      let last = 0;
      for (const k of u.kids) {
        const sub = lay(k);
        let off = cont.size ? shiftFor(cont, sub, SIB) : 0;
        if (off === -Infinity) off = last;
        last = off;
        merge(cont, sub, off);
        for (const it of sub.items) items.push({ id: it.id, gen: it.gen, y: it.y + off });
        centers.push(sub.center + off);
      }
      const h = u.members.length * step - GAP;
      let top = centers.length ? (centers[0] + centers[centers.length - 1]) / 2 - h / 2 : 0;
      const own = cont.get(u.gen);
      if (own) top = Math.max(top, own.hi + SIB);
      u.members.forEach((id, i) => items.push({ id, gen: u.gen, y: top + i * step }));
      merge(cont, { cont: new Map([[u.gen, { lo: top, hi: top + h }]]) }, 0);
      return { cont, items, center: top + h / 2 };
    }
    // The clusters are packed like the branches: each as close below the ones before as
    // their outlines allow, column by column (a cluster of old generations tucks in beside a
    // cluster of young ones). The largest go first; little ones fill the gaps at the end.
    // Clusters go in family-line order (the four lines as the legend lists them: father's
    // father's, father's mother's, mother's father's, mother's mother's), each by the line most
    // of its people belong to; clusters on no line, and little ones, come after.
    const lineRank = (sub) => {
      const cnt = new Map();
      const m = state.model;
      // a person's own line, else that of the nearest relative (two steps) who has one
      const near = (id, depth = 2, seen = new Set()) => {
        const own = homeLine(id);
        if (own || !depth) return own;
        seen.add(id);
        const { f, mo } = parentsOf(m, id);
        const rel = [...spousesOf(m, id), f, mo, ...(m.children.get(id) || [])].filter((o) => o && !seen.has(o));
        for (const o of rel) { const ln = homeLine(o); if (ln) return ln; }
        for (const o of rel) { const ln = near(o, depth - 1, seen); if (ln) return ln; }
        return null;
      };
      for (const it of sub.items) { const ln = near(it.id); if (ln) cnt.set(ln, (cnt.get(ln) || 0) + 1); }
      const top = [...cnt].sort((x, y) => y[1] - x[1])[0];
      const i = top ? LINE_IDS.findIndex((l) => String(l) === String(top[0])) : -1;
      return i < 0 ? 99 : i;
    };
    const ranked = ch.units.map(lay).map((s) => ({ s, big: s.items.length >= 3, r: lineRank(s) }))
      .sort((a, b) => (a.r - b.r) || (b.big - a.big) || (b.s.items.length - a.s.items.length));
    const subs = ranked.map((x) => x.s);
    const all = new Map(), clusters = [], small = { ids: [], cont: new Map() };
    // each line's clusters start below everything drawn for the lines before it (within a
    // line they may tuck in beside each other)
    let prevRank = null, floor = -Infinity;
    for (const [i, sub] of subs.entries()) {
      const rk = ranked[i].r;
      if (all.size && rk !== prevRank) floor = Math.max(...[...all.values()].map((e) => e.hi)) + FAM * 2;
      prevRank = rk;
      let off = all.size ? shiftFor(all, sub, sub.items.length >= 3 ? FAM : SIB) : 0;
      if (off === -Infinity) off = 0;
      if (floor > -Infinity) off = Math.max(off, floor - Math.min(...[...sub.cont.values()].map((e) => e.lo)));
      merge(all, sub, off);
      for (const it of sub.items) {
        const n = ch.nodes.get(ch.firstKey.get(it.id));
        n.x = ch.xOfGen(it.gen); n.y = it.y + off + C.cardH / 2;
      }
      const cl = sub.items.length >= 3 ? { ids: [], cont: new Map() } : small;
      for (const it of sub.items) cl.ids.push(it.id);
      merge(cl.cont, sub, off);
      if (cl !== small) clusters.push(cl);
    }
    // top at 0
    const top = Math.min(...[...all.values()].map((e) => e.lo));
    for (const n of ch.nodes.values()) n.y -= top;
    for (const cl of clusters) for (const e of cl.cont.values()) { e.lo -= top; e.hi -= top; }
    ch.clusters = clusters;
  }

  // The chart the current view draws: the full tree, or the tree of the current root
  // (with cards coloured by the default root's lines, so the colours keep their meaning).
  function buildCurrent(m) {
    if (state.mode === 'full') return buildFullChart(m);
    const ch = buildChart(m, rootId());
    if (ch && rerooted()) for (const n of ch.nodes.values()) n.line = homeLine(n.id);
    return ch;
  }
  // Which chart that is (a change rebuilds the cards instead of morphing them).
  function chartSig() { return state.mode === 'full' ? 'full' : 'tree:' + rootId(); }

  function blockH(n) {
    return C.cardH + (n.chips.length ? C.chipTop + n.chips.length * (C.chipH + C.chipGap) - C.chipGap : 0);
  }
  function layoutBand(n, top, dir, xOfGen = (g) => g * COLW()) {
    const list = n[dir];
    n.x = xOfGen(n.gen);
    const bh = blockH(n);
    if (!list.length) { n.y = top + C.cardH / 2; return bh; }
    let cur = top;
    for (const c of list) cur += layoutBand(c, cur, dir, xOfGen) + C.rowGap;
    const ph = cur - C.rowGap - top;
    n.y = (list[0].y + list[list.length - 1].y) / 2;
    return Math.max(ph, n.y - C.cardH / 2 + bh - top);
  }
  function shiftTree(n, dy, dir) { n.y += dy; for (const c of n[dir]) shiftTree(c, dy, dir); }

  function layoutChart(ch) {
    const r = ch.root;
    if (ch.full) { layoutFull(ch); return; }
    layoutBand(r, 0, 'parents', ch.xOfGen);
    // The root among their brothers and sisters, each with their descendants to the right;
    // the group then moves so that the root keeps its place under its parents.
    const yA = r.y, group = ch.group || [r];
    if (group.length > 1 || r.children.length) {
      let cur = 0;
      for (const s of group) cur += layoutBand(s, cur, 'children', ch.xOfGen) + C.rowGap;
      const dy = yA - r.y;
      for (const s of group) shiftTree(s, dy, 'children');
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
      const ch = buildCurrent(state.model);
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
    return JSON.stringify([n.p, n.dup, n.relCount, n.chips.length, !!n.isRoot, n.line, state.lod, mediaCount(n.id), portraitSrc(n.id)]);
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
    t.textContent = s ? `Best record: ${STRENGTH_WORD[s]} match` : 'Records cited';
  }

  function cardClass(n) {
    return `node card conf-${treeConf(n.p)} ln-${n.line || (n.gen > 0 ? 'side' : 'none')}${n.isRoot ? ' root' : ''}${n.dup ? ' dup' : ''}${n.p && n.p.quiet ? ' quiet' : ''}`;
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
      bt.textContent = n.dup ? 'Appears more than once in this chart'
        : `${n.relCount} siblings or spouses (turn on Relatives to show them)`;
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
    const { s } = strengthOf(p);
    if (s >= 3) { S('circle', { class: 'n-cdot', cx: right - rw - 4, cy: 20, r: 3.2 }, content); rw += 13; }
    const name = S('text', { class: 'n-cname', x: 16, y: 27 }, content);
    name.textContent = fitName(p, FONT.cname, right - 16 - rw);
    const title = S('title', null, g);
    title.textContent = displayName(p) + (lifespan(p) ? ` · ${lifespan(p)}` : '');
  }

  function drawChip(g, c) {
    g.textContent = '';
    const p = c.p;
    g.setAttribute('class', `node chip conf-${conf(p)} sex-${sexKey(p)}${p.quiet ? ' quiet' : ''}`);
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
  function focusKey() {
    if (state.mode === 'full') return null;   // everyone on equal footing: no dimming
    const k = state.panelMode === 'person' ? state.selectedKey : null;
    return k && k !== 'r' && !(state.chart && k === state.chart.anchor) ? k : null;
  }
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
    if (chart.full) return chart.fullLinks;
    const out = [];
    for (const n of chart.nodes.values()) {
      // a link runs from the older card (a, on the left) to the younger (b, on the right), as in
      // the full tree; the root's brothers and sisters join the parents they share with the root
      for (const p of n.parents) out.push({ a: p.key, b: n.key, kind: 'anc', c: linkConf(n.p, p.id, conf(p.p)), ln: p.line || 'side' });
      for (const ch of n.children) out.push({ a: n.key, b: ch.key, kind: 'desc', c: linkConf(ch.p, n.id, conf(ch.p)), ln: 'none' });
      for (const pk of n.sibOf || []) out.push({ a: pk, b: n.key, kind: 'anc', c: linkConf(n.p, chart.nodes.has(pk) ? chart.nodes.get(pk).id : null, conf(n.p)), ln: 'side' });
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
      } else if (L.kind === 'couple') {
        const x = ca.x + 14;
        d = `M${x},${ca.y + da.h}V${cb.y}`;
      } else {
        let x1 = ca.x + da.w, y1 = ca.y + da.h / 2;
        const cm = L.mid && state.cur.get(L.mid), dm = L.mid && state.dims.get(L.mid);
        if (cm && dm) { y1 = (y1 + cm.y + dm.h / 2) / 2; x1 = Math.max(x1, cm.x + dm.w); }
        d = elbow(x1, y1, cb.x, cb.y + db.h / 2);
      }
      el.setAttribute('d', d);
      const both = fk && inFocus(L.a, fk) && inFocus(L.b, fk);
      const onPath = both && L.kind !== 'chip';
      const cls = `link link-${L.kind} lc-${L.c} ln-${L.ln}${L.far ? ' far' : ''}${onPath ? ' on-path' : ''}${fk && !both ? ' dim' : ''}`;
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
    // Leaving elements mirror entering ones: a relative chip folds back into its card (moving
    // with the card to the card's new place) while it fades, instead of fading where it stood.
    for (const [k, c] of state.cur) {
      if (targets.has(k)) continue;
      from.set(k, { ...c });
      const t = k.indexOf('~');
      const at = t > 0 ? targets.get(k.slice(0, t)) : null;
      to.set(k, at ? { x: at.x, y: at.y, o: 0 } : { ...c, o: 0 });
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
    sizeClusterLabels();
  }
  function setView(v) { state.view = clampView(v); applyView(); }

  // Keep the tree on screen, as the map does (clampMapView). Zooming out stops once the
  // whole tree fits (with the fit margins); panning stops while the tree's box still
  // covers about half the view (at least TREE_KEEP px), so an edge person can still be
  // centred but the tree can't be flung away. A tree smaller than the visible area stays centred on that axis; the room
  // to pan grows smoothly as it gets bigger than the view, so nothing jumps at the edges.
  const TREE_KEEP = 80;
  function viewLimits() {
    const b = contentBounds();
    if (!b) return null;
    const F = fitFrame();
    if (!(F.box.h > 40) || !svg.getBoundingClientRect().width) return null;   // hidden or not laid out
    return { b, F, kLo: Math.min(K_MAX, Math.max(0.02, Math.min(fitK(b, F), 1))) };
  }
  function kRange() { const L = viewLimits(); return [L ? L.kLo : K_MIN, K_MAX]; }
  function clampView(v, L = viewLimits()) {
    if (!L || !isFinite(v.k) || !isFinite(v.x) || !isFinite(v.y)) return v;
    const { b, F } = L;
    const k = clamp(v.k, L.kLo, K_MAX);
    // pos: screen offset of the box's near edge; size: its size on screen; [v0, v1]: the
    // visible span; [p0, p1]: the padded span the fit centres the tree in.
    const axis = (pos, size, v0, v1, p0, p1) => {
      const c = p0 + (p1 - p0 - size) / 2;                       // centred
      const r = Math.max(0, size - (p1 - p0)) * 2;               // room grows with the overflow
      const keep = Math.min(size, Math.max(TREE_KEEP, (v1 - v0) / 2 - 40));
      const lo = Math.max(c - r, v0 + keep - size);
      const hi = Math.min(c + r, v1 - keep);
      return lo > hi ? clamp(c, hi, lo) : clamp(pos, lo, hi);   // (no room: as near the centre as allowed)
    };
    const w = F.box.w, h = F.box.h;
    const L0 = axis(v.x + b.x0 * k, (b.x1 - b.x0) * k, 0, w, F.padX, w - F.padX);
    const T0 = axis(v.y + b.y0 * k, (b.y1 - b.y0) * k, Math.min(topInset(), h / 3), h, F.padTop, h - F.padBottom);
    return { k, x: L0 - b.x0 * k, y: T0 - b.y0 * k };
  }

  function animateView(to, dur = 560) {
    if (REDUCED) dur = 0;
    to = clampView(to);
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
    // phones: only the part above the bottom sheet (where it will settle) is visible
    const st = sheetTop();
    const h = st == null ? r.height : clamp(st - r.top, Math.min(150, r.height), r.height);
    return { w: Math.max(200, w), h, left: r.left, top: r.top };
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
    return { box, padX: narrow ? 12 : 36, padTop: (state.mode === 'fan' ? (narrow ? 56 : 64) : (narrow ? 70 : 88)) + rootChipH(), padBottom: narrow ? 16 : 50 };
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
    if (isCards() && plan.lod !== state.lod) setLod(plan.lod, null);
    const b = state.mode === 'fan' ? plan.b : (contentBounds() || plan.b);
    const F = plan.F;
    // compact names are 20px; at 0.5 they read at 10px. The fan is allowed to go smaller.
    // the full tree fits whole on load (names come back as you zoom in)
    const minK = state.mode === 'full' ? 0.02 : state.mode === 'fan' ? (auto ? 0.5 : 0.3) : (isPhone() ? 0.45 : 0.5);
    const k = clamp(plan.k, minK, K_MAX);
    const to = viewFor(b, k, F);
    if (plan.k < minK) {
      const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
      if (isCards()) {
        const rt = state.targets.get((state.chart && state.chart.anchor) || 'r');
        // too wide: keep the root in the middle (ancestors to its left, descendants to its right)
        if (bw * k > F.box.w - 2 * F.padX && rt) to.x = F.box.w / 2 - (rt.x + rt.w / 2) * k;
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
    state.view = clampView(state.view);
    startAnimation(state.targets);
    applyView();
    applyFocus();
    syncRelBtn();
  }

  function centerOn(key, force = false) {
    const box = stageBox();
    const bottomSheet = sheetTop() != null;
    // above a bottom sheet: the middle of the strip between the toolbar and the sheet
    const cy = bottomSheet ? (topInset() + box.h) / 2 : box.h / 2;
    if (state.mode === 'fan') {
      const el = fanLayer.querySelector(`[data-key="${CSS.escape(key)}"]`);
      if (!el) return;
      const bb = el.getBBox();
      const k = state.view.k, v = state.view;
      const sx = v.x + (bb.x + bb.width / 2) * k, sy = v.y + (bb.y + bb.height / 2) * k;
      if (!force && sx > 40 && sx < box.w - 40 && sy > (bottomSheet ? topInset() + 20 : 70) && sy < box.h - 40) return; // already in view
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
    const sheet = sheetTop() != null;
    const bottom = sheet ? box.h - 8 : box.h - 60;
    const x0 = v.x + t.x * v.k, x1 = v.x + (t.x + t.w) * v.k;
    const y0 = v.y + t.y * v.k, y1 = v.y + (t.y + t.h) * v.k;
    if (x0 < 12 || x1 > box.w - 12 || y0 < (sheet ? topInset() : 70) || y1 > bottom) centerOn(key);
  }

  function zoomAt(factor, sx, sy) {
    stopViewAnim();
    const v = state.view;
    const k = clamp(v.k * factor, ...kRange());
    const wx = (sx - v.x) / v.k, wy = (sy - v.y) / v.k;
    setView({ k, x: sx - wx * k, y: sy - wy * k });
    if (isCards()) {
      const want = lodFor(k);
      if (want !== state.lod) setLod(want, { x: sx, y: sy });
    }
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function updateGenLabels() {
    const box = $('gen-labels');
    const ch = state.chart;
    if (!ch || !isCards()) { box.textContent = ''; return; }
    const gens = new Set();
    for (const n of ch.nodes.values()) gens.add(n.gen);
    const v = state.view;
    const want = [...gens].sort((a, b) => a - b);
    const existing = new Map([...box.children].map((el) => [+el.dataset.gen, el]));
    const W = svg.clientWidth;
    const col = COLW() * v.k;
    const compact = col < 165;
    const tiny = ch.full && col < 72;   // the full tree, zoomed out: "1", "2", … (overview draws its own)
    for (const g of want) {
      let el = existing.get(g);
      if (!el) { el = H('span', { class: 'gen-label', 'data-gen': g }); box.appendChild(el); }
      existing.delete(g);
      const label = tiny ? String(g + 1) : genText(g, compact);
      if (el.textContent !== label) el.textContent = label;
      el.title = genText(g, false);
      const x = v.x + (ch.xOfGen(g) + C.cardW / 2) * v.k;
      el.style.left = x.toFixed(1) + 'px';
      el.style.opacity = x < -80 || x > W + 80 || (ch.full ? col < 22 || isOverview() : col < 60) ? 0 : 1;
    }
    for (const el of existing.values()) el.remove();
  }

  // Clicking a card selects that person and opens the panel; re-rooting is done from the
  // panel's "Open tree" button.
  function openCard(el) {
    select(el.dataset.id, { key: el.dataset.key.includes('~') ? null : el.dataset.key, snap: 'peek' });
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
      const k = clamp(pinch.v.k * d / pinch.d0, ...kRange());
      const wx = (pinch.cx - pinch.v.x) / pinch.v.k, wy = (pinch.cy - pinch.v.y) / pinch.v.k;
      setView({ k, x: cx - wx * k, y: cy - wy * k });
      state.userMoved = true;
      if (isCards()) {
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
        // held at an edge: re-base, so dragging back moves the tree at once
        const v = state.view;
        if (Math.abs(v.x - (drag.v.x + dx)) > 0.5 || Math.abs(v.y - (drag.v.y + dy)) > 0.5) {
          drag.v = { ...v }; drag.x0 = e.clientX; drag.y0 = e.clientY;
        }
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
        const cl = isOverview() && drag.target && drag.target.closest && drag.target.closest('.cl-label[data-cluster]');
        const el = drag.target && drag.target.closest && drag.target.closest('[data-key]');
        if (cl) zoomToCluster(cl.dataset.cluster);
        else if (el) openCard(el);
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
      openCard(el);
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
      const ri = key && !key.includes('~') ? relInfo(id, key) : null;
      const rel = ri ? ri.title : '';
      const { s, n } = strengthOf(p);
      const line = ri ? ri.line : null;
      put(tip, 
        rel ? H('div', { class: 'tip-k', style: line ? `--lc: var(--l-${line})` : null }, rel + (line ? ` · ${lineLabel(line)} line` : '')) : null,
        H('div', { class: 'tip-n' }, displayName(p)),
        str(p.hebrew) ? H('div', { class: 'tip-h', dir: 'rtl', lang: 'he' }, str(p.hebrew)) : null,
        lifespan(p) ? H('div', { class: 'tip-l' }, lifespan(p)) : null,
        placesLine(p) ? H('div', { class: 'tip-p' }, placesLine(p)) : null,
        H('div', { class: 'tip-m' }, `${conf(p)}${n && s ? ` · best record: ${STRENGTH_WORD[s]}` : ''}`),
      );
      tip.hidden = false;
    }
    const pad = 14, tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + tw > window.innerWidth - 8) x = e.clientX - tw - pad;
    if (y + th > window.innerHeight - 8) y = e.clientY - th - pad;
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // ------------------------------------------------------------------ full tree: overview
  // Below OVERVIEW_K the full tree's names would be specks: the cards become plain coloured
  // bars, and each family cluster gets a block with one large label (its commonest surnames)
  // and big generation numbers. Clicking a block zooms into it.
  const OVERVIEW_K = 0.4;
  const isOverview = () => state.mode === 'full' && state.view.k < OVERVIEW_K;
  function renderClusters() {
    clusterLayer.textContent = '';
    const ch = state.chart, m = state.model;
    if (!ch || !ch.full || !ch.clusters) return;
    const blocks = S('g', { class: 'cl-blocks' }, clusterLayer);
    const labels = S('g', { class: 'cl-labels' }, clusterLayer);
    ch.clusters.forEach((cl, i) => {
      if (cl.ids.length < 3) return;
      const count = new Map(), lines = new Map();
      for (const id of cl.ids) {
        const sn = surnameOf(m.byId.get(id));
        if (sn && /^\p{L}/u.test(sn) && !/^unknown$/i.test(sn)) count.set(sn, (count.get(sn) || 0) + 1);
        const ln = homeLine(id);
        if (ln) lines.set(ln, (lines.get(ln) || 0) + 1);
      }
      const names = [...count].sort((a, b) => b[1] - a[1]).filter((x, j) => j === 0 || x[1] >= 2).slice(0, 2).map((x) => x[0]);
      const line = [...lines].sort((a, b) => b[1] - a[1])[0];
      const label = (names.join(' / ') || 'Family') + ` · ${cl.ids.length}`;
      // the block: one tinted strip per generation column the cluster occupies (adjacent
      // columns touch, so the strips read as one shape)
      const pad = 14, half = C.colGap / 2;
      const segs = [...cl.cont].map(([g, e]) => ({ g, lo: e.lo - pad, hi: e.hi + pad })).sort((a, b) => a.g - b.g);
      const g = S('g', { class: `cl ln-${line ? line[0] : 'side'}`, 'data-cluster': i }, blocks);
      for (const sg of segs) S('rect', { class: 'cl-bg', x: ch.xOfGen(sg.g) - half, y: sg.lo, width: COLW(), height: sg.hi - sg.lo, rx: 10 }, g);
      // the label: across the run of adjacent columns, at the height they share, where it can
      // be largest
      let best = null;
      for (let a = 0; a < segs.length; a++) {
        let L = segs[a].lo, Hh = segs[a].hi;
        for (let b = a; b < segs.length; b++) {
          if (b > a && segs[b].g !== segs[b - 1].g + 1) break;
          L = Math.max(L, segs[b].lo); Hh = Math.min(Hh, segs[b].hi);
          if (Hh - L < C.cardH) break;
          const w = (b - a + 1) * COLW();
          const fs = Math.min(w * 0.92 / (label.length * 0.56), (Hh - L) * 0.7);
          if (!best || fs > best.fs) best = { fs, x: ch.xOfGen(segs[a].g) - half, w, y: L, h: Hh - L };
        }
      }
      if (!best) return;
      const box = { x: best.x, y: best.y, w: best.w, h: best.h };
      const x0 = Math.min(...segs.map((sg) => ch.xOfGen(sg.g) - half)), x1 = Math.max(...segs.map((sg) => ch.xOfGen(sg.g) - half + COLW()));
      cl.box = box;
      cl.zoomBox = { x: x0, y: Math.min(...segs.map((sg) => sg.lo)), w: x1 - x0, h: Math.max(...segs.map((sg) => sg.hi)) - Math.min(...segs.map((sg) => sg.lo)) };
      const tg = S('g', { class: `cl-label ln-${line ? line[0] : 'side'}`, 'data-cluster': i }, labels);
      const t = S('text', { x: box.x + box.w / 2, y: box.y + box.h / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, tg);
      t.textContent = label;
      const tt = S('title', null, tg);
      tt.textContent = `${label} people: zoom in`;
      cl.label = t; cl.text = label;
    });
    // generation numbers along the top
    const gl = S('g', { class: 'cl-gens' }, clusterLayer);
    for (let g = 0; g < (ch.gens || 0); g++) {
      const t = S('text', { x: ch.xOfGen(g) + C.cardW / 2, y: -40, 'text-anchor': 'middle' }, gl);
      t.textContent = String(g + 1);
      S('title', null, t).textContent = `Generation ${g + 1}`;
    }
    sizeClusterLabels();
  }
  // Labels keep a constant size on screen (and fit their block); generation numbers too.
  function sizeClusterLabels() {
    const ch = state.chart, k = state.view.k;
    const ov = isOverview();
    svg.classList.toggle('overview', ov);
    if (!ov || !ch || !ch.clusters) return;
    for (const cl of ch.clusters) {
      if (!cl.label) continue;
      const fs = Math.min(17 / k, cl.box.w * 0.92 / (cl.text.length * 0.56), cl.box.h * 0.8);
      cl.label.setAttribute('font-size', fs.toFixed(1));
      cl.label.setAttribute('stroke-width', (4 / k).toFixed(1));
    }
    const gfs = Math.min(15 / k, COLW() * 0.6);
    for (const t of clusterLayer.querySelectorAll('.cl-gens text')) {
      t.setAttribute('font-size', gfs.toFixed(1));
      t.setAttribute('y', (-gfs * 0.9).toFixed(1));
    }
  }
  function zoomToCluster(i) {
    const cl = state.chart && state.chart.clusters && state.chart.clusters[+i];
    if (!cl || !cl.zoomBox) return;
    const F = fitFrame();
    const zb = cl.zoomBox;
    const b = { x0: zb.x, y0: zb.y, x1: zb.x + zb.w, y1: zb.y + zb.h };
    const k = clamp(fitK(b, F), 0.62, 1.1);
    const to = viewFor(b, k, F);
    // a cluster taller than the screen: start at its top
    if ((b.y1 - b.y0) * k > F.box.h - F.padTop - F.padBottom) to.y = F.padTop - b.y0 * k;
    if ((b.x1 - b.x0) * k > F.box.w - 2 * F.padX) to.x = F.padX - b.x0 * k;
    if (state.lod !== lodFor(k)) setLod(lodFor(k), null);
    state.userMoved = true; state.fitAll = false;
    animateView(to);
  }
  // The full tree opens at a readable zoom (compact names about 12px on screen), centred on
  // the selected person, else on the default root's paternal grandfather's generation.
  const READ_K = 0.62;
  function readableFullView(animate = true) {
    if (state.mode !== 'full' || !state.chart) { fitView(animate); return; }
    if (state.lod !== 'compact') setLod('compact', null);
    const h = state.home;
    const anchor = h && (h.nodes.get('r.f.f') || h.nodes.get('r.f') || h.root);
    const id = state.panelMode === 'person' && state.selected && document.body.classList.contains('panel-open') ? state.selected : anchor && anchor.id;
    const t = id && state.targets.get(state.chart.firstKey.get(id));
    if (!t) { fitView(animate); return; }
    const box = stageBox();
    const cy = sheetTop() != null ? (topInset() + box.h) / 2 : (topInset() + box.h) / 2;
    const k = READ_K;
    const to = { k, x: box.w / 2 - (t.x + t.w / 2) * k, y: cy - (t.y + t.h / 2) * k };
    if (animate) animateView(to); else { stopViewAnim(); setView(to); }
    state.userMoved = true; state.fitAll = false;
    syncRelBtn();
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
      if (n.gen < 0 || (n.gen === 0 && !n.isRoot) || n.dup || n.gen >= maxG) continue;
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
    // quadrant names: this root's grandparents (coloured by the default root's lines)
    const fanLines = rerooted() ? computeLines(ch).map((L) => ({ ...L, cls: homeLine(L.node.id) || 'side' })) : state.lines;
    for (const L of fanLines) {
      const idx = LINE_IDS.indexOf(L.id);
      const am = Math.PI - (idx + 0.5) * (Math.PI / 4);
      const [x, y] = fanPt(RM + 14, am);
      const t = S('text', { class: `fan-line ln-${L.cls || L.id}`, x: f2(x), y: f2(y), 'text-anchor': x < -1 ? 'end' : x > 1 ? 'start' : 'middle' }, over);
      t.textContent = L.label;
    }
    state.fanBounds = { x0: -RM - 80, x1: RM + 80, y0: -RM - 28, y1: sideY + 8 };
    applyFocus();
  }

  // ------------------------------------------------------------------ header, overview, lines, log

  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('#home-link');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    history.pushState(null, '', location.pathname + '#view=full');
    location.reload();
  });

  function renderHeader() {
    const d = state.data, meta = (d && d.meta) || {};
    const title = 'The Urbach Family Tree';
    if ($('title').textContent !== title) $('title').textContent = title;
    document.title = title;

    const ch = state.home;
    const dek = $('dek');
    if (ch) {
      const names = state.lines.map((l) => l.label);
      const NUM = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];
      const text = names.length
        ? `${NUM[names.length] || names.length} family ${names.length === 1 ? 'line' : 'lines'} — ${names.join(', ')} — traced through the records.`
        : 'A family traced through the records.';
      if (dek.textContent !== text) dek.textContent = text;
    }

    const status = str(meta.status);   // used only to tell "live" from "done"; never shown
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
        const msg = linkedText(firstSentence(str(latest.text)), { links: latest.links, places: false, inert: true, people: true });
        put(stText,
          H('span', { class: 'st-sep', 'aria-hidden': 'true' }, '·'),
          has ? H('time', { class: 'st-rel', datetime: str(latest.time) }, relTime(latest.time)) : null,
          has ? H('span', { class: 'st-dash' }, ' — ') : null,
          H('span', { class: 'st-msg' }, msg));
        st.title = `Latest research-log entry${has ? ', ' + fmtStamp(t) : ''}:\n${euroDates(str(latest.text))}\n\nClick to open the research log.`;
        if (changed) { st.classList.remove('fresh'); void st.offsetWidth; st.classList.add('fresh'); setTimeout(() => st.classList.remove('fresh'), 3600); }
      } else {
        put(stText, H('span', { class: 'st-msg' }, d ? '' : 'Connecting…'));
        st.title = '';
      }
    }
    const live = state.online !== false && !!d && !/^done/i.test(status);
    st.classList.toggle('live', live);
    st.classList.toggle('offline', state.online === false);
    st.querySelector('.live-word').textContent = state.online === false ? 'Offline' : live ? 'Live' : 'Status';

    // The overall status sentence lives on the "Updated" line now.
    const up = meta.updated;
    const upEl = $('updated');
    upEl.textContent = '';
    // the LIVE line already says how long ago the latest entry was: no second time line then
    const timed = state.online !== false && latest && !isNaN(Date.parse(latest.time));
    put(upEl, up && !timed ? H('span', { class: 'up-time' }, `Updated ${relTime(up)}`) : null);
    upEl.hidden = !up || !!timed;
    $('updated').title = absTime(up);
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

  // The tree of the current root (the drawn one, or built for it on the map):
  // the overview's counts, lines and earliest ancestor are about whoever the tree is drawn from.
  function statChart() {
    const ch = state.chart;
    if (state.mode === 'full') return state.home;
    if (ch && !ch.full) return ch;
    return state.model ? buildChart(state.model, rootId()) : null;
  }
  function chartStats() {
    const ch = statChart(), m = state.model;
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
    // distinct records (data/records.json) cited on the cards
    const recSet = new Set();
    let strong = 0;
    for (const p of m.byId.values()) {
      for (const e of Array.isArray(p.evidence) ? p.evidence : []) {
        if (!e || typeof e !== 'object') continue;
        recSet.add(e.record ? 'r:' + e.record : 'e:' + str(e.url) + str(e.source));
        if ((MATCH_RANK[str(e.match).toLowerCase()] || 0) >= 3) strong++;
      }
    }
    const records = recSet.size;
    return { gens: hi - lo + 1, hi, anc, earliest, records, strong };
  }

  function renderOverview() {
    const ch = statChart(), m = state.model;
    const tiles = $('tiles');
    tiles.textContent = '';
    if (!ch) return;
    const st = chartStats();
    st.ch = ch;
    const nPeople = m.byId.size;
    const nSources = state.records ? new Set(state.records.list.map((r) => str(r.collection)).filter((c) => c && state.records.cols.has(c))).size : m.sources.size;
    const tile = (v, l) => H('div', { class: 'tile' }, H('div', { class: 'v' }, v), H('div', { class: 'l' }, l));
    if (state.mode === 'full' && state.chart && state.chart.full) {
      // no root: the whole family, counted on equal footing
      let first = null;
      for (const p of m.byId.values()) {
        const y = yearOf(lifeObj(p.birth).date);
        if (y && (!first || y < first.y)) first = { y, p };
      }
      put(tiles,
        tile(String(nPeople), 'people'),
        tile(String(state.chart.gens), 'generations'),
        tile(first ? String(first.y) : '—', first
          ? H('span', null, 'earliest birth, ', H('button', { class: 'linkish', type: 'button', onclick: () => select(String(first.p.id), { center: true, push: true }) }, shortName(first.p)))
          : 'earliest birth'),
        tile(String(st.records), H('span', null, 'records cited, from ',
          H('button', { class: 'linkish', type: 'button', onclick: () => openRecordsBySource(), title: 'All records, by collection' }, `${nSources} ${nSources === 1 ? 'collection' : 'collections'}`))));
      renderLines(st);
      return;
    }
    put(tiles, 
      tile(String(nPeople), `people, ${st.anc.size} of them ${givenName(ch.root.p)}’s direct ancestors`),
      tile(String(st.gens), st.hi > 0 ? `generations, back to ${genLabel(st.hi).toLowerCase()}` : 'generations'),
      tile(st.earliest ? String(st.earliest.y) : '—', st.earliest
        ? H('span', null, 'earliest birth, ', H('button', { class: 'linkish', type: 'button', onclick: () => select(st.earliest.n.id, { key: st.earliest.n.key, center: true }) }, shortName(st.earliest.n.p)))
        : 'earliest birth'),
      tile(String(st.records), H('span', null, 'records cited, from ',
        H('button', { class: 'linkish', type: 'button', onclick: () => openRecordsBySource(), title: 'All records, by collection' }, `${nSources} ${nSources === 1 ? 'collection' : 'collections'}`))),
    );
    renderLines(st);
  }

  // How far back each grandparent line goes: one row per line, a square per generation.
  function renderLines(st) {
    const box = $('lines');
    box.textContent = '';
    const ch = st.ch || statChart();
    // the current root's four grandparent lines (coloured by the default root's lines)
    const lines = ch === state.home ? state.lines : computeLines(ch).map((L) => ({ ...L, cls: homeLine(L.node.id) || 'side' }));
    if (!lines.length) { put(box, H('p', { class: 'muted' }, 'No grandparents recorded yet.')); renderLineLegend(); return; }
    const gMax = Math.max(6, st.hi + 1);
    for (const L of lines) {
      const per = new Map(), ids = new Set();
      let deep = 2, earliest = null;
      for (const n of ch.nodes.values()) {
        if (lineOfKey(n.key) !== L.id) continue;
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
        class: 'line-row', type: 'button', 'data-line': L.id, style: `--lc: var(--l-${L.cls || L.id})`,
        title: `Focus on the ${L.label} line`, onclick: () => focusLine(L.id, L),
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
    const on = (id) => state.chart === state.home && fk.startsWith(`r.${id[0]}.${id[1]}`);
    for (const b of box.children) b.setAttribute('aria-pressed', String(on(b.dataset.line)));
    for (const b of document.querySelectorAll('.line-row')) b.classList.toggle('active', on(b.dataset.line));
  }

  function focusLine(id, L0) {
    const L = L0 || state.lines.find((x) => x.id === id);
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
      }, shortName(n.p)));
    }
    const line = ch.nodes.get(fk).line;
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
      // newest first, by time; entries without a time keep their stored order
      .sort((x, y) => ((Date.parse(y.time) || 0) - (Date.parse(x.time) || 0)) || (y.i - x.i));
    $('log-count').textContent = entries.length ? `${entries.length}` : '';
    const list = $('log-list');
    list.textContent = '';
    const keys = new Set();
    for (const e of entries) {
      const k = `${e.i}|${e.time}|${e.text}`;
      keys.add(k);
      const li = H('li', { class: !state.firstLoad && !state.logKeys.has(k) ? 'fresh' : null, 'data-key': k },
        e.time ? H('time', { datetime: str(e.time), title: absTime(e.time) }, relTime(e.time)) : null,
        H('p', null, linkedText(str(e.text), { links: e.links, people: true })));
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
      // scroll only the rail's own body: scrollIntoView would also scroll the page and hide the masthead
      const rb = railEl.querySelector('.rail-body');
      const top = (el) => el.getBoundingClientRect().top - rb.getBoundingClientRect().top + rb.scrollTop;
      rb.scrollTo({ top: top($('log')) - 4, behavior: smooth ? 'smooth' : 'auto' });
      const lt = latestLog();
      const first = (lt && [...$('log-list').children].find((li) => li.dataset.key === lt.key)) || $('log-list').firstElementChild;
      if (first && !first.classList.contains('muted')) {
        if (first !== $('log-list').firstElementChild) {
          const y = top(first), hgt = rb.clientHeight;
          if (y < rb.scrollTop || y + first.offsetHeight > rb.scrollTop + hgt) rb.scrollTo({ top: y - hgt / 3 });
        }
        first.classList.remove('flash');
        void first.offsetWidth;
        first.classList.add('flash');
        setTimeout(() => first.classList.remove('flash'), 1600);
      }
    }), wait);
  }
  // A name in the status line opens that person, a record link that record; anywhere else opens the log.
  $('status').addEventListener('click', (e) => {
    const pl = e.target.closest && e.target.closest('[data-pid]');
    if (pl && state.model && state.model.byId.has(pl.dataset.pid)) { closeRailOnPhone(); select(pl.dataset.pid, { center: true, push: true }); return; }
    const rl = e.target.closest && e.target.closest('[data-rid]');
    if (rl && recordById(rl.dataset.rid)) { closeRailOnPhone(); openRecord(rl.dataset.rid); return; }
    showLog();
  });

  // ------------------------------------------------------------------ side panel

  // Relationship to a tree's root, for a key of that tree (default: state.home).
  function relationLabel(key, ch = state.home) {
    if (!ch || !key) return { title: '', lineage: '' };
    const segs = key.split('.').slice(1);
    if (!segs.length) return { title: 'Root of this tree', lineage: '' };
    const n = ch.nodes.get(key);
    if (!n) return { title: '', lineage: '' };
    if (segs[0][0] === 's') {
      // a brother or sister of the root (r.s<i>), or one of their descendants
      const d = segs.length - 1, sib = ch.nodes.get('r.' + segs[0]) || n, nx = sexKey(n.p);
      const title = !d ? relWord(n.p, 'sib', n.half)
        : (d === 1 ? '' : d === 2 ? 'grand' : d === 3 ? 'great-grand' : `${d - 2}× great-grand`)
          + (nx === 'm' ? 'nephew' : nx === 'f' ? 'niece' : 'nephew or niece');
      const words = [relWord(sib.p, 'sib', sib.half)];
      let k = 'r.' + segs[0];
      for (const s of segs.slice(1)) {
        k += '.' + s;
        const nn = ch.nodes.get(k);
        const x = nn ? sexKey(nn.p) : 'u';
        words.push(x === 'm' ? 'son' : x === 'f' ? 'daughter' : 'child');
      }
      const rn = displayName(ch.root.p).split(/\s+/)[0];
      return { title: title.charAt(0).toUpperCase() + title.slice(1), lineage: d >= 1 ? `${rn}’s ${words.join('’s ')}` : '' };
    }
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

  // (`extra` false: the name alone, no years)
  function personLink(id, extra) {
    const m = state.model;
    const p = m.byId.get(id);
    if (!p) return H('span', { class: 'muted' }, id);
    const ls = extra === false ? '' : lifespan(p);
    return H('span', null,
      H('button', { class: `plink conf-${conf(p)}`, type: 'button', onclick: () => goToPerson(id, { push: false }) }, displayName(p)),
      extra ? H('span', { class: 'plink-years' }, extra) : null,
      ls ? H('span', { class: 'plink-years' }, ls) : null);
  }
  function linkList(items) {
    if (!items.length) return null;
    return H('ul', { class: 'plist' }, items.map((it) => H('li', null, personLink(it.id, it.extra), it.chip || null)));
  }

  // A birth or death value, with one chip: its status, leading to its record (`source_ref`).
  function vitalDD(o, p) {
    o = lifeObj(o);
    const parts = [];
    const date = str(o.date), place = str(o.place);
    if (date) parts.push(H('span', { class: 'v-date' }, date));
    if (place) parts.push(H('span', { class: 'v-place' }, placeText(place)));
    for (const k of Object.keys(o)) {
      if (k === 'date' || k === 'place' || k === 'source_ref' || k === 'status' || k === 'status_why' || o[k] == null || o[k] === '') continue;
      parts.push(H('span', { class: 'sub' }, `${prettyKey(k)}: ${typeof o[k] === 'object' ? JSON.stringify(o[k]) : o[k]}`));
    }
    if (!parts.length) return [H('span', { class: 'muted' }, 'unknown')];
    // a value attested only as existence (no date or place) leans on the records of the identity claim
    const idc = claimOf(p, 'identity');
    const refs = Number.isInteger(o.source_ref) ? [o.source_ref]
      : ['documented', 'corroborated'].includes(statusOf(o.status)) && idc ? idc.evidence : [];
    const chip = p ? factChip(o.status, o.status_why, p, refs) : null;
    // keep the chip on the same line as the place (or the date when there is no place)
    if (chip) {
      const last = parts.findIndex((x) => x.classList && x.classList.contains('v-place'));
      if (last >= 0) parts[last] = H('span', { class: 'v-place' }, placeText(place), ' ', chip);
      else parts.push(' ', chip);
    }
    return parts;
  }
  function prettyKey(k) { return String(k).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()); }

  // Element.append() prints null/undefined as text ("null"), so drop empty children first.
  function put(el, ...kids) { el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== '')); }
  function section(title, ...body) {
    const content = body.flat(Infinity).filter(Boolean);
    if (!content.length) return null;
    return H('section', { class: 'p-section', 'data-sec': title }, H('h3', null, title), ...content);
  }

  // Scroll the panel (or the phone's bottom sheet, expanded first) to a section and flash it.
  function goToSection(name) {
    const body = $('panel-body'), panel = $('panel');
    const sec = [...body.querySelectorAll('[data-sec]')].find((x) => x.dataset.sec === name);
    if (!sec) return;
    const go = () => {
      const top = body.scrollTop + sec.getBoundingClientRect().top - body.getBoundingClientRect().top - 10;
      body.scrollTo({ top, behavior: REDUCED ? 'auto' : 'smooth' });
      sec.classList.remove('flash');
      void sec.offsetWidth;
      sec.classList.add('flash');
      setTimeout(() => sec.classList.remove('flash'), 1700);
    };
    if (isPhone() && !panel.classList.contains('sheet-full')) {
      setSheetSnap('full');
      setTimeout(go, 340);
    } else go();
  }

  // ---- records on a card and in the record view
  // The title opens the record view; ↗ beside it opens the original (or the database, with the
  // search hint shown when there is no direct link).
  // A researcher's note on a record (r.note; r.note_links: [{text, id}] link names to cards).
  function recordNote(r, cls) {
    const t = str(r.note);
    if (!t) return null;
    return H('div', { class: `${cls} rec-note` }, H('span', { class: 'rec-hint-k' }, 'Note: '),
      linkedText(t, { links: Array.isArray(r.note_links) ? r.note_links : null }));
  }
  function recordTitle(r, pid, tag = 'span') {
    const url = str(r.url), safe = /^https?:\/\//i.test(url);
    return H(tag, { class: 'rec-head' },
      H('a', { class: 'rec-title', href: hashFor({ record: r.id }), title: 'Open this record',
        onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); openRecord(r.id); } }, recTitle(r, pid)),
      safe ? H('a', { class: 'rec-ext', href: url, target: '_blank', rel: 'noopener noreferrer',
        title: r.permalink === false ? 'Open the database (no direct link to this record)' : 'Open the original record',
        'aria-label': r.permalink === false ? 'Open the database' : 'Open the original record' }, '↗') : null);
  }
  function recordMeta(r) {
    const nt = (x) => fold(x).replace(/\bakt\b/g, 'act').replace(/\bjewish\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    const t = nt(r.title);
    const bits = [str(r.repository), str(r.reference), str(r.date)].filter((x) => x && !t.includes(nt(x)) && !nt(x).includes(t));
    return bits.length ? H('div', { class: 'rec-meta' }, bits.join(' · ')) : null;
  }
  function recordHint(r) {
    if (r.permalink !== false || !str(r.search_hint)) return null;
    return H('div', { class: 'rec-hint' }, H('span', { class: 'rec-hint-k' }, 'No direct link. Find it: '), str(r.search_hint));
  }
  // The record's scans and crops (thumbnails into the lightbox) and its other links. On a card,
  // a record with many pictures (the Shorashim project) shows only this person's.
  function recordMedia(r, pid, max = 4, skip = null) {
    let imgs = (Array.isArray(r.images) ? r.images : []).map((x) => ({ ...normItem(x), people: x.people, page: x.page, record: r.id })).filter((x) => (x.src || x.link) && !(skip && x.src && skip.has(x.src)));
    if (pid && imgs.length > 8) imgs = imgs.filter((x) => Array.isArray(x.people) && x.people.includes(pid));
    const pics = imgs.filter((it) => it.src);
    const links = imgs.filter((it) => !it.src && it.link);
    const other = Array.isArray(r.other_links) ? r.other_links.filter((u) => /^https?:\/\//i.test(str(u)) && !links.some((l) => l.link === u)) : [];
    if (!pics.length && !links.length && !other.length) return null;
    return H('div', { class: 'ev-media' },
      pics.length ? H('div', { class: 'ev-thumbs' },
        pics.slice(0, max).map((it, i) => thumb(it, () => openLightbox(pics, i), 'ev-thumb')),
        pics.length > max ? H('button', { class: 'ev-more', type: 'button', title: 'Show all', onclick: () => openLightbox(pics, max) }, `+${pics.length - max}`) : null) : null,
      links.map((it) => H('a', { class: 'ev-scanlink', href: it.link, target: '_blank', rel: 'noopener noreferrer', title: it.source || '' },
        H('span', { class: 'ev-scan-glyph', 'aria-hidden': 'true' }), it.caption || 'Original record', H('span', { class: 'ext' }, ' ↗'))),
      other.map((u) => H('a', { class: 'ev-scanlink rec-alt', href: u, target: '_blank', rel: 'noopener noreferrer' },
        H('span', { class: 'ev-scan-glyph', 'aria-hidden': 'true' }), 'Also at ' + (() => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return 'another site'; } })(), H('span', { class: 'ext' }, ' ↗'))));
  }
  // The transcription, given once per record. On a card: the reading(s) that concern this person
  // (a household's other rows, an index's other entries, are in the record view).
  function recordTranscript(r, pid, open = false) {
    const parts = (Array.isArray(r.transcript) ? r.transcript : []).filter((t) => t && str(t.text));
    if (!parts.length) return null;
    const mine = pid ? parts.filter((t) => !Array.isArray(t.people) || t.people.includes(pid)) : parts;
    const show = mine.length ? mine : parts;
    const m = state.model;
    // in the record view, readings are labelled by whose entry they are (when the entries are
    // different people's: a household's rows, the family document's pages) or by where they were read
    const sets = parts.map((t) => new Set(Array.isArray(t.people) ? t.people : []));
    const disjoint = sets.every((a, i) => sets.every((b, j) => i === j || ![...a].some((x) => b.has(x))));
    const who = (t) => (Array.isArray(t.people) && m ? t.people.map((id) => m.byId.get(id)).filter(Boolean).map(shortName).join(', ') : '');
    const label = r.kind === 'Shorashim' ? 'What the family document says' : 'Transcript';
    const more = pid && show.length < parts.length ? parts.length - show.length : 0;
    const rows = show.map((t) => H('div', { class: 'ev-data' },
      !pid && parts.length > 1 && disjoint && who(t) ? H('span', { class: 'rec-tr-who' }, who(t) + (Array.isArray(t.pages) && t.pages.length ? ` (p. ${t.pages.join(', ')})` : '') + ': ') : null,
      str(t.via) ? H('span', { class: 'rec-tr-who' }, (pid ? '' : 'Read in ') + t.via + ': ') : null,
      linkedText(str(t.text))));
    if (open) return H('div', { class: 'rec-tr rec-tr-open' }, rows);
    return H('details', { class: 'rec-tr' },
      H('summary', null, label),
      rows,
      more ? H('button', { class: 'linkish rec-tr-more', type: 'button', onclick: () => openRecord(r.id) }, `${more} more ${more === 1 ? 'entry' : 'entries'} in this record →`) : null);
  }
  // What a record shows about one person: the match (bars), the claim and the reasoning.
  function recordAbout(evs, cls = 'rec-about') {
    return evs.map(({ e }) => {
      const match = str(e.match).toLowerCase();
      const s = MATCH_RANK[match] || 0;
      if (!str(e.claim) && !str(e.reason) && !match) return null;
      return H('div', { class: cls },
        match ? H('span', { class: `ev-match ev-m-${match}`, title: `Match: ${match}` },
          H('span', { class: 'ev-bars', 'aria-hidden': 'true' }, [0, 1, 2].map((i) => H('i', { class: i < s ? 'on' : '' }))), match) : null,
        str(e.claim) ? H('div', { class: 'ev-claim' }, linkedText(str(e.claim))) : null,
        str(e.reason) ? H('div', { class: 'ev-reason' }, linkedText(str(e.reason))) : null);
    });
  }
  // "Also in this record": the other people's cards.
  function recordAlso(r, pid, max = 8) {
    const m = state.model;
    const ppl = (Array.isArray(r.people) ? r.people : []).filter((x) => x && x.id !== pid && m && m.byId.has(String(x.id)));
    if (!ppl.length) return null;
    const chip = (x) => H('button', { class: 'rec-chip', type: 'button', title: `Open ${displayName(m.byId.get(String(x.id)))}`,
      onclick: () => goToPerson(String(x.id), { push: true }) }, shortName(m.byId.get(String(x.id))),
      x.role && x.role !== 'mentioned' && x.role !== 'described' && x.role !== 'listed' ? H('span', { class: 'rec-chip-role' }, ' · ' + x.role) : null);
    return H('div', { class: 'rec-also' }, H('span', { class: 'rec-also-k' }, 'Also in this record:'),
      ppl.slice(0, max).map(chip),
      ppl.length > max ? H('button', { class: 'rec-chip rec-chip-more', type: 'button', onclick: () => openRecord(r.id) }, `+${ppl.length - max} more`) : null);
  }
  // The card's Records section: each record once, strongest match first, then by date.
  function recordsFor(p) {
    const list = personRecords(p);
    if (!list.length) return null;
    const pid = String(p.id);
    const shown = new Set(photosOf(p).map((it) => it.src));
    return H('ol', { class: 'evidence records' }, list.map(({ rec: r, evs, s, filed }) => {
      const match = ['', 'weak', 'likely', 'strong'][s] || 'unrated';
      const victims = filed ? (Array.isArray(r.people) ? r.people : []).filter((x) => x && String(x.id) !== pid && x.role !== 'filed the testimony' && state.model.byId.has(String(x.id))) : [];
      return H('li', { class: `ev rec ev-${match}`, 'data-rec': r.id },
        recordTitle(r, pid, 'div'),
        recordMeta(r),
        filed && !(str(r.submitter.relation) === 'self' && !victims.length) ? (() => { const gave = str(r.submitter.verb) === 'gave'; const verb = gave ? 'gave' : 'filed';
          return H('div', { class: 'rec-about rec-filed-by' }, sexKey(p) === 'f' ? `She ${verb} this testimony` : sexKey(p) === 'm' ? `He ${verb} this testimony` : `${gave ? 'Gave' : 'Filed'} this testimony`,
          victims.length ? [gave ? '; it names ' : ' for ', victims.map((x, i) => [i ? ', ' : '', personLink(String(x.id), false)])] : null,
          !gave && str(r.submitter.relation) && str(r.submitter.relation) !== 'self' ? ` (as ${str(r.submitter.relation)})` : null, '.'); })() : null,
        recordNote(r, 'rec-hint'),
        recordHint(r),
        recordMedia(r, pid, 4, shown),
        recordTranscript(r, pid),
        recordAbout(evs),
        recordAlso(r, pid));
    }));
  }
  // The pictures of a person that belong to none of their records (portraits, photos, documents
  // not cited as evidence).
  // Photographs of the person (portraits, family and wedding pictures), not documents.
  const DOC_RE = /\b(map|identity|id card|card|certificate|document|primer|pages?|letter|passport|diploma|stamp|cover|form|list|register|newspaper|clipping|notice|gravestone|headstone|grave|tombstone|record|scan|book|plaque|memorial|testimony|visa|trowel|candlesticks?|poster)\b/i;
  function isPhoto(it) {
    if (!it || !it.src) return false;
    const c = str(it.caption);
    if (/media\/shorashim\//.test(it.src)) return /\b(photograph|photo)\b|\bas a young man\b/i.test(c) && !/\b(map|primer|visa|identity card \(|trowel|candlesticks?|poster)\b/i.test(c) || !DOC_RE.test(c.replace(/\(Shorashim p[^)]*\)/g, ''));
    return /\b(portrait|photograph|photo of)\b/i.test(c) && !DOC_RE.test(c);
  }
  function photosOf(p) {
    const seen = new Set();
    return mediaFor(String(p.id)).images.filter((it) => isPhoto(it) && !seen.has(it.src) && seen.add(it.src));
  }
  function looseImages(p) {
    const inRec = new Set(photosOf(p).map((it) => it.src));
    for (const { rec } of personRecords(p)) for (const x of Array.isArray(rec.images) ? rec.images : []) inRec.add(str(x.src) || str(x.link));
    return mediaFor(String(p.id)).images.filter((it) => !inRec.has(it.src || it.link));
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

  function galleryFor(id, list) {
    const images = list || mediaFor(id).images;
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

  const lb = { el: null, items: [], i: 0, z: { s: 1, tx: 0, ty: 0 }, pinched: false };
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
    const zb = (cls, label, txt, fn) => H('button', { class: `lb-zb ${cls}`, type: 'button', 'aria-label': label, title: label, onclick: (e) => { e.stopPropagation(); fn(); } }, txt);
    const zout = zb('lb-zout', 'Zoom out', '−', () => lbZoomBy(1 / 1.6));
    const zreset = zb('lb-zreset', 'Reset zoom', '1:1', () => lbZoomTo(1, null, true));
    const zin = zb('lb-zin', 'Zoom in', '+', () => lbZoomBy(1.6));
    const zoom = H('div', { class: 'lb-zoom', role: 'group', 'aria-label': 'Zoom' }, zout, zreset, zin);
    const frame = H('div', { class: 'lb-frame' }, img, fail);
    const figure = H('figure', { class: 'lb-figure' }, frame,
      H('figcaption', { class: 'lb-meta', onclick: (e) => e.stopPropagation() }, cap, src, H('div', { class: 'lb-row' }, count, open)));
    const el = H('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Document viewer', hidden: true },
      figure, prev, next, zoom, close);
    el.addEventListener('click', () => { if (Date.now() - (el._swiped || 0) > 400) closeLightbox(); });
    img.addEventListener('error', () => { if (img.getAttribute('src')) el.classList.add('failed'); });
    img.addEventListener('load', () => el.classList.remove('failed'));
    img.addEventListener('click', (e) => e.stopPropagation());
    // touch: swipe sideways to step, swipe down to close (only while not zoomed)
    let t0 = null;
    el.addEventListener('touchstart', (e) => { t0 = e.touches.length === 1 && lb.z.s <= 1.001 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
    el.addEventListener('touchmove', (e) => { if (e.touches.length > 1) t0 = null; }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (!t0 || lb.z.s > 1.001 || lb.pinched) { t0 = null; return; }
      const t = e.changedTouches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y;
      t0 = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) { el._swiped = Date.now(); stepLightbox(dx < 0 ? 1 : -1); }
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4) { el._swiped = Date.now(); closeLightbox(); }
    }, { passive: true });
    // zoom: wheel and click (mouse), pinch and double-tap (touch); drag pans when zoomed
    el.addEventListener('wheel', (e) => {
      if (el.classList.contains('failed')) return;
      e.preventDefault();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16; else if (e.deltaMode === 2) dy *= 400;
      dy = clamp(dy, -120, 120);
      lbZoomTo(lb.z.s * Math.exp(-dy * (e.ctrlKey ? 0.012 : 0.003)), { x: e.clientX, y: e.clientY });
    }, { passive: false });
    // Mouse and other fine pointers: a single click toggles zoom (see `end`), so double-click does nothing.
    frame.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); });
    el.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); });
    frame.addEventListener('click', (e) => e.stopPropagation());
    const ptrs = new Map();
    let g = null, lastTap = null;   // g: the gesture in progress
    const finePtr = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : null;
    const mouseLike = (e) => e.pointerType === 'mouse' || (e.pointerType !== 'touch' && !!(finePtr && finePtr.matches));
    const start = () => {
      const z = lb.z, base = lbBase();
      if (ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()];
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        g = { pinch: true, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: z.s, base, u: (mx - base.left - z.tx) / z.s, v: (my - base.top - z.ty) / z.s, moved: true };
        lb.pinched = true;
      } else {
        const [a] = [...ptrs.values()];
        g = { pinch: false, x0: a.x, y0: a.y, tx0: z.tx, ty0: z.ty, moved: g ? g.moved : false };
      }
    };
    frame.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (el.classList.contains('failed')) return;
      if (ptrs.size === 0) { g = null; lb.pinched = false; }
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { frame.setPointerCapture(e.pointerId); } catch (_) {}
      img.style.transition = 'none';
      start();
    });
    frame.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId) || !g) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (g.pinch && ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()];
        const sNew = clamp(g.s0 * (Math.hypot(a.x - b.x, a.y - b.y) || 1) / g.d0, 1, LB_MAX);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        lbSet({ s: sNew, tx: mx - g.base.left - sNew * g.u, ty: my - g.base.top - sNew * g.v });
        return;
      }
      const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      if (!g.moved && Math.hypot(dx, dy) > (mouseLike(e) ? 5 : 8)) g.moved = true;
      if (g.moved && lb.z.s > 1.001) {
        lbSet({ s: lb.z.s, tx: g.tx0 + dx, ty: g.ty0 + dy });
        el.classList.add('panning');
      }
    });
    const end = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      el.classList.remove('panning');
      if (g && g.moved) el._swiped = Date.now();   // no close-on-click after a pan or pinch
      if (ptrs.size > 0) { start(); return; }     // pinch -> one finger: keep panning from here
      const wasTap = g && !g.moved && !lb.pinched && e.type === 'pointerup';
      g = null;
      if (wasTap && mouseLike(e)) { el._swiped = Date.now(); lbToggleZoom(e.clientX, e.clientY); }
      else if (wasTap) {
        const now = Date.now();
        if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
          lastTap = null; el._swiped = now; lbToggleZoom(e.clientX, e.clientY);
        } else lastTap = { t: now, x: e.clientX, y: e.clientY };
      }
    };
    frame.addEventListener('pointerup', end);
    frame.addEventListener('pointercancel', end);
    document.body.appendChild(el);
    lb.el = el; lb.parts = { img, frame, cap, src, open, count, prev, next, close, zout, zin, zreset };
  }

  // ---- lightbox zoom. The image is transformed by translate(tx, ty) scale(s) about its
  // top-left corner; panning is clamped so an image smaller than the screen stays wholly
  // on it, and a bigger one always covers it (no dragging it off).
  const LB_MAX = 5;
  // The image's untransformed box: the frame around it, which the transform doesn't move
  // (reading the image itself would catch a zoom animation half-way).
  function lbBase() { const r = lb.parts.frame.getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; }
  function lbClamp(z) {
    const B = lbBase(), bw = B.w, bh = B.h, bl = B.left, bt = B.top;
    const vw = window.innerWidth, vh = window.innerHeight;
    const s = clamp(z.s, 1, LB_MAX);
    const ax = (t, b0, size, view) => {
      const w = size * s, lo = Math.min(0, view - w), hi = Math.max(0, view - w);
      return clamp(b0 + t, lo, hi) - b0;
    };
    if (s <= 1.001) return { s: 1, tx: 0, ty: 0 };
    return { s, tx: ax(z.tx, bl, bw, vw), ty: ax(z.ty, bt, bh, vh) };
  }
  function lbSet(z, animate = false) {
    if (!lb.parts) return;
    z = lbClamp(z);
    lb.z = z;
    const img = lb.parts.img;
    img.style.transition = animate && !REDUCED ? 'transform 0.22s cubic-bezier(.2,.7,.2,1)' : 'none';
    img.style.transform = z.s <= 1.001 ? '' : `translate(${z.tx.toFixed(1)}px, ${z.ty.toFixed(1)}px) scale(${z.s.toFixed(4)})`;
    const zoomed = z.s > 1.001;
    lb.el.classList.toggle('zoomed', zoomed);
    lb.parts.zout.disabled = lb.parts.zreset.disabled = !zoomed;
    lb.parts.zin.disabled = z.s >= LB_MAX - 0.001;
  }
  // Zoom to scale s, keeping the screen point p (default: the image's centre on screen) still.
  function lbZoomTo(s, p, animate = false) {
    if (!lb.parts || lb.el.classList.contains('failed')) return;
    const B = lbBase(), z = lb.z;
    s = clamp(s, 1, LB_MAX);
    const bl = B.left, bt = B.top;
    // default anchor: the middle of the screen, or the nearest point of the (zoomed) image
    if (!p) p = { x: clamp(window.innerWidth / 2, bl + z.tx, bl + z.tx + B.w * z.s), y: clamp(window.innerHeight / 2, bt + z.ty, bt + z.ty + B.h * z.s) };
    const u = (p.x - bl - z.tx) / z.s, v = (p.y - bt - z.ty) / z.s;
    lbSet({ s, tx: p.x - bl - s * u, ty: p.y - bt - s * v }, animate);
  }
  function lbZoomBy(f) { lbZoomTo(lb.z.s * f, null, true); }
  function lbToggleZoom(x, y) { if (lb.z.s > 1.05) lbZoomTo(1, null, true); else lbZoomTo(2.5, { x, y }, true); }
  function lbResetZoom() { lb.z = { s: 1, tx: 0, ty: 0 }; if (lb.parts) lbSet(lb.z); }
  function showLightboxItem() {
    const it = lb.items[lb.i]; const q = lb.parts;
    lbResetZoom();
    lb.el.classList.remove('failed');
    if (isRemote(it.src)) q.img.setAttribute('referrerpolicy', 'no-referrer'); else q.img.removeAttribute('referrerpolicy');
    q.img.src = it.src; q.img.alt = it.caption || '';
    q.cap.textContent = euroDates(it.caption || '');
    q.src.textContent = euroDates(it.source || it.credit || '');
    // a record's picture links to its record card on this site (which holds the original's link)
    const rec0 = it.record && recordById(it.record);
    // on that record's own card, the viewer offers the original instead
    const rec = rec0 && !(state.panelMode === 'record' && state.recordSel === rec0.id && $('panel').getAttribute('aria-hidden') === 'false') ? rec0 : null;
    if (rec) {
      q.open.href = '#' + hashFor({ record: rec.id }).replace(/^#/, '');
      q.open.removeAttribute('target');
      q.open.textContent = 'View record →';
      q.open.onclick = (e) => { if (!plainClick(e)) return; e.preventDefault(); e.stopPropagation(); goRecordFromLightbox(rec.id); };
      q.cap.classList.add('lb-cap-link');
      q.cap.onclick = (e) => { e.stopPropagation(); goRecordFromLightbox(rec.id); };
    } else {
      q.open.href = it.link || it.src;
      q.open.setAttribute('target', '_blank');
      q.open.textContent = it.link && it.link !== it.src ? 'Open original record ↗' : 'Open image ↗';
      q.open.onclick = null;
      q.cap.classList.remove('lb-cap-link');
      q.cap.onclick = null;
    }
    const many = lb.items.length > 1;
    q.count.textContent = many ? `${lb.i + 1} / ${lb.items.length}` : '';
    q.prev.hidden = q.next.hidden = !many;
  }
  // Leave the viewer for a record card: close it (which goes Back), then open the record once
  // that Back has landed, so Back from the record returns to the page under the viewer.
  function goRecordFromLightbox(id) {
    const wasPushed = lb.pushed && history.state && history.state.lb;
    closeLightbox();
    if (wasPushed) {
      const go = () => { window.removeEventListener('popstate', go); setTimeout(() => openRecord(id), 0); };
      window.addEventListener('popstate', go);
      setTimeout(() => { if (state.recordSel !== id) { window.removeEventListener('popstate', go); openRecord(id); } }, 600);
    } else openRecord(id);
  }
  // Picture mode is a history entry: opening pushes `&img=<key>` onto the address, stepping
  // between pictures rewrites it in place, and Back (or ×, Escape, swipe down) closes it.
  // The key resolves again on reload or from a shared link: on a person's card, `img=N` is
  // the Nth picture of their portrait + gallery and `img=tK` the image of their event K; on
  // the Highlights page, `img=N` is the page's Nth picture. The entry's state also keeps the
  // exact list the viewer was opened with (e.g. one record's scans), so Forward restores it.
  function personPics(id) {
    const { portrait, images } = mediaFor(id);
    const out = [];
    for (const it of [portrait, ...images]) if (it && it.src && !out.some((x) => x.src === it.src)) out.push(it);
    return out;
  }
  function lbKeyFor(it) {
    if (!it || !it.src) return null;
    if (state.hl) {
      const k = highlightPics().findIndex((x) => x.src === it.src);
      return k >= 0 ? String(k + 1) : null;
    }
    if (state.panelMode !== 'person' || !state.selected) return null;
    const k = personPics(state.selected).findIndex((x) => x.src === it.src);
    if (k >= 0) return String(k + 1);
    const p = state.model && state.model.byId.get(state.selected);
    const evs = p && Array.isArray(p.events) ? p.events : [];
    const t = evs.findIndex((e) => e && typeof e === 'object' && str(e.image) === it.src);
    return t >= 0 ? 't' + t : null;
  }
  // The pictures an address (and its history state) names: { items, i } or null.
  function lbResolve(hp, hs) {
    const saved = hs && hs.lb;
    if (saved && Array.isArray(saved.items) && saved.items.length && saved.items.every((x) => x && typeof x.src === 'string')) {
      return { items: saved.items, i: Math.max(0, Math.min(saved.i | 0, saved.items.length - 1)) };
    }
    const key = hp.img;
    if (!key) return null;
    const n = /^\d+$/.test(key) ? parseInt(key, 10) - 1 : -1;
    if (hp.view === 'highlights' && !hp.person) { const pics = highlightPics(); return n >= 0 && n < pics.length ? { items: pics, i: n } : null; }
    const pid = hp.person;
    if (!pid || !state.model || !state.model.byId.has(pid)) return null;
    const t = /^t(\d+)$/.exec(key);
    if (t) {
      const p = state.model.byId.get(pid);
      const e = Array.isArray(p.events) ? p.events[+t[1]] : null;
      return e && typeof e === 'object' && str(e.image) ? { items: [{ src: str(e.image), caption: str(e.image_caption), link: str(e.link) }], i: 0 } : null;
    }
    const pics = personPics(pid);
    return n >= 0 && n < pics.length ? { items: pics, i: n } : null;
  }
  const lbHash = (key) => (location.hash || hashFor({})).replace(/&img=[^&]*/g, '') + (key ? '&img=' + encodeURIComponent(key) : '');
  // Write the viewer's entry: push a new one on opening, rewrite it in place when stepping.
  function lbWriteEntry(push) {
    const it = lb.items[lb.i];
    const base = { ...(history.state || {}) };
    const url = lbHash(lbKeyFor(it));
    try { history[push ? 'pushState' : 'replaceState']({ ...base, lb: { items: lb.items, i: lb.i } }, '', url); }
    catch (_) { history[push ? 'pushState' : 'replaceState']({ ...base, lb: { i: lb.i } }, '', url); }
    lb.pushed = true;
  }
  function openLightbox(items, i = 0, opts = {}) {
    if (!items || !items.length) return;
    if (!lb.el) buildLightbox();
    lb.items = items; lb.i = Math.max(0, Math.min(i, items.length - 1));
    if (!opts.fromHistory || !lightboxOpen()) lb.last = document.activeElement;
    showLightboxItem();
    lb.el.hidden = false;
    requestAnimationFrame(() => lb.el.classList.add('open'));
    lb.parts.close.focus({ preventScroll: true });
    if (opts.fromHistory) lb.pushed = true;     // the current entry is the viewer's
    else lbWriteEntry(true);
  }
  // Closing from the viewer goes Back, so the address loses `img=` and Forward reopens it;
  // the popstate that follows is expected and leaves the card as it is.
  function closeLightbox(opts = {}) {
    if (!lb.el || lb.el.hidden) return;
    lb.el.classList.remove('open');
    lbResetZoom();
    lb.el.hidden = true;
    lb.parts.img.removeAttribute('src');
    if (lb.last && lb.last.focus) lb.last.focus({ preventScroll: true });
    const ours = lb.pushed && history.state && history.state.lb;
    lb.pushed = false;
    if (opts.fromHistory) return;
    if (ours) { lb.expectPop = true; history.back(); }
    else if (/&img=/.test(location.hash)) {
      const { lb: _drop, ...rest } = history.state || {};
      history.replaceState(rest, '', lbHash(null));
    }
  }
  function stepLightbox(d) {
    if (lb.items.length < 2) return;
    lb.i = (lb.i + d + lb.items.length) % lb.items.length;
    showLightboxItem();
    if (lb.pushed) lbWriteEntry(false);
  }
  const lightboxOpen = () => !!(lb.el && !lb.el.hidden);

  // A fact's one chip (timeline events, birth and death, father/mother/spouse/identity claims):
  // labelled with its status, and leading to its records. `refs` are indexes into p.evidence (an
  // event's `source_ref`, a claim's `evidence`). A fact with records but no status reads 'Record'
  // (or 'Family account' when its only record is the family document).
  function timelineRefs(e, p) {
    const chip = factChip(e.status, e.status_why, p, Number.isInteger(e.source_ref) ? [e.source_ref] : []);
    return chip ? H('span', { class: 't-refs' }, chip) : null;
  }
  const finePointer = () => !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  // The reason shows as a tooltip. With one record, a mouse click opens the record; otherwise
  // (several records, or touch) a click opens a small note under the fact: the status, its reason
  // and the records, each opening the record view.
  function factChip(status, why, p, refs, opts = {}) {
    const recs = recordsOf(p, refs);
    let s = statusOf(status);
    if (!s && !recs.length) return null;
    if (!s) s = recs.some((r) => r.kind !== 'Shorashim') ? 'documented' : 'reported';
    why = str(why);
    const label = STATUS[s];
    const tipText = (why ? `${label}: ${why}` : label) + (recs.length === 1 ? ` — click for the record: ${recs[0].title}` : recs.length ? ` — click for the ${recs.length} records` : '');
    const cls = `st st-${s}${recs.length ? ' st-rec' : ''}${opts.cls ? ' ' + opts.cls : ''}`;
    if (!why && !recs.length) return H('span', { class: cls, title: tipText }, opts.icon || null, opts.text || label);
    const chip = H('button', { class: cls, type: 'button', title: tipText, 'aria-expanded': 'false',
      'aria-label': `${opts.aria ? opts.aria + ': ' : ''}${label}${why ? '. ' + why : ''}${recs.length ? `. ${recs.length === 1 ? 'Record' : 'Records'}: ${recs.map((r) => r.title).join('; ')}` : ''}` },
      opts.icon || null, opts.text || label);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      if (recs.length === 1 && finePointer()) { openRecord(recs[0].id); return; }
      toggleWhy(chip, label, why, recs, p);
    });
    return chip;
  }
  const statusChip = (status, why, p, evidence, opts) => factChip(status, why, p, evidence, opts);
  // Open or close a chip's note: inside the fact's row (dd / li), or after the pill row.
  function toggleWhy(chip, label, why, recs, p) {
    if (chip._why && chip._why.isConnected) {
      chip._why.remove(); chip._why = null; chip.setAttribute('aria-expanded', 'false'); return;
    }
    const pid = p ? String(p.id) : null;
    const box = H('div', { class: 'st-why', role: 'note' },
      H('span', { class: 'st-why-label' }, label + '.'), why ? ' ' + why : '',
      recs.length ? H('span', { class: 'st-why-ev' }, recs.map((r) =>
        H('a', { class: 't-src', href: hashFor({ record: r.id }), title: 'Open this record',
          onclick: (e2) => { e2.stopPropagation(); if (!plainClick(e2)) return; e2.preventDefault(); openRecord(r.id); } }, recTitle(r, pid), ' →'))) : null);
    const pills = chip.closest('.p-pills');
    if (pills) pills.after(box);
    else (chip.closest('.timeline li > div, dd li, dd') || chip.parentNode).appendChild(box);
    chip._why = box;
    chip.setAttribute('aria-expanded', 'true');
  }
  // A claim ({status, why, evidence}) as a chip.
  function claimChip(c, p, aria) { return c ? factChip(c.status, c.why, p, c.evidence, { aria }) : null; }
  // Does this card carry any status at all? (Decides whether the legend appears.)
  function hasStatuses(p, m) {
    if (statusOf(lifeObj(p.birth).status) || statusOf(lifeObj(p.death).status)) return true;
    if (Array.isArray(p.events) && p.events.some((e) => e && typeof e === 'object' && statusOf(e.status))) return true;
    if (['father', 'mother', 'spouse', 'identity'].some((r) => claimOf(p, r))) return true;
    return spousesOf(m, String(p.id)).some((sid) => spouseClaimOf(p, sid, m));
  }
  function statusLegend() {
    return H('div', { class: 'st-legend' },
      H('span', { class: 'st-legend-q' }, 'How sure are we?'),
      Object.keys(STATUS).map((k) => H('span', { class: `st st-${k}`, title: k === 'corroborated' ? 'Double frame: confirmed by several independent records' : k === 'documented' ? 'Stated in a record' : null }, STATUS[k])));
  }
  // Scroll the card to the record that holds one of its evidence items (an index into
  // p.evidence, as Highlights links name them) and flash it.
  function goToEvidence(i) {
    const p = state.model && state.selected ? state.model.byId.get(state.selected) : null;
    const r = p ? recOfEv(p, i) : null;
    goToRecordItem(r ? r.id : null);
  }
  function goToRecordItem(rid) {
    const body = $('panel-body'), panel = $('panel');
    const card = rid ? body.querySelector(`.records li[data-rec="${CSS.escape(rid)}"]`) : null;
    if (!card) { goToSection('Records'); return; }
    const go = () => {
      const top = body.scrollTop + card.getBoundingClientRect().top - body.getBoundingClientRect().top - 10;
      body.scrollTo({ top, behavior: REDUCED ? 'auto' : 'smooth' });
      card.classList.remove('flash');
      void card.offsetWidth;
      card.classList.add('flash');
      setTimeout(() => card.classList.remove('flash'), 1700);
    };
    if (isPhone() && !panel.classList.contains('sheet-full')) {
      setSheetSnap('full');
      setTimeout(go, 340);
    } else go();
  }

  function timelineFor(p) {
    const items = [];
    const evs = Array.isArray(p.events) ? p.events.filter((e) => e && typeof e === 'object') : [];
    const b = lifeObj(p.birth), d = lifeObj(p.death);
    // A birth or death event fills in what it lacks from the vital record (and vice versa),
    // its source included (the record's `source_ref`, as events have).
    const vital = (t, rec) => {
      const ev = evs.find((e) => str(e.type).toLowerCase() === t);
      const st = statusOf(ev && ev.status) ? { status: ev.status, status_why: ev.status_why } : { status: rec.status, status_why: rec.status_why };
      if (ev) return { ...ev, date: str(ev.date) || rec.date, place: str(ev.place) || rec.place, source_ref: Number.isInteger(ev.source_ref) ? ev.source_ref : rec.source_ref, ...st, _ev: ev };
      return rec.date || rec.place ? { date: rec.date, place: rec.place, type: t, text: '', source_ref: rec.source_ref, ...st } : null;
    };
    const vb = vital('birth', b), vd = p.death != null ? vital('death', d) : null;
    if (vb) items.push(vb);
    for (const e of evs) if (e !== (vb && vb._ev) && e !== (vd && vd._ev)) items.push({ ...e });
    if (vd) items.push(vd);
    // Order by the loose dates ("before 1916", "c. 1930", "1916–1930", "1914-05"); birth
    // first and death last when undated; other undated events go under their own heading.
    items.forEach((e, i) => {
      e._i = i;
      const t = str(e.type).toLowerCase();
      e._k = dateKey(e.date) ?? (t === 'birth' ? -1e9 : t === 'death' ? 1e9 - 1 : null);
    });
    const dated = items.filter((e) => e._k != null).sort((a, z) => a._k - z._k || a._i - z._i);
    const undated = items.filter((e) => e._k == null);
    if (!items.length) return null;
    const row = (e) => H('li', null,
      H('span', { class: 't-year' }, shortDate(e.date) || '—'),
      H('div', null,
        e.type ? H('span', { class: 't-type' }, (str(e.type).toLowerCase() === 'death' &&
          /murder|killed|kamianets|kamenets|kamieniec|auschwitz|ghetto|shoah|holocaust|execut|kivegzes/.test(fold(`${str(e.place)} ${str(e.text)}`))) ? 'murdered' : str(e.type)) : null,
        str(e.text) ? H('span', { class: 't-text' }, linkedText(str(e.text))) : null,
        timelineRefs(e, p),
        str(e.place) ? H('span', { class: 't-place' }, placeText(e.place)) : null,
        str(e.date) && str(e.date) !== shortDate(e.date) ? H('span', { class: 't-place' }, str(e.date)) : null,
        str(e.image) ? H('button', { class: 't-thumb', type: 'button', title: str(e.image_caption) || 'Open document',
          onclick: () => { const rr = Number.isInteger(e.source_ref) ? recOfEv(p, e.source_ref) : null; openLightbox([{ src: str(e.image), caption: str(e.image_caption), link: str(e.link), record: rr ? rr.id : '' }], 0); } },
          H('img', { src: str(e.image), alt: str(e.image_caption) || '', loading: 'lazy' })) : null));
    return H('ol', { class: 'timeline' }, dated.map(row),
      undated.length ? H('li', { class: 't-sub', 'aria-hidden': 'true' }, 'Undated') : null,
      undated.map(row));
  }

  // The card's way to the other views: "Open tree" (the tree drawn from this person; left out
  // when it is already on screen) and "Open map" (their places and journey; left out on the
  // map, and for someone with no mapped places).
  function navPills(id) {
    const ico = (d) => { const s = S('svg', { viewBox: '0 0 12 12', class: 'pill-ico', 'aria-hidden': 'true' }); S('path', { d }, s); return s; };
    const pidx = placeIndex();
    const mapped = !!(pidx && (pidx.byPerson.get(id) || []).length);
    return [
      id === rootId() && (state.mode === 'tree' || state.mode === 'fan') && !state.hl ? null
        : H('button', { type: 'button', class: 'pill pill-root', title: 'Open the tree drawn from this person: their ancestors, brothers and sisters, spouses and descendants',
          onclick: () => viewTreeOf(id) }, ico('M1.5 4.5h3v3h-3zM7.5 1.5h3v3h-3zM7.5 7.5h3v3h-3zM4.5 6H6M6 3v6M6 3h1.5M6 9h1.5'), 'Open tree'),
      !mapped || (state.mode === 'map' && !state.hl) ? null
        : H('button', { type: 'button', class: 'pill pill-map', title: 'Show their places and journey on the map', onclick: () => showOnMap(id) }, H('i', { 'aria-hidden': 'true' }), 'Open map'),
    ].filter(Boolean);
  }
  function syncNavPills() {
    const box = document.querySelector('#panel-body .p-pills');
    if (!box || state.panelMode !== 'person' || !state.selected) return;
    for (const el of box.querySelectorAll('.pill-root, .pill-map')) el.remove();
    const fresh = box.querySelector('.fresh-pill');
    for (const el of navPills(state.selected)) box.insertBefore(el, fresh);
  }

  // Where to show a person in the tree views: the tree (or fan) of the current root if it has
  // their card, else the default root's, else the tree of a near relative that has them.
  function planFor(id) {
    const m = state.model;
    const last = localStorage.getItem('tree.mode');
    const tm = state.mode === 'map' ? (last === 'fan' ? 'fan' : 'tree') : state.mode;
    if (tm === 'full') return { mode: 'full', root: null };
    const pc = buildChart(m, rootId());
    for (const md of tm === 'fan' ? ['fan', 'tree'] : ['tree']) {
      if (drawnIn(pc, id, md)) return { mode: md, root: state.root };
      if (drawnIn(state.home, id, md)) return { mode: md, root: null };
    }
    const fr = normRoot(familyFocusFor(id));
    return { mode: 'tree', root: fr && drawnIn(buildChart(m, fr), id, 'tree') ? fr : normRoot(id) };
  }
  // Does a chart draw this person as a card (the fan: the root and their ancestors only)?
  function drawnIn(ch, id, mode) {
    const k = ch && ch.firstKey.get(id);
    return !!k && (mode !== 'fan' || k === 'r' || ch.nodes.get(k).gen > 0);
  }
  // Open a person and make sure the tree shows them, switching root or view when the current
  // chart does not have them (a new history entry then, so Back returns).
  function goToPerson(id, { push = true, forceTree = false } = {}) {
    id = visibleId(id);
    const m = state.model;
    if (!m || !m.byId.has(id)) return;
    if (state.stack && id === state.stack.id) { closeTop(); return; }
    // from a card over the Highlights page: the next card opens over the page too
    if (state.hl && !forceTree && document.body.classList.contains('panel-open')) { select(id, { keepHl: true }); return; }
    if (state.mode === 'map' && !forceTree) { select(id, { center: true, push }); return; }
    const shown = state.mode !== 'map' && state.chart && (drawnIn(state.chart, id, state.mode)
      || (state.mode !== 'fan' && [...state.els.values()].some((el) => el.dataset.id === id && !el._dying)));
    if (shown) { select(id, { center: true, push }); return; }
    const plan = planFor(id);
    state.root = plan.root;
    if (plan.mode !== state.mode) {
      select(id, { fromHistory: true });
      history.pushState({ mode: plan.mode }, '', hashFor({ view: plan.mode, person: id }));
      setMode(plan.mode, { noHash: true });   // centres the open card's person
    } else {
      refreshChart({ fit: false });
      history.pushState({ mode: plan.mode }, '', hashFor({ view: plan.mode, person: id }));
      select(id, { center: true, fromHistory: true });
    }
    renderRootChip();
  }

  // Draw the tree from a person (Tree, as the fan when that is on screen).
  function viewTreeOf(id) { setRoot(id, state.mode === 'fan' ? 'fan' : 'tree'); }
  function setRoot(id, mode = state.mode, opts = {}) {
    if (!state.model) return;
    if (mode === 'map') mode = 'tree';
    const root = normRoot(id);
    const person = opts.person !== undefined ? opts.person
      : state.panelMode === 'person' && document.body.classList.contains('panel-open') ? state.selected : null;
    if (root === state.root && mode === state.mode && !state.hl) return;
    state.root = root;
    closeHighlights();
    history.pushState({ mode }, '', hashFor({ view: mode, person }));
    if (mode !== state.mode) {
      setMode(mode, { noHash: true });
      if (state.panelMode === 'person' && state.selected && document.body.classList.contains('panel-open')) renderPanel();
    } else refreshChart();
    renderRootChip();
    syncNavPills();
  }

  // Rebuild the chart after a change of root (or view), animate it in and fit it.
  function refreshChart({ fit = true } = {}) {
    if (!state.model || !relayout()) return;
    startAnimation(state.targets);
    if (state.mode === 'fan') renderFan(); else fanLayer.textContent = '';
    applyFocus();
    updateGenLabels();
    renderRootChip();
    renderOverview();
    if (state.panelMode === 'person' && state.selected && document.body.classList.contains('panel-open')) renderPanel();
    if (fit) { state.userMoved = false; state.fitAll = true; fitView(true); }
  }

  // The chip under the toolbar: "Tree of Yishai Urbach · Back to full tree".
  function rootChipH() {
    const el = document.getElementById('root-chip');
    return el && !el.hidden && state.mode !== 'map' && !state.hl ? (isPhone() ? 40 : 36) : 0;
  }
  function renderRootChip() {
    const box = $('root-chip');
    if (!box) return;
    const m = state.model;
    const show = !!m && (state.mode === 'tree' || state.mode === 'fan');
    const wasShown = !box.hidden;
    box.hidden = !show;
    if (!show) { if (wasShown) updateGenLabels(); return; }
    const rid = rootId(), rp = m.byId.get(rid), hp = m.byId.get(homeId());
    const sig = [state.mode, rid, displayName(rp), hp ? displayName(hp) : ''].join('|');
    if (box._sig === sig) return;
    box._sig = sig;
    box.textContent = '';
    put(box,
      H('span', { class: 'rc-k' }, 'Tree of'),
      H('button', { type: 'button', class: 'rc-name', title: `Open ${displayName(rp)}`, onclick: () => select(rid, { center: true, push: true }) }, shortName(rp)),
      // the same person as an hourglass chart or as a fan of their direct ancestors
      H('span', { class: 'rc-style', role: 'group', 'aria-label': 'Chart style' },
        [['tree', 'Chart', 'Chart: ancestors, brothers and sisters, spouses and descendants (V)'], ['fan', 'Fan', 'Fan: their direct ancestors on one screen (V)']]
          .map(([md, lbl, tt]) => H('button', { type: 'button', 'aria-pressed': String(state.mode === md), title: tt, onclick: () => setMode(md) }, lbl))),
      H('button', { type: 'button', class: 'rc-act rc-back', title: 'Back to the full tree, with everyone',
        onclick: () => setRoot(null, 'full') }, 'Back to full tree'));
    if (!wasShown) updateGenLabels();
  }

  // The identity claim in place of the confidence pill: same pill, the claim's wording.
  const STATUS_CONF = { documented: 'confirmed', corroborated: 'confirmed', probable: 'probable', possible: 'possible', reported: 'possible', disputed: 'possible', rejected: 'hypothesis' };
  function identityPill(c, p) {
    const s = statusOf(c.status);
    return statusChip(s, c.why, p, c.evidence, { cls: `pill pill-claim conf-${STATUS_CONF[s]}`, aria: 'Identity',
      icon: H('i', { 'aria-hidden': 'true' }) });
  }

  function renderPanel() {
    const body = $('panel-body');
    if (state.panelMode === 'place') return renderPlacePanel();
    if (state.panelMode === 'record') return renderRecordPanel();
    const m = state.model;
    const id = state.selected;
    const p = m && m.byId.get(id);
    if (!p) { closePanel(); return; }
    const scroll = body.scrollTop;
    body.textContent = '';

    const rel = relInfo(id, state.selectedKey);
    const line = rel.line;
    const relTitle = rel.title || (state.mode === 'full' ? '' : 'Relative');
    const { f, mo } = parentsOf(m, id);
    const sibs = siblingsOf(m, id).map((s) => ({ id: s.id, extra: s.half ? 'half' : '' }));
    const sps = spousesOf(m, id).map((s) => { const sc = spouseClaimOf(p, s, m); return { id: s, chip: sc ? claimChip(sc.c, sc.owner, 'Marriage') : null }; });
    const idClaim = claimOf(p, 'identity');
    const showLegend = hasStatuses(p, m);
    const evList = recordsFor(p);
    const kids = (m.children.get(id) || []).map((c) => ({ id: c }));
    // step-parents: a parent's other spouse, unless they died before this person was born;
    // step-children: a spouse's children by someone else, by the same rule
    const by0 = (x) => yearOf((m.byId.get(x) || {}).birth && (m.byId.get(x).birth.date || m.byId.get(x).birth));
    const dy0 = (x) => { const d = (m.byId.get(x) || {}).death; return yearOf(d && typeof d === 'object' ? d.date : d); };
    // the year a and b married, from a marriage event of either that names the other
    const firstNames = (x) => { const n = str((m.byId.get(x) || {}).name).replace(/\bnée\b.*$/, ''); const w = n.match(/[A-Za-zÀ-ž']{3,}/g) || []; return w.length > 1 ? w.slice(0, -1) : w; };
    const wedYear = (a, b) => {
      for (const [x, y] of [[a, b], [b, a]]) for (const e of (m.byId.get(x) || {}).events || []) {
        if (!e || !/marri/i.test(str(e.type))) continue;
        if (firstNames(y).some((w) => new RegExp('\\b' + w + '\\b').test(str(e.text)))) { const yy = yearOf(e.date); if (yy) return yy; }
      }
      return null;
    };
    // c counts as s's step-child (s married c's parent par) if c was alive at that wedding;
    // with no wedding year, if c outlived their other parent q (the step-parent came after q)
    const isStep = (c, par, s) => {
      const cd = dy0(c), cb = by0(c), sd = dy0(s);
      if (cb && sd && sd < cb) return false;
      const wy = wedYear(par, s);
      if (wy) return !(cd && cd <= wy);
      const pc = parentsOf(m, c), q = pc.f === par ? pc.mo : pc.f, qd = q ? dy0(q) : null;
      return !(cd && qd && cd <= qd);
    };
    const stepPar = [...new Set([f, mo].filter(Boolean).flatMap((par) => spousesOf(m, par).filter((s) => s !== f && s !== mo && s !== id && isStep(id, par, s))))]
      .map((s) => ({ id: s }));
    // step-siblings: a step-parent's children by someone else (not this person's half-siblings)
    const sibSet = new Set(siblingsOf(m, id).map((x) => x.id));
    // (alive when the step-parent married this person's parent)
    const stepSibs = [...new Set([f, mo].filter(Boolean).flatMap((par) => spousesOf(m, par)
      .filter((sp) => stepPar.some((x) => x.id === sp))
      .flatMap((sp) => { const wy = wedYear(par, sp); return (m.children.get(sp) || []).filter((c) => { const cd = dy0(c); return !(wy && cd && cd <= wy); }); })))]
      .filter((c) => c !== id && !sibSet.has(c) && c !== f && c !== mo).map((c) => ({ id: c }));
    const myKids = new Set(m.children.get(id) || []);
    const stepKids = [...new Set(spousesOf(m, id).flatMap((s) => (m.children.get(s) || []).filter((c) => !myKids.has(c) && isStep(c, s, id))))]
      .map((c) => ({ id: c }));
    const fresh = (state.fresh.get(id) || 0) > Date.now();
    const occ = typeof p.occupation === 'string' || typeof p.occupation === 'number' ? str(p.occupation) : '';
    const unknown = Object.keys(p).filter((k) => !KNOWN_FIELDS.has(k) && !(k === 'occupation' && occ) && p[k] != null && p[k] !== '');

    const media = mediaFor(String(p.id));
    const head = H('div', { class: 'p-head-text' },
      H('div', { class: 'p-kicker', style: line ? `--lc: var(--l-${line})` : null },
        line ? H('span', { class: 'p-line' }, `${lineLabel(line)} line`) : null,
        H('span', null, relTitle)),
      H('h2', { class: 'p-name' }, displayName(p)),
      str(p.hebrew) ? H('div', { class: 'p-heb', dir: 'rtl', lang: 'he' }, str(p.hebrew)) : null,
      lifespan(p) ? H('div', { class: 'p-life' }, lifespan(p)) : null,
      Array.isArray(p.other_names) && p.other_names.length ? H('div', { class: 'p-aka' }, 'Also known as ' + p.other_names.join(' · ')) : null);
    let portraitEl = null;
    if (media.portrait) {
      const pt = media.portrait;
      const all = [pt].concat(media.images.filter((it) => it.src && it.src !== pt.src));
      portraitEl = H('figure', { class: 'p-portrait' },
        thumb({ ...pt, caption: pt.caption || displayName(p) }, () => openLightbox(all, 0), 'p-portrait-btn', true),
        pt.credit ? H('figcaption', null, pt.credit) : null);
    }
    setSheetTitle([line ? `${lineLabel(line)} line` : '', relTitle].filter(Boolean).join(' · '), displayName(p), line);
    put(body, 
      H('div', { class: 'p-head' }, head, portraitEl),
      H('div', { class: 'p-pills' },
        idClaim ? identityPill(idClaim, p)
          : H('span', { class: `pill conf-${conf(p)}` }, H('i', { 'aria-hidden': 'true' }), str(p.confidence) || 'unrated'),
        navPills(id),
        fresh ? H('span', { class: 'pill fresh-pill' }, 'Just updated') : null),

      section('Vital records', H('dl', { class: 'p-dl' },
        H('dt', null, 'Born'), H('dd', null, vitalDD(p.birth, p)),
        H('dt', null, 'Died'), H('dd', null, p.death == null ? H('span', { class: 'muted' }, 'no record of death') : vitalDD(p.death, p)),
        occ ? [H('dt', null, 'Occupation'), H('dd', null, occupationDD(p, occ), occupationChip(p))] : null,
        H('dt', null, 'Sex'), H('dd', null, sexKey(p) === 'm' ? 'Male' : sexKey(p) === 'f' ? 'Female' : (str(p.sex) || H('span', { class: 'muted' }, 'unknown'))),
        H('dt', null, 'Record id'), H('dd', null, H('span', { class: 'muted mono' }, String(p.id)))),
        showLegend && !evList ? statusLegend() : null),

      section('Family', H('dl', { class: 'p-dl' },
        H('dt', null, 'Father'), H('dd', null, f ? personLink(f) : H('span', { class: 'muted' }, ref(p.father) ? `unresolved (${ref(p.father)})` : 'not yet found'),
          ref(p.father) ? claimChip(claimOf(p, 'father'), p, 'Father') : null),
        H('dt', null, 'Mother'), H('dd', null, mo ? personLink(mo) : H('span', { class: 'muted' }, ref(p.mother) ? `unresolved (${ref(p.mother)})` : 'not yet found'),
          ref(p.mother) ? claimChip(claimOf(p, 'mother'), p, 'Mother') : null),
        stepPar.length ? [H('dt', null, (() => { const sx = new Set(stepPar.map((x) => sexKey(m.byId.get(x.id)))); const pl = stepPar.length > 1 ? 's' : ''; return sx.size === 1 && sx.has('f') ? 'Stepmother' + pl : sx.size === 1 && sx.has('m') ? 'Stepfather' + pl : 'Step-parent' + pl; })()), H('dd', null, linkList(stepPar))] : null,
        sps.length ? [H('dt', null, sps.length > 1 ? 'Spouses' : 'Spouse'), H('dd', null, linkList(sps))] : null,
        sibs.length ? [H('dt', null, 'Siblings'), H('dd', null, linkList(sibs))] : null,
        stepSibs.length ? [H('dt', null, (() => { const sx = new Set(stepSibs.map((x) => sexKey(m.byId.get(x.id)))); const pl = stepSibs.length > 1 ? 's' : ''; return sx.size === 1 && sx.has('m') ? 'Stepbrother' + pl : sx.size === 1 && sx.has('f') ? 'Stepsister' + pl : 'Step-sibling' + pl; })()), H('dd', null, linkList(stepSibs))] : null,
        kids.length ? [H('dt', null, 'Children'), H('dd', null, linkList(kids))] : null,
        stepKids.length ? [H('dt', null, 'Stepchildren'), H('dd', null, linkList(stepKids))] : null)),

      section('Photos', (() => { const ph = photosOf(p); return ph.length ? galleryFor(String(p.id), ph) : null; })()),

      section('Timeline', timelineFor(p)),

      section('Records', evList ? [showLegend ? statusLegend() : null, evList] : null),
      section('Other documents', (() => { const li = looseImages(p); return li.length ? galleryFor(String(p.id), li) : null; })()),
      section('Notes', str(p.notes) ? H('p', { class: 'p-notes' }, linkedText(str(p.notes))) : null),
      section('Other details', unknown.length ? H('dl', { class: 'p-dl' }, unknown.map((k) => [
        H('dt', null, prettyKey(k)),
        H('dd', null, typeof p[k] === 'object' ? H('pre', { class: 'p-pre' }, JSON.stringify(p[k], null, 2)) : String(p[k])),
      ])) : null),
    );
    if (!evList) put(body, H('section', { class: 'p-section' }, H('h3', null, 'Records'), H('p', { class: 'muted' }, 'No records cited yet.')));
    body.scrollTop = scroll;
    syncPeek();
  }

  function inChartRelation(id) {
    // Person not drawn as a main card of the default pedigree (e.g. a sibling or spouse).
    const ch = state.home;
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
  // A person's relationship to the default root and their line: from the drawn card's key when
  // the default pedigree is on screen, else from their place in it, else the data's own words.
  function relInfo(id, key) {
    const h = state.home;
    if (!h) return { title: '', lineage: '', line: null };
    if (state.mode === 'full') return { title: '', lineage: '', line: homeLine(id) };   // no root: no relation
    if (rerooted()) {
      // relative to whoever the tree is drawn from: known for the people on it
      const ch = state.chart;
      if (ch) {
        const ck = key && ch.nodes.has(key) && ch.nodes.get(key).id === id ? key : ch.firstKey.get(id);
        if (ck) return { ...relationLabel(ck, ch), line: homeLine(id) };
      }
      return { title: id === rootId() ? 'Root of this tree' : 'Relative', lineage: '', line: homeLine(id) };
    }
    const k = key && state.chart === h && h.nodes.has(key) && h.nodes.get(key).id === id ? key : h.firstKey.get(id);
    if (k) return { ...relationLabel(k), line: lineOfKey(k) };
    const p = state.model && state.model.byId.get(id);
    let title = inChartRelation(id);
    if ((!title || title === 'Relative') && p && str(p.relation)) title = cap(str(p.relation));
    return { title, lineage: '', line: null };
  }

  // One record, with everyone in it (#record=<id>, in the same panel or sheet as the cards).
  function renderRecordPanel() {
    const body = pBody();
    const r = recordById(state.recordSel);
    const m = state.model;
    if (!r || !m) { closePanel(); return; }
    const scroll = body.scrollTop;
    body.textContent = '';
    setSheetTitle(recKindLabel(r), r.title, null);
    // each person in the record, with what it shows about them (their evidence items citing it)
    const cites = new Map();
    for (const p of m.byId.values()) {
      (Array.isArray(p.evidence) ? p.evidence : []).forEach((e, i) => {
        if (e && typeof e === 'object' && String(e.record) === r.id) {
          if (!cites.has(String(p.id))) cites.set(String(p.id), []);
          cites.get(String(p.id)).push({ e, i });
        }
      });
    }
    const ppl = (Array.isArray(r.people) ? r.people : []).filter((x) => x && m.byId.has(String(x.id)));
    for (const id of cites.keys()) if (!ppl.some((x) => String(x.id) === id)) ppl.push({ id, role: 'mentioned' });
    const url = str(r.url), safe = /^https?:\/\//i.test(url);
    put(body,
      H('div', { class: 'p-head' }, H('div', { class: 'p-head-text' },
        H('div', { class: 'p-kicker' }, H('span', null, recKindLabel(r))),
        H('h2', { class: 'p-name rec-name' }, r.title),
        recordMeta(r) ? H('div', { class: 'p-life rec-life' }, recordMeta(r).textContent) : null)),
      H('div', { class: 'p-pills' },
        safe ? H('a', { class: 'pill pill-ext', href: url, target: '_blank', rel: 'noopener noreferrer' },
          r.permalink === false ? 'Open the database ↗' : 'Open the original ↗') : null,
        ppl.length ? H('span', { class: 'pill' }, `${ppl.length} ${ppl.length === 1 ? 'person' : 'people'}`) : null),
      recordHint(r),
      r.submitter && typeof r.submitter === 'object' ? H('div', { class: 'rec-where rec-filed' }, H('span', { class: 'rec-hint-k' }, str(r.submitter.verb) === 'gave' ? 'Given by: ' : 'Filed by: '),
        r.submitter.id && m.byId.has(String(r.submitter.id)) ? personLink(String(r.submitter.id), false) : str(r.submitter.name),
        str(r.submitter.relation) ? (str(r.submitter.relation) === 'self' ? ' (about themselves)' : ` (${str(r.submitter.relation)})`) : null) : null,
      recordNote(r, 'rec-where'),
      str(r.place) && placeIds(r.place).length ? H('div', { class: 'rec-where' }, H('span', { class: 'rec-hint-k' }, 'Where: '), placeText(r.place),
        (() => { const pl = placeById(placeIds(r.place)[0]); return pl && pl.lat != null ? [' · ', H('a', { href: `https://www.google.com/maps/search/?api=1&query=${pl.lat},${pl.lon}`, target: '_blank', rel: 'noopener' }, 'Google Maps ↗')] : null; })()) : null,
      section('Images', recordMedia(r, null, 12)),
      section(r.kind === 'Shorashim' ? 'What the family document says' : 'Transcript', recordTranscript(r, null, true)),
      section('People in this record', ppl.length ? H('ul', { class: 'rec-people' }, ppl.map((x) => {
        const id = String(x.id);
        const evs = cites.get(id) || [];
        return H('li', null,
          H('div', { class: 'rec-person' }, personLink(id),
            x.role && x.role !== 'mentioned' ? H('span', { class: 'rec-role' }, x.role) : null),
          recordAbout(evs, 'rec-about rec-about-sub'));
      })) : null));
    body.scrollTop = scroll;
    syncPeek();
  }

  function openRecord(id, opts = {}) {
    const r = recordById(id);
    if (!r) return;
    const keepHl = opts.keepHl != null ? opts.keepHl : !!state.hl;
    const st = stackFor(opts);
    if (!keepHl) closeHighlights();
    const hs0 = history.state || {};
    if (st === 'new') pushStack(); else if (!st) dropStack();
    // a record opened from the stacked card takes its place (its entry too: Back and ×
    // still lead to the person underneath)
    const replace = opts.replace || st === 'top';
    state.panelMode = 'record';
    state.recordSel = r.id;
    state.selected = null; state.selectedKey = null; state.placeSel = null;
    for (const el of state.els.values()) el.classList.remove('selected');
    applyFocus();
    hideTip();
    renderRecordPanel();
    pBody().scrollTop = 0;
    pScrollBox().classList.remove('scrolled');
    openPanel(opts.snap || (isPhone() ? 'full' : undefined));
    if (opts.fromHistory) return;
    const stk = state.stack ? { stack: state.stack.id } : {};
    if (keepHl && state.hl) {
      // over the Highlights page, like a card: closing it returns to the page
      if (!hs0.hlp) history.replaceState({ ...hs0, hlScroll: hlGetScroll() }, '');
      const depth = hs0.hlp ? (hs0.hlpDepth || 1) + (replace ? 0 : 1) : 1;
      history[replace && hs0.hlp ? 'replaceState' : 'pushState']({ mode: state.mode, hl: true, hlp: true, hlpDepth: depth, hlScroll: hs0.hlScroll, ...stk }, '', hashFor({ view: 'highlights', record: r.id, hl: true }));
      return;
    }
    history[replace ? 'replaceState' : 'pushState']({ mode: state.mode, ...stk }, '', hashFor({ record: r.id }));
  }

  // ---- stacked cards: a record or place opened from a person's card lies over that card,
  // which stays underneath, shaded and untouched (same scroll; on phones the same sheet height,
  // with its name strip showing above). ×, the back label, the shade, Escape or a swipe down
  // close the top card and return to the person; Back does the same. At most two cards:
  // what opens from the top card replaces it, and a person opened from it clears the stack.
  // While stacked, `state` describes the top card; `state.stack` keeps the person's.
  let clickSrc = null;   // 'card' | 'top' while a click inside the panel is being handled
  let stackPop = false;  // × went Back: the popstate that follows needs no routing
  const STRIP = 30;      // phones: the person's sheet shows this much above the top card
  const pBody = () => $(state.stack ? 'top-body' : 'panel-body');
  const pScrollBox = () => $(state.stack ? 'panel-top' : 'panel');
  const stripOff = () => (state.stack && isPhone() ? STRIP : 0);
  $('panel-body').addEventListener('click', () => { clickSrc = 'card'; setTimeout(() => { clickSrc = null; }, 0); }, true);
  $('top-body').addEventListener('click', () => { clickSrc = 'top'; setTimeout(() => { clickSrc = null; }, 0); }, true);
  // Does a record or place about to open go on a stack? 'new' (over the person's card now
  // open), 'top' (replacing the top card), or null (the panel as before).
  function stackFor(opts, place = false) {
    if (!document.body.classList.contains('panel-open')) return null;
    if (state.stack) return clickSrc === 'top' || opts.stack === state.stack.id ? 'top' : null;
    if (place && state.hl) return null;   // a place leaves the Highlights page: no card to return to
    if (state.panelMode !== 'person' || !state.selected) return null;
    return clickSrc === 'card' || (opts.stack && opts.stack === state.selected) ? 'new' : null;
  }
  function pushStack() {
    const p = state.model && state.model.byId.get(state.selected);
    state.stack = { id: state.selected, key: state.selectedKey, mode: state.mode, snap: isPhone() ? sheetSnap() : null, scroll: $('panel-body').scrollTop };
    clearTimeout(pushStack.t);
    const top = $('panel-top');
    top.classList.remove('leaving');
    top.hidden = false;
    $('top-body').textContent = '';
    $('stack-back').textContent = '← ' + displayName(p);
    $('stack-back').setAttribute('aria-label', 'Back to ' + displayName(p));
    $('panel').classList.add('stacked');
    // the top card uses the sheet's usual heights; from the peek it rises to half
    if (isPhone() && state.stack.snap === 'peek') setSheetSnap('half');
  }
  // Hide the top card (sliding out unless `now`), and forget the stack.
  function hideTop(now) {
    const top = $('panel-top');
    state.stack = null;
    $('panel').classList.remove('stacked');
    clearTimeout(pushStack.t);
    if (now || REDUCED || top.hidden) { top.hidden = true; top.classList.remove('leaving', 'scrolled'); $('top-body').textContent = ''; return; }
    top.classList.add('leaving');
    pushStack.t = setTimeout(() => { top.hidden = true; top.classList.remove('leaving', 'scrolled'); $('top-body').textContent = ''; }, 200);
  }
  // Something else takes the panel: drop the stack without restoring the person.
  function dropStack() { if (state.stack) hideTop(true); }
  // Back to the person's card, as it was.
  function unstack() {
    const s = state.stack;
    if (!s) return false;
    hideTop(false);
    state.panelMode = 'person';
    state.selected = s.id; state.selectedKey = s.key; state.placeSel = null; state.recordSel = null;
    for (const el of state.els.values()) el.classList.toggle('selected', el.dataset.id === s.id);
    applyFocus();
    if (isPhone() && s.snap) setSheetSnap(s.snap);
    $('panel-body').scrollTop = s.scroll;
    syncPeek();
    // a place switched to the map: return to the view the card was opened in
    if (s.mode !== state.mode) setMode(s.mode, { fromHistory: true });
    else if (state.mode === 'map') scheduleMapOverlay();
    $('panel-body').scrollTop = s.scroll;
    return true;
  }
  // ×, the back label, the shade: like Back when the entry below is the person's card.
  function closeTop() {
    const s = state.stack;
    if (!s) return;
    const hs = history.state || {};
    unstack();
    if (hs.stack === s.id) { stackPop = true; history.back(); return; }
    const over = state.hl && hs.hlp;
    history.replaceState(over ? { ...hs, stack: undefined, hlpDepth: Math.max(1, (hs.hlpDepth || 2) - 1) } : { mode: state.mode }, '',
      over ? hashFor({ view: 'highlights', person: s.id, hl: true }) : hashFor({ person: s.id }));
  }
  // × and Escape: the top card if there is one, else the panel.
  function closeCard() { if (state.stack) closeTop(); else closePanel(); }
  $('top-close').addEventListener('click', closeTop);
  $('stack-back').addEventListener('click', closeTop);
  $('panel-shade').addEventListener('click', closeTop);
  $('top-body').addEventListener('scroll', () => {
    $('panel-top').classList.toggle('scrolled', $('top-body').scrollTop > 56);
  }, { passive: true });

  // ---- phones: the panel is a bottom sheet that rests at one of three heights:
  // peek (about 30%: head, name, dates and the buttons, with the tree or map live above it),
  // half, or full. Heights are in the same svh units as the CSS, so the address bar can't
  // make them jump.
  const sheetProbe = H('div', { 'aria-hidden': 'true', style: 'position:fixed;left:-9px;top:0;width:1px;height:100svh;visibility:hidden;pointer-events:none' });
  document.body.appendChild(sheetProbe);
  let sheetPeekH = 0;
  function sheetSnaps() {
    const vh = sheetProbe.getBoundingClientRect().height || window.innerHeight;
    return { peek: sheetPeekH || Math.round(Math.max(210, vh * 0.3)), half: Math.round(vh * 0.64), full: Math.round(vh - 56) };
  }
  // The peek is about 30% high, stretched (up to 38%) or shrunk so that it ends just below
  // the header's buttons (a person's pills; a place's header): a long name never hides them.
  function syncPeek() {
    if (!isPhone()) return;
    const panel = $('panel'), body = pBody(), head = $(state.stack ? 'top-head' : 'sheet-head');
    const vh = sheetProbe.getBoundingClientRect().height || window.innerHeight;
    const el = body.querySelector(':scope > .p-pills') || body.querySelector(':scope > .p-head');
    let need = vh * 0.3;
    if (el) need = head.offsetHeight + el.getBoundingClientRect().bottom - body.getBoundingClientRect().top + body.scrollTop + 14;
    const h = Math.round(clamp(need, Math.max(190, vh * 0.24), vh * 0.38));
    if (h === sheetPeekH) return;
    sheetPeekH = h;
    panel.style.setProperty('--peek-h', h + 'px');
  }
  function sheetSnap() {
    const c = $('panel').classList;
    return c.contains('sheet-full') ? 'full' : c.contains('sheet-peek') ? 'peek' : 'half';
  }
  // Where the sheet's top edge settles (viewport y), or null when there is no sheet.
  function sheetTop() {
    if (!isPhone() || !document.body.classList.contains('panel-open')) return null;
    return window.innerHeight - sheetSnaps()[sheetSnap()] - stripOff();
  }
  function setSheetSnap(to, { fromPx = false } = {}) {
    const panel = $('panel');
    if (!isPhone() || !document.body.classList.contains('panel-open')) return;
    const from = sheetSnap();
    panel.classList.toggle('sheet-full', to === 'full');
    panel.classList.toggle('sheet-peek', to === 'peek');
    if (fromPx) {
      // after a drag: animate from the dragged height, then hand back to CSS
      panel.style.height = sheetSnaps()[to] + stripOff() + 'px';
      setTimeout(() => { if (!panel.classList.contains('dragging')) panel.style.height = ''; }, 360);
    } else panel.style.height = '';
    if (to === 'peek') pBody().scrollTo({ top: 0, behavior: REDUCED ? 'auto' : 'smooth' });
    if (to !== from) sheetMoved();
  }
  // The visible strip above the sheet changed: keep the open card (tree) or path (map) in it.
  function sheetMoved() {
    clearTimeout(sheetMoved.t);
    sheetMoved.t = setTimeout(() => {
      if (!document.body.classList.contains('panel-open') || sheetSnap() === 'full') return;
      if (state.mode === 'map') { scheduleMapOverlay(); return; }
      if (state.hl || state.panelMode !== 'person' || !state.selectedKey) return;
      if (state.mode === 'fan' || state.targets.has(state.selectedKey)) ensureVisible(state.selectedKey);
    }, 340);
  }

  function openPanel(snap) {
    const was = document.body.classList.contains('panel-open');
    if (!was) {
      $('panel').classList.remove('sheet-full', 'sheet-peek', 'dragging'); $('panel').style.height = '';
      if (snap === 'peek' && isPhone()) $('panel').classList.add('sheet-peek');
    }
    syncPeek();
    document.body.classList.add('panel-open');
    $('panel').setAttribute('aria-hidden', 'false');
    closeRailOnPhone();
    if (!was) setTimeout(updateGenLabels, 400);
  }
  function closePanel(opts = {}) {
    if (!document.body.classList.contains('panel-open') && !state.selected && !state.placeSel && !state.recordSel) return;
    dropStack();
    // on the map, closing a person's card leaves their life path drawn (its own history
    // entry, #view=map&path=…, so Back reopens the card)
    const keepPath = state.mode === 'map' && state.panelMode === 'person' && state.journey && state.journey === state.selected ? state.journey : null;
    document.body.classList.remove('panel-open');
    $('panel').setAttribute('aria-hidden', 'true');
    state.selected = null; state.selectedKey = null; state.panelMode = null; state.placeSel = null; state.recordSel = null; state.journey = keepPath;
    for (const el of state.els.values()) el.classList.remove('selected');
    applyFocus();
    if (state.mode === 'map') scheduleMapOverlay();
    if (opts.fromHistory) return;
    // a card over the Highlights page: closing it is Back to the page's own entry
    if (state.hl && (history.state || {}).hlp) { state.hlNoScroll = true; history.go(-((history.state || {}).hlpDepth || 1)); return; }
    if (keepPath) {
      history.pushState({ mode: 'map' }, '', hashFor({ view: 'map', path: keepPath }));
      // the card is gone: fit the path to the whole map (on phones it was squeezed above the sheet)
      requestAnimationFrame(() => { if (state.journey === keepPath && state.mode === 'map') setJourney(keepPath, { fit: true }); });
      return;
    }
    history.replaceState({ mode: state.mode }, '', location.pathname + location.search + hashFor({}));
  }

  // ------------------------------------------------------------------ address: #view=…&person=… / &place=…
  // (a function declaration, and no outer consts: it runs while `state` is being built)
  function parseHash(h = location.hash) {
    const VIEWS = ['full', 'tree', 'fan', 'map', 'highlights', 'records'];
    const q = new URLSearchParams(String(h).replace(/^#/, ''));
    const v0 = q.get('view'), place = q.get('place') || null, person = q.get('person') || null, img = q.get('img') || null;
    const root = q.get('root') || null;
    // Highlights page tab (the stories are the default tab, so tab=stories and the old tab=records
    // need no entry). The Records view (#view=records) is drawn by the same page machinery as
    // Highlights, as its tab 'reclist'.
    const tab = v0 === 'records' ? 'reclist' : ['professions', 'names', 'journeys'].includes(q.get('tab')) ? q.get('tab') : null;
    const ev = /^\d+$/.test(q.get('ev') || '') ? parseInt(q.get('ev'), 10) : null;   // evidence card (Highlights)
    // a Professions group or a Records story to scroll to (Highlights)
    const prof = /^[\w-]+$/.test(q.get('prof') || '') ? q.get('prof') : null;
    const story = /^[\w-]+$/.test(q.get('story') || '') ? q.get('story') : null;
    const path = q.get('path') || null;   // a life path left on the map after its card was closed
    const record = /^[\w.-]+$/.test(q.get('record') || '') ? q.get('record') : null;   // a record view
    const sort = v0 === 'records' && q.get('sort') === 'source' ? 'source' : 'date';   // the Records view's order
    // a person's tree as a fan: view=tree&style=fan (old links: view=fan). Old links: the
    // pedigree and family views are now a person's tree; with no view, a place implies the
    // map and a person or root a person's tree
    const v = v0 === 'pedigree' || v0 === 'family' ? 'tree' : v0 === 'tree' && q.get('style') === 'fan' ? 'fan' : v0;
    return { view: v === 'records' ? 'highlights' : VIEWS.includes(v) ? v : place ? 'map' : (person || root ? 'tree' : null), place, person, img, root, tab, ev, prof, story, path, record, sort, explicit: VIEWS.includes(v) };
  }
  function hashFor({ view = state.hl ? 'highlights' : state.mode, person = null, place = null, root = state.root, ev = null, hl = false, prof = null, story = null, path = null, record = null } = {}) {
    // a person or place link leads to a chart view, not the Highlights page; only a card
    // opened over the page (`hl`) keeps it: #view=highlights[&tab=…]&person=…[&ev=N]
    if (view === 'highlights' && (place || (person && !hl) || (record && !hl && !state.hl))) view = place ? 'map' : state.mode;
    let h = '#view=' + (view === 'fan' ? 'tree' : view === 'highlights' && state.hlTab === 'reclist' ? 'records' : view);
    if (view === 'highlights' && state.hlTab === 'reclist' && state.rl && state.rl.sort === 'source') h += '&sort=source';
    if (root && view !== 'highlights') h += '&root=' + encodeURIComponent(root);
    if (view === 'highlights' && state.hlTab && state.hlTab !== 'records' && state.hlTab !== 'reclist') h += '&tab=' + state.hlTab;
    if (view === 'fan') h += '&style=fan';
    if (place) h += '&place=' + encodeURIComponent(place);
    else if (record) h += '&record=' + encodeURIComponent(record);
    else if (person) h += '&person=' + encodeURIComponent(person) + (view === 'highlights' && Number.isInteger(ev) ? '&ev=' + ev : '');
    else if (view === 'highlights' && prof && state.hlTab === 'professions') h += '&prof=' + encodeURIComponent(prof);
    else if (view === 'highlights' && story && state.hlTab === 'records') h += '&story=' + encodeURIComponent(story);
    else if (view === 'map' && path) h += '&path=' + encodeURIComponent(path);
    return h;
  }
  function initialMode() {
    const v = parseHash().view;
    if (v === 'full' || v === 'fan' || v === 'tree') return v;
    if (v === 'map') return 'full';          // the map opens once the data is in
    return 'full';                           // a bare address opens the full tree
  }

  function select(id, opts = {}) {
    id = visibleId(id);
    if (!state.model || !state.model.byId.has(id)) return;
    // the person under the stacked card: return to their card as it was
    if (state.stack && id === state.stack.id && !opts.fromHistory) { closeTop(); return; }
    dropStack();
    // moving from one open card to another is its own history entry, so Back and Forward
    // step through the cards
    const cardToCard = !opts.fromHistory && document.body.classList.contains('panel-open')
      && (state.panelMode === 'place' || state.panelMode === 'record' || (state.panelMode === 'person' && !!state.selected && state.selected !== id));
    if (cardToCard && state.hl && opts.keepHl == null) opts = { ...opts, keepHl: true };
    // `keepHl`: the card opens over the Highlights page, which stays underneath
    const leftHl = opts.keepHl ? false : closeHighlights();
    state.panelMode = 'person';
    state.placeSel = null; state.recordSel = null;
    state.selected = id;
    const ch = state.chart;
    const okKey = opts.key && ch && ch.nodes.has(opts.key) && ch.nodes.get(opts.key).id === id ? opts.key : null;
    const key = okKey || (ch && ch.firstKey.get(id)) || null;
    state.selectedKey = key;
    for (const el of state.els.values()) el.classList.toggle('selected', el.dataset.id === id);
    applyFocus();
    renderPanel();
    $('panel-body').scrollTop = 0;
    $('panel').classList.remove('scrolled');
    openPanel(opts.snap);
    if (opts.keepHl) {
      // card entries above the page's own entry (hlpDepth counts them, so closing the card
      // goes back past all of them to the page)
      const hs = history.state || {};
      const push = !hs.hlp || cardToCard;
      const depth = hs.hlp ? (hs.hlpDepth || 1) + (cardToCard ? 1 : 0) : 1;
      if (!opts.fromHistory) history[push ? 'pushState' : 'replaceState']({ mode: state.mode, hl: true, hlp: true, hlpDepth: depth, hlScroll: hs.hlScroll },
        '', hashFor({ view: 'highlights', person: id, ev: opts.ev, hl: true }));
      return;
    }
    if (!opts.fromHistory) history[opts.push || leftHl || cardToCard ? 'pushState' : 'replaceState']({ mode: state.mode }, '', hashFor({ person: id }));
    if (state.mode === 'map') { setJourney(id, { fit: true }); return; }
    if (!opts.center && key) setTimeout(() => ensureVisible(key), 60);
    if (opts.center) {
      const target = key || [...state.els.entries()].find(([, el]) => el.dataset.id === id && !el._dying)?.[0];
      if (target) setTimeout(() => centerOn(target), 60);
    }
  }

  $('panel-close').addEventListener('click', () => closeCard());

  // Compact title pinned in the sheet's head on phones; shown once the big name scrolls away.
  function setSheetTitle(kicker, name, line) {
    const head = $(state.stack ? 'top-head' : 'sheet-head');
    head.querySelector('.sheet-kicker').textContent = kicker || '';
    head.querySelector('.sheet-name').textContent = name || '';
    head.style.setProperty('--lc', line ? `var(--l-${line})` : 'var(--ink)');
  }
  $('panel-body').addEventListener('scroll', () => {
    $('panel').classList.toggle('scrolled', $('panel-body').scrollTop > 56);
  }, { passive: true });

  // Bottom sheet on phones. The head (grip + compact title) is pinned; the body scrolls on
  // its own. Drag the head at any time, or the body when it is scrolled to the top, to move
  // the sheet between half and full height, or down to close it.
  // The stacked card has its own head and body that drive the same sheet (offset by the
  // person's strip above it); pulled down to close, it returns to the person instead.
  function sheetDrag(head, body) {
    const panel = $('panel');
    const SLOP = 6;
    const snaps = sheetSnaps;
    let drag = null;   // { y0, h0, h, samples, active, source }

    function begin(y, source) {
      drag = { y0: y, h0: panel.getBoundingClientRect().height - stripOff(), h: 0, samples: [[performance.now(), y]], active: false, source, peek: panel.classList.contains('sheet-peek') };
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
      panel.style.height = drag.h + stripOff() + 'px';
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
      // Rest heights, lowest first. A flick goes one step past where the sheet was let go
      // (peek -> half -> full up; full -> half -> peek -> closed down); a slow release
      // settles on the nearest, or closes once pulled well below the peek.
      const sn = snaps();
      const order = [['close', 0], ['peek', sn.peek], ['half', sn.half], ['full', sn.full]];
      let to;
      if (v < -0.45) to = (order.find(([, h]) => h > d.h + 2) || order[3])[0];
      else if (v > 0.45) to = ([...order].reverse().find(([, h]) => h < d.h - 2) || order[0])[0];
      else if (d.h < sn.peek - 50) to = 'close';   // pulled clearly below the peek
      else to = order.reduce((a, o) => (Math.abs(o[1] - d.h) < Math.abs(a[1] - d.h) ? o : a))[0];
      if (to === 'close' && state.stack) { closeTop(); return; }
      if (to === 'close') {
        closePanel();
        setTimeout(() => { if (!document.body.classList.contains('panel-open')) { panel.style.height = ''; panel.classList.remove('sheet-full', 'sheet-peek'); } }, 400);
        return;
      }
      setSheetSnap(to, { fromPx: true });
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
    const headEnd = (e) => {
      if (!drag || drag.source !== 'head' || e.pointerId !== drag.pid) return;
      // a tap on the peeking head opens the sheet to half height
      if (!drag.active && drag.peek && e.type === 'pointerup' && !e.target.closest('button, a')) { drag = null; setSheetSnap('half'); return; }
      end();
    };
    head.addEventListener('pointerup', headEnd);
    head.addEventListener('pointercancel', headEnd);

    // Body: touch events, so normal scrolling keeps working. A downward pull at the top of
    // the content moves the sheet instead of the (contained) overscroll.
    body.addEventListener('touchstart', (e) => {
      if (!isPhone() || e.touches.length !== 1) { if (drag && drag.source === 'body') { drag = null; panel.classList.remove('dragging'); panel.style.height = ''; } return; }
      begin(e.touches[0].clientY, 'body');
      drag.top = body.scrollTop <= 0;
      drag.x0 = e.touches[0].clientX;
      drag.full = panel.classList.contains('sheet-full');
    }, { passive: true });
    body.addEventListener('touchmove', (e) => {
      if (!drag || drag.source !== 'body') return;
      if (e.touches.length !== 1) { end(); return; }
      const y = e.touches[0].clientY;
      if (!drag.active) {
        const dy = y - drag.y0;
        if (Math.abs(dy) < SLOP) return;
        if (Math.abs(e.touches[0].clientX - drag.x0) > Math.abs(dy)) { drag = null; return; }   // sideways
        // Below full height the body does not scroll (touch-action: pan-x): any vertical drag
        // moves the sheet with the finger, and it settles on a size on release. At full
        // height only a downward pull at the top of the content does.
        if (drag.full && (!drag.top || dy < 0 || body.scrollTop > 0)) { drag = null; return; }   // ordinary scroll
      }
      if (move(y) && e.cancelable) e.preventDefault();
    }, { passive: false });
    body.addEventListener('touchend', () => { if (drag && drag.source === 'body') end(); }, { passive: true });
    body.addEventListener('touchcancel', () => { if (drag && drag.source === 'body') end(); }, { passive: true });
  }
  sheetDrag($('sheet-head'), $('panel-body'));
  sheetDrag($('top-head'), $('top-body'));

  // ------------------------------------------------------------------ main render

  // Rebuild the chart from the model at the current level of detail (no animation).
  function relayout() {
    const m = state.model;
    state.root = normRoot(state.root);
    // the default root's tree: lines, and relationships when it is the one drawn
    state.home = buildChart(m.all || m, homeId());
    if (!state.home) { state.chart = null; return false; }
    const sig = chartSig();
    state.chart = state.mode !== 'full' && !rerooted() ? state.home : buildCurrent(m);
    if (!state.chart) return false;
    if (state.chartSig && state.chartSig !== sig) resetCards();
    state.chartSig = sig;
    layoutChart(state.chart);
    state.lines = computeLines(state.home);
    state.prevLinks = state.anim ? state.links.concat(state.prevLinks) : state.links;
    state.links = chartLinks(state.chart);
    state.targets = syncElements(state.chart);
    renderClusters();
    if (state.selected) {
      state.selectedKey = state.chart.nodes.has(state.selectedKey || '') && state.chart.nodes.get(state.selectedKey).id === state.selected
        ? state.selectedKey : (state.chart.firstKey.get(state.selected) || null);
    }
    return true;
  }

  // Another chart (new root, or the full tree): the old cards leave at once, and the new
  // ones unfold from the root instead of morphing from whoever held the same place before.
  function resetCards() {
    for (const el of state.els.values()) el.remove();
    state.els.clear(); state.cur.clear(); state.dims.clear();
    for (const el of state.linkEls.values()) el.remove();
    state.linkEls.clear();
    state.links = []; state.prevLinks = []; state.targets = new Map();
    state.anim = null;
  }

  function render() {
    const d = state.data;
    state.model = buildModel(d);
    if (state.firstLoad && isCards()) {
      // decide the level of detail before the first draw, so cards enter in their final form
      // (the full tree opens at a readable zoom of compact cards)
      const plan = state.mode === 'full' ? { lod: 'compact' } : fitPlan();
      if (plan) { state.lod = plan.lod; C = DIM[plan.lod]; }
    }
    const ok = relayout();
    renderRootChip();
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
      if (state.mode === 'full') readableFullView(false); else fitView(false, true);
      // restore the view from the address, then the person or place
      const hp = parseHash();
      const hs0 = history.state;
      const pid = hp.person && state.model.byId.has(visibleId(hp.person)) ? visibleId(hp.person) : null;
      const rec0 = !pid && recordById(hp.record) ? hp.record : null;
      if (hp.place) openPlace(hp.place, { replace: true });
      else if (hp.view === 'highlights' && state.highlights) {
        if (hp.tab === 'reclist') rlSetSort(hp.sort);
        openHighlights({ fromHistory: true, tab: hp.tab, scroll: hs0 && hs0.hlScroll });
        const reload = !!(hs0 && hs0.hlp);
        // a card over the page: a shared link gets the page as an entry first, so Back closes the card
        if (!((pid || rec0) && reload)) history.replaceState({ mode: state.mode, hl: true, hlScroll: hs0 && hs0.hlScroll }, '', hashFor({ view: 'highlights', prof: pid ? null : hp.prof, story: pid ? null : hp.story }));
        if (!pid && !rec0 && !(hs0 && Number.isFinite(hs0.hlScroll))) hlScrollToTarget(hp, false);
        if (rec0) {
          openRecord(rec0, { keepHl: true, fromHistory: reload });
          if (reload) history.replaceState({ ...hs0, mode: state.mode }, '', hashFor({ view: 'highlights', record: rec0, hl: true }));
        }
        if (pid) {
          hlOpenPerson(pid, hp.ev, { fromHistory: reload });
          if (reload) history.replaceState({ ...hs0, mode: state.mode }, '', hashFor({ view: 'highlights', person: pid, ev: hp.ev, hl: true }));
        }
      }
      else {
        if (hp.view === 'map') setMode('map', { noHash: true });
        const path = !pid && state.mode === 'map' && hp.path && state.model.byId.has(hp.path) ? hp.path : null;
        const under = rec0 && hs0 && hs0.stack && state.model.byId.has(hs0.stack) ? hs0.stack : null;
        if (pid) select(pid);
        else if (rec0) { if (under) select(under, { fromHistory: true }); openRecord(rec0, { fromHistory: true, keepHl: false, stack: under }); }
        else if (path) setJourney(path, { fit: true });
        history.replaceState({ mode: state.mode, ...(state.stack ? { stack: state.stack.id } : {}) }, '', hashFor({ person: pid, path, record: rec0 }));
      }
      // `&img=`: reopen that picture. A reload keeps its own entry (Back already leads to the
      // page under the picture); a shared link gets the page as an entry first, so Back
      // closes the picture instead of leaving the site.
      const r = hp.img || (hs0 && hs0.lb) ? lbResolve(hp, hs0) : null;
      if (r) { openLightbox(r.items, r.i, { fromHistory: true }); lbWriteEntry(!(hs0 && hs0.lb)); }
    } else if (!state.userMoved && state.mode !== 'map') {
      fitView(true, !state.fitAll);
    }
    if (document.body.classList.contains('panel-open')) {
      if (state.panelMode === 'place') renderPlacePanel();
      else if (state.panelMode === 'record') renderRecordPanel();
      else if (state.selected && state.model.byId.has(state.selected)) renderPanel();
      else closePanel();
    }
    if (state.mode === 'map') scheduleMapOverlay();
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

  async function pollRecords() {
    let text = '';
    try {
      const res = await fetch(`${RECORDS_URL}?_=${Date.now()}`, { cache: 'no-store' });
      text = res.ok ? await res.text() : '';
    } catch (_) { return false; }
    if (text === state.recordsText) return false;
    let doc = null;
    if (text) { try { doc = JSON.parse(text); } catch (_) { return false; } }   // mid-write: keep the last good one
    state.recordsText = text;
    state.records = recordsModel(doc);
    state.recordsLoaded = true;
    syncViewBtns();
    runPendingView();
    if (state.data && state.model) renderLog();   // the log links to records
    return true;
  }

  async function poll() {
    let mediaChanged = false;
    try { mediaChanged = await pollMedia(); } catch (_) { mediaChanged = false; }
    try { if (await pollRecords()) mediaChanged = true; } catch (_) { /* keep the last records */ }
    try { if (await pollPlaces()) mediaChanged = true; } catch (_) { /* keep the last gazetteer */ }
    try { await pollHighlights(); } catch (_) { /* keep the last highlights */ }
    try { if (await pollProfessions() && state.hl) state.hlDirty = true; } catch (_) { /* keep the last professions */ }
    try { if (await pollTabData('names') && state.hl) state.hlDirty = true; } catch (_) { /* keep the last names */ }
    try { if (await pollTabData('journeys') && state.hl) state.hlDirty = true; } catch (_) { /* keep the last journeys */ }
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
      if (state.hl && (mediaChanged || treeChanged || state.hlDirty)) { state.hlDirty = false; try { renderHighlights(); } catch (e) { console.error(e); } }
      setTimeout(poll, POLL_MS);
    }
  }

  // ------------------------------------------------------------------ controls

  const relBtn = $('relatives');
  function syncRelBtn() {
    relBtn.setAttribute('aria-pressed', String(state.showRelatives));
    relBtn.disabled = !isCards() || state.mode === 'full';
    relBtn.style.display = relBtn.disabled ? 'none' : '';   // hidden where it does nothing (full tree, fan)
    relBtn.classList.toggle('latent', isCards() && state.lod === 'compact');
    const what = 'spouses, and brothers and sisters of ancestors';
    relBtn.title = state.mode === 'fan' ? 'Siblings and spouses appear in the chart (switch from Fan to Chart)'
      : state.lod === 'compact' ? `Show ${what} (R): they appear when you zoom in` : `Show ${what} (R)`;
  }
  function toggleRelatives() {
    if (!isCards() || state.mode === 'full') return;
    state.showRelatives = !state.showRelatives;
    localStorage.setItem('tree.relatives', state.showRelatives ? '1' : '0');
    syncRelBtn();
    if (state.data) render();
  }
  relBtn.addEventListener('click', toggleRelatives);

  function setMode(mode, opts = {}) {
    if (mode === 'full' && mode !== state.mode) state.root = null;   // the full tree has no root
    if (mode === state.mode) return;
    const prev = state.mode;
    state.mode = mode;
    if (mode !== 'map') localStorage.setItem('tree.mode', mode);
    else if (prev !== 'map') state.treeMode = prev;   // the tree the map was opened from (its root stays in state.root)
    // switching views rewrites the address in place (no new history entry)
    if (!opts.fromHistory && !opts.noHash) {
      const hp = parseHash();
      history.replaceState({ ...(history.state || {}), mode }, '', hashFor({ view: mode, person: hp.person, place: mode === 'map' ? hp.place : null, path: mode === 'map' ? hp.path : null }));
    }
    document.body.classList.toggle('mode-fan', mode === 'fan');
    document.body.classList.toggle('mode-map', mode === 'map');
    syncViewBtns();
    renderRootChip();
    syncRelBtn();
    hideTip();
    syncNavPills();
    if (mode === 'map') {
      fanLayer.textContent = '';
      showMap();
      if (state.panelMode === 'person' && state.selected) setJourney(state.selected, { fit: false });
      return;
    }
    if (prev === 'map') { state.journey = null; if (state.panelMode === 'place') closePanel({ fromHistory: !!opts.fromHistory }); }
    // the full tree, or a root changed while away, needs another chart
    if (state.model && chartSig() !== state.chartSig) {
      if (relayout()) { startAnimation(state.targets); syncRelBtn(); renderOverview(); }
    }
    if (!state.chart) return;
    if (mode === 'fan') renderFan(); else fanLayer.textContent = '';
    updateGenLabels();
    // With a person's card open, that person becomes the focus of the tree view.
    const pid = state.panelMode === 'person' && document.body.classList.contains('panel-open') ? state.selected : null;
    if (pid && state.model && state.model.byId.has(pid)) {
      const key = (state.selectedKey && state.targets.has(state.selectedKey) ? state.selectedKey : null) || state.chart.firstKey.get(pid) || null;
      state.selectedKey = key;
      for (const el of state.els.values()) el.classList.toggle('selected', el.dataset.id === pid);
      applyFocus();
      renderPanel();   // the relation word follows the view (none in the full tree)
      fitView(false);
      state.userMoved = true; state.fitAll = false;
      if (key) setTimeout(() => centerOn(key, true), 60);
      return;
    }
    applyFocus();
    if (mode === 'full') { readableFullView(true); return; }
    state.userMoved = false; state.fitAll = true;
    fitView(true);
  }
  // A view button: from the Highlights page it is a new page (a history entry), so Back returns.
  // Tree ('full') is the full tree, also from inside a person's tree.
  // Coming back from the map or Highlights, Tree returns to the tree that was left (full, or a
  // person's chart or fan, with its root); pressed inside the tree, it goes to the full tree.
  function chooseView(mode) {
    if ((mode === 'records' || mode === 'highlights') && !viewReady(mode)) { state.pendingView = mode; return; }
    state.pendingView = null;
    if (mode === 'records') { if (state.hl) { if (state.hlTab !== 'reclist') switchHlPage('reclist'); } else openHighlights({ tab: 'reclist' }); return; }
    if (mode === 'highlights') {
      if (state.hl && state.hlTab === 'reclist') { switchHlPage(state.hlLastTab || 'records'); return; }
      openHighlights(); return;
    }
    if (mode === 'full' && (state.hl || state.mode === 'map')) mode = state.mode !== 'map' ? state.mode : state.treeMode || 'full';
    if (!state.hl) { setMode(mode); return; }
    if (document.body.classList.contains('panel-open')) closePanel({ fromHistory: true });
    closeHighlights();
    if (mode !== state.mode) setMode(mode, { noHash: true });
    history.pushState({ mode: state.mode }, '', hashFor({}));
  }
  $('view-full').addEventListener('click', () => chooseView('full'));
  $('view-map').addEventListener('click', () => chooseView('map'));
  $('view-highlights').addEventListener('click', () => chooseView('highlights'));
  $('view-records').addEventListener('click', () => chooseView('records'));
  document.body.classList.toggle('mode-fan', state.mode === 'fan');
  syncViewBtns();
  syncRelBtn();

  const doFit = () => {
    if (state.mode === 'map') { fitMapExtent(map.extent === 'europe' ? 'all' : 'europe'); return; }
    state.userMoved = false; state.fitAll = true; fitView(true);
  };
  $('fit').addEventListener('click', doFit);
  const zoomBtn = (f) => () => {
    if (state.mode === 'map') { mapZoomCenter(f); return; }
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
      else if (e.key === '+' || e.key === '=') lbZoomBy(1.6);
      else if (e.key === '-' || e.key === '_') lbZoomBy(1 / 1.6);
      else if (e.key === '0') lbZoomTo(1, null, true);
      else return;
      e.preventDefault();
      return;
    }
    if (e.key === '/') { e.preventDefault(); focusSearch(); }
    else if (e.key === 'h' || e.key === 'H') { if (state.highlights) chooseView(state.hl && state.hlTab !== 'reclist' ? state.mode : 'highlights'); }
    else if (state.hl) { if (/^[mt]$/i.test(e.key)) chooseView(/m/i.test(e.key) ? 'map' : 'full'); else if (e.key === 'l' || e.key === 'L') $('log-toggle').click(); else if (e.key === 'Escape') closeCard(); }
    else if (e.key === 'Escape') closeCard();
    else if (e.key === 'f' || e.key === 'F') doFit();
    else if (e.key === 'r' || e.key === 'R') toggleRelatives();
    else if (e.key === 'v' || e.key === 'V') { if (state.mode === 'tree' || state.mode === 'fan') setMode(state.mode === 'fan' ? 'tree' : 'fan'); }
    else if (e.key === 't' || e.key === 'T') chooseView('full');
    else if (e.key === 'm' || e.key === 'M') setMode(state.mode === 'map' ? 'tree' : 'map');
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

  // occ: a person's own occupation text; prof / pocc: a Professions group's label / its
  // people's wording; stitle / skick / sbody: a Highlights story's title, kicker and text
  const KIND_W = { name: 10, hebrew: 8, aka: 8, place: 3, occ: 2, pname: 9, palias: 7, prof: 6, pocc: 3, stitle: 5, skick: 3, sbody: 1, rtitle: 4, rref: 3 };
  let searchIdx = null, searchIdxModel = null, searchIdxPlaces = null, searchIdxProf = null, searchIdxHl = null, searchIdxRec = null;
  function searchIndex() {
    const m = state.model;
    if (!m) return [];
    if (searchIdxModel === m && searchIdxPlaces === state.places && searchIdxProf === state.prof && searchIdxHl === state.highlights && searchIdxRec === state.records) return searchIdx;
    searchIdxRec = state.records;
    searchIdxModel = m;
    searchIdxPlaces = state.places;
    searchIdxProf = state.prof;
    searchIdxHl = state.highlights;
    searchIdx = [];
    // Highlights → Professions groups and Records stories (both live on the Highlights page)
    if (state.highlights) {
      for (const g of profGroups()) {
        const fields = [];
        const add = (kind, text) => { const t = str(text).trim(); if (t && !fields.some((f) => f.f === fold(t))) fields.push({ kind, text: t, f: fold(t) }); };
        add('prof', g.label);
        for (const e of g.entries) add('pocc', e.occupation);
        searchIdx.push({ kind: 'prof', id: g.id, label: g.label, icon: g.icon, cat: g.cat, n: g.people, fields });
      }
      for (const it of state.highlights.items) {
        if (!hlStoryId(it)) continue;
        const fields = [];
        const add = (kind, text) => { const t = str(text).trim(); if (t) fields.push({ kind, text: t, f: fold(t) }); };
        add('stitle', it.title);
        add('skick', it.kicker);
        add('sbody', it.body);
        searchIdx.push({ kind: 'story', id: hlStoryId(it), title: str(it.title), body: str(it.body), fields });
      }
    }
    // Records (data/records.json), by title and reference: a hit opens the record view.
    for (const r of state.records ? state.records.list : []) {
      const fields = [];
      const add = (kind, text) => { const t = str(text).trim(); if (t && !fields.some((f) => f.f === fold(t))) fields.push({ kind, text: t, f: fold(t) }); };
      add('rtitle', r.title);
      add('rref', r.reference);
      searchIdx.push({ kind: 'record', id: r.id, r, n: (Array.isArray(r.people) ? r.people.length : 0), fields });
    }
    // Places from the gazetteer that someone is linked to: "Place" rows that open the map.
    const pidx = placeIndex();
    if (pidx) for (const [id, b] of pidx.byPlace) {
      const pl = placeById(id);
      if (!pl) continue;
      const fields = [];
      const add = (kind, text) => { const t = str(text).trim(); if (t && !fields.some((f) => f.f === fold(t))) fields.push({ kind, text: t, f: fold(t) }); };
      add('pname', pl.name);
      for (const n of pl.local_names || []) add('palias', n);
      add('palias', pl.modern_name);
      for (const n of pl.aliases || []) add('palias', n);
      searchIdx.push({ kind: 'place', id, pl, n: b.people.size, line: b.line, fields });
    }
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
      if (typeof p.occupation === 'string') add('occ', p.occupation, 'Work');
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
    const ch = statChart();
    const out = [];
    for (const e of searchIndex()) {
      if (e.kind === 'place') {
        let score = 0, alias = null;
        for (const t of toks) {
          let best = 0, bestF = null;
          for (const fd of e.fields) { const sc = scoreField(fd, t); if (sc > best) { best = sc; bestF = fd; } }
          if (!best) { score = 0; break; }
          score += best;
          if (bestF.kind === 'palias' && !alias) alias = bestF.text;
        }
        if (score) out.push({ kind: 'place', id: e.id, pl: e.pl, n: e.n, line: e.line, score: score + Math.min(e.n, 20) / 10, toks, alias });
        continue;
      }
      if (e.kind === 'record') {
        let score = 0, sub = null;
        for (const t of toks) {
          let best = 0, bestF = null;
          for (const fd of e.fields) { const sc = scoreField(fd, t); if (sc > best) { best = sc; bestF = fd; } }
          if (!best) { score = 0; break; }
          score += best;
          if (bestF.kind === 'rref' && !sub) sub = bestF.text;
        }
        if (score) out.push({ kind: 'record', id: e.id, r: e.r, n: e.n, score: score + Math.min(e.n, 6) / 10, toks, sub });
        continue;
      }
      if (e.kind === 'prof' || e.kind === 'story') {
        // a profession: the group's label, or one of its people's own wording (shown under it);
        // a story: its title, kicker or text (a snippet around the first hit in the text)
        let score = 0, sub = null;
        for (const t of toks) {
          let best = 0, bestF = null;
          for (const fd of e.fields) { const sc = scoreField(fd, t); if (sc > best) { best = sc; bestF = fd; } }
          if (!best) { score = 0; break; }
          score += best;
          if ((bestF.kind === 'pocc' || bestF.kind === 'sbody') && !sub) sub = bestF.text;
        }
        if (score) out.push({ ...e, fields: undefined, score: score + (e.kind === 'prof' ? Math.min(e.n, 10) / 20 : 0), toks, sub });
        continue;
      }
      let score = 0, place = null, nameHit = false;
      let ok = true;
      for (const t of toks) {
        let best = 0, bestF = null;
        for (const fd of e.fields) { const s = scoreField(fd, t); if (s > best) { best = s; bestF = fd; } }
        if (!best) { ok = false; break; }
        score += best;
        if (bestF.kind === 'place' || bestF.kind === 'occ') { if (!place) place = bestF; } else nameHit = true;
      }
      if (!ok) continue;
      const key = ch ? ch.firstKey.get(e.id) : null;
      if (key) score += 2;
      out.push({ id: e.id, p: e.p, score, key, place: nameHit && !place ? null : place, toks });
    }
    const label = (r) => (r.kind === 'place' ? r.pl.name : r.kind === 'prof' ? r.label : r.kind === 'story' ? r.title : r.kind === 'record' ? r.r.title : displayName(r.p));
    // people, places, professions, stories: each kind ranks among its own by score; a kind's
    // rows follow the people and places unless their match is as strong (a label that starts
    // with the query outranks people who only lived there or worked so)
    const RANK = { place: 0, prof: 1, story: 2, record: 3 };
    out.sort((a, b) => b.score - a.score
      || (RANK[a.kind] ?? -1) - (RANK[b.kind] ?? -1)
      || (a.key ? a.key.split('.').length : 99) - (b.key ? b.key.split('.').length : 99)
      || label(a).localeCompare(label(b)));
    const kind = (k) => out.filter((r) => (r.kind || 'person') === k);
    const places = kind('place').slice(0, 4), profs = kind('prof').slice(0, 3), stories = kind('story').slice(0, 3), recs = kind('record').slice(0, 4);
    const people = kind('person').slice(0, Math.max(6, 13 - places.length - profs.length - stories.length - recs.length));
    return out.filter((r) => places.includes(r) || people.includes(r) || profs.includes(r) || stories.includes(r) || recs.includes(r));
  }

  // A short stretch of a story's text around the first hit (whole words, with ellipses).
  function snippet(text, toks, len = 110) {
    const t = str(text).replace(/\s+/g, ' ').trim();
    const { s, map } = foldMap(t);
    let at = -1;
    for (const k of toks) { const i = s.indexOf(k); if (i >= 0 && (at < 0 || i < at)) at = i; }
    if (at < 0 || t.length <= len) return t.length <= len ? t : t.slice(0, t.lastIndexOf(' ', len)) + ' …';
    const c = map[at];
    let a = Math.max(0, c - Math.round(len * 0.35));
    if (a > 0) { const sp = t.indexOf(' ', a); a = sp >= 0 && sp < c ? sp + 1 : a; }
    let b = Math.min(t.length, a + len);
    if (b < t.length) { const sp = t.lastIndexOf(' ', b); b = sp > c ? sp : b; }
    return (a > 0 ? '… ' : '') + t.slice(a, b) + (b < t.length ? ' …' : '');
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
    if (state.mode === 'full') return { rel: '', line: homeLine(r.id) };   // no root: life dates only
    // relative to the current root, like the panel
    if (rerooted()) { const ri = relInfo(r.id, r.key); return { rel: ri.title, line: ri.line }; }
    if (r.key) return { rel: relationLabel(r.key).title, line: lineOfKey(r.key) };
    const ch = state.home, m = state.model;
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
      put(list, H('li', { class: 'sr-empty', role: 'presentation' }, state.model ? `Nothing matches “${q}”` : 'Loading…'));
      showList(true);
      search.status.textContent = 'No results';
      return;
    }
    search.results.forEach((r, i) => {
      if (r.kind === 'prof' || r.kind === 'story') {
        const prof = r.kind === 'prof';
        const sub = prof
          ? (r.sub && fold(r.sub) !== fold(r.label) ? H('span', { class: 'sr-place' }, highlight(r.sub, r.toks)) : null)
          : H('span', { class: 'sr-snip' }, highlight(snippet(r.sub || r.body, r.toks), r.toks));
        put(list, H('li', {
          class: `sr-item sr-hlrow sr-${r.kind}row`, role: 'option', id: 'sr-opt-' + i, 'aria-selected': 'false',
          style: '--lc: var(--ink2)',
          onmousedown: (e) => e.preventDefault(),
          onclick: () => openResult(i),
          onmousemove: () => { if (search.active !== i) setActive(i); },
        },
          prof ? (profIcon(r.icon) || H('i', { class: 'sr-prof', 'aria-hidden': 'true' })) : H('i', { class: 'sr-story', 'aria-hidden': 'true' }),
          H('span', { class: 'sr-main' },
            H('span', { class: 'sr-name' }, highlight(prof ? r.label : r.title, r.toks)),
            H('span', { class: 'sr-meta' }, prof ? ['Profession', r.cat, plural(r.n, 'person', 'people')].filter(Boolean).join(' · ') : 'Story · Highlights'),
            sub)));
        return;
      }
      if (r.kind === 'record') {
        put(list, H('li', {
          class: 'sr-item sr-hlrow sr-recrow', role: 'option', id: 'sr-opt-' + i, 'aria-selected': 'false',
          style: '--lc: var(--ink2)',
          onmousedown: (e) => e.preventDefault(),
          onclick: () => openResult(i),
          onmousemove: () => { if (search.active !== i) setActive(i); },
        },
          H('i', { class: 'sr-rec', 'aria-hidden': 'true' }),
          H('span', { class: 'sr-main' },
            H('span', { class: 'sr-name' }, highlight(r.r.title, r.toks)),
            H('span', { class: 'sr-meta' }, ['Record', recKindLabel(r.r), str(r.r.date), r.n ? plural(r.n, 'person', 'people') : ''].filter(Boolean).join(' · ')),
            r.sub ? H('span', { class: 'sr-place' }, highlight(r.sub, r.toks)) : null)));
        return;
      }
      if (r.kind === 'place') {
        const today = r.pl.modern_name && fold(r.pl.modern_name) !== fold(r.pl.name) ? `today ${r.pl.modern_name}` : '';
        put(list, H('li', {
          class: 'sr-item sr-placerow', role: 'option', id: 'sr-opt-' + i, 'aria-selected': 'false',
          style: `--lc: ${r.line ? `var(--l-${r.line})` : 'var(--ink2)'}`,
          onmousedown: (e) => e.preventDefault(),
          onclick: () => openResult(i),
          onmousemove: () => { if (search.active !== i) setActive(i); },
        },
          H('i', { class: 'sr-pin', 'aria-hidden': 'true' }),
          H('span', { class: 'sr-main' },
            H('span', { class: 'sr-name' }, highlight(r.pl.name, r.toks)),
            H('span', { class: 'sr-meta' }, ['Place', [today, r.pl.country].filter(Boolean).join(', '), plural(r.n, 'person', 'people')].filter(Boolean).join(' · ')),
            r.alias && fold(r.alias) !== fold(r.pl.name) ? H('span', { class: 'sr-place' }, 'Also ', highlight(r.alias, r.toks)) : null)));
        return;
      }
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
          H('span', { class: 'sr-meta' }, [rel === 'Relative' && years ? '' : rel, years].filter(Boolean).join(' · ')),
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
    if (r.kind === 'place') { openPlace(r.id); return; }
    if (r.kind === 'prof') { hlGoTo('professions', { prof: r.id }); return; }
    if (r.kind === 'story') { hlGoTo('records', { story: r.id }); return; }
    if (r.kind === 'record') { openRecord(r.id); return; }
    goToPerson(r.id, { push: true });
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
    if (document.body.classList.contains('panel-open')) syncPeek();
    resizeT = setTimeout(() => { if (state.mode === 'map') return; if (!state.userMoved) fitView(false, !state.fitAll); else updateGenLabels(); }, 120);
  });

  // refresh relative timestamps
  setInterval(() => {
    if (!state.data) return;
    renderHeader();
    for (const t of document.querySelectorAll('#log-list time, #status-text time')) t.textContent = relTime(t.getAttribute('datetime'));
  }, 20000);

  // ------------------------------------------------------------------ places (gazetteer)

  // data/places.json (built by research/build_places.py) maps every raw place string in
  // tree.json to canonical places with coordinates. Strings it does not know yet fall back to
  // an alias match, so a place typed into tree.json today still links if its name is known.
  const PLACES_URL = 'data/places.json';
  const WORLD_URL = 'data/world.json';
  const hasOwn = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  async function pollPlaces() {
    let text = '';
    try {
      const res = await fetch(`${PLACES_URL}?_=${Date.now()}`, { cache: 'no-store' });
      text = res.ok ? await res.text() : '';
    } catch (_) { return false; }
    if (!text || text === state.placesText) return false;
    let pj = null;
    try { pj = JSON.parse(text); } catch (_) { return false; }   // mid-write: keep the last good copy
    if (!pj || typeof pj !== 'object' || !pj.places || typeof pj.places !== 'object') return false;
    state.placesText = text;
    state.places = pj;
    placeCache.clear();
    aliasRe = null;
    return true;
  }
  const placeById = (id) => (state.places && hasOwn(state.places.places, id) ? state.places.places[id] : null);

  let aliasRe = null, aliasMap = null;
  function aliasMatcher() {
    if (aliasRe || !state.places) return aliasRe;
    aliasMap = new Map();
    const P = state.places.places;
    for (const id in P) {
      const pl = P[id];
      const names = [pl.name, ...(pl.local_names || []), ...(pl.aliases || [])];
      if (pl.modern_name && !/,/.test(pl.modern_name)) names.push(pl.modern_name);
      for (const a of names) {
        const f = fold(str(a));
        if (f.length < 4 || !/^[a-z]/.test(f)) continue;   // Latin-script names of 4+ letters only
        if (!aliasMap.has(f)) aliasMap.set(f, id);
      }
    }
    const keys = [...aliasMap.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
    aliasRe = keys.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${keys.join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null;
    return aliasRe;
  }
  // Known place names inside free text, as ranges of the original string.
  function matchPlaces(text) {
    const re = aliasMatcher();
    if (!re || !text) return [];
    const { s, map: mp } = foldMap(text);
    const out = [];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) out.push({ id: aliasMap.get(m[0]), start: mp[m.index], end: mp[m.index + m[0].length] });
    return out;
  }
  const placeCache = new Map();
  function placeIds(raw) {
    const s = str(raw);
    if (!s || !state.places) return [];
    if (placeCache.has(s)) return placeCache.get(s);
    let ids;
    const S2 = state.places.strings;
    if (hasOwn(S2, s)) ids = S2[s] && Array.isArray(S2[s].ids) ? S2[s].ids.filter((id) => placeById(id)) : [];
    else {
      ids = [];
      for (const mt of matchPlaces(s)) if (!ids.includes(mt.id)) ids.push(mt.id);
      for (const id of [...ids]) { const par = placeById(id).parent; if (par && ids.includes(par)) ids.splice(ids.indexOf(par), 1); }
    }
    placeCache.set(s, ids);
    return ids;
  }
  function placeDetail(raw) {
    const s = str(raw), S2 = state.places && state.places.strings;
    if (hasOwn(S2, s)) return S2[s] ? str(S2[s].detail) : '';
    const ids = placeIds(s);
    return ids.length && fold(s) !== fold(placeById(ids[0]).name) ? s : '';
  }

  // A place name as a link to the map (subtle dotted underline).
  function placeAnchor(id, text) {
    const pl = placeById(id);
    return H('a', {
      class: 'place-link', href: '#view=map&place=' + encodeURIComponent(id), title: `Show ${pl ? pl.name : 'this place'} on the map`,
      onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); openPlace(id, { peek: state.mode !== 'map' }); },
    }, text);
  }
  // A place field ("Kraków, ul. Starowiślna 36", "Bolechów -> Siberia"): each named stop links.
  function placeText(raw) {
    const s = str(raw);
    if (!s) return null;
    const ids = placeIds(s);
    if (!ids.length) return s;
    if (/->/.test(s)) {
      return s.split(/\s*->\s*/).flatMap((seg, i) => {
        const mt = placeIds(seg)[0] || (matchPlaces(seg)[0] || {}).id;
        return [i ? ' → ' : null, mt ? placeAnchor(mt, seg) : seg];
      }).filter(Boolean);
    }
    return placeAnchor(ids[0], s);
  }
  // Full names (two words or more) that belong to exactly one person, for linking names in
  // log entries that carry no explicit `links`.
  let nameRe = null, nameMap = null, nameModel = null;
  function personMatcher() {
    const m = state.model;
    if (!m) return null;
    if (nameModel === m) return nameRe;
    nameModel = m;
    const owners = new Map();
    for (const [id, p] of m.byId) {
      const names = new Set(nameVariants(p));
      for (const o of Array.isArray(p.other_names) ? p.other_names : []) names.add(str(o).replace(/\s*\([^)]*\)/g, '').trim());
      for (const n of names) {
        const f = fold(n).replace(/\s+/g, ' ').trim();
        if (f.split(' ').length < 2 || f.length < 6 || /unknown|unnamed/.test(f)) continue;
        if (!owners.has(f)) owners.set(f, new Set());
        owners.get(f).add(id);
      }
    }
    nameMap = new Map([...owners].filter(([, ids]) => ids.size === 1).map(([f, ids]) => [f, [...ids][0]]));
    const keys = [...nameMap.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
    nameRe = keys.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${keys.join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null;
    return nameRe;
  }
  function matchPeople(text) {
    const re = personMatcher();
    if (!re || !text) return [];
    const { s, map: mp } = foldMap(text);
    const out = [];
    re.lastIndex = 0;
    let mm;
    while ((mm = re.exec(s))) out.push({ id: nameMap.get(mm[0]), start: mp[mm.index], end: mp[mm.index + mm[0].length] });
    return out;
  }

  // Free text with known place names (and, optionally, people) turned into links.
  // links: [{text, id}] person links and [{text, record}] record links, taking precedence over
  // people found by name and places; inert: spans instead of
  // anchors (for text inside a button, which may not contain interactive elements).
  function linkedText(text, { links = null, places = true, inert = false, people = false } = {}) {
    const t = String(text == null ? '' : text);
    if (!t) return [];
    const ranges = [];
    const free = (a, b) => !ranges.some((r) => a < r.end && b > r.start);
    if (Array.isArray(links) && state.model) {
      for (const L of links) {
        const lt = L && L.text != null ? String(L.text) : '';
        if (!lt) continue;
        // {text, record}: a record link (research/log_record_links.py); `tail` ones sit in the
        // " See records: 1, 2." ending, so they are looked for from the end
        if (L.record != null) {
          const rid = String(L.record);
          if (!recordById(rid)) continue;
          const at = L.tail ? t.lastIndexOf(lt) : t.indexOf(lt);
          if (at < 0 || !free(at, at + lt.length)) continue;
          ranges.push({ start: at, end: at + lt.length, kind: 'record', id: rid });
          continue;
        }
        const id = L.id != null ? String(L.id) : '';
        if (!state.model.byId.has(id)) continue;
        const at = t.indexOf(lt);
        if (at < 0 || !free(at, at + lt.length)) continue;
        ranges.push({ start: at, end: at + lt.length, kind: 'person', id });
      }
    }
    if (people) for (const mt of matchPeople(t)) if (free(mt.start, mt.end)) ranges.push({ ...mt, kind: 'person' });
    if (places) for (const mt of matchPlaces(t)) if (free(mt.start, mt.end)) ranges.push({ ...mt, kind: 'place' });
    if (!ranges.length) return [t];
    ranges.sort((a, b) => a.start - b.start);
    const out = [];
    let i = 0;
    for (const r of ranges) {
      if (r.start > i) out.push(t.slice(i, r.start));
      const seg = t.slice(r.start, r.end);
      if (r.kind === 'person') {
        out.push(inert ? H('span', { class: 'log-plink', 'data-pid': r.id }, seg)
          : H('a', { class: 'log-plink', href: hashFor({ person: r.id }), title: `Open ${displayName(state.model.byId.get(r.id))}`,
            onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); closeRailOnPhone(); select(r.id, { center: true, push: true }); } }, seg));
      } else if (r.kind === 'record') {
        // a record link looks like a person link and opens the record in the same panel or sheet
        out.push(inert ? H('span', { class: 'log-plink log-rlink', 'data-rid': r.id }, seg)
          : H('a', { class: 'log-plink log-rlink', href: hashFor({ record: r.id }), title: `Open the record: ${str(recordById(r.id).title)}`,
            onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); closeRailOnPhone(); openRecord(r.id); } }, seg));
      } else {
        out.push(inert ? H('span', { class: 'place-link', 'data-place': r.id }, seg) : placeAnchor(r.id, seg));
      }
      i = r.end;
    }
    if (i < t.length) out.push(t.slice(i));
    return out;
  }

  // ------------------------------------------------------------------ place index

  const EV_WORD = {
    birth: 'Born', death: 'Died', marriage: 'Married', residence: 'Lived', census: 'Census', holocaust: 'Holocaust',
    deportation: 'Deported', aliyah: 'Aliyah', emigration: 'Emigrated', immigration: 'Immigrated', migration: 'Moved',
    education: 'Studied', occupation: 'Worked', military: 'Served', 'labor camp': 'Labour camp', evacuation: 'Evacuated',
    survival: 'Survived', liberation: 'Liberated', return: 'Returned', document: 'Record', repatriation: 'Repatriated',
    refugee: 'Refugee', flight: 'Fled', childhood: 'Childhood', naming: 'Named', war: 'War', family: 'Family', event: 'Event', note: 'Note',
  };
  function evWord(it) {
    if (it.type === 'death') {
      const f = fold(it.raw + ' ' + it.text);
      if (/murder|killed|ghetto|auschwitz|shoah/.test(f)) return 'Murdered';
      if (/buried|cemetery/.test(f)) return 'Died · buried';
    }
    return EV_WORD[it.type] || cap(it.type || 'event');
  }
  const EV_CATS = [['all', 'All'], ['born', 'Born'], ['married', 'Married'], ['lived', 'Lived'], ['moved', 'Moved'], ['died', 'Died']];
  function evCat(it) {
    const t = it.type;
    if (t === 'birth') return 'born';
    if (t === 'marriage') return 'married';
    if (t === 'death' || t === 'holocaust') return 'died';
    if (['residence', 'census', 'occupation', 'education', 'childhood', 'document'].includes(t)) return 'lived';
    return 'moved';
  }

  function personLine(pid) {
    const key = state.home && state.home.firstKey.get(pid);
    if (key) return lineOfKey(key);
    return searchRelation({ id: pid, key: null }).line;
  }

  // place id -> { items, people, y0, y1, line } and person id -> their placed items.
  function placeIndex() {
    const m = state.model;
    if (!m || !state.places) return null;
    const pi = state.pIdx;
    if (pi && pi.model === m && pi.places === state.places && pi.chart === state.home) return pi;
    const byPlace = new Map(), byPerson = new Map(), lineOf = new Map();
    for (const [pid, p] of m.byId) {
      const list = [];
      const evs = Array.isArray(p.events) ? p.events.filter((e) => e && typeof e === 'object') : [];
      // a dated "death" event without a place must not hide the place on the death record
      const hasType = (t) => evs.some((e) => str(e.type).toLowerCase() === t && placeIds(e.place).length);
      const add = (raw, type, date, text, ord) => {
        const ids = placeIds(raw);
        if (!ids.length) return;
        const it = { pid, raw: str(raw), type, date: str(date), y: yearOf(date), k: dateKey(date), text: str(text), ids, ord };
        list.push(it);
        // A place lists only what happened there: not notes or relatives' events, and not
        // records of another village that is only located by it ("Odmęt, near Szczucin").
        const S2 = state.places.strings, ent = hasOwn(S2, it.raw) ? S2[it.raw] : null;
        if (type === 'note' || type === 'family' || (ent && ent.near)) return;
        for (const id of ids) {
          if (!byPlace.has(id)) byPlace.set(id, { items: [], people: new Set() });
          const b = byPlace.get(id);
          b.items.push(it);
          b.people.add(pid);
        }
      };
      const b = lifeObj(p.birth), d = lifeObj(p.death);
      if (!hasType('birth')) add(b.place, 'birth', b.date, '', 0);
      evs.forEach((e, i) => add(e.place, str(e.type).toLowerCase() || 'event', e.date, e.text, 1 + i));
      if (p.death != null && !hasType('death')) add(d.place, 'death', d.date, '', 1e4);
      byPerson.set(pid, list);
    }
    for (const b of byPlace.values()) {
      const ys = b.items.map((i) => i.y).filter(Boolean);
      b.y0 = ys.length ? Math.min(...ys) : null;
      b.y1 = ys.length ? Math.max(...ys) : null;
      b.line = dominantLine(b.people, lineOf);
    }
    return (state.pIdx = { model: m, places: state.places, chart: state.home, byPlace, byPerson, lineOf });
  }
  function dominantLine(people, cache) {
    const c = {};
    for (const pid of people) {
      if (!cache.has(pid)) cache.set(pid, personLine(pid) || 'none');
      const L = cache.get(pid);
      c[L] = (c[L] || 0) + 1;
    }
    let best = null, bn = 0;
    for (const L in c) if (c[L] > bn) { best = L; bn = c[L]; }
    return best && best !== 'none' && bn / people.size >= 0.5 ? best : null;
  }
  const yearRange = (y0, y1) => (y0 ? (y0 === y1 ? String(y0) : `${y0}–${y1}`) : '');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // A sortable number for the loose dates in the records: "1914-05", "1916-10-30 (…)",
  // "before 1916", "c. 1930", "1916–1930" / "1942-46" (a range sorts at its middle).
  function dateKey(d) {
    const s = str(d);
    if (!s) return null;
    const shift = /^(bef\.?|before)\b/i.test(s) ? -0.5 : /^(aft\.?|after)\b/i.test(s) ? 0.5 : 0;
    let m = s.match(/(\d{4})-(\d{2})(?:-(\d{2}))?(?!\d)/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return +m[1] + (+m[2] - 1) / 12 + (m[3] ? (+m[3] - 1) / 372 : 1 / 24) + shift;
    m = s.match(/(\d{4})\s*[–—-]\s*(\d{4}|\d{2})(?!\d)/);
    if (m) {
      const y1 = +m[1];
      const y2 = m[2].length === 2 ? Math.floor(y1 / 100) * 100 + +m[2] : +m[2];
      if (y2 > y1) return (y1 + y2) / 2 + shift;
    }
    const y = yearOf(s);
    return y == null ? null : y + 0.5 + shift;   // a bare year sits mid-year
  }

  // A person's moves in date order: birth first, death last, dated events between.
  function journeyOf(pid) {
    const idx = placeIndex();
    const list = (idx && idx.byPerson.get(pid)) || [];
    const rank = (it) => (it.type === 'birth' ? 0 : it.type === 'death' ? 2 : 1);
    // undated events are skipped (they cannot be placed in the sequence); birth first, death last
    const its = list.filter((it) => it.type !== 'note' && it.type !== 'family' && (it.y || it.type === 'birth' || it.type === 'death'))
      .sort((a, z) => rank(a) - rank(z) || (a.k ?? 1e9) - (z.k ?? 1e9) || a.ord - z.ord);
    const stops = [];
    for (const it of its) {
      for (const id of it.ids) {
        const last = stops[stops.length - 1];
        if (last && last.id === id) { if (it.y) last.years.push(it.y); continue; }
        stops.push({ id, years: it.y ? [it.y] : [] });
      }
    }
    return stops.filter((s) => placeById(s.id));
  }

  // ------------------------------------------------------------------ map: projection & view

  const MAP_W = 1000;                     // world units across 360° of longitude
  const MK_MIN = 0.9, MK_MAX = 2400;
  const EUROPE = [-1.5, 30.5, 42, 58.6];  // opening extent: Europe and Israel (lon0, lat0, lon1, lat1)
  const mapSvg = $('map'), mapLand = $('map-land'), mapOver = $('map-over');
  const map = { view: { x: 0, y: 0, k: 6 }, anim: null, world: null, worldState: 'none', fitted: false, els: new Map(), raf: 0, extent: 'europe', detail: null, detailState: '' };
  const projX = (lon) => (lon + 180) / 360 * MAP_W;
  const projY = (lat) => {
    const f = clamp(lat, -85, 85) * Math.PI / 180;
    return MAP_W / (2 * Math.PI) * (Math.PI - Math.log(Math.tan(Math.PI / 4 + f / 2)));
  };
  const plXY = (pl) => [projX(pl.lon), projY(pl.lat)];
  const scr = (wx, wy) => [wx * map.view.k + map.view.x, wy * map.view.k + map.view.y];

  // Visible part of the map: minus the side panel on desktop, above the bottom sheet on phones.
  function mapBox() {
    const r = mapSvg.getBoundingClientRect();
    const open = document.body.classList.contains('panel-open');
    let w = r.width, h = r.height;
    if (open && !isPhone()) { const pw = Math.min(PANEL_W, r.width); if (r.width - pw >= 360) w = r.width - pw; }
    if (open && isPhone()) {
      h = Math.max(150, sheetTop() - r.top);
    }
    // phones: the life-path card spans the width, so fit below it
    const base = isPhone() ? 64 : 58;
    let top = base;
    const jc = state.journey && isPhone() ? $('map-journey') : null;
    if (jc && !jc.hidden) top = Math.max(base, jc.getBoundingClientRect().bottom - r.top + 10);
    return { w: Math.max(120, w), h: Math.max(120, h), top, left: r.left, rtop: r.top };
  }
  function viewForBounds(x0, y0, x1, y1, maxK = MK_MAX, pad = 36) {
    const b = mapBox();
    const top = b.top, bottom = isPhone() ? 16 : 56;
    pad = Math.min(pad, b.w * (state.journey ? 0.17 : 0.12), Math.max(4, (b.h - top - bottom) * 0.15));
    const k = clamp(Math.min((b.w - 2 * pad) / Math.max(1e-6, x1 - x0), (b.h - top - bottom - pad) / Math.max(1e-6, y1 - y0)), MK_MIN, maxK);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    return { k, x: b.w / 2 - cx * k, y: top + (b.h - top - bottom) / 2 - cy * k };
  }
  function boundsOfPlaces(ids) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) {
      const pl = placeById(id);
      if (!pl || pl.lat == null) continue;
      const [x, y] = plXY(pl);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return isFinite(x0) ? [x0, y0, x1, y1] : null;
  }
  // Keep the world on screen: no dragging or zooming out past the map's edges. On phones
  // with the sheet open, "on screen" means above the sheet, so a life path in the far south
  // can still be lifted into view.
  function clampMapView(v) {
    const r = mapSvg.getBoundingClientRect();
    const st = sheetTop();
    const w = r.width || 1, h = (st == null ? r.height : Math.max(150, Math.min(r.height, st - r.top))) || 1;
    const Y0 = projY(84), Y1 = projY(-58);
    const k = Math.max(v.k, w / MAP_W, h / (Y1 - Y0));
    const cl = (pos, size, lo, hi) => {
      const a = size - hi * k, b = -lo * k;           // allowed range of the offset
      return a > b ? (a + b) / 2 : clamp(pos, a, b);
    };
    return { k, x: cl(v.x, w, 0, MAP_W), y: cl(v.y, h, Y0, Y1) };
  }
  function setMapView(v) {
    v = clampMapView(v);
    map.view = v;
    mapLand.setAttribute('transform', `translate(${v.x.toFixed(2)},${v.y.toFixed(2)}) scale(${v.k.toFixed(5)})`);
    if (map.detailState === 'ready') updateDetailVis(v);
    scheduleMapOverlay();
  }
  function animateMap(to, dur = 650) {
    stopMapAnim();
    if (REDUCED || !mapShown()) dur = 0;
    const from = { ...map.view };
    // Zoom in log space so big zoom changes feel even.
    const lk0 = Math.log(from.k), lk1 = Math.log(to.k);
    const b = mapBox();
    const cx = b.w / 2, cy = b.h / 2;
    const wf = [(cx - from.x) / from.k, (cy - from.y) / from.k], wt = [(cx - to.x) / to.k, (cy - to.y) / to.k];
    const t0 = performance.now();
    const a = map.anim = { cancelled: false };
    const step = (now) => {
      if (a.cancelled) return;
      const t = dur ? Math.min(1, (now - t0) / dur) : 1;
      const e = ease(t);
      const k = Math.exp(lk0 + (lk1 - lk0) * e);
      const wx = wf[0] + (wt[0] - wf[0]) * e, wy = wf[1] + (wt[1] - wf[1]) * e;
      setMapView(t < 1 ? { k, x: cx - wx * k, y: cy - wy * k } : to);
      if (t < 1) requestAnimationFrame(step); else if (map.anim === a) map.anim = null;
    };
    if (!dur) { setMapView(to); map.anim = null; return; }
    requestAnimationFrame(step);
  }
  function stopMapAnim() { if (map.anim) { map.anim.cancelled = true; map.anim = null; } }
  function mapZoomAt(f, sx, sy) {
    const v = map.view;
    const k = clamp(v.k * f, MK_MIN, MK_MAX);
    const wx = (sx - v.x) / v.k, wy = (sy - v.y) / v.k;
    setMapView({ k, x: sx - wx * k, y: sy - wy * k });
  }
  function mapZoomCenter(f) {
    const b = mapBox();
    const v = map.view;
    const k = clamp(v.k * f, MK_MIN, MK_MAX);
    const wx = (b.w / 2 - v.x) / v.k, wy = (b.h / 2 - v.y) / v.k;
    animateMap({ k, x: b.w / 2 - wx * k, y: b.h / 2 - wy * k }, 260);
  }
  function fitMapExtent(which, animate = true) {
    map.extent = which;
    let bb;
    if (which === 'all') {
      const idx = placeIndex();
      bb = idx ? boundsOfPlaces([...idx.byPlace.keys()]) : null;
    }
    if (!bb) bb = [projX(EUROPE[0]), projY(EUROPE[3]), projX(EUROPE[2]), projY(EUROPE[1])];
    const v = viewForBounds(...bb, MK_MAX, which === 'all' ? 28 : 8);
    if (animate) animateMap(v); else setMapView(v);
    syncExtentBtns();
  }
  function syncExtentBtns() {
    for (const b of document.querySelectorAll('[data-extent]')) b.setAttribute('aria-pressed', String(b.dataset.extent === map.extent));
  }
  function flyToPlace(id, members) {
    const pl = placeById(id);
    if (!pl || pl.lat == null) return;
    map.extent = null; syncExtentBtns();
    const ids = members && members.length > 1 ? members : [id];
    const bb = boundsOfPlaces(ids);
    let v;
    if (ids.length > 1 && bb && (bb[2] - bb[0] > 0.02 || bb[3] - bb[1] > 0.02)) v = viewForBounds(...bb, 90, 70);
    else {
      const b = mapBox();
      // a quarter of a city (Kazimierz, Podgórze) needs street-level zoom to stand apart
      const k = clamp(Math.max(map.view.k, pl.parent ? 900 : 40), MK_MIN, MK_MAX);
      const [x, y] = plXY(pl);
      v = { k, x: b.w / 2 - x * k, y: b.top + (b.h - b.top) / 2 - y * k };
    }
    animateMap(v);
  }
  const mapShown = () => state.mode === 'map';

  // ------------------------------------------------------------------ map: basemap

  async function loadWorld() {
    if (map.worldState !== 'none') return;
    map.worldState = 'loading';
    try {
      const res = await fetch(WORLD_URL);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      map.world = await res.json();
      map.worldState = 'ready';
      buildLand(map.world);
    } catch (e) {
      map.worldState = 'none';
      console.warn('Basemap unavailable', e);
    }
  }
  // The West Bank and Gaza (Natural Earth's "Palestine") have provisional boundaries, drawn
  // dashed rather than as country borders. A border line is one of theirs when nearly all
  // its points lie on that outline (exactly at 1:50m, within ~5 km at 1:10m).
  let dspWorld = null, dspSegs = [];
  function isDisputed(line, world) {
    if (!world || !line || line.length < 2) return false;
    if (dspWorld !== world) {
      dspWorld = world; dspSegs = [];
      const f = (world.features || []).find((x) => x.properties && x.properties.name === 'Palestine');
      if (f && f.geometry && f.geometry.type === 'MultiPolygon') {
        for (const poly of f.geometry.coordinates) {
          const r = poly[0];
          for (let i = 1; i < r.length; i++) dspSegs.push([r[i - 1], r[i]]);
        }
      }
    }
    if (!dspSegs.length) return false;
    const T = 0.05;
    const near = (p) => {
      if (p[0] < 34.1 || p[0] > 35.7 || p[1] < 31.1 || p[1] > 32.65) return false;
      return dspSegs.some(([a, b]) => {
        const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
        const t = L ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L, 0, 1) : 0;
        return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) < T;
      });
    };
    let n = 0;
    for (const p of line) if (near(p)) n++;
    return n >= 0.85 * line.length;
  }
  function buildLand(world) {
    mapLand.textContent = '';
    const pt = (c) => `${projX(c[0]).toFixed(2)},${projY(c[1]).toFixed(2)}`;
    const land = S('g', { class: 'm-land' }, mapLand);
    // Land is fill only (no strokes, so clip edges never show); coasts and borders are
    // separate line layers.
    const lines = { _borders: '', _coast: '', _dsp: '' };
    for (const f of world.features || []) {
      const g = f.geometry;
      if (!g) continue;
      const name = (f.properties && f.properties.name) || '';
      if (g.type === 'MultiPolygon') {
        const d = g.coordinates.map((poly) => poly.map((r) => 'M' + r.map(pt).join('L') + 'Z').join('')).join('');
        S('path', { d, class: name === '_land110' ? 'm-land110' : 'm-country' }, land);
      } else if (g.type === 'MultiLineString') {
        const key = name === '_coast' ? '_coast' : '_borders';
        for (const l of g.coordinates) lines[key === '_borders' && isDisputed(l, world) ? '_dsp' : key] += 'M' + l.map(pt).join('L');
      }
    }
    S('path', { d: lines._coast, class: 'm-coast' }, mapLand);
    S('path', { d: lines._borders, class: 'm-border' }, mapLand);
    S('path', { d: lines._dsp, class: 'm-border m-dsp' }, mapLand);
  }

  // ------------------------------------------------------------------ map: zoomed-in detail (1:10m)
  // Rivers, lakes, 1:10m coasts and borders, and reference towns, loaded on the first zoom-in.
  const DETAIL_URL = 'data/detail.json';
  const DETAIL_K = 9;                                   // load, and show the main rivers, from here
  const HI_K = 24;                                      // swap 1:50m land for 1:10m inside the detail region
  const RIVER_K = [[9, 6, 'r1'], [16, 9, 'r2'], [32, 99, 'r3']];   // [min k, max scalerank, class]
  const TOWN_STEPS = [[10, 4], [18, 6], [32, 8], [60, 10]];       // [min k, max scalerank]
  const townRank = (k) => { let r = -1; for (const [k0, rk] of TOWN_STEPS) if (k >= k0) r = rk; return r; };
  // Historical regions, hand-placed, italic: [label, lon, lat, minK, maxK]
  const REGION_LABELS = [
    ['Galicia', 22.6, 49.72, 7, 45], ['Subcarpathia', 23.45, 48.33, 9, 70], ['Samogitia', 22.3, 55.78, 9, 70],
    ['Courland', 22.4, 56.86, 9, 70], ['Transvaal', 28.6, -25.0, 6, 60],
  ];
  async function loadDetail() {
    if (map.detailState) return;
    map.detailState = 'loading';
    try {
      const res = await fetch(DETAIL_URL);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      map.detail = await res.json();
      map.detailState = 'ready';
      buildDetail(map.detail);
      updateDetailVis(map.view);
      scheduleMapOverlay();
    } catch (e) {
      map.detailState = '';
      console.warn('Map detail unavailable', e);
    }
  }
  function buildDetail(d) {
    const old = mapLand.querySelector('.m-detail');
    if (old) old.remove();
    const pt = (c) => `${projX(c[0]).toFixed(3)},${projY(c[1]).toFixed(3)}`;
    const ring = (r) => 'M' + r.map(pt).join('L') + 'Z';
    const line = (l) => 'M' + l.map(pt).join('L');
    const g = S('g', { class: 'm-detail' });
    mapLand.insertBefore(g, mapLand.querySelector('.m-coast'));
    S('path', { class: 'm-land10', d: d.land.map(ring).join('') }, g);
    const bucket = (rank) => (RIVER_K.find(([, r]) => rank <= r) || RIVER_K[RIVER_K.length - 1])[2];
    for (const [, , cls] of RIVER_K) {
      S('path', { class: 'm-lake ' + cls, d: d.lakes.filter(([rk]) => bucket(rk) === cls).map(([, r]) => ring(r)).join('') }, g);
    }
    for (const [, , cls] of RIVER_K) {
      S('path', { class: 'm-river ' + cls, d: d.rivers.filter(([rk]) => bucket(rk) === cls).map(([, l]) => line(l)).join('') }, g);
    }
    S('path', { class: 'm-coast10', d: d.coast.map(line).join('') }, g);
    const dsp = d.borders.map((l) => isDisputed(l, map.world));
    S('path', { class: 'm-border10', d: d.borders.filter((l, i) => !dsp[i]).map(line).join('') }, g);
    S('path', { class: 'm-border10 m-dsp', d: d.borders.filter((l, i) => dsp[i]).map(line).join('') }, g);
  }
  const unprojX = (x) => x / MAP_W * 360 - 180;
  const unprojY = (y) => (2 * Math.atan(Math.exp(Math.PI - y * 2 * Math.PI / MAP_W)) - Math.PI / 2) * 180 / Math.PI;
  // Zoom classes on the svg pick which detail layers show; the 1:10m land replaces the
  // 1:50m only when the whole view lies inside the detail region (so no edge can show).
  function updateDetailVis(v) {
    const cl = mapSvg.classList;
    const ready = map.detailState === 'ready';
    for (const [k0, , cls] of RIVER_K) cl.toggle('z' + cls, ready && v.k >= k0);
    let hi = false;
    if (ready && v.k >= HI_K) {
      const r = mapSvg.getBoundingClientRect();
      const lon0 = unprojX(-v.x / v.k), lon1 = unprojX((r.width - v.x) / v.k);
      const lat1 = unprojY(-v.y / v.k), lat0 = unprojY((r.height - v.y) / v.k);
      hi = map.detail.boxes.some((b) => lon0 >= b[0] && lon1 <= b[2] && lat0 >= b[1] && lat1 <= b[3]);
    }
    cl.toggle('hi', hi);
  }
  // Names of the family's places, so a reference town never doubles one.
  function famPlaceNames() {
    if (map.famNamesFor === state.places) return map.famNames;
    const set = new Set();
    for (const pl of Object.values((state.places && state.places.places) || {})) {
      for (const n of [pl.name, pl.modern_name, ...(pl.local_names || []), ...(pl.aliases || [])]) if (n) set.add(fold(String(n)));
    }
    map.famNamesFor = state.places;
    map.famNames = set;
    return set;
  }

  // Country names, hand-placed: [label, lon, lat, minK, maxK]
  const COUNTRY_LABELS = [
    ['Poland', 19.4, 52.2, 3, 60], ['Ukraine', 31.5, 49.0, 3, 60], ['Hungary', 19.2, 47.1, 4, 80], ['Lithuania', 23.9, 55.35, 5, 80],
    ['Latvia', 25.6, 56.85, 5, 80], ['Belarus', 28.0, 53.6, 4, 60], ['Germany', 10.4, 51.0, 3, 60], ['Austria', 14.6, 47.55, 6, 80],
    ['Czechia', 15.4, 49.8, 6, 80], ['Slovakia', 19.6, 48.75, 7, 90], ['Romania', 25.0, 45.9, 4, 60], ['Italy', 12.6, 43.0, 3, 60],
    ['Netherlands', 5.6, 52.4, 7, 90], ['Belgium', 4.6, 50.6, 8, 90], ['France', 2.4, 46.6, 3, 60], ['Israel', 34.95, 30.9, 6, 80],
    ['Turkey', 34.0, 39.1, 3, 40], ['Russia', 40.0, 56.5, 2, 30], ['Kazakhstan', 67.0, 48.0, 1.5, 40], ['Egypt', 29.8, 26.8, 3, 40],
    ['South Africa', 24.0, -30.3, 1.2, 40], ['United States', -78.5, 38.0, 1.2, 30], ['Greece', 22.0, 39.4, 5, 60], ['Syria', 38.5, 35.0, 5, 60],
  ];

  // ------------------------------------------------------------------ map: overlay (bubbles, labels, arcs)

  const bubbleR = (n) => Math.min(19, 3.2 + 2.5 * Math.sqrt(Math.max(1, n)));
  function scheduleMapOverlay() {
    if (map.raf) return;
    map.raf = requestAnimationFrame(() => { map.raf = 0; drawMapOverlay(); });
  }

  // Bubbles merge when they would overlap a lot; the biggest place hosts the cluster.
  function mapClusters(idx) {
    const pts = [];
    for (const [id, b] of idx.byPlace) {
      const pl = placeById(id);
      if (!pl || pl.lat == null) continue;
      const [x, y] = scr(...plXY(pl));
      pts.push({ id, pl, b, n: b.people.size, x, y });
    }
    // a city counts its quarters (Kraków with Kazimierz and Podgórze) when choosing the host
    const wt = new Map(pts.map((p) => [p.id, p.n]));
    for (const p of pts) if (p.pl.parent && wt.has(p.pl.parent)) wt.set(p.pl.parent, wt.get(p.pl.parent) + p.n);
    pts.sort((a, z) => wt.get(z.id) - wt.get(a.id) || a.id.localeCompare(z.id));
    const cl = [];
    for (const p of pts) {
      const r = bubbleR(p.n);
      const host = cl.find((c) => Math.hypot(c.x - p.x, c.y - p.y) < (c.r + r) * 0.62);
      if (host) {
        host.members.push(p.id);
        for (const pid of p.b.people) host.people.add(pid);
        host.items += p.b.items.length;
        host.r = bubbleR(host.people.size);
      } else {
        cl.push({ id: p.id, pl: p.pl, x: p.x, y: p.y, r, members: [p.id], people: new Set(p.b.people), items: p.b.items.length, b: p.b });
      }
    }
    for (const c of cl) c.line = c.members.length > 1 ? dominantLine(c.people, idx.lineOf) : c.b.line;
    return cl;
  }

  function drawMapOverlay() {
    if (!mapShown()) return;
    const idx = placeIndex();
    const over = mapOver;
    const box = mapSvg.getBoundingClientRect();
    if (!idx) { over.textContent = ''; return; }
    const v = map.view;
    if (v.k >= DETAIL_K && !map.detailState && map.worldState === 'ready') loadDetail();
    const clusters = mapClusters(idx);
    const journey = state.journey ? journeyOf(state.journey) : null;
    const jset = new Set(journey ? journey.map((s) => s.id) : []);
    const sel = state.panelMode === 'place' ? state.placeSel : null;

    // layers, kept in a fixed order
    let gArcs = over.querySelector('.m-arcs'), gMk = over.querySelector('.m-marks'), gLab = over.querySelector('.m-labels');
    if (!gArcs) {
      over.textContent = '';
      gLab = null;
      S('g', { class: 'm-clabels' }, over);
      S('g', { class: 'm-towns' }, over);
      gMk = S('g', { class: 'm-marks' }, over);
      gArcs = S('g', { class: 'm-arcs' }, over);
      gLab = S('g', { class: 'm-labels' }, over);
    }
    const gC = over.querySelector('.m-clabels');

    // bubbles (keyed, so hover and focus survive redraws)
    const seen = new Set();
    for (const c of clusters) {
      seen.add(c.id);
      let g = map.els.get(c.id);
      if (!g || !g.isConnected) {
        g = S('g', { class: 'mk', 'data-place': c.id, tabindex: '0', role: 'button' }, gMk);
        S('circle', { class: 'mk-hit' }, g);
        S('circle', { class: 'mk-b' }, g);
        map.els.set(c.id, g);
      }
      const inJ = c.members.some((m) => jset.has(m));
      const isSel = sel && c.members.includes(sel);
      g.setAttribute('transform', `translate(${c.x.toFixed(1)},${c.y.toFixed(1)})`);
      g.setAttribute('class', `mk ln-${c.line || 'none'}${isSel ? ' sel' : ''}${journey && !inJ ? ' dim' : ''}${inJ ? ' inj' : ''}`);
      g.setAttribute('aria-label', `${c.pl.name}${c.members.length > 1 ? ` and ${c.members.length - 1} nearby` : ''}: ${plural(c.people.size, 'person', 'people')}`);
      g.dataset.members = c.members.join(',');
      g.firstChild.setAttribute('r', Math.max(c.r, 22));
      g.lastChild.setAttribute('r', c.r.toFixed(1));
    }
    for (const [id, g] of map.els) if (!seen.has(id)) { g.remove(); map.els.delete(id); }
    // biggest on the bottom, so small neighbours stay clickable
    for (const c of clusters) gMk.appendChild(map.els.get(c.id));

    // journey arcs
    gArcs.textContent = '';
    const boxes = [];   // occupied label space, screen coords
    for (const c of clusters) boxes.push([c.x - c.r, c.y - c.r, c.x + c.r, c.y + c.r, c.id, 'b']);
    if (journey && journey.length) {
      const P = journey.map((s) => { const pl = placeById(s.id); const [x, y] = scr(...plXY(pl)); return { ...s, pl, x, y }; });
      for (let i = 1; i < P.length; i++) {
        const a = P[i - 1], b = P[i];
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
        if (d < 2) continue;
        const bend = Math.min(0.28 * d, 160);
        const cx = (a.x + b.x) / 2 + (dy / d) * bend, cy = (a.y + b.y) / 2 - (dx / d) * bend;
        // stop the arrow just short of the destination dot
        const tx = b.x - cx, ty = b.y - cy, tl = Math.hypot(tx, ty) || 1;
        const ex = b.x - (tx / tl) * 5, ey = b.y - (ty / tl) * 5;
        S('path', { class: 'm-arc', d: `M${a.x.toFixed(1)},${a.y.toFixed(1)}Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`, 'marker-end': 'url(#m-arrow)' }, gArcs);
      }
      const placedStops = new Map();
      P.forEach((s, i) => {
        const key = `${Math.round(s.x)},${Math.round(s.y)}`;
        S('circle', { class: 'm-stop', cx: s.x.toFixed(1), cy: s.y.toFixed(1), r: 3.4 }, gArcs);
        const yrs = s.years.length ? yearRange(Math.min(...s.years), Math.max(...s.years)).replace(/–(\d\d)(\d\d)$/, (m0, c1, y2) => (String(Math.min(...s.years)).slice(0, 2) === c1 ? '–' + y2 : m0)) : '';
        const lbl = `${i + 1}${yrs ? ' · ' + yrs : ''}`;
        const n = placedStops.get(key) || 0;
        placedStops.set(key, n + 1);
        const tx = s.x + 7, ty = s.y - 7 - n * 12;
        S('text', { class: 'm-stop-t', x: tx.toFixed(1), y: ty.toFixed(1) }, gArcs).textContent = lbl;
        const w = textW(lbl, `600 10.5px ${SANS}`);
        boxes.push([tx - 1, ty - 10, tx + w + 1, ty + 2, s.id]);
      });
    }

    // labels: callouts for a few key places at the overview zoom, then names, largest first
    gLab.textContent = '';
    // big places may sit over a neighbour's bubble (never over another label)
    const hits = (bx, labelsOnly) => boxes.some((o) => bx[0] < o[2] && bx[2] > o[0] && bx[1] < o[3] && bx[3] > o[1] && o[4] !== bx[4] && !(labelsOnly && o[5] === 'b'));
    const inView = (bx) => bx[0] >= 4 && bx[1] >= 52 && bx[2] <= box.width - 4 && bx[3] <= box.height - 4;
    const placeLabel = (c) => {
      const big = c.people.size >= 8;
      const label = c.members.length > 1 ? `${c.pl.name} +${c.members.length - 1}` : c.pl.name;
      const font = big ? `600 12.5px ${SANS}` : `500 11.5px ${SANS}`;
      const w = textW(label, font), h = big ? 13 : 12;
      const cand = [[c.x + c.r + 4, c.y + h / 2 - 2], [c.x - c.r - 4 - w, c.y + h / 2 - 2], [c.x - w / 2, c.y - c.r - 4], [c.x - w / 2, c.y + c.r + h]];
      for (const [x, y] of cand) {
        const bx = [x - 1, y - h + 1, x + w + 1, y + 3, c.id];
        if (!inView(bx) || hits(bx, big)) continue;
        S('text', { class: `m-label${big ? ' big' : ''}${sel && c.members.includes(sel) ? ' sel' : ''}`, x: x.toFixed(1), y: y.toFixed(1), 'data-place': c.id }, gLab).textContent = label;
        boxes.push(bx);
        return true;
      }
      return false;
    };
    // Callouts: one key place per family line, at the overview zoom only.
    const callCands = [];
    if (!journey && !sel && v.k >= 3 && v.k <= 16) {
      const used = new Set();
      for (const c of clusters.filter((x) => x.line && x.people.size >= 6).sort((x, z) => z.people.size - x.people.size)) {
        if (callCands.length >= 3) break;
        if (used.has(c.line)) continue;
        used.add(c.line);
        callCands.push(c);
      }
    }
    const order = clusters.slice().sort((x, z) => (sel && z.members.includes(sel)) - (sel && x.members.includes(sel)) || jset.has(z.id) - jset.has(x.id) || z.people.size - x.people.size);
    const done = new Set(callCands.map((c) => c.id));
    // the biggest names first, then the callouts, then everything else that fits
    for (const c of order) if (!done.has(c.id) && c.people.size >= 6) { placeLabel(c); done.add(c.id); }
    const callouts = new Set();
    for (const c of callCands) {
      const ys = c.members.flatMap((m) => { const bb = idx.byPlace.get(m); return bb ? [bb.y0, bb.y1] : []; }).filter(Boolean);
      const dec = ys.length ? `${Math.floor(Math.min(...ys) / 10) * 10}s–${Math.floor(Math.max(...ys) / 10) * 10}s` : '';
      const l1 = c.pl.name, l2 = `${lineLabel(c.line)} line${dec ? ', ' + dec : ''}`;
      const w = Math.max(textW(l1, `700 12px ${SANS}`), textW(l2, `400 11.5px ${SANS}`)) + 4;
      let ok = false;
      for (const [ox, oy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const lx = c.x + ox * (c.r + 34), ly = c.y + oy * (c.r + 30);
        const tx = ox < 0 ? lx - w : lx;
        const bx = [tx - 2, ly - 13, tx + w + 2, ly + 17, c.id];
        if (!inView(bx) || hits(bx)) continue;
        const ex = c.x + ox * c.r * 0.72, ey = c.y + oy * c.r * 0.72;
        S('path', { class: 'm-leader', d: `M${ex.toFixed(1)},${ey.toFixed(1)}L${lx.toFixed(1)},${(ly + 2).toFixed(1)}` }, gLab);
        const t = S('text', { class: 'm-callout', x: tx.toFixed(1), y: ly.toFixed(1), 'data-place': c.id }, gLab);
        S('tspan', { class: 'm-callout-h', x: tx.toFixed(1) }, t).textContent = l1;
        S('tspan', { x: tx.toFixed(1), dy: '14' }, t).textContent = l2;
        boxes.push(bx);
        callouts.add(c.id);
        ok = true;
        break;
      }
      if (!ok) placeLabel(c);
    }
    for (const c of order) if (!done.has(c.id)) placeLabel(c);
    // historical regions, then reference towns: always after the family's places
    gC.textContent = '';
    for (const [name, lon, lat, k0, k1] of REGION_LABELS) {
      if (v.k < k0 || v.k > k1) continue;
      const [x, y] = scr(projX(lon), projY(lat));
      const txt = name.toUpperCase();
      const w = textW(txt, `italic 400 11px Georgia, serif`) + txt.length * 2.4;
      const bx = [x - w / 2, y - 10, x + w / 2, y + 3, '_r' + name];
      if (!inView(bx) || hits(bx)) continue;
      S('text', { class: 'm-region', x: x.toFixed(1), y: y.toFixed(1) }, gC).textContent = txt;
      boxes.push(bx);
    }
    const gT = over.querySelector('.m-towns');
    gT.textContent = '';
    if (map.detailState === 'ready' && v.k >= TOWN_STEPS[0][0]) {
      const maxR = townRank(v.k), fam = famPlaceNames();
      let count = 0;
      for (const [name, lon, lat, rk] of map.detail.towns) {
        if (rk > maxR || count >= 140) break;                 // sorted by rank, biggest first
        const [x, y] = scr(projX(lon), projY(lat));
        if (x < 4 || y < 52 || x > box.width - 4 || y > box.height - 4) continue;
        if (fam.has(fold(name)) || clusters.some((c) => Math.hypot(c.x - x, c.y - y) < c.r + 6)) continue;
        const w = textW(name, `400 10.5px ${SANS}`);
        const dot = [x - 3, y - 3, x + 3, y + 3, '_t' + name];
        if (hits(dot)) continue;
        let at = null;
        for (const [tx, ty] of [[x + 5, y + 3.5], [x - 5 - w, y + 3.5], [x - w / 2, y - 6], [x - w / 2, y + 14]]) {
          const bx = [tx - 1, ty - 9, tx + w + 1, ty + 2.5, '_t' + name];
          if (inView(bx) && !hits(bx)) { at = [tx, ty, bx]; break; }
        }
        if (!at) continue;
        // fades in: faint just past its zoom step, full a little further in
        const kThr = (TOWN_STEPS.find(([, r]) => r >= rk) || TOWN_STEPS[0])[0];
        const op = clamp(0.4 + (v.k / kThr - 1) * 1.5, 0.4, 1);
        const g = S('g', { class: 'm-town', opacity: op.toFixed(2) }, gT);
        S('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 1.9 }, g);
        S('text', { x: at[0].toFixed(1), y: at[1].toFixed(1) }, g).textContent = name;
        boxes.push(at[2], dot);
        count++;
      }
    }
    // country names last, only where nothing else sits
    for (const [name, lon, lat, k0, k1] of COUNTRY_LABELS) {
      if (v.k < k0 || v.k > k1) continue;
      const [x, y] = scr(projX(lon), projY(lat));
      const txt = name.toUpperCase();
      const w = textW(txt, `500 10px ${SANS}`) + txt.length * 1.6;
      const bx = [x - w / 2, y - 9, x + w / 2, y + 2, '_c'];
      if (!inView(bx) || hits(bx)) continue;
      S('text', { class: 'm-country-l', x: x.toFixed(1), y: y.toFixed(1) }, gC).textContent = txt;
      boxes.push(bx);
    }
    renderMapUi(journey);
  }

  // HTML overlay: the journey caption and the size legend.
  function renderMapUi(journey) {
    const jb = $('map-journey');
    const sig = state.journey && journey ? state.journey + '|' + journey.map((s) => s.id).join('>') : '';
    if (jb._sig !== sig) {
      jb._sig = sig;
      jb.textContent = '';
      jb.hidden = !sig;
      if (sig) {
        const p = state.model.byId.get(state.journey);
        put(jb,
          H('div', { class: 'mj-k' }, 'Life path'),
          H('div', { class: 'mj-n' }, H('button', { type: 'button', class: 'mj-name', title: 'Open their card', onclick: () => select(String(p.id), { push: true }) }, displayName(p))),
          journey.length > 1
            ? H('ol', { class: 'mj-stops' }, journey.map((s) => H('li', null, H('button', { type: 'button', class: 'mj-stop', onclick: () => openPlace(s.id) }, placeById(s.id).name))))
            : H('div', { class: 'mj-none' }, journey.length ? `Only one place on record: ${placeById(journey[0].id).name}` : 'No mapped places on record yet'),
          H('button', { type: 'button', class: 'mj-close', 'aria-label': 'Hide the life path', onclick: () => {
            setJourney(null);
            if (parseHash().path) history.replaceState({ mode: 'map' }, '', hashFor({ view: 'map' }));
          } }, '×'));
      }
    }
  }

  function setJourney(pid, { fit = false } = {}) {
    state.journey = pid && state.model && state.model.byId.has(pid) ? pid : null;
    if (state.journey && fit) {
      const stops = journeyOf(state.journey);
      renderMapUi(stops);   // the card's height decides the room left for the path
      const bb = boundsOfPlaces(stops.map((s) => s.id));
      if (bb) {
        map.extent = null; syncExtentBtns();
        animateMap(viewForBounds(...bb, stops.length > 1 ? 40 : 22, stops.length > 1 ? 60 : 8));
      }
    }
    scheduleMapOverlay();
  }

  // ------------------------------------------------------------------ map: show / hide, place panel

  function showMap() {
    loadWorld();
    if (!map.fitted) { map.fitted = true; fitMapExtent('europe', false); }
    scheduleMapOverlay();
  }

  function openPlace(id, opts = {}) {
    const pl = placeById(id);
    if (!pl) return;
    const st = stackFor(opts, true);
    const hs0 = history.state || {};
    if (st === 'new') pushStack(); else if (!st) dropStack();
    closeHighlights();
    if (state.mode !== 'map') setMode('map', { noHash: true });
    state.panelMode = 'place';
    state.placeSel = id; state.recordSel = null;
    state.selected = null; state.selectedKey = null;
    for (const el of state.els.values()) el.classList.remove('selected');
    applyFocus();
    placeFilter.q = ''; placeFilter.cat = 'all';
    renderPlacePanel();
    pBody().scrollTop = 0;
    pScrollBox().classList.remove('scrolled');
    openPanel(opts.snap);
    if (opts.peek) setPeek(true);
    // (a place opened from the stacked card replaces it, entry and all)
    const replace = opts.replace || (st === 'top' && hs0.stack === state.stack.id);
    if (!opts.fromHistory) history[replace ? 'replaceState' : 'pushState']({ mode: 'map', ...(state.stack ? { stack: state.stack.id } : {}) }, '', hashFor({ view: 'map', place: id }));
    if (opts.fly !== false) setTimeout(() => flyToPlace(id, opts.members), 30);
    scheduleMapOverlay();
  }

  const placeFilter = { q: '', cat: 'all' };
  function renderPlacePanel() {
    const body = pBody();
    const id = state.placeSel, pl = placeById(id), idx = placeIndex();
    if (!pl) { closePanel(); return; }
    const b = placeBucket(id, idx);
    const scroll = body.scrollTop;
    body.textContent = '';
    const local = (pl.local_names || []).filter((n) => fold(n) !== fold(pl.name));
    const today = pl.modern_name && fold(pl.modern_name) !== fold(pl.name) ? `Today ${pl.modern_name}, ${pl.country}` : pl.country;
    const range = yearRange(b.y0, b.y1);
    // nearby places (within ~25 km) that also have people
    const near = [];
    if (idx) for (const [oid, ob] of idx.byPlace) {
      const o = placeById(oid);
      if (!o || oid === id || o.lat == null) continue;
      const km = Math.hypot((o.lat - pl.lat) * 111, (o.lon - pl.lon) * 111 * Math.cos(pl.lat * Math.PI / 180));
      if (km < 25) near.push({ id: oid, o, km, n: ob.people.size });
    }
    near.sort((a, z) => a.km - z.km);
    setSheetTitle(`Place · ${pl.country}`, pl.name, b.line);
    const list = H('div', { class: 'pl-list' });
    const chips = H('div', { class: 'pl-chips', role: 'group', 'aria-label': 'Filter by kind of event' });
    const cats = new Set(b.items.map(evCat));
    for (const [k, label] of EV_CATS) {
      if (k !== 'all' && !cats.has(k)) continue;
      put(chips, H('button', { type: 'button', class: 'pl-chip', 'aria-pressed': String(placeFilter.cat === k), onclick: (e) => {
        placeFilter.cat = k;
        for (const c of chips.children) c.setAttribute('aria-pressed', String(c === e.currentTarget));
        fillPlaceList(list, b);
      } }, label));
    }
    const input = H('input', { type: 'search', class: 'pl-filter', placeholder: 'Filter people and events', 'aria-label': 'Filter people and events', value: placeFilter.q,
      oninput: (e) => { placeFilter.q = e.target.value; fillPlaceList(list, b); } });
    put(body,
      H('div', { class: 'p-head' }, H('div', { class: 'p-head-text' },
        H('div', { class: 'p-kicker', style: b.line ? `--lc: var(--l-${b.line})` : null },
          b.line ? H('span', { class: 'p-line' }, `${lineLabel(b.line)} line`) : null, H('span', null, 'Place')),
        H('h2', { class: 'p-name' }, pl.name),
        local.length ? H('div', { class: 'pl-local' }, local.join(' · ')) : null,
        H('div', { class: 'p-life' }, [today, range].filter(Boolean).join(' · ')),
        H('div', { class: 'pl-counts' }, `${plural(b.people.size, 'person', 'people')} · ${plural(b.items.length, 'event', 'events')}`),
        // by coordinates, so old or renamed towns still land on the right spot
        Number.isFinite(pl.lat) && Number.isFinite(pl.lon)
          ? H('a', { class: 'pl-gmap', href: `https://www.google.com/maps/search/?api=1&query=${pl.lat},${pl.lon}`, target: '_blank', rel: 'noopener' },
            'Open in Google Maps', H('span', { class: 'ext' }, ' ↗'))
          : null)),
      pl.approx || pl.note ? H('p', { class: 'pl-note' }, [pl.note, pl.approx ? 'The position is approximate, to within a few kilometres.' : ''].filter(Boolean).join(' ')) : null,
      near.length ? H('div', { class: 'pl-near' }, H('span', { class: 'pl-near-k' }, near.length === 1 ? 'Nearby' : `${near.length} nearby places`),
        near.map((n) => H('button', { type: 'button', class: 'pl-near-b', onclick: () => openPlace(n.id, { replace: true }) }, n.o.name, H('span', null, ` ${n.n}`)))) : null,
      H('section', { class: 'p-section', 'data-sec': 'People & events' }, H('h3', null, 'People & events'),
        b.items.length > 4 ? input : null, cats.size > 1 ? chips : null, list));
    fillPlaceList(list, b);
    body.scrollTop = scroll;
    syncPeek();
  }

  // A place's records, with its quarters folded in (Kazimierz and Podgórze into Kraków).
  function placeBucket(id, idx) {
    const own = idx && idx.byPlace.get(id);
    const kids = idx ? [...idx.byPlace.keys()].filter((o) => o !== id && (placeById(o) || {}).parent === id) : [];
    if (!kids.length) return own || { items: [], people: new Set(), y0: null, y1: null, line: null };
    const items = [], people = new Set(), seen = new Set();
    for (const bb of [own, ...kids.map((k) => idx.byPlace.get(k))]) {
      if (!bb) continue;
      for (const it of bb.items) if (!seen.has(it)) { seen.add(it); items.push(it); people.add(it.pid); }
    }
    const ys = items.map((i) => i.y).filter(Boolean);
    return { items, people, y0: ys.length ? Math.min(...ys) : null, y1: ys.length ? Math.max(...ys) : null,
      line: (own && own.line) || dominantLine(people, idx.lineOf) };
  }

  function fillPlaceList(list, b) {
    list.textContent = '';
    const q = fold(placeFilter.q.trim());
    const m = state.model;
    const byP = new Map();
    for (const it of b.items) {
      if (placeFilter.cat !== 'all' && evCat(it) !== placeFilter.cat) continue;
      const p = m.byId.get(it.pid);
      if (!p) continue;
      if (q && !fold(`${displayName(p)} ${str(p.hebrew)} ${it.text} ${it.raw} ${evWord(it)}`).includes(q)) continue;
      if (!byP.has(it.pid)) byP.set(it.pid, []);
      byP.get(it.pid).push(it);
    }
    const rows = [...byP.entries()].map(([pid, its]) => ({ pid, its: its.sort((a, z) => (a.k ?? 1e9) - (z.k ?? 1e9) || a.ord - z.ord) }));
    rows.sort((a, z) => (a.its[0].k ?? 1e9) - (z.its[0].k ?? 1e9) || displayName(m.byId.get(a.pid)).localeCompare(displayName(m.byId.get(z.pid))));
    if (!rows.length) { put(list, H('p', { class: 'muted' }, b.items.length ? 'Nothing matches the filter.' : 'No one is linked to this place yet.')); return; }
    put(list, H('ul', { class: 'pl-people' }, rows.map(({ pid, its }) => {
      const p = m.byId.get(pid);
      const { rel, line } = searchRelation({ id: pid, key: state.home ? state.home.firstKey.get(pid) : null });
      return H('li', { class: 'pl-person', style: `--lc: ${line ? `var(--l-${line})` : 'var(--ink3)'}` },
        H('div', { class: 'pl-ph' },
          H('button', { type: 'button', class: `plink conf-${conf(p)}`, onclick: () => select(pid, { center: true, push: true }) }, displayName(p)),
          H('span', { class: 'plink-years' }, lifespan(p))),
        rel ? H('div', { class: 'pl-rel' }, rel) : null,
        H('ul', { class: 'pl-evs' }, its.map((it) => {
          const det = placeDetail(it.raw);
          return H('li', null,
            H('span', { class: 'pl-ev-d' }, shortDate(it.date) || '—'),
            H('span', { class: 'pl-ev-t' }, H('b', null, evWord(it)), it.text ? ` · ${it.text}` : '', det ? H('span', { class: 'pl-ev-x' }, det) : null));
        })));
    })));
  }

  function showOnMap(pid) {
    if (closeHighlights()) scheduleMapOverlay();
    history.pushState({ mode: 'map' }, '', hashFor({ view: 'map', person: pid }));
    setPeek(true);
    setMode('map', { noHash: true });
    setJourney(pid, { fit: true });
  }
  // Phones: lower the bottom sheet to its peek so the map shows (or lift it back to half).
  function setPeek(on) {
    if (!isPhone() || !document.body.classList.contains('panel-open')) return;
    if (on) setSheetSnap('peek'); else if (sheetSnap() === 'peek') setSheetSnap('half');
  }

  // ------------------------------------------------------------------ map: input

  (() => {
    const ptrs = new Map();
    let drag = null, pinch = null;
    const placeAt = (t) => { const el = t && t.closest && t.closest('[data-place]'); return el ? el.dataset.place : null; };
    mapSvg.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      stopMapAnim();
      hideTip();
      try { mapSvg.setPointerCapture(e.pointerId); } catch (_) {}
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) {
        const mk = e.target.closest && e.target.closest('.mk');
        drag = { x0: e.clientX, y0: e.clientY, v: { ...map.view }, moved: false, place: placeAt(e.target), members: mk ? mk.dataset.members : null, touch: e.pointerType !== 'mouse' };
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const r = mapSvg.getBoundingClientRect();
        pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top, v: { ...map.view } };
        if (drag) drag.moved = true;
      }
    });
    mapSvg.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) { if (e.pointerType === 'mouse') mapHover(e); return; }
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()];
        const r = mapSvg.getBoundingClientRect();
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
        const k = clamp(pinch.v.k * d / pinch.d0, MK_MIN, MK_MAX);
        const wx = (pinch.cx - pinch.v.x) / pinch.v.k, wy = (pinch.cy - pinch.v.y) / pinch.v.k;
        setMapView({ k, x: cx - wx * k, y: cy - wy * k });
        map.extent = null;
        return;
      }
      if (drag) {
        const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
        if (!drag.moved && Math.hypot(dx, dy) > (drag.touch ? 8 : 4)) { drag.moved = true; mapSvg.classList.add('dragging'); map.extent = null; syncExtentBtns(); }
        if (drag.moved) setMapView({ k: drag.v.k, x: drag.v.x + dx, y: drag.v.y + dy });
      }
    });
    const end = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (ptrs.size === 0 && drag) {
        mapSvg.classList.remove('dragging');
        if (!drag.moved && e.type === 'pointerup') {
          if (drag.place) openPlace(drag.place, { members: drag.members ? drag.members.split(',') : null, snap: 'peek' });
          else if (document.body.classList.contains('panel-open')) closePanel();
        }
        drag = null;
      } else if (ptrs.size === 1) {
        const [p] = [...ptrs.values()];
        drag = { x0: p.x, y0: p.y, v: { ...map.view }, moved: true, place: null };
      }
    };
    mapSvg.addEventListener('pointerup', end);
    mapSvg.addEventListener('pointercancel', end);
    mapSvg.addEventListener('pointerleave', () => hideTip());
    mapSvg.addEventListener('wheel', (e) => {
      e.preventDefault();
      hideTip();
      stopMapAnim();
      const r = mapSvg.getBoundingClientRect();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16; else if (e.deltaMode === 2) dy *= 400;
      dy = clamp(dy, -120, 120);
      mapZoomAt(Math.exp(-dy * (e.ctrlKey ? 0.012 : 0.0025)), e.clientX - r.left, e.clientY - r.top);
      map.extent = null; syncExtentBtns();
    }, { passive: false });
    mapSvg.addEventListener('dblclick', (e) => {
      if (placeAt(e.target)) return;
      const r = mapSvg.getBoundingClientRect();
      const v = map.view, k = clamp(v.k * 2, MK_MIN, MK_MAX), sx = e.clientX - r.left, sy = e.clientY - r.top;
      const wx = (sx - v.x) / v.k, wy = (sy - v.y) / v.k;
      animateMap({ k, x: sx - wx * k, y: sy - wy * k }, 300);
    });
    mapSvg.addEventListener('keydown', (e) => {
      const el = e.target.closest && e.target.closest('.mk');
      if (el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openPlace(el.dataset.place, { members: el.dataset.members.split(',') }); }
    });
    for (const b of document.querySelectorAll('[data-extent]')) b.addEventListener('click', () => fitMapExtent(b.dataset.extent));
  })();

  let mapTipId = null;
  function mapHover(e) {
    const el = e.target.closest && e.target.closest('.mk');
    if (!el) { if (mapTipId) { hideTip(); mapTipId = null; } return; }
    const idx = placeIndex();
    const id = el.dataset.place, members = (el.dataset.members || id).split(',');
    if (mapTipId !== el.dataset.members) {
      mapTipId = el.dataset.members;
      tip.textContent = '';
      const people = new Set();
      let n = 0, y0 = Infinity, y1 = -Infinity;
      for (const m of members) { const b = idx && idx.byPlace.get(m); if (!b) continue; b.people.forEach((p) => people.add(p)); n += b.items.length; if (b.y0) { y0 = Math.min(y0, b.y0); y1 = Math.max(y1, b.y1); } }
      const pl = placeById(id);
      put(tip,
        H('div', { class: 'tip-k' }, pl.country),
        H('div', { class: 'tip-n' }, pl.name),
        members.length > 1 ? H('div', { class: 'tip-p' }, 'With ' + members.slice(1).map((m) => placeById(m).name).join(', ')) : null,
        H('div', { class: 'tip-l' }, [plural(people.size, 'person', 'people'), plural(n, 'event', 'events'), isFinite(y0) ? yearRange(y0, y1) : ''].filter(Boolean).join(' · ')));
      tip.hidden = false;
    }
    const pad = 14, tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + tw > window.innerWidth - 8) x = e.clientX - tw - pad;
    if (y + th > window.innerHeight - 8) y = e.clientY - th - pad;
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // ------------------------------------------------------------------ highlights (#view=highlights)
  // data/highlights.json: an editorial page of the most striking records, each linked to the
  // people (their card in the tree), the places (the map) and the original record.

  async function pollHighlights() {
    let text = '';
    try {
      const res = await fetch(`${HL_URL}?_=${Date.now()}`, { cache: 'no-store' });
      text = res.ok ? await res.text() : '';
    } catch (_) { return false; }
    if (text === state.hlText) return false;
    let hd = null;
    if (text) {
      try { hd = JSON.parse(text); } catch (_) { return false; }   // mid-write: keep the last good copy
    }
    const items = hd && Array.isArray(hd.items) ? hd.items.filter((it) => it && typeof it === 'object' && str(it.title)) : [];
    state.hlText = text;
    state.highlights = items.length ? { ...hd, items } : null;
    state.hlLoaded = true;
    $('view-highlights').hidden = !state.highlights;
    syncViewBtns();
    runPendingView();
    if (!state.highlights && state.hl) chooseView(state.mode);
    else state.hlDirty = true;
    return true;
  }

  function syncViewBtns() {
    // Tree is pressed in the full tree and in a person's tree (chart or fan)
    for (const m of ['full', 'map']) $('view-' + m).setAttribute('aria-pressed', String(!state.hl && (m === 'full' ? state.mode !== 'map' : state.mode === m)));
    $('view-highlights').setAttribute('aria-pressed', String(state.hl && state.hlTab !== 'reclist'));
    $('view-records').setAttribute('aria-pressed', String(state.hl && state.hlTab === 'reclist'));
    // Shown from the first paint; hidden only once its data has loaded and turned out empty
    $('view-records').hidden = (state.hlLoaded && !state.highlights) || (state.recordsLoaded && !(state.records && state.records.list.length));
  }

  // A click on Records or Highlights before their data has arrived waits for it
  function viewReady(mode) {
    return !!state.highlights && (mode !== 'records' || !!(state.records && state.records.list.length));
  }
  function runPendingView() {
    const m = state.pendingView;
    if (!m) return;
    if (viewReady(m)) { state.pendingView = null; chooseView(m); }
    else if (state.hlLoaded && (m !== 'records' || state.recordsLoaded)) state.pendingView = null;
  }
  // Between the Records view and the Highlights page (both drawn in the #hl box): each keeps
  // its own scroll position; a history entry of its own.
  function switchHlPage(tab) {
    if (document.body.classList.contains('panel-open')) closePanel({ fromHistory: true });
    state.hlScrolls = { ...(state.hlScrolls || {}), [state.hlTab]: hlGetScroll() };
    if (state.hlTab !== 'reclist') state.hlLastTab = state.hlTab;
    state.hlTab = hlTabFor(tab);
    renderHighlights();
    syncViewBtns();
    hlSetScroll((state.hlScrolls || {})[state.hlTab] || 0);
    history.pushState({ mode: state.mode, hl: true }, '', hashFor({ view: 'highlights' }));
  }

  function openHighlights(opts = {}) {
    if (!state.highlights) return;
    const was = state.hl;
    // the toolbar opens Records; an address or history entry names its tab
    const tab = hlTabFor(opts.tab);
    const tabChanged = tab !== state.hlTab;
    const prevScroll = was ? hlGetScroll() : 0;
    if (opts.fromHistory || !was) state.hlTab = tab;
    state.hl = true;
    document.body.classList.add('mode-hl');
    document.documentElement.classList.add('hl-on');
    hlDocWas = hlIsDoc();
    if (document.body.classList.contains('panel-open') && !opts.keepPanel) closePanel({ fromHistory: true });
    hideTip();
    closeRailOnPhone();
    syncViewBtns();
    if (!was || state.hlDirty || tabChanged) { state.hlDirty = false; renderHighlights(); }
    const box = $('hl');
    box.hidden = false;
    // Back to the page restores where the reader was; a fresh visit starts at the top.
    // (`scroll`: the offset saved in the page's entry when a card was opened over it)
    const saved = Number.isFinite(opts.scroll) ? opts.scroll : null, left = (state.hlScrolls || {})[state.hlTab];
    if (!was) hlSetScroll(opts.fromHistory ? (Number.isFinite(left) ? left : saved || 0) : 0);
    else if (tabChanged) { if (saved == null) hlKeepTabs(prevScroll); else hlSetScroll(saved); }
    else if (saved != null && !state.hlNoScroll) hlSetScroll(saved);
    state.hlNoScroll = false;
    if (!opts.fromHistory && !opts.noPush && !was) history.pushState({ mode: state.mode, hl: true }, '', hashFor({ view: 'highlights' }));
  }

  // On phones Highlights scrolls as an ordinary page (html.hl-on in the stylesheet): the
  // masthead and toolbar scroll away with it and only the sticky tabs stay at the top, all
  // done by the browser, so nothing jumps. Elsewhere the #hl box is the scroller.
  const hlIsDoc = () => state.hl && isPhone();
  let hlDocWas = false;
  const hlGetScroll = () => (hlIsDoc() ? (document.scrollingElement || document.documentElement).scrollTop : $('hl').scrollTop);
  function hlSetScroll(v) {
    if (hlIsDoc()) (document.scrollingElement || document.documentElement).scrollTop = v;
    else $('hl').scrollTop = v;
  }
  // the scroller's top edge on screen and the inset where the sticky tabs stop
  const hlEdge = () => (hlIsDoc() ? { top: 0, pad: 0 }
    : { top: $('hl').getBoundingClientRect().top, pad: parseFloat(getComputedStyle($('hl')).paddingTop) || 0 });
  // After a tab switch the tabs stay where they were on screen: the same offset if the page
  // had not scrolled past its header, otherwise the new tab starts just under the tabs.
  function hlKeepTabs(prev) {
    const head = $('hl').querySelector('.hl-head');
    if (!head) { hlSetScroll(0); return; }
    const e = hlEdge();
    const stuck = head.getBoundingClientRect().bottom - e.top + hlGetScroll() - e.pad;
    hlSetScroll(Math.max(0, Math.min(prev, Math.round(stuck))));
  }
  window.addEventListener('resize', () => {
    if (!state.hl || hlIsDoc() === hlDocWas) return;
    const doc = (document.scrollingElement || document.documentElement);
    const v = hlDocWas ? doc.scrollTop : $('hl').scrollTop;
    hlDocWas = hlIsDoc();
    if (hlDocWas) { $('hl').scrollTop = 0; doc.scrollTop = v; } else { doc.scrollTop = 0; $('hl').scrollTop = v; }
  });

  function closeHighlights() {
    if (!state.hl) return false;
    state.hlScrolls = { ...(state.hlScrolls || {}), [state.hlTab]: hlGetScroll() };
    state.hl = false;
    document.body.classList.remove('mode-hl');
    document.documentElement.classList.remove('hl-on');
    (document.scrollingElement || document.documentElement).scrollTop = 0;
    $('hl').hidden = true;
    syncViewBtns();
    return true;
  }

  // The media.json entry for an image src (its caption, source and record link).
  function mediaBySrc(src) {
    const ppl = state.media && typeof state.media.people === 'object' && state.media.people ? state.media.people : {};
    for (const id in ppl) {
      const e = ppl[id];
      if (!e || typeof e !== 'object') continue;
      for (const raw of [e.portrait, ...(Array.isArray(e.images) ? e.images : [])]) {
        if (raw && raw.src === src) { const it = normItem(raw); if (it && it.src) return it; }
      }
    }
    return null;
  }

  // A highlight's picture, with its media.json caption, source and record link.
  function hlImage(it) {
    const s = it && safeMediaUrl(it.image);
    if (!s) return null;
    const img = mediaBySrc(s) || { src: s, link: '', caption: str(it.caption), source: str(it.credit), credit: '' };
    return str(it.caption) ? { ...img, caption: str(it.caption) } : { ...img };
  }
  // The Highlights page's pictures in page order (the list its viewer steps through).
  function highlightPics() {
    const hd = state.highlights;
    const pics = [];
    if (hd && Array.isArray(hd.items)) for (const it of hd.items) { const img = hlImage(it); if (img) img.n = pics.push(img) - 1; }
    return pics;
  }

  // data/professions.json (research/build_professions.py): the Professions tab.
  async function pollProfessions() {
    let text = '';
    try {
      const res = await fetch(`${PROF_URL}?_=${Date.now()}`, { cache: 'no-store' });
      text = res.ok ? await res.text() : '';
    } catch (_) { return false; }
    if (text === state.profText) return false;
    let pd = null;
    if (text) {
      try { pd = JSON.parse(text); } catch (_) { return false; }   // mid-write: keep the last good copy
    }
    const cats = pd && Array.isArray(pd.categories)
      ? pd.categories.filter((c) => c && typeof c === 'object' && str(c.title) && Array.isArray(c.entries) && c.entries.length) : [];
    state.profText = text;
    state.prof = cats.length ? { ...pd, categories: cats } : null;
    if (!state.prof && state.hlTab === 'professions') state.hlTab = 'records';
    return true;
  }

  // data/names.json (research/build_names.py) and data/journeys.json (research/build_journeys.py):
  // the Names and Journeys tabs. A missing or empty file hides its tab.
  async function pollTabData(kind) {
    const url = kind === 'names' ? NAMES_URL : JOURNEYS_URL;
    let text = '';
    try {
      const res = await fetch(`${url}?_=${Date.now()}`, { cache: 'no-store' });
      text = res.ok ? await res.text() : '';
    } catch (_) { return false; }
    if (text === state[kind + 'Text']) return false;
    let d = null;
    if (text) {
      try { d = JSON.parse(text); } catch (_) { return false; }   // mid-write: keep the last good copy
    }
    let ok = false;
    if (d && typeof d === 'object') {
      if (kind === 'names') {
        d.nodes = Array.isArray(d.nodes) ? d.nodes.filter((n) => n && typeof n === 'object' && str(n.key) && str(n.label)) : [];
        const keys = new Set(d.nodes.map((n) => str(n.key)));
        d.links = Array.isArray(d.links) ? d.links.filter((l) => l && keys.has(str(l.from)) && keys.has(str(l.to)) && l.from !== l.to) : [];
        ok = d.links.length > 0;
      } else {
        d.journeys = Array.isArray(d.journeys) ? d.journeys.filter((j) => j && typeof j === 'object' && Array.isArray(j.stops)
          && j.stops.filter((x) => x && Number.isFinite(x.lat) && Number.isFinite(x.lon)).length >= 2) : [];
        ok = d.journeys.length > 0;
      }
    }
    state[kind + 'Text'] = text;
    state[kind] = ok ? d : null;
    if (!ok && state.hlTab === kind) state.hlTab = 'records';
    return true;
  }
  // The Highlights tabs that have data, in order; and the tab an address may name.
  // ('records' is the stories tab, shown as 'Stories'; 'reclist' the list of all records)
  const HL_TABS = [['records', 'Stories'], ['professions', 'Professions'], ['names', 'Names'], ['journeys', 'Journeys']];
  const hlTabHas = (k) => k === 'records' || (k === 'reclist' ? !!(state.records && state.records.list.length) : k === 'professions' ? !!state.prof : k === 'names' ? !!state.names : k === 'journeys' ? !!state.journeys : false);
  const hlTabFor = (k) => (k && hlTabHas(k) ? k : 'records');

  // A tab of the Highlights page is its own history entry (#view=highlights&tab=professions).
  function setHlTab(tab) {
    tab = hlTabFor(tab);
    if (!state.hl || tab === state.hlTab) return;
    if (document.body.classList.contains('panel-open')) closePanel({ fromHistory: true });
    const prev = hlGetScroll();
    state.hlTab = tab;
    renderHighlights();
    hlKeepTabs(prev);
    history.pushState({ mode: state.mode, hl: true }, '', hashFor({ view: 'highlights' }));
  }

  // Open the Highlights page at one Professions group or Records story (from the search):
  // its own history entry (#view=highlights&tab=professions&prof=… / &story=…).
  function hlGoTo(tab, target) {
    if (!state.highlights || !hlTabHas(tab)) return;
    const stay = state.hl && state.hlTab === tab;
    if (!state.hl) openHighlights({ tab, noPush: true });
    else {
      if (document.body.classList.contains('panel-open')) closePanel({ fromHistory: true });
      if (!stay) { const prev = hlGetScroll(); state.hlTab = tab; renderHighlights(); hlKeepTabs(prev); }
    }
    history.pushState({ mode: state.mode, hl: true }, '', hashFor({ view: 'highlights', ...target }));
    hlScrollToTarget(target, stay);
  }
  // Scroll the Highlights page to a group or story (clear of the toolbar over the page's top
  // padding and of the sticky tabs) and flash it.
  let hlTargetOff = null;
  function hlScrollToTarget(t, smooth) {
    const id = t.prof ? 'prof-g-' + t.prof : t.story ? 'hl-' + t.story : null;
    if (!id || !state.hl) return;
    const box = $('hl');
    const go = (beh) => {
      const el = document.getElementById(id);
      if (!el || !state.hl || box.hidden || !box.contains(el)) return null;
      const tabs = box.querySelector('.hl-tabs');
      const e = hlEdge();
      const sc = hlIsDoc() ? (document.scrollingElement || document.documentElement) : box;
      const top = el.getBoundingClientRect().top - e.top + sc.scrollTop - e.pad - (tabs ? tabs.offsetHeight : 0) - 14;
      sc.scrollTo({ top: Math.max(0, Math.min(Math.round(top), sc.scrollHeight - sc.clientHeight)), behavior: beh });
      return el;
    };
    if (hlTargetOff) hlTargetOff();
    requestAnimationFrame(() => {
      const el = go(smooth ? 'smooth' : 'auto');
      if (!el) return;
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1800);
      // pictures may still be loading and move it (scroll anchoring does not hold it in
      // place): follow it for a moment, until the reader scrolls or presses anything
      const onLoad = () => go(smooth ? 'smooth' : 'auto');
      const ro = window.ResizeObserver && box.firstElementChild ? new ResizeObserver(onLoad) : null;
      const UI = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
      const stop = () => { box.removeEventListener('load', onLoad, true); for (const t of UI) window.removeEventListener(t, stop, true); if (ro) ro.disconnect(); hlTargetOff = null; };
      if (ro) ro.observe(box.firstElementChild);
      box.addEventListener('load', onLoad, true);
      for (const t of UI) window.addEventListener(t, stop, { capture: true, passive: true });
      hlTargetOff = stop;
      setTimeout(() => { if (hlTargetOff === stop) stop(); }, smooth ? 2500 : 2000);
    });
  }

  // Open a person's card over the Highlights page (and, with `ev`, scroll to and flash one of
  // their evidence cards). The page stays underneath; Back (or closing the card) returns to it.
  function hlOpenPerson(id, ev = null, opts = {}) {
    if (!state.model || !state.model.byId.has(id) || !state.hl) return;
    const hs = history.state || {};
    // the page's own entry keeps its scroll offset, for Back
    if (!opts.fromHistory && !hs.hlp) history.replaceState({ ...hs, hlScroll: hlGetScroll() }, '');
    select(id, { keepHl: true, ev: Number.isInteger(ev) ? ev : null, fromHistory: opts.fromHistory });
    if (Number.isInteger(ev)) setTimeout(() => goToEvidence(ev), 120);
  }
  const plainClick = (e) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.button);
  function hlPersonAnchor(id, text, cls = 'hl-plink', ev = null) {
    const p = state.model && state.model.byId.get(id);
    if (!p) return text;
    return H('a', {
      class: cls, href: '#view=full&person=' + encodeURIComponent(id), title: `Open ${displayName(p)}`,
      onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); hlOpenPerson(id, ev); },
    }, text);
  }

  // The names a story may use for a person: full and short names, other names, and single
  // given names (never a surname). Folded for matching.
  const NAME_NOISE = /^(nee|nee|born|later|family|hungarian|nickname|from|the|and|grave|headstone|civil|spelling|married|name|yad|vashem|records?|act|index|census|birth|marriage|death|signature|recte|recta)$/;
  function storyNames(p) {
    // folded name -> weight: 2 for the person's own (display) name, 1 for other names
    const out = new Map(), single = new Map(), surnames = new Set();
    const raw = displayName(p);
    const add = (x, w) => { const f = fold(cleanName(x)).replace(/\s+/g, ' ').trim(); if (f.length >= 3 && (out.get(f) || 0) < w) out.set(f, w); };
    const add1 = (x, w) => { if ((single.get(x) || 0) < w) single.set(x, w); };
    for (const v of nameVariants(p)) add(v, 2);
    const others = (Array.isArray(p.other_names) ? p.other_names : []).map((o) => cleanName(str(o))).filter(Boolean);
    const nee = cleanName(raw).match(/^(.*?)\s+(?:née|nee|born)\s+/i);
    const toks = (nee ? nee[1] : cleanName(raw)).split(' ').filter((t) => !TITLES.test(t));
    const given = toks.slice(0, Math.max(1, toks.length - 1));
    const sur = surnameOf(p);
    // "Menachem Mendel Zinger", "Chaja Estera" from "Menachem Mendel Gavriel Zinger", "Chaja Estera Frisch"
    for (let k = 1; k <= given.length; k++) { if (sur && toks.length > 1) add(`${given.slice(0, k).join(' ')} ${sur}`, 2); if (k > 1) add(given.slice(0, k).join(' '), 2); }
    given.forEach((t) => add1(t, 2));
    for (const m of raw.matchAll(/\(([^)]*)\)/g)) for (const t of m[1].split(/[\s,/]+/)) add1(t.replace(/['"‘’“”]/g, ''), 2);
    surnames.add(fold(sur));
    for (const o of others) {
      const w = o.split(' ');
      if (w.length > 1) {
        add(o, 1);
        if (w.length > 2) add(w.slice(0, -1).join(' '), 1);   // "Wolf Leib" from "Wolf Leib Urbach"
        surnames.add(fold(w[w.length - 1]));
        add1(w[0], 1);
      } else add1(o, 1);
    }
    for (const g of given) surnames.delete(fold(g));
    for (const [t, w] of single) {
      const f = fold(t);
      if (f.length < 3 || !/^[a-z]+$/.test(f) || NAME_NOISE.test(f) || surnames.has(f) || !/^\p{Lu}/u.test(t)) continue;
      add(t, w);
    }
    return out;
  }
  // A story's text with its people (the item's `people`) and places linked at their first
  // mention. Returns the nodes and the people and places it could not find in the text.
  function hlStory(text, it) {
    const t = str(text);
    const m = state.model;
    const ids = (Array.isArray(it.people) ? it.people : []).map(String).filter((id) => m && m.byId.has(id));
    // quotes and apostrophes fold to nothing; as spaces, "Yaakov's" still ends a name and a
    // closing quote stays outside the link (same length, so offsets hold for `t`)
    const tq = t.replace(/['’‘"“”`]/g, ' ');
    const { s, map: mp } = foldMap(tq);
    // a name two people of the story share is ambiguous: use it for neither
    // (a person's own name beats someone's other name; an equal claim makes it ambiguous)
    const names = new Map();
    for (const id of ids) {
      for (const [n, w] of storyNames(m.byId.get(id))) {
        const cur = names.get(n);
        if (!cur || w > cur.w) names.set(n, { id, w });
        else if (w === cur.w && cur.id !== id) names.set(n, { id: null, w });
      }
    }
    const hits = [];
    for (const [n, { id }] of names) {
      if (!id) continue;
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(n)}(?![\\p{L}\\p{N}])`, 'gu');
      let mm;
      while ((mm = re.exec(s))) hits.push({ id, start: mp[mm.index], end: mp[mm.index + n.length], len: n.length });
    }
    // drop a name inside a longer name of someone else ("Singer" in "Mendel Singer")
    const live = hits.filter((h) => !hits.some((o) => o.id !== h.id && o.len > h.len && o.start <= h.start && o.end >= h.end));
    live.sort((a, b) => a.start - b.start || b.len - a.len);
    const ranges = [];
    const free = (a, b) => !ranges.some((r) => a < r.end && b > r.start);
    const order = [...new Set(live.map((h) => h.id))];
    for (const id of order) {
      const h = live.find((x) => x.id === id && free(x.start, x.end));
      if (h) ranges.push({ ...h, kind: 'person' });
    }
    const seenPl = new Set();
    for (const mt of matchPlaces(tq)) {
      if (seenPl.has(mt.id) || !free(mt.start, mt.end)) continue;
      seenPl.add(mt.id);
      ranges.push({ ...mt, kind: 'place' });
    }
    ranges.sort((a, b) => a.start - b.start);
    const nodes = [];
    let i = 0;
    for (const r of ranges) {
      if (r.start > i) nodes.push(t.slice(i, r.start));
      const seg = t.slice(r.start, r.end);
      nodes.push(r.kind === 'person' ? hlPersonAnchor(r.id, seg) : placeAnchor(r.id, seg));
      i = r.end;
    }
    if (i < t.length) nodes.push(t.slice(i));
    const linked = new Set(ranges.filter((r) => r.kind === 'person').map((r) => r.id));
    return {
      nodes,
      people: ids.filter((id) => !linked.has(id)),
      places: (Array.isArray(it.places) ? it.places : []).map(String).filter((id) => placeById(id) && !seenPl.has(id)),
    };
  }
  // The record a Highlights link names by an evidence item ({person, index}), else null.
  function recOfRef(ev) {
    const m = state.model;
    const owner = ev && typeof ev === 'object' && m ? m.byId.get(str(ev.person)) : null;
    return owner && Number.isInteger(ev.index) ? recOfEv(owner, ev.index) : null;
  }
  // The evidence card that holds a story's record: the first of the story's people (then
  // anyone) with an evidence item whose url is the story's link.
  function hlRecordRef(it) {
    const link = str(it.link).trim();
    const m = state.model;
    if (!link || !m) return null;
    const find = (id) => {
      const p = m.byId.get(id);
      const ev = p && Array.isArray(p.evidence) ? p.evidence : [];
      const i = ev.findIndex((e) => e && typeof e === 'object' && str(e.url).trim() === link);
      return i >= 0 ? { id, i } : null;
    };
    for (const id of Array.isArray(it.people) ? it.people.map(String) : []) { const r = find(id); if (r) return r; }
    for (const id of m.byId.keys()) { const r = find(id); if (r) return r; }
    return null;
  }

  function renderHighlights() {
    const box = $('hl');
    const hd = state.highlights;
    box.textContent = '';
    if (!hd) return;
    state.hlTab = hlTabFor(state.hlTab);
    const tab = state.hlTab;
    const avail = HL_TABS.filter(([k]) => hlTabHas(k));
    const tabs = tab !== 'reclist' && avail.length > 1 ? H('nav', { class: 'hl-tabs', 'aria-label': 'Highlights sections' },
      avail.map(([k, label]) => H('a', {
        class: 'hl-tab', href: k === 'records' ? '#view=highlights' : '#view=highlights&tab=' + k,
        'aria-current': k === tab ? 'page' : null,
        onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); setHlTab(k); },
      }, label))) : null;
    const head = H('header', { class: `hl-head${tabs ? ' hl-head-tabs' : ''}` },
      H('h2', { class: 'hl-title' }, tab === 'reclist' ? 'Records' : str(hd.title) || 'Highlights'));
    const body = tab === 'professions' ? professionsBody() : tab === 'names' ? namesBody() : tab === 'journeys' ? journeysBody() : tab === 'reclist' ? recordListBody() : recordsBody(hd);
    put(box, H('div', { class: `hl-page hl-page-${tab}` }, head, tabs, body));
    if (tab === 'names') requestAnimationFrame(drawNames);
    if (tab === 'journeys') requestAnimationFrame(drawJourneys);
  }

  // ------------------------------------------------------------------ Highlights: all records (tab=records-list)
  // Every record of data/records.json in one list, oldest first (a record with no date of its own
  // is placed by the dates it names, and shown with that year in grey; those with none come last),
  // with a text filter and a chip per kind of record. Ordered by date, or by source: grouped by the
  // collection each record belongs to (#view=records&sort=source; the overview's "N collections").
  const RL_KIND = { birth: 'Births', marriage: 'Marriages', death: 'Deaths', census: 'Censuses & residents', 'register index': 'Indexes',
    newspaper: 'Newspapers', gravestone: 'Gravestones', testimony: 'Testimonies', wartime: 'Wartime lists & cards', 'archive file': 'Archive files', directory: 'Directories',
    book: 'Books', photo: 'Photographs', document: 'Documents', 'family account': 'Family accounts', Shorashim: 'Family document',
    register: 'Registers', 'population register': 'Population registers', 'passenger list': 'Passenger lists' };
  let rlRows = null, rlFor = null;
  function rlModel() {
    const R0 = state.records, m = state.model;
    if (rlRows && rlFor === R0 && rlRows.m === m) return rlRows;
    const rows = [];
    for (const r of R0.list) {
      const ppl = (Array.isArray(r.people) ? r.people : []).filter((x) => x && m.byId.has(str(x.id)));
      if (Array.isArray(r.people) && r.people.length && !ppl.length) continue;   // only hidden people
      const own = str(r.date), key = str(r.sort);
      const names = ppl.map((x) => displayName(m.byId.get(str(x.id))));
      const col = str(r.collection) && R0.cols.has(str(r.collection)) ? str(r.collection) : '';
      rows.push({ r, ppl, own, key, col, text: fold([r.title, r.place, r.reference, r.repository, own, ...names].map(str).join(' | ')) });
    }
    rows.sort((a, b) => (a.key ? 0 : 1) - (b.key ? 0 : 1) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) || str(a.r.title).localeCompare(str(b.r.title)));
    const kinds = new Map(), cols = new Map();
    for (const x of rows) {
      kinds.set(str(x.r.kind), (kinds.get(str(x.r.kind)) || 0) + 1);
      cols.set(x.col, (cols.get(x.col) || 0) + 1);
    }
    // the collections, largest first, records in none of them last
    const colOrder = [...cols.keys()].sort((a, b) => (!a) - (!b) || cols.get(b) - cols.get(a));
    rlRows = { rows, kinds, colOrder, m };
    rlFor = R0;
    return rlRows;
  }
  const rlState = () => state.rl || (state.rl = { q: '', kinds: new Set(), sort: 'date' });
  // The order an address or history entry names; true if it changed.
  function rlSetSort(sort) {
    const st = rlState(), s = sort === 'source' ? 'source' : 'date';
    if (st.sort === s) return false;
    st.sort = s;
    return true;
  }
  // The overview's "N collections": the Records view, by source.
  function openRecordsBySource() {
    rlSetSort('source');
    if (state.hl && state.hlTab === 'reclist') {
      renderHighlights(); hlSetScroll(0);
      history.replaceState(history.state, '', hashFor({ view: 'highlights' }));
      return;
    }
    chooseView('records');
  }
  function recordListBody() {
    if (!state.records || !state.model) return null;
    const M = rlModel();
    const st = rlState();
    const list = H('div', { class: 'rl-out' });
    const count = H('span', { class: 'rl-count', 'aria-live': 'polite' });
    const row = (x) => {
      const r = x.r, img = (Array.isArray(r.images) ? r.images : []).map((it) => { const n = normItem(it); return n && { ...n, record: r.id }; }).find((it) => it && it.src);
      const meta = [str(r.repository), str(r.reference)].filter((t, i, a) => t && !fold(r.title).includes(fold(t)) && a.indexOf(t) === i).join(' · ');
      const when = x.own ? euroDates(x.own) : x.key ? x.key.slice(0, 4) : '';
      return H('li', { class: 'rl-row' },
        H('div', { class: 'rl-date' + (x.own ? '' : ' rl-date-inf'), title: x.own || !x.key ? null : 'Year taken from what the record says' }, when),
        H('div', { class: 'rl-main' },
          H('div', { class: 'rl-kind' }, recKindLabel(r)),
          H('a', { class: 'rl-title', href: hashFor({ view: 'highlights', record: r.id, hl: true }),
            onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); openRecord(r.id, { keepHl: true }); } }, str(r.title)),
          str(r.place) ? H('span', { class: 'rl-place' }, placeText(r.place)) : null,
          meta ? H('div', { class: 'rl-meta' }, meta) : null,
          x.ppl.length ? H('div', { class: 'rl-people' }, x.ppl.slice(0, 8).map((q, i) => [i ? ', ' : null,
            hlPersonAnchor(str(q.id), shortName(state.model.byId.get(str(q.id))), 'rl-plink')]),
            x.ppl.length > 8 ? H('span', { class: 'rl-more' }, ` and ${x.ppl.length - 8} more`) : null) : null),
        img ? thumb(img, () => openLightbox([img], 0), 'rl-thumb') : H('div', { class: 'rl-thumb rl-nothumb', 'aria-hidden': 'true' }));
    };
    // a collection's heading: its short name and count, then its full title and link
    const group = (k, xs) => {
      const c = k ? state.records.cols.get(k) : null;
      const url = c ? str(c.url) : '';
      return H('section', { class: 'rl-group' },
        H('h3', { class: 'rl-group-h' }, c ? str(c.title).split(/[,(]/)[0].trim() : 'Other records', H('span', { class: 'rl-group-n' }, ` ${xs.length}`)),
        c && (str(c.title).length > 60 || /^https?:\/\//.test(url)) ? H('p', { class: 'rl-group-sub' }, str(c.title),
          /^https?:\/\//.test(url) ? [' ', H('a', { href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'The collection online' }, '↗')] : null) : null,
        H('ol', { class: 'rl-list' }, xs.map(row)));
    };
    const draw = () => {
      const q = fold(st.q).trim().split(/\s+/).filter(Boolean);
      const shown = M.rows.filter((x) => (!st.kinds.size || st.kinds.has(str(x.r.kind))) && q.every((w) => x.text.includes(w)));
      let nCols = 0;
      if (!shown.length) list.replaceChildren(H('p', { class: 'rl-none muted' }, 'No record matches.'));
      else if (st.sort === 'source') {
        const by = new Map();
        for (const x of shown) { if (!by.has(x.col)) by.set(x.col, []); by.get(x.col).push(x); }
        const keys = M.colOrder.filter((k) => by.has(k));
        nCols = keys.filter(Boolean).length;
        list.replaceChildren(...keys.map((k) => group(k, by.get(k))));
      } else list.replaceChildren(H('ol', { class: 'rl-list' }, shown.map(row)));
      count.textContent = (shown.length === M.rows.length ? `${M.rows.length} records` : `${shown.length} of ${M.rows.length} records`)
        + (st.sort === 'source' && nCols ? `, ${nCols} ${nCols === 1 ? 'collection' : 'collections'}` : '');
    };
    // By date | By source: the order is kept in the address (in place, not a new entry)
    const sortBtns = [['date', 'By date'], ['source', 'By source']].map(([k, label]) => H('button', {
      type: 'button', class: 'rl-sort-b', 'aria-pressed': st.sort === k ? 'true' : 'false',
      onclick: () => {
        if (st.sort === k) return;
        st.sort = k;
        for (const b of sortBtns) b.setAttribute('aria-pressed', b === sortBtns[k === 'date' ? 0 : 1] ? 'true' : 'false');
        draw();
        const h = location.hash.replace(/&sort=source(?=&|$)/, '');
        history.replaceState(history.state, '', k === 'source' ? h.replace(/^#view=records/, '#view=records&sort=source') : h);
      } }, label));
    const sorter = H('div', { class: 'rl-sort', role: 'group', 'aria-label': 'Order of the records' }, sortBtns);
    const input = H('input', { class: 'rl-q', type: 'search', placeholder: 'Filter by title, place, person, reference', value: st.q, 'aria-label': 'Filter the records',
      oninput: () => { st.q = input.value; draw(); } });
    const chips = [...M.kinds.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => {
      const b = H('button', { type: 'button', class: 'rl-chip', 'aria-pressed': st.kinds.has(k) ? 'true' : 'false',
        onclick: () => { if (st.kinds.has(k)) st.kinds.delete(k); else st.kinds.add(k); b.setAttribute('aria-pressed', st.kinds.has(k) ? 'true' : 'false'); draw(); } },
      RL_KIND[k] || k, H('span', { class: 'rl-chip-n' }, String(n)));
      return b;
    });
    draw();
    return [
      H('div', { class: 'rl-bar' }, H('div', { class: 'rl-bar-top' }, input, sorter, count), H('div', { class: 'rl-chips' }, chips)),
      list,
    ];
  }

  function recordsBody(hd) {
    const pics = [];
    const cards = hd.items.map((it, i) => {
      const img = hlImage(it);
      if (img) {
        img.n = pics.push(img) - 1;
        // the picture's caption in the viewer leads to the story's record card
        const rec = (state.records && state.records.byUrl.get(str(it.link).trim())) || (() => { const ref = hlRecordRef(it); return ref ? recOfEv(state.model.byId.get(ref.id), ref.i) : null; })();
        if (rec && !img.record) img.record = rec.id;
      }
      return { it, img, lead: i === 0 };
    });

    const personChip = (id) => {
      const p = state.model && state.model.byId.get(id);
      if (!p) return null;
      const line = personLine(id);
      return H('a', {
        class: 'hl-chip hl-person', href: '#view=full&person=' + encodeURIComponent(id),
        style: `--lc: ${line ? `var(--l-${line})` : 'var(--ink3)'}`, title: `Open ${displayName(p)} in the tree`,
        onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); hlOpenPerson(id); },
      }, H('i', { 'aria-hidden': 'true' }), displayName(p));
    };
    const placeChip = (id) => {
      const pl = placeById(id);
      if (!pl) return null;
      return H('a', {
        class: 'hl-chip hl-place', href: '#view=map&place=' + encodeURIComponent(id), title: `Show ${pl.name} on the map`,
        onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); openPlace(id, { peek: isPhone() }); },
      }, H('i', { 'aria-hidden': 'true' }), pl.name);
    };
    // the record: its evidence card on our site; the outside link only if no card has it
    const recLink = (it) => {
      const label = str(it.link_label);
      // the story's record (data/records.json, by its link), opened in the record view
      const rec = (state.records && state.records.byUrl.get(str(it.link).trim())) || (() => { const ref = hlRecordRef(it); return ref ? recOfEv(state.model.byId.get(ref.id), ref.i) : null; })();
      if (rec) {
        return H('a', {
          class: 'hl-rec', href: hashFor({ view: 'highlights', record: rec.id, hl: true }), title: `Open the record: ${rec.title}`,
          onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); openRecord(rec.id, { keepHl: true }); },
        }, H('span', { class: 'hl-rec-go' }, 'See the record →'), H('span', { class: 'hl-rec-src' }, label || rec.title));
      }
      const link = safeMediaUrl(it.link);
      return link ? H('a', { class: 'hl-rec', href: link, target: '_blank', rel: 'noopener noreferrer' },
        H('span', { class: 'hl-rec-go' }, 'See the record ↗'), label ? H('span', { class: 'hl-rec-src' }, label) : null) : null;
    };

    const card = ({ it, img, lead }) => {
      const story = hlStory(it.body, it);
      const extra = [...story.people.map(personChip), ...story.places.map(placeChip)].filter(Boolean);
      const fig = img ? H('figure', { class: 'hl-fig' },
        H('button', {
          type: 'button', class: 'hl-img-btn', 'aria-label': `Enlarge the image: ${img.caption || str(it.title)}`,
          onclick: () => openLightbox(pics, img.n),
        }, H('img', { src: img.thumb || img.src, alt: img.caption || '', loading: lead ? null : 'lazy', decoding: 'async',
          referrerpolicy: isRemote(img.src) ? 'no-referrer' : null,
          onerror: (e) => { const f = e.target.closest('figure'); if (f) f.classList.add('hl-fig-failed'); } })),
        H('figcaption', null,
          img.caption ? H('span', { class: 'hl-cap' }, img.caption) : null,
          img.source || img.credit ? H('span', { class: 'hl-src' }, img.source || img.credit) : null)) : null;
      return H('article', { class: `hl-card${lead ? ' hl-lead' : ''}${img ? '' : ' hl-noimg'}`, id: hlStoryId(it) ? 'hl-' + hlStoryId(it) : null },
        fig,
        H('div', { class: 'hl-text' },
          str(it.kicker) ? H('div', { class: 'hl-kicker' }, str(it.kicker)) : null,
          H(lead ? 'h2' : 'h3', { class: 'hl-h' }, str(it.title)),
          str(it.body) ? H('p', { class: 'hl-body' }, story.nodes) : null,
          extra.length ? H('div', { class: 'hl-chips hl-also' }, H('span', { class: 'hl-also-k' }, 'Also'), extra) : null,
          recLink(it)));
    };

    return [
      str(hd.dek) ? H('p', { class: 'hl-dek hl-dek-tab' }, str(hd.dek)) : null,
      cards.length ? card(cards[0]) : null,
      cards.length > 1 ? H('div', { class: 'hl-grid' }, cards.slice(1).map(card)) : null,
    ];
  }

  // A professions icon from the sprite (site/icons/professions.svg), if the entry has one.
  function profIcon(key) {
    const k = str(key);
    if (!/^[\w-]+$/.test(k)) return null;
    const svg = S('svg', { class: 'prof-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
    S('use', { href: `icons/professions.svg#prof-${k}` }, svg);
    return svg;
  }
  // A stable id for a Professions group (#…&prof=<id>, element prof-g-<id>): category and group key.
  const slug = (x) => fold(str(x)).replace(/^one:/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  function profGroupId(c, g, i) {
    const k = (slug(g.key) || slug(g.label)).slice(0, 48).replace(/-+$/, '');
    return slug(c.id) + '-' + (k || 'g' + i);
  }
  // The groups of professions.json as the tab shows them: id, label, icon, category, its
  // entries (with a person in the tree) and how many people.
  function profGroupsOf(c) {
    return Array.isArray(c.groups) && c.groups.length
      ? c.groups.filter((g) => g && Array.isArray(g.members))
      : c.entries.map((e, i) => ({ label: str(e.occupation), icon: e && e.icon, members: [i] }));
  }
  // A card's occupation: a link to its group on Highlights › Professions when the person is on
  // that list (people of the great-grandparents' generation and earlier with a historical
  // occupation); other groups they are in follow as small links.
  function occupationDD(p, occ) {
    const pid = String(p.id);
    const gs = state.highlights && state.prof ? profGroups().filter((g) => g.entries.some((e) => str(e.person) === pid)) : [];
    if (!gs.length) return occ;
    // the group whose wording is closest to the card's occupation goes first
    const words = (x) => new Set(fold(x).split(/[^a-z\u0590-\u05ff]+/).filter((w) => w.length > 3));
    const ow = words(occ);
    const score = (g) => Math.max(...g.entries.filter((e) => str(e.person) === pid).map((e) => [...words(str(e.occupation) + ' ' + g.label)].filter((w) => ow.has(w)).length));
    gs.sort((x, y) => score(y) - score(x));
    const go = (g, txt, cls) => H('a', {
      class: cls, href: '#view=highlights&tab=professions&prof=' + encodeURIComponent(g.id), title: `${g.label}: on the Professions list in Highlights`,
      onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); hlGoTo('professions', { prof: g.id }); },
    }, txt);
    return [go(gs[0], occ, 'occ-link'),
      gs.length > 1 ? H('span', { class: 'occ-also' }, 'Also on the list: ', gs.slice(1).map((g, i) => [i ? ', ' : null, go(g, g.label, 'occ-also-l')])) : null];
  }
  // The occupation's chip on the card: the status and records of its timeline occupation events.
  function occupationChip(p) {
    const evs = (p.events || []).filter((e) => e && e.type === 'occupation');
    const refs = [...new Set(evs.map((e) => e.source_ref).filter(Number.isInteger))];
    if (!refs.length) return null;
    const e0 = evs.find((e) => Number.isInteger(e.source_ref)) || {};
    return factChip(e0.status, e0.status_why, p, refs);
  }
  function profGroups() {
    const pd = state.prof, m = state.model;
    if (!pd || !m) return [];
    const out = [];
    for (const c of pd.categories) {
      profGroupsOf(c).forEach((g, gi) => {
        const entries = g.members.map((i) => c.entries[i])
          .filter((e) => e && typeof e === 'object' && str(e.occupation) && m.byId.has(str(e.person)));
        if (entries.length) out.push({ id: profGroupId(c, g, gi), label: str(g.label), icon: g.icon, cat: str(c.title), entries, people: new Set(entries.map((e) => str(e.person))).size });
      });
    }
    return out;
  }
  // A story's id on the Records tab (#…&story=<id>, element hl-<id>).
  const hlStoryId = (it) => (/^[\w-]+$/.test(str(it && it.id)) ? str(it.id) : null);

  function professionsBody() {
    const pd = state.prof;
    const m = state.model;
    if (!pd || !m) return null;
    // one person in a group: name, years, their own wording (if the group's label is not it),
    // place and year, and the proof
    const member = (e, label) => {
      const id = str(e.person);
      const p = m.byId.get(id);
      if (!p || !str(e.occupation)) return null;
      const ev = e.evidence && typeof e.evidence === 'object' ? e.evidence : null;
      const owner = ev && m.byId.get(str(ev.person));
      const okEv = owner && Number.isInteger(ev.index) && Array.isArray(owner.evidence) && owner.evidence[ev.index];
      const rec = okEv ? recOfRef(ev) : null;
      const where = [str(e.place) ? placeText(e.place) : null, str(e.year) || null].filter(Boolean);
      const proof = rec
        ? H('a', {
          class: 'prof-rec', href: hashFor({ view: 'highlights', record: rec.id, hl: true }), title: `Open the record: ${rec.title}`,
          onclick: (x) => { if (!plainClick(x)) return; x.preventDefault(); openRecord(rec.id, { keepHl: true }); },
        }, 'record')
        : okEv
        ? H('a', {
          class: 'prof-rec', href: '#view=full&person=' + encodeURIComponent(str(ev.person)),
          title: owner === p ? 'Open the record' : `Open the record on ${displayName(owner)}’s card`,
          onclick: (x) => { if (!plainClick(x)) return; x.preventDefault(); hlOpenPerson(str(ev.person), ev.index); },
        }, 'record')
        : H('span', { class: 'prof-fam' }, str(e.basis) === 'note' ? 'research note' : 'family account');
      return H('li', { class: 'prof-item' },
        H('div', { class: 'prof-who' },
          hlPersonAnchor(id, displayName(p), 'prof-name'),
          lifespan(p) ? H('span', { class: 'prof-years' }, lifespan(p)) : null),
        // the person's own wording, unless it only repeats the group's label ("Shopkeeper" under "Shopkeepers")
        ![label, label.replace(/s$/i, '')].some((x) => x.toLowerCase() === str(e.occupation).toLowerCase())
          ? H('div', { class: 'prof-orig' }, str(e.occupation)) : null,
        H('div', { class: 'prof-where' },
          where.flatMap((w, i) => (i ? [', ', w] : [w])),
          where.length ? H('span', { class: 'prof-sep', 'aria-hidden': 'true' }, ' · ') : null,
          proof));
    };
    const sections = pd.categories.map((c) => {
      // groups of people with the same work (professions.json `groups`); without them, one per entry
      const groups = profGroupsOf(c);
      const people = new Set();
      const blocks = groups.map((g, gi) => {
        const label = str(g.label);
        const items = g.members.map((i) => c.entries[i]).filter((e) => e && typeof e === 'object')
          .map((e) => { const li = member(e, label); if (li) people.add(str(e.person)); return li; }).filter(Boolean);
        if (!items.length) return null;
        return H('div', { class: 'prof-group', id: 'prof-g-' + profGroupId(c, g, gi) },
          H('h4', { class: 'prof-group-h' }, profIcon(g.icon), H('span', null, label),
            items.length > 1 ? H('span', { class: 'prof-count' }, String(items.length)) : null),
          H('ul', { class: 'prof-list' }, items));
      }).filter(Boolean);
      if (!blocks.length) return null;
      return H('section', { class: 'prof-cat', id: 'prof-' + str(c.id) },
        H('h3', { class: 'prof-cat-h' }, profIcon(c.icon), H('span', null, str(c.title)), H('span', { class: 'prof-count' }, plural(people.size, 'person', 'people'))),
        H('div', { class: 'prof-groups' }, blocks));
    });
    return [
      str(pd.intro) ? H('p', { class: 'hl-dek hl-dek-tab' }, str(pd.intro)) : null,
      str(pd.note) ? H('p', { class: 'prof-note' }, str(pd.note)) : null,
      H('div', { class: 'prof-cats' }, sections),
    ];
  }

  // ------------------------------------------------------------------ Highlights: Names (tab=names)
  // data/names.json: who was named after whom. A vertical arc chart: names by year of birth,
  // newest at the top; an arc runs from the person remembered to the child who took the name,
  // its arrowhead at the child. Two namesakes of one child meet in one arrowhead; the namesakes
  // of one ancestor fan out from one point; a chain (A named for B, who carries C's name) runs
  // through B's dot. Hover or focus highlights a name's lineage; a click opens the card.

  const NM_CONF = { proven: 'Proven', probable: 'Probable', possible: 'Possible' };
  function namesBody() {
    const nd = state.names;
    if (!nd) return null;
    const legend = H('div', { class: 'nm-legend', 'aria-hidden': 'true' },
      ...['proven', 'probable', 'possible'].map((c) => H('span', { class: 'nm-lg' },
        (() => { const s = S('svg', { width: 26, height: 8, viewBox: '0 0 26 8' }); S('path', { d: 'M1 4H25', class: `nm-lg-line nm-c-${c}` }, s); return s; })(),
        NM_CONF[c])),
      H('span', { class: 'nm-lg nm-lg-it' }, H('i', null, 'Italic'), ' names are known only from a record'));
    return [
      str(nd.intro) ? H('p', { class: 'hl-dek hl-dek-tab' }, str(nd.intro)) : null,
      H('figure', { class: 'nm-fig', id: 'nm-fig' }, legend, H('div', { class: 'nm-chart', id: 'nm-chart' }),
        H('div', { class: 'nm-tip', id: 'nm-tip', hidden: true, role: 'status' }),
        H('ol', { class: 'nm-notes', id: 'nm-notes' })),
    ];
  }

  let nmRO = null, nmW = 0;
  function drawNames() {
    const box = $('nm-chart');
    const nd = state.names;
    if (!box || !nd || !state.model) return;
    if (!nmRO && window.ResizeObserver) {
      nmRO = new ResizeObserver(() => {
        const b = $('nm-chart');
        if (b && state.hl && state.hlTab === 'names' && Math.abs(b.clientWidth - nmW) > 4) drawNames();
      });
    }
    if (nmRO) { nmRO.disconnect(); nmRO.observe(box); }
    const W = box.clientWidth;
    if (!W) return;
    nmW = W;
    const m = state.model;
    const wide = W >= 720;
    const nodes = nd.nodes.map((n) => ({ ...n, key: str(n.key), person: n.person && m.byId.has(str(n.person)) ? str(n.person) : null }));
    const byKey = new Map(nodes.map((n, i) => [n.key, Object.assign(n, { i })]));
    const links = nd.links.map((l, i) => ({ ...l, i, a: byKey.get(str(l.from)), c: byKey.get(str(l.to)) })).filter((l) => l.a && l.c);
    const deg = new Map();
    for (const l of links) { deg.set(l.a.key, (deg.get(l.a.key) || 0) + 1); deg.set(l.c.key, (deg.get(l.c.key) || 0) + 1); }

    // geometry
    const rowH = wide ? 40 : 37, top = 14;
    const nameR = wide ? Math.min(370, Math.round(W * 0.35)) : Math.round(W * 0.56);
    const dotX = nameR + (wide ? 13 : 10);
    const notesW = wide ? Math.min(260, Math.round(W * 0.25)) : 0;
    const arcMax = wide ? Math.max(120, Math.min(290, W - dotX - notesW - 70)) : Math.max(60, W - dotX - 10);
    const notesX = dotX + arcMax + 46;
    const Hh = top * 2 + rowH * (nodes.length - 1) + 24;
    const yOf = (n) => top + 6 + n.i * rowH;
    const rOf = (n) => Math.min(6.5, 2.6 + 1.1 * (deg.get(n.key) || 0));
    const spans = links.map((l) => Math.abs(l.a.i - l.c.i));
    const maxSpan = Math.max(1, ...spans);
    const fontName = wide ? 15.5 : 13.5;

    const svg = S('svg', { class: 'nm-svg', width: W, height: Hh, viewBox: `0 0 ${W} ${Hh}`, role: 'group', 'aria-label': 'Who was named after whom' });
    const gArcs = S('g', { class: 'nm-arcs' }, svg);
    const gHeads = S('g', { class: 'nm-heads', 'aria-hidden': 'true' }, svg);
    const gMarks = S('g', { class: 'nm-marks' }, svg);
    const gNodes = S('g', { class: 'nm-nodes' }, svg);
    const gNotes = S('g', { class: 'nm-annot', 'aria-hidden': 'true' }, svg);

    // arcs: start at the ancestor's dot, end at the child's arrowhead tip
    const geo = links.map((l) => {
      const ya = yOf(l.a), yc = yOf(l.c);
      const x0 = dotX + rOf(l.a) + 1.5, tip = dotX + rOf(l.c) + 2, x1 = tip + 0.5;
      const span = Math.abs(l.a.i - l.c.i);
      const w = 14 + (arcMax - 14) * Math.pow(span / maxSpan, 0.9);
      const k = w / 0.75;
      const d = `M${x0.toFixed(1)},${ya.toFixed(1)}C${(x0 + k).toFixed(1)},${ya.toFixed(1)} ${(x1 + k).toFixed(1)},${yc.toFixed(1)} ${x1.toFixed(1)},${yc.toFixed(1)}`;
      return { l, d, apex: [(x0 + x1) / 2 + 0.75 * k, (ya + yc) / 2], ya, yc, tip };
    });
    const conf = (l) => (NM_CONF[str(l.confidence)] ? str(l.confidence) : 'possible');
    const openLink = (l) => {
      const ev = l.evidence && typeof l.evidence === 'object' ? l.evidence : null;
      const rec = recOfRef(ev);
      if (rec) { openRecord(rec.id, { keepHl: true }); return; }
      if (ev && m.byId.has(str(ev.person)) && Number.isInteger(ev.index)) { hlOpenPerson(str(ev.person), ev.index); return; }
      const card = str(l.card) || l.a.person || l.c.person;
      if (card && m.byId.has(card)) hlOpenPerson(card);
    };
    const linkTarget = (l) => {
      const ev = l.evidence && typeof l.evidence === 'object' ? l.evidence : null;
      if (ev && m.byId.has(str(ev.person))) return 'Open the record';
      const card = str(l.card) || l.a.person || l.c.person;
      return card && m.byId.has(card) ? `Open ${displayName(m.byId.get(card))}’s card` : '';
    };
    const els = { arcs: [], marks: [], heads: new Map(), nodes: new Map() };
    // Touch screens have no hover: a tap pins a popup with the name's namings, whose names and
    // records are links; a tap outside it (or on its ×) closes it.
    let pinned = false;
    const figEl = $('nm-fig');
    const isTouch = () => (figEl && figEl._nmPT === 'touch') || !!(window.matchMedia && matchMedia('(hover: none)').matches);
    const hoverOk = (e) => !pinned && !(e && e.pointerType === 'touch') && !(e && e.type === 'focus' && isTouch());
    if (figEl) {
      figEl._nmClose = () => { if (pinned) { pinned = false; nmFocus(null); } };
      if (!figEl._nmBound) {
        figEl._nmBound = true;
        figEl.addEventListener('pointerdown', (e) => { figEl._nmPT = e.pointerType; }, true);
        figEl.addEventListener('click', (e) => {
          if (e.target.closest('.nm-tip, .nm-node, .nm-arc, .nm-mark')) return;
          if (figEl._nmClose) figEl._nmClose();
        });
      }
    }
    const act = (el, fn) => {
      el.addEventListener('click', (e) => { e.preventDefault(); fn(); });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
    };
    for (const g of geo) {
      const c = conf(g.l);
      const label = `${g.l.a.label} → ${g.l.c.label}. ${NM_CONF[c]}. ${str(g.l.basis)} ${linkTarget(g.l)}`;
      const ga = S('g', { class: `nm-arc nm-c-${c}`, tabindex: 0, role: 'link', 'aria-label': label, 'data-a': g.l.a.key, 'data-c': g.l.c.key }, gArcs);
      S('path', { d: g.d, class: 'nm-arc-hit' }, ga);
      S('path', { d: g.d, class: 'nm-arc-line' }, ga);
      g.el = ga;
      els.arcs.push(g);
      // a small record marker at the arc's outermost point
      const mk = S('circle', { cx: g.apex[0].toFixed(1), cy: g.apex[1].toFixed(1), r: wide ? 3.4 : 3, class: `nm-mark nm-c-${c}` }, gMarks);
      g.mark = mk;
      const show = (e) => { if (hoverOk(e)) nmFocus({ arc: g }); };
      const hide = () => { if (!pinned) nmFocus(null); };
      ga.addEventListener('pointerenter', show); ga.addEventListener('focus', show);
      mk.addEventListener('pointerenter', show);
      ga.addEventListener('pointerleave', hide); ga.addEventListener('blur', hide);
      mk.addEventListener('pointerleave', hide);
      act(ga, () => { if (isTouch()) { nmPin({ arc: g }); return; } nmFocus(null); openLink(g.l); });
      mk.addEventListener('click', (e) => { e.stopPropagation(); if (isTouch()) { nmPin({ arc: g }); return; } nmFocus(null); openLink(g.l); });
    }
    // one arrowhead per child, in the style of its strongest naming
    const rank = { proven: 0, probable: 1, possible: 2 };
    for (const g of geo) {
      const key = g.l.c.key;
      const cur = els.heads.get(key);
      if (cur && rank[cur.c] <= rank[conf(g.l)]) continue;
      if (cur) cur.el.remove();
      const t = g.tip, y = g.yc;
      const el = S('path', { d: `M${(t + 6.5).toFixed(1)},${(y - 4).toFixed(1)}L${t.toFixed(1)},${y.toFixed(1)}L${(t + 6.5).toFixed(1)},${(y + 4).toFixed(1)}`, class: 'nm-head', 'data-c': key }, gHeads);
      els.heads.set(key, { el, c: conf(g.l) });
    }
    // names
    for (const n of nodes) {
      const y = yOf(n);
      const tree = !!n.person;
      const outs = links.filter((l) => l.a === n).map((l) => l.c.label), ins = links.filter((l) => l.c === n).map((l) => l.a.label);
      const aria = [`${n.label}${str(n.years) ? ', ' + str(n.years) : ''}`, ins.length ? `named after ${ins.join(' and ')}` : '',
        outs.length ? `remembered in the name of ${outs.join(' and ')}` : '', tree ? 'Open the card' : 'Known only from a record'].filter(Boolean).join('. ');
      const g = S('g', { class: `nm-node${tree ? ' nm-tree' : ' nm-rec'}`, tabindex: 0, role: tree ? 'link' : 'note', 'aria-label': aria }, gNodes);
      S('rect', { x: 0, y: y - rowH / 2 + 1, width: dotX + 8, height: rowH - 2, class: 'nm-hit' }, g);
      const t = S('text', { x: nameR, y: y + 4.5, class: 'nm-name', 'font-size': fontName }, g);
      t.textContent = fit(n.label, `${tree ? '' : 'italic '}${fontName}px Charter, Georgia, serif`, nameR - 4);
      if (str(n.years)) { const yt = S('text', { x: nameR, y: y + 18, class: 'nm-year' }, g); yt.textContent = euroDates(str(n.years)); }
      S('circle', { cx: dotX, cy: y, r: rOf(n), class: 'nm-dot' }, g);
      els.nodes.set(n.key, g);
      const show = (e) => { if (hoverOk(e)) nmFocus({ node: n }); };
      const hide = () => { if (!pinned) nmFocus(null); };
      g.addEventListener('pointerenter', show); g.addEventListener('focus', show);
      g.addEventListener('pointerleave', hide); g.addEventListener('blur', hide);
      act(g, () => { if (isTouch()) { nmPin({ node: n }); return; } if (tree) { nmFocus(null); hlOpenPerson(n.person); } });
    }

    // annotations: at the outermost point of the name's widest arc; beside the chart on wide
    // screens, numbered and listed under it on phones
    const notesList = $('nm-notes');
    notesList.textContent = '';
    const notes = (Array.isArray(nd.notes) ? nd.notes : []).map((x) => {
      const n = byKey.get(str(x && x.node));
      if (!n || !str(x.text)) return null;
      const mine = geo.filter((g) => g.l.a === n || g.l.c === n).sort((p, q) => q.apex[0] - p.apex[0]);
      return mine.length ? { n, text: str(x.text), g: mine[0] } : null;
    }).filter(Boolean).sort((p, q) => p.g.apex[1] - q.g.apex[1]);
    if (wide) {
      let lastBottom = -Infinity;
      const lh = 17, font = '400 13.5px Charter, Georgia, serif';
      for (const nt of notes) {
        const lines = wrapText(nt.text, font, notesW);
        const h = lines.length * lh;
        const ty = Math.max(nt.g.apex[1] - h / 2 + 4, lastBottom + 14);
        lastBottom = ty + h - lh;
        const [ax, ay] = nt.g.apex;
        const ly = ty - 4 + (lines.length > 1 ? 0 : 0);
        S('path', { d: `M${(ax + 6).toFixed(1)},${ay.toFixed(1)}H${(notesX - 22).toFixed(1)}L${(notesX - 8).toFixed(1)},${ly.toFixed(1)}`, class: 'nm-leader' }, gNotes);
        const t = S('text', { x: notesX, y: ty, class: 'nm-note' }, gNotes);
        lines.forEach((ln, i) => { const ts = S('tspan', { x: notesX, dy: i ? lh : 0 }, t); ts.textContent = ln; });
      }
      notesList.hidden = true;
    } else {
      notes.forEach((nt, i) => {
        const [ax, ay] = nt.g.apex;
        const cx = Math.min(W - 9, ax + 11);
        S('circle', { cx, cy: ay, r: 7.5, class: 'nm-num-c' }, gNotes);
        S('text', { x: cx, y: ay + 3.6, class: 'nm-num' }, gNotes).textContent = String(i + 1);
        notesList.append(H('li', null, nt.text));
      });
      notesList.hidden = !notes.length;
    }

    box.textContent = '';
    box.append(svg);

    // focus: a name lights its lineage (the names it carries and the names that carry it,
    // along chains); an arc lights itself and its two ends
    function lineage(n) {
      const keys = new Set([n.key]), arcs = new Set();
      const walk = (k, dir) => {
        for (const g of geo) {
          const from = dir > 0 ? g.l.a.key : g.l.c.key, to = dir > 0 ? g.l.c.key : g.l.a.key;
          if (from === k && !arcs.has(g)) { arcs.add(g); keys.add(to); walk(to, dir); }
        }
      };
      walk(n.key, 1); walk(n.key, -1);
      return { keys, arcs };
    }
    const tip = $('nm-tip');
    function nmFocus(f) {
      const fig = $('nm-fig');
      if (!fig) return;
      let keys = null, arcs = null;
      if (f && f.node) ({ keys, arcs } = lineage(f.node));
      if (f && f.arc) { keys = new Set([f.arc.l.a.key, f.arc.l.c.key]); arcs = new Set([f.arc]); }
      fig.classList.toggle('nm-focus', !!f);
      for (const [k, el] of els.nodes) el.classList.toggle('on', !!keys && keys.has(k));
      for (const g of geo) { g.el.classList.toggle('on', !!arcs && arcs.has(g)); g.mark.classList.toggle('on', !!arcs && arcs.has(g)); }
      for (const [k, h] of els.heads) h.el.classList.toggle('on', !!arcs && [...arcs].some((g) => g.l.c.key === k));
      // the tip: an arc's evidence, or a record-only name's note
      tip.hidden = true;
      tip.classList.remove('nm-tip-pin');
      if (f && f.arc) {
        const l = f.arc.l, c = conf(l);
        tip.textContent = '';
        put(tip,
          H('div', { class: `nm-tip-k nm-tk-${c}` }, NM_CONF[c]),
          H('div', { class: 'nm-tip-h' }, `${l.a.label} → ${l.c.label}`),
          H('div', { class: 'nm-tip-b' }, str(l.basis)),
          linkTarget(l) ? H('div', { class: 'nm-tip-go' }, linkTarget(l) + ' →') : null);
        placeTip(f.arc.apex[0] + 12, f.arc.apex[1]);
      } else if (f && f.node && !f.node.person && str(f.node.note)) {
        tip.textContent = '';
        put(tip,
          H('div', { class: 'nm-tip-k' }, 'Known from a record'),
          H('div', { class: 'nm-tip-h' }, f.node.label),
          H('div', { class: 'nm-tip-b' }, str(f.node.note)));
        placeTip(dotX + 14, yOf(f.node));
      }
    }
    function nmPin(f) {
      nmFocus(f);
      pinned = true;
      const who = (n) => n.person && m.byId.has(n.person)
        ? H('button', { type: 'button', class: 'nm-tip-p', onclick: () => { pinned = false; nmFocus(null); hlOpenPerson(n.person); } }, n.label)
        : H('i', null, n.label);
      const yr = (n) => str(n.years) ? H('span', { class: 'nm-tip-y' }, ' ' + euroDates(str(n.years))) : null;
      const entry = (l) => {
        const c = conf(l);
        return H('div', { class: 'nm-tip-e' },
          H('div', { class: `nm-tip-k nm-tk-${c}` }, NM_CONF[c]),
          H('div', { class: 'nm-tip-h' }, who(l.a), yr(l.a), ' → ', who(l.c), yr(l.c)),
          H('div', { class: 'nm-tip-b' }, str(l.basis)),
          linkTarget(l) ? H('button', { type: 'button', class: 'nm-tip-go', onclick: () => { pinned = false; nmFocus(null); openLink(l); } }, linkTarget(l) + ' →') : null);
      };
      let parts, x, y;
      if (f.arc) { parts = [entry(f.arc.l)]; x = f.arc.apex[0] + 12; y = f.arc.apex[1]; }
      else {
        const n = f.node;
        const mine = links.filter((l) => l.c === n).concat(links.filter((l) => l.a === n));
        parts = [H('div', { class: 'nm-tip-h nm-tip-top' }, who(n), str(n.years) ? H('span', { class: 'nm-tip-y' }, ' ' + euroDates(str(n.years))) : null)];
        if (!n.person && str(n.note)) parts.push(H('div', { class: 'nm-tip-b' }, str(n.note)));
        parts.push(...mine.map(entry));
        x = dotX + 14; y = yOf(n);
      }
      tip.textContent = '';
      tip.classList.add('nm-tip-pin');
      put(tip, H('button', { type: 'button', class: 'nm-tip-x', 'aria-label': 'Close', onclick: () => { pinned = false; nmFocus(null); } }, '×'), ...parts);
      placeTip(x, y);
      // bring the whole popup into view (it opens below the tapped name, often off-screen)
      requestAnimationFrame(() => tip.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    }
    function placeTip(x, y) {
      tip.hidden = false;
      const fig = $('nm-fig'), chart = $('nm-chart');
      const ox = chart.offsetLeft, oy = chart.offsetTop;
      const tw = tip.offsetWidth, th = tip.offsetHeight, fw = fig.clientWidth;
      let left = ox + x, topY = oy + y - th / 2;
      if (left + tw > fw - 4) left = Math.max(4, ox + x - tw - 30);
      if (!wide) { left = Math.max(4, Math.min(fw - tw - 4, ox + x - tw / 2)); topY = oy + y + 16; }
      tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(0, topY))}px)`;
    }
  }
  // Greedy word wrap for SVG text.
  function wrapText(text, font, maxW) {
    const words = str(text).split(/\s+/), lines = [];
    let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (cur && textW(t, font) > maxW) { lines.push(cur); cur = w; } else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  }

  // ------------------------------------------------------------------ Highlights: Journeys (tab=journeys)
  // data/journeys.json: a list of journeys, each on its own small static map (no zoom or pan),
  // drawn with the main map's projection and basemap (data/world.json). The route draws itself
  // once, leg by leg, when the card scrolls into view.

  const jrStops = (list) => (Array.isArray(list) ? list : []).filter((x) => x && Number.isFinite(x.lat) && Number.isFinite(x.lon));
  // a journey's optional second route: { from: index of the main stop where it leaves, stops }
  function jrBranch(j, stops) {
    const b = j && j.branch;
    if (!b || typeof b !== 'object' || !Number.isInteger(b.from) || b.from < 0 || b.from >= stops.length) return null;
    const bs = jrStops(b.stops);
    return bs.length ? { from: b.from, stops: bs } : null;
  }
  // and its optional route that leads into the main one: { to: index of the main stop where it ends, stops }
  function jrJoin(j, stops) {
    const b = j && j.join;
    if (!b || typeof b !== 'object' || !Number.isInteger(b.to) || b.to < 0 || b.to >= stops.length) return null;
    const bs = jrStops(b.stops);
    return bs.length ? { to: b.to, stops: bs } : null;
  }
  const JR_REPLAY_ICON = ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'];

  function journeysBody() {
    const jd = state.journeys;
    const m = state.model;
    if (!jd || !m) return null;
    const cards = jd.journeys.map((j, ji) => {
      const pid = str(j.person);
      const p = m.byId.get(pid);
      const stops = jrStops(j.stops);
      const br = jrBranch(j, stops);
      const jn = jrJoin(j, stops);
      const stopEl = (x, alt) => {
        const ev = x.evidence && typeof x.evidence === 'object' ? x.evidence : null;
        const ok = ev && m.byId.has(str(ev.person)) && Number.isInteger(ev.index);
        const rec = ok ? recOfRef(ev) : null;
        // the place opens on the map; the date opens the record behind the stop
        const pid = str(x.place);
        const name = placeById(pid) ? H('a', {
          class: 'jr-sn jr-sl', href: hashFor({ view: 'map', place: pid }), title: 'Show on the map',
          onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); openPlace(pid, { peek: isPhone() }); },
        }, str(x.label)) : H('span', { class: 'jr-sn' }, str(x.label));
        const date = !str(x.date) ? null : rec ? H('a', {
          class: 'jr-sd jr-sdl', href: hashFor({ view: 'highlights', record: rec.id, hl: true }), title: `Open the record: ${rec.title}`,
          onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); openRecord(rec.id, { keepHl: true }); },
        }, str(x.date)) : ok ? H('a', {
          class: 'jr-sd jr-sdl', href: '#view=full&person=' + encodeURIComponent(str(ev.person)), title: 'Open the record',
          onclick: (e) => { if (!plainClick(e)) return; e.preventDefault(); hlOpenPerson(str(ev.person), ev.index); },
        }, str(x.date)) : H('span', { class: 'jr-sd' }, str(x.date));
        return H('li', { class: 'jr-stop' + (alt ? ' jr-stop-alt' : '') },
          H('div', { class: 'jr-sh' }, name, date),
          str(x.note) || str(x.tag) ? H('div', { class: 'jr-snote' }, str(x.tag) ? H('span', { class: 'jr-who' }, str(x.tag)) : null, str(x.note)) : null);
      };
      // the list: the main route up to the parting, the second route, then the rest of the main one
      // (a route that joins comes just before the stop where it meets the main one)
      const items = [];
      stops.forEach((x, i) => {
        if (jn && jn.to === i) items.push(...jn.stops.map((y) => stopEl(y, true)));
        items.push(stopEl(x));
        if (br && br.from === i) items.push(...br.stops.map((y) => stopEl(y, true)));
      });
      // one person, or two told on one card ("A and B", each linked to its card)
      const people = (Array.isArray(j.people) ? j.people : []).filter((q) => q && str(q.id));
      const linked = people.map((q, i) => [i ? (i === people.length - 1 ? ' and ' : ', ') : null,
        m.byId.has(str(q.id)) ? hlPersonAnchor(str(q.id), str(q.name) || displayName(m.byId.get(str(q.id))), 'jr-plink') : str(q.name)]);
      // a card with its own title (a family line, a family name) names its people under it
      const title = str(j.title) ? str(j.title) : people.length > 1
        ? people.map((q, i) => [i ? (i === people.length - 1 ? ' and ' : ', ') : null,
          m.byId.has(str(q.id)) ? hlPersonAnchor(str(q.id), str(q.name) || displayName(m.byId.get(str(q.id))), 'jr-plink') : str(q.name)])
        : p ? hlPersonAnchor(pid, displayName(p), 'jr-plink') : str(j.name);
      const said = (list) => list.map((x) => `${str(x.label)} ${str(x.date)}`).join(', then ');
      const fig = H('figure', { class: 'jr-map', 'data-j': String(ji), role: 'img',
        'aria-label': `Map of the journey: ${said(stops)}` + (br ? `. ${str(br.stops[0].tag) || 'The other'}: from ${str(stops[br.from].label)} to ${said(br.stops)}` : '')
          + (jn ? `. ${str(jn.stops[0].tag) || 'The other'}: from ${said(jn.stops)} to ${str(stops[jn.to].label)}` : '') });
      const replay = H('button', { type: 'button', class: 'jr-replay', 'aria-label': 'Replay route', title: 'Replay route',
        onclick: () => { replay.classList.remove('jr-spin'); void replay.offsetWidth; replay.classList.add('jr-spin'); replayRoute(fig); } });
      replay.addEventListener('animationend', () => replay.classList.remove('jr-spin'));
      const icon = S('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' }, replay);
      for (const d of JR_REPLAY_ICON) S('path', { d }, icon);
      return H('article', { class: 'jr-card', 'data-j': String(ji) },
        H('header', { class: 'jr-head' },
          H('h3', { class: 'jr-name' }, title),
          str(j.years) || (p && lifespan(p)) ? H('span', { class: 'jr-years' }, str(j.years) || lifespan(p)) : null,
          str(j.title) && people.length ? H('div', { class: 'jr-people' }, linked) : null),
        str(j.story) ? H('p', { class: 'jr-story' }, str(j.story)) : null,
        H('div', { class: 'jr-mapwrap' }, fig, replay),
        H('ol', { class: 'jr-stops' + (br || jn ? ' jr-two' : '') }, items));
    });
    return [
      str(jd.intro) ? H('p', { class: 'hl-dek hl-dek-tab' }, str(jd.intro)) : null,
      H('div', { class: 'jr-list' }, cards),
    ];
  }

  async function getWorld() {
    if (map.worldState === 'none') await loadWorld();
    while (map.worldState === 'loading') await new Promise((r) => setTimeout(r, 60));
    return map.worldState === 'ready' ? map.world : null;
  }
  const featBox = new WeakMap();
  function featureBBox(f) {
    let b = featBox.get(f);
    if (b) return b;
    b = [Infinity, Infinity, -Infinity, -Infinity];
    const walk = (c) => { if (typeof c[0] === 'number') { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(walk); };
    if (f.geometry) walk(f.geometry.coordinates);
    featBox.set(f, b);
    return b;
  }

  let jrRO = null, jrIO = null, jrW = 0;
  async function drawJourneys() {
    const list = document.querySelector('.jr-list');
    if (!list || !state.journeys) return;
    const world = await getWorld();
    if (!document.body.contains(list)) return;
    if (!jrRO && window.ResizeObserver) {
      jrRO = new ResizeObserver(() => {
        const l = document.querySelector('.jr-list');
        if (l && state.hl && state.hlTab === 'journeys' && Math.abs(l.clientWidth - jrW) > 4) drawJourneys();
      });
    }
    if (jrRO) { jrRO.disconnect(); jrRO.observe(list); }
    jrW = list.clientWidth;
    if (jrIO) jrIO.disconnect();
    jrIO = window.IntersectionObserver ? new IntersectionObserver((ents) => {
      for (const e of ents) if (e.isIntersecting) { jrIO.unobserve(e.target); playRoute(e.target); }
    }, { root: hlIsDoc() ? null : $('hl'), threshold: 0.45 }) : null;
    for (const fig of list.querySelectorAll('.jr-map')) {
      const j = state.journeys.journeys[+fig.dataset.j];
      if (!j) continue;
      // redrawn (a resize): keep a route that has finished drawing; replay one cut short
      const drawn = fig.classList.contains('jr-drawn') && Date.now() > +(fig.dataset.doneAt || 0);
      if (!drawn) fig.classList.remove('jr-drawn', 'jr-play');
      fig.textContent = '';
      const svg = minimap(j, world, fig.clientWidth, fig.clientHeight);
      if (!svg) continue;
      fig.append(svg);
      const still = REDUCED || drawn || !jrIO;
      // dash lengths for the drawing animation (hidden until the card is in view)
      for (const p of svg.querySelectorAll('.jr-leg')) {
        const L = Math.ceil(p.getTotalLength()) + 2;
        p.dataset.len = String(L);
        p.style.strokeDasharray = `${L} ${L}`;
        if (!still) p.style.strokeDashoffset = String(L);
      }
      if (still) { fig.classList.add('jr-drawn', 'jr-static'); continue; }
      jrIO.observe(fig);
    }
  }
  function playRoute(fig) {
    const legs = [...fig.querySelectorAll('.jr-leg')];
    const span = Math.max(0, ...legs.map((p) => +p.dataset.n + 1));
    fig.classList.add('jr-play');
    fig.dataset.doneAt = String(Date.now() + span * 700 + 900);
    void fig.getBoundingClientRect();     // start from the hidden state
    legs.forEach((p) => {
      const delay = +p.dataset.n * 0.7;
      p.style.transition = `stroke-dashoffset 0.8s cubic-bezier(.45,.05,.35,1) ${delay}s`;
      p.style.strokeDashoffset = '0';
    });
    for (const el of fig.querySelectorAll('[data-at]')) {
      el.style.transitionDelay = `${(+el.dataset.at) * 0.7}s`;
    }
    requestAnimationFrame(() => fig.classList.add('jr-drawn'));
  }
  // the replay button: hide the route at once, then draw it again
  function replayRoute(fig) {
    if (!fig || !fig.querySelector('.jr-svg')) return;
    if (jrIO) jrIO.unobserve(fig);
    const els = [...fig.querySelectorAll('.jr-leg, [data-at]')];
    for (const el of els) el.style.transition = 'none';
    fig.classList.remove('jr-drawn', 'jr-play', 'jr-static');
    for (const p of fig.querySelectorAll('.jr-leg')) p.style.strokeDashoffset = p.dataset.len || '0';
    void fig.getBoundingClientRect();
    for (const el of els) el.style.transition = '';
    playRoute(fig);
  }

  // A journey's map as an SVG of width W and height Hh (CSS pixels).
  let jrSeq = 0;
  function minimap(j, world, W, Hh) {
    if (!W || !Hh) return null;
    const uid = 'jr' + (++jrSeq);
    const stops = jrStops(j.stops);
    const br = jrBranch(j, stops);
    const jn = jrJoin(j, stops);
    const near = stops.concat(br ? br.stops : [], jn ? jn.stops : []).filter((x) => !x.far);
    const phone = W < 520;
    // fit the near stops, with room for their labels
    const wx = near.map((x) => projX(x.lon)), wy = near.map((x) => projY(x.lat));
    // a far stop pulls the frame a little its way, so its edge arrow clears the other stops
    for (const f of stops.filter((x) => x.far)) {
      const fx = projX(f.lon), fy = projY(f.lat);
      let bi = 0, bd = Infinity;
      wx.forEach((x, i) => { const d = Math.hypot(x - fx, wy[i] - fy); if (d < bd) { bd = d; bi = i; } });
      const sx = Math.max(...wx) - Math.min(...wx), sy = Math.max(...wy) - Math.min(...wy);
      const t = Math.min(0.5, 0.28 * Math.max(sx, sy, MAP_W * 8 / 360) / (bd || 1));
      wx.push(wx[bi] + (fx - wx[bi]) * t); wy.push(wy[bi] + (fy - wy[bi]) * t);
    }
    let x0 = Math.min(...wx), x1 = Math.max(...wx), y0 = Math.min(...wy), y1 = Math.max(...wy);
    const minSpan = MAP_W * 5 / 360;                      // never closer in than ~5° of longitude
    if (x1 - x0 < minSpan) { const c = (x0 + x1) / 2; x0 = c - minSpan / 2; x1 = c + minSpan / 2; }
    if (y1 - y0 < minSpan * 0.4) { const c = (y0 + y1) / 2; y0 = c - minSpan * 0.2; y1 = c + minSpan * 0.2; }
    const padX = phone ? 50 : 88, padT = phone ? 22 : 26, padB = phone ? 30 : 34;
    const k = Math.min((W - 2 * padX) / (x1 - x0), (Hh - padT - padB) / (y1 - y0));
    const ox = W / 2 - (x0 + x1) / 2 * k, oy = padT + (Hh - padT - padB) / 2 - (y0 + y1) / 2 * k;
    const P = (lon, lat) => [projX(lon) * k + ox, projY(lat) * k + oy];
    const lonA = unprojX((0 - ox) / k) - 2, lonB = unprojX((W - ox) / k) + 2;
    const latB = unprojY((0 - oy) / k) + 2, latA = unprojY((Hh - oy) / k) - 2;

    const svg = S('svg', { class: 'jr-svg', width: W, height: Hh, viewBox: `0 0 ${W} ${Hh}`, 'aria-hidden': 'true' });
    const defs = S('defs', null, svg);
    S('rect', { x: 0, y: 0, width: W, height: Hh, class: 'jr-water' }, svg);
    // basemap
    if (world && Array.isArray(world.features)) {
      const pt = (c) => { const p = P(c[0], c[1]); return p[0].toFixed(1) + ',' + p[1].toFixed(1); };
      let land = '', lines = { _borders: '', _coast: '', _dsp: '' };
      for (const f of world.features) {
        const g = f.geometry;
        if (!g) continue;
        const b = featureBBox(f);
        if (b[2] < lonA || b[0] > lonB || b[3] < latA || b[1] > latB) continue;
        const name = (f.properties && f.properties.name) || '';
        if (g.type === 'MultiPolygon') land += g.coordinates.map((poly) => poly.map((r) => 'M' + r.map(pt).join('L') + 'Z').join('')).join('');
        else if (g.type === 'MultiLineString') {
          const segs = g.coordinates.filter((l) => l.some((c) => c[0] >= lonA && c[0] <= lonB && c[1] >= latA && c[1] <= latB));
          const key = name === '_coast' ? '_coast' : '_borders';
          for (const l of segs) lines[key === '_borders' && isDisputed(l, world) ? '_dsp' : key] += 'M' + l.map(pt).join('L');
        }
      }
      S('path', { d: land, class: 'jr-land' }, svg);
      S('path', { d: lines._coast, class: 'jr-coast' }, svg);
      S('path', { d: lines._borders, class: 'jr-border' }, svg);
      S('path', { d: lines._dsp, class: 'jr-border jr-dsp' }, svg);
    }
    const gLab = S('g', { class: 'jr-geo-labels' }, svg);
    const gRoute = S('g', { class: 'jr-route' }, svg);
    const gStops = S('g', { class: 'jr-stopmarks' }, svg);

    // display points: stops that share a cluster, or sit within a few pixels, share a dot
    // (the second route's dots are shared with the main route's where they meet)
    const pts = [];
    const ptOf = (x, quiet) => {
      const [px, py] = P(x.lon, x.lat);
      let d = pts.find((q) => (x.cluster && q.cluster === str(x.cluster)) || Math.hypot(q.x - px, q.y - py) < 5);
      if (!d) { d = { x: px, y: py, cluster: str(x.cluster), names: [], dates: [], n: pts.length }; pts.push(d); }
      if (quiet) return d;
      if (x.cluster && d.cluster === str(x.cluster) && d.names.length) {
        // a cluster's dot sits on its last stop
        d.x = px; d.y = py;
      }
      if (!d.names.includes(str(x.label))) d.names.push(str(x.label));
      if (str(x.date) && !d.dates.includes(str(x.date))) d.dates.push(str(x.date));
      return d;
    };
    // a route as a sequence of dots and far stops; sis: the stop indices each entry stands for
    const seqOf = (list, quietFirst) => {
      const seq = [];
      list.forEach((x, i) => {
        if (x.far) { seq.push({ far: x, sis: [i] }); return; }
        const d = ptOf(x, quietFirst && i === 0);
        if (seq.length && seq[seq.length - 1].pt === d) seq[seq.length - 1].sis.push(i);
        else seq.push({ pt: d, sis: [i], x });
      });
      return seq;
    };
    // far stops: an arrow to the map's edge, toward the place
    const edgePoint = (from, lon, lat) => {
      const [tx, ty] = P(lon, lat);
      const m = 14, dx = tx - from.x, dy = ty - from.y;
      let t = Infinity;
      if (dx > 0) t = Math.min(t, (W - m - from.x) / dx); if (dx < 0) t = Math.min(t, (m - from.x) / dx);
      if (dy > 0) t = Math.min(t, (Hh - m - from.y) / dy); if (dy < 0) t = Math.min(t, (m - from.y) / dy);
      return { x: from.x + dx * t, y: from.y + dy * t, edge: true };
    };
    // a route's legs; t is when a leg starts drawing (in legs), reach the time each stop is reached
    const legsOf = (seq, alt, t0) => {
      const out = [], reach = new Map();
      let prev = null;
      for (const s of seq) {
        if (s.pt) {
          if (prev) out.push({ a: prev, b: s.pt, fromFar: !!prev.edge, alt, t: t0 + out.length, dest: s.x });
          prev = s.pt;
          for (const i of s.sis) reach.set(i, t0 + out.length);
        } else if (prev) {
          const e = edgePoint(prev, s.far.lon, s.far.lat);
          e.far = s.far;
          out.push({ a: prev, b: e, toFar: true, alt, t: t0 + out.length });
          // the way back starts beside the way out
          const nx = -(e.y - prev.y), ny = e.x - prev.x, nl = Math.hypot(nx, ny) || 1;
          prev = { x: e.x + nx / nl * 10, y: e.y + ny / nl * 10, edge: true, far: s.far };
          e.back = prev;
        }
      }
      return { legs: out, reach };
    };
    const seqM = seqOf(stops, false);
    const main = legsOf(seqM, false, 0);
    // the second route leaves its dot when the main route gets there, and draws alongside it
    const seqB = br ? seqOf([stops[br.from], ...br.stops], true) : [];
    const second = br ? legsOf(seqB, true, main.reach.get(br.from) || 0) : { legs: [] };
    // a route that joins sets out so that it reaches its meeting stop with the main route
    const seqJ = jn ? seqOf([...jn.stops, stops[jn.to]], false) : [];
    const nJ = Math.max(0, seqJ.filter((x) => x.pt).length - 1);
    const t0J = jn ? Math.max(0, (main.reach.get(jn.to) || 0) - nJ) : 0;
    const joining = jn ? legsOf(seqJ, true, t0J) : { legs: [] };
    const legs = main.legs.concat(second.legs, joining.legs);
    // the second route's own dots (not the ones it shares with the main route)
    const mainPts = new Set(seqM.map((x) => x.pt).filter(Boolean));
    const altPts = new Set([...seqB, ...seqJ].map((x) => x.pt).filter((d) => d && !mainPts.has(d)));
    // legs: gentle curves bowing north (as a great circle would); a leg that retraces an
    // earlier one in reverse bows the other way, so a return trip draws a lens
    const dotR = phone ? 3.2 : 3.6;
    const samples = [];
    const sides = new Map();
    legs.forEach((lg, n) => {
      const ax = lg.a.x, ay = lg.a.y, bx = lg.b.x, by = lg.b.y;
      const alt = lg.alt ? ' jr-alt' : '';
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 2) return;
      const bend = Math.min(0.18 * len, 64) * (lg.toFar || lg.fromFar ? 0.3 : 1);
      const ux = (bx - ax) / len, uy = (by - ay) / len;
      // (uy, -ux) is the left-hand normal; take the side that points up the map
      let side = -ux <= 0 ? 1 : -1;
      const back = sides.get(lg.b) && sides.get(lg.b).get(lg.a);
      if (back) side = back;          // the same curve reversed lies on the other side of the chord
      else {
        // bow the other way if this side would run over another stop's dot
        const clear = (sd) => {
          const qx = (ax + bx) / 2 + uy * bend * sd, qy = (ay + by) / 2 - ux * bend * sd;
          let mn = Infinity;
          const nk = Math.max(12, Math.round(len / 5));
          for (let i = 1; i < nk; i++) {
            const t = i / nk, x = (1 - t) * (1 - t) * ax + 2 * (1 - t) * t * qx + t * t * bx, y = (1 - t) * (1 - t) * ay + 2 * (1 - t) * t * qy + t * t * by;
            for (const q of pts) if (q !== lg.a && q !== lg.b) mn = Math.min(mn, Math.hypot(q.x - x, q.y - y));
          }
          return mn;
        };
        if (clear(side) < 10 && clear(-side) > clear(side)) side = -side;
      }
      const there = sides.get(lg.a) || new Map(); there.set(lg.b, side); sides.set(lg.a, there);
      const cx = (ax + bx) / 2 + uy * bend * side, cy = (ay + by) / 2 - ux * bend * side;
      // trim the ends to the dots
      const t0 = lg.a.edge ? 0 : (dotR + 2) / len, t1 = 1 - (lg.b.edge ? 0 : (dotR + 2.5) / len);
      const q = (t) => [(1 - t) * (1 - t) * ax + 2 * (1 - t) * t * cx + t * t * bx, (1 - t) * (1 - t) * ay + 2 * (1 - t) * t * cy + t * t * by];
      const [sx, sy] = q(t0), [ex, ey] = q(t1);
      // where the year of the move goes: beside the middle of the arrow, on its outer side
      lg.mid = q((t0 + t1) / 2); lg.nrm = [uy * side, -ux * side]; lg.along = (f) => q(t0 + (t1 - t0) * f);
      // control point of the trimmed curve (de Casteljau on [t0, t1])
      const qc = (t) => [(1 - t) * ax + t * cx, (1 - t) * ay + t * cy];
      const qd = (t) => [(1 - t) * cx + t * bx, (1 - t) * cy + t * by];
      const c0 = qc(t0), c1 = qd(t0);
      const mx = c0[0] + (c1[0] - c0[0]) * ((t1 - t0) / (1 - t0)), my = c0[1] + (c1[1] - c0[1]) * ((t1 - t0) / (1 - t0));
      const ns = Math.max(4, Math.round(len / 7));
      for (let s = 1; s < ns; s++) samples.push(q(s / ns));
      const grad = S('linearGradient', { id: `${uid}-g${n}`, gradientUnits: 'userSpaceOnUse', x1: sx.toFixed(1), y1: sy.toFixed(1), x2: ex.toFixed(1), y2: ey.toFixed(1) }, defs);
      S('stop', { offset: '0', class: 'jr-g0' }, grad);
      S('stop', { offset: '0.75', class: 'jr-g1' }, grad);
      const d = `M${sx.toFixed(1)},${sy.toFixed(1)}Q${mx.toFixed(1)},${my.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`;
      // (the second route is a plain thin line: a fade would lose its short legs)
      S('path', { d, class: 'jr-leg' + alt, stroke: lg.alt ? null : `url(#${uid}-g${n})`, 'data-n': lg.t }, gRoute);
      // open chevron at the end, along the curve's final direction
      const dx = ex - mx, dy = ey - my, dl = Math.hypot(dx, dy) || 1;
      const vx = dx / dl, vy = dy / dl, a = 5.5, b = 3.6;
      S('path', {
        d: `M${(ex - vx * a + vy * b).toFixed(1)},${(ey - vy * a - vx * b).toFixed(1)}L${ex.toFixed(1)},${ey.toFixed(1)}L${(ex - vx * a - vy * b).toFixed(1)},${(ey - vy * a + vx * b).toFixed(1)}`,
        class: 'jr-chev' + alt + (lg.toFar ? ' jr-chev-far' : ''), 'data-at': lg.t + 0.95,
      }, gRoute);
    });

    // stop dots and labels: first stop at once, each later one as its leg arrives
    const arrive = new Map();
    legs.forEach((lg) => { if (!lg.b.edge && !(arrive.get(lg.b) <= lg.t + 0.9)) arrive.set(lg.b, lg.t + 0.9); });
    if (seqJ.length && seqJ[0].pt && !arrive.has(seqJ[0].pt)) arrive.set(seqJ[0].pt, t0J);   // the joining route's start
    // keep the replay button's corner clear
    const placed = [{ x: W - (phone ? 46 : 50), y: 0, w: phone ? 46 : 50, h: phone ? 44 : 48 }];
    const fontL = `${phone ? 12.5 : 13.5}px Charter, Georgia, serif`, fontD = `${phone ? 10 : 10.5}px -apple-system, Helvetica, Arial, sans-serif`;
    const hitsLabel = (r) => placed.some((q) => r.x < q.x + q.w + 2 && r.x + r.w + 2 > q.x && r.y < q.y + q.h + 1 && r.y + r.h + 1 > q.y);
    const hitsDot = (r) => pts.filter((q) => q.x > r.x - 5 && q.x < r.x + r.w + 5 && q.y > r.y - 5 && q.y < r.y + r.h + 5).length;
    const onRoute = (r) => samples.filter(([x, y]) => x > r.x - 2 && x < r.x + r.w + 2 && y > r.y - 2 && y < r.y + r.h + 2).length;
    const last = seqM.length && seqM[seqM.length - 1].pt;
    const lastAlt = seqB.length > 1 && seqB[seqB.length - 1].pt !== last ? seqB[seqB.length - 1].pt : null;
    // the most crowded dots choose first
    const crowd = (d) => pts.filter((q) => q !== d && Math.hypot(q.x - d.x, q.y - d.y) < 70).length;
    [...pts].sort((a, b) => crowd(b) - crowd(a) || a.n - b.n).forEach((d) => {
      const name = d.cluster && d.names.length > 2 ? d.cluster : d.names.join(' · ');
      const yr = (t) => t.replace(/^c\. /, '');
      const lastD = d.dates.length ? yr(d.dates[d.dates.length - 1]) : '';
      const arrivedAt = legs.some((lg) => lg.b === d && lg.dest);
      const date = arrivedAt ? '' : d.dates.length > 2 ? `${d.dates[0]}–${/^\d{4}$/.test(lastD) && lastD.slice(0, 2) === d.dates[0].slice(0, 2) ? lastD.slice(2) : lastD}` : d.dates.join(', ');
      const nw = textW(name, fontL), dw = textW(date, fontD), w = Math.max(nw, dw), h = date ? (phone ? 26 : 28) : (phone ? 15 : 16);
      const cands = [];
      for (const o of [0, 9]) {
        cands.push({ x: d.x + 8 + o, y: d.y - 10, anchor: 'start' }, { x: d.x - 8 - o - w, y: d.y - 10, anchor: 'end' },
          { x: d.x - w / 2, y: d.y - h - 6 - o, anchor: 'middle' }, { x: d.x - w / 2, y: d.y + 7 + o, anchor: 'middle' },
          { x: d.x + 5 + o, y: d.y - h - 1 - o, anchor: 'start' }, { x: d.x - 5 - o - w, y: d.y - h - 1 - o, anchor: 'end' },
          { x: d.x + 5 + o, y: d.y + 3 + o, anchor: 'start' }, { x: d.x - 5 - o - w, y: d.y + 3 + o, anchor: 'end' });
      }
      let best = null, bestS = Infinity;
      cands.forEach((c, ci) => {
        const r = { x: c.x, y: c.y, w, h };
        let sc = ci * 0.35 + onRoute(r) * 2.5 + (hitsLabel(r) ? 50 : 0) + hitsDot(r) * 70;
        // a label nearer another stop's dot than its own reads as that stop's
        const cxm = r.x + w / 2, cym = r.y + h / 2, own = Math.hypot(cxm - d.x, cym - d.y);
        if (pts.some((q) => q !== d && Math.hypot(cxm - q.x, cym - q.y) < own - 2)) sc += 40;
        if (r.x < 3 || r.x + w > W - 3 || r.y < 3 || r.y + h > Hh - 3) sc += 60;
        if (sc < bestS) { bestS = sc; best = { ...c, r }; }
      });
      placed.push(best.r);
      const at = arrive.has(d) ? arrive.get(d) : 0;
      const g = S('g', { class: 'jr-stopg' + (d === last ? ' jr-last' : d === lastAlt ? ' jr-last-alt' : '') + (altPts.has(d) ? ' jr-altstop' : '') + (d.n === 0 ? ' jr-first' : '') + (seqJ.length && d === seqJ[0].pt ? ' jr-altstart' : ''), 'data-at': at }, gStops);
      S('circle', { cx: d.x.toFixed(1), cy: d.y.toFixed(1), r: d === last ? dotR + 0.8 : dotR, class: 'jr-dot' }, g);
      const tx = best.anchor === 'start' ? best.r.x : best.anchor === 'end' ? best.r.x + w : best.r.x + w / 2;
      const t1 = S('text', { x: tx.toFixed(1), y: (best.r.y + (phone ? 11 : 12)).toFixed(1), class: 'jr-lab', 'text-anchor': best.anchor }, g);
      t1.textContent = name;
      if (date) { const t2 = S('text', { x: tx.toFixed(1), y: (best.r.y + h - 3).toFixed(1), class: 'jr-date', 'text-anchor': best.anchor }, g); t2.textContent = euroDates(date); }
    });
    // far stops: a label by the edge arrow
    for (const lg of legs) {
      if (!lg.toFar) continue;
      const e = lg.b, f = e.far;
      const backs = stops.filter((x) => x.far && str(x.label) === str(f.label)).map((x) => str(x.date));
      const name = 'to ' + str(f.label), date = backs.join(', ');
      const w = Math.max(textW(name, fontL), textW(date, fontD)), h = 28;
      const midx = e.back ? (e.x + e.back.x) / 2 : e.x;
      let x = midx - w / 2, y = e.y - h - 8;
      if (e.y < Hh / 2) y = e.y + 10;
      if (e.x < 20 || e.x > W - 20) { x = e.x < 20 ? e.x + 12 : e.x - 12 - w; y = e.y - h / 2; }
      x = Math.max(4, Math.min(W - w - 4, x));
      placed.push({ x, y, w, h });
      const g = S('g', { class: 'jr-stopg jr-farg', 'data-at': lg.t + 0.9 }, gStops);
      const t1 = S('text', { x: (x + w / 2).toFixed(1), y: (y + 12).toFixed(1), class: 'jr-lab jr-lab-far', 'text-anchor': 'middle' }, g);
      t1.textContent = name;
      const t2 = S('text', { x: (x + w / 2).toFixed(1), y: (y + h - 3).toFixed(1), class: 'jr-date', 'text-anchor': 'middle' }, g);
      t2.textContent = euroDates(date);
    }
    // the year of each move, by its arrow (far stops carry their own dates)
    const yearOf = (t) => { const m = str(t).match(/\d{4}/); return m ? (/^c\./.test(str(t)) ? 'c. ' : '') + m[0] : ''; };
    for (const lg of legs) {
      if (lg.toFar || !lg.mid || !lg.dest) continue;
      const text = yearOf(lg.dest.date);
      if (!text) continue;
      const w = textW(text, fontD), h = 11;
      let best = null, bestS = Infinity;
      const cands = [];
      for (const f of [0.5, 0.35, 0.65, 0.25, 0.75]) for (const k of [7, -7, 13, -13]) cands.push([lg.along(f), k]);
      cands.forEach(([m0, k], ci) => {
        const cx = m0[0] + lg.nrm[0] * (k + Math.sign(k) * w / 4), cy = m0[1] + lg.nrm[1] * k;
        const r = { x: cx - w / 2, y: cy - h / 2, w, h };
        let sc = ci * 0.5 + (hitsLabel(r) ? 50 : 0) + hitsDot(r) * 70 + onRoute(r) * 3;
        if (r.x < 3 || r.x + w > W - 3 || r.y < 3 || r.y + h > Hh - 3) sc += 60;
        if (sc < bestS) { bestS = sc; best = r; }
      });
      if (bestS >= 50) continue;     // no clear spot: the list under the map has the date
      placed.push(best);
      const t = S('text', { x: (best.x + w / 2).toFixed(1), y: (best.y + h - 2).toFixed(1), class: 'jr-legyr' + (lg.alt ? ' jr-alt' : ''), 'text-anchor': 'middle', 'data-at': lg.t + 0.6 }, gStops);
      t.textContent = text;
    }
    // country and sea names, where they do not crowd the route or a label
    for (const lb of Array.isArray(j.labels) ? j.labels : []) {
      if (!Array.isArray(lb) || lb.length < 3) continue;
      const [text, lon, lat, kind] = lb;
      const [x, y] = P(+lon, +lat);
      const water = kind === 'w' || kind === 'm';
      const font = water ? `italic ${phone ? 10.5 : 11.5}px Charter, Georgia, serif` : `500 ${phone ? 8.5 : 9.5}px -apple-system, Helvetica, Arial, sans-serif`;
      const w = textW(str(text), font) + (water ? 0 : str(text).length * (phone ? 1.4 : 1.7));
      const r = { x: x - w / 2, y: y - 8, w, h: 11 };
      if (r.x < 6 || r.x + w > W - 6 || r.y < 6 || r.y + r.h > Hh - 6) continue;
      if (placed.some((q) => r.x < q.x + q.w + 6 && r.x + r.w + 6 > q.x && r.y < q.y + q.h + 4 && r.y + r.h + 4 > q.y)) continue;
      if (onRoute(r) || pts.some((q) => Math.abs(q.x - x) < w / 2 + 8 && Math.abs(q.y - y + 3) < 12)) continue;
      placed.push(r);
      S('text', { x: x.toFixed(1), y: y.toFixed(1), class: kind === 'm' ? 'jr-sea jr-range' : water ? 'jr-sea' : 'jr-country', 'text-anchor': 'middle' }, gLab).textContent = str(text);
    }
    return svg;
  }

  // ------------------------------------------------------------------ history (#person= / #place=)

  // Does an address name what is on screen now (view, and the open card's person or place)?
  function hashMatchesState(hp) {
    if (state.hl) {
      if (hp.view !== 'highlights' || (hp.tab || 'records') !== state.hlTab) return false;
      const open = document.body.classList.contains('panel-open');
      const card = open && state.panelMode === 'person' ? state.selected : null;
      const rec = open && state.panelMode === 'record' ? state.recordSel : null;
      return (hp.person || null) === card && (hp.record || null) === rec;
    }
    if (hp.view === 'highlights') return false;
    if ((hp.view || 'full') !== state.mode) return false;
    if (normRoot(hp.root) !== state.root) return false;
    const open = document.body.classList.contains('panel-open');
    const place = open && state.panelMode === 'place' ? state.placeSel : null;
    const person = open && state.panelMode === 'person' ? state.selected : null;
    const rec = open && state.panelMode === 'record' ? state.recordSel : null;
    return (hp.place || null) === place && (hp.place ? true : (hp.person || null) === person && (hp.record || null) === rec);
  }

  window.addEventListener('popstate', (e) => {
    if (!state.model) return;
    const hs = e.state || {};
    const hp = parseHash();
    // × on a stacked card already returned to the person; this is its Back landing
    if (stackPop) { stackPop = false; if (hashMatchesState(hp) && !hp.img && !hs.lb) return; }
    // Picture mode: Back closes the viewer and Forward reopens it, over the card as it was
    // (same person, same scroll); only a different page underneath is routed again.
    const wantLb = !!(hp.img || hs.lb);
    const expected = lb.expectPop; lb.expectPop = false;
    const wasLb = lightboxOpen();
    if (wasLb) closeLightbox({ fromHistory: true });
    if ((wasLb || wantLb || expected) && hashMatchesState(hp)) { if (wantLb) lbReopen(hp, hs); return; }
    route(hs, hp);
    if (wantLb) lbReopen(hp, hs);
  });
  // Reopen the picture an entry names; a key that no longer resolves is dropped from the address.
  function lbReopen(hp, hs) {
    const r = lbResolve(hp, hs);
    if (r) { openLightbox(r.items, r.i, { fromHistory: true }); return; }
    const { lb: _drop, ...rest } = history.state || {};
    history.replaceState(rest, '', lbHash(null));
  }
  function route(hs, hp) {
    // Back from a stacked card to the person underneath: uncover their card as it was
    if (state.stack && !hp.record && !hp.place && hp.person && visibleId(hp.person) === state.stack.id) {
      unstack();
      if (hashMatchesState(hp)) return;
    }
    if (hp.view === 'highlights' && state.highlights) {
      const pid = hp.person && state.model.byId.has(visibleId(hp.person)) ? visibleId(hp.person) : null;
      const open = document.body.classList.contains('panel-open') && state.panelMode === 'person' ? state.selected : null;
      const same = !!pid && state.hl && open === pid && (hp.tab || 'records') === state.hlTab;
      // Back to a group or story the search opened: scroll to it again, unless returning
      // from another view to where the reader had scrolled
      const toTarget = !pid && !Number.isFinite(hs.hlScroll) && (state.hl || !Number.isFinite((state.hlScrolls || {})[hlTabFor(hp.tab)]));
      const rec = !pid && recordById(hp.record) ? hp.record : null;
      if (hp.tab === 'reclist' && rlSetSort(hp.sort) && state.hl && state.hlTab === 'reclist') state.hlDirty = true;
      openHighlights({ fromHistory: true, tab: hp.tab, scroll: hs.hlScroll, keepPanel: same || !!rec });
      if (rec) openRecord(rec, { fromHistory: true, keepHl: true, stack: hs.stack });
      else if (pid && !same) hlOpenPerson(pid, hp.ev, { fromHistory: true });
      else if (toTarget) hlScrollToTarget(hp, false);
      return;
    }
    closeHighlights();
    if (hp.place) { openPlace(hp.place, { fromHistory: true, stack: hs.stack }); return; }
    const view = hp.view || (hs.mode === 'pedigree' || hs.mode === 'family' ? 'tree' : hs.mode) || 'full';
    const pid = hp.person && state.model.byId.has(visibleId(hp.person)) ? visibleId(hp.person) : null;
    const rec = !pid && recordById(hp.record) ? hp.record : null;
    if (!pid && !rec && document.body.classList.contains('panel-open')) closePanel({ fromHistory: true });
    const root = normRoot(hp.root), rootChanged = root !== state.root;
    state.root = root;
    if (view !== state.mode) setMode(view, { fromHistory: true });
    else if (rootChanged && view !== 'map') refreshChart();
    renderRootChip();
    if (pid) select(pid, { center: true, fromHistory: true });
    else if (rec) openRecord(rec, { fromHistory: true, keepHl: false, stack: hs.stack });
    else if (view === 'map') {
      const path = hp.path && state.model.byId.has(hp.path) ? hp.path : null;
      if (path !== state.journey) setJourney(path, { fit: !!path });
    }
  }

  window.addEventListener('resize', () => { if (mapShown()) scheduleMapOverlay(); });

  // Size legend: 1 / 10 / 30 people.
  (() => {
    const box = $('map-size');
    const ns = [1, 10, 30];
    const R = ns.map(bubbleR);
    const W = R.reduce((s, r) => s + 2 * r + 14, 0) + 4, Hh = 2 * R[2] + 16;
    const svgEl = S('svg', { width: W, height: Hh, viewBox: `0 0 ${W} ${Hh}`, 'aria-hidden': 'true' });
    let x = 2;
    ns.forEach((n, i) => {
      const r = R[i];
      S('circle', { cx: x + r, cy: 2 * R[2] - r + 1, r, class: 'ms-c' }, svgEl);
      S('text', { x: x + r, y: Hh - 1, class: 'ms-t' }, svgEl).textContent = String(n);
      x += 2 * r + 14;
    });
    put(box, H('span', { class: 'ms-k' }, 'People per place'), svgEl);
  })();

  applyView();
  poll();
})();
