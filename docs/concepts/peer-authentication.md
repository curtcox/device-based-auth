---
title: "Peer authentication"
summary: "Peer authentication is a three-message handshake in which two devices prove to each other which device they are and what they may do."
spec: spec/peers.md
links:
  see_also: [dba:concept/device, dba:concept/dpop-proof, dba:concept/device-message, dba:concept/role]
---
A [DPoP proof](dba:concept/dpop-proof) tells a server which device is calling. Peer authentication tells
both sides. Each device signs a proof over the other's random challenge and key id, and sends it with
its [credential](dba:concept/credential). Each says what it expects: which device or
[role](dba:concept/role) the other must be, or which action its grants must allow.

It works over any channel and needs no server in between. It says who took part, not who sends what
follows: bind it to the channel, or sign each request or
[message](dba:concept/device-message) after it. Guide:
[Devices that trust each other](https://devicebasedauth.org/docs/device-to-device.html#peers).
