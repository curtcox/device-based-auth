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

/** Build a Google Chat Card v2 response for `/hashbin`, `/cronly`, `/subetha`, or space events (GO6 §10.2). */
async function chatLinkedCard(event, { origin, account, email, env }) {
  const chat = event?.chat || {};
  const cmdId = Number(chat?.appCommandPayload?.appCommandMetadata?.appCommandId ?? 0);
  const rawMsg = chat?.appCommandPayload?.message?.argumentText
    ?? chat?.messagePayload?.message?.argumentText
    ?? chat?.messagePayload?.message?.text
    ?? '';
  const cleaned = cleanChatArg(rawMsg);
  const firstToken = cleaned.split(/\s+/)[0]?.toLowerCase() || '';
  const argAfterCmd = firstToken.startsWith('/') ? cleanChatArg(cleaned.slice(firstToken.length)) : cleaned;

  const resolvedCmd = cmdId === 1 || firstToken === '/hashbin' ? 'hashbin'
    : cmdId === 2 || firstToken === '/cronly' ? 'cronly'
    : cmdId === 3 || firstToken === '/subetha' ? 'subetha'
    : null;

  if (resolvedCmd === 'hashbin') {
    const query = argAfterCmd ? `?q=${encodeURIComponent(argAfterCmd)}` : '';
    return chatCardResponse(
      'dba-chat-hashbin',
      { title: 'hashbin.org', subtitle: argAfterCmd ? `Query: ${argAfterCmd}` : 'Find or publish content' },
      [{
        widgets: [
          { textParagraph: { text: `Linked DBA account: ${email || account}. Approvals and spending happen only on devicebasedauth.org.` } },
          {
            buttonList: {
              buttons: [
                openLinkButton(argAfterCmd ? 'Find on hashbin.org' : 'Open hashbin.org', `https://hashbin.org/${query}`),
                openLinkButton('Publish on hashbin.org', 'https://hashbin.org/publish')
              ]
            }
          }
        ]
      }]
    );
  }

  if (resolvedCmd === 'cronly') {
    const query = argAfterCmd ? `?job=${encodeURIComponent(argAfterCmd)}` : '';
    return chatCardResponse(
      'dba-chat-cronly',
      { title: 'cronly.org', subtitle: argAfterCmd ? `Job: ${argAfterCmd}` : 'Schedules & status' },
      [{
        widgets: [
          { textParagraph: { text: `Linked DBA account: ${email || account}. Job runs and approvals open on cronly.org and devicebasedauth.org.` } },
          {
            buttonList: {
              buttons: [
                openLinkButton('View status on cronly.org', `https://cronly.org/${query}`),
                openLinkButton('Run or edit on cronly.org', `https://cronly.org/jobs${query}`)
              ]
            }
          }
        ]
      }]
    );
  }

  if (resolvedCmd === 'subetha') {
    const subMatch = argAfterCmd.match(/^subscribe(?:\s+(.+))?$/i);
    const topic = cleanChatArg(subMatch ? (subMatch[1] || '') : argAfterCmd);
    // Subscribing binds this space to the account, so subetha's `app` mode may post here as the
    // devicebasedauth.org Chat app (google-chat-app.js); off until google_chat_app is on.
    const space = topic ? await bindChatSpace(env, account, event) : null;
    const query = topic ? `?topic=${encodeURIComponent(topic)}${space ? `&chat_space=${encodeURIComponent(space)}` : ''}` : '';
    const bound = space ? ` This space (spaces/${space}) is now bound to your devicebasedauth.org account, so a subetha.us google_chat_app endpoint can post here as this app.` : '';
    return chatCardResponse(
      'dba-chat-subetha',
      { title: 'subetha.us', subtitle: topic ? `Topic: ${topic}` : 'Subscribe to a topic' },
      [{
        widgets: [
          { textParagraph: { text: topic ? `Subscribe this space or inspect "${topic}" on subetha.us (linked as ${email || account}).${bound}` : `Use /subetha subscribe <topic> to open a topic on subetha.us (linked as ${email || account}).` } },
          {
            buttonList: {
              buttons: [
                openLinkButton(topic ? 'Subscribe on subetha.us' : 'Open subetha.us', `https://subetha.us/${query}`),
                openLinkButton('Manage grants on DBA', `${origin}/dashboard.html#connectors`)
              ]
            }
          }
        ]
      }]
    );
  }

  // A plain message to the app (no command) in a space this person's account bound: to subetha.
  if (!resolvedCmd && !chat?.addedToSpacePayload) {
    const reply = await forwardChatMessage(env, account, event);
    if (reply) return { hostAppDataAction: { chatDataAction: { createMessageAction: { message: { text: reply } } } } };
  }

  return chatCardResponse(
    'dba-chat-help',
    { title: 'devicebasedauth.org', subtitle: chat?.addedToSpacePayload ? 'Added to space' : 'Chat commands' },
    [{
      widgets: [
        { textParagraph: { text: `Connected as ${email || account}. Available slash commands: /hashbin (find or publish), /cronly (status or run), /subetha subscribe <topic>. Gates and approvals are always answered on devicebasedauth.org.` } },
        {
          buttonList: {
            buttons: [
              openLinkButton('Open DBA dashboard', `${origin}/dashboard.html`),
              openLinkButton('hashbin.org', 'https://hashbin.org/'),
              openLinkButton('cronly.org', 'https://cronly.org/'),
              openLinkButton('subetha.us', 'https://subetha.us/')
            ]
          }
        }
      ]
    }]
  );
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

/** Build host-specific Card v2 for a linked DBA account (all approvals stay on devicebasedauth.org). */
function linkedCard(event, { origin, account, email }) {
  const host = String(event?.commonEventObject?.hostApp || '').toUpperCase();
  const matchedUrl = parsePreviewUrl(event?.docs?.matchedUrl?.url ?? event?.commonEventObject?.parameters?.url);
  if (matchedUrl) {
    const site = matchedUrl.hostname;
    const label = site === 'hashbin.org' ? 'hashbin content' : 'cronly schedule';
    return cardResponse(
      { title: site, subtitle: label },
      [{
        widgets: [
          { decoratedText: { topLabel: 'Resource', text: matchedUrl.pathname || '/' } },
          { decoratedText: { topLabel: 'Linked account', text: email || account } },
          { buttonList: { buttons: [openLinkButton(`Open on ${site}`, matchedUrl.toString())] } }
        ]
      }]
    );
  }

  if (host === 'GMAIL' || event?.gmail) {
    const msgId = typeof event?.gmail?.messageId === 'string' ? event.gmail.messageId.slice(0, 128) : '';
    const ref = msgId ? `?gmail_message=${encodeURIComponent(msgId)}` : '';
    return cardResponse(
      { title: 'devicebasedauth.org', subtitle: 'Gmail actions' },
      [{
        widgets: [
          { textParagraph: { text: msgId ? `Message ${msgId} (body is not read unless you choose to include it).` : 'Choose an action for this message.' } },
          {
            buttonList: {
              buttons: [
                openLinkButton('Notify through subetha', `https://subetha.us/${ref}`),
                openLinkButton('Follow up with cronly', `https://cronly.org/${ref}`),
                openLinkButton('Publish attachment to hashbin', `https://hashbin.org/${ref}`)
              ]
            }
          }
        ]
      }]
    );
  }

  if (host === 'CALENDAR' || event?.calendar) {
    const calId = typeof event?.calendar?.id === 'string' ? event.calendar.id.slice(0, 128) : '';
    const ref = calId ? `?calendar_event=${encodeURIComponent(calId)}` : '';
    return cardResponse(
      { title: 'devicebasedauth.org', subtitle: 'Calendar actions' },
      [{
        widgets: [
          {
            buttonList: {
              buttons: [
                openLinkButton('Remind through subetha', `https://subetha.us/${ref}`),
                openLinkButton('Schedule a cronly job', `https://cronly.org/${ref}`)
              ]
            }
          }
        ]
      }]
    );
  }

  if (['DRIVE', 'DOCS', 'SHEETS', 'SLIDES'].includes(host) || event?.drive || event?.docs) {
    const fileId = typeof event?.drive?.selectedItems?.[0]?.id === 'string'
      ? event.drive.selectedItems[0].id.slice(0, 128)
      : (typeof event?.docs?.id === 'string' ? event.docs.id.slice(0, 128) : '');
    const ref = fileId ? `?google_file=${encodeURIComponent(fileId)}` : '';
    return cardResponse(
      { title: 'devicebasedauth.org', subtitle: `${host || 'Workspace'} publish & sync` },
      [{
        widgets: [
          { textParagraph: { text: fileId ? `File ${fileId} — imports at its fixed revision with DBA provenance.` : 'Select a file to publish with provenance or keep in sync.' } },
          {
            buttonList: {
              buttons: [
                openLinkButton('Publish to hashbin', `https://hashbin.org/${ref}`),
                openLinkButton('Keep in sync with cronly', `https://cronly.org/${ref}`)
              ]
            }
          }
        ]
      }]
    );
  }

  return cardResponse(
    { title: 'devicebasedauth.org', subtitle: email || 'Linked account' },
    [{
      widgets: [
        { decoratedText: { topLabel: 'Connected DBA account', text: account } },
        {
          buttonList: {
            buttons: [
              openLinkButton('Open DBA dashboard', `${origin}/dashboard.html`),
              openLinkButton('hashbin.org', 'https://hashbin.org/'),
              openLinkButton('cronly.org', 'https://cronly.org/'),
              openLinkButton('subetha.us', 'https://subetha.us/')
            ]
          }
        }
      ]
    }]
  );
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
  const studioStepId = event?.workflowAction?.actionId || event?.commonEventObject?.parameters?.workflow_action;
  if (studioStepId) {
    const step = STUDIO_ACTIONS[studioStepId];
    assert(step, 'invalid_request', `Unknown Workspace Studio step ${studioStepId}`, 400);
    return {
      hostAppAction: {
        workflowAction: {
          returnOutputVariablesAction: {
            variableValues: [
              { variableId: 'dba_account', value: lookup.account },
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

  if (chatMode) return chatLinkedCard(event, { origin: env.APP_ORIGIN, account: lookup.account, email: userClaims.email ?? null, env });

  return linkedCard(event, { origin: env.APP_ORIGIN, account: lookup.account, email: userClaims.email ?? null });
}
