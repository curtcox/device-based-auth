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
by entering its domain. Otherwise, registering proves control of the domain with a `/.well-known/devicebasedauth.json` file.
Automation can request a 15-minute proof, publish it at the exact hostname, then check the public
document through REST or MCP before registering. Registration checks the document again. See the
[domain proof contract](https://github.com/curtcox/device-based-auth/blob/main/spec/domain-proof.md)
for authentication, costs and response codes.
