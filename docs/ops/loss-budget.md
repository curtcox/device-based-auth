# Loss budget

**devicebasedauth.org may lose at most $300 a year** to costs no customer paid for (PRINCIPLES.md
§4.3.1; owner decision 2026-12-15). The figure is `lossBudgetCentsPerYear` in
[`src/utils/cost-policy.js`](../../src/utils/cost-policy.js). It is twelve months of the cost brake's
$25 limit, and `src/services/cost-monitor.test.js` fails if the brake's default would allow more.

Paid operations are not a risk to it: each reserves its price first, and every price covers its
worst-case cost ([pricing](../business/pricing.md)). What can lose money is the free paths, a bug,
or a provider changing its prices.

## What stops or reports a loss

| Cost | Stopped by | Reported by |
|------|------------|-------------|
| Workers and Durable Objects | The cost brake: free paths answer 503 `cost_brake` when a measured day × 30 passes $25 | The daily cost report; `ALERT_WEBHOOK_URL`, if set, when the brake turns on |
| Missing or old measurements | The same brake: no report in 36 hours, or a failed one, turns it on. There is no switch to ignore that | As above |
| R2 | Every write is part of a paid operation's price; public reads are cached, and the brake does not count the misses | Cloudflare's R2 notifications: Class A above 1 million, Class B above 10 million, storage above 10 GB |
| All Cloudflare usage in the account, shared with the sibling sites | — | Cloudflare's budget alert: an email at $10 of usage in a billing period |
| Amazon SES | Each email is paid for before it is sent, and SES has its own daily sending quota | Not in use in production. Set up an AWS Budgets alert before turning it on ([deployment.md](deployment.md) §3a) |
| Vendor calls the operator pays for (models, moderation) | Each call's maximum price is reserved first | Not in use in production. Set the vendor's own monthly limit before turning them on |

The Cloudflare notifications were seen enabled on 2026-12-13, while checking the shared account for
tally (`docs/LOSS_MONITORING.md` in that repository). They send email and stop nothing; nobody has
tested that the email arrives.

## Limits of this

- The brake acts on yesterday's usage, so one bad day is measured after it happened. The per-address
  rate limit (240 requests a minute) is what bounds that day.
- The brake does not measure R2, email or vendor spend; the table's other rows cover those.
- Setting `COST_SAFETY_BRAKE_CENTS` above 2500 allows more than the budget. Change the budget here
  and in the code first.

## When an alert fires

1. Read the cost report and Cloudflare's usage page to see which product grew.
2. If it is not plainly paid usage, stop the free paths: `COST_SAFETY_HARD_STOP=true`
   ([deployment.md](deployment.md)). Paid operations keep working.
3. Find and fix the cause, then set `COST_SAFETY_HARD_STOP=false`.
4. If a price turned out too low, correct its counts in `OPERATIONS` and its price together.
