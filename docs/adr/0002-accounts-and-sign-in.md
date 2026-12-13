# 2. Accounts: a hidden username, one PIN, four roles, no email

Status: accepted (design), not built yet. Decided with Robin on 2026-12-13. Changes the sign-in and role parts of ADR 0001.

## Context

Next Read was built for friends. To serve other clubs, strangers have to be able to sign in without name collisions, Robin wants to hold as little personal data as possible (GDPR), and he does not want to see passwords or require email.

Signing in by display name and a 4-digit PIN does not survive strangers. `claim_member` tries the PIN against every account that has that name in any club, so with a thousand Annas a random PIN opens someone's account about 1 time in 10, and failed tries lock all of them.

## Decision

**Two names.** Every account has a **username**: chosen at sign-up, unique across the app ignoring capitals, 3 to 20 letters, digits, dots, dashes and underscores, never changeable, never shown to anyone else. Each club membership has a **display name**: unique in that club and changeable at any time. Existing accounts keep their current name as their username (`members.name` becomes `username`, with a unique index). Sign-up asks for a username, a PIN and a display name, pre-filled with the username.

**One PIN per account**, for every club. It is hashed with bcrypt and mixed with a pepper kept in Supabase Vault. Wrong tries lock the account for longer each time (15 minutes, 1 hour, 24 hours). A 4-digit PIN can always be cracked by whoever runs the database; this is accepted for a book club's picks and ratings.

**No email, and no recovery code.** Nothing at sign-up asks for one.

**Four roles.** Reader, moderator and organiser are per club (`club_members.role`; the stored value `admin` becomes `organiser`, and `is_admin(club)` becomes `is_organiser(club)`). Admin is not a club role: a table `service_admins` holds one account, Robin's, added by hand in the SQL editor. The app's database roles have no access to it, and `is_admin()` answers yes or no for the signed-in account. The Admin screen asks for the PIN again to open. It can look up an account by username, see its clubs, reset a PIN, rename a username, delete an account, suspend a club and read reports. It cannot see PINs or hashes, cannot read picks or ratings, and does not make Robin an organiser anywhere.

**Getting back in on a new phone:** username and PIN. If the PIN is forgotten, "Forgot PIN" takes the username and always answers "If that account exists, its organisers have been asked". An organiser of any of the person's clubs confirms or declines it (one confirmation is enough, and a request expires after 7 days). A confirmed request shows on the Admin screen, where Robin makes a random temporary PIN, shown once, that the person must replace at the next sign-in. A History line in each of the person's clubs records the reset. Organisers can no longer set PINs themselves. The phone-to-phone code from ADR 0001 waits until after the beta.

**Leaving.** A person can leave a club and delete their account. Deleting removes memberships, picks, ratings, quotes, the profile photo, the device link and the anonymous sign-in; names in History become "Former member"; books they suggested stay without an owner.

## Considered options

- **Optional email for recovery** (ADR 0001): dropped, to hold no addresses and run no mail provider.
- **Passkeys:** Supabase passkeys are in beta and need a confirmed email or phone, so not now.
- **Recovery code:** rejected. Robin resets PINs, after an organiser confirms the person.
- **Sign in per club (club + name + PIN):** rejected in favour of one username for the whole app.
- **A global admin flag on `members`:** dropped in `roles.sql`; a separate table keeps it away from every query on accounts.

## Consequences

- A person who forgets their username on a new phone can't sign in; it is shown in their Profile on any signed-in device.
- Resets depend on an organiser seeing the request in the app and on Robin acting, so this fits a beta of a few clubs.
- Renaming `admin` to `organiser` touches about 38 places in the SQL and a few strings in the app, and an old browser tab calls the old names until it reloads.
