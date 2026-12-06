import { describe, it, expect } from 'vitest';
import { githubPagesOwner, matchesLinkedGithubLogin } from '../frontend/js/github-pages.js';

// STATUS B12 GH5 §9.4, B17 VX13: approval-page GitHub Pages owner display.

describe('GitHub Pages owner helper (GH5 §9.4)', () => {
  it('extracts valid single-label *.github.io owners over https', () => {
    expect(githubPagesOwner('https://alice.github.io')).toBe('alice');
    expect(githubPagesOwner('https://Alice-Org.github.io')).toBe('alice-org');
    expect(githubPagesOwner('https://a.github.io')).toBe('a');
  });

  it('rejects non-github.io, nested subdomains, http, ports, and invalid logins', () => {
    expect(githubPagesOwner('https://github.io')).toBeNull();
    expect(githubPagesOwner('https://a.b.github.io')).toBeNull();
    expect(githubPagesOwner('http://alice.github.io')).toBeNull();
    expect(githubPagesOwner('https://alice.github.io:8443')).toBeNull();
    expect(githubPagesOwner('https://alice--bob.github.io')).toBeNull();
    expect(githubPagesOwner('https://-alice.github.io')).toBeNull();
    expect(githubPagesOwner('https://alice.github.io.evil.example')).toBeNull();
    expect(githubPagesOwner('not a url')).toBeNull();
    expect(githubPagesOwner(null)).toBeNull();
  });

  it('matches only a linked github.com identity for the approving account', () => {
    const ids = [
      { provider: 'google', instance: 'accounts.google.com', display: { email: 'alice@example.com' } },
      { provider: 'github', instance: 'ghes.example', display: { login: 'alice' } },
      { provider: 'github', instance: 'github.com', display: { login: 'Alice' } }
    ];
    expect(matchesLinkedGithubLogin('alice', ids)).toBe(true);
    expect(matchesLinkedGithubLogin('bob', ids)).toBe(false);
    expect(matchesLinkedGithubLogin('alice', ids.slice(0, 2))).toBe(false);
    expect(matchesLinkedGithubLogin('alice', [{ provider: 'github', instance: 'github.com', display: { login: '@alice' } }])).toBe(true);
    expect(matchesLinkedGithubLogin('alice', [])).toBe(false);
  });
});
