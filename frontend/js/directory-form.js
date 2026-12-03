/**
 * What the dashboard's group sync panel needs to know per provider (STATUS B17 VX7 G6): which
 * link kind carries a sync, what the owner types, and how a sync's state reads. No DOM here, so
 * the tests can check it directly; dashboard-directory.js draws it.
 */

/** Per provider: the link kind a sync needs, the API path segment, and the form's wording. */
export const DIRECTORY_FORMS = Object.freeze({
  google: {
    kind: 'workspace', path: 'google', title: 'Google group sync', admin: true, orgField: 'customer_id', orgLabel: 'Workspace customer',
    groupsLabel: 'Groups: emails or Directory group ids, one per line (up to 10)',
    help: 'DBA reads these groups’ members daily as the admin you name, who needs the Groups Reader role. The link must hold both admin.directory scopes (customer.readonly and group.readonly).'
  },
  microsoft: {
    kind: 'graph', path: 'microsoft', title: 'Entra group sync', admin: false, orgField: 'tenant_id', orgLabel: 'Tenant',
    groupsLabel: 'Group object ids, one per line (up to 10)',
    help: 'DBA reads these groups’ members daily with an app-only token. The link’s app needs the GroupMember.Read.All application permission with admin consent. Guests are skipped.'
  },
  // A GitHub organisation installation (dashboard-github.js passes it shaped as a link).
  github: {
    kind: 'org', path: 'github', title: 'GitHub team sync', admin: false, orgField: 'org_id', orgLabel: 'Organization id',
    groupsLabel: 'Team slugs, one per line (up to 10; the organization’s own members are always read)',
    help: 'DBA reads the organization’s members (owners as admin) and these teams daily with an installation token narrowed to Members (read), which the organization must grant DBA’s App. Webhooks keep it current between reads.'
  }
});

/** The sync form for a link, or null when the link cannot carry one. */
export function directoryFormFor(link) {
  const spec = DIRECTORY_FORMS[link?.provider];
  return spec && Array.isArray(link.kinds) && link.kinds.includes(spec.kind) ? spec : null;
}

/** The PUT body from the typed groups (and admin, for Google). */
export function directoryBody(spec, { groups, admin }) {
  const list = String(groups || '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
  return spec.admin ? { admin: String(admin || '').trim(), groups: list } : { groups: list };
}

const STATUS_TEXT = { off: 'off', live: 'on', stopped: 'stopped' };

/** A sync's state as label/text rows: counts only, as the API gives them. */
export function syncRows(spec, sync, when = n => new Date(n).toISOString()) {
  if (!sync || sync.status === 'off') return [['Status', 'off']];
  const rows = [['Status', STATUS_TEXT[sync.status] ?? String(sync.status)]];
  if (sync.stopped_reason) rows.push(['Stopped because', String(sync.stopped_reason)]);
  if (sync[spec.orgField]) rows.push([spec.orgLabel, String(sync[spec.orgField])]);
  if (sync.admin) rows.push(['Read as', String(sync.admin)]);
  for (const g of sync.groups || []) {
    const name = g.name || g.email || g.slug || '';
    const count = g.members == null ? 'not read yet' : `${g.members} active ${g.members === 1 ? 'member' : 'members'}${g.incomplete ? ' (more than DBA reads; the rest are skipped)' : ''}`;
    rows.push([`Group ${g.id}`, name ? `${name} · ${count}` : count]);
  }
  rows.push(['Last read', sync.last_sync_at ? when(sync.last_sync_at) : 'not yet']);
  if (sync.next_sync_at) rows.push(['Next read', when(sync.next_sync_at)]);
  return rows;
}
