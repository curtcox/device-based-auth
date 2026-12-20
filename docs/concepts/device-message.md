---
title: "Device message"
summary: "A device message is a request for one action, signed by a device for a named receiver, that can travel through relays and queues."
spec: spec/messages.md
links:
  uses: [dba:op/post_api_v1_authorize]
  see_also: [dba:concept/device, dba:concept/dpop-proof, dba:concept/grant]
---
A [DPoP proof](dba:concept/dpop-proof) covers one HTTP request to one server. A device message covers
one action (`act`, and optionally `res`) for one receiver (`to`): a site, a device (`device:dk_…`) or
a role (`role:role_…`). It is good for at most 10 minutes and is accepted once.

The receiver checks the sender's [credential](dba:concept/credential), its revocation and its
[grants](dba:concept/grant) offline, so the channel that carried the message needs no trust and the
two devices need no owner in common. Guide:
[Devices that trust each other](https://devicebasedauth.org/docs/device-to-device.html).
