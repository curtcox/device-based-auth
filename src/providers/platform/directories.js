/** What this server can learn about vendors' groups, for the pages that offer it. */
import { flagEnabled } from '../registry.js';
import { googleDirectoryAdapter } from './directory-google.js';
import { entraDirectoryAdapter } from './directory-entra.js';
import { githubDirectoryAdapter } from './directory-github.js';

/** The providers whose group sync this server runs now. */
export const directorySyncs = env => [googleDirectoryAdapter, entraDirectoryAdapter, githubDirectoryAdapter].filter(a => flagEnabled(env, a.flag)).map(a => a.provider);

/**
 * The vendors whose groups a group gate can name here: those with something turned on that can learn
 * who is a member (a group sync, or the operator app's own membership events). Without one no
 * account ever has a membership to choose.
 */
export function groupGateSources(env) {
  if (!flagEnabled(env, 'group_gates')) return [];
  const learnedBy = { github: ['github_app'], entra: ['entra_directory', 'microsoft_operator_app'], google: ['google_directory'] };
  return Object.keys(learnedBy).filter(vendor => learnedBy[vendor].some(flag => flagEnabled(env, flag)));
}
