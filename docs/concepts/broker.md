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
the vendor bills its own usage to you. The payers `linked` and `balance` need their feature turned on
where you call (`GET /api/v1/providers`, flags `anthropic_linked_billing` and `operator_payers`);
with `balance`, the operator pays the vendor and charges your balance.
