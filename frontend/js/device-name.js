/** What a new device is called on its account until someone gives it a better name. */

const KINDS = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Macintosh/, 'Mac'], [/Windows/, 'Windows'], [/Linux/, 'Linux']];
const BROWSERS = [[/Edg/, 'Edge'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']];
const first = (list, ua, otherwise) => list.find(([pattern]) => pattern.test(ua))?.[1] ?? otherwise;

/** "iPhone (Safari)", from what the browser says about itself. */
export function deviceName() {
  const ua = navigator.userAgent;
  // An iPad asks for desktop pages as a Mac; no Mac has a touch screen.
  const kind = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1 ? 'iPad' : first(KINDS, ua, 'Device');
  const browser = matchMedia('(display-mode: standalone)').matches ? 'installed app' : first(BROWSERS, ua, 'browser');
  return `${kind} (${browser})`;
}

/** `name`, or "name 2" and so on when `taken` has it: two phones of one kind are told apart. */
export function distinctName(name, taken) {
  const has = new Set(taken);
  let result = name;
  for (let n = 2; has.has(result); n++) result = `${name} ${n}`;
  return result;
}
