---
title: "Provider link"
summary: "A provider link connects your account to a vendor (Google Cloud, Azure, Anthropic, OpenAI) without storing a vendor secret."
vendors: [google, microsoft, anthropic, openai]
links:
  uses: [dba:op/get_api_v1_links, dba:op/post_api_v1_links, dba:op/post_api_v1_links_id_token]
  see_also: [dba:concept/broker, dba:concept/trust-policy]
---
Links use the vendor's workload identity federation or organisation setup. DBA mints short-lived
vendor tokens through the link, and the model [brokers](dba:concept/broker) call vendors through
it. Each link can carry a monthly cap.
