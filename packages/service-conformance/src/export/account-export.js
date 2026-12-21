// The account export (spec/account-export.md): who may call it, its price, its whole and paged
// sections, the cursor, and that it carries no secrets.
import { check, checkError, describe } from '../context.js';
import { newDevice, enrollAndApprove, deviceCall } from '../device.js';

const FORMAT = 'dba-account-export/1';
const WHOLE = ['settings', 'gates', 'api_keys', 'enrollment_tokens', 'links', 'identities', 'trust_policies', 'address_lists', 'assertion_issuers', 'memberships', 'oauth_clients', 'agent_keys', 'push_subscriptions', 'audiences'];
const PAGED = ['credentials', 'devices', 'audit', 'ledger'];
/** Records per paged section on one page (spec/account-export.md). */
const PAGE = 200;

const credentialBody = async () => ({ public_jwk: (await newDevice()).publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:credentials:read'] }], device: { name: 'Conformance export' } });

const balanceOf = async (ctx, owner) => (await ctx.call('GET', '/api/v1/account', { auth: owner.authorization })).body.balance_microdollars;

/** A record without the per-call charge, for comparing what two calls answer. */
const plain = value => { const { cost_microdollars: _cost, balance_microdollars: _balance, ...rest } = value; return rest; };

/** Every item of a cursor-paged list. */
async function listAll(ctx, owner, path) {
  const items = []; let cursor = null; let pages = 0;
  do {
    const page = await ctx.call('GET', cursor ? `${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : path, { auth: owner.authorization });
    check(page.status === 200 && Array.isArray(page.body.items), `GET ${path}: ${describe(page)}`);
    items.push(...page.body.items); cursor = page.body.next_cursor; pages++;
  } while (cursor && pages < 50);
  return items;
}

/** Follow an export from its first page to the last, checking each page's charge. */
async function exportAll(ctx, owner, price) {
  const pages = []; let cursor = null;
  do {
    const before = await balanceOf(ctx, owner);
    const page = await ctx.call('GET', cursor ? `/api/v1/export?cursor=${encodeURIComponent(cursor)}` : '/api/v1/export', { auth: owner.authorization });
    check(page.status === 200, `GET /api/v1/export (page ${pages.length + 1}): ${describe(page)}`);
    check(page.body.format === FORMAT, `page ${pages.length + 1}: format must be ${FORMAT}, got ${JSON.stringify(page.body.format)}`);
    check(page.body.cost_microdollars === price, `page ${pages.length + 1} charged ${page.body.cost_microdollars} µ$; the export price is ${price} µ$`);
    check(await balanceOf(ctx, owner) === before - price, `page ${pages.length + 1}: the balance did not fall by exactly the price`);
    check('next_cursor' in page.body && (page.body.next_cursor === null || typeof page.body.next_cursor === 'string'), `page ${pages.length + 1}: next_cursor must be present, a string or null`);
    check((page.body.first_page === true) === (pages.length === 0), `page ${pages.length + 1}: first_page must be true on the first page only`);
    pages.push(page.body); cursor = page.body.next_cursor;
  } while (cursor && pages.length < 20);
  check(!cursor, 'the export did not end within 20 pages');
  return pages;
}

/** Fund the owner and make them an account:read API key; its answer. */
async function fundedKey(ctx, owner) {
  await ctx.fund(owner, 1_000_000);
  const key = await ctx.call('POST', '/api/v1/keys', { auth: owner.authorization, body: { name: 'conformance export', scopes: ['account:read'] } });
  check(key.status === 200 && typeof key.body.secret === 'string', `POST /api/v1/keys: ${describe(key)}`);
  return key;
}

/** The first page has the whole sections, the same as the API lists them for the owner; later pages repeat none. */
async function checkWholeSections(ctx, owner, pages, key) {
  const [first] = pages;
  check(typeof first.account === 'string' && first.account, 'the first page needs the account id');
  check(typeof first.exported_at === 'string' && new Date(first.exported_at).toISOString() === first.exported_at, `exported_at must be an ISO 8601 time, got ${JSON.stringify(first.exported_at)}`);
  check(first.settings && typeof first.settings === 'object' && !Array.isArray(first.settings), 'the first page needs settings, an object');
  for (const section of WHOLE.slice(1)) check(Array.isArray(first[section]), `the first page needs ${section}, a list`);
  for (const [i, page] of pages.slice(1).entries()) for (const section of WHOLE) check(!(section in page), `page ${i + 2} repeats the whole section ${section}`);
  // Whole sections are the lists the API gives the owner.
  const settings = await ctx.call('GET', '/api/v1/account/settings', { auth: owner.authorization });
  check(JSON.stringify(plain(first.settings)) === JSON.stringify(plain(settings.body)), 'settings differs from GET /api/v1/account/settings');
  for (const [section, path] of [['gates', '/api/v1/gates'], ['api_keys', '/api/v1/keys']]) {
    const items = await listAll(ctx, owner, path);
    check(JSON.stringify(first[section]) === JSON.stringify(items), `${section} differs from GET ${path}`);
  }
  check(first.api_keys.some(item => item.id === key.body.id), 'api_keys lacks the key just made');
}

/** A paged section, followed to the end, has each record once and the same records as the API's list. */
async function checkPagedRecords(ctx, owner, { records, id, what, section, path }) {
  const ids = records.map(item => item[id]);
  check(new Set(ids).size === ids.length, `a ${what} came on two pages`);
  const listed = (await listAll(ctx, owner, path)).map(item => item[id]);
  check(JSON.stringify([...ids].sort()) === JSON.stringify([...listed].sort()), `${section} has ${ids.length} records; GET ${path} lists ${listed.length}`);
}

export const cases = [
  {
    id: 'export.access', spec: 'spec/account-export.md (Calling it)',
    title: 'The export is the owner\'s: an API key and a device without the dashboard grant get 403 insufficient_scope',
    async run(ctx) {
      const owner = await ctx.owner('exportaccess');
      const key = await fundedKey(ctx, owner);
      checkError(await ctx.call('GET', '/api/v1/export', { auth: `ApiKey ${key.body.secret}` }), 403, 'insufficient_scope', 'GET /api/v1/export with an account:read API key');
      const device = await newDevice();
      await enrollAndApprove(ctx, owner, device, { grants: [{ actions: ['dba:credentials:read'] }] });
      checkError(await deviceCall(ctx, device, 'GET', '/api/v1/export'), 403, 'insufficient_scope', 'GET /api/v1/export from a device with only dba:credentials:read');
    }
  },
  {
    id: 'export.price', spec: 'spec/account-export.md (Calling it); spec/conventions.md (dry runs)',
    title: 'Each export page is quoted and charged the export price; a balance that cannot cover it gets 402',
    async run(ctx) {
      const broke = await ctx.owner('exportbroke');
      const refused = await ctx.call('GET', '/api/v1/export', { auth: broke.authorization });
      checkError(refused, 402, 'insufficient_balance', 'GET /api/v1/export with no money');
      const owner = await ctx.owner('exportprice');
      await ctx.fund(owner, 100_000);
      const listed = (await ctx.call('GET', '/api/v1/prices')).body.skus?.export;
      check(listed && Number.isSafeInteger(listed.price_microdollars), 'GET /api/v1/prices lists no export price');
      const before = await balanceOf(ctx, owner);
      const quote = await ctx.call('GET', '/api/v1/export?dry_run=1', { auth: owner.authorization });
      check(quote.status === 200 && quote.body.dry_run === true && quote.body.operation === 'export', `GET /api/v1/export?dry_run=1: ${describe(quote)}`);
      check(quote.body.price_microdollars === listed.price_microdollars, `the quote (${quote.body.price_microdollars} µ$) differs from the listed price (${listed.price_microdollars} µ$)`);
      check(quote.body.format === undefined && quote.body.settings === undefined, 'a dry run must not export anything');
      check(await balanceOf(ctx, owner) === before, 'the dry run changed the balance');
      await exportAll(ctx, owner, listed.price_microdollars);
    }
  },
  {
    id: 'export.pages', spec: 'spec/account-export.md (A page, What it leaves out)',
    title: 'The first page has every whole section as the API lists it; the paged sections, followed to the end, give every record once and no secrets',
    async run(ctx) {
      const owner = await ctx.owner('exportpages');
      const key = await fundedKey(ctx, owner);
      // One more credential than fits on a page, so every paged section needs a second page.
      const issued = [];
      for (let i = 0; i <= PAGE; i++) {
        const made = await ctx.call('POST', '/api/v1/credentials', { auth: owner.authorization, body: await credentialBody() });
        check(made.status === 200 && typeof made.body.credential === 'string', `POST /api/v1/credentials (${i + 1}): ${describe(made)}`);
        issued.push(made.body);
      }
      const price = (await ctx.call('GET', '/api/v1/prices')).body.skus.export.price_microdollars;
      const pages = await exportAll(ctx, owner, price);
      check(pages.length >= 2, `${PAGE + 1} credentials must take more than one page; the export had ${pages.length}`);
      await checkWholeSections(ctx, owner, pages, key);
      // Paged sections, concatenated, give every record once.
      const all = Object.fromEntries(PAGED.map(section => [section, pages.flatMap(page => page[section] ?? [])]));
      for (const [i, page] of pages.entries()) for (const section of PAGED) check(!(section in page) || (Array.isArray(page[section]) && page[section].length <= PAGE), `page ${i + 1}: ${section} must be a list of at most ${PAGE}`);
      await checkPagedRecords(ctx, owner, { records: all.credentials, id: 'cid', what: 'credential', section: 'credentials', path: '/api/v1/credentials' });
      await checkPagedRecords(ctx, owner, { records: all.devices, id: 'id', what: 'device', section: 'devices', path: '/api/v1/devices' });
      for (const section of ['audit', 'ledger']) {
        const keys = all[section].map(item => JSON.stringify(item));
        check(new Set(keys).size === keys.length, `a ${section} record came on two pages`);
      }
      const audited = new Set(all.audit.filter(item => item.type === 'credential.issued').map(item => item.cid));
      for (const made of issued) check(audited.has(made.cid), `audit lacks credential.issued for ${made.cid}`);
      check(all.ledger.filter(item => item.kind === 'export').length >= pages.length - 1, 'ledger lacks the export charges');
      // No secrets, and not the signed credentials themselves.
      const text = JSON.stringify(pages);
      check(!text.includes(key.body.secret), 'the export contains an API key secret');
      check(!issued.some(made => text.includes(made.credential)), 'the export contains a signed credential');
    }
  },
  {
    id: 'export.cursor', spec: 'spec/account-export.md (Calling it)',
    title: 'An unknown export cursor is a 400 invalid_cursor',
    async run(ctx) {
      const owner = await ctx.owner('exportcursor');
      await ctx.fund(owner, 100_000);
      checkError(await ctx.call('GET', '/api/v1/export?cursor=conformance-not-a-cursor', { auth: owner.authorization }), 400, 'invalid_cursor', 'GET /api/v1/export with an unknown cursor');
    }
  }
];
