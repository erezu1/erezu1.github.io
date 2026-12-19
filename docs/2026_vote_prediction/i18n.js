/* Language and translation. English is the source language: index.html and app.js are written in English,
   and in Hebrew this file swaps the text for the Hebrew in i18n/he.json as it lands in the page.

   i18n/he.json has three parts:
     text      exact text -> Hebrew                         "Turnout": "שיעור ההצבעה"
     html      exact inner HTML of an element -> Hebrew HTML, for sentences with inline markup
     patterns  [English, Hebrew] templates with {name} slots: ["peak {p} · decile {k}", "שיא {p} · עשירון {k}"].
               A slot matches any text; what it matched is translated in turn before it is put back.
   Keys are compared after trimming and collapsing runs of white space. Text inside script, style, code, KaTeX
   and [data-i18n-skip] is left alone. Canvas text never reaches the page, so code that draws text uses I18N.t().

   I18N.lang          "en" or "he", fixed for the page's life (switching reloads the page)
   I18N.t(s, vars)    translate a string or template key, then fill {slots} from vars
   I18N.pick(en, he)  the Hebrew value in Hebrew when there is one, else the English
   I18N.setLang(l)    remember the choice and reload in that language (keeps the #hash)
   I18N.ready         a promise that settles once the dictionary is in and the page has been translated
   I18N.report()      English text met on the page with no translation, most frequent first (for checking)
*/
(function () {
  "use strict";
  const LANGS = { en: "ltr", he: "rtl" };
  let stored = null;
  try { stored = localStorage.getItem("lang"); } catch (e) { /* storage blocked */ }
  const asked = new URLSearchParams(location.search).get("lang");
  const lang = LANGS[asked] ? asked : LANGS[stored] ? stored : "he";   // Hebrew unless asked or remembered
  const root = document.documentElement;
  root.lang = lang;
  root.dir = LANGS[lang];

  const SKIP = "script,style,noscript,code,pre,.katex,[data-tex],[data-i18n-skip]";
  const ATTRS = ["title", "aria-label", "placeholder", "alt"];
  const LATIN = /[A-Za-z]/;
  const norm = s => String(s).replace(/\s+/g, " ").trim();

  const text = new Map(), html = new Map(), memo = new Map();
  let pats = [], loaded = false;
  const missText = new Map(), missHtml = new Map();
  const seen = new WeakMap();   // text node -> the value this file last gave it

  function compile([en, he]) {
    const names = [];
    const parts = norm(en).split(/(\{[A-Za-z0-9_]+\})/);
    const src = parts.map(p => {
      const m = /^\{([A-Za-z0-9_]+)\}$/.exec(p);
      if (m) { names.push(m[1]); return "([\\s\\S]+?)"; }
      return p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).join("");
    const lits = parts.filter(p => !/^\{[A-Za-z0-9_]+\}$/.test(p));
    return {
      re: new RegExp("^" + src + "$"), names, he, isHtml: /<[a-z]/i.test(en),
      pre: /^\{/.test(parts[0] || "") ? "" : parts[0] || "",
      suf: /^\{/.test(parts[parts.length - 1] || "") ? "" : parts[parts.length - 1] || "",
      weight: lits.join("").length,
    };
  }
  // A slot that is still English words after lookup means the pattern caught a sentence it was not written for:
  // give up on it (null), so the next pattern can try. Single names (INES, votes26.com) pass through as they are.
  function fill(p, m, depth) {
    let out = p.he;
    for (let i = 0; i < p.names.length; i++) {
      const g = m[i + 1];
      const tr = LATIN.test(g) ? lookup(norm(g), depth + 1) : null;
      if (tr == null && (g.match(/[A-Za-z]{2,}/g) || []).length >= 2 && englishLeft(g)) return null;
      out = out.split("{" + p.names[i] + "}").join(tr == null ? g : tr);
    }
    return out;
  }
  function matchPattern(s, wantHtml, depth) {
    for (const p of pats) {
      if (p.isHtml !== wantHtml) continue;
      if (!s.startsWith(p.pre) || !s.endsWith(p.suf)) continue;
      const m = p.re.exec(s);
      const out = m ? fill(p, m, depth) : null;
      if (out != null) return out;
    }
    return null;
  }
  /* s is already normalised. Returns the Hebrew, or null when there is none. */
  function lookup(s, depth = 0) {
    if (!s || !LATIN.test(s)) return s;
    if (memo.has(s)) return memo.get(s);
    let out = text.has(s) ? text.get(s) : null;
    if (out == null) {   // the same label lower-cased mid-sentence, or capitalised at a sentence start
      const alt = s[0] === s[0].toLowerCase() ? s[0].toUpperCase() + s.slice(1) : s[0].toLowerCase() + s.slice(1);
      if (alt !== s && text.has(alt)) out = text.get(alt);
    }
    if (out == null && depth < 4 && /:$/.test(s)) { const b = lookup(s.slice(0, -1).trim(), depth + 1); if (b != null) out = b + ":"; }
    if (out == null && depth < 4) out = matchPattern(s, false, depth);
    if (depth === 0) memo.set(s, out);
    return out;
  }
  const miss = (map, s) => map.set(s, (map.get(s) || 0) + 1);
  const skipped = el => !el || (el.closest && el.closest(SKIP));

  // Text with Hebrew in it is either an English template holding Hebrew names (a pattern translates it) or
  // Hebrew already, perhaps with Latin terms such as INES (no entry matches, and it is left as it is).
  // Only text that is still mostly English counts as missing.
  const englishLeft = v => { const lat = (v.match(/[A-Za-z]/g) || []).length, heb = (v.match(/[\u05D0-\u05EA]/g) || []).length;
    return lat > heb * 0.5; };
  // In right-to-left text an en dash splits a number range, so "3–21%" would show as "21%–3" (and "1990–2001" as
  // "2001–1990"). Wrapping each range in a left-to-right isolate keeps it in reading order.
  const RANGE = /(?<![\d.,₪\u2066])₪?\d[\d.,]*%?\s?[–—]\s?₪?\d[\d.,]*%?/g;
  function isoRanges(node) {
    const v = node.nodeValue;
    if (!v || !/\d%?\s?[–—]\s?₪?\d/.test(v)) return;
    const nv = v.replace(RANGE, r => "\u2066" + r + "\u2069");
    if (nv !== v) { node.nodeValue = nv; seen.set(node, nv); }
  }
  function doText(node) {
    translateText(node);
    if (LANGS[lang] === "rtl") isoRanges(node);
  }
  function translateText(node) {
    const v = node.nodeValue;
    if (!v || !LATIN.test(v) || seen.get(node) === v) return;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(v);
    const s = norm(m[2]);
    const tr = lookup(s);
    if (tr == null) {
      if (!englishLeft(s)) { seen.set(node, v); return; }
      miss(missText, s);
      const par = node.parentElement;   // a sentence split by inline markup: log its parent's HTML as the key
      if (par && par.firstElementChild && par.innerHTML.length < 4000) miss(missHtml, norm(par.innerHTML));
      seen.set(node, v);
      return;
    }
    const nv = m[1] + tr + m[3];
    seen.set(node, nv);
    if (nv !== v) node.nodeValue = nv;
  }
  function doAttrs(el) {
    for (const a of ATTRS) {
      const v = el.getAttribute && el.getAttribute(a);
      if (!v || !LATIN.test(v)) continue;
      const tr = lookup(norm(v));
      if (tr == null) miss(missText, norm(v)); else if (tr !== v) el.setAttribute(a, tr);
    }
  }
  function doElement(el) {
    if (el.nodeType !== 1 || el.matches(SKIP)) return;
    doAttrs(el);
    // Mixed content (text beside inline elements): try the element's whole HTML first.
    let mixed = false;
    if (el.firstElementChild) for (const c of el.childNodes) if (c.nodeType === 3 && LATIN.test(c.nodeValue)) { mixed = true; break; }
    if (mixed) {
      const h = norm(el.innerHTML);
      if (h.length < 4000) {
        const tr = html.has(h) ? html.get(h) : matchPattern(h, true, 0);
        if (tr != null && tr !== h) el.innerHTML = tr;
      }
    }
    for (const c of [...el.childNodes]) {
      if (c.nodeType === 3) doText(c);
      else if (c.nodeType === 1) doElement(c);
    }
  }
  function apply(node) {
    if (!loaded || !node) return;
    if (node.nodeType === 3) { if (!skipped(node.parentElement)) doText(node); return; }
    if (node.nodeType === 1 && !skipped(node.parentElement) ) doElement(node);
  }

  function t(s, vars) {
    let out = String(s ?? "");
    if (lang !== "en" && loaded && LATIN.test(out)) {
      const tr = lookup(norm(out));
      if (tr == null) miss(missText, norm(out)); else out = tr;
    }
    if (vars) out = out.replace(/\{([A-Za-z0-9_]+)\}/g, (m, k) => (k in vars ? vars[k] : m));
    return out;
  }

  let resolveReady;
  const ready = new Promise(r => { resolveReady = r; });
  const I18N = {
    lang, dir: LANGS[lang], rtl: LANGS[lang] === "rtl", ready, t,
    pick: (en, he) => (lang === "he" && he ? he : en),
    setLang(l) {
      if (!LANGS[l] || l === lang) return;
      try { localStorage.setItem("lang", l); } catch (e) { /* storage blocked */ }
      const u = new URL(location.href);
      if (l === "he") u.searchParams.delete("lang"); else u.searchParams.set("lang", l);
      // the address may not change (Hebrew remembered from a past visit, no ?lang in it): then reload
      if (u.toString().split("#")[0] === location.href.split("#")[0]) location.reload(); else location.href = u.toString();
    },
    apply,
    report(limit = 400) {
      // scans the page as it is now, so text that has since been replaced (the English glossary, say) is not listed
      const now = new Map(), nowHtml = new Map();
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) {
        const v = n.nodeValue;
        if (!v || !LATIN.test(v) || skipped(n.parentElement)) continue;
        const s = norm(v.trim());
        if (!s || !englishLeft(s) || lookup(s) != null) continue;
        miss(now, s);
        const par = n.parentElement;
        if (par && par.firstElementChild && par.innerHTML.length < 4000) miss(nowHtml, norm(par.innerHTML));
      }
      for (const el of document.body.querySelectorAll("[title],[aria-label],[placeholder],[alt]")) {
        if (skipped(el)) continue;
        for (const a of ["title", "aria-label", "placeholder", "alt"]) {
          const v = el.getAttribute(a);
          if (v && LATIN.test(v) && englishLeft(v) && lookup(norm(v.trim())) == null) miss(now, norm(v.trim()));
        }
      }
      const top = m => [...m].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([s, n]) => ({ n, s }));
      return { text: top(now), html: top(nowHtml) };
    },
  };
  window.I18N = I18N;
  if (lang === "en") { resolveReady(); return; }

  // Hide the page until it is in Hebrew (at most 3 s), so English never flashes.
  const hide = document.createElement("style");
  hide.textContent = "html.i18n-wait body{visibility:hidden}";
  document.head.appendChild(hide);
  root.classList.add("i18n-wait");
  const show = () => root.classList.remove("i18n-wait");
  const fallback = setTimeout(show, 3000);

  const domReady = new Promise(r => (document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", r, { once: true }) : r()));
  const ver = document.querySelector('meta[name="site-version"]')?.content;   // scripts/stamp_site.py: no mixing of two deploys
  Promise.all([fetch("i18n/" + lang + ".json" + (ver ? "?v=" + ver : "")).then(r => (r.ok ? r.json() : Promise.reject(r.status))), domReady])
    .then(([dict]) => {
      for (const [k, v] of Object.entries(dict.text || {})) text.set(norm(k), v);
      for (const [k, v] of Object.entries(dict.html || {})) html.set(norm(k), v);
      pats = (dict.patterns || []).map(compile).sort((a, b) => b.weight - a.weight);
      loaded = true;
      document.title = t(document.title);
      apply(document.body);
      new MutationObserver(muts => {
        for (const m of muts) {
          if (m.type === "childList") m.addedNodes.forEach(apply);
          else if (m.type === "characterData") apply(m.target);
          else if (m.type === "attributes" && !skipped(m.target)) doAttrs(m.target);
        }
      }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    })
    .catch(e => console.warn("Translation not loaded:", e))
    .finally(() => { clearTimeout(fallback); show(); resolveReady(); });
})();
