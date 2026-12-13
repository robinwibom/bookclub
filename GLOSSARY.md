# Glossary

- **Account**: one person. An ID, a username and a hashed PIN, for the whole app. No email.
- **Username**: how an account signs in on a new phone, with the PIN. Chosen at sign-up, unique across the app ignoring capitals, never changes, and never shown to anyone else.
- **PIN**: the one 4-digit PIN of an account. It opens every club the person is in.
- **Club**: a group that reads together. It has a name, a colour (or none), a badge and a banner.
- **Membership** (`club_members`): an account in a club, with a display name and a role for that club.
- **Display name**: what a person is called in one club. Unique within the club, and the person can change it whenever. Not the username.
- **Role**: four in all. Reader (the default), moderator and organiser are per club. Admin is not per club: only the service owner (Robin) is one, across the whole app.
- **Organiser**: the top role in one club. Runs the club: members, settings, invite link, history and results. Called admin before ADR 0002.
- **Admin**: the service owner. Resets PINs, renames usernames, deletes accounts and suspends clubs from the Admin screen. Cannot see PINs or anyone's picks and ratings, and is not an organiser of any club.
- **Forgot PIN request**: a person's request, made with their username, that an organiser of one of their clubs confirms or declines. A confirmed request lets the admin reset the PIN.
- **Report**: a club member's note to the admin about their club (a photo, its name or content, spam, something else). One open report per person per club; the admin sees counts and notes, never who sent them.
- **Suspended club**: a club the admin has switched off after a report. Its members still see it on Your clubs and can leave it, but cannot open it or read or write anything in it, and its invite code stops working. Restoring it brings everything back.
- **Temporary PIN**: a random PIN the admin hands over after a reset. The person must choose a new one at the next sign-in.
- **Badge**: a symbol or a photo on the club colour. With no colour, a symbol sits on plain charcoal.
- **Banner**: the club's header. Tinted covers (read, then reading, then suggested), the plain colour, or a photo.
- **Your clubs**: the first screen, listing your clubs.
- **Invite link**: `?join=code`. It opens the club's invite page.
- **Next meeting**: a session; what to read before the next meeting (PR 20).
