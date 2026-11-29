// Tool logic: pure functions over a Vault. The MCP wiring lives in server.mjs.
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { splitFrontmatter, WIKILINK_RE } from "./vault.mjs";

const MAX_LINKS = 8;
const STOP = new Set("the and for with that this from have are was were not but you your they their will would there what when which about into than then them also been more some such only over just like can has had its our out use used using".split(" "));
const words = (t) => new Set((t.toLowerCase().match(/[a-zà-ÿ]{4,}/g) ?? []).filter((w) => !STOP.has(w)));
const clip = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);

export function overview(v, { days = 7 } = {}) {
  const ns = v.notes();
  const since = Date.now() - days * 864e5;
  const tags = new Map();
  let tasks = 0;
  for (const n of ns) { n.tags().forEach((t) => tags.set(t, (tags.get(t) ?? 0) + 1)); tasks += n.openTasks().length; }
  return {
    notes: ns.length, hidden_from_agents: v.notes({ all: true }).length - ns.length, open_tasks: tasks,
    top_tags: [...tags].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([tag, count]) => ({ tag, count })),
    changed_last_days: days,
    recent: ns.filter((n) => n.mtime >= since).sort((a, b) => b.mtime - a.mtime).slice(0, 20).map((n) => ({ path: n.rel, modified: new Date(n.mtime).toISOString().slice(0, 10) })),
  };
}

export function search(v, query, limit = 10) {
  const q = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!q.length) return [];
  const out = [];
  for (const n of v.notes()) {
    const hay = (n.name + "\n" + n.text).toLowerCase();
    if (!q.every((w) => hay.includes(w))) continue;
    const score = q.reduce((s, w) => s + (n.name.toLowerCase().includes(w) ? 5 : 0) + (hay.split(w).length - 1), 0);
    const i = hay.indexOf(q[0]);
    out.push({ path: n.rel, score, snippet: clip(n.text.slice(Math.max(0, i - 60 - n.name.length - 1), i + 140 - n.name.length - 1).replace(/\s+/g, " "), 200) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function readNote(v, ref, maxChars = 20000) {
  const n = v.find(ref);
  return { path: n.rel, frontmatter: n.frontmatter, tags: n.tags(), links: [...new Set(n.links())], content: clip(n.body, maxChars) };
}

export function brokenLinks(v, ref) {
  const ok = v.resolver();
  const ns = ref ? [v.find(ref)] : v.notes();
  const out = [];
  for (const n of ns) for (const l of new Set(n.links())) if (!ok(l)) out.push({ note: n.rel, link: l });
  return out;
}

/** Where an existing note could be linked: first plain mention of each other visible note's name or alias. */
export function linkCandidates(v, ref) {
  const n = v.find(ref);
  const body = n.body;
  const out = [];
  const skip = protectedRanges(body);
  const targets = v.notes().filter((m) => m.rel !== n.rel);
  for (const m of targets) {
    for (const phrase of [m.name, ...m.aliases()]) {
      if (phrase.length < 4) continue;
      const re = new RegExp(`(?<![\\w])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, "i");
      const hit = re.exec(body);
      if (hit && !inRanges(skip, hit.index)) { out.push({ phrase: hit[0], target: m.name, offset: hit.index }); break; }
    }
  }
  return out.sort((a, b) => a.offset - b.offset).slice(0, MAX_LINKS).map(({ phrase, target }) => ({ phrase, target }));
}

function protectedRanges(body) {
  const r = [];
  for (const re of [/%%[\s\S]*?%%/g, /<[^>\n]+>/g, /^\s*\|.*\|\s*$/gm, /```[\s\S]*?```/g, /`[^`\n]*`/g, /\[\[[^\]]*\]\]/g, /\[[^\]]*\]\([^)]*\)/g, /^#{1,6} .*$/gm, /https?:\/\/\S+/g])
    for (const m of body.matchAll(re)) r.push([m.index, m.index + m[0].length]);
  return r;
}
const inRanges = (rs, i) => rs.some(([a, b]) => i >= a && i < b);

// Plain-text view with link syntax removed, to prove no word was changed.
function plain(t) {
  return t.replace(/\[\[([^\]|\n]+?)(?:\|([^\]\n]*))?\]\]/g, (_, target, alias) => alias ?? target);
}

/** Add wikilinks around phrases already in the note. Dry run unless write is allowed AND requested. */
export function applyLinks(v, ref, links, { write = false, allowWrite = false } = {}) {
  const n = v.find(ref);
  if (links.length > MAX_LINKS) throw new Error(`At most ${MAX_LINKS} links per call.`);
  const [, body0] = splitFrontmatter(n.text);
  const ok = v.resolver();
  let body = body0;
  const added = [];
  for (const { phrase, target } of links) {
    if (!ok(target) || !v.notes().some((m) => m.name.toLowerCase() === target.toLowerCase() || m.aliases().some((a) => a.toLowerCase() === target.toLowerCase())))
      throw new Error(`"${target}" is not a note you can link to.`);
    const re = new RegExp(`(?<![\\w])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, "i");
    const skip = protectedRanges(body);
    let from = 0, hit;
    while ((hit = re.exec(body.slice(from)))) { const idx = from + hit.index; if (!inRanges(skip, idx) && !inRanges(skip, idx + hit[0].length - 1)) { hit = { index: idx, 0: hit[0] }; break; } from = idx + 1; hit = null; }
    if (!hit) throw new Error(`Phrase not found as plain text: "${phrase}"`);
    const text = hit[0];
    const real = v.notes().find((m) => m.name.toLowerCase() === target.toLowerCase())?.name ?? v.notes().find((m) => m.aliases().some((a) => a.toLowerCase() === target.toLowerCase()))?.name;
    const link = text === real ? `[[${real}]]` : `[[${real}|${text}]]`;
    body = body.slice(0, hit.index) + link + body.slice(hit.index + text.length);
    added.push(link);
  }
  const verified = plain(body) === plain(body0);
  if (!verified) throw new Error("Verification failed: wording would change. Nothing written.");
  const result = { path: n.rel, added, verified: "no word, heading or property changed", written: false };
  if (write) {
    if (!allowWrite) return { ...result, note: "Dry run. Writing is off: start the server with --allow-write to save." };
    const head = n.text.slice(0, n.text.length - body0.length);
    fs.writeFileSync(n.abs, head + body);
    result.written = true;
  }
  return result;
}

export function tagSuggestions(v, ref, limit = 5) {
  const n = v.find(ref);
  const mine = new Set(n.tags());
  const myWords = words(n.name + " " + n.body);
  const vocab = new Map();
  for (const m of v.notes()) {
    if (m.rel === n.rel) continue;
    const w = words(m.name + " " + m.body);
    let inter = 0; for (const x of myWords) if (w.has(x)) inter++;
    const sim = inter / (myWords.size + w.size - inter || 1);
    for (const t of m.tags()) { const e = vocab.get(t) ?? { count: 0, score: 0 }; e.count++; e.score += sim; vocab.set(t, e); }
  }
  return {
    path: n.rel, current_tags: [...mine],
    suggestions: [...vocab].filter(([t]) => !mine.has(t)).map(([tag, e]) => ({ tag, used_by: e.count, score: +(e.score / Math.sqrt(e.count)).toFixed(3) }))
      .filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, limit),
    note: "Only tags that already exist in the vault are suggested.",
  };
}

export function projectStatus(v, { folder, tag, days = 14 } = {}) {
  const f = folder ? folder.replace(/^\/+|\/+$/g, "") + "/" : null;
  if (f && f.split("/").includes("..")) throw new Error("Path outside the vault.");
  const ns = v.notes().filter((n) => (!f || n.rel.startsWith(f)) && (!tag || n.tags().some((t) => t === tag || t.startsWith(tag + "/"))));
  const since = Date.now() - days * 864e5;
  return {
    notes: ns.length,
    changed_recently: ns.filter((n) => n.mtime >= since).sort((a, b) => b.mtime - a.mtime).map((n) => ({ path: n.rel, modified: new Date(n.mtime).toISOString().slice(0, 10) })),
    open_tasks: ns.flatMap((n) => n.openTasks().map((t) => ({ path: n.rel, task: clip(t.replace(/^\s*[-*]\s+\[ \]\s/, ""), 160) }))).slice(0, 100),
  };
}

const TOP = new Set(["filters", "formulas", "properties", "views", "summaries"]);
const VIEW_TYPES = new Set(["table", "cards", "list", "map"]);
export function validateBase(v, ref) {
  let r = String(ref).replace(/\\/g, "/").replace(/^\/+/, "");
  if (r.split("/").includes("..") || !r.endsWith(".base")) throw new Error("Give a path to a .base file inside the vault.");
  const abs = path.join(v.root, v.walk(".base").find((f) => f.toLowerCase() === r.toLowerCase()) ?? r);
  if (v.pathExcluded(r, path.basename(r, ".base")) || !v.walk(".base").some((f) => f.toLowerCase() === r.toLowerCase())) throw new Error(`File not found: ${ref}`);
  if (!fs.existsSync(abs)) throw new Error(`File not found: ${ref}`);
  const text = fs.readFileSync(abs, "utf8");
  const errors = [], warnings = [];
  let data;
  try { data = YAML.parse(text); } catch (e) { return { path: r, ok: false, errors: [`Not valid YAML: ${String(e.message).split("\n")[0]}`], warnings }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) errors.push("The file must be a YAML mapping.");
  else {
    for (const k of Object.keys(data)) if (!TOP.has(k)) errors.push(`Unknown top-level key: ${k}`);
    if (!Array.isArray(data.views) || !data.views.length) errors.push('"views" must be a non-empty list.');
    const formulas = new Set(Object.keys(data.formulas ?? {}));
    (data.views ?? []).forEach((vw, i) => {
      if (!vw || typeof vw !== "object") return errors.push(`View ${i + 1} is not a mapping.`);
      if (!VIEW_TYPES.has(vw.type)) errors.push(`View ${i + 1}: type must be one of ${[...VIEW_TYPES].join(", ")}.`);
      if (!vw.name) errors.push(`View ${i + 1} has no name.`);
    });
    for (const m of text.matchAll(/formula\.([A-Za-z_]\w*)/g)) if (!formulas.has(m[1])) errors.push(`formula.${m[1]} is used but not defined.`);
    const known = new Set(v.notes().flatMap((n) => Object.keys(n.frontmatter)));
    for (const m of new Set([...text.matchAll(/\bnote\.([A-Za-z_][\w-]*)/g)].map((x) => x[1]))) if (!known.has(m)) warnings.push(`note.${m}: no visible note has this property.`);
  }
  return { path: r, ok: errors.length === 0, errors: [...new Set(errors)], warnings };
}
