// node docs/samples/domain-proof.mjs <publisher URL> [--mcp]  (hashbin, cronly: https://<site>/api/dba/domain-proof; subetha: /v1/dba/domain-proof)
// Set DBA_API_KEY and DBA_DOMAIN_PROOF_KEY in the environment before running.
import { pathToFileURL } from 'node:url';

function checkedUrl(value) {
  const url = new URL(value);
  if (url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && url.hostname === 'localhost'))) {
    throw new Error('Use HTTPS, or HTTP on localhost for development');
  }
  return url;
}

/** Publish and check one proof, then remove only the proof created by this run. */
export async function verifyPublishedDomain({
  publisher, publisherKey, authorization, origin = 'https://devicebasedauth.org', mcp = false, request = fetch
}) {
  const target = checkedUrl(publisher);
  const dba = checkedUrl(origin);
  if (!publisherKey || !authorization) throw new Error('Both DBA and the publisher require credentials');
  const endpoint = `/api/v1/audiences/${encodeURIComponent(target.host)}/domain-proof`;
  const dbaHeaders = { Authorization: authorization, 'Content-Type': 'application/json' };
  const publicationHeaders = { 'X-DBA-Domain-Proof-Key': publisherKey, 'Content-Type': 'application/json' };
  const send = (url, method, headers, body) => request(url, {
    method, headers, redirect: 'manual', ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const check = async verify => {
    const response = await (mcp
      ? send(new URL('/mcp', dba), 'POST', dbaHeaders, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: verify ? 'verify_audience_domain_proof' : 'audience_domain_proof', arguments: { name: target.host }
        }
      })
      : send(new URL(verify ? `${endpoint}/verify` : endpoint, dba), 'POST', dbaHeaders));
    if (!response.ok) throw new Error(`DBA answered HTTP ${response.status}`);
    const reply = await response.json();
    if (!mcp) return reply;
    if (reply.error || reply.result?.isError) throw new Error('The DBA MCP tool refused the request');
    return JSON.parse(reply.result.content[0].text);
  };
  const instructions = await check(false);
  const expectedUrl = new URL('/.well-known/devicebasedauth.json', target);
  if (instructions.url !== expectedUrl.href || instructions.document?.hostname !== target.host) {
    throw new Error('DBA returned instructions for a different origin');
  }
  const published = await send(target, 'PUT', publicationHeaders, instructions.document);
  const etag = published.headers.get('ETag');
  if (!published.ok || !etag) throw new Error(`Publisher did not accept the proof (HTTP ${published.status})`);
  let result;
  let failure;
  try {
    const inspected = await send(target, 'GET', publicationHeaders);
    if (!inspected.ok || inspected.headers.get('ETag') !== etag) {
      throw new Error(`Publisher no longer serves this proof (HTTP ${inspected.status})`);
    }
    await inspected.body?.cancel();
    result = await check(true);
    if (!result.verified) throw new Error(`DBA could not verify the proof: ${result.reason}`);
  } catch (error) { failure = error; }
  try {
    const removed = await send(target, 'DELETE', { ...publicationHeaders, 'If-Match': etag });
    if (removed.status !== 204 && removed.status !== 412) {
      throw new Error(`Proof cleanup failed (HTTP ${removed.status}); the proof expires automatically`);
    }
  } catch (error) {
    if (failure) throw new AggregateError([failure, error], 'Verification and cleanup both failed', { cause: error });
    throw error;
  }
  if (failure) throw failure;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , publisher, flag] = process.argv;
  const { DBA_API_KEY, DBA_DOMAIN_PROOF_KEY, DBA_ORIGIN } = process.env;
  if (!publisher || !DBA_API_KEY || !DBA_DOMAIN_PROOF_KEY || (flag && flag !== '--mcp')) {
    throw new Error('Usage: set DBA_API_KEY and DBA_DOMAIN_PROOF_KEY, then pass the publisher URL and optional --mcp');
  }
  const result = await verifyPublishedDomain({
    publisher, publisherKey: DBA_DOMAIN_PROOF_KEY, authorization: `ApiKey ${DBA_API_KEY}`, origin: DBA_ORIGIN, mcp: flag === '--mcp'
  });
  console.log(`Verified ${result.url}`);
}
