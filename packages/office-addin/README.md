# devicebasedauth.org Office Add-in (`packages/office-addin`)

Unified Microsoft 365 add-in (STATUS B15 MS9 §14), hosted at `https://office.devicebasedauth.org`:

- **Word & PowerPoint**: Publish open documents to `hashbin.org` with DBA-signed provenance (`microsoft.word` / `microsoft.powerpoint`).
- **Outlook**: Notify via `subetha.org` or schedule a follow-up on `cronly.org` from the message's `itemId` and subject (never sends the message body unless the user explicitly checks "include body").
- **Excel**: Custom functions `=DBA.BALANCE()`, `=CRONLY.NEXTRUN(job)`, `=HASHBIN.URL(alias)` and "Publish this range" (RFC 4180 CSV with `microsoft.excel` provenance).
- **Security**: The P-256 device keypair is generated non-extractable in the add-in's own origin and signs RFC 9449 DPoP proofs. All enrollments, approvals, and gates open `https://devicebasedauth.org` through the Office Dialog API.

Marketplace submission waits on D32 (publisher verification and store registration).
