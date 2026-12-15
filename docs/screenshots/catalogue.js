// The fake world: people, clubs and books. Covers are drawn by covers.js from the colours here.
// Page counts are those of well-known editions; blurbs are written fresh for this demo.
const B = (id, title, author, pages, color, desc, hc, hcCount) => ({ id, title, author, pages, color, desc, hc, hcCount });

const books = {
  remains: B(9100001, "The Remains of the Day", "Kazuo Ishiguro", 258, "#3b4a5a", "An English butler takes a road trip through the West Country in 1956 and looks back on a lifetime of quiet, careful service.", 4.09, 61200),
  piranesi: B(9100002, "Piranesi", "Susanna Clarke", 272, "#2f6f73", "A man lives in a house of endless halls and tides, keeping careful notes, until someone else turns up.", 4.2, 118000),
  station: B(9100003, "Station Eleven", "Emily St. John Mandel", 333, "#8a4b3d", "A travelling troupe performs Shakespeare in a world after a flu has ended almost everything else.", 4.03, 142000),
  secret: B(9100004, "The Secret History", "Donna Tartt", 559, "#5a2e35", "A small circle of classics students at a Vermont college and the thing they do that can't be undone.", 4.19, 286000),
  klara: B(9100005, "Klara and the Sun", "Kazuo Ishiguro", 303, "#c08a2e", "An Artificial Friend watches the world from a shop window and hopes to be chosen.", 3.74, 98000),
  pachinko: B(9100006, "Pachinko", "Min Jin Lee", 496, "#a8452f", "Four generations of a Korean family in Japan, from a fishing village to the pachinko parlours of Osaka.", 4.32, 175000),
  gentleman: B(9100007, "A Gentleman in Moscow", "Amor Towles", 462, "#7a2f3a", "A count is sentenced to house arrest in a grand hotel and finds his world getting larger.", 4.36, 201000),
  tomorrow: B(9100008, "Tomorrow, and Tomorrow, and Tomorrow", "Gabrielle Zevin", 416, "#d0663a", "Two friends, one video game company and thirty years of making things together.", 4.18, 233000),
  circe: B(9100009, "Circe", "Madeline Miller", 393, "#b5702a", "The witch of Aiaia tells her own story, from her father's halls to the island where heroes wash up.", 4.28, 305000),
  smallthings: B(9100010, "Small Things Like These", "Claire Keegan", 128, "#43584a", "A coal merchant in 1985 Ireland finds something at the convent that he can't stop thinking about.", 3.91, 150000),
  murderclub: B(9100011, "The Thursday Murder Club", "Richard Osman", 382, "#496a8c", "Four retirees with a weekly habit of solving cold cases get a fresh one on their doorstep.", 4.03, 350000),
  neverlet: B(9100012, "Never Let Me Go", "Kazuo Ishiguro", 288, "#7b8a6d", "Three friends grow up at an English boarding school with a secret that everybody half-knows.", 3.88, 240000),
  manDied: B(9100014, "The Man Who Died Twice", "Richard Osman", 400, "#496a8c", "The Thursday Murder Club are back, with a stolen diamond, an old friend in trouble and a killer who has already died once.", 4.08, 210000),
  osman3: B(9100015, "The Bullet That Missed", "Richard Osman", 416, "#6b8f71", "The Thursday Murder Club take on a missing journalist and a ghost from the past.", 4.07, 180000),
  osman4: B(9100016, "The Last Devil to Die", "Richard Osman", 368, "#8c5a49", "Someone is stealing from the village's retirees, and the club has a list of suspects.", 4.1, 120000),
  osman5: B(9100017, "The Impossible Fortune", "Richard Osman", 448, "#b08d3c", "A wedding, a fortune and a cold case that refuses to stay cold.", 4.1, 60000),
  osman6: B(9100018, "We Solve Murders", "Richard Osman", 416, "#4f6f8f", "A famous crime writer and a bodyguard are drawn into a very modern kind of mystery.", 3.96, 90000),
  normal: B(9100013, "Normal People", "Sally Rooney", 273, "#6f6a5e", "Two teenagers in a small Irish town, on and off for years, across school, Dublin and everything after.", 3.8, 380000),

  hailmary: B(9100020, "Project Hail Mary", "Andy Weir", 476, "#26466d", "A man wakes alone on a spaceship with no memory and a very large problem.", 4.52, 410000),
  dune: B(9100021, "Dune", "Frank Herbert", 688, "#a8742f", "A noble family takes charge of a desert planet where the most precious thing in the universe grows.", 4.28, 1100000),
  leftHand: B(9100022, "The Left Hand of Darkness", "Ursula K. Le Guin", 304, "#3f6f86", "An envoy travels to a frozen world whose people are neither men nor women, and has to learn how to be trusted.", 4.07, 120000),
  children: B(9100023, "Children of Time", "Adrian Tchaikovsky", 600, "#2f5d44", "The last humans find a world that someone has been seeding for a very long time.", 4.25, 150000),
  threebody: B(9100024, "The Three-Body Problem", "Cixin Liu", 400, "#6a2f52", "A physicist's silence during the Cultural Revolution turns out to have been heard far away.", 4.0, 330000),
  hyperion: B(9100025, "Hyperion", "Dan Simmons", 482, "#8c5a2e", "Seven pilgrims, one destination and a story each to tell on the way.", 4.26, 220000),
  martian: B(9100026, "The Martian", "Andy Weir", 369, "#b5502f", "An astronaut is left behind on Mars and decides to science his way home.", 4.4, 1000000),
  ancillary: B(9100027, "Ancillary Justice", "Ann Leckie", 386, "#44505e", "A warship's mind, reduced to a single body, hunts the person who destroyed it.", 3.98, 100000),
  kindred: B(9100028, "Kindred", "Octavia E. Butler", 264, "#7a3b2e", "A woman in 1976 Los Angeles is pulled back, again and again, to a plantation in Maryland.", 4.3, 150000),

  evelyn: B(9100040, "The Seven Deaths of Evelyn Hardcastle", "Stuart Turton", 432, "#4a3b5c", "A guest at a country house party relives the same day in eight different bodies to find a murderer.", 4.05, 140000),
  rebecca: B(9100041, "Rebecca", "Daphne du Maurier", 410, "#3d5557", "A new bride arrives at Manderley and finds the first Mrs de Winter is still everywhere.", 4.25, 500000),
  kingdom: B(9100042, "Where the Crawdads Sing", "Delia Owens", 368, "#5f7a4d", "A girl raised alone in the North Carolina marsh becomes the town's prime suspect.", 4.37, 2000000),
  verity: B(9100043, "Verity", "Colleen Hoover", 336, "#7c3a4a", "A ghostwriter finds an unfinished manuscript in the home of a famous author and cannot stop reading.", 4.2, 800000),
  gonegirl: B(9100044, "Gone Girl", "Gillian Flynn", 432, "#8a6e2f", "On their fifth anniversary a husband comes home to find his wife missing.", 4.12, 2300000),
  guestlist: B(9100045, "The Guest List", "Lucy Foley", 320, "#2f5a6e", "A wedding on a windswept island and a body that nobody expected.", 3.9, 400000),
  rosie: B(9100046, "The Maid", "Nita Prose", 304, "#8a3f4a", "A hotel maid who trusts rules more than people finds a guest dead in his bed.", 3.9, 300000),
  magpie: B(9100047, "Magpie Murders", "Anthony Horowitz", 477, "#2f4f6a", "An editor reads a manuscript with a murder in it and then notices the last chapter is missing.", 3.98, 100000),

  // Maya's own list, never in a club
  tbr1: B(9100060, "The Overstory", "Richard Powers", 502, "#3f6a3a", "Nine strangers, each drawn to trees in a different way, and what they do about it.", 4.05, 90000),
  tbr2: B(9100061, "Braiding Sweetgrass", "Robin Wall Kimmerer", 391, "#5a7a3a", "A botanist and Potawatomi citizen on plants, reciprocity and paying attention.", 4.5, 90000),
  tbr3: B(9100062, "Lessons in Chemistry", "Bonnie Garmus", 390, "#c0562f", "A brilliant chemist in 1960s California ends up hosting a cooking show and quietly changing everything.", 4.3, 800000),
  tbr4: B(9100063, "The House in the Cerulean Sea", "TJ Klune", 396, "#2f7a8a", "A caseworker is sent to inspect an orphanage for magical children on a remote island.", 4.4, 600000),
  tbr5: B(9100064, "Educated", "Tara Westover", 352, "#6a5a4a", "A memoir of growing up off the grid in Idaho and of the long road to a classroom.", 4.47, 1500000),
  tbr6: B(9100065, "Demon Copperhead", "Barbara Kingsolver", 560, "#8a3f2f", "David Copperfield retold in the hills of Appalachia, narrated by a boy who deserves better.", 4.3, 250000),
  tbr7: B(9100066, "Babel", "R. F. Kuang", 545, "#4a4a6a", "Oxford, 1830s, and a translation institute that runs on silver and empire.", 4.2, 240000),
};

// colours for the avatars of people without a photo
const people = {
  maya: { name: "Maya", colour: "#22577a" },
  tomas: { name: "Tomás", colour: "#7a3e22" },
  priya: { name: "Priya", colour: "#b84f7a" },
  jonas: { name: "Jonas", colour: "#3d5a40" },
  elin: { name: "Elin", colour: "#8a6a1f" },
  sam: { name: "Sam", colour: "#4a4e69" },
  noor: { name: "Noor", colour: "#217a73" },
  ravi: { name: "Ravi", colour: "#9b3d3d" },
  oskar: { name: "Oskar", colour: "#6b3a5b" },
  hanna: { name: "Hanna", colour: "#b84f7a" },
  lucia: { name: "Lucia", colour: "#8a6a1f" },
  ben: { name: "Ben", colour: "#22577a" },
  zoe: { name: "Zoe", colour: "#3d5a40" },
  ingrid: { name: "Ingrid", colour: "#7a3e22" },
  chidi: { name: "Chidi", colour: "#4a4e69" },
  felix: { name: "Felix", colour: "#9b3d3d" },
};

module.exports = { books, people };
