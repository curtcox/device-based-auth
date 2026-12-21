/**
 * The part of the consent page for an app that asks to register and change sites
 * (audiences:write): the owner names the sites, and what it may spend on them in a month. Naming
 * none leaves that permission out (src/api/mcp-oauth.js, namedAudiences).
 */
import { api } from './api.js';
import { h } from './html.js';
import { labeled, checkLabel } from './help.js';

const NAME = /^[a-z0-9.-]+\.[a-z0-9-]+$/;

/**
 * @param {{ client_name: string, connector?: object }} client the app, as GET /oauth/client describes it
 * @param {string[]} scopes what it asks for
 * @returns {Promise<{ el: HTMLElement|null, read: () => { audiences?: string[], audience_limit_usd?: number|null } }>}
 *   nothing to show or send unless it asks to change sites; `read` throws, with the field focused, when a value cannot be used
 */
export async function sitePicker({ client_name: app, connector }, scopes) {
  if (connector || !scopes.includes('audiences:write')) return { el: null, read: () => ({}) };
  // Without the list (a sign-in that may not read it) the sites can still be typed.
  const mine = await api('/api/v1/audiences?mine=1').then(r => r.items.map(a => a.name), () => []);
  const boxes = mine.map(name => h('input', { type: 'checkbox', name: 'site', value: name }));
  const other = h('input', { type: 'text', name: 'other-sites', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'staging.example.com' });
  const limit = h('input', { type: 'number', name: 'site-limit', min: '0', max: '1000000', step: '0.01', inputmode: 'decimal', placeholder: 'No limit' });
  const refuse = (input, message) => { input.focus(); throw new Error(message); };
  const read = () => {
    const typed = other.value.toLowerCase().split(/[\s,]+/).filter(Boolean);
    const wrong = typed.find(name => !NAME.test(name));
    if (wrong) refuse(other, `“${wrong}” is not a site name. Use its domain only, such as staging.example.com.`);
    if (!limit.checkValidity()) refuse(limit, 'The monthly limit on site changes must be dollars and cents, or blank for no limit.');
    return { audiences: [...new Set([...boxes.filter(b => b.checked).map(b => b.value), ...typed])], audience_limit_usd: limit.value === '' ? null : Number(limit.value) };
  };
  const el = h('div', { id: 'site-picker', class: 'stack' },
    h('h3', {}, 'Sites it may change'),
    h('p', { class: 'small', id: 'site-picker-none' }, `${app} may register or change only the sites you name here. Name none and it gets the other permissions above, but can change no site.`),
    boxes.map(box => checkLabel(box, [' ', h('strong', {}, box.value)], `Lets ${app} change how ${box.value} is registered: its actions, return addresses and webhook.`)),
    labeled(mine.length ? 'Other sites' : 'Sites', other, 'Domains to let it register, separated by spaces, such as a staging site you have not registered yet. It still has to prove you control each one.'),
    labeled('Monthly limit on site changes ($)', limit, 'The most it may spend from your balance on registering and changing these sites in a calendar month (UTC). Blank means only your balance stops it.'));
  return { el, read };
}
