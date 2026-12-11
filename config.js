// Public settings for the site. The publishable key is meant to be public:
// it ships to every visitor's browser, and the database rules protect the data.
export const CONFIG = {
  siteName: "Next Read",
  tagline: "Suggest books and star your favorites",
  starsPerPerson: 3,
  // One of: "paper", "sage", "midnight", "editorial".
  // Try others on the live site by adding ?theme=sage to the address.
  theme: "paper",
  supabaseUrl: "https://qsaoilwlnczdqjflhlnk.supabase.co",
  supabaseKey: "sb_publishable_yvdEUiY5omu4lVL9cfXXAA_HUDZXRw9",
};
