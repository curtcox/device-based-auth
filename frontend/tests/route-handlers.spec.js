// A stand-in response still being read when a test ends must not fail that test (test.js).
import { test, expect } from './test.js';

for (const [name, open] of [['the test\'s own page', async ({ page }) => page], ['a page of another browser', async ({ browser }) => (await browser.newContext()).newPage()]]) {
  test(`a route handler may outlive its test on ${name}`, async ({ page, browser, baseURL }) => {
    const where = await open({ page, browser });
    const closing = new Promise(resolve => { where.context().once('close', resolve); });
    let reading; const isReading = new Promise(resolve => { reading = resolve; });
    await where.route('**/health', async route => {
      const response = await route.fetch();
      reading();
      await closing;
      await route.fulfill({ response, json: { ...await response.json(), stubbed: true } });
    });
    await where.goto(`${baseURL}/404.html`);
    await where.evaluate(() => { fetch('/health'); });
    await isReading;
    expect(true).toBe(true);
  });
}
