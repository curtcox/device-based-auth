// An identity gate in real browsers (^mp-identity-gate): made and joined on My circle, then answered by a browser whose own key signs that it checked.
import { test, expect } from './test.js';
import { anotherBrowser, asLocal, enrollViaApi, fund, makeDevice, separateVisitors, signIn, uniqueName } from './helpers.js';
import { expectHelp } from './help-check.js';
import { createProof } from '../../packages/verify/src/index.js';

separateVisitors();

/** Ask, as hashbin.org would, whether a device of `owner` may delete something: `gate` has to confirm who it is. */
async function siteOf(request, owner, gate) {
  const issued = await enrollViaApi(request, owner, { grants: [{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 900 }] } }], name: 'Laptop' });
  const { secret } = await (await request.post('/api/v1/keys', { headers: asLocal('operator'), data: { name: 'hashbin', scopes: ['authorize'] } })).json();
  const url = 'https://hashbin.org/api/content';
  return async () => (await request.post('/api/v1/authorize', { headers: { Authorization: `ApiKey ${secret}` }, data: { credential: issued.credential, proof: await createProof({ ...issued.device, method: 'DELETE', url, credential: issued.credential }), request: { method: 'DELETE', url }, audience: 'hashbin.org', action: 'hashbin:content:delete', resource: 'holiday-photos' } })).json();
}

test('somebody who knows the owner confirms from their own browser that it is them', async ({ browser, page, request }) => {
  const owner = uniqueName('who-owner'), friend = uniqueName('who-friend');
  for (const account of [owner, friend, 'operator']) await fund(request, account);
  await signIn(page, owner);
  await page.goto('/app.html#circle'); await page.getByText('Add people who confirm that it is you').click();
  await expectHelp(page);
  await page.locator('#identity-create').getByRole('button', { name: 'Create group', exact: true }).click();
  await expect(page.locator('#owned-circle')).toContainText('1 person must confirm that it is really you.');
  await page.getByLabel('Their DBA account').fill(friend); await page.getByLabel('Their name', { exact: true }).fill('My sister');
  await page.getByRole('button', { name: 'Make invitation link' }).click();
  const link = new URL(await page.getByLabel('Private invitation link').inputValue());

  const { context: other, page: theirs } = await anotherBrowser(browser);
  try {
    await signIn(theirs, friend);
    await theirs.goto(`${link.pathname}${link.hash}`);
    await expect(theirs.locator('#join-identity')).toContainText('confirm who someone is, not to approve what they do');
    await expectHelp(theirs);
    await theirs.getByRole('button', { name: 'Join this circle', exact: true }).click();
    await expect(theirs.getByText('You confirm that it is really them who asks')).toBeVisible();
    await makeDevice(theirs);

    await page.getByRole('button', { name: 'Refresh circle', exact: true }).click();
    await page.getByRole('button', { name: 'Turn circle protection on', exact: true }).click();
    await expect(page.locator('#circle-policy')).toBeVisible(); await expectHelp(page);
    const ask = await siteOf(request, owner, new URL(page.url()).hash.slice('#circle/'.length));
    const words = (await ask()).gate_request.words.join(' ');
    await page.goto('/app.html#approvals');
    await expect(page.locator('#approval-list')).toContainText(`these four words: ${words}.`);

    await theirs.goto('/app.html#approvals');
    const question = theirs.locator('[data-identity]');
    await expect(question).toContainText(`Is it really ${owner}?`); await expect(question).toContainText(words);
    await expectHelp(theirs);
    await question.getByLabel('How did you check?').selectOption('in_person');
    await question.getByRole('button', { name: 'I checked, it is them', exact: true }).click();
    await expect(theirs.locator('#flash')).toContainText('Your check is recorded.');
    expect(await ask()).toMatchObject({ allow: true, gates: [{ kind: 'identity', checked: [{ method: 'in_person' }], approvers: [{ subject: friend }] }] });
  } finally { await other.close(); }
});
