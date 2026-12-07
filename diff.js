// Block-aligned, word-level diff engine for Markdown (pure functions, no dependencies).
"use strict";

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w-]*)/;
const HEADING = /^#{1,6}\s/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s/;
const QUOTE = /^\s*>/;
const HR = /^\s*(\*{3,}|-{3,}|_{3,})\s*$/;
const isTable = l => l.trim().startsWith("|");
const startsBlock = l => FENCE.test(l) || HEADING.test(l) || LIST.test(l) || QUOTE.test(l) || isTable(l) || HR.test(l);

function splitBlocks(text, opt = {}) {
  const L = text.split("\n"), out = [];
  let i = 0;
  const push = (kind, s, e, extra) => out.push(Object.assign({ kind, text: L.slice(s, e + 1).join("\n"), start: s, end: e }, extra || {}));
  if (L[0] === "---") {
    const e = L.indexOf("---", 1);
    if (e > 0) { if (opt.keepFrontmatter) push("frontmatter", 0, e); i = e + 1; }
  }
  while (i < L.length) {
    const l = L[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = FENCE.exec(l))) {
      const mark = m[1][0], len = m[1].length; let j = i + 1;
      while (j < L.length && !(L[j].trim().startsWith(mark.repeat(len)) && L[j].trim().replace(new RegExp(`^\\${mark}+`), "").trim() === "")) j++;
      push("code", i, Math.min(j, L.length - 1), { lang: m[2] || "" }); i = j + 1; continue;
    }
    if (HEADING.test(l)) { push("heading", i, i); i++; continue; }
    if (isTable(l)) { let j = i; while (j + 1 < L.length && isTable(L[j + 1])) j++; push("table", i, j); i = j + 1; continue; }
    if (HR.test(l)) { push("hr", i, i); i++; continue; }
    if (QUOTE.test(l)) { let j = i; while (j + 1 < L.length && QUOTE.test(L[j + 1])) j++; push("quote", i, j); i = j + 1; continue; }
    if ((m = LIST.exec(l))) {
      const ind = m[1].length; let j = i;
      while (j + 1 < L.length) {
        const n = L[j + 1];
        if (!n.trim()) break;
        const lm = LIST.exec(n);
        if (lm && lm[1].length <= ind) break;
        if (!lm && n.search(/\S/) <= ind && startsBlock(n)) break;
        j++;
      }
      push("list", i, j); i = j + 1; continue;
    }
    let j = i; while (j + 1 < L.length && L[j + 1].trim() && !startsBlock(L[j + 1])) j++;
    push("para", i, j); i = j + 1;
  }
  return out;
}

function normText(s) {
  return s.split("\n").map(l => l.replace(/-{3,}/g, "---").replace(/[ \t]+/g, " ").trim()).join("\n").trim();
}

const TOK = /`[^`\n]*`|\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]+>|\*\*[^*\n]+?\*\*|[A-Za-z0-9_.]+|\s+|./gu;
function tokenize(s) { return s.match(TOK) || []; }

// LCS: returns [["eq",i,j] | ["del",i] | ["ins",j]]
function lcs(a, b, key = x => x) {
  const n = a.length, m = b.length;
  if (n * m > 6e6) return null;
  const ka = a.map(key), kb = b.map(key), W = m + 1, T = new Int32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    T[i * W + j] = ka[i] === kb[j] ? T[(i + 1) * W + j + 1] + 1 : Math.max(T[(i + 1) * W + j], T[i * W + j + 1]);
  const ops = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (ka[i] === kb[j]) { ops.push(["eq", i++, j++]); }
    else if (T[(i + 1) * W + j] >= T[i * W + j + 1]) ops.push(["del", i++]);
    else ops.push(["ins", j++]);
  }
  while (i < n) ops.push(["del", i++]);
  while (j < m) ops.push(["ins", j++]);
  return ops;
}

function dice(a, b) {
  a = normText(a); b = normText(b);
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const g = new Map();
  for (let i = 0; i < a.length - 1; i++) { const k = a.substr(i, 2); g.set(k, (g.get(k) || 0) + 1); }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i++) { const k = b.substr(i, 2), c = g.get(k); if (c) { hit++; g.set(k, c - 1); } }
  return 2 * hit / (a.length + b.length - 2);
}

const wsKey = t => (/^\s+$/.test(t) ? " " : t);
function wrap(cls, s) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  return m[2] ? `${m[1]}<span class="rnd-${cls}">${m[2]}</span>${m[3]}` : s;
}

// One pair of single-line texts -> [left marked as removed, right marked as added]
function markPair(a, b, coarse) {
  const ta = tokenize(a), tb = tokenize(b), ops = lcs(ta, tb, wsKey);
  const eq = ops ? ops.filter(o => o[0] === "eq" && !/^\s+$/.test(ta[o[1]])).length : 0;
  const tot = ta.filter(t => !/^\s+$/.test(t)).length + tb.filter(t => !/^\s+$/.test(t)).length;
  if (!ops || !tot || 2 * eq / tot < coarse) return [wrap("del", a), wrap("ins", b)];
  let L = "", R = "", dl = "", il = "";
  const flush = () => { if (dl) { L += wrap("del", dl); dl = ""; } if (il) { R += wrap("ins", il); il = ""; } };
  for (const o of ops) {
    if (o[0] === "eq") { flush(); L += ta[o[1]]; R += tb[o[2]]; }
    else if (o[0] === "del") dl += ta[o[1]];
    else il += tb[o[1]];
  }
  flush();
  return [L, R];
}

const PFX = /^(\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?|>+\s?|#{1,6}\s+)*)([\s\S]*)$/;
const splitPfx = l => { const m = PFX.exec(l); return [m[1], m[2]]; };
const markLine = (cls, l) => { const [p, c] = splitPfx(l); return p + wrap(cls, c); };

// Align two lists of lines: equal lines pair up; inside unequal stretches, pair by similarity while keeping order -> [{l, r}]
function alignLines(A, B, thr) {
  const ops = lcs(A, B, normText) || [...A.map((_, i) => ["del", i]), ...B.map((_, j) => ["ins", j])];
  const out = []; let D = [], I = [];
  const region = () => {
    let p = 0; // next usable position in I
    for (const d of D) {
      let best = -1, bs = thr;
      for (let k = p; k < I.length; k++) { const s = dice(A[d], B[I[k]]); if (s > bs) { bs = s; best = k; } }
      if (best < 0) { out.push({ l: d, r: null }); continue; }
      for (; p < best; p++) out.push({ l: null, r: I[p] });
      out.push({ l: d, r: I[best] }); p = best + 1;
    }
    for (; p < I.length; p++) out.push({ l: null, r: I[p] });
    D = []; I = [];
  };
  for (const o of ops) {
    if (o[0] === "eq") { region(); out.push({ l: o[1], r: o[2], eq: true }); }
    else if (o[0] === "del") D.push(o[1]); else I.push(o[1]);
  }
  region();
  return out;
}

function cellsOf(line) {
  const t = line.trim().replace(/^\|/, "").replace(/\|\s*$/, ""), out = [];
  let cur = "", tick = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "\\" && t[i + 1] === "|") { cur += "\\|"; i++; continue; }
    if (c === "`") tick = !tick;
    if (c === "|" && !tick) { out.push(cur.trim()); cur = ""; } else cur += c;
  }
  out.push(cur.trim());
  return out;
}
const rowOf = cells => "| " + cells.join(" | ") + " |";
const isSep = l => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.includes("-");

function markTable(a, b, coarse) {
  const A = a.split("\n"), B = b.split("\n");
  const na = cellsOf(A[0]).length, nb = cellsOf(B[0]).length;
  const ph = n => "|" + "   |".repeat(n);
  const L = [], R = [], pairs = [];
  for (const p of alignLines(A, B, 0.45)) {
    const l = p.l == null ? null : A[p.l], r = p.r == null ? null : B[p.r];
    pairs.push({ l: p.l, r: p.r, same: !!(p.eq || (l != null && r != null && normText(l) === normText(r))) });
    if (p.eq || (l != null && r != null && (isSep(l) && isSep(r)))) { L.push(l); R.push(r); continue; }
    if (l != null && r != null) {
      const cl = cellsOf(l), cr = cellsOf(r);
      if (cl.length !== cr.length) { L.push(rowOf(cl.map(c => wrap("del", c)))); R.push(rowOf(cr.map(c => wrap("ins", c)))); continue; }
      const ol = [], or = [];
      cl.forEach((c, k) => { if (normText(c) === normText(cr[k])) { ol.push(c); or.push(cr[k]); } else { const [x, y] = markPair(c, cr[k], coarse); ol.push(x); or.push(y); } });
      L.push(rowOf(ol)); R.push(rowOf(or)); continue;
    }
    if (l != null) { L.push(isSep(l) ? l : rowOf(cellsOf(l).map(c => wrap("del", c)))); R.push(ph(nb)); }
    else { R.push(isSep(r) ? r : rowOf(cellsOf(r).map(c => wrap("ins", c)))); L.push(ph(na)); }
  }
  return [L.join("\n"), R.join("\n"), pairs];
}

function markLines(a, b, coarse) {
  const A = a.split("\n"), B = b.split("\n"), L = [], R = [];
  for (const p of alignLines(A, B, 0.3)) {
    const l = p.l == null ? null : A[p.l], r = p.r == null ? null : B[p.r];
    if (p.eq) { L.push(l); R.push(r); continue; }
    if (l != null && r != null) {
      const [pl, cl] = splitPfx(l), [pr, cr] = splitPfx(r);
      const [x, y] = markPair(cl, cr, coarse); L.push(pl + x); R.push(pr + y);
    } else if (l != null) L.push(markLine("del", l));
    else R.push(markLine("ins", r));
  }
  return [L.join("\n"), R.join("\n")];
}

function markWhole(cls, blk) {
  if (blk.kind === "code") return blk.text;
  if (blk.kind === "table") return blk.text.split("\n").map(l => (isSep(l) ? l : rowOf(cellsOf(l).map(c => wrap(cls, c))))).join("\n");
  return blk.text.split("\n").map(l => markLine(cls, l)).join("\n");
}

function diffDocs(before, after, opt = {}) {
  const coarse = opt.coarseRatio == null ? 0.6 : opt.coarseRatio;
  const A = splitBlocks(before, opt), B = splitBlocks(after, opt);
  const key = b => b.kind + "\u0000" + normText(b.text);
  const ops = lcs(A, B, key) || [...A.map((_, i) => ["del", i]), ...B.map((_, j) => ["ins", j])];
  const rows = [];
  const changed = (l, r) => {
    let lm, rm, pairs;
    if (l.kind === "code") { lm = l.text; rm = r.text; }
    else if (l.kind === "table") [lm, rm, pairs] = markTable(l.text, r.text, coarse);
    else [lm, rm] = markLines(l.text, r.text, coarse);
    rows.push(Object.assign({ type: "changed", left: l, right: r, leftMd: lm, rightMd: rm }, pairs ? { tableRows: pairs } : {}));
  };
  let D = [], I = [];
  const region = () => {
    let p = 0;
    for (const d of D) {
      let best = -1, bs = 0.4;
      for (let k = p; k < I.length; k++) if (I[k].kind === d.kind) { const s = dice(d.text, I[k].text); if (s > bs) { bs = s; best = k; } }
      if (best < 0) { rows.push({ type: "deleted", left: d, right: null, leftMd: markWhole("del", d), rightMd: "" }); continue; }
      for (; p < best; p++) rows.push({ type: "added", left: null, right: I[p], leftMd: "", rightMd: markWhole("ins", I[p]) });
      changed(d, I[best]); p = best + 1;
    }
    for (; p < I.length; p++) rows.push({ type: "added", left: null, right: I[p], leftMd: "", rightMd: markWhole("ins", I[p]) });
    D = []; I = [];
  };
  for (const o of ops) {
    if (o[0] === "eq") {
      region();
      const l = A[o[1]], r = B[o[2]];
      rows.push({ type: l.text === r.text ? "equal" : "format", left: l, right: r, leftMd: l.text, rightMd: r.text });
    } else if (o[0] === "del") D.push(A[o[1]]); else I.push(B[o[1]]);
  }
  region();
  const stats = { equal: 0, format: 0, changed: 0, deleted: 0, added: 0 };
  rows.forEach(r => stats[r.type]++);
  return { rows, stats };
}

// Revert: picks = [{i: row index}] reverts a whole block, or [{i, pair: table pair index}] reverts one table row. Returns the full reverted text.
function applyReverts(after, rows, picks) {
  const R = after.split("\n"), ops = [];
  const whole = new Set(picks.filter(p => p.pair == null).map(p => p.i));
  picks.forEach((p, seq) => {
    const row = rows[p.i]; if (!row) return;
    if (p.pair != null) {
      if (whole.has(p.i) || !row.tableRows) return;
      const pr = row.tableRows[p.pair], lt = row.left.text.split("\n"), base = row.right.start;
      if (!pr || pr.same) return;
      if (pr.r != null && pr.l != null) ops.push({ at: base + pr.r, del: 1, ins: [lt[pr.l]], seq });
      else if (pr.r != null) ops.push({ at: base + pr.r, del: 1, ins: [], seq });
      else {
        let k = p.pair - 1; while (k >= 0 && row.tableRows[k].r == null) k--;
        ops.push({ at: k >= 0 ? base + row.tableRows[k].r + 1 : base, del: 0, ins: [lt[pr.l]], seq });
      }
    } else if (row.right && row.left) ops.push({ at: row.right.start, del: row.right.end - row.right.start + 1, ins: row.left.text.split("\n"), seq });
    else if (row.right) ops.push({ at: row.right.start, del: row.right.end - row.right.start + 1 + (R[row.right.end + 1] === "" ? 1 : 0), ins: [], seq });
    else if (row.left) {
      let k = p.i + 1; while (k < rows.length && !rows[k].right) k++;
      ops.push({ at: k < rows.length ? rows[k].right.start : R.length, del: 0, ins: [...row.left.text.split("\n"), ""], seq });
    }
  });
  ops.sort((a, b) => b.at - a.at || b.seq - a.seq);
  for (const o of ops) R.splice(o.at, o.del, ...o.ins);
  return R.join("\n");
}

module.exports = { splitBlocks, diffDocs, tokenize, normText, applyReverts };
