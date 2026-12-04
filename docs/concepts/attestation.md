---
title: "Attestation"
summary: "Attestation is the device proving where its key lives: Android Keystore, Apple App Attest or a TPM."
spec: spec/credential.md
links:
  uses: [dba:op/post_api_v1_enrollments_attestation_challenge, dba:op/post_api_v1_enrollments_tpm_activation]
  see_also: [dba:concept/device]
---
With attestation the credential's `device.attestation` says the key is in hardware, and grants can
require it. Without it, key protection is self-reported. See
[phones and PCs](/docs/devices.html).
