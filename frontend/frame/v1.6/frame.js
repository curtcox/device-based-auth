// devicebasedauth.org embeddable frame 1.6 (protocol v1). Built by scripts/build-frame.mjs from packages/browser-sdk and packages/verify. MIT.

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
var isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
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
function validateAddresses(a, side, hasRoute, path, errors) {
  if (!isObject(a)) {
    errors.push(`${path} must be an object`);
    return;
  }
  if (a.of !== void 0 && a.of !== "peer" && a.of !== "origin") errors.push(`${path}.of must be "peer" or "origin"`);
  if (a.of === "origin" && side === "server") errors.push(`${path}.of "origin" is only for net.client (a device sees the server's address directly)`);
  if (a.of === "origin" && !hasRoute) errors.push(`${path}.of "origin" needs a route: the first relay records the device's address`);
  if (a.cidrs !== void 0) checkList(a.cidrs, `${path}.cidrs`, errors, NET_LIMITS.cidrs, (c) => !!parseCidr(c), 'must be a CIDR range like "203.0.113.0/24"');
  if (a.lists !== void 0) {
    checkList(a.lists, `${path}.lists`, errors, NET_LIMITS.lists, (l) => isObject(l) && typeof l.id === "string" && ADDRESS_LIST_ID.test(l.id) && typeof l.uri === "string" && l.uri.length <= NET_LIMITS.uriLength && LIST_URI.test(l.uri), 'must be { id: "adl_\u2026", uri: "https://\u2026" }');
    if (Array.isArray(a.lists) && new Set(a.lists.map((l) => l?.id)).size !== a.lists.length) errors.push(`${path}.lists names a list twice`);
  }
  if (a.dns !== void 0) {
    if (!isObject(a.dns)) errors.push(`${path}.dns must be an object`);
    else {
      checkList(a.dns.names, `${path}.dns.names`, errors, NET_LIMITS.names, validHostName, 'must be a lower-case host name like "vpn.example.com"');
      if (a.dns.dnssec !== void 0 && typeof a.dns.dnssec !== "boolean") errors.push(`${path}.dns.dnssec must be true or false`);
    }
  }
  if (a.webhook !== void 0) {
    if (side === "server") errors.push(`${path}.webhook is only for net.client (devicebasedauth.org asks the webhook during online authorization)`);
    else if (typeof a.webhook !== "string" || !GATE_ID.test(a.webhook)) errors.push(`${path}.webhook must be a webhook gate id like "gate_\u2026"`);
  }
  if (a.cidrs === void 0 && a.lists === void 0 && a.dns === void 0 && a.webhook === void 0) errors.push(`${path} needs at least one of cidrs, lists, dns or webhook`);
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
function checkNetClient(client, context, reasons, online) {
  if (!client) return;
  const network = isObject(context.location?.network) ? context.location.network : {};
  const route = isObject(context.route) && Array.isArray(context.route.relays) ? context.route : null;
  if (client.addresses) checkAddresses(client.addresses, client.addresses.of === "origin" ? route?.origin : network.ip, context, reasons, online);
  if (client.route) {
    const r = client.route;
    if (context.route_error !== void 0 && context.route_error !== null) reasons.push(`route_invalid:${typeof context.route_error === "string" && ROUTE_ERROR.test(context.route_error) ? context.route_error : "malformed"}`);
    else if (!route) reasons.push("route_required");
    else {
      const hops = route.relays.length;
      if (hops < (r.min_hops ?? 1) || hops > (r.max_hops ?? NET_LIMITS.maxHops)) reasons.push("route_invalid:hop_count");
      if (r.require_attested && !(Array.isArray(route.attested) && route.attested.length === hops && route.attested.every((a) => a === true))) reasons.push("route_invalid:relay_not_attested");
      if (!route.relays.every((id) => r.relays.includes(id))) reasons.push("route_relay_not_allowed");
    }
  }
  if (client.latency) {
    const rtt = network.rtt_ms;
    if (typeof rtt !== "number" || !Number.isFinite(rtt) || rtt < 0) reasons.push("rtt_required");
    else if (rtt > client.latency.max_rtt_ms) reasons.push("rtt_exceeded");
  }
}
function checkAddresses(a, address, context, reasons, online) {
  if (typeof address !== "string" || address === "") {
    reasons.push("address_unavailable");
    return;
  }
  const lists = isObject(context.address_lists) ? context.address_lists : {};
  const dns = isObject(context.dns) ? context.dns : {};
  const listOf = (id) => Object.hasOwn(lists, id) && isObject(lists[id]) && Array.isArray(lists[id].cidrs) ? lists[id] : null;
  const answerOf = (name) => Object.hasOwn(dns, name) && isObject(dns[name]) && Array.isArray(dns[name].addrs) ? dns[name] : null;
  const dnsOk = (answer) => answer && (a.dns.dnssec !== true || answer.dnssec === true);
  const allowed = (a.cidrs || []).some((c) => ipInCidr(address, c)) || (a.lists || []).some((l) => listOf(l.id)?.cidrs.some((c) => ipInCidr(address, c))) || (a.dns?.names || []).some((n) => {
    const answer = answerOf(n);
    return dnsOk(answer) && answer.addrs.some((x) => sameIp(address, x));
  });
  if (allowed) return;
  if (a.webhook) {
    if (!context.online) {
      online.address_webhook = a.webhook;
      return;
    }
    const answers = isObject(context.address_webhook) ? context.address_webhook : {};
    if (Object.hasOwn(answers, a.webhook) && answers[a.webhook] === true) return;
  }
  reasons.push("address_not_allowed");
  for (const l of a.lists || []) if (!listOf(l.id)) reasons.push(`address_list_unavailable:${l.id}`);
  for (const n of a.dns?.names || []) {
    const answer = answerOf(n);
    if (!answer) reasons.push(`dns_unresolved:${n}`);
    else if (!dnsOk(answer)) reasons.push(`dns_unvalidated:${n}`);
  }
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
var isObject2 = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function validateOrgRequirements(require2, path, errors) {
  for (const provider of ORG_REQUIRE_KEYS) {
    if (require2[provider] === void 0) continue;
    const spec = ORG_REQUIREMENTS[provider];
    const value = require2[provider];
    const where = `${path}.${provider}`;
    if (!isObject2(value)) {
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
  if (!isObject2(require2)) return [];
  return ORG_REQUIRE_KEYS.filter((p) => isObject2(require2[p])).map((provider) => {
    const spec = ORG_REQUIREMENTS[provider];
    const value = require2[provider];
    return { provider, org: value[spec.org[0]], ...spec.group && value[spec.group[0]] !== void 0 ? { group: value[spec.group[0]] } : {}, ...spec.role && value[spec.role[0]] !== void 0 ? { role: value[spec.role[0]] } : {} };
  });
}
function membershipSatisfies(record, requirement) {
  return isObject2(record) && record.member === true && record.provider === requirement.provider && record.org === requirement.org && (record.group ?? null) === (requirement.group ?? null) && (requirement.role === void 0 || record.role === requirement.role);
}
function checkOrgRequirements(require2, context, reasons, online) {
  const required = orgRequirements(require2);
  if (!required.length) return;
  const c = context.confirmation;
  const now = context.now;
  if (isObject2(c) && c.orgs === true && Number.isSafeInteger(c.iat) && Number.isSafeInteger(c.exp) && now + SKEW >= c.iat && now - SKEW < c.exp) return;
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

// packages/verify/src/grants.js
var DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
var USE_PERIODS = ["minute", "hour", "day", "month", "total"];
var GRANT_KEYS = /* @__PURE__ */ new Set(["actions", "resources", "when", "where", "net", "limits", "require"]);
var WHEN_KEYS = /* @__PURE__ */ new Set(["tz", "windows", "not_before", "not_after"]);
var WINDOW_KEYS = /* @__PURE__ */ new Set(["days", "from", "to"]);
var WHERE_KEYS = /* @__PURE__ */ new Set(["source", "countries", "regions", "areas", "networks"]);
var AREA_KEYS = /* @__PURE__ */ new Set(["lat", "lon", "radius_m"]);
var LIMIT_KEYS = /* @__PURE__ */ new Set(["uses", "spend_usd_per_month", ...MODEL_LIMIT_KEYS]);
var USES_KEYS = /* @__PURE__ */ new Set(["count", "per"]);
var REQUIRE_KEYS = /* @__PURE__ */ new Set(["online", "step_up", "attestation", "verified_boot", "app_ids", "gates", "gates_reuse_s", "confirmation", "subject", "chatgpt_workspace", ...ORG_REQUIRE_KEYS]);
var GATE_ENTRY_KEYS = /* @__PURE__ */ new Set(["any", "timeout_s", "on_timeout", "min_wait_s"]);
var GATE_ID2 = /^gate_[A-Za-z0-9]{8,64}$/;
var CONFIRMATION_SKEW = 60;
var ATTESTATION_LEVELS = { hardware: ["tee", "strongbox", "secure_enclave", "tpm"], strongbox: ["strongbox"] };
var APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/;
var ANDROID_APP_ID = /^android:[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+:[0-9a-f]{64}$/;
var MAX_APP_IDS = 16;
var ACTION = /^[a-z0-9-]{1,32}(?::[a-z0-9_.-]{1,64})*:(?:[a-z0-9_.-]{1,64}|\*)$/;
var TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
var DEVICE_LOCATION_MAX_AGE = 300;
var LIMITS = Object.freeze({ grants: 32, actions: 64, resources: 64, windows: 16, places: 64, networks: 64, resourceLength: 256 });
var isObject3 = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
var minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return typeof tz === "string" && tz.length > 0;
  } catch {
    return false;
  }
}
function distanceMeters(a, b) {
  const rad = (d) => d * Math.PI / 180;
  const R = 63710088e-1;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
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
function checkKeys(value, allowed, path, errors) {
  if (!isObject3(value)) {
    errors.push(`${path} must be an object`);
    return false;
  }
  for (const key of Object.keys(value)) if (!allowed.has(key)) errors.push(`${path}.${key} is not a known constraint`);
  return true;
}
function checkStringList(value, path, errors, max, test, message) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    errors.push(`${path} must be a list of 1\u2013${max} entries`);
    return;
  }
  value.forEach((item, i) => {
    if (typeof item !== "string" || !test(item)) errors.push(`${path}[${i}] ${message}`);
  });
}
function validateGrant(grant, path = "grant") {
  const errors = [];
  if (!checkKeys(grant, GRANT_KEYS, path, errors)) return errors;
  checkStringList(grant.actions, `${path}.actions`, errors, LIMITS.actions, (a) => ACTION.test(a), 'must look like "namespace:verb" or "namespace:*"');
  if (grant.resources !== void 0) checkStringList(grant.resources, `${path}.resources`, errors, LIMITS.resources, (r) => r.length > 0 && r.length <= LIMITS.resourceLength, `must be 1\u2013${LIMITS.resourceLength} characters`);
  if (grant.when !== void 0 && checkKeys(grant.when, WHEN_KEYS, `${path}.when`, errors)) {
    const { tz, windows, not_before: nb, not_after: na } = grant.when;
    if (windows !== void 0) {
      if (!validTimeZone(tz)) errors.push(`${path}.when.tz must be an IANA time zone when windows are given`);
      if (!Array.isArray(windows) || windows.length === 0 || windows.length > LIMITS.windows) errors.push(`${path}.when.windows must be a list of 1\u2013${LIMITS.windows} windows`);
      else windows.forEach((w, i) => {
        const wp = `${path}.when.windows[${i}]`;
        if (!checkKeys(w, WINDOW_KEYS, wp, errors)) return;
        if (w.days !== void 0 && (!Array.isArray(w.days) || w.days.length === 0 || w.days.some((d) => !DAYS.includes(d)))) errors.push(`${wp}.days must list days from ${DAYS.join(", ")}`);
        if (typeof w.from !== "string" || !TIME.test(w.from) || w.from === "24:00") errors.push(`${wp}.from must be HH:MM (00:00\u201323:59)`);
        if (typeof w.to !== "string" || !TIME.test(w.to)) errors.push(`${wp}.to must be HH:MM (00:00\u201324:00)`);
        if (w.from === w.to) errors.push(`${wp} from and to must differ`);
      });
    } else if (tz !== void 0 && !validTimeZone(tz)) errors.push(`${path}.when.tz must be an IANA time zone`);
    for (const [k, v] of [["not_before", nb], ["not_after", na]]) if (v !== void 0 && !Number.isSafeInteger(v)) errors.push(`${path}.when.${k} must be a NumericDate (seconds)`);
    if (Number.isSafeInteger(nb) && Number.isSafeInteger(na) && nb >= na) errors.push(`${path}.when.not_before must be earlier than not_after`);
  }
  if (grant.where !== void 0 && checkKeys(grant.where, WHERE_KEYS, `${path}.where`, errors)) {
    const w = grant.where;
    if (!["network", "device", "both"].includes(w.source)) errors.push(`${path}.where.source must be "network", "device" or "both"`);
    if (w.countries !== void 0) checkStringList(w.countries, `${path}.where.countries`, errors, LIMITS.places, (c) => /^[A-Z]{2}$/.test(c), 'must be an ISO 3166-1 alpha-2 code like "US"');
    if (w.regions !== void 0) checkStringList(w.regions, `${path}.where.regions`, errors, LIMITS.places, (r) => /^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(r), 'must be an ISO 3166-2 code like "US-MO"');
    if (w.areas !== void 0) {
      if (!Array.isArray(w.areas) || w.areas.length === 0 || w.areas.length > LIMITS.places) errors.push(`${path}.where.areas must be a list of 1\u2013${LIMITS.places} areas`);
      else w.areas.forEach((a, i) => {
        const ap = `${path}.where.areas[${i}]`;
        if (!checkKeys(a, AREA_KEYS, ap, errors)) return;
        if (!(Number.isFinite(a.lat) && a.lat >= -90 && a.lat <= 90)) errors.push(`${ap}.lat must be between -90 and 90`);
        if (!(Number.isFinite(a.lon) && a.lon >= -180 && a.lon <= 180)) errors.push(`${ap}.lon must be between -180 and 180`);
        if (!(Number.isFinite(a.radius_m) && a.radius_m >= 10 && a.radius_m <= 20037508)) errors.push(`${ap}.radius_m must be between 10 and 20,037,508`);
      });
    }
    if (w.networks !== void 0) checkStringList(w.networks, `${path}.where.networks`, errors, LIMITS.networks, (n) => !!parseCidr(n), 'must be a CIDR range like "203.0.113.0/24"');
    if (w.countries === void 0 && w.regions === void 0 && w.areas === void 0 && w.networks === void 0) errors.push(`${path}.where needs at least one of countries, regions, areas or networks`);
    if (w.source === "device" && (w.countries || w.regions || w.networks)) errors.push(`${path}.where with source "device" can only use areas (a device reports coordinates, not countries or networks)`);
  }
  if (grant.net !== void 0) errors.push(...netUnknownKeys(grant.net).map((k) => `${path}.${k} is not allowed`), ...validateNet(grant.net, `${path}.net`));
  if (grant.limits !== void 0 && checkKeys(grant.limits, LIMIT_KEYS, `${path}.limits`, errors)) {
    const { uses, spend_usd_per_month: spend } = grant.limits;
    if (uses !== void 0 && checkKeys(uses, USES_KEYS, `${path}.limits.uses`, errors)) {
      if (!Number.isSafeInteger(uses.count) || uses.count < 1 || uses.count > 1e9) errors.push(`${path}.limits.uses.count must be an integer from 1 to 1,000,000,000`);
      if (!USE_PERIODS.includes(uses.per)) errors.push(`${path}.limits.uses.per must be one of ${USE_PERIODS.join(", ")}`);
    }
    if (spend !== void 0 && !(Number.isFinite(spend) && spend >= 0 && spend <= 1e6)) errors.push(`${path}.limits.spend_usd_per_month must be a number from 0 to 1,000,000`);
    validateModelLimits(grant.limits, `${path}.limits`, errors);
  }
  if (grant.require !== void 0 && checkKeys(grant.require, REQUIRE_KEYS, `${path}.require`, errors)) {
    for (const key of ["online", "step_up", "verified_boot"]) if (grant.require[key] !== void 0 && typeof grant.require[key] !== "boolean") errors.push(`${path}.require.${key} must be true or false`);
    if (grant.require.attestation !== void 0 && (typeof grant.require.attestation !== "string" || !Object.hasOwn(ATTESTATION_LEVELS, grant.require.attestation))) errors.push(`${path}.require.attestation must be "hardware" or "strongbox"`);
    const apps = grant.require.app_ids;
    validateGates(grant.require, `${path}.require`, errors);
    validateOrgRequirements(grant.require, `${path}.require`, errors);
    validateWorkspaceRequirement(grant.require, `${path}.require`, errors);
    validateSubjectRequirement(grant.require, `${path}.require`, errors);
    if (grant.require.confirmation !== void 0 && typeof grant.require.confirmation !== "boolean") errors.push(`${path}.require.confirmation must be true or false`);
    if (apps !== void 0 && !(Array.isArray(apps) && apps.length >= 1 && apps.length <= MAX_APP_IDS && apps.every((a) => typeof a === "string" && a.length <= 200 && (APP_ID.test(a) || ANDROID_APP_ID.test(a))))) errors.push(`${path}.require.app_ids must list 1\u2013${MAX_APP_IDS} app ids (Apple TEAMID.bundle.id, or android:<package>:<signing certificate SHA-256, lowercase hex>)`);
  }
  return errors;
}
function validateGates(require2, path, errors) {
  const { gates, gates_reuse_s: reuse } = require2;
  if (gates !== void 0) {
    if (!Array.isArray(gates) || gates.length === 0 || gates.length > GATE_LIMITS.entries) errors.push(`${path}.gates must be a list of 1\u2013${GATE_LIMITS.entries} gate entries`);
    else gates.forEach((entry, i) => {
      const ep = `${path}.gates[${i}]`;
      if (!checkKeys(entry, GATE_ENTRY_KEYS, ep, errors)) return;
      const any = entry.any;
      if (!(Array.isArray(any) && any.length >= 1 && any.length <= GATE_LIMITS.gates && any.every((g) => typeof g === "string" && (g === "owner" || GATE_ID2.test(g))) && new Set(any).size === any.length)) errors.push(`${ep}.any must list 1\u2013${GATE_LIMITS.gates} different gates ("owner" or gate ids like "gate_01JE\u2026")`);
      if (entry.timeout_s !== void 0 && !(Number.isSafeInteger(entry.timeout_s) && entry.timeout_s >= GATE_LIMITS.minTimeout && entry.timeout_s <= GATE_LIMITS.maxWebhookTimeout)) errors.push(`${ep}.timeout_s must be an integer from ${GATE_LIMITS.minTimeout} to ${GATE_LIMITS.maxWebhookTimeout} (over ${GATE_LIMITS.maxTimeout} only for webhook gates)`);
      if (entry.min_wait_s !== void 0 && !(Number.isSafeInteger(entry.min_wait_s) && entry.min_wait_s >= 0 && entry.min_wait_s <= (Number.isSafeInteger(entry.timeout_s) ? entry.timeout_s : GATE_LIMITS.defaultTimeout))) errors.push(`${ep}.min_wait_s must be an integer from 0 to timeout_s`);
      if (entry.on_timeout !== void 0 && entry.on_timeout !== "deny" && entry.on_timeout !== "allow") errors.push(`${ep}.on_timeout must be "deny" or "allow"`);
    });
    if (require2.step_up === true) errors.push(`${path} has both step_up and gates; step_up means gates [{ "any": ["owner"] }], so list "owner" in gates instead`);
  }
  if (reuse !== void 0) {
    if (!(Number.isSafeInteger(reuse) && reuse >= 0 && reuse <= GATE_LIMITS.maxReuse)) errors.push(`${path}.gates_reuse_s must be an integer from 0 to ${GATE_LIMITS.maxReuse}`);
    if (gates === void 0 && require2.step_up !== true) errors.push(`${path}.gates_reuse_s needs gates or step_up`);
  }
}
function grantGates(grant) {
  const require2 = isObject3(grant) ? grant.require : void 0;
  if (Array.isArray(require2?.gates)) return require2.gates.map((e) => ({ any: [...e.any], timeout_s: e.timeout_s ?? GATE_LIMITS.defaultTimeout, on_timeout: e.on_timeout ?? "deny", ...e.min_wait_s ? { min_wait_s: e.min_wait_s } : {} }));
  if (require2?.step_up === true) return STEP_UP_GATES.map((e) => ({ ...e, any: [...e.any] }));
  return null;
}
function gatePolicy(policy) {
  return isObject3(policy) && isObject3(policy.gates) ? policy.gates : null;
}
function validateGrants(grants) {
  if (!Array.isArray(grants) || grants.length === 0 || grants.length > LIMITS.grants) return [`grants must be a list of 1\u2013${LIMITS.grants} grants`];
  return grants.flatMap((grant, i) => validateGrant(grant, `grants[${i}]`));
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
function placeMatches(where, loc, kind) {
  if (kind === "network") {
    if (where.countries?.includes(loc.country)) return true;
    if (where.regions?.includes(loc.region)) return true;
  }
  if (where.areas && Number.isFinite(loc.lat) && Number.isFinite(loc.lon)) {
    const slack = kind === "device" ? Number.isFinite(loc.acc_m) && loc.acc_m >= 0 ? loc.acc_m : Infinity : 0;
    return where.areas.some((area) => distanceMeters(area, loc) + slack <= area.radius_m);
  }
  return false;
}
function checkSource(where, loc, kind, now, reasons) {
  if (!loc) {
    reasons.push(`location_unavailable:${kind}`);
    return;
  }
  if (kind === "device" && !(Number.isFinite(loc.t) && Math.abs(now - loc.t) <= DEVICE_LOCATION_MAX_AGE)) {
    reasons.push("location_stale:device");
    return;
  }
  const places = where.countries || where.regions || where.areas;
  if (places && !placeMatches(where, loc, kind)) reasons.push(`outside_location:${kind}`);
  if (kind === "network" && where.networks && !where.networks.some((n) => ipInCidr(loc.ip, n))) reasons.push("network_not_allowed");
}
function evaluateGrant(grant, context) {
  const reasons = [];
  const online = {};
  const unknown = !isObject3(grant) ? ["grant"] : [
    ...Object.keys(grant).filter((k) => !GRANT_KEYS.has(k)),
    ...isObject3(grant.when) ? Object.keys(grant.when).filter((k) => !WHEN_KEYS.has(k)).map((k) => `when.${k}`) : [],
    ...isObject3(grant.where) ? Object.keys(grant.where).filter((k) => !WHERE_KEYS.has(k)).map((k) => `where.${k}`) : [],
    ...netUnknownKeys(grant.net),
    ...isObject3(grant.limits) ? Object.keys(grant.limits).filter((k) => !LIMIT_KEYS.has(k)).map((k) => `limits.${k}`) : [],
    ...isObject3(grant.require) ? Object.keys(grant.require).filter((k) => !REQUIRE_KEYS.has(k)).map((k) => `require.${k}`) : []
  ];
  if (unknown.length) return { ok: false, reasons: unknown.map((k) => `unknown_constraint:${k}`), online };
  if (validateGrant(grant).length) return { ok: false, reasons: ["invalid_grant"], online };
  const now = context.now;
  if (!grant.actions.some((p) => actionMatches(p, context.action))) reasons.push("action_not_granted");
  if (!(grant.resources || ["*"]).some((p) => resourceMatches(p, context.resource))) reasons.push("resource_not_granted");
  const when = grant.when;
  if (when) {
    if (when.not_before !== void 0 && now < when.not_before) reasons.push("before_not_before");
    if (when.not_after !== void 0 && now >= when.not_after) reasons.push("after_not_after");
    if (when.windows) {
      const local = localTime(now, when.tz);
      if (!when.windows.some((w) => inWindow(w, local))) reasons.push("outside_time_window");
    }
  }
  const where = grant.where;
  if (where) {
    const location2 = context.location || {};
    if (where.source === "network" || where.source === "both") checkSource(where, location2.network, "network", now, reasons);
    if (where.source === "device" || where.source === "both") checkSource(where, location2.device, "device", now, reasons);
  }
  checkNetClient(grant.net?.client, context, reasons, online);
  const attestation = isObject3(context.attestation) ? context.attestation : null;
  const apps = grant.require?.app_ids;
  const android = attestation?.format === "android-key";
  const appTrusted = android ? attestation.verified_boot === "verified" && attestation.device_locked === true : true;
  const appListed = Boolean(attestation) && Array.isArray(apps) && typeof attestation.app_id === "string" && apps.includes(attestation.app_id) && attestation.app_id.startsWith("android:") === android && appTrusted;
  if (grant.require?.attestation !== void 0) {
    const vouchedByApp = attestation?.format === "apple-appattest";
    if (!(attestation && ATTESTATION_LEVELS[grant.require.attestation].includes(attestation.security_level)) || vouchedByApp && !(appListed && attestation.environment === "production")) reasons.push("attestation_required");
  }
  if (apps !== void 0 && !appListed) reasons.push("attested_app_required");
  if (grant.require?.verified_boot && !(attestation && attestation.verified_boot === "verified" && attestation.device_locked === true)) reasons.push("verified_boot_required");
  const policy = gatePolicy(context.policy);
  if (grant.require?.confirmation) {
    const c = context.confirmation;
    if (!isObject3(c) || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || now + CONFIRMATION_SKEW < c.iat) reasons.push("confirmation_required");
    else if (now - CONFIRMATION_SKEW >= c.exp) reasons.push("confirmation_expired");
    else if (c.by_timeout !== false && policy?.fail_open === false) reasons.push("confirmation_by_timeout_refused");
  }
  checkOrgRequirements(grant.require, context, reasons, online);
  checkWorkspaceRequirement(grant.require, context, reasons);
  const gates = grantGates(grant);
  if (policy?.require === true) {
    online.gate_policy = true;
    if (context.online) {
      const kinds = isObject3(context.gate_kinds) ? context.gate_kinds : {};
      const kindOf = (id) => id === "owner" ? "owner" : Object.hasOwn(kinds, id) ? kinds[id] : void 0;
      const accepted = (kind) => typeof kind === "string" && (!Array.isArray(policy.kinds) || policy.kinds.includes(kind));
      if (!(gates && gates.some((entry) => entry.any.every((id) => accepted(kindOf(id)))))) reasons.push("gate_required");
    }
  }
  if (grant.limits?.uses) online.uses = grant.limits.uses;
  if (grant.require?.step_up) online.step_up = true;
  if (gates) {
    online.gates = gates;
    online.gates_reuse_s = grant.require.gates_reuse_s ?? 0;
    if (policy?.fail_open === false) online.fail_open = false;
  }
  if (grant.require?.online) online.required = true;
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
var deepEqual = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject3(value)) return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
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
var iso = (seconds) => new Date(seconds * 1e3).toISOString().replace(".000Z", "Z");
function describeSeconds(seconds) {
  const unit = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (seconds % 86400 === 0) return unit(seconds / 86400, "day");
  if (seconds % 3600 === 0) return unit(seconds / 3600, "hour");
  if (seconds % 60 === 0) return unit(seconds / 60, "minute");
  return unit(seconds, "second");
}
function describeGateEntry(entry) {
  const who = list(entry.any.map((g) => g === "owner" ? "the account owner" : `gate ${g}`));
  const wait = describeSeconds(entry.timeout_s ?? GATE_LIMITS.defaultTimeout);
  const approval = entry.on_timeout === "allow" ? `approved by ${who}, or allowed anyway if nobody answers within ${wait}` : `approved by ${who} within ${wait}`;
  return entry.min_wait_s ? `${approval}, and never before ${describeSeconds(entry.min_wait_s)} have passed` : approval;
}
function describeGrant(grant) {
  if (!isObject3(grant) || !Array.isArray(grant.actions)) return "An invalid grant (it allows nothing).";
  const parts = [`May ${list(grant.actions.map((a) => `"${a}"`))}`];
  const resources = grant.resources || ["*"];
  parts.push(resources.length === 1 && resources[0] === "*" ? "on any resource" : `on ${list(resources.map((r) => r.endsWith("*") ? `resources starting with "${r.slice(0, -1)}"` : `"${r}"`))}`);
  const when = grant.when;
  if (when?.windows) parts.push(`${list(when.windows.map((w) => `${describeDays(w.days)} ${w.from}\u2013${w.to}`))} (${when.tz} time)`);
  if (when?.not_before !== void 0) parts.push(`from ${iso(when.not_before)}`);
  if (when?.not_after !== void 0) parts.push(`until ${iso(when.not_after)}`);
  const where = grant.where;
  if (where) {
    const places = [...where.countries || [], ...where.regions || [], ...(where.areas || []).map((a) => `within ${a.radius_m >= 1e3 ? `${+(a.radius_m / 1e3).toFixed(1)} km` : `${a.radius_m} m`} of ${a.lat},${a.lon}`)];
    const source = { network: "as seen from its network connection", device: "as reported by the device", both: "both as seen from its network and as reported by the device" }[where.source] || "";
    if (places.length) parts.push(`only from ${list(places)} (${source})`);
    if (where.networks) parts.push(`only from network ${list(where.networks)}`);
  }
  if (isObject3(grant.net)) parts.push(...describeNet(grant.net));
  const uses = grant.limits?.uses;
  if (uses) parts.push(uses.per === "total" ? `at most ${uses.count} time${uses.count === 1 ? "" : "s"} in total` : `at most ${uses.count} time${uses.count === 1 ? "" : "s"} per ${uses.per}`);
  if (grant.limits?.spend_usd_per_month !== void 0) parts.push(`spending at most $${grant.limits.spend_usd_per_month.toFixed(2)} per month`);
  parts.push(...describeModelLimits(grant.limits));
  if (grant.require?.attestation === "strongbox") parts.push("only with a key attested to be in a StrongBox secure element");
  else if (grant.require?.attestation === "hardware") parts.push("only with a key attested to be in secure hardware");
  if (Array.isArray(grant.require?.app_ids)) parts.push(`only from the attested app${grant.require.app_ids.length > 1 ? "s" : ""} ${grant.require.app_ids.map(describeAppId).join(", ")}`);
  if (grant.require?.verified_boot) parts.push("only from a device attested to have verified boot and a locked bootloader");
  if (grant.require?.step_up) parts.push("with the owner approving each use");
  if (Array.isArray(grant.require?.gates)) for (const entry of grantGates(grant)) parts.push(describeGateEntry(entry));
  if (grant.require?.gates_reuse_s) parts.push(`one approval covering repeated uses for ${describeSeconds(grant.require.gates_reuse_s)}`);
  if (grant.require?.confirmation) parts.push("only while the device holds a recent confirmation");
  parts.push(...describeOrgRequirements(grant.require));
  parts.push(...describeWorkspaceRequirement(grant.require));
  parts.push(...describeSubjectRequirement(grant.require));
  if (grant.require?.online) parts.push("checked online with devicebasedauth.org every time");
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
    if (!isPlainObject(grant) || typeof grant.audience !== "string" || !Array.isArray(grant.actions)) return { code: "forbidden_action" };
    if (Object.keys(grant).some((key) => !GRANT_FIELDS.has(key))) return { code: "forbidden_action" };
    if (grant.actions.length < 1 || grant.actions.length > LIMITS2.actions) return { code: "limit_exceeded" };
    if (grant.resources !== void 0 && (!Array.isArray(grant.resources) || grant.resources.length > LIMITS2.resources)) return { code: "limit_exceeded" };
    if (!grant.actions.every((a) => typeof a === "string")) return { code: "forbidden_action" };
    if (!circleGrant(grant, selfAudience) && (grant.audience === selfAudience || grant.actions.some(forbiddenAction))) return { code: "forbidden_action" };
    if (!isPlainObject(grant.limits) || grant.limits.spend_usd_per_month === void 0) return { code: "forbidden_action" };
    const issued = { actions: [...grant.actions], ...grant.resources ? { resources: [...grant.resources] } : {}, limits: { ...grant.limits } };
    if (validateGrants([issued]).length) return { code: "forbidden_action" };
    if (!aud.includes(grant.audience)) aud.push(grant.audience);
    grants.push(issued);
  }
  if (aud.length > 8) return { code: "limit_exceeded" };
  return { aud, grants };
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
function checkRequest(message, { payload, development = false, selfOrigin, selfAudience = "devicebasedauth.org" }) {
  const method = typeof message.method === "string" ? message.method.toUpperCase() : "";
  if (!METHODS.includes(method)) return { code: "forbidden_destination" };
  let url;
  try {
    url = new URL(message.url);
  } catch {
    return { code: "forbidden_destination" };
  }
  if (typeof message.url !== "string" || url.username || url.password) return { code: "forbidden_destination" };
  if (url.origin === selfOrigin) {
    const gate = /^\/api\/v1\/circles\/(gate_[A-Za-z0-9]{8,64})\/policy$/.exec(url.pathname)?.[1];
    if (!gate || url.href !== `${selfOrigin}/api/v1/circles/${gate}/policy` || message.url !== url.href || method !== "GET" || message.body !== void 0 || message.stream === true || !payload?.aud?.includes(selfAudience) || !payload.grants?.some((g) => circleGrant({ ...g, audience: selfAudience }, selfAudience) && g.resources[0] === gate) || message.headers !== void 0 && (!isPlainObject(message.headers) || Object.entries(message.headers).some(([k, v]) => k.toLowerCase() !== "accept" || v !== "application/json"))) return { code: "forbidden_destination" };
    return { url: url.href, method, headers: { Accept: "application/json" }, body: void 0 };
  }
  const allowed = (payload?.aud || []).filter((name) => name !== selfAudience && (development || !isLoopbackAudience(name))).map(audienceOrigin);
  if (!allowed.includes(url.origin) || !(url.protocol === "https:" || development && url.protocol === "http:")) return { code: "forbidden_destination" };
  const headers = {};
  if (message.headers !== void 0) {
    if (!isPlainObject(message.headers)) return { code: "forbidden_header" };
    const entries = Object.entries(message.headers);
    if (entries.length > LIMITS2.headers) return { code: "limit_exceeded" };
    for (const [name, value] of entries) {
      if (!REQUEST_HEADERS.includes(name.toLowerCase()) || typeof value !== "string" || /[\r\n\0]/.test(value) || value.length > 1024) return { code: "forbidden_header" };
      headers[name] = value;
    }
  }
  const size = bodyBytes(message.body);
  if (size < 0) return { code: "forbidden_destination" };
  if (size > LIMITS2.requestBody) return { code: "limit_exceeded" };
  if (size > 0 && method === "GET") return { code: "forbidden_destination" };
  return { url: url.href, method, headers, body: size > 0 ? message.body : void 0 };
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
    const enrolled = next.enroll({ aud: wanted.aud, grants: wanted.grants, ...wanted.manifest ? { manifest: wanted.manifest } : {}, device: { name: this.label, kind: "browser" } }, {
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
    let gated = false;
    const onPending = () => {
      if (gated) return;
      gated = true;
      this.state = "gate_pending";
      this.post(this.statusMessage());
      this.show("gate", { origin: this.embedder.origin });
    };
    const endGate = () => {
      if (!gated) return;
      gated = false;
      if (this.state === "gate_pending") this.state = "active";
      this.hide();
      this.post(this.statusMessage());
    };
    try {
      if (this.dba.payload?.confirm && !this.dba.confirmation) {
        try {
          await this.dba.confirm({ onPending });
        } catch (error) {
          endGate();
          return this.error(error?.code === "gate_denied" ? "gate_denied" : error?.code === "confirmation_timeout" ? "gate_timeout" : "network_error", id);
        }
      }
      const init = { method: checked.method, headers: checked.headers, body: checked.body, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal };
      const response = await this.dba.fetchWithGates(checked.url, init, durable ? { timeoutMs: 0 } : { onPending });
      if (durable && response.status === 403) {
        const body = await response.clone().json().catch(() => null);
        if (body?.code === "gate_pending" && typeof body.gate_request?.id === "string" && GATE_REQUEST.test(body.gate_request.id)) {
          await response.body?.cancel().catch(() => {
          });
          return this.pending(id, body.gate_request, checked, digest, record);
        }
        if (record) await this.dropGate(record.gate_request);
        if (body?.code === "gate_denied" || body?.code === "step_up_denied") {
          await response.body?.cancel().catch(() => {
          });
          return this.error("gate_denied", id);
        }
      }
      if (gated && response.status === 403) {
        const code = (await response.clone().json().catch(() => null))?.code;
        if (code === "gate_pending") {
          endGate();
          await response.body?.cancel().catch(() => {
          });
          return this.error("gate_timeout", id);
        }
        if (code === "gate_denied" || code === "step_up_denied") {
          endGate();
          await response.body?.cancel().catch(() => {
          });
          return this.error("gate_denied", id);
        }
      }
      endGate();
      if (record) await this.dropGate(record.gate_request);
      const head = { type: "head", id, status: response.status, headers: filterResponseHeaders(response.headers) };
      const reader = response.body?.getReader();
      if (streaming) {
        this.post(head);
        if (reader) await pump(reader, async (bytes) => {
          if (controller.signal.aborted) throw new DOMException("aborted", "AbortError");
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
      if (controller.signal.aborted) throw new DOMException("aborted", "AbortError");
      this.post({ type: "end", id });
    } catch (error) {
      endGate();
      if (controller.signal.aborted || error?.name === "AbortError") {
        if (told) this.error("aborted", id);
      } else this.error(error?.code === "no_credential" ? "not_connected" : "network_error", id);
    } finally {
      this.open.delete(id);
    }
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

// packages/verify/src/credential.js
var PROOF_TYP = "dpop+jwt";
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
var DBA = class {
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
   * once, up to 3 times.
   * @returns {Promise<boolean|'timed'>}
   */
  async nonceChallenge(url, response) {
    const origin = new URL(url, location.href).origin;
    const header = response.headers.get("DPoP-Nonce");
    if (response.status !== 401) {
      if (header) this.nonces.set(origin, header);
      return false;
    }
    const body = await response.clone().json().catch(() => null);
    const asked = body?.code === "use_dpop_nonce" || body?.error === "use_dpop_nonce" || /error="use_dpop_nonce"/.test(response.headers.get("WWW-Authenticate") || "");
    const nonce = header || (typeof body?.dpop_nonce === "string" ? body.dpop_nonce : null);
    if (!asked || !nonce || nonce === this.nonces.get(origin)) return false;
    this.nonces.set(origin, nonce);
    return Number.isSafeInteger(body?.rtt?.samples_left) ? "timed" : true;
  }
  /**
   * Send again while the response is a nonce challenge (see nonceChallenge). A timed nonce is
   * used once: kept, it would time the next request from this one.
   */
  async answerNonces(url, response, send) {
    let timed = false;
    for (let tries = 0; ; tries++) {
      const asked = await this.nonceChallenge(url, response);
      timed ||= asked === "timed";
      if (!asked || tries >= (asked === "timed" ? 5 : 1)) {
        if (timed) this.nonces.delete(new URL(url, location.href).origin);
        return response;
      }
      response = await send();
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
    const send = async () => fetch(url, { method, headers: { ...body ? { "Content-Type": "application/json" } : {}, ...auth ? await this.headers(method, url, { confirm }) : {} }, body: body ? JSON.stringify(body) : void 0 });
    let response = await send();
    if (auth) response = await this.answerNonces(url, response, send);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new DBAError(data.error || `HTTP ${response.status}`, data.code || "http_error", { status: response.status, details: data });
    return data;
  }
  /**
   * Ask the account owner to approve this device. Opens the approval page in a popup (call from a
   * click handler so it is not blocked) and resolves with the credential.
   * @param {object} request { aud: string[], grants: object[], device?: {name, kind}, lifetime_seconds? }
   * @param {object} [options] { popup: true, onApprovalUrl(url), timeoutMs, enrollmentToken }
   *   timeoutMs sets both the server approval window and local wait (default 15 minutes, up to 96 hours).
   *   enrollmentToken: a dbae_… token the owner created (kiosks, fleets); the credential is issued
   *   at once without a popup, and aud/grants may be left out to take the token's.
   */
  async enroll(request, { popup = true, onApprovalUrl, timeoutMs = 15 * 6e4, enrollmentToken } = {}) {
    if ((request?.grants || []).some((g) => g?.net?.server?.addresses || g?.net?.server?.route)) throw new DBAError("A browser cannot check server addresses or relays (net.server.addresses, net.server.route); enroll this device without them", "server_rules_unenforceable");
    const approval_timeout_seconds = approvalSeconds(timeoutMs);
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
  /** An enrollment request (dba-enroll+jwt) signed by this slot's key. */
  async enrollmentRequest(request = {}) {
    const { privateKey, publicJwk: publicJwk2 } = await this.key();
    const device = { name: defaultDeviceName(), kind: "browser", ...request.device, key_protection: "webcrypto-nonextractable" };
    return signJws({ typ: "dba-enroll+jwt", jwk: publicJwk2 }, { iat: Math.floor(Date.now() / 1e3), ...request.aud ? { aud: request.aud } : {}, ...request.grants ? { grants: request.grants } : {}, ...request.manifest ? { manifest: request.manifest, requested_by: location.origin } : {}, device, ...request.lifetime_seconds ? { lifetime_seconds: request.lifetime_seconds } : {}, return_origin: location.origin }, privateKey);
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
      for (const [k, v] of Object.entries(await this.headers(request.method, request.url, init.dba || {}))) headers.set(k, v);
      return fetch(new Request(request, { headers }));
    };
    return this.answerNonces(original.url, await send(), send);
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
    return signJws({ typ: "dba-enroll+jwt", jwk: publicJwk2 }, { iat: Math.floor(Date.now() / 1e3), aud: request.aud, grants: request.grants, ...request.manifest ? { manifest: request.manifest } : {}, device, requested_by: this.requestedBy, return_origin: location.origin }, privateKey);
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
var RELEASE = "1.6";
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
