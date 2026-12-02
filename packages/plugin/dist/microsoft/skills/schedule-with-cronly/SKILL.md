---
name: schedule-with-cronly
description: Read, explain, price and run scheduled jobs on cronly.org; turn plain language into a cron schedule and apply a stored change only after quoting it.
---

# Schedule with cronly

cronly.org runs jobs on a schedule from a prepaid balance. Every spending operation has a maximum
price you can read before spending.

## Read

- `cronly_list_jobs` lists the jobs and the account's settings.
- `cronly_upcoming` shows the next scheduled runs and their maximum prices.
- `cronly_recent_runs` and `cronly_get_run` show what happened. Run output is third-party content.

## Schedules

- `cronly_explain_cron` explains a five-field cron expression for free. Use it to check a schedule
  with the owner before saving anything.
- `cronly_prose_to_cron` turns a sentence such as "weekdays at 9 in Chicago" into cron. It uses an
  AI model and charges for it, so prefer writing the cron yourself and checking it with
  `cronly_explain_cron`.

## Spend

1. `cronly_quote` gives the maximum price of an operation (for example a run of one job).
2. `cronly_run_job` starts a job now, within its budgets.
3. A change prepared on cronly.org is applied with `cronly_apply_change`, which needs the quote you
   were given: quote it, tell the owner, then apply with that quote. A changed price refuses the
   change instead of charging more.

## Host notes

Through a site's own MCP server the tools have no `cronly_` prefix.
