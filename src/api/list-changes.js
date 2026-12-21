import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { ADDRESS_LIST_ID } from '../../packages/verify/src/net.js';
import { NAMED_LIST_KINDS, cleanNamedListInput, isNarrowingChange, namedListKind } from '../services/named-lists.js';
import { cleanAddressListInput } from '../services/address-lists.js';
import { replaceAddressList, deleteAddressList } from './address-lists.js';
import { CHANGE_LIMITS } from '../utils/limits.js';
import { exactly, namedBy, plural, some } from './change-text.js';

/**
 * The change kinds that replace or delete a named area, hours or address list
 * (todo/owner_requests.md, ^list-change-requests). What is approved names the version it replaces,
 * so a list changed in between is left alone (409 change_outdated).
 */

// Entries spelled out in what the owner reads: added ones widest first, so none that matters most
// is among those only counted. The whole new list is in `params`, which the dashboard shows.
const ADDED_SHOWN = 8;
const REMOVED_SHOWN = 4;
const DEGREE_M = 111_320;
const ALL_DAYS = 7;

const mapLink = (lat, lon) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}`;

function polygonBox({ polygon }) {
  const lats = polygon.map(p => p.lat); const lons = polygon.map(p => p.lon);
  return { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
}

function areaText(area) {
  if (!area.polygon) return `within ${area.radius_m} m of ${area.lat},${area.lon} (${mapLink(area.lat, area.lon)})`;
  const { south, north, west, east } = polygonBox(area);
  return `a shape of ${area.polygon.length} corners between ${south},${west} and ${north},${east} (${mapLink(area.polygon[0].lat, area.polygon[0].lon)})`;
}

function areaWidth(area) {
  if (!area.polygon) return area.radius_m;
  const { south, north, west, east } = polygonBox(area);
  return Math.max(north - south, east - west) * DEGREE_M / 2;
}

const clock = text => { const [h, m] = text.split(':').map(Number); return h * 60 + m; };
/** Minutes a week a window covers; one that ends before it starts runs overnight. */
function windowWidth({ days, from, to }) {
  const minutes = clock(to) - clock(from);
  return (minutes > 0 ? minutes : minutes + clock('24:00')) * (days?.length ?? ALL_DAYS);
}

/** How each kind of list is read, described and changed. */
const LISTS = {
  area: { entries: list => list.areas, text: areaText, width: areaWidth, what: 'area' },
  hours: { entries: list => list.windows, text: w => `${w.days ? w.days.join(',') : 'daily'} ${w.from}-${w.to}`, width: windowWidth, what: 'window' },
  // By share of its address family: 0.0.0.0/0 and ::/0 come first.
  address: { entries: list => list.cidrs, text: cidr => cidr, width: cidr => -Number(cidr.split('/')[1]), what: 'range' }
};

const NAMED = {
  label: kind => NAMED_LIST_KINDS[kind].label,
  read: (env, account, kind, id) => rpc(env.ACCOUNTS, account, 'get-named-list', { id, kind }),
  clean: (kind, body) => { const { name, body: entries } = cleanNamedListInput(kind, body, { create: false }); return { ...(name ? { name } : {}), ...entries }; },
  replace: (env, account, kind, id, { name, ...body }, approved) => rpc(env.ACCOUNTS, account, 'replace-named-list', { id, kind, input: { name, body }, approved }),
  remove: (env, account, kind, id, approved) => rpc(env.ACCOUNTS, account, 'delete-named-list', { id, kind, approved })
};
const ADDRESS = {
  label: () => 'address list',
  read: (env, account, kind, id) => rpc(env.ACCOUNTS, account, 'get-address-list', { id }),
  clean: (kind, body) => cleanAddressListInput(body, { create: false }),
  replace: (env, account, kind, id, input, approved) => replaceAddressList(env, account, id, input, approved),
  remove: (env, account, kind, id, approved) => deleteAddressList(env, account, id, approved)
};

/** The kind of a list id and how to work with it. Roles have a change kind of their own. */
function listOf(id) {
  const kind = ADDRESS_LIST_ID.test(id) ? 'address' : namedListKind(id)?.kind;
  assert(Object.hasOwn(LISTS, kind ?? ''), 'invalid_change', 'list must be the id of an area list (arl_…), hours list (hrl_…) or address list (adl_…)');
  return { kind, ...LISTS[kind], ...(kind === 'address' ? ADDRESS : NAMED) };
}

/** The entries of `a` that `b` lacks, counting repeats. */
function without(a, b) {
  const left = b.map(entry => JSON.stringify(entry));
  return a.filter(entry => { const i = left.indexOf(JSON.stringify(entry)); if (i >= 0) left.splice(i, 1); return i < 0; });
}

/** The difference in words: what is added, what goes, and a new name or time zone. */
function differenceText({ entries, text, width, what }, before, after) {
  const added = without(entries(after), entries(before)).sort((a, b) => width(b) - width(a));
  const removed = without(entries(before), entries(after)).sort((a, b) => width(b) - width(a));
  return [
    ...(after.name && after.name !== before.name ? [`rename it “${after.name}”`] : []),
    ...(before.tz !== after.tz ? [`move its hours from ${before.tz} to ${after.tz}`] : []),
    ...(added.length ? [`add ${plural(added.length, what)}: ${some(added.map(text), ADDED_SHOWN)}`] : []),
    ...(removed.length ? [`remove ${plural(removed.length, what)}: ${some(removed.map(text), REMOVED_SHOWN)}`] : [])
  ];
}

const usedText = list => namedBy(list.used_by) ?? 'no live credential names it';
const resource = params => params?.list;
const approval = (params, id) => ({ ver: params.ver, change: id });

export const LIST_CHANGES = {
  list_replace: {
    scope: 'networks:write', resource,
    async prepare(env, account, params) {
      const id = String(params?.list ?? '');
      const type = listOf(id);
      const { list: _list, ...body } = params;
      const input = type.clean(type.kind, body);
      assert(new TextEncoder().encode(JSON.stringify(input)).length <= CHANGE_LIMITS.listBytes, 'change_too_large', `A change request holds at most ${CHANGE_LIMITS.listBytes / 1024} KiB of a list: the owner replaces a longer one in the dashboard`, 413);
      const before = await type.read(env, account, type.kind, id);
      const differences = differenceText(type, before, input);
      assert(differences.length, 'already_done', `This ${type.label(type.kind)} already is as asked`, 409);
      if (type.kind === 'address') await rpc(env.ACCOUNTS, account, 'address-list-quote', { id, count: input.cidrs.length });
      else assert(!isNarrowingChange(type.kind, before, input), 'change_request_not_needed', `This change only removes entries, so it needs no approval: make it with PUT /api/v1/${type.kind}-lists/${id}`, 409);
      return { params: { list: id, ver: before.ver, ...input }, summary: `Change the ${type.label(type.kind)} “${before.name}” (${id}, version ${before.ver}): ${differences.join('; ')}. It then holds ${plural(type.entries(input).length, type.what)}; ${usedText(before)}` };
    },
    async apply(env, account, params, { id: change }) {
      const { list, ver: _ver, ...input } = params;
      const type = listOf(list);
      const made = await type.replace(env, account, type.kind, list, input, approval(params, change));
      return { list, ver: made.ver, uri: made.uri, cost_microdollars: made.cost_microdollars };
    }
  },
  list_delete: {
    scope: 'networks:write', resource,
    async prepare(env, account, params) {
      exactly(params, ['list']);
      const id = String(params.list ?? '');
      const type = listOf(id);
      const before = await type.read(env, account, type.kind, id);
      return { params: { list: id, ver: before.ver }, summary: `Delete the ${type.label(type.kind)} “${before.name}” (${id}) and its ${plural(type.entries(before).length, type.what)}; ${usedText(before)}${before.used_by.length ? ': what could pass only through it will be refused' : ''}` };
    },
    async apply(env, account, params, { id: change }) {
      const type = listOf(params.list);
      await type.remove(env, account, type.kind, params.list, approval(params, change));
      return { list: params.list, deleted: true };
    }
  }
};
