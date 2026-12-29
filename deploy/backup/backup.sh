#!/bin/sh
# Encrypted backups (restic) of the database and every stored file to a bucket outside this computer.
#   backup loop      every night after 04:00, again after an hour if it failed; the restore test on Sundays
#   backup run       one backup now
#   backup verify    restores the newest backup into a temporary database and compares every file with its checksum
#   backup restore   puts the newest backup in /work/restore (dump: db.dump, files: objects/)
# Settings: DATABASE_URL, S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_KEY, RESTIC_REPOSITORY, RESTIC_PASSWORD, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
set -eu
W=/work
export RESTIC_CACHE_DIR=$W/cache
export RCLONE_CONFIG=/dev/null RCLONE_CONFIG_SRC_TYPE=s3 RCLONE_CONFIG_SRC_PROVIDER=Other RCLONE_CONFIG_SRC_ENDPOINT="$S3_ENDPOINT" \
  RCLONE_CONFIG_SRC_ACCESS_KEY_ID="$S3_ACCESS_KEY" RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="$S3_SECRET_KEY"
say() { echo "[backup] $(date '+%F %T') $*"; }

run() {
  mkdir -p $W/data
  # First run: exit code 10 means there is no repository yet. Anything else is a real error, never a reason to make a new one.
  code=0; restic cat config >/dev/null 2>$W/err || code=$?
  if [ $code = 10 ]; then restic init; elif [ $code != 0 ]; then cat $W/err >&2; return 1; fi
  restic unlock >/dev/null
  # The dump first: stored files never change, so every file it mentions is already in the bucket when they are copied.
  # Not compressed by pg_dump, so that restic only uploads what changed.
  pg_dump --format=custom --compress=0 --file=$W/data/db.dump.new "$DATABASE_URL"
  mv $W/data/db.dump.new $W/data/db.dump
  rclone sync "src:${S3_BUCKET:-context-world}" $W/data/objects --fast-list --checksum --quiet
  (cd $W/data && restic backup --host context-world --tag nightly --quiet db.dump objects)
  restic forget --host context-world --tag nightly --keep-daily 14 --keep-weekly 8 --keep-monthly 24 --keep-yearly 100 --quiet
}

restore() {
  rm -rf $W/restore && mkdir -p $W/restore
  restic restore latest --host context-world --tag nightly --target $W/restore --quiet
}

verify() {
  restic check --read-data-subset=20% --quiet
  restore
  pg=$W/pg; sock=/tmp
  pg_ctl -D $pg stop -m immediate >/dev/null 2>&1 || true
  rm -rf $pg
  initdb -D $pg -U cw --auth=trust >/dev/null
  pg_ctl -D $pg -o "-c listen_addresses='' -k $sock -c fsync=off" -l $W/pg.log -w start >/dev/null
  code=0; compare || code=$?
  pg_ctl -D $pg stop -m immediate >/dev/null
  rm -rf $pg $W/restore
  return $code
}
compare() {
  createdb -h /tmp -U cw restored || return 1
  pg_restore -h /tmp -U cw -d restored --no-owner --exit-on-error $W/restore/db.dump || return 1
  sql() { psql -h /tmp -U cw -d restored -AtqX -c "$1"; }
  sql "select distinct content_hash || '  ' || original_key from file_versions" >$W/sums || return 1
  [ -s $W/sums ] || { say "the restored database has no files"; return 1; }
  (cd $W/restore/objects && sha256sum -c -s $W/sums) || { say "restored files do not match their checksums"; return 1; }
  say "restore test passed: $(sql "select count(*) from nodes where deleted_at is null") nodes, $(wc -l <$W/sums) files identical"
}

# The worker reads this table and notifies when no backup has succeeded for too long.
record() { psql "$DATABASE_URL" -qX -v kind="$1" -v ok="$2" <<'SQL' || say "could not record the result"
insert into backup_runs (kind, ok) values (:'kind', :'ok'::boolean);
SQL
}
job() {
  say "$1 started"
  # A child process, because "set -e" is off inside a function called from "if".
  if "$0" "$1"; then say "$1 done"; record "$1" true; else say "$1 FAILED"; record "$1" false; return 1; fi
}
# Hours since the last success, 9999 if there is none.
age() { psql "$DATABASE_URL" -AtqX -c "select coalesce(floor(extract(epoch from now() - max(created_at)) / 3600), 9999)::int from backup_runs where ok and kind = '$1'" || echo 0; }

case "${1:-loop}" in
  run) run ;;
  verify) verify ;;
  restore) restore; say "restored to $W/restore" ;;
  loop)
    while :; do
      a=$(age run); h=$(date +%H)
      if [ "$a" -ge 26 ] || { [ "$h" = 04 ] && [ "$a" -ge 3 ]; }; then job run || sleep 3600; fi
      a=$(age run); v=$(age verify)
      if [ "$a" -lt 26 ] && { [ "$v" -ge 200 ] || { [ "$h" = 05 ] && [ "$(date +%u)" = 7 ] && [ "$v" -ge 24 ]; }; }; then job verify && restic prune --quiet || sleep 3600; fi
      sleep 300
    done ;;
  *) echo "Unknown command: $1" >&2; exit 2 ;;
esac
