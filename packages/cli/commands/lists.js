/** What `dba address-lists`, `area-lists` and `hours-lists` have in common: list, show, create, set and delete. */
import { UsageError } from '../errors.js';
import { accountAuth, out, readTextFile } from './profile.js';

/** The text of --file, or undefined without one. */
async function fileText({ file }) {
  if (file === undefined) return undefined;
  const text = await readTextFile(file);
  if (text === null || text === undefined) throw new UsageError(`Cannot read ${file}`);
  return text;
}

/**
 * A command over one kind of list.
 * @param {{
 *   command: string, usage: string,
 *   bodyFrom: (options: object, fileText?: string) => object|null,
 *   format: (items: object[]) => string[],
 *   describe: (list: object) => string[],
 *   saved: (list: object) => string,
 *   deleted: string
 * }} kind `command` names the command and its API path; `bodyFrom` reads the entries (null when none were given)
 */
export function listsCommand({ command, usage, bodyFrom, format, describe, saved, deleted }) {
  const usageError = () => new UsageError(`Usage: ${usage}`);
  const print = (value, options, lines) => { for (const line of options.json ? [JSON.stringify(value, null, 2)] : lines(value)) out(line); };

  const save = (method, verb) => async (request, options) => {
    const fields = bodyFrom(options, await fileText(options));
    if (!fields) throw usageError();
    if (method === 'POST' && !options.name) throw new UsageError(`dba ${command} create needs --name`);
    const body = { ...(options.name !== undefined ? { name: options.name } : {}), ...fields };
    print(await request(method, 'networks:write', body), options, list => [`${verb} ${list.id} "${list.name}" v${list.ver} ${saved(list)}; verifiers see it within a minute or so (${list.uri}).`]);
  };
  const actions = {
    list: async (request, options) => { const { items } = await request('GET', 'networks:read'); print({ items }, options, () => format(items)); },
    show: async (request, options) => print(await request('GET', 'networks:read'), options, describe),
    create: save('POST', 'Created'),
    set: save('PUT', 'Replaced'),
    delete: async (request, _options, id) => { await request('DELETE', 'networks:write'); out(`Deleted ${id}. ${deleted}`); }
  };

  return async (profile, { options, positionals }) => {
    const [sub = 'list', id] = positionals;
    if (!Object.hasOwn(actions, sub)) throw new UsageError(`Unknown ${command} command "${sub}". Usage: ${usage}`);
    if (['show', 'set', 'delete'].includes(sub) && !id) throw usageError();
    const path = `/api/v1/${command}${id ? `/${encodeURIComponent(id)}` : ''}`;
    const request = async (method, scope, body) => profile.client.request(method, path, { ...await accountAuth(profile, scope), ...(body ? { body } : {}) });
    await actions[sub](request, options, id);
  };
}
