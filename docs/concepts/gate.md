---
title: "Gate"
summary: "A gate is a second party that must approve a sensitive step: another device, a TOTP code, a passkey, a webhook or a group."
links:
  uses: [dba:op/get_api_v1_gates, dba:op/post_api_v1_gates, dba:op/get_api_v1_gate_requests]
  see_also: [dba:concept/confirmation, dba:concept/account]
---
Gates protect sign-in, re-verification, step-up grants and confirmations. Kinds include
`dba-device` (another of your devices approves), `totp`, `webauthn`, `webhook` (your server
decides) and `group` (a member of a vendor organisation). Adding or changing a gate is a security
setting: it needs re-verification on the dashboard. A device or API key without a dashboard asks the
owner to approve that one change instead (`POST /api/v1/change-requests`, `dba changes request`).
