// The CLI asks the server again every few seconds while its owner decides. In tests the owner answers at
// once, so those waits only made the suite slow (^fast-checks): here each lasts at most 10 ms. A CLI
// started as its own process (packages/cli/dba.test.js) still waits for real.
import { vi } from 'vitest';

vi.mock('../packages/cli/pause.js', () => ({ pause: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 10))) }));
