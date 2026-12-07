// "Compare current note with last commit" on a note that was never committed shows the
// same friendly notice as the commit picker, without a raw git error or console.error.
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), os = require("os"), path = require("path");
const Module = require("module"), { execFileSync } = require("child_process");

const notices = [];
class Stub { constructor(app) { this.app = app; } }
const obsidianStub = {
  Plugin: Stub, Modal: Stub, FuzzySuggestModal: Stub, MarkdownView: Stub, ItemView: Stub, Component: Stub,
  PluginSettingTab: Stub, Setting: Stub, TFile: Stub, MarkdownRenderer: {},
  Notice: class { constructor(msg) { notices.push(msg); } },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) { return request === "obsidian" ? obsidianStub : origLoad.call(this, request, ...rest); };
const RenderedNoteDiff = require("../main.js");
Module._load = origLoad;

function makeRepo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rnd-notice-")));
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "committed.md"), "# One\n");
  git("add", "committed.md");
  git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init");
  fs.writeFileSync(path.join(dir, "new.md"), "# New\n");
  return dir;
}
function makePlugin(dir) {
  const app = { vault: { adapter: { getFullPath: (p) => path.join(dir, p) }, read: async (f) => fs.readFileSync(path.join(dir, f.path), "utf8") } };
  const plugin = new RenderedNoteDiff(app, {});
  plugin.openCompare = (opt) => { plugin.opened = opt; };
  return plugin;
}
async function run(fn) {
  notices.length = 0;
  const errors = [], origError = console.error;
  console.error = (...a) => errors.push(a);
  try { await fn(); } finally { console.error = origError; }
  return { notices: notices.slice(), errors };
}

test("Comparing an uncommitted note with the last commit shows a friendly notice", async () => {
  const dir = makeRepo();
  try {
    const plugin = makePlugin(dir);
    const file = { path: "new.md", basename: "new", extension: "md" };
    const r = await run(() => plugin.compareFile(file, "HEAD", ""));
    assert.deepStrictEqual(r.notices, ['"new" has no commits in a git repository, so there is no version to compare with.']);
    assert.strictEqual(r.errors.length, 0, "no console.error");
    assert.ok(!plugin.opened);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("A note missing from the requested commit gets a friendly notice, not the git error", async () => {
  const dir = makeRepo();
  try {
    const plugin = makePlugin(dir);
    const file = { path: "committed.md", basename: "committed", extension: "md" };
    const r = await run(() => plugin.makeOpt(file, execFileSync("git", ["-C", dir, "hash-object", "-t", "tree", "/dev/null"], { encoding: "utf8" }).trim(), ""));
    assert.strictEqual(r.notices.length, 1);
    assert.ok(!/fatal/.test(r.notices[0]), r.notices[0]);
    assert.strictEqual(r.errors.length, 0, "no console.error");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("A committed note still opens the comparison", async () => {
  const dir = makeRepo();
  try {
    fs.writeFileSync(path.join(dir, "committed.md"), "# One changed\n");
    const plugin = makePlugin(dir);
    const file = { path: "committed.md", basename: "committed", extension: "md" };
    const r = await run(() => plugin.compareFile(file, "HEAD", ""));
    assert.deepStrictEqual(r.notices, []);
    assert.ok(plugin.opened && plugin.opened.after.includes("changed"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
