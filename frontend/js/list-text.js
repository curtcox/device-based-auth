/**
 * Area and hours lists as text, one entry per line, as the Places and hours page edits them:
 * `38.627, -90.199, 500` (a circle: latitude, longitude, metres), `38.6, -90.2; 38.7, -90.2; 38.7, -90.1`
 * (a shape by its corners) and `mon-fri 09:00-17:00`. A # starts a comment.
 */
import { DAYS } from '/lib/verify/index.js';

/** A comma-separated line of exactly `count` numbers. */
function numbers(text, count, line) {
  const values = text.split(',').map(s => s.trim());
  if (values.length !== count || values.some(v => v === '' || !Number.isFinite(Number(v)))) {
    throw new Error(`“${line}” is not a circle (latitude, longitude, metres) or a shape (corners as latitude, longitude, with ; between them).`);
  }
  return values.map(Number);
}

function areaFrom(line) {
  const corners = line.split(';').map(s => s.trim()).filter(Boolean);
  if (corners.length > 1) return { polygon: corners.map(c => { const [lat, lon] = numbers(c, 2, line); return { lat, lon }; }) };
  const [lat, lon, radius_m] = numbers(corners[0] ?? '', 3, line);
  return { lat, lon, radius_m };
}

const areaText = a => a.polygon ? a.polygon.map(p => `${p.lat}, ${p.lon}`).join('; ') : `${a.lat}, ${a.lon}, ${a.radius_m}`;

function windowFrom(line) {
  const parts = /^(?:([a-z,-]+)\s+)?(\d\d:\d\d)\s*-\s*(\d\d:\d\d)$/i.exec(line);
  const wrong = () => new Error(`“${line}” is not days and times such as mon-fri 09:00-17:00, or daily 22:00-06:00.`);
  if (!parts) throw wrong();
  const [, names = 'daily', from, to] = parts;
  if (names.toLowerCase() === 'daily') return { from, to };
  const days = names.toLowerCase().split(',').flatMap(range => {
    const [first, last = first] = range.split('-').map(d => DAYS.indexOf(d));
    if (first < 0 || last < 0) throw wrong();
    return Array.from({ length: (last - first + 7) % 7 + 1 }, (_, i) => DAYS[(first + i) % 7]);
  });
  return { days: [...new Set(days)], from, to };
}

/** Days as ranges where three or more follow each other: mon-fri, or sat,sun. */
function daysText(days) {
  if (!days) return 'daily';
  const runs = [];
  for (const day of days) {
    const run = runs.at(-1);
    if (run && DAYS[(DAYS.indexOf(run.at(-1)) + 1) % 7] === day) run.push(day); else runs.push([day]);
  }
  return runs.map(run => run.length > 2 ? `${run[0]}-${run.at(-1)}` : run.join(',')).join(',');
}

const windowText = w => `${daysText(w.days)} ${w.from}-${w.to}`;

const FORMS = { area: [areaFrom, areaText], hours: [windowFrom, windowText] };

/** The entries of a list, one line each. */
export const linesFrom = (kind, entries) => entries.map(FORMS[kind][1]).join('\n');

/**
 * The entries a text describes. A line that still reads as one of `before` is that entry as it was
 * stored, so taking lines out is seen as only that: narrowing a list needs no new sign-in.
 */
export function entriesFrom(kind, text, before = []) {
  const [parse, format] = FORMS[kind];
  const stored = new Map(before.map(entry => [format(entry), entry]));
  return String(text).split('\n').map(line => line.replace(/#.*$/, '').trim()).filter(Boolean).map(line => stored.get(line) ?? parse(line));
}
