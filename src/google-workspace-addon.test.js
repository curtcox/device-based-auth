import { describe, it, expect, beforeEach } from 'vitest';
import { generateKeyPair, exportPublicJwk } from '../packages/verify/src/jose.js';
import { signJwt } from '../packages/verify/src/jwt.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { testEnv, call } from '../test-utils/env.js';

// STATUS B16 GO8/GO9 §12.1–§12.2: Google Workspace HTTP-runtime Add-on, link previews & Studio steps.

beforeEach(() => clearIssuerKeys());

async function makeGoogleSigner() {
  const pair = await generateKeyPair(false);
  const pub = await exportPublicJwk(pair.publicKey);
  const jwk = { ...pub, kid: 'goog-test-1', alg: 'ES256', use: 'sig' };
  const fetcher = async url => {
    const s = String(url);
    if (s.endsWith('/.well-known/openid-configuration')) {
      return Response.json({ issuer: 'https://accounts.google.com', jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs' });
    }
    if (s.includes('oauth2/v3/certs')) {
      return Response.json({ keys: [jwk] });
    }
    return new Response('not found', { status: 404 });
  };
  const sign = async claims => {
    const now = Math.floor(Date.now() / 1000);
    return signJwt(
      { alg: 'ES256', kid: jwk.kid, typ: 'JWT' },
      { iss: 'https://accounts.google.com', iat: now, exp: now + 300, ...claims },
      pair.privateKey
    );
  };
  return { fetcher, sign };
}

describe('Google Workspace HTTP-runtime Add-on (GO8/GO9 §12.1–§12.2)', () => {
  it('gates manifest and event routes behind google_workspace_addon', async () => {
    const envOff = await testEnv({ PROVIDER_FLAGS: JSON.stringify({ google_workspace_addon: false }) });
    expect((await call(envOff, 'GET', '/workspace-addon/manifest.json')).status).toBe(503);
    expect((await call(envOff, 'POST', '/workspace-addon/event', { body: {} })).status).toBe(503);
  });

  it('serves the HTTP-runtime manifest with Workspace hosts, link previews, and Studio steps', async () => {
    const env = await testEnv();
    const res = await call(env, 'GET', '/workspace-addon/manifest.json');
    expect(res.status).toBe(200);
    expect(res.body.addOns.common.name).toBe('devicebasedauth.org');
    expect(res.body.addOns.httpOptions.granularOauthPermissionSupport).toBe('OPT_IN');
    expect(res.body.addOns.docs.linkPreviewTriggers[0].patterns.map(p => p.hostPattern)).toEqual(['hashbin.org', 'cronly.org']);
    expect(res.body.addOns.flows.workflowElements.map(w => w.id)).toEqual([
      'publish_hashbin', 'notify_subetha', 'schedule_cronly', 'subetha_topic_trigger'
    ]);
    expect(res.body.addOns.chat.appCommands.map(c => c.name)).toEqual(['/hashbin', '/cronly', '/subetha']);
  });

  it('verifies Google ID tokens, prompts unlinked users without creating accounts, and serves host cards + Studio actions', async () => {
    const google = await makeGoogleSigner();
    const env = await testEnv({
      GOOGLE_WORKSPACE_ADDON_SERVICE_ACCOUNT: 'addon@gserviceaccount.com',
      PROVIDER_FETCH: google.fetcher
    });
    const eventAud = `${env.APP_ORIGIN}/workspace-addon/event`;
    const systemToken = await google.sign({ aud: eventAud, email: 'addon@gserviceaccount.com', email_verified: true, sub: 'sys-1' });
    const headers = { Authorization: `Bearer ${systemToken}` };

    // Missing or wrong-audience Bearer token is rejected.
    expect((await call(env, 'POST', '/workspace-addon/event', { body: {} })).status).toBe(401);
    const badAudToken = await google.sign({ aud: 'https://other.example/event', email: 'addon@gserviceaccount.com', sub: 'sys-1' });
    expect((await call(env, 'POST', '/workspace-addon/event', { headers: { Authorization: `Bearer ${badAudToken}` }, body: {} })).status).toBe(401);

    // Unlinked Google sub gets a link-account card and no DBA account is created.
    const unlinkedUserToken = await google.sign({ aud: eventAud, sub: 'goog-unlinked-1', email: 'new@example.com' });
    const unlinkedRes = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: { authorizationEventObject: { userIdToken: unlinkedUserToken }, commonEventObject: { hostApp: 'GMAIL' } }
    });
    expect(unlinkedRes.status).toBe(200);
    const unlinkedCard = unlinkedRes.body.action.navigations[0].pushCard;
    expect(unlinkedCard.header.subtitle).toMatch(/Link your Google account/);
    expect(unlinkedCard.sections[0].widgets[1].buttonList.buttons[0].onClick.openLink.url).toBe(`${env.APP_ORIGIN}/dashboard.html#identities`);

    // Link Alice's DBA account to Google sub 109876543210987654321.
    const linked = await call(env, 'POST', '/api/v1/dev/identities', {
      auth: 'alice',
      body: { provider: 'google', instance: 'accounts.google.com', subject: '109876543210987654321', display: { email: 'alice@example.com' } }
    });
    expect(linked.status).toBe(200);
    const aliceToken = await google.sign({ aud: eventAud, sub: '109876543210987654321', email: 'alice@example.com' });

    // Gmail contextual card.
    const gmailRes = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: { authorizationEventObject: { userIdToken: aliceToken }, commonEventObject: { hostApp: 'GMAIL' }, gmail: { messageId: 'msg-777' } }
    });
    expect(gmailRes.status).toBe(200);
    const gmailButtons = gmailRes.body.action.navigations[0].pushCard.sections[0].widgets[1].buttonList.buttons;
    expect(gmailButtons.map(b => b.text)).toEqual(['Notify through subetha', 'Follow up with cronly', 'Publish attachment to hashbin']);
    expect(gmailButtons[0].onClick.openLink.url).toContain('gmail_message=msg-777');

    // Docs link preview for hashbin.org.
    const previewRes = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: { authorizationEventObject: { userIdToken: aliceToken }, commonEventObject: { hostApp: 'DOCS' }, docs: { matchedUrl: { url: 'https://hashbin.org/abc123' } } }
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.action.navigations[0].pushCard.header).toEqual({ title: 'hashbin.org', subtitle: 'hashbin content' });

    // Non-sibling URL is not previewed as a site card.
    const nonPreviewRes = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: { authorizationEventObject: { userIdToken: aliceToken }, commonEventObject: { hostApp: 'DOCS' }, docs: { id: 'doc-9', matchedUrl: { url: 'https://evil.example/phish' } } }
    });
    expect(nonPreviewRes.status).toBe(200);
    expect(nonPreviewRes.body.action.navigations[0].pushCard.header.title).toBe('devicebasedauth.org');

    // Drive selected item card.
    const driveRes = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: { authorizationEventObject: { userIdToken: aliceToken }, commonEventObject: { hostApp: 'DRIVE' }, drive: { selectedItems: [{ id: 'file-99' }] } }
    });
    expect(driveRes.status).toBe(200);
    expect(JSON.stringify(driveRes.body)).toContain('google_file=file-99');

    // Workspace Studio workflowAction step.
    const studioRes = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: { authorizationEventObject: { userIdToken: aliceToken }, workflowAction: { actionId: 'publish_hashbin' } }
    });
    expect(studioRes.status).toBe(200);
    const vars = studioRes.body.hostAppAction.workflowAction.returnOutputVariablesAction.variableValues;
    expect(vars).toEqual(expect.arrayContaining([
      { variableId: 'site', value: 'hashbin.org' },
      { variableId: 'action', value: 'hashbin:content:write' },
      { variableId: 'connector', value: 'Workspace add-on' }
    ]));

    // Unknown Studio step rejected.
    const badStudio = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: { authorizationEventObject: { userIdToken: aliceToken }, workflowAction: { actionId: 'unknown_step' } }
    });
    expect(badStudio.status).toBe(400);

    // Google Chat app (GO6 §10.2): unlinked user gets a Chat Card v2 linking to DBA (no account created).
    const chatUnlinked = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: {
        authorizationEventObject: { userIdToken: unlinkedUserToken },
        commonEventObject: { hostApp: 'CHAT' },
        chat: { appCommandPayload: { appCommandMetadata: { appCommandId: 1 } } }
      }
    });
    expect(chatUnlinked.status).toBe(200);
    const chatUnlinkedCard = chatUnlinked.body.hostAppDataAction.chatDataAction.createMessageAction.message.cardsV2[0];
    expect(chatUnlinkedCard.cardId).toBe('dba-chat-unlinked');
    expect(chatUnlinkedCard.card.sections[0].widgets[1].buttonList.buttons[0].onClick.openLink.url).toBe(`${env.APP_ORIGIN}/dashboard.html#identities`);

    // Google Chat slash commands: /hashbin, /cronly, /subetha subscribe <topic>.
    const chatHashbin = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: {
        authorizationEventObject: { userIdToken: aliceToken },
        commonEventObject: { hostApp: 'CHAT' },
        chat: {
          appCommandPayload: {
            appCommandMetadata: { appCommandId: 1 },
            message: { argumentText: ' release-notes ' }
          }
        }
      }
    });
    expect(chatHashbin.status).toBe(200);
    const hashbinCard = chatHashbin.body.hostAppDataAction.chatDataAction.createMessageAction.message.cardsV2[0];
    expect(hashbinCard.cardId).toBe('dba-chat-hashbin');
    expect(hashbinCard.card.sections[0].widgets[1].buttonList.buttons[0].onClick.openLink.url).toBe('https://hashbin.org/?q=release-notes');

    const chatCronly = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: {
        authorizationEventObject: { userIdToken: aliceToken },
        chat: { messagePayload: { message: { text: '/cronly nightly-sync' } } }
      }
    });
    expect(chatCronly.status).toBe(200);
    const cronlyCard = chatCronly.body.hostAppDataAction.chatDataAction.createMessageAction.message.cardsV2[0];
    expect(cronlyCard.cardId).toBe('dba-chat-cronly');
    expect(cronlyCard.card.sections[0].widgets[1].buttonList.buttons[0].onClick.openLink.url).toBe('https://cronly.org/?job=nightly-sync');

    const chatSubetha = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: {
        authorizationEventObject: { userIdToken: aliceToken },
        chat: {
          appCommandPayload: {
            appCommandMetadata: { appCommandId: 3 },
            message: { argumentText: 'subscribe ops-alerts' }
          }
        }
      }
    });
    expect(chatSubetha.status).toBe(200);
    const subethaCard = chatSubetha.body.hostAppDataAction.chatDataAction.createMessageAction.message.cardsV2[0];
    expect(subethaCard.cardId).toBe('dba-chat-subetha');
    expect(subethaCard.card.sections[0].widgets[1].buttonList.buttons[0].onClick.openLink.url).toBe('https://subetha.org/?topic=ops-alerts');

    // Added-to-space help card.
    const chatWelcome = await call(env, 'POST', '/workspace-addon/event', {
      headers,
      body: {
        authorizationEventObject: { userIdToken: aliceToken },
        chat: { addedToSpacePayload: { space: { name: 'spaces/AAA' } } }
      }
    });
    expect(chatWelcome.status).toBe(200);
    expect(chatWelcome.body.hostAppDataAction.chatDataAction.createMessageAction.message.cardsV2[0].cardId).toBe('dba-chat-help');
  });
});
