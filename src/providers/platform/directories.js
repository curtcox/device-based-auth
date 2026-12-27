/** Which daily group syncs (directory-*.js) are turned on, for the pages that offer them. */
import { flagEnabled } from '../registry.js';
import { googleDirectoryAdapter } from './directory-google.js';
import { entraDirectoryAdapter } from './directory-entra.js';
import { githubDirectoryAdapter } from './directory-github.js';

/** The providers whose group sync this server runs now. */
export const directorySyncs = env => [googleDirectoryAdapter, entraDirectoryAdapter, githubDirectoryAdapter].filter(a => flagEnabled(env, a.flag)).map(a => a.provider);
