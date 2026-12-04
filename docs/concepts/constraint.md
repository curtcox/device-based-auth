---
title: "Constraints: when, where and net"
summary: "Grants can be limited in time (when), place (where) and network (net); each failing check names itself in the denial."
spec: spec/evaluation.md
links:
  uses: [dba:op/post_api_v1_inspect]
  see_also: [dba:concept/grant, dba:concept/address-list]
---
## when

`not_before`, `not_after`, and weekly `windows` in an IANA time zone. Overnight windows belong to
the day they start.

## where

Countries, regions, areas (a centre and radius) and CIDR networks, checked against the network
location, the device's reported location, or both. Location is evidence, not proof: a VPN moves
network location.

## net

Vocabulary 2: richer network rules, including named [address lists](dba:concept/address-list),
round-trip timing and DNS. See [network rules](/docs/networks.html).
