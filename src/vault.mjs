// Vault access. Pure Node, no Obsidian needed. Everything private is filtered out HERE,
// so no tool can leak a note that `.agentignore` or `private: true` hides.
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

const SKIP_DIRS = new Set(["node_modules", ".git", ".obsidian", ".trash"]);
const CODE_RE = /```[\s\S]*?```|`[^`\n]*`/g;
export const WIKILINK_RE = /(!?)\[\[([^\]|#^\n]+)(?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;
const INLINE_TAG_RE = /(?:^|\s)#([A-Za-z][\w/-]*)/g;
const TASK_RE = /^\s*[-*]\s+\[ \]\s/;

export function splitFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  return m ? [m[1], text.slice(m[0].length)] : ["", text];
}

function globToRe(g) {
  const s = g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*");
  return new RegExp("^" + s + "$", "i"); // case-insensitive: hide more, never less
}

export class Note {
  constructor(root, rel) {
    this.root = root; this.rel = rel;
    this.name = path.basename(rel, ".md");
    this.abs = path.join(root, rel);
    this.mtime = fs.statSync(this.abs).mtimeMs;
    this._text = null; this._fm = null; this.fmInvalid = false;
  }
  get text() { return (this._text ??= fs.readFileSync(this.abs, "utf8").replace(/^\uFEFF/, "")); }
  get frontmatter() {
    if (!this._fm) {
      try { const v = YAML.parse(splitFrontmatter(this.text)[0]); this._fm = v && typeof v === "object" ? v : {}; }
      catch { this._fm = {}; this.fmInvalid = true; }
    }
    return this._fm;
  }
  get body() { return splitFrontmatter(this.text)[1]; }
  tags() {
    const fm = [].concat(this.frontmatter.tags ?? [], this.frontmatter.tag ?? [])
      .flatMap((t) => String(t).split(/[,\s]+/)).map((t) => t.replace(/^#/, "")).filter(Boolean);
    const inline = [...this.body.replace(CODE_RE, "").matchAll(INLINE_TAG_RE)].map((m) => m[1]);
    return [...new Set([...fm, ...inline])];
  }
  aliases() { return [].concat(this.frontmatter.aliases ?? [], this.frontmatter.alias ?? []).map(String).filter(Boolean); }
  links() { return [...this.text.replace(CODE_RE, "").matchAll(WIKILINK_RE)].map((m) => m[2].trim()).filter(Boolean); }
  openTasks() { return this.body.replace(CODE_RE, "").split("\n").filter((l) => TASK_RE.test(l)).map((l) => l.trimEnd()); }
}

export class Vault {
  constructor(root) {
    this.root = path.resolve(root);
    if (!fs.existsSync(this.root) || !fs.statSync(this.root).isDirectory()) throw new Error(`Vault folder not found: ${root}`);
    const f = path.join(this.root, ".agentignore");
    const lines = fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").map((l) => l.trim()) : [];
    this.patterns = lines.filter((l) => l && !l.startsWith("# ") && !l.startsWith("//"));
  }
  walk(ext) {
    const out = [];
    const rec = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.isSymbolicLink()) continue; // never follow links out of the vault
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) rec(path.join(dir, e.name)); }
        else if (!ext || e.name.endsWith(ext)) out.push(path.relative(this.root, path.join(dir, e.name)).split(path.sep).join("/"));
      }
    };
    rec(this.root);
    return out;
  }
  /** Path-only rules of .agentignore (globs; a pattern without "/" matches at any depth). */
  pathExcluded(rel, name = path.basename(rel, ".md")) {
    return this.patterns.some((raw) => {
      if (raw.startsWith("#")) return false;
      const pat = raw.replace(/^\/+/, "");
      const dir = pat.replace(/\/$/, "");
      const any = dir.includes("/") ? "" : "**/";
      return globToRe(pat).test(rel) || globToRe(dir + "/**").test(rel) || globToRe(any + pat).test(rel) || globToRe(any + dir + "/**").test(rel) || name.toLowerCase() === pat.toLowerCase();
    });
  }
  isExcluded(note) {
    const p = note.frontmatter.private;
    if (note.fmInvalid || p === true || ["true", "yes"].includes(String(p).toLowerCase())) return true; // unreadable properties: fail closed
    const tags = note.tags().map((t) => t.toLowerCase());
    if (this.pathExcluded(note.rel, note.name)) return true;
    return this.patterns.some((pat) => {
      if (!pat.startsWith("#")) return false;
      const t = pat.slice(1).toLowerCase();
      return tags.some((x) => x === t || x.startsWith(t + "/"));
    });
  }
  /** Visible notes only. `all: true` is for resolving link names, never for showing content. */
  notes({ all = false } = {}) {
    const ns = [];
    for (const r of this.walk(".md")) { try { ns.push(new Note(this.root, r)); } catch { /* broken link or unreadable file: skip */ } }
    return all ? ns : ns.filter((n) => { try { return !this.isExcluded(n); } catch { return false; } }); // unreadable: hide
  }
  /** Resolve a user-given path or name to a visible note, or throw. Blocks path traversal. */
  find(ref) {
    let r = String(ref).replace(/\\/g, "/").replace(/^\/+/, "");
    if (r.split("/").includes("..")) throw new Error("Path outside the vault.");
    if (!r.endsWith(".md")) r += ".md";
    const vis = this.notes();
    const hit = vis.find((n) => n.rel.toLowerCase() === r.toLowerCase()) ?? vis.find((n) => n.name.toLowerCase() === path.basename(r, ".md").toLowerCase());
    if (!hit) throw new Error(`Note not found (or hidden from agents): ${ref}`);
    return hit;
  }
  /** f(link) -> true when it resolves to a note (hidden ones count: the link is not broken), alias or file. */
  resolver() {
    const names = new Set(), paths = new Set();
    for (const n of this.notes({ all: true })) {
      names.add(n.name.toLowerCase()); paths.add(n.rel.slice(0, -3).toLowerCase());
      n.aliases().forEach((a) => names.add(a.toLowerCase()));
    }
    const others = new Set(this.walk("").filter((f) => !f.endsWith(".md")).map((f) => path.basename(f).toLowerCase()));
    return (link) => {
      let l = link.trim().toLowerCase(); if (l.endsWith(".md")) l = l.slice(0, -3);
      const last = l.split("/").pop();
      return paths.has(l) || names.has(l) || names.has(last) || others.has(last) || others.has(l);
    };
  }
}
