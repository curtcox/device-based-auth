/**
 * Canonical ProviderDO naming and link-instance constants shared across ProviderDO, platform
 * adapters, watches and directory sync without circular imports.
 */

/** Canonical Durable Object name for one provider installation/tenant. */
export const providerDoName = (provider, instance, id) => `${provider}:${instance}:${id}`;

/** The ProviderDO instance that holds a workspace or graph link's routes and directory sync. */
export const LINK_INSTANCE = 'link';

/** Provider link id pattern (`lnk_…`). */
export const LINK_ID_RE = /^lnk_[0-9A-Z]{8,40}$/;
