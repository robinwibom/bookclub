// Product analytics (PostHog, EU cloud): which screens people use, where they get stuck, and a
// replay of taps and scrolls to watch it happen. It stores as little about a person as it can:
//  - someone is known only by their account id (never a name, username or PIN);
//  - every text field is masked in replays, as is text people wrote (quotes, pitches, bios, names);
//  - the clicks it records keep no text, only which element was tapped;
//  - nothing is sent until a project key is set in config.js, or if the browser asks not to be tracked,
//    or if the person turned it off in Profile.
// The rest of the app only calls track(), identify() and forget(); all of them are safe to call anytime.
import { CONFIG } from "./config.js";

const API_HOST = "https://eu.i.posthog.com";
const UI_HOST = "https://eu.posthog.com";
const OFF_KEY = "analytics-off";

// What people wrote themselves: never shown in a replay.
const MASKED_TEXT = [
  ".quote", ".quote-list", ".quote-by", ".pitch", ".pitch-text", ".sheet-pitch", ".person-bio",
  ".person-name", ".profile-username", ".voter-name", ".rx-who", ".mt-who", ".mt-task-who",
  ".mt-face-name", ".admin-name", ".poll-q", ".poll-label", ".poll-names", "[data-ph-mask]",
].join(",");

let ph = null;            // the library, once it has loaded
const waiting = [];       // calls made before it did
let account = null;       // the last id given to identify()

const enabled = () => !!CONFIG.posthogKey && !isOff();

export function isOff() {
  try { return localStorage.getItem(OFF_KEY) === "1"; } catch { return false; }
}

// A join link carries an invite code. It stays out of what is recorded.
function clean(url) {
  if (typeof url !== "string" || !url.includes("join=")) return url;
  try {
    const u = new URL(url);
    u.searchParams.delete("join");
    return u.toString();
  } catch { return url; }
}

function boot() {
  if (!enabled() || ph) return;
  import("./vendor/posthog.js?v=1.464.1").then(({ default: posthog }) => {
    posthog.init(CONFIG.posthogKey, {
      api_host: API_HOST,
      ui_host: UI_HOST,
      defaults: "2025-11-30",
      // A person gets a profile only once they have an account id; visitors are just counted.
      person_profiles: "identified_only",
      persistence: "localStorage",
      respect_dnt: true,
      // Pages are told apart by the app's own screen events plus the address as it changes.
      capture_pageview: "history_change",
      capture_pageleave: true,
      autocapture: { capture_copied_text: false },
      mask_all_text: true,
      mask_all_element_attributes: true,
      enable_heatmaps: true,
      disable_surveys: true,
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: MASKED_TEXT,
        blockSelector: "[data-ph-block]",
      },
      before_send: (event) => {
        if (!event) return event;
        const p = event.properties || {};
        for (const k of ["$current_url", "$referrer", "$initial_referrer", "$session_entry_url"]) if (p[k]) p[k] = clean(p[k]);
        return event;
      },
      loaded: (client) => {
        ph = client;
        if (account) client.identify(account);
        for (const run of waiting.splice(0)) run(client);
      },
    });
  }).catch(() => {}); // blocked by an ad blocker or offline: the app doesn't care
}

// Start once the page has settled, so it never competes with showing the books.
export function startAnalytics() {
  if (!CONFIG.posthogKey) return;
  const go = () => (window.requestIdleCallback ? requestIdleCallback(boot, { timeout: 4000 }) : setTimeout(boot, 1500));
  if (document.readyState === "complete") go();
  else addEventListener("load", go, { once: true });
}

const later = (run) => { if (ph) run(ph); else if (enabled()) waiting.length < 50 && waiting.push(run); };

// A named action. Properties are ids, counts and choices, never what someone typed.
export function track(name, props) {
  later((c) => c.capture(name, props));
}

// Tie what happens to the account id, nothing else.
export function identify(id) {
  if (!id || id === account) return;
  account = id;
  later((c) => c.identify(id));
}

// Logging out starts a new anonymous visitor.
export function forget() {
  account = null;
  later((c) => c.reset());
}

// The switch in Profile.
export function setOff(off) {
  try { off ? localStorage.setItem(OFF_KEY, "1") : localStorage.removeItem(OFF_KEY); } catch {}
  if (off) {
    waiting.length = 0;
    if (ph) { ph.opt_out_capturing(); ph.reset(); }
  } else if (ph) ph.opt_in_capturing();
  else startAnalytics();
}
