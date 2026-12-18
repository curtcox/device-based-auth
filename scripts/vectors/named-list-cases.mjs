// Hand-written named area and hours list cases (spec/evaluation.md §3.3, §3.4; done/named_area_lists.md).
// The verifier resolves lists into context.area_lists and context.hours_lists before evaluating.
const t = iso => Math.floor(Date.parse(iso) / 1000);
const W = ['hashbin:content:write'];
const NOW = t('2026-11-18T15:00:00Z'); // Wednesday 09:00 in America/Chicago, Thursday 00:00 in Asia/Tokyo
const U = id => `https://status.devicebasedauth.org/v1/${id.startsWith('arl_') ? 'areas' : 'hours'}/${id}`;
const ref = id => ({ id, uri: U(id) });
const AREA = 'arl_OFFICES001'; const AREA2 = 'arl_OFFICES002'; const HOURS = 'hrl_OPENING01'; const HOURS2 = 'hrl_OPENING02';
const STL = { areas: [{ lat: 38.627, lon: -90.199, radius_m: 50000 }], ver: 3 };
const BOX = { areas: [{ polygon: [{ lat: 38.4, lon: -90.6 }, { lat: 38.4, lon: -90 }, { lat: 38.9, lon: -90 }, { lat: 38.9, lon: -90.6 }] }], ver: 1 };
const CHI = { areas: [{ lat: 41.88, lon: -87.63, radius_m: 20000 }], ver: 2 };
const WEEKDAYS = { tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '08:00', to: '18:00' }], ver: 5 };
const TOKYO_DAY = { tz: 'Asia/Tokyo', windows: [{ from: '09:00', to: '17:00' }], ver: 1 };
const ctx = extra => ({ now: NOW, action: 'hashbin:content:write', resource: 'doc-1', ...extra });
const net = (lat, lon) => ({ network: { lat, lon } });
const dev = (lat, lon, acc_m) => ({ device: { lat, lon, acc_m, t: NOW - 5 } });
const where = (lists, extra = {}) => [{ actions: W, where: { source: 'network', lists: lists.map(ref), ...extra } }];
const when = (lists, extra = {}) => [{ actions: W, when: { lists: lists.map(ref), ...extra } }];
const invalid = (name, grant) => [`invalid named list: ${name}`, [{ actions: W, ...grant }], ctx({}), false, null, [['invalid_grant']]];

export const namedListCases = [
  ['area list: inside an area of the list', where([AREA]), ctx({ location: net(38.7, -90.3), area_lists: { [AREA]: STL } }), true, 0, [[]]],
  ['area list: inside a polygon of the list', where([AREA]), ctx({ location: net(38.627, -90.199), area_lists: { [AREA]: BOX } }), true, 0, [[]]],
  ['area list: outside every area of the list', where([AREA]), ctx({ location: net(41.88, -87.63), area_lists: { [AREA]: STL } }), false, null, [['outside_location:network']]],
  ['area list: not resolved by the verifier', where([AREA]), ctx({ location: net(38.7, -90.3) }), false, null, [['outside_location:network', `area_list_unavailable:${AREA}`]]],
  ['area list: marked unavailable', where([AREA]), ctx({ location: net(38.7, -90.3), area_lists: { [AREA]: 'unavailable' } }), false, null, [['outside_location:network', `area_list_unavailable:${AREA}`]]],
  ['area list: a copy with an invalid body is unavailable', where([AREA]), ctx({ location: net(38.7, -90.3), area_lists: { [AREA]: { areas: [], ver: 4 } } }), false, null, [['outside_location:network', `area_list_unavailable:${AREA}`]]],
  ['area list: a copy with a malformed polygon is unavailable', where([AREA]), ctx({ location: net(38.7, -90.3), area_lists: { [AREA]: { areas: [{ polygon: [{ lat: 1, lon: 1 }] }] } } }), false, null, [['outside_location:network', `area_list_unavailable:${AREA}`]]],
  ['area list: a second list matches', where([AREA, AREA2]), ctx({ location: net(41.9, -87.6), area_lists: { [AREA]: STL, [AREA2]: CHI } }), true, 0, [[]]],
  ['area list: one list misses and the other is unavailable', where([AREA, AREA2]), ctx({ location: net(41.9, -87.6), area_lists: { [AREA]: STL } }), false, null, [['outside_location:network', `area_list_unavailable:${AREA2}`]]],
  ['area list: a matching country allows while the list is unavailable', where([AREA], { countries: ['US'] }), ctx({ location: { network: { country: 'US', lat: 41.9, lon: -87.6 } } }), true, 0, [[]]],
  ['area list: a matching inline area allows', where([AREA], { areas: [{ lat: 41.88, lon: -87.63, radius_m: 20000 }] }), ctx({ location: net(41.9, -87.6), area_lists: { [AREA]: STL } }), true, 0, [[]]],
  ['area list: device accuracy inside the list area', [{ actions: W, where: { source: 'device', lists: [ref(AREA)] } }], ctx({ location: dev(38.63, -90.2, 100), area_lists: { [AREA]: STL } }), true, 0, [[]]],
  ['area list: device accuracy reaching past the list area', [{ actions: W, where: { source: 'device', lists: [ref(AREA)] } }], ctx({ location: dev(38.627, -90.199, 60000), area_lists: { [AREA]: STL } }), false, null, [['outside_location:device']]],
  ['area list: both sources, each reports the unavailable list', [{ actions: W, where: { source: 'both', lists: [ref(AREA)] } }], ctx({ location: { ...net(38.7, -90.3), ...dev(38.63, -90.2, 100) } }), false, null, [['outside_location:network', `area_list_unavailable:${AREA}`, 'outside_location:device', `area_list_unavailable:${AREA}`]]],
  ['hours list: inside a window in the list zone', when([HOURS]), ctx({ hours_lists: { [HOURS]: WEEKDAYS } }), true, 0, [[]]],
  ['hours list: outside the window in the list zone', when([HOURS]), ctx({ hours_lists: { [HOURS]: TOKYO_DAY } }), false, null, [['outside_time_window']]],
  ['hours list: not resolved by the verifier', when([HOURS]), ctx({}), false, null, [['outside_time_window', `hours_list_unavailable:${HOURS}`]]],
  ['hours list: a copy with an unknown zone is unavailable', when([HOURS]), ctx({ hours_lists: { [HOURS]: { ...WEEKDAYS, tz: 'Mars/Olympus' } } }), false, null, [['outside_time_window', `hours_list_unavailable:${HOURS}`]]],
  ['hours list: a copy without windows is unavailable', when([HOURS]), ctx({ hours_lists: { [HOURS]: { tz: 'UTC', windows: [] } } }), false, null, [['outside_time_window', `hours_list_unavailable:${HOURS}`]]],
  ['hours list: a second list matches', when([HOURS2, HOURS]), ctx({ hours_lists: { [HOURS]: WEEKDAYS, [HOURS2]: TOKYO_DAY } }), true, 0, [[]]],
  ['hours list: the grant windows allow while the list is unavailable', when([HOURS], { tz: 'UTC', windows: [{ from: '14:00', to: '16:00' }] }), ctx({}), true, 0, [[]]],
  ['hours list: the list allows when the grant windows do not', when([HOURS], { tz: 'UTC', windows: [{ from: '22:00', to: '23:00' }] }), ctx({ hours_lists: { [HOURS]: WEEKDAYS } }), true, 0, [[]]],
  ['hours list: neither the grant windows nor the list', when([HOURS], { tz: 'UTC', windows: [{ from: '22:00', to: '23:00' }] }), ctx({ hours_lists: { [HOURS]: TOKYO_DAY } }), false, null, [['outside_time_window']]],
  ['hours list: not_after still applies', when([HOURS], { not_after: NOW }), ctx({ hours_lists: { [HOURS]: WEEKDAYS } }), false, null, [['after_not_after']]],
  invalid('an address list id in where.lists', { where: { source: 'network', lists: [{ id: 'adl_OFFICES001', uri: U('arl_OFFICES001') }] } }),
  invalid('an hours list in where.lists', { where: { source: 'network', lists: [ref(HOURS)] } }),
  invalid('an area list in when.lists', { when: { lists: [ref(AREA)] } }),
  invalid('the same list twice', { where: { source: 'network', lists: [ref(AREA), ref(AREA)] } }),
  invalid('a list ref with an extra member', { where: { source: 'network', lists: [{ ...ref(AREA), ver: 1 }] } }),
  invalid('a list ref without a uri', { when: { lists: [{ id: HOURS }] } }),
  invalid('a plain http uri', { when: { lists: [{ id: HOURS, uri: `http://example.com/v1/hours/${HOURS}` }] } }),
  invalid('nine lists', { where: { source: 'network', lists: Array.from({ length: 9 }, (_, i) => ref(`arl_OFFICES0${10 + i}`)) } }),
  invalid('an empty list of lists', { when: { lists: [] } }),
  invalid('lists as one object', { where: { source: 'network', lists: ref(AREA) } })
];
