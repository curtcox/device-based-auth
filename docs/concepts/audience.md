---
title: "Audience"
summary: "An audience is a site (a domain name) that credentials are issued for and that verifies them."
links:
  uses: [dba:op/get_api_v1_audiences, dba:op/post_api_v1_audiences]
  see_also: [dba:concept/action, dba:concept/revocation]
---
A credential's `aud` claim lists the audiences it is valid for. A site registers its audience to
publish its action catalog, set a revocation webhook, ask for online decisions and offer sign-in.
Registering proves control of the domain with a `/.well-known/devicebasedauth.json` file.
