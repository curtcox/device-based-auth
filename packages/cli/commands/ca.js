/** `dba ca`: the account's own certificate authorities for device client certificates (task B6). */
import { UsageError } from '../errors.js';
import { out, readTextFile, usableDevice, writePrivate } from './profile.js';

const USAGE = 'dba ca list | show ID | create --label LABEL [--cn NAME] [--o ORG] [--audience SITE]... [--out FILE] | upload ID --file CHAIN.pem | delete ID';

/** API key from DBA_API_KEY, else this device's credential (with dba:certificates:*). */
async function accountAuth(profile, scope) {
  const apiKey = process.env.DBA_API_KEY?.trim();
  if (apiKey) return { apiKey };
  try { return { device: await usableDevice(profile) }; } catch (error) {
    if (error instanceof UsageError) throw new UsageError(`${error.message} Or set DBA_API_KEY to an API key with ${scope}.`);
    throw error;
  }
}

const day = seconds => new Date(seconds * 1000).toISOString().slice(0, 10);

/** One line per CA: id, state, certificate end, issued count, label. */
export function formatCas(items) {
  if (!items.length) return ['No certificate authorities. Make one: dba ca create --label "Fleet devices" --out fleet.csr'];
  return items.map(ca => `${ca.id}  ${ca.state.padEnd(7)}  ${ca.not_after ? `until ${day(ca.not_after)}` : 'unsigned        '}  ${String(ca.issued).padStart(5)} issued  ${ca.label}`);
}

/** What to do with a new CA's CSR: sign it as a CA in your PKI, then upload the chain. */
export function signingSteps(ca, csrPath) {
  return [
    `Created ${ca.id} "${ca.label}" (pending). Its key stays sealed at devicebasedauth.org; sign its CSR with your root or intermediate:`,
    `  openssl x509 -req -in ${csrPath ?? 'ca.csr'} -CA root.crt -CAkey root.key -days 365 -copy_extensions copy -out ca.crt`,
    '(the CSR asks for CA:TRUE, pathlen 0 and keyCertSign; with extKeyUsage, include clientAuth). Then:',
    `  cat ca.crt root.crt > chain.pem && dba ca upload ${ca.id} --file chain.pem`
  ];
}

export async function caCommand(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  const path = id ? `/api/v1/cas/${encodeURIComponent(id)}` : '/api/v1/cas';
  const json = value => out(JSON.stringify(value, null, 2));
  if ((sub === 'show' || sub === 'upload' || sub === 'delete') && !id) throw new UsageError(`Usage: ${USAGE}`);
  if (sub === 'list') {
    const { items } = await profile.client.request('GET', path, await accountAuth(profile, 'certificates:read'));
    if (options.json) return json({ items });
    for (const line of formatCas(items)) out(line);
    return;
  }
  if (sub === 'show') {
    const ca = await profile.client.request('GET', path, await accountAuth(profile, 'certificates:read'));
    if (options.json) return json(ca);
    for (const line of formatCas([ca])) out(line);
    for (const [i, cert] of ca.chain.entries()) out(`  ${i ? 'parent ' : 'CA     '} ${cert.subject} (until ${day(cert.not_after)}, sha256 ${cert.sha256.slice(0, 16)}…)`);
    if (ca.audiences.length) out(`  issues only to credentials for: ${ca.audiences.join(', ')}`);
    if (ca.state === 'pending') out(ca.csr);
    return;
  }
  if (sub === 'create') {
    if (!options.label) throw new UsageError('dba ca create needs --label');
    const subject = options.cn || options.o ? { ...(options.cn ? { cn: options.cn } : {}), ...(options.o ? { o: options.o } : {}) } : undefined;
    const body = { label: options.label, ...(subject ? { subject } : {}), ...(options.audience?.length ? { audiences: options.audience } : {}) };
    const ca = await profile.client.request('POST', path, { ...await accountAuth(profile, 'certificates:write'), body });
    if (options.json) return json(ca);
    if (options.out) await writePrivate(options.out, ca.csr);
    for (const line of signingSteps(ca, options.out)) out(line);
    if (!options.out) out(ca.csr);
    return;
  }
  if (sub === 'upload') {
    if (!options.file) throw new UsageError('dba ca upload needs --file CHAIN.pem (the signed CA certificate first, then its parents)');
    const chain = await readTextFile(options.file);
    if (chain === null || chain === undefined) throw new UsageError(`Cannot read ${options.file}`);
    const ca = await profile.client.request('PUT', `${path}/certificate`, { ...await accountAuth(profile, 'certificates:write'), body: { chain } });
    if (options.json) return json(ca);
    out(`${ca.id} is ${ca.state} until ${day(ca.not_after)}. Devices ask for certificates under it with: dba certificate --ca ${ca.id}`);
    return;
  }
  if (sub === 'delete') {
    await profile.client.request('DELETE', path, await accountAuth(profile, 'certificates:write'));
    out(`Deleted ${id} and destroyed its key. Certificates it issued expire within 24 hours.`);
    return;
  }
  throw new UsageError(`Unknown ca command "${sub}". Usage: ${USAGE}`);
}
