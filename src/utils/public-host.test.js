import { describe, it, expect } from 'vitest';
import { isPublicHost } from './public-host.js';

describe('isPublicHost', () => {
  it('accepts public names and addresses, including names that start like IPv6 private ranges', () => {
    for (const host of ['example.com', 'hooks.example.com.', 'fda.gov', 'fcc.gov', '8.8.8.8', '100.63.0.1', '172.32.0.1', '192.0.1.1', '198.20.0.1', '223.255.255.255']) expect(isPublicHost(host), host).toBe(true);
  });

  it('refuses local names, private and reserved IPv4, and every IPv6 literal', () => {
    for (const host of ['', 'localhost', 'a.localhost', 'LOCALHOST', 'printer', 'printer.local', 'db.internal', '1.0.0.10.in-addr.arpa', '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.0.0.1.', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.1', '192.168.1.1', '198.18.0.1', '198.19.255.255', '224.0.0.1', '255.255.255.255', '[::1]', '[fd00::1]', '[::ffff:7f00:1]', '[2606:4700::1111]']) expect(isPublicHost(host), host).toBe(false);
  });
});
