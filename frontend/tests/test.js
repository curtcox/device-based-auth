// The `test` every browser test uses: Playwright's own, except that a test's stand-in responses end with it.
import { test as base, expect } from '@playwright/test';

export { expect };

export const test = base.extend({
  /**
   * Route handlers that read a real response (route.fetch, then response.json()) can still be running
   * when a test ends; Playwright then disposes the response, and the handler fails a test that had
   * passed. So before anything closes, let go of every page's handlers and ignore what they say.
   */
  context: async ({ context, browser }, use) => {
    await use(context);
    const open = new Set([context, ...browser.contexts()]);
    await Promise.all([...open].flatMap(one => [one, ...one.pages()]).map(routed => routed.unrouteAll({ behavior: 'ignoreErrors' })));
  }
});
