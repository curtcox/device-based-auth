// Hand-written polygon area cases (spec/evaluation.md §3.4). Expectations are worked out by hand:
// each location sits well inside or outside, never on an edge.
const t = iso => Math.floor(Date.parse(iso) / 1000);
const W = ['hashbin:content:write'];
const NOW = t('2026-11-18T15:00:00Z');
const ctx = location => ({ now: NOW, action: 'hashbin:content:write', resource: 'doc-1', location });
const grant = (where) => [{ actions: W, where }];
const corners = list => list.map(([lat, lon]) => ({ lat, lon }));

// A box around St. Louis, 38.4–38.9 N and 90.6–90.0 W (about 55 km by 52 km).
const BOX = { polygon: corners([[38.4, -90.6], [38.4, -90.0], [38.9, -90.0], [38.9, -90.6]]) };
// An L: the square 0–2 by 0–2 with the corner 1–2 by 1–2 cut out (even-odd puts the notch outside).
const ELL = { polygon: corners([[0, 0], [0, 2], [1, 2], [1, 1], [2, 1], [2, 0]]) };
// Fiji's 180th meridian: 17–19 S, from 178 E across to 178 W.
const FIJI = { polygon: corners([[-17, 178], [-17, -178], [-19, -178], [-19, 178]]) };
const ring = (n, lat = 10, lon = 10) => ({ polygon: Array.from({ length: n }, (_, i) => ({ lat: lat + Math.round(Math.sin((2 * Math.PI * i) / n) * 1e4) / 1e4, lon: lon + Math.round(Math.cos((2 * Math.PI * i) / n) * 1e4) / 1e4 })) });
const device = (lat, lon, acc_m) => ({ device: { lat, lon, ...(acc_m === undefined ? {} : { acc_m }), t: NOW - 5 } });
const invalid = (name, areas) => [`invalid polygon area: ${name}`, grant({ source: 'network', areas }), ctx({ network: { lat: 10, lon: 10 } }), false, null, [['invalid_grant']]];

export const placeCases = [
  ['network location inside a polygon', grant({ source: 'network', areas: [BOX] }), ctx({ network: { lat: 38.627, lon: -90.199 } }), true, 0, [[]]],
  ['network location outside a polygon', grant({ source: 'network', areas: [BOX] }), ctx({ network: { lat: 41.88, lon: -87.63 } }), false, null, [['outside_location:network']]],
  ['a network location with only a country never matches a polygon', grant({ source: 'network', areas: [BOX] }), ctx({ network: { country: 'US', region: 'US-MO' } }), false, null, [['outside_location:network']]],
  ['concave polygon: inside the L', grant({ source: 'network', areas: [ELL] }), ctx({ network: { lat: 0.5, lon: 1.5 } }), true, 0, [[]]],
  ['concave polygon: the notch is outside', grant({ source: 'network', areas: [ELL] }), ctx({ network: { lat: 1.5, lon: 1.5 } }), false, null, [['outside_location:network']]],
  ['polygon across the antimeridian: east side', grant({ source: 'network', areas: [FIJI] }), ctx({ network: { lat: -18, lon: 179.5 } }), true, 0, [[]]],
  ['polygon across the antimeridian: west side', grant({ source: 'network', areas: [FIJI] }), ctx({ network: { lat: -18, lon: -179.5 } }), true, 0, [[]]],
  ['polygon across the antimeridian: far away', grant({ source: 'network', areas: [FIJI] }), ctx({ network: { lat: -18, lon: 0 } }), false, null, [['outside_location:network']]],
  ['circles and polygons form one union', grant({ source: 'network', areas: [{ lat: 41.88, lon: -87.63, radius_m: 1000 }, BOX] }), ctx({ network: { lat: 38.627, lon: -90.199 } }), true, 0, [[]]],
  ['device inside a polygon, accuracy clear of every edge', grant({ source: 'device', areas: [BOX] }), ctx(device(38.65, -90.3, 100)), true, 0, [[]]],
  // 0.001° of latitude is about 111 m from the south edge.
  ['device accuracy that reaches a polygon edge does not match', grant({ source: 'device', areas: [BOX] }), ctx(device(38.401, -90.3, 200)), false, null, [['outside_location:device']]],
  ['device accuracy short of a polygon edge matches', grant({ source: 'device', areas: [BOX] }), ctx(device(38.401, -90.3, 50)), true, 0, [[]]],
  // 0.001° of longitude at 38.65 N is about 87 m from the east edge.
  ['device accuracy is measured east-west in shrunken meters', grant({ source: 'device', areas: [BOX] }), ctx(device(38.65, -90.001, 100)), false, null, [['outside_location:device']]],
  ['device without accuracy never matches a polygon', grant({ source: 'device', areas: [BOX] }), ctx(device(38.65, -90.3)), false, null, [['outside_location:device']]],
  ['device with negative accuracy never matches a polygon', grant({ source: 'device', areas: [BOX] }), ctx(device(38.65, -90.3, -1)), false, null, [['outside_location:device']]],
  ['device outside a polygon', grant({ source: 'device', areas: [BOX] }), ctx(device(38.3, -90.3, 10)), false, null, [['outside_location:device']]],
  ['both sources inside a polygon', grant({ source: 'both', areas: [BOX] }), ctx({ network: { lat: 38.7, lon: -90.4 }, ...device(38.65, -90.3, 100) }), true, 0, [[]]],
  ['a 64-corner polygon is valid', grant({ source: 'network', areas: [ring(64)] }), ctx({ network: { lat: 10, lon: 10 } }), true, 0, [[]]],
  invalid('two corners', [{ polygon: corners([[0, 0], [1, 1]]) }]),
  invalid('65 corners', [ring(65)]),
  invalid('not a list', [{ polygon: { lat: 0, lon: 0 } }]),
  invalid('corner latitude out of range', [{ polygon: corners([[0, 0], [91, 1], [0, 2]]) }]),
  invalid('corner longitude out of range', [{ polygon: corners([[0, 0], [1, 181], [0, 2]]) }]),
  invalid('corner as a pair', [{ polygon: [[0, 0], [1, 1], [0, 2]] }]),
  invalid('corner with an extra key', [{ polygon: [{ lat: 0, lon: 0, alt: 1 }, { lat: 1, lon: 1 }, { lat: 0, lon: 2 }] }]),
  invalid('polygon with a radius', [{ ...ELL, radius_m: 100 }]),
  invalid('spans 180° of longitude or more', [{ polygon: corners([[0, 0], [10, 100], [0, -100]]) }]),
  invalid('more than 256 corners in one grant', [ring(64, 1), ring(64, 2), ring(64, 3), ring(64, 4), ring(3, 5)])
];
