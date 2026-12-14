// Reads Outlook mail, the Outlook calendar and Teams chats with Microsoft Graph.
import { clip, stripHtml } from './text.js';
import { hm, stamp, dayLabel } from './time.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';

function q(params) {
  return Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

async function graph(token, path, headers = {}) {
  const res = await fetch(GRAPH + path, { headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...headers } });
  if (!res.ok) {
    const err = new Error(`Microsoft Graph returned ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

const asUtc = (s) => (/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}Z`);

export async function readMicrosoft(token, { tz, mailSince, calStart, calEnd, chatSince, myName }) {
  const out = { mail: [], events: [], chats: [], notes: [] };
  const fail = (what) => (e) => out.notes.push(`${what} could not be read (${e.status || 'network error'}).`);

  await Promise.all([
    graph(token, `/me/messages?${q({
      $filter: `receivedDateTime ge ${mailSince.toISOString()}`,
      $orderby: 'receivedDateTime desc',
      $top: '40',
      $select: 'subject,from,receivedDateTime,bodyPreview,isRead,flag,importance,inferenceClassification',
    })}`).then((j) => {
      out.mail = (j.value || []).map((m) => ({
        source: 'Outlook',
        from: m.from?.emailAddress?.name || m.from?.emailAddress?.address || 'Unknown',
        subject: clip(m.subject, 140),
        received: stamp(m.receivedDateTime, tz),
        unread: !m.isRead,
        flagged: m.flag?.flagStatus === 'flagged',
        important: m.importance === 'high',
        focused: m.inferenceClassification !== 'other',
        preview: clip(m.bodyPreview, 280),
      }));
    }).catch(fail('Outlook mail')),

    graph(token, `/me/calendarView?${q({
      startDateTime: calStart.toISOString(),
      endDateTime: calEnd.toISOString(),
      $orderby: 'start/dateTime',
      $top: '60',
      $select: 'subject,start,end,location,isAllDay,isCancelled,isOnlineMeeting,organizer,showAs',
    })}`, { Prefer: 'outlook.timezone="UTC"' }).then((j) => {
      out.events = (j.value || []).filter((e) => !e.isCancelled).map((e) => {
        const start = asUtc(e.start.dateTime);
        const end = asUtc(e.end.dateTime);
        return {
          source: 'Outlook Calendar',
          day: dayLabel(start, tz),
          start: e.isAllDay ? 'All day' : hm(start, tz),
          end: e.isAllDay ? '' : hm(end, tz),
          title: clip(e.subject, 120) || '(No title)',
          where: clip(e.location?.displayName, 60) || (e.isOnlineMeeting ? 'Teams' : ''),
          organizer: e.organizer?.emailAddress?.name || '',
        };
      });
    }).catch(fail('Outlook calendar')),

    graph(token, `/me/chats?${q({
      $expand: 'lastMessagePreview',
      $orderby: 'lastMessagePreview/createdDateTime desc',
      $top: '25',
    })}`).then((j) => {
      out.chats = (j.value || [])
        .filter((c) => c.lastMessagePreview && !c.lastMessagePreview.isDeleted && new Date(c.lastMessagePreview.createdDateTime) >= chatSince)
        .map((c) => {
          const who = c.lastMessagePreview.from?.user?.displayName || 'Someone';
          return {
            source: 'Teams',
            chat: clip(c.topic, 60) || (c.chatType === 'oneOnOne' ? 'Direct chat' : c.chatType === 'meeting' ? 'Meeting chat' : 'Group chat'),
            from: myName && who === myName ? 'You' : who,
            time: stamp(c.lastMessagePreview.createdDateTime, tz),
            preview: clip(stripHtml(c.lastMessagePreview.body?.content), 280),
          };
        });
    }).catch(fail('Teams chats')),
  ]);
  return out;
}
