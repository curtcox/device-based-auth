// The channel between the phone and the portal. With SUBETHA_ORIGIN it is SubEtha; otherwise these few
// lines stand in for it. It makes no difference to the portal, which trusts neither: a relay can drop
// or repeat a message, but not change one or make one up.
import { createServer } from 'node:http';

export async function openRelay({ origin = process.env.SUBETHA_ORIGIN } = {}) {
  if (origin) return { origin, close() {} };
  const topics = new Map();
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost'); let text = ''; for await (const chunk of req) text += chunk;
    const topic = pathname.slice(1).replace(/\/json$/, '');
    if (req.method === 'POST') topics.set(topic, [...topics.get(topic) ?? [], { event: 'message', topic, message: text }]);
    res.end((topics.get(topic) ?? []).map(m => `${JSON.stringify(m)}\n`).join(''));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://localhost:${server.address().port}`, close: () => server.close() };
}
