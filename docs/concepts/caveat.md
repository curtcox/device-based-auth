---
title: "Caveat"
summary: "A caveat is a limit the evaluator returns for the site to enforce, such as a monthly spend cap."
spec: spec/evaluation.md
links:
  see_also: [dba:concept/grant, dba:concept/broker]
---
`limits.spend_usd_per_month` is not checked by the evaluator: it is returned with an allow
decision, and the audience enforces it against its own spending (hashbin's monthly limit, the
model brokers' fees). Model caveats (`max_output_tokens`, `payers`, `links`, `tools`) work the
same way on broker calls.
