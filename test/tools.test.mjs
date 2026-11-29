import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Vault } from "../src/vault.mjs";
import * as T from "../src/tools.mjs";

const SRC = fileURLToPath(new URL("./fixture-vault", import.meta.url));
function copy() { const d = fs.mkdtempSync(path.join(os.tmpdir(), "vg-")); fs.cpSync(SRC, d, { recursive: true }); return new Vault(d); }
const v = new Vault(SRC);

test("private notes never appear anywhere", () => {
  const all = JSON.stringify([T.overview(v), T.search(v, "secret"), T.search(v, "diary")]);
  assert.ok(!all.includes("Diary secret"));
  assert.ok(!all.includes("Marked private"));
  assert.ok(!all.includes("Hidden by tag"));
  assert.throws(() => T.readNote(v, "Private/Diary secret.md"), /hidden|not found/i);
  assert.ok(T.overview(v).hidden_from_agents >= 3);
});
test("path traversal is refused", () => {
  assert.throws(() => T.readNote(v, "../../etc/passwd"), /outside/i);
  assert.throws(() => T.validateBase(v, "../x.base"), /inside the vault/i);
});
test("search and read work", () => {
  assert.ok(T.search(v, "kitchen").length >= 1);
  assert.equal(T.readNote(v, "Kitchen renovation").path, "Projects/Kitchen renovation.md");
});
test("broken links and bases validation", () => {
  const bad = T.validateBase(v, "Bases/Broken.base");
  assert.equal(bad.ok, false);
  assert.ok(Array.isArray(T.brokenLinks(v)));
});
test("apply_links: dry run by default, proves wording unchanged, writes only when allowed", () => {
  const w = copy();
  const f = path.join(w.root, "Notes/Reading log.md");
  const before = "---\ntags: [books]\n---\n# Reading log\n\nI finished Dune last week and loved it. See `Dune` in code.\n";
  fs.writeFileSync(f, before);
  const cands = T.linkCandidates(w, "Reading log");
  assert.deepEqual(cands, [{ phrase: "Dune", target: "Dune" }]);
  const dry = T.applyLinks(w, "Reading log", cands, { write: true, allowWrite: false });
  assert.equal(dry.written, false);
  assert.equal(fs.readFileSync(f, "utf8"), before);
  const done = T.applyLinks(w, "Reading log", cands, { write: true, allowWrite: true });
  assert.equal(done.written, true);
  assert.equal(fs.readFileSync(f, "utf8"), before.replace("finished Dune last", "finished [[Dune]] last"));
  assert.throws(() => T.applyLinks(w, "Reading log", [{ phrase: "loved", target: "Diary secret" }]), /not a note you can link/);
  assert.throws(() => T.applyLinks(w, "Reading log", [{ phrase: "zzzz-nope", target: "Dune" }]), /not found/);
});
test("tag suggestions use only existing tags", () => {
  const s = T.tagSuggestions(v, "Quote - Acme");
  const used = new Set(v.notes().flatMap((n) => n.tags()));
  for (const x of s.suggestions) assert.ok(used.has(x.tag));
});
test("project status", () => {
  assert.ok(T.projectStatus(v, { folder: "Projects", days: 3650 }).notes >= 2);
});

test("privacy edge cases fail closed", () => {
  const w0 = copy();
  const put = (r, t) => { fs.mkdirSync(path.dirname(path.join(w0.root, r)), { recursive: true }); fs.writeFileSync(path.join(w0.root, r), t); };
  put("Notes/dup.md", "---\nprivate: true\nprivate: false\n---\nDUPSECRET");
  put("Notes/bom.md", "\uFEFF---\nprivate: true\n---\nBOMSECRET");
  put("Notes/caps.md", "---\ntags: [Secret]\n---\nCAPSSECRET");
  put("Private/sub/deep.md", "DEEPSECRET");
  put("Vault/Hidden/x.md", "ANYDEPTH");
  put("Private/hide.base", "SECRETKEY: 1\n");
  fs.writeFileSync(path.join(w0.root, ".agentignore"), "/Private/\n#secret\nHidden\n");
  fs.symlinkSync("/etc/hostname", path.join(w0.root, "Notes/link.md"));
  fs.symlinkSync("/nonexistent/x.md", path.join(w0.root, "Notes/broken.md"));
  const w = new Vault(w0.root);
  const seen = JSON.stringify([T.search(w, "secret"), T.search(w, "anydepth"), T.overview(w)]);
  for (const x of ["DUPSECRET", "BOMSECRET", "CAPSSECRET", "DEEPSECRET", "ANYDEPTH"]) assert.ok(!seen.includes(x), x);
  assert.equal(T.search(w, "localhost").length + T.search(w, "hostname").length, 0);
  assert.throws(() => T.validateBase(w, "Private/hide.base"), /not found/);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "vg-out-"));
  fs.writeFileSync(path.join(out, "o.base"), "OUTSIDEKEY: 1\n");
  fs.symlinkSync(out, path.join(w0.root, "Ext"));
  assert.throws(() => T.validateBase(new Vault(w0.root), "Ext/o.base"), /not found/);
});
test("alias targets are written as [[Note|text]]", () => {
  const w = copy();
  fs.writeFileSync(path.join(w.root, "Notes/Dune.md"), "---\naliases: [Arrakis saga]\n---\nx");
  fs.writeFileSync(path.join(w.root, "Notes/a.md"), "I like the Arrakis saga a lot.\n");
  const r = T.applyLinks(w, "a", [{ phrase: "Arrakis saga", target: "Arrakis saga" }]);
  assert.deepEqual(r.added, ["[[Dune|Arrakis saga]]"]);
});

test("release review: casing never bypasses .agentignore, blank phrases are refused", () => {
  const w0 = copy();
  fs.writeFileSync(path.join(w0.root, "Private/hide.base"), "SECRETKEY: 1\n");
  fs.mkdirSync(path.join(w0.root, "Journal"));
  fs.writeFileSync(path.join(w0.root, "Journal/day.md"), "CASESECRET");
  fs.writeFileSync(path.join(w0.root, ".agentignore"), "Private/*\njournal/\n");
  const w = new Vault(w0.root);
  assert.throws(() => T.validateBase(w, "private/hide.base"), /not found/);
  assert.equal(T.search(w, "casesecret").length, 0);
  assert.throws(() => T.applyLinks(w, "Kitchen renovation", [{ phrase: "", target: "Dune" }]), /non-empty/);
  assert.throws(() => T.applyLinks(w, "Kitchen renovation", [{ phrase: "kitchen", target: " " }]), /not a note/);
  const hit = T.search(v, "dune").find((r) => r.path === "Books/Dune.md");
  assert.ok(hit && hit.snippet.length > 0);
});

test("server.json matches package.json (MCP registry listing)", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const srv = JSON.parse(fs.readFileSync(new URL("../server.json", import.meta.url), "utf8"));
  assert.equal(srv.name, pkg.mcpName);
  assert.equal(srv.version, pkg.version);
  assert.equal(srv.packages[0].identifier, pkg.name);
  assert.equal(srv.packages[0].version, pkg.version);
  assert.ok(srv.description.length <= 100);
});
