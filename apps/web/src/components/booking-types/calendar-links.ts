/**
 * Booking page self-service, browser side (0797 P4-P6). Pure builders for "Add to calendar", the map link and the private
 * manage link. Everything is built from what the page already shows; nothing is sent to HON or to a calendar provider until
 * the family taps a link. The booking code only ever travels in a URL fragment, which browsers never send to a server.
 */
export interface CalendarEvent { title: string; startsAt: string; endsAt: string; details: string; location: string }

const compact = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

export function googleCalendarUrl(e: CalendarEvent): string {
  const q = new URLSearchParams({ action: 'TEMPLATE', text: e.title, dates: `${compact(e.startsAt)}/${compact(e.endsAt)}`, details: e.details });
  if (e.location) q.set('location', e.location);
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

export function outlookCalendarUrl(e: CalendarEvent): string {
  const q = new URLSearchParams({ path: '/calendar/action/compose', rru: 'addevent', subject: e.title, startdt: e.startsAt, enddt: e.endsAt, body: e.details });
  if (e.location) q.set('location', e.location);
  return `https://outlook.live.com/calendar/0/deeplink/compose?${q.toString()}`;
}

/** RFC 5545 text escaping and 75-octet line folding (folded on characters, which stays under the limit for this text). */
function icsText(value: string): string { return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1'); }
function fold(line: string): string {
  const parts: string[] = [];
  for (let rest = line; rest.length; rest = rest.slice(60)) parts.push(rest.slice(0, 60));
  return parts.join('\r\n ');
}

/** One VEVENT in UTC. uid is stable per booking time so importing twice updates instead of duplicating. */
export function icsFile(e: CalendarEvent, uid: string, now: Date = new Date()): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//HON OS//Booking//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${uid}`, `DTSTAMP:${compact(now.toISOString().replace(/\.\d{3}Z$/, '.000Z'))}`, `DTSTART:${compact(e.startsAt)}`, `DTEND:${compact(e.endsAt)}`,
    `SUMMARY:${icsText(e.title)}`, `DESCRIPTION:${icsText(e.details)}`, ...(e.location ? [`LOCATION:${icsText(e.location)}`] : []), 'END:VEVENT', 'END:VCALENDAR'];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
export const icsHref = (ics: string) => `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;

export const mapsUrl = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

/** The family's private link: the code sits in the fragment, so it is never sent to the server or written to its logs. */
export const manageUrl = (origin: string, publicId: string, code: string) => `${origin}/book/t/${publicId}#code=${code}`;
export const shareUrl = (origin: string, publicId: string) => `${origin}/book/t/${publicId}`;

/** Reads #code=XXXX-XXXX-XXXX from a location hash; anything else is ''. */
export function codeFromHash(hash: string): string {
  const m = /^#code=([A-Za-z0-9-]{12,14})$/.exec(hash);
  return m ? m[1]!.toUpperCase() : '';
}
