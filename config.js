// Public settings for the site. The publishable key is meant to be public:
// it ships to every visitor's browser, and the database rules protect the data.
export const CONFIG = {
  siteName: "Next Read",
  // One of: "paper", "sage", "midnight", "editorial".
  // Try others on the live site by adding ?theme=sage to the address.
  theme: "paper",
  supabaseUrl: "https://qsaoilwlnczdqjflhlnk.supabase.co",
  // PostHog (EU cloud) project key, for product analytics. It is meant to be public. Leave it
  // empty to switch analytics off completely. See docs/analytics.md.
  posthogKey: "phc_yxY5jm4zomqfkidNpvu6ge2ijrkp49YziWU43i8h2Kfk",
  supabaseKey: "sb_publishable_yvdEUiY5omu4lVL9cfXXAA_HUDZXRw9",
};
