# devicebasedauth.org SharePoint Framework (SPFx) Web Parts (`packages/spfx`)

SharePoint web parts for Microsoft 365 tenant app catalogs (task B15 MS9 §14):

1. **HashBin Page Embed (`HashbinEmbedWebPart`)** — embeds a content-addressed `hashbin.org` page inside a sandboxed iframe (`sandbox="allow-scripts"`, `referrerpolicy="no-referrer"`).
2. **Cronly Status Board (`CronlyStatusWebPart`)** — read-only display of `cronly.org` job statuses and next runs.
3. **SubEtha Live Topic (`SubethaTopicWebPart`)** — read-only feed of messages from a `subetha.us` topic.

`device-key.js` (the key, enrollment JWT, DPoP proofs and fetch) is a generated copy of [`packages/device-key/device-key.js`](../device-key/device-key.js), shared with the Chrome extension and Office add-in. Edit that file and run `node scripts/sync-device-key.mjs` (`npm run docs:generate` also runs it); a test fails when a copy is stale.

## Shared-origin security model

All SPFx web parts on a tenant run on `https://<tenant>.sharepoint.com`, which is shared with every other web part installed in that tenant. The DBA embeddable frame (`packages/browser-sdk/frame/origins.js`) treats `*.sharepoint.com` as a shared origin and warns during approval. Recommended grants are strictly read-only (`hashbin:uploads:read`, `cronly:read`, `subetha:subscribe`), and approvals/gates happen only on `https://devicebasedauth.org`.
