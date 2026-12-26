// ============================================================
// TAB - calendar events, made on the phone. No service is contacted: an .ics file is a plain text file, and the Google link
// only opens when someone taps it. Depends on nothing.
//   ev = { id, name, address?, day: 'YYYY-MM-DD', time?: 'HH:MM', url, hours? }
// Times are "floating": 19:00 is 19:00 wherever the phone is, which is what a dinner means. No time = an all-day event.
// ============================================================
const Cal = (() => {
  const HOURS = 2;
  const two = n => String(n).padStart(2, '0');
  // Counted in UTC so that a change of the clocks never moves anything.
  const at = (ev, plus = 0) => { const [y, m, d] = ev.day.split('-').map(Number), [h, i] = (ev.time || '00:00').split(':').map(Number); return new Date(Date.UTC(y, m - 1, d, h, i + plus * 60)); };
  const ymd = d => `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`;
  const full = d => `${ymd(d)}T${two(d.getUTCHours())}${two(d.getUTCMinutes())}00`;
  // An all-day event ends on the day after (both formats leave the end out).
  const span = ev => ev.time ? [full(at(ev)), full(at(ev, ev.hours || HOURS))] : [ymd(at(ev)), ymd(at(ev, 24))];
  const place = ev => [ev.name, ev.address].filter(Boolean).join(', ');
  const about = ev => `See it in Tab: ${ev.url}`;

  const text = s => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
  // A line holds 75 bytes at most; the rest goes on the next one after a space. Never splits a letter.
  function fold(line) {
    const out = [];
    let now = '', size = 0;
    for (const c of line) {
      const n = new TextEncoder().encode(c).length;
      if (size + n > 75) { out.push(now); now = ' '; size = 1; }
      now += c; size += n;
    }
    return [...out, now].join('\r\n');
  }
  function ics(ev, now = new Date()) {
    const [from, to] = span(ev), kind = ev.time ? '' : ';VALUE=DATE';
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tab//Planned night//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
      `UID:${ev.id}-${ev.day}@tab`, `DTSTAMP:${full(now)}Z`, `DTSTART${kind}:${from}`, `DTEND${kind}:${to}`,
      `SUMMARY:${text(ev.name)}`, `LOCATION:${text(place(ev))}`, `DESCRIPTION:${text(about(ev))}`, `URL:${ev.url}`,
      'END:VEVENT', 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
  }
  const google = ev => 'https://calendar.google.com/calendar/render?' + new URLSearchParams({ action: 'TEMPLATE', text: ev.name, dates: span(ev).join('/'), location: place(ev), details: about(ev) });
  const fileName = ev => (ev.name.normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'dinner') + '.ics';
  // Address of the file for a real link (<a href download>): a tap on a link works everywhere, a click made by a script does not.
  // Give it back with URL.revokeObjectURL when the link is gone.
  const fileUrl = ev => URL.createObjectURL(new Blob([ics(ev)], { type: 'text/calendar;charset=utf-8' }));

  return { ics, google, fileName, fileUrl };
})();
