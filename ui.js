const { Plugin, Modal, FuzzySuggestModal, MarkdownView, ItemView, MarkdownRenderer, Component, Notice, TFile, PluginSettingTab, Setting } = require("obsidian");
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");

const CTX = 2; // when collapsed, keep this many unchanged blocks around each change
const VIEW_TYPE = "rendered-note-diff-view";
const DEFAULTS = { headerButton: true };

const errText = (e) => String((e && (e.stderr || e.message)) || e).trim().split("\n")[0];
// git show fails like this when the note is not part of the requested commit (for example, never committed).
const notInCommit = (e) => /exists on disk, but not in|does not exist in/.test(String((e && (e.stderr || e.message)) || e));
const noVersionText = (f) => `"${f.basename}" has no commits in a git repository, so there is no version to compare with.`;
// Git errors are expected user-facing outcomes (unknown ref, note missing from a commit); only unexpected errors go to the console.
function reportCompareError(e, file) {
  if (notInCommit(e)) { new Notice(`"${file.basename}" does not exist in that version, so there is nothing to compare with.`); return; }
  new Notice("Compare failed: " + errText(e));
  if (!(e && e.stderr)) console.error(e);
}

function gitShow(repo, ref, rel) {
  return execFileSync("git", ["-C", repo, "show", `${ref}:${rel}`], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });
}
// Find the git repository that holds the note (resolves symlinks, so notes linked in from another repository work too).
function locate(app, file) {
  const full = fs.realpathSync(app.vault.adapter.getFullPath(file.path));
  const repo = execFileSync("git", ["-C", path.dirname(full), "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  return { repo, rel: path.relative(repo, full) };
}
// Commits that touched the note, newest first (follows renames).
function fileLog(repo, rel) {
  const out = execFileSync("git", ["-C", repo, "log", "--follow", "-n", "300", "--date=format-local:%Y-%m-%d %H:%M", "--format=\x1e%H\x1f%ad\x1f%an\x1f%s", "--name-only", "--", rel],
    { encoding: "utf8", maxBuffer: 64 << 20 });
  return out.split("\x1e").filter(x => x.trim()).map(b => {
    const [head, ...rest] = b.split("\n"); const [hash, date, author, subj] = head.split("\x1f");
    return { hash, date, author, subj, rel: (rest.find(l => l.trim()) || rel).trim() };
  });
}

function confirmModal(app, title, text, okText) {
  return new Promise((resolve) => {
    const m = new Modal(app); let ok = false;
    m.titleEl.setText(title);
    m.contentEl.createEl("p", { text });
    const bar = m.contentEl.createDiv("rnd-modal-bar");
    bar.createEl("button", { text: "Cancel" }).onclick = () => m.close();
    bar.createEl("button", { text: okText, cls: "mod-warning" }).onclick = () => { ok = true; m.close(); };
    m.onClose = () => resolve(ok);
    m.open();
  });
}

// Comparison content, shared by the modal and the separate window
class CompareView {
  constructor(app, opt, root, scope, actions) {
    this.app = app; this.opt = opt; this.root = root; this.comp = new Component();
    this.showFormat = false; this.collapse = true; this.expanded = new Set();
    this.result = RNDDiff.diffDocs(opt.before, opt.after);
    this.plugin = opt.plugin; this.actions = actions || [];
    this.build(scope, this.actions);
  }
  statText() {
    const s = this.result.stats;
    return `${s.changed} changed · ${s.added} added · ${s.deleted} removed` + (s.format ? ` · ${s.format} formatting only` : "");
  }
  build(scope, actions) {
    this.comp.load();
    const root = this.root; root.addClass("rnd-root");
    const bar = root.createDiv("rnd-bar");
    this.statEl = bar.createSpan({ cls: "rnd-stat", text: this.statText() });
    const mk = (label, on, fn) => { const l = bar.createEl("label", { cls: "rnd-toggle" }); const c = l.createEl("input", { type: "checkbox" }); c.checked = on; l.appendText(label); c.onchange = () => fn(c.checked); };
    mk("Collapse unchanged", this.collapse, v => { this.collapse = v; this.expanded.clear(); this.draw(); });
    mk("Show formatting changes", this.showFormat, v => { this.showFormat = v; this.draw(); });
    mk("Fit wide content", false, v => this.body.toggleClass("rnd-fit", v));
    const nav = bar.createDiv("rnd-nav");
    nav.createEl("button", { text: "↑ Previous", attr: { title: "Previous change (P)" } }).onclick = () => this.jump(-1);
    nav.createEl("button", { text: "↓ Next", attr: { title: "Next change (N)" } }).onclick = () => this.jump(1);
    for (const [text, fn] of actions) nav.createEl("button", { text }).onclick = fn;
    this.picked = new Set();
    if (this.opt.editable) {
      const rv = (text, title, fn) => { const b = nav.createEl("button", { text, attr: { title } }); b.onclick = fn; return b; };
      rv("↩ Revert selected", "Revert the checked blocks to the left version", () => this.revert([...this.picked].map(i => ({ i }))));
      rv("↩ Revert all", "Replace the whole note with the left version", () => this.revertAll());
    }
    const legend = bar.createSpan({ cls: "rnd-legend" });
    legend.createSpan({ cls: "rnd-del", text: "Removed" }); legend.appendText(" "); legend.createSpan({ cls: "rnd-ins", text: "Added" });
    const head = root.createDiv("rnd-head");
    const hl = head.createDiv({ text: this.opt.leftLabel || "Before" }), hr = head.createDiv({ text: this.opt.rightLabel || "After" });
    this.versionPickers(hl, hr);
    this.body = root.createDiv("rnd-body");
    const fm = this.opt.sourcePath && this.app.metadataCache.getCache(this.opt.sourcePath)?.frontmatter;
    const cc = fm && (fm.cssclasses || fm.cssclass);
    this.cssclasses = (Array.isArray(cc) ? cc : cc ? String(cc).split(/[ ,]+/) : []).filter(Boolean);
    // Keys: N / P jump between changes; ignored while typing in a field
    const typing = () => { const a = this.root.ownerDocument.activeElement; return !!a && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && !/^(checkbox|radio|button)$/.test(a.type)) || a.isContentEditable); };
    if (scope) {
      scope.register([], "n", () => typing() || (this.jump(1), false));
      scope.register([], "p", () => typing() || (this.jump(-1), false));
    }
    this.draw();
  }
  // Switch versions in place: left = any commit, right = current file or any commit
  versionPickers(hl, hr) {
    const file = this.opt.srcFile; if (!this.plugin || !file) return;
    const vs = this.plugin.versions(file); if (!vs.commits.length) return;
    const mk = (cell, side) => {
      const cur = (side === "l" ? this.opt.selL : this.opt.selR) || "", label = cell.getText();
      cell.empty(); cell.addClass("rnd-verbox"); cell.createSpan({ text: side === "l" ? "Left:" : "Right:" });
      const sel = cell.createEl("select", { cls: "dropdown rnd-ver", attr: { title: "Pick another version to compare" } });
      const add = (v, t) => { const o = sel.createEl("option", { text: t }); o.value = v; };
      if (side === "r") add("", "Current file");
      vs.commits.forEach(c => add(c.hash, `${c.date} · ${c.subj.slice(0, 46)} · ${c.hash.slice(0, 7)}`));
      if (![...sel.options].some(o => o.value === cur)) { const o = createEl("option", { text: label }); o.value = cur; sel.prepend(o); }
      sel.value = cur;
      if (side === "r" && this.opt.editable) cell.createSpan({ cls: "rnd-ver-hint", text: "Reverting edits this file" });
      sel.onchange = async () => {
        const o = await this.plugin.makeOpt(file, side === "l" ? sel.value : this.opt.selL, side === "r" ? sel.value : this.opt.selR);
        if (!o) { sel.value = cur; return; }
        this.reload(o);
      };
    };
    mk(hl, "l"); mk(hr, "r");
  }
  reload(o) {
    o.plugin = this.plugin; this.comp.unload(); this.comp = new Component(); this.root.empty();
    this.opt = o; this.expanded = new Set(); this.result = RNDDiff.diffDocs(o.before, o.after);
    this.build(null, this.actions); this.onReload && this.onReload(o);
  }
  isChange(r) { return r.type === "changed" || r.type === "added" || r.type === "deleted" || (this.showFormat && r.type === "format"); }
  draw(keepScroll) {
    const top = this.body.scrollTop;
    this.changedIdx = this.result.rows.map((r, i) => (this.isChange(r) ? i : -1)).filter(i => i >= 0);
    this.body.empty(); this.comp.unload(); this.comp = new Component(); this.comp.load();
    const rows = this.result.rows, keep = new Array(rows.length).fill(!this.collapse);
    if (this.collapse) rows.forEach((r, i) => { if (this.isChange(r)) for (let k = Math.max(0, i - CTX); k <= Math.min(rows.length - 1, i + CTX); k++) keep[k] = true; });
    let i = 0, n = 0; this.marks = []; this.jumpLast = null;
    while (i < rows.length) {
      if (keep[i] || this.expanded.has(i)) { this.row(rows[i], this.isChange(rows[i]) ? ++n : 0, i); i++; continue; }
      let j = i; while (j < rows.length && !keep[j] && !this.expanded.has(j)) j++;
      const start = i, cnt = j - i;
      const fold = this.body.createDiv("rnd-fold"); fold.setText(`⋯ Show ${cnt} unchanged block${cnt === 1 ? "" : "s"}`);
      fold.onclick = () => { for (let k = start; k < start + cnt; k++) this.expanded.add(k); this.draw(true); };
      i = j;
    }
    if (!this.changedIdx.length && this.collapse) this.body.createDiv({ cls: "rnd-fold", text: "No content changes to show: the versions differ only in formatting, blank lines or properties. Turn on \"Show formatting changes\" to see formatting differences." });
    if (keepScroll) this.body.scrollTop = top;
  }
  row(r, no, idx) {
    const type = r.type === "format" && !this.showFormat ? "equal" : r.type;
    const el = this.body.createDiv(`rnd-row rnd-${type}`);
    if (no) { el.dataset.no = no; this.marks.push(el); }
    const Lc = el.createDiv("rnd-cell rnd-left"), Rc = el.createDiv("rnd-cell rnd-right");
    // Use the same container classes as Reading view so theme and plugin styles for tables, headings, lists and callouts apply
    const L = Lc.createDiv("markdown-preview-view markdown-rendered rnd-md"), R = Rc.createDiv("markdown-preview-view markdown-rendered rnd-md");
    for (const c of this.cssclasses) { L.addClass(c); R.addClass(c); }
    // Wide tables and diagrams scroll horizontally; keep both columns in sync
    let lock = false;
    const sync = (a, b) => a.addEventListener("scroll", () => { if (lock) return; lock = true; b.scrollLeft = a.scrollLeft; requestAnimationFrame(() => { lock = false; }); }, { passive: true });
    sync(L, R); sync(R, L);
    const src = this.opt.sourcePath || "";
    const md = (side) => type === "equal" || type === "format" ? (side === "l" ? (r.left || r.right).text : (r.right || r.left).text) : (side === "l" ? r.leftMd : r.rightMd);
    const lb = r.left || (type === "equal" ? r.right : null), rb = r.right || (type === "equal" ? r.left : null);
    if (lb) MarkdownRenderer.render(this.app, md("l"), L, src, this.comp).then(() => this.rowTools(Lc, L, lb, r, idx)); else Lc.addClass("rnd-empty");
    if (rb) MarkdownRenderer.render(this.app, md("r"), R, src, this.comp).then(() => this.rowTools(Rc, R, rb, r, idx)); else Rc.addClass("rnd-empty");
    if (no) el.createDiv({ cls: "rnd-no", text: "#" + no });
    if (this.opt.editable && no) {
      const t = (r.right ? Rc : Lc).createDiv("rnd-tools");
      t.createEl("button", { text: "↩", attr: { title: "Revert this block to the left version" } }).onclick = () => this.revert([{ i: idx }]);
      const ck = el.createEl("input", { type: "checkbox", cls: "rnd-pick", attr: { title: "Select for \"Revert selected\" (Shift-click selects a range)" } }); ck.checked = this.picked.has(idx);
      ck.onclick = (e) => {
        if (e.shiftKey && this.lastPick != null) { const [a, b] = [Math.min(this.lastPick, idx), Math.max(this.lastPick, idx)]; this.changedIdx.filter(k => k >= a && k <= b).forEach(k => this.picked.add(k)); this.draw(true); }
        else { ck.checked ? this.picked.add(idx) : this.picked.delete(idx); }
        this.lastPick = idx;
      };
    }
  }
  // Changed tables: hovering a row shows a revert button for that row only, in the column's left margin
  rowTools(cell, mdEl, blk, row, idx) {
    if (blk.kind !== "table" || !this.opt.editable || !row.tableRows) return;
    const table = mdEl.querySelector("table"); if (!table) return;
    [...table.rows].forEach((tr, k) => { tr.dataset.pair = k === 0 ? 0 : k + 1; }); // pair 1 is the separator line
    const g = cell.createDiv("rnd-rowtools"); let curPair = null;
    g.createEl("button", { text: "↩", attr: { title: "Revert only this row to the left version" } }).onclick = () => { if (curPair != null) this.revert([{ i: idx, pair: curPair }]); };
    mdEl.addEventListener("mousemove", (e) => {
      const tr = e.target.closest && e.target.closest("tr[data-pair]"); if (!tr || !mdEl.contains(tr)) return;
      curPair = +tr.dataset.pair;
      const pr = row.tableRows[curPair], on = !!pr && !pr.same;
      g.toggleClass("is-on", on);
      if (on) g.setCssStyles({ top: (tr.getBoundingClientRect().top - cell.getBoundingClientRect().top) + "px" });
    });
    cell.addEventListener("mouseleave", () => g.removeClass("is-on"));
  }
  async writeAfter(text) {
    const f = this.opt.file;
    await this.app.vault.process(f, (cur) => { if (cur !== this.opt.after) throw new Error("the file changed after the comparison was opened; close it and compare again"); return text; });
    this.opt.after = text;
    this.result = RNDDiff.diffDocs(this.opt.before, text);
    this.picked.clear(); this.draw(true);
    this.statEl.setText(this.statText());
  }
  async revert(picks) {
    if (!picks.length) { new Notice("Select the blocks to revert first."); return; }
    try { await this.writeAfter(RNDDiff.applyReverts(this.opt.after, this.result.rows, picks)); new Notice(`Reverted ${picks.length} change${picks.length === 1 ? "" : "s"}.`); }
    catch (e) { new Notice("Revert failed: " + e.message); }
  }
  async revertAll() {
    if (!(await confirmModal(this.app, "Revert all", "Replace the whole note with the left version?", "Revert all"))) return;
    try { await this.writeAfter(this.opt.before); new Notice("Reverted the whole note."); } catch (e) { new Notice("Revert failed: " + e.message); }
  }
  jump(d) {
    const n = this.marks.length;
    if (!n) return;
    const b = this.body, bt = b.getBoundingClientRect().top;
    const pos = (m) => m.getBoundingClientRect().top - bt + b.scrollTop - 8;
    let k;
    // Keep stepping from the last target while it is still where we left it (smooth scrolling may still be running)
    const last = this.jumpLast;
    if (last && last.k < n && (Date.now() - last.t < 1000 || Math.abs(b.scrollTop - Math.min(last.y, b.scrollHeight - b.clientHeight)) < 24)) k = last.k + d;
    else if (d > 0) { k = this.marks.findIndex(m => pos(m) > b.scrollTop + 2); if (k < 0) k = n - 1; }
    else { k = -1; this.marks.forEach((m, i) => { if (pos(m) < b.scrollTop - 2) k = i; }); }
    k = Math.max(0, Math.min(n - 1, k));
    const m = this.marks[k], y = Math.max(0, pos(m));
    this.jumpLast = { k, y, t: Date.now() };
    b.scrollTo({ top: y, behavior: "smooth" });
    m.addClass("rnd-flash"); setTimeout(() => m.removeClass("rnd-flash"), 900);
  }
  destroy() { this.comp.unload(); this.root.empty(); }
}

class CompareModal extends Modal {
  constructor(plugin, opt) { super(plugin.app); this.plugin = plugin; this.opt = opt; }
  onOpen() {
    const m = this.modalEl; m.addClass("rnd-modal");
    this.titleEl.setText(this.opt.title || "Compare");
    this.titleEl.addClass("rnd-drag"); this.titleEl.setAttr("title", "Drag the title bar to move, drag the bottom-right corner to resize, double-click the title bar to fill the window");
    this.opt.plugin = this.plugin;
    this.view = new CompareView(this.app, this.opt, this.contentEl, this.scope, [["⧉ Open in new window", () => { this.close(); this.plugin.openPopout(this.view.opt); }]]);
    this.view.onReload = (o) => { this.opt = o; };
    // Drag the title bar to move
    this.titleEl.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const r = m.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, doc = m.ownerDocument;
      m.addClass("rnd-moved"); m.setCssProps({ "--rnd-x": r.left + "px", "--rnd-y": r.top + "px" });
      const move = (ev) => m.setCssProps({ "--rnd-x": Math.max(-r.width + 80, ev.clientX - dx) + "px", "--rnd-y": Math.max(0, ev.clientY - dy) + "px" });
      const up = () => { doc.removeEventListener("mousemove", move); doc.removeEventListener("mouseup", up); };
      doc.addEventListener("mousemove", move); doc.addEventListener("mouseup", up); e.preventDefault();
    });
    // Double-click the title bar: fill the window / restore
    this.titleEl.addEventListener("dblclick", () => {
      m.toggleClass("rnd-max", !m.hasClass("rnd-max"));
    });
  }
  onClose() { this.view?.destroy(); }
}

// Separate window: can be moved to another screen and resized freely
class ComparePane extends ItemView {
  constructor(leaf) { super(leaf); this.opt = null; }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return this.opt ? "Compare: " + (this.opt.title || "") : "Rendered note diff"; }
  getIcon() { return "diff"; }
  setData(opt) {
    this.opt = opt; this.view?.destroy(); this.contentEl.empty(); this.contentEl.addClass("rnd-pane");
    this.view = new CompareView(this.app, opt, this.contentEl, this.scope);
    this.view.onReload = (o) => { this.opt = o; };
    this.leaf.updateHeader?.();
  }
  async onOpen() { if (!this.opt) this.contentEl.setText("The comparison is built when it is opened. Close this window and run the compare command again."); }
  async onClose() { this.view?.destroy(); }
}

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const el = this.containerEl; el.empty();
    new Setting(el).setName("Compare button in note header").setDesc("Add a button to each note's header that opens the commit picker.")
      .addToggle(t => t.setValue(this.plugin.settings.headerButton).onChange(async v => {
        this.plugin.settings.headerButton = v; await this.plugin.saveData(this.plugin.settings); this.plugin.updateHeaderButtons();
      }));
  }
}

// Pick a commit of this note and compare it with the current file
class HistoryModal extends FuzzySuggestModal {
  constructor(plugin, file) {
    super(plugin.app); this.plugin = plugin; this.file = file; this.items = [];
    try {
      const { repo, rel } = locate(plugin.app, file);
      fileLog(repo, rel).forEach((c, i) => this.items.push({ ...c, text: `${i === 0 ? "Last commit · " : ""}${c.date} · ${c.subj}  ${c.hash.slice(0, 7)}${c.rel !== rel ? " (then named " + path.basename(c.rel) + ")" : ""}` }));
    } catch (e) { /* not in a git repository */ }
    this.setPlaceholder(`Pick a version of "${file.basename}" to compare with the current file (search by date or commit message)`);
    this.setInstructions([{ command: "↑↓", purpose: "to navigate" }, { command: "↵", purpose: "to compare with the current file" }, { command: "esc", purpose: "to dismiss" }]);
  }
  getItems() { return this.items; }
  getItemText(it) { return it.text; }
  onChooseItem(it) { this.plugin.makeOpt(this.file, it.hash, "").then(o => o && this.plugin.openCompare(o)); }
}

class RefModal extends Modal {
  constructor(app, cb) { super(app); this.cb = cb; }
  onOpen() {
    this.titleEl.setText("Compare two versions");
    const f = this.contentEl.createDiv("rnd-refs");
    f.createEl("label", { text: "Before (commit hash, HEAD~1, branch, …)" }); const a = f.createEl("input", { type: "text", value: "HEAD" });
    f.createEl("label", { text: "After (leave empty for the current file)" }); const b = f.createEl("input", { type: "text" });
    const go = () => { this.close(); this.cb(a.value.trim(), b.value.trim()); };
    f.createEl("button", { text: "Compare", cls: "mod-cta" }).onclick = go;
    this.scope.register([], "Enter", () => { go(); return false; });
    a.focus();
  }
  onClose() { this.contentEl.empty(); }
}

module.exports = class RenderedNoteDiff extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.addSettingTab(new SettingsTab(this.app, this));
    this.registerView(VIEW_TYPE, (leaf) => new ComparePane(leaf));
    const active = (check, fn) => { const f = this.app.workspace.getActiveFile(); if (!f || f.extension !== "md") return false; if (!check) fn(f); return true; };
    this.addCommand({ id: "compare-with-last-commit", name: "Compare current note with last commit", checkCallback: (c) => active(c, f => this.compareFile(f, "HEAD", "")) });
    this.addCommand({ id: "compare-with-commit", name: "Compare current note with a commit…", checkCallback: (c) => active(c, f => this.history(f)) });
    this.addCommand({ id: "compare-two-versions", name: "Compare two versions of current note…", checkCallback: (c) => active(c, f => new RefModal(this.app, (a, b) => this.compareFile(f, a, b)).open()) });
    this.registerEvent(this.app.workspace.on("file-menu", (menu, f) => {
      if (!(f instanceof TFile) || f.extension !== "md") return;
      menu.addItem(i => i.setTitle("Compare with a commit…").setIcon("git-compare").onClick(() => this.history(f)));
    }));
    this.app.workspace.onLayoutReady(() => this.updateHeaderButtons());
    this.registerEvent(this.app.workspace.on("layout-change", () => this.updateHeaderButtons()));
  }
  // A "compare with a commit" button in each note's header (optional)
  updateHeaderButtons() {
    this.app.workspace.getLeavesOfType("markdown").forEach(l => {
      const v = l.view; if (!(v instanceof MarkdownView)) return;
      if (!this.settings.headerButton) { if (v._rndBtn) { v._rndBtn.remove(); delete v._rndBtn; } return; }
      if (!v._rndBtn) v._rndBtn = v.addAction("git-compare", "Compare with a commit", () => v.file && this.history(v.file));
    });
  }
  history(f) {
    const m = new HistoryModal(this, f);
    if (!m.items.length) { new Notice(noVersionText(f)); return; }
    m.open();
  }
  versions(file) {
    const out = { commits: [], repo: null, rel: null };
    try { const { repo, rel } = locate(this.app, file); out.repo = repo; out.rel = rel; out.commits = fileLog(repo, rel); } catch (e) { /* not in a git repository */ }
    return out;
  }
  // L: commit hash; R: '' (current file) or commit hash. Only "commit vs current file" can be reverted; the rest is read-only
  async makeOpt(file, L, R, hintL, hintR) {
    try {
      const vs = this.versions(file);
      if (!vs.repo) { new Notice("This note is not in a git repository."); return null; }
      const c = (h) => vs.commits.find(x => x.hash === h), lab = (h, hint) => { const x = c(h); return x ? `${x.date} · ${x.subj.slice(0, 30)}` : hint || h.slice(0, 10); };
      const show = (h) => gitShow(vs.repo, h, (c(h) || {}).rel || vs.rel);
      const before = show(L), after = R ? show(R) : await this.app.vault.read(file);
      if (before === after) { new Notice("The two versions are identical."); return null; }
      return { title: file.basename, before, after, file: R ? null : file, editable: !R, srcFile: file, selL: L, selR: R || "", sourcePath: file.path,
        leftLabel: lab(L, hintL), rightLabel: R ? lab(R, hintR) : "Current file" };
    } catch (e) { reportCompareError(e, file); return null; }
  }
  async compareFile(file, refA, refB) {
    try {
      const vs = this.versions(file);
      if (!vs.repo) { new Notice("This note is not in a git repository."); return; }
      // Same message as the commit picker: a note that was never committed has no version to compare with.
      if (!vs.commits.length) { new Notice(noVersionText(file)); return; }
      const rp = (r) => execFileSync("git", ["-C", vs.repo, "rev-parse", "--verify", r + "^{commit}"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      const o = await this.makeOpt(file, rp(refA || "HEAD"), refB ? rp(refB) : "", refA || "HEAD", refB);
      if (o) this.openCompare(o);
    } catch (e) { reportCompareError(e, file); }
  }
  openCompare(opt) { const m = new CompareModal(this, opt); m.open(); return m; }
  async openPopout(opt) {
    opt.plugin = this;
    const leaf = this.app.workspace.openPopoutLeaf({ size: { width: 1800, height: 1050 } });
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
    leaf.view.setData(opt);
    // The size option of openPopoutLeaf may not apply; resize the new window directly (the OS keeps it on screen)
    const w = leaf.view.containerEl.ownerDocument.defaultView;
    if (w && w !== window) {
      const W = Math.round(w.screen.availWidth * 0.92), H = Math.round(w.screen.availHeight * 0.9);
      w.resizeTo(W, H); w.moveTo(Math.round((w.screen.availWidth - W) / 2), Math.round((w.screen.availHeight - H) / 2));
    }
    return leaf;
  }
  onunload() {
    this.app.workspace.getLeavesOfType("markdown").forEach(l => { const v = l.view; if (v && v._rndBtn) { v._rndBtn.remove(); delete v._rndBtn; } });
  }
};
