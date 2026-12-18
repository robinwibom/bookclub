#!/usr/bin/env bash
# Nightly backup of production to Ubbe, run by merly-backup.timer.
#   * the database, as a pg_dump custom-format file (restore with pg_restore)
#   * the storage buckets (profile photos, club photos, feedback screenshots), which pg_dump leaves out
# Everything is encrypted with age to the public key in backup.env, so the files on disk can't be read
# without the private key, which should live somewhere else (a password manager), not on Ubbe.
# Kept 30 days. Settings: /etc/merly/backup.env (see backup.env.example).
set -euo pipefail
source /etc/merly/backup.env

OUT=${BACKUP_DIR:-/srv/merly/backups}
DAY=$(date +%Y-%m-%d)
mkdir -p "$OUT/db" "$OUT/storage"
umask 077

# 1. Database. --no-owner/--no-privileges keep it restorable into another project (staging).
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges \
  --schema=public --schema=private --schema=auth --schema=storage \
  | age -r "$AGE_RECIPIENT" > "$OUT/db/merly-$DAY.dump.age"

# 2. Storage files, through Supabase's S3-compatible endpoint (rclone remote "merly", see the README).
for bucket in $BUCKETS; do
  rclone sync --quiet "merly:$bucket" "$OUT/storage/current/$bucket"
done
tar -C "$OUT/storage" -cf - current | age -r "$AGE_RECIPIENT" > "$OUT/storage/storage-$DAY.tar.age"

# 3. Keep 30 days.
find "$OUT/db" "$OUT/storage" -maxdepth 1 -name '*.age' -mtime +30 -delete

echo "$(date -Is) backup done: $(du -sh "$OUT/db/merly-$DAY.dump.age" | cut -f1) database, $(du -sh "$OUT/storage/storage-$DAY.tar.age" | cut -f1) files"
