/* Mutual information (what predicts the Israeli vote) — page logic. Data files in data/ are produced by scripts/build_site_data.py */
{
/* the deploy's version (scripts/stamp_site.py). Data and glossary requests carry it, so a browser never mixes files of two
   deploys; a page whose index.html is older than this script (a cached copy) reloads itself once to get the new one */
const SITE_V = "2f8a18433b";
{ const m = document.querySelector('meta[name="site-version"]')?.content;
  if (SITE_V && m && m !== SITE_V) { try { if (sessionStorage.getItem("siteReload") !== SITE_V) { sessionStorage.setItem("siteReload", SITE_V); location.reload(); } } catch (e) { /* no storage: carry on */ } } }
const withV = path => (SITE_V ? path + (path.includes("?") ? "&" : "?") + "v=" + SITE_V : path);
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 0) => (Number.isFinite(x) ? (x * 100).toFixed(d) + "%" : "–");
/* in sentences: the precision the charts use (one decimal under 10%), without a trailing ".0" */
const pctProse = x => pct(x, x < 0.1 ? 1 : 0).replace(/\.0%$/, "%");
const fmtInt = x => Math.round(x).toLocaleString("en-US");
const S = window.InfoStats;

const BLOC = {
  netanyahu: { c: "var(--b-netanyahu)", dark: false },
  change: { c: "var(--b-change)", dark: false },
  arab: { c: "var(--b-arab)", dark: false },
  middle: { c: "var(--b-middle)", dark: true },
  other: { c: "var(--b-other)", dark: true },
  abstain: { c: "var(--b-abstain)", dark: true },
  did_not_vote: { c: "var(--b-abstain)", dark: true },
  new_voters: { c: "var(--b-abstain)", dark: true }
};
/* trait-category colours: ordered traits get the blue ordinal ramp, nominal ones the categorical slots 5–8 */
const ORD = ["#bcd8f8", "#84b9f3", "#519ced", "#2370cd", "#1757ac", "#0e3d7e"];

let core = null, hist = null, deciles = null, boxes = null, flows = null;
const micro = {};

/* ---------- tooltip ---------- */
const tip = $("#tip"), tips = new Map();
let tipSeq = 0;
const tipId = html => { const k = "t" + (++tipSeq); tips.set(k, html); return k; };
function placeTip(x, y) {
  const r = tip.getBoundingClientRect();
  let left = x + 14, top = y + 14;
  if (left + r.width > innerWidth - 8) left = x - r.width - 14;
  if (top + r.height > innerHeight - 8) top = y - r.height - 14;
  tip.style.left = Math.max(8, left) + "px"; tip.style.top = Math.max(8, top) + "px";
}
document.addEventListener("pointermove", e => {
  const t = e.target.closest?.("[data-tip]");
  if (t && tips.has(t.dataset.tip)) { tip.innerHTML = tips.get(t.dataset.tip); tip.style.opacity = 1; placeTip(e.clientX, e.clientY); }
  else if (!e.target.closest?.("canvas")) tip.style.opacity = 0;
});
document.addEventListener("focusin", e => {
  const t = e.target.closest?.("[data-tip]");
  if (t && tips.has(t.dataset.tip)) { const r = t.getBoundingClientRect(); tip.innerHTML = tips.get(t.dataset.tip); tip.style.opacity = 1; placeTip(r.left, r.bottom); }
});
document.addEventListener("focusout", () => { tip.style.opacity = 0; });
addEventListener("scroll", () => { tip.style.opacity = 0; }, { passive: true });

/* ---------- small UI helpers ---------- */
function segmented(container, label, options, value, onChange, disabled = () => false) {
  const wrap = document.createElement("div");
  wrap.className = "seg"; wrap.setAttribute("role", "group"); wrap.setAttribute("aria-label", label);
  wrap.innerHTML = `<span>${esc(label)}</span>` + options.map(o =>
    `<button type="button" data-v="${esc(o.id)}" aria-pressed="${o.id === value}" ${disabled(o.id) ? "disabled style='opacity:.4;cursor:not-allowed'" : ""}>${esc(o.label)}</button>`).join("");
  wrap.addEventListener("click", e => {
    const b = e.target.closest("button[data-v]");
    if (!b || b.disabled) return;
    onChange(b.dataset.v);
  });
  container.appendChild(wrap);
}
const darkMode = () => document.documentElement.dataset.theme === "dark" || (document.documentElement.dataset.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
const traitLabel = id => core.traits[id]?.label ?? id;
const catLabel = (trait, i) => core.traits[trait]?.cats?.[i]?.label ?? String(i);   // Hebrew number ranges: i18n.js isoRanges
/* the answers a survey trait takes, under its name in the ranking (area traits are deciles, so none) */
const traitSub = id => {
  const T = core.traits[id]; if (!T?.cats || id.startsWith("a_")) return "";
  const L = T.cats.map(c => c.label);
  return T.ordered ? `${L[0]} … ${L[L.length - 1]}` : L.length > 5 ? L.slice(0, 3).join(" · ") + " …" : L.join(" · ");
};
const NOMINAL = ["#ee7fac", "#008a17", "#6a4ce2", "#ec4647", "#257de0", "#f47230", "#00b894", "#f2a600", "#9aa1ad", "#5f6775", "#c3c7cf"];
const NOMINAL_DARK = new Set(["#ee7fac", "#00b894", "#f2a600", "#9aa1ad", "#c3c7cf"]);
function catColor(trait, i) {
  const t = core.traits[trait];
  const k = t?.cats?.length ?? 1;
  if (t?.ordered) { const f = k <= 1 ? 1 : i / (k - 1); return `color-mix(in oklab, var(--seq-hi) ${Math.round(f * 100)}%, var(--seq-lo))`; }
  return NOMINAL[Math.min(i, NOMINAL.length - 1)];
}
function catDark(trait, i) {
  const t = core.traits[trait], k = t?.cats?.length ?? 1;
  if (t?.ordered) { const f = k <= 1 ? 1 : i / (k - 1); return darkMode() ? f > 0.55 : f < 0.45; }
  return NOMINAL_DARK.has(NOMINAL[Math.min(i, NOMINAL.length - 1)]);
}
/* colours and names for the categories of a vote outcome. Parties are tints of their bloc's hue */
const EXTRA = { rest: "var(--b-other)", voted: "var(--b-voted)", abstain: "var(--b-abstain)" };
function voteStyle(outcome, ids, lens) {
  const out = new Map();
  if (outcome === "party") {
    const L = core.lists[lens] || core.lists.boxes;
    const info = id => L.find(x => x.id === id) || { id, short: id, name: id, bloc: "other" };
    const byBloc = {};
    ids.forEach(id => { const b = info(id).bloc; (byBloc[b] ||= []).push(id); });
    for (const id of ids) {
      const l = info(id), same = byBloc[l.bloc], i = same.indexOf(id), k = same.length;
      const mix = k <= 1 ? 100 : Math.round(100 - (i * 62) / (k - 1));
      const base = (BLOC[l.bloc] || BLOC.other).c;
      out.set(id, { name: l.name, short: l.short, c: mix === 100 ? base : `color-mix(in srgb, ${base} ${mix}%, var(--surface))`, dk: !!BLOC[l.bloc]?.dark || mix < 72 });
    }
    return out;
  }
  for (const id of ids) {
    const name = core.blocNames[id] || id;
    out.set(id, { name, short: name, c: BLOC[id]?.c || EXTRA[id] || "var(--b-other)", dk: !!BLOC[id]?.dark && id !== "voted" });
  }
  return out;
}

/* ---------- ranking chart (used by turnout and past vote; the hero draws its own bars with heroBars) ---------- */
function rankChart(el, rows, { max = null, view = "alone", note = "", pick = null, sel = null, ctl = "" } = {}) {
  /* rows: [{label, sub, v, lo, hi, kind: 'trait'|'bench'|'total', tipHtml, t}]; a row whose trait t is in pick gets a button
     that opens its split (in the element ctl), and sel marks the one open */
  const vmax = max ?? Math.max(0.05, ...rows.map(r => Math.max(r.v ?? 0, r.hi ?? 0)));
  const scale = x => Math.max(0, Math.min(1, x / vmax)) * 100;
  const ticks = niceTicks(vmax);
  let html = `<div class="gridwrap"><div class="rank">`;
  let topDone = false, sepDone = false, lastGroup = null;
  for (const r of rows) {
    if (r.group !== undefined) {
      if (r.group !== lastGroup) { html += `<div class="sep">${esc(r.group)}</div>`; lastGroup = r.group; }
    } else if (r.kind !== "trait" && !sepDone) { html += `<div class="sep">${esc(r.sepLabel || "For comparison")}</div>`; sepDone = true; }
    const isTop = r.highlight === true || (r.group === undefined && r.kind === "trait" && !topDone && r.highlight !== false);
    if (isTop) topDone = true;
    const can = !!(r.t && pick?.has(r.t)), on = can && r.t === sel;
    const t = tipId((r.tipHtml || `<b>${pct(r.v, 1)}</b><br>${esc(r.label)}`) + (can ? `<br><i>Click to see the split</i>` : ""));
    const ci = Number.isFinite(r.lo) && Number.isFinite(r.hi) ? `<div class="ci" style="inset-inline-start:${scale(Math.max(0, r.lo))}%;width:${Math.max(0.5, scale(r.hi) - scale(Math.max(0, r.lo)))}%"></div>` : "";
    const lab = `${esc(r.label)}${r.sub ? `<small>${esc(r.sub)}</small>` : ""}`;
    html += `<div class="row ${isTop ? "top" : ""}${on ? " sel" : ""}" data-tip="${t}"${can ? "" : ' tabindex="0"'}>
      ${can ? `<button type="button" class="lab" data-t="${esc(r.t)}" data-tip="${t}" aria-expanded="${on}" aria-controls="${ctl}">${lab}</button>` : `<div class="lab">${lab}</div>`}
      <div class="track"><div class="bar ${r.kind === "bench" ? "bench" : r.kind === "total" ? "total" : ""}" style="width:${scale(Math.max(0, r.v))}%"></div>${ci}</div>
      <div class="val">${pct(r.v, r.v < 0.1 ? 1 : 0)}</div></div>`;
  }
  html += `</div></div>`;
  html += `<div class="rank" style="margin-top:0"><div></div><div class="axisx">${axisLabels(ticks, scale)}</div><div></div></div>`;
  if (note) html += `<p class="tiny muted" style="margin:4px 0 0">${note}</p>`;
  el.innerHTML = html;
}
/* The x-axis labels of the information charts, NYT style: plain numbers, with the unit on the last labelled tick only
   ("0  10  20  30% info"). Phones label every other tick (index.html), so the unit goes on the last one shown there.
   A label at the far end of the axis is anchored to end at its gridline, so it never runs past the chart. */
function axisLabels(ticks, sc) {
  const n = ticks.length, last = matchMedia("(max-width:560px)").matches ? (n - 1) - ((n - 1) % 2) : n - 1;
  return ticks.map((t, i) => {
    const num = (t * 100).toFixed(0), at = sc(t);
    if (i !== last) return `<span style="inset-inline-start:${at}%">${num}</span>`;
    return `<span class="unit${at > 88 ? " end" : ""}" style="inset-inline-start:${at}%"><bdi>${num}%\u00a0${I18N.pick("info", "מידע")}</bdi></span>`;   // one item, so the flex label never splits; dir=auto puts the % before "מידע" in Hebrew
  }).join("");
}
function niceTicks(vmax) {
  const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25];
  let step = steps.find(s => vmax / s <= 5) || 0.25;
  const out = [];
  for (let t = 0; t <= vmax + 1e-9; t += step) out.push(+t.toFixed(4));
  return out;
}
function tableHtml(head, rows) {
  return `<table><thead><tr>${head.map((h, i) => `<th class="${i ? "r" : ""}">${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td class="${i ? "r" : ""}">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

/* ---------- hero: the answer ----------
   One chart with an Advanced mode. While its settings are untouched the chart shows the rankings computed in advance
   (core.rankings). A custom group or traits marked as already known switch the same chart to a live computation from
   the dataset's rows (see "live ranking" below); so does an outcome that was not ranked in advance for a group. */
const st = { lens: null, outcome: "bloc", pop: "all", base: "all", view: "alone", adv: false, filters: {}, known: new Set(), focus: null, edit: null };
const VIEWS = [{ id: "alone", label: "Alone" }, { id: "unique", label: "On top of the rest" }, { id: "shapley", label: "Fair share" }, { id: "steps", label: "Step by step" }];
const VIEW_OFF = "This view needs models fitted in advance, so it is off while Advanced settings are in use.";
const STEP_NOTE = "Each step adds the trait that tells the most once those above it are known.";
const OUTS = ["bloc", "party", "netanyahu", "turnout", "full"];
const ARROW = `<svg class="arr" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;
const rkey = (lens, outcome, pop) => `${lens}|${outcome}|${pop}`;
const isSurvey = lens => lens.startsWith("survey");
const dsFor = lens => core.explorer.datasets.find(d => d.lens === lens) || core.explorer.datasets[0];
const heroCard = () => $("#rankControls").closest(".card");
const spans = list => list.filter(Boolean).map(s => `<span>${esc(s)}</span>`).join(" ");
/* each Among group as a filter on the dataset's rows: the definitions scripts/build_site_data.py ranks */
const POP_FILTERS = {
  person: { all: {}, jewish: { religion: [0] }, jewish_nonharedi: { religion: [0], religiosity: [1, 2, 3, 4] }, arab: { religion: [1, 2] } },
  box: { all: {}, jewish: { a_religion: [0, 1] }, jewish_nonharedi: { a_religion: [0, 1], a_religiosity: [2, 3, 4, 5, 6] }, arab: { a_religion: [3, 4, 5, 6] } }
};
const asSets = f => Object.fromEntries(Object.entries(f || {}).map(([t, a]) => [t, new Set(a)]));
const popFilters = (lens, pop) => asSets(POP_FILTERS[dsFor(lens).unit]?.[pop]);
/* a canonical key for a group's filters; a filter that keeps every category is no filter */
const fkey = F => Object.keys(F).filter(t => F[t] && F[t].size < (core.traits[t]?.cats?.length ?? Infinity)).sort()
  .map(t => t + ":" + [...F[t]].sort((a, b) => a - b).join(",")).join("|");
const matchPop = () => heroPops(st.lens).find(p => fkey(popFilters(st.lens, p)) === fkey(st.filters));
/* quick picks: the dataset's presets that are not already Among groups */
const extraPresets = lens => (dsFor(lens).presets || []).filter(pr => !heroPops(lens).some(p => fkey(popFilters(lens, p)) === fkey(asSets(pr.filters))));
const groupName = () => (st.pop !== "custom" ? popLabel(st.lens, st.pop) : extraPresets(st.lens).find(pr => fkey(asSets(pr.filters)) === fkey(st.filters))?.label || "Custom group");
/* Predict: what was ranked for the lens, Turnout everywhere (the surveys explain why they cannot), "Bloc or no vote" under Advanced */
const heroOutcomes = lens => OUTS.filter(o => o === "turnout" || (!!core.rankings[rkey(lens, o, "all")] && (o !== "full" || st.adv || st.outcome === "full")));
const outLabel = o => (o === "turnout" ? "Turnout" : core.outcomes[o]?.label ?? o);
const advCount = () => (st.pop === "custom" ? Object.keys(st.filters).filter(t => st.filters[t]).length : 0) + st.known.size;
function heroMode() {
  if (st.outcome === "turnout" && isSurvey(st.lens)) return "noturnout";
  if (st.pop === "arab" && isSurvey(st.lens)) return "empty";
  if (st.pop !== "custom" && !st.known.size && hasRanking(st.lens, st.outcome, st.pop)) return "pre";
  return "live";
}
function renderHero() {
  if (!st.lens) { Object.assign(st, core.defaults); setPop(st.pop); }
  fixState();
  const mode = heroMode(), live = mode === "live";
  const view = live && (st.view === "unique" || st.view === "shapley") ? "alone" : st.view;
  const f = focusKey();
  heroControls(live, view);
  renderAdvanced();
  $("#viewNote").hidden = true;
  $("#rankLive").hidden = true; $("#rankLive").innerHTML = "";
  $("#rankTable").closest("details").hidden = mode === "empty" || mode === "noturnout";
  if (mode === "noturnout") heroNoTurnout();
  else if (mode === "empty") heroEmpty();
  else if (mode === "pre") heroPre(view);
  else heroLive(view);
  renderBreak();
  focusBack(f);
  renderHeadline();
}
/* segmented buttons; an option that does not apply stays visible, greyed, and says why when pressed */
function heroSeg(container, label, options, value, onChange, why = () => "") {
  const wrap = document.createElement("div");
  wrap.className = "seg"; wrap.setAttribute("role", "group"); wrap.setAttribute("aria-label", label); wrap.dataset.k = label;
  wrap.innerHTML = `<span>${esc(label)}</span>` + options.map(o => {
    const w = why(o.id);
    return `<button type="button" data-v="${esc(o.id)}" aria-pressed="${o.id === value}"${w ? ` class="off" aria-disabled="true" title="${esc(w)}"` : ""}>${esc(o.label)}</button>`;
  }).join("");
  wrap.addEventListener("click", e => {
    const b = e.target.closest("button[data-v]"); if (!b) return;
    if (b.getAttribute("aria-disabled") === "true") { const n = $("#viewNote"); n.textContent = b.title; n.hidden = false; return; }
    onChange(b.dataset.v);
  });
  container.appendChild(wrap);
}
function heroControls(live, view) {
  const c = $("#rankControls"); c.innerHTML = "";
  heroSeg(c, "Data", core.lenses.map(l => ({ id: l.id, label: l.label })), st.lens, v => { setLens(v); renderHero(); });
  heroSeg(c, "Predict", heroOutcomes(st.lens).map(o => ({ id: o, label: outLabel(o) })), st.outcome, v => { st.outcome = v; renderHero(); });
  /* Arab voters are always offered; where a lens has too few of them the chart gives way to an explanation */
  const pops = heroPops(st.lens).map(p => ({ id: p, label: popLabel(st.lens, p) }));
  if (st.pop === "custom") pops.push({ id: "custom", label: groupName() });
  heroSeg(c, "Among", pops, st.pop, v => { if (v !== "custom") { setPop(v); renderHero(); } else if (!st.adv) setAdv(true); });
  heroSeg(c, "View", VIEWS, view, v => { st.view = v; renderHero(); }, v => (live && (v === "unique" || v === "shapley") ? VIEW_OFF : ""));
  const n = advCount();
  c.insertAdjacentHTML("beforeend", `<button type="button" class="advbtn" id="advBtn" aria-expanded="${st.adv}" aria-controls="advPanel">` +
    `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5.5h8.5M15.5 5.5H17M3 10h2.5M9.5 10H17M3 14.5h9.5M16.5 14.5h.5"/><circle cx="13.5" cy="5.5" r="2"/><circle cx="7.5" cy="10" r="2"/><circle cx="14.5" cy="14.5" r="2"/></svg>` +
    `<span>Advanced</span>${n ? `<b class="advn">${n}</b>` : ""}<svg class="chev" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 8 4 4 4-4"/></svg></button>`);
}
/* "#explore" (the old Explorer tab's address) names the chart with its Advanced settings open, so that state can be linked */
function setAdv(open) {
  st.adv = open; renderHero();
  const h = location.hash, want = open ? "#explore" : "#answer";
  if (document.documentElement.dataset.tab === "answer" && h !== want && (open || h === "#explore")) history.replaceState(history.state, "", want);
}
function openAdvanced() { if (st.adv) return; st.adv = true; if (core) renderHero(); }
/* picking an Among group replaces any custom filters with that group's; traits marked as known stay */
function setPop(p) { st.pop = st.base = p; st.filters = popFilters(st.lens, p); }
function syncPop() { const p = matchPop(); if (p) st.pop = st.base = p; else st.pop = "custom"; }
function setLens(v) {
  const from = dsFor(st.lens), to = dsFor(v);
  st.lens = v;
  if (st.pop === "custom") {
    /* a custom group keeps the filters both datasets have (the two surveys code their traits alike) */
    const F = {};
    for (const t in st.filters) if (st.filters[t] && from.filterTraits.includes(t) && to.filterTraits.includes(t)) F[t] = st.filters[t];
    st.filters = F; syncPop();
  } else st.filters = popFilters(v, st.pop);
  st.known = new Set([...st.known].filter(t => to.traits.includes(t)));
}
function fixState() {
  const outs = heroOutcomes(st.lens);
  if (!outs.includes(st.outcome)) st.outcome = outs[0];
  if (st.pop !== "custom" && !heroPops(st.lens).includes(st.pop)) setPop("all");
  if (st.focus && !dsFor(st.lens).traits.includes(st.focus)) st.focus = null;
}
function toggleCat(t, c) {
  const k = core.traits[t].cats.length, s = new Set(st.filters[t] || Array.from({ length: k }, (_, i) => i));
  s.has(c) ? s.delete(c) : s.add(c);
  if (!s.size) return;   // a group has to keep someone
  if (s.size === k) delete st.filters[t]; else st.filters[t] = s;
  syncPop(); renderHero();
}
function resetAdv() { st.known.clear(); setPop(st.base || "all"); renderHero(); }
/* re-rendering replaces the buttons: put the keyboard focus back on the same control */
function focusKey() {
  const a = document.activeElement, card = heroCard();
  if (!a || a === document.body || !card.contains(a)) return null;
  return a.id ? { id: a.id } : { k: a.closest("[data-k]")?.dataset.k, v: a.dataset.v ?? a.dataset.t };
}
function focusBack(f) {
  const a = document.activeElement, card = heroCard();
  if (!f || (a && a !== document.body && card.contains(a))) return;
  const q = s => card.querySelector(s), k = f.k && CSS.escape(f.k), v = CSS.escape(f.v ?? "");
  const el = f.id ? document.getElementById(f.id) : k ? q(`[data-k="${k}"] [data-v="${v}"]`) || q(`[data-k="${k}"] [aria-pressed="true"]`) : q(`button.lab[data-t="${v}"]`);
  el?.focus({ preventScroll: true });
}
function heroPre(view) {
  const R = core.rankings[rkey(st.lens, st.outcome, st.pop)], L = core.lenses.find(l => l.id === st.lens);
  const steps = view === "steps" ? preSteps(R) : null;
  const rows = steps ? stepRows(steps) : R.traits.filter(t => t[view]).slice().sort((a, b) => b[view].U - a[view].U).map(t => ({
    t: t.id, label: traitLabel(t.id), sub: traitSub(t.id), v: Math.max(0, t[view].U), lo: t[view].lo, hi: t[view].hi, kind: "trait",
    tipHtml: `<b><bdi dir="ltr">${pct(t[view].U, 1)}</bdi></b> of the information about the ${esc(core.outcomes[st.outcome].noun)}<br>${esc(traitLabel(t.id))} · ${esc(VIEWS.find(x => x.id === view).label.toLowerCase())}` +
      (Number.isFinite(t[view].lo) ? `<br>90% interval ${pct(t[view].lo, 1)}–${pct(t[view].hi, 1)}` : "") +
      (t.pFirst != null && view === "alone" ? `<br>Ranks first in ${pct(t.pFirst)} of resamples` : "") +
      (t.acc != null ? `<br>Guess right ${pct(t.acc)} of the time (vs ${pct(t.acc0)} without it)` : "") +
      (t.tau != null ? `<br>Variance explained τ = ${pct(t.tau, 1)}` : "") +
      (t.alone?.I != null ? `<br>${t.alone.I.toFixed(3)} bits of ${R.H.toFixed(2)}` : "")
  }));
  if (R.total) rows.push({ label: "All traits together", v: R.total.U, kind: "total", sepLabel: "For comparison", tipHtml: `<b>${pct(R.total.U, 1)}</b><br>The best model built from these traits${R.total.best ? ` (${R.total.best.map(t => traitLabel(t).toLowerCase()).join(", ")})` : ""}` });
  for (const b of R.bench || []) rows.push({ label: b.label, sub: b.sub, v: b.U, lo: b.lo, hi: b.hi, kind: "bench", sepLabel: "For comparison", tipHtml: `<b>${pct(b.U, 1)}</b><br>${esc(b.label)}${b.note ? "<br>" + esc(b.note) : ""}` });
  heroBars($("#rankChart"), rows);
  $("#rankSource").innerHTML = spans([`${L.source} · ${popLabel(st.lens, st.pop)} · ${R.nLabel || ""} · information needed to know the ${core.outcomes[st.outcome].noun}: ${R.H.toFixed(2)} bits.`,
    isSurvey(st.lens) && view === "alone" ? "Whiskers: 90% intervals from resampling." : "", steps ? STEP_NOTE : "",
    steps ? "The first step is the trait alone; the later steps come from models fitted to several traits at once." : "",
    st.lens === "boxes" ? "Every vote is counted, so there is no sampling error; traits describe neighbourhoods, not people." : ""]);
  $("#rankTable").innerHTML = steps ? stepTable(steps) : tableHtml(["Trait", "Alone", "On top of the rest", "Fair share", "Guess right"],
    R.traits.map(t => [traitLabel(t.id), pct(t.alone?.U, 1), pct(t.unique?.U, 1), pct(t.shapley?.U, 1), t.acc != null ? pct(t.acc) : "–"]));
}
/* "Step by step" from the rankings computed in advance: their greedy order, cut where a step adds under 0.2 points
   (the same cut as in "20 questions", under the main chart) */
function preSteps(R) {
  const out = []; let prev = 0, cum = 0;
  for (const [i, g] of (R.greedy || []).entries()) {
    const inc = g.Ucum - prev; prev = g.Ucum;
    if (i > 0 && inc < 0.002) break;
    /* the first step shows the trait's Alone value, so the two views agree; later steps add the models' increments */
    const gain = i === 0 ? R.traits.find(t => t.id === g.id)?.alone?.U ?? inc : inc;
    cum += gain;
    out.push({ t: g.id, gain, cum });
  }
  return out;
}
const stepRows = steps => steps.map((s, i) => ({ t: s.t, n: i + 1, label: traitLabel(s.t), sub: traitSub(s.t), v: Math.max(0, s.gain), base: Math.max(0, s.cum - s.gain), plus: i > 0, kind: "trait",
  tipHtml: i ? `<b><bdi dir="ltr">+${pct(s.gain, 1)}</bdi></b> on top of the traits above<br>${esc(traitLabel(s.t))} · ${pct(s.cum, 1)} together`
    : `<b>${pct(s.gain, 1)}</b> of the information about the ${esc(core.outcomes[st.outcome].noun)}<br>${esc(traitLabel(s.t))}` }));
const stepTable = steps => tableHtml(["Trait", "Adds", "Together"], steps.map((s, i) => [`${i + 1}. ${traitLabel(s.t)}`, (i ? "\u2066+" : "") + pct(s.gain, 1) + (i ? "\u2069" : ""), pct(s.cum, 1)]));   // U+2066/2069 keep "+3.7%" whole in Hebrew
/* the hero's bars: rankChart's layout, plus trait names that open a breakdown and step bars that start where the last one ended */
function heroBars(el, rows) {
  /* each value is printed just past its bar, or past its whisker when it has one; the axis runs on to a round tick far enough
     out that the value after the longest bar or whisker still fits inside the chart (about 50px of the track) */
  const W = (el.clientWidth || 640) - 16, mq = q => matchMedia(q).matches;   // less .rank.inl's end padding; the column widths are in index.html
  const track = Math.max(140, mq("(max-width:560px)") ? W * 0.6 - 8 : W - 200 - (mq("(max-width:760px)") ? 8 : 14)), room = Math.min(0.4, 50 / track);
  const ends = rows.map(r => Math.max(Math.max(0, r.base || 0) + Math.max(0, r.v ?? 0), Number.isFinite(r.hi) ? r.hi : 0));
  const top0 = Math.max(0.05, ...ends) / (1 - room);
  const tick = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25].find(s => top0 / s <= 5) || 0.25, vmax = Math.ceil(top0 / tick - 1e-9) * tick;
  const sc = x => Math.max(0, Math.min(1, x / vmax)) * 100;
  const can = new Set(dsFor(st.lens).traits);
  let h = `<div class="gridwrap"><div class="rank inl">`, top = false, sep = false;
  for (const [ri, r] of rows.entries()) {
    if (r.kind !== "trait" && !sep) { h += `<div class="sep">${esc(r.sepLabel ?? "For comparison")}</div>`; sep = true; }
    const isTop = r.kind === "trait" && !top; if (isTop) top = true;
    const pick = !!r.t && can.has(r.t), on = pick && r.t === st.focus, b0 = Math.max(0, r.base || 0), v = Math.max(0, r.v ?? 0);
    const tp = tipId((r.tipHtml || `<b>${pct(r.v, 1)}</b><br>${esc(r.label)}`) + (pick ? `<br><i>Click to see the split</i>` : ""));
    const ci = Number.isFinite(r.lo) && Number.isFinite(r.hi) ? `<div class="ci" style="inset-inline-start:${sc(Math.max(0, r.lo))}%;width:${Math.max(0.5, sc(r.hi) - sc(Math.max(0, r.lo)))}%"></div>` : "";
    const lab = `${r.n ? `<span class="sn">${r.n}</span>` : ""}${esc(r.label)}${r.sub ? `<small>${esc(r.sub)}</small>` : ""}`;
    h += `<div class="row${isTop ? " top" : ""}${on ? " sel" : ""}" data-tip="${tp}">` +
      (pick ? `<button type="button" class="lab" data-t="${esc(r.t)}" data-tip="${tp}" aria-expanded="${on}" aria-controls="rankBreak">${lab}</button>` : `<div class="lab">${lab}</div>`) +
      `<div class="track">${b0 ? `<div class="bar base" style="width:${sc(b0)}%"></div>` : ""}<div class="bar${r.kind === "bench" ? " bench" : r.kind === "total" ? " total" : ""}${b0 ? " add" : ""}" style="${b0 ? `inset-inline-start:${sc(b0)}%;` : ""}width:${sc(b0 + v) - sc(b0)}%"></div>${ci}` +
      `<span class="vin" style="inset-inline-start:${sc(ends[ri])}%"><bdi dir="ltr">${r.plus ? "+" : ""}${pct(r.v, r.v < 0.1 ? 1 : 0)}</bdi></span></div></div>`;   // bdi: "+3.7%" keeps its sign in front in Hebrew too
  }
  h += `</div></div><div class="rank inl" style="margin-top:0"><div></div><div class="axisx">${axisLabels(niceTicks(vmax), sc)}</div></div>`;
  if (rows.some(r => r.t && can.has(r.t))) h += `<p class="tiny muted brk-hint" style="margin:6px 0 0"${st.focus ? " hidden" : ""}><span>Select a trait to see the split.</span>` +
    (st.adv ? "" : ` <span>Open Advanced to rank the traits inside any group, or on top of traits you already know.</span>`) + `</p>`;
  el.innerHTML = h;
}
function markSel() {
  for (const b of $("#rankChart").querySelectorAll("button.lab[data-t]")) { const on = b.dataset.t === st.focus; b.setAttribute("aria-expanded", on); b.parentElement.classList.toggle("sel", on); }
  const h = $("#rankChart .brk-hint"); if (h) h.hidden = !!st.focus;
}
/* clicking a trait (its name or its bar) opens how the outcome splits by it, under the chart; clicking it again closes that */
$("#rankChart").addEventListener("click", e => {
  const b = e.target.closest("button.lab[data-t]") || e.target.closest(".row")?.querySelector("button.lab[data-t]");
  if (!b || !core) return;
  st.focus = st.focus === b.dataset.t ? null : b.dataset.t;
  markSel(); renderBreak(true);
});
$("#rankBreak").addEventListener("click", e => {
  if (!e.target.closest(".brk-x")) return;
  const t = st.focus; st.focus = null; markSel(); renderBreak();
  $("#rankChart").querySelector(`button.lab[data-t="${CSS.escape(t || "")}"]`)?.focus();
});
$("#rankControls").addEventListener("click", e => { if (e.target.closest("#advBtn") && core) setAdv(!st.adv); });
function renderBreak(reveal = false) {
  const box = $("#rankBreak"), ds = dsFor(st.lens), t = st.focus, mode = heroMode();
  if (!t || mode === "empty" || mode === "noturnout" || !ds.traits.includes(t)) { box.hidden = true; box.innerHTML = ""; return; }
  const D = micro[ds.id];
  box.hidden = false;
  if (!D) { box.innerHTML = `<p class="small muted">Loading…</p>`; loadMicro(ds.id).then(() => renderBreak(reveal), () => { box.hidden = true; }); return; }
  const o = st.outcome, votes = D.voteCats[o];
  if (!votes) { box.hidden = true; return; }
  const idx = rowsOf(D, o, st.filters), J = jointOf(D, t, idx, o), C = votes.length, cats = D.cats[t], byBox = D.unit === "box";
  const VS = voteStyle(o, votes, ds.lens), cell = (a, b) => J.T[a * C + b];
  const used = votes.filter((_, b) => cats.some((_, a) => cell(a, b) > 0));
  const counts = new Array(cats.length).fill(0);
  if (!byBox) for (const i of idx) if (D.cols[t][i] >= 0) counts[D.cols[t][i]]++;
  box.innerHTML = `<div class="brk-head"><h3>${esc(`How the ${core.outcomes[o].noun} splits by ${traitLabel(t).toLowerCase()} in this group`)}</h3><button type="button" class="brk-x" aria-label="Close">×</button></div>` +
    (byBox && core.traits[t]?.note ? `<p class="small muted brk-note">${esc(I18N.pick("By neighbourhood: ", "לפי השכונה: ") + core.traits[t].note)}.</p>` : "") +
    `<div class="legend">${used.map(v => `<span><i style="--c:${VS.get(v).c}"></i>${esc(VS.get(v).short)}</span>`).join("")}</div><div class="stack">` +
    cats.map((c, a) => {
      let s = 0; for (let b = 0; b < C; b++) s += cell(a, b);
      if (!(s > 0)) return "";
      return `<div class="lab">${esc(catLabel(t, c))}<small>${byBox ? fmtInt(s) + " votes" : fmtInt(counts[a]) + " people"}</small></div>` +
        sbar(votes.map((v, b) => ({ id: v, f: cell(a, b) / s, c: VS.get(v).c, dk: VS.get(v).dk, name: VS.get(v).name, grp: catLabel(t, c) })), "of this group");
    }).join("") + `</div>`;
  if (reveal && box.getBoundingClientRect().top > innerHeight - 120) box.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
/* the surveys cannot see turnout: say why, and offer the ballot boxes */
function heroNoTurnout() {
  const L = core.lenses.find(l => l.id === st.lens);
  $("#rankChart").innerHTML = `<div class="empty" role="status"><div class="empty-figs">` +
    `<div class="tile hl"><div class="v num">92%</div><div class="l">of respondents in the 2022 study said they had voted</div></div>` +
    `<div class="tile"><div class="v num">71%</div><div class="l">actually voted in 2022</div></div></div>` +
    `<p class="empty-h">Surveys cannot measure turnout</p>` +
    `<p><span>People who skip elections also tend to skip surveys, and some who answer say they voted when they did not.</span> <span>The ballot-box data counts who actually voted in every neighbourhood.</span></p>` +
    `<button type="button" class="cta" id="heroAlt">Switch to the ballot-box data${ARROW}</button></div>`;
  $("#rankSource").textContent = `${L.source}.`;
  $("#rankTable").innerHTML = "";
  $("#heroAlt").addEventListener("click", () => { setLens("boxes"); renderHero(); $('#rankControls [data-k="Data"] [aria-pressed="true"]')?.focus(); });
}
/* the Among choices: a lens's own groups, plus Arab voters everywhere */
const heroPops = lens => (core.lensPops[lens].includes("arab") ? core.lensPops[lens] : [...core.lensPops[lens], "arab"]);
const popLabel = (lens, p) => core.popLabels[lens]?.[p] ?? (p === "arab" ? "Arab voters" : p);
const hasRanking = (lens, outcome, pop) => core.lensPops[lens].includes(pop) && !!core.rankings[rkey(lens, outcome, pop)];
/* the surveys reach too few Arab respondents to rank traits: say why, with the numbers, and offer the ballot boxes */
function heroEmpty() {
  const L = core.lenses.find(l => l.id === st.lens), arab = st.pop === "arab";
  const S0 = core.rankings[rkey(st.lens, st.outcome, st.pop)] || core.lensOutcomes[st.lens].map(o => core.rankings[rkey(st.lens, o, st.pop)]).find(Boolean);
  const alt = core.lenses.find(l => hasRanking(l.id, st.outcome, st.pop));
  const A = alt ? core.rankings[rkey(alt.id, st.outcome, st.pop)] : null;
  const top = A?.traits.filter(t => t.alone).sort((a, b) => b.alone.U - a.alone.U)[0];
  const kinds = top?.id === "a_religion" ? (core.traits[top.id]?.cats || []).map(c => c.label).filter(l => !/^(Jewish|Mixed)/.test(l)) : [];
  const arrow = `<svg class="arr" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;
  let h = `<div class="empty" role="status">`;
  if (S0?.n) h += `<div class="empty-figs"><div class="tile hl"><div class="v num">${fmtInt(S0.n)}</div><div class="l">${arab ? "Arab respondents in this survey" : "respondents in this group"}</div></div>` +
    `<div class="tile"><div class="v num">${S0.neff ? "≈" + fmtInt(S0.neff) : "–"}</div><div class="l">effective sample after weighting</div></div></div>`;
  h += `<p class="empty-h">${arab ? "Too few Arab respondents to rank the traits" : "Too few respondents to rank the traits"}</p>`;
  if (S0?.n && S0?.neff) h += `<p><span>Weighting makes these ${fmtInt(S0.n)} interviews worth about as much as ${fmtInt(S0.neff)} people picked at random.</span> <span>With so few, each trait's estimate would be mostly noise.</span></p>`;
  if (A) h += `<p>${arab ? `<span>The ballot-box data counts every vote, including ${esc(A.nLabel)} in Arab areas.</span>` : `<span>The ballot-box data counts every vote in this group.</span>`}` +
    (top ? ` <span>There, the ${esc(traitLabel(top.id).toLowerCase())} of the area${kinds.length ? ` (${esc(kinds.slice(0, -1).join(", "))} or ${esc(kinds[kinds.length - 1])})` : ""} tells the most: it gives ${pct(top.alone.U)} of the information about the ${esc(core.outcomes[st.outcome].noun)}.</span>` : "") +
    `</p><button type="button" class="cta" id="heroAlt">${arab ? "Show Arab areas in the ballot-box data" : "Switch to the ballot-box data"}${arrow}</button>`;
  $("#rankChart").innerHTML = h + `</div>`;
  $("#rankSource").textContent = `${L.source} · ${popLabel(st.lens, st.pop)}${S0?.nLabel ? " · " + S0.nLabel : ""}.`;
  $("#rankTable").innerHTML = "";
  $("#heroAlt")?.addEventListener("click", () => { setLens(alt.id); renderHero(); $('#rankControls [data-k="Data"] [aria-pressed="true"]')?.focus(); });
}
function renderHeadline() {
  const H = core.headline;
  $("#headline").textContent = H.title;
  $("#dek").textContent = H.dek;
  if ($("#tiles") && H.tiles) $("#tiles").innerHTML = H.tiles.map((t, i) => `<div class="tile ${i === 0 ? "hl" : ""}"><div class="v">${esc(t.value)}</div><div class="l">${esc(t.label)}</div></div>`).join("");
}
/* ---------- hero: the Advanced panel ---------- */
function renderAdvanced() {
  const p = $("#advPanel");
  p.hidden = !st.adv;
  if (!st.adv) { p.innerHTML = ""; return; }
  const ds = dsFor(st.lens), F = st.filters, ft = ds.filterTraits, box = ds.unit === "box";
  if (!st.edit || !ft.includes(st.edit)) st.edit = ft.find(t => F[t]) || ds.openFilters?.[0] || ft[0];
  const t = st.edit, sel = F[t], quick = extraPresets(st.lens), cur = fkey(F);
  p.innerHTML = `<p class="small muted adv-intro">${esc(box ? "Pick any set of areas, or mark traits as already known, and the chart is recomputed in your browser from the ballot-box counts." : "Pick any group of respondents, or mark traits as already known, and the chart is recomputed in your browser from the survey answers.")}</p>` +
    `<div class="adv-grid"><div>` +
    `<h4 class="adv-h">Who to include <span class="tiny muted">(tap to leave a group out)</span></h4>` +
    `<div class="adv-trts" data-k="adv-trts" role="group" aria-label="Who to include">` + ft.map(x => {
      const s = F[x];
      return `<button type="button" class="trt${s ? " on" : ""}" data-v="${esc(x)}" aria-expanded="${x === t}" aria-controls="advCats">${esc(traitLabel(x))}${s ? ` <span class="pill">${s.size} of ${core.traits[x].cats.length}</span>` : ""}</button>`;
    }).join("") + `</div>` +
    `<div class="chips adv-cats" id="advCats" data-k="adv-cats" data-trait="${esc(t)}" role="group" aria-label="${esc(traitLabel(t))}">` +
    core.traits[t].cats.map((_, i) => `<button type="button" class="chip" data-v="${i}" aria-pressed="${!sel || sel.has(i)}">${esc(catLabel(t, i))}</button>`).join("") + `</div>` +
    (quick.length ? `<div class="adv-quick" data-k="adv-quick"><span class="tiny muted">Quick picks</span>${quick.map((pr, i) => `<button type="button" class="chip" data-v="${i}" aria-pressed="${fkey(asSets(pr.filters)) === cur}">${esc(pr.label)}</button>`).join("")}</div>` : "") +
    `</div><div>` +
    `<h4 class="adv-h">Already known <span class="tiny muted">(rank what each trait adds on top)</span></h4>` +
    `<div class="chips" data-k="adv-known" role="group" aria-label="Already known">${ds.traits.map(x => `<button type="button" class="chip" data-v="${esc(x)}" aria-pressed="${st.known.has(x)}">${esc(traitLabel(x))}</button>`).join("")}</div>` +
    `<p class="adv-foot"><button type="button" class="chip" id="advReset"${advCount() ? "" : " disabled"}>Reset</button></p>` +
    `</div></div>`;
}
$("#advPanel").addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b || b.disabled || !core) return;
  if (b.id === "advReset") { resetAdv(); return; }
  const g = b.parentElement.closest("[data-k]")?.dataset.k, v = b.dataset.v;
  if (g === "adv-trts") { const f = focusKey(); st.edit = v; renderAdvanced(); focusBack(f); }
  else if (g === "adv-cats") toggleCat(b.parentElement.dataset.trait, +v);
  else if (g === "adv-quick") {
    const pr = extraPresets(st.lens)[+v]; if (!pr) return;
    if (fkey(asSets(pr.filters)) === fkey(st.filters)) setPop(st.base); else { st.filters = asSets(pr.filters); syncPop(); }
    renderHero();
  } else if (g === "adv-known") { st.known.has(v) ? st.known.delete(v) : st.known.add(v); renderHero(); }
});
/* ---------- hero: live ranking for any group (the Advanced mode) ----------
   The explorer's measures, run in the browser on the dataset's rows: Miller–Madow corrected information with 90% intervals
   from 200 resamples for the surveys, exact counts for the ballot boxes. The rankings computed in advance also merge rare
   answers within each group, so their numbers can differ slightly from these; the source line says which is shown. */
function rowsOf(D, o, F) {
  const idx = [], box = D.unit === "box", fs = Object.entries(F || {}).filter(([t, s]) => s && D.cols[t]);
  for (let i = 0; i < D.n; i++) {
    if (!box && D.vote[o][i] < 0) continue;
    let ok = true;
    for (const [t, s] of fs) if (!s.has(D.cols[t][i])) { ok = false; break; }
    if (ok) idx.push(i);
  }
  return idx;
}
const jointOf = (D, t, idx, o) => (D.unit === "box" ? S.jointY(D.cols[t], D.cats[t].length, D.Y[o], D.voteCats[o].length, idx)
  : S.joint(D.cols[t], D.cats[t].length, D.vote[o], D.voteCats[o].length, D.w, idx));
/* information about the outcome in column x (R categories) once the strata K are known */
const condOf = (D, x, R, K, idx, o) => (D.unit === "box" ? S.conditionalY(x, R, D.Y[o], D.voteCats[o].length, K, idx)
  : S.conditional(x, R, D.vote[o], D.voteCats[o].length, D.w, K, idx));
const comboOf = (D, ts) => (ts.length ? S.combine(ts.map(t => D.cols[t]), ts.map(t => D.cats[t].length), D.n) : null);
const liveMemo = new Map();
function liveGroup(D, ds, o) {
  const box = D.unit === "box", idx = rowsOf(D, o, st.filters), C = D.voteCats[o].length, zero = new Int8Array(D.n);
  const J0 = S.measures(box ? S.jointY(zero, 1, D.Y[o], C, idx) : S.joint(zero, 1, D.vote[o], C, D.w, idx), { correct: false });
  const wOf = box ? (i => { let a = 0; for (let b = 0; b < C; b++) a += D.Y[o][i * C + b]; return a; }) : (i => D.w[i]);
  let tot = 0; const w = idx.map(i => { const x = wOf(i); tot += x; return x; });
  const dropped = [], known = ds.traits.filter(t => st.known.has(t));
  const traits = ds.traits.filter(t => {
    if (st.known.has(t)) return false;
    let a = 0; const seen = new Set();
    idx.forEach((i, j) => { const c = D.cols[t][i]; if (c >= 0 && w[j] > 0) { a += w[j]; seen.add(c); } });
    const cv = tot > 0 ? a / tot : 0;
    if (cv < 0.9 && seen.size > 1) { dropped.push(`${traitLabel(t).toLowerCase()} (known for ${pct(cv)} of this group)`); return false; }
    return seen.size > 1;   // a trait everyone here shares tells nothing
  });
  const tooFew = !J0 || !(J0.H > 0) || (box ? idx.length < 5 : idx.length < 60 || J0.neff < 50);
  return { D, o, box, idx, J0, known, K: comboOf(D, known), traits, dropped, tooFew };
}
/* One rule for every live number. A trait measured on its own (nothing known) gets the Miller–Madow correction, as in the
   rankings computed in advance. Measured within strata (traits already known, or the steps above it) it also loses what it
   shows by chance there (chanceOf), because Miller–Madow under-corrects once the strata get small. So the first step of
   "Step by step" is always the Alone view's top trait with the same value. */
const chancesOf = G => (G.K && !G.box ? Object.fromEntries(G.traits.map(t => [t, chanceOf(G.D, t, G.K, G.idx, G.o)])) : {});
function aloneOf(G, t, s, ch) {
  const { D, o, box, K } = G;
  if (!K) { const m = S.measures(jointOf(D, t, s, o), { correct: !box }); return m ? m.U : NaN; }
  const r = condOf(D, D.cols[t], D.cats[t].length, K, s, o);
  return r && r.Hleft > 0 ? (r.I - (ch ? ch.m : 0)) / r.Hleft : NaN;
}
/* 90% intervals from 200 resamples of the respondents. A resample repeats people, and repeated people make a trait look more
   telling than it is, the more so in the small strata that known traits create. So each trait's resampled values are shifted
   until their median sits on the estimate shown (a bootstrap bias correction): the interval then belongs to the plotted
   estimate, and "ranks first" is counted on the shifted values. */
function liveBoot(idx, fn, point, B = 200) {
  const r = S.rng(7), n = idx.length, draws = [];
  for (let b = 0; b < B; b++) { const s = new Array(n); for (let i = 0; i < n; i++) s[i] = idx[Math.floor(r() * n)]; draws.push(fn(s)); }
  const out = point.map((p, j) => {
    const col = draws.map(d => d[j]).filter(Number.isFinite).sort((a, b) => a - b);
    if (!col.length || !Number.isFinite(p)) return { lo: NaN, hi: NaN, shift: 0, first: 0 };
    const q = x => col[Math.min(col.length - 1, Math.max(0, Math.round(x * (col.length - 1))))], shift = q(0.5) - p;
    return { lo: q(0.05) - shift, hi: q(0.95) - shift, shift, first: 0 };
  });
  for (const d of draws) {
    let m = -Infinity, a = -1;
    d.forEach((x, j) => { const y = x - out[j].shift; if (Number.isFinite(y) && y > m) { m = y; a = j; } });
    if (a >= 0) out[a].first++;
  }
  return out.map(o => ({ lo: o.lo, hi: o.hi, pFirst: o.first / B }));
}
function liveAlone(G) {
  const { box, idx, traits } = G, ch = chancesOf(G);
  /* the chance part is estimated once, on the whole group, and taken off every resample */
  const fn = s => traits.map(t => aloneOf(G, t, s, ch[t]));
  const point = fn(idx), bs = box ? null : liveBoot(idx, fn, point);
  return traits.map((t, j) => ({ t, v: point[j], lo: bs ? bs[j].lo : NaN, hi: bs ? bs[j].hi : NaN, p: bs ? bs[j].pFirst : NaN }))
    .filter(r => Number.isFinite(r.v)).sort((a, b) => b.v - a.v);
}
/* What a trait seems to add by chance alone: the trait shuffled among the respondents of each stratum. A shuffle keeps every
   stratum's answers and votes, so the information it still shows is estimation bias, which grows as the strata get small. */
function chanceOf(D, t, KK, idx, o, reps = 16) {
  const x = D.cols[t], groups = new Map();
  for (const i of idx) { if (KK[i] < 0 || x[i] < 0) continue; let g = groups.get(KK[i]); if (!g) groups.set(KK[i], (g = [])); g.push(i); }
  const r = S.rng(11), xp = Int8Array.from(x), vals = [];
  for (let rep = 0; rep < reps; rep++) {
    for (const g of groups.values()) {
      const v = g.map(i => x[i]);
      for (let j = v.length - 1; j > 0; j--) { const m = Math.floor(r() * (j + 1)), tmp = v[j]; v[j] = v[m]; v[m] = tmp; }
      g.forEach((i, j) => { xp[i] = v[j]; });
    }
    const c = condOf(D, xp, D.cats[t].length, KK, idx, o);
    if (c) vals.push(c.I);
  }
  const m = vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
  return { m, sd: Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, vals.length - 1)) };
}
/* "Step by step" for any group: the trait that tells the most, then the one that adds the most once it is known, and so on.
   The first step is the Alone view's top trait and value. Each later gain is I(vote; trait | known traits and the steps above),
   net of chance in the surveys, over the uncertainty the known traits leave, so the gains add up. The order stops when a
   survey gain is within two standard deviations of chance, when a step adds under 0.2 points, or after six steps. */
function liveSteps(G) {
  const { D, o, box, idx, J0, known, K, traits } = G;
  const H0 = K ? condOf(D, new Int8Array(D.n), 1, K, idx, o)?.Hleft : J0.H;
  if (!(H0 > 0)) return [];
  const ch0 = chancesOf(G);
  const first = traits.map(t => ({ t, v: aloneOf(G, t, idx, ch0[t]) })).filter(r => Number.isFinite(r.v)).sort((a, b) => b.v - a.v)[0];
  if (!first) return [];
  const out = [{ t: first.t, gain: first.v, cum: first.v }], chosen = [first.t];
  let left = traits.filter(t => t !== first.t), cum = first.v;
  while (left.length && out.length < 6) {
    const KK = comboOf(D, [...known, ...chosen]);
    let best = null;
    for (const t of left) {
      const c = condOf(D, D.cols[t], D.cats[t].length, KK, idx, o); if (!c) continue;
      const ch = box ? { m: 0, sd: 0 } : chanceOf(D, t, KK, idx, o), I = c.I - ch.m;
      if (Number.isFinite(I) && (!best || I > best.I)) best = { t, I, noise: 2 * ch.sd };
    }
    if (!best) break;
    const gain = best.I / H0;
    if (gain < 0.002 || best.I < best.noise) break;
    cum += gain; chosen.push(best.t); left = left.filter(t => t !== best.t);
    out.push({ t: best.t, gain, cum });
  }
  return out;
}
/* a readable name for the group, e.g. "secular Jewish voters" or "areas with district West Bank" */
function describeGroup(ds) {
  if (st.pop !== "custom") { const l = popLabel(st.lens, st.pop); return /^(All|Non)\b/.test(l) ? l[0].toLowerCase() + l.slice(1) : l; }
  const box = ds.unit === "box", ADJ = ["religiosity", "ethnicity", "religion"], adj = [], tail = [];
  let noun = box ? "areas" : "voters";
  for (const t of ds.filterTraits) {
    const s = st.filters[t]; if (!s) continue;
    const k = core.traits[t].cats.length, lab = i => catLabel(t, i);
    const inc = [...s].sort((a, b) => a - b), exc = [...Array(k).keys()].filter(i => !s.has(i));
    /* by the category's code (0 = women), not its label, which may be Hebrew */
    if (t === "gender" && inc.length === 1) { noun = inc[0] === 0 ? "women" : "men"; continue; }
    if (!box && ADJ.includes(t) && inc.length === 1 && !/[ ,]/.test(lab(inc[0]))) { const l = lab(inc[0]); adj[ADJ.indexOf(t)] = t === "religiosity" && !/^Haredi/.test(l) ? l.toLowerCase() : l; continue; }
    if (exc.length < inc.length && exc.length <= 2) tail.push(!box && ADJ.includes(t) ? `who are not ${exc.map(lab).join(" or ")}` : `with ${traitLabel(t).toLowerCase()} other than ${exc.map(lab).join(" or ")}`);
    else tail.push(`with ${traitLabel(t).toLowerCase()} ${inc.map(lab).join(" or ")}`);
  }
  return [adj.filter(Boolean).join(" "), noun, tail.join(" and ")].filter(Boolean).join(" ");
}
const bigNum = n => (n >= 1e6 ? `${(n / 1e6).toFixed(2)} million` : fmtInt(n));
function heroLive(view) {
  const ds = dsFor(st.lens), D = micro[ds.id], o = st.outcome, L = core.lenses.find(l => l.id === st.lens), steps = view === "steps";
  $("#rankTable").innerHTML = "";
  if (!D || !D.voteCats[o]) {
    $("#rankChart").innerHTML = `<p class="small muted" style="padding:28px 0">Loading…</p>`;
    $("#rankSource").textContent = `${L.source}.`;
    if (!D) loadMicro(ds.id).then(() => { if (st.lens === ds.lens && heroMode() === "live") renderHero(); },
      e => { console.error(e); $("#rankChart").innerHTML = `<p class="small muted">Some data could not be loaded.</p>`; });
    return;
  }
  const key = [ds.id, o, fkey(st.filters), [...st.known].sort().join(","), steps].join("/");
  let res = liveMemo.get(key);
  if (!res) {
    const G = liveGroup(D, ds, o);
    res = { G, rows: G.tooFew ? [] : steps ? liveSteps(G) : liveAlone(G) };
    if (liveMemo.size > 40) liveMemo.clear();
    liveMemo.set(key, res);
  }
  const { G } = res, noun = core.outcomes[o].noun, miss = G.known.length ? " still missing" : "", word = G.box ? "neighbourhood trait" : "trait";
  const unitTxt = G.box ? `${bigNum(G.J0?.n ?? 0)} ${o === "turnout" || o === "full" ? "eligible voters" : "votes"}` : `${fmtInt(G.idx.length)} respondents (effective ${fmtInt(G.J0?.neff ?? 0)})`;
  if (G.tooFew || !res.rows.length) {
    $("#rankChart").innerHTML = `<div class="empty" role="status">` +
      (G.box ? "" : `<div class="empty-figs"><div class="tile hl"><div class="v num">${fmtInt(G.idx.length)}</div><div class="l">respondents in this group</div></div>` +
        `<div class="tile"><div class="v num">${G.J0 ? "≈" + fmtInt(G.J0.neff) : "–"}</div><div class="l">effective sample after weighting</div></div></div>`) +
      `<p class="empty-h">${G.box ? "Too few areas in this group to rank the traits" : "Too few respondents to rank the traits"}</p><p><span>Widen the group to see a ranking.</span></p></div>`;
    $("#rankSource").textContent = `${L.source} · ${groupName()} · ${unitTxt}.`;
    return;
  }
  const kn = G.known.map(t => traitLabel(t).toLowerCase());
  const knTxt = kn.length ? `, once ${kn.length > 1 ? kn.slice(0, -1).join(", ") + " and " : ""}${kn[kn.length - 1]} ${kn.length > 1 ? "are" : "is"} known` : "";
  const grp = describeGroup(ds), R = res.rows;
  let s1, s2 = "";
  if (steps) s1 = R.length === 1 ? `Among ${grp}${knTxt}, ${traitLabel(R[0].t).toLowerCase()} tells the most, and no other ${word} adds much once it is known.`
    : `Among ${grp}${knTxt}, these ${R.length} ${word}s, taken in this order, ${miss ? "add" : "give"} ${pct(R[R.length - 1].cum, 1)} of the information${miss} about the ${noun}.`;
  else {
    const [top, second] = R;
    s1 = `Among ${grp}${knTxt}, the most telling ${word} is ${traitLabel(top.t).toLowerCase()}: it ${miss ? "adds" : "gives"} ${pct(top.v, 1)} of the information${miss} about the ${noun}` +
      (second ? `, ahead of ${traitLabel(second.t).toLowerCase()} (${pct(second.v, 1)}).` : ".");
    if (Number.isFinite(top.p)) s2 = top.p < 0.6 ? `But the sample is small: it comes first in ${pct(top.p)} of resampled surveys.` : `It comes first in ${pct(top.p)} of resampled surveys.`;
  }
  const s3 = !G.box && G.J0.neff < 250 ? (steps ? `Only about ${fmtInt(G.J0.neff)} effective respondents here, so these numbers are rough.` : `Only about ${fmtInt(G.J0.neff)} effective respondents here, so the intervals are wide.`) : "";
  $("#rankLive").innerHTML = `<p class="sentence">${spans([s1, s2])}</p>` + (s3 ? `<p class="tiny muted" style="margin:-6px 0 10px">${esc(s3)}</p>` : "");
  $("#rankLive").hidden = false;
  const rows = steps ? stepRows(R) : R.map(r => ({ t: r.t, label: traitLabel(r.t), sub: traitSub(r.t), v: Math.max(0, r.v), lo: r.lo, hi: r.hi, kind: "trait",
    tipHtml: `<b><bdi dir="ltr">${pct(r.v, 1)}</bdi></b> of the information${miss} about the ${esc(noun)}<br>${esc(traitLabel(r.t))}` +
      (Number.isFinite(r.lo) ? `<br>90% interval ${pct(Math.max(0, r.lo), 1)}–${pct(r.hi, 1)}<br>Ranks first in ${pct(r.p)} of resamples` : "") }));
  heroBars($("#rankChart"), rows);
  $("#rankSource").innerHTML = spans([`${L.source} · ${groupName()} · ${unitTxt} · information needed to know the ${noun}: ${G.J0.H.toFixed(2)} bits.`,
    "Computed live in your browser, so the numbers can differ slightly from the preset groups, which were computed in advance.",
    !G.box && !steps ? "Whiskers: 90% intervals from resampling." : "",
    G.known.length ? "What a trait adds to the known ones is measured within each combination of them." : "",
    steps ? STEP_NOTE : "",
    !G.box && (steps || G.known.length) ? "A trait measured within groups that known traits or earlier steps set also loses what it would show by chance, because small groups make any trait look telling." : "",
    steps && !G.box ? "The list stops when the next gain could be chance." : "",
    G.dropped.length ? `Left out: ${G.dropped.join(", ")}.` : "",
    G.box ? "Every vote is counted, so there is no sampling error; traits describe neighbourhoods, not people." : ""]);
  $("#rankTable").innerHTML = steps ? stepTable(R) : tableHtml(G.box ? ["Trait", "Information"] : ["Trait", "Information", "90% interval", "Ranks first"],
    R.map(r => (G.box ? [traitLabel(r.t), pct(r.v, 1)] : [traitLabel(r.t), pct(r.v, 1), `${pct(Math.max(0, r.lo), 1)}–${pct(r.hi, 1)}`, pct(r.p)])));
}

/* ---------- 20 questions, under the main chart (greedy order and best yes/no splits) ---------- */
const qs = { pop: "all" };
/* The intro: the goal of the game (to know how someone voted), then how far the first one or two questions get there,
   for the chosen group (g: "" for all voters) */
function stepsSentence(R, g) {
  const [a, b] = R.greedy, two = b && b.Ucum - a.Ucum >= 0.002;
  const t1 = traitLabel(a.id), t2 = two ? traitLabel(b.id) : "", p1 = pct(a.Ucum), p2 = two ? pct(b.Ucum) : "", lc = s => s.toLowerCase();
  return I18N.pick(
    "The goal: to know how someone voted, asking about them one trait at a time and always choosing the question that tells you most about their vote. " +
      `${g ? `Among ${g}, ask` : "Ask"} first about their ${lc(t1)} and you know ${p1} of what there is to know about their bloc` +
      (two ? `; ask next about their ${lc(t2)} and you know ${p2}` : "") + ". After that, each extra question adds little.",
    "המטרה: לדעת איך מישהו הצביע, כששואלים עליו מאפיין אחד בכל פעם ובוחרים תמיד את השאלה שמלמדת הכי הרבה על ההצבעה שלו. " +
      `${g ? `בקרב ${g}, ` : ""}שואלים קודם על ${t1}, וכבר יודעים ${p1} ממה שיש לדעת על הגוש שבחר` +
      (two ? `; אחר כך על ${t2}, ויודעים ${p2}` : "") + ". מעבר לזה כל שאלה נוספת מוסיפה מעט.");
}
function renderQuestions() {
  const Q = core.questions;
  const [lens, outcome] = Q.key.split("|");
  const pops = ["all", "jewish", "jewish_nonharedi"].filter(p => core.rankings[`${lens}|${outcome}|${p}`]?.greedy?.length);
  if (!pops.includes(qs.pop)) qs.pop = "all";
  const qc = $("#qControls");
  if (qc) { qc.innerHTML = ""; segmented(qc, "Among", pops.map(p => ({ id: p, label: popLabel(lens, p) })), qs.pop, v => { qs.pop = v; renderQuestions(); }); }
  const R = core.rankings[`${lens}|${outcome}|${qs.pop}`];
  const gName = popLabel(lens, qs.pop).replace(/^(All|Non)/, m => m.toLowerCase());
  $("#qTitle").textContent = Q.title; $("#qDek").textContent = stepsSentence(R, qs.pop === "all" ? "" : gName);
  const vmax = Math.max(...R.greedy.map(g => g.Ucum), R.total?.U ?? 0);
  let prev = 0, cut = R.greedy.length;
  R.greedy.forEach((g, i) => { if (cut === R.greedy.length && i > 0 && g.Ucum - (i ? R.greedy[i - 1].Ucum : 0) < 0.002) cut = i; });
  const shown = R.greedy.slice(0, cut), rest = R.greedy.slice(cut);
  $("#steps").innerHTML = shown.map((g, i) => {
    const gain = g.Ucum - prev; prev = g.Ucum;
    const t = tipId(`<b>${pct(g.Ucum, 1)}</b> known after ${i + 1} question${i ? "s" : ""}<br>${esc(traitLabel(g.id))} adds ${pct(gain, 1)}`);
    return `<div class="step" data-tip="${t}" tabindex="0"><div class="n">${i + 1}</div><div><div class="t">${i ? "then about " : "Ask about "}<b>${esc(traitLabel(g.id).toLowerCase())}</b> <span class="muted small"><bdi dir="ltr">+${pct(gain, 1)}</bdi></span></div><div class="meter"><div style="width:${(g.Ucum / vmax) * 100}%"></div></div></div><div class="v">${pct(g.Ucum)}</div></div>`;
  }).join("") + (rest.length ? `<p class="small muted" style="margin-block:4px 0;margin-inline-start:38px">${esc(rest.map(g => traitLabel(g.id).toLowerCase()).join(" and ").replace(/^./, c => c.toUpperCase()))} add${rest.length > 1 ? "" : "s"} nothing measurable once these are known.</p>` : "");
  $("#stepsSource").textContent = Q.source;
  if ($("#splitsTitle")) $("#splitsTitle").textContent = Q.splitsTitle;
  const sp = R.traits.filter(t => t.split).slice().sort((a, b) => b.split.U - a.split.U);
  rankChart($("#splits"), sp.map(t => ({ label: t.split.label, sub: traitLabel(t.id), v: t.split.U, kind: "trait", tipHtml: `<b>${pct(t.split.U, 1)}</b> of the information about the bloc, from one yes/no question<br>${esc(t.split.label)}<br>The whole trait (${esc(traitLabel(t.id).toLowerCase())}): ${pct(t.alone.U, 1)}` })));
  /* Among all voters, ethnic origin's best question is "Arab or not", the same cut as religion's: say so, and give the
     question it asks among Jews (Ashkenazi or not), which is what people usually mean by ethnic origin */
  const note = $("#splitsNote"), eth = sp.find(t => t.id === "ethnicity"), ethJ = core.rankings[`${lens}|${outcome}|jewish`]?.traits.find(t => t.id === "ethnicity");
  const same = qs.pop === "all" && eth && sp.some(t => t.id === "religion") && [eth.split.A, eth.split.B].some(g => g?.length === 1 && g[0] === 4) && ethJ?.split;   // 4: "Arab" among ethnic origin's categories
  if (note) {
    note.hidden = !same;
    note.textContent = same ? `Ethnic origin's best question here is Arab or not, the same cut as religion's. Among Jews its best question is "${ethJ.split.label}", which gives ${pct(ethJ.split.U, 1)} of the information.` : "";
  }
}

/* ---------- who votes for whom ---------- */
const gs = { lens: null, outcome: "bloc", trait: null };
function renderGroups() {
  const G = core.groups;
  $("#gTitle").textContent = G.title; $("#gDek").textContent = G.dek;
  if (!gs.lens) { gs.lens = G.lenses[0]; gs.trait = G.traits[0]; }
  const c = $("#gControls"); c.innerHTML = "";
  segmented(c, "Data", G.lenses.map(id => ({ id, label: core.lenses.find(l => l.id === id).label })), gs.lens, v => { gs.lens = v; renderGroups(); });
  segmented(c, "Vote", [{ id: "bloc", label: "Bloc" }, { id: "party", label: "Party" }], gs.outcome, v => { gs.outcome = v; renderGroups(); });
  const avail = G.traits.filter(t => hist[gs.lens]?.[gs.outcome]?.[t]);
  if (!avail.includes(gs.trait)) gs.trait = avail[0];
  segmented(c, "Trait", avail.map(id => ({ id, label: traitLabel(id) })), gs.trait, v => { gs.trait = v; renderGroups(); });
  const h = hist[gs.lens][gs.outcome][gs.trait];
  const votes = h.votes, cats = h.cats, VS = voteStyle(gs.outcome, votes, gs.lens);
  const L = core.lenses.find(l => l.id === gs.lens);
  /* chart 1: rows = trait categories, segments = votes */
  const leg1 = votes.filter((v, j) => h.w.some(r => r[j] > 0)).map(v => `<span><i style="--c:${VS.get(v).c}"></i>${esc(VS.get(v).short)}</span>`).join("");
  $("#g1Legend").innerHTML = leg1;
  $("#g1").innerHTML = `<div class="stack">` + cats.map((cat, i) => {
    const row = h.w[i], s = row.reduce((a, b) => a + b, 0);
    if (!(s > 0)) return "";
    return `<div class="lab">${esc(catLabel(gs.trait, cat))}<small>${L.unit === "votes" ? fmtInt(h.n[i]) + " votes" : "n = " + fmtInt(h.n[i])}</small></div>` + sbar(votes.map((v, j) => ({ id: v, f: row[j] / s, c: VS.get(v).c, dk: VS.get(v).dk, name: VS.get(v).name, grp: catLabel(gs.trait, cat) })), L.unit === "votes" ? "of the votes here went to" : "of this group voted");
  }).join("") + `</div>`;
  $("#g1Title").textContent = `How each ${traitLabel(gs.trait).toLowerCase()} group voted`;
  /* chart 2: rows = votes, segments = trait categories */
  const leg2 = cats.map((cat, i) => `<span><i style="--c:${catColor(gs.trait, cat)}"></i>${esc(catLabel(gs.trait, cat))}</span>`).join("");
  $("#g2Legend").innerHTML = leg2;
  $("#g2").innerHTML = `<div class="stack">` + votes.map((v, j) => {
    const col = cats.map((_, i) => h.w[i][j]), s = col.reduce((a, b) => a + b, 0);
    if (!(s > 0)) return "";
    const nv = cats.reduce((a, _, i) => a + (h.nv?.[i]?.[j] ?? 0), 0);
    return `<div class="lab"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${VS.get(v).c};margin-inline-end:6px"></span>${esc(VS.get(v).short)}${nv ? `<small>${L.unit === "votes" ? fmtInt(nv) + " votes" : "n = " + fmtInt(nv)}</small>` : ""}</div>` +
      sbar(cats.map((cat, i) => ({ id: cat, f: col[i] / s, c: catColor(gs.trait, cat), dk: catDark(gs.trait, cat), name: catLabel(gs.trait, cat), grp: VS.get(v).name })), L.unit === "votes" ? "of these votes came from" : "of these voters");
  }).join("") + `</div>`;
  $("#g2Title").textContent = `Who each ${gs.outcome === "party" ? "list" : "bloc"}'s voters are`;
  $("#g1Source").textContent = `${L.source}. ${L.unit === "votes" ? "Exact counts of valid votes; areas grouped by the trait of the neighbourhood around the polling station." : "Weighted shares; n = respondents in the group."}`;
  $("#g2Source").textContent = `${L.source}. Each bar adds to 100% of that ${gs.outcome === "party" ? "list" : "bloc"}'s ${L.unit === "votes" ? "votes at home ballot boxes" : "voters in the survey"}.`;
}
/* "← low … high →" under an axis that runs in the reading direction: each arrow points to its own end */
const endLabels = (lo, hi) => `<span><span aria-hidden="true">${I18N.rtl ? "→" : "←"}</span> ${esc(lo)}</span><span style="text-align:end">${esc(hi)} <span aria-hidden="true">${I18N.rtl ? "←" : "→"}</span></span>`;
function sbar(parts, phrase) {
  return `<div class="sbar">` + parts.filter(p => p.f > 0).map(p => {
    const t = tipId(`<b>${pct(p.f, 1)}</b> ${esc(phrase)}<br><span class="k" style="--c:${p.c}"></span>${esc(p.name)}<br><span style="opacity:.75">${esc(p.grp)}</span>`);
    const label = p.f >= (innerWidth < 600 ? 0.15 : 0.09) ? pct(p.f) : "";
    return `<div style="flex:${p.f} 1 0;--c:${p.c}" class="${p.dk ? "dk" : ""}" data-tip="${t}" tabindex="0" aria-label="${esc(p.name)} ${pct(p.f, 1)}">${label}</div>`;
  }).join("") + `</div>`;
}

/* ---------- deciles: exact histograms from the ballot boxes ---------- */
const ds = { trait: null, level: "party" };
function renderDeciles() {
  const D = deciles;
  if (!ds.trait) ds.trait = D.traits[0].id;
  const c = $("#dControls"); c.innerHTML = "";
  segmented(c, "Neighbourhood trait", D.traits.map(t => ({ id: t.id, label: t.short })), ds.trait, v => { ds.trait = v; renderDeciles(); });
  segmented(c, "Show", [{ id: "party", label: "Lists" }, { id: "bloc", label: "Blocs" }], ds.level, v => { ds.level = v; renderDeciles(); });
  const T = D.traits.find(t => t.id === ds.trait);
  const unit = ds.level === "party" ? "list" : "bloc";
  $("#dTitle").textContent = `Where each ${unit}'s votes came from`;
  $("#dDek").innerHTML = [`Every 2026 ballot box is sorted by the ${T.label.replace(/\s*\(.*\)$/, "").toLowerCase()} in its neighbourhood and cut into ten groups of equal size.`,
    `Each row shows where one ${unit}'s votes came from: a ${unit} that drew evenly from everywhere would sit on the dashed 10% line.`].map(s => `<span>${esc(s)}</span>`).join(" ");
  const pids = core.lists.boxes.map(l => l.id).filter(id => T.party[id]);
  const VS = voteStyle("party", pids, "boxes");
  const series = ds.level === "party" ? pids.map(id => ({ id, name: VS.get(id).name, c: VS.get(id).c, share: T.party[id] }))
    : ["netanyahu", "change", "arab", "middle"].map(b => ({ id: b, name: core.blocNames[b], c: BLOC[b].c, share: T.bloc[b] }));
  const HH = 46;
  $("#deciles").innerHTML = `<div class="hist">` + series.map(s => {
    const mx = Math.max(...s.share), peak = s.share.indexOf(mx);
    const ymax = Math.max(0.2, Math.ceil(mx * 10) / 10), refTop = (1 - 0.1 / ymax) * HH;
    const cols = s.share.map((f, k) => {
      const t = tipId(`<b>${pct(f, 1)}</b> of ${esc(s.name)}'s votes<br>Decile ${k + 1} of ${esc(T.label.toLowerCase())}<br>${esc(T.binLabels[k])}`);
      return `<div style="height:${(f / ymax) * 100}%;--c:${s.c}" data-tip="${t}"></div>`;
    }).join("");
    return `<div class="lab">${esc(s.name)}<small>peak ${pct(mx)} · ${esc(T.binShort[peak])}</small></div><div style="position:relative"><div class="cols" style="height:${HH}px">${cols}</div><div style="position:absolute;left:0;right:0;top:${refTop}px;border-top:1.5px dashed var(--ink2);opacity:.75;pointer-events:none"></div></div>`;
  }).join("") + `<div></div><div style="display:flex;justify-content:space-between;gap:12px" class="tiny muted">${endLabels(T.lowLabel, T.highLabel)}</div></div>`;
  $("#dSource").textContent = `Central Elections Committee, 2026 results for ${fmtInt(D.nBoxes)} ballot boxes (${fmtInt(D.nVoters)} voters at home ballot boxes), linked to the CBS ${T.source}. Each row has its own vertical scale (at least 0–20%), so shapes can be compared; the dashed line marks 10%.`;
}

/* ---------- turnout ---------- */
/* Turnout tab: the same Election / Among / View choices as the main chart. 2026 "all areas" comes with the page;
   2022 and the other groups of areas come from data/turnout.json, loaded on first use. */
const ts = { year: 2026, among: "all", view: "alone", focus: null };   // focus: the trait charted beside the ranking
let turnData = null, turnLoading = null;
function turnLoad() {
  return turnLoading ||= getJSON("data/turnout.json").then(d => { turnData = d; }, e => { console.error(e); turnLoading = null; });
}
async function turnPick(patch) {
  Object.assign(ts, patch);
  if ((ts.year !== 2026 || ts.among !== "all") && !turnData) { await turnLoad(); if (!turnData) Object.assign(ts, { year: 2026, among: "all" }); }
  renderTurnout();
}
function renderTurnout(reveal = false) {
  const T = core.turnout, PL = core.popLabels?.boxes || {};
  const key = `${ts.year === 2026 ? "boxes" : "boxes22"}|turnout|${ts.among}`;
  const R = core.rankings[key] || turnData?.rankings?.[key] || core.rankings[T.key];
  $("#tTitle").textContent = T.title;
  const top = $("#tTop"); top.innerHTML = "";
  segmented(top, "Election", [{ id: "2026", label: "2026" }, { id: "2022", label: "2022" }], String(ts.year), v => turnPick({ year: +v }));
  segmented(top, "Among", ["all", "jewish", "jewish_nonharedi", "arab"].map(id => ({ id, label: PL[id] || id })), ts.among, v => turnPick({ among: v }));
  if (ts.view === "steps") ts.view = "alone";   // turnout has no step-by-step data
  segmented(top, "View", VIEWS.filter(x => x.id !== "steps"), ts.view, v => turnPick({ view: v }));
  /* The intro: two short sentences that hold for every choice (the chart gives the numbers), one element each */
  $("#tDek").innerHTML = String(T.dek).split(/(?<=\.)\s+/).map(s => `<span>${esc(s)}</span>`).join(" ");
  const bench26 = core.rankings[`boxes|turnout|${ts.among}`]?.bench || [];   // localized labels and notes (same in both years)
  const v = ts.view, vName = VIEWS.find(x => x.id === v)?.label || v;
  const rows = R.traits.filter(t => t[v]).slice().sort((a, b) => b[v].U - a[v].U).map(t => ({
    label: traitLabel(t.id), sub: traitSub(t.id), v: Math.max(0, t[v].U), kind: "trait", t: t.id,
    tipHtml: `<b><bdi dir="ltr">${pct(t[v].U, 1)}</bdi></b> of the information about turning out<br>${esc(traitLabel(t.id))} of the neighbourhood` + (v !== "alone" ? `<br>${esc(vName)}` : "") +
      (t.acc != null ? `<br>Guess right ${pct(t.acc)} of the time (vs ${pct(t.acc0)} without it)` : "") +
      (t.alone?.I != null ? `<br>${t.alone.I.toFixed(3)} bits of ${R.H.toFixed(2)}` : "")
  }));
  if (R.total) rows.push({ label: "All traits together", v: R.total.U, kind: "total", sepLabel: "For comparison", tipHtml: `<b>${pct(R.total.U, 1)}</b><br>The best model built from these traits` });
  for (const b0 of R.bench || []) {
    const b26 = ts.year === 2026 ? null : bench26.find(x => x.id === b0.id), num = String(b0.sub || "").match(/\d[\d,]*/)?.[0];
    const b = b26 ? { ...b0, label: b26.label, note: b26.note, sub: num && /\d/.test(b26.sub) ? b26.sub.replace(/\d[\d,]*/, num) : b26.sub } : b0;
    rows.push({ label: b.label, sub: b.sub, v: b.U, kind: "bench", sepLabel: "For comparison", tipHtml: `<b>${pct(b.U, 1)}</b><br>${esc(b.label)}${b.note ? "<br>" + esc(b.note) : ""}` });
  }
  if (!R.traits.some(t => t.id === ts.focus)) ts.focus = rows.find(r => r.t)?.t || null;   // at first, or a trait the Arab areas lack: the top one
  rankChart($("#tRank"), rows, { view: v, pick: new Set(R.traits.map(t => t.id)), sel: ts.focus, ctl: "tChart",
    note: `<span>${esc("Click a trait to chart its turnout.")}</span>` });
  /* 2022: the 2026 source (in the page's language) with the year and overall turnout swapped, plus a note on the estimate */
  const src22 = [String(T.rankSource).replace("2026", "2022").replace(/\d+(?:\.\d+)?%/, pct(turnData?.deciles?.["2022"]?.all?.all ?? 0.706, 1)), "In 2022 the votes cast elsewhere are estimated for each ballot box."];
  $("#tRankSource").innerHTML = [...(ts.year === 2026 ? [T.rankSource] : src22)].map(s => `<span>${esc(s)}</span>`).join(" ");
  renderTurnChart(reveal);
}

/* The chart beside the ranking: turnout across the groups of the trait picked there, for the chosen election and group of
   areas (data/turnout.json, loaded on first use). A scale (income, age, religiosity …) is a line through its groups in
   order; a list (religion, district, type of place …) is a bar per group. */
function renderTurnChart(reveal = false) {
  const el = $("#tChart"), t = ts.focus;
  if (!t) return;
  if (!turnData) {
    el.innerHTML = `<p class="small muted">${esc(I18N.pick("Loading…", "טוען…"))}</p>`;
    turnLoad().then(() => { if (turnData) renderTurnChart(reveal); });
    return;
  }
  const S = turnData.split?.[ts.year]?.[ts.among], rows = S?.traits?.[t];
  if (!rows?.length) { el.innerHTML = ""; return; }
  const he = I18N.lang === "he", name = traitLabel(t), PL = core.popLabels?.boxes || {}, where = ts.among === "all" ? "" : ` · ${PL[ts.among] || ts.among}`;
  $("#tChartTitle").textContent = I18N.pick(`Turnout by ${name.charAt(0).toLowerCase() + name.slice(1)}, ${ts.year}${where}`, `שיעור ההצבעה לפי ${name}, ${ts.year}${where}`);
  $("#tChartNote").textContent = (core.traits[t]?.note ? I18N.pick("By neighbourhood: ", "לפי השכונה: ") + core.traits[t].note + ". " : "") +
    I18N.pick(`Overall turnout: ${pct(S.all, 1)}.`, `שיעור ההצבעה הכולל: ${pct(S.all, 1)}.`);
  const lab = r => (he ? r.labelHe : r.label), tip = r => tipId(`<b>${pct(r.turnout, 1)}</b> ${esc(I18N.pick("turnout", "שיעור הצבעה"))}<br>${esc(lab(r))}<br>` +
    `<span style="opacity:.75">${esc(I18N.pick(`${fmtInt(r.eligible)} eligible voters`, `${fmtInt(r.eligible)} בעלי זכות בחירה`))}</span>`);
  if (core.traits[t]?.ordered) turnLine(el, rows, S.all, lab, tip); else turnBars(el, rows, S.all, lab, tip);
  $("#tSource").innerHTML = [core.turnout.chartSource].map(x => `<span>${esc(x)}</span>`).join(" ");
  const card = el.closest(".card");
  if (reveal && card.getBoundingClientRect().top > innerHeight - 160) card.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
/* a scale: one point per group, in order, on an axis zoomed to the data, with the overall turnout dashed */
function turnLine(el, rows, overall, lab, tip) {
  const tv = rows.map(r => r.turnout), n = tv.length;
  const W = el.clientWidth || 480, H = 230, pl = 38, pr = 64, pt = 14, pb = 10;
  const mx = x => (I18N.rtl ? W - x : x);
  const lo = Math.floor((Math.min(...tv, overall) - 0.015) / 0.05) * 0.05, hi = Math.max(lo + 0.2, Math.ceil((Math.max(...tv, overall) + 0.015) / 0.05) * 0.05);
  const X = k => mx(pl + (k + 0.5) * (W - pl - pr) / n), Y = f => pt + (1 - (f - lo) / (hi - lo)) * (H - pt - pb);
  let g = "";
  for (let v = lo; v <= hi + 1e-9; v += 0.05) g += `<line x1="${mx(pl)}" x2="${mx(W - pr)}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:var(--line)"/><text x="${mx(pl - 6)}" y="${Y(v) + 4}" text-anchor="end" style="font-size:12px;fill:var(--ink2)">${Math.round(v * 100)}%</text>`;
  g += `<line x1="${mx(pl)}" x2="${mx(W - pr)}" y1="${Y(overall)}" y2="${Y(overall)}" style="stroke:var(--ink2);stroke-dasharray:5 4;stroke-width:1.5"/><text x="${mx(W - pr + 6)}" y="${Y(overall) + 4}" style="font-size:12.5px;fill:var(--ink2)">${esc(I18N.pick(`all ${pct(overall, 0)}`, `סה״כ ${pct(overall, 0)}`))}</text>`;
  g += `<polyline points="${tv.map((f, k) => `${X(k)},${Y(f)}`).join(" ")}" style="fill:none;stroke:var(--bar);stroke-width:2.5;stroke-linejoin:round"/>`;
  const mxI = tv.indexOf(Math.max(...tv)), mnI = tv.indexOf(Math.min(...tv));
  rows.forEach((r, k) => {
    const f = r.turnout;
    g += `<circle cx="${X(k)}" cy="${Y(f)}" r="5.5" style="fill:var(--bar);stroke:var(--bg);stroke-width:2"/><circle cx="${X(k)}" cy="${Y(f)}" r="16" style="fill:transparent" data-tip="${tip(r)}" tabindex="0"/>`;
    if (k === 0 || k === n - 1 || k === mxI || k === mnI) g += `<text x="${X(k)}" y="${k === mnI ? Y(f) + 21 : Y(f) - 11}" text-anchor="middle" style="font-size:12.5px;font-weight:700;fill:var(--ink)">${pct(f)}</text>`;
  });
  el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(I18N.pick("Turnout by group", "שיעור ההצבעה לפי קבוצה"))}">${g}</svg>` +
    `<div style="display:flex;justify-content:space-between;gap:12px;margin-block:2px 0;margin-inline:${pl}px ${pr}px" class="tiny muted">${endLabels(lab(rows[0]), lab(rows[n - 1]))}</div>`;
}
/* a list: a bar per group from zero, and the overall turnout for comparison */
function turnBars(el, rows, overall, lab, tip) {
  const sc = x => Math.max(0, Math.min(1, x)) * 100, ticks = [0, 0.25, 0.5, 0.75, 1];
  const row = (label, f, t, cls = "") => `<div class="row" data-tip="${t}" tabindex="0"><div class="lab">${esc(label)}</div>` +
    `<div class="track"><div class="bar${cls}" style="width:${sc(f)}%"></div></div><div class="val">${pct(f)}</div></div>`;
  const allT = tipId(`<b>${pct(overall, 1)}</b> ${esc(I18N.pick("turnout", "שיעור הצבעה"))}<br>${esc(I18N.pick("Overall", "בסך הכול"))}`);
  el.innerHTML = `<div class="gridwrap"><div class="rank">` + rows.map(r => row(lab(r), r.turnout, tip(r))).join("") +
    `<div class="sep">${esc(I18N.pick("For comparison", "להשוואה"))}</div>` + row(I18N.pick("Overall", "בסך הכול"), overall, allT, " total") +
    `</div></div><div class="rank" style="margin-top:0"><div></div><div class="axisx">` +
    ticks.map((x, i) => `<span style="inset-inline-start:${sc(x)}%">${i === ticks.length - 1 ? "<bdi>100%</bdi>" : Math.round(x * 100)}</span>`).join("") + `</div><div></div></div>`;
}
$("#tRank").addEventListener("click", e => {
  const b = e.target.closest("button.lab[data-t]") || e.target.closest(".row")?.querySelector("button.lab[data-t]");
  if (!b || !core) return;
  const id = b.dataset.t;
  ts.focus = id;
  renderTurnout(true);
  $("#tRank").querySelector(`button.lab[data-t="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
});

/* ---------- map ---------- */
/* canvas needs concrete colours: resolve a CSS custom property (which may use light-dark()) */
const colorProbe = document.createElement("span");
colorProbe.style.display = "none";
document.body.appendChild(colorProbe);
function cssColor(name) { colorProbe.style.color = `var(${name})`; return getComputedStyle(colorProbe).color || "#888"; }
const ms = { mode: "bloc", year: 2026, among: "all" };
let MB = null;                       // the ballot boxes on the map: boxes (2026) or the 2022 file, loaded on first use
const mapData = {};
async function mapSetYear(y) {
  if (y === 2022 && !mapData[2022]) {
    try { mapData[2022] = await getJSON("data/boxes2022.json"); } catch (e) { console.error(e); y = 2026; }
  }
  ms.year = y;
  const B = y === 2022 ? mapData[2022] : boxes;
  if (MB && MB !== B) {             // keep the view; keep the highlighted place when it exists in both years
    const name = MAP.sel >= 0 ? MB.locNames[MAP.sel] : null;
    MAP.sel = name ? B.locNames.indexOf(name) : -1;
    if (name && MAP.sel < 0) { $("#mSearch").value = ""; $("#mClear").hidden = true; }
  }
  MB = B; MAP.P = B.__P || null; MAP.col = null; MAP.hit = null; MAP.hov = -1;
  renderMap();
}
/* party colours: tints of each bloc's hue, as in the charts */
function mapPartyCss(B) {
  const by = {};
  B.partyBlocs.forEach((b, j) => (by[b] ||= []).push(j));
  return B.parties.map((p, j) => {
    const same = by[B.partyBlocs[j]], i = same.indexOf(j), k = same.length, mix = k <= 1 ? 100 : Math.round(100 - (i * 62) / (k - 1)), base = (BLOC[B.partyBlocs[j]] || BLOC.other).c;
    return mix === 100 ? base : `color-mix(in srgb, ${base} ${mix}%, var(--surface))`;
  });
}
function mapLegend() {
  const B = MB, out = ms.among !== "all" ? `<span><i style="--c:var(--axis)"></i>Outside the selected areas</span>` : "", paler = `<span class="muted">· paler = narrower lead</span>`;
  if (ms.mode === "bloc") return ["netanyahu", "change", "arab"].map(b => `<span><i style="--c:${BLOC[b].c}"></i>${esc(core.blocNames[b])} ${b === "arab" ? "lead" : "leads"}</span>`).join("") + paler + out;
  if (ms.mode === "party") {
    const css = mapPartyCss(B), won = new Map(), bit = { jewish: 1, jewish_nonharedi: 2, arab: 4 }[ms.among] || 0;
    for (let i = 0; i < B.n; i++) if (!bit || B.pop[i] & bit) won.set(B.win[i], (won.get(B.win[i]) || 0) + 1);
    return [...won].sort((a, b) => b[1] - a[1]).map(([j]) => `<span><i style="--c:${css[j]}"></i>${esc(B.partyNames[j])}</span>`).join("") + paler + out;
  }
  const cuts = ms.mode === "turnout" ? [55, 62, 70, 80, 90] : [20, 30, 40, 60, 80];
  const labs = [I18N.pick(`&lt;${cuts[0]}%`, `מתחת ל־${cuts[0]}%`), ...cuts.slice(1).map((c, j) => `${cuts[j]}–${c}%`),
    I18N.pick(`${cuts[4]}%+`, `${cuts[4]}% ומעלה`)];   // a bare < or + flips sides in right-to-left text
  return `<span class="muted">${ms.mode === "turnout" ? "Turnout" : "Netanyahu bloc share"}</span><span class="mramp">${ORD.map((c, j) => `<span><i style="--c:${c}"></i>${labs[j]}</span>`).join("")}</span>` + out;
}
/* how much the address tells, for the outcome and areas chosen above (the ballot-box rankings exist for 2026) */
function renderCeiling() {
  const M = core.map, el = $("#geoCeiling"), PL = core.popLabels?.boxes || {};
  const R = ms.year === 2026 ? core.rankings[`boxes|${ms.mode}|${ms.among}`] : null;
  el.innerHTML = "";
  if (!R) { el.innerHTML = `<p class="note">This breakdown exists only for the 2026 ballot boxes.</p>`; $("#geoSource").textContent = ""; return; }
  const bench = id => R.bench?.find(b => b.id === id), box = bench("box"), loc = bench("locality");
  const best = R.traits.slice().sort((a, b) => b.alone.U - a.alone.U)[0], dist = R.traits.find(t => t.id === "a_district");
  const rows = [box && { label: "Ballot box", sub: box.sub, U: box.U, note: box.note }, R.total && { label: "All neighbourhood traits", sub: "nine census traits", U: R.total.U },
    loc && { label: "Locality", sub: "town or village", U: loc.U }, best && { label: traitLabel(best.id), sub: "the best single trait", U: best.alone.U },
    dist && { label: "District", sub: "seven districts", U: dist.alone.U }].filter(Boolean);
  const oc = core.outcomes?.[ms.mode], what = String((typeof oc === "string" ? oc : oc?.noun || oc?.label) || ms.mode).toLowerCase();
  rankChart(el, rows.map((r, i) => ({ label: r.label, sub: r.sub, v: r.U, kind: "trait", highlight: i === 0, tipHtml: `<b>${pct(r.U, 1)}</b> of the information about the ${esc(what)}<br>${esc(r.label)}${r.note ? "<br>" + esc(r.note) : ""}` })));
  $("#geoSource").textContent = ms.mode === "bloc" && ms.among === "all" ? M.ceilingSource : `Share of the information about the ${what} gained by knowing where a voter votes, ${ms.among === "all" ? "across all areas" : "in " + String(PL[ms.among] || ms.among).replace(/^Non/, "non")}.`;
}
/* the map's intro follows Election and Show (two sentences, each translated on its own) */
function mapDek() {
  const how = {
    bloc: "coloured by the bloc that won it, paler where the lead was narrow",
    netanyahu: "shaded by the Netanyahu bloc's share of its vote",
    party: "coloured by the list that won it, paler where the lead was narrow",
    turnout: "shaded by its turnout",
  }[ms.mode];
  const first = `<span>Each dot is one of the ${fmtInt(MB.n)} ballot boxes of ${ms.year}, ${how}.</span>`;
  return ms.year === 2026 ? `${first} <span>The bars beside it show how much knowing where someone votes tells you about their vote.</span>` : first;
}
function renderMap() {
  const M = core.map, PL = core.popLabels?.boxes || {};
  if (!MB) MB = boxes;
  $("#mTitle").textContent = M.title; $("#mDek").innerHTML = mapDek();
  const c = $("#mControls"); c.innerHTML = "";
  const redo = () => { MAP.col = null; renderMap(); };
  segmented(c, "Election", [{ id: "2026", label: "2026" }, { id: "2022", label: "2022" }], String(ms.year), v => mapSetYear(+v));
  segmented(c, "Show", [{ id: "bloc", label: "Leading bloc" }, { id: "netanyahu", label: "Netanyahu bloc share" }, { id: "party", label: "Winning list" }, { id: "turnout", label: "Turnout" }], ms.mode, v => { ms.mode = v; redo(); });
  segmented(c, "Among", ["all", "jewish", "jewish_nonharedi", "arab"].map(id => ({ id, label: PL[id] || id })), ms.among, v => { ms.among = v; redo(); });
  drawMap();
  $("#mLegend").innerHTML = mapLegend();
  const src = ms.year === 2022 ? (MB.placedShare >= 0.999 ? "Central Elections Committee 2022; every home ballot box is placed at its polling station." : `Central Elections Committee 2022; ballot boxes holding ${pct(MB.placedShare)} of the votes at home ballot boxes are placed at their polling stations.`) : M.source;
  $("#mSource").innerHTML = [src, "Base map: CBS and Natural Earth."].map(s => `<span>${esc(s)}</span>`).join(" ");
  renderCeiling();
  renderCities();
}
/* the biggest places, straight from the ballot boxes */
function renderCities() {
  const B = boxes, L = B.locNames.length, blocs = ["netanyahu", "change", "arab", "middle", "other"];
  const agg = Array.from({ length: L }, () => ({ v: 0, b: Object.fromEntries(blocs.map(x => [x, 0])) }));
  for (let i = 0; i < B.n; i++) { const a = agg[B.loc[i]]; a.v += B.voters[i]; for (const b of blocs) a.b[b] += B[b][i]; }
  const top = agg.map((a, k) => ({ ...a, k, name: I18N.pick(B.locNames[k], B.locNamesHe?.[k]) })).sort((x, y) => y.v - x.v).slice(0, 12);
  const VS = voteStyle("bloc", blocs, "boxes");
  const pin = `<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="2.2"/><path d="M6 .8v2M6 9.2v2M.8 6h2M9.2 6h2"/></svg>`;
  $("#citiesLegend").innerHTML = blocs.map(b => `<span><i style="--c:${VS.get(b).c}"></i>${esc(VS.get(b).short)}</span>`).join("");
  $("#cities").innerHTML = `<div class="stack">` + top.map(a => `<button type="button" class="lab" data-loc="${a.k}" title="Show on the map"><span class="nm">${esc(a.name)}${pin}</span><small>${fmtInt(a.v)} votes</small></button>` + sbar(blocs.map(b => ({ id: b, f: a.b[b] / a.v, c: VS.get(b).c, dk: VS.get(b).dk, name: VS.get(b).name, grp: a.name })), "of the votes here went to")).join("") + `</div>`;
}
/* The map has its own camera: a zoom k (1 = the whole country) and a centre (x, y) in world units, where
   x = (lon − 34.2°)·cos 31.4° and y = 33.35° − lat, so one unit is a degree of latitude (about 111 km).
   drawMap() redraws at the current view on the next frame; while the map is hidden (zero size) it waits until it has a size. */
const MAP = { cv: $("#mapCanvas"), ov: $("#mapOver"), frame: $("#mapFrame"), W: 0, H: 0, dpr: 1, s0: 1, k: 1, x: NaN, y: NaN,
  P: null, col: null, sel: -1, hov: -1, raf: 0, anim: null, ptrs: new Map(), g: null, down: null, hit: null, inset: null };
const MKX = Math.cos(31.4 * Math.PI / 180), MCUT = 30.5, MPAD = 8;
const mclamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mReduce = matchMedia("(prefers-reduced-motion: reduce)");
const mapPlaceName = l => I18N.pick(MB.locNames[l], MB.locNamesHe?.[l]);
const mapLabelName = l => { const f = MAP.P.feat[l], c = MB.cities?.[f]; return f >= 0 && c ? I18N.pick(c.name, c.nameHe) : mapPlaceName(l); };
const cssResolve = expr => { colorProbe.style.color = expr; return getComputedStyle(colorProbe).color || "#888"; };
/* text drawn on canvas (map labels) and measured for the flows diagram uses the page's own interface font stack */
let uiFontStack = "";
const uiFont = () => uiFontStack || (uiFontStack = getComputedStyle(document.body).fontFamily || "sans-serif");
const mapKMax = () => Math.max(8, 27750 / MAP.s0);   // about 250 px per km: street level
function mapPrep() {
  if (!MB) MB = boxes;
  const B = MB, n = B.n, [lon0, lon1, lat0, lat1] = B.bbox, L = B.locNames.length;
  const P = { n, L, lon0, lat1, Wd: (lon1 - lon0) * MKX, Hm: lat1 - MCUT, Ha: lat1 - lat0,
    wx: new Float32Array(n), wy: new Float32Array(n), r0: new Float32Array(n),
    lv: new Float64Array(L), lx: new Float64Array(L), ly: new Float64Array(L), lw: new Float64Array(L),
    bb: new Float64Array(L * 4), feat: new Int16Array(L).fill(-1), sb: [Infinity, Infinity, -Infinity, -Infinity],
    hx: new Float32Array(2 * n), hy: new Float32Array(2 * n), hr: new Float32Array(2 * n), hi: new Int32Array(2 * n), hn: 0 };
  for (let l = 0; l < L; l++) P.bb.set([Infinity, Infinity, -Infinity, -Infinity], 4 * l);
  for (let i = 0; i < n; i++) {
    const x = (B.lon[i] - lon0) * MKX, y = lat1 - B.lat[i], v = B.voters[i], l = B.loc[i], w = v + 1, o = 4 * l;
    P.wx[i] = x; P.wy[i] = y; P.r0[i] = Math.max(1.3, Math.min(4, Math.sqrt(v) / 9));
    P.lv[l] += v; P.lx[l] += x * w; P.ly[l] += y * w; P.lw[l] += w;
    P.bb[o] = Math.min(P.bb[o], x); P.bb[o + 1] = Math.min(P.bb[o + 1], y); P.bb[o + 2] = Math.max(P.bb[o + 2], x); P.bb[o + 3] = Math.max(P.bb[o + 3], y);
    if (y > P.Hm) { const s = P.sb; s[0] = Math.min(s[0], x); s[1] = Math.min(s[1], y); s[2] = Math.max(s[2], x); s[3] = Math.max(s[3], y); }
  }
  for (let l = 0; l < L; l++) { P.lx[l] /= P.lw[l] || 1; P.ly[l] /= P.lw[l] || 1; }
  P.order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => B.voters[b] - B.voters[a] || a - b);
  (B.cities || []).forEach((c, j) => { if (c.loc >= 0) P.feat[c.loc] = j; });
  MAP.P = B.__P = P;
}
/* per-box colour and opacity for the current mode and theme */
function mapColors() {
  const B = MB, n = B.n, bl = B.blocs, K = bl.length, fi = new Uint8Array(n), al = new Float32Array(n), inG = new Uint8Array(n);
  const party = ms.mode === "party" && B.win, bloc = ms.mode === "bloc" || (ms.mode === "party" && !party);
  const css = party ? mapPartyCss(B) : null, pal = bloc ? bl.map(b => cssColor("--b-" + b)) : party ? css.map(cssResolve) : ORD.slice();
  const cuts = ms.mode === "turnout" ? [0.55, 0.62, 0.7, 0.8, 0.9] : [0.2, 0.3, 0.4, 0.6, 0.8];
  const grey = pal.length, bit = { jewish: 1, jewish_nonharedi: 2, arab: 4 }[ms.among] || 0;
  pal.push(cssColor("--axis"));
  for (let i = 0; i < n; i++) {
    const v = B.voters[i]; if (!(v > 0)) continue;
    if (bit && !(B.pop?.[i] & bit)) { fi[i] = grey; al[i] = 0.5; continue; }   // outside the chosen areas: faint grey
    inG[i] = 1;
    if (party) { fi[i] = B.win[i]; al[i] = 0.35 + 0.6 * Math.min(1, (B.winV[i] - B.win2V[i]) / v / 0.5); }
    else if (bloc) {
      let a = 0, s1 = -1, s2 = -1;
      for (let j = 0; j < K; j++) { const s = B[bl[j]][i]; if (s > s1) { s2 = s1; s1 = s; a = j; } else if (s > s2) s2 = s; }
      fi[i] = a; al[i] = 0.35 + 0.6 * Math.min(1, (s1 - s2) / v / 0.5);
    } else {
      const f = ms.mode === "turnout" ? B.turnout[i] : B.netanyahu[i] / v;
      let k = 0; while (k < cuts.length && f >= cuts[k]) k++;
      fi[i] = k; al[i] = 0.85;
    }
  }
  MAP.col = { pal, fi, al, inG, css, bg: cssColor("--bg"), ink: cssColor("--ink"), ink2: cssColor("--ink2"), axis: cssColor("--axis"), accent: cssColor("--accent"),
    base: { thin: cssColor("--line2"), edge: cssResolve("color-mix(in srgb, var(--line2), var(--ink2) 35%)") } };
}
/* Base map: pale lines under the dots, as in a newspaper map (data/basemap.json, built by scripts/build_basemap.py from
   CBS statistical areas and Natural Earth). Loaded with the map; one Path2D per kind of line, in units of the map's world
   (x = degrees of longitude × cos 31.4° from the file's origin, y = degrees of latitude south of it), stroked with the camera. */
const MBASE = { st: 0, paths: null, lon0: 0, lat0: 0 };   // st: 0 not asked, 1 loading, 2 ready, 3 failed
/* kind of line, colour, width (px), dashed, opacity at the full view and when zoomed in, zoom range over which it fades in */
const MBASE_STYLE = [["locality", "thin", 0.5, false, 0.32, 0.7, [2.2, 4.5]], ["council", "thin", 0.55, false, 0.38, 0.75],
  ["district", "thin", 0.7, false, 0.9, 1], ["golan", "thin", 0.8, true, 0.95, 1], ["green", "thin", 0.8, true, 0.95, 1],
  ["edge", "edge", 0.8, false, 0.9, 1]];
function mapBaseLoad() {
  if (MBASE.st) return;
  MBASE.st = 1;
  getJSON("data/basemap.json").then(d => {
    const q = d.q, paths = {};
    for (const [kind, arcs] of Object.entries(d.lines)) {
      const p = new Path2D();
      for (const a of arcs) {
        let x = 0, y = 0;
        for (let i = 0; i < a.length; i += 2) {
          x += a[i]; y += a[i + 1];
          if (i) p.lineTo(x / q * MKX, -y / q); else p.moveTo(x / q * MKX, -y / q);
        }
      }
      paths[kind] = p;
    }
    Object.assign(MBASE, { paths, lon0: d.lon0, lat0: d.lat0, st: 2 });
    mapRequest();
  }).catch(e => { MBASE.st = 3; console.warn("base map", e); });
}
/* stroke the base map at scale S (px per world unit) with the world point (wx, wy) of the dots at screen (sx, sy) */
function mapBase(ctx, S, sx, sy, wx, wy, k, fade = 1) {
  const B = MBASE.paths, P = MAP.P, C = MAP.col.base, d = MAP.dpr;
  if (!B) return;
  const tx = sx + ((MBASE.lon0 - P.lon0) * MKX - wx) * S, ty = sy + (P.lat1 - MBASE.lat0 - wy) * S;
  const z = mclamp(Math.log2(k) / 4, 0, 1);   // 0 at the full view, 1 from k = 16: lines grow a touch darker and wider
  ctx.save();
  ctx.setTransform(d * S, 0, 0, d * S, d * tx, d * ty);
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  for (const [kind, col, w, dash, a0, a1, fin] of MBASE_STYLE) {
    const a = fade * (a0 + (a1 - a0) * z) * (fin ? mclamp((k - fin[0]) / (fin[1] - fin[0]), 0, 1) : 1);
    if (a < 0.01 || !B[kind]) continue;
    ctx.globalAlpha = a; ctx.strokeStyle = C[col]; ctx.lineWidth = w * (1 + 0.35 * z) / S;
    ctx.setLineDash(dash ? [4 / S, 3 / S] : []);
    ctx.stroke(B[kind]);
  }
  ctx.restore();
}
/* keep the view inside the country; at k = 1 it is the main frame (north of 30.5°N), and the far south opens up by k ≈ 1.6 */
function mapClampView(v) {
  const P = MAP.P;
  v.k = mclamp(v.k, 1, mapKMax());
  const S = MAP.s0 * v.k, m = MPAD / S, hw = MAP.W / (2 * S), hh = MAP.H / (2 * S);
  const t = mclamp((v.k - 1) / 0.6, 0, 1), yMax = P.Hm + (P.Ha - P.Hm) * t * t * (3 - 2 * t);
  const fit = (c, lo, hi) => (lo > hi ? (lo + hi) / 2 : mclamp(c, lo, hi));
  v.x = fit(v.x, hw - m, P.Wd + m - hw); v.y = fit(v.y, hh - m, yMax + m - hh);
  return v;
}
function mapSetView(x, y, k) { const v = mapClampView({ x, y, k }); MAP.x = v.x; MAP.y = v.y; MAP.k = v.k; mapRequest(); }
function mapRequest() { if (!MAP.raf) MAP.raf = requestAnimationFrame(mapFrame); }
function drawMap() { mapRequest(); }
function mapFrame(now) {
  MAP.raf = 0;
  const a = MAP.anim;
  if (a && MAP.W) {
    const t = mclamp((now - a.t0) / a.dur, 0, 1), [x, y, k] = a.at(t), v = mapClampView({ x, y, k });
    MAP.x = v.x; MAP.y = v.y; MAP.k = v.k;
    if (t >= 1) MAP.anim = null; else MAP.raf = requestAnimationFrame(mapFrame);
  }
  mapDraw();
}
function mapDraw() {
  if (!boxes || !core) return;
  if (!MB) MB = boxes;
  if (!MAP.P) mapPrep();
  if (!MAP.col) mapColors();
  const W = MAP.frame.clientWidth, H = MAP.frame.clientHeight;
  if (W < 10 || H < 10) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  if (W !== MAP.W || H !== MAP.H || dpr !== MAP.dpr) {
    for (const c of [MAP.cv, MAP.ov]) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const P = MAP.P;
    MAP.W = W; MAP.H = H; MAP.dpr = dpr; MAP.s0 = Math.min((W - 2 * MPAD) / P.Wd, (H - 2 * MPAD) / P.Hm);
    if (!(MAP.x >= 0)) { MAP.x = P.Wd / 2; MAP.y = P.Hm / 2; }
    const v = mapClampView({ x: MAP.x, y: MAP.y, k: MAP.k }); MAP.x = v.x; MAP.y = v.y; MAP.k = v.k;
  }
  mapRender();
}
function mapRender() {
  const P = MAP.P, C = MAP.col, B = MB, W = MAP.W, H = MAP.H, k = MAP.k, S = MAP.s0 * k;
  const ctx = MAP.cv.getContext("2d");
  ctx.setTransform(MAP.dpr, 0, 0, MAP.dpr, 0, 0); ctx.globalAlpha = 1; ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const ox = W / 2 - MAP.x * S, oy = H / 2 - MAP.y * S, rs = MAP.s0 / 340 * Math.min(3, Math.pow(k, 0.4));
  if (!MBASE.st) mapBaseLoad();
  mapBase(ctx, S, ox, oy, 0, 0, k);
  const sel = MAP.sel, dim = sel >= 0;
  let hn = 0;
  const dot = (i, x, y, r, a) => {
    ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
    P.hx[hn] = x; P.hy[hn] = y; P.hr[hn] = r; P.hi[hn++] = i;
  };
  /* dots, biggest boxes first so small ones stay visible; boxes outside the chosen areas (grey) and, with a place
     highlighted, the other places go underneath and fade back */
  const fg = i => C.inG[i] === 1 && (!dim || B.loc[i] === sel), back = i => (C.inG[i] ? 0.2 : dim ? 0.5 : 1);
  const pass = mine => {
    let last = -1;
    for (let q = 0; q < P.n; q++) {
      const i = P.order[q], a = C.al[i];
      if (!a || fg(i) !== mine) continue;
      const x = ox + P.wx[i] * S, y = oy + P.wy[i] * S, r = P.r0[i] * rs;
      if (x < -r || y < -r || x > W + r || y > H + r) continue;
      if (C.fi[i] !== last) { last = C.fi[i]; ctx.fillStyle = C.pal[last]; }
      dot(i, x, y, r, mine ? a : a * back(i));
    }
  };
  pass(false); pass(true);
  /* Eilat and the southern Arava: an inset at the same scale, bottom right (over Jordan), only at the full view */
  const ia = mclamp(1 - (k - 1) / 0.25, 0, 1);
  MAP.inset = null;
  if (ia > 0) {
    const s = MAP.s0, offx = (W - P.Wd * s) / 2, offy = (H - P.Hm * s) / 2, iw = 0.38 * MKX * s, ih = (P.Ha - P.Hm) * s;
    const ix = offx + P.Wd * s - iw - 4, iy = offy + P.Hm * s - ih - 4, ix0 = (34.86 - P.lon0) * MKX, r1 = s / 340;
    const ins = MAP.inset = { x: ix - 6, y: iy - 6, w: iw + 12, h: ih + 12, a: ia, px: wx => ix + (wx - ix0) * s, py: wy => iy + (wy - P.Hm) * s };
    ctx.globalAlpha = ia; ctx.fillStyle = C.bg; ctx.fillRect(ins.x, ins.y, ins.w, ins.h);
    ctx.save(); ctx.beginPath(); ctx.rect(ins.x, ins.y, ins.w, ins.h); ctx.clip();
    mapBase(ctx, s, ix, iy, ix0, P.Hm, 1, ia);
    ctx.restore();
    ctx.strokeStyle = C.axis; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.strokeRect(ins.x, ins.y, ins.w, ins.h); ctx.setLineDash([]);
    ctx.fillStyle = C.ink2; ctx.font = "12px " + uiFont(); ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.direction = I18N.rtl ? "rtl" : "ltr"; ctx.fillText(I18N.t("Eilat & Arava"), ix - 4, iy - 11);
    const keep = hn;
    let last = -1;
    for (let q = 0; q < P.n; q++) {
      const i = P.order[q], a = C.al[i];
      if (!a || P.wy[i] <= P.Hm) continue;
      if (C.fi[i] !== last) { last = C.fi[i]; ctx.fillStyle = C.pal[last]; }
      dot(i, ins.px(P.wx[i]), ins.py(P.wy[i]), P.r0[i] * r1, a * ia * (fg(i) ? 1 : back(i)));
    }
    if (ia < 0.5) hn = keep;   // a fading inset is not hoverable
  }
  P.hn = hn; MAP.hit = null;
  mapLabels(ctx, ox, oy, S);
  ctx.globalAlpha = 1;
  if (MAP.hov >= 0) { MAP.hov = -1; tip.style.opacity = 0; }
  mapOverlay();
  const zoomed = k > 1.001;
  MAP.cv.classList.toggle("zoomed", zoomed);
  $("#mOut").setAttribute("aria-disabled", !zoomed); $("#mHome").setAttribute("aria-disabled", !zoomed);
  $("#mIn").setAttribute("aria-disabled", k >= mapKMax() - 1e-6);
}
/* place names: the featured cities at the full view, more places (by votes) as you zoom in, never overlapping */
const mapTW = new Map();
function mapLabels(ctx, ox, oy, S) {
  const P = MAP.P, C = MAP.col, k = MAP.k, W = MAP.W, H = MAP.H, ins = MAP.inset;
  const vmin = k < 1.15 ? Infinity : 160000 / Math.pow(k, 1.7), centred = k >= 6, cand = [];
  for (let l = 0; l < P.L; l++) {
    if (!(l === MAP.sel || P.feat[l] >= 0 || P.lv[l] >= vmin)) continue;
    let x = ox + P.lx[l] * S, y = oy + P.ly[l] * S, inIn = false;
    if (ins && ins.a >= 0.5 && P.ly[l] > P.Hm) { x = ins.px(P.lx[l]); y = ins.py(P.ly[l]); inIn = true; }
    if (x < -80 || y < -20 || x > W + 80 || y > H + 20) continue;
    cand.push({ l, x, y, inIn, p: l === MAP.sel ? 3e9 : P.feat[l] >= 0 ? 2e9 + P.lv[l] : P.lv[l] });
  }
  cand.sort((a, b) => b.p - a.p);
  const placed = [], obst = [[0, 0, 60, 140]];   // the zoom buttons
  if (ins && ins.a > 0.3) obst.push([ins.x, ins.y - 22, ins.x + ins.w, ins.y + ins.h]);
  const over = (r, b) => r[0] < b[2] && r[2] > b[0] && r[1] < b[3] && r[3] > b[1];
  const out = [];
  for (const c of cand) {
    if (out.length >= 90) break;
    const v = P.lv[c.l], sel = c.l === MAP.sel, t = mapLabelName(c.l);
    const fs = Math.round(mclamp(8.6 + 1.2 * Math.log(Math.max(v, 1) / 1000), 11, 15)) + (sel ? 1 : 0);
    const font = `${sel || v >= 15000 ? 700 : 500} ${fs}px ${uiFont()}`, key = font + "|" + t;
    let w = mapTW.get(key);
    if (w == null) { ctx.font = font; w = ctx.measureText(t).width; mapTW.set(key, w); }
    const h = fs * 1.25, g = 7, side = !centred || c.inIn;
    const opts = side ? [[c.x + g, c.y - h / 2], [c.x - g - w, c.y - h / 2], [c.x - w / 2, c.y - g - h], [c.x - w / 2, c.y + g]] : [[c.x - w / 2, c.y - h / 2]];
    let pick = null;
    for (const [x0, y0] of opts) {
      const r = [x0 - 2, y0 - 1, x0 + w + 2, y0 + h + 1];
      if (placed.some(b => over(r, b)) || obst.some((b, j) => !(c.inIn && j === 1) && over(r, b))) continue;
      if (side && cand.some(o => o !== c && P.lv[o.l] >= 0.25 * v && o.x > r[0] && o.x < r[2] && o.y > r[1] && o.y < r[3])) continue;
      pick = r; break;
    }
    if (!pick && sel) pick = [opts[0][0] - 2, opts[0][1] - 1, opts[0][0] + w + 2, opts[0][1] + h + 1];
    if (!pick) continue;
    placed.push(pick);
    out.push({ c, t, font, side, sel, x: pick[0] + 2, y: pick[1] + 1 + h / 2, small: v < 15000 });
  }
  ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.lineJoin = "round";
  for (const o of out) {
    ctx.globalAlpha = o.c.inIn ? ins.a : 1;
    if (o.side) {
      ctx.beginPath(); ctx.arc(o.c.x, o.c.y, o.sel ? 3.5 : 2.5, 0, 6.2832);
      ctx.fillStyle = o.sel ? C.accent : C.ink; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = C.bg; ctx.stroke();
    }
    ctx.font = o.font; ctx.direction = /[\u0590-\u05FF]/.test(o.t) ? "rtl" : "ltr";
    ctx.strokeStyle = C.bg; ctx.lineWidth = 4; ctx.strokeText(o.t, o.x, o.y);
    ctx.fillStyle = o.sel ? C.accent : o.small ? C.ink2 : C.ink; ctx.fillText(o.t, o.x, o.y);
  }
}
/* hover: a grid over the drawn dots, rebuilt lazily after each redraw */
function mapPick(x, y, reach) {
  const P = MAP.P;
  if (!P || !P.hn) return -1;
  const Cs = 24;
  if (!MAP.hit) {
    const gw = Math.ceil(MAP.W / Cs) + 1, gh = Math.ceil(MAP.H / Cs) + 1, n = P.hn, start = new Int32Array(gw * gh + 1), items = new Int32Array(n);
    const cell = j => mclamp(Math.floor(P.hx[j] / Cs), 0, gw - 1) + gw * mclamp(Math.floor(P.hy[j] / Cs), 0, gh - 1);
    for (let j = 0; j < n; j++) start[cell(j) + 1]++;
    for (let c = 0; c < gw * gh; c++) start[c + 1] += start[c];
    const fill = start.slice(0, gw * gh);
    for (let j = 0; j < n; j++) items[fill[cell(j)]++] = j;
    MAP.hit = { gw, gh, start, items };
  }
  const { gw, gh, start, items } = MAP.hit, cx = Math.floor(x / Cs), cy = Math.floor(y / Cs);
  let best = -1, bd = Infinity;
  for (let gy = Math.max(0, cy - 1); gy <= Math.min(gh - 1, cy + 1); gy++) for (let gx = Math.max(0, cx - 1); gx <= Math.min(gw - 1, cx + 1); gx++) {
    const c = gx + gw * gy;
    for (let s = start[c]; s < start[c + 1]; s++) {
      const j = items[s], dx = P.hx[j] - x, dy = P.hy[j] - y, d = dx * dx + dy * dy, R = Math.min(24, Math.max(reach, P.hr[j] + 5));
      if (d <= R * R && d <= bd) { bd = d; best = j; }   // ties go to the dot drawn last (on top)
    }
  }
  return best;
}
function mapTip(j, cx, cy) {
  if (j < 0) { if (MAP.hov >= 0) { MAP.hov = -1; tip.style.opacity = 0; mapOverlay(); } return; }
  const B = MB, i = MAP.P.hi[j], v = B.voters[i], C = MAP.col;
  const win = ms.mode === "party" && C.css ? `<span class="k" style="--c:${C.css[B.win[i]]}"></span>${esc(B.partyNames[B.win[i]])} ${pct(B.winV[i] / v)}<br>` : "";
  tip.innerHTML = `<b>${esc(mapPlaceName(B.loc[i]))}</b> · box ${esc(B.box[i])}<br>${win}${B.blocs.filter(b => b !== "other" && !(B.year === 2022 && b === "middle")).map(b => `<span class="k" style="--c:${BLOC[b].c}"></span>${esc(core.blocNames[b])} ${pct(B[b][i] / v)}`).join("<br>")}<br>Turnout ${pct(B.turnout[i])} · ${fmtInt(v)} voters`;
  tip.style.opacity = 1; placeTip(cx, cy);
  if (MAP.hov !== j) { MAP.hov = j; mapOverlay(); }
}
function mapOverlay() {
  const o = MAP.ov.getContext("2d"), P = MAP.P, j = MAP.hov;
  o.setTransform(MAP.dpr, 0, 0, MAP.dpr, 0, 0); o.clearRect(0, 0, MAP.W, MAP.H);
  if (j < 0 || !P || j >= P.hn) return;
  o.beginPath(); o.arc(P.hx[j], P.hy[j], P.hr[j] + 3, 0, 6.2832);
  o.lineWidth = 4; o.strokeStyle = MAP.col.bg; o.stroke(); o.lineWidth = 2; o.strokeStyle = MAP.col.ink; o.stroke();
}
/* camera moves: immediate (wheel, pinch, drag) or animated (buttons, double-click, keys, fly-to) */
function mapAnimate(dur, at) {
  if (mReduce.matches || !MAP.W) dur = 0;
  if (!dur) { MAP.anim = null; mapSetView(...at(1)); return; }
  MAP.anim = { t0: performance.now(), dur, at }; mapRequest();
}
function mapZoomAround(k1, sx, sy) {
  const S = MAP.s0 * MAP.k, wx = MAP.x + (sx - MAP.W / 2) / S, wy = MAP.y + (sy - MAP.H / 2) / S, S1 = MAP.s0 * mclamp(k1, 1, mapKMax());
  mapSetView(wx - (sx - MAP.W / 2) / S1, wy - (sy - MAP.H / 2) / S1, k1);
}
function mapZoomAnim(f, sx = MAP.W / 2, sy = MAP.H / 2) {
  const k0 = MAP.k, k1 = mclamp(k0 * f, 1, mapKMax());
  if (!MAP.P || Math.abs(k1 - k0) < 1e-6) return;
  const S = MAP.s0 * k0, wx = MAP.x + (sx - MAP.W / 2) / S, wy = MAP.y + (sy - MAP.H / 2) / S;
  mapAnimate(280, t => { const k = k0 * Math.pow(k1 / k0, 1 - Math.pow(1 - t, 3)), Sk = MAP.s0 * k; return [wx - (sx - MAP.W / 2) / Sk, wy - (sy - MAP.H / 2) / Sk, k]; });
}
/* smooth zoom-out, pan, zoom-in path (van Wijk and Nuij 2003) between views [centre x, centre y, visible width] */
function mapZoomPath([ux0, uy0, w0], [ux1, uy1, w1]) {
  const rho = Math.SQRT2, dx = ux1 - ux0, dy = uy1 - uy0, d2 = dx * dx + dy * dy;
  if (d2 < 1e-12) { const S = Math.log(w1 / w0) / rho, f = t => [ux0 + t * dx, uy0 + t * dy, w0 * Math.exp(rho * t * S)]; f.S = Math.abs(S); return f; }
  const d1 = Math.sqrt(d2), b0 = (w1 * w1 - w0 * w0 + 4 * d2) / (4 * w0 * d1), b1 = (w1 * w1 - w0 * w0 - 4 * d2) / (4 * w1 * d1);
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0), r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1), c0 = Math.cosh(r0);
  const f = t => { const s = t * (r1 - r0), u = w0 / (2 * d1) * (c0 * Math.tanh(s + r0) - Math.sinh(r0)); return [ux0 + u * dx, uy0 + u * dy, w0 * c0 / Math.cosh(s + r0)]; };
  f.S = (r1 - r0) / rho; return f;
}
function mapFlyView(to) {
  const D = Math.max(MAP.W, MAP.H) / MAP.s0, zi = mapZoomPath([MAP.x, MAP.y, D / MAP.k], [to.x, to.y, D / to.k]);
  const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2);
  mapAnimate(mclamp(zi.S * 900, 450, 1600), t => { const [x, y, w] = zi(ease(t)); return [x, y, D / w]; });
}
function mapFlyTo(x0, y0, x1, y1) {
  if (!MAP.W) return;
  const pad = Math.min(70, Math.min(MAP.W, MAP.H) * 0.16), s0 = MAP.s0;
  const k = Math.min((MAP.W - 2 * pad) / (Math.max(x1 - x0, 1e-4) * s0), (MAP.H - 2 * pad) / (Math.max(y1 - y0, 1e-4) * s0));
  mapFlyView(mapClampView({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, k: Math.min(k, 18.5 * MAP.W / s0) }));   // at most a view about 6 km wide
}
const mapHome = () => MAP.P && mapFlyView({ x: MAP.P.Wd / 2, y: MAP.P.Hm / 2, k: 1 });
/* highlight a place: the rest of the map fades, the camera flies there */
function mapSelect(l, scroll) {
  if (!boxes) return;
  if (!MB) MB = boxes;
  if (!MAP.P) mapPrep();
  MAP.sel = l; $("#mSearch").value = mapPlaceName(l); $("#mClear").hidden = false;
  if (scroll) { const r = MAP.frame.getBoundingClientRect(); if (r.top < 70 || r.bottom > innerHeight) MAP.frame.scrollIntoView({ block: "center", behavior: mReduce.matches ? "auto" : "smooth" }); }
  const b = MAP.P.bb, o = 4 * l;
  mapFlyTo(b[o], b[o + 1], b[o + 2], b[o + 3]);
  mapRequest();
}
function mapClearSel() { MAP.sel = -1; $("#mSearch").value = ""; $("#mClear").hidden = true; mapRequest(); }
function mapHint(which, dur = 1500) {
  const h = $("#mHint");
  for (const s of h.children) s.hidden = s.dataset.h !== which;
  h.classList.add("on"); clearTimeout(MAP.hintT); MAP.hintT = setTimeout(() => h.classList.remove("on"), dur);
}
{
  const cv = MAP.cv, isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const pos = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const onInset = p => { const s = MAP.inset; return s && s.a > 0.5 && p.x > s.x && p.x < s.x + s.w && p.y > s.y && p.y < s.y + s.h; };
  const startPinch = () => {
    const [a, b] = [...MAP.ptrs.values()], S = MAP.s0 * MAP.k, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    MAP.g = { type: "pinch", d: Math.hypot(a.x - b.x, a.y - b.y) || 1, k: MAP.k, wx: MAP.x + (mx - MAP.W / 2) / S, wy: MAP.y + (my - MAP.H / 2) / S };
    MAP.down = null;
  };
  const startPan = (id, p) => { MAP.g = { type: "pan", id, px: p.x, py: p.y, x: MAP.x, y: MAP.y }; };
  cv.addEventListener("pointerdown", e => {
    if (!MAP.P || (e.pointerType === "mouse" && e.button !== 0)) return;
    MAP.anim = null; MAP.lastType = e.pointerType;
    const p = pos(e);
    MAP.ptrs.set(e.pointerId, p);
    MAP.down = { x: p.x, y: p.y, t: performance.now(), moved: false, type: e.pointerType };
    if (MAP.ptrs.size === 2) { mapTip(-1); startPinch(); }
    else if (MAP.ptrs.size === 1 && MAP.k > 1.001) {
      startPan(e.pointerId, p);
      if (e.pointerType === "mouse") { cv.setPointerCapture(e.pointerId); cv.classList.add("dragging"); }
    }
  });
  cv.addEventListener("pointermove", e => {
    if (!MAP.P) return;
    const p = pos(e);
    if (!MAP.ptrs.has(e.pointerId)) {
      if (e.pointerType !== "touch" && !MAP.anim) { cv.style.cursor = onInset(p) ? "pointer" : ""; mapTip(mapPick(p.x, p.y, 10), e.clientX, e.clientY); }
      return;
    }
    MAP.ptrs.set(e.pointerId, p);
    const d = MAP.down, g = MAP.g;
    if (d && Math.hypot(p.x - d.x, p.y - d.y) > 6) d.moved = true;
    if (g?.type === "pinch" && MAP.ptrs.size >= 2) {
      const [a, b] = [...MAP.ptrs.values()], k = mclamp(g.k * Math.hypot(a.x - b.x, a.y - b.y) / g.d, 1, mapKMax()), S = MAP.s0 * k;
      mapSetView(g.wx - ((a.x + b.x) / 2 - MAP.W / 2) / S, g.wy - ((a.y + b.y) / 2 - MAP.H / 2) / S, k);
    } else if (g?.type === "pan" && g.id === e.pointerId) {
      if (d?.moved) mapTip(-1);
      const S = MAP.s0 * MAP.k; mapSetView(g.x - (p.x - g.px) / S, g.y - (p.y - g.py) / S, MAP.k);
    } else if (d?.moved && d.type === "touch" && MAP.k <= 1.001) mapHint("touch");
  });
  const up = e => {
    if (!MAP.ptrs.has(e.pointerId)) return;
    MAP.ptrs.delete(e.pointerId);
    const g = MAP.g, d = MAP.down;
    if (g?.type === "pinch") {
      if (MAP.ptrs.size === 1 && MAP.k > 1.001) { const [[id, p]] = [...MAP.ptrs]; startPan(id, p); } else MAP.g = null;
      return;
    }
    if (g?.type === "pan" && g.id === e.pointerId) { MAP.g = null; cv.classList.remove("dragging"); }
    MAP.down = null;
    if (e.type !== "pointerup" || !d || d.moved || performance.now() - d.t > 500) return;
    if (onInset(d)) { const b = MAP.P.sb; MAP.flyT = performance.now(); mapFlyTo(b[0], b[1], b[2], b[3]); return; }
    if (d.type !== "touch") return;
    const last = MAP.lastTap; MAP.lastTap = { x: d.x, y: d.y, t: d.t };
    if (last && d.t - last.t < 350 && Math.hypot(d.x - last.x, d.y - last.y) < 30) { MAP.lastTap = null; mapTip(-1); mapZoomAnim(2, d.x, d.y); return; }
    mapTip(mapPick(d.x, d.y, 22), e.clientX, e.clientY);
  };
  cv.addEventListener("pointerup", up);
  cv.addEventListener("pointercancel", up);
  cv.addEventListener("pointerleave", e => { if (e.pointerType !== "touch") mapTip(-1); });
  cv.addEventListener("dblclick", e => {
    if (!MAP.P || MAP.lastType === "touch" || performance.now() - (MAP.flyT || 0) < 600) return;
    e.preventDefault(); const p = pos(e); mapZoomAnim(e.shiftKey ? 0.5 : 2, p.x, p.y);
  });
  /* Ctrl/⌘ + wheel and trackpad pinch (a wheel event with ctrlKey) zoom around the cursor; a plain wheel scrolls the page */
  cv.addEventListener("wheel", e => {
    if (!MAP.P) return;
    if (!(e.ctrlKey || e.metaKey)) { mapHint(isMac ? "mac" : "pc"); return; }
    e.preventDefault();
    if (MAP.gest) return;
    MAP.anim = null; mapTip(-1);
    const dy = mclamp(e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1), -60, 60), p = pos(e);
    mapZoomAround(MAP.k * Math.exp(-dy * 0.01), p.x, p.y);
  }, { passive: false });
  /* Safari's trackpad pinch arrives as gesture events */
  cv.addEventListener("gesturestart", e => { e.preventDefault(); if (!MAP.ptrs.size && MAP.P) MAP.gest = { k: MAP.k, p: pos(e) }; });
  cv.addEventListener("gesturechange", e => { e.preventDefault(); const g = MAP.gest; if (g) mapZoomAround(g.k * e.scale, g.p.x, g.p.y); });
  cv.addEventListener("gestureend", e => { e.preventDefault(); MAP.gest = null; });
  /* two fingers always belong to the map, even at the full view where one finger scrolls the page */
  cv.addEventListener("touchstart", e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  cv.addEventListener("touchmove", e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  cv.addEventListener("keydown", e => {
    if (!MAP.P || e.altKey || e.ctrlKey || e.metaKey) return;
    const st = (e.shiftKey ? 0.5 : 0.2) * Math.min(MAP.W, MAP.H) / (MAP.s0 * MAP.k);
    const pan = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
    if (e.key === "+" || e.key === "=") mapZoomAnim(2);
    else if (e.key === "-" || e.key === "_") mapZoomAnim(0.5);
    else if (e.key === "0") mapHome();
    else if (pan) {
      const x0 = MAP.x, y0 = MAP.y, k = MAP.k, to = mapClampView({ x: x0 + pan[0], y: y0 + pan[1], k });
      mapAnimate(180, t => { const u = 1 - Math.pow(1 - t, 3); return [x0 + (to.x - x0) * u, y0 + (to.y - y0) * u, k]; });
    } else if (e.key === "Escape" && MAP.sel >= 0) mapClearSel();
    else return;
    e.preventDefault();
  });
  cv.addEventListener("focus", () => { if (cv.matches(":focus-visible")) mapHint("keys", 4000); });
  const btn = (id, f) => $(id).addEventListener("click", e => { if (e.currentTarget.getAttribute("aria-disabled") !== "true") f(); });
  btn("#mIn", () => mapZoomAnim(2)); btn("#mOut", () => mapZoomAnim(0.5)); btn("#mHome", mapHome);
  /* the cities card lists 2026 places: find the same place in the election on the map */
  $("#cities").addEventListener("click", e => {
    const b = e.target.closest("button[data-loc]"); if (!b || !boxes) return;
    if (!MB) MB = boxes;
    const l = MB.locNames.indexOf(boxes.locNames[+b.dataset.loc]);
    if (l >= 0) mapSelect(l, true);
  });
  /* type-ahead search over every locality, in English and Hebrew */
  const inp = $("#mSearch"), ul = $("#mResults");
  const fold = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f\u0591-\u05c7]/g, "").replace(/[-–—_.,()'’`"״׳]/g, " ").replace(/\s+/g, " ").trim();
  let idx = null, res = [], act = -1;
  const find = q => {
    const f = fold(q), fc = f.replace(/ /g, ""), out = [];
    if (!f) return out;
    if (!idx || idx.B !== MB) { idx = MB.locNames.map((n, l) => [n, MB.locNamesHe?.[l], MAP.P.feat[l] >= 0 ? MB.cities[MAP.P.feat[l]].name : ""].filter(Boolean).map(fold)); idx.B = MB; }
    idx.forEach((names, l) => {
      let best = 9;
      for (const nm of names) best = Math.min(best, nm === f ? 0 : nm.startsWith(f) ? 1 : (" " + nm).includes(" " + f) ? 2 : nm.replace(/ /g, "").includes(fc) ? 3 : 9);
      if (best < 9) out.push([best, -MAP.P.lv[l], l]);
    });
    return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 8).map(o => o[2]);
  };
  const show = open => {
    ul.hidden = !open; inp.setAttribute("aria-expanded", open);
    if (!open) { inp.removeAttribute("aria-activedescendant"); return; }
    ul.innerHTML = res.length ? res.map((l, j) => `<li role="option" id="mOpt${j}" data-loc="${l}" aria-selected="${j === act}"><span>${esc(mapPlaceName(l))}</span><small>${fmtInt(MAP.P.lv[l])} votes</small></li>`).join("")
      : `<li class="none" role="option" aria-disabled="true">No place by that name</li>`;
    if (act >= 0) { inp.setAttribute("aria-activedescendant", "mOpt" + act); ul.children[act]?.scrollIntoView({ block: "nearest" }); } else inp.removeAttribute("aria-activedescendant");
  };
  const choose = l => { show(false); mapSelect(l, false); };
  inp.addEventListener("input", () => { if (!boxes) return; if (!MB) MB = boxes; if (!MAP.P) mapPrep(); res = find(inp.value); act = res.length ? 0 : -1; show(!!inp.value.trim()); });
  inp.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (!res.length) return; e.preventDefault(); act = (act + (e.key === "ArrowDown" ? 1 : res.length - 1)) % res.length; show(true); }
    else if (e.key === "Enter") { if (!ul.hidden && act >= 0) { e.preventDefault(); choose(res[act]); } }
    else if (e.key === "Escape") { if (!ul.hidden) show(false); else if (MAP.sel >= 0) mapClearSel(); }
  });
  inp.addEventListener("blur", () => setTimeout(() => show(false), 150));
  ul.addEventListener("mousedown", e => e.preventDefault());
  ul.addEventListener("click", e => { const li = e.target.closest("li[data-loc]"); if (li) choose(+li.dataset.loc); });
  $("#mClear").addEventListener("click", () => { mapClearSel(); inp.focus(); });
  /* redraw on resize, theme change, web-font arrival and once the translation is in */
  new ResizeObserver(() => mapRequest()).observe(MAP.frame);
  const recolor = () => { MAP.col = null; mapRequest(); };
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", recolor);
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  document.fonts?.ready.then(() => { mapTW.clear(); mapRequest(); });
  I18N.ready.then(() => { mapTW.clear(); mapRequest(); });
}

/* ---------- past vote and flows ---------- */
const fs = { pair: null };
function renderPast() {
  const P = core.past;
  $("#pTitle").textContent = P.title; $("#pDek").textContent = P.dek;
  if (flows) {
    if (!fs.pair) fs.pair = flows.pairs[flows.pairs.length - 1].id;
    const c = $("#fControls"); c.innerHTML = "";
    segmented(c, "Elections", flows.pairs.map(p => ({ id: p.id, label: p.label })), fs.pair, v => { fs.pair = v; renderPast(); });
    drawSankey($("#flows"), flows.pairs.find(p => p.id === fs.pair));
    $("#flowSource").textContent = flows.source;
  }
  const rows = P.rows.map(r => ({ label: r.label, sub: r.sub, v: r.U, kind: r.kind || "trait", group: r.group, highlight: !!r.highlight, tipHtml: `<b>${pct(r.U, 1)}</b> of the information about the bloc<br>${esc(r.label)}${r.note ? "<br>" + esc(r.note) : ""}` }));
  rankChart($("#pastRank"), rows);
  $("#pastSource").textContent = P.source;
}
const nodeColor = b => b === "abstain" ? "var(--b-other)" : (BLOC[b] || BLOC.other).c;
function drawSankey(el, F) {
  const nodesL = F.from, nodesR = F.to, M = F.matrix;
  const W = el.clientWidth || 520, H = Math.max(360, 30 * Math.max(nodesL.length, nodesR.length)), gap = 5;
  const fpx = W < 480 ? 11 : 12.5, maxCh = W < 480 ? 9 : 40;
  const lab = n => I18N.t(n.label), short = n => { const L = lab(n); return L.length > maxCh ? L.slice(0, maxCh - 1) + "…" : L; };
  /* in Hebrew the diagram mirrors (2022 at the reading start, on the right); SVG text inherits the page direction,
     so with x mirrored the same text-anchor keywords stay right */
  const X = v => (I18N.rtl ? W - v : v);
  const meas = document.createElement("canvas").getContext("2d"); meas.font = `${fpx}px ${uiFont()}`;
  const tw = n => meas.measureText(`${short(n)} 00%`).width;
  const padL = 22 + Math.max(...nodesL.map(tw)), padR = 22 + Math.max(...nodesR.map(tw));
  const totL = nodesL.map((_, i) => M[i].reduce((a, b) => a + b, 0)), totR = nodesR.map((_, j) => M.reduce((a, r) => a + r[j], 0));
  const sum = totL.reduce((a, b) => a + b, 0);
  const avail = H - gap * (Math.max(nodesL.length, nodesR.length) - 1);
  const k = avail / sum;
  let y = 0; const yL = totL.map(t => { const y0 = y; y += t * k + gap; return y0; });
  y = 0; const yR = totR.map(t => { const y0 = y; y += t * k + gap; return y0; });
  const offL = yL.slice(), offR = yR.slice();
  const x0 = padL, x1 = W - padR;
  let paths = "";
  const links = [];
  M.forEach((row, i) => row.forEach((v, j) => { if (v > 0) links.push({ i, j, v }); }));
  links.sort((a, b) => b.v - a.v);
  for (const L of links) {
    const h = L.v * k; if (h < 0.4) continue;
    const ya = offL[L.i], yb = offR[L.j]; offL[L.i] += h; offR[L.j] += h;
    const cx = (x0 + x1) / 2;
    const t = tipId(`<b>${pct(L.v / totL[L.i], 0)}</b> of ${esc(nodesL[L.i].label)} → ${esc(nodesR[L.j].label)}<br>≈ ${fmtInt(L.v)} voters`);
    const src = nodesL[L.i].bloc, dst = nodesR[L.j].bloc;
    paths += `<path d="M${X(x0)},${ya + h / 2} C${X(cx)},${ya + h / 2} ${X(cx)},${yb + h / 2} ${X(x1)},${yb + h / 2}" style="stroke:${nodeColor(src === "abstain" ? dst : src)};stroke-opacity:${src === "abstain" ? .28 : .42};stroke-width:${h.toFixed(2)}px;fill:none" data-tip="${t}"/>`;
  }
  const node = (x, y0, h, n, right) => `<rect x="${X(right ? x : x - 10) - (I18N.rtl ? 10 : 0)}" y="${y0}" width="10" height="${Math.max(1.5, h)}" rx="2" style="fill:${nodeColor(n.bloc)}"/>`;
  /* labels at node centres, pushed apart where small nodes crowd together */
  const labels = (ys, tots, nodes, right) => {
    const items = nodes.map((n, i) => ({ n, c: ys[i] + (tots[i] * k) / 2, y: ys[i] + (tots[i] * k) / 2, share: tots[i] / sum }));
    for (let it = 0; it < 80; it++) {
      let moved = false;
      for (let i = 1; i < items.length; i++) { const d = items[i].y - items[i - 1].y; if (d < 14) { const sft = (14 - d) / 2; items[i - 1].y -= sft; items[i].y += sft; moved = true; } }
      if (items[0].y < 7) { const sft = 7 - items[0].y; items.forEach(t => t.y += sft); }
      const last = items[items.length - 1]; if (last.y > H - 4) { const sft = last.y - H + 4; items.forEach(t => t.y -= sft); }
      if (!moved) break;
    }
    const x = right ? x1 : x0;
    return items.map(t => {
      const tx = right ? x + 18 : x - 18, moved = Math.abs(t.y - t.c) > 2.5;
      return (moved ? `<path d="M${X(right ? x + 11 : x - 11)},${t.c} L${X(right ? x + 16 : x - 16)},${t.y}" style="stroke:var(--ink2);stroke-width:1;fill:none"/>` : "") +
        `<text x="${X(tx)}" y="${t.y + 4}" text-anchor="${right ? "start" : "end"}" style="font-size:${fpx}px;fill:var(--ink)">${esc(short(t.n))}<title>${esc(lab(t.n))}</title> <tspan style="fill:var(--ink2)">${pct(t.share)}</tspan></text>`;
    }).join("");
  };
  el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vote flows">${paths}${nodesL.map((n, i) => node(x0, yL[i], totL[i] * k, n, false)).join("")}${nodesR.map((n, j) => node(x1, yR[j], totR[j] * k, n, true)).join("")}${labels(yL, totL, nodesL, false)}${labels(yR, totR, nodesR, true)}</svg>`;
}


/* ---------- method & footer ---------- */
function renderMethod() {
  $("#methodText").innerHTML = core.method.map(m => `<div><h3>${esc(m.title)}</h3>${m.paras.map(p => `<p class="small">${esc(p)}</p>`).join("")}</div>`).join("");
  $("#footer").innerHTML = `<p class="small">${core.credits.map(c => c.url ? `<a href="${esc(c.url)}">${esc(c.name)}</a> — ${esc(c.what)}` : `${esc(c.name)} — ${esc(c.what)}`).join(" · ")}</p><p class="tiny">Built ${esc(core.generated)}. Numbers are estimates with stated uncertainty; see "?" for definitions.</p>`;
}

/* ---------- glossary dialog ---------- */
const dlg = $("#glossary");
$("#helpBtn").addEventListener("click", () => { dlg.showModal(); });
$("#glClose").addEventListener("click", () => dlg.close());
dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });
/* In Hebrew the glossary body comes from i18n/glossary.he.html (same section ids, same formulas). */
async function localizeGlossary() {
  try {
    const r = await fetch(withV(`i18n/glossary.${I18N.lang}.html`));
    if (!r.ok) return;
    const tpl = document.createElement("template");
    tpl.innerHTML = await r.text();
    const title = tpl.content.querySelector("[data-gl-title]");
    if (title) { $("#glTitle").innerHTML = title.innerHTML; title.remove(); }
    const body = dlg.querySelector(".gl-body"), toc = $("#glToc");
    body.replaceChildren(toc, tpl.content);
  } catch (e) { console.warn("Glossary translation not loaded", e); }
}
/* contents: each section's term (its heading up to a colon or bracket), numbered; open on wide screens, folded on phones */
const glNarrow = matchMedia("(max-width: 560px), (max-height: 560px)");
const buildGlossaryToc = () => {
  const secs = [...dlg.querySelectorAll(".gl-body section")], n = secs.length;
  const term = s => s.querySelector("h3").textContent.split(/:\s|\s\(/)[0].trim();
  $("#glToc").innerHTML = `<details${glNarrow.matches ? "" : " open"}><summary><span class="gl-toc-h" id="glTocH">${I18N.pick("Contents", "תוכן")}</span>`
    + `<span class="gl-toc-n">${I18N.pick(`${n} terms`, `${n} מונחים`)}</span><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary>`
    + `<ol>${secs.map((s, i) => `<li><a href="#${s.id}"><span class="gl-toc-i">${i + 1}</span><span class="gl-toc-t">${esc(term(s))}</span></a></li>`).join("")}</ol></details>`;
};
glNarrow.addEventListener("change", e => { const d = $("#glToc details"); if (d) d.open = !e.matches; });
$("#glToc").addEventListener("click", e => {
  const a = e.target.closest("a"); if (!a) return;
  e.preventDefault();
  const sec = dlg.querySelector(a.getAttribute("href")); if (!sec) return;
  if (glNarrow.matches) a.closest("details").open = false;   // fold first, so the scroll lands where the section now is
  sec.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  const h = sec.querySelector("h3"); h.tabIndex = -1; h.focus({ preventScroll: true });
});
/* sections scroll to just under the sticky header, however many lines its title takes */
new ResizeObserver(() => { const h = dlg.querySelector(".gl-head").offsetHeight; if (h) dlg.style.setProperty("--gl-head", h + "px"); }).observe(dlg.querySelector(".gl-head"));
function renderTex() {
  if (!window.katex) return;
  for (const el of document.querySelectorAll("[data-tex]")) {
    try { katex.render(el.dataset.tex, el, { throwOnError: false, displayMode: el.hasAttribute("data-display") }); } catch (e) { el.textContent = el.dataset.tex; }
  }
}

/* ---------- loading ---------- */
async function getJSON(path) { const r = await fetch(withV(path)); if (!r.ok) throw new Error(path + " " + r.status); return r.json(); }
async function loadMicro(id) {
  if (micro[id]) return micro[id];
  const E = core.explorer.datasets.find(d => d.id === id);
  const raw = await getJSON(E.file);
  const D = { n: raw.n, unit: E.unit, cats: raw.cats, cols: {}, vote: {}, voteCats: {}, Y: {} };
  for (const t in raw.cols) D.cols[t] = Int8Array.from(raw.cols[t]);
  if (E.unit === "box") {
    /* rows are groups of identical neighbourhoods; derive every outcome from list counts */
    const n = raw.n, K = raw.partyIds.length, P = Float64Array.from(raw.party);
    const BL = ["netanyahu", "change", "arab", "middle", "other"], bi = raw.partyBloc.map(b => BL.indexOf(b));
    const Yb = new Float64Array(n * 5), Yn = new Float64Array(n * 2), Yt = new Float64Array(n * 2), Yf = new Float64Array(n * 6);
    for (let i = 0; i < n; i++) {
      let tot = 0;
      for (let k = 0; k < K; k++) { const y = P[i * K + k]; Yb[i * 5 + bi[k]] += y; tot += y; }
      Yn[i * 2] = Yb[i * 5]; Yn[i * 2 + 1] = tot - Yb[i * 5];
      Yt[i * 2] = tot + raw.votedOther[i]; Yt[i * 2 + 1] = raw.abstain[i];
      for (let j = 0; j < 5; j++) Yf[i * 6 + j] = Yb[i * 5 + j];
      Yf[i * 6 + 5] = raw.abstain[i];
    }
    D.Y = { party: P, bloc: Yb, netanyahu: Yn, turnout: Yt, full: Yf };
    D.voteCats = { party: raw.partyIds, bloc: BL, netanyahu: ["netanyahu", "rest"], turnout: ["voted", "abstain"], full: [...BL, "abstain"] };
  } else {
    D.w = Float64Array.from(raw.w);
    for (const o in raw.vote) D.vote[o] = Int8Array.from(raw.vote[o]);
    D.voteCats = raw.voteCats;
  }
  return (micro[id] = D);
}
/* ---------- sideways-scroll cues: fade the edge that still has content (formulas in the help window, option rows on phones) ---------- */
const CUE_SEL = ".gl-body .eq, .gl-body :not(.katex-display)>.katex, .controls .seg";
/* a help-window formula a little too wide for the column is set slightly smaller; one much too wide scrolls sideways.
   KaTeX boxes stick out a pixel or two, so small overhangs count as fitting. */
function fitFormula(el) {
  if (!el.clientWidth) return;                          // help window closed
  if (el.classList.contains("eq")) {
    el.style.fontSize = "";
    const r = el.scrollWidth / el.clientWidth;
    if (r > 1.004 && r < 1.15) el.style.fontSize = (parseFloat(getComputedStyle(el).fontSize) / r * 0.985).toFixed(2) + "px";
  }
  el.classList.toggle("scrolls", el.scrollWidth - el.clientWidth > 3);
}
function scrollCue(el) {
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 3) { el.classList.remove("fadeL", "fadeR"); return; }
  const x = Math.abs(el.scrollLeft), rtl = getComputedStyle(el).direction === "rtl";
  const atStart = x > 1, atEnd = x < max - 1;           // "more before" / "more after"
  el.classList.toggle(rtl ? "fadeR" : "fadeL", atStart);
  el.classList.toggle(rtl ? "fadeL" : "fadeR", atEnd);
}
let cueRaf = 0;
function scrollCues() {
  cancelAnimationFrame(cueRaf);
  cueRaf = requestAnimationFrame(() => document.querySelectorAll(CUE_SEL).forEach(el => { if (el.closest(".gl-body")) fitFormula(el); scrollCue(el); }));
}
document.addEventListener("scroll", e => { if (e.target.matches?.(CUE_SEL)) scrollCue(e.target); }, true);
addEventListener("resize", scrollCues);
new MutationObserver(scrollCues).observe(document.body, { childList: true, subtree: true });
new MutationObserver(scrollCues).observe(document.getElementById("glossary"), { attributes: true, attributeFilter: ["open"] });
document.fonts?.ready.then(scrollCues);

async function boot() {
  await I18N.ready;
  if (I18N.lang !== "en") await localizeGlossary();
  buildGlossaryToc();
  renderTex();
  /* one renderer that fails must not blank the tabs drawn after it; each is called through an arrow, so even a renderer
     that no longer exists fails inside safe() */
  const safe = (...fns) => { for (const f of fns) { try { f(); } catch (e) { console.error(e); } } };
  try {
    core = I18N.lang === "en" ? await getJSON("data/core.json") : await getJSON(`data/core.${I18N.lang}.json`).catch(() => getJSON("data/core.json"));
    safe(() => renderHero(), () => renderMethod());
    [hist, deciles] = await Promise.all([getJSON("data/hist.json"), getJSON("data/deciles.json")]);
    safe(() => renderQuestions(), () => renderGroups(), () => renderDeciles(), () => renderTurnout());
    flows = await getJSON("data/flows.json").catch(() => null);
    safe(() => renderPast());
    boxes = await getJSON("data/boxes.json");
    safe(() => renderMap());
    /* the rows behind the hero's Advanced mode and its trait breakdowns: fetched now, used when asked for */
    loadMicro(dsFor(st.lens).id).catch(e => console.error(e));
  } catch (e) {
    console.error(e);
    $("#headline").textContent = "Some data could not be loaded.";
  }
}
/* ---------- tabs: one section at a time, routed by the #hash ---------- */
const root = document.documentElement, hdr = $("header.top"), tablist = $("#tabs");
const tabEls = [...tablist.querySelectorAll("[role=tab]")];
const TABS = tabEls.map(a => a.getAttribute("aria-controls"));
const baseTitle = document.title;
let curTab = null;
for (const id of TABS) { const s = document.getElementById(id); s.setAttribute("role", "tabpanel"); s.setAttribute("aria-labelledby", "tab-" + id); }
/* "#map" opens the map tab; an old anchor inside a section opens that section's tab and scrolls to it */
function resolveHash(h) {
  let id = String(h || "").replace(/^#/, "");
  try { id = decodeURIComponent(id); } catch (e) { /* keep it as it is */ }
  if (!id || id === "top") return { tab: TABS[0] };
  if (/^ex[A-Z]/.test(id)) id = "explore";   // anchors of the old Explorer tab: its tools are now the main chart's Advanced mode
  if (TABS.includes(id)) return { tab: id };
  const el = document.getElementById(id), sec = el?.closest("main > section");
  if (sec && TABS.includes(sec.id)) return { tab: sec.id, el };
  if (el?.closest("dialog")) return { tab: curTab || TABS[0], dlgEl: el };
  return { tab: TABS[0] };
}
/* charts that measure their container are drawn again once their tab is visible */
function redrawTab(id) {
  if (swipedIn === id) { swipedIn = null; return; }
  if (id === "answer" && core) renderHero();   // its axis leaves room, in pixels, for the value after the longest bar
  else if (id === "map" && boxes) drawMap();
  else if (id === "turnout" && deciles && core) renderTurnout();
  else if (id === "past" && flows && fs.pair) drawSankey($("#flows"), flows.pairs.find(p => p.id === fs.pair));
}
function centerTab(smooth) {
  const a = tabEls[TABS.indexOf(curTab)]; if (!a) return;
  const r = a.getBoundingClientRect(), c = tablist.getBoundingClientRect();
  const dx = r.left + r.width / 2 - (c.left + c.width / 2);
  if (Math.abs(dx) > 1) tablist.scrollBy({ left: dx, behavior: smooth ? "smooth" : "instant" });
}
function updateFades() {
  const x = Math.abs(tablist.scrollLeft), max = tablist.scrollWidth - tablist.clientWidth;
  tablist.classList.toggle("fade-s", x > 2);
  tablist.classList.toggle("fade-e", max - x > 2);
}
const tabName = i => tabEls[i].textContent.trim();
function setTitle() {
  const T = s => (window.I18N ? I18N.t(s) : s);
  document.title = curTab === TABS[0] ? T(baseTitle) : `${T(tabName(TABS.indexOf(curTab)))} · ${T(baseTitle)}`;
}
function updatePager() {
  const i = TABS.indexOf(curTab), last = i === TABS.length - 1;
  const set = (a, j, kicker) => {
    a.hidden = j < 0;
    if (j < 0) return;
    a.setAttribute("href", "#" + TABS[j]);
    a.querySelector(".pg-t").textContent = tabName(j);
    const k = a.querySelector(".pg-kt");
    if (k && k.dataset.k !== kicker) { k.dataset.k = kicker; k.textContent = kicker; }
  };
  set($("#pgPrev"), i - 1);
  set($("#pgNext"), last ? 0 : i + 1, last ? "Back to the start" : "Next");
  $("#pager").classList.toggle("alt", document.getElementById(curTab).classList.contains("alt"));
}
/* showTab is the one place a tab becomes visible; it also fires a "tabchange" event on document */
let swipedIn = null;   // the tab a swipe has just pulled in: already on screen, charts drawn, so no fade-in or redraw
function showTab(id) {
  if (!TABS.includes(id)) id = TABS[0];
  const changed = id !== curTab;
  curTab = id;
  root.classList.toggle("swiped", swipedIn === id);
  root.dataset.tab = id;
  tabEls.forEach((a, i) => { const on = TABS[i] === id; a.setAttribute("aria-selected", String(on)); a.tabIndex = on ? 0 : -1; });
  updatePager(); setTitle();
  tip.style.opacity = 0;
  if (changed) { redrawTab(id); document.dispatchEvent(new CustomEvent("tabchange", { detail: { tab: id } })); }
  centerTab(true);
}
function go(hash, { push = true, focus = false } = {}) {
  const { tab, el, dlgEl } = resolveHash(hash);
  if (dlgEl) { if (!dlg.open) dlg.showModal(); dlgEl.scrollIntoView({ block: "start" }); return; }
  const same = tab === curTab;
  const url = "#" + (el ? el.id : tab);
  if (push && location.hash !== url) {
    history.replaceState({ ...(history.state || {}), y: scrollY }, "");
    history.pushState({ y: 0 }, "", url);
  }
  showTab(tab);
  hdr.classList.remove("tuck");
  if (el?.id === "explore") openAdvanced();
  if (el) el.scrollIntoView({ block: "start" });
  else scrollTo({ top: 0, behavior: same ? "smooth" : "instant" });
  if (focus) { const s = document.getElementById(tab); s.tabIndex = -1; s.focus({ preventScroll: true }); }
}
function onRoute(e) {
  const { tab, el, dlgEl } = resolveHash(location.hash);
  if (dlgEl) { if (!dlg.open) dlg.showModal(); dlgEl.scrollIntoView({ block: "start" }); return; }
  const changed = tab !== curTab;
  showTab(tab);
  if (el?.id === "explore") openAdvanced();
  const y = e.state?.y;
  if (Number.isFinite(y)) scrollTo({ top: y, behavior: "instant" });
  else if (el) el.scrollIntoView({ block: "start" });
  else if (changed) scrollTo({ top: 0, behavior: "instant" });
}
addEventListener("popstate", onRoute);
addEventListener("hashchange", () => { const r = resolveHash(location.hash); if (r.tab !== curTab || r.el?.id === "explore") onRoute({}); });
/* in-page links (tabs, contents cards, previous/next, old anchors) switch tabs without reloading */
document.addEventListener("click", e => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[href^="#"]'); if (!a) return;
  const h = a.getAttribute("href"); if (h === "#") return;
  e.preventDefault();
  go(h, { focus: !a.closest("#tabs") });
});
/* keyboard: arrows move between tabs (mirrored right to left), Home and End jump, Space opens */
tablist.addEventListener("keydown", e => {
  const i = tabEls.indexOf(document.activeElement); if (i < 0) return;
  const rtl = getComputedStyle(tablist).direction === "rtl", k = e.key;
  if (k === " ") { e.preventDefault(); go("#" + TABS[i]); return; }
  let j = k === "ArrowRight" ? (rtl ? i - 1 : i + 1) : k === "ArrowLeft" ? (rtl ? i + 1 : i - 1) : k === "Home" ? 0 : k === "End" ? tabEls.length - 1 : null;
  if (j == null) return;
  e.preventDefault();
  j = (j + tabEls.length) % tabEls.length;
  tabEls[j].focus();
  go("#" + TABS[j]);
});
tablist.addEventListener("scroll", updateFades, { passive: true });
new ResizeObserver(() => { root.style.setProperty("--hdr", hdr.offsetHeight + "px"); updateFades(); }).observe(hdr);
/* phones: the brand bar slides away while scrolling down and comes back on the way up; the tabs stay */
const narrow = matchMedia("(max-width: 760px)");
let lastY = scrollY;
addEventListener("scroll", () => {
  const y = scrollY, dy = y - lastY;
  if (Math.abs(dy) < 8) return;
  lastY = y;
  hdr.classList.toggle("tuck", narrow.matches && dy > 0 && y > hdr.offsetHeight + 60 && !hdr.contains(document.activeElement));
}, { passive: true });
/* ---------- touch: a sideways swipe on a tab's content opens the next or previous tab ----------
   Touch only; a mouse or trackpad drag does nothing. The browser keeps vertical scrolling and pinch-zoom (main has
   touch-action: pan-y pinch-zoom); a gesture becomes a swipe once it has moved 10px clearly sideways. The content follows
   the finger; past a quarter of the width, or flicked, it slides out and the new tab slides in from the side it comes
   from (through go(), like a tab tap); otherwise it springs back. In reading order the next tab lies after the current
   one: to the right in English, to the left in Hebrew, so a swipe pulls it in. At either end the content only gives a
   little. Swipes never start on things that move sideways themselves: the map, option rows, tables, fields, scrollers. */
const swipeEl = $("main");
const NO_SWIPE = ".mapframe, .mapfind, .controls .seg, .scroll, input, select, textarea, [contenteditable], [role=slider], [role=listbox]";
const swipeOK = t => {
  if (!(t instanceof Element) || t.closest(NO_SWIPE)) return false;
  for (let el = t; el && el !== swipeEl; el = el.parentElement)
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return false;
  return true;
};
const swipeCurve = "cubic-bezier(.22,.7,.25,1)", motionOK = () => !matchMedia("(prefers-reduced-motion: reduce)").matches;
let sw = null, swipeBusy = false;
/* While a swipe drags, main always carries a transform, which makes it the containing block of the neighbouring tab laid
   beside it (.peek): the finger pulls the real next page in, and at the end that page is exactly where the new tab will be */
function swipeShift(x, ms = 0) {
  swipeEl.style.transition = ms ? `transform ${ms}ms ${swipeCurve}` : "none";
  swipeEl.style.transform = `translate3d(${x}px,0,0)`;
}
/* the tab a swipe of dx pixels pulls in, or -1 at the ends */
function swipeTarget(dx, rtl) {
  const j = TABS.indexOf(curTab) + ((dx < 0) !== rtl ? 1 : -1);
  return j >= 0 && j < TABS.length ? j : -1;
}
let peekEl = null;
function dropPeek() {
  if (!peekEl) return;
  peekEl.classList.remove("peek");
  for (const k of ["left", "top", "width"]) peekEl.style.removeProperty(k);
  peekEl = null;
}
function swipeClear() { dropPeek(); swipeEl.style.transition = swipeEl.style.transform = swipeEl.style.willChange = ""; }
/* lay tab j beside the current one, on the side the finger uncovers, with its top where the tab's top sits when the page
   is scrolled to the top (where go() will leave it); its charts are drawn now, at this width */
function setPeek(j, dx) {
  const el = j >= 0 ? document.getElementById(TABS[j]) : null;
  if (el === peekEl) return;
  dropPeek();
  if (!el) return;
  const cur = document.getElementById(curTab), cr = cur.getBoundingClientRect(), mr = swipeEl.getBoundingClientRect();
  const side = dx < 0 ? 1 : -1;   // dragging left uncovers the right
  el.classList.add("peek");
  el.style.left = cr.left - mr.left + side * swipeEl.clientWidth + "px";
  el.style.top = cr.top + scrollY - mr.top + "px";
  el.style.width = cr.width + "px";
  peekEl = el;
  redrawTab(TABS[j]);
}
swipeEl.addEventListener("pointerdown", e => {
  if (e.pointerType !== "touch") return;
  if (!e.isPrimary) { if (sw?.on) { swipeShift(0, 200); setTimeout(swipeClear, 220); } sw = null; return; }   // a second finger: a pinch
  if (swipeBusy || e.clientX < 16 || e.clientX > innerWidth - 16 || !swipeOK(e.target)) { sw = null; return; }   // the edges belong to the system's back gesture
  sw = { id: e.pointerId, x0: e.clientX, y0: e.clientY, on: false, rtl: getComputedStyle(swipeEl).direction === "rtl", pts: [[e.timeStamp, e.clientX]] };
});
swipeEl.addEventListener("pointermove", e => {
  if (!sw || e.pointerId !== sw.id) return;
  const dx = e.clientX - sw.x0, dy = e.clientY - sw.y0;
  if (!sw.on) {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
    if (Math.abs(dx) <= 1.5 * Math.abs(dy)) { sw = null; return; }   // a vertical gesture: the page scrolls as usual
    sw.on = true; swipeEl.style.willChange = "transform"; tip.style.opacity = 0;
    sw.x0 += Math.sign(dx) * 10;   // start following from here, so the page does not jump by the 10px it took to decide
  }
  const d = e.clientX - sw.x0;
  sw.pts.push([e.timeStamp, e.clientX]); if (sw.pts.length > 6) sw.pts.shift();
  const j = swipeTarget(d, sw.rtl);
  swipeShift(0);   // the transform first: it makes main the frame the neighbour is placed in
  setPeek(d ? j : -1, d);
  /* towards a tab the page follows the finger with the next one beside it; past either end it gives a little and stops */
  swipeShift(j >= 0 ? d : Math.sign(d) * 56 * (1 - Math.exp(-Math.abs(d) / 140)));
});
function swipeEnd(e) {
  if (!sw || e.pointerId !== sw.id) return;
  const g = sw; sw = null;
  if (!g.on) return;
  const dx = e.clientX - g.x0, W = swipeEl.clientWidth, j = e.type === "pointerup" ? swipeTarget(dx, g.rtl) : -1;
  const [t0, x0] = g.pts[0], v = (e.clientX - x0) / Math.max(1, e.timeStamp - t0);   // px per ms over the last few moves
  const flick = Math.abs(v) > 0.45 && Math.sign(v) === Math.sign(dx) && Math.abs(dx) > 30;
  const motion = motionOK();
  if (j < 0 || !peekEl || !(Math.abs(dx) > W * 0.25 || flick)) {   // not far enough: spring back
    swipeShift(0, motion ? 220 : 0); setTimeout(swipeClear, motion ? 240 : 0); return;
  }
  /* carry on until the neighbour fills the screen, then make it the tab: it is already drawn and in place */
  swipeBusy = true;
  const ms = motion ? Math.round(Math.max(120, Math.min(260, (W - Math.abs(dx)) / W * 300))) : 0;
  swipeShift(Math.sign(dx) * W, ms);
  setTimeout(() => {
    swipedIn = TABS[j];
    go("#" + TABS[j]);
    swipeClear();
    swipedIn = null;
    swipeBusy = false;
  }, ms + 20);
}
swipeEl.addEventListener("pointerup", swipeEnd);
swipeEl.addEventListener("pointercancel", swipeEnd);
/* language switch */
for (const b of document.querySelectorAll(".langs [data-lang]")) {
  b.setAttribute("aria-pressed", String(b.dataset.lang === (window.I18N?.lang || "en")));
  b.addEventListener("click", () => window.I18N?.setLang(b.dataset.lang));
}
window.I18N?.ready?.then(() => { setTitle(); updatePager(); });
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
const firstRoute = resolveHash(location.hash);
showTab(firstRoute.tab);
if (firstRoute.el?.id === "explore") openAdvanced();
centerTab(false); updateFades();
if (firstRoute.dlgEl) { dlg.showModal(); firstRoute.dlgEl.scrollIntoView({ block: "start" }); }

let mapTimer = 0, roWidth = 0;
const ro = new ResizeObserver(() => { clearTimeout(mapTimer); mapTimer = setTimeout(() => { const w = document.body.clientWidth; if (w === roWidth) return; roWidth = w; redrawTab(curTab); }, 150); });
ro.observe(document.body);
/* an anchor in the first address is scrolled to once the data and the web fonts are in, so the layout above it has settled */
boot().then(() => document.fonts?.ready).then(() => {
  if (firstRoute.el && curTab === firstRoute.tab) firstRoute.el.scrollIntoView({ block: "start" });
  /* a help-window section: since the first scroll the glossary has been translated, given its contents and typeset, so find it again by id */
  if (firstRoute.dlgEl && dlg.open) document.getElementById(firstRoute.dlgEl.id)?.scrollIntoView({ block: "start" });
});
}
