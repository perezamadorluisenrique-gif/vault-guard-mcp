import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Vault } from "../src/vault.mjs";
import * as T from "../src/tools.mjs";

const SRC = new URL("./fixture-vault", import.meta.url).pathname;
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
