import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { unusedPort } from './unused-port.mjs';

const open = [];
afterEach(async () => { for (const server of open.splice(0)) await new Promise(resolve => server.close(resolve)); });
const listening = () => new Promise(resolve => { const server = createServer(); open.push(server); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });

/** A machine whose servers fail on an address as `codes` says, and listen on the others. */
const machine = codes => () => Object.assign(new EventEmitter(), {
  listening: false,
  listen({ host }, done) { if (codes[host]) this.emit('error', Object.assign(new Error('no'), { code: codes[host] })); else { this.listening = true; done(); } },
  close(done) { this.listening = false; done(); }
});

describe('unusedPort', () => {
  it('refuses a port that is really in use, and takes it once it is free', async () => {
    const port = await listening();
    await expect(unusedPort(port)).rejects.toThrow(`Port ${port} is occupied`);
    await new Promise(resolve => open.pop().close(resolve));
    await unusedPort(port);
  });

  it('does not call a port occupied because the machine has no IPv6', async () => {
    for (const code of ['EAFNOSUPPORT', 'EADDRNOTAVAIL']) await unusedPort(8787, machine({ '::1': code }));
    await expect(unusedPort(8787, machine({ '::1': 'EADDRINUSE' }))).rejects.toThrow('is occupied');
    await expect(unusedPort(80, machine({ '127.0.0.1': 'EACCES' }))).rejects.toThrow('cannot be used on 127.0.0.1 (EACCES)');
  });
});
