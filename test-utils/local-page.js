import { openPage } from './page.js';
import { call } from './env.js';

/** Open the dashboard at `hash`, signed in as `who` as local mode does, against the real Worker of `env`. */
export async function openDashboard(env, who, hash, options = {}) {
  localStorage.setItem('dba-local-user', who);
  const page = openPage({ at: `/app.html${hash}`, ...options, worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); } });
  await import('../frontend/js/app.js');
  return page;
}
