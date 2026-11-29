# CLAUDE.md

Repo facts only; the owner's general rules are the Claude project instructions.

## Gate (run before any PR is ready)

```bash
npm ci && npm run check && npm test
```

Smoke test of the real server over stdio: connect an MCP client to `node bin/cli.mjs test/fixture-vault` and call `vault_overview`; `read_note` on `Private/Diary secret` must return an error.

## Architecture

- `src/vault.mjs`: reads the folder. **All privacy filtering lives here** (`Vault.notes()` hides `private: true` and `.agentignore` matches; `find()` blocks path traversal). Tools must never read files except through it.
- `src/tools.mjs`: pure tool logic. `src/server.mjs`: MCP wiring (zod schemas). `bin/cli.mjs`: entry.
- Plain ESM, no build step. Fixture vault in `test/fixture-vault/` (copied from the Agensi skills).

## Publishing

`npm publish` (package `obsidian-vault-guard-mcp`) plus a listing in the MCP registry. Manual, after the gate and an Opus review without blockers.

## Irreversible

- npm publish: a version number can never be reused.
- Public repo: never add a `Claude-Session:` trailer or any claude.ai link to commits, PR titles or PR bodies. This rule beats the default attribution guidance.
- Never put Pro code here. A future Pro (more write tools, team vaults) lives in a private repo; this one stays free.
- `apply_links` must stay dry-run unless the server starts with `--allow-write`, and must keep the "no word changed" check. A test covers both.
