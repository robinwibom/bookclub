# Merly (bookclub)

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues on robinwibom/bookclub. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Branch and worktree cleanup

Once a pull request is merged, clean up after it as standard practice:

- Delete its branch on GitHub (the repo's "Automatically delete head branches" setting should do this) and the local copy.
- Remove any worktree made for it (`git worktree remove <path>`, then `git worktree prune`).
- Before deleting, confirm the branch tip matches the merged PR head or is an ancestor of `main`. Anything unmerged stays until the owner decides.
- Run `git fetch --prune` so stale remote-tracking branches disappear.

## Database changes

Never change the live database by hand. Add a new file to `supabase/migrations/` named
`<YYYYMMDDHHMMSS>_<name>.sql` and never edit an applied one. Work goes into `dev` (applied to
staging); `main` is applied to production after Robin approves. See `docs/database.md`.
