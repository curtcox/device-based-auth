---
name: balances-and-spend
description: Read the owner's prepaid balances on hashbin.org and cronly.org and explain what this connection can spend, before a task that costs money.
---

# Balances and spend

Each site keeps its own prepaid balance; devicebasedauth.org keeps one more for sign-in and
permission operations, including each gateway call.

## Steps

1. `hashbin_balance` and `cronly_balance` read those sites' balances (cronly's includes money held
   for runs in progress).
2. `explain_setup` says which sites this connection reaches and what it may do there.
3. Compare the balances with the prices you were quoted (`cronly_quote`, `subetha_estimate_cost`)
   and tell the owner before a task would use most of a balance.

## Rules

- Never ask for card numbers or try to buy credit. Top-ups happen on each site's own page, by the
  owner.
- Report amounts in dollars with cents; the tools report integer micro-dollars (µ$), where
  1,000,000 µ$ is one dollar.
