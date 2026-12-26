import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const site = fileURLToPath(new URL('./frontend/', import.meta.url));

export default defineConfig({
  // Pages import these by their address on the site.
  resolve: { alias: [{ find: /^\/(lib|sdk|vendor)\//, replacement: `${site}$1/` }] },
  // forks: each test file in its own process, so test-utils/leftover-processes.js can tell its children apart.
  test: { include: ['src/**/*.test.js', 'packages/**/*.test.js', 'scripts/**/*.test.js', 'spec/**/*.test.js', 'frontend/js/**/*.test.js'], pool: 'forks', setupFiles: ['test-utils/leftover-processes.js', 'test-utils/quick-pause.js'] }
});
