// Time-zone helpers built on Intl, so the server needs no date library.
export function validTz(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

function parts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const o = {};
  for (const p of f.formatToParts(date)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  if (o.hour === 24) o.hour = 0;
  return o;
}

export function offsetMs(date, tz) {
  const p = parts(date, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

// Start and end of a local calendar day (today + addDays) as real instants.
export function dayRange(tz, now = new Date(), addDays = 0, spanDays = 1) {
  const p = parts(now, tz);
  const startGuess = Date.UTC(p.year, p.month - 1, p.day + addDays);
  const endGuess = Date.UTC(p.year, p.month - 1, p.day + addDays + spanDays);
  return {
    start: new Date(startGuess - offsetMs(new Date(startGuess), tz)),
    end: new Date(endGuess - offsetMs(new Date(endGuess), tz)),
  };
}

export const hm = (iso, tz) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

export const stamp = (iso, tz) =>
  new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

export const dayLabel = (iso, tz) =>
  new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(iso));

export const nowLine = (tz) =>
  new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
