// Acceptance tests for the diff engine: node --test test/
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const D = require("../diff.js");
const before = fs.readFileSync(path.join(__dirname, "fixtures/before.md"), "utf8");
const after = fs.readFileSync(path.join(__dirname, "fixtures/after.md"), "utf8");
const R = D.diffDocs(before, after);
const rows = R.rows;
const norm = s => s.replace(/[ \t]+/g, " ").replace(/-{3,}/g, "---").trim();
const body = s => { const L = s.split("\n"); if (L[0] !== "---") return s; const e = L.indexOf("---", 1); return L.slice(e + 1).join("\n"); };
const strip = s => s.replace(/<span class="rnd-(del|ins)">/g, "").replace(/<\/span>/g, "");
const cellsOf = line => { const t = line.trim().replace(/^\|/, "").replace(/\|$/, ""); const out = []; let cur = "", tick = false; for (let i = 0; i < t.length; i++) { const c = t[i]; if (c === "`") tick = !tick; if (c === "\\" && t[i + 1] === "|") { cur += "\\|"; i++; continue; } if (c === "|" && !tick) { out.push(cur); cur = ""; } else cur += c; } out.push(cur); return out; };
const tables = rows.filter(r => r.type === "changed" && (r.left || r.right).kind === "table");

test("API shape", () => {
  assert.ok(Array.isArray(rows) && rows.length > 20);
  for (const r of rows) {
    assert.ok(["equal", "format", "changed", "deleted", "added"].includes(r.type), r.type);
    assert.ok(r.left || r.right);
    if (r.type !== "added") assert.ok(r.left && typeof r.left.text === "string" && r.left.kind);
    if (r.type !== "deleted") assert.ok(r.right && typeof r.right.text === "string" && r.right.kind);
    assert.strictEqual(typeof r.leftMd, "string"); assert.strictEqual(typeof r.rightMd, "string");
  }
  assert.ok(R.stats && typeof R.stats.changed === "number");
});
test("Coverage: left blocks in order rebuild the old body, right blocks the new body (ignoring blank lines and indentation)", () => {
  const L = rows.filter(r => r.left).map(r => r.left.text).join("\n"), Rt = rows.filter(r => r.right).map(r => r.right.text).join("\n");
  const squash = s => s.split("\n").map(x => x.trim()).filter(Boolean).join("\n");
  assert.strictEqual(squash(L), squash(body(before)));
  assert.strictEqual(squash(Rt), squash(body(after)));
});
test("Frontmatter is ignored by default", () => { assert.ok(!rows.some(r => (r.left || r.right).kind === "frontmatter")); });
test("Frontmatter is compared when keepFrontmatter is set", () => {
  const f = D.diffDocs(before, after, { keepFrontmatter: true }).rows.filter(r => (r.left || r.right).kind === "frontmatter");
  assert.strictEqual(f.length, 1); assert.strictEqual(f[0].type, "changed");
  assert.ok(/updated: 2026-<span class="rnd-del">03<\/span>-<span class="rnd-del">02<\/span>/.test(f[0].leftMd) && /updated: 2026-<span class="rnd-ins">04<\/span>-<span class="rnd-ins">18<\/span>/.test(f[0].rightMd));
});
test("Tables that only change alignment padding or separator dashes are 'format' (2 here), with no marks", () => {
  const f = rows.filter(r => r.type === "format");
  assert.strictEqual(f.length, 2, "format=" + f.length);
  for (const r of f) { assert.strictEqual(r.left.kind, "table"); assert.ok(!/rnd-/.test(r.leftMd + r.rightMd)); assert.strictEqual(norm(r.left.text), norm(r.right.text)); }
});
test("Tables: the new .retry[] row is only on the right and fully marked as added; the changed cell is marked word by word", () => {
  assert.ok(tables.length >= 2, "changed tables=" + tables.length);
  const t = tables.find(r => /\.retry\[\]/.test(r.rightMd) && /upload batch/.test(r.left.text));
  assert.ok(t, "configuration table not found");
  assert.ok(/<span class="rnd-ins">└ `\.retry\[\]`<\/span>/.test(t.rightMd), "the .retry[] cell should be marked as added as a whole");
  assert.ok(!t.leftMd.split("\n").some(l => /\.retry\[\]/.test(l)), "the left side must not have the .retry[] row");
  assert.ok(/Server URL that receives every upload <span class="rnd-del">batch<\/span>/.test(t.leftMd));
  assert.ok(/Server URL that receives every upload <span class="rnd-ins">and health ping<\/span>/.test(t.rightMd));
  assert.ok(!/rnd-ins/.test(t.leftMd) && !/rnd-del/.test(t.rightMd), "left only marks removals, right only additions");
});
test("Tables: a removed row is marked on the left and padded with an empty row on the right", () => {
  const t = tables.find(r => /E2/.test(r.left.text));
  assert.ok(t && /<span class="rnd-del">Upload failed<\/span>/.test(t.leftMd));
  assert.ok(t.rightMd.split("\n").some(l => /^\|( *\|)+ *$/.test(l.trim())));
});
test("Table alignment: both sides have the same number of rows (missing rows padded) and every row has as many cells as the header", () => {
  for (const r of tables) {
    const ll = r.leftMd.split("\n").filter(l => l.trim().startsWith("|")), rl = r.rightMd.split("\n").filter(l => l.trim().startsWith("|"));
    assert.strictEqual(ll.length, rl.length, "row count differs: " + ll[0]);
    for (const side of [ll, rl]) { const n = cellsOf(side[0]).length; side.forEach(l => assert.strictEqual(cellsOf(l).length, n, l.slice(0, 80))); }
  }
});
test("Fragmented changes fall back to whole-cell marks: the batch.size cell", () => {
  const t = tables.find(r => /batch\.size/.test(r.leftMd));
  assert.ok(/<span class="rnd-del">Readings per upload, counted before compression<\/span>/.test(t.leftMd));
  assert.ok(/<span class="rnd-ins">Maximum queued readings; oldest dropped when full<\/span>/.test(t.rightMd));
});
test("Code blocks and Mermaid: at least 2 changed code blocks, rendered as-is with no marks inside", () => {
  const c = rows.filter(r => r.type === "changed" && (r.left || r.right).kind === "code");
  assert.ok(c.length >= 2, "code changed=" + c.length);
  assert.ok(c.some(r => r.left.lang === "mermaid"));
  for (const r of c) { assert.strictEqual(r.leftMd.trim(), r.left.text.trim()); assert.strictEqual(r.rightMd.trim(), r.right.text.trim()); }
});
test("Mark safety: spans are balanced, never inside inline code, wikilinks or links; stripping marks gives back the block (except padding rows)", () => {
  for (const r of rows) for (const [md, blk] of [[r.leftMd, r.left], [r.rightMd, r.right]]) {
    if (!blk) continue;
    assert.strictEqual((md.match(/<span class="rnd-/g) || []).length, (md.match(/<\/span>/g) || []).length);
    for (const code of md.match(/`[^`\n]*`/g) || []) assert.ok(!/<span|<\/span>/.test(code), "span inside inline code: " + code);
    assert.ok(!/\[\[[^\]]*<span/.test(md), "span inside a wikilink");
    assert.ok(!/\]\([^)]*<span/.test(md) && !/\[[^\]]*<span[^\]]*\]\(/.test(md), "span inside a link");
    const s = strip(md).split("\n").filter(l => !/^\|( *\|)+ *$/.test(l.trim())).join("\n");
    assert.strictEqual(norm(s.replace(/\s+/g, "")), norm(blk.text.replace(/\s+/g, "")), "block differs after stripping marks: " + blk.text.slice(0, 80));
  }
});
test("Paragraph with a bold lead-in: words marked on both sides, never a lone ** mark", () => {
  const r = rows.find(r => r.type === "changed" && /How retries work/.test(r.rightMd));
  assert.ok(r && /<span class="rnd-del">\*\*Upload behaviour:\*\*<\/span>/.test(r.leftMd) && /<span class="rnd-ins">\*\*How retries work:\*\*<\/span>/.test(r.rightMd));
  assert.ok(/the client sends the batch once and/.test(r.rightMd), "unchanged words stay unmarked");
  assert.ok(!/<span class="rnd-(del|ins)">\*\*<\/span>/.test(r.leftMd + r.rightMd), "do not mark ** on its own");
});
test("Paragraphs: a changed number is marked word by word; added and removed paragraphs are whole blocks", () => {
  const p = rows.find(r => r.type === "changed" && /samples temperature/.test(r.leftMd));
  assert.ok(/every <span class="rnd-del">30<\/span> seconds/.test(p.leftMd) && /every <span class="rnd-ins">60<\/span> seconds/.test(p.rightMd));
  assert.ok(rows.some(r => r.type === "deleted" && /serial debug console/.test(r.left.text) && r.rightMd === ""));
  assert.ok(rows.some(r => r.type === "added" && /over-the-air updates/.test(r.right.text) && r.leftMd === ""));
});
test("Lists: an inserted item is 'added'; a changed nested item keeps its list marker unmarked", () => {
  assert.ok(rows.some(r => r.type === "added" && r.right.kind === "list" && /<span class="rnd-ins">Sync the clock with NTP\.<\/span>/.test(r.rightMd)));
  const n = rows.find(r => r.type === "changed" && /setup access/.test(r.rightMd));
  assert.ok(/^ {4}- Fall back to the setup access <span class="rnd-ins">point after 30 seconds\.<\/span>$/m.test(n.rightMd));
  assert.ok(/^ {4}- Try the saved network first\.$/m.test(n.leftMd), "unchanged nested item stays unmarked");
});
test("Performance: a large note (about 70 KB) diffs in under 500 ms", () => {
  const big = (s, k) => body(s).replace(/30 seconds/g, `${30 + k} seconds`);
  let A = "", B = "";
  for (let k = 0; k < 40; k++) { A += big(before, k) + "\n"; B += big(k % 3 ? after : before, k) + "\n"; }
  assert.ok(A.length > 60000, "size " + A.length);
  const t0 = Date.now(); const out = D.diffDocs(A, B); const ms = Date.now() - t0;
  assert.ok(out.stats.changed > 0);
  assert.ok(ms < 500, ms + "ms");
});
test("No external dependencies", () => { const src = fs.readFileSync(path.join(__dirname, "../diff.js"), "utf8"); assert.ok(!/require\(/.test(src.replace(/\/\/.*$/gm, ""))); });
