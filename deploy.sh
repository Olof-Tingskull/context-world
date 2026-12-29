#!/usr/bin/env bash
# Sends the code to the home lab and rebuilds. The database, files and .env on the server are left alone.
#   ./deploy.sh                  deploy
#   ./deploy.sh set NAME...      ask for settings (typing is hidden), save them in the server's .env and restart
set -euo pipefail
HOST="${HOST:-home-lab}"
DIR="${DIR:-projects/context-world}"
cd "$(dirname "$0")"

up='P=""; grep -qs "^TUNNEL_TOKEN=." .env && P="--profile tunnel"
  grep -qs "^BACKUP_S3_SECRET_KEY=." .env && P="$P --profile backup"
  docker compose -f compose.prod.yaml $P up -d --remove-orphans'

if [[ "${1:-}" == "set" ]]; then
  shift
  lines=""
  for name in "$@"; do
    [[ "$name" =~ ^[A-Z][A-Z0-9_]*$ ]] || { echo "Not a setting name: $name"; exit 1; }
    read -rsp "$name: " value; echo
    [[ "$value" =~ ^[A-Za-z0-9._:/+=-]+$ ]] || { echo "Empty or unexpected characters. Nothing was saved."; exit 1; }
    lines+="$name=$value"$'\n'
  done
  # Values travel on stdin so they never show up in a process list.
  printf '%s' "$lines" | ssh "$HOST" "set -e; cd $DIR; umask 077; new=\$(cat); touch .env
  names=\$(printf '%s\n' \"\$new\" | cut -d= -f1 | paste -sd'|' -)
  { grep -vE \"^(\$names)=\" .env || true; printf '%s\n' \"\$new\"; } > .env.new && mv .env.new .env
  $up"
  exit
fi

# Unpacked next to the running copy and then swapped in, so files deleted here disappear there too. .env is carried over.
COPYFILE_DISABLE=1 tar --no-xattrs -cz --exclude node_modules --exclude .next --exclude ./.data --exclude './.env*' \
  --exclude .git --exclude .claude --exclude .DS_Store --exclude '*.tsbuildinfo' -f - . |
  ssh "$HOST" "set -e; umask 022; rm -rf $DIR.new; mkdir -p $DIR $DIR.new; tar -xzf - -C $DIR.new
  test -f $DIR.new/compose.prod.yaml
  if [ -f $DIR/.env ]; then cp -p $DIR/.env $DIR.new/.env; fi
  rm -rf $DIR.old; mv $DIR $DIR.old; mv $DIR.new $DIR; rm -rf $DIR.old"
ssh "$HOST" "set -e; umask 022; cd $DIR; touch .env; chmod 600 .env
  # Passwords and signing keys are created the first time.
  for name in POSTGRES_PASSWORD S3_SECRET_KEY BETTER_AUTH_SECRET INTERNAL_SECRET BACKUP_PASSWORD; do
    grep -qs \"^\$name=.\" .env || echo \"\$name=\$(openssl rand -hex 32)\" >> .env
  done
  chmod 644 deploy/cloudflared.yml
  docker compose -f compose.prod.yaml --profile backup build
  $up
  # Picks up a changed deploy/cloudflared.yml.
  if grep -qs \"^TUNNEL_TOKEN=.\" .env; then docker compose -f compose.prod.yaml \$P restart tunnel; fi
  docker image prune -f >/dev/null
  docker compose -f compose.prod.yaml ps -a --format '{{.Service}}: {{.Status}}'"
