// @vitest-environment jsdom
// The approval form's own settings: periodic confirmation, and an app's budgets.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, openPage, type } from '../../test-utils/page.js';

afterEach(closePage);

const GATES = [{ id: 'gate_key', kind: 'webauthn', label: 'Key' }, { id: 'gate_code', kind: 'totp', label: 'Codes' }, { id: 'gate_new', kind: 'dba-device', label: 'Phone', state: 'pending' }];
const shown = selector => document.querySelector(selector);

/** Put sections in a form, as the approval page does. */
function inForm(...sections) {
  const form = document.createElement('form');
  form.append(...sections);
  shown('#main').replaceChildren(form);
  return form;
}

describe('periodic confirmation', () => {
  async function start({ proposal, gates = { items: GATES }, wait = true } = {}) {
    openPage({ at: '/approve.html', answers: { 'GET /api/v1/gates': gates } });
    const { confirmSection, readConfirm } = await import('./approve-confirm.js');
    const form = inForm(confirmSection(proposal, 'https://app.example'));
    if (wait) await vi.waitFor(() => expect(shown('#confirm-gate').disabled).toBe(false));
    return { form, read: () => readConfirm(form) };
  }

  it('asks for nothing unless ticked', async () => {
    const { read } = await start();
    expect(read()).toBeNull();
    type('#confirm-on', true);
    expect(read()).toEqual({ gates: [{ any: ['gate_key'], timeout_s: 300, on_timeout: 'deny' }], every_s: 86400 });
  });

  it('never drops a ticked requirement because the gates are not there', async () => {
    const { read } = await start({ gates: new Promise(() => {}), wait: false });
    type('#confirm-on', true);
    expect(read).toThrow('your gates have not loaded');
  });

  it('keeps the times within what a credential may say', async () => {
    const { read } = await start();
    type('#confirm-on', true);
    type('[name=confirm_every]', '900'); type('[name=confirm_timeout]', '0');
    expect(read()).toMatchObject({ every_s: 168 * 3600, gates: [{ timeout_s: 300 }] });
    type('[name=confirm_every]', '-3'); type('[name=confirm_timeout]', '99');
    expect(read()).toMatchObject({ every_s: 3600, gates: [{ timeout_s: 3600 }] });
  });

  it('fills in what the request proposes, with the owner’s gate of that kind', async () => {
    const { read } = await start({ proposal: { gates: ['totp'], every_s: 7200, timeout_s: 120, on_timeout: 'allow' } });
    expect(read()).toEqual({ gates: [{ any: ['gate_code'], timeout_s: 120, on_timeout: 'allow' }], every_s: 7200 });
    expect(shown('#confirm-proposed').textContent).toContain('https://app.example wants it confirmed every 2 hours');
    expect(shown('#confirm-unmet')).toBeNull();
  });

  it('says when the owner has no gate of the proposed kind, one still starting included', async () => {
    await start({ proposal: { gates: ['dba-device'] } });
    expect(shown('#confirm-unmet').textContent).toContain('You have no gate of the kind it asks for (dba-device)');
    expect([...shown('#confirm-gate').options].map(o => o.value)).toEqual(['gate_key', 'gate_code']);
  });
});

describe('an app’s budgets', () => {
  const info = {
    app: { origin: 'https://app.example' }, joined_read_price_microdollars: 10, budget_check_price_microdollars: 10, budget_check_interval_seconds: 86400,
    grants: [{ actions: ['paste:create'], limits: { spend_usd_per_month: 5 } }, { actions: ['job:run'] }],
    manifest: { name: 'App', purpose: 'Tests', budget_usd_per_month: 8, grants: [{ aud: 'hashbin.org', actions: ['paste:create'], budget_usd_per_month: 5 }, { aud: 'cronly.org', actions: ['job:run'], budget_usd_per_month: 4 }] }
  };
  async function start() {
    openPage({ at: '/approve.html' });
    const { appApproval, readAppApproval } = await import('./approve-app.js');
    const confirm = Object.assign(document.createElement('input'), { type: 'checkbox', name: 'confirm_on' });
    const form = inForm(appApproval(info), confirm);
    return { appApproval, read: grants => readAppApproval(form, info, grants), other: readAppApproval };
  }

  it('has none for a device that is no app', async () => {
    const { appApproval, other } = await start();
    expect(appApproval({ grants: [] })).toBeNull();
    expect(other(null, { grants: [] })).toEqual({});
  });

  it('puts each site’s budget in that site’s grant', async () => {
    const { read } = await start();
    type('[name=app_site_budget_0]', '2.5'); type('[name=app_budget]', '6'); type('[name=app_budget_interval]', '3600');
    expect(read()).toEqual({
      grants: [{ actions: ['paste:create'], limits: { spend_usd_per_month: 2.5 } }, { actions: ['job:run'], limits: { spend_usd_per_month: 4 } }],
      budget_usd_per_month: 6, app_budget_action: 'revoke', app_budget_interval_seconds: 3600
    });
    // The request itself is not changed: a second reading starts from it again.
    expect(info.grants[1]).toEqual({ actions: ['job:run'] });
  });

  it('never raises a limit the owner wrote lower in the grants', async () => {
    const { read } = await start();
    expect(read([{ actions: ['paste:create'], limits: { spend_usd_per_month: 1 } }]).grants[0].limits).toEqual({ spend_usd_per_month: 1 });
  });

  it('pauses only with a gate to confirm it again', async () => {
    const { read } = await start();
    type('[name=app_budget_action]', 'unconfirm');
    expect(() => read()).toThrow('Choose a confirmation gate below');
    type('[name=confirm_on]', true);
    expect(read().app_budget_action).toBe('unconfirm');
  });
});
