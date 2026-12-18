#!/usr/bin/env bash
# Keeps the two sites on Ubbe in step with GitHub:
#   main -> /srv/merly/sites/main   (merlyreads.com)
#   dev  -> /srv/merly/sites/dev    (dev.merlyreads.com)
# Run every minute by merly-update.timer. It only fetches; nothing on GitHub has to reach in.
# Each branch is unpacked into a new folder and the site's link is switched in one step, so a visitor
# never gets half an update. The last 5 versions of each are kept, to roll back by relinking.
set -euo pipefail

ROOT=${MERLY_ROOT:-/srv/merly}
REMOTE=${MERLY_REMOTE:-https://github.com/robinwibom/bookclub.git}
REPO=$ROOT/repo.git
KEEP=5

mkdir -p "$ROOT/releases" "$ROOT/sites"
[ -d "$REPO" ] || git clone --quiet --bare "$REMOTE" "$REPO"
git --git-dir="$REPO" fetch --quiet --prune origin '+refs/heads/main:refs/heads/main' '+refs/heads/dev:refs/heads/dev' || exit 0

for branch in main dev; do
  sha=$(git --git-dir="$REPO" rev-parse --verify --quiet "refs/heads/$branch") || continue
  short=${sha:0:12}
  link="$ROOT/sites/$branch"
  dest="$ROOT/releases/$branch-$short"
  [ "$(readlink -f "$link" 2>/dev/null)" = "$dest" ] && continue

  tmp=$(mktemp -d "$ROOT/releases/.tmp-XXXXXX")
  # Only what a browser needs: the site files and the pictures the changelog uses (docs/changelog,
  # docs/readme), never the database, deploy or notes folders.
  git --git-dir="$REPO" archive "$sha" | tar -x -C "$tmp" \
    --exclude='supabase' --exclude='deploy' --exclude='plans' --exclude='.github' \
    --exclude='docs/adr' --exclude='docs/agents' --exclude='docs/screenshots' --exclude='docs/pr-assets' \
    --exclude='docs/*.md' --exclude='CLAUDE.md' --exclude='GLOSSARY.md' --exclude='CNAME'
  chmod -R a+rX "$tmp"
  rm -rf "$dest"; mv "$tmp" "$dest"
  ln -sfn "$dest" "$link.new" && mv -T "$link.new" "$link"
  echo "$(date -Is) $branch is now $short"

  # keep the newest $KEEP releases of this branch
  ls -1dt "$ROOT/releases/$branch-"* 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -rf
done
