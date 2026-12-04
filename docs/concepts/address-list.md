---
title: "Address list"
summary: "An address list is a named, published set of network ranges that grants can refer to instead of repeating CIDRs."
links:
  uses: [dba:op/post_api_v1_address_lists, dba:op/get_status_v1_addresses_id]
  see_also: [dba:concept/constraint]
---
Lists are served from the CDN and versioned; a grant's `net` rules can require that a request
comes from a listed range. Each day a list is kept is billed.
