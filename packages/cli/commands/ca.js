/** `dba ca`: the account's own certificate authorities for device client certificates (task B6). */
import { UsageError } from '../errors.js';
import { accountAuth, out, readTextFile, writePrivate } from './profile.js';

const USAGE = 'dba ca list | show ID | create --label LABEL [--cn NAME] [--o ORG] [--audience SITE]... [--out FILE] | upload ID --file CHAIN.pem | delete ID';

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

const json = value => out(JSON.stringify(value, null, 2));

async function listCas({ call, options }) {
  const { items } = await call('GET', 'read');
  if (options.json) return json({ items });
  for (const line of formatCas(items)) out(line);
}

async function showCa({ call, options }) {
  const ca = await call('GET', 'read');
  if (options.json) return json(ca);
  for (const line of formatCas([ca])) out(line);
  for (const [i, cert] of ca.chain.entries()) out(`  ${i ? 'parent ' : 'CA     '} ${cert.subject} (until ${day(cert.not_after)}, sha256 ${cert.sha256.slice(0, 16)}…)`);
  if (ca.audiences.length) out(`  issues only to credentials for: ${ca.audiences.join(', ')}`);
  if (ca.state === 'pending') out(ca.csr);
}

async function createCa({ call, options }) {
  if (!options.label) throw new UsageError('dba ca create needs --label');
  const { cn, o } = options;
  const subject = { ...(cn ? { cn } : {}), ...(o ? { o } : {}) };
  const ca = await call('POST', 'write', { label: options.label, ...(cn || o ? { subject } : {}), ...(options.audience?.length ? { audiences: options.audience } : {}) });
  if (options.json) return json(ca);
  if (options.out) await writePrivate(options.out, ca.csr);
  for (const line of signingSteps(ca, options.out)) out(line);
  if (!options.out) out(ca.csr);
}

async function uploadChain({ call, options }) {
  if (!options.file) throw new UsageError('dba ca upload needs --file CHAIN.pem (the signed CA certificate first, then its parents)');
  const chain = await readTextFile(options.file);
  if (chain === null || chain === undefined) throw new UsageError(`Cannot read ${options.file}`);
  const ca = await call('PUT', 'write', { chain }, '/certificate');
  if (options.json) return json(ca);
  out(`${ca.id} is ${ca.state} until ${day(ca.not_after)}. Devices ask for certificates under it with: dba certificate --ca ${ca.id}`);
}

async function deleteCa({ call, id }) {
  await call('DELETE', 'write');
  out(`Deleted ${id} and destroyed its key. Certificates it issued expire within 24 hours.`);
}

const SUBCOMMANDS = { list: { run: listCas }, show: { run: showCa, needsId: true }, create: { run: createCa }, upload: { run: uploadChain, needsId: true }, delete: { run: deleteCa, needsId: true } };

export async function caCommand(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  if (!Object.hasOwn(SUBCOMMANDS, sub)) throw new UsageError(`Unknown ca command "${sub}". Usage: ${USAGE}`);
  const { run, needsId } = SUBCOMMANDS[sub];
  if (needsId && !id) throw new UsageError(`Usage: ${USAGE}`);
  const path = id ? `/api/v1/cas/${encodeURIComponent(id)}` : '/api/v1/cas';
  const call = async (method, access, body, under = '') => profile.client.request(method, `${path}${under}`, { ...await accountAuth(profile, `certificates:${access}`), ...(body ? { body } : {}) });
  await run({ call, options, id });
}
