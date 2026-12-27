---
title: "Provider link"
summary: "A provider link connects your account to a vendor (Google Cloud, Azure, Anthropic, OpenAI, or Cloudflare through a token broker) without storing a vendor secret."
vendors: [google, microsoft, anthropic, openai, cloudflare]
links:
  uses: [dba:op/get_api_v1_links, dba:op/post_api_v1_links, dba:op/post_api_v1_links_id_token]
  see_also: [dba:concept/broker, dba:concept/trust-policy]
---
Links use the vendor's workload identity federation or organisation setup. DBA mints short-lived
vendor tokens through the link, and the model [brokers](dba:concept/broker) call vendors through
it. Each link can carry a monthly cap.

A vendor with no workload identity federation of its own, such as Cloudflare, is reached through
an OIDC broker you run (provider `oidc_broker`, for example cloudflare-sts in your own Cloudflare
account). The broker holds the vendor secret; DBA is one of its OIDC providers. The link's setup
gives the broker's `config.toml` provider entry and a Cedar policy that admits only the link's
subject, and the weekly negative probe refuses the link if the broker also accepts another one.
The operation is `token`: the broker's short-lived token for the profiles named in `scope`. Such
links need the flag `oidc_broker_links` turned on (`GET /api/v1/providers`).
