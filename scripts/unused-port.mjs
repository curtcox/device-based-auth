// Is a local port free, before a stack that needs it starts anything?
import { createServer } from 'node:net';

/** Machines without IPv6 (Claude's cloud ones) have no ::1, so nothing can hold a port there. */
const NO_SUCH_ADDRESS = ['EAFNOSUPPORT', 'EADDRNOTAVAIL'];

/** Refuses when something listens on `port` of either loopback address. `makeServer` is for the test. */
export async function unusedPort(port, makeServer = createServer) {
  for (const host of ['127.0.0.1', '::1']) {
    const server = makeServer();
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen({ port, host, exclusive: true }, resolve); });
    } catch (error) {
      if (NO_SUCH_ADDRESS.includes(error.code)) continue;
      if (error.code !== 'EADDRINUSE') throw new Error(`Port ${port} cannot be used on ${host} (${error.code}). Choose --port-base N.`, { cause: error });
      throw new Error(`Port ${port} is occupied. Choose --port-base N; existing processes are left running.`, { cause: error });
    } finally { if (server.listening) await new Promise(resolve => server.close(resolve)); }
  }
}
