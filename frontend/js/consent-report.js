/**
 * What a problem report says about the request a consent page was opened with: enough to find a
 * refusal's cause. It names only what is ours: an app known to devicebasedauth.org, the kind of
 * place it asked for and the scopes DBA itself defines. What an app or a site named is only counted.
 */
import { noteForReport } from './report-offer.js';

/** DBA's own scopes that are no permissions of an app: signing in, staying connected and Claude's organization setup. */
const OWN_SCOPES = ['openid', 'profile', 'email', 'github', 'device', 'offline_access', 'ema_issuer:manage'];

/** An app's request to use the account. `asked`: its scopes; `refused`: those that nothing here offers. */
export function noteAppRequest(client, asked, refused) {
  const site = client.connector;
  noteRequest({
    app: client.known?.id ?? 'not known here',
    target: !site ? 'devicebasedauth.org' : site.gateway ? 'the gateway' : site.third_party ? 'a registered site' : 'a built-in site',
    ours: Object.keys(client.scopes ?? {}), asked, refused
  });
}

/** A site's request to sign the person in. */
export function noteSiteRequest(client, asked) {
  noteRequest({ app: 'none', target: client.first_party ? 'a built-in site' : 'a registered site', ours: [], asked, refused: [] });
}

function noteRequest({ app, target, ours, asked, refused }) {
  const own = new Set([...OWN_SCOPES, ...ours]);
  // With a dot, because the reports client takes "credentials:read" for a secret and its value, and
  // own_, because it takes a long word after dba_ for a key.
  const named = scopes => [...new Set(scopes)].filter(scope => own.has(scope)).map(scope => scope.replace(':', '.')).join(', ') || 'none';
  const counted = scopes => new Set(scopes.filter(scope => !own.has(scope))).size;
  noteForReport('asked for consent', {
    app, target, own_scopes: named(asked), other_scopes: counted(asked),
    own_scopes_not_offered: named(refused), other_scopes_not_offered: counted(refused)
  });
}
