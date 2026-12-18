#!/usr/bin/env bash
# Builds a throwaway local Postgres with the app's schema, for the README screenshots. Needs the Postgres 16
# server binaries. Nothing here touches the live Supabase project.
set -euo pipefail
cd "$(dirname "$0")"
BIN=${PGBIN:-/usr/lib/postgresql/16/bin}
DIR=${NR_PGHOST:-/tmp/nr-demo}
PORT=${NR_PGPORT:-5544}
RUN=""; [ "$(id -u)" = 0 ] && RUN="runuser -u postgres --"   # Postgres refuses to run as root
mkdir -p "$DIR"; [ -z "$RUN" ] || chown postgres "$DIR"
if [ ! -d "$DIR/pg" ]; then $RUN "$BIN/initdb" -D "$DIR/pg" -A trust -U postgres >/dev/null; fi
$RUN "$BIN/pg_ctl" -D "$DIR/pg" -o "-p $PORT -k $DIR" -l "$DIR/pg.log" -w start || true
P="psql -h $DIR -p $PORT -U postgres -q"
$P -c "drop database if exists nr" -c "create database nr"
P="$P -d nr"
$P -f prelude.sql
# the baseline asks for pg_cron and Vault, which the prelude stands in for
sed -e '/^create extension if not exists pg_cron;/d' -e '/^create extension if not exists supabase_vault/d' ../../supabase/migrations/20261213000000_baseline.sql | $P >/dev/null 2>&1 || true
$P -c "select vault.create_secret('demo-pepper', 'pin_pepper')" >/dev/null
for f in ../../supabase/migrations/*.sql; do case "$f" in *_baseline.sql) continue;; esac; $P -f "$f" >/dev/null; done
echo "Local database ready on $DIR:$PORT. Next: node seed.js, then node capture.js"
