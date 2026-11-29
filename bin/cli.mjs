#!/usr/bin/env node
import { run } from "../src/server.mjs";

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help") || !args.length) {
  console.error("Usage: obsidian-vault-guard-mcp <vault-folder> [--allow-write]\n\nRead-only by default. Notes marked `private: true` or listed in the vault's .agentignore are never shown.");
  process.exit(args.length ? 0 : 1);
}
const vault = args.find((a) => !a.startsWith("--"));
if (!vault) { console.error("Give the vault folder first."); process.exit(1); }
try { await run(vault, { allowWrite: args.includes("--allow-write") }); }
catch (e) { console.error(e.message); process.exit(1); }
