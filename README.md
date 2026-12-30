# context-world

A shared, hierarchical file system on a server, built for AI agents to navigate over MCP and for people to build things in: pages (HTML with `fs:` references) and apps (a frontend, sandboxed server functions and SQLite).

The idea behind it, in five parts: [system/README.md](system/README.md).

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

Install or update the finance app (accounts, purchases, receipts) in your root:

```bash
pnpm install:app ekonomi <your-handle>
```

Open `/<your-handle>/apps/ekonomi` in the web UI. Drop CSV exports from the bank, screenshots or receipts on the app. Reading images needs `AI_CLAUDE_HANDLE` (your handle, when the server is signed in to your Claude subscription) or `OPENAI_API_KEY`.

## Production (home lab)

The server has a git checkout for production in `~/deploy/context-world`, where `deploy.sh` runs, and a separate clone to develop in, `~/projects/context-world`. `deploy.sh` fetches `main` from GitHub, builds it and restarts it with `compose.prod.yaml`. Push first, then deploy from any computer:

```bash
ssh -t home-lab deploy/context-world/deploy.sh
```

It stops if the checkout has uncommitted changes or commits that are not on GitHub, so what runs is always a commit there. To go back, `git revert` the commit, push and deploy again.

Do not develop in that checkout: its `.env` holds the production secrets. Use a second clone with its own `.env`.

The site is reached only through the Cloudflare tunnel, at https://context-world.oloftingskull.com.

- Settings live in `.env` on the server. Passwords and signing keys are created the first time. Set others on the server with `./deploy.sh set GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET` (typing is hidden).
- The AI chat runs Claude Code inside the server container, on your own Claude subscription. Sign it in once (open the link it prints, then paste the code back):

  ```bash
  ssh -t home-lab "cd deploy/context-world && docker compose -f compose.prod.yaml exec server claude auth login"
  ```
- The GitHub OAuth app's callback URL is `https://context-world.oloftingskull.com/auth/callback/github`.
- Registration is closed. Give an existing user a GitHub login on the server:
  `docker compose -f compose.prod.yaml exec -w /app/apps/server server ../../node_modules/.bin/tsx src/link-github.ts <handle> <github id>`
- Install an app the same way with `src/install-app.ts <template> <handle>`.
- Data is in the Docker volumes `context-world_pgdata` and `context-world_s3data`. See Backups.

### Backups

The `backup` service (`deploy/backup`) saves the database and all stored files every night, encrypted with restic, to a private bucket in Cloudflare R2. It keeps 14 daily, 8 weekly, 24 monthly and all yearly copies. Every Sunday it restores the newest one into a temporary database and compares every file with its checksum. `BACKUP_ALERT_HANDLE` gets a push notification when either has not succeeded for a while.

- Settings in the server's `.env`: `BACKUP_REPOSITORY` (`s3:https://<account id>.eu.r2.cloudflarestorage.com/context-world-backup`), `BACKUP_ALERT_HANDLE`, and an R2 key that reaches only that bucket: `./deploy.sh set BACKUP_S3_ACCESS_KEY BACKUP_S3_SECRET_KEY`.
- **`BACKUP_PASSWORD` is created on the server and is needed to read the backups. Keep a copy in a password manager**: without it they are worthless if the server is lost.
- By hand: `docker compose -f compose.prod.yaml --profile backup exec backup backup run` (or `verify`).
- To restore on a new server: clone the repository there, put the same values in `.env`, deploy (`DEPLOY_HOST=<its hostname> ./deploy.sh`), run `backup restore` in the service, then `pg_restore --clean --if-exists -d "$DATABASE_URL" /work/restore/db.dump` and `rclone copy /work/restore/objects` to the `context-world` bucket.

## Connect Claude

The MCP endpoint is `<PUBLIC_URL>/mcp`: `https://context-world.oloftingskull.com/mcp` in production, `http://localhost:4000/mcp` locally (OAuth with dynamic client registration). In Claude Code:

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
