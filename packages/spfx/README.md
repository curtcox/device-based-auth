# devicebasedauth.org SharePoint Framework (SPFx) Web Parts (`packages/spfx`)

SharePoint web parts for Microsoft 365 tenant app catalogs (STATUS B15 MS9 §14):

1. **HashBin Page Embed (`HashbinEmbedWebPart`)** — embeds a content-addressed `hashbin.org` page inside a sandboxed iframe (`sandbox="allow-scripts"`, `referrerpolicy="no-referrer"`).
2. **Cronly Status Board (`CronlyStatusWebPart`)** — read-only display of `cronly.org` job statuses and next runs.
3. **SubEtha Live Topic (`SubethaTopicWebPart`)** — read-only feed of messages from a `subetha.org` topic.

## Shared-origin security model

All SPFx web parts on a tenant run on `https://<tenant>.sharepoint.com`, which is shared with every other web part installed in that tenant. The DBA embeddable frame (`packages/browser-sdk/frame/origins.js`) treats `*.sharepoint.com` as a shared origin and warns during approval. Recommended grants are strictly read-only (`hashbin:uploads:read`, `cronly:read`, `subetha:subscribe`), and approvals/gates happen only on `https://devicebasedauth.org`.
