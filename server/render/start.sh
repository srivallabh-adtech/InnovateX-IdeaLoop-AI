#!/usr/bin/env bash
# Render start command (Root Directory: server):   bash render/start.sh
#
# Render's disk is wiped on every deploy, restart and free-tier spin-down. With a backup bucket set
# (NEXUS_BACKUP_BUCKET etc., see README "Hosting on Render"), this script:
#   1. finds the backup that was written to most recently and restores nexus.db from it,
#   2. starts the API under Litestream, which streams every change to a new backup folder for this
#      start (old and new instances overlap during a deploy; separate folders keep them apart).
# If the bucket is set but cannot be read, it stops instead of starting with an empty database.
# Without a bucket it starts the API as before (data lasts only until the next restart).
set -euo pipefail
cd "$(dirname "$0")/.."
export NEXUS_DB="${NEXUS_DB:-$PWD/nexus.db}"
export PORT="${PORT:-8000}"
export FORWARDED_ALLOW_IPS="${FORWARDED_ALLOW_IPS:-*}"   # Render's proxy sets X-Forwarded-For (sign-in audit IPs)
APP=(python -m uvicorn app.main:app --host 0.0.0.0 --port "$PORT")

if [ -z "${NEXUS_BACKUP_BUCKET:-}" ]; then
  echo "WARNING: NEXUS_BACKUP_BUCKET is not set: users, ideas and AI Settings are lost whenever Render restarts the server."
  exec "${APP[@]}"
fi

export NEXUS_BACKUP_PREFIX="${NEXUS_BACKUP_PREFIX:-nexus}"
export NEXUS_BACKUP_REGION="${NEXUS_BACKUP_REGION:-auto}"
export NEXUS_BACKUP_ENDPOINT="${NEXUS_BACKUP_ENDPOINT:-}"
if [ -z "${NEXUS_SECRET:-}" ]; then   # the signing key lives in the bucket next to the backup
  NEXUS_SECRET="$(python render/backup.py secret)"; export NEXUS_SECRET
fi
LS=render/bin/litestream
CFG=render/litestream.yml

latest=$(python render/backup.py latest)            # exits non-zero (and stops the start) if the bucket cannot be read
if [ -n "$latest" ] && [ ! -e "$NEXUS_DB" ]; then
  echo "Restoring the database from backup $NEXUS_BACKUP_PREFIX/$latest ..."
  NEXUS_BACKUP_GENERATION="$latest" "$LS" restore -config "$CFG" "$NEXUS_DB"
  python render/backup.py check "$NEXUS_DB"
elif [ -z "$latest" ]; then
  echo "No backup in the bucket yet: starting with a new database."
fi

export NEXUS_BACKUP_GENERATION="$(date -u +%Y%m%d%H%M%S)-${RENDER_INSTANCE_ID:-$(hostname)}"
python render/backup.py tidy "$NEXUS_BACKUP_GENERATION" || echo "WARNING: could not remove old backups (continuing)."
echo "Backing up every change to $NEXUS_BACKUP_PREFIX/$NEXUS_BACKUP_GENERATION"
python render/backup.py mark "$NEXUS_BACKUP_GENERATION" "$PORT" &   # becomes CURRENT once healthy
exec "$LS" replicate -config "$CFG" -exec "${APP[*]}"
