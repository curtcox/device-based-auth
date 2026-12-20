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

## Device key id

Every credential also names its device by a **device key id**, `dk`: `dk_` and the thumbprint of the
first key the device enrolled with. It stays the same when the key rotates and in every account that
gives the device a credential, and it says nothing about who owns the device. A device that rotated
its key keeps its id in a new account by presenting its current credential (`prior_credential`) when
it enrolls there. See [spec/device-key-ids.md](https://github.com/curtcox/device-based-auth/blob/main/spec/device-key-ids.md).

## Home account (optional)

A device never needs an owner. When it wants one, it can link its **home account**: enrolling
elsewhere, it presents its credential from that account with `link_home: true`. The approver then
sees whose device it is, the credential carries `home: { acct, name }`, and the home account can
list what its devices hold from other accounts, make one give a credential up, and set home rules
saying which of its devices may accept which sites from others. An account can also send an
**invitation**, which pins it as the only approver of exactly the access it offers. See
[spec/home-links.md](https://github.com/curtcox/device-based-auth/blob/main/spec/home-links.md).

