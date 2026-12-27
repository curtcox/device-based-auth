/** The Account page's copy of everything the account holds (GET /api/v1/export, spec/account-export.md). */
import { api } from './api.js';
import { h, money, notice, num } from './html.js';
import { state, busy, errorBox, refreshStrip, reveal } from './dashboard.js';
import { withHelp } from './help.js';
import { download, stamp } from './download.js';

/** The pages of one export as one document: what the first page alone has, and each paged section whole. */
function joinExport(pages) {
  const joined = { ...pages[0], next_cursor: null, cost_microdollars: pages.reduce((sum, page) => sum + page.cost_microdollars, 0) };
  for (const page of pages.slice(1)) {
    for (const [section, records] of Object.entries(page)) if (Array.isArray(records)) joined[section] = [...(joined[section] ?? []), ...records];
  }
  return joined;
}

/** The button that reads the export page by page. Pages already paid for are kept, so trying again goes on from there. */
export function exportSection() {
  const out = h('div', { id: 'export-result', 'aria-live': 'polite' });
  const button = h('button', { type: 'button', class: 'secondary' }, 'Download my data');
  const box = h('div', {}, h('div', { class: 'actions' }, withHelp(button,
    `Reads your account and saves it as one JSON file. Charges ${money(state.config.prices.export)} for each page read; a page holds up to 200 devices, 200 credentials, 200 audit entries and 200 charges, so most accounts need a few.`)), out);
  let pages = [];
  const read = async () => {
    do {
      const cursor = pages.at(-1)?.next_cursor;
      pages.push(await api(`/api/v1/export${cursor ? `?${new URLSearchParams({ cursor })}` : ''}`));
      reveal(out, h('p', { class: 'muted' }, `Read ${num(pages.length)} ${pages.length === 1 ? 'page' : 'pages'}…`));
    } while (pages.at(-1).next_cursor);
  };
  button.addEventListener('click', () => busy(box, async () => {
    try {
      await read();
      const whole = joinExport(pages);
      download(`devicebasedauth-export-${stamp()}.json`, 'application/json', JSON.stringify(whole, null, 2));
      reveal(out, notice('success', `Saved ${num(pages.length)} ${pages.length === 1 ? 'page' : 'pages'} for ${money(whole.cost_microdollars)}.`));
      pages = [];
    } catch (error) {
      reveal(out, pages.length ? h('p', {}, `${num(pages.length)} ${pages.length === 1 ? 'page was' : 'pages were'} read before this. Press the button again to go on from there; those pages are not charged twice.`) : null, errorBox(error));
    }
    await refreshStrip();
  }));
  return [
    h('p', { class: 'muted' }, 'A copy of what devicebasedauth.org keeps for your account: settings, devices, credentials, gates, links, sites, the audit trail and your charges. It holds no secrets: keys, codes and seeds are shown only when they are made. ', h('a', { href: 'https://github.com/curtcox/device-based-auth/blob/main/spec/account-export.md' }, 'The format')),
    box
  ];
}
