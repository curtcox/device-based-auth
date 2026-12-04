---
title: "Confirmation"
summary: "A confirmation is a short-lived proof, issued after a gate approves, that a credential requiring one must hold."
spec: spec/credential.md
links:
  uses: [dba:op/post_api_v1_credentials_cid_confirm]
  see_also: [dba:concept/gate, dba:concept/credential]
---
A credential with a `confirm` claim authenticates only while the device holds a confirmation
issued within the last `every_s` seconds. The device asks for one, a gate approves, and the
confirmation is attached to later requests.
