// Meetings as a calendar file. Used by the page (Add to calendar) and by the `calendar` Edge Function
// (the subscription link), so both say the same thing. There are two copies of this file, which must stay identical:
// this one and supabase/functions/_shared/ics.js (the Edge Function can't read files outside its own folder).
// Nothing here names a member: the ask is "Bring a quote" or the task's own text.

// Where a meeting starts: its own from, or just after the one before.
export function meetFrom(m, i, list) {
  if (m.from_n != null) return m.from_n;
  const prev = list[i - 1];
  return prev && prev.unit === m.unit ? prev.to_n + 1 : 1;
}
export function meetRange(m, i, list) {
  const from = meetFrom(m, i, list);
  const word = m.unit === "chapters" ? "Chapters" : "Pages";
  return from >= m.to_n ? `${word.slice(0, -1)} ${m.to_n}` : `${word} ${from}–${m.to_n}`;
}

const icsText = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const icsStamp = (d) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");
// Lines are folded at 75 octets (not characters), never in the middle of a character.
function icsFold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = "", size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; size = 0; }
    cur += ch;
    size += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

// One meeting as an event. `list` is the book's meetings in order, `i` this one's place in it.
// The UID is the meeting's id, so adding it again (or the subscription changing it) updates the
// event and never doubles it. `m.updated_at` says when it last changed: a calendar takes the copy
// with the later time as the newer one.
export function meetingEvent(m, i, list, { book, club, url }) {
  const range = meetRange(m, i, list).replace("–", "-");
  const ask = [m.ask === "quote" ? "Bring a quote" : "", ...(m.tasks || []).map((t) => t.text)].filter(Boolean).join("\n");
  return {
    uid: `meeting-${m.id}@next-read`,
    start: new Date(m.meets_at),
    modified: m.updated_at ? new Date(m.updated_at) : null,
    book,
    summary: `${book}: ${range[0].toLowerCase()}${range.slice(1)}`,
    description: [club, range, ask].filter(Boolean).join("\n"),
    location: m.place || "",
    url,
  };
}

// The calendar file. `name` and `refresh` are for a subscription: its name in the calendar app, and
// how often (an ISO 8601 duration) the app is asked to check again.
export function icsFile(events, { name, refresh } = {}) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Next Read//Meetings//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  if (name) lines.push(`X-WR-CALNAME:${icsText(name)}`);
  if (refresh) lines.push(`REFRESH-INTERVAL;VALUE=DURATION:${refresh}`, `X-PUBLISHED-TTL:${refresh}`);
  for (const e of events) {
    const stamp = e.modified || new Date();
    lines.push("BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${icsStamp(stamp)}`);
    // SEQUENCE counts up with every change, in minutes since 2020, so a changed meeting beats the copy a calendar already has.
    if (e.modified) lines.push(`LAST-MODIFIED:${icsStamp(e.modified)}`, `SEQUENCE:${Math.max(0, Math.floor((e.modified.getTime() - Date.UTC(2020, 0, 1)) / 60000))}`);
    lines.push(`DTSTART:${icsStamp(e.start)}`, `DTEND:${icsStamp(new Date(e.start.getTime() + 2 * 3600000))}`,
      `SUMMARY:${icsText(e.summary)}`,
      `DESCRIPTION:${icsText(e.description)}`,
      ...(e.location ? [`LOCATION:${icsText(e.location)}`] : []),
      `URL:${e.url}`,
      // Two reminders: three days ahead, to make room for it, and an hour before.
      "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(`${e.book} in 3 days`)}`, "TRIGGER:-P3D", "END:VALARM",
      "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(`${e.book} in 1 hour`)}`, "TRIGGER:-PT1H", "END:VALARM",
      "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(icsFold).join("\r\n") + "\r\n";
}
