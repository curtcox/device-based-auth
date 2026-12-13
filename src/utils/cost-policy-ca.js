// Worst-case counts for customer certificate authorities (task B6 CA2, todo/customer_ca_mtls.md
// §6), kept apart from cost-policy.js, which spreads them into OPERATIONS with the DPoP nonce
// challenge added (a device with dba:certificates:write can ask too).
export const CA_COUNTS = {
  // Create: authentication (with the rate limit) and the account's create (2 DO requests); making
  // the P-256 key, exporting and sealing it and signing the CSR (~6 ms); rows: the CA record, the
  // charge (balance, ledger, receipt), the audit row and the purge alarm, then compaction's later
  // deletes of ledger, receipt and audit and the purge's delete with its audit row and alarm wake-up
  // (1 DO request). A year of a pending record (key, CSR: 2 KB) is prepaid (owner decision §9 Q2).
  ca_create: { workerRequests: 1, doRequests: 3, rowWrites: 12, cpuMs: 8, storageKBMonths: 2 * 13, r2ClassA: 0 },
  // Upload: authentication, reading the CA and storing the chain (3 DO requests); parsing up to 5
  // certificates and checking their signatures (RSA or ECDSA, ~2 ms each); the same rows as a
  // create; a year of the full record (chain up to 16 KB, its summary, key and CSR: 20 KB).
  ca_upload: { workerRequests: 1, doRequests: 4, rowWrites: 12, cpuMs: 14, storageKBMonths: 20 * 13, r2ClassA: 0 }
};
