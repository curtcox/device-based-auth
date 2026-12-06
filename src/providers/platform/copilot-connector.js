/**
 * Microsoft 365 Copilot connector payload builders for HashBin aliases (STATUS B15 MS7 §10.4).
 *
 * A tenant admin grants the operator app `ExternalConnection.ReadWrite.OwnedBy` and
 * `ExternalItem.ReadWrite.OwnedBy` (admin consent) and indexes chosen HashBin aliases through
 * `/api/v1/microsoft/proxy/external/connections/...`, with ACLs mapped to Entra users/groups.
 */
import { assert } from '../../utils/errors.js';

const CONN_ID_RE = /^[A-Za-z0-9]{3,32}$/;
const ITEM_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONTENT_CHARS = 262_144;

/** Graph externalConnection schema for HashBin pages (with Copilot semantic labels). */
export const HASHBIN_COPILOT_SCHEMA = Object.freeze({
  baseType: 'microsoft.graph.externalItem',
  properties: [
    { name: 'title', type: 'String', isSearchable: true, isRetrievable: true, labels: ['title'] },
    { name: 'url', type: 'String', isRetrievable: true, labels: ['url'] },
    { name: 'alias', type: 'String', isSearchable: true, isQueryable: true, isRetrievable: true },
    { name: 'cid', type: 'String', isQueryable: true, isRetrievable: true },
    { name: 'summary', type: 'String', isSearchable: true, isRetrievable: true },
    { name: 'contentType', type: 'String', isQueryable: true, isRetrievable: true },
    { name: 'updatedAt', type: 'DateTime', isQueryable: true, isRetrievable: true, isRefinable: true, labels: ['lastModifiedDateTime'] }
  ]
});

/** Build a Microsoft Graph `externalConnection` creation payload for a tenant's HashBin index. */
export function buildCopilotConnection({ id, name = 'HashBin pages', description = 'Published HashBin aliases indexed with Entra ACLs via devicebasedauth.org' }) {
  assert(typeof id === 'string' && CONN_ID_RE.test(id) && !/^microsoft/i.test(id), 'invalid_request', 'Connection id must be 3–32 alphanumeric characters and not start with "Microsoft"');
  assert(typeof name === 'string' && name.trim().length > 0 && name.length <= 128, 'invalid_request', 'Connection name must be 1–128 characters');
  assert(typeof description === 'string' && description.length <= 1024, 'invalid_request', 'Connection description must be at most 1024 characters');
  return {
    id,
    name: name.trim(),
    description: description.trim(),
    enabledContentExperiences: ['search'],
    activitySettings: {
      urlToItemResolvers: [{
        '@odata.type': '#microsoft.graph.externalConnectors.itemIdResolver',
        priority: 1,
        itemId: '{alias}',
        urlMatchInfo: {
          baseUrls: ['https://hashbin.org'],
          urlPattern: '/(?<alias>[^/?#]+)'
        }
      }]
    }
  };
}

/** Validate and map Entra user/group/everyone ACL rules to Graph `externalConnectors.acl` entries. */
export function mapEntraAcl(entries) {
  assert(Array.isArray(entries) && entries.length >= 1 && entries.length <= 100, 'invalid_request', 'acl must contain 1–100 Entra access rules');
  let grants = 0;
  const mapped = entries.map((entry, i) => {
    assert(entry && typeof entry === 'object', 'invalid_request', `acl[${i}] must be an object`);
    const type = entry.type;
    const accessType = entry.accessType || 'grant';
    assert(accessType === 'grant' || accessType === 'deny', 'invalid_request', `acl[${i}].accessType must be "grant" or "deny"`);
    if (accessType === 'grant') grants++;
    if (type === 'everyone') {
      return { type: 'everyone', value: 'everyone', accessType };
    }
    assert(type === 'user' || type === 'group', 'invalid_request', `acl[${i}].type must be "user", "group", or "everyone"`);
    assert(typeof entry.value === 'string' && GUID_RE.test(entry.value), 'invalid_request', `acl[${i}].value must be an Entra object GUID`);
    return { type, value: entry.value.toLowerCase(), accessType };
  });
  assert(grants >= 1, 'invalid_request', 'acl must include at least one grant entry');
  return mapped;
}

/** Build a Microsoft Graph `externalItem` PUT payload for one published HashBin alias. */
export function buildCopilotExternalItem({
  itemId,
  alias,
  cid,
  url,
  title,
  summary = '',
  content = '',
  contentType = 'text/plain',
  updatedAt = new Date().toISOString(),
  acl
}) {
  const id = itemId || alias;
  assert(typeof id === 'string' && ITEM_ID_RE.test(id), 'invalid_request', 'itemId must be 1–128 safe characters');
  assert(typeof alias === 'string' && alias.trim().length > 0 && alias.length <= 256, 'invalid_request', 'alias is required');
  assert(typeof cid === 'string' && cid.trim().length > 0 && cid.length <= 256, 'invalid_request', 'cid is required');
  assert(typeof title === 'string' && title.trim().length > 0 && title.length <= 512, 'invalid_request', 'title is required');
  let parsedUrl;
  try { parsedUrl = new URL(String(url)); } catch { assert(false, 'invalid_request', 'url must be a valid https URL'); }
  assert(parsedUrl.protocol === 'https:', 'invalid_request', 'url must use https');
  const contentStr = String(content ?? '');
  assert(contentStr.length <= MAX_CONTENT_CHARS, 'invalid_request', `content must be at most ${MAX_CONTENT_CHARS} characters`);
  const isHtml = String(contentType).toLowerCase().includes('html');
  return {
    id,
    acl: mapEntraAcl(acl),
    properties: {
      title: title.trim(),
      url: parsedUrl.toString(),
      alias: alias.trim(),
      cid: cid.trim(),
      summary: String(summary ?? '').slice(0, 2000),
      contentType: String(contentType || 'text/plain').slice(0, 128),
      updatedAt: new Date(updatedAt).toISOString()
    },
    content: {
      type: isHtml ? 'html' : 'text',
      value: contentStr
    }
  };
}
