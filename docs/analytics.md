# Analytics (PostHog, EU)

Product analytics through [PostHog](https://posthog.com) on its **EU cloud** (`eu.posthog.com`; data stays in the EU).
The code is `analytics.js`; the rest of the app only calls `track()`, `identify()` and `forget()`.

## Switching it on

1. Create a project at <https://eu.posthog.com> and copy its **Project API key** (starts with `phc_`; it is meant to be public).
2. Put it in `config.js` as `posthogKey`. With the key empty nothing loads and nothing is sent.
3. In PostHog, Project settings: turn on **Session replay**, **Heatmaps** and **Autocapture** (the app asks for them, the project has to allow them).

## What is kept, and what is not

- A person is known only by their **account id**. No name, username or PIN is ever sent.
- Replays mask every input (PINs, quotes, feedback, search) and the text people wrote (quotes, pitches, bios, names).
  Add `data-ph-mask` to any new element that shows something written by a person, `data-ph-block` to hide one entirely.
- Clicks are recorded as which element was tapped, not its text (`mask_all_text`).
- Invite codes (`?join=`) are stripped from recorded addresses.
- Browsers that send Do Not Track are left alone, and Profile, under Account, has a **Help improve Merly** screen to turn it off (`localStorage` `analytics-off`).
- Event properties are ids, counts and choices, never what someone typed.

## Events

| Event | When |
| --- | --- |
| `join_flow_opened` / `join_step_done` / `join_flow_done` / `join_flow_abandoned` | start, join or sign in sheet (`mode`: profile, create, invite, signin, code) |
| `club_opened` | entering a club |
| `suggest_opened` / `edit_form_opened` | the book form |
| `match_confirmed` | "Is this the one?" answered yes |
| `book_suggested` | a suggestion saved |
| `top_list_saved` | the top list saved (`picks`) |
| `read_mark_added` / `read_mark_removed` | "I've read it" |
| `meeting_saved` | a meeting planned or changed |
| `quote_saved` | a quote added |
| `feedback_sent` | in-app feedback (`kind`, `shots`) |

Page views follow the address (`capture_pageview: "history_change"`); taps feed heatmaps and autocapture.
Useful first insights: a funnel `join_flow_opened → join_flow_done`, and `suggest_opened → book_suggested`.
