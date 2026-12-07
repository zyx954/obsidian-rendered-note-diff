const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const D = require("../diff.js");
const before = fs.readFileSync(path.join(__dirname, "fixtures/before.md"), "utf8");
const after = fs.readFileSync(path.join(__dirname, "fixtures/after.md"), "utf8");
const left = (b, a) => { const s = D.diffDocs(b, a).stats; return s.changed + s.added + s.deleted; };

test("Reverting every block leaves no content difference from the old version", () => {
  const R = D.diffDocs(before, after);
  const picks = R.rows.map((r, i) => ({ r, i })).filter(x => ["changed", "added", "deleted"].includes(x.r.type)).map(x => ({ i: x.i }));
  assert.strictEqual(left(before, D.applyReverts(after, R.rows, picks)), 0);
});
test("Reverting every table row one by one plus all other blocks leaves no content difference", () => {
  const R = D.diffDocs(before, after), picks = [];
  R.rows.forEach((r, i) => {
    if (!["changed", "added", "deleted"].includes(r.type)) return;
    if (r.tableRows) r.tableRows.forEach((p, k) => { if (!p.same) picks.push({ i, pair: k }); });
    else picks.push({ i });
  });
  assert.strictEqual(left(before, D.applyReverts(after, R.rows, picks)), 0);
});
test("Reverting one table row changes only that row", () => {
  const R = D.diffDocs(before, after);
  const i = R.rows.findIndex(r => r.tableRows && /and health ping/.test(r.rightMd));
  const k = R.rows[i].tableRows.findIndex(p => !p.same && p.l != null && p.r != null && /health ping/.test(R.rows[i].right.text.split("\n")[p.r]));
  const out = D.applyReverts(after, R.rows, [{ i, pair: k }]);
  assert.ok(out.includes("Server URL that receives every upload batch") && !out.includes("health ping"));
  assert.strictEqual(out.split("\n").length, after.split("\n").length);
  assert.ok(out.includes("`.retry[]`"), "other changes in the same table are kept");
  assert.strictEqual(left(before, out), left(before, after), "the table block still differs, so the count of changed blocks stays the same");
});
test("Reverting an added row removes it; reverting a removed row puts it back in place", () => {
  const R = D.diffDocs(before, after);
  const i = R.rows.findIndex(r => r.tableRows && /\.retry\[\]/.test(r.rightMd));
  const k = R.rows[i].tableRows.findIndex(p => p.l == null);
  const out = D.applyReverts(after, R.rows, [{ i, pair: k }]);
  assert.ok(!out.includes(".retry[]") && out.split("\n").length === after.split("\n").length - 1);
  const j = R.rows.findIndex(r => r.tableRows && /E2/.test(r.left.text));
  const m = R.rows[j].tableRows.findIndex(p => p.r == null);
  const out2 = D.applyReverts(after, R.rows, [{ i: j, pair: m }]);
  assert.ok(/\| E1 .*\n\| E2 \| Upload failed \| Retry on next batch \|\n\| E3 /.test(out2));
});
test("Reverting a removed paragraph and an added paragraph", () => {
  const R = D.diffDocs(before, after);
  const del = R.rows.findIndex(r => r.type === "deleted"), add = R.rows.findIndex(r => r.type === "added" && r.right.kind === "para");
  const out = D.applyReverts(after, R.rows, [{ i: del }, { i: add }]);
  assert.ok(out.includes("old serial debug console") && !out.includes("over-the-air"));
  assert.ok(out.indexOf("old serial debug console") < out.indexOf("## Sensors"), "the removed paragraph returns to its old place");
});
