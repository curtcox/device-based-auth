/**
 * Which hosts a user-supplied URL may send the Worker to: names on the public internet only.
 * Shared by everything that posts to an address someone typed (event routes).
 */
import { ipInCidr, parseIp } from '../../packages/verify/src/ip.js';

/** IPv4 ranges that are not public hosts: private, loopback, link-local, shared, reserved, multicast. */
const NOT_PUBLIC = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/3'
];
const LOCAL_NAMES = /(?:^|\.)localhost$|\.(?:local|internal|arpa)$/;

/**
 * Is a URL's `hostname` a public one? IPv6 literals and names without a dot never are.
 * @param {string} hostname as WHATWG URL gives it (lower case, IPv6 in brackets, IPv4 normalized)
 */
export function isPublicHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || host.startsWith('[') || LOCAL_NAMES.test(host)) return false;
  if (!/^[\d.]+$/.test(host)) return true;
  return parseIp(host) !== null && !NOT_PUBLIC.some(cidr => ipInCidr(host, cidr));
}

/** Is a hostname this computer's own? What local mode lets a URL use without https. */
export const isLocalHost = host => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1';
