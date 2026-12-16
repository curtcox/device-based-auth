# Reserve, books and reconciliation

How devicebasedauth.org keeps enough cash to survive a bad month, and how it shows that
(PRINCIPLES.md §4.1.7, §4.3.3–§4.3.5). Owner decisions 2026-12-15. Reviews are logged in
[reviews.md](reviews.md).

## Reserve target

`reserveTarget` in [`src/services/books.js`](../../src/services/books.js) computes it, and
`GET /api/v1/books` publishes it.

| Part | Amount | Why |
|------|--------|-----|
| Twelve months of fixed costs | $11.04 | The domain, about $11 a year. Cloudflare's plan is shared, so tally accounts for it |
| Prepaid obligations | revenue × 0.92 ÷ 1.5 over the months shown | Issuing prepays a revocation and years of storage. Every price covers at least 1.5 × its worst-case cost, so what is still owed cannot exceed this |
| Chargebacks | $0 | tally takes every payment and keeps its own chargeback buffer; counting it here too would double it |
| Incidents and bill spikes | $300 | One year's [loss budget](../ops/loss-budget.md) |
| **Target before any revenue** | **$311.04** | |

Users' unspent balances are never part of the reserve. They are the users' money, held in tally.

The reserve **held** is cash, so only the owner can confirm it. It is `RESERVE_HELD` in the same
file, and stays null (shown as "not confirmed yet") until a review records it.

## Books

[/books.html](https://devicebasedauth.org/books.html) and `GET /api/v1/books` (`dba-books/1`) show
twelve months of totals. SafetyDO keeps them:

- **Revenue** is what tally accepted from each settlement, added to the month it settled in. The
  account is not sent. If SafetyDO cannot be reached the amount is dropped instead of delaying a
  payment, so tally's `revenue:dba` is the authority. Counting began when this was deployed, on
  2026-12-15; earlier revenue is only in tally.
- **Measured costs** are the cost monitor's daily figure: Workers and Durable Objects at list
  prices. `days_measured` shows how many days of the month have one.
- **Fixed costs** are `fixedMonthlyMicrodollars` in `src/utils/cost-policy.js`.

With few customers, a monthly total says a lot about each of them. That is a limit of publishing
totals, not something the format hides.

## Monthly reconciliation

Once Cloudflare's invoice for a month is out, compare it with the meters (§4.1.7). The account is
shared by the sibling sites, so compare this service's share, not the invoice's total.

1. Take the month's row from `/api/v1/books`. If `days_measured` is less than the days in the
   month, scale the cost up by the missing share.
2. In Cloudflare's analytics, read the month's requests and CPU time for the script
   `dba-worker-prod`, and requests and rows for its Durable Object namespaces. Price them at the
   rates on the invoice, after taking off this service's share of the included usage.
3. Read R2's operations and storage for `dba-status-prod`. The cost monitor does not count them.
4. Compare revenue with tally's `revenue:dba` for the month.
5. Add a row to the table in [reviews.md](reviews.md). If the invoice is more than the meters say,
   the prices are too low: correct `RATES` or the counts in `OPERATIONS`, then the prices
   (the floor test fails until they are right).

## Quarterly review

In January, April, July and October, add an entry to [reviews.md](reviews.md) even if nothing
changes: the books, the reserve held and its target, the reconciliations since the last review, and
the outcome. If the reserve held is at or above the target, lower prices toward their floors,
starting with the highest margins (`pricing/prices.json` lists each one).
