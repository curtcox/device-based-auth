/**
 * A trip to a vendor's consent page that ends back on /app.html with `?code&state`. The server binds
 * the state to the account; the page keeps it in sessionStorage too, so a tab only ever finishes a
 * trip it began.
 * @param {string} key the sessionStorage key of this kind of trip
 */
export function vendorTrip(key) {
  const pending = () => { try { return sessionStorage.getItem(key); } catch { return null; } };
  return {
    /** Leave for the vendor, with what the API's start route answered. */
    begin({ state, authorize_url }) {
      try { sessionStorage.setItem(key, state); } catch { /* private mode: the trip cannot be finished, and nothing is linked */ }
      location.assign(authorize_url);
    },
    /**
     * What the vendor sent back, once, or null when this address is not the end of a trip begun
     * here. Takes `code` and `state` out of the address and shows `page` (a hash).
     * @returns {{ body: { state: string, code: string, iss?: string } } | { refused: string } | null}
     */
    take(page) {
      const params = new URLSearchParams(location.search);
      const [state, code, iss] = ['state', 'code', 'iss'].map(name => params.get(name));
      if (!state || state !== pending() || !(code || params.has('error'))) return null;
      sessionStorage.removeItem(key);
      history.replaceState(null, '', `${location.pathname}${page}`);
      return code ? { body: { state, code, ...(iss ? { iss } : {}) } } : { refused: params.get('error_description') || params.get('error') };
    }
  };
}
