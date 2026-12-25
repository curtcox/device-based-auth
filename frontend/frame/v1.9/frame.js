// devicebasedauth.org embeddable frame 1.9 (protocol v1). Built by scripts/build-frame.mjs from packages/browser-sdk and packages/verify. MIT.

// packages/verify/src/shapes.js
var isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function checkKeys(value, allowed, path, errors) {
  if (!isObject(value)) {
    errors.push(`${path} must be an object`);
    return false;
  }
  for (const key of Object.keys(value)) if (!allowed.has(key)) errors.push(`${path}.${key} is not a known constraint`);
  return true;
}

// packages/verify/src/places.js
var R = 63710088e-1;
var rad = (d) => d * Math.PI / 180;
var CIRCLE_KEYS = /* @__PURE__ */ new Set(["lat", "lon", "radius_m"]);
var POLYGON_KEYS = /* @__PURE__ */ new Set(["polygon"]);
var CORNER_KEYS = /* @__PURE__ */ new Set(["lat", "lon"]);
var AREA_LIMITS = Object.freeze({ corners: 64, grantCorners: 256 });
function distanceMeters(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
var isPolygon = (area) => isObject(area) && area.polygon !== void 0;
var unwrap = (lon, ref) => lon - 360 * Math.floor((lon - ref + 180) / 360);
function checkLatLon(p, path, errors) {
  if (!(Number.isFinite(p.lat) && p.lat >= -90 && p.lat <= 90)) errors.push(`${path}.lat must be between -90 and 90`);
  if (!(Number.isFinite(p.lon) && p.lon >= -180 && p.lon <= 180)) errors.push(`${path}.lon must be between -180 and 180`);
}
function validateAreas(areas, path, errors, maxCorners = AREA_LIMITS.grantCorners) {
  let corners = 0;
  areas.forEach((a, i) => {
    const ap = `${path}[${i}]`;
    if (!isPolygon(a)) {
      if (!checkKeys(a, CIRCLE_KEYS, ap, errors)) return;
      checkLatLon(a, ap, errors);
      if (!(Number.isFinite(a.radius_m) && a.radius_m >= 10 && a.radius_m <= 20037508)) errors.push(`${ap}.radius_m must be between 10 and 20,037,508`);
      return;
    }
    if (!checkKeys(a, POLYGON_KEYS, ap, errors)) return;
    const poly = a.polygon;
    if (!Array.isArray(poly) || poly.length < 3 || poly.length > AREA_LIMITS.corners) {
      errors.push(`${ap}.polygon must be a list of 3\u2013${AREA_LIMITS.corners} corners`);
      return;
    }
    corners += poly.length;
    let valid = true;
    poly.forEach((p, j) => {
      const before = errors.length;
      if (checkKeys(p, CORNER_KEYS, `${ap}.polygon[${j}]`, errors)) checkLatLon(p, `${ap}.polygon[${j}]`, errors);
      if (errors.length !== before) valid = false;
    });
    if (!valid) return;
    const lons = poly.map((p) => unwrap(p.lon, poly[0].lon));
    if (Math.max(...lons) - Math.min(...lons) >= 180) errors.push(`${ap}.polygon must span less than 180\xB0 of longitude`);
  });
  if (corners > maxCorners) errors.push(`${path} may have at most ${maxCorners} polygon corners in all`);
}
function insidePolygon(poly, loc) {
  const ref = poly[0].lon;
  const x = unwrap(loc.lon, ref);
  const y = loc.lat;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = unwrap(poly[i].lon, ref);
    const ay = poly[i].lat;
    const bx = unwrap(poly[j].lon, ref);
    const by = poly[j].lat;
    if (ay > y !== by > y && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
  }
  return inside;
}
function edgeDistance(poly, loc) {
  const ref = poly[0].lon;
  const kx = rad(1) * R * Math.cos(rad(loc.lat));
  const ky = rad(1) * R;
  const px = unwrap(loc.lon, ref) * kx;
  const py = loc.lat * ky;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = unwrap(poly[i].lon, ref) * kx - px;
    const ay = poly[i].lat * ky - py;
    const bx = unwrap(poly[j].lon, ref) * kx - px;
    const by = poly[j].lat * ky - py;
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
function areaMatches(area, loc, slack) {
  if (!isPolygon(area)) return distanceMeters(area, loc) + slack <= area.radius_m;
  if (!insidePolygon(area.polygon, loc)) return false;
  return slack === 0 || edgeDistance(area.polygon, loc) >= slack;
}
function describeArea(a) {
  if (isPolygon(a)) {
    const p = a.polygon[0];
    return `inside a ${a.polygon.length}-corner area starting at ${p.lat},${p.lon}`;
  }
  return `within ${a.radius_m >= 1e3 ? `${+(a.radius_m / 1e3).toFixed(1)} km` : `${a.radius_m} m`} of ${a.lat},${a.lon}`;
}

// packages/verify/src/windows.js
var DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
var TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
var WINDOW_KEYS = /* @__PURE__ */ new Set(["days", "from", "to"]);
var minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return typeof tz === "string" && tz.length > 0;
  } catch {
    return false;
  }
}
function validateWindows(windows, path, errors, max) {
  if (!Array.isArray(windows) || windows.length === 0 || windows.length > max) {
    errors.push(`${path} must be a list of 1\u2013${max} windows`);
    return;
  }
  windows.forEach((w, i) => {
    const wp = `${path}[${i}]`;
    if (!isObject(w)) {
      errors.push(`${wp} must be an object`);
      return;
    }
    for (const key of Object.keys(w)) if (!WINDOW_KEYS.has(key)) errors.push(`${wp}.${key} is not a known constraint`);
    if (w.days !== void 0 && (!Array.isArray(w.days) || w.days.length === 0 || w.days.some((d) => !DAYS.includes(d)))) errors.push(`${wp}.days must list days from ${DAYS.join(", ")}`);
    if (typeof w.from !== "string" || !TIME.test(w.from) || w.from === "24:00") errors.push(`${wp}.from must be HH:MM (00:00\u201323:59)`);
    if (typeof w.to !== "string" || !TIME.test(w.to)) errors.push(`${wp}.to must be HH:MM (00:00\u201324:00)`);
    if (w.from === w.to) errors.push(`${wp} from and to must differ`);
  });
}
function localTime(nowSeconds, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(nowSeconds * 1e3)).map((p) => [p.type, p.value]));
  return { day: DAYS.indexOf(parts.weekday.toLowerCase().slice(0, 3)), minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
function inWindow(window2, local) {
  const days = window2.days || DAYS;
  const from = minutes(window2.from);
  const to = window2.to === "24:00" ? 1440 : minutes(window2.to);
  const today = DAYS[local.day];
  const yesterday = DAYS[(local.day + 6) % 7];
  if (from < to) return days.includes(today) && local.minutes >= from && local.minutes < to;
  return days.includes(today) && local.minutes >= from || days.includes(yesterday) && local.minutes < to;
}

// packages/verify/src/ip.js
function parseIp(ip) {
  if (typeof ip !== "string") return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split(".").map(Number);
    if (parts.some((p) => p > 255)) return null;
    return { bits: 32, value: parts.reduce((acc, p) => (acc << 8n) + BigInt(p), 0n) };
  }
  if (!/^[0-9a-fA-F:.]+$/.test(ip) || !ip.includes(":")) return null;
  let address = ip;
  const v4 = address.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    const parsed = parseIp(v4[1]);
    if (!parsed) return null;
    address = address.slice(0, -v4[1].length) + (parsed.value >> 16n).toString(16) + ":" + (parsed.value & 0xffffn).toString(16);
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0 || missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  return { bits: 128, value: groups.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g, 16)), 0n) };
}
function parseCidr(cidr) {
  if (typeof cidr !== "string") return null;
  const [ip, prefixText, extra] = cidr.split("/");
  if (extra !== void 0 || prefixText === void 0 || !/^\d{1,3}$/.test(prefixText)) return null;
  const parsed = parseIp(ip);
  const prefix = Number(prefixText);
  if (!parsed || prefix > parsed.bits) return null;
  return { ...parsed, prefix };
}
function ipInCidr(ip, cidr) {
  const address = parseIp(ip);
  const range = parseCidr(cidr);
  if (!address || !range || address.bits !== range.bits) return false;
  const shift = BigInt(range.bits - range.prefix);
  return address.value >> shift === range.value >> shift;
}
function sameIp(a, b) {
  const x = parseIp(a);
  const y = parseIp(b);
  return Boolean(x && y) && x.bits === y.bits && x.value === y.value;
}

// packages/verify/src/net.js
var NET_KEYS = /* @__PURE__ */ new Set(["client", "server"]);
var DIRECTION_KEYS = /* @__PURE__ */ new Set(["addresses", "route", "latency"]);
var ADDRESS_KEYS = /* @__PURE__ */ new Set(["of", "cidrs", "lists", "dns", "webhook"]);
var LIST_KEYS = /* @__PURE__ */ new Set(["id", "uri"]);
var DNS_KEYS = /* @__PURE__ */ new Set(["names", "dnssec"]);
var ROUTE_KEYS = /* @__PURE__ */ new Set(["relays", "min_hops", "max_hops", "require_attested"]);
var LATENCY_KEYS = /* @__PURE__ */ new Set(["max_rtt_ms", "samples", "reuse_s"]);
var NET_LIMITS = Object.freeze({ cidrs: 64, lists: 8, names: 16, relays: 16, maxHops: 4, maxRttMs: 5e3, samples: 5, maxReuse: 300, uriLength: 512 });
var ADDRESS_LIST_ID = /^adl_[A-Za-z0-9]{8,64}$/;
var LIST_URI = /^(?:https:\/\/[^\s/]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?)\/\S*$/;
var DEVICE_ID = /^dev_[A-Za-z0-9]{8,64}$/;
var GATE_ID = /^gate_[A-Za-z0-9]{8,64}$/;
var LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
var ROUTE_ERROR = /^[a-z0-9_]{1,64}$/;
var isInt = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
function validHostName(name) {
  if (typeof name !== "string" || name.length > 253) return false;
  const labels = name.split(".");
  return labels.length >= 2 && labels.every((l) => LABEL.test(l)) && !/^\d+$/.test(labels[labels.length - 1]);
}
var unknownIn = (value, allowed, path) => isObject(value) ? Object.keys(value).filter((k) => !allowed.has(k)).map((k) => `${path}.${k}`) : [];
function netUnknownKeys(net) {
  if (!isObject(net)) return [];
  const paths = unknownIn(net, NET_KEYS, "net");
  for (const side of ["client", "server"]) {
    const d = net[side];
    const p = `net.${side}`;
    paths.push(...unknownIn(d, DIRECTION_KEYS, p));
    if (!isObject(d)) continue;
    paths.push(...unknownIn(d.addresses, ADDRESS_KEYS, `${p}.addresses`), ...unknownIn(d.route, ROUTE_KEYS, `${p}.route`), ...unknownIn(d.latency, LATENCY_KEYS, `${p}.latency`));
    if (isObject(d.addresses)) {
      paths.push(...unknownIn(d.addresses.dns, DNS_KEYS, `${p}.addresses.dns`));
      if (Array.isArray(d.addresses.lists)) d.addresses.lists.forEach((l, i) => paths.push(...unknownIn(l, LIST_KEYS, `${p}.addresses.lists[${i}]`)));
    }
  }
  return paths;
}
function checkList(value, path, errors, max, test, message) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    errors.push(`${path} must be a list of 1\u2013${max} entries`);
    return;
  }
  if (new Set(value).size !== value.length) errors.push(`${path} has duplicates`);
  value.forEach((v, i) => {
    if (!test(v)) errors.push(`${path}[${i}] ${message}`);
  });
}
var isListRef = (l) => isObject(l) && typeof l.id === "string" && ADDRESS_LIST_ID.test(l.id) && typeof l.uri === "string" && l.uri.length <= NET_LIMITS.uriLength && LIST_URI.test(l.uri);
function validateLists(lists, path, errors) {
  checkList(lists, path, errors, NET_LIMITS.lists, isListRef, 'must be { id: "adl_\u2026", uri: "https://\u2026" }');
  if (Array.isArray(lists) && new Set(lists.map((l) => l?.id)).size !== lists.length) errors.push(`${path} names a list twice`);
}
function validateDns(dns, path, errors) {
  if (!isObject(dns)) {
    errors.push(`${path} must be an object`);
    return;
  }
  checkList(dns.names, `${path}.names`, errors, NET_LIMITS.names, validHostName, 'must be a lower-case host name like "vpn.example.com"');
  if (dns.dnssec !== void 0 && typeof dns.dnssec !== "boolean") errors.push(`${path}.dnssec must be true or false`);
}
function validateWebhook(webhook, side, path, errors) {
  if (side === "server") errors.push(`${path} is only for net.client (devicebasedauth.org asks the webhook during online authorization)`);
  else if (typeof webhook !== "string" || !GATE_ID.test(webhook)) errors.push(`${path} must be a webhook gate id like "gate_\u2026"`);
}
function validateAddresses(a, side, hasRoute, path, errors) {
  if (!isObject(a)) {
    errors.push(`${path} must be an object`);
    return;
  }
  if (a.of !== void 0 && a.of !== "peer" && a.of !== "origin") errors.push(`${path}.of must be "peer" or "origin"`);
  if (a.of === "origin" && side === "server") errors.push(`${path}.of "origin" is only for net.client (a device sees the server's address directly)`);
  if (a.of === "origin" && !hasRoute) errors.push(`${path}.of "origin" needs a route: the first relay records the device's address`);
  if (a.cidrs !== void 0) checkList(a.cidrs, `${path}.cidrs`, errors, NET_LIMITS.cidrs, (c) => !!parseCidr(c), 'must be a CIDR range like "203.0.113.0/24"');
  if (a.lists !== void 0) validateLists(a.lists, `${path}.lists`, errors);
  if (a.dns !== void 0) validateDns(a.dns, `${path}.dns`, errors);
  if (a.webhook !== void 0) validateWebhook(a.webhook, side, `${path}.webhook`, errors);
  if ([a.cidrs, a.lists, a.dns, a.webhook].every((source) => source === void 0)) errors.push(`${path} needs at least one of cidrs, lists, dns or webhook`);
}
function validateRoute(r, path, errors) {
  if (!isObject(r)) {
    errors.push(`${path} must be an object`);
    return;
  }
  checkList(r.relays, `${path}.relays`, errors, NET_LIMITS.relays, (id) => typeof id === "string" && DEVICE_ID.test(id), 'must be a relay device id like "dev_\u2026"');
  const min = r.min_hops ?? 1;
  const max = r.max_hops ?? NET_LIMITS.maxHops;
  if (!isInt(min, 1, NET_LIMITS.maxHops)) errors.push(`${path}.min_hops must be an integer 1\u2013${NET_LIMITS.maxHops}`);
  if (!isInt(max, 1, NET_LIMITS.maxHops)) errors.push(`${path}.max_hops must be an integer 1\u2013${NET_LIMITS.maxHops}`);
  else if (isInt(min, 1, NET_LIMITS.maxHops) && min > max) errors.push(`${path}.min_hops must not exceed max_hops`);
  if (r.require_attested !== void 0 && typeof r.require_attested !== "boolean") errors.push(`${path}.require_attested must be true or false`);
}
function validateLatency(l, path, errors) {
  if (!isObject(l)) {
    errors.push(`${path} must be an object`);
    return;
  }
  if (!isInt(l.max_rtt_ms, 1, NET_LIMITS.maxRttMs)) errors.push(`${path}.max_rtt_ms must be an integer 1\u2013${NET_LIMITS.maxRttMs}`);
  if (l.samples !== void 0 && !isInt(l.samples, 1, NET_LIMITS.samples)) errors.push(`${path}.samples must be an integer 1\u2013${NET_LIMITS.samples}`);
  if (l.reuse_s !== void 0 && !isInt(l.reuse_s, 0, NET_LIMITS.maxReuse)) errors.push(`${path}.reuse_s must be an integer 0\u2013${NET_LIMITS.maxReuse}`);
}
function validateNet(net, path = "grant.net") {
  const errors = [];
  if (!isObject(net)) return [`${path} must be an object`];
  if (net.client === void 0 && net.server === void 0) errors.push(`${path} needs client or server`);
  for (const side of ["client", "server"]) {
    const d = net[side];
    const p = `${path}.${side}`;
    if (d === void 0) continue;
    if (!isObject(d)) {
      errors.push(`${p} must be an object`);
      continue;
    }
    if (d.addresses === void 0 && d.route === void 0 && d.latency === void 0) errors.push(`${p} needs at least one of addresses, route or latency`);
    if (d.addresses !== void 0) validateAddresses(d.addresses, side, d.route !== void 0, `${p}.addresses`, errors);
    if (d.route !== void 0) validateRoute(d.route, `${p}.route`, errors);
    if (d.latency !== void 0) validateLatency(d.latency, `${p}.latency`, errors);
  }
  return errors;
}
function checkRoute(r, route, routeError, reasons) {
  if (routeError !== void 0 && routeError !== null) {
    reasons.push(`route_invalid:${typeof routeError === "string" && ROUTE_ERROR.test(routeError) ? routeError : "malformed"}`);
    return;
  }
  if (!route) {
    reasons.push("route_required");
    return;
  }
  const hops = route.relays.length;
  if (hops < (r.min_hops ?? 1) || hops > (r.max_hops ?? NET_LIMITS.maxHops)) reasons.push("route_invalid:hop_count");
  if (r.require_attested && !(Array.isArray(route.attested) && route.attested.length === hops && route.attested.every((a) => a === true))) reasons.push("route_invalid:relay_not_attested");
  if (!route.relays.every((id) => r.relays.includes(id))) reasons.push("route_relay_not_allowed");
}
function checkLatency(l, rtt, reasons) {
  if (typeof rtt !== "number" || !Number.isFinite(rtt) || rtt < 0) reasons.push("rtt_required");
  else if (rtt > l.max_rtt_ms) reasons.push("rtt_exceeded");
}
function checkNetClient(client, context, reasons, online) {
  if (!client) return;
  const network = isObject(context.location?.network) ? context.location.network : {};
  const route = isObject(context.route) && Array.isArray(context.route.relays) ? context.route : null;
  if (client.addresses) checkAddresses(client.addresses, client.addresses.of === "origin" ? route?.origin : network.ip, context, reasons, online);
  if (client.route) checkRoute(client.route, route, context.route_error, reasons);
  if (client.latency) checkLatency(client.latency, network.rtt_ms, reasons);
}
var resolved = (found, name, member) => isObject(found) && Object.hasOwn(found, name) && isObject(found[name]) && Array.isArray(found[name][member]) ? found[name] : null;
var webhookAllows = (answers, id) => isObject(answers) && Object.hasOwn(answers, id) && answers[id] === true;
function addressSources(a, context) {
  return {
    lists: (a.lists || []).map((l) => ({ id: l.id, found: resolved(context.address_lists, l.id, "cidrs") })),
    names: (a.dns?.names || []).map((name) => {
      const found = resolved(context.dns, name, "addrs");
      return { name, found, valid: Boolean(found) && (a.dns.dnssec !== true || found.dnssec === true) };
    })
  };
}
function unresolvedReasons({ lists, names }) {
  return [
    ...lists.filter((l) => !l.found).map((l) => `address_list_unavailable:${l.id}`),
    ...names.filter((n) => !n.valid).map((n) => n.found ? `dns_unvalidated:${n.name}` : `dns_unresolved:${n.name}`)
  ];
}
function checkAddresses(a, address, context, reasons, online) {
  if (typeof address !== "string" || address === "") {
    reasons.push("address_unavailable");
    return;
  }
  const sources = addressSources(a, context);
  const allowed = (a.cidrs || []).some((c) => ipInCidr(address, c)) || sources.lists.some((l) => l.found?.cidrs.some((c) => ipInCidr(address, c))) || sources.names.some((n) => n.valid && n.found.addrs.some((x) => sameIp(address, x)));
  if (allowed) return;
  if (a.webhook && !context.online) {
    online.address_webhook = a.webhook;
    return;
  }
  if (a.webhook && webhookAllows(context.address_webhook, a.webhook)) return;
  reasons.push("address_not_allowed", ...unresolvedReasons(sources));
}
function joinOr(items) {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}
function describeAddresses(a) {
  const sources = [...a.cidrs || []];
  for (const l of a.lists || []) sources.push(`the addresses in list ${l.id}`);
  for (const n of a.dns?.names || []) sources.push(`the addresses of ${n}${a.dns.dnssec ? " (DNSSEC-validated)" : ""}`);
  if (a.webhook) sources.push(`addresses webhook ${a.webhook} allows`);
  return joinOr(sources);
}
function describeRoute(r) {
  const min = r.min_hops ?? 1;
  const max = r.max_hops ?? NET_LIMITS.maxHops;
  const hops = min === max ? `${min} hop${min === 1 ? "" : "s"}` : `${min}\u2013${max} hops`;
  return `through relay${r.relays.length > 1 ? "s" : ""} ${joinOr(r.relays)} (${hops}${r.require_attested ? ", attested relays only" : ""})`;
}
function describeNet(net) {
  const parts = [];
  const c = net?.client;
  if (c?.addresses) parts.push(`only from ${c.addresses.of === "origin" ? "devices at " : ""}${describeAddresses(c.addresses)}`);
  if (c?.route) parts.push(`only ${describeRoute(c.route)}`);
  if (c?.latency) parts.push(`only from a device answering within ${c.latency.max_rtt_ms} ms`);
  const s = net?.server;
  if (s?.addresses) parts.push(`sending only to servers at ${describeAddresses(s.addresses)}`);
  if (s?.route) parts.push(`sending only ${describeRoute(s.route)}`);
  if (s?.latency) parts.push(`sending only to a server answering within ${s.latency.max_rtt_ms} ms`);
  return parts;
}

// packages/verify/src/org-requirements.js
var DIGITS = /^[1-9][0-9]{0,19}$/;
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var CHATGPT_WORKSPACE = /^[A-Za-z0-9._-]{4,128}$/;
var ORG_REQUIREMENTS = Object.freeze({
  github: { org: ["org_id", DIGITS, "the numeric organisation id, as a string"], group: ["team_id", DIGITS, "the numeric team id, as a string"], role: ["role", /^admin$/, '"admin"'], name: "GitHub organisation" },
  entra: { org: ["tenant_id", UUID, "the tenant id (a lowercase GUID)"], group: ["group_id", UUID, "the group object id (a lowercase GUID)"], role: ["role", /^[A-Za-z0-9._-]{1,100}$/, "an app role value"], name: "Microsoft Entra tenant" },
  google: { org: ["customer_id", /^C[0-9a-z]{5,20}$/, "the Workspace customer id (C\u2026)"], group: ["group_id", /^[0-9a-z]{6,40}$/, "the group id"], name: "Google Workspace" },
  claude_org: { org: ["org_id", UUID, "the Claude organisation id (a lowercase UUID)"], name: "Claude organisation" },
  openai_org: { org: ["org_id", /^org-[A-Za-z0-9]{8,64}$/, "the OpenAI organisation id (org-\u2026)"], name: "OpenAI organisation" }
});
var ORG_REQUIRE_KEYS = Object.freeze(Object.keys(ORG_REQUIREMENTS));
var SKEW = 60;
function validateOrgRequirements(require2, path, errors) {
  for (const provider of ORG_REQUIRE_KEYS) {
    if (require2[provider] === void 0) continue;
    const spec = ORG_REQUIREMENTS[provider];
    const value = require2[provider];
    const where = `${path}.${provider}`;
    if (!isObject(value)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    const members = [spec.org, spec.group, spec.role].filter(Boolean);
    for (const key of Object.keys(value)) if (!members.some((m) => m[0] === key)) errors.push(`${where}.${key} is not a known member`);
    if (value[spec.org[0]] === void 0) errors.push(`${where}.${spec.org[0]} is required`);
    for (const [key, pattern, what] of members) if (value[key] !== void 0 && !(typeof value[key] === "string" && pattern.test(value[key]))) errors.push(`${where}.${key} must be ${what}`);
  }
}
function orgRequirements(require2) {
  if (!isObject(require2)) return [];
  return ORG_REQUIRE_KEYS.filter((p) => isObject(require2[p])).map((provider) => {
    const spec = ORG_REQUIREMENTS[provider];
    const value = require2[provider];
    return { provider, org: value[spec.org[0]], ...spec.group && value[spec.group[0]] !== void 0 ? { group: value[spec.group[0]] } : {}, ...spec.role && value[spec.role[0]] !== void 0 ? { role: value[spec.role[0]] } : {} };
  });
}
function membershipSatisfies(record, requirement) {
  return isObject(record) && record.member === true && record.provider === requirement.provider && record.org === requirement.org && (record.group ?? null) === (requirement.group ?? null) && (requirement.role === void 0 || record.role === requirement.role);
}
function checkOrgRequirements(require2, context, reasons, online) {
  const required = orgRequirements(require2);
  if (!required.length) return;
  const c = context.confirmation;
  const now = context.now;
  if (isObject(c) && c.orgs === true && Number.isSafeInteger(c.iat) && Number.isSafeInteger(c.exp) && now + SKEW >= c.iat && now - SKEW < c.exp) return;
  online.orgs = required;
  if (!context.online) return;
  const memberships = Array.isArray(context.memberships) ? context.memberships : [];
  if (!required.every((r) => memberships.some((m) => membershipSatisfies(m, r)))) reasons.push("org_membership_required");
}
function describeOrgRequirements(require2) {
  return orgRequirements(require2).map((r) => `only while the owner's linked account is ${r.role ? `an ${r.role} of` : "a member of"} ${ORG_REQUIREMENTS[r.provider].name} ${r.org}${r.group ? ` (group ${r.group})` : ""}`);
}
function validateWorkspaceRequirement(require2, path, errors) {
  if (require2.chatgpt_workspace === void 0) return;
  if (typeof require2.chatgpt_workspace !== "string" || !CHATGPT_WORKSPACE.test(require2.chatgpt_workspace)) {
    errors.push(`${path}.chatgpt_workspace must be a ChatGPT workspace id (4\u2013128 characters)`);
  }
}
function checkWorkspaceRequirement(require2, context, reasons) {
  if (require2?.chatgpt_workspace === void 0) return;
  if (context.chatgpt_workspace !== require2.chatgpt_workspace) reasons.push("chatgpt_workspace_required");
}
function describeWorkspaceRequirement(require2) {
  return typeof require2?.chatgpt_workspace === "string" ? [`only from ChatGPT workspace ${require2.chatgpt_workspace}`] : [];
}

// packages/verify/src/subjects.js
var SUBJECT_PROVIDERS = Object.freeze(["github", "microsoft", "google", "anthropic", "openai"]);
var NAMES = Object.freeze({ github: "GitHub", microsoft: "Microsoft", google: "Google", anthropic: "Claude", openai: "OpenAI" });
function validateSubjectRequirement(require2, path, errors) {
  const value = require2.subject;
  if (value === void 0) return;
  if (!(Array.isArray(value) && value.length >= 1 && value.every((p) => typeof p === "string" && SUBJECT_PROVIDERS.includes(p)) && new Set(value).size === value.length)) {
    errors.push(`${path}.subject must list distinct providers from ${SUBJECT_PROVIDERS.join(", ")}`);
  }
}
function describeSubjectRequirement(require2) {
  const asked = Array.isArray(require2?.subject) ? SUBJECT_PROVIDERS.filter((p) => require2.subject.includes(p)) : [];
  if (!asked.length) return [];
  const names = asked.map((p) => NAMES[p]);
  const joined = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return [`showing the site the owner's linked ${joined} account${names.length > 1 ? "s" : ""}`];
}

// packages/verify/src/model-limits.js
var BROKER_PAYERS = Object.freeze(["linked", "link", "balance"]);
var BROKER_SERVER_TOOLS = Object.freeze(["web_search", "web_fetch", "code_execution", "file_search", "image_generation"]);
var MAX_OUTPUT_TOKENS = 64e3;
var MAX_GRANT_LINKS = 16;
var MAX_GRANT_TOOLS = 64;
var GRANT_LINK_ID = /^lnk_[0-9A-Z]{16}$/;
var GRANT_TOOL_FUNCTION = /^function:[A-Za-z0-9_.-]{1,128}$/;
var MODEL_LIMIT_KEYS = Object.freeze(["max_output_tokens", "payers", "links", "tools"]);
var CAVEAT_KEYS = Object.freeze(["spend_usd_per_month", ...MODEL_LIMIT_KEYS]);
function distinctStrings(value, max, test) {
  return Array.isArray(value) && value.length >= 1 && value.length <= max && value.every((item) => typeof item === "string" && test(item)) && new Set(value).size === value.length;
}
function validGrantTool(entry) {
  return entry === "function" || BROKER_SERVER_TOOLS.includes(entry) || GRANT_TOOL_FUNCTION.test(entry);
}
function validateModelLimits(limits, path, errors) {
  const { max_output_tokens: output, payers, links, tools } = limits;
  if (output !== void 0 && !(Number.isSafeInteger(output) && output >= 1 && output <= MAX_OUTPUT_TOKENS)) {
    errors.push(`${path}.max_output_tokens must be an integer from 1 to ${MAX_OUTPUT_TOKENS.toLocaleString("en-US")}`);
  }
  if (payers !== void 0 && !distinctStrings(payers, BROKER_PAYERS.length, (p) => BROKER_PAYERS.includes(p))) {
    errors.push(`${path}.payers must list 1\u2013${BROKER_PAYERS.length} distinct payers from ${BROKER_PAYERS.join(", ")}`);
  }
  if (links !== void 0 && !distinctStrings(links, MAX_GRANT_LINKS, (l) => GRANT_LINK_ID.test(l))) {
    errors.push(`${path}.links must list 1\u2013${MAX_GRANT_LINKS} distinct link ids like "lnk_\u2026"`);
  }
  if (tools !== void 0 && !distinctStrings(tools, MAX_GRANT_TOOLS, validGrantTool)) {
    errors.push(`${path}.tools must list 1\u2013${MAX_GRANT_TOOLS} distinct tools ("function", "function:<name>", or from ${BROKER_SERVER_TOOLS.join(", ")})`);
  }
}
function grantCaveats(grant) {
  const limits = grant?.limits;
  if (!limits || typeof limits !== "object") return {};
  const out = {};
  for (const key of CAVEAT_KEYS) {
    if (limits[key] !== void 0) out[key] = Array.isArray(limits[key]) ? [...limits[key]] : limits[key];
  }
  return out;
}
var joinOr2 = (items) => items.length === 1 ? items[0] : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
function describeModelLimits(limits) {
  if (!limits) return [];
  const parts = [];
  if (limits.max_output_tokens !== void 0) parts.push(`at most ${limits.max_output_tokens} output tokens per model call`);
  if (Array.isArray(limits.payers) && limits.payers.length) parts.push(`paying via ${limits.payers.join(", then ")}`);
  if (Array.isArray(limits.links) && limits.links.length) {
    parts.push(`only through provider link${limits.links.length > 1 ? "s" : ""} ${joinOr2(limits.links)}`);
  }
  if (Array.isArray(limits.tools) && limits.tools.length) parts.push(`allowing only tools ${joinOr2(limits.tools)}`);
  return parts;
}

// packages/verify/src/vocabulary.js
var VOCABULARY_VERSIONS = Object.freeze([1, 2]);
var GATE_LIMITS = Object.freeze({ entries: 3, gates: 5, minTimeout: 10, maxTimeout: 86400, maxWebhookTimeout: 604800, defaultTimeout: 300, maxReuse: 3600 });
var GATE_KINDS = Object.freeze(["owner", "dba-device", "totp", "webauthn", "webhook", "duo", "okta-verify", "group", "digital_credential", "circle"]);
var STEP_UP_GATES = Object.freeze([Object.freeze({ any: Object.freeze(["owner"]), timeout_s: 600, on_timeout: "deny" })]);

// packages/verify/src/jose.js
var encoder = new TextEncoder();
var decoder = new TextDecoder();
var ES256 = { name: "ECDSA", namedCurve: "P-256" };
var SIGN = { name: "ECDSA", hash: "SHA-256" };
function b64u(input) {
  const bytes = typeof input === "string" ? encoder.encode(input) : input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function unb64u(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("invalid base64url");
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}
function unb64uJson(value) {
  return JSON.parse(decoder.decode(unb64u(value)));
}
async function sha256b64u(value) {
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", typeof value === "string" ? encoder.encode(value) : value)));
}
function publicJwk(jwk) {
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") throw new Error("expected a P-256 public JWK");
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
}
async function jwkThumbprint(jwk) {
  const { crv, kty, x, y } = publicJwk(jwk);
  return sha256b64u(JSON.stringify({ crv, kty, x, y }));
}
async function generateKeyPair(extractable = false) {
  return crypto.subtle.generateKey(ES256, extractable, ["sign", "verify"]);
}
async function exportPublicJwk(publicKey) {
  return publicJwk(await crypto.subtle.exportKey("jwk", publicKey));
}
async function importJwk(jwk, usage = jwk.d ? "sign" : "verify") {
  const key = usage === "sign" ? { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d } : publicJwk(jwk);
  return crypto.subtle.importKey("jwk", key, ES256, false, [usage]);
}
async function signJws(header, payload, privateKey) {
  const input = `${b64u(JSON.stringify({ ...header, alg: "ES256" }))}.${b64u(JSON.stringify(payload))}`;
  const bytes = encoder.encode(input);
  const signature = typeof privateKey?.sign === "function" ? await privateKey.sign(bytes) : await crypto.subtle.sign(SIGN, privateKey, bytes);
  const raw = signature instanceof Uint8Array ? signature : new Uint8Array(signature);
  if (raw.length !== 64) throw new Error("an ES256 signature is 64 bytes (r \u2016 s)");
  return `${input}.${b64u(raw)}`;
}
function decodeJws(jws, maxLength = 65536) {
  if (typeof jws !== "string" || jws.length > maxLength) throw new Error("invalid_format");
  const parts = jws.split(".");
  if (parts.length !== 3) throw new Error("invalid_format");
  try {
    const header = unb64uJson(parts[0]);
    const payload = unb64uJson(parts[1]);
    const signature = unb64u(parts[2]);
    if (!header || typeof header !== "object" || !payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("invalid_format");
    return { header, payload, signature, signingInput: `${parts[0]}.${parts[1]}` };
  } catch {
    throw new Error("invalid_format");
  }
}
async function verifyJws(jws, key, maxLength) {
  let decoded;
  try {
    decoded = decodeJws(jws, maxLength);
  } catch {
    return null;
  }
  if (decoded.header.alg !== "ES256" || decoded.signature.length !== 64) return null;
  const cryptoKey = key?.type ? key : await importJwk(key, "verify");
  const ok = await crypto.subtle.verify(SIGN, cryptoKey, decoded.signature, encoder.encode(decoded.signingInput));
  return ok ? decoded : null;
}

// packages/verify/src/address-lists.js
var ADDRESS_LIST_DEFAULTS = Object.freeze({ maxAge: 60, staleFor: 600, failureBackoff: 5, maxLists: 8, maxEntries: 1e4, maxBytes: 2 * 1024 * 1024, clockSkew: 60 });

// packages/verify/src/device-key.js
var DEVICE_KEY_ID = /^dk_[A-Za-z0-9_-]{43}$/;
function deviceKeyId(jkt) {
  if (typeof jkt !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(jkt)) throw new Error("A device key id needs a key thumbprint");
  return `dk_${jkt}`;
}
function credentialDeviceKeyId(payload) {
  if (typeof payload?.dk === "string" && DEVICE_KEY_ID.test(payload.dk)) return payload.dk;
  return typeof payload?.cnf?.jkt === "string" ? deviceKeyId(payload.cnf.jkt) : null;
}

// packages/verify/src/roles.js
var ROLE_ID = /^role_[A-Za-z0-9]{8,64}$/;
var ROLE_MAX_MEMBERS = 1e3;
function roleErrors(body) {
  const { max_members: max, members } = body ?? {};
  if (!Number.isSafeInteger(max) || max < 1 || max > ROLE_MAX_MEMBERS) return [`max_members must be 1 to ${ROLE_MAX_MEMBERS}`];
  if (!Array.isArray(members) || !members.every((m) => typeof m === "string" && DEVICE_KEY_ID.test(m))) return ["members must list device key ids (dk_\u2026)"];
  if (new Set(members).size !== members.length) return ["members names a device twice"];
  return members.length > max ? [`members lists ${members.length} devices; max_members is ${max}`] : [];
}
var roleIdOf = (name) => typeof name === "string" && name.startsWith("role:") && ROLE_ID.test(name.slice(5)) ? name.slice(5) : null;
var held = (roles, id) => roles && typeof roles === "object" && Object.hasOwn(roles, id) && roleErrors(roles[id]).length === 0 ? roles[id] : null;
function roleCovers(pattern, resource, roles) {
  const id = roleIdOf(pattern);
  return Boolean(id && typeof resource === "string" && resource.startsWith("device:") && held(roles, id)?.members.includes(resource.slice(7)));
}
function unavailableRoles(patterns, resource, roles) {
  if (typeof resource !== "string" || !resource.startsWith("device:")) return [];
  return [...new Set((patterns || []).map(roleIdOf).filter((id) => id && !held(roles, id)))].map((id) => `role_unavailable:${id}`);
}

// packages/verify/src/named-lists.js
var AREA_LIST_ID = /^arl_[A-Za-z0-9]{8,64}$/;
var HOURS_LIST_ID = /^hrl_[A-Za-z0-9]{8,64}$/;
var NAMED_LIST_LIMITS = Object.freeze({ refs: 8, areas: 256, listCorners: 2048, windows: 64, uriLength: 512 });
var LIST_URI2 = /^(?:https:\/\/[^\s/]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?)\/\S*$/;
var REF_KEYS = /* @__PURE__ */ new Set(["id", "uri"]);
function validateListRefs(value, kind, path, errors) {
  const pattern = kind === "area" ? AREA_LIST_ID : HOURS_LIST_ID;
  const prefix = kind === "area" ? "arl_" : "hrl_";
  if (!Array.isArray(value) || value.length === 0 || value.length > NAMED_LIST_LIMITS.refs) {
    errors.push(`${path} must be a list of 1\u2013${NAMED_LIST_LIMITS.refs} lists`);
    return;
  }
  const ids = /* @__PURE__ */ new Set();
  value.forEach((l, i) => {
    const ok = isObject(l) && Object.keys(l).every((k) => REF_KEYS.has(k)) && typeof l.id === "string" && pattern.test(l.id) && typeof l.uri === "string" && l.uri.length <= NAMED_LIST_LIMITS.uriLength && LIST_URI2.test(l.uri);
    if (!ok) {
      errors.push(`${path}[${i}] must be { id: "${prefix}\u2026", uri: "https://\u2026" }`);
      return;
    }
    if (ids.has(l.id)) errors.push(`${path} names ${l.id} twice`);
    ids.add(l.id);
  });
}
function areaListErrors(body) {
  const errors = [];
  const areas = body?.areas;
  if (!Array.isArray(areas) || areas.length === 0 || areas.length > NAMED_LIST_LIMITS.areas) errors.push(`areas must be a list of 1\u2013${NAMED_LIST_LIMITS.areas} areas`);
  else validateAreas(areas, "areas", errors, NAMED_LIST_LIMITS.listCorners);
  return errors;
}
function hoursListErrors(body) {
  const errors = [];
  if (!validTimeZone(body?.tz)) errors.push("tz must be an IANA time zone");
  validateWindows(body?.windows, "windows", errors, NAMED_LIST_LIMITS.windows);
  return errors;
}
var held2 = (lists, id, valid) => isObject(lists) && Object.hasOwn(lists, id) && isObject(lists[id]) && valid(lists[id]) ? lists[id] : null;
var heldAreaList = (context, id) => held2(context.area_lists, id, (l) => areaListErrors(l).length === 0);
var heldHoursList = (context, id) => held2(context.hours_lists, id, (l) => hoursListErrors(l).length === 0);
function areaListsMatch(refs, context, loc, slack) {
  return (refs || []).some((r) => heldAreaList(context, r.id)?.areas.some((a) => areaMatches(a, loc, slack)));
}
function hoursListsMatch(refs, context, now) {
  return (refs || []).some((r) => {
    const list2 = heldHoursList(context, r.id);
    if (!list2) return false;
    const local = localTime(now, list2.tz);
    return list2.windows.some((w) => inWindow(w, local));
  });
}
function unavailableAreaLists(refs, context) {
  return (refs || []).filter((r) => !heldAreaList(context, r.id)).map((r) => `area_list_unavailable:${r.id}`);
}
function unavailableHoursLists(refs, context) {
  return (refs || []).filter((r) => !heldHoursList(context, r.id)).map((r) => `hours_list_unavailable:${r.id}`);
}

// packages/verify/src/grant-validation.js
var USE_PERIODS = ["minute", "hour", "day", "month", "total"];
var GRANT_KEYS = /* @__PURE__ */ new Set(["actions", "resources", "when", "where", "net", "limits", "require"]);
var WHEN_KEYS = /* @__PURE__ */ new Set(["tz", "windows", "lists", "not_before", "not_after"]);
var WHERE_KEYS = /* @__PURE__ */ new Set(["source", "countries", "regions", "areas", "lists", "networks"]);
var LIMIT_KEYS = /* @__PURE__ */ new Set(["uses", "spend_usd_per_month", ...MODEL_LIMIT_KEYS]);
var USES_KEYS = /* @__PURE__ */ new Set(["count", "per"]);
var REQUIRE_KEYS = /* @__PURE__ */ new Set(["online", "step_up", "attestation", "verified_boot", "app_ids", "gates", "gates_reuse_s", "confirmation", "subject", "chatgpt_workspace", ...ORG_REQUIRE_KEYS]);
var GATE_ENTRY_KEYS = /* @__PURE__ */ new Set(["any", "timeout_s", "on_timeout", "min_wait_s"]);
var GATE_ID2 = /^gate_[A-Za-z0-9]{8,64}$/;
var ATTESTATION_LEVELS = { hardware: ["tee", "strongbox", "secure_enclave", "tpm"], strongbox: ["strongbox"] };
var APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/;
var ANDROID_APP_ID = /^android:[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+:[0-9a-f]{64}$/;
var MAX_APP_IDS = 16;
var ACTION = /^[a-z0-9-]{1,32}(?::[a-z0-9_.-]{1,64})*:(?:[a-z0-9_.-]{1,64}|\*)$/;
var LIMITS = Object.freeze({ grants: 32, actions: 64, resources: 64, windows: 16, places: 64, networks: 64, resourceLength: 256 });
function checkStringList(value, path, errors, max, test, message) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    errors.push(`${path} must be a list of 1\u2013${max} entries`);
    return;
  }
  value.forEach((item, i) => {
    if (typeof item !== "string" || !test(item)) errors.push(`${path}[${i}] ${message}`);
  });
}
function validateWhen(when, path, errors) {
  const { tz, windows, lists, not_before: nb, not_after: na } = when;
  if (windows !== void 0) {
    if (!validTimeZone(tz)) errors.push(`${path}.tz must be an IANA time zone when windows are given`);
    validateWindows(windows, `${path}.windows`, errors, LIMITS.windows);
  } else if (tz !== void 0 && !validTimeZone(tz)) errors.push(`${path}.tz must be an IANA time zone`);
  if (lists !== void 0) validateListRefs(lists, "hours", `${path}.lists`, errors);
  for (const [k, v] of [["not_before", nb], ["not_after", na]]) if (v !== void 0 && !Number.isSafeInteger(v)) errors.push(`${path}.${k} must be a NumericDate (seconds)`);
  if (Number.isSafeInteger(nb) && Number.isSafeInteger(na) && nb >= na) errors.push(`${path}.not_before must be earlier than not_after`);
}
function validateWhere(where, path, errors) {
  const { source, countries, regions, areas, lists, networks } = where;
  if (!["network", "device", "both"].includes(source)) errors.push(`${path}.source must be "network", "device" or "both"`);
  if (countries !== void 0) checkStringList(countries, `${path}.countries`, errors, LIMITS.places, (c) => /^[A-Z]{2}$/.test(c), 'must be an ISO 3166-1 alpha-2 code like "US"');
  if (regions !== void 0) checkStringList(regions, `${path}.regions`, errors, LIMITS.places, (r) => /^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(r), 'must be an ISO 3166-2 code like "US-MO"');
  if (areas !== void 0) {
    if (!Array.isArray(areas) || areas.length === 0 || areas.length > LIMITS.places) errors.push(`${path}.areas must be a list of 1\u2013${LIMITS.places} areas`);
    else validateAreas(areas, `${path}.areas`, errors);
  }
  if (lists !== void 0) validateListRefs(lists, "area", `${path}.lists`, errors);
  if (networks !== void 0) checkStringList(networks, `${path}.networks`, errors, LIMITS.networks, (n) => !!parseCidr(n), 'must be a CIDR range like "203.0.113.0/24"');
  if ([countries, regions, areas, lists, networks].every((value) => value === void 0)) errors.push(`${path} needs at least one of countries, regions, areas, lists or networks`);
  if (source === "device" && (countries || regions || networks)) errors.push(`${path} with source "device" can only use areas and area lists (a device reports coordinates, not countries or networks)`);
}
function validateLimits(limits, path, errors) {
  const { uses, spend_usd_per_month: spend } = limits;
  if (uses !== void 0 && checkKeys(uses, USES_KEYS, `${path}.uses`, errors)) {
    if (!Number.isSafeInteger(uses.count) || uses.count < 1 || uses.count > 1e9) errors.push(`${path}.uses.count must be an integer from 1 to 1,000,000,000`);
    if (!USE_PERIODS.includes(uses.per)) errors.push(`${path}.uses.per must be one of ${USE_PERIODS.join(", ")}`);
  }
  if (spend !== void 0 && !(Number.isFinite(spend) && spend >= 0 && spend <= 1e6)) errors.push(`${path}.spend_usd_per_month must be a number from 0 to 1,000,000`);
  validateModelLimits(limits, path, errors);
}
function validateGateEntry(entry, path, errors) {
  if (!checkKeys(entry, GATE_ENTRY_KEYS, path, errors)) return;
  const { any, timeout_s: timeout, min_wait_s: wait, on_timeout: onTimeout } = entry;
  const whole = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  if (!(Array.isArray(any) && any.length >= 1 && any.length <= GATE_LIMITS.gates && any.every((g) => typeof g === "string" && (g === "owner" || GATE_ID2.test(g))) && new Set(any).size === any.length)) errors.push(`${path}.any must list 1\u2013${GATE_LIMITS.gates} different gates ("owner" or gate ids like "gate_01JE\u2026")`);
  if (timeout !== void 0 && !whole(timeout, GATE_LIMITS.minTimeout, GATE_LIMITS.maxWebhookTimeout)) errors.push(`${path}.timeout_s must be an integer from ${GATE_LIMITS.minTimeout} to ${GATE_LIMITS.maxWebhookTimeout} (over ${GATE_LIMITS.maxTimeout} only for webhook gates)`);
  if (wait !== void 0 && !whole(wait, 0, Number.isSafeInteger(timeout) ? timeout : GATE_LIMITS.defaultTimeout)) errors.push(`${path}.min_wait_s must be an integer from 0 to timeout_s`);
  if (onTimeout !== void 0 && onTimeout !== "deny" && onTimeout !== "allow") errors.push(`${path}.on_timeout must be "deny" or "allow"`);
}
function validateGates(require2, path, errors) {
  const { gates, gates_reuse_s: reuse } = require2;
  if (gates !== void 0) {
    if (!Array.isArray(gates) || gates.length === 0 || gates.length > GATE_LIMITS.entries) errors.push(`${path}.gates must be a list of 1\u2013${GATE_LIMITS.entries} gate entries`);
    else gates.forEach((entry, i) => validateGateEntry(entry, `${path}.gates[${i}]`, errors));
    if (require2.step_up === true) errors.push(`${path} has both step_up and gates; step_up means gates [{ "any": ["owner"] }], so list "owner" in gates instead`);
  }
  if (reuse !== void 0) {
    if (!(Number.isSafeInteger(reuse) && reuse >= 0 && reuse <= GATE_LIMITS.maxReuse)) errors.push(`${path}.gates_reuse_s must be an integer from 0 to ${GATE_LIMITS.maxReuse}`);
    if (gates === void 0 && require2.step_up !== true) errors.push(`${path}.gates_reuse_s needs gates or step_up`);
  }
}
var validAppId = (id) => typeof id === "string" && id.length <= 200 && (APP_ID.test(id) || ANDROID_APP_ID.test(id));
function validateRequire(require2, path, errors) {
  const boolean = (key) => {
    if (require2[key] !== void 0 && typeof require2[key] !== "boolean") errors.push(`${path}.${key} must be true or false`);
  };
  const { attestation, app_ids: apps } = require2;
  ["online", "step_up", "verified_boot"].forEach(boolean);
  if (attestation !== void 0 && (typeof attestation !== "string" || !Object.hasOwn(ATTESTATION_LEVELS, attestation))) errors.push(`${path}.attestation must be "hardware" or "strongbox"`);
  validateGates(require2, path, errors);
  validateOrgRequirements(require2, path, errors);
  validateWorkspaceRequirement(require2, path, errors);
  validateSubjectRequirement(require2, path, errors);
  boolean("confirmation");
  if (apps !== void 0 && !(Array.isArray(apps) && apps.length >= 1 && apps.length <= MAX_APP_IDS && apps.every(validAppId))) errors.push(`${path}.app_ids must list 1\u2013${MAX_APP_IDS} app ids (Apple TEAMID.bundle.id, or android:<package>:<signing certificate SHA-256, lowercase hex>)`);
}
function validateGrant(grant, path = "grant") {
  const errors = [];
  if (!checkKeys(grant, GRANT_KEYS, path, errors)) return errors;
  const section = (key, keys, validate) => {
    if (grant[key] !== void 0 && checkKeys(grant[key], keys, `${path}.${key}`, errors)) validate(grant[key], `${path}.${key}`, errors);
  };
  checkStringList(grant.actions, `${path}.actions`, errors, LIMITS.actions, (a) => ACTION.test(a), 'must look like "namespace:verb" or "namespace:*"');
  if (grant.resources !== void 0) checkStringList(grant.resources, `${path}.resources`, errors, LIMITS.resources, (r) => r.length > 0 && r.length <= LIMITS.resourceLength, `must be 1\u2013${LIMITS.resourceLength} characters`);
  section("when", WHEN_KEYS, validateWhen);
  section("where", WHERE_KEYS, validateWhere);
  if (grant.net !== void 0) errors.push(...netUnknownKeys(grant.net).map((k) => `${path}.${k} is not allowed`), ...validateNet(grant.net, `${path}.net`));
  section("limits", LIMIT_KEYS, validateLimits);
  section("require", REQUIRE_KEYS, validateRequire);
  return errors;
}
function validateGrants(grants) {
  if (!Array.isArray(grants) || grants.length === 0 || grants.length > LIMITS.grants) return [`grants must be a list of 1\u2013${LIMITS.grants} grants`];
  return grants.flatMap((grant, i) => validateGrant(grant, `grants[${i}]`));
}
function unknownConstraints(grant) {
  if (!isObject(grant)) return ["grant"];
  const inside = (key, known) => isObject(grant[key]) ? Object.keys(grant[key]).filter((k) => !known.has(k)).map((k) => `${key}.${k}`) : [];
  return [
    ...Object.keys(grant).filter((k) => !GRANT_KEYS.has(k)),
    ...inside("when", WHEN_KEYS),
    ...inside("where", WHERE_KEYS),
    ...netUnknownKeys(grant.net),
    ...inside("limits", LIMIT_KEYS),
    ...inside("require", REQUIRE_KEYS)
  ];
}

// packages/verify/src/grant-evaluation.js
var CONFIRMATION_SKEW = 60;
var DEVICE_LOCATION_MAX_AGE = 300;
function actionMatches(pattern, action) {
  if (pattern === action) return true;
  return pattern.endsWith(":*") && action.startsWith(pattern.slice(0, -1));
}
function resourceMatches(pattern, resource) {
  if (pattern === "*") return true;
  if (typeof resource !== "string") return false;
  if (pattern.endsWith("*")) return resource.startsWith(pattern.slice(0, -1));
  return pattern === resource;
}
function grantGates(grant) {
  const require2 = isObject(grant) ? grant.require : void 0;
  if (Array.isArray(require2?.gates)) return require2.gates.map((e) => ({ any: [...e.any], timeout_s: e.timeout_s ?? GATE_LIMITS.defaultTimeout, on_timeout: e.on_timeout ?? "deny", ...e.min_wait_s ? { min_wait_s: e.min_wait_s } : {} }));
  if (require2?.step_up === true) return STEP_UP_GATES.map((e) => ({ ...e, any: [...e.any] }));
  return null;
}
function gatePolicy(policy) {
  return isObject(policy) && isObject(policy.gates) ? policy.gates : null;
}
function placeMatches(where, loc, kind, context) {
  if (kind === "network") {
    if (where.countries?.includes(loc.country)) return true;
    if (where.regions?.includes(loc.region)) return true;
  }
  if ((where.areas || where.lists) && Number.isFinite(loc.lat) && Number.isFinite(loc.lon)) {
    const slack = kind === "device" ? Number.isFinite(loc.acc_m) && loc.acc_m >= 0 ? loc.acc_m : Infinity : 0;
    const at = { lat: loc.lat, lon: loc.lon };
    return (where.areas || []).some((area) => areaMatches(area, at, slack)) || areaListsMatch(where.lists, context, at, slack);
  }
  return false;
}
function checkSource(where, loc, kind, context, reasons) {
  if (!loc) {
    reasons.push(`location_unavailable:${kind}`);
    return;
  }
  if (kind === "device" && !(Number.isFinite(loc.t) && Math.abs(context.now - loc.t) <= DEVICE_LOCATION_MAX_AGE)) {
    reasons.push("location_stale:device");
    return;
  }
  const places = where.countries || where.regions || where.areas || where.lists;
  if (places && !placeMatches(where, loc, kind, context)) reasons.push(`outside_location:${kind}`, ...unavailableAreaLists(where.lists, context));
  if (kind === "network" && where.networks && !where.networks.some((n) => ipInCidr(loc.ip, n))) reasons.push("network_not_allowed");
}
function checkWhen(when, context, reasons) {
  const { now } = context;
  if (when.not_before !== void 0 && now < when.not_before) reasons.push("before_not_before");
  if (when.not_after !== void 0 && now >= when.not_after) reasons.push("after_not_after");
  if (!when.windows && !when.lists) return;
  const inside = when.windows?.some((w) => inWindow(w, localTime(now, when.tz))) || hoursListsMatch(when.lists, context, now);
  if (!inside) reasons.push("outside_time_window", ...unavailableHoursLists(when.lists, context));
}
function checkWhere(where, context, reasons) {
  const location2 = context.location || {};
  for (const kind of ["network", "device"]) if (where.source === kind || where.source === "both") checkSource(where, location2[kind], kind, context, reasons);
}
var bootVerified = (attestation) => attestation.verified_boot === "verified" && attestation.device_locked === true;
function appListed(attestation, apps) {
  if (!attestation || !Array.isArray(apps) || typeof attestation.app_id !== "string" || !apps.includes(attestation.app_id)) return false;
  const android = attestation.format === "android-key";
  return attestation.app_id.startsWith("android:") === android && (!android || bootVerified(attestation));
}
function checkAttestation(require2, context, reasons) {
  const attestation = isObject(context.attestation) ? context.attestation : null;
  const listed = appListed(attestation, require2.app_ids);
  if (require2.attestation !== void 0) {
    const vouched = attestation?.format !== "apple-appattest" || listed && attestation.environment === "production";
    if (!attestation || !ATTESTATION_LEVELS[require2.attestation].includes(attestation.security_level) || !vouched) reasons.push("attestation_required");
  }
  if (require2.app_ids !== void 0 && !listed) reasons.push("attested_app_required");
  if (require2.verified_boot && !(attestation && bootVerified(attestation))) reasons.push("verified_boot_required");
}
function checkConfirmation({ confirmation: c, now }, policy, reasons) {
  if (!isObject(c) || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || now + CONFIRMATION_SKEW < c.iat) reasons.push("confirmation_required");
  else if (now - CONFIRMATION_SKEW >= c.exp) reasons.push("confirmation_expired");
  else if (c.by_timeout !== false && policy?.fail_open === false) reasons.push("confirmation_by_timeout_refused");
}
function meetsGatePolicy(gates, policy, gateKinds) {
  const kinds = isObject(gateKinds) ? gateKinds : {};
  const kindOf = (id) => id === "owner" ? "owner" : Object.hasOwn(kinds, id) ? kinds[id] : void 0;
  const accepted = (kind) => typeof kind === "string" && (!Array.isArray(policy.kinds) || policy.kinds.includes(kind));
  return Boolean(gates?.some((entry) => entry.any.every((id) => accepted(kindOf(id)))));
}
function noteOnlineNeeds(grant, gates, policy, online) {
  if (grant.limits?.uses) online.uses = grant.limits.uses;
  if (grant.require?.step_up) online.step_up = true;
  if (gates) {
    online.gates = gates;
    online.gates_reuse_s = grant.require.gates_reuse_s ?? 0;
    if (policy?.fail_open === false) online.fail_open = false;
  }
  if (grant.require?.online) online.required = true;
}
function evaluateGrant(grant, context) {
  const reasons = [];
  const online = {};
  const unknown = unknownConstraints(grant);
  if (unknown.length) return { ok: false, reasons: unknown.map((k) => `unknown_constraint:${k}`), online };
  if (validateGrant(grant).length) return { ok: false, reasons: ["invalid_grant"], online };
  const { action, resource, roles } = context;
  const require2 = grant.require ?? {};
  if (!grant.actions.some((p) => actionMatches(p, action))) reasons.push("action_not_granted");
  if (!(grant.resources || ["*"]).some((p) => resourceMatches(p, resource) || roleCovers(p, resource, roles))) reasons.push("resource_not_granted", ...unavailableRoles(grant.resources, resource, roles));
  if (grant.when) checkWhen(grant.when, context, reasons);
  if (grant.where) checkWhere(grant.where, context, reasons);
  checkNetClient(grant.net?.client, context, reasons, online);
  checkAttestation(require2, context, reasons);
  const policy = gatePolicy(context.policy);
  if (require2.confirmation) checkConfirmation(context, policy, reasons);
  checkOrgRequirements(grant.require, context, reasons, online);
  checkWorkspaceRequirement(grant.require, context, reasons);
  const gates = grantGates(grant);
  if (policy?.require === true) {
    online.gate_policy = true;
    if (context.online && !meetsGatePolicy(gates, policy, context.gate_kinds)) reasons.push("gate_required");
  }
  noteOnlineNeeds(grant, gates, policy, online);
  if (!reasons.length && Object.keys(online).length && !context.online) reasons.push("online_required");
  return { ok: reasons.length === 0, reasons, online };
}
function evaluateGrants(grants, context) {
  if (!Array.isArray(grants)) return { allow: false, grant_index: null, reasons: [["invalid_grants"]], online_required: false };
  const results = grants.map((g) => evaluateGrant(g, context));
  const index = results.findIndex((r) => r.ok);
  const onlineRequired = index < 0 && results.some((r) => r.reasons.length === 1 && r.reasons[0] === "online_required");
  return {
    allow: index >= 0,
    grant_index: index >= 0 ? index : null,
    grant: index >= 0 ? grants[index] : null,
    online: index >= 0 ? results[index].online : {},
    caveats: index >= 0 ? grantCaveats(grants[index]) : {},
    reasons: results.map((r) => r.reasons),
    online_required: onlineRequired,
    results
  };
}

// packages/verify/src/grants.js
var deepEqual = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}
var patternCovered = (child, parents, matches) => parents.some((p) => {
  if (p === child) return true;
  if (!child.endsWith("*")) return matches(p, child);
  return p.endsWith("*") && child.startsWith(p.slice(0, -1));
});
function describeAppId(id) {
  const android = /^android:([^:]+):([0-9a-f]{64})$/.exec(String(id));
  return android ? `${android[1]} (Android, signed by ${android[2].slice(0, 16)}\u2026)` : String(id);
}
function isNarrowing(child, parent) {
  if (!child.actions.every((a) => patternCovered(a, parent.actions, actionMatches))) return false;
  const parentResources = parent.resources || ["*"];
  if (!(child.resources || ["*"]).every((r) => patternCovered(r, parentResources, resourceMatches))) return false;
  for (const key of ["when", "where", "net", "limits", "require"]) if (parent[key] !== void 0 && !deepEqual(child[key], parent[key])) return false;
  return true;
}
var DAY_NAMES = { sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday" };
function list(items, joiner = "or") {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${joiner} ${items.at(-1)}`;
}
function describeDays(days) {
  if (!days || days.length === 7) return "every day";
  const key = DAYS.filter((d) => days.includes(d)).join(",");
  if (key === "mon,tue,wed,thu,fri") return "weekdays";
  if (key === "sun,sat") return "weekends";
  return list(DAYS.filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]));
}
var iso = (seconds2) => new Date(seconds2 * 1e3).toISOString().replace(".000Z", "Z");
function describeSeconds(seconds2) {
  const unit = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (seconds2 % 86400 === 0) return unit(seconds2 / 86400, "day");
  if (seconds2 % 3600 === 0) return unit(seconds2 / 3600, "hour");
  if (seconds2 % 60 === 0) return unit(seconds2 / 60, "minute");
  return unit(seconds2, "second");
}
function describeGateEntry(entry) {
  const who = list(entry.any.map((g) => g === "owner" ? "the account owner" : `gate ${g}`));
  const wait = describeSeconds(entry.timeout_s ?? GATE_LIMITS.defaultTimeout);
  const approval = entry.on_timeout === "allow" ? `approved by ${who}, or allowed anyway if nobody answers within ${wait}` : `approved by ${who} within ${wait}`;
  return entry.min_wait_s ? `${approval}, and never before ${describeSeconds(entry.min_wait_s)} have passed` : approval;
}
function describeWhen(when) {
  const times = [...when.windows ? [`${list(when.windows.map((w) => `${describeDays(w.days)} ${w.from}\u2013${w.to}`))} (${when.tz} time)`] : [], ...(when.lists || []).map((l) => `the hours in list ${l.id}`)];
  return [
    ...times.length ? [times.join(" or ")] : [],
    ...when.not_before !== void 0 ? [`from ${iso(when.not_before)}`] : [],
    ...when.not_after !== void 0 ? [`until ${iso(when.not_after)}`] : []
  ];
}
var SEEN_BY = { network: "as seen from its network connection", device: "as reported by the device", both: "both as seen from its network and as reported by the device" };
function describeWhere(where) {
  const places = [...where.countries || [], ...where.regions || [], ...(where.areas || []).map(describeArea), ...(where.lists || []).map((l) => `an area in list ${l.id}`)];
  return [
    ...places.length ? [`only from ${list(places)} (${SEEN_BY[where.source] || ""})`] : [],
    ...where.networks ? [`only from network ${list(where.networks)}`] : []
  ];
}
function describeLimits({ uses, spend_usd_per_month: spend }) {
  const parts = [];
  if (uses) parts.push(`at most ${uses.count} time${uses.count === 1 ? "" : "s"} ${uses.per === "total" ? "in total" : `per ${uses.per}`}`);
  if (spend !== void 0) parts.push(`spending at most $${spend.toFixed(2)} per month`);
  return parts;
}
var ATTESTED = { strongbox: "only with a key attested to be in a StrongBox secure element", hardware: "only with a key attested to be in secure hardware" };
function describeRequire(grant) {
  const { attestation, app_ids: apps, verified_boot: boot, step_up: stepUp, gates, gates_reuse_s: reuse, confirmation } = grant.require;
  return [
    ...Object.hasOwn(ATTESTED, attestation) ? [ATTESTED[attestation]] : [],
    ...Array.isArray(apps) ? [`only from the attested app${apps.length > 1 ? "s" : ""} ${apps.map(describeAppId).join(", ")}`] : [],
    ...boot ? ["only from a device attested to have verified boot and a locked bootloader"] : [],
    ...stepUp ? ["with the owner approving each use"] : [],
    ...Array.isArray(gates) ? grantGates(grant).map(describeGateEntry) : [],
    ...reuse ? [`one approval covering repeated uses for ${describeSeconds(reuse)}`] : [],
    ...confirmation ? ["only while the device holds a recent confirmation"] : []
  ];
}
function describeGrant(grant) {
  if (!isObject(grant) || !Array.isArray(grant.actions)) return "An invalid grant (it allows nothing).";
  const resources = grant.resources || ["*"];
  const parts = [
    `May ${list(grant.actions.map((a) => `"${a}"`))}`,
    resources.length === 1 && resources[0] === "*" ? "on any resource" : `on ${list(resources.map((r) => r.endsWith("*") ? `resources starting with "${r.slice(0, -1)}"` : `"${r}"`))}`,
    ...grant.when ? describeWhen(grant.when) : [],
    ...grant.where ? describeWhere(grant.where) : [],
    ...isObject(grant.net) ? describeNet(grant.net) : [],
    ...grant.limits ? describeLimits(grant.limits) : [],
    ...describeModelLimits(grant.limits),
    ...grant.require ? describeRequire(grant) : [],
    ...describeOrgRequirements(grant.require),
    ...describeWorkspaceRequirement(grant.require),
    ...describeSubjectRequirement(grant.require),
    ...grant.require?.online ? ["checked online with devicebasedauth.org every time"] : []
  ];
  return `${parts.join(", ")}.`;
}

// packages/browser-sdk/frame/origins.js
var SHARED_ORIGIN_SUFFIXES = Object.freeze(["github.io", "gitlab.io", "codeberg.page", "bitbucket.io", "srht.site", "sharepoint.com", "googleusercontent.com"]);
var LOOPBACK = /* @__PURE__ */ new Set(["localhost", "127.0.0.1", "[::1]"]);
function parseAppOrigin(value) {
  if (typeof value !== "string" || value.length > 300 || value === "null") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== value) return null;
  if (url.protocol === "https:") return { origin: url.origin, development: false };
  if (url.protocol === "http:" && LOOPBACK.has(url.hostname)) return { origin: url.origin, development: true };
  return null;
}
function isSharedOrigin(origin) {
  let host;
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  return SHARED_ORIGIN_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
function isLoopbackAudience(name) {
  return /^localhost(?::\d{1,5})?$/.test(name) || /^[a-z0-9-]+\.localhost(?::\d{1,5})?$/.test(name);
}
function audienceOrigin(name) {
  return `${isLoopbackAudience(name) ? "http" : "https"}://${name}`;
}

// packages/browser-sdk/frame/policy.js
var KIB = 1024;
var MIB = 1024 * KIB;
var LIMITS2 = Object.freeze({
  message: MIB,
  openRequests: 16,
  openStreams: 4,
  requestBody: MIB,
  responseBody: 4 * MIB,
  chunk: 64 * KIB,
  grants: 16,
  actions: 16,
  resources: 64,
  headers: 16,
  gateRequests: 8
});
var REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
var METHODS = Object.freeze(["GET", "POST", "PUT", "PATCH", "DELETE"]);
var REQUEST_HEADERS = Object.freeze(["accept", "content-type", "idempotency-key", "if-none-match", "last-event-id", "x-dry-run"]);
var NEVER_PASSED = /* @__PURE__ */ new Set(["dpop-nonce", "www-authenticate", "set-cookie", "set-cookie2", "authorization", "dpop", "dba-confirmation", "access-control-expose-headers"]);
var ERRORS = Object.freeze({
  unknown_type: "Unknown message type.",
  limit_exceeded: "A protocol limit was exceeded.",
  not_connected: "Not connected: send connect first.",
  forbidden_destination: "The frame does not send requests there.",
  forbidden_header: "That request header is not allowed.",
  forbidden_action: "The frame does not ask for that permission.",
  invalid_manifest: "The app manifest does not match this origin or permission policy.",
  invalid_confirm: "The proposed periodic confirmation is not valid.",
  consent_declined: "The person declined.",
  enrollment_expired: "The approval request expired.",
  gate_denied: "A gate refused the request.",
  gate_timeout: "Gave up waiting for a gate to decide.",
  gate_not_found: "The frame keeps no such gate request for this app.",
  gate_mismatch: "That is not the request the gate was asked about.",
  revoked: "This device was revoked.",
  storage_unavailable: "The browser does not let the frame keep a device here.",
  network_error: "The request failed before a response arrived.",
  response_too_large: "The response was larger than the frame buffers.",
  aborted: "The request was aborted."
});
var frameError = (code, id) => ({ type: "error", ...id === void 0 ? {} : { id }, code, message: ERRORS[code] });
function messageSize(value, limit = LIMITS2.message) {
  let total = 0;
  let nodes = 0;
  const encoder2 = new TextEncoder();
  const walk = (v, depth) => {
    if (total > limit || ++nodes > 1e4 || depth > 16) {
      total = Infinity;
      return;
    }
    if (v === null || v === void 0 || typeof v === "boolean" || typeof v === "number") {
      total += 8;
      return;
    }
    if (typeof v === "string") {
      total += v.length > limit ? Infinity : encoder2.encode(v).length;
      return;
    }
    if (v instanceof ArrayBuffer) {
      total += v.byteLength;
      return;
    }
    if (ArrayBuffer.isView(v)) {
      total += v.byteLength;
      return;
    }
    if (typeof Blob !== "undefined" && v instanceof Blob) {
      total += v.size;
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) walk(item, depth + 1);
      return;
    }
    if (typeof v === "object") {
      for (const [k, item] of Object.entries(v)) {
        total += 8 + k.length;
        walk(item, depth + 1);
      }
      return;
    }
    total = Infinity;
  };
  walk(value, 0);
  return total;
}
function checkBinding(event, { parent, self, ancestorOrigins }) {
  if (!parent || parent === self || event.source !== parent) return null;
  const data = event.data;
  if (!data || typeof data !== "object" || data.dba !== "frame" || data.v !== 1) return null;
  const port = event.ports?.[0] ?? null;
  const embedder = parseAppOrigin(event.origin);
  if (!port || !embedder || ancestorOrigins && ancestorOrigins[0] !== embedder.origin) return { refused: true, port };
  return { port, embedder };
}
var isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
var GRANT_FIELDS = /* @__PURE__ */ new Set(["audience", "actions", "resources", "limits"]);
function forbiddenAction(action) {
  return action.startsWith("dba:") || action.endsWith(":session") || action === "cronly:secrets:write" || action.includes("*");
}
var circleGrant = (grant, selfAudience) => grant.audience === selfAudience && JSON.stringify(grant.actions) === '["dba:circles:read"]' && grant.resources?.length === 1 && /^gate_[A-Za-z0-9]{8,64}$/.test(grant.resources[0]) && isPlainObject(grant.limits) && Object.keys(grant.limits).join(",") === "spend_usd_per_month" && Number.isFinite(grant.limits.spend_usd_per_month) && grant.limits.spend_usd_per_month >= 0 && grant.limits.spend_usd_per_month <= 0.01;
function checkConnect(requested, { selfAudience = "devicebasedauth.org" } = {}) {
  if (!Array.isArray(requested) || requested.length < 1 || requested.length > LIMITS2.grants) return { code: "limit_exceeded" };
  const aud = [];
  const grants = [];
  for (const grant of requested) {
    const checked = checkGrant(grant, selfAudience);
    if (checked.code) return checked;
    if (!aud.includes(grant.audience)) aud.push(grant.audience);
    grants.push(checked.issued);
  }
  if (aud.length > 8) return { code: "limit_exceeded" };
  return { aud, grants };
}
function checkGrant(grant, selfAudience) {
  if (!isPlainObject(grant) || typeof grant.audience !== "string" || !Array.isArray(grant.actions)) return { code: "forbidden_action" };
  if (Object.keys(grant).some((key) => !GRANT_FIELDS.has(key))) return { code: "forbidden_action" };
  if (grant.actions.length < 1 || grant.actions.length > LIMITS2.actions) return { code: "limit_exceeded" };
  if (grant.resources !== void 0 && (!Array.isArray(grant.resources) || grant.resources.length > LIMITS2.resources)) return { code: "limit_exceeded" };
  if (!grant.actions.every((a) => typeof a === "string")) return { code: "forbidden_action" };
  if (!circleGrant(grant, selfAudience) && (grant.audience === selfAudience || grant.actions.some(forbiddenAction))) return { code: "forbidden_action" };
  if (!isPlainObject(grant.limits) || grant.limits.spend_usd_per_month === void 0) return { code: "forbidden_action" };
  const issued = { actions: [...grant.actions], ...grant.resources ? { resources: [...grant.resources] } : {}, limits: { ...grant.limits } };
  if (validateGrants([issued]).length) return { code: "forbidden_action" };
  return { issued };
}
function covers(payload, wanted, nowSeconds = Math.floor(Date.now() / 1e3)) {
  if (!payload || !(payload.exp > nowSeconds) || !wanted.aud.every((a) => payload.aud?.includes(a))) return false;
  if (wanted.manifest && (payload.app?.name !== wanted.app.name || payload.app?.origin !== wanted.app.origin || payload.app?.budget_usd_per_month !== wanted.manifest.budget_usd_per_month)) return false;
  return wanted.grants.every((want) => (payload.grants || []).some((have) => {
    if (!isNarrowing({ actions: want.actions, resources: want.resources }, { actions: have.actions, resources: have.resources })) return false;
    const haveSpend = have.limits?.spend_usd_per_month;
    const wantSpend = want.limits?.spend_usd_per_month;
    if (haveSpend !== void 0 && !(wantSpend !== void 0 && wantSpend <= haveSpend)) return false;
    return have.limits?.uses === void 0 || JSON.stringify(have.limits.uses) === JSON.stringify(want.limits?.uses);
  }));
}
function bodyBytes(body) {
  if (body === void 0 || body === null) return 0;
  if (typeof body === "string") return new TextEncoder().encode(body).length;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== "undefined" && body instanceof Blob) return body.size;
  return -1;
}
function destination(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.username || url.password ? null : url;
}
function mayReach(url, { payload, development, selfAudience }) {
  if (url.protocol !== "https:" && !(development && url.protocol === "http:")) return false;
  return (payload?.aud || []).some((name) => name !== selfAudience && (development || !isLoopbackAudience(name)) && audienceOrigin(name) === url.origin);
}
function bodyRefusal(size, method) {
  if (size > LIMITS2.requestBody) return "limit_exceeded";
  return size < 0 || size > 0 && method === "GET" ? "forbidden_destination" : null;
}
function checkRequest(message, { payload, development = false, selfOrigin, selfAudience = "devicebasedauth.org" }) {
  const method = typeof message.method === "string" ? message.method.toUpperCase() : "";
  if (!METHODS.includes(method)) return { code: "forbidden_destination" };
  const url = destination(message.url);
  if (!url) return { code: "forbidden_destination" };
  if (url.origin === selfOrigin) return checkSelfRequest(message, { url, method, payload, selfOrigin, selfAudience });
  if (!mayReach(url, { payload, development, selfAudience })) return { code: "forbidden_destination" };
  const headers = checkHeaders(message.headers);
  if (headers.code) return headers;
  const size = bodyBytes(message.body);
  const refused = bodyRefusal(size, method);
  if (refused) return { code: refused };
  return { url: url.href, method, headers: headers.headers, body: size > 0 ? message.body : void 0 };
}
var onlyAcceptJson = (headers) => headers === void 0 || isPlainObject(headers) && Object.entries(headers).every(([k, v]) => k.toLowerCase() === "accept" && v === "application/json");
function checkSelfRequest(message, { url, method, payload, selfOrigin, selfAudience }) {
  const gate = /^\/api\/v1\/circles\/(gate_[A-Za-z0-9]{8,64})\/policy$/.exec(url.pathname)?.[1];
  const exact = gate && url.href === `${selfOrigin}/api/v1/circles/${gate}/policy` && message.url === url.href;
  const plainGet = method === "GET" && message.body === void 0 && message.stream !== true;
  const granted = () => payload?.aud?.includes(selfAudience) && payload.grants?.some((g) => circleGrant({ ...g, audience: selfAudience }, selfAudience) && g.resources[0] === gate);
  if (!exact || !plainGet || !granted() || !onlyAcceptJson(message.headers)) return { code: "forbidden_destination" };
  return { url: url.href, method, headers: { Accept: "application/json" }, body: void 0 };
}
function checkHeaders(requested) {
  const headers = {};
  if (requested === void 0) return { headers };
  if (!isPlainObject(requested)) return { code: "forbidden_header" };
  const entries = Object.entries(requested);
  if (entries.length > LIMITS2.headers) return { code: "limit_exceeded" };
  for (const [name, value] of entries) {
    if (!REQUEST_HEADERS.includes(name.toLowerCase()) || typeof value !== "string" || /[\r\n\0]/.test(value) || value.length > 1024) return { code: "forbidden_header" };
    headers[name] = value;
  }
  return { headers };
}
function filterResponseHeaders(headers) {
  const out = {};
  for (const [name, value] of headers) if (!NEVER_PASSED.has(name.toLowerCase())) out[name.toLowerCase()] = value;
  return out;
}

// packages/browser-sdk/app-manifest.js
var SITES = Object.freeze({ "hashbin.org": "hashbin", "cronly.org": "cronly", "subetha.us": "subetha" });
var object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
var fail = (message) => {
  throw Object.assign(new Error(message), { code: "invalid_manifest", status: 400 });
};
var fields = (value, allowed) => object(value) && Object.keys(value).every((key) => allowed.includes(key));
var text = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
function manifestBudget(value) {
  const micros = Math.round(value * 1e6);
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isSafeInteger(micros) || Math.abs(value * 1e6 - micros) > 1e-6) fail("Budgets must be nonnegative dollars with at most six decimal places");
  return micros;
}
function appManifest(value, requestedBy) {
  if (!fields(value, ["dba_app", "name", "origins", "purpose", "grants", "budget_usd_per_month"]) || value.dba_app !== 1) fail("Expected a dba_app: 1 manifest");
  if (!text(value.name, 100) || !text(value.purpose, 1e3)) fail("Manifest name and purpose must be plain text (100 and 1000 characters maximum)");
  const origin = parseAppOrigin(requestedBy)?.origin;
  if (!origin || !Array.isArray(value.origins) || value.origins.length < 1 || value.origins.length > 8) fail("Manifest requires requested_by and 1\u20138 app origins");
  const origins = value.origins.map((item) => parseAppOrigin(item)?.origin);
  if (origins.some((item) => !item) || new Set(origins).size !== origins.length || !origins.includes(origin)) fail("Manifest origins must be distinct exact origins and include requested_by");
  if (!Array.isArray(value.grants) || value.grants.length < 1 || value.grants.length > 3) fail("Manifest requires 1\u20133 site grants");
  const aud = [];
  const grants = [];
  const normalized = value.grants.map((grant) => {
    if (!fields(grant, ["aud", "actions", "resources", "budget_usd_per_month"]) || !SITES[grant.aud] || aud.includes(grant.aud)) fail("Each manifest grant must name a distinct supported site");
    if (!Array.isArray(grant.actions) || grant.actions.length < 1 || grant.actions.length > 16 || !grant.actions.every((action) => typeof action === "string" && action.startsWith(`${SITES[grant.aud]}:`) && !action.includes("*") && !action.endsWith(":session") && action !== "cronly:secrets:write")) fail("Manifest actions must be explicit permissions belonging to their site");
    if (grant.resources !== void 0 && (!Array.isArray(grant.resources) || grant.resources.length > 64)) fail("Manifest resources must list at most 64 patterns");
    const budget2 = manifestBudget(grant.budget_usd_per_month);
    const issued = { actions: [...grant.actions], ...grant.resources ? { resources: [...grant.resources] } : {}, limits: { spend_usd_per_month: budget2 / 1e6 } };
    if (validateGrants([issued]).length) fail("Invalid manifest grant");
    aud.push(grant.aud);
    grants.push(issued);
    return { aud: grant.aud, actions: issued.actions, ...issued.resources ? { resources: issued.resources } : {}, budget_usd_per_month: budget2 / 1e6 };
  });
  const budget = manifestBudget(value.budget_usd_per_month);
  return {
    manifest: { dba_app: 1, name: value.name.trim(), purpose: value.purpose.trim(), origins, grants: normalized, budget_usd_per_month: budget / 1e6 },
    aud,
    grants,
    app: { name: value.name.trim(), origin },
    budget_microdollars: budget
  };
}

// packages/verify/src/confirm-proposal.js
var HOUR = 3600;
var MINUTE = 60;
var MAX_HOURS = 168;
var MAX_MINUTES = 60;
var MAX_GATES = 4;
var FIELDS = ["every_s", "timeout_s", "on_timeout", "gates"];
var GATE = /^(?:gate_[A-Za-z0-9]{8,64}|[a-z][a-z_-]{0,31})$/;
var wholeUnits = (value, unit, max) => Number.isSafeInteger(value) && value % unit === 0 && value >= unit && value <= max * unit;
function confirmProposalProblem(confirm) {
  if (!isObject(confirm)) return "confirm must be an object";
  const { every_s, timeout_s, on_timeout, gates } = confirm;
  const unknown = Object.keys(confirm).find((key) => !FIELDS.includes(key));
  if (unknown !== void 0) return `confirm takes ${FIELDS.join(", ")}`;
  if (!wholeUnits(every_s, HOUR, MAX_HOURS)) return `confirm.every_s must be whole hours in seconds, ${HOUR} to ${MAX_HOURS * HOUR}`;
  if (timeout_s !== void 0 && !wholeUnits(timeout_s, MINUTE, MAX_MINUTES)) return `confirm.timeout_s must be whole minutes in seconds, ${MINUTE} to ${MAX_MINUTES * MINUTE}`;
  if (on_timeout !== void 0 && !["deny", "allow"].includes(on_timeout)) return 'confirm.on_timeout must be "deny" or "allow"';
  if (gates !== void 0 && !(Array.isArray(gates) && gates.length >= 1 && gates.length <= MAX_GATES && gates.every((gate) => typeof gate === "string" && GATE.test(gate)))) return `confirm.gates must list 1 to ${MAX_GATES} gate ids or kinds, such as "webauthn"`;
  return null;
}

// packages/browser-sdk/frame/durable.js
var GATE_REQUEST = /^gtr_[0-9A-Z]{1,64}$/;
var APPROVED_TTL_S = 300;
var STATUS_INTERVAL_S = 2;
var MISSING_MAX = 200;
async function bodyDigest(body) {
  let bytes;
  if (body === void 0 || body === null) bytes = new Uint8Array(0);
  else if (typeof body === "string") bytes = new TextEncoder().encode(body);
  else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
  else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  else bytes = new Uint8Array(await body.arrayBuffer());
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}
function idempotencyKey(headers) {
  const name = Object.keys(headers).find((key) => key.toLowerCase() === "idempotency-key");
  return name ? headers[name] : null;
}
function withIdempotencyKey(headers, key) {
  const out = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "idempotency-key"));
  if (key) out["Idempotency-Key"] = key;
  return out;
}
function newRecord({ gate, cid, checked, digest, nowS }) {
  const deadline = Number.isSafeInteger(gate.deadline) && gate.deadline > nowS ? gate.deadline : nowS + 300;
  return {
    gate_request: gate.id,
    cid,
    method: checked.method,
    url: checked.url,
    body_sha256: digest,
    idempotency_key: idempotencyKey(checked.headers),
    created_at: nowS,
    expires_at: deadline,
    not_before: nowS + Math.min(60, Math.max(1, Number(gate.retry_after) || 2))
  };
}
var recordLive = (record, nowS) => record.expires_at + APPROVED_TTL_S > nowS;
var sameRequest = (record, checked, digest) => record.method === checked.method && record.url === checked.url && record.body_sha256 === digest;
function missingText(view) {
  if (view?.status !== "pending" || !Array.isArray(view.entries)) return "";
  const waiting = view.entries.filter((e) => !e?.outcome);
  const deadlines = waiting.map((e) => e.deadline).filter(Number.isFinite);
  const by = deadlines.length ? `; decided by ${new Date(Math.max(...deadlines)).toISOString().slice(0, 16).replace("T", " ")} UTC` : "";
  return `${waiting.length} of ${view.entries.length} gate ${view.entries.length === 1 ? "entry" : "entries"} waiting${by}`.slice(0, MISSING_MAX);
}
function viewExpiresAt(view) {
  const deadlines = (view?.entries || []).map((e) => e?.deadline).filter(Number.isFinite);
  return deadlines.length ? Math.ceil(Math.max(...deadlines) / 1e3) : null;
}

// packages/browser-sdk/frame/session.js
var FORGET_PATH = "forget.html";
var REVOKED_CHECK_MS = 5e3;
async function pump(reader, post, size = LIMITS2.chunk) {
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) return;
    for (let offset = 0; offset < value.byteLength; offset += size) await post(value.slice(offset, offset + size));
  }
}
async function readLimited(reader, limit = LIMITS2.responseBody) {
  const parts = [];
  let length = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel().catch(() => {
      });
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}
var yieldTask = () => new Promise((resolve) => setTimeout(resolve, 0));
var FrameSession = class {
  /**
   * @param {object} options
   * @param {{ postMessage: Function, close?: Function }} options.port
   * @param {{ origin: string, development: boolean, shared: boolean }} options.embedder
   * @param {(slot: string) => object} options.slot FrameDBA for this embedder ('' main, 'next' a pending enrollment)
   * @param {object} options.panel { show(reason, view) → height, hide() }
   * @param {(url: string, name: string) => object|null} options.openPopup window.open, called from a click
   * @param {(handler: Function) => Function} options.listen window 'message' listener; returns an unlisten
   * @param {string} options.release e.g. "1.0"
   * @param {'persistent'|'session'} options.storage
   * @param {string} options.selfOrigin the frame's own origin
   * @param {string} options.label  device label (embedder origin and browser)
   */
  constructor({ port, embedder, slot, panel, openPopup, listen, release, storage, selfOrigin, selfAudience = "devicebasedauth.org", label, base }) {
    Object.assign(this, { port, embedder, slot, panel, openPopup, listen, release, storage, selfOrigin, selfAudience, label, base: base || `${selfOrigin}/frame/v1/` });
    this.dba = slot("");
    this.state = "none";
    this.open = /* @__PURE__ */ new Map();
    this.busy = null;
    this.closed = false;
  }
  /** Load a stored credential for this embedder. */
  async start() {
    if (await this.dba.ready().catch(() => false)) {
      this.state = "active";
      this.dba.autoRenew?.();
    }
  }
  post(message, transfer = []) {
    if (!this.closed) this.port.postMessage(message, transfer);
  }
  error(code, id) {
    this.post(frameError(code, id));
  }
  statusMessage() {
    const p = this.state === "active" || this.state === "gate_pending" ? this.dba.payload : null;
    return { type: "status", state: this.state, audiences: p?.aud ?? [], grants: p?.grants ?? [], expires_at: p?.exp ?? null, shared_origin: this.embedder.shared };
  }
  show(reason, view) {
    this.shown = reason;
    this.height = this.panel.show(reason, view);
    this.post({ type: "show", reason, height: this.height });
  }
  hide() {
    this.shown = null;
    this.panel.hide();
    this.post({ type: "hide" });
  }
  /** The panel's content changed height (the embedder made the iframe wider or narrower). */
  resized(height) {
    if (this.shown && height !== this.height) {
      this.height = height;
      this.post({ type: "show", reason: this.shown, height });
    }
  }
  /** Handle one message from the port. */
  async handle(data) {
    if (this.closed) return;
    const id = typeof data?.id === "string" && REQUEST_ID.test(data.id) ? data.id : void 0;
    if (messageSize(data) > LIMITS2.message) return this.error("limit_exceeded", id);
    if (!data || typeof data !== "object" || typeof data.type !== "string") return this.error("unknown_type");
    switch (data.type) {
      case "hello":
        return this.post({ type: "ready", v: 1, release: this.release, embedder: this.embedder.origin, storage: this.storage });
      case "status":
        return this.post(this.statusMessage());
      case "connect":
        return this.connect(data);
      case "request":
        return this.request(data);
      case "abort":
        return this.open.get(data.id)?.abort(true);
      case "gate_status":
        return this.gateStatus(data, id);
      case "resume":
        return this.resume(data, id);
      case "cancel_gate":
        return this.cancelGate(data, id);
      case "disconnect":
        return this.disconnect();
      case "forget":
        return this.forget();
      default:
        return this.error("unknown_type");
    }
  }
  /** The port closed or the page is going away: abort everything, tell nobody (§3, §5.4). */
  close() {
    for (const entry of this.open.values()) entry.abort(false);
    this.closed = true;
    clearTimeout(this.dba.renewTimer);
    this.cancelPending?.();
  }
  disconnect() {
    for (const entry of this.open.values()) entry.abort(true);
    this.cancelPending?.("consent_declined");
    clearTimeout(this.dba.renewTimer);
    this.dba.state = null;
    this.state = "none";
    this.post(this.statusMessage());
  }
  // --- connect (§6, §8) ---------------------------------------------------------------------
  async connect(data) {
    let manifest;
    if (data.manifest !== void 0) {
      if (data.grants !== void 0) return this.error("invalid_manifest");
      try {
        manifest = appManifest(data.manifest, this.embedder.origin);
      } catch {
        return this.error("invalid_manifest");
      }
    }
    const requested = manifest ? manifest.manifest.grants.map((g) => ({ audience: g.aud, actions: g.actions, ...g.resources ? { resources: g.resources } : {}, limits: { spend_usd_per_month: g.budget_usd_per_month } })) : data.grants;
    const wanted = checkConnect(requested, { selfAudience: this.selfAudience });
    if (wanted.code) return this.error(wanted.code);
    if (manifest) Object.assign(wanted, { manifest: manifest.manifest, app: manifest.app });
    if (data.confirm !== void 0) {
      if (confirmProposalProblem(data.confirm)) return this.error("invalid_confirm");
      wanted.confirm = data.confirm;
    }
    if (this.busy) return this.error("limit_exceeded");
    if (this.state === "none" || this.state === "revoked") {
      if (await this.dba.ready().catch(() => false)) this.state = "active";
    }
    if (this.state === "active" || this.state === "gate_pending") {
      let reuse;
      this.busy = this.reusable(wanted);
      try {
        reuse = await this.busy;
      } finally {
        this.busy = null;
      }
      if (this.closed) return;
      if (this.state === "none") return this.error("not_connected");
      if (reuse) return this.connected();
    }
    const before = this.state;
    this.state = "pending";
    this.post(this.statusMessage());
    this.busy = this.enroll(wanted, typeof data.label === "string" ? data.label.slice(0, 60) : "").then(() => this.connected(), (code) => {
      this.state = this.dba.credential && this.dba.expiresIn() > 0 ? "active" : before === "revoked" ? "revoked" : "none";
      this.hide();
      this.error(code);
      this.post(this.statusMessage());
    }).finally(() => {
      this.busy = null;
    });
    return this.busy;
  }
  /**
   * Whether the stored credential covers `wanted` and DBA has not revoked it (§6.2). One that DBA
   * says is revoked is deleted, so the person is asked again instead of being handed a credential
   * every site refuses. Another tab may have replaced it, which also revokes the old one: look in
   * storage before deleting.
   */
  async reusable(wanted) {
    for (let look = 0; look < 2; look++) {
      const { cid, jti } = this.dba.payload ?? {};
      if (!cid || !covers(this.dba.payload, wanted)) return false;
      if (!await this.revokedAtDba()) return true;
      if (this.closed || this.state === "none") return false;
      const stored = await this.dba.ready().catch(() => false);
      if (stored && (this.dba.payload.cid !== cid || this.dba.payload.jti !== jti)) continue;
      await this.dba.forget().catch(() => {
      });
      this.state = "revoked";
      return false;
    }
    return false;
  }
  /**
   * DBA's own answer, not a site's: a site may refuse for other reasons, or wrongly. Free. Only a
   * plain "revoked" counts; offline, slow or any other answer leaves the credential in use.
   */
  async revokedAtDba() {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, REVOKED_CHECK_MS, false);
    });
    const asked = this.dba.api("/api/v1/dpop-nonce", { method: "POST", auth: true, confirm: false }).then(() => false, (error) => error?.status === 401 && error.code === "revoked");
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  }
  connected() {
    const p = this.dba.payload;
    this.state = "active";
    this.post({ type: "connected", audiences: p.aud, grants: p.grants, expires_at: p.exp });
    this.post(this.statusMessage());
  }
  /**
   * A new enrollment in a separate slot, so the current credential keeps working until the person
   * approves; then the old one is revoked and the new one takes its place (§6.2). Rejects with an
   * error code.
   */
  async enroll(wanted, appLabel) {
    const next = this.slot("next");
    await next.forget().catch(() => {
    });
    let cancel;
    const cancelled = new Promise((_, reject) => {
      cancel = (code) => reject(code || "consent_declined");
    });
    this.cancelPending = (code) => cancel(code);
    let popup = null;
    const view = { origin: this.embedder.origin, label: wanted.manifest?.name || appLabel, purpose: wanted.manifest?.purpose, shared: this.embedder.shared, storage: this.storage, grants: wanted.grants, aud: wanted.aud };
    const enrolled = next.enroll({ aud: wanted.aud, grants: wanted.grants, ...wanted.manifest ? { manifest: wanted.manifest } : {}, ...wanted.confirm ? { confirm: wanted.confirm } : {}, device: { name: this.label, kind: "browser" } }, {
      popup: false,
      onApprovalUrl: (url) => {
        const review = () => {
          popup = this.openPopup(url, "devicebasedauth-approve");
          if (popup) this.show("approve", { ...view, review, cancel: () => cancel("consent_declined") });
        };
        this.show("consent", { ...view, review, cancel: () => cancel("consent_declined") });
      }
    }).catch((error) => {
      throw error?.code === "denied" ? "consent_declined" : error?.code === "expired" ? "enrollment_expired" : error?.code === "storage_unavailable" ? "storage_unavailable" : "network_error";
    });
    try {
      await Promise.race([enrolled, cancelled]);
    } catch (code) {
      try {
        popup?.close();
      } catch {
      }
      enrolled.then(() => next.revoke(), () => next.forget()).catch(() => {
      });
      throw code;
    } finally {
      this.cancelPending = null;
    }
    if (this.dba.credential) await this.dba.revoke().catch(() => this.dba.forget());
    this.dba.state = next.state;
    await this.dba.save();
    next.state = null;
    await next.forget().catch(() => {
    });
    this.hide();
    this.dba.autoRenew?.();
  }
  // --- forget (§8) --------------------------------------------------------------------------
  async forget() {
    if (this.busy) return this.error("limit_exceeded");
    const nonce = crypto.randomUUID();
    let popup = null;
    this.busy = new Promise((resolve, reject) => {
      const unlisten = this.listen((event) => {
        if (event.origin !== this.selfOrigin || !popup || event.source !== popup || event.data?.source !== "devicebasedauth-frame" || event.data.nonce !== nonce) return;
        unlisten();
        this.cancelPending = null;
        if (event.data.confirmed === true) resolve();
        else reject("consent_declined");
      });
      this.cancelPending = (code) => {
        unlisten();
        reject(code || "consent_declined");
      };
      const review = () => {
        popup = this.openPopup(`${this.base}${FORGET_PATH}#${encodeURIComponent(JSON.stringify({ nonce, origin: this.embedder.origin }))}`, "devicebasedauth-forget");
      };
      this.show("confirm_forget", { origin: this.embedder.origin, shared: this.embedder.shared, review, cancel: () => this.cancelPending?.("consent_declined") });
    }).then(async () => {
      for (const entry of this.open.values()) entry.abort(true);
      if (!this.dba.state) await this.dba.ready().catch(() => false);
      if (this.dba.credential) await this.dba.revoke().catch(() => this.dba.forget());
      else await this.dba.forget();
      this.state = "revoked";
      this.hide();
      this.post(this.statusMessage());
    }, (code) => {
      this.hide();
      this.error(code);
    }).finally(() => {
      this.busy = null;
      try {
        popup?.close();
      } catch {
      }
    });
    return this.busy;
  }
  // --- requests (§5) ------------------------------------------------------------------------
  async request(data) {
    const id = data.id;
    if (typeof id !== "string" || !REQUEST_ID.test(id) || this.open.has(id)) return this.error("limit_exceeded", typeof id === "string" && REQUEST_ID.test(id) ? id : void 0);
    const streaming = data.stream === true;
    if (this.open.size >= LIMITS2.openRequests || streaming && [...this.open.values()].filter((e) => e.streaming).length >= LIMITS2.openStreams) return this.error("limit_exceeded", id);
    if (this.state === "revoked") return this.error("revoked", id);
    if (this.state !== "active" && this.state !== "gate_pending") return this.error("not_connected", id);
    const checked = checkRequest(data, { payload: this.dba.payload, development: this.embedder.development, selfOrigin: this.selfOrigin, selfAudience: this.selfAudience });
    if (checked.code) return this.error(checked.code, id);
    if (data.durable === true && this.gateRecords().length >= LIMITS2.gateRequests) return this.error("limit_exceeded", id);
    return this.send(id, checked, { streaming, durable: data.durable === true });
  }
  /**
   * Send a checked request and pass the response on (§5.2). `durable` (1.4, §5.5): when a gate has
   * not decided, answer `pending` at once and keep a record instead of waiting; `record` is the
   * record a `resume` matched, whose Idempotency-Key the request reuses.
   */
  async send(id, checked, { streaming, durable = false, record = null }) {
    let digest = null;
    if (durable) {
      digest = await bodyDigest(checked.body);
      if (record) checked = { ...checked, headers: withIdempotencyKey(checked.headers, record.idempotency_key) };
    }
    const controller = new AbortController();
    let told = false;
    const entry = { streaming, abort: (tell) => {
      if (controller.signal.aborted) return;
      told = tell;
      controller.abort();
    } };
    this.open.set(id, entry);
    const gate = this.gateWatch();
    try {
      if (!await this.confirmedFirst(id, gate)) return;
      const init = { method: checked.method, headers: checked.headers, body: checked.body, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal };
      const response = await this.dba.fetchWithGates(checked.url, init, durable ? { timeoutMs: 0 } : { onPending: gate.onPending });
      if (durable && response.status === 403) {
        const answered = await this.durableGateAnswer(id, response, { checked, digest, record });
        if (answered) return answered.result;
      }
      if (gate.gated && response.status === 403 && await this.gateRefusal(id, response, gate)) return;
      gate.end();
      if (record) await this.dropGate(record.gate_request);
      await this.deliver(id, response, { streaming, signal: controller.signal });
    } catch (error) {
      gate.end();
      const aborted = controller.signal.aborted || error?.name === "AbortError";
      if (!aborted) this.sendFailed(id, error);
      else if (told) this.error("aborted", id);
    } finally {
      this.open.delete(id);
    }
  }
  /** Report a request that never got a response. */
  sendFailed(id, error) {
    this.error(error?.code === "no_credential" ? "not_connected" : "network_error", id);
  }
  /** While a gate decides, the frame shows it and reports gate_pending; end() undoes that once. */
  gateWatch() {
    const gate = {
      gated: false,
      onPending: () => {
        if (gate.gated) return;
        gate.gated = true;
        this.state = "gate_pending";
        this.post(this.statusMessage());
        this.show("gate", { origin: this.embedder.origin });
      },
      end: () => {
        if (!gate.gated) return;
        gate.gated = false;
        if (this.state === "gate_pending") this.state = "active";
        this.hide();
        this.post(this.statusMessage());
      }
    };
    return gate;
  }
  /** A credential that needs periodic confirmation gets one first; false after posting why it could not. */
  async confirmedFirst(id, gate) {
    if (!this.dba.payload?.confirm || this.dba.confirmation) return true;
    try {
      await this.dba.confirm({ onPending: gate.onPending });
      return true;
    } catch (error) {
      gate.end();
      this.error(error?.code === "gate_denied" ? "gate_denied" : error?.code === "confirmation_timeout" ? "gate_timeout" : "network_error", id);
      return false;
    }
  }
  /**
   * A durable request's 403: a gate still deciding answers `pending` and keeps a record; a refused
   * one is gate_denied. { result } when the request is answered here, else null.
   */
  async durableGateAnswer(id, response, { checked, digest, record }) {
    const body = await response.clone().json().catch(() => null);
    if (body?.code === "gate_pending" && typeof body.gate_request?.id === "string" && GATE_REQUEST.test(body.gate_request.id)) {
      await response.body?.cancel().catch(() => {
      });
      return { result: this.pending(id, body.gate_request, checked, digest, record) };
    }
    if (record) await this.dropGate(record.gate_request);
    if (body?.code === "gate_denied" || body?.code === "step_up_denied") {
      await response.body?.cancel().catch(() => {
      });
      return { result: this.error("gate_denied", id) };
    }
    return null;
  }
  /** A waited-on gate's 403: still pending is gate_timeout, refused is gate_denied. True when the request is answered here. */
  async gateRefusal(id, response, gate) {
    const code = (await response.clone().json().catch(() => null))?.code;
    const answer = code === "gate_pending" ? "gate_timeout" : code === "gate_denied" || code === "step_up_denied" ? "gate_denied" : null;
    if (!answer) return false;
    gate.end();
    await response.body?.cancel().catch(() => {
    });
    this.error(answer, id);
    return true;
  }
  /** Pass the response on: head then chunks as they come when streaming, else head and one chunk within the size limit. */
  async deliver(id, response, { streaming, signal }) {
    const head = { type: "head", id, status: response.status, headers: filterResponseHeaders(response.headers) };
    const reader = response.body?.getReader();
    if (streaming) {
      this.post(head);
      if (reader) await pump(reader, async (bytes) => {
        if (signal.aborted) throw new DOMException("aborted", "AbortError");
        this.post({ type: "chunk", id, bytes }, [bytes.buffer]);
        await yieldTask();
      });
    } else {
      const declared = Number(response.headers.get("content-length"));
      if (declared > LIMITS2.responseBody) {
        await reader?.cancel().catch(() => {
        });
        return this.error("response_too_large", id);
      }
      const bytes = reader ? await readLimited(reader) : new Uint8Array(0);
      if (!bytes) return this.error("response_too_large", id);
      this.post(head);
      this.post({ type: "chunk", id, bytes }, [bytes.buffer]);
    }
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    this.post({ type: "end", id });
  }
  // --- durable gate requests (1.4, §5.5) ----------------------------------------------------
  /** This credential's live records; others (another credential, or past use) are dropped. */
  gateRecords() {
    const now = Math.floor(Date.now() / 1e3);
    const cid = this.dba.payload?.cid;
    const all = this.dba.state?.gates || [];
    const live = all.filter((r) => r.cid === cid && recordLive(r, now));
    if (this.dba.state && live.length !== all.length) this.dba.state.gates = live;
    return live;
  }
  async saveGates(records) {
    if (!this.dba.state) return;
    this.dba.state.gates = records;
    await this.dba.save().catch(() => {
    });
  }
  async dropGate(gateRequest) {
    await this.saveGates(this.gateRecords().filter((r) => r.gate_request !== gateRequest));
  }
  /** The record for a message's gate_request, or null after posting the error. */
  gateRecord(data, id) {
    if (this.state !== "active" && this.state !== "gate_pending") {
      this.error(this.state === "revoked" ? "revoked" : "not_connected", id);
      return null;
    }
    const found = typeof data.gate_request === "string" && GATE_REQUEST.test(data.gate_request) ? this.gateRecords().find((r) => r.gate_request === data.gate_request) : null;
    if (!found) this.error("gate_not_found", id);
    return found ?? null;
  }
  async pending(id, gate, checked, digest, record) {
    const now = Math.floor(Date.now() / 1e3);
    const next = newRecord({ gate, cid: this.dba.payload.cid, checked, digest, nowS: now });
    if (record?.idempotency_key) next.idempotency_key = record.idempotency_key;
    await this.saveGates([...this.gateRecords().filter((r) => r.gate_request !== next.gate_request && r.gate_request !== record?.gate_request), next]);
    this.post({ type: "pending", id, gate_request: next.gate_request, not_before: next.not_before, expires_at: next.expires_at, missing: null });
  }
  /** gate_status: DBA's view of the request, read with the credential that asked (§5.5). */
  async gateStatus(data, id) {
    const record = this.gateRecord(data, id);
    if (!record) return;
    const now = Math.floor(Date.now() / 1e3);
    if (!(record.checked_at + STATUS_INTERVAL_S > now)) {
      let view;
      try {
        view = await this.dba.api(`/api/v1/gate-requests/${record.gate_request}`, { auth: true });
      } catch (error) {
        if (error?.status !== 404) return this.error("network_error", id);
        view = { status: "expired" };
      }
      record.last = { status: ["pending", "allowed", "denied"].includes(view.status) ? view.status : "expired", expires_at: viewExpiresAt(view) ?? record.expires_at, missing: missingText(view) };
      record.checked_at = now;
      if (record.last.status === "denied" || record.last.status === "expired") await this.dropGate(record.gate_request);
      else await this.saveGates(this.gateRecords().map((r) => r.gate_request === record.gate_request ? record : r));
    }
    this.post({ type: "gate_status", ...id === void 0 ? {} : { id }, gate_request: record.gate_request, ...record.last });
  }
  /** resume: send the request the gate was asked about, unchanged, once it may pass (§5.5). */
  async resume(data, id) {
    if (typeof id !== "string" || this.open.has(id)) return this.error("limit_exceeded", id);
    if (this.open.size >= LIMITS2.openRequests) return this.error("limit_exceeded", id);
    const record = this.gateRecord(data, id);
    if (!record) return;
    const request = data.request;
    if (!request || typeof request !== "object") return this.error("gate_mismatch", id);
    const checked = checkRequest(request, { payload: this.dba.payload, development: this.embedder.development, selfOrigin: this.selfOrigin, selfAudience: this.selfAudience });
    if (checked.code) return this.error(checked.code, id);
    if (!sameRequest(record, checked, await bodyDigest(checked.body))) return this.error("gate_mismatch", id);
    return this.send(id, checked, { streaming: request.stream === true, durable: true, record });
  }
  /** cancel_gate: withdraw the request at DBA while it waits, and forget it here (§5.5). */
  async cancelGate(data, id) {
    const record = this.gateRecord(data, id);
    if (!record) return;
    let withdrawn = true;
    try {
      await this.dba.api(`/api/v1/gate-requests/${record.gate_request}/cancel`, { method: "POST", auth: true });
    } catch (error) {
      if (error?.status !== 404 && error?.status !== 409) return this.error("network_error", id);
      withdrawn = false;
    }
    await this.dropGate(record.gate_request);
    this.post({ type: "gate_cancelled", ...id === void 0 ? {} : { id }, gate_request: record.gate_request, withdrawn });
  }
};

// packages/verify/src/issued.js
var VerificationError = class extends Error {
  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
};

// packages/verify/src/credential.js
var PROOF_TYP = "dpop+jwt";
var CLOCK_SKEW = 60;
var PROOF_MAX_AGE = 60;
var MAX_STATUS_INDEX = 2 ** 31 - 1;
function inspectCredential(jws) {
  const { header, payload } = decodeJws(jws);
  return { header, payload };
}
function htu(url) {
  const u = new URL(url);
  return `${u.protocol}//${u.host}${u.pathname}`;
}
async function createProof({ privateKey, publicJwk: jwk, method, url, credential, nonce, location: location2, now = Math.floor(Date.now() / 1e3), jti }) {
  const payload = { jti: jti || b64u(crypto.getRandomValues(new Uint8Array(16))), htm: method.toUpperCase(), htu: htu(url), iat: now };
  if (credential) payload.ath = await sha256b64u(credential);
  if (nonce) payload.nonce = nonce;
  if (location2) payload.loc = location2;
  return signJws({ typ: PROOF_TYP, jwk: publicJwk(jwk) }, payload, privateKey);
}

// packages/verify/src/statement.js
var STATEMENT_TYP = "dba-statement+jwt";
var STATEMENT_MAX_LENGTH = 16384;
var credentialPayload = (credential) => typeof credential === "string" ? decodeJws(credential).payload : credential;
async function createStatement({ privateKey, publicJwk: jwk, credential, aud, payload = {}, now = Math.floor(Date.now() / 1e3) }) {
  const claims = credentialPayload(credential);
  const refuse = (code, message) => {
    throw Object.assign(new Error(message), { code });
  };
  if (typeof claims?.cid !== "string" || !Array.isArray(claims.aud)) refuse("invalid_payload", "A device credential is required");
  if (typeof aud !== "string" || !claims.aud.includes(aud)) refuse("audience_not_granted", `The credential is not valid for ${aud}`);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) refuse("invalid_payload", "payload must be a JSON object");
  if (payload.aud !== void 0 && payload.aud !== aud) refuse("invalid_payload", "payload.aud must be left out or equal aud");
  const jws = await signJws({ typ: STATEMENT_TYP, cid: claims.cid, jwk: publicJwk(jwk) }, { ...payload, aud, iat: now }, privateKey);
  if (jws.length > STATEMENT_MAX_LENGTH) refuse("invalid_payload", `A statement may be at most ${STATEMENT_MAX_LENGTH} characters`);
  return jws;
}

// packages/verify/src/device-jws.js
async function verifyDeviceJws(jws, { typ, credential, what, invalid, maxLength }) {
  const fail4 = (code, message) => {
    throw new VerificationError(code, `${what} ${message}`);
  };
  let decoded;
  try {
    decoded = decodeJws(jws, maxLength);
  } catch {
    fail4("invalid_format", "is not a compact JWS");
  }
  const { header } = decoded;
  if (header.typ !== typ || header.alg !== "ES256") fail4("wrong_type", `must have typ ${typ} and alg ES256`);
  let thumbprint;
  try {
    thumbprint = await jwkThumbprint(header.jwk);
  } catch {
    fail4(invalid, "header jwk is not a P-256 key");
  }
  if (!credential || typeof credential.cnf?.jkt !== "string" || thumbprint !== credential.cnf.jkt) fail4("key_mismatch", "was not signed by the credential key");
  let signed = false;
  try {
    signed = !!await verifyJws(jws, header.jwk, maxLength);
  } catch {
    signed = false;
  }
  if (!signed) fail4("invalid_signature", "signature does not verify");
  if (header.cid !== credential.cid) fail4("wrong_credential", "names another credential");
  return decoded;
}

// packages/verify/src/message.js
var MESSAGE_TYP = "dba-message+jwt";
var MESSAGE_MAX_LIFE = 600;
var MESSAGE_MAX_LENGTH = 16384;
var MESSAGE_REPLAY_TTL = MESSAGE_MAX_LIFE + 2 * CLOCK_SKEW + 5;
var AUDIENCE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
var SHA256 = /^[A-Za-z0-9_-]{43}$/;
function isAddressee(to) {
  if (typeof to !== "string") return false;
  return to.startsWith("device:") ? DEVICE_KEY_ID.test(to.slice(7)) : to.startsWith("role:") ? roleIdOf(to) !== null : AUDIENCE.test(to);
}
var isExact = (value) => typeof value === "string" && value !== "" && value.length <= 300 && !value.includes("*");
var isDigest = (value) => typeof value === "string" && SHA256.test(value);
var CLAIM_RULES = [
  [(p) => isExact(p.act), "act must be one action, without wildcards"],
  [(p) => p.res === void 0 || typeof p.res === "string" && p.res.length <= 1024, "res must be a string of at most 1024 characters"],
  [(p) => p.via === void 0 || isExact(p.via), "via must be one address of 1 to 300 characters, without wildcards"],
  [(p) => isAddressee(p.to), "to must be an audience, device:<dk_\u2026> or role:<role_\u2026>"],
  [(p) => Number.isSafeInteger(p.iat) && Number.isSafeInteger(p.exp), "iat and exp must be NumericDates"],
  [(p) => p.exp > p.iat && p.exp - p.iat <= MESSAGE_MAX_LIFE, `exp must be 1 to ${MESSAGE_MAX_LIFE} seconds after iat`],
  [(p) => typeof p.jti === "string" && p.jti.length >= 8 && p.jti.length <= 128, "jti must have 8 to 128 characters"],
  [(p) => p.body_sha256 === void 0 || p.body === void 0 && isDigest(p.body_sha256), "body_sha256 must be a base64url SHA-256, without body beside it"]
];
var claimsProblem = (p) => CLAIM_RULES.find(([holds]) => !holds(p))?.[1] ?? null;
async function createMessage({ privateKey, publicJwk: jwk, credential, act, res, to, via, body, body_sha256, ttl = MESSAGE_MAX_LIFE, now = Math.floor(Date.now() / 1e3), jti = b64u(crypto.getRandomValues(new Uint8Array(16))) }) {
  const claims = typeof credential === "string" ? decodeJws(credential).payload : credential;
  const refuse = (message) => {
    throw Object.assign(new Error(message), { code: "invalid_message" });
  };
  if (typeof claims?.cid !== "string") refuse("A device credential is required");
  const payload = { act, ...res === void 0 ? {} : { res }, to, ...via === void 0 ? {} : { via }, iat: now, exp: now + ttl, jti, ...body === void 0 ? {} : { body }, ...body_sha256 === void 0 ? {} : { body_sha256 } };
  const problem = claimsProblem(payload);
  if (problem) refuse(problem);
  const jws = await signJws({ typ: MESSAGE_TYP, cid: claims.cid, jwk: publicJwk(jwk) }, payload, privateKey);
  if (jws.length > MESSAGE_MAX_LENGTH) refuse(`A message may be at most ${MESSAGE_MAX_LENGTH} characters; send body_sha256 and the body beside it`);
  return jws;
}

// packages/verify/src/peer.js
var PEER_TYP = "dba-peer+jwt";
var PEER_MAX_LENGTH = 4096;
var USES = ["answer", "finish", "server"];
var CHALLENGE = /^[A-Za-z0-9_-]{22,128}$/;
var fail3 = (code, message) => {
  throw new VerificationError(code, message);
};
var seconds = () => Math.floor(Date.now() / 1e3);
var isDevice = (name) => typeof name === "string" && name.startsWith("device:") && DEVICE_KEY_ID.test(name.slice(7));
var isChallenge = (value) => typeof value === "string" && CHALLENGE.test(value);
function claimsProblem2(p) {
  if (!USES.includes(p.use)) return `use must be ${USES.join(", ")}`;
  if (!isDevice(p.to)) return "to must be device:<dk_\u2026>";
  if (typeof p.peer_chal !== "string" || p.peer_chal.length < 8 || p.peer_chal.length > 128) return "peer_chal must have 8 to 128 characters";
  if (p.use === "answer" ? !isChallenge(p.chal) : p.chal !== void 0) return "chal must be a challenge of 22 to 128 characters in an answer, and absent otherwise";
  if (p.use === "server" ? typeof p.htu !== "string" : p.htu !== void 0) return "htu must be the URL in a server proof, and absent otherwise";
  if (p.cb !== void 0 && (typeof p.cb !== "string" || !p.cb || p.cb.length > 128)) return "cb must be a string of at most 128 characters";
  return Number.isSafeInteger(p.iat) ? null : "iat must be a NumericDate";
}
async function createPeerProof({ privateKey, publicJwk: jwk, credential, now = seconds(), ...claims }) {
  const { cid } = typeof credential === "string" ? decodeJws(credential).payload : credential ?? {};
  const payload = { ...Object.fromEntries(Object.entries(claims).filter(([, value]) => value !== void 0)), iat: now };
  const problem = typeof cid === "string" ? claimsProblem2(payload) : "a device credential is required";
  if (problem) throw Object.assign(new Error(problem), { code: "invalid_peer_proof" });
  return signJws({ typ: PEER_TYP, cid, jwk: publicJwk(jwk) }, payload, privateKey);
}
async function verifyPeerProof(jws, { credential, use, to, peer_chal, cb, htu: url, now = seconds() } = {}) {
  const decoded = await verifyDeviceJws(jws, { typ: PEER_TYP, credential, what: "Peer proof", invalid: "invalid_peer_proof", maxLength: PEER_MAX_LENGTH });
  const { payload } = decoded;
  const problem = claimsProblem2(payload) ?? (payload.use === use ? null : `this proof is for "${payload.use}", not "${use}"`);
  if (problem) fail3("invalid_peer_proof", problem);
  if (payload.to !== to) fail3("wrong_addressee", `Peer proof is for ${payload.to}`);
  if (payload.peer_chal !== peer_chal) fail3("wrong_challenge", "Peer proof answers another challenge");
  if (payload.cb !== cb || payload.htu !== url) fail3("wrong_channel", "Peer proof was made for another channel or URL");
  if (payload.iat > now + CLOCK_SKEW || payload.iat < now - PROOF_MAX_AGE - CLOCK_SKEW) fail3("stale_proof", "Peer proof iat is outside the allowed window");
  return decoded;
}
function checkExpectation(expect) {
  const { names, action } = expect ?? {};
  if (names === void 0 && action === void 0) throw new Error("expect must say who the peer may be (names) or what it must be allowed to do (action)");
  if (names !== void 0 && (!Array.isArray(names) || !names.length || !names.every((n) => isDevice(n) || roleIdOf(n)))) throw new Error("expect.names must list device:<dk_\u2026> and role:<role_\u2026> names");
  if (action !== void 0 && (typeof action !== "string" || !action || action.includes("*"))) throw new Error("expect.action must be one action");
}
var refusal = (error) => {
  if (!(error instanceof VerificationError)) throw error;
  return { allow: false, status: /_unavailable$/.test(error.code) ? 503 : 401, code: error.code, message: error.message, reasons: [] };
};
async function judge(verifier, payload, { names, action, resource }) {
  const from = credentialDeviceKeyId(payload);
  if (names && !names.includes(`device:${from}`)) {
    const roles = names.map(roleIdOf).filter(Boolean);
    const copies = await Promise.all(roles.map((id) => verifier.readRole(id, payload)));
    if (!copies.some((role) => role?.members.includes(from))) {
      if (copies.includes(null)) fail3("role_unavailable", "A role the peer might hold could not be read");
      fail3("wrong_peer", `The peer is ${from}, which is none of the expected names`);
    }
  }
  if (action === void 0) return { allow: true, status: 200, code: "ok", reasons: [], from, account: payload.acct, credential: payload };
  return { ...verifier.decide(payload, { action, resource }, { resolved: await verifier.lookUp(payload) }), from, account: payload.acct, credential: payload };
}
function createPeer({ verifier, privateKey, publicJwk: jwk, credential, expect, binding, now = seconds }) {
  checkExpectation(expect);
  const me = `device:${credentialDeviceKeyId(decodeJws(credential).payload)}`;
  const chal = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const key = { privateKey, publicJwk: jwk, credential };
  let state = "new";
  let peer;
  const step = (from, to) => {
    if (state !== from) throw new Error(`This side of the handshake is ${state}; make a new peer for each handshake`);
    state = to;
  };
  const check = async (sent, use) => {
    if (typeof sent?.credential !== "string" || typeof sent?.proof !== "string") fail3("invalid_peer_proof", `Expected the peer's ${use}: { credential, proof }`);
    const { payload } = await verifier.verify(sent.credential);
    const from = `device:${credentialDeviceKeyId(payload)}`;
    if (from === me) fail3("own_device", "The peer is this same device");
    if (peer && from !== peer.name) fail3("wrong_peer", "The device that finished the handshake is not the one that started it");
    const proof = await verifyPeerProof(sent.proof, { credential: payload, use, to: me, peer_chal: chal, cb: binding, now: now() });
    return { payload, from, proof: proof.payload };
  };
  return {
    hello() {
      step("new", "waiting for an answer");
      return { from: me, chal };
    },
    async answer(hello) {
      step("new", "waiting for the finish");
      if (!isDevice(hello?.from) || !isChallenge(hello?.chal)) fail3("invalid_peer_proof", 'Expected a hello: { from: "device:dk_\u2026", chal }');
      if (hello.from === me) fail3("own_device", "The peer is this same device");
      peer = { name: hello.from };
      return { credential, proof: await createPeerProof({ ...key, use: "answer", to: hello.from, peer_chal: hello.chal, chal, cb: binding, now: now() }) };
    },
    async finish(answer) {
      step("waiting for an answer", "finished");
      try {
        const found = await check(answer, "answer");
        const result = await judge(verifier, found.payload, expect);
        return result.allow ? { ...result, finish: { credential, proof: await createPeerProof({ ...key, use: "finish", to: found.from, peer_chal: found.proof.chal, cb: binding, now: now() }) } } : result;
      } catch (error) {
        return refusal(error);
      }
    },
    async accept(finish) {
      step("waiting for the finish", "finished");
      try {
        return await judge(verifier, (await check(finish, "finish")).payload, expect);
      } catch (error) {
        return refusal(error);
      }
    }
  };
}

// packages/verify/src/server-net.js
var RTT_ECHO_TYP = "dba-rtt+jwt";
var RTT_ECHO_SKEW_S = 60;
function newRttChallenge() {
  return b64u(crypto.getRandomValues(new Uint8Array(32)));
}
async function verifyRttEcho(echo, { keys, challenge, method, url, now = Math.floor(Date.now() / 1e3) }) {
  let decoded;
  try {
    decoded = decodeJws(String(echo ?? "").trim(), 4096);
  } catch {
    return false;
  }
  const { header, payload } = decoded;
  if (header.typ !== RTT_ECHO_TYP || header.alg !== "ES256") return false;
  const key = (Array.isArray(keys) ? keys : []).find((k) => k?.kid === header.kid);
  if (!key || !await verifyJws(echo.trim(), key, 4096)) return false;
  return payload.chal === challenge && payload.htm === method && payload.htu === htu(url) && Number.isSafeInteger(payload.iat) && Math.abs(payload.iat - now) <= RTT_ECHO_SKEW_S;
}
function serverRules(grants, namespace) {
  const mine = (Array.isArray(grants) ? grants : []).filter((g) => !namespace || Array.isArray(g?.actions) && g.actions.some((a) => typeof a === "string" && a.startsWith(`${namespace}:`)));
  if (!mine.length || mine.some((g) => !g?.net?.server)) return null;
  return mine.map((g) => g.net.server);
}
function checkNetServer(rule, context = {}) {
  const reasons = [];
  const routed = Boolean(rule?.route);
  const ip = routed ? context.route?.upstream ?? void 0 : context.address;
  checkNetClient(
    { ...rule?.addresses ? { addresses: rule.addresses } : {}, ...rule?.latency ? { latency: rule.latency } : {}, ...routed ? { route: rule.route } : {} },
    {
      location: { network: { ip, rtt_ms: context.rtt_ms } },
      address_lists: context.address_lists,
      dns: context.dns,
      online: false,
      ...routed ? { route: context.route, route_error: context.route_error ?? (context.route ? null : "server_route_missing") } : {}
    },
    reasons,
    {}
  );
  return reasons;
}
function meetsServerRules(rules, context) {
  if (rules === null) return { ok: true, reasons: [] };
  const reasons = rules.map((rule) => checkNetServer(rule, context));
  return { ok: reasons.some((r) => r.length === 0), reasons };
}

// packages/browser-sdk/dba.js
var DB = "devicebasedauth";
var STORE = "devices";
function approvalSeconds(timeoutMs) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 96 * 36e5) throw new DBAError("Approval timeout must be positive and at most 96 hours", "invalid_timeout");
  return Math.ceil(timeoutMs / 1e3);
}
var proofNonce = (headers) => headers.DPoP ? decodeJws(headers.DPoP).payload.nonce : void 0;
function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function idb(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
var DBAError = class extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.code = code;
    Object.assign(this, details);
  }
};
var MAX_TIMER_MS = 2 ** 31 - 1;
var DBA = class _DBA {
  /**
   * @param {object} [options]
   * @param {string} [options.origin] devicebasedauth.org origin (default https://devicebasedauth.org)
   * @param {string} [options.name] slot name, so one page can hold several device identities
   */
  constructor({ origin = "https://devicebasedauth.org", name = "default" } = {}) {
    this.origin = origin.replace(/\/$/, "");
    this.name = `${this.origin}#${name}`;
    this.state = null;
    this.renewTimer = null;
    this.nonces = /* @__PURE__ */ new Map();
  }
  /**
   * Keep the DPoP nonce a response hands out (header DPoP-Nonce) for its origin, and say whether
   * the response is a nonce challenge (401 use_dpop_nonce): then send the request again, with new
   * headers. devicebasedauth.org asks for one in the first minute after an account's object
   * starts; api(), fetch() and fetchWithGates() retry once by themselves. A timed challenge
   * (net.client.latency: the body has rtt.samples_left) returns 'timed'; those are answered at
   * once, up to 3 times. `sent` is the nonce the refused request carried (undefined: none), so
   * requests sent together each answer the challenge, though the first already kept its nonce;
   * leave it out to compare with the kept one.
   * @returns {Promise<boolean|'timed'>}
   */
  async nonceChallenge(url, response, ...sent) {
    const origin = new URL(url, location.href).origin;
    const used = sent.length ? sent[0] : this.nonces.get(origin);
    const header = response.headers.get("DPoP-Nonce");
    if (response.status !== 401) {
      if (header) this.nonces.set(origin, header);
      return false;
    }
    const body = await response.clone().json().catch(() => null);
    const asked = body?.code === "use_dpop_nonce" || body?.error === "use_dpop_nonce" || /error="use_dpop_nonce"/.test(response.headers.get("WWW-Authenticate") || "");
    const nonce = header || (typeof body?.dpop_nonce === "string" ? body.dpop_nonce : null);
    if (!asked || !nonce || nonce === used) return false;
    this.nonces.set(origin, nonce);
    return Number.isSafeInteger(body?.rtt?.samples_left) ? "timed" : true;
  }
  /**
   * Send, and send again while the response is a nonce challenge (see nonceChallenge). A timed
   * nonce is used once: kept, it would time the next request from this one.
   * @param {string} url
   * @param {() => Promise<{ response: Response, nonce?: string }>} send sends with a fresh proof,
   *   and says which nonce that proof carried
   */
  async answerNonces(url, send) {
    let timed = false;
    for (let tries = 0; ; tries++) {
      const { response, nonce } = await send();
      const asked = await this.nonceChallenge(url, response, nonce);
      timed ||= asked === "timed";
      if (!asked || tries >= (asked === "timed" ? 5 : 1)) {
        if (timed) this.nonces.delete(new URL(url, location.href).origin);
        return response;
      }
    }
  }
  /** Load the stored key and credential. Returns true when a usable (unexpired) credential exists. */
  async ready() {
    this.state = await idb("readonly", (store) => store.get(this.name)) || null;
    return !!this.credential && this.expiresIn() > 0;
  }
  async save() {
    await idb("readwrite", (store) => store.put(this.state, this.name));
  }
  /** The current credential (compact JWS) or null. */
  get credential() {
    return this.state?.credential || null;
  }
  /** The decoded credential payload (not verified — use for display and local checks only). */
  get payload() {
    return this.credential ? inspectCredential(this.credential).payload : null;
  }
  /** Seconds until the credential expires (0 when none). */
  expiresIn() {
    const p = this.payload;
    return p ? Math.max(0, p.exp - Math.floor(Date.now() / 1e3)) : 0;
  }
  /** Plain-English descriptions of each grant. */
  describe() {
    return (this.payload?.grants || []).map(describeGrant);
  }
  /**
   * Would the credential allow this action right now (time, location and action checks only)?
   * A hint for UI; servers still decide, and only they know about revocation.
   */
  allows(action, { resource, location: location2 } = {}) {
    const p = this.payload;
    if (!p || this.expiresIn() <= 0) return false;
    return evaluateGrants(p.grants, { now: Math.floor(Date.now() / 1e3), action, resource, location: location2, online: false, attestation: p.device?.attestation }).allow;
  }
  async key() {
    if (!this.state?.privateKey) {
      const pair = await generateKeyPair(false);
      this.state = { privateKey: pair.privateKey, publicJwk: await exportPublicJwk(pair.publicKey), credential: null, created_at: Date.now() };
      await this.save();
    }
    return this.state;
  }
  async api(path, { method = "GET", body, auth = false, confirm = true } = {}) {
    const url = `${this.origin}${path}`;
    const send = async () => {
      const signed = auth ? await this.headers(method, url, { confirm }) : {};
      return { response: await fetch(url, { method, headers: { ...body ? { "Content-Type": "application/json" } : {}, ...signed }, body: body ? JSON.stringify(body) : void 0 }), nonce: proofNonce(signed) };
    };
    const response = auth ? await this.answerNonces(url, send) : (await send()).response;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new DBAError(data.error || `HTTP ${response.status}`, data.code || "http_error", { status: response.status, details: data });
    return data;
  }
  /**
   * Ask the account owner to approve this device. Opens the approval page in a popup (call from a
   * click handler so it is not blocked) and resolves with the credential.
   * @param {object} request { aud: string[], grants: object[], device?: {name, kind}, lifetime_seconds?, link_home? }
   *   link_home: another DBA slot on this page holding a credential. This slot takes its key, and
   *   the account that issued its credential is named as the device's home (spec/home-links.md).
   * @param {object} [options] { popup: true, onApprovalUrl(url), timeoutMs, enrollmentToken }
   *   timeoutMs sets both the server approval window and local wait (default 15 minutes, up to 96 hours).
   *   enrollmentToken: a dbae_… token the owner created (kiosks, fleets); the credential is issued
   *   at once without a popup, and aud/grants may be left out to take the token's.
   */
  async enroll(request, { popup = true, onApprovalUrl, timeoutMs = 15 * 6e4, enrollmentToken } = {}) {
    if ((request?.grants || []).some((g) => g?.net?.server?.addresses || g?.net?.server?.route)) throw new DBAError("A browser cannot check server addresses or relays (net.server.addresses, net.server.route); enroll this device without them", "server_rules_unenforceable");
    const approval_timeout_seconds = approvalSeconds(timeoutMs);
    if (request?.link_home) await this.useKeyOf(request.link_home);
    const signed = await this.enrollmentRequest(request);
    if (enrollmentToken) {
      const issued = await this.api("/api/v1/enrollments/redeem", { method: "POST", body: { request: signed, enrollment_token: enrollmentToken } });
      this.state.credential = issued.credential;
      await this.save();
      return issued.credential;
    }
    const started = await this.api("/api/v1/enrollments", { method: "POST", body: { request: signed, approval_timeout_seconds } });
    const win = popup ? window.open(started.approval_url, "devicebasedauth-approve", "popup,width=520,height=760") : null;
    if (!win && onApprovalUrl) onApprovalUrl(started.approval_url);
    else if (!win && popup) throw new DBAError("The approval popup was blocked; call enroll() from a click handler or pass onApprovalUrl", "popup_blocked", { approval_url: started.approval_url });
    const result = await new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      let done = false;
      const finish = (fn, value) => {
        if (done) return;
        done = true;
        window.removeEventListener("message", onMessage);
        fn(value);
      };
      const onMessage = (event) => {
        if (event.origin !== this.origin || event.data?.source !== "devicebasedauth" || event.data.enrollment_id !== started.enrollment_id) return;
        if (event.data.status === "approved") finish(resolve, event.data);
        else finish(reject, new DBAError("The owner did not approve this device", "denied"));
      };
      window.addEventListener("message", onMessage);
      const poll = async () => {
        if (done) return;
        if (Date.now() > deadline) return finish(reject, new DBAError("Enrollment timed out", "expired"));
        try {
          const state = await fetch(started.poll_url).then((r) => r.json());
          if (state.status === "approved") return finish(resolve, state);
          if (state.status === "denied" || state.status === "expired") return finish(reject, new DBAError(`Enrollment ${state.status}`, state.status));
        } catch {
        }
        setTimeout(poll, (started.interval || 3) * 1e3);
      };
      setTimeout(poll, (started.interval || 3) * 1e3);
    });
    this.state.credential = result.credential;
    await this.save();
    return result.credential;
  }
  /** Take another slot's key, for a second credential on the same device (link_home). */
  async useKeyOf(home) {
    if (!(home instanceof _DBA) || home.name === this.name) throw new DBAError("link_home is another DBA slot: new DBA({ name })", "invalid_request");
    if (!await home.ready()) throw new DBAError("The link_home slot has no working credential; enroll it first", "no_credential");
    await this.ready();
    if (this.credential && this.expiresIn() > 0 && this.state.publicJwk.x !== home.state.publicJwk.x) throw new DBAError("This slot already holds a working credential for another key; use a new slot", "already_enrolled");
    this.state = { privateKey: home.state.privateKey, publicJwk: home.state.publicJwk, credential: this.state?.publicJwk?.x === home.state.publicJwk.x ? this.credential : null, created_at: Date.now() };
    await this.save();
  }
  /** An enrollment request (dba-enroll+jwt) signed by this slot's key. */
  async enrollmentRequest(request = {}) {
    const { privateKey, publicJwk: publicJwk2 } = await this.key();
    const device = { name: defaultDeviceName(), kind: "browser", ...request.device, key_protection: "webcrypto-nonextractable" };
    return signJws({ typ: "dba-enroll+jwt", jwk: publicJwk2 }, { iat: Math.floor(Date.now() / 1e3), ...request.aud ? { aud: request.aud } : {}, ...request.grants ? { grants: request.grants } : {}, ...request.manifest ? { manifest: request.manifest, requested_by: location.origin } : {}, device, ...request.lifetime_seconds ? { lifetime_seconds: request.lifetime_seconds } : {}, ...request.confirm ? { confirm: request.confirm } : {}, ...request.link_home ? { prior_credential: request.link_home.credential, link_home: true } : {}, return_origin: location.origin }, privateKey);
  }
  /** A fresh key for a new identity, refusing to drop a credential that still works. */
  async freshKey(replace) {
    if (this.credential && this.expiresIn() > 0 && !replace) throw new DBAError("This slot already holds a working credential; pass { replace: true } to start over", "already_enrolled");
    clearTimeout(this.renewTimer);
    this.state = null;
    await this.key();
  }
  /**
   * Create a devicebasedauth.org account by paying its first deposit; no sign-in provider needed.
   * The new key's sign-up waits in this slot (across page loads) until finish(). Resolves with the
   * server's answer: send the person to `url` (tally's payment page, on Stripe Checkout), or with `local_payment` (a local
   * development server) pay through POST /api/v1/dev/signup-paid; then call finish().
   * @param {{ creditCents: number, acceptTerms: boolean, device?: object, replace?: boolean }} options
   */
  async signUp({ creditCents, acceptTerms, device, replace = false } = {}) {
    await this.freshKey(replace);
    const request = await this.enrollmentRequest({ device });
    const started = await this.api("/api/v1/signup", { method: "POST", body: { request, credit_cents: creditCents, accept_terms: acceptTerms === true } });
    this.state.pending = { kind: "signup", ticket: started.ticket, account: started.account, path: "/api/v1/signup/complete", interval: started.interval, local_payment: !!started.local_payment };
    await this.save();
    return started;
  }
  /**
   * Get back into an account after losing every device, with a new key in this slot:
   * { account, code } (a recovery code: done at once), { account, via: 'gate' } (a passkey or
   * another device approves, typing the `number` shown), or { email, via: 'email' } (a link to
   * the verified address, then a wait any signed-in device can cancel). Unless recovered at once,
   * the recovery waits in this slot until finish().
   */
  async recover({ account, code, email, via = code ? "code" : email ? "email" : "gate", device, replace = false } = {}) {
    await this.freshKey(replace);
    const request = await this.enrollmentRequest({ device });
    const result = await this.api("/api/v1/recover", { method: "POST", body: { via, request, ...account ? { account } : {}, ...code ? { code } : {}, ...email ? { email } : {} } });
    if (result.status === "recovered") {
      this.state.credential = result.credential;
      await this.save();
      return result;
    }
    this.state.pending = { kind: `recover-${via}`, ticket: result.ticket, account: result.account ?? null, path: "/api/v1/recover/complete", interval: result.interval, number: result.number ?? null, approve_url: result.approve_url ?? null };
    await this.save();
    return result;
  }
  /** The sign-up or recovery this slot is waiting for ({ kind, account, number, … }), or null. */
  get pending() {
    return this.state?.pending ?? null;
  }
  /**
   * Wait for the pending sign-up or recovery and keep its credential. onPending(answer) hears each
   * "not yet" (a recovery by email says { stage, ready_at }). Rejects with code `pending` when
   * timeoutMs passes (call again later), or the server's code when it was refused.
   */
  async finish({ timeoutMs = 15 * 6e4, onPending } = {}) {
    const pending = this.pending;
    if (!pending) throw new DBAError("No sign-up or recovery is waiting in this slot", "nothing_pending");
    const deadline = Date.now() + timeoutMs;
    for (; ; ) {
      const url = `${this.origin}${pending.path}`;
      const proof = await createProof({ privateKey: this.state.privateKey, publicJwk: this.state.publicJwk, method: "POST", url, credential: pending.ticket });
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", DPoP: proof }, body: JSON.stringify({ ticket: pending.ticket }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (["recovery_denied", "invalid_signup", "invalid_recovery"].includes(data.code)) {
          delete this.state.pending;
          await this.save();
        }
        throw new DBAError(data.error || `HTTP ${response.status}`, data.code || "http_error", { status: response.status, details: data });
      }
      if (data.credential) {
        this.state.credential = data.credential;
        delete this.state.pending;
        await this.save();
        return data.credential;
      }
      onPending?.(data);
      if (Date.now() >= deadline) throw new DBAError("Still waiting; call finish() again later", "pending", { pending: data });
      await new Promise((resolve) => setTimeout(resolve, Math.min((data.interval || pending.interval || 3) * 1e3, Math.max(0, deadline - Date.now()))));
    }
  }
  /**
   * Headers for one request: Authorization: DBA <credential> and a fresh DPoP proof, plus
   * DBA-Confirmation for a credential issued with `confirm`. When that confirmation is missing or
   * about to end, a new one is asked for first (see confirm(); pass { confirm: false } to send the
   * request without one instead).
   */
  async headers(method, url, { location: loc, confirm = true } = {}) {
    if (!this.credential) throw new DBAError("No credential; call enroll() first", "no_credential");
    const confirmation = this.payload.confirm ? this.confirmation || (confirm ? (await this.confirm()).confirmation : null) : null;
    const target = new URL(url, location.href);
    const proof = await createProof({ privateKey: this.state.privateKey, publicJwk: this.state.publicJwk, method, url: target.href, credential: this.credential, nonce: this.nonces.get(target.origin), location: loc });
    return { Authorization: `DBA ${this.credential}`, DPoP: proof, ...confirmation ? { "DBA-Confirmation": confirmation } : {} };
  }
  /**
   * The credential's server rules (net.server, B10 N7) for the site at `url`, checked before the
   * credential is sent. A browser cannot see server addresses or choose relays, so only latency
   * rules can pass: the site answers DBA-RTT-Challenge with a DBA-RTT its audience's server_keys
   * signed, and the round trip is timed. Throws server_rules_unenforceable or server_rules_not_met.
   */
  async checkServer(url) {
    const target = new URL(url, globalThis.location?.href);
    const aud = (this.payload.aud || []).find((a) => target.hostname === a || target.hostname.endsWith(`.${a}`));
    this.audiences ||= /* @__PURE__ */ new Map();
    if (aud && !this.audiences.has(aud)) this.audiences.set(aud, await fetch(`${this.origin}/api/v1/audiences/${encodeURIComponent(aud)}`).then((r) => r.ok ? r.json() : null, () => null));
    const record = aud ? this.audiences.get(aud) : null;
    const rules = serverRules(this.payload.grants, record?.namespace);
    if (rules === null) return;
    const usable = rules.filter((r) => !r.addresses && !r.route);
    if (!usable.length) throw new DBAError("This credential talks only to servers at listed addresses or through relays (net.server), which a browser cannot check", "server_rules_unenforceable");
    let rtt_ms;
    if (Array.isArray(record?.server_keys) && record.server_keys.length) {
      const challenge = newRttChallenge();
      const started = performance.now();
      const response = await fetch(target.href, { method: "HEAD", headers: { "DBA-RTT-Challenge": challenge } }).catch(() => null);
      const elapsed = performance.now() - started;
      if (response && await verifyRttEcho(response.headers.get("DBA-RTT"), { keys: record.server_keys, challenge, method: "HEAD", url: target.href })) rtt_ms = Math.round(elapsed);
    }
    if (!meetsServerRules(usable, { rtt_ms }).ok) throw new DBAError(`${target.host} did not answer a signed, timed round trip within this credential's limit (net.server.latency)`, "server_rules_not_met", { rtt_ms });
  }
  /**
   * fetch() with the credential and a proof attached. init.dba: { location, confirm }. Sent again
   * with a fresh proof when the server answers with a DPoP nonce challenge (see answerNonces).
   */
  async fetch(input, init = {}) {
    const original = new Request(input, init);
    await this.checkServer(original.url);
    const send = async () => {
      const request = original.clone();
      const headers = new Headers(request.headers);
      const signed = await this.headers(request.method, request.url, init.dba || {});
      for (const [k, v] of Object.entries(signed)) headers.set(k, v);
      return { response: await fetch(new Request(request, { headers })), nonce: proofNonce(signed) };
    };
    return this.answerNonces(original.url, send);
  }
  /**
   * fetch() that waits while the site's online check says the request's gates have not decided
   * yet (403 { code: "gate_pending", gate_request: { retry_after } }, spec/credential.md §8): it
   * sends the request again, with a fresh proof, every retry_after seconds until the site answers
   * anything else or timeoutMs passes (then the last gate_pending response is returned).
   * onPending(gate_request) is called once, so the page can say who must approve.
   */
  async fetchWithGates(input, init = {}, { timeoutMs = 5 * 6e4, onPending } = {}) {
    const original = new Request(input, init);
    const deadline = Date.now() + timeoutMs;
    let told = false;
    for (; ; ) {
      const response = await this.fetch(original.clone(), { dba: init.dba });
      if (response.status !== 403) return response;
      const body = await response.clone().json().catch(() => null);
      if (body?.code !== "gate_pending") return response;
      if (!told) {
        told = true;
        onPending?.(body.gate_request);
      }
      const wait = Math.max(1, Number(body.gate_request?.retry_after) || 2) * 1e3;
      if (Date.now() + wait > deadline) return response;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  /**
   * The saved confirmation while it is current (more than 30 s left, for this credential and key),
   * else null. Only credentials issued with `confirm` need one.
   */
  get confirmation() {
    const jwt = this.state?.confirmation;
    const p = this.payload;
    if (!jwt || !p) return null;
    try {
      const c = inspectCredential(jwt).payload;
      return c.cid === p.cid && c.cnf?.jkt === p.cnf?.jkt && c.exp - 30 > Date.now() / 1e3 ? jwt : null;
    } catch {
      return null;
    }
  }
  /**
   * Ask this credential's gates to confirm the device is still trusted (credentials issued with
   * `confirm`; 14 µ$ when one is issued), waiting while they decide. Resolves with
   * { confirmation, expires_at, by_timeout } and keeps the confirmation for headers(); rejects with
   * DBAError 'gate_denied' or 'confirmation_timeout'. Concurrent calls share one wait.
   * @param {object} [options] { timeoutMs (default 15 minutes, up to 96 hours), onPending(gate_request) }
   */
  confirm({ timeoutMs = 15 * 6e4, onPending } = {}) {
    this.confirming ||= this.waitForConfirmation(timeoutMs, onPending).finally(() => {
      this.confirming = null;
    });
    return this.confirming;
  }
  async waitForConfirmation(timeoutMs, onPending) {
    const approval_timeout_seconds = approvalSeconds(timeoutMs);
    const p = this.payload;
    if (!p) throw new DBAError("No credential to confirm", "no_credential");
    const deadline = Date.now() + timeoutMs;
    let told = false;
    for (; ; ) {
      const result = await this.api(`/api/v1/credentials/${p.cid}/confirm`, { method: "POST", body: { approval_timeout_seconds }, auth: true, confirm: false });
      if (result.status === "confirmed") {
        this.state = { ...this.state, confirmation: result.confirmation };
        await this.save();
        return result;
      }
      if (result.status === "denied") throw new DBAError("The gates refused to confirm this device", result.code || "gate_denied");
      if (!told) {
        told = true;
        onPending?.(result.gate_request);
      }
      const wait = Math.max(1, Number(result.gate_request?.retry_after) || 2) * 1e3;
      if (Date.now() + wait > deadline) throw new DBAError("Gave up waiting for the gates to confirm this device", "confirmation_timeout", { gate_request: result.gate_request });
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  /** Renew before expiry (same key), or rotate to a fresh non-extractable key. */
  async renew({ rotate = false } = {}) {
    const p = this.payload;
    if (!p) throw new DBAError("No credential to renew", "no_credential");
    const path = `/api/v1/credentials/${p.cid}/renew`;
    const body = {};
    let next = null;
    if (rotate) {
      const pair = await generateKeyPair(false);
      const jwk = await exportPublicJwk(pair.publicKey);
      body.new_key_proof = await signJws({ typ: "dba-rotate+jwt", jwk }, { cid: p.cid, iat: Math.floor(Date.now() / 1e3) }, pair.privateKey);
      next = { privateKey: pair.privateKey, publicJwk: jwk };
    }
    const result = await this.api(path, { method: "POST", body, auth: true, confirm: false });
    this.state = { ...this.state, ...next || {}, credential: result.credential };
    await this.save();
    return result;
  }
  /**
   * Renew automatically at two thirds of the credential's lifetime while the page is open, and at
   * once (free) if the issuer has withdrawn the key that signed it.
   */
  autoRenew({ onError } = {}) {
    clearTimeout(this.renewTimer);
    const p = this.payload;
    if (!p) return;
    const run = () => this.renew().then(() => this.autoRenew({ onError }), onError || (() => {
    }));
    const at = (p.iat + (p.exp - p.iat) * 2 / 3) * 1e3 - Date.now();
    this.renewTimer = at > MAX_TIMER_MS ? setTimeout(() => this.autoRenew({ onError }), MAX_TIMER_MS) : setTimeout(run, Math.max(0, at));
    const { kid } = inspectCredential(this.credential).header;
    this.checkedKids ||= /* @__PURE__ */ new Set();
    if (at > 0 && !this.checkedKids.has(kid)) {
      this.checkedKids.add(kid);
      const credential = this.credential;
      this.keyWithdrawn().then((withdrawn) => {
        if (withdrawn && this.credential === credential) {
          clearTimeout(this.renewTimer);
          run();
        }
      }, () => {
      });
    }
  }
  /**
   * True when the issuer's JWKS no longer lists the key that signed this credential (the key was
   * withdrawn after a compromise). Relying parties then refuse the credential; renew() replaces it
   * at no charge. False when there is no credential or the JWKS cannot be fetched.
   */
  async keyWithdrawn() {
    if (!this.credential) return false;
    const { header } = inspectCredential(this.credential);
    const response = await fetch(`${this.origin}/.well-known/jwks.json`, { cache: "no-cache" }).catch(() => null);
    const keys = response?.ok ? (await response.json().catch(() => ({}))).keys : null;
    return Array.isArray(keys) && keys.length > 0 && !keys.some((k) => k.kid === header.kid);
  }
  /**
   * Sign a statement (spec/credential.md §10): your payload, signed by this device's key for one of
   * the credential's audiences, for your server to check offline (verifyStatement). Shows no UI:
   * tell the user what they are agreeing to first. Resolves with a compact JWS.
   */
  async signStatement({ aud, payload = {} } = {}) {
    if (!this.credential) throw new DBAError("No credential; call enroll() first", "no_credential");
    try {
      return await createStatement({ privateKey: this.state.privateKey, publicJwk: this.state.publicJwk, credential: this.credential, aud, payload });
    } catch (error) {
      throw new DBAError(error.message, error.code || "invalid_payload");
    }
  }
  /**
   * Sign a message (spec/messages.md): this device asking `to` (a site, device:dk_… or role:role_…)
   * to do `act`, checkable by the receiver however it arrives. Resolves with { message, credential }.
   */
  async signMessage({ act, res, to, via, body, body_sha256, ttl } = {}) {
    if (!this.credential) throw new DBAError("No credential; call enroll() first", "no_credential");
    try {
      return { message: await createMessage({ privateKey: this.state.privateKey, publicJwk: this.state.publicJwk, credential: this.credential, act, res, to, via, body, body_sha256, ttl }), credential: this.credential };
    } catch (error) {
      throw new DBAError(error.message, error.code || "invalid_message");
    }
  }
  /**
   * One side of a handshake with another device (spec/peers.md): hello() and finish(), or answer() and
   * accept(). options: { verifier (createVerifier from /lib/verify/index.js), expect, binding }.
   */
  peer(options) {
    if (!this.credential) throw new DBAError("No credential; call enroll() first", "no_credential");
    return createPeer({ ...options, privateKey: this.state.privateKey, publicJwk: this.state.publicJwk, credential: this.credential });
  }
  /** Joined balances; this device needs dba:joined:read or a dashboard session. */
  async joined({ fresh = false } = {}) {
    return this.api(`/api/v1/joined${fresh ? "?fresh=1" : ""}`, { auth: true });
  }
  /** A short-lived bearer token for one audience (for code that cannot sign each request). */
  async token(audience) {
    return (await this.api("/api/v1/token", { method: "POST", body: { audience }, auth: true, confirm: false })).access_token;
  }
  /** Revoke this device's credential everywhere and forget the key. */
  async revoke() {
    if (this.credential) await this.api("/api/v1/self/revoke", { method: "POST", auth: true, confirm: false });
    await this.forget();
  }
  /** Delete the key and credential from this browser (does not revoke). */
  async forget() {
    clearTimeout(this.renewTimer);
    this.state = null;
    await idb("readwrite", (store) => store.delete(this.name));
  }
  /** Decode any credential for display (no verification). */
  static inspect(jws) {
    return inspectCredential(jws);
  }
};
function defaultDeviceName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser}${os ? ` on ${os}` : ""} (${location.host})`;
}

// packages/browser-sdk/frame/store.js
var memory = /* @__PURE__ */ new Map();
var FrameDBA = class extends DBA {
  /**
   * @param {object} options { origin, name (the embedder origin, plus "#next" for a pending
   *   enrollment), storage: 'persistent'|'session', requestedBy (the embedder origin) }
   */
  constructor({ origin, name, storage, requestedBy }) {
    super({ origin, name });
    this.storage = storage;
    this.requestedBy = requestedBy;
  }
  async ready() {
    if (this.storage !== "session") return super.ready();
    this.state = memory.get(this.name) || null;
    return !!this.credential && this.expiresIn() > 0;
  }
  async save() {
    if (this.storage === "session") memory.set(this.name, this.state);
    else await super.save();
  }
  async forget() {
    if (this.storage !== "session") return super.forget();
    clearTimeout(this.renewTimer);
    this.state = null;
    memory.delete(this.name);
  }
  /** As the SDK's, plus requested_by; return_origin stays devicebasedauth.org (§8). */
  async enrollmentRequest(request = {}) {
    const { privateKey, publicJwk: publicJwk2 } = await this.key();
    const device = { kind: "browser", ...request.device, key_protection: "webcrypto-nonextractable" };
    return signJws({ typ: "dba-enroll+jwt", jwk: publicJwk2 }, { iat: Math.floor(Date.now() / 1e3), aud: request.aud, grants: request.grants, ...request.manifest ? { manifest: request.manifest } : {}, ...request.confirm ? { confirm: request.confirm } : {}, device, requested_by: this.requestedBy, return_origin: location.origin }, privateKey);
  }
};
async function probeStorage(factory = globalThis.indexedDB) {
  if (!factory) return "session";
  try {
    await new Promise((resolve, reject) => {
      const request = factory.open("devicebasedauth-probe", 1);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("blocked"));
    });
    return "persistent";
  } catch {
    return "session";
  }
}
function browserName(ua = navigator.userAgent) {
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser}${os ? ` on ${os}` : ""}`;
}

// packages/browser-sdk/frame/panel.js
var el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
  else node.setAttribute(k, v);
  for (const child of children.flat()) if (child !== null && child !== void 0 && child !== false) node.append(child);
  return node;
};
var buttons = (...items) => el("div", { class: "actions" }, items);
var button = (text2, onclick, secondary = false) => el("button", { type: "button", ...secondary ? { class: "secondary" } : {}, onclick }, text2);
var sharedWarning = (view) => view.shared ? el(
  "p",
  { class: "warn", id: "shared-origin" },
  el("strong", {}, "Shared address. "),
  `Many apps can be served from ${view.origin}. Every one of them can use this device, not only this app.`
) : null;
var storageNote = (view) => view.storage === "session" ? el(
  "p",
  { class: "note", id: "session-only" },
  "This browser does not let devicebasedauth.org keep a device here, so this device lasts only while this tab is open."
) : null;
var VIEWS = {
  consent: (view) => [
    el("h1", {}, "Connect to devicebasedauth.org?"),
    el("p", { class: "origin" }, el("strong", {}, view.origin), view.label ? el("span", { class: "muted" }, ` (calls itself \u201C${view.label}\u201D)`) : null),
    view.purpose ? el("p", {}, view.purpose) : null,
    el("p", {}, `asks for a device of its own on ${view.aud.join(", ")} that may:`),
    el("ul", {}, view.grants.map((grant) => el("li", {}, describeGrant(grant)))),
    sharedWarning(view),
    storageNote(view),
    el("p", { class: "muted" }, "You review it, and your devicebasedauth.org account pays for it, in a devicebasedauth.org window. The app never sees the key or the credential."),
    buttons(button("Review on devicebasedauth.org\u2026", view.review), button("Not now", view.cancel, true))
  ],
  approve: (view) => [
    el("h1", {}, "Approve in the devicebasedauth.org window"),
    el("p", {}, `Finish there to connect ${view.origin}. This panel closes by itself.`),
    buttons(button("Open the window again", view.review), button("Cancel", view.cancel, true))
  ],
  gate: (view) => [
    el("h1", {}, "Waiting for approval"),
    el("p", {}, `One of your gates must approve a request from ${view.origin}. Check the device or service that approves for you.`)
  ],
  confirm_forget: (view) => [
    el("h1", {}, "Forget this app\u2019s device?"),
    el("p", {}, `${view.origin} loses its device here, and its credential is revoked everywhere. Confirm in a devicebasedauth.org window.`),
    sharedWarning(view),
    buttons(button("Continue on devicebasedauth.org\u2026", view.review), button("Cancel", view.cancel, true))
  ]
};
function createPanel(root) {
  const measure = () => Math.ceil(root.getBoundingClientRect().height);
  return {
    root,
    measure,
    show(reason, view) {
      root.replaceChildren(...VIEWS[reason](view));
      root.dataset.reason = reason;
      root.hidden = false;
      return measure();
    },
    hide() {
      root.hidden = true;
      root.replaceChildren();
      delete root.dataset.reason;
    }
  };
}

// packages/browser-sdk/frame/main.js
var RELEASE = "1.9";
var bound = false;
addEventListener("message", (event) => {
  if (bound) return;
  const binding = checkBinding(event, { parent: window.parent, self: window, ancestorOrigins: location.ancestorOrigins });
  if (!binding) return;
  bound = true;
  if (binding.refused) {
    binding.port?.close();
    return;
  }
  start(binding.port, binding.embedder).catch(() => binding.port.close());
});
async function start(port, { origin, development }) {
  const storage = await probeStorage();
  const panel = createPanel(document.getElementById("panel"));
  const slot = (name) => new FrameDBA({ origin: location.origin, name: name ? `${origin}#${name}` : origin, storage, requestedBy: origin });
  const session = new FrameSession({
    port,
    embedder: { origin, development, shared: isSharedOrigin(origin) },
    slot,
    panel,
    openPopup: (url, name) => window.open(url, name, "popup,width=520,height=760"),
    listen: (handler) => {
      addEventListener("message", handler);
      return () => removeEventListener("message", handler);
    },
    release: RELEASE,
    storage,
    selfOrigin: location.origin,
    label: `${origin} (${browserName()})`,
    base: new URL(".", import.meta.url).href
  });
  await session.start();
  new ResizeObserver(() => {
    if (!panel.root.hidden) session.resized(panel.measure());
  }).observe(panel.root);
  port.addEventListener("message", (event) => {
    session.handle(event.data);
  });
  port.addEventListener("messageerror", () => session.error("limit_exceeded"));
  port.addEventListener("close", () => session.close());
  addEventListener("pagehide", () => session.close());
  port.start();
}
export {
  RELEASE
};
