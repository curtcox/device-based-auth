/**
 * Google Workspace HTTP-runtime Add-on, Link Previews and Workspace Studio steps
 * (task B16 GO8/GO9, todo/google_integration.md §12.1–§12.2).
 *
 * Served behind `google_workspace_addon` (default false in production until D35 Marketplace
 * listing and `GOOGLE_WORKSPACE_ADDON_AUDIENCE` are set). Every Google request carries a
 * Google-signed system ID token (Bearer) and user ID token (`authorizationEventObject.userIdToken`);
 * DBA verifies both against Google's JWKS and maps `google|accounts.google.com|<sub>` to an
 * existing linked DBA account via RegistryDO (`identity-account`). Never creates an account, never
 * stores site tokens in Google, and keeps all approvals on `devicebasedauth.org` (VX13).
 */
import { decodeJws } from '../../packages/verify/src/jose.js';
import { verifyJwt } from '../../packages/verify/src/jwt.js';
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { flagEnabled } from '../providers/registry.js';
import { issuerJwks } from './oidc-keys.js';
import { bindChatSpace, forwardChatMessage } from './google-chat-app.js';
import { HOUR_SECONDS } from '../utils/time.js';

const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const PREVIEW_HOSTS = new Set(['hashbin.org', 'cronly.org']);
const STUDIO_ACTIONS = Object.freeze({
  publish_hashbin: { id: 'publish_hashbin', name: 'Publish to hashbin', site: 'hashbin.org', action: 'hashbin:content:write' },
  notify_subetha: { id: 'notify_subetha', name: 'Notify through subetha', site: 'subetha.us', action: 'subetha:publish' },
  schedule_cronly: { id: 'schedule_cronly', name: 'Schedule with cronly', site: 'cronly.org', action: 'cronly:change' }
});
const CHAT_COMMANDS = Object.freeze([
  Object.freeze({ id: 1, name: '/hashbin', description: 'Find or publish content on hashbin.org' }),
  Object.freeze({ id: 2, name: '/cronly', description: 'Check status or run a job on cronly.org' }),
  Object.freeze({ id: 3, name: '/subetha', description: 'Subscribe to a subetha.us topic' })
]);

function requireEnabled(env) {
  assert(flagEnabled(env, 'google_workspace_addon'), 'provider_not_available', 'Google Workspace add-on is not enabled yet (flag google_workspace_addon)', 503);
}

/** Verify a Google-signed OIDC ID token against Google's JWKS. */
async function verifyGoogleIdToken(token, { expectedAud, expectedEmail, env, now }) {
  assert(typeof token === 'string' && token.length > 0 && token.length <= 16384, 'unauthorized', 'Google ID token is required', 401);
  let header; let payload;
  try { ({ header, payload } = decodeJws(token)); } catch { assert(false, 'unauthorized', 'Malformed Google ID token', 401); }
  assert(GOOGLE_ISSUERS.has(payload.iss), 'unauthorized', 'ID token issuer is not Google', 401);
  const jwks = await issuerJwks('https://accounts.google.com', { fetcher: vendorFetch(env), kid: header.kid, now });
  let verified;
  try {
    verified = await verifyJwt(token, jwks, { algs: ['RS256', 'ES256'], issuer: payload.iss, audience: expectedAud, now: Math.floor(now / 1000), maxLifetime: 2 * HOUR_SECONDS });
  } catch (e) { assert(false, 'unauthorized', `Google ID token rejected: ${e.message}`, 401); }
  if (expectedEmail) {
    assert(verified.payload.email === expectedEmail && verified.payload.email_verified !== false, 'unauthorized', 'ID token service account email does not match', 401);
  }
  return verified.payload;
}

/** `GET /workspace-addon/manifest.json` — HTTP-runtime deployment manifest (GO8 §12.1, GO9 §12.2). */
export function workspaceAddonManifest(env) {
  requireEnabled(env);
  const origin = env.APP_ORIGIN;
  const endpoint = `${origin}/workspace-addon/event`;
  return {
    oauthScopes: ['https://www.googleapis.com/auth/workspace.linkpreview'],
    addOns: {
      common: {
        name: 'devicebasedauth.org',
        logoUrl: `${origin}/favicon.svg`,
        homepageTrigger: { runFunction: endpoint },
        openLinkUrlPrefixes: [`${origin}/`, 'https://hashbin.org/', 'https://cronly.org/', 'https://subetha.us/']
      },
      httpOptions: { granularOauthPermissionSupport: 'OPT_IN' },
      gmail: {
        contextualTriggers: [{ unconditional: {}, onTriggerFunction: endpoint }]
      },
      calendar: {
        eventOpenTrigger: { runFunction: endpoint }
      },
      drive: {
        onItemsSelectedTrigger: { runFunction: endpoint }
      },
      docs: {
        homepageTrigger: { runFunction: endpoint },
        linkPreviewTriggers: [
          { runFunction: endpoint, patterns: [{ hostPattern: 'hashbin.org' }, { hostPattern: 'cronly.org' }], labelText: 'Preview on devicebasedauth.org' }
        ],
        createAction: { labelText: 'New hashbin page', runFunction: endpoint }
      },
      sheets: { homepageTrigger: { runFunction: endpoint } },
      slides: { homepageTrigger: { runFunction: endpoint } },
      chat: {
        homepageTrigger: { runFunction: endpoint },
        appCommands: CHAT_COMMANDS.map(cmd => ({
          commandId: cmd.id,
          name: cmd.name,
          description: cmd.description,
          commandType: 'SLASH_COMMAND',
          runFunction: endpoint
        }))
      },
      flows: {
        workflowElements: [
          { id: 'publish_hashbin', name: 'Publish to hashbin', workflowAction: { onExecuteEndpoint: endpoint } },
          { id: 'notify_subetha', name: 'Notify through subetha', workflowAction: { onExecuteEndpoint: endpoint } },
          { id: 'schedule_cronly', name: 'Schedule with cronly', workflowAction: { onExecuteEndpoint: endpoint } },
          { id: 'subetha_topic_trigger', name: 'When a subetha topic receives a message', workflowTrigger: { onTriggerEndpoint: endpoint } }
        ]
      }
    }
  };
}

/** Build a Google Workspace Card v2 button that opens a URL on DBA or a sibling site. */
const openLinkButton = (text, url) => ({
  text,
  onClick: { openLink: { url, openAs: 'FULL_SIZE', onClose: 'RELOAD' } }
});

/** Wrap a Card v2 into a Workspace HTTP-runtime navigation response. */
function cardResponse(header, sections) {
  return {
    action: {
      navigations: [{
        pushCard: { header, sections }
      }]
    }
  };
}

/** Wrap a Card v2 into a Google Chat Workspace add-on `createMessageAction` response (GO6 §10.2). */
function chatCardResponse(cardId, header, sections, text = '') {
  return {
    hostAppDataAction: {
      chatDataAction: {
        createMessageAction: {
          message: {
            ...(text ? { text } : {}),
            cardsV2: [{ cardId, card: { header, sections } }]
          }
        }
      }
    }
  };
}

/** Sanitize user-supplied slash-command arguments (strip control chars, bound length). */
function cleanChatArg(raw) {
  let out = '';
  for (const ch of String(raw ?? '')) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) out += ch;
    if (out.length >= 128) break;
  }
  return out.trim();
}

const isChatEvent = event => Boolean(event?.chat) || String(event?.commonEventObject?.hostApp || '').toUpperCase() === 'CHAT';

/** A chat card with one paragraph and its link buttons. */
const chatLinksCard = (cardId, header, text, buttons) => chatCardResponse(cardId, header, [{ widgets: [{ textParagraph: { text } }, { buttonList: { buttons } }] }]);

function hashbinCard(arg, { who }) {
  const query = arg ? `?q=${encodeURIComponent(arg)}` : '';
  return chatLinksCard('dba-chat-hashbin', { title: 'hashbin.org', subtitle: arg ? `Query: ${arg}` : 'Find or publish content' },
    `Linked DBA account: ${who}. Approvals and spending happen only on devicebasedauth.org.`,
    [openLinkButton(arg ? 'Find on hashbin.org' : 'Open hashbin.org', `https://hashbin.org/${query}`), openLinkButton('Publish on hashbin.org', 'https://hashbin.org/publish')]);
}

function cronlyCard(arg, { who }) {
  const query = arg ? `?job=${encodeURIComponent(arg)}` : '';
  return chatLinksCard('dba-chat-cronly', { title: 'cronly.org', subtitle: arg ? `Job: ${arg}` : 'Schedules & status' },
    `Linked DBA account: ${who}. Job runs and approvals open on cronly.org and devicebasedauth.org.`,
    [openLinkButton('View status on cronly.org', `https://cronly.org/${query}`), openLinkButton('Run or edit on cronly.org', `https://cronly.org/jobs${query}`)]);
}

async function subethaCard(arg, { event, env, account, origin, who }) {
  const manage = openLinkButton('Manage grants on DBA', `${origin}/dashboard.html#connectors`);
  const subscribe = arg.match(/^subscribe(?:\s+(.+))?$/i);
  const topic = cleanChatArg(subscribe ? (subscribe[1] || '') : arg);
  if (!topic) {
    return chatLinksCard('dba-chat-subetha', { title: 'subetha.us', subtitle: 'Subscribe to a topic' },
      `Use /subetha subscribe <topic> to open a topic on subetha.us (linked as ${who}).`, [openLinkButton('Open subetha.us', 'https://subetha.us/'), manage]);
  }
  // Subscribing binds this space to the account, so subetha's `app` mode may post here as the
  // devicebasedauth.org Chat app (google-chat-app.js); off until google_chat_app is on.
  const space = await bindChatSpace(env, account, event);
  const query = `?topic=${encodeURIComponent(topic)}${space ? `&chat_space=${encodeURIComponent(space)}` : ''}`;
  const bound = space ? ` This space (spaces/${space}) is now bound to your devicebasedauth.org account, so a subetha.us google_chat_app endpoint can post here as this app.` : '';
  return chatLinksCard('dba-chat-subetha', { title: 'subetha.us', subtitle: `Topic: ${topic}` },
    `Subscribe this space or inspect "${topic}" on subetha.us (linked as ${who}).${bound}`, [openLinkButton('Subscribe on subetha.us', `https://subetha.us/${query}`), manage]);
}

/** The card each of CHAT_COMMANDS answers with. */
const CHAT_CARDS = { '/hashbin': hashbinCard, '/cronly': cronlyCard, '/subetha': subethaCard };

/** The command a chat event carries (or none) and what follows it. */
function chatCommand(chat) {
  const id = Number(chat.appCommandPayload?.appCommandMetadata?.appCommandId ?? 0);
  const message = chat.messagePayload?.message;
  const text = cleanChatArg(chat.appCommandPayload?.message?.argumentText ?? message?.argumentText ?? message?.text);
  const word = text.split(/\s+/)[0].toLowerCase();
  return { command: CHAT_COMMANDS.find(c => c.id === id || c.name === word), arg: word.startsWith('/') ? cleanChatArg(text.slice(word.length)) : text };
}

/** Build a Google Chat Card v2 response for `/hashbin`, `/cronly`, `/subetha`, or space events (GO6 §10.2). */
async function chatLinkedCard(event, { origin, account, email, env }) {
  const chat = event?.chat || {};
  const who = email || account;
  const { command, arg } = chatCommand(chat);
  if (command) return CHAT_CARDS[command.name](arg, { event, env, account, origin, who });

  // A plain message to the app (no command) in a space this person's account bound: to subetha.
  if (!chat.addedToSpacePayload) {
    const reply = await forwardChatMessage(env, account, event);
    if (reply) return { hostAppDataAction: { chatDataAction: { createMessageAction: { message: { text: reply } } } } };
  }
  return chatLinksCard('dba-chat-help', { title: 'devicebasedauth.org', subtitle: chat.addedToSpacePayload ? 'Added to space' : 'Chat commands' },
    `Connected as ${who}. Available slash commands: /hashbin (find or publish), /cronly (status or run), /subetha subscribe <topic>. Gates and approvals are always answered on devicebasedauth.org.`,
    [openLinkButton('Open DBA dashboard', `${origin}/dashboard.html`), openLinkButton('hashbin.org', 'https://hashbin.org/'), openLinkButton('cronly.org', 'https://cronly.org/'), openLinkButton('subetha.us', 'https://subetha.us/')]);
}

/** Build a link-account prompt when no DBA account is linked to this Google `sub`. */
function unlinkedCard(origin, chatMode = false) {
  const header = { title: 'devicebasedauth.org', subtitle: 'Link your Google account' };
  const sections = [{
    widgets: [
      { textParagraph: { text: 'No devicebasedauth.org account is linked to this Google identity yet. Link it on devicebasedauth.org so this add-on can act under your own grants.' } },
      { buttonList: { buttons: [openLinkButton('Link Google on devicebasedauth.org', `${origin}/dashboard.html#identities`)] } }
    ]
  }];
  return chatMode ? chatCardResponse('dba-chat-unlinked', header, sections) : cardResponse(header, sections);
}

/** Parse and validate a link-preview URL for hashbin.org or cronly.org. */
function parsePreviewUrl(raw) {
  if (typeof raw !== 'string') return null;
  let u; try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || !PREVIEW_HOSTS.has(u.hostname)) return null;
  return u;
}

const text = value => ({ textParagraph: { text: value } });
const labelled = (topLabel, value) => ({ decoratedText: { topLabel, text: value } });
/** A row of buttons from [label, URL] pairs. */
const links = (...pairs) => ({ buttonList: { buttons: pairs.map(([label, url]) => openLinkButton(label, url)) } });
const widgetCard = (title, subtitle, ...widgets) => cardResponse({ title, subtitle }, [{ widgets }]);

/** An id from an event (bounded), and the query string that hands it to a sibling site. */
function eventRef(param, ...ids) {
  const id = ids.find(value => typeof value === 'string')?.slice(0, 128) ?? '';
  return { id, ref: id ? `?${param}=${encodeURIComponent(id)}` : '' };
}

function previewCard(url, who) {
  const site = url.hostname;
  return widgetCard(site, site === 'hashbin.org' ? 'hashbin content' : 'cronly schedule',
    labelled('Resource', url.pathname || '/'), labelled('Linked account', who), links([`Open on ${site}`, url.toString()]));
}

function gmailCard(event) {
  const { id, ref } = eventRef('gmail_message', event?.gmail?.messageId);
  return widgetCard('devicebasedauth.org', 'Gmail actions',
    text(id ? `Message ${id} (body is not read unless you choose to include it).` : 'Choose an action for this message.'),
    links(['Notify through subetha', `https://subetha.us/${ref}`], ['Follow up with cronly', `https://cronly.org/${ref}`], ['Publish attachment to hashbin', `https://hashbin.org/${ref}`]));
}

function calendarCard(event) {
  const { ref } = eventRef('calendar_event', event?.calendar?.id);
  return widgetCard('devicebasedauth.org', 'Calendar actions',
    links(['Remind through subetha', `https://subetha.us/${ref}`], ['Schedule a cronly job', `https://cronly.org/${ref}`]));
}

function driveCard(event, host) {
  const { id, ref } = eventRef('google_file', event?.drive?.selectedItems?.[0]?.id, event?.docs?.id);
  return widgetCard('devicebasedauth.org', `${host || 'Workspace'} publish & sync`,
    text(id ? `File ${id} — imports at its fixed revision with DBA provenance.` : 'Select a file to publish with provenance or keep in sync.'),
    links(['Publish to hashbin', `https://hashbin.org/${ref}`], ['Keep in sync with cronly', `https://cronly.org/${ref}`]));
}

const homeCard = ({ origin, account, email }) => widgetCard('devicebasedauth.org', email || 'Linked account',
  labelled('Connected DBA account', account),
  links(['Open DBA dashboard', `${origin}/dashboard.html`], ['hashbin.org', 'https://hashbin.org/'], ['cronly.org', 'https://cronly.org/'], ['subetha.us', 'https://subetha.us/']));

/** The link a preview event is about, from Docs or from a card's parameters. */
const linkInEvent = event => event?.docs?.matchedUrl?.url ?? event?.commonEventObject?.parameters?.url;

/** Build host-specific Card v2 for a linked DBA account (all approvals stay on devicebasedauth.org). */
function linkedCard(event, who) {
  const host = String(event?.commonEventObject?.hostApp || '').toUpperCase();
  const matchedUrl = parsePreviewUrl(linkInEvent(event));
  if (matchedUrl) return previewCard(matchedUrl, who.email || who.account);
  if (host === 'GMAIL' || event?.gmail) return gmailCard(event);
  if (host === 'CALENDAR' || event?.calendar) return calendarCard(event);
  if (['DRIVE', 'DOCS', 'SHEETS', 'SLIDES'].includes(host) || event?.drive || event?.docs) return driveCard(event, host);
  return homeCard(who);
}

/** What a Workspace Studio step returns, or null when the event is not one. */
function studioAnswer(event, account, env) {
  const studioStepId = event?.workflowAction?.actionId || event?.commonEventObject?.parameters?.workflow_action;
  if (!studioStepId) return null;
  const step = STUDIO_ACTIONS[studioStepId];
  assert(step, 'invalid_request', `Unknown Workspace Studio step ${studioStepId}`, 400);
  return {
    hostAppAction: {
      workflowAction: {
        returnOutputVariablesAction: {
          variableValues: [
            { variableId: 'dba_account', value: account },
            { variableId: 'site', value: step.site },
            { variableId: 'action', value: step.action },
            { variableId: 'connector', value: 'Workspace add-on' },
            { variableId: 'dashboard_url', value: `${env.APP_ORIGIN}/dashboard.html#connectors` }
          ]
        }
      }
    }
  };
}

/**
 * `POST /workspace-addon/event` — HTTP-runtime Workspace Add-on & Workspace Studio callback.
 * Verifies Google system & user ID tokens, maps `google|accounts.google.com|<sub>` without
 * creating accounts, and returns Google Workspace Card v2 or Studio action JSON.
 */
export async function workspaceAddonEvent(request, env, now = Date.now()) {
  requireEnabled(env);
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  assert(match, 'unauthorized', 'Bearer Google system ID token is required', 401);
  const expectedSystemAud = env.GOOGLE_WORKSPACE_ADDON_AUDIENCE || `${env.APP_ORIGIN}/workspace-addon/event`;
  await verifyGoogleIdToken(match[1].trim(), {
    expectedAud: expectedSystemAud,
    expectedEmail: env.GOOGLE_WORKSPACE_ADDON_SERVICE_ACCOUNT || undefined,
    env,
    now
  });

  const event = await readJson(request, 65536);
  assert(event && typeof event === 'object', 'invalid_request', 'Workspace event body must be a JSON object', 400);

  const chatMode = isChatEvent(event);
  const userToken = event?.authorizationEventObject?.userIdToken;
  if (!userToken) return unlinkedCard(env.APP_ORIGIN, chatMode);

  const userClaims = await verifyGoogleIdToken(userToken, {
    expectedAud: env.GOOGLE_WORKSPACE_ADDON_USER_AUDIENCE || expectedSystemAud,
    env,
    now
  });
  assert(typeof userClaims.sub === 'string' && userClaims.sub.length > 0, 'unauthorized', 'Google user ID token is missing sub', 401);

  // Map existing linked Google identity to DBA account — never auto-create an account.
  const lookup = await rpc(env.REGISTRY, 'global', 'identity-account', {
    key: `google|accounts.google.com|${userClaims.sub}`
  });
  if (!lookup?.account) return unlinkedCard(env.APP_ORIGIN, chatMode);

  // Workspace Studio workflowAction step (GO9 §12.2).
  const studio = studioAnswer(event, lookup.account, env);
  if (studio) return studio;

  if (chatMode) return chatLinkedCard(event, { origin: env.APP_ORIGIN, account: lookup.account, email: userClaims.email ?? null, env });

  return linkedCard(event, { origin: env.APP_ORIGIN, account: lookup.account, email: userClaims.email ?? null });
}
