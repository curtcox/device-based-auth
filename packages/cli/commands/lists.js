/** What `dba address-lists`, `area-lists` and `hours-lists` have in common: list, show, create, set and delete. */
import { UsageError, ApiError } from '../errors.js';
import { secondsOption } from '../args.js';
import { accountAuth, out, readTextFile } from './profile.js';
import { requestChange, reportChange } from './changes.js';

/** The text of --file, or undefined without one. */
async function fileText({ file }) {
  if (file === undefined) return undefined;
  const text = await readTextFile(file);
  if (text === null || text === undefined) throw new UsageError(`Cannot read ${file}`);
  return text;
}

/**
 * Make a change to a list, or, when it is the owner's to approve, ask for exactly it and wait
 * (^list-change-requests). `done` prints a change made at once; the exit status is as `dba changes`.
 */
async function changeOrAsk({ request, ask, options }, { method, kind, list, body }, done) {
  let changed;
  try { changed = await request(method, 'networks:write', body); } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'reverification_required' || !error.body?.change_request) throw error;
    return reportChange(await ask({ kind, params: { list, ...body }, waitSeconds: secondsOption(options.wait, 'wait') }), options);
  }
  done(changed);
  return 0;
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
    set: async (request, options, list, ask) => changeOrAsk({ request, ask, options }, { method: 'PUT', kind: 'list_replace', list, body: await readBody(options) }, made => print(made, options, said('Replaced'))),
    delete: (request, options, list, ask) => changeOrAsk({ request, ask, options }, { method: 'DELETE', kind: 'list_delete', list }, () => out(`Deleted ${list}. ${deleted}`))
  };

  return async (profile, { options, positionals }) => {
    const [sub = 'list', id] = positionals;
    if (!Object.hasOwn(actions, sub)) throw new UsageError(`Unknown ${command} command "${sub}". Usage: ${usage}`);
    if (['show', 'set', 'delete'].includes(sub) && !id) throw usageError();
    const path = `/api/v1/${command}${id ? `/${encodeURIComponent(id)}` : ''}`;
    const request = async (method, scope, body) => profile.client.request(method, path, { ...await accountAuth(profile, scope), ...(body ? { body } : {}) });
    const ask = async change => requestChange(profile, await accountAuth(profile, 'networks:write'), change);
    return await actions[sub](request, options, id, ask) ?? 0;
  };
}
