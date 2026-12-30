#!/usr/bin/env bash
# Runs on the home lab, in the checkout kept for production, ~/deploy/context-world: fetches main from GitHub, rebuilds and restarts.
# What runs is always a commit on GitHub. The database, files and .env are left alone.
#   ./deploy.sh                  deploy
#   ./deploy.sh set NAME...      ask for settings (typing is hidden), save them in .env and restart
# From another computer: ssh -t home-lab deploy/context-world/deploy.sh
set -euo pipefail
cd "$(dirname "$0")"
umask 022

fail() { echo "$*" >&2; exit 1; }

# Anywhere else this would create production secrets in a development .env and start a second copy.
SERVER="${DEPLOY_HOST:-home-lab}"
[[ "$(hostname)" == "$SERVER" ]] ||
  fail "This is not $SERVER. Run: ssh -t $SERVER deploy/context-world/deploy.sh (on a new server, set DEPLOY_HOST to its hostname)."
# The home lab also has a clone to develop in. Run from there this would create new secrets and take the site down.
PRODUCTION="$HOME/deploy/context-world"
[[ "$(pwd -P)" == "$(cd "$PRODUCTION" 2>/dev/null && pwd -P)" ]] ||
  fail "$(pwd -P) is not the production checkout. Push to main, then run: $PRODUCTION/deploy.sh"

compose() { docker compose -f compose.prod.yaml "$@"; }
has() { grep -qs "^$1=." .env; }
up() {
  local profiles=()
  if has TUNNEL_TOKEN; then profiles+=(--profile tunnel); fi
  if has BACKUP_S3_SECRET_KEY; then profiles+=(--profile backup); fi
  compose ${profiles[@]+"${profiles[@]}"} up -d --remove-orphans
}

case "${1:-}" in
set)
  shift
  [[ $# -gt 0 ]] || fail "Name at least one setting: ./deploy.sh set NAME..."
  lines=""
  for name in "$@"; do
    [[ "$name" =~ ^[A-Z][A-Z0-9_]*$ ]] || fail "Not a setting name: $name"
    read -rsp "$name: " value; echo
    [[ "$value" =~ ^[A-Za-z0-9._:/+=-]+$ ]] || fail "Empty or unexpected characters. Nothing was saved."
    lines+="$name=$value"$'\n'
  done
  names=$(IFS='|'; echo "$*")
  touch .env
  # printf is built into the shell, so the values never show up in a process list.
  (umask 077; { grep -vE "^($names)=" .env || true; printf '%s' "$lines"; } > .env.new)
  mv .env.new .env
  up
  ;;

"")
  [[ "$(git symbolic-ref --short -q HEAD)" == main ]] || fail "Not on main. Nothing was deployed. Run: git switch main"
  # The image is built from the folder, so anything uncommitted would go live without being on GitHub.
  [[ -z "$(git status --porcelain)" ]] || { git status --short; fail "Uncommitted changes. Nothing was deployed. Commit and push them first."; }
  git pull --ff-only origin main
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse FETCH_HEAD)" ]] || fail "Commits here are not on GitHub. Nothing was deployed. Run: git push"
  # The pull may have changed this script: go on with the new one.
  exec ./deploy.sh --build
  ;;

--build) # The second half of a deploy, never run by hand.
  touch .env; chmod 600 .env
  # Passwords and signing keys are created the first time.
  for name in POSTGRES_PASSWORD S3_SECRET_KEY BETTER_AUTH_SECRET INTERNAL_SECRET BACKUP_PASSWORD; do
    has "$name" || echo "$name=$(openssl rand -hex 32)" >> .env
  done
  chmod 644 deploy/cloudflared.yml
  compose --profile backup build
  up
  # Picks up a changed deploy/cloudflared.yml.
  if has TUNNEL_TOKEN; then compose --profile tunnel restart tunnel; fi
  docker image prune -f >/dev/null
  compose ps -a --format '{{.Service}}: {{.Status}}'
  echo "Deployed $(git log -1 --format='%h %s')"
  ;;

*) fail "Unknown command: $1. Use ./deploy.sh or ./deploy.sh set NAME..." ;;
esac
