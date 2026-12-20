// Alice's portal: a site whose users are devices, and which hides everything from a device until
// another one, allowed to, has asked that it be let in.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createDeviceSessions, createVerifier } from '@devicebasedauth/verify';

/** `names`: who this server is, its own device and its role. */
export async function startPortal({ issuer, audience, names }) {
  // statusTtl: look for revoked credentials every second, so that the example ends soon. Leave it out.
  const verifier = createVerifier({ issuer, audience, names, statusTtl: 1 });
  const sessions = createDeviceSessions({ verifier, namespace: 'door' });
  const letIn = new Map(); // device → the device that asked for it
  const open = new Map(); // cookie → session

  /** A message from the relay, which may be anything at all. Answers what became of it. */
  async function receive(text) {
    let pair; try { pair = JSON.parse(text); } catch { pair = null; }
    if (typeof pair?.message !== 'string' || typeof pair.credential !== 'string') return 'not a message';
    const result = await verifier.verifyMessage(pair.message, pair.credential);
    if (!result.allow) return result.code;
    // The sender chose the action: carry out only the one this portal knows.
    if (result.action !== 'door:login:request' || !result.resource?.startsWith('device:')) return 'unknown request';
    letIn.set(result.resource.slice(7), result.from);
    return 'let in';
  }

  async function handle(request) {
    const { pathname } = new URL(request.url);
    if (request.method === 'POST' && pathname === '/session') {
      const started = await sessions.start(request);
      if (!started.ok) return Response.json({ code: started.code }, { status: started.status });
      if (!letIn.has(started.session.user)) return Response.json({ code: 'nobody_asked' }, { status: 403 });
      letIn.delete(started.session.user);
      const cookie = randomUUID(); open.set(cookie, started.session);
      return Response.json({ user: started.session.user }, { headers: { 'Set-Cookie': `portal=${cookie}; HttpOnly; SameSite=Strict; Path=/` } });
    }
    const session = open.get(/portal=([\w-]+)/.exec(request.headers.get('Cookie') ?? '')?.[1]);
    const still = session ? await sessions.check(session) : { ok: false, code: 'sign_in_first' };
    return still.ok ? new Response(`Welcome, ${still.user}`) : Response.json({ code: still.code }, { status: 401 });
  }

  const server = createServer(async (req, res) => {
    const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers });
    const response = await handle(request).catch(() => Response.json({ code: 'failed' }, { status: 500 }));
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://localhost:${server.address().port}`, receive, close: () => server.close() };
}
