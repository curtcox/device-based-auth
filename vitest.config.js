import { defineConfig } from 'vitest/config';
// forks: each test file in its own process, so test-utils/leftover-processes.js can tell its children apart.
export default defineConfig({ test: { include: ['src/**/*.test.js', 'packages/**/*.test.js', 'scripts/**/*.test.js', 'spec/**/*.test.js'], pool: 'forks', setupFiles: ['test-utils/leftover-processes.js'] } });
