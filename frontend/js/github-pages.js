/**
 * GitHub Pages origin identification for the approval page (STATUS B12 GH5 §9.4, B17 VX13):
 * `github.io` is on the public suffix list so `user.github.io` belongs to GitHub user/org `user`,
 * while every repository under `user` shares that origin.
 */

const GITHUB_LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;

/**
 * Extract the lowercased GitHub owner login from an `https://<owner>.github.io` origin, or null.
 * Rejects non-HTTPS, nested subdomains (`a.b.github.io`), double hyphens, and invalid logins.
 */
export function githubPagesOwner(origin) {
  if (typeof origin !== 'string') return null;
  let url;
  try { url = new URL(origin); } catch { return null; }
  if (url.protocol !== 'https:' || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!host.endsWith('.github.io')) return null;
  const owner = host.slice(0, -'.github.io'.length);
  if (!owner || owner.includes('.') || owner.includes('--') || !GITHUB_LOGIN.test(owner)) return null;
  return owner;
}

/**
 * True when `identities` (from GET /api/v1/identities) includes a linked github.com identity whose
 * login matches `owner` case-insensitively.
 */
export function matchesLinkedGithubLogin(owner, identities) {
  if (!owner || !Array.isArray(identities)) return false;
  const target = owner.toLowerCase();
  return identities.some(id => {
    if (!id || id.provider !== 'github') return false;
    if (id.instance && id.instance !== 'github.com') return false;
    const raw = typeof id.display === 'string' ? id.display : id.display?.login;
    const login = String(raw ?? '').trim().replace(/^@/, '').toLowerCase();
    return Boolean(login) && login === target;
  });
}
