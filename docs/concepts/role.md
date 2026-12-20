---
title: "Role"
summary: "A role is a named set of devices, published signed, that a grant or a device message can name instead of one device."
spec: spec/roles.md
links:
  uses: [dba:op/post_api_v1_roles, dba:op/get_api_v1_authorizations]
  see_also: [dba:concept/device, dba:concept/device-message, dba:concept/grant]
---
Name a role (`role:role_…`) where the job matters and the device doing it may change. Its owner adds
and removes devices by key id; everything that names the role follows within a minute or so, without
new credentials. A role holds at most `max_members` devices: with 1, a second device is refused until
the first is removed.

In a [grant](dba:concept/grant), a role covers its devices as resources. In a
[device message](dba:concept/device-message), it is the receiver. Guide:
[Devices that trust each other](https://devicebasedauth.org/docs/device-to-device.html#roles).
