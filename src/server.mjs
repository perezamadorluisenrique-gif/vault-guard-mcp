import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFileSync } from "node:fs";
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
import { Vault } from "./vault.mjs";
import * as T from "./tools.mjs";

export function buildServer(vaultPath, { allowWrite = false } = {}) {
  const v = new Vault(vaultPath);
  const server = new McpServer({ name: "obsidian-vault-guard", version: pkg.version });
  const reply = (fn) => async (args) => {
    try { return { content: [{ type: "text", text: JSON.stringify(fn(args), null, 2) }] }; }
    catch (e) { return { isError: true, content: [{ type: "text", text: String(e.message) }] }; }
  };
  const ro = { readOnlyHint: true, openWorldHint: false };
  server.registerTool("vault_overview", { description: "Counts, top tags, open tasks and recently changed notes. Start here.", inputSchema: { days: z.number().int().min(1).max(365).optional() }, annotations: ro }, reply((a) => T.overview(v, a)));
  server.registerTool("search_notes", { description: "Find notes containing all the words. Hidden notes never appear.", inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() }, annotations: ro }, reply((a) => T.search(v, a.query, a.limit)));
  server.registerTool("read_note", { description: "Read one note: properties, tags, links and body.", inputSchema: { path: z.string() }, annotations: ro }, reply((a) => T.readNote(v, a.path)));
  server.registerTool("broken_links", { description: "List [[links]] that point to nothing, for one note or the whole vault.", inputSchema: { path: z.string().optional() }, annotations: ro }, reply((a) => T.brokenLinks(v, a.path)));
  server.registerTool("link_candidates", { description: "Phrases in a note that mention other existing notes and could become wikilinks (max 8).", inputSchema: { path: z.string() }, annotations: ro }, reply((a) => T.linkCandidates(v, a.path)));
  server.registerTool("apply_links", {
    description: `Turn phrases of a note into wikilinks to existing notes. Verified: no word, heading or property changes. ${allowWrite ? "Set write=true to save." : "Dry run only: the server was started without --allow-write."}`,
    inputSchema: { path: z.string(), links: z.array(z.object({ phrase: z.string().min(1), target: z.string().min(1) })).min(1).max(8), write: z.boolean().optional() },
    annotations: { readOnlyHint: !allowWrite, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, reply((a) => T.applyLinks(v, a.path, a.links, { write: a.write, allowWrite })));
  server.registerTool("tag_suggestions", { description: "Suggest tags for a note using only tags that already exist in the vault.", inputSchema: { path: z.string() }, annotations: ro }, reply((a) => T.tagSuggestions(v, a.path)));
  server.registerTool("project_status", { description: "Notes changed recently and open tasks, for a folder and/or a tag.", inputSchema: { folder: z.string().optional(), tag: z.string().optional(), days: z.number().int().min(1).max(365).optional() }, annotations: ro }, reply((a) => T.projectStatus(v, a)));
  server.registerTool("validate_base", { description: "Check an Obsidian Bases (.base) file for YAML, structure and undefined formulas before saving it.", inputSchema: { path: z.string() }, annotations: ro }, reply((a) => T.validateBase(v, a.path)));
  return server;
}

export async function run(vaultPath, opts) {
  await buildServer(vaultPath, opts).connect(new StdioServerTransport());
}
