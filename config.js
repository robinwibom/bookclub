// Public settings for the site. The publishable key is meant to be public:
// it ships to every visitor's browser, and the database rules protect the data.

const PRODUCTION = {
  supabaseUrl: "https://qsaoilwlnczdqjflhlnk.supabase.co",
  supabaseKey: "sb_publishable_yvdEUiY5omu4lVL9cfXXAA_HUDZXRw9",
  // PostHog (EU cloud) project key, for product analytics. It is meant to be public. Leave it
  // empty to switch analytics off completely. See docs/analytics.md.
  posthogKey: "phc_yxY5jm4zomqfkidNpvu6ge2ijrkp49YziWU43i8h2Kfk",
};

// The staging Supabase project, used by the dev site (dev.merlyreads.com, the dev branch).
// Fill in its URL and publishable key once it exists (docs/database.md). Analytics stay off there,
// so testing never mixes with real visits.
const STAGING = {
  supabaseUrl: "",
  supabaseKey: "",
  posthogKey: "",
};

// The dev site is any address that starts with "dev.".
// Until STAGING is filled in, it still talks to production, so treat it like the live site.
const host = typeof location === "undefined" ? "" : location.hostname;
const isDev = host.startsWith("dev.");
export const ENVIRONMENT = isDev && STAGING.supabaseUrl ? "staging" : "production";

export const CONFIG = {
  siteName: "Merly",
  // One of: "paper", "sage", "midnight", "editorial".
  // Try others on the live site by adding ?theme=sage to the address.
  theme: "paper",
  ...(ENVIRONMENT === "staging" ? STAGING : PRODUCTION),
};
