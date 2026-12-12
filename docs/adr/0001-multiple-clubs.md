# 1. Multiple book clubs, one account per person

Status: accepted (design), not built yet. Decided with Robin on 2026-12-12.
Design canvas: https://claude.ai/artifact/AXW8yk3EegesLKfKSe6pCw

## Context

Next Read is a single club today. A **member** is a name + 4-digit PIN, and each
browser (an anonymous Supabase user) is linked to one member through
`member_devices`. Books, picks, ratings, history and Next meeting sessions are
global. People want to be in several clubs, each with its own name, badge and
banner, and Robin wants to store as little personal data as possible.

## Decision

**Accounts.** One account per person. Today's `members` rows are the accounts:
the table keeps its name (renaming it would touch every function for no gain),
and every account keeps its current ID, so picks, ratings and history carry
over. An account holds the hashed PIN and the lockout counters; the name and
role that people see now live per club in `club_members`. `member_devices`
still links a browser to an account.

**Memberships.** `club_members(club_id, account_id, display_name, role, hidden, joined_at)`.
The display name is per club and unique within the club. The roles from PR 19
(reader, moderator, admin) move here, so roles are per club.

**Getting back in on a new phone**, with no email required:
- name and PIN through any of your clubs (as today);
- a 6-digit code shown on a phone that is already signed in, valid for 10 minutes;
- an email, optional, only as a way back if the PIN is forgotten.
Passkeys are not used for now: Supabase passkeys are in beta and need an email
or phone number on the account.

**Clubs.** `clubs(slug, name, colour, badge, symbol, badge photo, banner, banner photo, invite_code)`.
`club_id` is added to `books` and `history`. Picks, ratings, read marks and
sessions follow their book. Only members can read a club. The invite link
(`?join=code`) shows just the badge, banner, name, member count and current read.
Today's address keeps opening the original club, renamed **Next Read**.

**Badge.** A symbol from a small set, or an uploaded photo, on one club colour.
A photo is cropped to a circle on upload and stored once at 512 px. Symbols get
a heavier stroke at 32 px and below. The browser tab icon is made from the badge.

**Banner.** Covers, in this order: read books (newest first), then the current
read, then suggestions. They are tinted with the club colour so text on top stays
readable. A club with no books shows its colour. A photo can be uploaded
instead. Photos are resized in the browser before upload.

**Screens.**
- The app opens on **Your clubs**: one banner card per club, then a
  "Create or join a club" button (Create a club / Join with a code).
- Inside a club: a 156 px banner with the badge, the club name in white and the
  member count, with drop shadows. When you scroll, it folds into a 68 px strip
  showing only the name. Back to Your clubs is top left. Top right is "···", the
  club menu: Invite for everyone; Members, History and Club settings only for
  people who manage the club. The profile lives on Your clubs, not inside a club.
- Back, the profile and the menu sit on the 20 px content edge, centred on the
  folded strip, so nothing moves when the banner folds.

## Migration order

1. Roles (PR 19) and Next meeting (PR 20) go live first.
2. Keep `members` as the accounts, with every ID; add `clubs` and
   `club_members`. Today's club becomes Next Read, and every member joins it
   with their current name and role.
3. Set `club_id` on `books` and `history` to Next Read, then make it required.
4. Every RPC takes the club. One book is read at a time per club, and choosing
   the next book clears picks only in that club.
5. Ship the app: club in the URL, Your clubs, the club screen, the invite page.
6. Drop the old name, role and hidden columns; add the phone codes and optional email after that.

## Still open

- Who may create a new club.
