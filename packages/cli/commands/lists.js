/** What `dba address-lists`, `area-lists` and `hours-lists` have in common: list, show, create, set and delete. */
import { UsageError } from '../errors.js';
import { accountAuth, out, readTextFile } from './profile.js';
import { changeOrAsk } from './changes.js';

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

  const readBody = async (options) => {
    const fields = bodyFrom(options, await fileText(options));
    if (!fields) throw usageError();
    return { ...(options.name !== undefined ? { name: options.name } : {}), ...fields };
  };
  const said = verb => list => [`${verb} ${list.id} "${list.name}" v${list.ver} ${saved(list)}; verifiers see it within a minute or so (${list.uri}).`];
  const actions = {
    list: async (request, options) => { const { items } = await request('GET', 'networks:read'); print({ items }, options, () => format(items)); },
    show: async (request, options) => print(await request('GET', 'networks:read'), options, describe),
    create: async (request, options) => {
      const body = await readBody(options);
      if (!options.name) throw new UsageError(`dba ${command} create needs --name`);
      print(await request('POST', 'networks:write', body), options, said('Created'));
    },
    set: async (_request, options, list, change) => {
      const body = await readBody(options);
      const made = await change({ method: 'PUT', body, kind: 'list_replace', params: { list, ...body } });
      return typeof made === 'number' ? made : print(made, options, said('Replaced'));
    },
    async delete(_request, _options, list, change) {
      const made = await change({ method: 'DELETE', kind: 'list_delete', params: { list } });
      return typeof made === 'number' ? made : out(`Deleted ${list}. ${deleted}`);
    }
  };

  return async (profile, { options, positionals }) => {
    const [sub = 'list', id] = positionals;
    if (!Object.hasOwn(actions, sub)) throw new UsageError(`Unknown ${command} command "${sub}". Usage: ${usage}`);
    if (['show', 'set', 'delete'].includes(sub) && !id) throw usageError();
    const path = `/api/v1/${command}${id ? `/${encodeURIComponent(id)}` : ''}`;
    const request = async (method, scope, body) => profile.client.request(method, path, { ...await accountAuth(profile, scope), ...(body ? { body } : {}) });
    const change = async what => changeOrAsk(profile, await accountAuth(profile, 'networks:write'), options, { path, ...what });
    return await actions[sub](request, options, id, change) ?? 0;
  };
}
