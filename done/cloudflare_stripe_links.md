# Cloudflare and Stripe links: can DBA avoid stored vendor keys?

Status: **research done 2026-12-18** (task `^cloudflare-stripe-links`, requested in
[todo/owner_requests.md](../todo/owner_requests.md)). Building any of it needs an owner
decision; the follow-up tasks are listed at the end.

## Question

A site that manages Cloudflare or Stripe stores a Cloudflare API token and a Stripe restricted
key. Could either vendor
accept a federated identity (an OIDC token DBA issues, as GitHub, Google and Microsoft do), or
could DBA mint short-lived, narrowly scoped vendor credentials per operation, the way provider
links do today (`src/providers/links/`)?

## Cloudflare

**Federation into the Cloudflare API: not offered.** The Cloudflare API takes API tokens and
global keys only. The open community feature request for OIDC workload identity federation is
still open, and the two open-source brokers below exist because of that gap.

**Cloudflare's new OIDC bindings go the other way.** The `federated_credentials` and
`oidc_tokens` Worker bindings (open beta from 2026-12-16) make Cloudflare an OIDC *issuer* for a
Worker, so that Worker can reach AWS, Google Cloud, OpenAI, Anthropic and others without stored
keys. That matters to DBA's own Workers, which could reach AWS/Google/Anthropic/OpenAI that way,
but it does not let anyone call the Cloudflare API without a Cloudflare token.

**Short-lived scoped tokens: yes, by minting them.** An account-owned token with *Account API
Tokens Write* can create tokens through the API (`POST /accounts/{id}/tokens`), each with:

- its own permission groups and resources (one zone, one Worker script, one R2 bucket and so on);
- `not_before` and `expires_on`, so it lives a few minutes;
- `condition.request_ip.in` / `not_in`, so it works only from listed addresses.

It can then be revoked when the job ends. This is what
[cf-contrib/cloudflare-sts](https://github.com/cf-contrib/cloudflare-sts) and
[cf-contrib/cf-oidc-auth](https://github.com/cf-contrib/cf-oidc-auth) do: a Worker the user runs
holds that one token and trades an OIDC token (GitHub Actions, GitLab CI, *or any issuer you
list*) for a short-lived child token after checking a policy.

The catch: the parent token can create a token with any permission in the account, so whoever
holds it holds the account. Minting moves the long-lived secret; it does not remove it.

**Two ways DBA could use this:**

1. **A Cloudflare link in DBA** (like the Twilio and ElevenLabs links, `secret: true`): the owner
   gives DBA an account-owned token with *Account API Tokens Write*, sealed by the account's object.
   A device whose grant allows, say, `cloudflare:workers:deploy` on one script asks the link; DBA
   mints a token for exactly that permission group and resource, 5–15 minutes, limited to the
   device's address when it is known, and revokes it afterwards. DBA then holds an account-wide
   Cloudflare secret for each user: a high-value target, and the first link whose secret can do
   more than the operations DBA allows.
2. **DBA as the issuer for the user's own broker**: the owner runs cloudflare-sts (or a similar
   Worker) in their account and lists DBA's workload issuer (`https://devicebasedauth.org/workload`,
   `src/services/workload-issuer.js`, already trusted by Google, Entra, Anthropic and OpenAI) as a
   trusted issuer. A device whose grant allows it asks DBA for a five-minute workload token for
   the broker's audience, presents it to the broker, and gets a short-lived Cloudflare token. DBA
   holds no Cloudflare secret; the user's broker does, in their own Secrets Store. DBA's part is a
   small generic link kind ("OIDC broker": an audience URL and the subject DBA signs), docs and a
   tested example against the broker's policy format, not new custody. The same link would serve
   any other broker that trusts an OIDC issuer.

**Recommendation:** option 2 first: it needs no new secret custody and works today. Consider
option 1 only if several users ask for it, and then only with the parent token's own permissions
kept to what the link may mint.

## Stripe

**Federation: in private preview, not for DBA as the issuer.** Stripe's Workload Identity
Federation trades a cloud identity token for a Stripe access token that lasts one hour, scoped
to a *service principal* the user creates in Stripe that trusts that identity (issuer and
subject). During the preview the documented identities are Google Cloud (Ruby SDK) and AWS;
nothing confirms other OIDC issuers. DBA cannot be the trusted issuer today. If Stripe opens it
to any OIDC issuer, a DBA workload token could be traded directly, with no secret anywhere:
watch for that.

**Short-lived tokens through a Stripe App: possible, coarse.** If DBA registered a public Stripe
App, an owner would install it (consenting to the permissions in its manifest) and DBA would get
an access token that lasts one hour and a refresh token that lasts a year and rotates on every
use. DBA could then hand out one-hour access tokens per operation, the same shape as the GitHub
and Microsoft links. Limits:

- the permissions are the app's, the same for every install; they cannot be narrowed per
  operation or per device, and an hour is the shortest life;
- the app must be published and pass Stripe's app review (an owner task: account, listing,
  review, terms);
- DBA would hold a refresh token per installing account, like other OAuth links.

**Restricted keys: not short-lived, mostly not programmable.** Restricted keys are made in the
Dashboard and do not expire on their own (an expiry exists only as a migration window of up to
7 days). A v2 API Keys endpoint can create keys for an app's users, but only for approved Stripe
Apps, in preview.

**Recommendation:** record Stripe as **unsupported for now** for per-operation scoped credentials.
Sites keep a restricted key, as narrow as the Dashboard allows. Revisit when Stripe's
federation accepts other OIDC issuers (then DBA tokens could be traded directly) or if the
owner wants a published Stripe App for one-hour app-wide tokens.

## Follow-up tasks

- `^oidc-broker-links`: a generic link whose workload tokens a user-run broker trusts, with a
  tested Cloudflare example (option 2 above). Needs an owner go-ahead.
- `^stripe-wif-watch`: when Stripe Workload Identity Federation accepts any OIDC issuer, trade
  DBA workload tokens for Stripe access tokens. Waits on Stripe.

## Sources

- Cloudflare Worker OIDC bindings, December 2026: news coverage at
  <https://news.sulat.com/2026/12/17/cloudflare-workers-oidc/> and
  <https://machineherald.io/article/2026-12/18-cloudflare-launches-oidc-and-federated-credential-bindings-for-workers-removing-static-api-keys-to-aws-google-cloud-and-ai-providers/>
  (the Cloudflare docs host was not reachable from this session; confirm against
  developers.cloudflare.com before building).
- Cloudflare token creation: <https://developers.cloudflare.com/fundamentals/api/how-to/create-via-api/>,
  <https://developers.cloudflare.com/api/resources/user/subresources/tokens/methods/create/>, and
  the `cloudflare_api_token` Terraform resource docs.
- Brokers: <https://github.com/cf-contrib/cloudflare-sts> (README read 2026-12-18),
  <https://github.com/cf-contrib/cf-oidc-auth>; feature request:
  <https://community.cloudflare.com/t/openid-connect-authentication-for-cloudflare-api/492897>.
- Stripe: <https://docs.stripe.com/workload-identity-federation>,
  <https://docs.stripe.com/workload-identity-federation/google-cloud>,
  <https://docs.stripe.com/stripe-apps/api-authentication/oauth>,
  <https://docs.stripe.com/keys/restricted-api-keys>,
  <https://docs.stripe.com/stripe-apps/api-authentication/managed-api-keys> (seen through search
  results; docs.stripe.com was not reachable from this session).
