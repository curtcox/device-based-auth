---
title: "Device"
summary: "A device is a key pair that one machine, browser, phone or agent generated itself; the private key never leaves it."
links:
  uses: [dba:op/get_api_v1_devices]
  see_also: [dba:concept/enrollment, dba:concept/attestation]
---
Each device has a stable id (`dev_…`) within an account, a name and a kind (`browser`, `phone`,
`desktop`, `server`, `cli`, `agent`, `iot`, `workload`). Its public key is bound to every
[credential](dba:concept/credential) issued to it through `cnf.jkt`, and every request it makes
carries a [DPoP proof](dba:concept/dpop-proof) signed with the private key.

## Key protection

The credential says where the key lives: `webcrypto-nonextractable`, `secure-enclave`,
`android-keystore`, `tpm`, `os-keychain` or `software`. It is self-reported unless the device
proved it with [attestation](dba:concept/attestation).
