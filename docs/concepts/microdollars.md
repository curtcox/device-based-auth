---
title: Micro-dollars (µ$) and dry runs
summary: Every price and balance is an integer number of micro-dollars, and any billable call can be priced first with ?dry_run=1.
links:
  see_also: [dba:op/get_api_v1_quote]
---
One micro-dollar (µ$) is a millionth of a US dollar: $1 = 1,000,000 µ$. Prices, balances, budgets
and spend caps are always whole numbers of µ$, so there is no rounding.

## Dry runs

Add `?dry_run=1` to any billable call to get its price, and (for callers with `account:read`) your
balance and whether it suffices. Nothing else happens and nothing is charged.
