/** `dba area-lists` and `dba hours-lists`: the account's named area and hours lists (^named-area-lists). */
import { UsageError } from '../errors.js';
import { out, readTextFile, usableDevice } from './profile.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const KINDS = {
  area: {
    command: 'area-lists', label: 'area list', field: 'areas', grant: 'where',
    usage: 'dba area-lists list | show ID | create --name NAME (--circles "LAT,LON,M; …" | --file F) | set ID [--name NAME] (--circles … | --file F) | delete ID',
    example: 'dba area-lists create --name Offices --circles "38.627,-90.199,5000"'
  },
  hours: {
    command: 'hours-lists', label: 'hours list', field: 'windows', grant: 'when',
    usage: 'dba hours-lists list | show ID | create --name NAME (--tz ZONE --windows "mon-fri 09:00-17:00; sat 10:00-14:00" | --file F) | set ID [--name NAME] (--tz ZONE --windows … | --file F) | delete ID',
    example: 'dba hours-lists create --name Opening --tz America/Chicago --windows "mon-fri 09:00-17:00"'
  }
};

/** API key from DBA_API_KEY, else this device's credential. */
export async function accountAuth(profile, scope) {
  const apiKey = process.env.DBA_API_KEY?.trim();
  if (apiKey) return { apiKey };
  try { return { device: await usableDevice(profile) }; } catch (error) {
    if (error instanceof UsageError) throw new UsageError(`${error.message} Or set DBA_API_KEY to an API key with ${scope}.`);
    throw error;
  }
}

/** Circles from `--circles "LAT,LON,RADIUS_M; …"`. The server checks the values. */
export function circlesFrom(text) {
  return text.split(';').map(s => s.trim()).filter(Boolean).map(entry => {
    const parts = entry.split(',').map(s => s.trim());
    const [lat, lon, radius_m] = parts.map(Number);
    if (parts.length !== 3 || [lat, lon, radius_m].some(n => !Number.isFinite(n))) throw new UsageError(`"${entry}" is not LAT,LON,RADIUS_M`);
    return { lat, lon, radius_m };
  });
}

/** Days from "mon-fri", "sat,sun", "daily" or "fri-mon" (wrapping past Saturday). */
function daysFrom(text) {
  if (text === 'daily' || text === 'every') return undefined;
  return text.split(',').flatMap(part => {
    const [from, to = from] = part.split('-');
    const a = DAYS.indexOf(from); const b = DAYS.indexOf(to);
    if (a < 0 || b < 0) throw new UsageError(`"${part}" is not a day or range of days (${DAYS.join(', ')})`);
    const days = [];
    for (let d = a; ; d = (d + 1) % 7) { days.push(DAYS[d]); if (d === b) break; }
    return days;
  });
}

/** Windows from `--windows "mon-fri 09:00-17:00; sat 10:00-14:00; daily 22:00-06:00"`. */
export function windowsFrom(text) {
  return text.split(';').map(s => s.trim()).filter(Boolean).map(entry => {
    const match = entry.match(/^(?:(\S+)\s+)?(\d\d:\d\d)-(\d\d:\d\d)$/);
    if (!match) throw new UsageError(`"${entry}" is not [DAYS] HH:MM-HH:MM`);
    const days = match[1] ? daysFrom(match[1].toLowerCase()) : undefined;
    return { ...(days ? { days } : {}), from: match[2], to: match[3] };
  });
}

/** The body fields from the options: --file (JSON, the body or a bare array) or the inline forms. */
export function namedListBody(kind, options, fileText) {
  const k = KINDS[kind];
  const inline = kind === 'area' ? options.circles !== undefined : options.windows !== undefined;
  if (fileText !== undefined && inline) throw new UsageError('Give --file or the inline options, not both');
  if (fileText !== undefined) {
    let parsed;
    try { parsed = JSON.parse(fileText); } catch { throw new UsageError('--file must hold JSON'); }
    if (Array.isArray(parsed)) {
      if (kind === 'hours' && !options.tz) throw new UsageError('A bare array of windows needs --tz');
      return kind === 'area' ? { areas: parsed } : { tz: options.tz, windows: parsed };
    }
    return kind === 'area' ? { areas: parsed?.areas } : { tz: options.tz ?? parsed?.tz, windows: parsed?.windows };
  }
  if (kind === 'area') return options.circles === undefined ? null : { areas: circlesFrom(options.circles) };
  if (options.windows === undefined) return null;
  if (!options.tz) throw new UsageError(`${k.command} needs --tz with --windows`);
  return { tz: options.tz, windows: windowsFrom(options.windows) };
}

/** One line per list: id, entry count, version, name. */
export function formatNamedLists(kind, items) {
  if (!items.length) return [`No ${KINDS[kind].label}s. Make one: ${KINDS[kind].example}`];
  return items.map(l => `${l.id}  v${l.ver}  ${l.name}`);
}

/** Readable lines for one list's body. */
export function describeNamedList(kind, list) {
  if (kind === 'area') return list.areas.map(a => a.polygon ? `polygon of ${a.polygon.length} corners from ${a.polygon[0].lat},${a.polygon[0].lon}` : `${a.lat},${a.lon} within ${a.radius_m} m`);
  return [`in ${list.tz}:`, ...list.windows.map(w => `${w.days ? w.days.join(',') : 'daily'} ${w.from}-${w.to}`)];
}

function namedListsCommand(kind) {
  const k = KINDS[kind];
  return async (profile, { options, positionals }) => {
    const [sub = 'list', id] = positionals;
    const path = id ? `/api/v1/${k.command}/${encodeURIComponent(id)}` : `/api/v1/${k.command}`;
    const json = value => out(JSON.stringify(value, null, 2));
    if ((sub === 'show' || sub === 'set' || sub === 'delete') && !id) throw new UsageError(`Usage: ${k.usage}`);
    if (sub === 'list') {
      const { items } = await profile.client.request('GET', path, await accountAuth(profile, 'networks:read'));
      if (options.json) return json({ items });
      for (const line of formatNamedLists(kind, items)) out(line);
      return;
    }
    if (sub === 'show') {
      const list = await profile.client.request('GET', path, await accountAuth(profile, 'networks:read'));
      if (options.json) return json(list);
      out(`${list.id} "${list.name}" v${list.ver}, used by ${list.used_by.length} live credential${list.used_by.length === 1 ? '' : 's'}`);
      out(`Name it in grants: "${k.grant}": { ${kind === 'area' ? '"source": "device", ' : ''}"lists": [{ "id": "${list.id}", "uri": "${list.uri}" }] }`);
      for (const line of describeNamedList(kind, list)) out(line);
      return;
    }
    if (sub === 'create' || sub === 'set') {
      const fileText = options.file === undefined ? undefined : await readTextFile(options.file) ?? (() => { throw new UsageError(`Cannot read ${options.file}`); })();
      const fields = namedListBody(kind, options, fileText);
      if (!fields) throw new UsageError(`Usage: ${k.usage}`);
      if (sub === 'create' && !options.name) throw new UsageError(`dba ${k.command} create needs --name`);
      const body = { ...(options.name !== undefined ? { name: options.name } : {}), ...fields };
      const saved = await profile.client.request(sub === 'create' ? 'POST' : 'PUT', path, { ...await accountAuth(profile, 'networks:write'), body });
      if (options.json) return json(saved);
      out(`${sub === 'create' ? 'Created' : 'Replaced'} ${saved.id} "${saved.name}" v${saved.ver} for ${saved.cost_microdollars} µ$; verifiers see it within a minute or so (${saved.uri}).`);
      return;
    }
    if (sub === 'delete') {
      await profile.client.request('DELETE', path, await accountAuth(profile, 'networks:write'));
      out(`Deleted ${id}. Grants that name it no longer match through it.`);
      return;
    }
    throw new UsageError(`Unknown ${k.command} command "${sub}". Usage: ${k.usage}`);
  };
}

export const areaListsCommand = namedListsCommand('area');
export const hoursListsCommand = namedListsCommand('hours');
