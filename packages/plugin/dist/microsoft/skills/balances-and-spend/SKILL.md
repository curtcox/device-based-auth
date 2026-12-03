---
name: balances-and-spend
description: Read the owner's prepaid balances on hashbin.org and cronly.org and explain what this connection can spend, before a task that costs money.
---

# Balances and spend

Each site keeps its own prepaid balance; devicebasedauth.org keeps one more for sign-in and
permission operations, including each gateway call.

## Steps

1. `joined_balances` reads every balance this connection may read in one call (one gateway call
   per site) and says why any site was left out. `hashbin_balance` and `cronly_balance` read one
   site each (cronly's includes money held for runs in progress).
2. `explain_setup` says which sites this connection reaches and what it may do there.
3. Before a task of several paid calls, `quote_plan` prices the whole sequence without running
   it: DBA's fee per step, each site's price where the site can quote that tool, and each site's
   balance against its total. Steps it reports `unquoted` have a price only on the site's pricing
   page or its own quote tool (`cronly_quote`, `subetha_estimate_cost`).
4. Tell the owner before a task would use most of a balance.

## Rules

- Never ask for card numbers or try to buy credit. Top-ups happen on each site's own page, by the
  owner.
- Report amounts in dollars with cents; the tools report integer micro-dollars (µ$), where
  1,000,000 µ$ is one dollar.
