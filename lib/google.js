// Reads Gmail and Google Calendar.
import { clip, nameFromHeader } from './text.js';
import { hm, stamp, dayLabel } from './time.js';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CAL = 'https://www.googleapis.com/calendar/v3';

async function get(token, url) {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  if (!res.ok) {
    const err = new Error(`Google returned ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const n = i++;
      try { out[n] = await fn(items[n]); } catch { out[n] = null; }
    }
  });
  await Promise.all(workers);
  return out.filter(Boolean);
}

export async function readGoogle(token, { tz, mailDays, calStart, calEnd }) {
  const out = { mail: [], events: [], notes: [] };
  const fail = (what) => (e) => out.notes.push(`${what} could not be read (${e.status || 'network error'}).`);

  await Promise.all([
    (async () => {
      const query = `newer_than:${mailDays}d -category:promotions -category:social -category:forums`;
      const list = await get(token, `${GMAIL}/messages?maxResults=25&q=${encodeURIComponent(query)}`);
      const ids = (list.messages || []).map((m) => m.id);
      out.mail = await mapLimit(ids, 8, async (id) => {
        const m = await get(token, `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`);
        const h = Object.fromEntries((m.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
        const labels = m.labelIds || [];
        return {
          source: 'Gmail',
          from: nameFromHeader(h.from),
          subject: clip(h.subject, 140),
          received: stamp(Number(m.internalDate), tz),
          unread: labels.includes('UNREAD'),
          important: labels.includes('IMPORTANT'),
          starred: labels.includes('STARRED'),
          preview: clip(m.snippet, 280),
        };
      });
    })().catch(fail('Gmail')),

    get(token, `${CAL}/calendars/primary/events?${new URLSearchParams({
      timeMin: calStart.toISOString(), timeMax: calEnd.toISOString(),
      singleEvents: 'true', orderBy: 'startTime', maxResults: '60',
    })}`).then((j) => {
      out.events = (j.items || []).filter((e) => e.status !== 'cancelled').map((e) => {
        const allDay = !e.start?.dateTime;
        const start = e.start?.dateTime || `${e.start?.date}T00:00:00Z`;
        return {
          source: 'Google Calendar',
          day: allDay ? e.start?.date : dayLabel(start, tz),
          start: allDay ? 'All day' : hm(start, tz),
          end: allDay ? '' : hm(e.end?.dateTime, tz),
          title: clip(e.summary, 120) || '(No title)',
          where: clip(e.location, 60) || (e.hangoutLink ? 'Google Meet' : ''),
          organizer: e.organizer?.displayName || e.organizer?.email || '',
        };
      });
    }).catch(fail('Google Calendar')),
  ]);
  return out;
}
