---
title: "Model broker"
summary: "The model brokers forward a device’s model calls (Claude, OpenAI, Gemini, Azure) through your provider link or balance, enforcing the grant’s caveats."
vendors: [anthropic, openai, google, microsoft]
links:
  uses: [dba:op/post_api_v1_claude_messages, dba:op/post_api_v1_openai_responses]
  see_also: [dba:concept/provider-link, dba:concept/caveat]
---
The device never holds a vendor key. Each call is checked against the credential's model
[caveats](dba:concept/caveat) (output tokens, payers, links, tools) and charged a broker fee;
the vendor bills its own usage unless the operator pays and charges your balance.
