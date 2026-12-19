/**
 * The docs for agents (todo/interactive_docs.md DX10): the `docs_search` MCP tool and the docs'
 * examples as MCP prompts, answered by the docs kit's docs-mcp.js (the same module the sibling
 * sites vendor) from the static files the docs build publishes, read through the assets binding:
 * free, like the files themselves, and the same ranking as the docs' search box.
 */
import { createDocsMcp, DocsMcpError } from '../../packages/docs-kit/src/docs-mcp.js';
import { ApiError } from '../utils/errors.js';

let latestEnv = null; // the env of the request being answered; load() reads through its assets
let docs = null;

/** The kit's docs answers over this deploy's assets binding (one instance per isolate). */
function docsFor(env) {
  latestEnv = env;
  docs ??= createDocsMcp({
    siteName: 'devicebasedauth.org',
    // The same switch as runner.enabled in scripts/docs-config.mjs, which the Worker cannot import
    // (it reads files); src/docs-mcp.test.js fails when the two differ.
    runnerLive: true,
    cacheKey: () => latestEnv.GIT_SHA || 'local',
    load: async path => {
      if (!latestEnv.ASSETS) throw new DocsMcpError('docs_unavailable', 'The docs files are not served here', 503);
      const response = await latestEnv.ASSETS.fetch(new Request(new URL(path, latestEnv.APP_ORIGIN || 'https://devicebasedauth.org')));
      if (!response.ok) throw new DocsMcpError('docs_unavailable', `${path} is not available (${response.status})`, 503);
      return response.json();
    }
  });
  return docs;
}

/** Map the kit's refusals onto the Worker's JSON errors. */
async function answer(run) {
  try { return await run(); } catch (error) {
    if (error instanceof DocsMcpError) throw new ApiError(error.status, error.code, error.message);
    throw error;
  }
}

/**
 * Search devicebasedauth.org's docs: concepts, API operations, error codes, prices, MCP tools, CLI
 * commands, vendors, guides and examples.
 * @param {object} env
 * @param {{ query: string, kind?: string, limit?: number }} args
 */
export const docsSearch = (env, args) => answer(() => docsFor(env).search(args));

/** prompts/list: one prompt per docs example. */
export const listPrompts = env => answer(() => docsFor(env).listPrompts());

/**
 * prompts/get: the example's steps and how to run it, as one user message.
 * @param {object} env
 * @param {string} name a name from listPrompts
 */
export const getPrompt = (env, name) => answer(() => docsFor(env).getPrompt(name));

/** Forget the cached index (tests). */
export function resetDocsCache() { docs = null; }
