// How the embeddable frame is served (spec/frame.md §2): only the frame document may be framed, by
// any origin, under a narrow policy; every release stays byte-identical to its published hashes.
// The protocol inside the frame needs a browser: frame/protocol.js, run by cli.js --frame.
import { check } from '../context.js';

const FIXED = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", 'frame-ancestors *', "base-uri 'none'", "form-action 'none'", "object-src 'none'"];

/** The releases the reference has published (frontend/frame/integrity.json): v1, v1.1, … A service
 * serves every one of them; its own files may differ, but never from what it published. */
const releases = ctx => Object.keys(ctx.frameReleases || {});

const directives = csp => (csp || '').split(';').map(part => part.trim()).filter(Boolean);

async function sha384(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-384', bytes));
  return `sha384-${btoa(String.fromCharCode(...digest))}`;
}

export const cases = [
  {
    id: 'frame.headers.document', spec: 'spec/frame.md §2',
    title: 'Every frame release\'s document may be framed by any origin, under the frame\'s narrow policy, without cookies or referrers',
    async run(ctx) {
      check(releases(ctx).length, 'no reference frame releases to check (frontend/frame/integrity.json)');
      const sites = (await ctx.call('GET', '/.well-known/dba-sites.json')).body.sites;
      // The sibling services are registered audiences: the frame must be able to reach them.
      const siblings = sites.filter(site => site.namespace !== 'dba' && site.openapi_url).map(site => site.origin);
      for (const release of releases(ctx)) {
        for (const path of [`/frame/${release}/`, `/frame/${release}/index.html`]) {
          const response = await ctx.fetch(path);
          check(response.status === 200 && /text\/html/.test(response.headers.get('Content-Type') || ''), `GET ${path}: ${response.status} ${response.headers.get('Content-Type')}`);
          const csp = directives(response.headers.get('Content-Security-Policy'));
          for (const directive of FIXED) check(csp.includes(directive), `GET ${path}: Content-Security-Policy lacks "${directive}"`);
          check(!csp.some(directive => /frame-ancestors\s+'none'/.test(directive)), `GET ${path}: the frame document must not forbid framing`);
          const connect = (csp.find(directive => directive.startsWith('connect-src ')) || '').split(/\s+/).slice(1);
          check(connect.includes("'self'"), `GET ${path}: connect-src must include 'self'`);
          for (const origin of siblings) check(connect.includes(origin) || connect.includes('https:'), `GET ${path}: connect-src lacks the registered audience ${origin}`);
          check(!connect.includes(ctx.origin) && !connect.includes('https://devicebasedauth.org'), `GET ${path}: the service's own origin is reachable only as 'self'`);
          check(response.headers.get('X-Frame-Options') === null, `GET ${path}: must not send X-Frame-Options`);
          check(response.headers.get('Referrer-Policy') === 'no-referrer', `GET ${path}: Referrer-Policy must be no-referrer`);
          check(response.headers.get('Set-Cookie') === null, `GET ${path}: the frame uses no cookies`);
          await response.body?.cancel();
        }
      }
    }
  },
  {
    id: 'frame.headers.elsewhere', spec: 'spec/frame.md §2, §8',
    title: 'The forget page and every other page refuse to be framed',
    async run(ctx) {
      const paths = [...releases(ctx).map(release => `/frame/${release}/forget.html`), '/', '/approve.html', '/app.html'];
      for (const path of paths) {
        const response = await ctx.fetch(path);
        check(response.status === 200, `GET ${path}: ${response.status}`);
        const csp = directives(response.headers.get('Content-Security-Policy'));
        check(csp.includes("frame-ancestors 'none'"), `GET ${path}: Content-Security-Policy must include frame-ancestors 'none'`);
        check(response.headers.get('X-Frame-Options') === 'DENY', `GET ${path}: X-Frame-Options must be DENY`);
        await response.body?.cancel();
      }
    }
  },
  {
    id: 'frame.releases.immutable', spec: 'spec/frame.md §2, §12',
    title: 'Every published frame release is served, each file matching the SHA-384 in /frame/integrity.json',
    async run(ctx) {
      const published = await ctx.call('GET', '/frame/integrity.json');
      check(published.status === 200 && published.body && typeof published.body === 'object', `GET /frame/integrity.json: ${published.status}`);
      const problems = releases(ctx).filter(release => !published.body[release]).map(release => `release ${release} is not published`);
      for (const [release, files] of Object.entries(published.body)) {
        for (const name of ['index.html', 'forget.html']) if (!files[name]) problems.push(`${release}: integrity.json lists no ${name}`);
        for (const [file, hash] of Object.entries(files)) {
          const response = await ctx.fetch(`/frame/${release}/${file}`);
          const served = response.ok ? await sha384(await response.arrayBuffer()) : `HTTP ${response.status}`;
          if (served !== hash) problems.push(`/frame/${release}/${file}: served ${served}, published ${hash}`);
        }
      }
      check(!problems.length, `${problems.length} problem(s) with released files:\n    ${problems.slice(0, 20).join('\n    ')}`);
    }
  }
];
