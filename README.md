# context-world

A shared, hierarchical file system on a server, built for AI agents to navigate over MCP and for people to build things in: pages (HTML with `fs:` references) and apps (a frontend, sandboxed server functions and SQLite).

## Run it

Requirements: Node 24+, pnpm, Docker.

```bash
docker compose up -d      # Postgres on :5442, S3 (RustFS) on :9100
pnpm install
cp .env.example .env      # fill in BETTER_AUTH_SECRET, INTERNAL_SECRET, OPENAI_API_KEY
pnpm dev                  # migrates, then server :4100, worker, runner :4200, web :4000
```

Open http://localhost:4000. With `AUTH_DEV_LOGIN=1` you can log in by name; otherwise configure Google or GitHub OAuth in `.env`. Pages and apps live on `*.pages.localhost:4100` and `*.apps.localhost:4100`. Chrome and Firefox resolve `*.localhost` by themselves; Safari does not.

Try the examples in your own root:

```bash
pnpm seed:examples <your-handle>
```

## Connect Claude

The MCP endpoint is `http://localhost:4000/mcp` (OAuth with dynamic client registration). In Claude Code:

```bash
claude mcp add --transport http context-world http://localhost:4000/mcp
```

Then run `/mcp` in Claude Code to log in. Claude Desktop and claude.ai need the server on a public HTTPS URL: set `PUBLIC_URL`, `PAGES_DOMAIN`, `APPS_DOMAIN` and `ORIGIN_SCHEME=https` and put a TLS proxy in front.

## Tests

```bash
pnpm test        # Vitest against a fresh cw_test database and the S3 test bucket
pnpm typecheck
```

See `CLAUDE.md` for the layout, the rules the code follows and the decisions taken where the spec was open. Docs for agents live in `system/docs/` and are mirrored into `/system/docs`.
