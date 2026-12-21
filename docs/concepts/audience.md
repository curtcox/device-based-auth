---
title: "Audience"
summary: "An audience is a site (a domain name) that credentials are issued for and that verifies them."
links:
  uses: [dba:op/get_api_v1_audiences, dba:op/post_api_v1_audiences, dba:op/post_api_v1_audiences_name_setup, dba:op/post_api_v1_audiences_name_domain_proof, dba:op/post_api_v1_audiences_name_domain_proof_verify]
  see_also: [dba:concept/action, dba:concept/revocation]
---
A credential's `aud` claim lists the audiences it is valid for. A site registers its audience to
publish its action catalog, set a revocation webhook, ask for online decisions and offer sign-in.
A site that publishes a [setup file](https://devicebasedauth.org/docs/site-setup.html) is registered
by entering its domain. [Register your site](https://devicebasedauth.org/docs/site-setup.html) compares every way, including
`dba audiences plan` and `apply` from a file. Without a setup file, registering proves control of the domain with a `/.well-known/devicebasedauth.json` file.
Automation can request a 15-minute proof, publish it at the exact hostname, then check the public
document through REST or MCP before registering. Registration checks the document again. See the
[domain proof contract](https://github.com/curtcox/device-based-auth/blob/main/spec/domain-proof.md)
for authentication, costs and response codes.

**Letting an AI client change it.** An MCP client connected over OAuth that asks for `audiences:write` may
register and change only the sites its owner names on the consent page, spending at most the monthly limit set
there; with none named it is connected without that permission. The dashboard's API keys page shows the names.
A device credential limits the same thing with `resources` and `limits.spend_usd_per_month` in its grant.

**Who may issue credentials for it.** By default any account may give its own devices a site's
actions, and the site tells accounts apart by the credential's `acct`. A site's owner may instead set
`grantable_by` to `"owner"` (or a list of accounts): then every device that uses the site holds a
credential the owner issued, by approving that device's enrollment request, whoever owns the device.
Either way a person can still limit which of their devices they let use the site. Narrowing the
setting stops credentials other accounts already issued from being renewed or used online, and
verifiers that load the site's record refuse them (`403 grantor_not_accepted`). See
[spec/grantors.md](https://github.com/curtcox/device-based-auth/blob/main/spec/grantors.md).
